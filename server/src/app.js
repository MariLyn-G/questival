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

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web');

export async function buildApp({
  db = createDb(),
  cache = createCache(),
  // Request logs are emitted at 'info'; the default 'warn' keeps them off the
  // hot path at 1000+ req/s while still logging errors.
  logger = { level: process.env.LOG_LEVEL ?? 'warn' },
  rateLimitMax = Number(process.env.RATE_LIMIT_MAX ?? 1200),
  serveStatic = process.env.SERVE_STATIC !== 'false',
} = {}) {
  const app = Fastify({
    logger,
    trustProxy: true,
    bodyLimit: 16 * 1024,
  });

  await db.init();
  const service = createService({ db, cache });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:'], styleSrc: ["'self'", 'https://fonts.googleapis.com'], fontSrc: ['https://fonts.gstatic.com'] },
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
