import "server-only";
import { env } from "../env";
import { queueFor, type JobName, type JobPayloads } from "./jobs";

type Opts = { delayMs?: number; jobId?: string };
type Runner = <N extends JobName>(name: N, data: JobPayloads[N]) => Promise<void>;

interface Backend {
  add<N extends JobName>(name: N, data: JobPayloads[N], opts?: Opts): Promise<void>;
  /** R1589: whether a job with this id is still waiting (true / false), or null when the queue can't be asked. */
  waiting?(queue: string, jobId: string): Promise<boolean | null>;
}

/** R1604: one in-process job: when it is due, and when it started (unset while it waits). */
type InprocJob = { name: JobName; data: unknown; jobId?: string; due: number; started?: number; slow?: boolean; row?: string };
type Inproc = {
  runner?: Runner;
  /** Job ids waiting (parked, or holding a timer): the de-dupe, and what waiting() answers. */
  pending: Set<string>;
  /** Jobs holding a timer, or running. */
  jobs?: Set<InprocJob>;
  /** Jobs further out than timerMaxDelayMs: no timer yet; the park clock arms each once it comes within reach. */
  parked?: Set<InprocJob>;
  /** settle() calls waiting for the next job to finish. */
  waiters?: Set<() => void>;
  clock?: ReturnType<typeof setInterval>;
  /** R1619: journal rows a timer (or the park) in this process holds, so rehydrate() never arms one twice. */
  rows?: Set<string>;
};

const g = globalThis as unknown as { __queueBackend?: Backend; __inproc?: Inproc };

/** Jobs longer away than this aren't held open on serverless: the cron sweeper picks them up instead. */
const HOLD_MAX_DELAY_MS = 45_000;

/**
 * R1604 (Render OOM 12-27): settle() raced Promise.allSettled over every job in the process each sweep, a post booked
 * for next week included. That one never settled, so every sweep sat out its whole 50 s and left its reactions on the
 * waiting job, each holding that sweep's request context: the heap grew a few hundred KB a minute until the server
 * ran out. Now a job further out than timerMaxDelayMs holds no timer (and no request context) until it comes within
 * reach, settle() waits only for jobs due inside its budget, through one waiter list that a finishing job empties, and
 * it stops waiting for a job that has run longer than settleStaleRunMs. A restart still loses waiting jobs, as before:
 * the sweeper hands due posts out again. Mutable for the tests.
 */
export const inprocLimits = {
  /** Further out than this, a job is parked rather than given a timer. */
  timerMaxDelayMs: 5 * 60_000,
  /** How often the park clock looks for parked jobs coming within reach. */
  parkTickMs: 30_000,
  /** settle() stops waiting for a job that has been running this long (it carries on; it just no longer holds the sweep). */
  settleStaleRunMs: 3 * 60_000,
  /** settle() looks again at least this often, so a job going stale or new due work is noticed. */
  settlePollMs: 5_000,
};

/**
 * Vercel freezes a function once its response is sent, which kills a plain setTimeout. Its request
 * context exposes waitUntil (what @vercel/functions wraps), so in-process jobs keep the function alive
 * until they finish, up to the route's maxDuration. Elsewhere this returns nothing.
 */
function waitUntilFn(): ((p: Promise<unknown>) => void) | undefined {
  try {
    const ctx = (globalThis as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined } | undefined>)[Symbol.for("@vercel/request-context")]?.get?.();
    const w = ctx?.waitUntil;
    return w ? (p) => w(p) : undefined;
  } catch {
    return undefined; // not on Vercel
  }
}

/** A finite, non-negative delay (setTimeout treats NaN and negatives as 0 anyway). */
function clampDelay(ms: number | undefined) {
  const d = Number(ms ?? 0);
  return Number.isFinite(d) && d > 0 ? d : 0;
}

function wake(s: Inproc) {
  if (s.waiters?.size) for (const done of [...s.waiters]) done();
}

