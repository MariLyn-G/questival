// Payments: checkout, the signed webhook and plan changes, against a fake
// Paddle API that answers the same HTTP calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildApp, PAY_PAGE_HEADERS } from '../src/app.js';
import { createBilling } from '../src/billing.js';
import { normalisePreferences } from '../src/engine/recommend.js';
import { createDb } from '../src/store/db.js';
import { createCache } from '../src/store/cache.js';
import { createPhotoStore } from '../src/store/photos.js';
import worker from '../../cloudflare/worker.js';
import { sessionInject } from './sessions.js';

const SECRET = 'pdl_ntfset_test_secret';
const TOKEN = `test_${'a'.repeat(27)}`;
const ENV = { PADDLE_API_KEY: 'pdl_sdbx_apikey_fake', PADDLE_CLIENT_TOKEN: TOKEN, PADDLE_WEBHOOK_SECRET: SECRET, PADDLE_PRICE_MONTHLY: 'pri_month,pri_month_old', PADDLE_PRICE_YEARLY: 'pri_year' };
const quiet = { warn() {}, error() {} };
const PREFS = { interests: ['food'], budget: 2, minutes: 1440 };
const ENDS = '2027-02-01T00:00:00.000Z';

const sign = (payload, { secret = SECRET, timestamp = Math.floor(Date.now() / 1000) } = {}) => `ts=${timestamp};h1=${createHmac('sha256', secret).update(`${timestamp}:${payload}`).digest('hex')}`;
const short = () => randomUUID().replaceAll('-', '').slice(0, 12);

// Just enough of Paddle: customers, transactions and subscriptions over HTTP.
function fakePaddle() {
  const s = { customers: new Map(), subs: [], txns: [], calls: [], down: false, decline: false, beforeList: null, summary: { action: 'charge', amount: '3120', currency_code: 'USD' } };
  const fail = (status, code) => ({ status, body: { error: { type: 'request_error', code, detail: 'secret detail' } } });
  const ok = (data, status = 200) => ({ status, body: { data: structuredClone(data) } });
  const byEmail = (email) => [...s.customers.values()].find((c) => c.email.toLowerCase() === email.toLowerCase());
  const txn = (t) => { const x = { id: `txn_${short()}`, status: 'draft', origin: 'api', ...t }; s.txns.push(x); return x; };
  const withPrices = (items) => items.map((i) => ({ price: { id: i.price_id }, quantity: i.quantity }));
  async function handle(method, url, body) {
    const q = url.searchParams;
    const [, kind, id, action] = url.pathname.split('/');
    if (kind === 'customers') {
      if (method === 'GET' && !id) return ok([byEmail(q.get('email'))].filter((c) => c && q.get('status').split(',').includes(c.status)));
      const c = s.customers.get(id);
      if (id && !c) return fail(404, 'entity_not_found');
      const other = body?.email && byEmail(body.email);
      if (other && other !== c) return fail(409, 'customer_already_exists');
      if (method === 'GET') return ok(c);
      if (method === 'PATCH') return ok(Object.assign(c, body));
      const made = { id: `ctm_${short()}`, status: 'active', ...body };
      s.customers.set(made.id, made);
      return ok(made, 201);
    }
    if (kind === 'transactions') {
      if (method === 'GET') return ok(s.txns.filter((t) => t.customer_id === q.get('customer_id') && q.get('status').split(',').includes(t.status) && t.origin === q.get('origin')));
      if (method === 'POST') return ok(txn({ ...body, items: withPrices(body.items) }), 201);
      const t = s.txns.find((x) => x.id === id);
      return ok(Object.assign(t, body, body.items ? { items: withPrices(body.items) } : {}));
    }
    if (kind === 'subscriptions') {
      if (!id) {
        const data = structuredClone(s.subs.filter((x) => x.customer_id === q.get('customer_id')));
        await s.beforeList?.();
        return ok(data);
      }
      const x = s.subs.find((y) => y.id === id);
      if (action === 'update-payment-method-transaction') return ok(txn({ origin: 'subscription_payment_method_change', customer_id: x.customer_id, subscription_id: id }));
      if (action === 'cancel') {
        if (x.status === 'canceled') return fail(400, 'subscription_locked');
        return ok(Object.assign(x, body.effective_from === 'immediately' ? { status: 'canceled', scheduled_change: null } : { scheduled_change: { action: 'cancel', effective_at: ENDS } }));
      }
      if (action === 'preview') return ok({ ...x, update_summary: { result: s.summary } });
      if (s.decline) return fail(400, 'subscription_payment_declined');
      return ok(Object.assign(x, 'scheduled_change' in body ? { scheduled_change: null } : { items: withPrices(body.items) }));
    }
    throw new Error(`fake Paddle: ${method} ${url}`);
  }
  s.fetch = async (url, { method, headers, body }) => {
    const u = new URL(url);
    assert.equal(u.origin, 'https://sandbox-api.paddle.com');
    assert.equal(headers.authorization, `Bearer ${ENV.PADDLE_API_KEY}`);
    s.calls.push({ method, path: u.pathname, body: body && JSON.parse(body) });
    const r = s.down ? fail(500, 'internal_error') : await handle(method, u, body && JSON.parse(body));
    return new Response(JSON.stringify(r.body), { status: r.status });
  };
  return s;
}

