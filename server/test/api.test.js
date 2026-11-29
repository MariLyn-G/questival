import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { recommend, normalisePreferences } from '../src/engine/recommend.js';

const app = await buildApp({ logger: false, rateLimitMax: 0, serveStatic: false });
test.after(() => app.close());

const json = async (method, url, payload) => {
  const res = await app.inject({ method, url, payload });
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
    email: 'ana@example.test',
    preferences: { interests: ['creative', 'social'], traits: ['curious'], budget: 2, minutes: 240, delivery: 'app+letters' },
  });
  assert.equal(sub.status, 201);
  assert.equal(sub.body.preferences.delivery, 'app+letters');
  const id = sub.body.id;

  const badDelivery = await json('PUT', `/api/users/${id}/preferences`, { delivery: 'pigeon' });
  assert.equal(badDelivery.status, 400);

  const dup = await json('POST', '/api/subscriptions', { name: 'Ana2', email: 'ana@example.test' });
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
  assert.ok(!three.body.quests.some((q) => q.id === qid), 'completed quest is not re-suggested');

  const rr = await json('POST', `/api/users/${id}/quests/reroll`);
  assert.equal(rr.status, 200);
  assert.equal(rr.body.rerollsLeft, 2);
  assert.notDeepEqual(rr.body.quests.map((q) => q.id), three.body.quests.map((q) => q.id));

  const hist = await json('GET', `/api/users/${id}/history`);
  assert.equal(hist.body.length, 1);
  assert.equal(hist.body[0].questId, qid);
});
