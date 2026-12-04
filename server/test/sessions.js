// Test helper: wraps app.inject with a cookie jar per user, so existing tests
// can keep addressing users by id while every /users/:id call is signed in.
const USER_IN_URL = /\/users\/([0-9a-f-]{36})(?:\/|$|\?)/;

// One jar for the whole run: user ids are unique, and a session stored in a
// shared database works across app instances.
const JAR = new Map(); // userId -> "qv_session=..."

export function sessionInject(app, jar = JAR) {
  const inject = async (opts) => {
    const o = typeof opts === 'string' ? { url: opts } : { ...opts };
    const id = o.as ?? o.url.match(USER_IN_URL)?.[1];
    delete o.as;
    if (id && jar.has(id) && !o.headers?.cookie) o.headers = { ...o.headers, cookie: jar.get(id) };
    const res = await app.inject(o);
    const set = res.headers['set-cookie'];
    if (set) {
      const value = String(Array.isArray(set) ? set[0] : set).split(';')[0];
      let body = null;
      try { body = res.json(); } catch { /* not JSON */ }
      if (body?.id && !value.endsWith('=')) jar.set(body.id, value);
    }
    return res;
  };
  inject.cookieFor = (id) => jar.get(id);
  return inject;
}
