#!/bin/sh
# R1312 Render entrypoint. Same order as a Vercel deploy: schema push (scripts/db-sync.mjs ran in the Vercel build),
# then the app. The cron scheduler replays vercel.json against this process (instrumentation-node.ts leaves the 15 s
# in-process sweeper off when RENDER is set, so nothing runs twice).
set -eu
cd /app
# R1347: scripts/db-sync.mjs spawns a bare `prisma`. npm scripts put node_modules/.bin on PATH; a Docker CMD does not
# (the first Render rollout died with "prisma: not found", exit 127).
export PATH="/app/node_modules/.bin:$PATH"
echo "[start] build ${RENDER_GIT_COMMIT:-?} on port ${PORT:-10000}"
# R1351: the heap ceiling every node process here gets (NODE_OPTIONS=--max-old-space-size on the service, after the
# 12-02 out-of-memory crash at the ~258 MB default), so the deploy log proves which limit is live.
node -e 'console.log("[start] node heap limit " + Math.round(require("v8").getHeapStatistics().heap_size_limit / 1048576) + " MB, NODE_OPTIONS=" + (process.env.NODE_OPTIONS || "(unset)"))' || true
bun scripts/db-sync.mjs
node scripts/cron-scheduler.mjs &
# R1521: scripts/origin-lock.mjs runs in front of Next and, with ORIGIN_LOCK=on, refuses requests that did not come
# through Cloudflare (ORIGIN_LOCK unset or off: it does nothing).
# R1634: scripts/slim-manifests.mjs keeps one shared copy of Next's per-route client lists (SLIM_MANIFESTS=off: as before).
exec node --import ./scripts/origin-lock.mjs --import ./scripts/slim-manifests.mjs node_modules/next/dist/bin/next start -p "${PORT:-10000}" -H 0.0.0.0
