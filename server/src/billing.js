// Stripe subscriptions: Checkout to buy, the customer portal to change or
// cancel, and a webhook that reports what happened.
//
// Without any STRIPE_* variables this is off and plans stay free to change
// (demo mode). With only some of them set the server refuses to start, so a
// typo in one can't quietly hand out paid plans.

import Stripe from 'stripe';

// The plan a subscription gives, and the two ways to pay for it.
const PAID_PLAN = 'explorer';
const PRICE_VARS = { month: 'STRIPE_PRICE_MONTHLY', year: 'STRIPE_PRICE_YEARLY' };
const REQUIRED = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', ...Object.values(PRICE_VARS)];

// Only these give access to the paid plan. past_due (a renewal failed) doesn't;
// access returns when a retry or a new card succeeds.
const GRANTS = new Set(['active', 'trialing']);
// Over for good: buying again starts a new subscription. Anything else still
// exists in Stripe and must be managed there, or the user would pay twice.
const ENDED = new Set(['canceled', 'incomplete_expired']);

// Events that can change what a customer is entitled to.
export const BILLING_EVENTS = new Set([
  'checkout.session.completed',
  'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
  'customer.subscription.paused', 'customer.subscription.resumed',
  'invoice.paid', 'invoice.payment_failed',
]);

