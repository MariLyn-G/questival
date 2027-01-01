// Payments: checkout, the signed webhook and plan changes, against a fake
// Stripe API. Signatures are made and checked by the real Stripe library.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { buildApp } from '../src/app.js';
import { createBilling } from '../src/billing.js';
import { normalisePreferences } from '../src/engine/recommend.js';
import { createDb } from '../src/store/db.js';
import { createCache } from '../src/store/cache.js';
import { createPhotoStore } from '../src/store/photos.js';
import worker from '../../cloudflare/worker.js';
import { sessionInject } from './sessions.js';

const WHSEC = 'whsec_test_secret';
const ENV = { STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_PRICE_MONTHLY: 'price_month,price_month_old', STRIPE_PRICE_YEARLY: 'price_year' };
const { webhooks } = new Stripe('sk_test_fake');
const quiet = { warn() {}, error() {} };
const PREFS = { interests: ['food'], budget: 2, minutes: 1440 };

const stripeError = (type, code) => Object.assign(new Error(`${type} ${code}`), { type, code, statusCode: 400 });

// Just enough of Stripe: customers, subscriptions, checkout and portal sessions.
function fakeStripe() {
  const s = { customers: new Map(), subs: [], sessions: [], portals: [], refuseFlows: false, down: false, beforeList: null };
  const up = () => { if (s.down) throw Object.assign(new Error('secret detail'), { type: 'StripeAPIError', statusCode: 401 }); };
  s.api = {
    webhooks,
    customers: {
      async create(p) { up(); const c = { id: `cus_${randomUUID().slice(0, 8)}`, ...p }; s.customers.set(c.id, c); return c; },
      async retrieve(id) { up(); if (!s.customers.has(id)) throw stripeError('StripeInvalidRequestError', 'resource_missing'); return s.customers.get(id); },
      async update(id, p) { up(); return Object.assign(s.customers.get(id), p); },
      async del(id) { up(); if (!s.customers.delete(id)) throw stripeError('StripeInvalidRequestError', 'resource_missing'); return { id, deleted: true }; },
    },
    subscriptions: {
      async list({ customer }) {
        up();
        const data = structuredClone(s.subs.filter((x) => x.customer === customer));
        await s.beforeList?.();
        return { data };
      },
      async cancel(id) { up(); return Object.assign(s.subs.find((x) => x.id === id), { status: 'canceled' }); },
    },
    checkout: { sessions: {
      async create(p) { up(); const x = { id: `cs_${s.sessions.length}`, status: 'open', url: `https://checkout.test/${s.sessions.length}`, ...p }; s.sessions.push(x); return x; },
      async list({ customer, status }) { up(); return { data: s.sessions.filter((x) => x.customer === customer && x.status === status) }; },
      async expire(id) { s.sessions.find((x) => x.id === id).status = 'expired'; },
    } },
    billingPortal: { sessions: {
      async create(p) {
        up();
        if (p.flow_data && s.refuseFlows) throw stripeError('StripeInvalidRequestError');
        s.portals.push(p);
        return { url: `https://portal.test/${s.portals.length}` };
      },
    } },
  };
  return s;
}

