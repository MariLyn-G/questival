// Crews: ongoing groups with a shared streak, history and photo album.
// Uses DATABASE_URL when set, so CI covers both stores.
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
import { weeklyStreak } from '../src/engine/recommend.js';
import { sessionInject } from './sessions.js';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'questival-crews-'));
let clock = new Date('2026-12-02T12:00:00Z'); // a Wednesday
const db = createDb();
const app = await buildApp({
  logger: false, rateLimitMax: 0, serveStatic: false, now: () => clock, db, cache: createCache(null), weather: null,
  photos: createPhotoStore({ PHOTO_DIR: dir }), appUrl: 'https://quests.example', billing: null,
});
test.after(async () => { await app.close(); await fs.rm(dir, { recursive: true, force: true }); });

const inject = sessionInject(app);
const call = async (as, method, url, payload) => {
  const res = await inject({ as: as?.id, method, url: `/api${url}`, payload });
  return { status: res.statusCode, body: res.headers['content-type']?.includes('json') ? res.json() : res.rawPayload, headers: res.headers };
};
const ok = async (...args) => { const r = await call(...args); assert.equal(r.status, 200, `${args[1]} ${args[2]}: ${JSON.stringify(r.body)}`); return r.body; };
const person = async (name, plan = 'free') => (await inject({ method: 'POST', url: '/api/subscriptions', payload: {
  name, plan, preferences: { interests: ['social', 'food'], social: 'group', budget: 2, minutes: 1440 },
} })).json();
const codeOf = (crew) => new URL(crew.inviteUrl).searchParams.get('crew');
const newCrew = async (payer, ...others) => {
  const crew = await ok(payer, 'POST', `/users/${payer.id}/crews`, { name: 'The Lot' });
  for (const o of others) await ok(o, 'POST', `/crews/join/${codeOf(crew)}`);
  return crew;
};
const openQuest = async (u) => (await ok(u, 'GET', `/users/${u.id}/quests/today`)).quests.find((q) => q.social !== 'solo' && !q.completed);
const startQuest = async (u, crew) => {
  const q = await openQuest(u);
  return (await ok(u, 'POST', `/crews/${crew.id}/quests/${q.id}`)).quests[0];
};
const finish = (u, q) => ok(u, 'POST', `/groups/${q.code}/complete`, {});
const upload = async (u, questId) => {
  const form = new FormData();
  form.append('photo', new Blob([await sharp({ create: { width: 60, height: 60, channels: 3, background: '#6b4bff' } }).png().toBuffer()], { type: 'image/png' }), 'p.png');
  const req = new Request('http://x', { method: 'POST', body: form });
  const res = await inject({ as: u.id, method: 'POST', url: `/api/users/${u.id}/quests/${questId}/photo`, headers: { 'content-type': req.headers.get('content-type') }, payload: Buffer.from(await req.arrayBuffer()) });
  assert.equal(res.statusCode, 200);
};
const photoPath = (p) => p.full.replace('/api', '');

test('weekly streak: the running week is optional, a gap ends it', () => {
  assert.equal(weeklyStreak([], '2026-12-02'), 0);
  assert.equal(weeklyStreak(['2026-11-30', '2026-11-23', '2026-11-09'], '2026-12-02'), 2);
  assert.equal(weeklyStreak(['2026-11-23'], '2026-12-06'), 1, 'last week, this one still open');
  assert.equal(weeklyStreak(['2026-11-23'], '2026-12-07'), 0);
});

