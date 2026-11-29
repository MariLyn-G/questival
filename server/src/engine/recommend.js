// Recommendation engine: scores every quest against a user's preferences and
// characteristics, then picks a diverse top-N. Pure and synchronous: about
// 60 quests x a handful of arithmetic ops, i.e. microseconds per call.

import { QUESTS, CATEGORIES } from '../data/quests.js';

export const TRAITS = {
  introvert: { reason: 'Works well for introverts', categories: { wellness: 1, creative: 1, learning: 0.5 }, tags: { calm: 1, writing: 0.5 }, socialBias: 'solo' },
  extrovert: { reason: 'Lots of people involved', categories: { social: 1.5, food: 0.5 }, tags: { 'new-people': 1, public: 0.5, hosting: 1 }, socialBias: 'group' },
  curious: { reason: 'Something new to learn', categories: { learning: 1.5, urban: 0.5 }, tags: { curious: 1, culture: 0.5, science: 0.5 } },
  creative: { reason: 'You get to make something', categories: { creative: 1.5 }, tags: { drawing: 0.5, music: 0.5, writing: 0.5, design: 0.5 } },
  active: { reason: 'Gets you moving', categories: { outdoors: 1, adventure: 1 }, tags: { sport: 1, body: 0.5 }, energyBias: 1 },
  calm: { reason: 'Low-key and calming', categories: { wellness: 1.5 }, tags: { calm: 1, mindful: 1 }, energyBias: -1 },
  adventurous: { reason: 'Has a bit of risk in it', categories: { adventure: 1.5 }, tags: { spontaneous: 1, explore: 0.5 }, boldnessBias: 1 },
  caring: { reason: 'Helps someone else', categories: { kindness: 1.5 }, tags: { gratitude: 0.5, community: 1, connection: 0.5 } },
  foodie: { reason: 'Food is the main event', categories: { food: 1.5 }, tags: { cooking: 0.5, dining: 0.5, baking: 0.5 } },
  nature: { reason: 'Gets you outside', categories: { outdoors: 1.5 }, tags: { nature: 1, gardening: 0.5 } },
};

export const PLANS = {
  free: { id: 'free', name: 'Wanderer', priceMonthly: 0, questsPerDay: 1, rerollsPerDay: 0, streakProtection: false, groupQuests: false, earlySeasonal: false },
  explorer: { id: 'explorer', name: 'Explorer', priceMonthly: 4.99, questsPerDay: 3, rerollsPerDay: 3, streakProtection: true, groupQuests: false, earlySeasonal: false },
  legend: { id: 'legend', name: 'Legend', priceMonthly: 9.99, questsPerDay: 5, rerollsPerDay: 10, streakProtection: true, groupQuests: true, earlySeasonal: true },
};

// Quest Post: printed quest cards mailed monthly, an add-on to any plan.
// $3.99/month including shipping. Mail fulfilment is not built yet.
export const ADDONS = {
  questPost: { id: 'questPost', name: 'Quest Post', priceMonthly: 3.99, cardsPerMonth: 4 },
};

// How quests reach the user: in the app, by mail, or both.
export const DELIVERY = ['app', 'app+letters', 'letters'];

export const DEFAULT_PREFERENCES = Object.freeze({
  interests: [],
  traits: [],
  energy: 2,
  budget: 1,
  minutes: 60,
  social: 'either',
  setting: 'either',
  boldness: 2,
  delivery: 'app',
});

export function normalisePreferences(p = {}) {
  const clamp = (v, lo, hi, d) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
  const oneOf = (v, opts, d) => (opts.includes(v) ? v : d);
  return {
    interests: [...new Set((p.interests ?? []).filter((c) => CATEGORIES.includes(c)))],
    traits: [...new Set((p.traits ?? []).filter((t) => t in TRAITS))],
    energy: clamp(p.energy, 1, 3, DEFAULT_PREFERENCES.energy),
    budget: clamp(p.budget, 0, 2, DEFAULT_PREFERENCES.budget),
    minutes: clamp(p.minutes, 5, 1440, DEFAULT_PREFERENCES.minutes),
    social: oneOf(p.social, ['solo', 'group', 'either'], 'either'),
    setting: oneOf(p.setting, ['indoor', 'outdoor', 'either'], 'either'),
    boldness: clamp(p.boldness, 1, 3, DEFAULT_PREFERENCES.boldness),
    delivery: oneOf(p.delivery, DELIVERY, DEFAULT_PREFERENCES.delivery),
  };
}