const sub = (userId, customer, price, status = 'active', extra = {}) => ({
  id: `sub_${short()}`, customer_id: customer, custom_data: { userId }, status, scheduled_change: null, items: [{ price: { id: price }, quantity: 1 }], ...extra,
});

// One database for the whole file. Every init runs the migration, whose table
// locks can deadlock with other test files using the same Postgres.
const db = createDb(process.env.DATABASE_URL);
await db.init();
const sharedDb = new Proxy(db, {
  get(target, key) {
    if (key === 'init' || key === 'close') return async () => {};
    const v = target[key];
    return typeof v === 'function' ? v.bind(target) : v;
  },
});
test.after(() => db.close());

async function setup(t, { env = ENV, edgeSecret = null } = {}) {
  const paddle = fakePaddle();
  const app = await buildApp({
    logger: false, rateLimitMax: 0, serveStatic: false, db: sharedDb, cache: createCache(null), photos: createPhotoStore({ PHOTO_DIR: '/nonexistent' }),
    appUrl: 'https://quests.example', edgeSecret, billing: createBilling(env, { fetch: paddle.fetch, log: quiet }),
  });
  t.after(() => app.close());
  const inject = sessionInject(app);
  const call = async (method, url, payload) => {
    const res = await inject({ method, url, payload });
    return { status: res.statusCode, body: res.json() };
  };
  const signUp = async (extra = {}) => (await call('POST', '/api/subscriptions', { name: 'Payer', email: `${randomUUID()}@example.com`, preferences: PREFS, ...extra })).body;
  const send = async (type, { id: userId, customer }, { id = `evt_${short()}`, secret, timestamp, tamper = (b) => b, pad = '' } = {}) => {
    const payload = JSON.stringify({ event_id: id, event_type: type, occurred_at: ENDS, data: { customer_id: customer, custom_data: userId ? { userId } : null, pad } }, null, 2);
    const res = await app.inject({ method: 'POST', url: '/api/billing/webhook', headers: { 'content-type': 'application/json', 'paddle-signature': sign(payload, { secret, timestamp }) }, payload: tamper(payload) });
    return { status: res.statusCode, body: res.json() };
  };
  const billing = (u, action, payload) => call('POST', `/api/users/${u.id}/billing/${action}`, payload);
  // Sign up and go to checkout; returns the user, their Paddle customer id and the transaction.
  const shopper = async (interval = 'month') => {
    const user = await signUp();
    const { status, body } = await billing(user, 'checkout', { interval });
    assert.equal(status, 200);
    return { id: user.id, email: user.email, url: body.url, customer: (await db.getUser(user.id)).billingCustomerId, txn: paddle.txns.at(-1) };
  };
  const subscriber = async (price = 'pri_month') => {
    const u = await shopper();
    const s = sub(u.id, u.customer, price);
    paddle.subs.push(s);
    u.txn.status = 'completed';
    assert.equal((await send('subscription.created', u)).status, 200);
    return { ...u, sub: s };
  };
  const profile = async (id) => (await call('GET', `/api/users/${id}`)).body;
  return { app, db, paddle, call, signUp, send, billing, shopper, subscriber, profile };
}

