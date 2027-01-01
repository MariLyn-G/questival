# 🧭 Questival

A subscription that sends you **side quests**: small real-life adventures picked to fit your interests, personality, energy, budget and free time.

- Take the quiz to get a free preview of quests picked for you, no account needed.
- Two plans: Wanderer (free, 1 personalised quest a day) and Explorer ($4.99 a month or $35 a year, 3 a day, crews).
- Complete quests to earn XP, build streaks and level up. Paid plans can reroll quests they don't like.
- Browse quests and hobby ideas by cost, free or paid. Every plan sees all of them.
- Sign in with a one-time email link. Rate quests 👍/👎, set a weekly goal to bank streak freezes, get a daily reminder by email or push, invite friends to group quests, keep a crew going with a shared streak and photo album (Explorer), and share a quest card.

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

Without `RESEND_API_KEY`, sign-in and reminder emails are printed to the server console in development, so you can open the sign-in link from there.

CI (`.github/workflows/test.yml`) runs the suite twice: in memory, and against Postgres and Redis. To do the second locally, set `DATABASE_URL` and `REDIS_URL` before `npm test`. Test files run one at a time, because each app start runs the schema migration, and its table locks can deadlock with another file's queries on a shared database.

### Production-like stack

```bash
docker compose up --build --scale api=3      # http://localhost:8080
```

### Free hosting: Cloudflare Workers + Render

The site runs on the Cloudflare Workers Free plan and the API on a Render free web service. Data is in Supabase (Postgres) and photos in Cloudflare R2.

```
browser ──> Cloudflare Worker ──static──> web/   (headers from web/_headers)
                  └──/api/*──> Render: server/Dockerfile ──> Supabase Postgres
                                                          └──> R2 (photos)
```

- The Worker (`cloudflare/worker.js`) forwards `/api/*`, `/healthz` and `/readyz` to `API_ORIGIN`, so the site and API share one origin and need no CORS.
- The API's Render address is public. With `EDGE_SECRET` set, the API refuses every request (except `/healthz`) that lacks the secret header the Worker adds. The Worker also passes the client IP in `x-client-ip`, which the rate limiter uses. Render's own proxies make `X-Forwarded-For` unreliable for this.
- Render's free instance sleeps after 15 minutes without traffic and takes about a minute to wake. Its disk is wiped on every restart, which is why the daily quest list and reroll count are stored in Postgres (`daily_lists`) and photos in R2.
- No Redis: the cache and rate limits live in the API's memory. Fine for one instance.

One-time setup:

