// Deleting an account, and adding or changing its email. Uses Postgres and
// Redis when DATABASE_URL and REDIS_URL are set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import sharp from 'sharp';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/store/db.js';
import { createCache } from '../src/store/cache.js';
import { createPhotoStore } from '../src/store/photos.js';
import { hashToken } from '../src/service.js';
import { sessionInject } from './sessions.js';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'questival-account-'));
const photos = createPhotoStore({ PHOTO_DIR: dir });
const db = createDb();
const cache = createCache();
let skew = 0;
let mailerWorks = true;
const mail = [];
const options = {
  logger: false, serveStatic: false, db, cache, photos, rateLimitMax: 0,
  now: () => new Date(Date.now() + skew),
  appUrl: 'https://quests.example',
  mailer: { configured: true, send: async (m) => { if (!mailerWorks) throw new Error('mail is down'); mail.push(m); return true; } },
  pusher: { publicKey: 'k', send: async () => 'sent' },
  weather: null,
};
const app = await buildApp(options);
test.after(async () => {
  await app.close();
  await fs.rm(dir, { recursive: true, force: true });
});

const inject = sessionInject(app);
const call = async (method, url, payload, as) => {
  const res = await inject({ method, url, payload, as });
  return { status: res.statusCode, body: res.statusCode === 204 ? null : res.json(), headers: res.headers };
};
const raw = async (method, url, payload, cookie) => {
  const res = await app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
  return { status: res.statusCode, body: res.statusCode === 204 ? null : res.json() };
};
const address = (name) => `${name}+${randomUUID()}@example.test`;
const subscribe = async (extra = {}) => (await call('POST', '/api/subscriptions', {
  name: 'Tester', preferences: { interests: ['social'], social: 'group', budget: 2, minutes: 1440 }, ...extra,
})).body;
const tokenIn = (m, param) => new URL(m.text.match(/https:\/\/\S+/)[0]).searchParams.get(param);
const mailTo = (email) => mail.filter((m) => m.to === email);

async function addPhoto(target, user, questId) {
  const form = new FormData();
  const png = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#6b4bff' } }).png().toBuffer();
  form.append('photo', new Blob([png], { type: 'image/png' }), 'p.png');
  const req = new Request('http://x', { method: 'POST', body: form });
  const res = await sessionInject(target)({ method: 'POST', url: `/api/users/${user.id}/quests/${questId}/photo`, headers: { 'content-type': req.headers.get('content-type') }, payload: Buffer.from(await req.arrayBuffer()) });
  assert.equal(res.statusCode, 200, res.body);
}
async function hostGroup(host) {
  const { quests } = (await call('GET', `/api/users/${host.id}/quests/today`)).body;
  const quest = quests.find((q) => q.social !== 'solo');
  return (await call('POST', `/api/users/${host.id}/quests/${quest.id}/group`)).body;
}

// ---------- deletion ----------
test('only the signed-in owner can delete an account', async () => {
  const a = await subscribe();
  const b = await subscribe();
  assert.equal((await raw('DELETE', `/api/users/${a.id}`)).status, 401);
  assert.equal((await raw('DELETE', `/api/users/${a.id}`, undefined, inject.cookieFor(b.id))).status, 403);
  assert.equal((await call('GET', `/api/users/${a.id}`)).status, 200);
});