test('configuration: off without keys, refused when incomplete or mixed up', () => {
  assert.equal(createBilling({}), null);
  assert.equal(createBilling({ PADDLE_API_KEY: '' }), null);
  assert.throws(() => createBilling({ PADDLE_API_KEY: 'pdl_sdbx_apikey_x' }), /Missing: PADDLE_CLIENT_TOKEN/);
  assert.throws(() => createBilling({ ...ENV, PADDLE_PRICE_YEARLY: 'pri_month' }), /listed twice/);
  assert.throws(() => createBilling({ ...ENV, PADDLE_PRICE_YEARLY: 'pro_123' }), /price ids/);
  assert.throws(() => createBilling({ ...ENV, PADDLE_API_KEY: 'pdl_live_apikey_x' }), /both be live or both be sandbox/);
  assert.throws(() => createBilling({ ...ENV, PADDLE_API_KEY: TOKEN }), /pdl_live_apikey_/);
  assert.equal(createBilling({ ...ENV, PADDLE_API_KEY: 'pdl_live_apikey_x', PADDLE_CLIENT_TOKEN: 'live_x' }).client.sandbox, false);
});

test('demo mode: plans stay free to change and there is no billing', async (t) => {
  const { call, signUp, billing } = await setup(t, { env: {} });
  const meta = (await call('GET', '/api/meta')).body;
  assert.equal(meta.payments, false);
  assert.ok(!('paddle' in meta));
  const user = await signUp({ plan: 'legend' });
  assert.equal(user.plan, 'explorer', 'Legend is part of Explorer now');
  assert.ok(!('billing' in user));
  assert.equal((await call('PUT', `/api/users/${user.id}/plan`, { plan: 'free' })).body.plan, 'free');
  assert.equal((await call('PUT', `/api/users/${user.id}/plan`, { plan: 'explorer' })).body.plan, 'explorer');
  for (const action of ['checkout', 'switch/preview', 'switch']) assert.equal((await billing(user, action, { interval: 'year' })).status, 404);
  for (const action of ['card', 'cancel', 'keep']) assert.equal((await billing(user, action)).status, 404);
  assert.equal((await call('POST', '/api/billing/webhook', {})).status, 404);
});

test('with payments on, neither sign-up nor changePlan gives a paid plan', async (t) => {
  const { call, signUp, profile } = await setup(t);
  const meta = (await call('GET', '/api/meta')).body;
  assert.equal(meta.payments, true);
  assert.deepEqual(meta.paddle, { token: TOKEN, sandbox: true });
  assert.doesNotMatch(JSON.stringify(meta), /apikey|ntfset/);
  const user = await signUp({ plan: 'legend' });
  assert.equal(user.plan, 'free');
  assert.equal(user.billing, null);
  assert.ok(!('billingCustomerId' in user));
  assert.equal((await call('PUT', `/api/users/${user.id}/plan`, { plan: 'legend' })).status, 402);
  assert.equal((await profile(user.id)).plan, 'free');
});

test('checkout makes one transaction, reuses it and does not change the plan', async (t) => {
  const { paddle, shopper, profile, billing, signUp } = await setup(t);
  const u = await shopper('year');
  assert.equal(u.url, `https://quests.example/pay?_ptxn=${u.txn.id}&for=plan`);
  assert.deepEqual([u.txn.customer_id, u.txn.custom_data, u.txn.items], [u.customer, { userId: u.id }, [{ price: { id: 'pri_year' }, quantity: 1 }]]);
  assert.equal((await profile(u.id)).plan, 'free');

  // A second tab gets the same transaction, so only one can be paid.
  assert.equal((await billing(u, 'checkout', { interval: 'month' })).body.url, u.url);
  assert.equal(u.txn.items[0].price.id, 'pri_month');
  assert.equal(paddle.txns.length, 1);
  assert.equal(paddle.customers.size, 1);

  u.txn.status = 'paid';
  assert.equal((await billing(u, 'checkout', { interval: 'month' })).status, 409, 'a payment is on its way');
  assert.equal((await billing(u, 'checkout', { interval: 'week' })).status, 400);
  assert.equal((await billing(await signUp({ email: undefined }), 'checkout', { interval: 'year' })).status, 400);
});

test('every billing call needs the session of that user', async (t) => {
  const { app, signUp } = await setup(t);
  const { id } = await signUp();
  for (const action of ['checkout', 'switch/preview', 'switch', 'card', 'cancel', 'keep']) {
    assert.equal((await app.inject({ method: 'POST', url: `/api/users/${id}/billing/${action}`, payload: { interval: 'year' } })).statusCode, 401, action);
  }
});

