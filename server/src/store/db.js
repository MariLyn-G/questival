// Persistence: PostgreSQL in production, in-memory for local dev and tests.
// Both expose the same async interface.

import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { addDays, nextStreak, weekStart, weeklyReward } from '../engine/recommend.js';

// Idempotent: safe to run on every start and on databases created by older
// versions. Workers run it under an advisory lock so they don't race.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id                 uuid PRIMARY KEY,
  name               text NOT NULL,
  email              text UNIQUE,
  preferences        jsonb NOT NULL,
  plan               text NOT NULL DEFAULT 'free',
  xp                 integer NOT NULL DEFAULT 0,
  streak             integer NOT NULL DEFAULT 0,
  last_completed_day date,
  created_at         timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS time_zone text NOT NULL DEFAULT 'UTC';
ALTER TABLE users ADD COLUMN IF NOT EXISTS time_zone_changed_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS streak_freeze_day date;

CREATE TABLE IF NOT EXISTS completions (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quest_id   text NOT NULL,
  day        date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, quest_id, day)
);
ALTER TABLE completions ADD COLUMN IF NOT EXISTS note text;
ALTER TABLE completions ADD COLUMN IF NOT EXISTS photo_id uuid;
-- Older databases keyed completions on (user_id, quest_id), which blocks repeats.
DO $$
BEGIN
  IF (SELECT array_length(conkey, 1) FROM pg_constraint WHERE conname = 'completions_pkey') = 2 THEN
    ALTER TABLE completions DROP CONSTRAINT completions_pkey;
    ALTER TABLE completions ADD PRIMARY KEY (user_id, quest_id, day);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS completions_user_recent ON completions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS completions_user_day ON completions (user_id, day);

-- Today's quest list and reroll count. The cache holds a copy, but a
-- container that sleeps or restarts loses its in-memory cache, so the
-- database is the source of truth.
CREATE TABLE IF NOT EXISTS daily_lists (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day     date NOT NULL,
  rerolls integer NOT NULL DEFAULT 0,
  quests  jsonb NOT NULL,
  PRIMARY KEY (user_id, day)
);

-- Streak freezes earned from weekly goals, reminders and local weather.
ALTER TABLE users ADD COLUMN IF NOT EXISTS streak_freezes integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS weekly_goal integer NOT NULL DEFAULT 3;
ALTER TABLE users ADD COLUMN IF NOT EXISTS goal_week date;
ALTER TABLE users ADD COLUMN IF NOT EXISTS nudge jsonb NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_nudge_day date;
-- What already went out on a day when part of the reminder failed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS nudge_sent jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS location jsonb;
-- Signed up after opening a friend's group invite.
ALTER TABLE users ADD COLUMN IF NOT EXISTS invited boolean NOT NULL DEFAULT false;
-- Group quest completions don't count toward the daily limit.
ALTER TABLE completions ADD COLUMN IF NOT EXISTS group_id uuid;

-- Sign-in. Only SHA-256 hashes of tokens are stored.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- The address whose sign-in link started the session. Null for sessions from
-- sign-up, where nobody has shown they can read mail for the address.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS link_email text;
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE TABLE IF NOT EXISTS login_tokens (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
-- A new email waiting for its confirmation link to be opened. One per user:
-- asking again replaces it, so only the newest link works.
CREATE TABLE IF NOT EXISTS email_tokens (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  email      text NOT NULL,
  expires_at timestamptz NOT NULL
);

-- Thumbs up or down on a quest, with optional reasons.
CREATE TABLE IF NOT EXISTS feedback (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quest_id   text NOT NULL,
  vote       smallint NOT NULL,
  reasons    text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, quest_id)
);

