# Deploying Outlly, and where the load balancer fits

## What actually made the app feel slow
A load balancer spreads traffic across machines. It does not make one page load faster for one user. The lag came from:

1. **Dev mode.** `next dev` compiles each page on first visit (seconds). Use `bun run build && bun run start` (or `bun run cluster`) for real use.
2. **Signed URLs one at a time.** Each thumbnail cost a ~460 ms round trip to Supabase, in sequence. These are now coalesced into one batch request per render, de-duplicated and cached (`lib/storage/index.ts`).
3. **48 PNG icons through the image optimiser.** These have been replaced by CSS objects (`components/brand/Icon3D.tsx`), so there are no requests and no resizing.
4. **Expensive animation.** Blur-filter entrances and a JS scroll-animation library on the landing page have been replaced by compositor-only transforms (`components/marketing/Reveal.tsx`).

## Load balancing
App servers are stateless (JWT cookie sessions, media in Supabase Storage). The one stateful part is the **job queue**: without `REDIS_URL` it runs inside the web process, so two instances would both run the scheduler. So:

| Setup | Instances | Command |
|---|---|---|
| No Redis | 1 | `bun run start` |
| Redis set | N web + 1 worker | `bun run cluster` + `bun run worker` |
| Production | N web behind nginx or the platform balancer + 1 worker | `deploy/nginx.conf` |

`bun run cluster` starts `CLUSTER_SIZE` instances (default min(4, cores/2)) on 3041+ with the built-in balancer on 3040 (`scripts/lb.mjs`). The balancer routes to the instance with the fewest active connections, health-checks `/api/health` every 5 s, fails a GET or HEAD over to another instance and never replays a POST. Live status is at `/__lb` (localhost only). Without `REDIS_URL` it refuses to scale past one instance.

High-traffic guards (1013b):
- **Overload shedding.** Each instance takes at most `LB_MAX_ACTIVE` requests at once (default 256). When every instance is full the balancer answers `503` with `Retry-After: 2` straight away, so a spike gets a fast "try again" instead of piling up until everything times out.
- **Stuck instance timeout.** An instance that accepts a request but sends nothing within `LB_TIMEOUT_MS` (default 60 s) gets a `504` for that request; when the visitor disconnects, the upstream request is cancelled too.
- **Proxy hygiene.** Hop-by-hop headers are stripped both ways and `X-Forwarded-Proto` / `X-Forwarded-Host` from a TLS terminator in front are kept, so OAuth redirects and secure cookies see `https`.
- **Graceful restart.** On SIGTERM the balancer stops accepting, lets in-flight requests finish for up to 10 s, then closes.

`deploy/nginx.conf` does the same in nginx and adds a disk cache for `/_next/static` (hashed files, cached a year), per-IP limits on `/api/` (20 r/s, burst 40, answers 429), a 3 s connect timeout so a dead instance is skipped quickly, and at most 2 upstream tries for GET/HEAD.

## On Vercel
Vercel already load-balances: each request is routed by its edge network to auto-scaled serverless instances, so there is nothing to install there and `scripts/lb.mjs` / nginx are only for self-hosting (a VPS, Docker or bare metal). What matters on Vercel is that the database can take the connections: use the Supabase **pooler** URL (port 6543, `?pgbouncer=true&connection_limit=1`) as `DATABASE_URL`, and keep `DIRECT_URL` for migrations.

Caveats when scaling out: the rate limiter (`lib/rate-limit.ts`) and the signed-URL cache are per process, so limits are per instance. Move the limiter to Redis before relying on it under abuse. SQLite is single-machine only, so switch to Supabase Postgres (docs/INTEGRATION_STATUS.md) before running instances on more than one host.

## On Render (R1312, R1345-R1349)
One always-on Docker web service in Singapore, described by `render.yaml` (Blueprint). Same build, same Postgres, same env names as Vercel; the four `vercel.json` crons are replayed in-process by `scripts/cron-scheduler.mjs`, so nothing else needs scheduling.

