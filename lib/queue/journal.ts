import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "../db";
import { redactSecrets } from "../posts/failure-core";
import type { JobName } from "./jobs";

/**
 * R1619 (switch journal): the in-process queue's durable record. Without Redis a job was only a timer in this process,
 * so a deploy, a crash or Render recycling the instance lost every waiting job, and the sweeper could only rebuild the
 * kinds it knows how to find again (due posts, stuck targets). Now each job is a QueueJob row written before its timer
 * is set (an outbox: if the write fails the enqueue fails, nothing runs unrecorded), claimed with a lease before it
 * runs (a heartbeat keeps the lease while it runs), and marked done or failed after. rehydrate(), called by the sweep
 * and once at boot, gives back to the queue the rows due soon that no timer here holds, and the rows whose runner's
 * lease ran out. Several processes can rehydrate at once: the claim is a conditional update, so a row runs once.
 */
export const JOURNAL = {
  /** A running row whose runner has not beaten for this long is taken as dead. */
  leaseMs: 2 * 60_000,
  beatMs: 30_000,
  /** A job that throws is started again, at most this many starts in all, after 30 s then 2 min. */
  maxStarts: 3,
  backoffMs: [30_000, 2 * 60_000],
  /** rehydrate() re-arms rows due within this window (later ones wait for a later sweep). */
  horizonMs: 5 * 60_000,
  batch: 100,
  /** done rows are kept this long (System Health reads them), failed ones longer. */
  keepDoneMs: 3 * 86_400_000,
  keepFailedMs: 14 * 86_400_000,
  /** The attempt history of destinations (PostTargetAttempt) is kept this long. */
  keepAttemptsMs: 180 * 86_400_000,
};

/**
 * What a job's payload becomes when it runs again after its runner died or it threw. A publish that was a re-ask loses
 * the mark: the run that died may have reached the platform, so the replay must not ask again. Without the mark the
 * worker leaves a row that was already asked alone, and the sweeper sends a status check for it.
 */
export function replayData(name: string, data: unknown): unknown {
  if (name !== "SOCIAL_PUBLISH" || !data || typeof data !== "object" || !("reask" in data)) return data;
  const rest = { ...(data as Record<string, unknown>) };
  delete rest.reask;
  return rest;
}

function replayJson(name: string, raw: string): string {
  try {
    return JSON.stringify(replayData(name, JSON.parse(raw)));
  } catch {
    return raw; // unreadable: rehydrate() fails the row
  }
}

/** Jobs never run a second time: the first run may have done the one thing that cannot be done twice (a comment). */
const ONCE: ReadonlySet<string> = new Set(["FIRST_COMMENT"]);

/** Says so on the destination when a run-once job is given up, so the creator knows to look. */
async function gaveUp(name: string, raw: string) {
  if (name !== "FIRST_COMMENT") return;
  let targetId: string | undefined;
  try {
    targetId = (JSON.parse(raw) as { targetId?: string }).targetId;
  } catch {
    return;
  }
  if (!targetId) return;
  await db.postTarget
    .updateMany({ where: { id: targetId, firstCommentId: null, firstCommentError: null }, data: { firstCommentError: "We couldn't confirm this went up. Check the post, and add it there if it is missing." } })
    .catch(() => {});
}

/** This process, as the lease owner. */
export const OWNER = `${process.env.RENDER_INSTANCE_ID ?? process.env.HOSTNAME ?? "local"}:${process.pid}:${randomUUID().slice(0, 8)}`;

export type JournalRow = { id: string; name: JobName; data: unknown; runAt: Date; key: string | null };

/**
 * Record a job. Returns its row id, or null when a row with the same key is already waiting (the de-dupe across
 * restarts that the in-memory pending set gives inside one process).
 */
export async function record(name: JobName, queue: string, data: unknown, runAt: Date, key?: string): Promise<string | null> {
  if (key) {
    const dup = await db.queueJob.findFirst({ where: { key, status: "waiting" }, select: { id: true } });
    if (dup) return null;
  }
  const row = await db.queueJob.create({ data: { key: key ?? null, name, queue, data: JSON.stringify(data ?? {}), runAt }, select: { id: true } });
  return row.id;
}

/** Take the row for this run. false: another runner has it, or it already finished. */
export async function claim(id: string, now = Date.now()): Promise<boolean> {
  const r = await db.queueJob.updateMany({
    where: { id, OR: [{ status: "waiting" }, { status: "running", leaseUntil: { lt: new Date(now) } }] },
    data: { status: "running", starts: { increment: 1 }, leaseUntil: new Date(now + JOURNAL.leaseMs), owner: OWNER },
  });
  return r.count === 1;
}

/** Keep the lease while the job runs. Returns the stop. */
export function beat(id: string) {
  const t = setInterval(() => {
    void db.queueJob.updateMany({ where: { id, status: "running", owner: OWNER }, data: { leaseUntil: new Date(Date.now() + JOURNAL.leaseMs) } }).catch(() => {});
  }, JOURNAL.beatMs);
  (t as { unref?: () => void }).unref?.();
  return () => clearInterval(t);
}

export async function finish(id: string) {
  await db.queueJob.updateMany({ where: { id, owner: OWNER }, data: { status: "done", doneAt: new Date(), leaseUntil: null } }).catch((e) => console.error("[journal] finish", id, e));
}

