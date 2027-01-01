// Recommendation engine: scores every quest against a user's preferences and
// characteristics, then picks a diverse top-N. Pure and synchronous: about
// 60 quests x a handful of arithmetic ops, i.e. microseconds per call.

import { QUESTS, CATEGORIES, QUEST_BY_ID } from '../data/quests.js';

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

// `together`: unlocks crews (ongoing groups). One member with it is enough.
export const PLANS = {
  free: { id: 'free', name: 'Wanderer', priceMonthly: 0, priceYearly: 0, questsPerDay: 1, rerollsPerDay: 0, streakProtection: false, earlySeasonal: false, together: false },
  // The prices are only shown; what people pay is set in Paddle (README, Payments).
  explorer: { id: 'explorer', name: 'Explorer', priceMonthly: 4.99, priceYearly: 35, questsPerDay: 3, rerollsPerDay: 3, streakProtection: true, earlySeasonal: true, together: true },
};

// Legend was a second paid plan. Explorer took over its features.
export const currentPlanId = (id) => (id === 'legend' ? 'explorer' : id);

// How quests reach the user. Only 'app' is offered: Quest Post (printed cards
// by mail) is on hold. The others stay valid for profiles that picked them.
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

// Repeats: a quest the user has done can come back, but new quests always go
// first. Each tier is only used when the ones before it can't fill the list.
// A plain 60-day cooldown would leave most users with an empty list for weeks
// once they've done every quest that fits them.
export const REPEAT_TIERS = [60, 21, 7];
// Variants of one template ("Cook a dish from Peru", "... from Korea") count
// as different quests, but two of them shouldn't come within a few days of
// each other, and a list never holds two of them.
export const TEMPLATE_GAP_DAYS = 3;

const templateOf = (id) => QUEST_BY_ID.get(id)?.template ?? id;

function repeatTier(lastDay, today) {
  if (!lastDay || !today) return 0;
  const days = dayDiff(lastDay, today);
  const i = REPEAT_TIERS.findIndex((min) => days >= min);
  return i === -1 ? null : i + 1;
}

/**
 * @param {object} prefs   normalised preferences
 * @param {object} opts    { seed, count, exclude:Set<string>, lastDone:Map<questId, day>, today }
 */
export function recommend(prefs, { seed = 'anon', count = 3, exclude = new Set(), lastDone = new Map(), today = null, taste = null, weather = null, season = null } = {}) {
  const rand = mulberry32(hashString(seed));
  // Excluding a quest (today's list, a reroll) also excludes its siblings.
  const excludedTemplates = new Set([...exclude].map(templateOf));
  const templateLast = new Map();
  for (const [id, day] of lastDone) {
    const t = templateOf(id);
    if (!templateLast.has(t) || templateLast.get(t) < day) templateLast.set(t, day);
  }
  const scored = [];
  for (const quest of QUESTS) {
    if (exclude.has(quest.id) || excludedTemplates.has(quest.template)) continue;
    // Seasonal quests only show in their season (Explorer: a week early).
    const seasonal = seasonalReason(quest, season);
    if (seasonal === false) continue;
    // A quest the user voted down never comes back.
    if (taste?.quests.get(quest.id) === -1) continue;
    const tLast = templateLast.get(quest.template);
    if (tLast && today && dayDiff(tLast, today) < TEMPLATE_GAP_DAYS) continue;
    const last = lastDone.get(quest.id);
    const tier = repeatTier(last, today);
    if (tier == null) continue;
    const s = scoreQuest(quest, prefs);
    if (!s) continue;
    const ctx = contextScore(quest, { taste, weather, season });
    const extra = [...(seasonal ? [seasonal] : []), ...ctx.reasons];
    const reasons = [...extra, ...s.reasons, ...(tier ? [`Done ${dayDiff(last, today)} days ago. Try it somewhere new`] : [])].slice(0, 3);
    // Jitter gives variety day to day without overriding real preferences.
    scored.push({ quest, tier, score: s.score + ctx.score + (seasonal ? 1.5 : 0) + rand() * 1.5, reasons });
  }
  scored.sort((a, b) => a.tier - b.tier || b.score - a.score);

  // Fill from the freshest tier first. Within a tier, no more than one quest
  // per category until that tier runs out.
  const picked = [];
  const usedCats = new Set();
  const usedTemplates = new Set();
  const tiers = [...new Set(scored.map((x) => x.tier))];
  for (const tier of tiers) {
    for (const pass of [true, false]) {
      for (const item of scored) {
        if (picked.length >= count) break;
        if (item.tier !== tier || picked.includes(item) || usedTemplates.has(item.quest.template)) continue;
        if (pass && usedCats.has(item.quest.category)) continue;
        picked.push(item);
        usedCats.add(item.quest.category);
        usedTemplates.add(item.quest.template);
      }
    }
  }

  return picked.map(({ quest, score, reasons }) => ({
    ...quest,
    match: Math.max(1, Math.min(99, Math.round(50 + score * 8))),
    reasons: reasons.length ? reasons : ['Something different from your usual'],
  }));
}

