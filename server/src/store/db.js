// Persistence: PostgreSQL in production, in-memory for local dev and tests.
// Both expose the same async interface.

import { randomUUID } from 'node:crypto';
import pg from 'pg';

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
CREATE TABLE IF NOT EXISTS completions (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quest_id   text NOT NULL,
  day        date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, quest_id)
);
CREATE INDEX IF NOT EXISTS completions_user_recent ON completions (user_id, created_at DESC);
`;

function dayDiff(a, b) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

function nextStreak(user, day) {
  if (!user.lastCompletedDay) return 1;
  const d = dayDiff(user.lastCompletedDay, day);
  if (d === 0) return user.streak;
  if (d === 1) return user.streak + 1;
  return 1;
}

export class EmailTakenError extends Error {}

class MemoryDb {
  users = new Map();
  emails = new Map();
  completions = new Map(); // userId -> Map(questId -> {questId, day, createdAt})

  async init() {}
  async close() {}
  async ping() {
    return true;
  }

  async createUser({ name, email, preferences }) {
    if (email && this.emails.has(email)) throw new EmailTakenError();
    const user = {
      id: randomUUID(),
      name,
      email: email ?? null,
      preferences,
      plan: 'free',
      xp: 0,
      streak: 0,
      lastCompletedDay: null,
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
  async completedIds(userId) {
    return new Set(this.completions.get(userId)?.keys() ?? []);
  }
  async completedOnDay(userId, day) {
    return [...(this.completions.get(userId)?.values() ?? [])].filter((c) => c.day === day).map((c) => c.questId);
  }
  async listCompletions(userId, limit = 50) {
    return [...(this.completions.get(userId)?.values() ?? [])]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
  async completeQuest(userId, questId, xp, day, maxPerDay = Infinity) {
    const u = this.users.get(userId);
    if (!u) return null;
    let m = this.completions.get(userId);
    if (!m) this.completions.set(userId, (m = new Map()));
    if (m.has(questId)) return { user: structuredClone(u), alreadyDone: true };
    if ([...m.values()].filter((c) => c.day === day).length >= maxPerDay) return { user: structuredClone(u), limitReached: true };
    m.set(questId, { questId, day, createdAt: new Date().toISOString() });
    u.streak = nextStreak(u, day);
    u.lastCompletedDay = day;
    u.xp += xp;
    return { user: structuredClone(u), alreadyDone: false };
  }
}

const rowToUser = (r) =>
  r && {
    id: r.id,
    name: r.name,
    email: r.email,
    preferences: r.preferences,
    plan: r.plan,
    xp: r.xp,
    streak: r.streak,
    lastCompletedDay: r.last_completed_day ? r.last_completed_day.toISOString().slice(0, 10) : null,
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
    await this.pool.query(SCHEMA);
  }
  async close() {
    await this.pool.end();
  }
  async ping() {
    await this.pool.query('SELECT 1');
    return true;
  }
  async createUser({ name, email, preferences }) {
    try {
      const { rows } = await this.pool.query(
        'INSERT INTO users (id, name, email, preferences) VALUES ($1,$2,$3,$4) RETURNING *',
        [randomUUID(), name, email ?? null, preferences],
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
    const cols = { preferences: 'preferences', plan: 'plan', name: 'name' };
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
  async completedIds(userId) {
    const { rows } = await this.pool.query('SELECT quest_id FROM completions WHERE user_id = $1', [userId]);
    return new Set(rows.map((r) => r.quest_id));
  }
  async completedOnDay(userId, day) {
    const { rows } = await this.pool.query('SELECT quest_id FROM completions WHERE user_id = $1 AND day = $2', [userId, day]);
    return rows.map((r) => r.quest_id);
  }
  async listCompletions(userId, limit = 50) {
    const { rows } = await this.pool.query(
      'SELECT quest_id, day, created_at FROM completions WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2',
      [userId, limit],
    );
    return rows.map((r) => ({ questId: r.quest_id, day: r.day.toISOString().slice(0, 10), createdAt: r.created_at.toISOString() }));
  }
  async completeQuest(userId, questId, xp, day, maxPerDay = Infinity) {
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
        'INSERT INTO completions (user_id, quest_id, day) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [userId, questId, day],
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
      const { rows } = await client.query(
        'UPDATE users SET xp = xp + $2, streak = $3, last_completed_day = $4 WHERE id = $1 RETURNING *',
        [userId, xp, nextStreak(user, day), day],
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