test('a paid yearly checkout gives the plan and today\'s extra quests', async (t) => {
  const { call, paddle, send, shopper } = await setup(t);
  const u = await shopper('year');
  assert.equal((await call('GET', `/api/users/${u.id}/quests/today`)).body.quests.length, 1);
  paddle.subs.push(sub(u.id, u.customer, 'pri_year'));
  assert.deepEqual((await send('subscription.created', u)).body, { received: true });
  const user = (await call('GET', `/api/users/${u.id}/billing`)).body;
  assert.equal(user.plan, 'explorer');
  assert.deepEqual(user.billing, { status: 'active', interval: 'year', cancelsAt: null });
  assert.equal((await call('GET', `/api/users/${u.id}/quests/today`)).body.quests.length, 3);
});

test('the webhook refuses anything Paddle did not sign', async (t) => {
  const { app, paddle, shopper, send, profile } = await setup(t);
  const u = await shopper();
  paddle.subs.push(sub(u.id, u.customer, 'pri_month'));
  const type = 'subscription.created';
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await send(type, u, { secret: 'pdl_ntfset_other' })).status, 400, 'wrong secret');
  assert.equal((await send(type, u, { tamper: (b) => JSON.stringify(JSON.parse(b)) })).status, 400, 'same JSON, other bytes');
  assert.equal((await send(type, u, { timestamp: now - 3600 })).status, 400, 'replayed an hour later');
  for (const signature of [undefined, '', 'ts=;h1=', `ts=${now}`, `ts=${now};h1=zz`]) {
    const res = await app.inject({ method: 'POST', url: '/api/billing/webhook', headers: { 'content-type': 'application/json', ...(signature === undefined ? {} : { 'paddle-signature': signature }) }, payload: '{}' });
    assert.equal(res.statusCode, 400, `signature ${signature}`);
  }
  assert.equal((await app.inject({ method: 'POST', url: '/api/billing/webhook' })).statusCode, 400, 'no body');
  assert.equal((await profile(u.id)).plan, 'free');
  assert.equal((await send(type, u, { timestamp: now - 60, pad: 'x'.repeat(100_000) })).status, 200, 'large, and a minute late after a cold start');
  assert.equal((await profile(u.id)).plan, 'explorer');
});

test('the signature check matches Paddle\'s published algorithm, also with two signatures', () => {
  const { verifyEvent } = createBilling(ENV);
  const body = '{"event_id":"evt_1","event_type":"subscription.updated","data":{"customer_id":"ctm_1","custom_data":{"userId":"u1"}}}';
  const good = sign(body, { timestamp: 1000 });
  const event = { id: 'evt_1', type: 'subscription.updated', userId: 'u1', customer: 'ctm_1' };
  assert.deepEqual(verifyEvent(Buffer.from(body), good, 1_000_000), event);
  assert.deepEqual(verifyEvent(body, `ts=1000;h1=${'0'.repeat(64)};${good.split(';')[1]}`, 1_000_000), event);
  assert.throws(() => verifyEvent(body, good, 2_000_000), /too old/);
});

test('an event is handled once; a failed one can be retried', async (t) => {
  const { paddle, shopper, send, profile } = await setup(t);
  const u = await shopper();
  paddle.subs.push(sub(u.id, u.customer, 'pri_month'));
  const event = { id: `evt_${short()}` };
  paddle.down = true;
  const failed = await send('subscription.created', u, event);
  assert.equal(failed.status, 500);
  assert.doesNotMatch(JSON.stringify(failed.body), /secret detail/);
  assert.equal((await profile(u.id)).plan, 'free');
  paddle.down = false;
  assert.deepEqual((await send('subscription.created', u, event)).body, { received: true });
  assert.equal((await profile(u.id)).plan, 'explorer');
  assert.deepEqual((await send('subscription.created', u, event)).body, { received: true, duplicate: true });
});

test('a late event applies the current state, not the old one', async (t) => {
  const { subscriber, send, profile } = await setup(t);
  const u = await subscriber();
  u.sub.status = 'canceled';
  await send('subscription.canceled', u);
  await send('subscription.created', u); // delivered late
  assert.equal((await profile(u.id)).plan, 'free');
});

test('a slow look-up cannot overwrite a newer one', async (t) => {
  const { paddle, subscriber, send, profile } = await setup(t);
  const u = await subscriber();
  // The first look-up reads "active", then stalls while the subscription ends
  // and a second event is handled completely.
  paddle.beforeList = async () => {
    paddle.beforeList = null;
    u.sub.status = 'canceled';
    await send('subscription.canceled', u);
  };
  assert.equal((await send('subscription.updated', u)).status, 200);
  assert.equal((await profile(u.id)).plan, 'free');
});