export function dayDiff(a, b) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

// ---------- capacity ----------
/**
 * Roughly how many quests a day a profile can sustain once the first run of
 * new quests is used up. A single quest can come back every 7 days; a
 * template every 3 days (or every 7 days per variant if it has fewer than 3).
 * Used to warn before someone pays for more quests a day than fit them.
 */
export function dailyCapacity(prefs) {
  const variants = new Map();
  for (const quest of QUESTS) {
    // Seasonal quests are a bonus a few months a year, not steady supply.
    if (!quest.seasons && scoreQuest(quest, prefs)) variants.set(quest.template, (variants.get(quest.template) ?? 0) + 1);
  }
  const minGap = REPEAT_TIERS.at(-1);
  let perDay = 0;
  for (const n of variants.values()) perDay += Math.min(1 / TEMPLATE_GAP_DAYS, n / minGap);
  return { baseQuests: variants.size, perDay: Math.floor(perDay * 10) / 10 };
}

// ---------- time zones ----------
// A user's "day" is their local calendar date, so daily quests, limits and
// streaks roll over at their midnight, not UTC midnight.
const formatters = new Map();
function formatter(tz) {
  let f = formatters.get(tz);
  if (!f) {
    // en-CA formats dates as YYYY-MM-DD.
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    formatters.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

export function todayKey(date = new Date(), tz = 'UTC') {
  return formatter(isValidTimeZone(tz) ? tz : 'UTC').format(date);
}

/** The first instant after `date` that falls on the next local day (DST-safe). */
export function nextDayStart(date = new Date(), tz = 'UTC') {
  const today = todayKey(date, tz);
  let lo = date.getTime();
  let hi = lo + 27 * 3600_000;
  while (hi - lo > 1) { // ~27 steps
    const mid = Math.floor((lo + hi) / 2);
    if (todayKey(new Date(mid), tz) === today) lo = mid;
    else hi = mid;
  }
  return new Date(hi);
}

// ---------- streaks ----------
// Paid plans with streak protection get one missed day forgiven per 7 days.
export const FREEZE_EVERY_DAYS = 7;
// Anyone can bank streak freezes by meeting their weekly goal; each one
// covers one missed day. Banked freezes are capped so they stay special.
export const FREEZE_BANK_MAX = 2;
export const DEFAULT_WEEKLY_GOAL = 3;

function freezeAvailable(user, day) {
  return !user.streakFreezeDay || dayDiff(user.streakFreezeDay, day) >= FREEZE_EVERY_DAYS;
}

/**
 * How the missed days between the last completion and `day` would be covered:
 * the plan's weekly forgiveness first, then banked freezes. Returns null if
 * they can't all be covered.
 */
function coverGap(user, day, protection) {
  const missed = dayDiff(user.lastCompletedDay, day) - 1;
  if (missed <= 0) return { usedPlan: false, usedFreezes: 0 };
  const usedPlan = protection && freezeAvailable(user, day);
  const fromBank = missed - (usedPlan ? 1 : 0);
  if (fromBank > (user.streakFreezes ?? 0)) return null;
  return { usedPlan, usedFreezes: fromBank };
}

/** Streak after completing a quest on `day`. Returns { streak, freezeDay, freezes, usedFreezes }. */
export function nextStreak(user, day, protection = false) {
  const keep = { streak: user.streak, freezeDay: user.streakFreezeDay ?? null, freezes: user.streakFreezes ?? 0, usedFreezes: 0 };
  if (!user.lastCompletedDay) return { ...keep, streak: 1 };
  const d = dayDiff(user.lastCompletedDay, day);
  if (d <= 0) return { ...keep, streak: Math.max(1, user.streak) };
  if (d === 1) return { ...keep, streak: user.streak + 1 };
  const cover = coverGap(user, day, protection);
  if (!cover) return { ...keep, streak: 1 };
  const freezeDay = cover.usedPlan ? addDays(day, -1) : keep.freezeDay;
  return { streak: user.streak + 1, freezeDay, freezes: keep.freezes - cover.usedFreezes, usedFreezes: cover.usedFreezes };
}

/** The streak to show today: 0 once a missed day can't be covered. */
export function currentStreak(user, today, protection = false) {
  if (!user.lastCompletedDay) return 0;
  const d = dayDiff(user.lastCompletedDay, today);
  if (d <= 1) return user.streak;
  return coverGap(user, today, protection) ? user.streak : 0;
}

export function addDays(day, n) {
  return new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Monday of the week `day` falls in (weeks run Monday to Sunday). */
export function weekStart(day) {
  const dow = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(day, -dow);
}

/**
 * After a completion: if this week's distinct quest days reach the goal for
 * the first time, bank a freeze. `daysThisWeek` includes `day`.
 */
export function weeklyReward(user, day, daysThisWeek, freezes) {
  const week = weekStart(day);
  const goal = user.weeklyGoal ?? DEFAULT_WEEKLY_GOAL;
  if (daysThisWeek < goal || user.goalWeek === week) return { freezes, goalWeek: user.goalWeek ?? null, goalReached: false };
  return { freezes: Math.min(FREEZE_BANK_MAX, freezes + 1), goalWeek: week, goalReached: true };
}

// ---------- context: feedback, weather, season ----------
// Why someone voted a quest down. Each one nudges future picks differently.
export const FEEDBACK_REASONS = {
  'too-pricey': 'Too pricey',
  'too-long': 'Takes too long',
  'too-bold': 'Too far out of my comfort zone',
  'not-my-vibe': 'Not my vibe',
  'not-now': 'Wrong time or weather',
};

/** Turns feedback rows ({ questId, vote: 1|-1, reasons }) into scoring hints. */
export function buildTaste(rows = []) {
  const taste = { quests: new Map(), templates: new Map(), categories: new Map(), pricey: null, long: null, bold: null };
  const bump = (m, k, v) => m.set(k, (m.get(k) ?? 0) + v);
  const lowest = (cur, v) => (cur == null ? v : Math.min(cur, v));
  for (const r of rows) {
    const q = QUEST_BY_ID.get(r.questId);
    if (!q) continue;
    taste.quests.set(q.id, r.vote);
    bump(taste.templates, q.template ?? q.id, r.vote);
    const reasons = r.reasons ?? [];
    if (r.vote > 0) bump(taste.categories, q.category, 1);
    if (r.vote < 0 && reasons.includes('not-my-vibe')) bump(taste.categories, q.category, -1);
    if (r.vote < 0 && reasons.includes('too-pricey') && q.budget > 0) taste.pricey = lowest(taste.pricey, q.budget);
    if (r.vote < 0 && reasons.includes('too-long')) taste.long = lowest(taste.long, q.minutes);
    if (r.vote < 0 && reasons.includes('too-bold')) taste.bold = lowest(taste.bold, q.boldness);
  }
  return taste;
}

const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const WET_CODES = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99]);

/**
 * Open-Meteo daily values to a simple description:
 * { code, tMax, tMin, precip, wet, cold, hot, nice, label }.
 */
export function describeWeather({ code, tMax, tMin = null, precip = 0 }) {
  const wet = WET_CODES.has(code) || precip >= 60;
  const snow = [71, 73, 75, 77, 85, 86].includes(code);
  const cold = tMax <= 3;
  const hot = tMax >= 31;
  const nice = !wet && code <= 3 && tMax >= 12 && tMax <= 28;
  const sky = snow ? 'Snow' : wet ? (code >= 95 ? 'Storms' : 'Rain') : code <= 1 ? 'Sunny' : code <= 3 ? 'Some clouds' : code <= 48 ? 'Fog' : 'Cloudy';
  return { code, tMax, tMin, precip, wet, cold, hot, nice, label: `${sky}, ${Math.round(tMax)}°C` };
}

/** Score adjustments from feedback, today's weather and the season. */
export function contextScore(quest, { taste = null, weather = null, season = null } = {}) {
  let score = 0;
  const reasons = [];
  if (taste) {
    const t = taste.templates.get(quest.template ?? quest.id) ?? 0;
    const c = taste.categories.get(quest.category) ?? 0;
    if (t > 0 || c > 0) reasons.push('Like quests you rated up');
    score += clampN(t, -2, 2) * 1.5 + clampN(c, -3, 3) * 0.75;
    if (taste.quests.get(quest.id) === 1) score += 1;
    if (taste.pricey != null && quest.budget >= taste.pricey) score -= 1.5;
    if (taste.long != null && quest.minutes >= taste.long * 0.8) score -= 1.5;
    if (taste.bold != null && quest.boldness >= taste.bold) score -= 1.5;
  }
  if (weather) {
    if (quest.setting === 'outdoor') {
      if (weather.wet) score -= 3;
      else if (weather.cold) score -= 1.5;
      if (weather.hot && quest.energy >= 3) score -= 1.5;
      if (weather.nice) {
        score += 1.5;
        reasons.push('Good weather for it today');
      }
    } else if (quest.setting === 'indoor' && (weather.wet || weather.cold)) {
      score += 1;
      reasons.push(weather.wet ? 'A good one for a rainy day' : 'Stays warm and indoors');
    }
  }
  if (season && !quest.seasons) {
    const boost = SEASON_TAGS[season.name] ?? {};
    let b = 0;
    for (const tag of quest.tags) b += boost[tag] ?? 0;
    if (boost[`setting:${quest.setting}`]) b += boost[`setting:${quest.setting}`];
    score += Math.min(b, 1);
  }
  return { score, reasons };
}

// Light seasonal leanings for regular quests.
const SEASON_TAGS = {
  winter: { calm: 0.5, cooking: 0.5, baking: 0.5, 'setting:indoor': 0.5 },
  spring: { nature: 0.75, gardening: 0.75, explore: 0.25 },
  summer: { nature: 0.5, sport: 0.5, 'setting:outdoor': 0.75 },
  autumn: { nature: 0.5, cooking: 0.25, baking: 0.5, explore: 0.25 },
};

const NORTH_SEASONS = ['winter', 'winter', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'autumn', 'autumn', 'autumn', 'winter'];
const FLIP = { winter: 'summer', summer: 'winter', spring: 'autumn', autumn: 'spring' };

/** Meteorological season for a YYYY-MM-DD day. South of the equator they flip. */
export function seasonOf(day, southern = false) {
  const s = NORTH_SEASONS[Number(day.slice(5, 7)) - 1];
  return southern ? FLIP[s] : s;
}

/** { name, next } where `next` is the season a week from now (for early access). */
export function seasonContext(day, { southern = false, early = false } = {}) {
  const name = seasonOf(day, southern);
  const ahead = seasonOf(addDays(day, 7), southern);
  return { name, early: early && ahead !== name ? ahead : null };
}

// undefined: not seasonal. false: out of season. string: the reason to show.
function seasonalReason(quest, season) {
  if (!quest.seasons) return undefined;
  if (!season) return false;
  if (quest.seasons.includes(season.name)) return `In season: ${season.name}`;
  if (season.early && quest.seasons.includes(season.early)) return `Explorer early access: ${season.early}`;
  return false;
}

/**
 * Consecutive weeks a crew finished a quest together. `weeks` holds the
 * Mondays of those weeks. The week in progress doesn't break the streak.
 */
export function weeklyStreak(weeks, today) {
  const done = new Set(weeks);
  const latest = [...done].sort().at(-1);
  if (!latest || latest < addDays(weekStart(today), -7)) return 0;
  let n = 0;
  for (let w = latest; done.has(w); w = addDays(w, -7)) n++;
  return n;
}
