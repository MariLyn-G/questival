// Weekly retention and who may see it. Uses Postgres and Redis when
// DATABASE_URL and REDIS_URL are set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../src/app.js';
import { buildRetention } from '../src/retention.js';
import { createDb } from '../src/store/db.js';

const DAY = 86_400_000;
const NOW = new Date('2027-03-10T12:00:00Z'); // a Wednesday
const person = (createdAt, days = [], extra = {}) => ({ createdAt: `${createdAt}T12:00:00Z`, timeZone: 'UTC', invited: false, days, ...extra });

// ---------- the numbers ----------
test('weeks are counted from each person\'s own sign-up day', () => {
  // Both signed up in the week of Monday 1 February.
  const r = buildRetention([
    person('2027-02-01', ['2027-02-01', '2027-02-07', '2027-02-08', '2027-02-22']), // weeks 1, 1, 2, 4
    person('2027-02-07', ['2027-02-13', '2027-02-14'], { invited: true }), // weeks 1, 2
  ], NOW);
  assert.equal(r.cohorts.length, 1);
  const [c] = r.cohorts;
  assert.deepEqual([c.week, c.people, c.invited], ['2027-02-01', 2, 1]);
  assert.deepEqual(c.weeks.map((w) => w.active), [2, 2, 0, 1, 0, 0]);
  // Day 31 and day 37: week 5 is over for the first person only.
  assert.deepEqual(c.weeks.map((w) => w.complete), [true, true, true, true, false, false]);
  assert.deepEqual(r.test, { week: 4, finished: 2, active: 1 });
});

test('the week-4 summary counts only people whose week 4 is over', () => {
  const r = buildRetention([
    person('2027-02-10', ['2027-03-09']), // day 28 today: over, active on day 27
    person('2027-02-11', ['2027-03-09']), // day 27 today: still running
  ], NOW);
  assert.deepEqual(r.test, { week: 4, finished: 1, active: 1 });
});

test('sign-up days follow the person\'s time zone, and first-day completions before it stay in week 1', () => {
  const r = buildRetention([
    // Monday 00:30 in Yerevan, still Sunday in UTC.
    { createdAt: '2027-02-07T20:30:00Z', timeZone: 'Asia/Yerevan', invited: false, days: ['2027-02-07'] },
  ], NOW);
  assert.equal(r.cohorts[0].week, '2027-02-08');
  assert.equal(r.cohorts[0].weeks[0].active, 1);
});

test('no sign-ups gives an empty report', () => {
  const r = buildRetention([], NOW);
  assert.deepEqual([r.people, r.invited, r.cohorts, r.test.finished], [0, 0, [], 0]);
});

// ---------- the endpoint ----------
const db = createDb();
const mail = [];
const ownerEmail = `owner+${randomUUID()}@example.test`;
let skew = 0;
const options = {
  logger: false, serveStatic: false, db, rateLimitMax: 0, weather: null, appUrl: 'https://quests.example',
  now: () => new Date(Date.now() + skew),
  mailer: { configured: true, send: async (m) => { mail.push(m); return true; } },
  ownerEmail: ownerEmail.toUpperCase(), // case doesn't matter
};
const app = await buildApp(options);
test.after(() => app.close());

const cookieOf = (res) => String(res.headers['set-cookie']).split(';')[0];
async function signUp(extra = {}) {
  const res = await app.inject({ method: 'POST', url: '/api/subscriptions', payload: { name: 'T', preferences: { interests: ['social'], social: 'group', budget: 2, minutes: 1440 }, ...extra } });
  assert.equal(res.statusCode, 201, res.body);
  return { user: res.json(), cookie: cookieOf(res) };
}
async function signInByLink(email) {
  await app.inject({ method: 'POST', url: '/api/auth/link', payload: { email } });
  const token = new URL(mail.findLast((m) => m.to === email).text.match(/https:\/\/\S+/)[0]).searchParams.get('login');
  return cookieOf(await app.inject({ method: 'POST', url: '/api/auth/verify', payload: { token } }));
}
const stats = (cookie) => app.inject({ url: '/api/stats/retention', headers: cookie ? { cookie } : {} });

test('only the owner, signed in by emailed link, can see the numbers', async () => {
  assert.equal((await stats()).statusCode, 401);

  const email = `other+${randomUUID()}@example.test`;
  await signUp({ email });
  assert.equal((await stats(await signInByLink(email))).statusCode, 403, 'another user');

  // Sign-up doesn't prove the address is theirs.
  const { user, cookie } = await signUp({ email: ownerEmail });
  assert.equal((await stats(cookie)).statusCode, 403, 'owner address without the link');

  const owner = await signInByLink(ownerEmail);
  const res = await stats(owner);
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal((await stats(cookie)).statusCode, 403, 'the sign-up session stays refused');

  // The report holds counts only.
  assert.ok(!res.body.includes(user.id) && !res.body.includes('@'));

  await db.updateUser(user.id, { email: `moved+${randomUUID()}@example.test` });
  assert.equal((await stats(owner)).statusCode, 403, 'the account moved to another address');
  await db.updateUser(user.id, { email: ownerEmail });
});

test('without an owner the numbers are off', async () => {
  const other = await buildApp({ ...options, db: createDb(), ownerEmail: null });
  const res = await other.inject({ method: 'POST', url: '/api/subscriptions', payload: { name: 'T' } });
  assert.equal((await other.inject({ url: '/api/stats/retention', headers: { cookie: cookieOf(res) } })).statusCode, 503);
  await other.close();
});

test('counts invited sign-ups and completions, without the owner', async () => {
  const owner = await signInByLink(ownerEmail);
  const before = (await stats(owner)).json();

  const host = await signUp({ plan: 'explorer' });
  const { quests } = (await app.inject({ url: `/api/users/${host.user.id}/quests/today`, headers: { cookie: host.cookie } })).json();
  const quest = quests.find((q) => q.social !== 'solo');
  const group = (await app.inject({ method: 'POST', url: `/api/users/${host.user.id}/quests/${quest.id}/group`, headers: { cookie: host.cookie } })).json();
  const friend = await signUp({ invite: group.code });
  assert.ok(!('invited' in friend.user), 'not part of the profile');
  const crew = await db.createCrew({ userId: friend.user.id, name: 'Crew', code: `crew-${Date.now().toString(36)}` });
  await signUp({ invite: crew.code });
  await signUp({ invite: 'no-such-group' });
  await app.inject({ method: 'POST', url: `/api/users/${host.user.id}/quests/${quest.id}/complete`, headers: { cookie: host.cookie } });

  const after = (await stats(owner)).json();
  const week1 = (r) => r.cohorts.reduce((n, c) => n + c.weeks[0].active, 0);
  assert.equal(after.people - before.people, 4);
  assert.equal(after.invited - before.invited, 2, 'by group and by crew');
  assert.equal(week1(after) - week1(before), 1);

  // Four weeks on, the host comes back.
  skew = 28 * DAY;
  const quiet = (await stats(owner)).json();
  await db.completeQuest(host.user.id, quest.id, 10, new Date(Date.now() + 22 * DAY).toISOString().slice(0, 10));
  const back = (await stats(owner)).json();
  skew = 0;
  assert.equal(back.test.finished, after.people);
  assert.equal(back.test.active - quiet.test.active, 1);
});
