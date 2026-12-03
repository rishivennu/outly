/**
 * R1366: the decisions behind the clip worker (a Render one-off job that renders every queued clip and exits), kept
 * pure so they are tested without a database or the Render API. Client-safe: no server imports.
 */

export const WORKER_KEY = "clipper.worker";
/** The worker writes its heartbeat every 15 s; past this it is gone (crashed, finished, or never came up). */
export const ALIVE_MS = 90_000;
/** A start asked for this recently and no heartbeat yet: the job is still booting (measured 24 s to a running container). */
export const STARTING_MS = 4 * 60_000;
/** scripts/clip-worker.sh kills itself at 45 minutes, so a job requested longer ago than this cannot still be running. */
export const JOB_WALL_MS = 46 * 60_000;
/*
 * The money guard. Render bills a one-off job per second whether it renders or not, so a bug that starts workers in a
 * loop must hit a ceiling: at most one live worker, 12 starts in any rolling hour, 60 per UTC day. Past that the
 * request answers "capped" and the next sweep tick asks again.
 */
export const STARTS_PER_HOUR = 12;
export const STARTS_PER_DAY = 60;
export const HEARTBEAT_EVERY_MS = 15_000;
/** After a failed start (Render refused, or the job died before its server came up) no start for 60 s, doubling, at most 15 min. */
export const BACKOFF_FIRST_MS = 60_000;
export const BACKOFF_MAX_MS = 15 * 60_000;

export interface WorkerRow {
  renderJobId?: string | null;
  requestedAt?: string | null;
  heartbeatAt?: string | null;
  starts?: string[];
  /** The last failed start and how many failed in a row (a successful start resets both). */
  failedAt?: string | null;
  fails?: number;
}

export type Decision =
  | { kind: "alive" }
  | { kind: "starting" }
  | { kind: "capped"; why: "hour" | "day" }
  | { kind: "backoff"; retryAt: string }
  | { kind: "check"; jobId: string }
  | { kind: "start" };

const ms = (s: string | null | undefined) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? t : null;
};

export function parseRow(raw: string | null | undefined): WorkerRow {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const o = v as Record<string, unknown>;
    const str = (x: unknown) => (typeof x === "string" ? x : null);
    return {
      renderJobId: str(o.renderJobId),
      requestedAt: str(o.requestedAt),
      heartbeatAt: str(o.heartbeatAt),
      starts: Array.isArray(o.starts) ? o.starts.filter((s): s is string => typeof s === "string" && ms(s) !== null) : [],
      failedAt: str(o.failedAt),
      fails: typeof o.fails === "number" && Number.isFinite(o.fails) && o.fails > 0 ? Math.floor(o.fails) : 0,
    };
  } catch {
    return {};
  }
}

/** Starts older than a day say nothing about either cap. */
export const pruneStarts = (starts: string[] | undefined, now: Date) => (starts ?? []).filter((s) => now.getTime() - (ms(s) ?? 0) < 24 * 3_600_000);

const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The wait after `fails` failed starts in a row: 60 s, 2 min, 4 min, ... at most 15 min. */
export const backoffMs = (fails: number) => (fails <= 0 ? 0 : Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** Math.min(fails - 1, 20)));

/** When the next start may be tried after a failure, or null when nothing holds it back. */
export function retryAt(row: WorkerRow, now: Date): string | null {
  const f = ms(row.failedAt);
  if (f === null || !row.fails) return null;
  const at = f + backoffMs(row.fails);
  return at > now.getTime() ? new Date(at).toISOString() : null;
}

/**
 * What the web process does about a queued clip. `jobLive` is what the Render API said about the last job
 * (undefined = not asked yet; a "check" answer asks for it).
 */