/**
 * The job threw. Started fewer than maxStarts times: back to waiting after the backoff (returns when it should run
 * again), else failed for good (returns null). Handlers settle their own targets, so this is a crash in our plumbing.
 */
export async function crashed(id: string, err: unknown, now = Date.now()): Promise<Date | null> {
  const row = await db.queueJob.findUnique({ where: { id }, select: { starts: true, name: true, data: true } }).catch(() => null);
  const msg = redactSecrets(err instanceof Error ? `${err.name}: ${err.message}` : String(err), 500);
  if (row && row.starts < JOURNAL.maxStarts && !ONCE.has(row.name)) {
    const runAt = new Date(now + JOURNAL.backoffMs[Math.min(row.starts - 1, JOURNAL.backoffMs.length - 1)]);
    await db.queueJob.updateMany({ where: { id, owner: OWNER }, data: { status: "waiting", runAt, leaseUntil: null, lastError: msg, data: replayJson(row.name, row.data) } }).catch(() => {});
    return runAt;
  }
  await db.queueJob.updateMany({ where: { id, owner: OWNER }, data: { status: "failed", doneAt: new Date(now), leaseUntil: null, lastError: msg } }).catch(() => {});
  if (row) await gaveUp(row.name, row.data);
  console.warn(JSON.stringify({ evt: "queue.job_failed", job: id, error: msg }));
  return null;
}

/**
 * The rows to hand back to the queue: waiting and due within horizonMs, not already held by a timer in this process
 * (`held`), and running rows whose lease ran out (their runner died; they go back to waiting first, conditionally).
 * A lost row that has used its starts is failed instead of run again.
 */
export async function rehydrate(held: ReadonlySet<string>, now = Date.now()): Promise<JournalRow[]> {
  const lost = await db.queueJob.findMany({ where: { status: "running", leaseUntil: { lt: new Date(now) } }, select: { id: true, starts: true, leaseUntil: true, name: true, data: true }, take: JOURNAL.batch });
  for (const r of lost) {
    const once = ONCE.has(r.name);
    const out = once || r.starts >= JOURNAL.maxStarts;
    const moved = await db.queueJob
      .updateMany({
        where: { id: r.id, status: "running", leaseUntil: r.leaseUntil },
        data: out
          ? { status: "failed", doneAt: new Date(now), leaseUntil: null, lastError: once ? "Its runner stopped (restart). This job is never run twice." : "Its runner stopped (restart) too many times." }
          : { status: "waiting", runAt: new Date(now), leaseUntil: null, lastError: "Its runner stopped (restart); started again.", data: replayJson(r.name, r.data) },
      })
      .catch(() => null);
    if (!out || !moved?.count) continue;
    console.warn(JSON.stringify({ evt: "queue.job_failed", job: r.id, error: "lease lost" }));
    await gaveUp(r.name, r.data);
  }
  // Held rows are left out in the query, not after it: a batch full of rows this process already holds must not hide
  // the ones it does not.
  const rows = await db.queueJob.findMany({
    where: { status: "waiting", runAt: { lte: new Date(now + JOURNAL.horizonMs) }, ...(held.size ? { id: { notIn: [...held] } } : {}) },
    orderBy: { runAt: "asc" },
    select: { id: true, name: true, data: true, runAt: true, key: true },
    take: JOURNAL.batch,
  });
  const out: JournalRow[] = [];
  for (const r of rows) {
    if (held.has(r.id)) continue;
    let data: unknown = {};
    try {
      data = JSON.parse(r.data);
    } catch {
      await db.queueJob.updateMany({ where: { id: r.id, status: "waiting" }, data: { status: "failed", doneAt: new Date(now), lastError: "Unreadable payload." } }).catch(() => {});
      continue;
    }
    out.push({ id: r.id, name: r.name as JobName, data, runAt: r.runAt, key: r.key });
  }
  return out;
}

/** Drop old finished rows. Returns how many went. */
export async function prune(now = Date.now()) {
  const a = await db.queueJob.deleteMany({ where: { status: "done", doneAt: { lt: new Date(now - JOURNAL.keepDoneMs) } } });
  const b = await db.queueJob.deleteMany({ where: { status: "failed", doneAt: { lt: new Date(now - JOURNAL.keepFailedMs) } } });
  const c = await db.postTargetAttempt.deleteMany({ where: { createdAt: { lt: new Date(now - JOURNAL.keepAttemptsMs) } } });
  return a.count + b.count + c.count;
}

/** System Health: what waits, what runs, the oldest overdue wait, the dead in the last day. */
export async function journalStats(now = Date.now()) {
  const [waiting, running, overdue, failedDay, oldest] = await Promise.all([
    db.queueJob.count({ where: { status: "waiting" } }),
    db.queueJob.count({ where: { status: "running" } }),
    db.queueJob.count({ where: { status: "waiting", runAt: { lt: new Date(now - 60_000) } } }),
    db.queueJob.count({ where: { status: "failed", doneAt: { gte: new Date(now - 86_400_000) } } }),
    db.queueJob.findFirst({ where: { status: "waiting", runAt: { lt: new Date(now) } }, orderBy: { runAt: "asc" }, select: { runAt: true, name: true } }),
  ]);
  return { waiting, running, overdue, failedDay, oldestOverdueMs: oldest ? now - oldest.runAt.getTime() : 0, oldestName: oldest?.name ?? null };
}
