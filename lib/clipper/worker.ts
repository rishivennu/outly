import "server-only";
import { db } from "../db";
import { env } from "../env";
import { renderModeOf, scrubTail, type RenderMode } from "./render-core";
import {
  HEARTBEAT_EVERY_MS,
  WORKER_KEY,
  afterFailedStart,
  afterStart,
  claimed,
  decide,
  jobFinished,
  missingWorkerVar,
  parseRow,
  retryAt,
  stateOf,
  type WorkerRow,
} from "./worker-core";

/**
 * R1366: clip renders in production run on a Render one-off job (1 CPU / 2 GB, billed per second), never in the web
 * process (512 MB, idling at 370-440 MB). The web process asks for a worker when a clip is queued; the worker
 * (scripts/clip-worker.sh, the same image) starts its own Next server with CLIPPER_WORKER=1 and calls the internal
 * route, which renders every queued clip through the normal render line and exits once nothing is left.
 * State lives in the Setting row `clipper.worker`; every write is compare-and-set on the row's value, so two web
 * requests at once start one job. See lib/clipper/README.md "Render worker".
 */

export type WorkerState = "idle" | "starting" | "alive";
export type HostMode = RenderMode;

const RENDER_API = "https://api.render.com/v1";
const START_TIMEOUT_MS = 15_000;
const CHECK_TIMEOUT_MS = 10_000;
export const WORKER_START_COMMAND = "sh scripts/clip-worker.sh";

export const isWorkerProcess = () => env.CLIPPER_WORKER === "1";
export const workerConfigured = () => missingWorkerVar(env) === null;
export const hostMode = (): HostMode => renderModeOf(env.CLIPPER_RENDER_MODE, env.NODE_ENV);

/** Error text safe for a log line: no URLs, no paths, never the API key. */
function scrub(e: unknown): string {
  const raw = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  const key = env.RENDER_API_KEY;
  return scrubTail(key ? raw.split(key).join("[redacted]") : raw)
    .replace(/(bearer\s+)\S+/gi, "$1[redacted]")
    .slice(0, 300);
}

/* ------------------------------------------------------------------ the row */

let ensuring: Promise<unknown> | null = null;

async function readRow(): Promise<{ raw: string | null; row: WorkerRow }> {
  const find = () => db.setting.findUnique({ where: { key: WORKER_KEY } });
  let s = await find();
  if (!s) {
    // One create per process, shared by every request racing for the first start (a losing create would log an error).
    ensuring ??= db.setting.upsert({ where: { key: WORKER_KEY }, create: { key: WORKER_KEY, value: "{}" }, update: {} }).catch(() => null).finally(() => (ensuring = null));
    await ensuring;
    s = await find();
  }
  return { raw: s?.value ?? null, row: parseRow(s?.value) };
}

/** Writes `next` only when the row still holds `prev` (null = no row yet). */
async function cas(prev: string | null, next: string | null): Promise<boolean> {
  if (prev === null) {
    if (next === null) return true;
    try {
      await db.setting.create({ data: { key: WORKER_KEY, value: next } });
      return true;
    } catch {
      return false; // another request created it first
    }
  }
  if (next === null) return (await db.setting.deleteMany({ where: { key: WORKER_KEY, value: prev } })).count > 0;
  return (await db.setting.updateMany({ where: { key: WORKER_KEY, value: prev }, data: { value: next } })).count > 0;
}

/** Read, change, compare-and-set, a few times. `fn` returning null leaves the row alone. */
async function mutate(fn: (row: WorkerRow) => WorkerRow | null): Promise<boolean> {
  for (let i = 0; i < 8; i++) {
    const { raw, row } = await readRow();
    const next = fn(row);
    if (!next) return false;
    if (await cas(raw, JSON.stringify(next))) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ web process */

/** `retryAt`: set while a failed start holds new starts back (the clip waits for a render slot meanwhile). */
export type HostState = { mode: HostMode; worker: WorkerState; retryAt?: string | null };
let stateCache: { at: number; v: HostState } | null = null;

/** Cheap (cached about 5 s), never throws. */
export async function workerState(): Promise<HostState> {
  const mode = hostMode();
  if (mode !== "job") return { mode, worker: "idle" };
  if (stateCache && Date.now() - stateCache.at < 5_000 && stateCache.v.mode === mode) return stateCache.v;
  const v: HostState = { mode, worker: "idle", retryAt: null };
  try {
    const now = new Date();
    const { row } = await readRow();
    v.worker = stateOf(row, now);
    v.retryAt = v.worker === "idle" ? retryAt(row, now) : null;
  } catch (e) {
    console.error("[clip-worker] state", scrub(e));
  }
  stateCache = { at: Date.now(), v };
  return v;
}

const logged = { capped: 0, backoff: 0, unconfigured: false };

/** Render's answer about one job: true = still running, false = finished or unknown to Render. Unreadable = running. */
async function jobLive(jobId: string): Promise<boolean> {
  try {
    const r = await fetch(`${RENDER_API}/services/${encodeURIComponent(env.RENDER_SERVICE_ID)}/jobs/${encodeURIComponent(jobId)}`, {
      headers: { authorization: `Bearer ${env.RENDER_API_KEY}`, accept: "application/json" },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (r.status === 404) return false;
    if (!r.ok) throw new Error(`Render API ${r.status}`);
    return !jobFinished((await r.json()) as { status?: unknown; finishedAt?: unknown });
  } catch (e) {
    // At most one live worker: a job we cannot see is taken to be running (its own 45 minute clock ends it).
    console.warn("[clip-worker] job check", scrub(e));
    return true;
  }
}

async function startJob(): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const r = await fetch(`${RENDER_API}/services/${encodeURIComponent(env.RENDER_SERVICE_ID)}/jobs`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.RENDER_API_KEY}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ startCommand: WORKER_START_COMMAND, planId: env.CLIPPER_JOB_PLAN }),
      signal: AbortSignal.timeout(START_TIMEOUT_MS),
    });
    const text = await r.text().catch(() => "");
    if (!r.ok) return { ok: false, error: scrub(`Render API ${r.status}: ${text.slice(0, 200)}`) };
    const id = (JSON.parse(text || "{}") as { id?: unknown }).id;
    if (typeof id !== "string" || !id) return { ok: false, error: "Render API answered without a job id" };
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: scrub(e) };
  }
}

