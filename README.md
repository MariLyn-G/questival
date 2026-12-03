# 🧭 Questival

A subscription that sends you **side quests**: small real-life adventures picked to fit your interests, personality, energy, budget and free time.

- Take the quiz to get a free preview of quests picked for you, no account needed.
- Subscribe (Wanderer / Explorer / Legend) to get 1, 3 or 5 personalised quests every day.
- Complete quests to earn XP, build streaks and level up. Paid plans can reroll quests they don't like.

## Architecture

```
            ┌──────────────┐
 browser ──▶│  nginx edge  │  static front end, gzip, per-IP rate limit,
            └──────┬───────┘  keep-alive load balancing across replicas
                   │ /api
     ┌─────────────┼─────────────┐
     ▼             ▼             ▼
 ┌────────┐   ┌────────┐    ┌────────┐   Stateless Fastify API.
 │ api #1 │   │ api #2 │ …  │ api #N │   Node cluster: 1 worker per core.
 └───┬────┘   └───┬────┘    └───┬────┘   Scale with --scale api=N / HPA.
     │            │             │
     ├────────────┴──────┬──────┘
     ▼                   ▼
 ┌────────┐         ┌──────────┐
 │ Redis  │         │ Postgres │
 └────────┘         └──────────┘
 user + daily-quest   users, completions
 cache, rate limits   (source of truth)
```

Why it scales:

| Concern | Approach |
| --- | --- |
| Recommendation cost | The quest catalogue sits in memory, and scoring is pure arithmetic (microseconds). No ML service or DB call on the hot path. |
| Hot reads | "Today's quests" and user profiles are read-through cached in Redis. A typical request is one Redis `GET`. |
| Stable results with no coordination | Daily picks use a seeded PRNG (`userId:day:reroll`), so every replica computes the same answer. |
| Horizontal scale | API processes keep no state, so add replicas behind nginx. `cluster.js` uses every core in each container. |
| DB connections | Small pool per worker (`PG_POOL_MAX`). Put PgBouncer in front once replicas × workers × pool gets near `max_connections`. |
| Abuse | nginx limits per-IP rate at the edge. Fastify adds a Redis-backed per-IP limit that all replicas share. |
| Input safety | Fastify JSON-schema validation on every route. Bodies capped at 16 KB. Helmet security headers and a strict CSP. |
| Overhead | Request logging is off by default (`LOG_LEVEL=warn`). Responses use compiled serialisers. |

### Measured throughput

Load-tested with [`loadtest/run.js`](loadtest/run.js) on an 8-core laptop, using **one** Node worker and in-memory storage. The traffic mix is 60% today's quests, 15% profile, 15% anonymous preview, 5% plans and about 5% completions (writes):

| Run | Throughput | p50 | p99 | Errors |
| --- | --- | --- | --- | --- |
| Max throughput, 100 connections, 20 s | **21,473 req/s** | 4 ms | 8 ms | 0 |
| Fixed rate, 1,000 req/s, 15 s | 1,000 req/s | 2 ms | 6 ms | 0 |

With Redis and Postgres each request adds a network hop, but the main cost (Redis `GET`) is still a sub-millisecond operation. Re-run the test against the Docker stack to confirm in your environment (see below).

## Run it

### Local (no dependencies)

```bash
cd server
npm install
npm run dev         # http://localhost:3000  (in-memory storage, one worker)
npm test
```

CI (`.github/workflows/test.yml`) runs the suite twice: in memory, and against Postgres and Redis. To do the second locally, set `DATABASE_URL` and `REDIS_URL` before `npm test`.

### Production-like stack

```bash
docker compose up --build --scale api=3      # http://localhost:8080
```

### Cloudflare

