// Sign-in, quest feedback, weather and seasons, group quests and reminders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/store/db.js';
import { createCache } from '../src/store/cache.js';
import { QUEST_BY_ID, QUESTS } from '../src/data/quests.js';
import { buildTaste, describeWeather, normalisePreferences, recommend, seasonContext, seasonOf } from '../src/engine/recommend.js';
import { sessionInject } from './sessions.js';

let clock = new Date('2026-12-02T12:00:00Z');
const mail = [];
const pushes = [];
let sky = null; // what the fake weather service reports
const CRON = 'c'.repeat(40);

const app = await buildApp({
  logger: false, rateLimitMax: 0, serveStatic: false, now: () => clock, db: createDb(null), cache: createCache(null),
  appUrl: 'https://quests.example',
  cronSecret: CRON,
  mailer: { configured: true, send: async (m) => { mail.push(m); return true; } },
  pusher: { publicKey: 'test-public-key', send: async (sub, payload) => { pushes.push({ sub, payload }); return sub.endpoint.includes('gone') ? 'gone' : 'sent'; } },
  weather: async () => sky,
});
test.after(() => app.close());

const inject = sessionInject(app);
const call = async (method, url, payload, headers) => {
  const res = await inject({ method, url, payload, headers });
  return { status: res.statusCode, body: res.json(), headers: res.headers };
};
const raw = async (method, url, payload, headers = {}) => {
  const res = await app.inject({ method, url, payload, headers });
  return { status: res.statusCode, body: res.json(), headers: res.headers };
};
const subscribe = async (extra = {}) => (await call('POST', '/api/subscriptions', {
  name: 'Tester', preferences: { interests: ['social', 'food'], budget: 2, minutes: 1440 }, ...extra,
})).body;
const linkToken = (m) => new URL(m.text.match(/https:\/\/\S+/)[0]).searchParams.get('login');

// ---------- sign-in ----------
test('user routes need the session of that user', async () => {
  const a = await subscribe();
  const b = await subscribe();
  assert.equal((await raw('GET', `/api/users/${a.id}`)).status, 401, 'no cookie');
  assert.equal((await raw('GET', `/api/users/${a.id}`, undefined, { cookie: inject.cookieFor(b.id) })).status, 403, 'someone else');
  assert.equal((await raw('GET', `/api/users/${a.id}`, undefined, { cookie: 'qv_session=forged-token-value' })).status, 401);
  assert.equal((await call('GET', `/api/users/${a.id}`)).status, 200);
  assert.equal((await raw('GET', '/api/auth/me', undefined, { cookie: inject.cookieFor(a.id) })).body.id, a.id);
});

test('the session cookie is HttpOnly and SameSite', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/subscriptions', payload: { name: 'Cookie' } });
  const c = String(res.headers['set-cookie']);
  assert.match(c, /^qv_session=[\w-]{40,};/);
  assert.match(c, /HttpOnly/);
  assert.match(c, /SameSite=Lax/);
  assert.match(c, /Path=\/api/);
});

test('magic link: request, sign in once, sign out', async () => {
  const email = `link+${Date.now()}@example.test`;
  const user = await subscribe({ email: email.toUpperCase() });
  assert.equal(user.email, email, 'stored lower-case');

  mail.length = 0;
  assert.equal((await raw('POST', '/api/auth/link', { email: 'nobody@example.test' })).status, 200, 'same answer for unknown emails');
  assert.equal(mail.length, 0);
  assert.equal((await raw('POST', '/api/auth/link', { email })).status, 200);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to, email);
  assert.match(mail[0].text, /https:\/\/quests\.example\/\?login=/);

  const token = linkToken(mail[0]);
  const signIn = await raw('POST', '/api/auth/verify', { token });
  assert.equal(signIn.status, 200);
  assert.equal(signIn.body.id, user.id);
  const cookie = String(signIn.headers['set-cookie']).split(';')[0];
  assert.equal((await raw('GET', `/api/users/${user.id}/quests/today`, undefined, { cookie })).status, 200);

  assert.equal((await raw('POST', '/api/auth/verify', { token })).status, 400, 'links work once');

  const out = await raw('POST', '/api/auth/logout', undefined, { cookie });
  assert.match(String(out.headers['set-cookie']), /Max-Age=0/);
  assert.equal((await raw('GET', `/api/users/${user.id}`, undefined, { cookie })).status, 401, 'session is gone');
});

