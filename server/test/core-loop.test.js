// Time zones, quest repeats, streak protection and completion notes.
// The clock is controlled so a test can walk through days and weeks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/store/db.js';
import { createCache } from '../src/store/cache.js';
import { sessionInject } from './sessions.js';
import { FREEZE_BANK_MAX, currentStreak, nextDayStart, nextStreak, todayKey, weekStart, weeklyReward } from '../src/engine/recommend.js';

let clock = new Date('2026-12-02T12:00:00Z');
// Always in-memory, so these tests can move the clock freely even when the
// suite runs against Postgres in CI.
const app = await buildApp({
  logger: false, rateLimitMax: 0, serveStatic: false, now: () => clock, db: createDb(null), cache: createCache(null),
});
test.after(() => app.close());

const call = async (method, url, payload) => {
  const res = await sessionInject(app)({ method, url, payload });
  return { status: res.statusCode, body: res.json() };
};
const at = (iso) => { clock = new Date(iso); };
const addDays = (n) => { clock = new Date(clock.getTime() + n * 86_400_000); };
const subscribe = async (extra = {}) => (await call('POST', '/api/subscriptions', {
  name: 'Tester', preferences: { interests: ['food'], budget: 2, minutes: 1440 }, ...extra,
})).body;
const today = (id) => call('GET', `/api/users/${id}/quests/today`);
const completeFirstOpen = async (id, note) => {
  const q = (await today(id)).body.quests.find((x) => !x.completed);
  assert.ok(q, 'there is an open quest');
  const r = await call('POST', `/api/users/${id}/quests/${q.id}/complete`, note ? { note } : undefined);
  assert.equal(r.status, 200);
  return { quest: q, result: r.body };
};

test('day keys and next drop follow the user\'s time zone', () => {
  const t = new Date('2026-12-03T03:00:00Z'); // 22:00 on Dec 2 in New York
  assert.equal(todayKey(t), '2026-12-03');
  assert.equal(todayKey(t, 'America/New_York'), '2026-12-02');
  assert.equal(nextDayStart(t, 'America/New_York').toISOString(), '2026-12-03T05:00:00.000Z');
  // DST change: New York springs forward on 2027-03-14, midnight is still 05:00Z the night before.
  assert.equal(nextDayStart(new Date('2027-03-13T12:00:00Z'), 'America/New_York').toISOString(), '2027-03-14T05:00:00.000Z');
  assert.equal(nextDayStart(new Date('2027-03-14T12:00:00Z'), 'America/New_York').toISOString(), '2027-03-15T04:00:00.000Z');
});

test('a quest done in the evening counts for the user\'s local day', async () => {
  at('2026-12-03T03:00:00Z');
  const user = await subscribe({ timeZone: 'America/New_York' });
  assert.equal(user.timeZone, 'America/New_York');
  const t = await today(user.id);
  assert.equal(t.body.day, '2026-12-02');
  assert.equal(t.body.nextDayAt, '2026-12-03T05:00:00.000Z');
  await completeFirstOpen(user.id);
  const hist = await call('GET', `/api/users/${user.id}/history`);
  assert.equal(hist.body[0].day, '2026-12-02');
});

test('time zone is validated and can only change once a week', async () => {
  at('2026-12-02T12:00:00Z');
  const bad = await call('POST', '/api/subscriptions', { name: 'x', timeZone: 'Mars/Olympus' });
  assert.equal(bad.status, 400);

  const user = await subscribe();
  assert.equal(user.timeZone, 'UTC');
  assert.equal((await call('PUT', `/api/users/${user.id}/timezone`, { timeZone: 'Pacific/Kiritimati' })).status, 200);
  assert.equal((await call('PUT', `/api/users/${user.id}/timezone`, { timeZone: 'Etc/GMT+12' })).status, 429);
  addDays(7);
  assert.equal((await call('PUT', `/api/users/${user.id}/timezone`, { timeZone: 'Etc/GMT+12' })).status, 200);
});

const templateOf = (id) => id.split('.')[0];

