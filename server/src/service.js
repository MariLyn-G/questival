// Business logic. Routes stay thin; the hot paths here are read-through
// cached so a typical request costs one Redis GET and some arithmetic.

import { QUEST_BY_ID } from './data/quests.js';
import { PLANS, normalisePreferences, recommend, todayKey } from './engine/recommend.js';

const USER_TTL = 300; // seconds
const DAILY_TTL = 36 * 3600;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.statusCode = status;
  }
}

export function createService({ db, cache, now = () => new Date() }) {
  const userKey = (id) => `user:${id}`;
  const dailyKey = (id, day) => `daily:${id}:${day}`;

  async function getUser(id) {
    const cached = await cache.get(userKey(id));
    if (cached) return cached;
    const user = await db.getUser(id);
    if (!user) throw new HttpError(404, 'User not found');
    await cache.set(userKey(id), user, USER_TTL);
    return user;
  }

  async function writeUser(user) {
    await cache.set(userKey(user.id), user, USER_TTL);
    return user;
  }

  // `keep` defaults to the quests completed today according to the database,
  // so a lost or deleted cache entry can't hand out a fresh daily allowance.
  async function buildDaily(user, day, rerolls = 0, keep = null, avoid = []) {
    const plan = PLANS[user.plan] ?? PLANS.free;
    keep ??= await db.completedOnDay(user.id, day);
    const done = await db.completedIds(user.id);
    const exclude = new Set([...done, ...avoid, ...keep]);
    const fresh = recommend(user.preferences, {
      seed: `${user.id}:${day}:${rerolls}`,
      count: Math.max(0, plan.questsPerDay - keep.length),
      exclude,
    });
    const keptQuests = keep.map((id) => ({ ...QUEST_BY_ID.get(id), match: null, reasons: ['Completed today'] }));
    return {
      day,
      rerolls,
      quests: [...keptQuests, ...fresh].map((q) => ({
        id: q.id,
        match: q.match,
        reasons: q.reasons,
      })),
      completed: keep,
    };
  }

  function hydrate(daily, plan) {
    return {
      day: daily.day,
      rerollsUsed: daily.rerolls,
      rerollsLeft: Math.max(0, plan.rerollsPerDay - daily.rerolls),
      quests: daily.quests.map((q) => ({
        ...QUEST_BY_ID.get(q.id),
        match: q.match,
        reasons: q.reasons,
        completed: daily.completed.includes(q.id),
      })),
    };
  }

  // Re-pick today's open quests after a preference or plan change. Completed
  // quests and the reroll count carry over, otherwise each change would reset
  // the daily quest and reroll limits.
  async function repickDaily(user, day = todayKey(now())) {
    const current = await cache.get(dailyKey(user.id, day));
    const daily = await buildDaily(user, day, current?.rerolls ?? 0);
    await cache.set(dailyKey(user.id, day), daily, DAILY_TTL);
  }

  async function getDaily(user, day = todayKey(now())) {
    let daily = await cache.get(dailyKey(user.id, day));
    if (!daily) {
      daily = await buildDaily(user, day);
      await cache.set(dailyKey(user.id, day), daily, DAILY_TTL);
    }
    return daily;
  }

  return {
    plans: () => Object.values(PLANS),

    previewQuests(rawPrefs, count = 3) {
      const prefs = normalisePreferences(rawPrefs);
      // Anonymous preview: same prefs on the same day give the same results.
      return recommend(prefs, { seed: `preview:${todayKey(now())}:${JSON.stringify(prefs)}`, count: Math.min(count, 5) });
    },

    async subscribe({ name, email, preferences, plan = 'free' }) {
      if (!PLANS[plan]) throw new HttpError(400, 'Unknown plan');
      const user = await db.createUser({ name, email, preferences: normalisePreferences(preferences) });
      const withPlan = plan === 'free' ? user : await db.updateUser(user.id, { plan });
      return writeUser(withPlan);
    },

    getUser,

    async updatePreferences(id, rawPrefs) {
      await getUser(id);
      const user = await db.updateUser(id, { preferences: normalisePreferences(rawPrefs) });
      // New preferences mean today's open quests should be re-picked.
      await repickDaily(user);
      return writeUser(user);
    },

    async changePlan(id, plan) {
      if (!PLANS[plan]) throw new HttpError(400, 'Unknown plan');
      await getUser(id);
      // Payment would be captured here (e.g. Stripe Checkout + webhook)
      // before the plan is switched.
      const user = await db.updateUser(id, { plan });
      await repickDaily(user);
      return writeUser(user);
    },

    async todaysQuests(id) {
      const user = await getUser(id);
      return hydrate(await getDaily(user), PLANS[user.plan] ?? PLANS.free);
    },

    async reroll(id) {
      const user = await getUser(id);
      const plan = PLANS[user.plan] ?? PLANS.free;
      const day = todayKey(now());
      const current = await getDaily(user, day);
      if (current.rerolls >= plan.rerollsPerDay) {
        throw new HttpError(403, plan.rerollsPerDay === 0 ? 'Rerolls are a paid feature' : 'No rerolls left today');
      }
      const avoid = current.quests.map((q) => q.id);
      const daily = await buildDaily(user, day, current.rerolls + 1, current.completed, avoid);
      await cache.set(dailyKey(id, day), daily, DAILY_TTL);
      return hydrate(daily, plan);
    },

    async complete(id, questId) {
      const user = await getUser(id);
      const day = todayKey(now());
      const daily = await getDaily(user, day);
      if (!daily.quests.some((q) => q.id === questId)) throw new HttpError(400, 'That quest is not on today\'s list');
      const quest = QUEST_BY_ID.get(questId);
      const plan = PLANS[user.plan] ?? PLANS.free;
      const result = await db.completeQuest(id, questId, quest.xp, day, plan.questsPerDay);
      if (!result) throw new HttpError(404, 'User not found');
      if (result.limitReached) throw new HttpError(403, 'Daily quest limit reached');
      if (!daily.completed.includes(questId)) {
        daily.completed.push(questId);
        await cache.set(dailyKey(id, day), daily, DAILY_TTL);
      }
      await writeUser(result.user);
      return { user: result.user, xpEarned: result.alreadyDone ? 0 : quest.xp, alreadyDone: result.alreadyDone };
    },

    async history(id) {
      await getUser(id);
      const rows = await db.listCompletions(id);
      return rows.map((r) => ({ ...r, quest: QUEST_BY_ID.get(r.questId) ?? null }));
    },
  };
}