test('magic links expire and are throttled per email', async () => {
  const email = `slow+${Date.now()}@example.test`;
  await subscribe({ email });
  mail.length = 0;
  await raw('POST', '/api/auth/link', { email });
  const token = linkToken(mail[0]);
  clock = new Date(clock.getTime() + 21 * 60_000);
  assert.equal((await raw('POST', '/api/auth/verify', { token })).status, 400);
  for (let i = 0; i < 6; i++) await raw('POST', '/api/auth/link', { email });
  assert.equal(mail.length, 5, 'at most 5 links an hour');
});

// ---------- feedback ----------
test('feedback is stored, shown and shapes later picks', async () => {
  const user = await subscribe();
  const q = (await call('GET', `/api/users/${user.id}/quests/today`)).body.quests[0];
  const bad = await call('PUT', `/api/users/${user.id}/quests/${q.id}/feedback`, { vote: -1, reasons: ['bogus'] });
  assert.equal(bad.status, 400);
  const down = await call('PUT', `/api/users/${user.id}/quests/${q.id}/feedback`, { vote: -1, reasons: ['too-pricey', 'not-my-vibe'] });
  assert.deepEqual(down.body.feedback, { vote: -1, reasons: ['too-pricey', 'not-my-vibe'] });
  const t = (await call('GET', `/api/users/${user.id}/quests/today`)).body;
  assert.deepEqual(t.quests[0].feedback, { vote: -1, reasons: ['too-pricey', 'not-my-vibe'] });
  assert.equal((await call('PUT', `/api/users/${user.id}/quests/${q.id}/feedback`, { vote: 0 })).body.feedback, null, 'cleared');
  assert.equal((await call('PUT', `/api/users/${user.id}/quests/nope/feedback`, { vote: 1 })).status, 404);
});

test('a thumbs down removes the quest and its reasons steer the rest', () => {
  const prefs = normalisePreferences({ interests: ['food', 'social'], budget: 2, minutes: 1440 });
  const before = recommend(prefs, { seed: 's', count: 5 });
  const target = before[0];
  const taste = buildTaste([{ questId: target.id, vote: -1, reasons: ['not-my-vibe'] }]);
  const after = recommend(prefs, { seed: 's', count: 5, taste });
  assert.ok(!after.some((q) => q.id === target.id));

  // Averaged over many seeds: removing the disliked quest shifts the jitter of
  // every quest after it, so a single seed can go either way by luck.
  const pricey = QUESTS.find((q) => q.budget === 2);
  const tooPricey = buildTaste([{ questId: pricey.id, vote: -1, reasons: ['too-pricey'] }]);
  const splurges = (opts) => Array.from({ length: 100 }, (_, i) => recommend(prefs, { seed: `s${i}`, count: 5, ...opts })).flat().filter((q) => q.budget === 2).length;
  const [usual, cheaper] = [splurges({}), splurges({ taste: tooPricey })];
  assert.ok(cheaper < usual / 2, `"too pricey" should at least halve splurges: ${usual} before, ${cheaper} after`);

  const liked = buildTaste([{ questId: QUESTS.find((q) => q.category === 'learning').id, vote: 1 }]);
  const withLike = recommend(normalisePreferences({ budget: 2, minutes: 1440 }), { seed: 'x', count: 5, taste: liked });
  assert.ok(withLike.some((q) => q.category === 'learning'));
});

// ---------- weather and seasons ----------
test('seasons follow the hemisphere and seasonal quests stay in season', () => {
  assert.equal(seasonOf('2026-12-02'), 'winter');
  assert.equal(seasonOf('2026-12-02', true), 'summer');
  assert.equal(seasonOf('2027-04-10'), 'spring');
  assert.deepEqual(seasonContext('2027-02-25', { early: true }), { name: 'winter', early: 'spring' });
  assert.deepEqual(seasonContext('2027-02-10', { early: true }), { name: 'winter', early: null });

  const prefs = normalisePreferences({ budget: 2, minutes: 1440 });
  const ids = (season) => new Set(recommend(prefs, { seed: 'a', count: 200, season }).map((q) => q.id));
  const winter = ids({ name: 'winter', early: null });
  assert.ok([...winter].some((id) => QUEST_BY_ID.get(id).seasons?.includes('winter')));
  assert.ok(![...winter].some((id) => QUEST_BY_ID.get(id).seasons?.includes('spring')));
  assert.ok([...ids({ name: 'winter', early: 'spring' })].some((id) => QUEST_BY_ID.get(id).seasons?.includes('spring')), 'Explorer sees spring a week early');
  assert.ok(![...ids(null)].some((id) => QUEST_BY_ID.get(id).seasons), 'no season, no seasonal quests');
});