test('deleting removes the user, every dependent row, photos and all sessions', async () => {
  const email = address('bye');
  const user = await subscribe({ email, plan: 'explorer' });
  const cookie = inject.cookieFor(user.id);
  // A second device.
  await raw('POST', '/api/auth/link', { email });
  const signIn = await app.inject({ method: 'POST', url: '/api/auth/verify', payload: { token: tokenIn(mailTo(email)[0], 'login') } });
  const phone = String(signIn.headers['set-cookie']).split(';')[0];
  // Something in every table.
  await raw('POST', '/api/auth/link', { email });
  const unusedLogin = tokenIn(mailTo(email)[1], 'login');
  const next = address('next');
  await call('POST', `/api/users/${user.id}/email`, { email: next });
  const unusedConfirm = tokenIn(mailTo(next)[0], 'confirm');
  const group = await hostGroup(user);
  const q = group.quest.id;
  assert.equal((await call('POST', `/api/users/${user.id}/quests/${q}/complete`, { note: 'private' })).status, 200);
  await addPhoto(app, user, q);
  await call('PUT', `/api/users/${user.id}/quests/${q}/feedback`, { vote: 1 });
  await call('POST', `/api/users/${user.id}/push`, { endpoint: `https://push.example/${user.id}`, keys: { p256dh: 'a', auth: 'b' } });
  // A photo no completion points to any more.
  await photos.put(user.id, { full: Buffer.from('x'), thumb: Buffer.from('x') });
  assert.equal((await fs.readdir(path.join(dir, user.id))).length, 4);
  for (const c of [cookie, phone]) assert.equal((await raw('GET', `/api/users/${user.id}`, undefined, c)).status, 200, 'both sessions are cached');

  const res = await call('DELETE', `/api/users/${user.id}`);
  assert.equal(res.status, 200);
  assert.match(String(res.headers['set-cookie']), /^qv_session=;.*Max-Age=0/);

  for (const c of [cookie, phone]) {
    assert.equal((await raw('GET', `/api/users/${user.id}`, undefined, c)).status, 401);
    assert.equal((await raw('GET', '/api/auth/me', undefined, c)).status, 204);
  }
  assert.equal(await cache.get(`user:${user.id}`), null);
  assert.equal(await cache.get(`daily:${user.id}:${group.day}`), null);
  for (const c of [cookie, phone]) assert.equal(await cache.get(`sess:${hashToken(c.split('=')[1])}`), null);
  await assert.rejects(fs.readdir(path.join(dir, user.id)), { code: 'ENOENT' });
  assert.equal((await raw('GET', `/api/groups/${group.code}`)).status, 404, 'nobody else was in the group');
  assert.equal((await raw('POST', '/api/auth/verify', { token: unusedLogin })).status, 400);
  assert.equal((await raw('POST', '/api/auth/email', { token: unusedConfirm })).status, 400);

  assert.equal(await db.getUser(user.id), null);
  assert.deepEqual(await db.listCompletions(user.id), []);
  assert.deepEqual(await db.listFeedback(user.id), []);
  assert.deepEqual(await db.listPushSubscriptions(user.id), []);
  assert.equal(await db.getDaily(user.id, group.day), null);

  assert.notEqual((await subscribe({ email })).id, user.id, 'the email is free again');
});

test('a request that was already running cannot revive a deleted account', async () => {
  const user = await subscribe();
  const cookie = inject.cookieFor(user.id);
  await call('DELETE', `/api/users/${user.id}`);
  // What a slow request would write back after the delete.
  await cache.set(`sess:${hashToken(cookie.split('=')[1])}`, user.id, 300);
  await cache.set(`user:${user.id}`, user, 300);
  assert.equal((await raw('GET', `/api/users/${user.id}`, undefined, cookie)).status, 401);
});

test('a group outlives the account that started it', async () => {
  const host = await subscribe({ name: 'Hostname', plan: 'explorer' });
  const friend = await subscribe({ name: 'Friend' });
  const second = await subscribe({ name: 'Second' });
  const group = await hostGroup(host);
  const url = `/api/groups/${group.code}`;
  for (const u of [friend, second]) assert.equal((await call('POST', `${url}/join`, undefined, u.id)).status, 200);
  await call('DELETE', `/api/users/${host.id}`);

  const seen = (await call('GET', url, undefined, friend.id)).body;
  assert.deepEqual(seen.members, [{ name: 'Friend', done: false, you: true }, { name: 'Second', done: false, you: false }]);
  assert.equal(seen.isOwner, false);
  const stranger = (await raw('GET', url)).body;
  assert.equal(stranger.ownerName, 'A friend', 'neither the old host nor a member is named to strangers');
  assert.equal(stranger.isOwner, false);
  const done = await call('POST', `${url}/complete`, {}, friend.id);
  assert.equal(done.body.xpEarned, group.quest.xp + 10, 'the bonus still counts');

  for (const u of [friend, second]) await call('DELETE', `/api/users/${u.id}`);
  assert.equal((await raw('GET', url)).status, 404, 'gone with its last member');
});

test('members who delete at the same moment leave no empty group behind', async () => {
  const host = await subscribe({ plan: 'explorer' });
  const friend = await subscribe();
  const group = await hostGroup(host);
  await call('POST', `/api/groups/${group.code}/join`, undefined, friend.id);
  const res = await Promise.all([host, friend].map((u) => call('DELETE', `/api/users/${u.id}`)));
  assert.deepEqual(res.map((r) => r.status), [200, 200]);
  assert.equal(await db.getGroupByCode(group.code), null);
});

test('if photo storage is down the account stays and can be deleted later', async () => {
  const user = await subscribe();
  const broken = await buildApp({ ...options, db: createDb(), cache: createCache(null), photos: { removeAll: async () => { throw new Error('down'); } } });
  try {
    // With in-memory storage the other app has its own users.
    const own = process.env.DATABASE_URL ? user : (await sessionInject(broken)({ method: 'POST', url: '/api/subscriptions', payload: { name: 'X' } })).json();
    const res = await sessionInject(broken)({ method: 'DELETE', url: `/api/users/${own.id}` });
    assert.equal(res.statusCode, 503);
    assert.match(res.json().error, /still here/);
    assert.equal((await sessionInject(broken)(`/api/users/${own.id}`)).statusCode, 200);
  } finally {
    await broken.close();
  }
});

