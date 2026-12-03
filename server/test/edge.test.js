// EDGE_SECRET: the API only answers requests forwarded by the edge Worker,
// and rate limits use the client IP the Worker reports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/store/db.js';
import { createCache } from '../src/store/cache.js';
import { createPhotoStore } from '../src/store/photos.js';

const SECRET = 'a'.repeat(40);
const make = (extra = {}) => buildApp({
  logger: false, serveStatic: false, rateLimitMax: 0, db: createDb(null), cache: createCache(null),
  photos: createPhotoStore({ PHOTO_DIR: '/nonexistent' }), edgeSecret: SECRET, ...extra,
});
const via = (ip, secret = SECRET) => ({ 'x-edge-secret': secret, 'x-client-ip': ip });

test('requests without the edge secret are refused', async () => {
  const app = await make();
  assert.equal((await app.inject('/api/plans')).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/plans', headers: via('1.2.3.4', 'b'.repeat(40)) })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/plans', headers: via('1.2.3.4', 'short') })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/plans', headers: via('1.2.3.4') })).statusCode, 200);
  assert.equal((await app.inject('/healthz')).statusCode, 200, 'health checks still work');
  await app.close();
});

test('rate limits count per reported client IP, not per proxy', async () => {
  const app = await make({ rateLimitMax: 3 });
  const hit = (ip) => app.inject({ url: '/api/plans', headers: via(ip) });
  for (let i = 0; i < 3; i++) assert.equal((await hit('1.1.1.1')).statusCode, 200);
  assert.equal((await hit('1.1.1.1')).statusCode, 429);
  assert.equal((await hit('2.2.2.2')).statusCode, 200, 'another client is unaffected');
  await app.close();
});

test('a short EDGE_SECRET is rejected at startup', async () => {
  await assert.rejects(make({ edgeSecret: 'tooshort' }), /32 characters/);
});