test('rain pushes outdoor quests down and the weather shows on today', async () => {
  const prefs = normalisePreferences({ budget: 2, minutes: 1440, setting: 'either' });
  const rain = describeWeather({ code: 63, tMax: 9, precip: 90 });
  const sun = describeWeather({ code: 1, tMax: 22, precip: 0 });
  assert.equal(rain.wet, true);
  assert.equal(sun.nice, true);
  const outdoor = (w) => recommend(prefs, { seed: 'w', count: 5, weather: w }).filter((q) => q.setting === 'outdoor').length;
  assert.ok(outdoor(rain) < outdoor(sun), `rain ${outdoor(rain)} vs sun ${outdoor(sun)}`);

  sky = rain;
  const user = await subscribe({ plan: 'explorer' });
  const set = await call('PUT', `/api/users/${user.id}/settings`, { location: { lat: 52.5234, lon: 13.4115 } });
  assert.deepEqual(set.body.location, { lat: 52.5, lon: 13.4 }, 'only a rough location is stored');
  const t = (await call('GET', `/api/users/${user.id}/quests/today`)).body;
  assert.equal(t.context.weather.label, 'Rain, 9°C');
  assert.equal(t.context.season, 'winter');
  assert.equal((await call('PUT', `/api/users/${user.id}/settings`, { location: null })).body.location, null);
  sky = null;
});

// ---------- groups ----------
test('group quests: a friend hosts, others join by link and complete for bonus XP', async () => {
  clock = new Date('2026-12-02T12:00:00Z');
  const host = await subscribe({ plan: 'explorer', preferences: { interests: ['social'], social: 'group', budget: 2, minutes: 1440 } });
  const today = (await call('GET', `/api/users/${host.id}/quests/today`)).body;
  const quest = today.quests.find((q) => q.social !== 'solo');
  const solo = today.quests.find((q) => q.social === 'solo');
  if (solo) assert.equal((await call('POST', `/api/users/${host.id}/quests/${solo.id}/group`)).status, 400);

  const free = await subscribe();
  const freeQuest = (await call('GET', `/api/users/${free.id}/quests/today`)).body.quests[0];
  assert.equal((await call('POST', `/api/users/${free.id}/quests/${freeQuest.id}/group`)).status, freeQuest.social === 'solo' ? 400 : 200, 'hosting is free');

  const g = (await call('POST', `/api/users/${host.id}/quests/${quest.id}/group`)).body;
  const other = today.quests.find((q) => q.id !== quest.id && q.social !== 'solo');
  if (other) {
    await call('POST', `/api/users/${host.id}/quests/${other.id}/group`);
    assert.equal((await call('POST', `/api/users/${host.id}/quests/${other.id}/complete`)).body.xpEarned, other.xp, 'no bonus in a group of one');
  }
  assert.match(g.inviteUrl, /^https:\/\/quests\.example\/\?join=[\w-]{8}$/);
  assert.equal(g.isOwner, true);
  assert.equal((await call('POST', `/api/users/${host.id}/quests/${quest.id}/group`)).body.code, g.code, 'one group per quest per day');

  const preview = await raw('GET', `/api/groups/${g.code}`);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.quest.id, quest.id);
  assert.equal(preview.body.members, null, 'strangers don\'t see the member list');
  assert.equal((await raw('POST', `/api/groups/${g.code}/join`)).status, 401);

  // A free friend joins and completes it: bonus XP, not counted against their own daily quest.
  const cookie = inject.cookieFor(free.id);
  const joined = await raw('POST', `/api/groups/${g.code}/join`, undefined, { cookie });
  assert.equal(joined.status, 200);
  assert.deepEqual(joined.body.members.map((m) => m.done), [false, false]);
  const done = await raw('POST', `/api/groups/${g.code}/complete`, { note: 'So fun' }, { cookie });
  assert.equal(done.status, 200);
  assert.equal(done.body.xpEarned, quest.xp + 10);
  const own = await call('POST', `/api/users/${free.id}/quests/${freeQuest.id}/complete`);
  assert.equal(own.status, 200, 'the group quest didn\'t use up the daily limit');
  const hist = (await call('GET', `/api/users/${free.id}/history`)).body;
  assert.equal(hist.find((h) => h.questId === quest.id).group, true);

  // The host completes it from their own list, and gets the bonus too.
  const hostDone = await call('POST', `/api/users/${host.id}/quests/${quest.id}/complete`);
  assert.equal(hostDone.status, 200);
  assert.equal(hostDone.body.xpEarned, quest.xp + 10);
  const view = (await call('GET', `/api/users/${host.id}/groups`)).body.find((x) => x.code === g.code);
  assert.deepEqual(view.members.map((m) => m.done), [true, true]);

  // Closed after a couple of days.
  clock = new Date('2026-12-05T12:00:00Z');
  const late = await subscribe();
  assert.equal((await raw('POST', `/api/groups/${g.code}/join`, undefined, { cookie: inject.cookieFor(late.id) })).status, 410);
  assert.equal((await raw('GET', '/api/groups/does-not-exist')).status, 404);
});

