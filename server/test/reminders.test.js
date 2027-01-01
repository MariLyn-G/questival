// Reminder delivery when a channel fails, and unsubscribing from the email.
// Unlike features.test.js, this uses Postgres and Redis when they are set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../src/app.js';
import { createMailer } from '../src/notify.js';
import { createCache } from '../src/store/cache.js';
import { createDb } from '../src/store/db.js';
import worker from '../../cloudflare/worker.js';
import { sessionInject } from './sessions.js';

const CRON = 'r'.repeat(40);
const EDGE = 'e'.repeat(40);
let clock;
const mail = []; // every attempt, refused ones included
const pushes = [];
let refuseMail = () => false;
let refusePush = () => false;
const logged = [];

const options = {
  db: createDb(), cache: createCache(),
  rateLimitMax: 0, serveStatic: false, now: () => clock, appUrl: 'https://quests.example', cronSecret: CRON, weather: null,
  logger: { level: 'error', stream: { write: (line) => logged.push(line) } },
  mailer: { configured: true, send: async (m) => { mail.push(m); if (refuseMail(m)) throw new Error('mail: Resend answered 403'); return true; } },
  pusher: { publicKey: 'test-public-key', send: async (sub) => { pushes.push(sub.endpoint); if (refusePush(sub)) throw new Error('push: 500'); return 'sent'; } },
};
const app = await buildApp(options);
const inject = sessionInject(app);
const call = async (method, url, payload) => (await inject({ method, url, payload })).json();
const cron = async () => (await app.inject({ method: 'POST', url: '/api/cron/nudge', headers: { 'x-cron-secret': CRON } })).json();

const users = [];
test.beforeEach(() => {
  clock = new Date('2026-12-10T08:05:00Z');
  mail.length = pushes.length = logged.length = 0;
  refuseMail = refusePush = () => false;
});
// A shared database outlives this file: opt everyone out again.
const optOut = async () => {
  for (const id of users.splice(0)) await call('PUT', `/api/users/${id}/settings`, { nudge: { email: false, push: false } });
};
test.afterEach(optOut);
// The same API as it runs behind the Worker, on the same storage.
const guarded = await buildApp({ ...options, edgeSecret: EDGE });
test.after(async () => { await app.close(); await guarded.close(); });

async function reader({ devices = 1, push = devices > 0 } = {}) {
  const email = `reminder+${randomUUID()}@example.test`;
  const user = await call('POST', '/api/subscriptions', { name: 'Reader', email, preferences: { budget: 2, minutes: 1440 } });
  users.push(user.id);
  const endpoints = Array.from({ length: devices }, (_, i) => `https://push.example/${user.id}/${i}`);
  for (const endpoint of endpoints) await call('POST', `/api/users/${user.id}/push`, { endpoint, keys: { p256dh: 'a', auth: 'b' } });
  await call('PUT', `/api/users/${user.id}/settings`, { nudge: { email: true, push, hour: 8 } });
  return { id: user.id, email, endpoints };
}
const nudgeOf = async (u) => (await call('GET', `/api/users/${u.id}`)).nudge;
const pathOf = (m) => { const u = new URL(m.headers['List-Unsubscribe'].slice(1, -1)); return u.pathname + u.search; };

// ---------- independent channels ----------
test('a refused email does not stop the push, and only the email is retried', async () => {
  const u = await reader();
  refuseMail = () => true;
  assert.deepEqual(await cron(), { checked: 1, sent: 1, failed: 1 });
  assert.equal(mail.length, 1);
  assert.deepEqual(pushes, u.endpoints);
  assert.match(logged.join(''), /Resend answered 403/);

  clock = new Date('2026-12-10T09:05:00Z');
  assert.deepEqual(await cron(), { checked: 1, sent: 0, failed: 1 });
  assert.equal(mail.length, 2, 'email tried again');
  assert.equal(pushes.length, 1, 'push not repeated');

  clock = new Date('2026-12-10T10:05:00Z');
  refuseMail = () => false;
  assert.deepEqual(await cron(), { checked: 1, sent: 1, failed: 0 });
  clock = new Date('2026-12-10T11:05:00Z');
  assert.deepEqual(await cron(), { checked: 1, sent: 0, failed: 0 }, 'the day is done');
  assert.equal(mail.length, 3);
  assert.equal(pushes.length, 1);
  assert.equal(new Set(mail.map((m) => m.idempotencyKey)).size, 1, 'retries share a key');

  clock = new Date('2026-12-11T08:05:00Z');
  assert.deepEqual(await cron(), { checked: 1, sent: 2, failed: 0 }, 'the next day starts fresh');
  assert.notEqual(mail[3].idempotencyKey, mail[0].idempotencyKey);
});