test('cancelling keeps the plan until the period ends, and can be taken back', async (t) => {
  const { call, billing, subscriber, send, profile } = await setup(t);
  const u = await subscriber();
  assert.equal((await call('PUT', `/api/users/${u.id}/plan`, { plan: 'free' })).status, 409, 'must cancel the subscription');
  let r = await billing(u, 'cancel');
  assert.deepEqual([r.status, r.body.plan, r.body.billing.cancelsAt], [200, 'explorer', ENDS], 'shown at once, without the webhook');
  assert.equal((await billing(u, 'cancel')).status, 200, 'a second click changes nothing');
  assert.equal((await billing(u, 'switch', { interval: 'year' })).status, 409, 'keep it first');

  r = await billing(u, 'keep');
  assert.equal(r.body.billing.cancelsAt, null);
  await billing(u, 'cancel');
  Object.assign(u.sub, { status: 'canceled', scheduled_change: null });
  await send('subscription.canceled', u);
  const user = await profile(u.id);
  assert.deepEqual([user.plan, user.billing], ['free', null]);
  assert.equal((await call('GET', `/api/users/${u.id}/quests/today`)).body.quests.length, 1);
  assert.equal((await billing(u, 'keep')).status, 409);
  assert.equal((await billing(u, 'card')).status, 409);
  // Buying again starts a new subscription.
  assert.match((await billing(u, 'checkout', { interval: 'year' })).body.url, /for=plan/);
});

test('a failed payment returns the user to free until it is paid', async (t) => {
  const { paddle, billing, subscriber, send, profile } = await setup(t);
  const u = await subscriber();
  u.sub.status = 'past_due';
  await send('subscription.past_due', u);
  let user = await profile(u.id);
  assert.deepEqual([user.plan, user.billing.status], ['free', 'past_due']);
  // Picking a plan now pays the overdue one, not a second subscription.
  assert.equal((await billing(u, 'checkout', { interval: 'month' })).status, 200);
  assert.equal(paddle.txns.at(-1).subscription_id, u.sub.id);
  u.sub.status = 'active';
  await send('subscription.updated', u);
  assert.equal((await profile(u.id)).plan, 'explorer');
  // Cancelling while it is overdue ends it now: there is no paid time left.
  u.sub.status = 'past_due';
  user = (await billing(u, 'cancel')).body;
  assert.deepEqual([u.sub.status, user.plan, user.billing], ['canceled', 'free', null]);
});

test('a paused subscription is ended before a new one can be bought', async (t) => {
  const { billing, subscriber, send, profile } = await setup(t);
  const u = await subscriber();
  u.sub.status = 'paused';
  await send('subscription.paused', u);
  assert.equal((await profile(u.id)).plan, 'free');
  assert.match((await billing(u, 'checkout', { interval: 'month' })).body.url, /for=plan/);
  assert.equal(u.sub.status, 'canceled');
});

test('a subscriber sees the cost, then switches from monthly to yearly', async (t) => {
  const { paddle, billing, subscriber, profile } = await setup(t);
  const u = await subscriber();
  assert.equal((await billing(u, 'checkout', { interval: 'year' })).status, 409, 'no second subscription');
  assert.equal((await billing(u, 'switch/preview', { interval: 'month' })).status, 409);
  assert.deepEqual((await billing(u, 'switch/preview', { interval: 'year' })).body, { action: 'charge', amount: '3120', currency: 'USD' });
  assert.equal((await profile(u.id)).billing.interval, 'month', 'a preview changes nothing');

  paddle.decline = true;
  const declined = await billing(u, 'switch', { interval: 'year' });
  assert.equal(declined.status, 409);
  assert.match(declined.body.error, /pass is unchanged/);
  paddle.decline = false;
  const { body } = await billing(u, 'switch', { interval: 'year' });
  assert.deepEqual([body.plan, body.billing.interval], ['explorer', 'year']);
  assert.deepEqual(paddle.calls.findLast((c) => c.method === 'PATCH').body, { items: [{ price_id: 'pri_year', quantity: 1 }], proration_billing_mode: 'prorated_immediately', on_payment_failure: 'prevent_change' });
});