test('S3 storage: deleting lists the folder page by page and removes every object', async () => {
  const objects = new Map();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const key = url.pathname.replace('/quest-photos', '').slice(1);
    for await (const c of req) void c;
    if (req.method === 'PUT') { objects.set(key, true); return res.writeHead(200).end(); }
    if (req.method === 'DELETE') { objects.delete(key); return res.writeHead(204).end(); }
    if (url.searchParams.get('list-type') !== '2') return res.writeHead(404).end();
    const match = [...objects.keys()].sort().filter((k) => k.startsWith(url.searchParams.get('prefix')) && k > (url.searchParams.get('start-after') ?? ''));
    const page = match.slice(0, 2);
    return res.writeHead(200).end(`<ListBucketResult><IsTruncated>${match.length > 2}</IsTruncated>${page.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const store = createPhotoStore({
    PHOTO_S3_BUCKET: 'quest-photos', PHOTO_S3_ENDPOINT: `http://127.0.0.1:${server.address().port}`, PHOTO_S3_ACCESS_KEY_ID: 'k', PHOTO_S3_SECRET_ACCESS_KEY: 's',
  });
  const s3app = await buildApp({ ...options, db: createDb(), cache: createCache(null), photos: store });
  try {
    const user = (await sessionInject(s3app)({ method: 'POST', url: '/api/subscriptions', payload: { name: 'Cloud' } })).json();
    const other = randomUUID();
    const img = { full: Buffer.from('x'), thumb: Buffer.from('x') };
    for (let i = 0; i < 3; i++) await store.put(user.id, img);
    await store.put(other, img);
    assert.equal(objects.size, 8);
    assert.equal((await sessionInject(s3app)({ method: 'DELETE', url: `/api/users/${user.id}` })).statusCode, 200);
    assert.equal(objects.size, 2);
    assert.ok([...objects.keys()].every((k) => k.startsWith(`${other}/`)), 'other people\'s photos stay');
  } finally {
    await s3app.close();
    server.close();
  }
});