CREATE TABLE IF NOT EXISTS quest_groups (
  id         uuid PRIMARY KEY,
  code       text NOT NULL UNIQUE,
  owner_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  quest_id   text NOT NULL,
  day        date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- A group outlives the account of whoever started it, so its other members
-- keep it. Older databases deleted the group with its owner.
DO $$
BEGIN
  IF (SELECT confdeltype FROM pg_constraint WHERE conname = 'quest_groups_owner_id_fkey' AND conrelid = 'quest_groups'::regclass) = 'c' THEN
    ALTER TABLE quest_groups ALTER COLUMN owner_id DROP NOT NULL;
    ALTER TABLE quest_groups DROP CONSTRAINT quest_groups_owner_id_fkey;
    ALTER TABLE quest_groups ADD CONSTRAINT quest_groups_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS group_members (
  group_id  uuid NOT NULL REFERENCES quest_groups(id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS group_members_user ON group_members (user_id);

-- Crews: groups that keep going. A crew quest is a quest_groups row with a
-- crew_id, so joining, finishing and bonus XP work as in one-time groups. The
-- longest-standing member manages the crew, so there is no owner to lose.
CREATE TABLE IF NOT EXISTS crews (
  id         uuid PRIMARY KEY,
  code       text NOT NULL UNIQUE,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS crew_members (
  crew_id   uuid NOT NULL REFERENCES crews(id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (crew_id, user_id)
);
CREATE INDEX IF NOT EXISTS crew_members_user ON crew_members (user_id);
ALTER TABLE quest_groups ADD COLUMN IF NOT EXISTS crew_id uuid REFERENCES crews(id) ON DELETE CASCADE;
-- One crew quest a day.
CREATE UNIQUE INDEX IF NOT EXISTS quest_groups_crew_day ON quest_groups (crew_id, day);
-- Weeks (their Monday) in which a crew finished a quest together. Kept apart
-- from completions, so the streak survives a member leaving.
CREATE TABLE IF NOT EXISTS crew_weeks (
  crew_id uuid NOT NULL REFERENCES crews(id) ON DELETE CASCADE,
  week    date NOT NULL,
  PRIMARY KEY (crew_id, week)
);
-- Photos members chose to share with their crew, one per quest. The file stays
-- in the member's own folder. Leaving the crew or deleting the account removes
-- the group_members row and with it the share.
CREATE TABLE IF NOT EXISTS group_photos (
  group_id  uuid NOT NULL,
  member_id uuid NOT NULL,
  photo_id  uuid NOT NULL,
  PRIMARY KEY (group_id, member_id),
  FOREIGN KEY (group_id, member_id) REFERENCES group_members (group_id, user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint   text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  keys       jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions (user_id);

-- Payments. billing_seq numbers each look-up of the customer at Stripe and
-- billing_applied is the last one written, so a slow look-up can't overwrite
-- a newer one.
ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_customer_id text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS billing_status text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS billing_cancels_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS billing_interval text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS billing_seq integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS billing_applied integer NOT NULL DEFAULT 0;
-- Legend was merged into Explorer.
UPDATE users SET plan = 'explorer' WHERE plan = 'legend';
CREATE UNIQUE INDEX IF NOT EXISTS users_stripe_customer ON users (stripe_customer_id);
-- Webhook events already handled. Stripe can deliver one more than once.
CREATE TABLE IF NOT EXISTS stripe_events (
  id         text PRIMARY KEY,
  type       text NOT NULL,
  handled_at timestamptz NOT NULL DEFAULT now()
);

-- The API connects as the table owner, which bypasses row-level security.
-- With RLS on and no policies, hosted Postgres REST APIs (e.g. Supabase's)
-- can't read these tables with public keys.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE completions ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE quest_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE crews ENABLE ROW LEVEL SECURITY;
ALTER TABLE crew_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE crew_weeks ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_events ENABLE ROW LEVEL SECURITY;
`;

// Run one statement at a time: as a single script Postgres would hold locks on
// every table at once, and a start during live traffic could deadlock with a
// request. Each statement is idempotent, so stopping halfway is safe. Lines
// inside a DO block are indented or start with END, so this doesn't split them.
const SCHEMA_STATEMENTS = SCHEMA.split(/;\n(?! |END )/).filter((s) => s.trim());

// Group quests can be finished this many days after the day they started.
export const GROUP_OPEN_DAYS = 2;

// Daily lists older than this are deleted when a new one is saved.
const DAILY_KEEP_DAYS = 7;
// Stripe retries a webhook for up to 3 days.
const EVENT_KEEP_DAYS = 30;

export class EmailTakenError extends Error {}

const USER_DEFAULTS = {
  plan: 'free', xp: 0, streak: 0, lastCompletedDay: null, streakFreezeDay: null, timeZoneChangedAt: null,
  streakFreezes: 0, weeklyGoal: 3, goalWeek: null, nudge: {}, lastNudgeDay: null, nudgeSent: null, location: null,
  stripeCustomerId: null, billingStatus: null, billingInterval: null, billingCancelsAt: null,
};

class MemoryDb {
  users = new Map();
  emails = new Map();
  completions = new Map(); // userId -> [{ questId, day, note, createdAt }]
  dailies = new Map(); // `${userId}:${day}` -> { rerolls, quests }
  sessions = new Map(); // tokenHash -> { userId, expiresAt }
  loginTokens = new Map(); // tokenHash -> { userId, expiresAt }
  emailTokens = new Map(); // userId -> { tokenHash, email, expiresAt }
  feedback = new Map(); // `${userId}:${questId}` -> { questId, vote, reasons }
  groups = new Map(); // id -> group
  members = new Map(); // groupId -> Map(userId -> joinedAt)
  pushSubs = new Map(); // endpoint -> { userId, endpoint, keys }
  crews = new Map(); // id -> { id, code, name, createdAt, members: Map(userId -> joinedAt), weeks: Set }
  groupPhotos = new Map(); // `${groupId}:${userId}` -> { groupId, userId, photoId }
  invited = new Set(); // ids of users who signed up through a group invite
  billingSeq = new Map(); // userId -> { next, applied }
  stripeEvents = new Set();

  async init() {}
  async close() {}
  async ping() {
    return true;
  }

  async createUser({ name, email, preferences, timeZone = 'UTC', invited = false }) {
    if (email && this.emails.has(email)) throw new EmailTakenError();
    const user = {
      id: randomUUID(),
      name,
      email: email ?? null,
      preferences,
      timeZone,
      ...USER_DEFAULTS,
      createdAt: new Date().toISOString(),
    };
    this.users.set(user.id, user);
    if (invited) this.invited.add(user.id);
    if (email) this.emails.set(email, user.id);
    return structuredClone(user);
  }
  async getUser(id) {
    const u = this.users.get(id);
    return u ? structuredClone(u) : null;
  }
  async getUserByEmail(email) {
    const id = this.emails.get(email);
    return id ? this.getUser(id) : null;
  }
  async updateUser(id, patch) {
    const u = this.users.get(id);
    if (!u) return null;
    if ('email' in patch && patch.email !== u.email) {
      if (patch.email && this.emails.has(patch.email)) throw new EmailTakenError();
      if (u.email) this.emails.delete(u.email);
      if (patch.email) this.emails.set(patch.email, id);
    }
    Object.assign(u, structuredClone(patch));
    return structuredClone(u);
  }
  /**
   * Delete a user and everything that belongs to them. Groups they started
   * stay for the other members, without an owner; groups with nobody left go.
   * Returns the cache keys' ingredients ({ sessions, days }), or null if there
   * is no such user.
   */
  async deleteUser(id) {
    const u = this.users.get(id);
    if (!u) return null;
    const sessions = [...this.sessions].filter(([, s]) => s.userId === id).map(([hash]) => hash);
    const dailies = [...this.dailies.keys()].filter((k) => k.startsWith(`${id}:`));
    for (const hash of sessions) this.sessions.delete(hash);
    for (const key of dailies) this.dailies.delete(key);
    for (const map of [this.loginTokens, this.feedback, this.pushSubs]) {
      for (const [key, v] of map) if (v.userId === id) map.delete(key);
    }
    for (const c of [...this.crews.values()]) await this.leaveCrew(c.id, id);
    for (const g of [...this.groups.values()]) {
      this.#dropGroupMember(g.id, id);
      if (g.ownerId === id) g.ownerId = null;
    }
    this.emailTokens.delete(id);
    this.invited.delete(id);
    this.completions.delete(id);
    this.billingSeq.delete(id);
    if (u.email) this.emails.delete(u.email);
    this.users.delete(id);
    return { sessions, days: dailies.map((k) => k.slice(id.length + 1)) };
  }
  async listUsersWithNudges() {
    return [...this.users.values()].filter((u) => u.nudge?.email || u.nudge?.push).map((u) => structuredClone(u));
  }

  // ---------- payments ----------
  async getUserByStripeCustomer(customerId) {
    for (const u of this.users.values()) if (u.stripeCustomerId === customerId) return structuredClone(u);
    return null;
  }
  /** A number for one look-up at Stripe. Take it before asking. */
  async nextBillingSeq(userId) {
    const s = this.billingSeq.get(userId) ?? { next: 0, applied: 0 };
    s.next++;
    this.billingSeq.set(userId, s);
    return s.next;
  }
  /** Write what look-up `seq` found, unless a later one was written already (returns null). */
  async applyBilling(userId, seq, { plan, billingStatus, billingInterval, billingCancelsAt }) {
    const s = this.billingSeq.get(userId);
    if (!s || s.applied >= seq) return null;
    s.applied = seq;
    return this.updateUser(userId, { plan, billingStatus, billingInterval, billingCancelsAt });
  }
  async hasStripeEvent(id) {
    return this.stripeEvents.has(id);
  }
  async addStripeEvent(id) {
    this.stripeEvents.add(id);
  }

  /** Turns off email reminders and leaves the other reminder settings alone. */
  async disableEmailNudge(id) {
    const u = this.users.get(id);
    if (!u) return null;
    u.nudge = { ...u.nudge, email: false };
    return structuredClone(u);
  }

  // ---------- sign-in ----------
  async createSession(tokenHash, userId, expiresAt, linkEmail = null) {
    this.sessions.set(tokenHash, { userId, expiresAt, linkEmail });
  }
  async getSession(tokenHash) {
    const s = this.sessions.get(tokenHash);
    return s ? { ...s } : null;
  }
  async deleteSession(tokenHash) {
    this.sessions.delete(tokenHash);
  }
  async createLoginToken(tokenHash, userId, expiresAt) {
    this.loginTokens.set(tokenHash, { userId, expiresAt });
  }
  /** Single use: returns the user id and deletes the token, or null. */
  async consumeLoginToken(tokenHash, now) {
    const t = this.loginTokens.get(tokenHash);
    this.loginTokens.delete(tokenHash);
    return t && t.expiresAt > now.toISOString() ? t.userId : null;
  }
  /** Replaces any earlier pending change of the same user. */
  async saveEmailToken(tokenHash, userId, email, expiresAt) {
    this.emailTokens.set(userId, { tokenHash, email, expiresAt });
  }
  /**
   * Single use: switches the user to the address the link was sent to and
   * drops unused sign-in links, which went to the old address. Returns
   * { user, previous }, or null for a bad or expired token. Throws
   * EmailTakenError if the address got an account in the meantime.
   */
  async confirmEmail(tokenHash, now) {
    const [userId, t] = [...this.emailTokens].find(([, v]) => v.tokenHash === tokenHash) ?? [];
    if (!t || t.expiresAt <= now.toISOString()) return null;
    const previous = this.users.get(userId).email;
    const user = await this.updateUser(userId, { email: t.email });
    this.emailTokens.delete(userId);
    for (const [hash, l] of this.loginTokens) if (l.userId === userId) this.loginTokens.delete(hash);
    return { user, previous };
  }

  // ---------- feedback ----------
  async setFeedback(userId, questId, vote, reasons = []) {
    const key = `${userId}:${questId}`;
    if (!vote) this.feedback.delete(key);
    else this.feedback.set(key, { userId, questId, vote, reasons: [...reasons] });
  }
  async listFeedback(userId) {
    return [...this.feedback.values()].filter((f) => f.userId === userId).map(({ questId, vote, reasons }) => ({ questId, vote, reasons: [...reasons] }));
  }

  // ---------- groups ----------
  #dropGroupMember(groupId, userId) {
    const m = this.members.get(groupId);
    m.delete(userId);
    this.groupPhotos.delete(`${groupId}:${userId}`);
    if (m.size) return;
    this.groups.delete(groupId);
    this.members.delete(groupId);
  }
  async createGroup({ ownerId, questId, day, code }) {
    const group = { id: randomUUID(), code, ownerId, questId, day, crewId: null, createdAt: new Date().toISOString() };
    this.groups.set(group.id, group);
    this.members.set(group.id, new Map([[ownerId, group.createdAt]]));
    return { ...group };
  }
  async getGroupByCode(code) {
    for (const g of this.groups.values()) if (g.code === code) return { ...g };
    return null;
  }
  async getGroupForQuest(ownerId, questId, day) {
    for (const g of this.groups.values()) if (!g.crewId && g.ownerId === ownerId && g.questId === questId && g.day === day) return { ...g };
    return null;
  }
  async addGroupMember(groupId, userId, maxMembers = Infinity) {
    const m = this.members.get(groupId);
    if (!m) return false;
    if (m.has(userId)) return true;
    if (m.size >= maxMembers) return false;
    m.set(userId, new Date().toISOString());
    return true;
  }
  // The completion that counts for a group: made after the group started (its
  // day, or its moment for members whose local date is still a day behind) and
  // before the group closed.
  #groupCompletion(g, userId) {
    return this.#rows(userId).find((c) => c.questId === g.questId && (c.day >= g.day || c.createdAt >= g.createdAt) && c.day <= addDays(g.day, GROUP_OPEN_DAYS));
  }
  /** Members with whether they completed the quest while the group was open. */
  async groupMembers(groupId) {
    const g = this.groups.get(groupId);
    const m = this.members.get(groupId);
    if (!g || !m) return [];
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([userId]) => ({
      userId,
      name: this.users.get(userId)?.name ?? 'Someone',
      done: Boolean(this.#groupCompletion(g, userId)),
    }));
  }
  async listUserGroups(userId, sinceDay) {
    const out = [];
    for (const g of this.groups.values()) if (g.day >= sinceDay && this.members.get(g.id)?.has(userId)) out.push({ ...g });
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  // ---------- crews ----------
  async createCrew({ userId, name, code }, maxCrews = Infinity) {
    if (this.#crewCount(userId) >= maxCrews) return null;
    const crew = { id: randomUUID(), code, name, createdAt: new Date().toISOString() };
    this.crews.set(crew.id, { ...crew, members: new Map([[userId, crew.createdAt]]), weeks: new Set() });
    return crew;
  }
  #crewCount(userId) {
    return [...this.crews.values()].filter((c) => c.members.has(userId)).length;
  }
  #crew(c) {
    return c ? { id: c.id, code: c.code, name: c.name, createdAt: c.createdAt } : null;
  }
  async getCrew(id) {
    return this.#crew(this.crews.get(id));
  }
  async getCrewByCode(code) {
    return this.#crew([...this.crews.values()].find((c) => c.code === code));
  }
  async listUserCrews(userId) {
    return [...this.crews.values()].filter((c) => c.members.has(userId)).map((c) => this.#crew(c));
  }
  /** Longest-standing first: that member manages the crew. */
  async crewMembers(crewId) {
    return [...(this.crews.get(crewId)?.members ?? [])].map(([userId]) => {
      const u = this.users.get(userId);
      return { userId, name: u.name, plan: u.plan };
    });
  }
  async crewWeeks(crewId) {
    return [...(this.crews.get(crewId)?.weeks ?? [])];
  }
  async addCrewWeek(crewId, week) {
    this.crews.get(crewId)?.weeks.add(week);
  }
  async setCrewCode(crewId, code) {
    const c = this.crews.get(crewId);
    if (c) c.code = code;
  }
  /** Joins the crew and its quests from `openSince` on. Returns 'ok', 'full', 'limit' (too many crews) or 'gone'. */
  async joinCrew(crewId, userId, { maxMembers, maxCrews, openSince }) {
    const c = this.crews.get(crewId);
    if (!c) return 'gone';
    if (c.members.has(userId)) return 'ok';
    if (c.members.size >= maxMembers) return 'full';
    if (this.#crewCount(userId) >= maxCrews) return 'limit';
    const at = new Date().toISOString();
    c.members.set(userId, at);
    for (const g of this.groups.values()) if (g.crewId === crewId && g.day >= openSince) this.members.get(g.id).set(userId, at);
    return 'ok';
  }
  /** Takes the member, their part in crew quests and their shared photos out. An empty crew goes too. */
  async leaveCrew(crewId, userId) {
    const c = this.crews.get(crewId);
    if (!c?.members.delete(userId)) return false;
    for (const g of [...this.groups.values()]) if (g.crewId === crewId) this.#dropGroupMember(g.id, userId);
    if (!c.members.size) this.crews.delete(crewId);
    return true;
  }
  /** Starts a quest for everyone in the crew. Null if the crew has one that day, or the starter left. */
  async createCrewQuest({ crewId, ownerId, questId, day, code }) {
    const c = this.crews.get(crewId);
    if (!c?.members.has(ownerId)) return null;
    for (const g of this.groups.values()) if (g.crewId === crewId && g.day === day) return null;
    const group = { id: randomUUID(), code, ownerId, questId, day, crewId, createdAt: new Date().toISOString() };
    this.groups.set(group.id, group);
    this.members.set(group.id, new Map([...c.members.keys()].map((id) => [id, group.createdAt])));
    return { ...group };
  }
  /** The crew's quests, newest first, with who did them and the photos they shared. */
  async listCrewQuests(crewId, { sinceDay = '0001-01-01', limit = 100 } = {}) {
    return [...this.groups.values()].filter((g) => g.crewId === crewId && g.day >= sinceDay)
      .sort((a, b) => b.day.localeCompare(a.day)).slice(0, limit)
      .map((g) => ({
        ...g,
        members: [...this.members.get(g.id).keys()].map((userId) => {
          const done = this.#groupCompletion(g, userId);
          const shared = this.groupPhotos.get(`${g.id}:${userId}`)?.photoId;
          return {
            userId, name: this.users.get(userId).name, doneDay: done?.day ?? null, photoId: done?.photoId ?? null,
            // A share of a photo that was replaced since no longer counts.
            sharedPhotoId: shared && shared === done?.photoId ? shared : null,
          };
        }),
      }));
  }
  /** Share the member's current photo of a group quest. Returns its id, or null if there is none. */
  async shareGroupPhoto(groupId, userId) {
    const g = this.groups.get(groupId);
    const photoId = this.members.get(groupId)?.has(userId) ? this.#groupCompletion(g, userId)?.photoId : null;
    if (!photoId) return null;
    this.groupPhotos.set(`${groupId}:${userId}`, { groupId, userId, photoId });
    return photoId;
  }
  async unshareGroupPhoto(groupId, userId) {
    this.groupPhotos.delete(`${groupId}:${userId}`);
  }
  /** The member who shares this photo with the crew, or null. */
  async crewPhotoOwner(crewId, photoId) {
    for (const p of this.groupPhotos.values()) {
      if (p.photoId !== photoId) continue;
      const g = this.groups.get(p.groupId);
      if (g?.crewId === crewId && this.#groupCompletion(g, p.userId)?.photoId === photoId) return p.userId;
    }
    return null;
  }

  // ---------- web push ----------
  async savePushSubscription(userId, { endpoint, keys }) {
    this.pushSubs.set(endpoint, { userId, endpoint, keys: { ...keys } });
  }
  async deletePushSubscription(endpoint, userId = null) {
    const s = this.pushSubs.get(endpoint);
    if (s && (!userId || s.userId === userId)) this.pushSubs.delete(endpoint);
  }
  async listPushSubscriptions(userId) {
    return [...this.pushSubs.values()].filter((s) => s.userId === userId).map(({ endpoint, keys }) => ({ endpoint, keys }));
  }

  // ---------- statistics ----------
  /** Everyone who signed up on or after `since`, with the days they completed a quest. */
  async listRetention(since, exceptUserId) {
    return [...this.users.values()].filter((u) => u.id !== exceptUserId && u.createdAt >= since).map((u) => ({
      createdAt: u.createdAt, timeZone: u.timeZone, invited: this.invited.has(u.id), days: [...new Set(this.#rows(u.id).map((c) => c.day))],
    }));
  }

  #rows(userId) {
    return this.completions.get(userId) ?? [];
  }
  async getDaily(userId, day) {
    const d = this.dailies.get(`${userId}:${day}`);
    return d ? structuredClone(d) : null;
  }
  /**
   * Save a daily list. With `ifRerolls`, only overwrite a list whose reroll
   * count still equals it (returns false otherwise), so two parallel rerolls
   * can't both spend the same reroll.
   */
  async saveDaily(userId, day, { rerolls, quests }, { ifRerolls = null } = {}) {
    const key = `${userId}:${day}`;
    const cur = this.dailies.get(key);
    if (ifRerolls != null && cur && cur.rerolls !== ifRerolls) return false;
    this.dailies.set(key, structuredClone({ rerolls, quests }));
    return true;
  }
  async lastDoneDays(userId) {
    const m = new Map();
    for (const c of this.#rows(userId)) if (!m.has(c.questId) || m.get(c.questId) < c.day) m.set(c.questId, c.day);
    return m;
  }
  /** Quests completed on `day` from the user's own list (group quests excluded). */
  async completedOnDay(userId, day) {
    return this.#rows(userId).filter((c) => c.day === day && !c.groupId).map((c) => c.questId);
  }
  async hasCompletion(userId, questId, day) {
    return this.#rows(userId).some((c) => c.questId === questId && c.day === day);
  }
  /** Distinct days with at least one completion, on or after `fromDay`. */
  async completionDays(userId, fromDay) {
    return [...new Set(this.#rows(userId).filter((c) => c.day >= fromDay).map((c) => c.day))].sort();
  }
  async listCompletions(userId, limit = 50) {
    return this.#rows(userId)
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((c) => ({ ...c }));
  }
  /** Attach a photo to a completion. Returns { previous } or null if there is no such completion. */
  async setCompletionPhoto(userId, questId, day, photoId) {
    const c = this.#rows(userId).find((r) => r.questId === questId && r.day === day);
    if (!c) return null;
    const previous = c.photoId ?? null;
    c.photoId = photoId;
    return { previous };
  }
  async completeQuest(userId, questId, xp, day, { maxPerDay = Infinity, protection = false, note = null, groupId = null } = {}) {
    const u = this.users.get(userId);
    if (!u) return null;
    let rows = this.completions.get(userId);
    if (!rows) this.completions.set(userId, (rows = []));
    if (rows.some((c) => c.questId === questId && c.day === day)) return { user: structuredClone(u), alreadyDone: true };
    if (!groupId && rows.filter((c) => c.day === day && !c.groupId).length >= maxPerDay) return { user: structuredClone(u), limitReached: true };
    rows.push({ questId, day, note, photoId: null, groupId, createdAt: new Date().toISOString() });
    const s = nextStreak(u, day, protection);
    const week = new Set(rows.filter((c) => c.day >= weekStart(day)).map((c) => c.day)).size;
    const reward = weeklyReward(u, day, week, s.freezes);
    Object.assign(u, { streak: s.streak, streakFreezeDay: s.freezeDay, streakFreezes: reward.freezes, goalWeek: reward.goalWeek, xp: u.xp + xp });
    if (!u.lastCompletedDay || u.lastCompletedDay < day) u.lastCompletedDay = day;
    return { user: structuredClone(u), alreadyDone: false, goalReached: reward.goalReached, usedFreezes: s.usedFreezes };
  }
}

const isoDay = (d) => (d ? d.toISOString().slice(0, 10) : null);

const rowToUser = (r) =>
  r && {
    id: r.id,
    name: r.name,
    email: r.email,
    preferences: r.preferences,
    timeZone: r.time_zone,
    timeZoneChangedAt: r.time_zone_changed_at ? r.time_zone_changed_at.toISOString() : null,
    plan: r.plan,
    xp: r.xp,
    streak: r.streak,
    lastCompletedDay: isoDay(r.last_completed_day),
    streakFreezeDay: isoDay(r.streak_freeze_day),
    streakFreezes: r.streak_freezes,
    weeklyGoal: r.weekly_goal,
    goalWeek: isoDay(r.goal_week),
    nudge: r.nudge ?? {},
    lastNudgeDay: isoDay(r.last_nudge_day),
    nudgeSent: r.nudge_sent ?? null,
    location: r.location ?? null,
    stripeCustomerId: r.stripe_customer_id,
    billingStatus: r.billing_status,
    billingInterval: r.billing_interval,
    billingCancelsAt: r.billing_cancels_at ? r.billing_cancels_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
  };

const rowToGroup = (r) => r && { id: r.id, code: r.code, ownerId: r.owner_id, questId: r.quest_id, day: isoDay(r.day), crewId: r.crew_id, createdAt: r.created_at.toISOString() };
const rowToCrew = (r) => (r ? { id: r.id, code: r.code, name: r.name, createdAt: r.created_at.toISOString() } : null);
// Matches the completion (c) that counts for a group (g), as in MemoryDb.#groupCompletion.
const GROUP_COMPLETION = `c.quest_id = g.quest_id AND (c.day >= g.day OR c.created_at >= g.created_at) AND c.day <= g.day + ${GROUP_OPEN_DAYS}`;

class PostgresDb {
  constructor(url) {
    // Keep the pool small per worker: workers x replicas x max must stay
    // under Postgres max_connections (or put PgBouncer in front).
    this.pool = new pg.Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX ?? 10) });
    pg.types.setTypeParser(1082, (v) => new Date(`${v}T00:00:00Z`)); // date
  }
  async init() {
    const client = await this.pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock(727001)');
      for (const statement of SCHEMA_STATEMENTS) await client.query(statement);
    } finally {
      await client.query('SELECT pg_advisory_unlock(727001)').catch(() => {});
      client.release();
    }
  }
  async close() {
    await this.pool.end();
  }
  async ping() {
    await this.pool.query('SELECT 1');
    return true;
  }
  async createUser({ name, email, preferences, timeZone = 'UTC', invited = false }) {
    try {
      const { rows } = await this.pool.query(
        'INSERT INTO users (id, name, email, preferences, time_zone, invited) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
        [randomUUID(), name, email ?? null, preferences, timeZone, invited],
      );
      return rowToUser(rows[0]);
    } catch (e) {
      if (e.code === '23505') throw new EmailTakenError();
      throw e;
    }
  }
  async getUser(id) {
    const { rows } = await this.pool.query('SELECT * FROM users WHERE id = $1', [id]);
    return rowToUser(rows[0]) ?? null;
  }
  async getUserByEmail(email) {
    const { rows } = await this.pool.query('SELECT * FROM users WHERE email = $1', [email]);
    return rowToUser(rows[0]) ?? null;
  }
  async updateUser(id, patch) {
    const cols = {
      preferences: 'preferences', plan: 'plan', name: 'name', email: 'email', timeZone: 'time_zone', timeZoneChangedAt: 'time_zone_changed_at',
      weeklyGoal: 'weekly_goal', nudge: 'nudge', lastNudgeDay: 'last_nudge_day', nudgeSent: 'nudge_sent', location: 'location',
      stripeCustomerId: 'stripe_customer_id',
    };
    const json = new Set(['nudge', 'nudgeSent', 'location', 'preferences']);
    const sets = [];
    const vals = [id];
    for (const [k, col] of Object.entries(cols)) {
      if (k in patch) {
        vals.push(json.has(k) && patch[k] != null ? JSON.stringify(patch[k]) : patch[k]);
        sets.push(`${col} = $${vals.length}`);
      }
    }
    if (!sets.length) return this.getUser(id);
    try {
      const { rows } = await this.pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, vals);
      return rowToUser(rows[0]) ?? null;
    } catch (e) {
      if (e.code === '23505') throw new EmailTakenError();
      throw e;
    }
  }
  async deleteUser(id) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Crews before groups, the order joinCrew and createCrewQuest lock them in.
      const { rows: crews } = await client.query(
        'SELECT id FROM crews WHERE id IN (SELECT crew_id FROM crew_members WHERE user_id = $1) ORDER BY id FOR UPDATE',
        [id],
      );
      for (const c of crews) await this.#leaveLockedCrew(client, c.id, id);
      // Lock the user's groups first (addGroupMember locks them too), so the
      // next statement sees anyone who was joining at the same moment.
      await client.query(
        'SELECT 1 FROM quest_groups WHERE id IN (SELECT group_id FROM group_members WHERE user_id = $1) ORDER BY id FOR UPDATE',
        [id],
      );
      await client.query(
        `DELETE FROM quest_groups g
         WHERE g.id IN (SELECT group_id FROM group_members WHERE user_id = $1)
           AND NOT EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = g.id AND m.user_id <> $1)`,
        [id],
      );
      const sessions = await client.query('DELETE FROM sessions WHERE user_id = $1 RETURNING token_hash', [id]);
      const days = await client.query('DELETE FROM daily_lists WHERE user_id = $1 RETURNING day', [id]);
      // Every other table that points at the user cascades, except
      // quest_groups.owner_id, which is set to null.
      const { rowCount } = await client.query('DELETE FROM users WHERE id = $1', [id]);
      await client.query('COMMIT');
      return rowCount ? { sessions: sessions.rows.map((r) => r.token_hash), days: days.rows.map((r) => isoDay(r.day)) } : null;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  async listUsersWithNudges() {
    const { rows } = await this.pool.query("SELECT * FROM users WHERE (nudge->>'email')::boolean OR (nudge->>'push')::boolean");
    return rows.map(rowToUser);
  }

  async disableEmailNudge(id) {
    const { rows } = await this.pool.query(`UPDATE users SET nudge = nudge || '{"email": false}' WHERE id = $1 RETURNING *`, [id]);
    return rowToUser(rows[0]) ?? null;
  }

  // ---------- payments ----------
  async getUserByStripeCustomer(customerId) {
    const { rows } = await this.pool.query('SELECT * FROM users WHERE stripe_customer_id = $1', [customerId]);
    return rowToUser(rows[0]) ?? null;
  }
  async nextBillingSeq(userId) {
    const { rows } = await this.pool.query('UPDATE users SET billing_seq = billing_seq + 1 WHERE id = $1 RETURNING billing_seq', [userId]);
    return rows[0]?.billing_seq ?? null;
  }
  async applyBilling(userId, seq, { plan, billingStatus, billingInterval, billingCancelsAt }) {
    const { rows } = await this.pool.query(
      `UPDATE users SET plan = $3, billing_status = $4, billing_cancels_at = $5, billing_interval = $6, billing_applied = $2
       WHERE id = $1 AND billing_applied < $2 RETURNING *`,
      [userId, seq, plan, billingStatus, billingCancelsAt, billingInterval],
    );
    return rowToUser(rows[0]) ?? null;
  }
  async hasStripeEvent(id) {
    const { rowCount } = await this.pool.query('SELECT 1 FROM stripe_events WHERE id = $1', [id]);
    return rowCount > 0;
  }
  async addStripeEvent(id, type) {
    await this.pool.query('INSERT INTO stripe_events (id, type) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, type]);
    await this.pool.query(`DELETE FROM stripe_events WHERE handled_at < now() - interval '${EVENT_KEEP_DAYS} days'`);
  }

  // ---------- sign-in ----------
  async createSession(tokenHash, userId, expiresAt, linkEmail = null) {
    await this.pool.query('INSERT INTO sessions (token_hash, user_id, expires_at, link_email) VALUES ($1, $2, $3, $4)', [tokenHash, userId, expiresAt, linkEmail]);
    // Opportunistic cleanup of this user's expired sessions.
    await this.pool.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at < now()', [userId]);
  }
  async getSession(tokenHash) {
    const { rows } = await this.pool.query('SELECT user_id, expires_at, link_email FROM sessions WHERE token_hash = $1', [tokenHash]);
    return rows[0] ? { userId: rows[0].user_id, expiresAt: rows[0].expires_at.toISOString(), linkEmail: rows[0].link_email } : null;
  }
  async deleteSession(tokenHash) {
    await this.pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
  }
  async createLoginToken(tokenHash, userId, expiresAt) {
    await this.pool.query('DELETE FROM login_tokens WHERE expires_at < now()');
    await this.pool.query('INSERT INTO login_tokens (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [tokenHash, userId, expiresAt]);
  }
  async consumeLoginToken(tokenHash, now) {
    const { rows } = await this.pool.query('DELETE FROM login_tokens WHERE token_hash = $1 RETURNING user_id, expires_at', [tokenHash]);
    return rows[0] && rows[0].expires_at > now ? rows[0].user_id : null;
  }
  async saveEmailToken(tokenHash, userId, email, expiresAt) {
    await this.pool.query(
      `INSERT INTO email_tokens (user_id, token_hash, email, expires_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, email = EXCLUDED.email, expires_at = EXCLUDED.expires_at`,
      [userId, tokenHash, email, expiresAt],
    );
  }
  async confirmEmail(tokenHash, now) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [t] } = await client.query('DELETE FROM email_tokens WHERE token_hash = $1 RETURNING user_id, email, expires_at', [tokenHash]);
      if (!t || t.expires_at <= now) {
        await client.query('COMMIT');
        return null;
      }
      const { rows: [old] } = await client.query('SELECT email FROM users WHERE id = $1 FOR UPDATE', [t.user_id]);
      const { rows: [user] } = await client.query('UPDATE users SET email = $2 WHERE id = $1 RETURNING *', [t.user_id, t.email]);
      await client.query('DELETE FROM login_tokens WHERE user_id = $1', [t.user_id]);
      await client.query('COMMIT');
      return { user: rowToUser(user), previous: old.email };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      if (e.code === '23505') throw new EmailTakenError();
      throw e;
    } finally {
      client.release();
    }
  }

  // ---------- feedback ----------
  async setFeedback(userId, questId, vote, reasons = []) {
    if (!vote) {
      await this.pool.query('DELETE FROM feedback WHERE user_id = $1 AND quest_id = $2', [userId, questId]);
      return;
    }
    await this.pool.query(
      `INSERT INTO feedback (user_id, quest_id, vote, reasons) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, quest_id) DO UPDATE SET vote = EXCLUDED.vote, reasons = EXCLUDED.reasons, updated_at = now()`,
      [userId, questId, vote, reasons],
    );
  }
  async listFeedback(userId) {
    const { rows } = await this.pool.query('SELECT quest_id, vote, reasons FROM feedback WHERE user_id = $1', [userId]);
    return rows.map((r) => ({ questId: r.quest_id, vote: r.vote, reasons: r.reasons }));
  }

  // ---------- groups ----------
  async createGroup({ ownerId, questId, day, code }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        'INSERT INTO quest_groups (id, code, owner_id, quest_id, day) VALUES ($1, $2, $3, $4, $5) RETURNING *',
        [randomUUID(), code, ownerId, questId, day],
      );
      await client.query('INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)', [rows[0].id, ownerId]);
      await client.query('COMMIT');
      return rowToGroup(rows[0]);
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  async getGroupByCode(code) {
    const { rows } = await this.pool.query('SELECT * FROM quest_groups WHERE code = $1', [code]);
    return rowToGroup(rows[0]) ?? null;
  }
  async getGroupForQuest(ownerId, questId, day) {
    const { rows } = await this.pool.query('SELECT * FROM quest_groups WHERE owner_id = $1 AND quest_id = $2 AND day = $3 AND crew_id IS NULL LIMIT 1', [ownerId, questId, day]);
    return rowToGroup(rows[0]) ?? null;
  }
  async addGroupMember(groupId, userId, maxMembers = 1000) {
    // Locks the group row so two joins can't both take the last place.
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rowCount } = await client.query('SELECT 1 FROM quest_groups WHERE id = $1 FOR UPDATE', [groupId]);
      if (!rowCount) {
        await client.query('ROLLBACK');
        return false;
      }
      const { rows: [{ n, mine }] } = await client.query(
        'SELECT count(*)::int AS n, bool_or(user_id = $2) AS mine FROM group_members WHERE group_id = $1',
        [groupId, userId],
      );
      if (mine) {
        await client.query('ROLLBACK');
        return true;
      }
      if (n >= maxMembers) {
        await client.query('ROLLBACK');
        return false;
      }
      await client.query('INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)', [groupId, userId]);
      await client.query('COMMIT');
      return true;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  async groupMembers(groupId) {
    const { rows } = await this.pool.query(
      `SELECT m.user_id, u.name, EXISTS (
         SELECT 1 FROM completions c WHERE c.user_id = m.user_id AND ${GROUP_COMPLETION}
       ) AS done
       FROM group_members m JOIN quest_groups g ON g.id = m.group_id JOIN users u ON u.id = m.user_id
       WHERE m.group_id = $1 ORDER BY m.joined_at`,
      [groupId],
    );
    return rows.map((r) => ({ userId: r.user_id, name: r.name, done: r.done }));
  }
  async listUserGroups(userId, sinceDay) {
    const { rows } = await this.pool.query(
      `SELECT g.* FROM quest_groups g JOIN group_members m ON m.group_id = g.id
       WHERE m.user_id = $1 AND g.day >= $2 ORDER BY g.created_at DESC`,
      [userId, sinceDay],
    );
    return rows.map(rowToGroup);
  }

  // ---------- crews ----------
  async #tx(fn) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  // Locks the user, so parallel requests can't both take the last crew.
  async #crewCount(client, userId) {
    await client.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
    return (await client.query('SELECT count(*)::int AS n FROM crew_members WHERE user_id = $1', [userId])).rows[0].n;
  }
  async createCrew({ userId, name, code }, maxCrews = 1000) {
    return this.#tx(async (client) => {
      if ((await this.#crewCount(client, userId)) >= maxCrews) return null;
      const { rows } = await client.query('INSERT INTO crews (id, code, name) VALUES ($1, $2, $3) RETURNING *', [randomUUID(), code, name]);
      await client.query('INSERT INTO crew_members (crew_id, user_id) VALUES ($1, $2)', [rows[0].id, userId]);
      return rowToCrew(rows[0]);
    });
  }
  async getCrew(id) {
    return rowToCrew((await this.pool.query('SELECT * FROM crews WHERE id = $1', [id])).rows[0]);
  }
  async getCrewByCode(code) {
    return rowToCrew((await this.pool.query('SELECT * FROM crews WHERE code = $1', [code])).rows[0]);
  }
  async listUserCrews(userId) {
    const { rows } = await this.pool.query(
      'SELECT c.* FROM crews c JOIN crew_members m ON m.crew_id = c.id WHERE m.user_id = $1 ORDER BY c.created_at',
      [userId],
    );
    return rows.map(rowToCrew);
  }
  async crewMembers(crewId) {
    const { rows } = await this.pool.query(
      'SELECT m.user_id, u.name, u.plan FROM crew_members m JOIN users u ON u.id = m.user_id WHERE m.crew_id = $1 ORDER BY m.joined_at, m.user_id',
      [crewId],
    );
    return rows.map((r) => ({ userId: r.user_id, name: r.name, plan: r.plan }));
  }
  async crewWeeks(crewId) {
    return (await this.pool.query('SELECT week FROM crew_weeks WHERE crew_id = $1', [crewId])).rows.map((r) => isoDay(r.week));
  }
  async addCrewWeek(crewId, week) {
    // Selecting from crews instead of inserting the id: the crew may be gone.
    await this.pool.query('INSERT INTO crew_weeks (crew_id, week) SELECT id, $2::date FROM crews WHERE id = $1 ON CONFLICT DO NOTHING', [crewId, week]);
  }
  async setCrewCode(crewId, code) {
    await this.pool.query('UPDATE crews SET code = $2 WHERE id = $1', [crewId, code]);
  }
  async joinCrew(crewId, userId, { maxMembers, maxCrews, openSince }) {
    return this.#tx(async (client) => {
      if (!(await client.query('SELECT 1 FROM crews WHERE id = $1 FOR UPDATE', [crewId])).rowCount) return 'gone';
      const { rows } = await client.query('SELECT user_id FROM crew_members WHERE crew_id = $1', [crewId]);
      if (rows.some((r) => r.user_id === userId)) return 'ok';
      if (rows.length >= maxMembers) return 'full';
      if ((await this.#crewCount(client, userId)) >= maxCrews) return 'limit';
      await client.query('INSERT INTO crew_members (crew_id, user_id) VALUES ($1, $2)', [crewId, userId]);
      await client.query(
        'INSERT INTO group_members (group_id, user_id) SELECT id, $2::uuid FROM quest_groups WHERE crew_id = $1 AND day >= $3 ON CONFLICT DO NOTHING',
        [crewId, userId, openSince],
      );
      return 'ok';
    });
  }
  async #leaveLockedCrew(client, crewId, userId) {
    const { rowCount } = await client.query('DELETE FROM crew_members WHERE crew_id = $1 AND user_id = $2', [crewId, userId]);
    // group_photos rows cascade from group_members, quest_groups from crews.
    await client.query('DELETE FROM group_members WHERE user_id = $2 AND group_id IN (SELECT id FROM quest_groups WHERE crew_id = $1)', [crewId, userId]);
    await client.query('DELETE FROM quest_groups g WHERE crew_id = $1 AND NOT EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = g.id)', [crewId]);
    await client.query('DELETE FROM crews c WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM crew_members m WHERE m.crew_id = c.id)', [crewId]);
    return rowCount > 0;
  }
  async leaveCrew(crewId, userId) {
    return this.#tx(async (client) => {
      await client.query('SELECT 1 FROM crews WHERE id = $1 FOR UPDATE', [crewId]);
      return this.#leaveLockedCrew(client, crewId, userId);
    });
  }
  async createCrewQuest({ crewId, ownerId, questId, day, code }) {
    return this.#tx(async (client) => {
      await client.query('SELECT 1 FROM crews WHERE id = $1 FOR UPDATE', [crewId]);
      const { rows } = await client.query(
        `INSERT INTO quest_groups (id, code, owner_id, quest_id, day, crew_id)
         SELECT $1::uuid, $2, user_id, $4, $5::date, crew_id FROM crew_members WHERE crew_id = $6 AND user_id = $3
         ON CONFLICT (crew_id, day) DO NOTHING RETURNING *`,
        [randomUUID(), code, ownerId, questId, day, crewId],
      );
      if (!rows.length) return null;
      await client.query('INSERT INTO group_members (group_id, user_id) SELECT $1::uuid, user_id FROM crew_members WHERE crew_id = $2', [rows[0].id, crewId]);
      return rowToGroup(rows[0]);
    });
  }
  async listCrewQuests(crewId, { sinceDay = '0001-01-01', limit = 100 } = {}) {
    const { rows } = await this.pool.query(
      `SELECT g.*, m.user_id, u.name, c.day AS done_day, c.photo_id, p.photo_id AS shared_photo_id
       FROM (SELECT * FROM quest_groups WHERE crew_id = $1 AND day >= $2 ORDER BY day DESC LIMIT $3) g
       JOIN group_members m ON m.group_id = g.id
       JOIN users u ON u.id = m.user_id
       LEFT JOIN LATERAL (
         SELECT c.day, c.photo_id FROM completions c WHERE c.user_id = m.user_id AND ${GROUP_COMPLETION} ORDER BY c.created_at LIMIT 1
       ) c ON true
       LEFT JOIN group_photos p ON p.group_id = g.id AND p.member_id = m.user_id AND p.photo_id = c.photo_id
       ORDER BY g.day DESC, m.joined_at, m.user_id`,
      [crewId, sinceDay, limit],
    );
    const groups = new Map();
    for (const r of rows) {
      if (!groups.has(r.id)) groups.set(r.id, { ...rowToGroup(r), members: [] });
      groups.get(r.id).members.push({ userId: r.user_id, name: r.name, doneDay: isoDay(r.done_day), photoId: r.photo_id, sharedPhotoId: r.shared_photo_id });
    }
    return [...groups.values()];
  }
  async shareGroupPhoto(groupId, userId) {
    const { rows } = await this.pool.query(
      `INSERT INTO group_photos (group_id, member_id, photo_id)
       SELECT g.id, m.user_id, c.photo_id FROM quest_groups g
       JOIN group_members m ON m.group_id = g.id AND m.user_id = $2
       JOIN completions c ON c.user_id = m.user_id AND ${GROUP_COMPLETION}
       WHERE g.id = $1 AND c.photo_id IS NOT NULL ORDER BY c.created_at LIMIT 1
       ON CONFLICT (group_id, member_id) DO UPDATE SET photo_id = EXCLUDED.photo_id RETURNING photo_id`,
      [groupId, userId],
    );
    return rows[0]?.photo_id ?? null;
  }
  async unshareGroupPhoto(groupId, userId) {
    await this.pool.query('DELETE FROM group_photos WHERE group_id = $1 AND member_id = $2', [groupId, userId]);
  }
  async crewPhotoOwner(crewId, photoId) {
    const { rows } = await this.pool.query(
      `SELECT p.member_id FROM group_photos p JOIN quest_groups g ON g.id = p.group_id
       JOIN completions c ON c.user_id = p.member_id AND c.photo_id = p.photo_id
       WHERE g.crew_id = $1 AND p.photo_id = $2`,
      [crewId, photoId],
    );
    return rows[0]?.member_id ?? null;
  }

  // ---------- web push ----------
  async savePushSubscription(userId, { endpoint, keys }) {
    await this.pool.query(
      `INSERT INTO push_subscriptions (endpoint, user_id, keys) VALUES ($1, $2, $3)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, keys = EXCLUDED.keys`,
      [endpoint, userId, JSON.stringify(keys)],
    );
  }
  async deletePushSubscription(endpoint, userId = null) {
    await this.pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1 AND ($2::uuid IS NULL OR user_id = $2::uuid)', [endpoint, userId]);
  }
  async listPushSubscriptions(userId) {
    const { rows } = await this.pool.query('SELECT endpoint, keys FROM push_subscriptions WHERE user_id = $1', [userId]);
    return rows.map((r) => ({ endpoint: r.endpoint, keys: r.keys }));
  }

  // ---------- statistics ----------
  async listRetention(since, exceptUserId) {
    const { rows } = await this.pool.query(
      `SELECT u.created_at, u.time_zone, u.invited,
              coalesce(array_agg(DISTINCT c.day::text) FILTER (WHERE c.day IS NOT NULL), '{}') AS days
       FROM users u LEFT JOIN completions c ON c.user_id = u.id
       WHERE u.created_at >= $1::timestamptz AND u.id <> $2
       GROUP BY u.id`,
      [`${since}T00:00:00Z`, exceptUserId],
    );
    return rows.map((r) => ({ createdAt: r.created_at.toISOString(), timeZone: r.time_zone, invited: r.invited, days: r.days }));
  }

  async lastDoneDays(userId) {
    const { rows } = await this.pool.query('SELECT quest_id, max(day) AS day FROM completions WHERE user_id = $1 GROUP BY quest_id', [userId]);
    return new Map(rows.map((r) => [r.quest_id, isoDay(r.day)]));
  }
  async completedOnDay(userId, day) {
    const { rows } = await this.pool.query('SELECT quest_id FROM completions WHERE user_id = $1 AND day = $2 AND group_id IS NULL', [userId, day]);
    return rows.map((r) => r.quest_id);
  }
  async hasCompletion(userId, questId, day) {
    const { rowCount } = await this.pool.query('SELECT 1 FROM completions WHERE user_id = $1 AND quest_id = $2 AND day = $3', [userId, questId, day]);
    return rowCount > 0;
  }
  async completionDays(userId, fromDay) {
    const { rows } = await this.pool.query('SELECT DISTINCT day FROM completions WHERE user_id = $1 AND day >= $2 ORDER BY day', [userId, fromDay]);
    return rows.map((r) => isoDay(r.day));
  }
  async getDaily(userId, day) {
    const { rows } = await this.pool.query('SELECT rerolls, quests FROM daily_lists WHERE user_id = $1 AND day = $2', [userId, day]);
    return rows[0] ? { rerolls: rows[0].rerolls, quests: rows[0].quests } : null;
  }
  async saveDaily(userId, day, { rerolls, quests }, { ifRerolls = null } = {}) {
    const { rowCount } = await this.pool.query(
      `INSERT INTO daily_lists (user_id, day, rerolls, quests) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, day) DO UPDATE SET rerolls = EXCLUDED.rerolls, quests = EXCLUDED.quests
       WHERE $5::int IS NULL OR daily_lists.rerolls = $5::int`,
      [userId, day, rerolls, JSON.stringify(quests), ifRerolls],
    );
    if (rowCount && ifRerolls == null) {
      await this.pool.query(`DELETE FROM daily_lists WHERE user_id = $1 AND day < $2::date - ${DAILY_KEEP_DAYS}`, [userId, day]);
    }
    return rowCount > 0;
  }
  async listCompletions(userId, limit = 50) {
    const { rows } = await this.pool.query(
      'SELECT quest_id, day, note, photo_id, group_id, created_at FROM completions WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2',
      [userId, limit],
    );
    return rows.map((r) => ({ questId: r.quest_id, day: isoDay(r.day), note: r.note, photoId: r.photo_id, groupId: r.group_id, createdAt: r.created_at.toISOString() }));
  }
  async setCompletionPhoto(userId, questId, day, photoId) {
    // The subquery reads the old value before the update, in one statement.
    const { rows } = await this.pool.query(
      `UPDATE completions c SET photo_id = $4
       FROM (SELECT photo_id FROM completions WHERE user_id = $1 AND quest_id = $2 AND day = $3 FOR UPDATE) old
       WHERE c.user_id = $1 AND c.quest_id = $2 AND c.day = $3
       RETURNING old.photo_id AS previous`,
      [userId, questId, day, photoId],
    );
    return rows.length ? { previous: rows[0].previous } : null;
  }
  async completeQuest(userId, questId, xp, day, { maxPerDay = Infinity, protection = false, note = null, groupId = null } = {}) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: urows } = await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [userId]);
      const user = rowToUser(urows[0]);
      if (!user) {
        await client.query('ROLLBACK');
        return null;
      }
      const ins = await client.query(
        'INSERT INTO completions (user_id, quest_id, day, note, group_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
        [userId, questId, day, note, groupId],
      );
      if (ins.rowCount === 0) {
        await client.query('ROLLBACK');
        return { user, alreadyDone: true };
      }
      // The user row is locked FOR UPDATE, so parallel requests can't both pass this check.
      const { rows: [{ n, week }] } = await client.query(
        `SELECT count(*) FILTER (WHERE day = $2 AND group_id IS NULL)::int AS n,
                count(DISTINCT day) FILTER (WHERE day >= $3::date)::int AS week
         FROM completions WHERE user_id = $1 AND day >= LEAST($2::date, $3::date)`,
        [userId, day, weekStart(day)],
      );
      if (!groupId && n > maxPerDay) {
        await client.query('ROLLBACK');
        return { user, limitReached: true };
      }
      const s = nextStreak(user, day, protection);
      const reward = weeklyReward(user, day, week, s.freezes);
      const { rows } = await client.query(
        `UPDATE users SET xp = xp + $2, streak = $3, streak_freeze_day = $4,
           last_completed_day = GREATEST(last_completed_day, $5::date),
           streak_freezes = $6, goal_week = $7
         WHERE id = $1 RETURNING *`,
        [userId, xp, s.streak, s.freezeDay, day, reward.freezes, reward.goalWeek],
      );
      await client.query('COMMIT');
      return { user: rowToUser(rows[0]), alreadyDone: false, goalReached: reward.goalReached, usedFreezes: s.usedFreezes };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
}

export function createDb(url = process.env.DATABASE_URL) {
  return url ? new PostgresDb(url) : new MemoryDb();
}
