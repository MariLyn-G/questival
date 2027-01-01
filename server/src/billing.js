// Paddle subscriptions. Paddle is the seller ("merchant of record"): it takes
// the payment, handles sales tax and pays out. People pay in Paddle's form on
// our /pay page; switching, cancelling and changing card go through its API,
// and a webhook reports what happened.
//
// Without any PADDLE_* variables this is off and plans stay free to change
// (demo mode). With only some of them set the server refuses to start, so a
// typo in one can't quietly hand out paid plans.

import { createHmac, timingSafeEqual } from 'node:crypto';

// The plan a subscription gives, and the two ways to pay for it.
const PAID_PLAN = 'explorer';
const PRICE_VARS = { month: 'PADDLE_PRICE_MONTHLY', year: 'PADDLE_PRICE_YEARLY' };
const REQUIRED = ['PADDLE_API_KEY', 'PADDLE_CLIENT_TOKEN', 'PADDLE_WEBHOOK_SECRET', ...Object.values(PRICE_VARS)];

// Only these give access to the paid plan. past_due (a renewal failed) doesn't;
// access returns when a retry or a new card succeeds.
const GRANTS = new Set(['active', 'trialing']);

// Paddle's own libraries allow 5 seconds. A sleeping Render instance takes up
// to a minute to wake, and the delivery waits that long in the Worker.
const SIGNATURE_MAX_AGE = 5 * 60;

/** Paddle refused a request (status 4xx) or didn't answer properly. */
export class PaddleError extends Error {
  constructor(message, { status = 0, code = null, detail = '' } = {}) {
    super(message);
    Object.assign(this, { status, code, detail });
  }
}

/** The request makes no sense for the user's subscription. `message` is for the user. */
export class BillingStateError extends Error {}