test('Postgres: every reference to a user is handled, on old databases too', { skip: !process.env.DATABASE_URL }, async () => {
  const name = `questival_old_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  const rules = async () => (await admin.query(
    `SELECT conrelid::regclass::text AS tab, confdeltype::text AS rule FROM pg_constraint
     WHERE contype = 'f' AND confrelid = 'users'::regclass ORDER BY 1`,
  )).rows;
  try {
    for (const { tab, rule } of await rules()) assert.equal(rule, tab === 'quest_groups' ? 'n' : 'c', tab);
    // Any table with a user_id must reference users, or its rows would stay.
    const { rows } = await admin.query(
      `SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'user_id' ORDER BY 1`,
    );
    const referenced = new Set((await rules()).map((r) => r.tab));
    for (const { table_name: t } of rows) assert.ok(referenced.has(t), t);

    // A database from before this change: the owner was required and cascaded.
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(process.env.DATABASE_URL);
    url.pathname = `/${name}`;
    const old = createDb(url.href);
    await old.init();
    await old.pool.query(`ALTER TABLE quest_groups DROP CONSTRAINT quest_groups_owner_id_fkey, ALTER COLUMN owner_id SET NOT NULL,
      ADD CONSTRAINT quest_groups_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE`);
    await old.init();
    await old.init();
    const host = await old.createUser({ name: 'H', preferences: {} });
    const friend = await old.createUser({ name: 'F', preferences: {} });
    const g = await old.createGroup({ ownerId: host.id, questId: 'q', day: '2026-12-02', code: 'abcdef' });
    await old.addGroupMember(g.id, friend.id);
    await old.deleteUser(host.id);
    assert.equal((await old.getGroupByCode('abcdef')).ownerId, null);
    await old.close();
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  }
});

// ---------- email ----------
test('an account without an email can add one and sign back in', async () => {
  const user = await subscribe();
  assert.equal(user.email, null);
  const email = address('first');
  assert.equal((await call('POST', `/api/users/${user.id}/email`, { email: email.toUpperCase() })).status, 200);
  assert.equal((await call('GET', `/api/users/${user.id}`)).body.email, null, 'not before the link is opened');
  await raw('POST', '/api/auth/link', { email });
  assert.equal(mailTo(email).length, 1, 'no sign-in link for an unconfirmed address');

  const token = tokenIn(mailTo(email)[0], 'confirm');
  const res = await app.inject({ method: 'POST', url: '/api/auth/email', payload: { token } });
  assert.deepEqual(res.json(), { email });
  assert.equal(res.headers['set-cookie'], undefined, 'confirming does not sign anyone in');
  assert.equal((await call('GET', `/api/users/${user.id}`)).body.email, email);
  assert.equal((await raw('POST', '/api/auth/email', { token })).status, 400, 'works once');

  await raw('POST', '/api/auth/link', { email });
  const signIn = await raw('POST', '/api/auth/verify', { token: tokenIn(mailTo(email)[1], 'login') });
  assert.equal(signIn.body.id, user.id);
});

test('changing the email retires the old address', async () => {
  const before = address('before');
  const after = address('after');
  const user = await subscribe({ email: before, name: 'Visit evil.example' });
  await raw('POST', '/api/auth/link', { email: before });
  const oldLogin = tokenIn(mailTo(before)[0], 'login');
  await call('POST', `/api/users/${user.id}/email`, { email: after });
  const [m] = mailTo(after);
  assert.ok(!`${m.subject}${m.text}${m.html}`.includes('evil'), 'nothing the requester typed reaches an unconfirmed address');
  await raw('POST', '/api/auth/email', { token: tokenIn(m, 'confirm') });

  assert.equal((await raw('POST', '/api/auth/verify', { token: oldLogin })).status, 400, 'links sent to the old address stop working');
  assert.match(mailTo(before)[1].subject, /changed/);
  await raw('POST', '/api/auth/link', { email: before });
  assert.equal(mailTo(before).length, 2, 'the old address no longer signs in');
});

test('an address with an account gets a notice, and the requester cannot tell', async () => {
  const taken = address('taken');
  const free = address('free');
  const owner = await subscribe({ email: taken });
  const user = await subscribe();
  const a = await call('POST', `/api/users/${user.id}/email`, { email: taken });
  const b = await call('POST', `/api/users/${user.id}/email`, { email: free });
  assert.deepEqual([a.status, a.body], [b.status, b.body]);
  assert.match(mailTo(taken)[0].subject, /already have/);
  assert.equal(tokenIn(mailTo(taken)[0], 'confirm'), null, 'no confirmation link in it');
  assert.equal((await call('GET', `/api/users/${owner.id}`)).body.email, taken);
});

test('an address that gets an account before the link is opened is not taken over', async () => {
  const email = address('race');
  const user = await subscribe();
  await call('POST', `/api/users/${user.id}/email`, { email });
  await subscribe({ email });
  assert.equal((await raw('POST', '/api/auth/email', { token: tokenIn(mailTo(email)[0], 'confirm') })).status, 409);
  assert.equal((await call('GET', `/api/users/${user.id}`)).body.email, null);
});

test('only the newest link works, and it expires', async () => {
  const [one, two] = [address('one'), address('two')];
  const user = await subscribe();
  await call('POST', `/api/users/${user.id}/email`, { email: one });
  await call('POST', `/api/users/${user.id}/email`, { email: two });
  assert.equal((await raw('POST', '/api/auth/email', { token: tokenIn(mailTo(one)[0], 'confirm') })).status, 400);
  skew = 61 * 60_000;
  assert.equal((await raw('POST', '/api/auth/email', { token: tokenIn(mailTo(two)[0], 'confirm') })).status, 400);
  skew = 0;
});

test('email requests are checked and limited per account and per address', async () => {
  const mine = address('mine');
  const user = await subscribe({ email: mine });
  const ask = (u, email) => call('POST', `/api/users/${u.id}/email`, { email });
  assert.equal((await raw('POST', `/api/users/${user.id}/email`, { email: mine })).status, 401);
  assert.equal((await ask(user, 'not-an-email')).status, 400);
  assert.equal((await ask(user, mine)).status, 400, 'already theirs');
  for (let i = 0; i < 5; i++) assert.equal((await ask(user, address('many'))).status, 200);
  assert.equal((await ask(user, address('many'))).status, 429, 'per account');

  const target = address('target');
  for (let i = 0; i < 5; i++) assert.equal((await ask(await subscribe(), target)).status, 200);
  assert.equal((await ask(await subscribe(), target)).status, 429, 'per address');
  assert.equal(mailTo(target).length, 5);
});

test('a mail failure is reported, the same for taken and free addresses', async () => {
  const taken = address('down');
  await subscribe({ email: taken });
  const user = await subscribe();
  mailerWorks = false;
  try {
    for (const email of [taken, address('down')]) {
      const r = await call('POST', `/api/users/${user.id}/email`, { email });
      assert.equal(r.status, 503);
      assert.match(r.body.error, /could not be sent/);
    }
  } finally {
    mailerWorks = true;
  }
});