test('quests repeat after a cooldown instead of running out', async () => {
  at('2026-12-02T12:00:00Z');
  // A narrow profile: only 12 base quests fit it.
  const user = await subscribe({ preferences: { budget: 1, minutes: 30, setting: 'indoor' } });
  const done = [];
  for (let day = 0; day < 90; day++) {
    const { quest } = await completeFirstOpen(user.id); // asserts there is one every day
    done.push(quest.id);
    addDays(1);
  }
  const distinct = new Set(done).size;
  assert.ok(distinct >= 40, `templates give variety (${distinct} distinct in 90 days)`);
  assert.ok(distinct < 90, 'and quests do repeat once they run out');
  for (let i = 0; i < done.length; i++) {
    assert.ok(!done.slice(i + 1, i + 7).includes(done[i]), `${done[i]} repeated within a week`);
    const t = templateOf(done[i]);
    assert.ok(!done.slice(i + 1, i + 3).some((id) => templateOf(id) === t), `two ${t} variants within 3 days`);
  }
});

test('repeated quests explain themselves', async () => {
  at('2026-12-02T12:00:00Z');
  const user = await subscribe({ preferences: { budget: 1, minutes: 30, setting: 'indoor' } });
  let reason = null;
  for (let day = 0; day < 120 && !reason; day++) {
    const q = (await today(user.id)).body.quests[0];
    reason = q.reasons.find((r) => /^Done \d+ days ago/.test(r)) ?? null;
    await completeFirstOpen(user.id);
    addDays(1);
  }
  assert.ok(reason, 'a repeat shows when it was last done');
});

test('a list never holds two variants of one template, and rerolls skip siblings', async () => {
  at('2026-12-02T12:00:00Z');
  const user = await subscribe({ plan: 'explorer', preferences: { interests: ['food', 'learning', 'creative'], budget: 2, minutes: 1440 } });
  for (let day = 0; day < 4; day++) {
    let t = (await today(user.id)).body;
    for (let r = 0; r <= 3; r++) { // Explorer has 3 rerolls a day
      const templates = t.quests.map((q) => templateOf(q.id));
      assert.equal(new Set(templates).size, templates.length, `duplicate template in ${templates}`);
      if (r === 3) break;
      const next = (await call('POST', `/api/users/${user.id}/quests/reroll`)).body;
      for (const q of next.quests) assert.ok(!templates.includes(templateOf(q.id)), `reroll brought back a sibling of ${q.id}`);
      t = next;
    }
    addDays(1);
  }
});

test('quest ids from before templates still resolve in history', async () => {
  const { QUEST_BY_ID } = await import('../src/data/quests.js');
  assert.match(QUEST_BY_ID.get('food-01').title, /^Cook a dish from /);
});

test('streak breaks on a missed day without protection', async () => {
  at('2026-12-02T12:00:00Z');
  const user = await subscribe();
  await completeFirstOpen(user.id);
  addDays(1);
  const { result } = await completeFirstOpen(user.id);
  assert.equal(result.user.streak, 2);
  addDays(2); // missed one day
  assert.equal((await call('GET', `/api/users/${user.id}`)).body.streak, 0, 'shown as broken before the next quest');
  assert.equal((await completeFirstOpen(user.id)).result.user.streak, 1);
});

test('paid plans forgive one missed day a week', async () => {
  at('2026-12-02T12:00:00Z');
  const user = await subscribe({ plan: 'explorer' });
  // A goal this week can't reach, so no freeze is banked and only the plan's cover counts.
  await call('PUT', `/api/users/${user.id}/settings`, { weeklyGoal: 7 });
  await completeFirstOpen(user.id); // day 1
  addDays(1);
  await completeFirstOpen(user.id); // day 2
  addDays(2); // missed day 3
  assert.equal((await call('GET', `/api/users/${user.id}`)).body.streak, 2, 'still shown while the freeze covers it');
  assert.equal((await completeFirstOpen(user.id)).result.user.streak, 3); // day 4
  addDays(2); // missed day 5, only 2 days after the last freeze
  assert.equal((await completeFirstOpen(user.id)).result.user.streak, 1);
});