// Small, fast seeded PRNG so the same user sees the same quests all day
// (stable across workers and replicas without shared state).
function hashString(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Returns null if the quest is incompatible, otherwise { score, reasons }. */
export function scoreQuest(quest, prefs) {
  // Hard constraints: never suggest something the user can't do right now.
  if (quest.budget > prefs.budget) return null;
  if (quest.minutes > prefs.minutes * 1.25) return null;
  if (prefs.social === 'solo' && quest.social === 'group') return null;
  if (prefs.setting !== 'either' && quest.setting !== 'either' && quest.setting !== prefs.setting) return null;

  let score = 0;
  const reasons = [];

  if (prefs.interests.includes(quest.category)) {
    score += 3;
    reasons.push(`You picked ${quest.category}`);
  }

  let energyTarget = prefs.energy;
  let boldTarget = prefs.boldness;
  for (const t of prefs.traits) {
    const trait = TRAITS[t];
    const catBoost = trait.categories[quest.category] ?? 0;
    let tagBoost = 0;
    for (const tag of quest.tags) tagBoost += trait.tags[tag] ?? 0;
    if (trait.socialBias && quest.social === trait.socialBias) tagBoost += 0.5;
    if (catBoost + tagBoost > 0) {
      score += catBoost + tagBoost;
      reasons.push(trait.reason);
    }
    energyTarget += (trait.energyBias ?? 0) * 0.5;
    boldTarget += (trait.boldnessBias ?? 0) * 0.5;
  }

  // Energy: closer is better, overshooting hurts more than undershooting.
  const de = quest.energy - energyTarget;
  score -= Math.abs(de) * (de > 0 ? 1.25 : 0.75);

  // Boldness: the sweet spot is matching or one notch of stretch.
  const db = quest.boldness - boldTarget;
  if (Math.abs(db) < 0.5) score += 1;
  else if (db > 0 && db <= 1) {
    score += 0.5;
    reasons.push('One step past your comfort zone');
  } else if (db > 1) score -= 1.5;
  else score -= 0.5;

  if (prefs.social === 'group' && quest.social === 'group') score += 0.75;
  if (prefs.setting !== 'either' && quest.setting === prefs.setting) score += 0.5;
  // Prefer quests that use the available time well over trivially short ones.
  score += Math.min(quest.minutes / prefs.minutes, 1) * 0.5;

  return { score, reasons: [...new Set(reasons)].slice(0, 3) };
}

/**
 * @param {object} prefs   normalised preferences
 * @param {object} opts    { seed, count, exclude:Set<string> }
 */
export function recommend(prefs, { seed = 'anon', count = 3, exclude = new Set() } = {}) {
  const rand = mulberry32(hashString(seed));
  const scored = [];
  for (const quest of QUESTS) {
    if (exclude.has(quest.id)) continue;
    const s = scoreQuest(quest, prefs);
    if (!s) continue;
    // Jitter gives variety day to day without overriding real preferences.
    scored.push({ quest, score: s.score + rand() * 1.5, reasons: s.reasons });
  }
  scored.sort((a, b) => b.score - a.score);

  // Diversity: no more than one quest per category until we run out.
  const picked = [];
  const usedCats = new Set();
  for (const pass of [true, false]) {
    for (const item of scored) {
      if (picked.length >= count) break;
      if (picked.includes(item)) continue;
      if (pass && usedCats.has(item.quest.category)) continue;
      picked.push(item);
      usedCats.add(item.quest.category);
    }
  }

  return picked.map(({ quest, score, reasons }) => ({
    ...quest,
    match: Math.max(1, Math.min(99, Math.round(50 + score * 8))),
    reasons: reasons.length ? reasons : ['Something different from your usual'],
  }));
}

export function todayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}
