# Backups and restore

What holds data, how it is backed up, and how to get it back. A backup you have never restored is a guess, so run the restore drill below once a quarter and after any change to `lib/backup/db.ts`.

## What needs backing up

| Data | Where it lives | Lost if gone |
| --- | --- | --- |
| Accounts, posts, schedules, plans, invoices, beta codes, settings | Postgres (Supabase), `DATABASE_URL` / `DIRECT_URL` | Everything. This is the one that matters most. |
| Uploaded media | Cloudflare R2 (`STORAGE_DRIVER=r2`, bucket `R2_BUCKET`) | Creators' source videos and thumbnails |
| Passwords | Supabase Auth (`AUTH_PROVIDER=supabase`), a separate Supabase project from the database | Sign-in |
| Secrets | Render service environment (copied from Vercel by `scripts/render-env.mjs`, see docs/DEPLOYMENT.md) | `TOKEN_ENCRYPTION_KEY` decrypts stored platform tokens: without it every connected account must reconnect |

## 1. Database (automatic, nightly)

Supabase Free keeps no backups, so the app makes its own (R1349, `lib/backup/db.ts`):

- **When**: `/api/cron/backup` at 21:30 UTC (03:00 IST), listed in `vercel.json` and run in-process on Render by `scripts/cron-scheduler.mjs`. It only runs on Render with R2 configured; Vercel and local dev answer `skipped`.
- **What**: `pg_dump --no-owner --no-privileges --format=plain` of `DIRECT_URL` (PGDG `postgresql-client-18` in the Docker image), gzipped as it streams, uploaded to the R2 bucket as `backups/db/outly-YYYY-MM-DD.sql.gz` (one PUT, multipart past 16 MiB). The upload only completes after `pg_dump` exits 0, so a failed dump never leaves an object.
- **Keeps**: 14 days. Each success deletes the object from 15 days earlier. A night that fails also skips its prune, so that one older object stays until it is deleted by hand.
- **Heartbeat**: `Setting` rows `backup:db:last` (ms), `backup:db:lastKey`, `backup:db:lastBytes`.

### Is last night's backup there? (read-only, no data leaves)

Any one of these, all metadata only:

1. **Admin > Watchdog > Database backup**: object, size and age. Warning past 36 h, critical past 72 h.
2. **Render logs** of the web service, search `[backup]`: one line per night with the object key, gzipped and raw bytes, time taken and the pruned key. A failure logs `[backup] failed:` with a redacted reason.
3. **Cloudflare dashboard > R2 > bucket > `backups/db/`**: one object per day, newest dated today (UTC date of the run).

Never download a production dump to a laptop to check it. Reading the size and date is enough.

### Manual dump (before a schema change or a big release)

From a machine that is allowed to hold production data, with pg_dump 18 or newer (older refuses a newer server):

```bash
pg_dump "$DIRECT_URL" --no-owner --no-privileges --format=plain | gzip > "outly-$(date +%F)-manual.sql.gz"
```

Keep it in the owner's encrypted storage, never in the repo or chat. Invoices must be kept 8 years (`lib/retention/prune.ts`) and the nightly copies only live 14 days, so keep one dump per year for that long.

### Off-site copy

The nightly dumps sit in the same R2 bucket as the media, so losing that Cloudflare account loses both. Once a month, copy the newest `backups/db/` object to storage outside Cloudflare that only the owner controls (any S3-compatible target, for example with `rclone copy`).

## 2. Restore (real incident)

Never restore on top of the live database.

1. Create a new, empty Postgres (a new Supabase project, or any Postgres 17+).
2. Fetch the newest good object from `backups/db/` on a machine the owner trusts.
3. Load it:

   ```bash
   RESTORE_DRILL_URL="<new database>" RESTORE_DRILL_REMOTE_HOST="<its host>" \
     bun scripts/restore-drill/drill.mjs restore outly-YYYY-MM-DD.sql.gz --psql --keep-going
   ```

   The script refuses if the target is not empty, is the same database or Supabase project as `DATABASE_URL` / `DIRECT_URL`, or is a remote host not named in `RESTORE_DRILL_REMOTE_HOST`. `--keep-going` lets psql continue past Supabase-managed objects that already exist (or do not exist) on the new database; the error count is printed and the full psql output stays in a local temp file because it can quote row values. Use a direct scratch connection (only `sslmode` is accepted as a URL parameter), and restore only a trusted backup. Keep the dump and any local psql error logs in the protected scratch environment.
4. The script then runs the read-only checks below. `User`, `Post` and `Setting` must exist and `User` must have rows. These checks are a first pass, not a completeness guarantee. Compare counts and the schema against independent expectations, review every psql error, and confirm critical reads in an isolated app before cutover.
5. Point `DATABASE_URL` / `DIRECT_URL` at the new database on Render and deploy. The build runs `scripts/db-sync.mjs`, which brings the schema up to date if the dump is older than the code.

## 3. Restore drill (quarterly)

Two levels. Neither touches production.

### a. Fixture drill (any machine, 1 minute)

Proves the restore path, the guards and the checks with made-up rows (`scripts/restore-drill/fixture.sql`, in the same plain pg_dump format as the nightly file, including `\restrict` lines and COPY escapes):

```bash
bun scripts/restore-drill/drill.mjs local
```

It starts a Postgres that exists only for the run (127.0.0.1, random port, temp folder), restores the fixture, checks row counts, newest `createdAt`, content hashes and the heartbeat against `scripts/restore-drill/fixture.expect.json`, confirms a second restore into the now non-empty database is refused, then stops the server and deletes the folder. Server binaries come from `RESTORE_DRILL_PG_BIN`, `initdb` on PATH, or an `embedded-postgres` copy in `node_modules` or bun's cache. `tests/restore-drill.test.ts` runs the same drill and skips it when no binaries are found.

### b. Real-dump drill (owner, 20 minutes)

1. Create a scratch Postgres (a throwaway Supabase project, or Postgres 17+ on a machine the owner trusts). Not the production project.
2. Restore the newest nightly object with the command in section 2, step 3, against the scratch database.
3. Read the printed summary: row counts and newest `createdAt` per table, and `heartbeat.keyDate` (the dump holds the previous night's heartbeat, so it is one day older than the file name). Only names, counts, timestamps and hashes are printed.
4. Optional: open Billing and Posts in a network-isolated, non-production app with both database URLs set to scratch. Keep cron and workers off, block outbound traffic, and use local admin access only. Do not supply production service credentials.
5. Delete the scratch database and the downloaded file. Note the date below.

`bun scripts/restore-drill/drill.mjs verify` reruns the read-only checks on `RESTORE_DRILL_URL` at any time.

## 4. Media

R2 has no point-in-time backup. Copy the bucket on a schedule to storage outside Cloudflare (`rclone sync` with any S3-compatible target). Media rows keep the storage key, so restoring the database plus the bucket with the same keys is a full restore.

## 5. Secrets

Keep an offline copy of the Render service environment in a password manager. `AUTH_SECRET` and `TOKEN_ENCRYPTION_KEY` cannot be recovered from anywhere else. Never commit it.

## Drill log

- Fixture drill: passing (`tests/restore-drill.test.ts`).
- Real-dump drill: not yet run.