async function run(s: Inproc, job: InprocJob) {
  if (job.jobId) s.pending.delete(job.jobId);
  job.started = Date.now();
  // R1619: a journalled job runs only once its row is claimed (another process or a rehydrate may have it already).
  const j = job.row ? await import("./journal") : null;
  let stopBeat = () => {};
  let again: Date | null = null;
  try {
    if (j && job.row) {
      // A claim that can't be written is not run: the row stays waiting and the next rehydrate hands it back.
      const mine = await j.claim(job.row).catch((e) => (console.error("[journal] claim", e), false));
      if (!mine) return;
      stopBeat = j.beat(job.row);
    }
    if (!s.runner) s.runner = (await import("./handlers")).runJob;
    await (s.runner as (name: JobName, data: unknown) => Promise<void>)(job.name, job.data);
    stopBeat();
    if (j && job.row) await j.finish(job.row);
  } catch (e) {
    stopBeat();
    console.error(`[queue:inproc] ${job.name} crashed`, e);
    again = j && job.row ? await j.crashed(job.row, e).catch(() => null) : null;
  } finally {
    if (job.row) s.rows?.delete(job.row);
    s.jobs?.delete(job);
    // Started again here after the backoff; the row says so too, so a restart meanwhile still has it.
    if (again && job.row) schedule(s, { name: job.name, data: j ? j.replayData(job.name, job.data) : job.data, due: again.getTime(), row: job.row });
    wake(s);
  }
}

/** Arm or park a job by how far away it is (and note its journal row as held here). */
function schedule(s: Inproc, job: InprocJob) {
  if (job.row) (s.rows ??= new Set()).add(job.row);
  if (job.due - Date.now() > inprocLimits.timerMaxDelayMs) park(s, job);
  else arm(s, job, true);
}

/** Give a job its timer. `hold`: keep a serverless invocation open for it when it is due soon (never from the park clock). */
function arm(s: Inproc, job: InprocJob, hold: boolean) {
  const delay = Math.max(0, job.due - Date.now());
  (s.jobs ??= new Set()).add(job);
  const keep = hold && delay <= HOLD_MAX_DELAY_MS ? waitUntilFn() : undefined;
  if (keep) keep(new Promise<void>((done) => setTimeout(() => void run(s, job).finally(done), delay)));
  else setTimeout(() => void run(s, job), delay);
}

/** Parked jobs that have come within timerMaxDelayMs get their timer; the clock stops once none are left. */
function armDue(s: Inproc, hold: boolean, now = Date.now()) {
  const parked = s.parked;
  if (parked) {
    for (const job of parked) {
      if (job.due - now > inprocLimits.timerMaxDelayMs) continue;
      parked.delete(job);
      arm(s, job, hold);
    }
  }
  if (!parked?.size && s.clock) {
    clearInterval(s.clock);
    s.clock = undefined;
  }
}

function park(s: Inproc, job: InprocJob) {
  (s.parked ??= new Set()).add(job);
  if (s.clock) return;
  s.clock = setInterval(() => armDue(s, false), inprocLimits.parkTickMs);
  s.clock.unref?.();
}

/** Dev backend: same contract as BullMQ, executed inside the Next.js server process. */
function inProcess(): Backend {
  const state = (g.__inproc ??= { pending: new Set() });
  return {
    async add(name, data, opts) {
      if (opts?.jobId) {
        if (state.pending.has(opts.jobId)) return; // de-dupe like BullMQ jobId
        state.pending.add(opts.jobId);
      }
      const delay = clampDelay(opts?.delayMs);
      const job: InprocJob = { name, data, jobId: opts?.jobId, due: Date.now() + delay };
      // R1619 (switch journal): written down before the timer is set. A failed write fails the enqueue (the caller
      // already copes: the sweeper re-sends a queued target), and a key already waiting in the journal is a duplicate.
      if (await journalOn()) {
        try {
          const row = await (await import("./journal")).record(name, queueFor(name, data), data, new Date(job.due), opts?.jobId);
          if (!row) {
            if (opts?.jobId) state.pending.delete(opts.jobId);
            return;
          }
          job.row = row;
        } catch (e) {
          if (opts?.jobId) state.pending.delete(opts.jobId);
          throw e;
        }
      }
      schedule(state, job);
    },
    async waiting(_queue, jobId) {
      return state.pending.has(jobId);
    },
  };
}

function bull(): Backend {
  // Lazy so dev without Redis never loads ioredis.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Queue } = require("bullmq") as typeof import("bullmq");
  const IORedis = require("ioredis") as typeof import("ioredis").default;
  const connection = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const queues = new Map<string, InstanceType<typeof Queue>>();
  return {
    async add(name, data, opts) {
      const qn = queueFor(name, data);
      let q = queues.get(qn);
      if (!q) queues.set(qn, (q = new Queue(qn, { connection })));
      await q.add(name, data, {
        delay: opts?.delayMs,
        jobId: opts?.jobId,
        removeOnComplete: 500,
        removeOnFail: 1000,
      });
    },
    async waiting(queue, jobId) {
      try {
        let q = queues.get(queue);
        if (!q) queues.set(queue, (q = new Queue(queue, { connection })));
        const job = await q.getJob(jobId);
        if (!job) return false;
        const state = await job.getState();
        return state === "delayed" || state === "waiting" || state === "active" || state === "prioritized" || state === "waiting-children";
      } catch {
        return null;
      }
    },
  };
}

