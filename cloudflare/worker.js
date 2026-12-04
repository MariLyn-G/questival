// Cloudflare entry point (Workers Free plan).
//
// Static files in web/ are served by Workers Static Assets and never reach
// this code. Requests matching run_worker_first in wrangler.jsonc (the API
// and health checks) come here and are forwarded to the API server at
// API_ORIGIN, e.g. a Render web service running server/Dockerfile.
//
// Keeping the API behind the same origin as the site means no CORS, and the
// shared EDGE_SECRET lets the API refuse requests that skip this Worker.
//
// A cron trigger (wrangler.jsonc) runs `scheduled` every hour: it wakes the
// API if it is asleep and asks it to send the daily quest reminders.

const HOP_BY_HOP = ['host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection', 'te', 'trailer'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!(url.pathname.startsWith('/api/') || url.pathname === '/healthz' || url.pathname === '/readyz')) {
      return env.ASSETS.fetch(request);
    }
    if (!env.API_ORIGIN || !env.EDGE_SECRET) {
      return Response.json({ error: 'API is not configured' }, { status: 503 });
    }
    // Only the cron trigger below may call this.
    if (url.pathname.startsWith('/api/cron/')) return Response.json({ error: 'Not found' }, { status: 404 });

    const headers = new Headers(request.headers);
    for (const h of HOP_BY_HOP) headers.delete(h);
    // Drop anything a client could use to pose as someone else, then set the
    // real client IP as Cloudflare saw it.
    for (const h of [...headers.keys()]) if (h.startsWith('x-forwarded-') || ['x-client-ip', 'x-edge-secret', 'x-cron-secret'].includes(h)) headers.delete(h);
    headers.set('x-client-ip', request.headers.get('cf-connecting-ip') ?? '');
    headers.set('x-edge-secret', env.EDGE_SECRET);

    const target = new URL(url.pathname + url.search, env.API_ORIGIN);
    const hasBody = !['GET', 'HEAD'].includes(request.method);
    try {
      return await fetch(target, {
        method: request.method,
        headers,
        body: hasBody ? request.body : undefined,
        redirect: 'manual',
      });
    } catch (e) {
      console.error('API unreachable', e);
      // A free API host that is waking up can take up to a minute.
      return Response.json({ error: 'The server is starting up. Try again in a moment.' }, { status: 503, headers: { 'retry-after': '20' } });
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runReminders(env));
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A free API host that went to sleep takes up to a minute to start, so wake
// it first and retry a few times.
export async function runReminders(env, { attempts = 4, wait = 20_000 } = {}) {
  if (!env.API_ORIGIN || !env.EDGE_SECRET || !env.CRON_SECRET) {
    console.warn('reminders: API_ORIGIN, EDGE_SECRET or CRON_SECRET is not set');
    return null;
  }
  const headers = { 'x-edge-secret': env.EDGE_SECRET, 'x-cron-secret': env.CRON_SECRET, 'x-client-ip': '127.0.0.1' };
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(new URL('/api/cron/nudge', env.API_ORIGIN), { method: 'POST', headers });
      if (res.ok) {
        const stats = await res.json();
        console.log('reminders', JSON.stringify(stats));
        return stats;
      }
      console.warn(`reminders: attempt ${i} got ${res.status}`);
      if (res.status < 500) return null;
    } catch (e) {
      console.warn(`reminders: attempt ${i} failed`, String(e));
    }
    if (i < attempts) await sleep(wait);
  }
  return null;
}
