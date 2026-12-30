import "server-only";
import { db } from "../db";
import { dispatchRender, settleJob } from "./jobs";
import { inLane } from "./render";
import { RENDER_ATTEMPTS_MAX, RENDER_STALL_MS } from "./settings-core";
import { renderer } from "./tools";
import { hostMode, isWorkerProcess, requestWorker, workerState } from "./worker";

const BATCH = 20;

/**
 * R1361: restart safety for the server render, on every sweep tick (a few indexed reads when nothing is wrong). The
 * render line lives in the web process, so a deploy or a crash drops it:
 *  - a clip "rendering" with no heartbeat for RENDER_STALL_MS goes back in the queue, up to RENDER_ATTEMPTS_MAX
 *    attempts, then fails in plain words;
 *  - a clip waiting for a render ("pending" + "queued") that no line holds is queued again;
 *  - a job still in the render stage whose clips have all settled moves on to review.
 * Every change is a conditional update on the heartbeat it read, so two sweeps act once. Only server phases count
 * as a server render: a render in the creator's tab (phase null) is the tab's business. With rendering off
 * (CLIPPER_RENDER_MODE, or no ffmpeg) nothing is queued: every clip still waiting fails with a plain reason, so none
 * is left pending forever and its job moves on to review.
 */
const SERVER_PHASES = ["analysing", "rendering", "uploading"];
const OFF_REASON = "This server does not render clips right now. Export the clip from this tab instead.";
export async function sweepRenders(now = new Date()) {
  const cutoff = new Date(now.getTime() - RENDER_STALL_MS);
  const can = (await renderer()) === "server";
  let requeued = 0;
  let failed = 0;
  const stale = await db.generatedClip.findMany({
    where: { renderStatus: "rendering", renderPhase: { in: SERVER_PHASES }, OR: [{ renderHeartbeatAt: { lt: cutoff } }, { renderHeartbeatAt: null, updatedAt: { lt: cutoff } }] },
    select: { id: true, renderHeartbeatAt: true, renderAttempts: true, jobId: true, ownerId: true },
    take: BATCH,
  });
  for (const c of stale) {
    if (inLane(c.id)) continue;
    const give = !can || c.renderAttempts >= RENDER_ATTEMPTS_MAX;
    const won = await db.generatedClip.updateMany({
      where: { id: c.id, renderStatus: "rendering", renderHeartbeatAt: c.renderHeartbeatAt },
      data: give
        ? { renderStatus: "failed", renderPhase: null, renderError: can ? `The render stopped ${c.renderAttempts} times before finishing. Try it again.` : OFF_REASON }
        : { renderStatus: "pending", renderPhase: "queued", renderProgress: 0, renderHeartbeatAt: now },
    });
    if (!won.count) continue;
    await db.clipEvent.create({ data: { jobId: c.jobId, clipId: c.id, ownerId: c.ownerId, type: give ? "render_failed" : "render_requeued", data: JSON.stringify({ reason: "no heartbeat", attempts: c.renderAttempts }) } }).catch(() => {});
    if (give) {
      failed++;
      await import("../notify-moments").then((m) => m.clipSettled(c.jobId, c.ownerId)).catch(() => {}); // R1623
    } else {
      await dispatchRender(c.id);
      requeued++;
    }
  }
  const lost = await db.generatedClip.findMany({
    where: { renderStatus: "pending", renderPhase: "queued", status: { not: "discarded" }, deletedAt: null, OR: [{ renderHeartbeatAt: { lt: cutoff } }, { renderHeartbeatAt: null }] },
    select: { id: true, renderHeartbeatAt: true },
    take: BATCH,
  });
  for (const c of lost) {
    if (inLane(c.id)) continue;
    const won = await db.generatedClip.updateMany({
      where: { id: c.id, renderStatus: "pending", renderPhase: "queued", renderHeartbeatAt: c.renderHeartbeatAt },
      data: can ? { renderHeartbeatAt: now } : { renderStatus: "failed", renderPhase: null, renderError: OFF_REASON },
    });
    if (!won.count) continue;
    if (can) {
      await dispatchRender(c.id);
      requeued++;
    } else failed++;
  }
  const jobs = await db.clipJob.findMany({ where: { status: "running", stage: "render", OR: [{ heartbeatAt: { lt: cutoff } }, { heartbeatAt: null }] }, select: { id: true, ownerId: true }, take: 10 });
  let moved = 0;
  for (const j of jobs) if (await settleJob(j.ownerId, j.id).catch(() => false)) moved++;
  // R1366 job mode: renders happen on the worker job, never here. Clips waiting and no worker on its way: ask for one
  // (requestWorker applies the caps; a capped start is asked for again on the next tick).
  let worker: string | null = null;
  if (can && hostMode() === "job" && !isWorkerProcess()) {
    const waiting = await db.generatedClip.count({ where: { renderStatus: "pending", renderPhase: "queued", status: { not: "discarded" }, deletedAt: null } });
    if (waiting) {
      const w = await workerState();
      worker = w.worker === "idle" ? (await requestWorker("sweep")).state : w.worker;
    }
  }
  return { requeued, failed, moved, worker };
}
