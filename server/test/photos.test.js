import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/store/db.js';
import { createCache } from '../src/store/cache.js';
import { createPhotoStore } from '../src/store/photos.js';
import { sessionInject } from './sessions.js';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'questival-photos-'));
const app = await buildApp({
  logger: false, rateLimitMax: 0, serveStatic: false, db: createDb(null), cache: createCache(null), photos: createPhotoStore({ PHOTO_DIR: dir }),
});
test.after(async () => {
  await app.close();
  await fs.rm(dir, { recursive: true, force: true });
});

const json = async (method, url, payload) => {
  const res = await sessionInject(app)({ method, url, payload });
  return { status: res.statusCode, body: res.json() };
};

// Builds a real multipart/form-data body the way a browser would.
async function upload(url, bytes, { filename = 'photo.jpg', type = 'image/jpeg' } = {}) {
  const form = new FormData();
  form.append('photo', new Blob([bytes], { type }), filename);
  const req = new Request('http://x', { method: 'POST', body: form });
  const res = await sessionInject(app)({
    method: 'POST', url, headers: { 'content-type': req.headers.get('content-type') }, payload: Buffer.from(await req.arrayBuffer()),
  });
  return { status: res.statusCode, body: res.json() };
}

// A 3000x2000 phone-style JPEG, stored rotated (EXIF orientation 6 = shown
// rotated 90 degrees), with camera metadata that must not survive.
const phonePhoto = () => sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#6b4bff' } })
  .jpeg()
  .withExif({ IFD0: { Make: 'TestCam', Model: 'Phone 9', Copyright: 'home address here' } })
  .withMetadata({ orientation: 6 })
  .toBuffer();

async function userWithCompletedQuest() {
  const user = (await json('POST', '/api/subscriptions', { name: 'Photo', preferences: { budget: 2, minutes: 1440 } })).body;
  const quest = (await json('GET', `/api/users/${user.id}/quests/today`)).body.quests[0];
  return { user, quest };
}

test('the test image really has EXIF and a rotation flag', async () => {
  const meta = await sharp(await phonePhoto()).metadata();
  assert.ok(meta.exif, 'has EXIF');
  assert.equal(meta.orientation, 6);
});

test('a photo can only be added after completing the quest', async () => {
  const { user, quest } = await userWithCompletedQuest();
  const r = await upload(`/api/users/${user.id}/quests/${quest.id}/photo`, await phonePhoto());
  assert.equal(r.status, 409);
});

test('upload is resized, rotated upright and stripped of metadata', async () => {
  const { user, quest } = await userWithCompletedQuest();
  await json('POST', `/api/users/${user.id}/quests/${quest.id}/complete`, { note: 'With a photo' });
  const r = await upload(`/api/users/${user.id}/quests/${quest.id}/photo`, await phonePhoto());
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const full = await sessionInject(app)({ method: 'GET', url: r.body.photo.full });
  assert.equal(full.statusCode, 200);
  assert.equal(full.headers['content-type'], 'image/webp');
  assert.match(full.headers['cache-control'], /private/);
  const meta = await sharp(full.rawPayload).metadata();
  assert.equal(meta.format, 'webp');
  assert.deepEqual([meta.width, meta.height], [1067, 1600], 'portrait after applying the rotation, max 1600 px');
  assert.equal(meta.exif, undefined, 'no EXIF');
  assert.equal(meta.orientation, undefined, 'no orientation flag left to apply twice');

  const thumb = await sharp((await sessionInject(app)({ method: 'GET', url: r.body.photo.thumb })).rawPayload).metadata();
  assert.ok(Math.max(thumb.width, thumb.height) <= 400);

  const hist = await json('GET', `/api/users/${user.id}/history`);
  assert.deepEqual(hist.body[0].photo, r.body.photo);
  assert.equal(hist.body[0].note, 'With a photo');
});

test('a second upload replaces the first and deletes it', async () => {
  const { user, quest } = await userWithCompletedQuest();
  await json('POST', `/api/users/${user.id}/quests/${quest.id}/complete`);
  const first = await upload(`/api/users/${user.id}/quests/${quest.id}/photo`, await phonePhoto());
  const second = await upload(`/api/users/${user.id}/quests/${quest.id}/photo`, await sharp({ create: { width: 800, height: 800, channels: 3, background: '#c6ff3d' } }).png().toBuffer(), { filename: 'b.png', type: 'image/png' });
  assert.equal(second.status, 200);
  assert.equal((await sessionInject(app)({ method: 'GET', url: first.body.photo.full })).statusCode, 404);
  assert.equal((await sessionInject(app)({ method: 'GET', url: second.body.photo.full })).statusCode, 200);
  const files = await fs.readdir(path.join(dir, user.id));
  assert.equal(files.length, 2, 'only the new full and thumb files remain');
});

test('files that are not images are refused', async () => {
  const { user, quest } = await userWithCompletedQuest();
  await json('POST', `/api/users/${user.id}/quests/${quest.id}/complete`);
  const url = `/api/users/${user.id}/quests/${quest.id}/photo`;
  const text = await upload(url, Buffer.from('<script>alert(1)</script>'), { filename: 'x.jpg', type: 'image/jpeg' });
  assert.equal(text.status, 415);
  const svg = await upload(url, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'), { filename: 'x.svg', type: 'image/svg+xml' });
  assert.equal(svg.status, 415, 'SVG can carry scripts, so it is not accepted');
});

test('uploads over 8 MB are refused', async () => {
  const { user, quest } = await userWithCompletedQuest();
  await json('POST', `/api/users/${user.id}/quests/${quest.id}/complete`);
  const r = await upload(`/api/users/${user.id}/quests/${quest.id}/photo`, Buffer.alloc(9 * 1024 * 1024, 1));
  assert.equal(r.status, 413);
});

test('a photo is only served under its owner', async () => {
  const a = await userWithCompletedQuest();
  await json('POST', `/api/users/${a.user.id}/quests/${a.quest.id}/complete`);
  const { body } = await upload(`/api/users/${a.user.id}/quests/${a.quest.id}/photo`, await phonePhoto());
  const photoId = body.photo.full.split('/').pop();
  const b = await userWithCompletedQuest();
  assert.equal((await sessionInject(app)({ method: 'GET', url: `/api/users/${b.user.id}/photos/${photoId}` })).statusCode, 404);
  assert.equal((await sessionInject(app)({ method: 'GET', url: `/api/users/${a.user.id}/photos/..%2F..%2Fetc%2Fpasswd` })).statusCode, 400);
});
