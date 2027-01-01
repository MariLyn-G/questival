import { timingSafeEqual } from 'node:crypto';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import api from './routes/api.js';
import { HttpError, createService } from './service.js';
import { createDb } from './store/db.js';
import { createCache } from './store/cache.js';
import { createPhotoStore } from './store/photos.js';
import { createMailer, createPusher } from './notify.js';
import { createWeather } from './weather.js';
import { createBilling } from './billing.js';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web');

// Which X-Forwarded-For hops to believe. Off by default, so a client talking
// to the API directly can't pick its own IP and dodge the per-IP rate limit.
// Behind one reverse proxy set TRUST_PROXY=1 (the client IP is then the
// address that proxy appended). An IP, CIDR or comma-separated list also works.
export function parseTrustProxy(v) {
  if (v == null || v === '' || v === 'false' || v === '0') return false;
  if (/^\d+$/.test(v)) return Number(v);
  if (v === 'true') throw new Error('TRUST_PROXY=true trusts client-supplied X-Forwarded-For; use a hop count or proxy address');
  return v;
}

// When the API sits on a public host behind an edge proxy (a Cloudflare
// Worker), EDGE_SECRET makes the API refuse anything that didn't come through
// that proxy, and lets the proxy tell it the client's IP. Hosts like Render
// add their own proxies, so X-Forwarded-For alone can't be trusted there.
function edgeGuard(secret) {
  const expected = Buffer.from(secret);
  return (req) => {
    const given = Buffer.from(String(req.headers['x-edge-secret'] ?? ''));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const ip = String(req.headers['x-client-ip'] ?? '');
    return net.isIP(ip) ? ip : 'unknown';
  };
}

// The payment page runs Paddle's script and form, and opens bank pop-ups.
// The same values are in web/_headers and deploy/nginx.conf.
export const PAY_PAGE_HEADERS = {
  'content-security-policy': "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self'; form-action 'self'; script-src 'self' https://cdn.paddle.com; script-src-attr 'none'; connect-src 'self' https://*.paddle.com; frame-src https://*.paddle.com; img-src 'self' data: https://*.paddle.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://*.paddle.com; font-src https://fonts.gstatic.com https://*.paddle.com",
  'cross-origin-opener-policy': 'same-origin-allow-popups',
  'referrer-policy': 'strict-origin-when-cross-origin',
};

export async function buildApp({
  db = createDb(),
  cache = createCache(),
  // Request logs are emitted at 'info'; the default 'warn' keeps them off the
  // hot path at 1000+ req/s while still logging errors.
  logger = { level: process.env.LOG_LEVEL ?? 'warn' },
  rateLimitMax = Number(process.env.RATE_LIMIT_MAX ?? 1200),
  serveStatic = process.env.SERVE_STATIC !== 'false',
  trustProxy = parseTrustProxy(process.env.TRUST_PROXY),
  edgeSecret = process.env.EDGE_SECRET || null,
  now, // clock override for tests
  photos = createPhotoStore(),
  mailer = createMailer(),
  pusher = createPusher(),
  weather, // (lat, lon, day) -> weather; defaults to Open-Meteo
  // Where the site lives; sign-in and invite links point here.
  appUrl = process.env.APP_URL || `http://localhost:${process.env.PORT ?? 3000}`,
  cronSecret = process.env.CRON_SECRET || null,
  ownerEmail = process.env.OWNER_EMAIL || null, // who may see /stats.html
  billing = createBilling(), // null (demo mode) unless the PADDLE_* variables are set
  secureCookies = process.env.NODE_ENV === 'production',
} = {}) {
  const app = Fastify({
    logger,
    trustProxy,
    bodyLimit: 16 * 1024,
  });

  await db.init();
  if (cronSecret && cronSecret.length < 32) throw new Error('CRON_SECRET must be at least 32 characters');
  const service = createService({
    db, cache, photos, mailer, pusher, billing, appUrl, log: app.log,
    ownerEmail,
    // Reminders only run with a CRON_SECRET, so it can sign their unsubscribe links too.
    unsubscribeSecret: cronSecret,
    weather: weather === undefined ? createWeather({ cache }) : weather,
    ...(now ? { now } : {}),
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:', 'blob:'], styleSrc: ["'self'", 'https://fonts.googleapis.com'], fontSrc: ['https://fonts.gstatic.com'] },
    },
  });

  if (edgeSecret) {
    if (edgeSecret.length < 32) throw new Error('EDGE_SECRET must be at least 32 characters');
    const check = edgeGuard(edgeSecret);
    app.decorateRequest('clientIp', null);
    // Registered before the rate limiter, so its hook sees clientIp.
    app.addHook('onRequest', async (req, reply) => {
      if (req.url === '/healthz') return; // the host's health check
      const ip = check(req);
      if (!ip) return reply.code(403).send({ error: 'Forbidden' });
      req.clientIp = ip;
    });
  }

  if (rateLimitMax > 0) {
    await app.register(rateLimit, {
      max: rateLimitMax, // per IP per minute
      timeWindow: '1 minute',
      keyGenerator: (req) => req.clientIp ?? req.ip,
      ...(cache.redis ? { redis: cache.redis } : {}),
      allowList: (req) => req.url === '/healthz',
    });
  }

  app.get('/healthz', async () => ({ ok: true }));
  app.get('/readyz', async (req, reply) => {
    try {
      await Promise.all([db.ping(), cache.ping()]);
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });

  // Must come before the routes: a plugin keeps the handler that is set when
  // it is registered.
  app.setErrorHandler((err, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    reply.code(status).send({ error: status >= 500 && !(err instanceof HttpError) ? 'Internal error' : err.message });
  });

  await app.register(api, { prefix: '/api', service, secureCookies, cronSecret });

  if (serveStatic && fs.existsSync(WEB_DIR)) {
    await app.register(fastifyStatic, {
      root: WEB_DIR,
      maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
      extensions: ['html'], // /terms serves terms.html, as on Cloudflare
      setHeaders: (reply, file) => { if (path.basename(file) === 'pay.html') reply.headers(PAY_PAGE_HEADERS); },
    });
  }

  app.addHook('onClose', async () => {
    await Promise.allSettled([db.close(), cache.close()]);
  });

  return app;
}