export type WorkerRequest = { state: "started" | "alive" | "starting" | "capped" | "unconfigured" | "error"; detail?: string };

/** Web process, mode "job": make sure a worker is running or starting. Never throws. */
export async function requestWorker(reason: string): Promise<WorkerRequest> {
  try {
    if (isWorkerProcess()) return { state: "alive", detail: "this process is the worker" };
    const mode = hostMode();
    if (mode !== "job") return { state: "unconfigured", detail: `render mode ${mode}` };
    const missing = missingWorkerVar(env);
    if (missing) {
      if (!logged.unconfigured) console.warn(`[clip-worker] CLIPPER_RENDER_MODE=job but ${missing} is not set: no worker can start`);
      logged.unconfigured = true;
      return { state: "unconfigured", detail: missing };
    }
    for (let i = 0; i < 8; i++) {
      const now = new Date();
      const { raw, row } = await readRow();
      let d = decide(row, now);
      if (d.kind === "check") d = decide(row, now, await jobLive(d.jobId));
      if (d.kind === "alive" || d.kind === "starting") return { state: d.kind };
      if (d.kind === "backoff") {
        // Not now, not an error: the last start failed and the next try waits (see BACKOFF_* in worker-core).
        if (Date.now() - logged.backoff > 60_000) {
          logged.backoff = Date.now();
          console.warn(`[clip-worker] last start failed (${row.fails} in a row); next try after ${d.retryAt}`);
        }
        return { state: "capped", detail: `backoff until ${d.retryAt}` };
      }
      if (d.kind === "capped") {
        if (Date.now() - logged.capped > 60_000) {
          logged.capped = Date.now();
          console.warn(`[clip-worker] start capped (${d.why === "hour" ? "12 starts this hour" : "60 starts today"}); the sweep asks again`);
        }
        return { state: "capped", detail: d.why };
      }
      if (d.kind !== "start") continue;
      // The claim comes before the API call: of two requests that both decided "start", one wins this write.
      const claim = claimed(row, now);
      if (!(await cas(raw, JSON.stringify(claim)))) continue;
      stateCache = null;
      const r = await startJob();
      if (!r.ok) {
        await mutate((cur) => afterFailedStart(cur, claim, row, new Date())).catch(() => false);
        console.error(`[clip-worker] start failed (${reason}): ${r.error}`);
        return { state: "error", detail: r.error };
      }
      await mutate((cur) => afterStart(cur, claim, r.id)).catch(() => false);
      console.log(`[clip-worker] started ${r.id} (${reason})`);
      return { state: "started", detail: r.id };
    }
    return { state: "starting", detail: "the worker row kept changing" };
  } catch (e) {
    const detail = scrub(e);
    console.error(`[clip-worker] request (${reason})`, detail);
    return { state: "error", detail };
  }
}

/* ------------------------------------------------------------------ worker process */

let lastBeat: string | null = null;

/** The worker says it is alive. */
export async function heartbeat(now = new Date()): Promise<void> {
  const at = now.toISOString();
  if (await mutate((row) => ({ ...row, heartbeatAt: at })).catch(() => false)) lastBeat = at;
}