test('a failing push device is retried alone', async () => {
  const u = await reader({ devices: 3 });
  refusePush = (sub) => sub.endpoint === u.endpoints[1];
  assert.deepEqual(await cron(), { checked: 1, sent: 3, failed: 1 });
  assert.deepEqual([...pushes].sort(), u.endpoints, 'devices after the failing one still got theirs');

  pushes.length = 0;
  refusePush = () => false;
  clock = new Date('2026-12-10T09:05:00Z');
  assert.deepEqual(await cron(), { checked: 1, sent: 1, failed: 0 });
  assert.deepEqual(pushes, [u.endpoints[1]]);
  assert.equal(mail.length, 1, 'email not repeated');
});

test('one user\'s refused email does not affect another user', async () => {
  const a = await reader({ devices: 0 });
  const b = await reader({ devices: 0 });
  refuseMail = (m) => m.to === a.email;
  assert.deepEqual(await cron(), { checked: 2, sent: 1, failed: 1 });
  clock = new Date('2026-12-10T09:05:00Z');
  await cron();
  assert.equal(mail.filter((m) => m.to === b.email).length, 1);
  assert.equal(mail.filter((m) => m.to === a.email).length, 2);
});

test('retries stop when the reminder window ends', async () => {
  await reader({ devices: 0 });
  refuseMail = () => true;
  await cron();
  clock = new Date('2026-12-10T12:05:00Z');
  assert.deepEqual(await cron(), { checked: 1, sent: 0, failed: 0 });
  assert.equal(mail.length, 1);
});

test('delivery bookkeeping stays out of the profile', async () => {
  const u = await reader();
  refuseMail = () => true;
  await cron();
  const profile = await call('PUT', `/api/users/${u.id}/settings`, { weeklyGoal: 4 });
  assert.ok(!('nudgeSent' in profile) && !('lastNudgeDay' in profile));
});

// ---------- unsubscribe ----------
test('reminder emails carry the link and the one-click headers', async () => {
  await reader({ devices: 0 });
  await cron();
  const [m] = mail;
  const url = m.headers['List-Unsubscribe'].slice(1, -1);
  assert.match(url, /^https:\/\/quests\.example\/api\/unsubscribe\?token=[\w.-]+$/);
  assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.ok(m.text.includes(url));
  assert.ok(m.html.includes(`href="${url}"`));
});

test('opening the link changes nothing; the button turns off only the email', async () => {
  const u = await reader();
  await cron();
  const url = pathOf(mail[0]);
  for (const method of ['GET', 'HEAD', 'GET']) {
    const res = await app.inject({ method, url });
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'], /text\/html/);
    assert.equal(res.headers['cache-control'], 'no-store');
  }
  assert.match((await app.inject(url)).body, /<form method="post">/);
  assert.deepEqual(await nudgeOf(u), { email: true, push: true, hour: 8 });

  const res = await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: '' });
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /unsubscribed/);
  assert.equal(res.headers['set-cookie'], undefined, 'does not sign anyone in');
  assert.deepEqual(await nudgeOf(u), { email: false, push: true, hour: 8 });
  assert.equal((await app.inject({ method: 'POST', url })).statusCode, 200, 'doing it twice is fine');

  clock = new Date('2026-12-11T08:05:00Z');
  mail.length = pushes.length = 0;
  await cron();
  assert.equal(mail.length, 0);
  assert.equal(pushes.length, 1, 'push still arrives');
});