test('streak rules', () => {
  const u = { streak: 5, lastCompletedDay: '2026-12-01', streakFreezeDay: null };
  const r = (streak, freezeDay = null, freezes = 0, usedFreezes = 0) => ({ streak, freezeDay, freezes, usedFreezes });
  assert.deepEqual(nextStreak(u, '2026-12-01'), r(5));
  assert.deepEqual(nextStreak(u, '2026-12-02'), r(6));
  assert.deepEqual(nextStreak(u, '2026-12-03'), r(1));
  assert.deepEqual(nextStreak(u, '2026-12-03', true), r(6, '2026-12-02'));
  assert.deepEqual(nextStreak(u, '2026-12-04', true), r(1));
  assert.equal(currentStreak(u, '2026-12-03'), 0);
  assert.equal(currentStreak(u, '2026-12-03', true), 5);
  assert.equal(currentStreak({ ...u, streakFreezeDay: '2026-11-28' }, '2026-12-03', true), 0);

  // Banked freezes cover missed days, after the plan's weekly cover.
  const banked = { ...u, streakFreezes: 2 };
  assert.deepEqual(nextStreak(banked, '2026-12-03'), r(6, null, 1, 1));
  assert.deepEqual(nextStreak(banked, '2026-12-04'), r(6, null, 0, 2));
  assert.deepEqual(nextStreak(banked, '2026-12-05'), r(1, null, 2));
  assert.deepEqual(nextStreak(banked, '2026-12-04', true), r(6, '2026-12-03', 1, 1));
  assert.equal(currentStreak(banked, '2026-12-04'), 5);
  assert.equal(currentStreak(banked, '2026-12-05'), 0);
});

test('weeks run Monday to Sunday and a goal banks one freeze a week', () => {
  assert.equal(weekStart('2026-12-02'), '2026-11-30'); // Wednesday
  assert.equal(weekStart('2026-11-30'), '2026-11-30'); // Monday
  assert.equal(weekStart('2026-12-06'), '2026-11-30'); // Sunday
  const u = { weeklyGoal: 3, goalWeek: null };
  assert.deepEqual(weeklyReward(u, '2026-12-02', 2, 0), { freezes: 0, goalWeek: null, goalReached: false });
  assert.deepEqual(weeklyReward(u, '2026-12-02', 3, 0), { freezes: 1, goalWeek: '2026-11-30', goalReached: true });
  assert.deepEqual(weeklyReward({ ...u, goalWeek: '2026-11-30' }, '2026-12-03', 4, 1), { freezes: 1, goalWeek: '2026-11-30', goalReached: false });
  assert.equal(weeklyReward(u, '2026-12-02', 3, FREEZE_BANK_MAX).freezes, FREEZE_BANK_MAX, 'the bank is capped');
});

test('meeting the weekly goal earns a freeze that saves a free streak', async () => {
  at('2026-11-30T12:00:00Z'); // Monday
  const user = await subscribe();
  const goal = await call('PUT', `/api/users/${user.id}/settings`, { weeklyGoal: 2 });
  assert.equal(goal.body.week.goal, 2);
  assert.equal((await call('PUT', `/api/users/${user.id}/settings`, { weeklyGoal: 9 })).status, 400);
  await completeFirstOpen(user.id);
  addDays(1);
  const second = (await completeFirstOpen(user.id)).result;
  assert.equal(second.goalReached, true);
  assert.equal(second.user.streakFreezes, 1);
  assert.deepEqual(second.user.week.days, ['2026-11-30', '2026-12-01']);
  addDays(1);
  assert.equal((await completeFirstOpen(user.id)).result.goalReached, false, 'once a week');
  addDays(2); // missed Thursday
  assert.equal((await call('GET', `/api/users/${user.id}`)).body.streak, 3, 'the freeze holds the streak');
  const after = (await completeFirstOpen(user.id)).result;
  assert.equal(after.user.streak, 4);
  assert.equal(after.usedFreezes, 1);
  assert.equal(after.user.streakFreezes, 0);
});

test('completion notes are saved and shown in history', async () => {
  at('2026-12-02T12:00:00Z');
  const user = await subscribe();
  const q = (await today(user.id)).body.quests[0];
  const tooLong = await call('POST', `/api/users/${user.id}/quests/${q.id}/complete`, { note: 'x'.repeat(501) });
  assert.equal(tooLong.status, 400);
  await completeFirstOpen(user.id, '  Went with my sister. The dumplings were great.  ');
  const hist = await call('GET', `/api/users/${user.id}/history`);
  assert.equal(hist.body[0].note, 'Went with my sister. The dumplings were great.');
});
