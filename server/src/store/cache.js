// Cache abstraction: Redis in production (shared by every replica),
// an in-process TTL map for local development and tests.

import Redis from 'ioredis';

class MemoryCache {
  constructor(maxEntries = 50_000) {
    this.map = new Map();
    this.max = maxEntries;
  }
  #alive(key) {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.exp && e.exp < Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    return e;
  }
  #put(key, value, ttlSec) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    this.map.set(key, { value, exp: ttlSec ? Date.now() + ttlSec * 1000 : 0 });
  }
  async get(key) {
    return this.#alive(key)?.value ?? null;
  }
  async set(key, value, ttlSec) {
    this.#put(key, value, ttlSec);
  }
  async del(...keys) {
    for (const k of keys) this.map.delete(k);
  }
  async incr(key, ttlSec) {
    const e = this.#alive(key);
    const next = (e?.value ?? 0) + 1;
    if (e) e.value = next;
    else this.#put(key, next, ttlSec);
    return next;
  }
  async ping() {
    return true;
  }
  async close() {}
}

class RedisCache {
  constructor(url) {
    this.redis = new Redis(url, { maxRetriesPerRequest: 2, enableAutoPipelining: true });
  }
  async get(key) {
    const v = await this.redis.get(key);
    return v == null ? null : JSON.parse(v);
  }
  async set(key, value, ttlSec) {
    const v = JSON.stringify(value);
    if (ttlSec) await this.redis.set(key, v, 'EX', ttlSec);
    else await this.redis.set(key, v);
  }
  async del(...keys) {
    if (keys.length) await this.redis.del(...keys);
  }
  async incr(key, ttlSec) {
    const [[, n]] = await this.redis.multi().incr(key).expire(key, ttlSec, 'NX').exec();
    return n;
  }
  async ping() {
    return (await this.redis.ping()) === 'PONG';
  }
  async close() {
    await this.redis.quit();
  }
}

export function createCache(url = process.env.REDIS_URL) {
  return url ? new RedisCache(url) : new MemoryCache();
}
