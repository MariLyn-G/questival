import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp, parseTrustProxy } from '../src/app.js';
import { recommend, normalisePreferences } from '../src/engine/recommend.js';
import { createCache } from '../src/store/cache.js';
import { sessionInject } from './sessions.js';

const app = await buildApp({ logger: false, rateLimitMax: 0, serveStatic: false });
test.after(() => app.close());

// Unique per run, so the suite can be re-run against the same database.
const email = `ana+${Date.now()}@example.test`;

const json = async (method, url, payload) => {
  const res = await sessionInject(app)({ method, url, payload });
  return { status: res.statusCode, body: res.json() };
};

test('engine respects hard constraints', () => {
  const prefs = normalisePreferences({ budget: 0, minutes: 30, social: 'solo', setting: 'indoor' });
  const quests = recommend(prefs, { seed: 'x', count: 5 });
  assert.ok(quests.length > 0);
  for (const q of quests) {
    assert.equal(q.budget, 0);
    assert.ok(q.minutes <= 37.5);
    assert.notEqual(q.social, 'group');
    assert.notEqual(q.setting, 'outdoor');
  }
});

test('engine is deterministic per seed and favours interests', () => {
  const prefs = normalisePreferences({ interests: ['food'], traits: ['foodie'], budget: 2, minutes: 180 });
  const a = recommend(prefs, { seed: 's', count: 3 });
  const b = recommend(prefs, { seed: 's', count: 3 });
  assert.deepEqual(a.map((q) => q.id), b.map((q) => q.id));
  assert.equal(a[0].category, 'food');
});

test('anonymous preview', async () => {
  const r = await json('POST', '/api/recommendations', { preferences: { interests: ['outdoors'] }, count: 3 });
  assert.equal(r.status, 200);
  assert.equal(r.body.quests.length, 3);
});

test('validation rejects bad input', async () => {
  const r = await json('POST', '/api/subscriptions', { name: '', preferences: { energy: 9 } });
  assert.equal(r.status, 400);
  const u = await json('GET', '/api/users/not-a-uuid');
  assert.equal(u.status, 400);
});

test('subscribe, daily quests, complete, reroll, plan change', async () => {
  const sub = await json('POST', '/api/subscriptions', {
    name: 'Ana',
    email,
    preferences: { interests: ['creative', 'social'], traits: ['curious'], budget: 2, minutes: 240, delivery: 'app+letters' },
  });
  assert.equal(sub.status, 201);
  assert.equal(sub.body.preferences.delivery, 'app+letters');
  const id = sub.body.id;

  const badDelivery = await json('PUT', `/api/users/${id}/preferences`, { delivery: 'pigeon' });
  assert.equal(badDelivery.status, 400);

  const dup = await json('POST', '/api/subscriptions', { name: 'Ana2', email });
  assert.equal(dup.status, 409);

  const today = await json('GET', `/api/users/${id}/quests/today`);
  assert.equal(today.body.quests.length, 1); // free plan
  const again = await json('GET', `/api/users/${id}/quests/today`);
  assert.deepEqual(again.body.quests.map((q) => q.id), today.body.quests.map((q) => q.id));

  const noReroll = await json('POST', `/api/users/${id}/quests/reroll`);
  assert.equal(noReroll.status, 403);

  const qid = today.body.quests[0].id;
  const done = await json('POST', `/api/users/${id}/quests/${qid}/complete`);
  assert.equal(done.status, 200);
  assert.ok(done.body.xpEarned > 0);
  assert.equal(done.body.user.streak, 1);
  const twice = await json('POST', `/api/users/${id}/quests/${qid}/complete`);
  assert.equal(twice.body.xpEarned, 0);

  const notToday = await json('POST', `/api/users/${id}/quests/zzz/complete`);
  assert.equal(notToday.status, 400);

  const up = await json('PUT', `/api/users/${id}/plan`, { plan: 'explorer' });
  assert.equal(up.body.plan, 'explorer');
  const three = await json('GET', `/api/users/${id}/quests/today`);
  assert.equal(three.body.quests.length, 3);
  // Today's completed quest stays on the list as done; the other two are new.
  assert.deepEqual(three.body.quests.filter((q) => q.completed).map((q) => q.id), [qid]);

  const rr = await json('POST', `/api/users/${id}/quests/reroll`);
  assert.equal(rr.status, 200);
  assert.equal(rr.body.rerollsLeft, 2);
  assert.notDeepEqual(rr.body.quests.map((q) => q.id), three.body.quests.map((q) => q.id));

  const hist = await json('GET', `/api/users/${id}/history`);
  assert.equal(hist.body.length, 1);
  assert.equal(hist.body[0].questId, qid);
});