test('one-click POSTs work in both form encodings', async () => {
  const bodies = [
    ['application/x-www-form-urlencoded', 'List-Unsubscribe=One-Click'],
    ['multipart/form-data; boundary=x', '--x\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--x--\r\n'],
  ];
  for (const [type, payload] of bodies) {
    mail.length = 0;
    const u = await reader({ devices: 0 });
    await cron();
    const m = mail.find((x) => x.to === u.email);
    const res = await app.inject({ method: 'POST', url: pathOf(m), headers: { 'content-type': type }, payload });
    assert.equal(res.statusCode, 200, type);
    assert.equal((await nudgeOf(u)).email, false, type);
  }
});

test('forged, swapped and broken tokens are refused', async () => {
  const a = await reader({ devices: 0 });
  const b = await reader({ devices: 0 });
  await cron();
  const token = new URLSearchParams(pathOf(mail.find((m) => m.to === a.email)).split('?')[1]).get('token');
  const mac = token.split('.')[1];
  const bad = ['', 'nope', `${b.id}.${mac}`, `${a.id}.${'A'.repeat(43)}`, a.id, `${token}x`];
  for (const url of ['/api/unsubscribe', `/api/unsubscribe?token=${token}&token=${token}`, ...bad.map((t) => `/api/unsubscribe?token=${t}`)]) {
    for (const method of ['GET', 'POST']) assert.equal((await app.inject({ method, url })).statusCode, 400, `${method} ${url}`);
  }
  assert.equal((await nudgeOf(a)).email, true);
  assert.equal((await nudgeOf(b)).email, true);
});

test('unsubscribing while a run is under way stops the email', async () => {
  const a = await reader({ devices: 0 });
  const b = await reader({ devices: 0 });
  await cron();
  const urls = new Map(mail.map((m) => [m.to, pathOf(m)]));
  clock = new Date('2026-12-11T08:05:00Z');
  mail.length = 0;
  // While the first email goes out, the other reader unsubscribes.
  const send = options.mailer.send;
  options.mailer.send = async (m) => {
    const other = m.to === a.email ? b.email : a.email;
    await app.inject({ method: 'POST', url: urls.get(other) });
    return send(m);
  };
  try {
    await cron();
  } finally {
    options.mailer.send = send;
  }
  assert.equal(mail.length, 1);
});

// ---------- the pieces around it ----------
test('the Cloudflare Worker passes unsubscribe requests to the API', async () => {
  const u = await reader({ devices: 0 });
  await cron();
  const url = `https://quests.example${pathOf(mail[0])}`;
  const env = { API_ORIGIN: 'https://api.example', EDGE_SECRET: EDGE, ASSETS: { fetch: () => assert.fail('served as a static file') } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    const res = await guarded.inject({
      method: init.method, url: target.pathname + target.search, headers: Object.fromEntries(init.headers),
      payload: init.body ? Buffer.from(await new Response(init.body).arrayBuffer()) : undefined,
    });
    return new Response(res.body, { status: res.statusCode, headers: { 'content-type': res.headers['content-type'] } });
  };
  try {
    const get = await worker.fetch(new Request(url), env);
    assert.equal(get.status, 200);
    assert.match(await get.text(), /<form method="post">/);
    assert.equal((await nudgeOf(u)).email, true);
    const post = await worker.fetch(new Request(url, { method: 'POST', body: new URLSearchParams({ 'List-Unsubscribe': 'One-Click' }) }), env);
    assert.equal(post.status, 200);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal((await nudgeOf(u)).email, false);
});

test('the mailer hands Resend the headers and the idempotency key', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ headers: init.headers, body: JSON.parse(init.body) }); return new Response('{}', { status: calls.length > 2 ? 403 : 200 }); };
  try {
    const mailer = createMailer({ RESEND_API_KEY: 'test' });
    await mailer.send({ to: 'a@example.test', subject: 's', text: 't', headers: { 'List-Unsubscribe': '<https://x>' }, idempotencyKey: 'k1' });
    await mailer.send({ to: 'a@example.test', subject: 's', text: 't' });
    await assert.rejects(mailer.send({ to: 'a@example.test', subject: 's', text: 't' }), /answered 403/);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(calls[0].body.headers, { 'List-Unsubscribe': '<https://x>' });
  assert.equal(calls[0].headers['idempotency-key'], 'k1');
  assert.ok(!('headers' in calls[1].body) && !('idempotency-key' in calls[1].headers));
});
