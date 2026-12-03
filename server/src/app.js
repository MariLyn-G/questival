import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import api from './routes/api.js';
import { createService } from './service.js';
import { createDb } from './store/db.js';
import { createCache } from './store/cache.js';
import { createPhotoStore } from './store/photos.js';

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

export async function buildApp({
  db = createDb(),
  cache = createCache(),
  // Request logs are emitted at 'info'; the default 'warn' keeps them off the
  // hot path at 1000+ req/s while still logging errors.
  logger = { level: process.env.LOG_LEVEL ?? 'warn' },
  rateLimitMax = Number(process.env.RATE_LIMIT_MAX ?? 1200),
  serveStatic = process.env.SERVE_STATIC !== 'false',
  trustProxy = parseTrustProxy(process.env.TRUST_PROXY),
  now, // clock override for tests
  photos = createPhotoStore(),
} = {}) {
  const app = Fastify({
    logger,
    trustProxy,
    bodyLimit: 16 * 1024,
  });

  await db.init();
  const service = createService({ db, cache, photos, ...(now ? { now } : {}) });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:', 'blob:'], styleSrc: ["'self'", 'https://fonts.googleapis.com'], fontSrc: ['https://fonts.gstatic.com'] },
    },
  });

  if (rateLimitMax > 0) {
    await app.register(rateLimit, {
      max: rateLimitMax, // per IP per minute
      timeWindow: '1 minute',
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

  await app.register(api, { prefix: '/api', service });

  if (serveStatic && fs.existsSync(WEB_DIR)) {
    await app.register(fastifyStatic, { root: WEB_DIR, maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0 });
  }

  app.setErrorHandler((err, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    reply.code(status).send({ error: status >= 500 ? 'Internal error' : err.message });
  });

  app.addHook('onClose', async () => {
    await Promise.allSettled([db.close(), cache.close()]);
  });

  return app;
}
