// What a host with no persistent disk and no shared cache needs: the daily
// list survives a lost cache, and photos go to S3-compatible storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import sharp from 'sharp';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/store/db.js';
import { createCache } from '../src/store/cache.js';
import { S3PhotoStore, createPhotoStore } from '../src/store/photos.js';
import { sessionInject } from './sessions.js';

const json = async (app, method, url, payload) => {
  const res = await sessionInject(app)({ method, url, payload });
  return { status: res.statusCode, body: res.json() };
};

test('rerolls and the quest list survive losing the cache', async () => {
  // Closing an app closes its db, so with Postgres each app gets its own pool.
  // The in-memory db has a no-op close and is shared, standing in for the database.
  const memDb = process.env.DATABASE_URL ? null : createDb(null);
  const opts = () => ({ logger: false, rateLimitMax: 0, serveStatic: false, db: memDb ?? createDb(process.env.DATABASE_URL), cache: createCache(null), photos: createPhotoStore({ PHOTO_DIR: '/nonexistent' }) });
  const first = await buildApp(opts());
  const user = (await json(first, 'POST', '/api/subscriptions', { name: 'Sleepy', plan: 'explorer', preferences: { budget: 2, minutes: 1440 } })).body;
  await json(first, 'POST', `/api/users/${user.id}/quests/reroll`);
  const before = (await json(first, 'GET', `/api/users/${user.id}/quests/today`)).body;
  assert.equal(before.rerollsUsed, 1);
  const done = before.quests[0].id;
  await json(first, 'POST', `/api/users/${user.id}/quests/${done}/complete`);
  await first.close();

  // A new process with an empty cache, like a container waking from sleep.
  const second = await buildApp(opts());
  const after = (await json(second, 'GET', `/api/users/${user.id}/quests/today`)).body;
  assert.equal(after.rerollsUsed, 1, 'reroll count kept');
  assert.deepEqual(after.quests.map((q) => q.id), before.quests.map((q) => q.id), 'same quests');
  assert.ok(after.quests.find((q) => q.id === done).completed);
  await second.close();
});

test('parallel rerolls cannot spend the same reroll twice', async () => {
  const app = await buildApp({ logger: false, rateLimitMax: 0, serveStatic: false, db: createDb(process.env.DATABASE_URL), cache: createCache(null), photos: createPhotoStore({ PHOTO_DIR: '/nonexistent' }) });
  const user = (await json(app, 'POST', '/api/subscriptions', { name: 'Racer', plan: 'explorer', preferences: { budget: 2, minutes: 1440 } })).body;
  await json(app, 'GET', `/api/users/${user.id}/quests/today`);
  const results = await Promise.all(Array.from({ length: 6 }, () => json(app, 'POST', `/api/users/${user.id}/quests/reroll`)));
  const ok = results.filter((r) => r.status === 200).length;
  assert.ok(ok <= 3, `explorer has 3 rerolls, ${ok} succeeded`);
  const today = (await json(app, 'GET', `/api/users/${user.id}/quests/today`)).body;
  assert.equal(today.rerollsUsed, ok);
  await app.close();
});

// A minimal in-memory S3: stores objects by path, checks that requests are signed.
async function fakeS3() {
  const objects = new Map();
  const seen = [];
  const server = http.createServer(async (req, res) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization ?? '' });
    if (!/^AWS4-HMAC-SHA256 Credential=test-key\//.test(req.headers.authorization ?? '')) {
      res.writeHead(403).end();
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    if (req.method === 'PUT') { objects.set(req.url, Buffer.concat(chunks)); res.writeHead(200).end(); }
    else if (req.method === 'GET') {
      const o = objects.get(req.url);
      if (o) res.writeHead(200, { 'content-type': 'image/webp' }).end(o);
      else res.writeHead(404).end();
    } else if (req.method === 'DELETE') { objects.delete(req.url); res.writeHead(204).end(); }
    else res.writeHead(405).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { objects, seen, server, endpoint: `http://127.0.0.1:${server.address().port}` };
}

test('S3 photo store: put, read, replace and delete with signed requests', async () => {
  const s3 = await fakeS3();
  const store = createPhotoStore({
    PHOTO_S3_BUCKET: 'quest-photos', PHOTO_S3_ENDPOINT: s3.endpoint, PHOTO_S3_ACCESS_KEY_ID: 'test-key', PHOTO_S3_SECRET_ACCESS_KEY: 'secret',
  });
  assert.ok(store instanceof S3PhotoStore);
  const app = await buildApp({ logger: false, rateLimitMax: 0, serveStatic: false, db: createDb(null), cache: createCache(null), photos: store });
  const user = (await json(app, 'POST', '/api/subscriptions', { name: 'Cloud', preferences: { budget: 2, minutes: 1440 } })).body;
  const quest = (await json(app, 'GET', `/api/users/${user.id}/quests/today`)).body.quests[0];
  await json(app, 'POST', `/api/users/${user.id}/quests/${quest.id}/complete`);

  const upload = async (bytes) => {
    const form = new FormData();
    form.append('photo', new Blob([bytes], { type: 'image/png' }), 'p.png');
    const req = new Request('http://x', { method: 'POST', body: form });
    const res = await sessionInject(app)({ method: 'POST', url: `/api/users/${user.id}/quests/${quest.id}/photo`, headers: { 'content-type': req.headers.get('content-type') }, payload: Buffer.from(await req.arrayBuffer()) });
    return { status: res.statusCode, body: res.json() };
  };
  const img = (c) => sharp({ create: { width: 900, height: 600, channels: 3, background: c } }).png().toBuffer();

  const first = await upload(await img('#ff0000'));
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(s3.objects.size, 2, 'full and thumb stored');
  assert.ok([...s3.objects.keys()].every((k) => k.startsWith(`/quest-photos/${user.id}/`)));

  const got = await sessionInject(app)({ method: 'GET', url: first.body.photo.thumb });
  assert.equal(got.statusCode, 200);
  assert.equal((await sharp(got.rawPayload).metadata()).format, 'webp');

  const second = await upload(await img('#00ff00'));
  assert.equal(second.status, 200);
  assert.equal(s3.objects.size, 2, 'the first photo was deleted');
  assert.equal((await sessionInject(app)({ method: 'GET', url: first.body.photo.full })).statusCode, 404);
  assert.ok(s3.seen.every((r) => r.auth.startsWith('AWS4-HMAC-SHA256')));

  await app.close();
  s3.server.close();
});

test('S3 photo store refuses to start with missing settings', () => {
  assert.throws(() => createPhotoStore({ PHOTO_S3_BUCKET: 'b' }), /PHOTO_S3_ENDPOINT/);
});