export function decide(row: WorkerRow, now: Date, jobLive?: boolean | null): Decision {
  const t = now.getTime();
  const hb = ms(row.heartbeatAt);
  const req = ms(row.requestedAt);
  if (hb !== null && t - hb < ALIVE_MS) return { kind: "alive" };
  if (req !== null && t - req < STARTING_MS && (hb === null || hb < req)) return { kind: "starting" };
  // A job without a fresh heartbeat may still be running (hung, or between heartbeats on a stalled database):
  // one live worker at most, so ask Render before starting a second one.
  if (row.renderJobId && req !== null && t - req < JOB_WALL_MS) {
    if (jobLive === undefined) return { kind: "check", jobId: row.renderJobId };
    if (jobLive === true) return { kind: "alive" };
  }
  const wait = retryAt(row, now);
  if (wait) return { kind: "backoff", retryAt: wait };
  const starts = (row.starts ?? []).map(ms).filter((x): x is number => x !== null);
  if (starts.filter((s) => t - s < 3_600_000 && s <= t).length >= STARTS_PER_HOUR) return { kind: "capped", why: "hour" };
  if (starts.filter((s) => utcDay(s) === utcDay(t)).length >= STARTS_PER_DAY) return { kind: "capped", why: "day" };
  return { kind: "start" };
}

/** The row a start claims: a new request time, one more start, no job id until Render answers. */
export function claimed(row: WorkerRow, now: Date): WorkerRow {
  return { ...row, renderJobId: null, requestedAt: now.toISOString(), heartbeatAt: row.heartbeatAt ?? null, starts: [...pruneStarts(row.starts, now), now.toISOString()] };
}

/**
 * Render refused the start (`cur` = the row now, `claim` = what this start wrote, `before` = the row before it). The
 * claim is undone and its entry leaves `starts` (no job ran, so it uses up neither cap), but the failure counts for
 * the backoff. null = the row moved on (another start claimed it): leave it alone.
 */
export function afterFailedStart(cur: WorkerRow, claim: WorkerRow, before: WorkerRow, now: Date): WorkerRow | null {
  if (cur.requestedAt !== claim.requestedAt) return null;
  return { ...cur, requestedAt: before.requestedAt ?? null, renderJobId: before.renderJobId ?? null, starts: (cur.starts ?? []).filter((s) => s !== claim.requestedAt), failedAt: now.toISOString(), fails: (cur.fails ?? 0) + 1 };
}

/** Render accepted the start: the job id is recorded and the failure count starts again. */
export function afterStart(cur: WorkerRow, claim: WorkerRow, jobId: string): WorkerRow | null {
  if (cur.requestedAt !== claim.requestedAt) return null;
  return { ...cur, renderJobId: jobId, failedAt: null, fails: 0 };
}

/**
 * The job died before its server answered (scripts/clip-worker.sh): the slot is freed at once instead of blocking
 * starts for STARTING_MS, and it counts as a failed start for the backoff. A real job ran and was billed, so its
 * entry stays in `starts`. Only while no worker has written a heartbeat since the start was asked for (that start is
 * this job's: there is one live worker at most); else null.
 */
export function goneEarly(cur: WorkerRow, now: Date): WorkerRow | null {
  const req = ms(cur.requestedAt);
  const hb = ms(cur.heartbeatAt);
  if (req === null || (hb !== null && hb >= req)) return null;
  return { ...cur, requestedAt: null, renderJobId: null, failedAt: now.toISOString(), fails: (cur.fails ?? 0) + 1 };
}

/** What the UI and the sweep read: alive and starting as decided, everything else idle. */
export function stateOf(row: WorkerRow, now: Date): "idle" | "starting" | "alive" {
  const d = decide(row, now, null);
  return d.kind === "alive" ? "alive" : d.kind === "starting" ? "starting" : "idle";
}

/** The env variable a job-mode worker still needs (its name, never its value), or null when both are set. */
export function missingWorkerVar(e: { RENDER_API_KEY?: string; RENDER_SERVICE_ID?: string }): string | null {
  if (!e.RENDER_API_KEY) return "RENDER_API_KEY";
  if (!e.RENDER_SERVICE_ID) return "RENDER_SERVICE_ID";
  return null;
}

/** Render's job statuses that mean the container is gone. */
export const jobFinished = (j: { status?: unknown; finishedAt?: unknown }) => !!j.finishedAt || ["succeeded", "failed", "canceled", "cancelled"].includes(String(j.status ?? ""));