test('starting needs a paid plan, joining is free, the preview names nobody', async () => {
  const [ann, bo] = [await person('Ann', 'explorer'), await person('Bo')];
  assert.equal((await call(bo, 'POST', `/users/${bo.id}/crews`, { name: 'x' })).status, 403);
  assert.equal((await call(ann, 'POST', `/users/${ann.id}/crews`, { name: '   ' })).status, 400);
  const crew = await newCrew(ann);
  const preview = (await call(null, 'GET', `/crews/join/${codeOf(crew)}`)).body;
  assert.deepEqual(preview, { name: 'The Lot', size: 1, max: 8, isMember: false });
  assert.equal((await call(null, 'POST', `/crews/join/${codeOf(crew)}`)).status, 401);
  assert.equal((await call(bo, 'GET', `/crews/${crew.id}`)).status, 404, 'not a member yet');
  const joined = await ok(bo, 'POST', `/crews/join/${codeOf(crew)}`);
  assert.deepEqual(joined.members, [{ name: 'Ann', you: false, manager: true }, { name: 'Bo', you: true, manager: false }]);
  assert.equal((await ok(bo, 'POST', `/crews/join/${codeOf(crew)}`)).members.length, 2, 'joining twice is harmless');
});

test('limits hold when people join or start at the same moment', async () => {
  const payer = await person('P', 'explorer');
  const crew = await newCrew(payer);
  const crowd = await Promise.all(Array.from({ length: 9 }, (_, i) => person(`C${i}`)));
  const joins = await Promise.all(crowd.map((u) => call(u, 'POST', `/crews/join/${codeOf(crew)}`)));
  assert.equal(joins.filter((r) => r.status === 200).length, 7);
  assert.equal(joins.filter((r) => r.status === 409).length, 2);
  const made = await Promise.all(Array.from({ length: 6 }, () => call(payer, 'POST', `/users/${payer.id}/crews`, { name: 'n' })));
  assert.equal(made.filter((r) => r.status === 200).length, 4, 'five in all');
  const inCrew = crowd.filter((_, i) => joins[i].status === 200).slice(0, 2);
  const quests = await Promise.all(inCrew.map(openQuest));
  const started = await Promise.all(inCrew.map((u, i) => call(u, 'POST', `/crews/${crew.id}/quests/${quests[i].id}`)));
  assert.deepEqual(started.map((r) => r.status).sort(), [200, 409], 'one crew quest a day');
});

test('a quest two members finish counts for the week, and its XP only once', async () => {
  const [ann, bo, cy] = [await person('Ann', 'explorer'), await person('Bo'), await person('Cy')];
  const crew = await newCrew(ann, bo);
  const q = await startQuest(bo, crew); // a free member may pick
  const late = await ok(cy, 'POST', `/crews/join/${codeOf(crew)}`);
  assert.ok(late.quests[0].mine, 'someone who joins is in on the open quest');
  assert.equal((await call(cy, 'GET', `/groups/${q.code}`)).status, 404, 'a crew quest has no invite link of its own');
  assert.deepEqual(await ok(ann, 'GET', `/users/${ann.id}/groups`), [], 'and isn\'t listed as a one-time group');

  const done = await ok(ann, 'POST', `/groups/${q.code}/complete`, {});
  assert.equal(done.xpEarned, q.quest.xp + 10);
  assert.equal((await ok(ann, 'GET', `/crews/${crew.id}`)).streak, 0, 'one person is not together');
  await ok(bo, 'POST', `/users/${bo.id}/quests/${q.quest.id}/complete`); // from their own list
  const view = await ok(ann, 'GET', `/crews/${crew.id}`);
  assert.equal(view.streak, 1);
  assert.equal(view.weekDone, true);

  clock = new Date('2026-12-03T12:00:00Z');
  const again = await ok(ann, 'POST', `/groups/${q.code}/complete`, {});
  assert.deepEqual([again.xpEarned, again.alreadyDone], [0, true], 'not again on the next day');

  clock = new Date('2026-12-09T12:00:00Z');
  const q2 = await startQuest(ann, crew);
  await finish(ann, q2);
  await finish(cy, q2);
  await ok(cy, 'DELETE', `/crews/${crew.id}/members/me`);
  const next = await ok(ann, 'GET', `/crews/${crew.id}`);
  assert.equal(next.streak, 2, 'the streak outlives a member');
  assert.equal(next.quests.length, 2);
  clock = new Date('2026-12-22T12:00:00Z');
  assert.equal((await ok(ann, 'GET', `/crews/${crew.id}`)).streak, 0);
  clock = new Date('2026-12-02T12:00:00Z');
});