// ---------- reminders ----------
test('push subscriptions are saved per user', async () => {
  const user = await subscribe();
  const bad = await call('POST', `/api/users/${user.id}/push`, { endpoint: 'http://insecure.example/x', keys: { p256dh: 'a', auth: 'b' } });
  assert.equal(bad.status, 400);
  const ok = await call('POST', `/api/users/${user.id}/push`, { endpoint: 'https://push.example/abc', keys: { p256dh: 'a', auth: 'b' } });
  assert.equal(ok.status, 200);
  assert.equal((await call('DELETE', `/api/users/${user.id}/push`, { endpoint: 'https://push.example/abc' })).status, 200);
});

test('the hourly cron sends one reminder a day at the chosen hour', async () => {
  clock = new Date('2026-12-10T06:00:00Z'); // 07:00 in Berlin
  const email = `nudge+${Date.now()}@example.test`;
  const noEmail = await subscribe();
  assert.equal((await call('PUT', `/api/users/${noEmail.id}/settings`, { nudge: { email: true } })).status, 400, 'email reminders need an email');
  const user = await subscribe({ email, timeZone: 'Europe/Berlin' });
  const s = await call('PUT', `/api/users/${user.id}/settings`, { nudge: { email: true, push: true, hour: 8 } });
  assert.deepEqual(s.body.nudge, { email: true, push: true, hour: 8 });
  await call('POST', `/api/users/${user.id}/push`, { endpoint: 'https://push.example/live', keys: { p256dh: 'a', auth: 'b' } });
  await call('POST', `/api/users/${user.id}/push`, { endpoint: 'https://push.example/gone', keys: { p256dh: 'a', auth: 'b' } });

  assert.equal((await raw('POST', '/api/cron/nudge')).status, 404, 'needs the cron secret');
  assert.equal((await raw('POST', '/api/cron/nudge', undefined, { 'x-cron-secret': 'x'.repeat(40) })).status, 404);
  const cron = () => raw('POST', '/api/cron/nudge', undefined, { 'x-cron-secret': CRON });

  mail.length = 0;
  pushes.length = 0;
  await cron();
  assert.equal(mail.filter((m) => m.to === email).length, 0, 'not before 08:00 local');

  clock = new Date('2026-12-10T07:05:00Z'); // 08:05 in Berlin
  const r = await cron();
  assert.equal(r.status, 200);
  const sent = mail.filter((m) => m.to === email);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /^Today's quest: /);
  assert.equal(pushes.filter((p) => p.sub.endpoint.startsWith('https://push.example/')).length, 2);

  clock = new Date('2026-12-10T08:05:00Z');
  pushes.length = 0;
  await cron();
  assert.equal(mail.filter((m) => m.to === email).length, 1, 'once a day');
  assert.equal(pushes.length, 0);

  clock = new Date('2026-12-11T07:05:00Z');
  await cron();
  assert.equal(pushes.filter((p) => p.sub.endpoint.includes('gone')).length, 0, 'dead subscriptions were removed');
  assert.equal(pushes.filter((p) => p.sub.endpoint.includes('live')).length, 1);
});

test('no reminder once today\'s quests are done', async () => {
  clock = new Date('2026-12-12T06:00:00Z');
  const email = `done+${Date.now()}@example.test`;
  const user = await subscribe({ email, timeZone: 'Europe/Berlin' });
  await call('PUT', `/api/users/${user.id}/settings`, { nudge: { email: true, hour: 8 } });
  const q = (await call('GET', `/api/users/${user.id}/quests/today`)).body.quests[0];
  await call('POST', `/api/users/${user.id}/quests/${q.id}/complete`);
  clock = new Date('2026-12-12T07:30:00Z');
  mail.length = 0;
  await raw('POST', '/api/cron/nudge', undefined, { 'x-cron-secret': CRON });
  assert.equal(mail.filter((m) => m.to === email).length, 0);
});

test('signed-out visitors get 204 from /auth/me', async () => {
  assert.equal((await app.inject('/api/auth/me')).statusCode, 204);
});

test('meta reports what this server can do', async () => {
  const meta = (await raw('GET', '/api/meta')).body;
  assert.equal(meta.push, 'test-public-key');
  assert.equal(meta.email, true);
  assert.ok(meta.feedbackReasons['too-pricey']);
});
