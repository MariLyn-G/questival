// Business logic. Routes stay thin; the hot paths here are read-through
// cached so a typical request costs one Redis GET and some arithmetic.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { QUEST_BY_ID } from './data/quests.js';
import { processPhoto } from './store/photos.js';
import { buttonEmail } from './notify.js';
import { BillingStateError } from './billing.js';
import { EmailTakenError, GROUP_OPEN_DAYS } from './store/db.js';
import { buildRetention, retentionSince } from './retention.js';
import {
  FEEDBACK_REASONS, PLANS, addDays, buildTaste, currentPlanId, currentStreak, dailyCapacity, dayDiff, isValidTimeZone, nextDayStart,
  normalisePreferences, recommend, seasonContext, todayKey, weekStart, weeklyStreak,
} from './engine/recommend.js';

const USER_TTL = 300; // seconds
const DAILY_TTL = 36 * 3600;
// Changing time zone moves the user's "today". Without a limit, flipping
// between UTC+14 and UTC-12 would give two days' worth of quests at once.
export const TIME_ZONE_CHANGE_DAYS = 7;
export const SESSION_DAYS = 60;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const LOGIN_LINK_MINUTES = 20;
const LINKS_PER_EMAIL_PER_HOUR = 5;
export const EMAIL_LINK_MINUTES = 60;
const EMAIL_CHANGES_PER_HOUR = 5; // per account and per new address
// Group quests: up to this many people, open to join and complete for a
// couple of days after the quest's day (GROUP_OPEN_DAYS), with a little bonus XP.
export const GROUP_MAX = 8;
export const GROUP_BONUS_XP = 10;
// Crews each person can be in. One paying member unlocks a crew for everyone,
// so without a limit one plan could serve any number of groups.
export const CREWS_MAX = 5;
// A reminder goes out in the first few hours after the chosen hour, so an
// hourly cron that misses a run still delivers it.
const NUDGE_WINDOW_HOURS = 4;

export const hashToken = (t) => createHash('sha256').update(String(t)).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
// Longer than a one-time group's code: a crew link doesn't expire.
const newCrewCode = () => randomBytes(12).toString('base64url');
const normEmail = (e) => (e ? String(e).trim().toLowerCase() : null);
const roundCoord = (v) => Math.round(v * 10) / 10;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.statusCode = status;
  }
}