test('album: only shared photos, only for members, and they can be taken back', async () => {
  const [ann, bo, eve] = [await person('Ann', 'explorer'), await person('Bo'), await person('Eve')];
  const crew = await newCrew(ann, bo);
  const q = await startQuest(ann, crew);
  const album = `/crews/${crew.id}/album/${q.code}`;
  assert.equal((await call(bo, 'PUT', album)).status, 409, 'nothing to share yet');
  await finish(bo, q);
  await upload(bo, q.quest.id);
  let seen = (await ok(ann, 'GET', `/crews/${crew.id}`)).quests[0];
  assert.deepEqual(seen.photos, [], 'uploading doesn\'t share');
  assert.equal((await ok(bo, 'GET', `/crews/${crew.id}`)).quests[0].mine.photo, 'private');
  const privateId = (await ok(bo, 'GET', `/users/${bo.id}/history`))[0].photo.full.split('/').at(-1);
  assert.equal((await call(ann, 'GET', `/crews/${crew.id}/photos/${privateId}`)).status, 404);

  await ok(bo, 'PUT', album);
  seen = (await ok(ann, 'GET', `/crews/${crew.id}`)).quests[0];
  assert.equal(seen.photos[0].by, 'Bo');
  const img = await call(ann, 'GET', photoPath(seen.photos[0]));
  assert.equal(img.headers['content-type'], 'image/webp');
  assert.match(img.headers['cache-control'], /^private, max-age=300$/);
  assert.equal((await call(eve, 'GET', photoPath(seen.photos[0]))).status, 404);
  assert.equal((await call(null, 'GET', photoPath(seen.photos[0]))).status, 401);
  assert.equal((await call(eve, 'PUT', album)).status, 404);
  const other = await newCrew(eve.plan === 'free' ? await person('Zed', 'explorer') : eve, eve);
  assert.equal((await call(eve, 'GET', `/crews/${other.id}/photos/${privateId}`)).status, 404, 'not through another crew either');
  assert.equal((await call(eve, 'PUT', `/crews/${other.id}/album/${q.code}`)).status, 404);

  await upload(bo, q.quest.id);
  assert.deepEqual((await ok(ann, 'GET', `/crews/${crew.id}`)).quests[0].photos, [], 'a replacement is private again');
  await ok(bo, 'PUT', album);
  assert.equal((await ok(ann, 'GET', `/crews/${crew.id}`)).quests[0].photos.length, 1);
  await ok(bo, 'DELETE', album);
  assert.deepEqual((await ok(ann, 'GET', `/crews/${crew.id}`)).quests[0].photos, []);
  assert.ok((await ok(bo, 'GET', `/users/${bo.id}/history`))[0].photo, 'still in their own log');
});

test('without a paying member the crew is paused, not lost', async () => {
  const [ann, bo] = [await person('Ann', 'explorer'), await person('Bo')];
  const crew = await newCrew(ann, bo);
  const q = await startQuest(ann, crew);
  await finish(ann, q);
  await finish(bo, q);
  await upload(bo, q.quest.id);
  await ok(bo, 'PUT', `/crews/${crew.id}/album/${q.code}`);
  const shared = (await ok(ann, 'GET', `/crews/${crew.id}`)).quests[0].photos[0];

  await ok(ann, 'PUT', `/users/${ann.id}/plan`, { plan: 'free' });
  const paused = await ok(ann, 'GET', `/crews/${crew.id}`);
  assert.equal(paused.active, false);
  assert.equal(paused.streak, 1);
  assert.deepEqual(paused.quests[0].photos, []);
  assert.equal((await call(ann, 'GET', photoPath(shared))).status, 403);
  assert.equal((await call(bo, 'GET', photoPath(shared))).status, 200, 'your own photo stays yours');
  clock = new Date('2026-12-03T12:00:00Z');
  assert.equal((await call(ann, 'POST', `/crews/${crew.id}/quests/${(await openQuest(ann)).id}`)).status, 403);

  await ok(bo, 'PUT', `/users/${bo.id}/plan`, { plan: 'explorer' });
  assert.equal((await ok(ann, 'GET', `/crews/${crew.id}`)).quests[0].photos.length, 1, 'any member can unlock it');
  await ok(bo, 'PUT', `/users/${bo.id}/plan`, { plan: 'free' });
  clock = new Date('2027-02-02T12:00:00Z');
  assert.deepEqual((await ok(ann, 'GET', `/crews/${crew.id}`)).quests, [], 'history is hidden');
  assert.equal((await ok(bo, 'GET', `/crews/${crew.id}`)).quests[0].photos.length, 1, 'except your own photos');
  assert.deepEqual((await ok(bo, 'DELETE', `/crews/${crew.id}/album/${q.code}`)).quests, []);
  clock = new Date('2026-12-02T12:00:00Z');
});