const sub = (customer, price, status = 'active', extra = {}) => ({
  id: `sub_${randomUUID().slice(0, 8)}`, customer, status, cancel_at: null, cancel_at_period_end: false,
  items: { data: [{ id: 'si_1', price: { id: price }, current_period_end: 1_800_000_000 }] }, ...extra,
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
  const stripe = fakeStripe();
  const app = await buildApp({
    logger: false, rateLimitMax: 0, serveStatic: false, db: sharedDb, cache: createCache(null), photos: createPhotoStore({ PHOTO_DIR: '/nonexistent' }),
    appUrl: 'https://quests.example', edgeSecret, billing: createBilling(env, { stripe: stripe.api, log: quiet }),
  });
  t.after(() => app.close());
  const inject = sessionInject(app);
  const call = async (method, url, payload) => {
    const res = await inject({ method, url, payload });
    return { status: res.statusCode, body: res.json() };
  };
  const signUp = async (extra = {}) => (await call('POST', '/api/subscriptions', { name: 'Payer', email: `${randomUUID()}@example.com`, preferences: PREFS, ...extra })).body;
  const send = async (type, customer, { id = `evt_${randomUUID()}`, secret = WHSEC, timestamp, tamper = (b) => b, pad = '' } = {}) => {
    const payload = JSON.stringify({ id, object: 'event', type, data: { object: { customer, pad } } }, null, 2);
    const signature = webhooks.generateTestHeaderString({ payload, secret, timestamp });
    const res = await app.inject({ method: 'POST', url: '/api/billing/webhook', headers: { 'content-type': 'application/json; charset=utf-8', 'stripe-signature': signature }, payload: tamper(payload) });
    return { status: res.statusCode, body: res.json() };
  };
  // Sign up and go to checkout; returns the user and their Stripe customer id.
  const shopper = async (interval = 'month') => {
    const user = await signUp();
    const { status, body } = await call('POST', `/api/users/${user.id}/billing/checkout`, { interval });
    assert.equal(status, 200);
    return { id: user.id, url: body.url, customer: (await db.getUser(user.id)).stripeCustomerId };
  };
  const subscriber = async (price = 'price_month') => {
    const u = await shopper();
    const s = sub(u.customer, price);
    stripe.subs.push(s);
    stripe.sessions.find((x) => x.customer === u.customer).status = 'complete';
    assert.equal((await send('checkout.session.completed', u.customer)).status, 200);
    return { ...u, sub: s };
  };
  const profile = async (id) => (await call('GET', `/api/users/${id}`)).body;
  return { app, db, stripe, call, signUp, send, shopper, subscriber, profile };
}

test('configuration: off without keys, refused when incomplete', () => {
  assert.equal(createBilling({}), null);
  assert.equal(createBilling({ STRIPE_SECRET_KEY: '' }), null);
  assert.throws(() => createBilling({ STRIPE_SECRET_KEY: 'sk_test_x' }), /Missing: STRIPE_WEBHOOK_SECRET/);
  assert.throws(() => createBilling({ ...ENV, STRIPE_PRICE_YEARLY: 'price_month' }), /listed twice/);
  assert.throws(() => createBilling({ ...ENV, STRIPE_PRICE_YEARLY: 'prod_123' }), /price ids/);
});

test('demo mode: plans stay free to change and there is no billing', async (t) => {
  const { call, signUp } = await setup(t, { env: {} });
  assert.equal((await call('GET', '/api/meta')).body.payments, false);
  const user = await signUp({ plan: 'legend' });
  assert.equal(user.plan, 'explorer', 'Legend is part of Explorer now');
  assert.ok(!('billing' in user));
  assert.equal((await call('PUT', `/api/users/${user.id}/plan`, { plan: 'free' })).body.plan, 'free');
  assert.equal((await call('PUT', `/api/users/${user.id}/plan`, { plan: 'explorer' })).body.plan, 'explorer');
  assert.equal((await call('POST', `/api/users/${user.id}/billing/checkout`, { interval: 'year' })).status, 404);
  assert.equal((await call('POST', `/api/users/${user.id}/billing/portal`)).status, 404);
  assert.equal((await call('POST', '/api/billing/webhook', {})).status, 404);
});

test('with payments on, neither sign-up nor changePlan gives a paid plan', async (t) => {
  const { call, signUp, profile } = await setup(t);
  assert.equal((await call('GET', '/api/meta')).body.payments, true);
  const user = await signUp({ plan: 'legend' });
  assert.equal(user.plan, 'free');
  assert.equal(user.billing, null);
  assert.ok(!('stripeCustomerId' in user));
  assert.equal((await call('PUT', `/api/users/${user.id}/plan`, { plan: 'legend' })).status, 402);
  assert.equal((await profile(user.id)).plan, 'free');
});

test('checkout opens a subscription session but does not change the plan', async (t) => {
  const { stripe, shopper, profile, call, signUp } = await setup(t);
  const { id, url, customer } = await shopper('year');
  const session = stripe.sessions.at(-1);
  assert.equal(url, session.url);
  assert.equal(session.mode, 'subscription');
  assert.equal(session.customer, customer);
  assert.deepEqual(session.line_items, [{ price: 'price_year', quantity: 1 }]);
  assert.equal(session.success_url, 'https://quests.example/?billing=success');
  assert.equal((await profile(id)).plan, 'free');

  // A second try reuses the customer and closes the first checkout.
  await call('POST', `/api/users/${id}/billing/checkout`, { interval: 'month' });
  assert.equal(session.status, 'expired');
  assert.equal(stripe.sessions.at(-1).customer, customer);
  assert.equal(stripe.customers.size, 1);

  assert.equal((await call('POST', `/api/users/${id}/billing/checkout`, { interval: 'week' })).status, 400);
  const noEmail = await signUp({ email: undefined });
  assert.equal((await call('POST', `/api/users/${noEmail.id}/billing/checkout`, { interval: 'year' })).status, 400);
});

test('checkout and portal need the session of that user', async (t) => {
  const { app, signUp } = await setup(t);
  const { id } = await signUp();
  for (const [method, path, payload] of [['POST', 'checkout', { interval: 'year' }], ['POST', 'portal', {}]]) {
    assert.equal((await app.inject({ method, url: `/api/users/${id}/billing/${path}`, payload })).statusCode, 401);
  }
});

test('a paid yearly checkout gives the plan and today\'s extra quests', async (t) => {
  const { call, stripe, send, shopper } = await setup(t);
  const { id, customer } = await shopper('year');
  assert.equal((await call('GET', `/api/users/${id}/quests/today`)).body.quests.length, 1);
  stripe.subs.push(sub(customer, 'price_year'));
  assert.deepEqual((await send('checkout.session.completed', customer)).body, { received: true });
  const user = (await call('GET', `/api/users/${id}/billing`)).body;
  assert.equal(user.plan, 'explorer');
  assert.deepEqual(user.billing, { status: 'active', interval: 'year', cancelsAt: null });
  assert.equal((await call('GET', `/api/users/${id}/quests/today`)).body.quests.length, 3);
});

test('the webhook refuses anything Stripe did not sign', async (t) => {
  const { app, stripe, shopper, send, profile } = await setup(t);
  const { id, customer } = await shopper();
  stripe.subs.push(sub(customer, 'price_month'));
  const type = 'customer.subscription.created';
  assert.equal((await send(type, customer, { secret: 'whsec_other' })).status, 400, 'wrong secret');
  assert.equal((await send(type, customer, { tamper: (b) => JSON.stringify(JSON.parse(b)) })).status, 400, 'same JSON, other bytes');
  assert.equal((await send(type, customer, { timestamp: Math.floor(Date.now() / 1000) - 3600 })).status, 400, 'replayed an hour later');
  for (const headers of [{}, { 'content-type': 'application/json' }]) {
    assert.equal((await app.inject({ method: 'POST', url: '/api/billing/webhook', headers, payload: headers['content-type'] ? '{}' : undefined })).statusCode, 400, 'unsigned');
  }
  assert.equal((await profile(id)).plan, 'free');
  assert.equal((await send(type, customer, { pad: 'x'.repeat(100_000) })).status, 200, 'a large event fits');
  assert.equal((await profile(id)).plan, 'explorer');
});

test('an event is handled once; a failed one can be retried', async (t) => {
  const { stripe, shopper, send, profile } = await setup(t);
  const { id, customer } = await shopper();
  stripe.subs.push(sub(customer, 'price_month'));
  const event = { id: `evt_${randomUUID()}` };
  stripe.down = true;
  const failed = await send('invoice.paid', customer, event);
  assert.equal(failed.status, 500);
  assert.doesNotMatch(JSON.stringify(failed.body), /secret detail/);
  assert.equal((await profile(id)).plan, 'free');
  stripe.down = false;
  assert.deepEqual((await send('invoice.paid', customer, event)).body, { received: true });
  assert.equal((await profile(id)).plan, 'explorer');
  assert.deepEqual((await send('invoice.paid', customer, event)).body, { received: true, duplicate: true });
});

test('a late event applies the current state, not the old one', async (t) => {
  const { stripe, subscriber, send, profile } = await setup(t);
  const u = await subscriber();
  u.sub.status = 'canceled';
  await send('customer.subscription.deleted', u.customer);
  await send('customer.subscription.created', u.customer); // delivered late
  assert.equal((await profile(u.id)).plan, 'free');
  assert.equal(stripe.subs.length, 1);
});

test('a slow look-up cannot overwrite a newer one', async (t) => {
  const { stripe, subscriber, send, profile } = await setup(t);
  const u = await subscriber();
  // The first look-up reads "active", then stalls while the subscription ends
  // and a second event is handled completely.
  stripe.beforeList = async () => {
    stripe.beforeList = null;
    u.sub.status = 'canceled';
    await send('customer.subscription.deleted', u.customer);
  };
  assert.equal((await send('customer.subscription.updated', u.customer)).status, 200);
  assert.equal((await profile(u.id)).plan, 'free');
});

test('cancelling keeps the plan until the period ends, then returns to free', async (t) => {
  const { call, stripe, subscriber, send, profile } = await setup(t);
  const u = await subscriber();
  assert.equal((await call('PUT', `/api/users/${u.id}/plan`, { plan: 'free' })).status, 409, 'must cancel in Stripe');
  assert.equal((await call('POST', `/api/users/${u.id}/billing/portal`, { cancel: true })).status, 200);
  assert.deepEqual(stripe.portals.at(-1).flow_data.subscription_cancel, { subscription: u.sub.id });

  u.sub.cancel_at_period_end = true;
  await send('customer.subscription.updated', u.customer);
  let user = await profile(u.id);
  assert.equal(user.plan, 'explorer');
  assert.equal(user.billing.cancelsAt, new Date(1_800_000_000_000).toISOString());
  await call('POST', `/api/users/${u.id}/billing/portal`, { cancel: true });
  assert.equal(stripe.portals.at(-1).flow_data, undefined, 'already cancelled: the plain portal');

  u.sub.status = 'canceled';
  await send('customer.subscription.deleted', u.customer);
  user = await profile(u.id);
  assert.equal(user.plan, 'free');
  assert.equal(user.billing, null);
  assert.equal((await call('GET', `/api/users/${u.id}/quests/today`)).body.quests.length, 1);
  // Buying again starts a new subscription.
  assert.match((await call('POST', `/api/users/${u.id}/billing/checkout`, { interval: 'year' })).body.url, /checkout/);
});

test('a failed payment returns the user to free until it is paid', async (t) => {
  const { call, stripe, subscriber, send, profile } = await setup(t);
  const u = await subscriber();
  for (const status of ['past_due', 'unpaid', 'paused', 'incomplete']) {
    u.sub.status = status;
    await send('invoice.payment_failed', u.customer);
    const user = await profile(u.id);
    assert.equal(user.plan, 'free', status);
    assert.equal(user.billing.status, status);
  }
  // Picking a plan now opens the portal to fix the card, not a second subscription.
  const before = stripe.sessions.length;
  assert.match((await call('POST', `/api/users/${u.id}/billing/checkout`, { interval: 'month' })).body.url, /portal/);
  assert.equal(stripe.sessions.length, before);
  u.sub.status = 'active';
  await send('invoice.paid', u.customer);
  assert.equal((await profile(u.id)).plan, 'explorer');
});

test('a subscriber switches from monthly to yearly in the portal', async (t) => {
  const { call, stripe, subscriber, send, profile } = await setup(t);
  const u = await subscriber();
  await call('POST', `/api/users/${u.id}/billing/checkout`, { interval: 'year' });
  assert.deepEqual(stripe.portals.at(-1).flow_data.subscription_update_confirm, { subscription: u.sub.id, items: [{ id: 'si_1', price: 'price_year', quantity: 1 }] });
  assert.equal((await profile(u.id)).billing.interval, 'month', 'not before Stripe says so');
  u.sub.items.data[0].price.id = 'price_year';
  await send('customer.subscription.updated', u.customer);
  const after = await profile(u.id);
  assert.deepEqual([after.plan, after.billing.interval], ['explorer', 'year']);
  // Portal settings that don't allow it: the plain portal still opens.
  stripe.refuseFlows = true;
  assert.equal((await call('POST', `/api/users/${u.id}/billing/checkout`, { interval: 'month' })).status, 200);
});

test('old prices keep their plan; an unknown price fails loudly and changes nothing', async (t) => {
  const { subscriber, send, profile } = await setup(t);
  const u = await subscriber('price_month_old');
  assert.equal((await profile(u.id)).plan, 'explorer');
  u.sub.items.data[0].price.id = 'price_mystery';
  assert.equal((await send('customer.subscription.updated', u.customer)).status, 500);
  assert.equal((await profile(u.id)).plan, 'explorer');
});

test('events for other customers and other types are acknowledged', async (t) => {
  const { stripe, shopper, send, profile } = await setup(t);
  assert.equal((await send('invoice.paid', 'cus_stranger')).status, 200);
  const { id, customer } = await shopper();
  stripe.subs.push(sub(customer, 'price_month'));
  assert.equal((await send('customer.updated', customer)).status, 200);
  assert.equal((await profile(id)).plan, 'free');
});

test('a Stripe outage gives a plain message, not Stripe\'s', async (t) => {
  const { call, signUp, stripe } = await setup(t);
  const { id } = await signUp();
  stripe.down = true;
  const r = await call('POST', `/api/users/${id}/billing/checkout`, { interval: 'year' });
  assert.equal(r.status, 502);
  assert.match(r.body.error, /payment service/);
});

test('a customer missing in Stripe is created again', async (t) => {
  const { call, stripe, shopper, db } = await setup(t);
  const { id, customer } = await shopper();
  stripe.customers.clear();
  assert.equal((await call('POST', `/api/users/${id}/billing/checkout`, { interval: 'year' })).status, 200);
  assert.notEqual((await db.getUser(id)).stripeCustomerId, customer);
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
  const { call, stripe, subscriber, shopper, send, db } = await setup(t);
  const u = await subscriber();
  u.sub.status = 'past_due'; // still collecting
  stripe.down = true;
  const failed = await call('DELETE', `/api/users/${u.id}`);
  assert.equal(failed.status, 503);
  assert.match(failed.body.error, /subscription could not be cancelled/);
  assert.ok(await db.getUser(u.id), 'the account stays');
  stripe.down = false;
  assert.equal((await call('DELETE', `/api/users/${u.id}`)).status, 200);
  assert.equal(await db.getUser(u.id), null);
  assert.equal(u.sub.status, 'canceled');
  assert.ok(!stripe.customers.has(u.customer));
  assert.equal((await send('customer.subscription.deleted', u.customer)).status, 200, 'the event that follows is harmless');

  const visitor = await shopper();
  assert.equal((await call('DELETE', `/api/users/${visitor.id}`)).status, 200);
  assert.equal(stripe.sessions.find((x) => x.customer === visitor.customer).status, 'expired');
});

test('without keys, an account with a subscription is not deleted', async (t) => {
  const { call, signUp, db } = await setup(t, { env: {} });
  const { id } = await signUp();
  await db.updateUser(id, { stripeCustomerId: `cus_${randomUUID().slice(0, 8)}` });
  await db.applyBilling(id, await db.nextBillingSeq(id), { plan: 'explorer', billingStatus: 'active', billingInterval: 'year', billingCancelsAt: null });
  assert.equal((await call('DELETE', `/api/users/${id}`)).status, 503);
  assert.ok(await db.getUser(id));
});

test('a changed email reaches Stripe, and the change survives Stripe being down', async (t) => {
  const { call, stripe, shopper, db } = await setup(t);
  const u = await shopper();
  const change = async (email) => {
    const token = randomUUID();
    await db.saveEmailToken(createHash('sha256').update(token).digest('hex'), u.id, email, new Date(Date.now() + 60_000).toISOString());
    return (await call('POST', '/api/auth/email', { token })).status;
  };
  const [first, second] = [`${randomUUID()}@example.com`, `${randomUUID()}@example.com`];
  assert.equal(await change(first), 200);
  assert.equal(stripe.customers.get(u.customer).email, first);
  stripe.down = true;
  assert.equal(await change(second), 200);
  assert.equal((await db.getUser(u.id)).email, second);
});

test('the Cloudflare Worker passes the webhook body and signature through unchanged', async (t) => {
  // Node's fetch wants `duplex` for a streamed body; the Workers runtime doesn't.
  const nodeFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => nodeFetch(url, { ...init, duplex: 'half' });
  t.after(() => { globalThis.fetch = nodeFetch; });
  const edgeSecret = 'e'.repeat(40);
  const { app, db, stripe } = await setup(t, { edgeSecret });
  const origin = await app.listen({ port: 0, host: '127.0.0.1' });
  const user = await db.createUser({ name: 'Edge', preferences: normalisePreferences(PREFS) });
  const customer = `cus_${randomUUID().slice(0, 8)}`;
  await db.updateUser(user.id, { stripeCustomerId: customer });
  stripe.subs.push(sub(customer, 'price_month'));
  // Spacing, escapes and non-ASCII text that a re-serialised body would lose.
  const payload = `{\n  "id": "evt_${randomUUID()}", "type":"invoice.paid",\n  "data": {"object": {"customer": "${customer}", "note": "caf\\u00e9 é 🧭", "n": 1.0}}\n}\n`;
  const res = await worker.fetch(new Request('https://quests.example/api/billing/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8', 'stripe-signature': webhooks.generateTestHeaderString({ payload, secret: WHSEC }), 'cf-connecting-ip': '3.18.12.63' },
    body: payload,
  }), { API_ORIGIN: origin, EDGE_SECRET: edgeSecret });
  assert.equal(res.status, 200);
  assert.equal((await db.getUser(user.id)).plan, 'explorer');
});