`cloudflare/` runs the same server image on [Cloudflare Containers](https://developers.cloudflare.com/containers/). A Worker serves `web/` as static files (security headers from `web/_headers`) and forwards `/api/*`, `/healthz` and `/readyz` to one container.

```
browser ──> Worker ──static──> web/
              └──/api/*──> container (server/Dockerfile) ──> Postgres (Neon or Supabase)
                                                         └──> R2 (photos)
```

The container's disk is wiped every time it stops, and it stops after 15 minutes without requests. So nothing may live on it:

- Data goes to an external Postgres. The daily quest list and reroll count are stored there too (`daily_lists`), not only in the cache, so a restart doesn't reset rerolls.
- Photos go to R2 through its S3 API.
- No Redis: the cache and rate limits are in the container's memory. That's why `max_instances` is 1. Running more containers needs Redis (for example Upstash) or rate limiting moved to the Worker.
- The first request after a sleep waits for the container to start, a few seconds.

One-time setup:

1. Workers Paid plan ($5/month), which Containers need.
2. A Postgres database. Neon works as is. On Supabase use the session pooler connection string (port 5432), not the transaction pooler: startup migrations take an advisory lock. Add `?sslmode=require`.
3. An R2 bucket (for example `questival-photos`) and an R2 API token with Object Read & Write on that bucket only. The endpoint is `https://<account-id>.r2.cloudflarestorage.com`.
4. A Cloudflare API token with the "Edit Cloudflare Workers" template plus Containers edit permission.
5. GitHub repository secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `DATABASE_URL`, `PHOTO_S3_ENDPOINT`, `PHOTO_S3_BUCKET`, `PHOTO_S3_ACCESS_KEY_ID`, `PHOTO_S3_SECRET_ACCESS_KEY`.

Then run **Actions → Deploy to Cloudflare**. It runs the tests, builds the image with Docker and deploys; the site is at `https://questival.<your-subdomain>.workers.dev`. The secrets go up as Worker secrets with each deploy.

To deploy from your own machine instead (needs Docker running):

```bash
cd cloudflare && npm install && npx wrangler login && npx wrangler deploy
```

and set the same five runtime values once with `npx wrangler secret put DATABASE_URL` and so on.

### Load test

The edge allows only 50 req/s per IP. To test raw capacity, point the test straight at an API process with the app's rate limit off:

```bash
RATE_LIMIT_MAX=0 PORT=3100 node server/src/cluster.js
node loadtest/run.js --url http://localhost:3100 --duration 30           # max throughput
node loadtest/run.js --url http://localhost:3100 --rate 1000 --duration 60  # sustained 1k req/s
```

The script fails (exit 1) on fewer than 1,000 req/s, any errors, or p99 over 200 ms.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/meta` | Interest categories and personality traits |
| GET | `/api/plans` | Subscription plans |
| GET | `/api/quests` | Full quest catalogue |
| POST | `/api/recommendations` | Anonymous preview `{ preferences, count }` |
| POST | `/api/subscriptions` | Subscribe `{ name, email?, plan?, preferences, timeZone? }` (IANA name, default UTC) |
| GET | `/api/users/:id` | Profile, XP, streak |
| PUT | `/api/users/:id/preferences` | Update preferences (re-picks today's quests) |
| PUT | `/api/users/:id/plan` | Change plan |
| PUT | `/api/users/:id/timezone` | Change time zone `{ timeZone }`, once every 7 days |
| GET | `/api/users/:id/quests/today` | Today's personalised quests |
| POST | `/api/users/:id/quests/reroll` | Reroll unfinished quests (paid plans) |
| POST | `/api/users/:id/quests/:questId/complete` | Complete a quest, earn XP. Optional body `{ note }` (max 500 chars) |
| POST | `/api/users/:id/quests/:questId/photo` | Add a photo to a quest completed today (multipart, field `photo`, max 8 MB). Replaces an earlier one |
| GET | `/api/users/:id/photos/:photoId` | The photo as WebP. `?size=thumb` for 400 px |
| GET | `/api/users/:id/history` | Completed quests |
| GET | `/healthz`, `/readyz` | Liveness and readiness (checks DB and Redis) |

**Preferences**: `interests[]` (adventure, creative, food, kindness, learning, outdoors, social, urban, wellness), `traits[]` (introvert, extrovert, curious, creative, active, calm, adventurous, caring, foodie, nature), `energy` 1–3, `boldness` 1–3, `budget` 0–2, `minutes`, `social` (solo / group / either), `setting` (indoor / outdoor / either).

## How recommendations work

[`server/src/engine/recommend.js`](server/src/engine/recommend.js):

1. **Hard filters**: over budget, too long, a group quest for a solo user, or the wrong setting means the quest is never shown.
2. **Scoring**: interest match (+3). Trait boosts on categories and tags (for example, `foodie` boosts food and cooking). Distance from the preferred energy level, where overshooting costs more than undershooting. Boldness rewards a match or one notch of stretch. Small bonuses for social and setting fit, and for making good use of the available time.
3. **Variety**: a small seeded random jitter, so picks change day to day but stay the same within a day.
4. **Diversity**: at most one quest per category until the list is full.
5. **Templates**: 24 of the 99 base quests are templates with a variable, for example "Cook a dish from {country}" with 15 countries. Together they make 267 quests (`server/src/data/quests.js`). Variants count as different quests, but a list holds at most one variant of a template, the same template doesn't come back within 3 days, and a reroll skips the siblings of what it replaces.
6. **Repeats**: quests the user has never done come first. Once those run out, quests done 60+ days ago come back, then 21+, then 7+. A quest never repeats within 7 days.

## Capacity and plan warnings

`dailyCapacity(prefs)` in the engine estimates how many quests a day a profile can sustain once new quests run out: a single quest can come back every 7 days, a template every 3. In a 60-day simulation it was within 0.1 a day of what a Legend user actually got. The sign-up and plan dialogs warn when a plan promises more quests a day than this. `test/catalogue.test.js` fails if any combination of quiz answers can't sustain 1 a day, or if a 15-minute profile fits fewer than 20 base quests.

## Photos

A photo can be added when a quest is completed, or later the same day. `server/src/store/photos.js`:

- Every upload is decoded and re-encoded as WebP (1600 px and a 400 px thumbnail). Files that don't decode as JPEG, PNG, WebP or AVIF are refused, SVG included.
- Re-encoding drops all metadata. Phone photos carry the GPS position they were taken at, often the user's home.
- The EXIF orientation is applied first, so portrait photos stay upright.
- Limits: 8 MB per upload, 40 megapixels after decoding (against decompression bombs), 30 uploads an hour per IP.
- Photos are stored as `PHOTO_DIR/<userId>/<photoId>-full.webp`. Ids are UUIDs and are checked again before any path is built.
- Storage is local disk by default (`PHOTO_DIR`, default `server/data/photos`; a Docker volume in compose). Set `PHOTO_S3_BUCKET`, `PHOTO_S3_ENDPOINT`, `PHOTO_S3_ACCESS_KEY_ID` and `PHOTO_S3_SECRET_ACCESS_KEY` to use S3-compatible storage (Cloudflare R2, AWS S3, MinIO) instead. Needed for more than one host, or any host whose disk is wiped on restart.
- iPhones: the file picker doesn't ask for HEIC, so iOS Safari converts photos to JPEG before upload. The prebuilt sharp can't decode HEIC itself.
- Access works like the rest of the API: knowing the user id is enough. That's the same gap as everywhere else until real sign-in exists.

## Days, limits and streaks

- A user's day is their local calendar date (`users.time_zone`), so quests drop and streaks roll over at their midnight. The time zone can change once every 7 days, otherwise switching between UTC+14 and UTC-12 would give two days of quests at once.
- The plan's daily quest limit is enforced when a quest is completed, in the same transaction that locks the user row.
- Explorer and Legend have streak protection: one missed day per 7 days doesn't break the streak. The API returns the current streak, which is 0 once a day is missed without cover.

Each card explains why it was picked, for example "You're into food" or "Fits your curious side".

## Roadmap / known gaps

- **Auth**: the user ID (UUID v4) works as a bearer token for this MVP. Add real sign-in (magic link or OAuth) and session tokens before launch.
- **Payments**: changing plan is free in demo mode. Wire up Stripe Checkout and a webhook in `service.changePlan`.
- **Delivery**: a daily email or push job (queue + worker) that sends each subscriber's quests in the morning.
- **Catalogue**: move quests to Postgres with an admin UI, and add seasonal or location-aware quests.
- **Learning**: feed completions and skips back into per-user tag weights.
