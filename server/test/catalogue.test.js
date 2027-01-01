// Catalogue coverage and the capacity estimate behind the plan warning.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/store/db.js';
import { createCache } from '../src/store/cache.js';
import { sessionInject } from './sessions.js';
import { QUESTS } from '../src/data/quests.js';
import { dailyCapacity, normalisePreferences } from '../src/engine/recommend.js';

// The answers the quiz actually offers.
const QUIZ = {
  minutes: [15, 60, 240, 720],
  budget: [0, 1, 2],
  setting: ['indoor', 'outdoor', 'either'],
  social: ['solo', 'either', 'group'],
};

function* everyProfile() {
  for (const minutes of QUIZ.minutes) for (const budget of QUIZ.budget)
    for (const setting of QUIZ.setting) for (const social of QUIZ.social) yield { minutes, budget, setting, social };
}

test('every quiz answer combination supports the free plan', () => {
  for (const p of everyProfile()) {
    const cap = dailyCapacity(normalisePreferences(p));
    assert.ok(cap.perDay >= 1, `${JSON.stringify(p)} sustains only ${cap.perDay} a day`);
  }
});

test('15-minute profiles have real choice', () => {
  for (const p of everyProfile()) {
    if (p.minutes !== 15) continue;
    const { baseQuests } = dailyCapacity(normalisePreferences(p));
    assert.ok(baseQuests >= 20, `${JSON.stringify(p)} fits only ${baseQuests} base quests`);
  }
});

test('quest ids are unique and text has no unfilled template variables', () => {
  assert.equal(new Set(QUESTS.map((q) => q.id)).size, QUESTS.length);
  for (const q of QUESTS) assert.doesNotMatch(`${q.title} ${q.description}`, /[{}]/, q.id);
});

test('the capacity estimate matches what an Explorer user actually gets', async () => {
  let clock = new Date('2026-12-02T12:00:00Z');
  const app = await buildApp({ logger: false, rateLimitMax: 0, serveStatic: false, now: () => clock, db: createDb(null), cache: createCache(null) });
  try {
    const prefs = { minutes: 15, budget: 0, setting: 'outdoor', social: 'solo' }; // the thinnest profile
    const preview = (await sessionInject(app)({ method: 'POST', url: '/api/recommendations', payload: { preferences: prefs, count: 1 } })).json();
    const estimate = preview.capacity.perDay;
    assert.ok(estimate < 5, 'thin enough that Explorer gets a warning');

    const user = (await sessionInject(app)({ method: 'POST', url: '/api/subscriptions', payload: { name: 'x', plan: 'explorer', preferences: prefs } })).json();
    let total = 0;
    for (let d = 0; d < 60; d++) {
      const t = (await sessionInject(app)({ method: 'GET', url: `/api/users/${user.id}/quests/today` })).json();
      if (d === 0) assert.equal(t.capacity.perDay, estimate);
      if (d >= 30) total += t.quests.length;
      for (const q of t.quests) await sessionInject(app)({ method: 'POST', url: `/api/users/${user.id}/quests/${q.id}/complete` });
      clock = new Date(clock.getTime() + 86_400_000);
    }
    const actual = total / 30;
    assert.ok(Math.abs(actual - estimate) <= 0.5, `estimate ${estimate}/day, actual ${actual.toFixed(2)}/day`);
  } finally {
    await app.close();
  }
});
