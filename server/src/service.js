// Business logic. Routes stay thin; the hot paths here are read-through
// cached so a typical request costs one Redis GET and some arithmetic.

import { QUEST_BY_ID } from './data/quests.js';
import { processPhoto } from './store/photos.js';
import { PLANS, currentStreak, dailyCapacity, dayDiff, isValidTimeZone, nextDayStart, normalisePreferences, recommend, todayKey } from './engine/recommend.js';

const USER_TTL = 300; // seconds
const DAILY_TTL = 36 * 3600;
// Changing time zone moves the user's "today". Without a limit, flipping
// between UTC+14 and UTC-12 would give two days' worth of quests at once.
export const TIME_ZONE_CHANGE_DAYS = 7;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.statusCode = status;
  }
}

export function createService({ db, cache, photos = null, now = () => new Date() }) {
  const userKey = (id) => `user:${id}`;
  const dailyKey = (id, day) => `daily:${id}:${day}`;
  const planOf = (user) => PLANS[user.plan] ?? PLANS.free;
  const dayOf = (user) => todayKey(now(), user.timeZone);

  // What the API returns: the stored streak only counts while it is unbroken.
  function present(user) {
    return { ...user, streak: currentStreak(user, dayOf(user), planOf(user).streakProtection) };
  }

  async function loadUser(id) {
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
    const plan = planOf(user);
    keep ??= await db.completedOnDay(user.id, day);
    const fresh = recommend(user.preferences, {
      seed: `${user.id}:${day}:${rerolls}`,
      count: Math.max(0, plan.questsPerDay - keep.length),
      exclude: new Set([...avoid, ...keep]),
      lastDone: await db.lastDoneDays(user.id),
      today: day,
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

  function hydrate(daily, user) {
    const plan = planOf(user);
    return {
      day: daily.day,
      nextDayAt: nextDayStart(now(), user.timeZone).toISOString(),
      capacity: dailyCapacity(user.preferences),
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

  // The database holds the daily list; the cache holds a copy. Losing the
  // cache (a restart, a container going to sleep) must not reset rerolls.
  async function saveDaily(userId, daily, opts) {
    const ok = await db.saveDaily(userId, daily.day, { rerolls: daily.rerolls, quests: daily.quests }, opts);
    if (ok) await cache.set(dailyKey(userId, daily.day), daily, DAILY_TTL);
    else await cache.del(dailyKey(userId, daily.day));
    return ok;
  }

  async function getDaily(user, day = dayOf(user)) {
    const cached = await cache.get(dailyKey(user.id, day));
    if (cached) return cached;
    const saved = await db.getDaily(user.id, day);
    if (saved) {
      const daily = { day, rerolls: saved.rerolls, quests: saved.quests, completed: await db.completedOnDay(user.id, day) };
      await cache.set(dailyKey(user.id, day), daily, DAILY_TTL);
      return daily;
    }
    const daily = await buildDaily(user, day);
    await saveDaily(user.id, daily);
    return daily;
  }

  // Re-pick today's open quests after a preference or plan change. Completed
  // quests and the reroll count carry over, otherwise each change would reset
  // the daily quest and reroll limits.
  async function repickDaily(user, day = dayOf(user)) {
    const current = await getDaily(user, day);
    await saveDaily(user.id, await buildDaily(user, day, current.rerolls), { ifRerolls: current.rerolls });
  }

  return {
    plans: () => Object.values(PLANS),

    previewCapacity: (rawPrefs) => dailyCapacity(normalisePreferences(rawPrefs)),

    previewQuests(rawPrefs, count = 3) {
      const prefs = normalisePreferences(rawPrefs);
      // Anonymous preview: same prefs on the same day give the same results.
      return recommend(prefs, { seed: `preview:${todayKey(now())}:${JSON.stringify(prefs)}`, count: Math.min(count, 5) });
    },

    async subscribe({ name, email, preferences, plan = 'free', timeZone = 'UTC' }) {
      if (!PLANS[plan]) throw new HttpError(400, 'Unknown plan');
      if (!isValidTimeZone(timeZone)) throw new HttpError(400, 'Unknown time zone');
      const user = await db.createUser({ name, email, timeZone, preferences: normalisePreferences(preferences) });
      const withPlan = plan === 'free' ? user : await db.updateUser(user.id, { plan });
      return present(await writeUser(withPlan));
    },

    async getUser(id) {
      return present(await loadUser(id));
    },

    async updatePreferences(id, rawPrefs) {
      await loadUser(id);
      const user = await db.updateUser(id, { preferences: normalisePreferences(rawPrefs) });
      // New preferences mean today's open quests should be re-picked.
      await repickDaily(user);
      return present(await writeUser(user));
    },

    async changeTimeZone(id, timeZone) {
      if (!isValidTimeZone(timeZone)) throw new HttpError(400, 'Unknown time zone');
      const user = await loadUser(id);
      if (user.timeZone === timeZone) return present(user);
      if (user.timeZoneChangedAt && dayDiff(user.timeZoneChangedAt.slice(0, 10), now().toISOString().slice(0, 10)) < TIME_ZONE_CHANGE_DAYS) {
        throw new HttpError(429, `Time zone can be changed once every ${TIME_ZONE_CHANGE_DAYS} days`);
      }
      const updated = await db.updateUser(id, { timeZone, timeZoneChangedAt: now().toISOString() });
      return present(await writeUser(updated));
    },

    async changePlan(id, plan) {
      if (!PLANS[plan]) throw new HttpError(400, 'Unknown plan');
      await loadUser(id);
      // Payment would be captured here (e.g. Stripe Checkout + webhook)
      // before the plan is switched.
      const user = await db.updateUser(id, { plan });
      await repickDaily(user);
      return present(await writeUser(user));
    },

    async todaysQuests(id) {
      const user = await loadUser(id);
      return hydrate(await getDaily(user), user);
    },

    async reroll(id) {
      const user = await loadUser(id);
      const plan = planOf(user);
      const day = dayOf(user);
      const current = await getDaily(user, day);
      if (current.rerolls >= plan.rerollsPerDay) {
        throw new HttpError(403, plan.rerollsPerDay === 0 ? 'Rerolls are a paid feature' : 'No rerolls left today');
      }
      const avoid = current.quests.map((q) => q.id);
      const daily = await buildDaily(user, day, current.rerolls + 1, current.completed, avoid);
      if (!(await saveDaily(id, daily, { ifRerolls: current.rerolls }))) {
        throw new HttpError(409, 'Your quests changed in another tab. Reload and try again.');
      }
      return hydrate(daily, user);
    },

    async complete(id, questId, note = null) {
      const user = await loadUser(id);
      const day = dayOf(user);
      const daily = await getDaily(user, day);
      if (!daily.quests.some((q) => q.id === questId)) throw new HttpError(400, 'That quest is not on today\'s list');
      const quest = QUEST_BY_ID.get(questId);
      const plan = planOf(user);
      const result = await db.completeQuest(id, questId, quest.xp, day, {
        maxPerDay: plan.questsPerDay,
        protection: plan.streakProtection,
        note: note?.trim() || null,
      });
      if (!result) throw new HttpError(404, 'User not found');
      if (result.limitReached) throw new HttpError(403, 'Daily quest limit reached');
      if (!daily.completed.includes(questId)) {
        daily.completed.push(questId);
        await cache.set(dailyKey(id, day), daily, DAILY_TTL);
      }
      await writeUser(result.user);
      return { user: present(result.user), xpEarned: result.alreadyDone ? 0 : quest.xp, alreadyDone: result.alreadyDone };
    },

    async history(id) {
      await loadUser(id);
      const rows = await db.listCompletions(id);
      return rows.map(({ photoId, ...r }) => ({
        ...r,
        quest: QUEST_BY_ID.get(r.questId) ?? null,
        photo: photoId ? { full: `/api/users/${id}/photos/${photoId}`, thumb: `/api/users/${id}/photos/${photoId}?size=thumb` } : null,
      }));
    },

    // Attach a photo to a quest completed today. A second upload replaces the first.
    async addPhoto(id, questId, upload) {
      const user = await loadUser(id);
      const day = dayOf(user);
      if (!(await db.completedOnDay(id, day)).includes(questId)) {
        throw new HttpError(409, 'Complete the quest first, then add a photo');
      }
      const photoId = await photos.put(id, await processPhoto(upload));
      const result = await db.setCompletionPhoto(id, questId, day, photoId);
      if (!result) {
        await photos.remove(id, photoId);
        throw new HttpError(409, 'Complete the quest first, then add a photo');
      }
      if (result.previous) await photos.remove(id, result.previous);
      return { photo: { full: `/api/users/${id}/photos/${photoId}`, thumb: `/api/users/${id}/photos/${photoId}?size=thumb` } };
    },

    async getPhoto(id, photoId, size) {
      await loadUser(id);
      return photos.read(id, photoId, size);
    },
  };
}