/** `fetch` can be injected by tests. Returns null when payments are not configured. */
export function createBilling(env = process.env, { fetch = globalThis.fetch, log = console } = {}) {
  const missing = REQUIRED.filter((k) => !env[k]);
  if (missing.length === REQUIRED.length) return null;
  if (missing.length) throw new Error(`Payments are only partly configured. Missing: ${missing.join(', ')}`);

  const keyKind = /^pdl_(live|sdbx)_apikey_/.exec(env.PADDLE_API_KEY)?.[1];
  const tokenKind = /^(live|test)_/.exec(env.PADDLE_CLIENT_TOKEN)?.[1];
  if (!keyKind) throw new Error('PADDLE_API_KEY must start with pdl_live_apikey_ or pdl_sdbx_apikey_');
  if (!tokenKind) throw new Error('PADDLE_CLIENT_TOKEN must start with live_ or test_');
  const sandbox = keyKind === 'sdbx';
  if (sandbox !== (tokenKind === 'test')) throw new Error('PADDLE_API_KEY and PADDLE_CLIENT_TOKEN must both be live or both be sandbox');

  // The first price of each list is sold. Later ones are old prices that
  // existing subscribers may still be on.
  const intervalOfPrice = new Map();
  const priceFor = {};
  for (const [interval, name] of Object.entries(PRICE_VARS)) {
    const ids = env[name].split(',').map((s) => s.trim()).filter(Boolean);
    priceFor[interval] = ids[0];
    for (const id of ids.length ? ids : ['']) {
      if (!/^pri_\w+$/.test(id)) throw new Error(`${name} must hold price ids (pri_...)`);
      if (intervalOfPrice.has(id)) throw new Error(`Paddle price ${id} is listed twice`);
      intervalOfPrice.set(id, interval);
    }
  }

  const base = sandbox ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com';
  /** One API call; returns `data`. Reads are tried twice, writes once. */
  async function call(method, path, body) {
    for (let left = method === 'GET' ? 1 : 0; ; left--) {
      let failure;
      try {
        const res = await fetch(base + path, {
          method,
          headers: { authorization: `Bearer ${env.PADDLE_API_KEY}`, 'paddle-version': '1', ...(body ? { 'content-type': 'application/json' } : {}) },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        });
        const json = await res.json().catch(() => null);
        if (res.ok && json) return json.data;
        const { code, detail } = json?.error ?? {};
        failure = new PaddleError(`Paddle answered ${res.status} to ${method} ${path}: ${code ?? 'no error code'} ${detail ?? ''}`, { status: res.status, code, detail });
      } catch (e) {
        failure = new PaddleError(`No answer from Paddle to ${method} ${path}: ${e.message}`);
      }
      const passing = failure.status === 0 || failure.status >= 500;
      if (!passing || left <= 0) throw failure;
    }
  }

  const intervalOf = (sub) => sub.items.map((i) => intervalOfPrice.get(i.price.id)).find(Boolean) ?? null;
  const cancelsAt = (sub) => (sub.scheduled_change?.action === 'cancel' ? new Date(sub.scheduled_change.effective_at).toISOString() : null);
  // Paddle has one customer per email address, so two accounts can share one:
  // someone changes their email here and the old address signs up again. What
  // belongs to whom is decided by the user id on the payment.
  const ownedBy = (userId) => (x) => x.custom_data?.userId === userId;

  /** The user's subscriptions that haven't ended. */
  async function subscriptions(customer, userId) {
    const all = await call('GET', `/subscriptions?customer_id=${customer}&per_page=200`);
    return all.filter(ownedBy(userId)).filter((s) => s.status !== 'canceled');
  }
  /** Checkouts that aren't finished. Paddle moves a paid one on to `completed` within seconds. */
  async function transactions(customer, userId, status) {
    const all = await call('GET', `/transactions?customer_id=${customer}&status=${status}&origin=api&per_page=30`);
    return all.filter(ownedBy(userId));
  }
  const cancelNow = (sub) => call('POST', `/subscriptions/${sub.id}/cancel`, { effective_from: 'immediately' });
  const items = (interval) => [{ price_id: priceFor[interval], quantity: 1 }];

  /** The subscription to switch, or a reason why there is none. */
  async function switchable(customer, userId, interval) {
    const sub = (await subscriptions(customer, userId)).find((s) => GRANTS.has(s.status));
    if (!sub) throw new BillingStateError('There is no active subscription to switch');
    if (cancelsAt(sub)) throw new BillingStateError('Your pass is set to end. Keep it first, then switch.');
    if (intervalOf(sub) === interval) throw new BillingStateError(`You already pay per ${interval}`);
    return sub;
  }
  // A change of billing period can only be charged right away. Paddle takes
  // off the unused part of the current period, and keeps the old price if the
  // charge fails.
  const switchTo = (interval) => ({ items: items(interval), proration_billing_mode: 'prorated_immediately', on_payment_failure: 'prevent_change' });

  return {
    /** What the /pay page needs to open Paddle's form. The token is public by design. */
    client: { token: env.PADDLE_CLIENT_TOKEN, sandbox },

    /** Throws unless Paddle signed exactly these bytes, recently. */
    verifyEvent(rawBody, header, now = Date.now()) {
      const parts = header.split(';').map((p) => p.trim().split('='));
      const ts = parts.find(([k]) => k === 'ts')?.[1] ?? '';
      if (!/^\d+$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > SIGNATURE_MAX_AGE) throw new Error('Signature missing or too old');
      const expected = createHmac('sha256', env.PADDLE_WEBHOOK_SECRET).update(`${ts}:`).update(rawBody).digest();
      // While a secret is being replaced there can be more than one h1.
      const ok = parts.some(([k, v]) => {
        const given = k === 'h1' ? Buffer.from(v ?? '', 'hex') : Buffer.alloc(0);
        return given.length === expected.length && timingSafeEqual(given, expected);
      });
      if (!ok) throw new Error('Wrong signature');
      const e = JSON.parse(rawBody);
      return {
        id: e.event_id,
        type: e.event_type,
        // Only subscription events change what someone is entitled to.
        userId: e.event_type?.startsWith('subscription.') ? e.data?.custom_data?.userId ?? null : null,
        customer: e.data?.customer_id ?? null,
      };
    },

    /** The Paddle customer for this user's email, created if there is none. */
    async ensureCustomer(user) {
      if (user.billingCustomerId) {
        try {
          return (await call('GET', `/customers/${user.billingCustomerId}`)).id;
        } catch (e) {
          // E.g. after switching from the sandbox to the live account.
          if (e.status !== 404) throw e;
        }
      }
      try {
        return (await call('POST', '/customers', { email: user.email, name: user.name })).id;
      } catch (e) {
        if (e.code !== 'customer_already_exists') throw e;
      }
      const [found] = await call('GET', `/customers?email=${encodeURIComponent(user.email)}&status=active,archived`);
      if (!found) throw new PaddleError('Paddle says the customer exists but doesn\'t list it');
      if (found.status === 'archived') await call('PATCH', `/customers/${found.id}`, { status: 'active' });
      return found.id;
    },

    /** The transaction to pay for a new subscription, or for one that is overdue. */
    async startCheckout(customer, { userId, interval }) {
      // Before the subscriptions: one that is paid in between then shows up there.
      const open = await transactions(customer, userId, 'draft,ready,paid');
      const subs = await subscriptions(customer, userId);
      if (subs.some((s) => GRANTS.has(s.status))) throw new BillingStateError('You already have a paid pass');
      if (open.some((t) => t.status === 'paid')) throw new BillingStateError('Your last payment is still being confirmed. Try again in a minute.');
      const overdue = subs.find((s) => s.status === 'past_due');
      if (overdue) return (await call('GET', `/subscriptions/${overdue.id}/update-payment-method-transaction`)).id;
      // A paused one could start again later and charge next to the new one.
      for (const s of subs) await cancelNow(s);

      // One open checkout per user, so two tabs can't both be paid.
      const [reuse, ...extra] = open;
      for (const t of extra) await call('PATCH', `/transactions/${t.id}`, { status: 'canceled' });
      if (!reuse) return (await call('POST', '/transactions', { items: items(interval), customer_id: customer, custom_data: { userId } })).id;
      if (reuse.items[0]?.price?.id !== priceFor[interval]) await call('PATCH', `/transactions/${reuse.id}`, { items: items(interval) });
      return reuse.id;
    },

    /** The transaction that replaces the card. If a renewal failed it also pays that. */
    async startCardChange(customer, userId) {
      const [sub] = (await subscriptions(customer, userId)).filter((s) => s.status !== 'paused');
      if (!sub) throw new BillingStateError('There is no subscription to manage');
      return (await call('GET', `/subscriptions/${sub.id}/update-payment-method-transaction`)).id;
    },

    /** What switching would cost now: { action: 'charge' | 'credit', amount, currency }, in the currency's smallest unit. */
    async previewSwitch(customer, userId, interval) {
      const sub = await switchable(customer, userId, interval);
      const { update_summary: s } = await call('PATCH', `/subscriptions/${sub.id}/preview`, switchTo(interval));
      if (!s?.result) throw new PaddleError('The preview has no total');
      return { action: s.result.action, amount: s.result.amount, currency: s.result.currency_code };
    },

    async switchInterval(customer, userId, interval) {
      const sub = await switchable(customer, userId, interval);
      try {
        await call('PATCH', `/subscriptions/${sub.id}`, switchTo(interval));
      } catch (e) {
        if (!(e.status >= 400 && e.status < 500) || [401, 403, 429].includes(e.status)) throw e;
        log.warn?.(`billing: switch refused: ${e.message}`);
        throw new BillingStateError('The switch didn\'t go through and your pass is unchanged. Change your card, or try again later.');
      }
    },

    /** Ends at the end of the paid period. With nothing paid for, it ends now. */
    async cancel(customer, userId) {
      for (const s of await subscriptions(customer, userId)) {
        if (!GRANTS.has(s.status)) await cancelNow(s);
        else if (!cancelsAt(s)) await call('POST', `/subscriptions/${s.id}/cancel`, { effective_from: 'next_billing_period' });
      }
    },

    /** Takes back a cancellation that hasn't happened yet. */
    async keep(customer, userId) {
      const sub = (await subscriptions(customer, userId)).find((s) => GRANTS.has(s.status));
      if (!sub) throw new BillingStateError('Your subscription has ended. You can start a new one.');
      if (cancelsAt(sub)) await call('PATCH', `/subscriptions/${sub.id}`, { scheduled_change: null });
    },

    async updateEmail(customer, email) {
      await call('PATCH', `/customers/${customer}`, { email });
    },

    /**
     * For a deleted account: close open checkouts and end every subscription
     * now. Paddle, as the seller, keeps the customer and the receipts.
     */
    async endAll(customer, userId) {
      try {
        for (const t of await transactions(customer, userId, 'draft,ready,paid')) {
          // Its subscription is about to appear and must be ended too.
          if (t.status === 'paid') throw new PaddleError('A payment is still being processed');
          await call('PATCH', `/transactions/${t.id}`, { status: 'canceled' });
        }
        for (const s of await subscriptions(customer, userId)) await cancelNow(s);
      } catch (e) {
        if (e.status !== 404) throw e; // no such customer, e.g. a sandbox one
      }
    },

    /** What the user is entitled to right now, asked from Paddle. */
    async entitlement(customer, userId) {
      const subs = await subscriptions(customer, userId);
      const paid = subs.filter((s) => GRANTS.has(s.status));
      // Should there be two, the one that isn't ending counts.
      const known = paid.filter(intervalOf).sort((a, b) => Boolean(cancelsAt(a)) - Boolean(cancelsAt(b)));
      // Failing makes Paddle retry and shows up in its dashboard. Guessing
      // would drop a paying customer to the free plan.
      if (paid.length && !known.length) throw new Error(`Subscription ${paid[0].id} has a price that is in neither ${PRICE_VARS.month} nor ${PRICE_VARS.year}`);
      if (paid.length > 1) log.warn?.(`billing: user ${userId} has ${paid.length} paid subscriptions`);
      const sub = known[0] ?? subs[0];
      return {
        plan: known[0] ? PAID_PLAN : 'free',
        billingStatus: sub?.status ?? null,
        billingInterval: sub ? intervalOf(sub) : null,
        billingCancelsAt: sub ? cancelsAt(sub) : null,
      };
    },
  };
}