const subscribe = async (plan = 'free') => {
  const r = await json('POST', '/api/subscriptions', { name: 'Farmer', plan, preferences: { interests: ['food'], budget: 2, minutes: 1440 } });
  return r.body.id;
};
const openQuest = async (id) => (await json('GET', `/api/users/${id}/quests/today`)).body.quests.find((q) => !q.completed);

test('changing preferences does not reset the daily quest limit', async () => {
  const id = await subscribe();
  const first = await openQuest(id);
  assert.equal((await json('POST', `/api/users/${id}/quests/${first.id}/complete`)).status, 200);

  await json('PUT', `/api/users/${id}/preferences`, { interests: ['food'], budget: 2, minutes: 1440, energy: 3 });
  const today = await json('GET', `/api/users/${id}/quests/today`);
  assert.deepEqual(today.body.quests.map((q) => q.id), [first.id], 'free plan still shows only the completed quest');

  const xpBefore = (await json('GET', `/api/users/${id}`)).body.xp;
  // Even a quest that somehow got onto the list can't be completed past the limit.
  const other = (await json('POST', '/api/recommendations', { preferences: { interests: ['outdoors'] }, count: 1 })).body.quests[0];
  const r = await json('POST', `/api/users/${id}/quests/${other.id}/complete`);
  assert.ok([400, 403].includes(r.status));
  assert.equal((await json('GET', `/api/users/${id}`)).body.xp, xpBefore);
});

test('plan changes keep the reroll count and completions', async () => {
  const id = await subscribe('explorer');
  for (let i = 0; i < 3; i++) assert.equal((await json('POST', `/api/users/${id}/quests/reroll`)).status, 200);
  assert.equal((await json('POST', `/api/users/${id}/quests/reroll`)).status, 403);

  await json('PUT', `/api/users/${id}/plan`, { plan: 'free' });
  await json('PUT', `/api/users/${id}/plan`, { plan: 'explorer' });
  assert.equal((await json('POST', `/api/users/${id}/quests/reroll`)).status, 403, 'plan cycling does not refill rerolls');

  let completed = 0;
  for (let i = 0; i < 6; i++) {
    const q = await openQuest(id);
    if (!q) break;
    if ((await json('POST', `/api/users/${id}/quests/${q.id}/complete`)).status === 200) completed++;
    await json('PUT', `/api/users/${id}/preferences`, { interests: ['food'], budget: 2, minutes: 1440, energy: (i % 3) + 1 });
  }
  assert.equal(completed, 3, 'explorer completes at most 3 quests a day');
});

test('X-Forwarded-For is ignored unless a proxy is trusted', async () => {
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy('1'), 1);
  assert.throws(() => parseTrustProxy('true'));

  // Own in-memory counter, so a shared Redis from an earlier run can't skew it.
  const limited = await buildApp({ logger: false, rateLimitMax: 3, serveStatic: false, trustProxy: false, cache: createCache(null) });
  try {
    const codes = [];
    for (let i = 0; i < 5; i++) {
      const r = await limited.inject({ method: 'GET', url: '/api/plans', headers: { 'x-forwarded-for': `10.0.0.${i}` } });
      codes.push(r.statusCode);
    }
    assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  } finally {
    await limited.close();
  }
});

test('errors reach the client as { error: message }', async () => {
  const r = await json('POST', '/api/auth/verify', { token: 'x'.repeat(30) });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /sign-in link has expired/);
});