export function createService({
  db, cache, photos = null, now = () => new Date(),
  mailer = { configured: false, send: async () => false },
  pusher = { publicKey: null, send: async () => 'unconfigured' },
  weather = null, // (lat, lon, day) -> description or null
  billing = null, // Paddle (billing.js); null means demo mode, where plans are free to change
  appUrl = 'http://localhost:3000',
  ownerEmail = null, // whose account may see the statistics
  unsubscribeSecret = null, // signs unsubscribe links; reminder emails need it
  log = console,
}) {
  const userKey = (id) => `user:${id}`;
  const dailyKey = (id, day) => `daily:${id}:${day}`;
  const sessionKey = (hash) => `sess:${hash}`;
  // Set while and after an account is deleted. Checked on every signed-in
  // request, so a request that was already running can't put the session back
  // in the cache and revive it. Outlives anything such a request could cache.
  const goneKey = (id) => `gone:${id}`;
  const planOf = (user) => PLANS[currentPlanId(user.plan)] ?? PLANS.free;
  const dayOf = (user) => todayKey(now(), user.timeZone);
  const link = (params) => `${appUrl.replace(/\/$/, '')}/?${new URLSearchParams(params)}`;

  // What the API returns: the stored streak only counts while it is unbroken,
  // plus this week's progress toward the weekly goal.
  async function present(user) {
    const today = dayOf(user);
    const start = weekStart(today);
    const { lastNudgeDay, nudgeSent, billingCustomerId, billingStatus, billingInterval, billingCancelsAt, ...rest } = user;
    return {
      ...rest,
      ...(billing ? { billing: billingStatus ? { status: billingStatus, interval: billingInterval, cancelsAt: billingCancelsAt } : null } : {}),
      streak: currentStreak(user, today, planOf(user).streakProtection),
      week: { start, goal: user.weeklyGoal ?? 3, days: await db.completionDays(user.id, start) },
    };
  }

  // Weather (if the user shared a rough location) and season for a day.
  async function contextFor(user, day) {
    const loc = user.location;
    let wx = null;
    if (loc && weather) {
      try { wx = await weather(loc.lat, loc.lon, day); } catch { wx = null; }
    }
    return { weather: wx, season: seasonContext(day, { southern: (loc?.lat ?? 1) < 0, early: planOf(user).earlySeasonal }) };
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
    const ctx = await contextFor(user, day);
    const fresh = recommend(user.preferences, {
      seed: `${user.id}:${day}:${rerolls}`,
      count: Math.max(0, plan.questsPerDay - keep.length),
      exclude: new Set([...avoid, ...keep]),
      lastDone: await db.lastDoneDays(user.id),
      today: day,
      taste: buildTaste(await db.listFeedback(user.id)),
      weather: ctx.weather,
      season: ctx.season,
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

  async function votesOf(userId) {
    return new Map((await db.listFeedback(userId)).map((f) => [f.questId, { vote: f.vote, reasons: f.reasons }]));
  }

  async function hydrate(daily, user) {
    const plan = planOf(user);
    const [ctx, votes] = await Promise.all([contextFor(user, daily.day), votesOf(user.id)]);
    return {
      day: daily.day,
      nextDayAt: nextDayStart(now(), user.timeZone).toISOString(),
      capacity: dailyCapacity(user.preferences),
      rerollsUsed: daily.rerolls,
      rerollsLeft: Math.max(0, plan.rerollsPerDay - daily.rerolls),
      context: { weather: ctx.weather, season: ctx.season.name },
      quests: daily.quests.map((q) => ({
        ...QUEST_BY_ID.get(q.id),
        match: q.match,
        reasons: q.reasons,
        completed: daily.completed.includes(q.id),
        feedback: votes.get(q.id) ?? null,
      })),
    };
  }

  // Bonus XP for a quest done as part of an open group with at least one friend in it.
  async function groupBonus(userId, questId, day) {
    for (const g of await db.listUserGroups(userId, addDays(day, -GROUP_OPEN_DAYS))) {
      if (g.questId === questId && (await db.groupMembers(g.id)).length >= 2) return GROUP_BONUS_XP;
    }
    return 0;
  }

  // A crew's week counts once two members finished the same crew quest. It is
  // the week the quest was started in, which is the same for every time zone.
  async function countCrewWeek(userId, questId, day) {
    for (const g of await db.listUserGroups(userId, addDays(day, -GROUP_OPEN_DAYS))) {
      if (!g.crewId || g.questId !== questId) continue;
      if ((await db.groupMembers(g.id)).filter((m) => m.done).length >= 2) await db.addCrewWeek(g.crewId, weekStart(g.day));
    }
  }

  /** `linkEmail`: the address whose sign-in link was opened, if that is what started it. */
  async function startSession(userId, linkEmail = null) {
    const token = newToken();
    const expiresAt = new Date(now().getTime() + SESSION_DAYS * 86_400_000).toISOString();
    await db.createSession(hashToken(token), userId, expiresAt, linkEmail);
    return { token, maxAge: SESSION_DAYS * 86_400 };
  }

  function groupOpen(group, user) {
    return dayDiff(group.day, dayOf(user)) <= GROUP_OPEN_DAYS;
  }

  async function groupView(group, viewer) {
    const members = await db.groupMembers(group.id);
    const quest = QUEST_BY_ID.get(group.questId) ?? null;
    const isMember = Boolean(viewer && members.some((m) => m.userId === viewer.id));
    const owner = members.find((m) => m.userId === group.ownerId);
    return {
      code: group.code,
      inviteUrl: link({ join: group.code }),
      day: group.day,
      openUntil: addDays(group.day, GROUP_OPEN_DAYS),
      open: viewer ? groupOpen(group, viewer) : dayDiff(group.day, todayKey(now())) <= GROUP_OPEN_DAYS,
      quest,
      bonusXp: GROUP_BONUS_XP,
      ownerName: owner?.name ?? 'A friend',
      isOwner: viewer?.id === group.ownerId,
      isMember,
      size: members.length,
      max: GROUP_MAX,
      // Only members see who else is in and who has finished.
      members: isMember ? members.map((m) => ({ name: m.name, done: m.done, you: m.userId === viewer.id })) : null,
    };
  }

  const crewActive = (members) => members.some((m) => planOf(m).together);

  /** The crew and its members, for someone in it. Others get a 404, so a crew id alone reveals nothing. */
  async function memberCrew(crewId, userId) {
    const [crew, members] = await Promise.all([db.getCrew(crewId), db.crewMembers(crewId)]);
    if (!crew || !members.some((m) => m.userId === userId)) throw new HttpError(404, 'You are not in this crew');
    return { crew, members, active: crewActive(members), isManager: members[0].userId === userId };
  }

  function needActive(active) {
    if (!active) throw new HttpError(403, 'This crew is paused. It needs at least one member on a paid plan.');
  }

  async function crewQuest(crewId, code, userId) {
    const group = await db.getGroupByCode(code);
    if (group?.crewId !== crewId || !(await db.groupMembers(group.id)).some((m) => m.userId === userId)) throw new HttpError(404, 'You are not in this crew quest');
    return group;
  }

  // A paused crew keeps everything, but only shows its members, its streak, the
  // quests still open and, so they can be taken back, the viewer's own photos.
  async function crewView({ crew, members, active, isManager }, viewer, { history = false } = {}) {
    const today = dayOf(viewer);
    const openSince = addDays(today, -GROUP_OPEN_DAYS);
    const [weeks, all] = await Promise.all([db.crewWeeks(crew.id), db.listCrewQuests(crew.id, history ? {} : { sinceDay: openSince })]);
    const quests = active ? all : all.filter((g) => g.day >= openSince || g.members.some((m) => m.userId === viewer.id && m.sharedPhotoId));
    const photoUrl = (id) => `/api/crews/${crew.id}/photos/${id}`;
    return {
      id: crew.id,
      name: crew.name,
      inviteUrl: link({ crew: crew.code }),
      active,
      isManager,
      max: GROUP_MAX,
      streak: weeklyStreak(weeks, today),
      weekDone: weeks.includes(weekStart(today)),
      // Ids only for the manager, who needs them to remove someone.
      members: members.map((m, i) => ({ name: m.name, you: m.userId === viewer.id, manager: i === 0, ...(isManager ? { id: m.userId } : {}) })),
      quests: quests.map((g) => {
        const mine = g.members.find((m) => m.userId === viewer.id);
        return {
          code: g.code,
          quest: QUEST_BY_ID.get(g.questId) ?? null,
          day: g.day,
          openUntil: addDays(g.day, GROUP_OPEN_DAYS),
          open: groupOpen(g, viewer),
          bonusXp: GROUP_BONUS_XP,
          startedBy: members.find((m) => m.userId === g.ownerId)?.name ?? null,
          members: g.members.map((m) => ({ name: m.name, done: Boolean(m.doneDay), you: m === mine })),
          // `mine` is null for quests from before the viewer joined.
          mine: mine ? {
            done: Boolean(mine.doneDay),
            canAddPhoto: mine.doneDay === today,
            photo: mine.sharedPhotoId ? 'shared' : mine.photoId ? 'private' : null,
          } : null,
          photos: g.members.filter((m) => m.sharedPhotoId && (active || m === mine)).map((m) => ({
            by: m.name, you: m === mine, full: photoUrl(m.sharedPhotoId), thumb: `${photoUrl(m.sharedPhotoId)}?size=thumb`,
          })),
        };
      }),
    };
  }

  // The link in reminder emails: the user id plus an HMAC of it, so it works
  // without signing in and can't be made for someone else. It doesn't expire,
  // and all it can do is turn off that user's reminder emails.
  const unsubscribeMac = (userId) => createHmac('sha256', unsubscribeSecret).update(`unsubscribe-email:${userId}`).digest('base64url');
  const unsubscribeToken = (userId) => `${userId}.${unsubscribeMac(userId)}`;

  /** The user id an unsubscribe token was made for, or null. */
  function readUnsubscribeToken(token) {
    const [, userId, mac] = /^([0-9a-f-]{36})\.([\w-]{43})$/.exec(String(token ?? '')) ?? [];
    if (!userId || !unsubscribeSecret) return null;
    return timingSafeEqual(Buffer.from(mac), Buffer.from(unsubscribeMac(userId))) ? userId : null;
  }

  async function sendNudgeEmail(user, day, quest) {
    const url = link({ from: 'nudge' });
    const stop = `${appUrl.replace(/\/$/, '')}/api/unsubscribe?${new URLSearchParams({ token: unsubscribeToken(user.id) })}`;
    const why = 'You get this because you turned on daily reminders.';
    return mailer.send({
      to: user.email,
      subject: `Today's quest: ${quest.title}`,
      text: `${quest.title}\n\n${quest.description}\n\nOpen it: ${url}\n\n${why} Unsubscribe from reminder emails: ${stop}`,
      html: buttonEmail({ heading: quest.title, body: quest.description, button: 'Open my quest', url, footer: why, footerLink: { text: 'Unsubscribe', url: stop } }),
      // RFC 8058: mail apps show their own unsubscribe button and POST to the link.
      headers: { 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      idempotencyKey: `nudge/${user.id}/${day}`,
    });
  }

  // Sends today's reminder by email and to each push device. One failing
  // doesn't stop the others. Each success is saved at once in `nudgeSent`, so
  // the next hourly run retries only what failed.
  async function sendNudge(user, day) {
    const result = { sent: 0, failed: 0 };
    const daily = await getDaily(user, day);
    const open = daily.quests.find((q) => !daily.completed.includes(q.id));
    if (!open) return result;
    const quest = QUEST_BY_ID.get(open.id);
    const done = user.nudgeSent?.day === day ? user.nudgeSent : { day, email: false, push: [] };
    const attempt = async (deliver, markDone) => {
      let ok;
      try {
        ok = await deliver();
      } catch (e) {
        result.failed++;
        log.error?.(e);
        return;
      }
      if (!ok) return;
      result.sent++;
      markDone();
      await db.updateUser(user.id, { nudgeSent: done });
    };

    if (user.nudge?.email && user.email && !done.email) {
      await attempt(() => sendNudgeEmail(user, day, quest), () => { done.email = true; });
    }
    if (user.nudge?.push) {
      for (const sub of await db.listPushSubscriptions(user.id)) {
        const device = hashToken(sub.endpoint);
        if (done.push.includes(device)) continue;
        await attempt(async () => {
          const r = await pusher.send(sub, { title: 'Your quest is ready', body: quest.title, url: '/?from=nudge' });
          if (r === 'gone') await db.deletePushSubscription(sub.endpoint);
          return r === 'sent';
        }, () => done.push.push(device));
      }
    }
    return result;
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

  // Paddle's own error messages and status codes are for us, not the user.
  async function askPaddle(fn) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (e instanceof BillingStateError) throw new HttpError(409, e.message);
      log.error?.(e);
      throw new HttpError(502, 'The payment service didn\'t answer. Try again in a moment.');
    }
  }

  function needBilling() {
    if (!billing) throw new HttpError(404, 'Payments are not set up on this server');
  }
  /** The user, who must have started a checkout at some point. */
  async function billedUser(id) {
    needBilling();
    const user = await db.getUser(id);
    if (!user?.billingCustomerId) throw new HttpError(409, 'There is no subscription to manage yet');
    return user;
  }
  const payPage = (transaction, purpose) => ({ url: `${appUrl.replace(/\/$/, '')}/pay?${new URLSearchParams({ _ptxn: transaction, for: purpose })}` });

  // Ask Paddle for the user's current state instead of trusting the event:
  // events can arrive late, twice or out of order. Returns the user as stored.
  async function syncBilling(user) {
    const seq = await db.nextBillingSeq(user.id);
    const updated = await db.applyBilling(user.id, seq, await billing.entitlement(user.billingCustomerId, user.id));
    if (!updated) return db.getUser(user.id); // a later look-up was written first
    await writeUser(updated);
    if (updated.plan !== user.plan) await repickDaily(updated);
    return updated;
  }
  /** Change something at Paddle, then show the result without waiting for the webhook. */
  async function changeBilling(id, change) {
    const user = await billedUser(id);
    return askPaddle(async () => {
      await change(user.billingCustomerId);
      return present(await syncBilling(user));
    });
  }

  return {
    plans: () => Object.values(PLANS),

    capabilities: () => ({ push: pusher.publicKey, email: mailer.configured, payments: Boolean(billing), ...(billing ? { paddle: billing.client } : {}), feedbackReasons: FEEDBACK_REASONS }),

    previewCapacity: (rawPrefs) => dailyCapacity(normalisePreferences(rawPrefs)),

    previewQuests(rawPrefs, count = 3) {
      const prefs = normalisePreferences(rawPrefs);
      const day = todayKey(now());
      // Anonymous preview: same prefs on the same day give the same results.
      return recommend(prefs, { seed: `preview:${day}:${JSON.stringify(prefs)}`, count: Math.min(count, 5), season: seasonContext(day) });
    },

    // ---------- sign-in ----------
    async subscribe({ name, email, preferences, plan: wanted = 'free', timeZone = 'UTC', invite = null }) {
      const plan = currentPlanId(wanted);
      if (!PLANS[plan]) throw new HttpError(400, 'Unknown plan');
      if (!isValidTimeZone(timeZone)) throw new HttpError(400, 'Unknown time zone');
      // A code that no longer works must not stop anyone from signing up.
      const invited = Boolean(invite && ((await db.getGroupByCode(invite)) ?? (await db.getCrewByCode(invite))));
      const user = await db.createUser({ name, email: normEmail(email), timeZone, preferences: normalisePreferences(preferences), invited });
      // With payments on everyone starts free; checkout and the webhook do the rest.
      const withPlan = plan === 'free' || billing ? user : await db.updateUser(user.id, { plan });
      return { user: await present(await writeUser(withPlan)), session: await startSession(user.id) };
    },

    /** Emails a one-time sign-in link. Says nothing about whether the email has an account. */
    async requestLoginLink(rawEmail) {
      const email = normEmail(rawEmail);
      if ((await cache.incr(`linkmail:${hashToken(email)}`, 3600)) > LINKS_PER_EMAIL_PER_HOUR) return;
      const user = await db.getUserByEmail(email);
      if (!user) return;
      const token = newToken();
      await db.createLoginToken(hashToken(token), user.id, new Date(now().getTime() + LOGIN_LINK_MINUTES * 60_000).toISOString());
      const url = link({ login: token });
      try {
        await mailer.send({
          to: email,
          subject: 'Your Questival sign-in link',
          text: `Hi ${user.name},\n\nOpen this link to sign in. It works once and expires in ${LOGIN_LINK_MINUTES} minutes:\n${url}\n\nIf you didn't ask for it, ignore this email.`,
          html: buttonEmail({ heading: `Hi ${user.name}`, body: `Tap the button to sign in. The link works once and expires in ${LOGIN_LINK_MINUTES} minutes.`, button: 'Sign me in', url, footer: 'If you didn\'t ask for this, ignore this email.' }),
        });
      } catch (e) {
        log.error?.(e);
      }
    },

    async verifyLoginLink(token) {
      const userId = await db.consumeLoginToken(hashToken(token), now());
      if (!userId) throw new HttpError(400, 'That sign-in link has expired or was already used. Ask for a new one.');
      const user = await loadUser(userId);
      return { user: await present(user), session: await startSession(userId, user.email) };
    },

    /** The user id a session token belongs to, or null. */
    async sessionUser(token) {
      if (!token) return null;
      const hash = hashToken(token);
      let userId = await cache.get(sessionKey(hash));
      if (!userId) {
        const s = await db.getSession(hash);
        if (!s || s.expiresAt <= now().toISOString()) return null;
        userId = s.userId;
        await cache.set(sessionKey(hash), userId, USER_TTL);
      }
      return (await cache.get(goneKey(userId))) ? null : userId;
    },

    // ---------- statistics ----------
    /**
     * Weekly retention, for the owner only. Having the owner's email on the
     * account isn't enough, because sign-up doesn't check that an address
     * belongs to whoever typed it. The session itself must come from a link
     * sent to that address. The owner's own account is left out of the numbers.
     */
    async retention(token, userId) {
      const owner = normEmail(ownerEmail);
      if (!owner) throw new HttpError(503, 'Statistics are off. Set OWNER_EMAIL on the API server to turn them on.');
      const [session, user] = await Promise.all([db.getSession(hashToken(token)), db.getUser(userId)]);
      if (session?.linkEmail !== owner || user?.email !== owner) {
        throw new HttpError(403, 'Only the owner can see this. If that\'s you, sign in again with the link we email you.');
      }
      return buildRetention(await db.listRetention(retentionSince(now()), userId), now());
    },

    async logout(token) {
      if (!token) return;
      const hash = hashToken(token);
      await Promise.all([db.deleteSession(hash), cache.del(sessionKey(hash))]);
    },

    // ---------- account ----------
    /**
     * Emails a confirmation link to a new address. The account keeps its
     * current one until the link is opened. An address that already has an
     * account gets a different email but the caller gets the same answer.
     */
    async requestEmailChange(id, rawEmail) {
      const user = await loadUser(id);
      const email = normEmail(rawEmail);
      if (email === user.email) throw new HttpError(400, 'That is already your email');
      for (const key of [`mailchange:${id}`, `mailconfirm:${hashToken(email)}`]) {
        if ((await cache.incr(key, 3600)) > EMAIL_CHANGES_PER_HOUR) throw new HttpError(429, 'Too many tries. Wait an hour and try again.');
      }
      const token = newToken();
      // Saved even when the address is taken, so both cases do the same work.
      await db.saveEmailToken(hashToken(token), id, email, new Date(now().getTime() + EMAIL_LINK_MINUTES * 60_000).toISOString());
      const taken = await db.getUserByEmail(email);
      // These go to an address nobody has confirmed, so they must not repeat
      // anything the requester typed (such as their name): that would let
      // them write to strangers through us.
      const url = taken ? link({}) : link({ confirm: token });
      const mail = taken
        ? {
          subject: 'You already have a Questival account',
          heading: 'You already have an account',
          body: 'Someone asked to use this address for another Questival account. It already belongs to yours, so nothing changed. To sign in, ask for a sign-in link on the site.',
          button: 'Open Questival',
        }
        : {
          subject: 'Confirm your email for Questival',
          heading: 'Confirm your email',
          body: `Open this link to use this address to sign in to Questival. It works once and expires in ${EMAIL_LINK_MINUTES} minutes.`,
          button: 'Confirm this email',
        };
      const footer = 'If you didn\'t ask for this, ignore this email.';
      let sent = false;
      try {
        sent = await mailer.send({
          to: email, subject: mail.subject, text: `${mail.body}\n${url}\n\n${footer}`, html: buttonEmail({ ...mail, url, footer }),
        });
      } catch (e) {
        log.error?.(e);
      }
      if (!sent) throw new HttpError(503, 'The email could not be sent. Try again later.');
    },

    /**
     * Opened from the email, maybe on another device, so it doesn't need a
     * session and doesn't start one.
     */
    async confirmEmailChange(token) {
      let result;
      try {
        result = await db.confirmEmail(hashToken(token), now());
      } catch (e) {
        // Only someone who can read mail for this address gets here.
        if (e instanceof EmailTakenError) throw new HttpError(409, 'That email already has its own Questival account. Sign in with it instead.');
        throw e;
      }
      if (!result) throw new HttpError(400, 'That link has expired or was already used. Ask for a new one in Settings.');
      const { user, previous } = result;
      await writeUser(user);
      if (billing && user.billingCustomerId) {
        // Receipts go to this address. Not worth failing the change over.
        try { await billing.updateEmail(user.billingCustomerId, user.email); } catch (e) { log.error?.(e); }
      }
      if (previous && previous !== user.email) {
        const body = 'The email on your Questival account was changed, and this address no longer signs in to it. If that wasn\'t you, someone else has access to your account.';
        try {
          await mailer.send({ to: previous, subject: 'Your Questival email was changed', text: body, html: buttonEmail({ heading: 'Your email was changed', body, button: 'Open Questival', url: link({}) }) });
        } catch (e) {
          log.error?.(e);
        }
      }
      return { email: user.email };
    },

    /**
     * Deletes the account for good: the paid subscription, photos, then the
     * user with everything that hangs off it, then cached copies. Paddle and
     * photos go first because without the account there would be no way to
     * retry them, and a subscription left behind keeps charging.
     */
    async deleteAccount(id) {
      const { billingCustomerId, billingStatus } = (await db.getUser(id)) ?? {};
      if (billingCustomerId && (billing || billingStatus)) {
        try {
          if (!billing) throw new Error(`User ${id} has a subscription but the PADDLE_* variables are not set`);
          await billing.endAll(billingCustomerId, id);
        } catch (e) {
          log.error?.(e);
          throw new HttpError(503, 'Your subscription could not be cancelled, so your account is still here. Try again in a few minutes.');
        }
      }
      try {
        await photos?.removeAll(id);
      } catch (e) {
        log.error?.(e);
        throw new HttpError(503, 'Your photos could not be deleted, so your account is still here. Try again in a few minutes.');
      }
      await cache.set(goneKey(id), true, 2 * USER_TTL);
      let removed;
      try {
        removed = await db.deleteUser(id);
      } catch (e) {
        await cache.del(goneKey(id));
        throw e;
      }
      if (removed) {
        await cache.del(userKey(id), ...removed.sessions.map(sessionKey), ...removed.days.map((day) => dailyKey(id, day)));
      }
      // A photo that was uploading during the first pass.
      try { await photos?.removeAll(id); } catch (e) { log.error?.(e); }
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

    /** Weekly goal, reminders and the rough location used for weather. */
    async updateSettings(id, { weeklyGoal, nudge, location }) {
      const user = await loadUser(id);
      const patch = {};
      if (weeklyGoal !== undefined) patch.weeklyGoal = weeklyGoal;
      if (nudge !== undefined) {
        const next = { ...user.nudge, ...nudge };
        if (next.email && !user.email) throw new HttpError(400, 'Add an email address to get reminders by email');
        if (next.push && !pusher.publicKey) throw new HttpError(400, 'Push reminders are not set up on this server');
        patch.nudge = { email: Boolean(next.email), push: Boolean(next.push), hour: next.hour ?? 8 };
      }
      let moved = false;
      if (location !== undefined) {
        patch.location = location && { lat: roundCoord(location.lat), lon: roundCoord(location.lon) };
        moved = JSON.stringify(patch.location) !== JSON.stringify(user.location ?? null);
      }
      const updated = await db.updateUser(id, patch);
      if (moved) await repickDaily(updated);
      return present(await writeUser(updated));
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

    async changePlan(id, wanted) {
      const plan = currentPlanId(wanted);
      if (!PLANS[plan]) throw new HttpError(400, 'Unknown plan');
      await loadUser(id);
      if (billing) {
        if (plan !== 'free') throw new HttpError(402, 'Paid plans start at checkout');
        // Leaving a paid plan from before payments were on is fine. A real
        // subscription has to end at Paddle, or it would keep charging.
        if ((await db.getUser(id)).billingStatus) throw new HttpError(409, 'Cancel your subscription first');
      }
      const user = await db.updateUser(id, { plan });
      await repickDaily(user);
      return present(await writeUser(user));
    },

    // ---------- payments ----------
    /** Where to send the user to buy the paid plan, or to pay a renewal that failed. */
    async checkout(id, interval) {
      needBilling();
      const user = await db.getUser(id);
      if (!user) throw new HttpError(404, 'User not found');
      // Without an email there is no way back into the account once the session ends.
      if (!user.email) throw new HttpError(400, 'A paid plan needs a pass with an email address, so you can sign in again');
      return askPaddle(async () => {
        const customer = await billing.ensureCustomer(user);
        // Saved before anyone can pay, so the webhook always finds it.
        if (customer !== user.billingCustomerId) {
          const saved = await db.updateUser(id, { billingCustomerId: customer });
          if (!saved) throw new HttpError(404, 'User not found'); // deleted meanwhile
          await writeUser(saved);
        }
        return payPage(await billing.startCheckout(customer, { userId: id, interval }), 'plan');
      });
    },

    /** Where to send the user to change their card. */
    async changeCard(id) {
      const user = await billedUser(id);
      return askPaddle(async () => payPage(await billing.startCardChange(user.billingCustomerId, id), 'card'));
    },

    /** What switching between monthly and yearly costs right now. Changes nothing. */
    async previewSwitch(id, interval) {
      const user = await billedUser(id);
      return askPaddle(() => billing.previewSwitch(user.billingCustomerId, id, interval));
    },
    switchInterval: (id, interval) => changeBilling(id, (customer) => billing.switchInterval(customer, id, interval)),
    cancelPlan: (id) => changeBilling(id, (customer) => billing.cancel(customer, id)),
    keepPlan: (id) => changeBilling(id, (customer) => billing.keep(customer, id)),

    /** The user straight from the database, for the page that waits for a payment to land. */
    async freshUser(id) {
      const user = await db.getUser(id);
      if (!user) throw new HttpError(404, 'User not found');
      return present(await writeUser(user));
    },

    /** One webhook delivery. Throws on failure, so Paddle sends it again. */
    async billingEvent(rawBody, signature) {
      needBilling();
      let event;
      try {
        event = billing.verifyEvent(rawBody, signature);
      } catch {
        throw new HttpError(400, 'Invalid signature');
      }
      if (await db.hasBillingEvent(event.id)) return { received: true, duplicate: true };
      if (UUID.test(event.userId ?? '')) {
        try {
          const user = await db.getUser(event.userId);
          // Normal for the last events of a deleted account. An active
          // subscription here needs a look in Paddle.
          if (!user) log.warn?.(`billing: ${event.type} for user ${event.userId}, who doesn't exist (customer ${event.customer})`);
          else if (user.billingCustomerId !== event.customer) log.error?.(`billing: ${event.type} for user ${user.id} names customer ${event.customer}, not ${user.billingCustomerId}`);
          else await syncBilling(user);
        } catch (e) {
          log.error?.(e);
          throw new HttpError(500, 'Event not handled');
        }
      }
      // Recorded last: a failure above must not mark it as done.
      await db.addBillingEvent(event.id, event.type);
      return { received: true };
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
      const xp = quest.xp + (await groupBonus(id, questId, day));
      const result = await db.completeQuest(id, questId, xp, day, {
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
      await countCrewWeek(id, questId, day);
      return {
        user: await present(result.user),
        xpEarned: result.alreadyDone ? 0 : xp,
        alreadyDone: result.alreadyDone,
        goalReached: Boolean(result.goalReached),
        usedFreezes: result.usedFreezes ?? 0,
      };
    },

    // ---------- feedback ----------
    async setFeedback(id, questId, vote, reasons = []) {
      await loadUser(id);
      if (!QUEST_BY_ID.has(questId)) throw new HttpError(404, 'Unknown quest');
      const clean = vote < 0 ? [...new Set(reasons.filter((r) => r in FEEDBACK_REASONS))] : [];
      await db.setFeedback(id, questId, vote, clean);
      return { questId, feedback: vote ? { vote, reasons: clean } : null };
    },

    async history(id) {
      await loadUser(id);
      const [rows, votes] = await Promise.all([db.listCompletions(id), votesOf(id)]);
      return rows.map(({ photoId, groupId, ...r }) => ({
        ...r,
        group: Boolean(groupId),
        quest: QUEST_BY_ID.get(r.questId) ?? null,
        feedback: votes.get(r.questId) ?? null,
        photo: photoId ? { full: `/api/users/${id}/photos/${photoId}`, thumb: `/api/users/${id}/photos/${photoId}?size=thumb` } : null,
      }));
    },

    // Attach a photo to a quest completed today. A second upload replaces the first.
    async addPhoto(id, questId, upload) {
      const user = await loadUser(id);
      const day = dayOf(user);
      if (!(await db.hasCompletion(id, questId, day))) {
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

    // ---------- group quests ----------
    async createGroup(id, questId) {
      const user = await loadUser(id);
      const day = dayOf(user);
      const daily = await getDaily(user, day);
      if (!daily.quests.some((q) => q.id === questId)) throw new HttpError(400, 'That quest is not on today\'s list');
      const quest = QUEST_BY_ID.get(questId);
      if (quest.social === 'solo') throw new HttpError(400, 'That one is a solo quest');
      const group = (await db.getGroupForQuest(id, questId, day))
        ?? await db.createGroup({ ownerId: id, questId, day, code: randomBytes(6).toString('base64url') });
      return groupView(group, user);
    },

    async getGroup(code, viewerId = null) {
      const group = await db.getGroupByCode(code);
      // Crew quests are joined through the crew, never by their own code.
      if (!group || group.crewId) throw new HttpError(404, 'That invite link doesn\'t work. Ask for a new one.');
      return groupView(group, viewerId ? await loadUser(viewerId) : null);
    },

    async joinGroup(code, id) {
      const user = await loadUser(id);
      const group = await db.getGroupByCode(code);
      if (!group || group.crewId) throw new HttpError(404, 'That invite link doesn\'t work. Ask for a new one.');
      if (!groupOpen(group, user)) throw new HttpError(410, 'This group quest has ended');
      if (!(await db.addGroupMember(group.id, id, GROUP_MAX))) throw new HttpError(409, 'This group is full');
      return groupView(group, user);
    },

    async completeGroup(code, id, note = null) {
      const user = await loadUser(id);
      const group = await db.getGroupByCode(code);
      if (!group) throw new HttpError(404, 'Group not found');
      const mine = (await db.groupMembers(group.id)).find((m) => m.userId === id);
      if (!mine) throw new HttpError(403, 'Join the group first');
      if (!groupOpen(group, user)) throw new HttpError(410, 'This group quest has ended');
      // The group stays open for days, but its quest and bonus count once.
      if (mine.done) return { user: await present(user), xpEarned: 0, alreadyDone: true, goalReached: false, usedFreezes: 0 };
      const day = dayOf(user);
      const daily = await getDaily(user, day);
      // On the user's own list (the host, usually): a normal completion.
      if (daily.quests.some((q) => q.id === group.questId)) return this.complete(id, group.questId, note);
      const quest = QUEST_BY_ID.get(group.questId);
      const plan = planOf(user);
      const result = await db.completeQuest(id, group.questId, quest.xp + GROUP_BONUS_XP, day, {
        protection: plan.streakProtection, note: note?.trim() || null, groupId: group.id,
      });
      if (!result) throw new HttpError(404, 'User not found');
      await writeUser(result.user);
      await countCrewWeek(id, group.questId, day);
      return {
        user: await present(result.user),
        xpEarned: result.alreadyDone ? 0 : quest.xp + GROUP_BONUS_XP,
        alreadyDone: result.alreadyDone,
        goalReached: Boolean(result.goalReached),
        usedFreezes: result.usedFreezes ?? 0,
      };
    },

    async listGroups(id) {
      const user = await loadUser(id);
      const groups = await db.listUserGroups(id, addDays(dayOf(user), -GROUP_OPEN_DAYS - 1));
      return Promise.all(groups.filter((g) => !g.crewId).map((g) => groupView(g, user)));
    },

    // ---------- crews: groups that keep going ----------
    async createCrew(id, name) {
      const user = await loadUser(id);
      if (!planOf(user).together) throw new HttpError(403, 'Starting a crew needs a paid plan. Joining one is free.');
      if (!name.trim()) throw new HttpError(400, 'Give your crew a name');
      const crew = await db.createCrew({ userId: id, name: name.trim(), code: newCrewCode() }, CREWS_MAX);
      if (!crew) throw new HttpError(409, `You can be in up to ${CREWS_MAX} crews`);
      return crewView(await memberCrew(crew.id, id), user);
    },

    async listCrews(id) {
      const user = await loadUser(id);
      const crews = await db.listUserCrews(id);
      return Promise.all(crews.map(async (c) => crewView(await memberCrew(c.id, id), user)));
    },

    /** One crew with its whole history and album. */
    async getCrew(crewId, id) {
      return crewView(await memberCrew(crewId, id), await loadUser(id), { history: true });
    },

    /** What an invite link shows before joining: no names of people. */
    async previewCrew(code, viewerId = null) {
      const crew = await db.getCrewByCode(code);
      if (!crew) throw new HttpError(404, 'That crew link doesn\'t work any more. Ask for a new one.');
      const members = await db.crewMembers(crew.id);
      return { name: crew.name, size: members.length, max: GROUP_MAX, isMember: members.some((m) => m.userId === viewerId) };
    },

    async joinCrew(code, id) {
      const user = await loadUser(id);
      const crew = await db.getCrewByCode(code);
      const result = crew
        ? await db.joinCrew(crew.id, id, { maxMembers: GROUP_MAX, maxCrews: CREWS_MAX, openSince: addDays(dayOf(user), -GROUP_OPEN_DAYS) })
        : 'gone';
      if (result === 'gone') throw new HttpError(404, 'That crew link doesn\'t work any more. Ask for a new one.');
      if (result === 'full') throw new HttpError(409, 'This crew is full');
      if (result === 'limit') throw new HttpError(409, `You can be in up to ${CREWS_MAX} crews. Leave one first.`);
      return crewView(await memberCrew(crew.id, id), user);
    },

    /** A new invite link. The old one stops working. */
    async resetCrewLink(crewId, id) {
      const { isManager } = await memberCrew(crewId, id);
      if (!isManager) throw new HttpError(403, 'Only the crew\'s longest-standing member can do that');
      await db.setCrewCode(crewId, newCrewCode());
      return this.getCrew(crewId, id);
    },

    /** Leave, or remove someone as the manager. Their shared photos leave with them. */
    async leaveCrew(crewId, id, memberId) {
      const { isManager } = await memberCrew(crewId, id);
      if (memberId !== id) {
        if (!isManager) throw new HttpError(403, 'Only the crew\'s longest-standing member can do that');
        // Otherwise the old link would let them straight back in.
        await db.setCrewCode(crewId, newCrewCode());
      }
      await db.leaveCrew(crewId, memberId);
      return { ok: true };
    },

    async startCrewQuest(crewId, id, questId) {
      const user = await loadUser(id);
      needActive((await memberCrew(crewId, id)).active);
      const day = dayOf(user);
      const daily = await getDaily(user, day);
      if (!daily.quests.some((q) => q.id === questId)) throw new HttpError(400, 'That quest is not on today\'s list');
      if (QUEST_BY_ID.get(questId).social === 'solo') throw new HttpError(400, 'That one is a solo quest');
      const group = await db.createCrewQuest({ crewId, ownerId: id, questId, day, code: randomBytes(6).toString('base64url') });
      if (!group) throw new HttpError(409, 'Your crew already has a quest today');
      return crewView(await memberCrew(crewId, id), user);
    },

    /** Put the photo from your own log in the album. Photos never get there by themselves. */
    async shareCrewPhoto(crewId, code, id) {
      needActive((await memberCrew(crewId, id)).active);
      const group = await crewQuest(crewId, code, id);
      if (!(await db.shareGroupPhoto(group.id, id))) throw new HttpError(409, 'Finish the quest and add a photo first');
      return this.getCrew(crewId, id);
    },

    /** Works in a paused crew too: taking a photo back must always be possible. */
    async unshareCrewPhoto(crewId, code, id) {
      await memberCrew(crewId, id);
      const group = await crewQuest(crewId, code, id);
      await db.unshareGroupPhoto(group.id, id);
      return this.getCrew(crewId, id);
    },

    async getCrewPhoto(crewId, photoId, id, size) {
      const { active } = await memberCrew(crewId, id);
      const ownerId = await db.crewPhotoOwner(crewId, photoId);
      if (!ownerId) throw new HttpError(404, 'Photo not found');
      if (ownerId !== id) needActive(active);
      return photos.read(ownerId, photoId, size);
    },

    // ---------- reminders ----------
    async savePushSubscription(id, sub) {
      await loadUser(id);
      if (!pusher.publicKey) throw new HttpError(400, 'Push reminders are not set up on this server');
      await db.savePushSubscription(id, sub);
      return { ok: true };
    },

    async deletePushSubscription(id, endpoint) {
      await db.deletePushSubscription(endpoint, id);
      return { ok: true };
    },

    /** Whether an unsubscribe link is genuine. Changes nothing. */
    checkUnsubscribeToken: (token) => readUnsubscribeToken(token) !== null,

    /** Turns off reminder emails for the link's user. Push stays as it is. False for a bad link. */
    async unsubscribeEmail(token) {
      const userId = readUnsubscribeToken(token);
      const user = userId && await db.disableEmailNudge(userId);
      if (!user) return false;
      await writeUser(user);
      return true;
    },

    /**
     * Run by the hourly cron. Sends each opted-in user one reminder a day.
     * `sent` and `failed` count deliveries: an email or one push device each.
     */
    async runNudges() {
      const stats = { checked: 0, sent: 0, failed: 0 };
      const due = (user) => {
        if (user.lastNudgeDay === dayOf(user)) return false;
        const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: user.timeZone, hour: 'numeric', hourCycle: 'h23' }).format(now()));
        const from = user.nudge?.hour ?? 8;
        return hour >= from && hour < from + NUDGE_WINDOW_HOURS;
      };
      for (const listed of await db.listUsersWithNudges()) {
        stats.checked++;
        try {
          if (!due(listed)) continue;
          // The list can be minutes old by now. Read the user again, so someone
          // who just unsubscribed gets nothing.
          const user = await db.getUser(listed.id);
          if (!user || !due(user)) continue;
          const day = dayOf(user);
          const { sent, failed } = await sendNudge(user, day);
          stats.sent += sent;
          stats.failed += failed;
          // With a failure the day stays open, and the next run tries again.
          if (!failed) await writeUser(await db.updateUser(user.id, { lastNudgeDay: day }));
        } catch (e) {
          stats.failed++;
          log.error?.(e);
        }
      }
      return stats;
    },
  };
}
