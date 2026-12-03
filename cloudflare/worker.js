// Cloudflare entry point (Workers Free plan).
//
// Static files in web/ are served by Workers Static Assets and never reach
// this code. Requests matching run_worker_first in wrangler.jsonc (the API
// and health checks) come here and are forwarded to the API server at
// API_ORIGIN, e.g. a Render web service running server/Dockerfile.
//
// Keeping the API behind the same origin as the site means no CORS, and the
// shared EDGE_SECRET lets the API refuse requests that skip this Worker.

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

    const headers = new Headers(request.headers);
    for (const h of HOP_BY_HOP) headers.delete(h);
    // Drop anything a client could use to pose as someone else, then set the
    // real client IP as Cloudflare saw it.
    for (const h of [...headers.keys()]) if (h.startsWith('x-forwarded-') || h === 'x-client-ip' || h === 'x-edge-secret') headers.delete(h);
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
};