test('changing card opens the payment page for that subscription', async (t) => {
  const { paddle, billing, subscriber, signUp } = await setup(t);
  const u = await subscriber();
  const { body } = await billing(u, 'card');
  assert.equal(body.url, `https://quests.example/pay?_ptxn=${paddle.txns.at(-1).id}&for=card`);
  assert.equal((await billing(await signUp(), 'card')).status, 409);
});

test('old prices keep their plan; an unknown price fails loudly and changes nothing', async (t) => {
  const { subscriber, send, profile } = await setup(t);
  const u = await subscriber('pri_month_old');
  assert.equal((await profile(u.id)).plan, 'explorer');
  u.sub.items[0].price.id = 'pri_mystery';
  assert.equal((await send('subscription.updated', u)).status, 500);
  assert.equal((await profile(u.id)).plan, 'explorer');
});

test('events for other people, other customers and other types are acknowledged', async (t) => {
  const { paddle, shopper, send, profile } = await setup(t);
  const u = await shopper();
  paddle.subs.push(sub(u.id, u.customer, 'pri_month'));
  assert.equal((await send('subscription.created', { id: randomUUID(), customer: 'ctm_stranger' })).status, 200);
  assert.equal((await send('subscription.created', { id: 'not-a-user', customer: u.customer })).status, 200);
  assert.equal((await send('subscription.created', { customer: u.customer })).status, 200);
  assert.equal((await send('subscription.created', { id: u.id, customer: 'ctm_stranger' })).status, 200);
  assert.equal((await send('transaction.completed', u)).status, 200);
  assert.equal((await profile(u.id)).plan, 'free');
});

test('a Paddle outage gives a plain message, not Paddle\'s', async (t) => {
  const { billing, signUp, paddle } = await setup(t);
  const user = await signUp();
  paddle.down = true;
  const r = await billing(user, 'checkout', { interval: 'year' });
  assert.equal(r.status, 502);
  assert.match(r.body.error, /payment service/);
});

test('a customer missing in Paddle is created again', async (t) => {
  const { billing, paddle, shopper, db } = await setup(t);
  const u = await shopper();
  paddle.customers.clear();
  assert.equal((await billing(u, 'checkout', { interval: 'year' })).status, 200);
  assert.notEqual((await db.getUser(u.id)).billingCustomerId, u.customer);
});

test('two accounts that share a Paddle customer never share a subscription', async (t) => {
  const { billing, paddle, subscriber, signUp, send, profile, db } = await setup(t);
  // The first account moves to another email while Paddle is down, so Paddle
  // keeps the old one. Then someone signs up with the old email.
  const first = await subscriber();
  await db.updateUser(first.id, { email: `${randomUUID()}@example.com` });
  paddle.customers.get(first.customer).status = 'archived';
  const second = await signUp({ email: first.email });
  assert.match((await billing(second, 'checkout', { interval: 'month' })).body.url, /for=plan/);
  assert.equal(paddle.customers.get(first.customer).status, 'active');
  const shared = { id: second.id, customer: first.customer };
  assert.equal((await db.getUser(second.id)).billingCustomerId, first.customer);
  await send('subscription.updated', shared);
  assert.equal((await profile(second.id)).plan, 'free');
  assert.equal((await billing(second, 'card')).status, 409);
  await billing(second, 'cancel');
  assert.deepEqual([first.sub.status, first.sub.scheduled_change], ['active', null]);
});

test('users on the old Legend plan have Explorer, and are moved to it at the next start', async (t) => {
  const { signUp, call } = await setup(t, { env: {} });
  const { id } = await signUp();
  await db.updateUser(id, { plan: 'legend' });
  await call('GET', `/api/users/${id}/billing`); // refreshes the cached user
  assert.equal((await call('GET', `/api/users/${id}/quests/today`)).body.quests.length, 3);
  await db.init();
  if (process.env.DATABASE_URL) assert.equal((await db.getUser(id)).plan, 'explorer');
});

