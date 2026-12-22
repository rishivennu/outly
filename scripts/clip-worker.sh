#!/bin/sh
# R1366 clip worker. Runs as a Render one-off job (startCommand exactly `sh scripts/clip-worker.sh`: Render passes a
# quoted command through as one word, so nothing here may depend on quoting in the start command). Same image and
# environment as the web service on a 1 CPU / 2 GB instance billed per second: start a private Next server with
# CLIPPER_WORKER=1, ask it to render every queued clip until it has been idle twice, then exit.
# No db-sync and no cron scheduler: the web service owns both. lib/clipper/README.md "Render worker".
set -u
cd "$(dirname "$0")/.." || exit 1

log() { echo "[clip-worker] $*"; }

# Hard wall clock on everything, so a hung render or a hung server cannot bill for hours.
if [ -z "${CLIP_WORKER_WRAPPED:-}" ]; then
  export CLIP_WORKER_WRAPPED=1
  exec timeout -k 30 2700 sh "$0"
fi

PORT=10001
BASE="http://127.0.0.1:$PORT"
# The job inherits the web service's NODE_OPTIONS (320 MB heap) and PORT: this process has 2 GB and its own port.
export CLIPPER_WORKER=1 CLIPPER_RENDER_MODE=inline PORT NODE_OPTIONS=--max-old-space-size=768
export CLIPPER_OUT_LONG="${CLIPPER_WORKER_OUT_LONG:-1920}"
# A few database connections are plenty for one render at a time; the web service keeps the rest of the pool.
case "${DATABASE_URL:-}" in
  *connection_limit=*) DATABASE_URL=$(printf '%s' "$DATABASE_URL" | sed 's/connection_limit=[0-9]*/connection_limit=3/'); export DATABASE_URL ;;
esac

# The job died before its server answered: free the slot in the database at once (instead of blocking new starts for
# 4 minutes) and count it as a failed start, so a broken image backs off instead of starting 12 jobs an hour. Straight
# through Prisma with bun, because the local server is not there to take the usual farewell. Rule: worker-core goneEarly.
gone() {
  g="${TMPDIR:-/tmp}/clip-worker-gone-$$.mjs"
  cat > "$g" <<'JS'
const root = process.cwd();
const { goneEarly, parseRow, WORKER_KEY } = await import(root + "/lib/clipper/worker-core.ts");
const { PrismaClient } = await import(root + "/node_modules/@prisma/client/index.js");
const db = new PrismaClient();
let out = "no row";
try {
  for (let i = 0; i < 5; i++) {
    const s = await db.setting.findUnique({ where: { key: WORKER_KEY } });
    if (!s) break;
    const next = goneEarly(parseRow(s.value), new Date());
    if (!next) { out = "left alone (a worker wrote a heartbeat)"; break; }
    const w = await db.setting.updateMany({ where: { key: WORKER_KEY, value: s.value }, data: { value: JSON.stringify(next) } });
    if (w.count) { out = "slot freed, counted as failed start " + next.fails; break; }
    out = "row kept changing";
  }
} finally {
  await db.$disconnect();
}
console.log("[clip-worker] " + out);
JS
  timeout 60 bun "$g" || log "could not free the slot (it frees itself after 4 minutes)"
  rm -f "$g"
}

if [ -z "${CRON_SECRET:-}" ]; then
  log "CRON_SECRET is not set: the worker route refuses every call, stopping"
  gone
  exit 1
fi

TMP=$(mktemp)
SERVER=""
CURL=""
cleanup() {
  [ -n "$CURL" ] && kill "$CURL" 2>/dev/null
  if [ -n "$SERVER" ] && kill -0 "$SERVER" 2>/dev/null; then
    kill "$SERVER" 2>/dev/null
    i=0
    while kill -0 "$SERVER" 2>/dev/null && [ "$i" -lt 10 ]; do sleep 1; i=$((i + 1)); done
    kill -9 "$SERVER" 2>/dev/null
  fi
  rm -f "$TMP"
}
trap 'log "stopped by signal"; cleanup; exit 0' TERM INT HUP

# Interruptible sleep: a signal reaches the trap at once instead of after the sleep.
nap() { sleep "$1" & CURL=$!; wait "$CURL"; CURL=""; }

log "build ${RENDER_GIT_COMMIT:-?}, long side $CLIPPER_OUT_LONG, NODE_OPTIONS=$NODE_OPTIONS"
START=$(date +%s)
node node_modules/next/dist/bin/next start -p "$PORT" -H 127.0.0.1 &
SERVER=$!
log "server pid $SERVER, waiting for $BASE/api/health"
up=0
i=0
while [ "$i" -lt 90 ]; do
  if ! kill -0 "$SERVER" 2>/dev/null; then log "server exited during start"; cleanup; gone; exit 1; fi
  if curl -fsS -m 3 -o /dev/null "$BASE/api/health" 2>/dev/null; then up=1; break; fi
  nap 1
  i=$((i + 1))
done
if [ "$up" -ne 1 ]; then log "server not healthy after 90 s, stopping"; cleanup; gone; exit 1; fi
log "server up after $(($(date +%s) - START)) s"

idle=0
fails=0
status=0
while :; do
  if [ $(($(date +%s) - START)) -ge 2400 ]; then log "40 minutes since start, stopping"; break; fi
  curl -fsS -m 3000 -X POST -H "authorization: Bearer $CRON_SECRET" -o "$TMP" "$BASE/api/internal/clipper/worker" &
  CURL=$!
  wait "$CURL"
  rc=$?
  CURL=""
  if [ "$rc" -ne 0 ]; then
    fails=$((fails + 1))
    log "drain call failed (curl exit $rc, $fails in a row)"
    if [ "$fails" -ge 3 ]; then status=1; break; fi
    nap 20
    continue
  fi
  fails=0
  body=$(head -c 300 "$TMP")
  log "drain answered $body"
  # R1564: an Editor export that no longer fits in this job's time waits for a fresh worker. Leave now, so the sweep
  # starts one, instead of asking again and again until the 40 minutes are over.
  case "$body" in
    *'"held":true'*) log "an export needs a fresh worker, stopping"; break ;;
  esac
  case "$body" in
    *'"idle":true'*) idle=$((idle + 1)) ;;
    *) idle=0 ;;
  esac
  if [ "$idle" -ge 2 ]; then log "idle twice, stopping"; break; fi
  if [ "$idle" -ge 1 ]; then nap 20; fi
done

curl -fsS -m 15 -X POST -H "authorization: Bearer $CRON_SECRET" -o /dev/null "$BASE/api/internal/clipper/worker?bye=1" 2>/dev/null || log "could not clear the heartbeat"
cleanup
log "done after $(($(date +%s) - START)) s"
exit "$status"