/** `stripe` can be injected by tests. Returns null when payments are not configured. */
export function createBilling(env = process.env, { stripe, log = console } = {}) {
  const missing = REQUIRED.filter((k) => !env[k]);
  if (missing.length === REQUIRED.length) return null;
  if (missing.length) throw new Error(`Payments are only partly configured. Missing: ${missing.join(', ')}`);

  // The first price of each list is sold. Later ones are old prices that
  // existing subscribers may still be on.
  const intervalOfPrice = new Map();
  const priceFor = {};
  for (const [interval, name] of Object.entries(PRICE_VARS)) {
    const ids = env[name].split(',').map((s) => s.trim()).filter(Boolean);
    priceFor[interval] = ids[0];
    for (const id of ids.length ? ids : ['']) {
      if (!/^price_\w+$/.test(id)) throw new Error(`${name} must hold price ids (price_...)`);
      if (intervalOfPrice.has(id)) throw new Error(`Stripe price ${id} is listed twice`);
      intervalOfPrice.set(id, interval);
    }
  }
  const api = stripe ?? new Stripe(env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2, timeout: 10_000 });

  const intervalOf = (sub) => sub.items.data.map((i) => intervalOfPrice.get(i.price.id)).find(Boolean) ?? null;
  /** All subscriptions of a customer; none if the customer was deleted in Stripe. */
  async function subscriptions(customer) {
    try {
      return (await api.subscriptions.list({ customer, status: 'all', limit: 100 })).data;
    } catch (e) {
      if (e.code === 'resource_missing') return [];
      throw e;
    }
  }
  const cancelsAt = (sub) => {
    const at = sub.cancel_at ?? (sub.cancel_at_period_end ? sub.items.data[0]?.current_period_end : null);
    return at ? new Date(at * 1000).toISOString() : null;
  };

  /** Close checkouts left open in other tabs, so they can't be paid any more. */
  async function expireCheckouts(customer) {
    const open = await api.checkout.sessions.list({ customer, status: 'open', limit: 100 });
    for (const s of open.data) {
      try {
        await api.checkout.sessions.expire(s.id);
      } catch (e) {
        // It was paid or expired meanwhile; the subscriptions show which.
        if (e.type !== 'StripeInvalidRequestError') throw e;
      }
    }
  }

  /** The user's Stripe customer id, creating the customer if there is none. */
  async function ensureCustomer(user) {
    if (user.stripeCustomerId) {
      try {
        const c = await api.customers.retrieve(user.stripeCustomerId);
        if (!c.deleted) return c.id;
      } catch (e) {
        // E.g. after switching from a sandbox to the live account.
        if (e.code !== 'resource_missing') throw e;
      }
    }
    const c = await api.customers.create(
      { email: user.email, name: user.name, metadata: { userId: user.id } },
      // Two clicks at once get the same customer.
      { idempotencyKey: `questival-customer-${user.id}-${user.stripeCustomerId ?? 'first'}` },
    );
    return c.id;
  }

  /** Portal page, on a given task if possible. */
  async function portal(customer, returnUrl, flow = null) {
    const base = { customer, return_url: returnUrl };
    if (flow) {
      const flow_data = { ...flow, after_completion: { type: 'redirect', redirect: { return_url: returnUrl } } };
      try {
        return (await api.billingPortal.sessions.create({ ...base, flow_data })).url;
      } catch (e) {
        // Stripe refuses a task the portal settings don't allow, or one that
        // makes no sense now (cancelling twice). The plain portal still helps.
        if (e.type !== 'StripeInvalidRequestError') throw e;
        log.warn?.(`billing: portal refused ${flow.type}, opening the plain portal: ${e.message}`);
      }
    }
    return (await api.billingPortal.sessions.create(base)).url;
  }

  return {
    ensureCustomer,

    /** Throws unless Stripe signed exactly these bytes, recently. */
    verifyEvent: (rawBody, signature) => api.webhooks.constructEvent(rawBody, signature, env.STRIPE_WEBHOOK_SECRET),

    /**
     * Where to send someone who picked monthly or yearly: Checkout for a new
     * subscription, the portal to change an existing one.
     */
    async buyUrl(customer, { userId, interval, successUrl, cancelUrl, portalUrl }) {
      // Before looking for a subscription, so none can start after the check.
      await expireCheckouts(customer);
      const current = (await subscriptions(customer)).find((s) => !ENDED.has(s.status));
      if (current) {
        const item = current.items.data[0];
        const change = GRANTS.has(current.status) && intervalOf(current) !== interval;
        return portal(customer, portalUrl, change ? {
          type: 'subscription_update_confirm',
          subscription_update_confirm: { subscription: current.id, items: [{ id: item.id, price: priceFor[interval], quantity: 1 }] },
        } : null);
      }
      const session = await api.checkout.sessions.create({
        mode: 'subscription',
        customer,
        client_reference_id: userId,
        line_items: [{ price: priceFor[interval], quantity: 1 }],
        subscription_data: { metadata: { userId } },
        success_url: successUrl,
        cancel_url: cancelUrl,
      });
      return session.url;
    },

    /** The customer portal, or its cancel page. */
    async manageUrl(customer, { cancel = false, returnUrl }) {
      const sub = cancel ? (await subscriptions(customer)).find((s) => !ENDED.has(s.status) && !cancelsAt(s)) : null;
      return portal(customer, returnUrl, sub ? { type: 'subscription_cancel', subscription_cancel: { subscription: sub.id } } : null);
    },

    async updateEmail(customer, email) {
      await api.customers.update(customer, { email });
    },

    /**
     * For a deleted account: end every subscription now, without a refund,
     * then delete the customer. Stripe keeps the past invoices.
     */
    async removeCustomer(customer) {
      try {
        await expireCheckouts(customer);
        for (const s of await subscriptions(customer)) if (!ENDED.has(s.status)) await api.subscriptions.cancel(s.id);
        await api.customers.del(customer);
      } catch (e) {
        if (e.code !== 'resource_missing') throw e; // already gone, e.g. on a second try
      }
    },

    /** What the customer is entitled to right now, asked from Stripe. */
    async entitlement(customer) {
      const live = (await subscriptions(customer)).filter((s) => !ENDED.has(s.status));
      const paid = live.filter((s) => GRANTS.has(s.status));
      // Should there be two, the one that isn't ending counts.
      const known = paid.filter(intervalOf).sort((a, b) => Boolean(cancelsAt(a)) - Boolean(cancelsAt(b)));
      // Failing makes Stripe retry and shows up in its dashboard. Guessing
      // would drop a paying customer to the free plan.
      if (paid.length && !known.length) throw new Error(`Subscription ${paid[0].id} has a price that is in neither ${PRICE_VARS.month} nor ${PRICE_VARS.year}`);
      if (paid.length > 1) log.warn?.(`billing: customer ${customer} has ${paid.length} paid subscriptions`);
      const sub = known[0] ?? live[0];
      return {
        plan: known[0] ? PAID_PLAN : 'free',
        billingStatus: sub?.status ?? null,
        billingInterval: sub ? intervalOf(sub) : null,
        billingCancelsAt: sub ? cancelsAt(sub) : null,
      };
    },
  };
}