/** The worker is leaving: the next queued clip starts a new one at once instead of waiting out the heartbeat. */
export async function farewell(): Promise<boolean> {
  if (!lastBeat) return false;
  const mine = lastBeat;
  // Only while the row still carries this worker's last heartbeat: never clears a newer worker's state.
  const ok = await mutate((row) => (row.heartbeatAt === mine ? { ...row, renderJobId: null, requestedAt: null, heartbeatAt: null } : null)).catch(() => false);
  if (ok) lastBeat = null;
  return ok;
}

const QUEUED = { renderStatus: "pending", renderPhase: "queued", status: { not: "discarded" }, deletedAt: null } as const;
/** Leaves time inside the script's 40 minute loop for the clip in hand to finish. */
const DRAIN_MAX_MS = 35 * 60_000;
const OWNERS_PER_ROUND = 50;

export type DrainResult = { idle: boolean; rendered: number; failed: number; busy?: boolean; stopped?: "time" | "no_renderer"; seconds?: number };

let draining = false;

/**
 * Worker process: renders every queued clip of every owner through the normal render line (claim, memory guard,
 * three attempts, settleClipJob, events), owners taking turns, and books each render's wall seconds against the
 * clip's owner. Answers once nothing is queued. `idle` = there was nothing to do at all.
 */
export async function drainQueue(o: { maxMs?: number; pollMs?: number } = {}): Promise<DrainResult> {
  if (draining) return { idle: false, rendered: 0, failed: 0, busy: true };
  draining = true;
  const maxMs = o.maxMs ?? DRAIN_MAX_MS;
  const pollMs = o.pollMs ?? 500;
  const started = Date.now();
  let rendered = 0;
  let failed = 0;
  let seconds = 0;
  await heartbeat();
  const beat = setInterval(() => void heartbeat(), HEARTBEAT_EVERY_MS);
  try {
    const { renderer } = await import("./tools");
    const { inLane, queueRender, LANE_PER_OWNER_MAX } = await import("./render");
    const { settleClipJob } = await import("./jobs");
    const { recordCost } = await import("../subscriptions/costs");
    if ((await renderer()) !== "server") {
      console.error("[clip-worker] this process cannot render (render mode or ffmpeg)");
      return { idle: true, rendered, failed, stopped: "no_renderer" };
    }
    const tried = new Set<string>();
    const attemptsAt = new Map<string, number>();
    let mark = Date.now();
    // The lane calls this after each clip, one clip at a time, so the time since the previous one is this render's.
    const settling = new Set<string>();
    const done = new Set<string>();
    const settled = async (id: string) => {
      settling.add(id);
      try {
        await book(id);
      } finally {
        done.add(id);
      }
    };
    const book = async (id: string) => {
      const now = Date.now();
      const sec = Math.round((now - mark) / 1000);
      mark = now;
      await settleClipJob(id).catch((e) => console.error("[clip-worker] settle", id, scrub(e)));
      const c = await db.generatedClip.findUnique({ where: { id }, select: { ownerId: true, renderStatus: true, renderAttempts: true } });
      if (!c || c.renderAttempts <= (attemptsAt.get(id) ?? Number.MAX_SAFE_INTEGER)) return; // skipped: nothing ran
      if (c.renderStatus === "rendered") rendered++;
      else if (c.renderStatus === "failed") failed++;
      if (sec > 0) {
        seconds += sec;
        await recordCost({ userId: c.ownerId, category: "clip_render", units: sec }).catch((e) => console.error("[clip-worker] cost", id, scrub(e)));
      }
    };
    for (;;) {
      if (Date.now() - started > maxMs) return { idle: false, rendered, failed, stopped: "time", seconds };
      const notTried = tried.size ? { id: { notIn: [...tried] } } : {};
      const owners = await db.generatedClip.findMany({ where: { ...QUEUED, ...notTried }, distinct: ["ownerId"], select: { ownerId: true }, take: OWNERS_PER_ROUND });
      if (!owners.length) return { idle: rendered + failed === 0, rendered, failed, seconds };
      mark = Date.now();
      for (const { ownerId } of owners) {
        const clips = await db.generatedClip.findMany({ where: { ...QUEUED, ...notTried, ownerId }, orderBy: [{ updatedAt: "asc" }, { id: "asc" }], select: { id: true, renderAttempts: true }, take: LANE_PER_OWNER_MAX });
        for (const c of clips) {
          tried.add(c.id);
          attemptsAt.set(c.id, c.renderAttempts);
          settling.delete(c.id);
          done.delete(c.id);
          await queueRender(c.id, settled);
        }
      }
      // Busy while any clip is in the line or being settled. An out-of-memory retry leaves the line for one database
      // read before it goes back in, so the line must look empty twice in a row.
      const busy = () => [...tried].some((id) => inLane(id) || (settling.has(id) && !done.has(id)));
      for (let clear = 0; clear < 2; ) {
        await new Promise((r) => setTimeout(r, pollMs));
        clear = busy() ? 0 : clear + 1;
      }
    }
  } finally {
    clearInterval(beat);
    await heartbeat().catch(() => {});
    draining = false;
  }
}
