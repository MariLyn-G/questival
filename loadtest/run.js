// Load test: seeds subscribers, then replays a realistic traffic mix.
//
//   node loadtest/run.js [--url http://localhost:3000] [--duration 30]
//                        [--connections 100] [--rate 0] [--users 500]
//
// --rate caps requests/sec (0 = as fast as possible). Exits non-zero if the
// run is under 1000 req/s, has errors, or p99 latency is over 200 ms.
// Run the server with RATE_LIMIT_MAX=0 (all traffic comes from one IP).

import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';

const require = createRequire(new URL('../server/package.json', import.meta.url));
const autocannon = require('autocannon');

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    duration: { type: 'string', default: '30' },
    connections: { type: 'string', default: '100' },
    rate: { type: 'string', default: '0' },
    users: { type: 'string', default: '500' },
    'min-rps': { type: 'string', default: '1000' },
  },
});

const base = args.url.replace(/\/$/, '');
const CATS = ['adventure', 'creative', 'food', 'kindness', 'learning', 'outdoors', 'social', 'urban', 'wellness'];
const TRAITS = ['introvert', 'extrovert', 'curious', 'creative', 'active', 'calm', 'adventurous', 'caring', 'foodie', 'nature'];
const pick = (arr, n) => [...arr].sort(() => Math.random() - 0.5).slice(0, n);
const rnd = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));
const randomPrefs = () => ({
  interests: pick(CATS, rnd(1, 3)),
  traits: pick(TRAITS, rnd(1, 2)),
  energy: rnd(1, 3),
  budget: rnd(0, 2),
  minutes: [30, 60, 120, 240][rnd(0, 3)],
  boldness: rnd(1, 3),
});

console.log(`Seeding ${args.users} subscribers at ${base} ...`);
const ids = [];
const plans = ['free', 'explorer'];
for (let i = 0; i < Number(args.users); i += 50) {
  const batch = await Promise.all(Array.from({ length: Math.min(50, Number(args.users) - i) }, (_, j) =>
    fetch(`${base}/api/subscriptions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: `Load ${i + j}`, plan: plans[(i + j) % plans.length], preferences: randomPrefs() }),
    }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`seed failed: ${r.status}`))))));
  ids.push(...batch.map((u) => u.id));
}
const previewBodies = Array.from({ length: 200 }, () => JSON.stringify({ preferences: randomPrefs(), count: 3 }));

// Traffic mix, roughly what a daily-habit app sees:
//   60% open today's quests, 15% profile, 15% anonymous preview,
//    5% plans; plus ~5% completions (write path) derived from "today" responses.
function nextRequest() {
  const id = ids[Math.floor(Math.random() * ids.length)];
  const r = Math.random();
  if (r < 0.60) return { method: 'GET', path: `/api/users/${id}/quests/today` };
  if (r < 0.75) return { method: 'GET', path: `/api/users/${id}` };
  if (r < 0.90) return { method: 'POST', path: '/api/recommendations', headers: { 'content-type': 'application/json' }, body: previewBodies[Math.floor(Math.random() * previewBodies.length)] };
  if (r < 0.95) return { method: 'GET', path: '/api/plans' };
  return { method: 'GET', path: `/api/users/${id}/quests/today` };
}

const completeQueue = [];
console.log(`Running ${args.duration}s with ${args.connections} connections${Number(args.rate) ? ` at ${args.rate} req/s` : ''} ...`);
const result = await autocannon({
  url: base,
  connections: Number(args.connections),
  duration: Number(args.duration),
  ...(Number(args.rate) ? { overallRate: Number(args.rate) } : {}),
  requests: [{
    setupRequest: (req, context) => {
      // Turn a queued "today" response into a completion call.
      const queued = completeQueue.shift();
      context.path = null;
      if (queued) return { ...req, method: 'POST', path: `/api/users/${queued.id}/quests/${queued.questId}/complete`, body: undefined, headers: {} };
      const n = nextRequest();
      context.path = n.path;
      return { ...req, body: undefined, headers: {}, ...n };
    },
    onResponse: (status, body, context) => {
      const m = /users\/([0-9a-f-]{36})\/quests\/today/.exec(context.path ?? '');
      if (status === 200 && m && Math.random() < 0.08 && completeQueue.length < 1000) {
        try {
          const open = JSON.parse(body).quests?.find((q) => !q.completed);
          if (open) completeQueue.push({ id: m[1], questId: open.id });
        } catch { /* ignore */ }
      }
    },
  }],
});

const rps = result.requests.average;
const p99 = result.latency.p99;
const errors = result.errors + result.timeouts + result.non2xx;
console.log(autocannon.printResult(result, { renderStatusCodes: true }));
console.log(JSON.stringify({ avgRps: rps, p50ms: result.latency.p50, p99ms: p99, errors, non2xx: result.non2xx, total: result.requests.total }, null, 2));

const minRps = Number(args['min-rps']);
const targetRate = Number(args.rate);
const ok = (targetRate ? rps >= targetRate * 0.95 : rps >= minRps) && errors === 0 && p99 <= 200;
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