test('deleting an account ends its subscription and open checkouts first', async (t) => {
  const { call, paddle, subscriber, shopper, send, db } = await setup(t);
  const u = await subscriber();
  u.sub.status = 'past_due'; // still collecting
  paddle.down = true;
  const failed = await call('DELETE', `/api/users/${u.id}`);
  assert.equal(failed.status, 503);
  assert.match(failed.body.error, /subscription could not be cancelled/);
  assert.ok(await db.getUser(u.id), 'the account stays');
  paddle.down = false;
  assert.equal((await call('DELETE', `/api/users/${u.id}`)).status, 200);
  assert.equal(await db.getUser(u.id), null);
  assert.equal(u.sub.status, 'canceled');
  assert.equal((await send('subscription.canceled', u)).status, 200, 'the event that follows is harmless');

  const visitor = await shopper();
  visitor.txn.status = 'paid';
  assert.equal((await call('DELETE', `/api/users/${visitor.id}`)).status, 503, 'its subscription is about to start');
  visitor.txn.status = 'ready';
  assert.equal((await call('DELETE', `/api/users/${visitor.id}`)).status, 200);
  assert.equal(visitor.txn.status, 'canceled');
});

test('without keys, an account with a subscription is not deleted', async (t) => {
  const { call, signUp, db } = await setup(t, { env: {} });
  const { id } = await signUp();
  await db.updateUser(id, { billingCustomerId: `ctm_${short()}` });
  await db.applyBilling(id, await db.nextBillingSeq(id), { plan: 'explorer', billingStatus: 'active', billingInterval: 'year', billingCancelsAt: null });
  assert.equal((await call('DELETE', `/api/users/${id}`)).status, 503);
  assert.ok(await db.getUser(id));
});

test('a changed email reaches Paddle, and the change survives Paddle being down', async (t) => {
  const { call, paddle, shopper, db } = await setup(t);
  const u = await shopper();
  const change = async (email) => {
    const token = randomUUID();
    await db.saveEmailToken(createHash('sha256').update(token).digest('hex'), u.id, email, new Date(Date.now() + 60_000).toISOString());
    return (await call('POST', '/api/auth/email', { token })).status;
  };
  const [first, second] = [`${randomUUID()}@example.com`, `${randomUUID()}@example.com`];
  assert.equal(await change(first), 200);
  assert.equal(paddle.customers.get(u.customer).email, first);
  paddle.down = true;
  assert.equal(await change(second), 200);
  assert.equal((await db.getUser(u.id)).email, second);
});

test('the Cloudflare Worker passes the webhook body and signature through unchanged', async (t) => {
  // Node's fetch wants `duplex` for a streamed body; the Workers runtime doesn't.
  const nodeFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => nodeFetch(url, { ...init, duplex: 'half' });
  t.after(() => { globalThis.fetch = nodeFetch; });
  const edgeSecret = 'e'.repeat(40);
  const { app, db, paddle } = await setup(t, { edgeSecret });
  const origin = await app.listen({ port: 0, host: '127.0.0.1' });
  const user = await db.createUser({ name: 'Edge', preferences: normalisePreferences(PREFS) });
  const customer = `ctm_${short()}`;
  await db.updateUser(user.id, { billingCustomerId: customer });
  paddle.subs.push(sub(user.id, customer, 'pri_month'));
  // Spacing, escapes and non-ASCII text that a re-serialised body would lose.
  const payload = `{\n  "event_id": "evt_${short()}", "event_type":"subscription.updated",\n  "data": {"customer_id": "${customer}", "custom_data": {"userId": "${user.id}"}, "note": "caf\\u00e9 é 🧭", "n": 1.0}\n}\n`;
  const res = await worker.fetch(new Request('https://quests.example/api/billing/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8', 'paddle-signature': sign(payload), 'cf-connecting-ip': '3.18.12.63' },
    body: payload,
  }), { API_ORIGIN: origin, EDGE_SECRET: edgeSecret });
  assert.equal(res.status, 200);
  assert.equal((await db.getUser(user.id)).plan, 'explorer');
});

test('only the payment page may load Paddle, with the same rules on every host', async (t) => {
  const app = await buildApp({ logger: false, rateLimitMax: 0, db: sharedDb, cache: createCache(null), billing: null });
  t.after(() => app.close());
  const csp = PAY_PAGE_HEADERS['content-security-policy'];
  const pay = await app.inject('/pay?_ptxn=txn_1');
  assert.equal(pay.statusCode, 200);
  for (const [k, v] of Object.entries(PAY_PAGE_HEADERS)) assert.equal(pay.headers[k], v);
  for (const url of ['/', '/terms', '/privacy', '/refunds']) {
    const res = await app.inject(url);
    assert.equal(res.statusCode, 200, url);
    assert.doesNotMatch(res.headers['content-security-policy'], /paddle/);
  }
  for (const file of ['web/_headers', 'deploy/nginx.conf']) assert.ok(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8').includes(csp), file);
});