test('the manager removes people and resets the link; the role passes on', async () => {
  const [ann, bo, cy] = [await person('Ann', 'explorer'), await person('Bo'), await person('Cy')];
  const crew = await newCrew(ann, bo, cy);
  const view = await ok(ann, 'GET', `/crews/${crew.id}`);
  assert.equal((await ok(bo, 'GET', `/crews/${crew.id}`)).members[0].id, undefined);
  assert.equal((await call(bo, 'POST', `/crews/${crew.id}/link`)).status, 403);
  assert.equal((await call(bo, 'DELETE', `/crews/${crew.id}/members/${cy.id}`)).status, 403);
  await ok(ann, 'DELETE', `/crews/${crew.id}/members/${view.members.find((m) => m.name === 'Cy').id}`);
  assert.equal((await call(cy, 'GET', `/crews/${crew.id}`)).status, 404);
  assert.equal((await call(cy, 'POST', `/crews/join/${codeOf(crew)}`)).status, 404, 'the old link is dead');
  await ok(ann, 'DELETE', `/crews/${crew.id}/members/me`);
  assert.equal((await ok(bo, 'GET', `/crews/${crew.id}`)).isManager, true);
  await ok(bo, 'DELETE', `/crews/${crew.id}/members/me`);
  assert.equal(await db.getCrew(crew.id), null, 'nobody left');
});

test('deleting an account takes its photos out of the album', async () => {
  const [ann, bo] = [await person('Ann', 'explorer'), await person('Bo')];
  const crew = await newCrew(ann, bo);
  const q = await startQuest(bo, crew);
  await finish(ann, q);
  await finish(bo, q);
  await upload(bo, q.quest.id);
  await ok(bo, 'PUT', `/crews/${crew.id}/album/${q.code}`);
  const shared = (await ok(ann, 'GET', `/crews/${crew.id}`)).quests[0].photos[0];
  await ok(bo, 'DELETE', `/users/${bo.id}`);
  const left = await ok(ann, 'GET', `/crews/${crew.id}`);
  assert.deepEqual(left.members.map((m) => m.name), ['Ann']);
  assert.deepEqual(left.quests[0].photos, []);
  assert.equal(left.quests[0].startedBy, null);
  assert.equal(left.streak, 1);
  assert.equal((await call(ann, 'GET', photoPath(shared))).status, 404);
  await ok(ann, 'DELETE', `/users/${ann.id}`);
  assert.equal(await db.getCrew(crew.id), null);
});

test('members who leave at the same moment leave no empty crew behind', async () => {
  const [ann, bo] = [await person('Ann', 'explorer'), await person('Bo')];
  const crew = await newCrew(ann, bo);
  await startQuest(ann, crew);
  await Promise.all([ok(ann, 'DELETE', `/users/${ann.id}`), ok(bo, 'DELETE', `/crews/${crew.id}/members/me`)]);
  assert.equal(await db.getCrew(crew.id), null);
});
