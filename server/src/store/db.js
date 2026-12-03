// Persistence: PostgreSQL in production, in-memory for local dev and tests.
// Both expose the same async interface.

import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { nextStreak } from '../engine/recommend.js';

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
`;

// Daily lists older than this are deleted when a new one is saved.
const DAILY_KEEP_DAYS = 7;

export class EmailTakenError extends Error {}

const USER_DEFAULTS = { plan: 'free', xp: 0, streak: 0, lastCompletedDay: null, streakFreezeDay: null, timeZoneChangedAt: null };

class MemoryDb {
  users = new Map();
  emails = new Map();
  completions = new Map(); // userId -> [{ questId, day, note, createdAt }]
  dailies = new Map(); // `${userId}:${day}` -> { rerolls, quests }

  async init() {}
  async close() {}
  async ping() {
    return true;
  }

  async createUser({ name, email, preferences, timeZone = 'UTC' }) {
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
    if (email) this.emails.set(email, user.id);
    return structuredClone(user);
  }
  async getUser(id) {
    const u = this.users.get(id);
    return u ? structuredClone(u) : null;
  }
  async updateUser(id, patch) {
    const u = this.users.get(id);
    if (!u) return null;
    Object.assign(u, patch);
    return structuredClone(u);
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
  async completedOnDay(userId, day) {
    return this.#rows(userId).filter((c) => c.day === day).map((c) => c.questId);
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
  async completeQuest(userId, questId, xp, day, { maxPerDay = Infinity, protection = false, note = null } = {}) {
    const u = this.users.get(userId);
    if (!u) return null;
    let rows = this.completions.get(userId);
    if (!rows) this.completions.set(userId, (rows = []));
    if (rows.some((c) => c.questId === questId && c.day === day)) return { user: structuredClone(u), alreadyDone: true };
    if (rows.filter((c) => c.day === day).length >= maxPerDay) return { user: structuredClone(u), limitReached: true };
    rows.push({ questId, day, note, photoId: null, createdAt: new Date().toISOString() });
    const { streak, freezeDay } = nextStreak(u, day, protection);
    Object.assign(u, { streak, streakFreezeDay: freezeDay, xp: u.xp + xp });
    if (!u.lastCompletedDay || u.lastCompletedDay < day) u.lastCompletedDay = day;
    return { user: structuredClone(u), alreadyDone: false };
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
    createdAt: r.created_at.toISOString(),
  };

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
      await client.query(SCHEMA);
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
  async createUser({ name, email, preferences, timeZone = 'UTC' }) {
    try {
      const { rows } = await this.pool.query(
        'INSERT INTO users (id, name, email, preferences, time_zone) VALUES ($1,$2,$3,$4,$5) RETURNING *',
        [randomUUID(), name, email ?? null, preferences, timeZone],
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
  async updateUser(id, patch) {
    const cols = { preferences: 'preferences', plan: 'plan', name: 'name', timeZone: 'time_zone', timeZoneChangedAt: 'time_zone_changed_at' };
    const sets = [];
    const vals = [id];
    for (const [k, col] of Object.entries(cols)) {
      if (k in patch) {
        vals.push(patch[k]);
        sets.push(`${col} = $${vals.length}`);
      }
    }
    if (!sets.length) return this.getUser(id);
    const { rows } = await this.pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, vals);
    return rowToUser(rows[0]) ?? null;
  }
  async lastDoneDays(userId) {
    const { rows } = await this.pool.query('SELECT quest_id, max(day) AS day FROM completions WHERE user_id = $1 GROUP BY quest_id', [userId]);
    return new Map(rows.map((r) => [r.quest_id, isoDay(r.day)]));
  }
  async completedOnDay(userId, day) {
    const { rows } = await this.pool.query('SELECT quest_id FROM completions WHERE user_id = $1 AND day = $2', [userId, day]);
    return rows.map((r) => r.quest_id);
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
      'SELECT quest_id, day, note, photo_id, created_at FROM completions WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2',
      [userId, limit],
    );
    return rows.map((r) => ({ questId: r.quest_id, day: isoDay(r.day), note: r.note, photoId: r.photo_id, createdAt: r.created_at.toISOString() }));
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
  async completeQuest(userId, questId, xp, day, { maxPerDay = Infinity, protection = false, note = null } = {}) {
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
        'INSERT INTO completions (user_id, quest_id, day, note) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [userId, questId, day, note],
      );
      if (ins.rowCount === 0) {
        await client.query('ROLLBACK');
        return { user, alreadyDone: true };
      }
      // The user row is locked FOR UPDATE, so parallel requests can't both pass this check.
      const { rows: [{ n }] } = await client.query(
        'SELECT count(*)::int AS n FROM completions WHERE user_id = $1 AND day = $2',
        [userId, day],
      );
      if (n > maxPerDay) {
        await client.query('ROLLBACK');
        return { user, limitReached: true };
      }
      const { streak, freezeDay } = nextStreak(user, day, protection);
      const { rows } = await client.query(
        `UPDATE users SET xp = xp + $2, streak = $3, streak_freeze_day = $4,
           last_completed_day = GREATEST(last_completed_day, $5::date)
         WHERE id = $1 RETURNING *`,
        [userId, xp, streak, freezeDay, day],
      );
      await client.query('COMMIT');
      return { user: rowToUser(rows[0]), alreadyDone: false };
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