1. **Secrets:** run `openssl rand -hex 32` twice and keep the outputs for `EDGE_SECRET` and `CRON_SECRET` (steps 3 and 4).
2. **Database:** Supabase project → Connect → Session pooler URI (port 5432, not the transaction pooler: startup migrations take an advisory lock). Add `?sslmode=require&uselibpqcompat=true`.
3. **API:** Render → New → Blueprint → this repo. `render.yaml` defines the service; fill in `EDGE_SECRET`, `CRON_SECRET`, `APP_URL` (the site's address, used in sign-in and invite links), `DATABASE_URL`, `PHOTO_S3_ENDPOINT` (`https://<account-id>.r2.cloudflarestorage.com`), `PHOTO_S3_ACCESS_KEY_ID` and `PHOTO_S3_SECRET_ACCESS_KEY` (an R2 API token with Object Read & Write on the `questival-photos` bucket only). Note the service URL, e.g. `https://questival-api.onrender.com`.
   For payments see [Payments](#payments); leave the `PADDLE_*` values empty for demo mode.
   For email (sign-in links and reminders) add `RESEND_API_KEY` and `MAIL_FROM` (a sender on a domain verified in Resend; the free plan sends 100 a day). For push reminders run `npx web-push generate-vapid-keys` and set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (`mailto:you@…`). Both are optional: without them the matching options are hidden or noted in Settings.
4. **Site:** GitHub repository secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `API_ORIGIN` (the Render URL), `EDGE_SECRET` and `CRON_SECRET`, then run **Actions → Deploy to Cloudflare**. Or from your machine: `cd cloudflare && npm install && npx wrangler secret put API_ORIGIN && npx wrangler secret put EDGE_SECRET && npx wrangler deploy`.

The Worker has an hourly cron trigger (`wrangler.jsonc`). It wakes the API and calls `POST /api/cron/nudge` with `CRON_SECRET`, which sends each opted-in user one reminder a day, in the first hours after the time they picked. The Worker refuses `/api/cron/*` from browsers. The response counts deliveries: `{ checked, sent, failed }`.

Deploys are automatic, so merging to `main` is the release:

1. The tests run on `main`. If they fail, nothing is deployed.
2. Render deploys the API (`autoDeployTrigger: checksPass` in `render.yaml`). Database changes run when it starts.
3. When Render reports the API live, **Deploy to Cloudflare** deploys the site from the same commit. If the API deploy fails, the site stays as it was.

For a short time the old site talks to the new API, so an API change must still work with the previous site. To deploy by hand: Render dashboard → questival-api → Manual Deploy (the site follows), or **Actions → Deploy to Cloudflare** for the site alone. To pause automatic deploys, set Auto-Deploy to Off in the Render service settings, and `autoDeployTrigger: off` in `render.yaml` so a later sync doesn't turn it back on.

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
| GET | `/api/hobbies` | Hobby ideas, free and paid (`budget` is the cost to start) |
| POST | `/api/recommendations` | Anonymous preview `{ preferences, count }` |
| POST | `/api/subscriptions` | Subscribe `{ name, email?, plan?, preferences, timeZone?, invite? }` (IANA name, default UTC; `invite` is the group code that brought them). Starts a session. With payments on the account always starts free |
| POST | `/api/auth/link` | Email a one-time sign-in link `{ email }`. Same answer whether or not the email exists |
| POST | `/api/auth/verify` | Exchange the link's token for a session `{ token }` |
| GET | `/api/auth/me` | The signed-in user, or 204 |
| POST | `/api/auth/logout` | End the session |
| GET | `/api/users/:id` | Profile, XP, streak, freezes, this week's progress |
| DELETE | `/api/users/:id` | Delete the account, its data and photos. No undo |
| POST | `/api/users/:id/email` | Add or change the email `{ email }`: sends a confirmation link. Same answer whether or not the address has an account |
| POST | `/api/auth/email` | Confirm the new email with the link's token `{ token }` |
| PUT | `/api/users/:id/settings` | `{ weeklyGoal?, nudge?: { email, push, hour }, location?: { lat, lon } \| null }` |
| PUT | `/api/users/:id/quests/:questId/feedback` | `{ vote: 1 \| -1 \| 0, reasons? }` |
| POST | `/api/users/:id/quests/:questId/group` | Start a group quest (any plan), returns the invite link |
| GET | `/api/users/:id/groups` | Group quests you're in |
| GET | `/api/groups/:code` | Invite preview; members see who's in |
| POST | `/api/groups/:code/join`, `/api/groups/:code/complete` | Join, complete (`{ note? }`). Completing works for crew quests too |
| GET, POST | `/api/users/:id/crews` | Your crews with their open quests; start one `{ name }` (Explorer) |
| GET, POST | `/api/crews/join/:code` | Invite preview (name and size only); join |
| GET | `/api/crews/:crewId` | The crew with its history and album (latest 100 quests) |
| POST | `/api/crews/:crewId/quests/:questId` | Make a quest from today's list the crew's quest, one a day |
| PUT, DELETE | `/api/crews/:crewId/album/:code` | Share your photo of that crew quest, or take it back |
| GET | `/api/crews/:crewId/photos/:photoId` | A shared photo, members only. `?size=thumb` |
| POST | `/api/crews/:crewId/link` | New invite link, the old one stops working (manager) |
| DELETE | `/api/crews/:crewId/members/me`, `.../members/:memberId` | Leave; remove a member (manager) |
| POST, DELETE | `/api/users/:id/push` | Save or remove a web push subscription |
| GET | `/api/unsubscribe?token=` | Page that asks before turning off reminder emails. Changes nothing |
| POST | `/api/unsubscribe?token=` | Turn off reminder emails. No session needed, the token is signed |
| GET | `/api/stats/retention` | Weekly retention. Only for `OWNER_EMAIL`, signed in by emailed link |
| POST | `/api/cron/nudge` | Send due reminders. Needs `x-cron-secret` |
| PUT | `/api/users/:id/preferences` | Update preferences (re-picks today's quests) |
| PUT | `/api/users/:id/plan` | Change plan. With payments on, only back to free, and only without a subscription |
| POST | `/api/users/:id/billing/checkout` | `{ interval: "month" \| "year" }` → `{ url }` of the payment page, to buy Explorer or pay an overdue renewal |
| POST | `/api/users/:id/billing/switch/preview` | `{ interval }` → `{ action: "charge" \| "credit", amount, currency }`, what switching costs now |
| POST | `/api/users/:id/billing/switch` | `{ interval }` → profile, after switching between monthly and yearly |
| POST | `/api/users/:id/billing/card` | → `{ url }` of the payment page, to change the card |
| POST | `/api/users/:id/billing/cancel`, `/keep` | → profile, after cancelling at the end of the period, or taking that back |
| GET | `/api/users/:id/billing` | Profile read straight from the database, polled after a payment |
| POST | `/api/billing/webhook` | Paddle events. Needs a valid `Paddle-Signature` |
| PUT | `/api/users/:id/timezone` | Change time zone `{ timeZone }`, once every 7 days |
| GET | `/api/users/:id/quests/today` | Today's personalised quests |
| POST | `/api/users/:id/quests/reroll` | Reroll unfinished quests (paid plans) |
| POST | `/api/users/:id/quests/:questId/complete` | Complete a quest, earn XP. Optional body `{ note }` (max 500 chars) |
| POST | `/api/users/:id/quests/:questId/photo` | Add a photo to a quest completed today (multipart, field `photo`, max 8 MB). Replaces an earlier one |
| GET | `/api/users/:id/photos/:photoId` | The photo as WebP. `?size=thumb` for 400 px |
| GET | `/api/users/:id/history` | Completed quests |
| GET | `/healthz`, `/readyz` | Liveness and readiness (checks DB and Redis) |

Every `/api/users/:id/...` route needs the session of that user: 401 without one, 403 for someone else's id.

**Preferences**: `interests[]` (adventure, creative, food, kindness, learning, outdoors, social, urban, wellness), `traits[]` (introvert, extrovert, curious, creative, active, calm, adventurous, caring, foodie, nature), `energy` 1–3, `boldness` 1–3, `budget` 0–2, `minutes`, `social` (solo / group / either), `setting` (indoor / outdoor / either).

## How recommendations work

[`server/src/engine/recommend.js`](server/src/engine/recommend.js):

1. **Hard filters**: over budget, too long, a group quest for a solo user, or the wrong setting means the quest is never shown.
2. **Scoring**: interest match (+3). Trait boosts on categories and tags (for example, `foodie` boosts food and cooking). Distance from the preferred energy level, where overshooting costs more than undershooting. Boldness rewards a match or one notch of stretch. Small bonuses for social and setting fit, and for making good use of the available time.
3. **Variety**: a small seeded random jitter, so picks change day to day but stay the same within a day.
4. **Diversity**: at most one quest per category until the list is full.
5. **Templates**: 24 of the 99 base quests are templates with a variable, for example "Cook a dish from {country}" with 15 countries. With 8 seasonal quests they make 275 (`server/src/data/quests.js`). Variants count as different quests, but a list holds at most one variant of a template, the same template doesn't come back within 3 days, and a reroll skips the siblings of what it replaces.
6. **Feedback**: a 👎 quest never comes back. Its reasons steer the rest: "Too pricey" lowers quests at that budget or above, "Takes too long" and "Too far out of my comfort zone" do the same for time and boldness, "Not my vibe" lowers the category. 👍 raises the template and category.
7. **Weather and season**: with a rough location (rounded to 0.1°, about 10 km), today's forecast from [Open-Meteo](https://open-meteo.com) (free, no key) pushes outdoor quests down on wet or cold days and up on nice ones. Seasons are meteorological and flip south of the equator. Eight seasonal quests only appear in their season; Explorer sees them a week early.
8. **Repeats**: quests the user has never done come first. Once those run out, quests done 60+ days ago come back, then 21+, then 7+. A quest never repeats within 7 days.

## Capacity and plan warnings

`dailyCapacity(prefs)` in the engine estimates how many quests a day a profile can sustain once new quests run out: a single quest can come back every 7 days, a template every 3. In a 60-day simulation it was within 0.1 a day of what a user with 5 quests a day actually got. The sign-up and plan dialogs warn when a plan promises more quests a day than this. `test/catalogue.test.js` fails if any combination of quiz answers can't sustain 1 a day, or if a 15-minute profile fits fewer than 20 base quests.

## Photos

A photo can be added when a quest is completed, or later the same day. `server/src/store/photos.js`:

- Every upload is decoded and re-encoded as WebP (1600 px and a 400 px thumbnail). Files that don't decode as JPEG, PNG, WebP or AVIF are refused, SVG included.
- Re-encoding drops all metadata. Phone photos carry the GPS position they were taken at, often the user's home.
- The EXIF orientation is applied first, so portrait photos stay upright.
- Limits: 8 MB per upload, 40 megapixels after decoding (against decompression bombs), 30 uploads an hour per IP.
- Photos are stored as `PHOTO_DIR/<userId>/<photoId>-full.webp`. Ids are UUIDs and are checked again before any path is built.
- Storage is local disk by default (`PHOTO_DIR`, default `server/data/photos`; a Docker volume in compose). Set `PHOTO_S3_BUCKET`, `PHOTO_S3_ENDPOINT`, `PHOTO_S3_ACCESS_KEY_ID` and `PHOTO_S3_SECRET_ACCESS_KEY` to use S3-compatible storage (Cloudflare R2, AWS S3, MinIO) instead. Needed for more than one host, or any host whose disk is wiped on restart. The credentials must be allowed to read, write, delete and list objects; an R2 "Object Read & Write" token is.
- iPhones: the file picker doesn't ask for HEIC, so iOS Safari converts photos to JPEG before upload. The prebuilt sharp can't decode HEIC itself.
- Only the signed-in owner can fetch a photo, unless they shared it with a crew (see Crews).

## Days, limits and streaks

- A user's day is their local calendar date (`users.time_zone`), so quests drop and streaks roll over at their midnight. The time zone can change once every 7 days, otherwise switching between UTC+14 and UTC-12 would give two days of quests at once.
- The plan's daily quest limit is enforced when a quest is completed, in the same transaction that locks the user row.
- Explorer has streak protection: one missed day per 7 days doesn't break the streak. The API returns the current streak, which is 0 once a day is missed without cover.
- Everyone sets a weekly goal (1–7 days, default 3; weeks run Monday to Sunday). Reaching it banks a streak freeze, once a week, up to 2. A freeze covers one missed day, after the plan's weekly cover.

## Sign-in

Signing up starts a session. Later, `POST /api/auth/link` emails a link to `APP_URL/?login=<token>`; the page posts the token to `/api/auth/verify`. Tokens are 256-bit random, single use, expire after 20 minutes, and only their SHA-256 hash is stored. Sessions last 60 days in an `HttpOnly`, `SameSite=Lax` cookie scoped to `/api` (`Secure` in production); the database again stores only the hash. Link requests are limited per IP and to 5 an hour per email.

Accounts made before sign-in existed were identified by an id in the browser. Those with an email sign in with a link; those without one can't be recovered. An account with no email that is still signed in somewhere can add one in Settings.

### Changing or adding an email

`POST /api/users/:id/email` sends a link (`APP_URL/?confirm=<token>`) to the new address, and the account switches only when it is opened. The link works once, expires after 60 minutes, and is replaced if the user asks again. It can be opened on a device that isn't signed in, and doesn't sign that device in. If the address already has an account, its owner gets an email saying so and the requester sees the same answer as always. Requests are limited per IP, to 5 an hour per account and 5 an hour per new address. After a switch, unused sign-in links stop working and the old address gets a notice.

### Deleting an account

Settings → Delete account, or `DELETE /api/users/:id`. It closes open checkouts and ends the Paddle subscription at once (no automatic refund), removes the photos (everything under the user's folder, on disk or in S3/R2), then the user row. Completions, daily lists, sessions, sign-in and email links, feedback, group memberships and push subscriptions cascade. If Paddle or photo storage is down the account stays, so the user can try again. Paddle, as the seller, keeps the customer and receipts. Cached copies are cleared and a marker in the cache makes every request with an old cookie fail from that moment.

Group quests the user started stay for the other members, with no owner: invites then say "A friend". A group with nobody else in it is deleted. Crews work the same way, and photos the user shared leave the album.

## Reminders

Each opted-in user gets one reminder a day, by email, push or both, within 4 hours after the time they picked.

- **Retries**: email and each push device are sent separately, so one failing doesn't stop the others. What went out is saved in `users.nudge_sent`. If anything failed, the next hourly run in the 4-hour window retries only that. The email also carries a Resend idempotency key per user and day, so a send that timed out but did arrive isn't repeated.
- **Resend's test sender** (`onboarding@resend.dev`, used when `MAIL_FROM` is not set) delivers only to the Resend account owner. Resend refuses every other address, which shows up as `failed`. Set `MAIL_FROM` to a sender on a verified domain.
- **Unsubscribe**: every reminder email has an unsubscribe link and the `List-Unsubscribe` and `List-Unsubscribe-Post` headers, so mail apps can show their own button (RFC 8058). Opening the link only shows a confirm page, because mail scanners open links. The button, or the mail app, sends the POST. It turns off `nudge.email` and nothing else.
- The link's token is the user id plus an HMAC keyed with `CRON_SECRET`. It doesn't expire, but changing `CRON_SECRET` breaks the links in emails already sent.
- On Render's free plan a one-click POST can arrive while the API is asleep. Waking takes about a minute, and a mail app may give up before that.

## Payments

Paid plans are [Paddle](https://www.paddle.com) subscriptions ([`server/src/billing.js`](server/src/billing.js)). Paddle is the legal seller: it takes the payment, handles sales tax and sends receipts. Without the `PADDLE_*` variables the app is in demo mode: Explorer is free. With only some of them set, or a mix of sandbox and live ones, the server refuses to start.

| Variable | Value |
| --- | --- |
| `PADDLE_API_KEY` | `pdl_sdbx_apikey_...` in the sandbox, `pdl_live_apikey_...` for real payments. Secret |
| `PADDLE_CLIENT_TOKEN` | `test_...` or `live_...`. Sent to the browser, which is what it is for |
| `PADDLE_WEBHOOK_SECRET` | `pdl_ntfset_...` of the notification destination. Secret |
| `PADDLE_PRICE_MONTHLY`, `PADDLE_PRICE_YEARLY` | `pri_...` ids |

`APP_URL` must be the site's real address: people pay at `APP_URL/pay`.

Set up. Start in a [sandbox account](https://sandbox-vendors.paddle.com), which is separate and needs no approval, then repeat in the live account:

1. **Website** (live only): Settings → Website approval. Submit the site's domain. Paddle looks for a description, prices, and the `/terms`, `/privacy` and `/refunds` pages.
2. **Product**: Catalog → Products. One product, Explorer, tax category SaaS or standard digital goods, with two recurring prices: $4.99 every month and $35 every year, quantity limited to 1. The amounts on the site come from `PLANS` in `server/src/engine/recommend.js`, so keep the two equal.
3. **Payment page**: Checkout → Checkout settings → Default payment link: `https://<your site>/pay`. Without it Paddle refuses every checkout.
4. **Webhook**: Events → Notifications → New destination, type URL, `https://<your site>/api/billing/webhook` (the site, not the Render address, which refuses requests that skip the Worker). Choose all `subscription.*` events. Copy the secret key.
5. **Keys**: Settings → Authentication. An API key with read and write for customers, transactions and subscriptions, and a client-side token. **API keys expire**, after 90 days by default and a year at most. When one expires, checkout, cancelling and plan updates stop, so pick a year and put the date in your calendar.
6. **Failed payments**: in the subscription or Retain settings, choose how long Paddle retries and that it then cancels the subscription.
7. Set the five variables and deploy. In the sandbox pay with card `4242 4242 4242 4242`, any future date and CVC `100`.

How it behaves:

- A checkout only gives a paid plan through the webhook. Each `subscription.*` event makes the API ask Paddle for the user's current subscriptions, so late, repeated or out-of-order events can't set a wrong plan. Cancelling, keeping and switching ask the same way right after the change. Handled event ids are kept for 30 days.
- Paddle has one customer per email address. Subscriptions are tied to an account by the user id in `custom_data`, not by the customer, so someone who signs up with another person's old email can't see or change their subscription. For the same reason the app doesn't link to Paddle's customer portal, which shows everything the customer ever bought.
- Each user has one open checkout at a time, which later tries reuse, so two tabs can't both be paid.
- Cancelling keeps the plan until the end of the paid month or year, then the user is on free. If a renewal is overdue, it ends at once.
- A failed renewal puts the user on free at once. The plan comes back when Paddle's retry or a new card succeeds.
- Switching between monthly and yearly is charged at once, minus the unused part of the current period. The user sees the amount first. If the charge fails, nothing changes.
- To change a price: create the new price in Paddle, put its id first and keep the old one (`PADDLE_PRICE_YEARLY=pri_new,pri_old`), then update the amount in `PLANS`. People on the old price keep their plan. An active subscription with an unlisted price makes the webhook fail (visible in Paddle) instead of dropping the user to free.
- A refund in Paddle doesn't end the subscription. The refund policy promises both, so cancel it there too.
- There used to be a second paid plan, Legend. The startup migration moves its users to Explorer, and the API reads `legend` as `explorer`.
- Users who picked the paid plan in demo mode keep it, free, after payments are turned on. To end that: `UPDATE users SET plan = 'free' WHERE plan <> 'free' AND billing_status IS NULL;`
- Paddle waits 5 seconds for an answer, so a sleeping Render instance misses the first delivery of an event. Paddle retries for up to 2 days (three times within about a minute in the sandbox).
- `/pay` is the only page that may load Paddle's script. Its security headers are in `web/_headers`, `deploy/nginx.conf` and `server/src/app.js`.

## Group quests, crews and share cards

Any user can turn any non-solo quest on today's list into a group quest and share its invite link. Anyone with the link can join, free plans included, for two days after the quest's day, up to 8 people. Members see who else is in and who has finished, and get +10 XP for completing it while the group has at least two people. A friend's group completion doesn't use their own daily quest.

### Crews

A crew is a group of up to 8 people that keeps going. Each crew quest is a `quest_groups` row with a `crew_id`, so completing, the 2-day window and bonus XP work as in one-time group quests.

- **Who pays**: starting a crew needs a plan with `together`. One paying member, not necessarily the starter, unlocks it for everyone, and joining is free. A person can be in 5 crews, so one plan can't unlock an unlimited number. When nobody in it pays, the crew is paused: members, streak and open quests stay visible, the history and other people's photos are hidden, and no quests or photos can be added. Nothing is deleted, and members can still leave or take back their own photos.
- **Streak**: counted in weeks (Monday to Sunday). A week counts once two members finish the same crew quest, and it is the week the quest was started in. Weeks are stored in `crew_weeks`, so the streak survives a member leaving.
- **Album**: a photo stays private until its owner shares it, one crew quest at a time. `group_photos` only points to it; the file stays in the owner's folder. Replacing the photo ends the share. Leaving the crew or deleting the account removes that person's photos and their part in the history.
- **Manager**: the longest-standing member can make a new invite link and remove people. There is no stored owner, so the role passes on by itself. Removing someone also changes the link.
- The invite link doesn't expire. Without joining it shows the crew's name and size, no names of people.

The share card is drawn on a canvas in the browser (quest, photo, XP, streak, level) and shared with the Web Share API or downloaded. Nothing is uploaded or made public.

Each card explains why it was picked, for example "You're into food" or "Fits your curious side".

## Weekly retention

`/stats.html` shows, per sign-up week, how many people completed a quest in each of their following weeks and how many signed up after opening a group invite. The numbers come from the `users` and `completions` tables ([`server/src/retention.js`](server/src/retention.js)); there is no outside analytics service.

Set `OWNER_EMAIL` on the API server to the email of your own account, then sign in with the emailed link. A session from sign-up is refused even with the right address, because sign-up doesn't check that the address is yours. Without `OWNER_EMAIL` the statistics are off.

- A person's week 1 is their sign-up day and the next 6 days, in their time zone. Rows are calendar weeks, Monday to Sunday.
- The owner's account is left out. Deleted accounts disappear from past weeks too, so retention looks better than it was if unhappy people delete theirs.
- An invite counts when the person signs up in the browser where they opened it. Sign-ups from before this was added count as not invited.

## Roadmap / known gaps

- **Payments**: a refund or dispute in Paddle doesn't end the subscription; cancel it there too. A payment finished just as its account is deleted could start a subscription nobody owns. The API logs it as a warning.
- **Reminders**: one hourly pass over all opted-in users; batch it or move it to a queue past a few thousand.
- **Catalogue**: move quests to Postgres with an admin UI.