1. **Pull the Vercel environment.** `bunx vercel login`, `bunx vercel link --project outly`, then `bunx vercel env pull .env.vercel --environment=production`. Variables marked *Sensitive* in Vercel come out as `[SENSITIVE]`: their values cannot leave Vercel. Collect the real ones in a file outside git (same `KEY=value` format), or decide to drop them where the app has a fallback (`VAPID_PUBLIC_KEY` + `VAPID_PRIVATE_KEY` together: the server then uses the pair kept encrypted in the `Setting` table, and existing browser push subscriptions have to re-subscribe).
2. **Copy it to the service.** `RENDER_API_KEY=... node scripts/render-env.mjs <serviceId> .env.vercel --overrides <file> --drop VAPID_PUBLIC_KEY,VAPID_PRIVATE_KEY --dry` prints names only and refuses (exit 3) while any `[SENSITIVE]` placeholder is left; run it without `--dry` to replace the service's whole environment in one PUT, then trigger a deploy. Vercel's own variables and the Marketplace extras (`POSTGRES_URL`, `PRISMA_DATABASE_URL`) are dropped.
3. **Build-time values.** `next build` inlines `NEXT_PUBLIC_*` into the client bundle, and Render only passes a service variable to a Docker build when the `Dockerfile` declares it as an `ARG`. The public ones (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_MAX_UPLOAD_MB`, `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST`) are declared; never add a secret there, it would land in the image history. The build also evaluates `lib/env.ts` and prerenders the ISR pages, so it needs `DATABASE_URL`, `DIRECT_URL`, `AUTH_SECRET` and `TOKEN_ENCRYPTION_KEY`: give the service a **secret file** named `build.env` with those four as `KEY='value'` lines (R1346). The `Dockerfile` reads it through a BuildKit secret mount (`--mount=type=secret,id=build_env`) in the `next build` step only, `.dockerignore` keeps the copy Render drops into the build context out of the image, and a build without the file (CI) uses stand-ins. Changing a secret later means updating both the environment variable and `build.env`.
4. **Verify, then move DNS.** `https://<service>.onrender.com/api/health` 200 and `?sweeper=1`, logs show `[cron] /api/cron/sweep 200`, then add the custom domains (every one the app serves, see `lib/hosts.ts`) and point the Cloudflare CNAMEs at the onrender host, DNS-only until Render shows the certificates issued, SSL mode Full. The host stays `www.outlly.com`, so OAuth redirect URIs do not change. Render's HTTP health check sends the Host header of *any* verified custom domain, so `/api/health` answers on every host (R1348).
5. **Start-up.** `scripts/render-start.sh` puts `node_modules/.bin` on PATH before `scripts/db-sync.mjs` (it spawns a bare `prisma`; a Docker CMD has no npm PATH, R1347), pushes the schema, starts the cron scheduler, then `next start`.

### Backups, keep-alive and the outside monitor (R1349)
- **Nightly database backup.** Supabase Free keeps none, so `/api/cron/backup` (21:30 UTC, 03:00 IST, in `vercel.json`) runs `pg_dump` (PGDG `postgresql-client-18` in the image) gzipped straight into the R2 bucket as `backups/db/outly-YYYY-MM-DD.sql.gz`, keeps 14 days, and records the heartbeat in `Setting` (`backup:db:*`). Only on Render with R2 configured. The Watchdog's **Database backup** check warns past 36 h and goes critical past 72 h. Restore: `gunzip -c outly-YYYY-MM-DD.sql.gz | psql "$DIRECT_URL"` into an empty database (`--no-owner --no-privileges`, so any role works).
- **Supabase keep-alive.** A Free project pauses after 7 idle days, judged at its API gateway, which the app no longer uses day to day (media on R2, Postgres through the pooler). The daily retention cron makes one authenticated Storage call (`lib/supabase/keepalive.ts`). It paused once, 2026-11-25 to 12-02.
- **Outside monitor.** A Render cron job `outly-monitor` (`*/10 * * * *`, `node scripts/monitor-sweeper.mjs`, $1/month) GETs `/api/health?sweeper=1` and the home page and exits 1 unless both are 200; Render emails the workspace on a failed cron run. Render also emails when the web service itself goes unhealthy. Both at the default notification level, nothing to configure.

### Many sends at once (R1513)
The web service has 512 MB, and a video upload to YouTube, X, LinkedIn or TikTok holds a piece of the file in memory while it streams. Fifty creators posting at the same minute would each hold one, so the process could run out of memory.

- **Send gate.** `lib/queue/send-gate.ts` lets at most `SEND_CONCURRENCY` byte-moving sends run at once per process (default `2`; a whole number up to 16; `0` turns the gate off). The rest wait in order and start as soon as a slot frees. Gated: the upload step for YouTube, X, LinkedIn, TikTok and Bluesky video, and the publish step for Telegram and Bluesky photos. Not gated: text posts, practice accounts, and Instagram, Threads and Facebook uploads (those hand the platform a link, so no bytes pass through us).
- **Heap check.** Before a gated send starts, it waits while the heap is above 85% of its limit, checking every second for up to 60 s, then goes anyway and logs `[send-gate]`. Under Bun the heap limit figure is not real, so only the slot limit applies there.
- **Watching it.** `/api/cron/sweep` returns `sends`: slots, busy, waiting, served, the peak busy count and how many sends waited for the heap.
- **Measured.** 50 sends of a 16 MB file at once against a slow test receiver, Node with a 320 MB heap: peak memory 493 MB with the gate off (close to the 512 MB a Starter box has) and 157 MB with it on, 0 failures either way. With the gate the batch takes longer, since the sends run two at a time.

**Optional: a separate worker (costs money).** With `REDIS_URL` set, the queue moves to Redis (BullMQ) and `bun run worker` runs the jobs in their own process, so uploads no longer share memory with the website. `render.yaml` holds a commented-out Blueprint for it: a `worker` service and a `keyvalue` (Redis) instance, both Starter, about $15-20 a month together. To turn it on, uncomment both, give the worker the same environment as the web service, and set `REDIS_URL` on both (the Blueprint wires it from the Key Value instance). The worker builds the same image, so it also needs the `build.env` secret file. The gate stays on inside the worker too. Two copies of one publish job (Redis can hold one long enough for the sweeper to start another) ask the platform once: the ask is claimed in the database, and a copy that finds it already asked leaves the post to the first, unless it is that job's own retry.

## Going to production (checklist)

1. **Push the schema.** `bun scripts/prisma-provider.mjs && npx prisma db push --skip-generate && npx prisma generate`, against the `DIRECT_URL` (port 5432) database. The 10-16 round added `User.tokenVersion` and the `AiUsage` table, so an older database will fail on sign-in and on every AI call until this runs.
2. **Set the environment.** Beyond the usual `DATABASE_URL` / `DIRECT_URL` / `AUTH_SECRET` / `TOKEN_ENCRYPTION_KEY` / `APP_URL`:

| Variable | What it does | If unset |
|---|---|---|
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Shared rate limits across serverless instances (`lib/rate-limit.ts`) | Limits are per instance, so the real ceiling is limit x instances |
| `AI_DAILY_LIMIT` | Model calls one creator may make per UTC day (default 60) | 60. `0` means no cap |
| `AI_SUPPORT_DAILY_LIMIT` | The same for the help chat (default 40) | 40. `0` means no cap |
| `CRON_SECRET` | Bearer token for `/api/cron/*` and for the diagnostics in `/api/health` | The cron routes answer `503` and nothing is ever published on a schedule |
| `GEMINI_API_KEY` | Hooks, platform copy, reply suggestions, captions, the deep review | Those features fall back to the offline studio copy or say AI is not set up |
| Resend: set **Integrations > Email** to `resend` with its API key in the admin console (`provider`, `from`, `replyTo`) | Real email. Invoices, nudges, security notices | The `mock` provider writes to `EmailLog` only, so nothing reaches anyone |

3. **Payments.** Pick a provider and add its keys in the admin console. With `mock` (or a provider missing keys) checkout is simulated, which in production logs `[payments] WARNING: the simulated payment gateway is live in production` once and shows `paymentsMock: true` in `/api/health`. Mock checkout itself is refused in production unless `ALLOW_MOCK_PAYMENTS=true` (staging only).

## Storage: Cloudflare R2 (large uploads)

Supabase Free caps each object at 50 MB. R2 has no practical cap, 10 GB free storage and free egress. Browsers upload straight to R2 (Vercel never sees the bytes):

- up to one part (16 MB): one presigned PUT, its Content-Length pinned in the signature so the size cannot be swapped
- above that: S3 multipart, 16 MB parts (grown in whole MB for a file that would need more than 10,000), each part URL pinned to its exact size and valid 15 minutes (signed again as it runs out)
- R1193: parallel parts adapt to the connection (start 4, up to 6 on a desktop; 3 to 4 on a phone; 2 to 3 on a slow or data-saving connection), each retried with jittered backoff; an offline spell waits for the connection instead of failing
- every multipart upload has an `UploadSession` row (upload id, part size, status, 24 h expiry) and `UploadPart` rows (part number, ETag, size) reported by the browser; a resume checks the file's fingerprint and sends only the parts R2 does not already have
- `/api/media/direct/complete` claims the session first (a second, racing complete gets 409 `FINALIZING` and then the finished video), lists the parts on R2 and refuses (409 `PARTS_MISSING`) unless every part is there and the sizes add up, then checks the file's magic bytes
- Cancel calls `/api/media/direct/abort` (aborts the multipart upload, deletes the object); the sweeper aborts uploads left over 24 h. Keep the bucket's default lifecycle rule (abort incomplete multipart uploads after 7 days) as the last net
- R1596: an upload streamed through the server to R2 (the API, imports) is first spooled to a file in the OS temp dir, so each one in flight takes up to `MAX_UPLOAD_MB` of the container's ephemeral disk, with no free-disk check (studio uploads go direct, so few do)
- the tables are created by `prisma db push` in the build (`scripts/db-sync.mjs`); no migration to run

### Setup

1. Cloudflare dashboard, **R2 Object Storage**, **Create bucket** `outlly-media` (private, location Automatic).
2. Bucket **Settings, CORS policy**:
   ```json
   [{"AllowedOrigins":["https://www.outlly.com","https://outlly.com","https://outly-ecru.vercel.app","http://localhost:3040"],"AllowedMethods":["PUT","GET","HEAD"],"AllowedHeaders":["*"],"ExposeHeaders":["ETag"],"MaxAgeSeconds":3600}]
   ```
3. R2 overview, **Manage R2 API Tokens, Create API token**: permission **Object Read & Write**, scoped to `outlly-media`. Copy the Access Key ID and Secret Access Key (shown once) and the Account ID.
4. Environment:

| Variable | Value |
|---|---|
| `STORAGE_DRIVER` | `r2` |
| `R2_ACCOUNT_ID` | account id |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | token keys |
| `R2_BUCKET` | `outlly-media` (default) |
| `R2_ENDPOINT` | optional, e.g. `https://<id>.eu.r2.cloudflarestorage.com` for an EU bucket |
| `UPLOAD_PART_MB` | optional, part size 5 to 100 (default 16). Changing it never breaks an upload in flight: each one keeps the size it started with |
| `UPLOAD_URL_TTL_SEC` | optional, how long a signed upload link lasts, 60 to 21600 (default 900) |
| `UPLOAD_PIN_LENGTH` | optional, `false` only if R2 ever rejects signed Content-Length |
| `MAX_UPLOAD_MB` | e.g. `500`. Since R1591 no plan limits one file; this is only the ceiling of uploads streamed through the server (the API, imports). Studio uploads go straight to the bucket with no per-file limit; storage is what binds. `NEXT_PUBLIC_MAX_UPLOAD_MB` is no longer read. |

### Moving existing files from Supabase

Keep the Supabase env vars set (plus `CRON_SECRET`), then call the copy job until `next` is null:

```bash
curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://outly-ecru.vercel.app/api/cron/storage-copy
curl -X POST -H "Authorization: Bearer $CRON_SECRET" "https://outly-ecru.vercel.app/api/cron/storage-copy?cursor=<next>"
```

It copies each media file and thumbnail, skips ones already on R2 with the same size, and returns `{copied, skipped, missing, failed, next}`. It works whatever `STORAGE_DRIVER` is, so: add the R2 keys, run it once, switch `STORAGE_DRIVER=r2`, redeploy, run it once more to catch files uploaded in between. Local tests use a fake S3 server (`tests/helpers/fake-s3.ts`) that verifies SigV4 independently.

## Cron: what actually sends a scheduled post

Self-hosted (`bun run start` / `bun run worker`) has an in-process sweeper every 15 s, so there is nothing to set up. Serverless has no always-on process, so a scheduled post only goes out when something calls the sweeper:

| Route | Schedule | Does |
|---|---|---|
| `/api/cron/sweep` | `* * * * *` (Vercel Cron on Pro; or an external pinger on Hobby) | Picks up posts whose time has come and re-queues platform uploads stuck in `queued` for over 2 minutes. Idempotent, safe to call as often as you like. R1297: the creator-facing steps run every minute; housekeeping (health cycle, metric sync, cleanups, greetings, campaigns) runs on minute slots, see `lib/queue/plan.ts`. `?full=1` runs every step at once |
| `/api/cron/retention` | `30 6 * * *` | Expiring-token warnings, reconnect reminders, the Friday goal nudge, and the data prune (email logs, admin events and behaviour analyses over 90 days, metric samples over 180, sign-in codes over a day) |
| `/api/cron/weekly-report` | `30 3 * * 1` | Monday summary email |

All of them need `Authorization: Bearer $CRON_SECRET`; Vercel Cron sends it automatically once `CRON_SECRET` is set.

**The sweep is in `vercel.json` (R1297, Vercel Pro).** Pro allows minute crons, so the deployment drives its own sweep and nothing outside the app needs to call it. If an external pinger (cron-job.org) is still pointed at it, switch that pinger off: two callers a minute double the sweep's compute for no gain (the route is idempotent, so nothing breaks while both run).

**Watch the watcher (R1298).** The Watchdog runs inside the sweep, so a sweep that has stopped cannot report itself. `GET /api/health?sweeper=1` answers 503 once the sweep this deployment relies on has been quiet for more than `SWEEP_STALE_MS` (3 minutes) or has never run; otherwise 200 with `{ sweeper: { source, ageSec, stale } }`. Point an outside monitor at it (cron-job.org, every 10 minutes, notify on failure) and you hear about a dead sweep before a creator does. The plain `/api/health` is unchanged: it means "app and database up" and is what load balancers and the Watchdog's own app check use.

**On Vercel Hobby** remove the sweep line from `vercel.json` (Hobby only allows daily crons, and a sub-daily entry makes a Hobby deploy *fail*) and point a pinger at it every minute instead:

```
URL:    https://your-domain/api/cron/sweep
Method: GET          (POST works too, so any pinger will do)
Every:  1 minute
Header: Authorization: Bearer <CRON_SECRET>
```

Either way something must call it every minute: with nothing calling it, scheduled posts never go out. Maintenance mode does not stop it, because members keep posting while maintenance is on.

## Sessions: signing out everywhere

Session cookies carry the user's `tokenVersion` as a `v` claim. `POST /api/auth/logout-all` bumps that integer (`revokeAllSessions`), which instantly invalidates every cookie that person has anywhere, including the one that made the request. The same happens when their credential changes, and the device doing it is signed straight back in, so only the other devices are kicked out. There is no session table to clear.

## Verifying a deploy

```
curl -s https://your-domain/api/health -H "Authorization: Bearer $CRON_SECRET"
```

```json
{ "ok": true, "dbMs": 24, "queue": "inline", "overdue": 0, "stuck": 0, "paymentsMock": false }
```

- `ok` / `dbMs`: this instance can reach the database. Public; everything below needs the bearer (or an admin cookie).
- `queue`: `redis` when `REDIS_URL` is set and a worker is running, `inline` when jobs run inside the web process.
- `overdue`: scheduled posts whose time passed more than 5 minutes ago. Anything above 0 means the sweeper is not being called: check the cron above.
- `stuck`: platform uploads queued more than 5 minutes ago and never picked up. Above 0 with `queue: redis` means no worker; with `inline` it means the instance was recycled mid-job. `/api/cron/sweep` clears both.
- `paymentsMock`: `true` means no real money is being taken.

Then sign in, publish one post, and check `/api/cron/sweep` returns `{"ok":true}` with the secret and `401` without it.
