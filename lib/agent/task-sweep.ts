import "server-only";
import { db } from "../db";
import { agentEvent } from "./audit";
import { isEditorIntent } from "./editor-intent-core";
import { releaseAgentRun } from "./usage";

/**
 * R1569: closes Editor and lookup tasks that were left in "executing".
 *
 * A change with no stored operation (an Editor change, switching a comment auto-reply off) runs inside the request
 * that carried the yes: the task goes awaiting_approval -> executing, the tool runs, the answer is saved
 * (lib/agent/editor-task.ts approveEditorTask, lib/agent/insight-task.ts approveInsightTask). If the server stops in
 * between, nothing ever takes the task out of "executing": its card keeps asking for progress, the chat treats it
 * as still under way, and an Editor change keeps the month's agent task it reserved. The cron sweep calls this to
 * end such a task in words and give that agent task back.
 *
 * Changes to posts have a stored operation and their own sweep, which carries them on (lib/agent/bulk.ts
 * sweepOperations), so a task with an operation is never touched here.
 */

/** Far longer than a request can run (the routes stop after a minute), so a task this old has no one working on it. */
export const STUCK_TASK_MS = 10 * 60_000;
const BATCH = 20;

/** What the card and the chat's history then say. The tool may or may not have finished, so it says to look. */
export const stuckTaskText = (intent: string): string =>
  isEditorIntent(intent)
    ? "This stopped before I could confirm it finished, so I can't say whether the change was made. Open the project in the Editor to check, then ask again if it wasn't. It does not count as one of this month's agent tasks."
    : "This stopped before I could confirm it finished, so I can't say whether the auto-reply was switched off. Check Auto-replies, then ask again if it is still on.";

const parse = (s: string | null): Record<string, unknown> => {
  try {
    const v = s ? JSON.parse(s) : null;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** One query when nothing is stuck. A task that finishes while this runs is left alone (the update is conditional). */
export async function sweepStuckTasks(now: Date, opts: { olderThanMs?: number } = {}): Promise<{ failed: number }> {
  const before = new Date(now.getTime() - (opts.olderThanMs ?? STUCK_TASK_MS));
  const stuck = await db.agentTask.findMany({
    where: { status: "executing", operationId: null, updatedAt: { lt: before }, OR: [{ intent: { startsWith: "editor_" } }, { intent: { startsWith: "insight_" } }] },
    orderBy: { updatedAt: "asc" },
    take: BATCH,
    select: { id: true, ownerId: true, actorId: true, intent: true, result: true },
  });
  let failed = 0;
  for (const t of stuck) {
    const text = stuckTaskText(t.intent);
    // `onCard`: no chat message carries this, so the card shows it (lib/agent/task.ts TaskView.outcome).
    const result = JSON.stringify({ ...parse(t.result), note: text, onCard: true });
    const done = await db.agentTask.updateMany({ where: { id: t.id, ownerId: t.ownerId, status: "executing", operationId: null, updatedAt: { lt: before } }, data: { status: "failed", error: text, result, finishedAt: now } });
    if (!done.count) continue;
    failed++;
    // The month's agent task an Editor change held (`task:<id>`); a lookup holds none, and then this finds nothing.
    await releaseAgentRun(t.ownerId, `task:${t.id}`).catch((e) => console.error("[agent task] sweep release", e instanceof Error ? e.message : e));
    await agentEvent(t.ownerId, { actorId: t.actorId, actor: "agent", type: "task.failed", level: "warn", summary: "A task stopped part-way and was closed.", data: { taskId: t.id, intent: t.intent, reason: "stuck" } });
  }
  if (failed) console.warn(`[agent task] sweep: closed ${failed} task${failed === 1 ? "" : "s"} left in executing`);
  return { failed };
}