export function usingRedis() {
  return !!env.REDIS_URL;
}

/** R1619: the journal only backs the in-process queue (BullMQ keeps its own jobs in Redis). */
async function journalOn() {
  if (usingRedis()) return false;
  return (await import("../reliability")).reliabilityOn("journal");
}

/**
 * R1619: hand journalled jobs back to this process's queue: due soon and held by no timer here, or lost by a runner
 * that died. The sweep calls it each minute and the server once at boot. Returns how many it armed. Redis or the
 * switch off: 0.
 */
export async function rehydrateJournal(now = Date.now()) {
  if (!(await journalOn())) return 0;
  const state = (g.__inproc ??= { pending: new Set() });
  const j = await import("./journal");
  const rows = await j.rehydrate(state.rows ?? new Set(), now);
  for (const r of rows) {
    if (r.key) state.pending.add(r.key);
    schedule(state, { name: r.name, data: r.data, jobId: r.key ?? undefined, due: r.runAt.getTime(), row: r.id });
  }
  if (rows.length) console.log(JSON.stringify({ evt: "queue.rehydrated", jobs: rows.length }));
  return rows.length;
}

export function enqueue<N extends JobName>(name: N, data: JobPayloads[N], opts?: Opts) {
  g.__queueBackend ??= usingRedis() ? bull() : inProcess();
  return g.__queueBackend.add(name, data, opts);
}

/**
 * R1589: is the publishing job for this scheduled post waiting? true / false, or null when the queue can't be asked
 * (the sweeper still picks a due post up then). Used to confirm a booking before saying it is booked.
 */
export async function scheduledJobState(postId: string, jobId: string): Promise<boolean | null> {
  g.__queueBackend ??= usingRedis() ? bull() : inProcess();
  const b = g.__queueBackend;
  if (!b.waiting) return null;
  return b.waiting(queueFor("SCHEDULED_POST", { postId }), jobId);
}

/** Jobs settle() still owes a wait: due by the deadline and not started, or running for less than settleStaleRunMs. */
function owed(s: Inproc, deadline: number, now: number) {
  let n = 0;
  for (const job of s.jobs ?? []) {
    if (job.started === undefined) {
      if (job.due <= deadline) n++;
      continue;
    }
    if (now - job.started < inprocLimits.settleStaleRunMs) {
      n++;
      continue;
    }
    if (!job.slow) {
      job.slow = true;
      console.warn(`[queue:inproc] ${job.name} has run ${Math.round((now - job.started) / 1000)} s; the sweep no longer waits for it`);
    }
  }
  return n;
}

/**
 * Wait (up to budgetMs) for in-process jobs due inside the budget to finish, including the ones they enqueue next. The
 * cron sweeper calls this so the work it hands out actually runs inside that invocation. Returns how many it was still
 * waiting for when the budget ran out. Jobs due later are not waited for: the next sweep (or their timer) has them.
 * Redis: no-op.
 */
export async function settle(budgetMs: number) {
  const s = g.__inproc;
  if (usingRedis() || !s) return 0;
  armDue(s, true);
  const deadline = Date.now() + Math.max(0, budgetMs);
  for (;;) {
    const now = Date.now();
    const n = owed(s, deadline, now);
    const left = deadline - now;
    if (!n || left <= 0) return n;
    await new Promise<void>((resolve) => {
      const waiters = (s.waiters ??= new Set());
      const done = () => {
        clearTimeout(timer);
        waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, Math.min(left, inprocLimits.settlePollMs));
      waiters.add(done);
    });
  }
}

/** R1604: the in-process queue for the sweep's answer: jobs holding a timer, jobs running, jobs parked. Redis: null. */
export function inprocState() {
  const s = g.__inproc;
  if (usingRedis() || !s) return null;
  let running = 0;
  for (const job of s.jobs ?? []) if (job.started !== undefined) running++;
  return { timers: (s.jobs?.size ?? 0) - running, running, parked: s.parked?.size ?? 0 };
}

/** Tests only: forget every in-process job and stop the park clock (timers already set still fire). */
export const __inprocTest = {
  reset() {
    const s = g.__inproc;
    if (!s) return;
    if (s.clock) clearInterval(s.clock);
    s.clock = undefined;
    s.jobs?.clear();
    s.parked?.clear();
    s.pending.clear();
    s.rows?.clear();
    wake(s);
  },
  armDue: (now?: number) => g.__inproc && armDue(g.__inproc, false, now),
};
