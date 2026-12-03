// Cloudflare entry point.
//
// Static files in web/ are served by Workers Static Assets and never reach
// this code. Requests matching run_worker_first in wrangler.jsonc (the API
// and health checks) come here and are forwarded to the server container.
import { Container, getContainer } from '@cloudflare/containers';

// Settings passed from Worker secrets/vars to the container's environment.
const PASS_THROUGH = [
  'DATABASE_URL',
  'PG_POOL_MAX',
  'PHOTO_S3_ENDPOINT',
  'PHOTO_S3_BUCKET',
  'PHOTO_S3_ACCESS_KEY_ID',
  'PHOTO_S3_SECRET_ACCESS_KEY',
];

export class QuestivalApi extends Container {
  defaultPort = 3000;
  // The container stops after this long without requests. Its disk is wiped
  // when it stops, which is why data lives in Postgres and photos in R2.
  sleepAfter = '15m';

  constructor(ctx, env) {
    super(ctx, env);
    const vars = Object.fromEntries(PASS_THROUGH.filter((k) => env[k]).map((k) => [k, String(env[k])]));
    this.envVars = {
      ...vars,
      // The Worker is the only hop in front of the server and sets the
      // client address itself (below), so the server trusts exactly one hop.
      TRUST_PROXY: '1',
      SERVE_STATIC: 'false',
      WEB_CONCURRENCY: '1',
    };
  }

  onError(error) {
    console.error('questival container error', error);
    throw error;
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (!(pathname.startsWith('/api/') || pathname === '/healthz' || pathname === '/readyz')) {
      return env.ASSETS.fetch(request);
    }
    // Replace, never append: a client could send its own X-Forwarded-For.
    const headers = new Headers(request.headers);
    headers.set('x-forwarded-for', request.headers.get('cf-connecting-ip') ?? '0.0.0.0');
    headers.set('x-forwarded-proto', 'https');
    // One container for now: rate limits and the cache live in its memory.
    return getContainer(env.API).fetch(new Request(request, { headers }));
  },
};
