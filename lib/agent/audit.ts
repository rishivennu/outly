import "server-only";
import { db } from "../db";
import type { EventActor, EventLevel } from "./types";
import type { EventView } from "./views";

export type AgentEventInput = {
  runId?: string | null;
  stepId?: string | null;
  actorId?: string | null;
  actor: EventActor;
  type: string;
  level?: EventLevel;
  /** Plain words. Never message bodies, prompts, tokens or raw platform errors. */
  summary: string;
  data?: Record<string, unknown>;
};

const SUMMARY_MAX = 300;
const DATA_MAX = 2000;

/** Appends one audit/timeline event. Never throws: losing a log line must never stop the work it describes. */
export async function agentEvent(ownerId: string, e: AgentEventInput): Promise<void> {
  try {
    let data: string | null = null;
    if (e.data) {
      const s = JSON.stringify(e.data);
      data = s.length > DATA_MAX ? JSON.stringify({ truncated: true }) : s;
    }
    await db.agentEvent.create({
      data: {
        ownerId,
        runId: e.runId ?? null,
        stepId: e.stepId ?? null,
        actorId: e.actorId ?? null,
        actor: e.actor,
        type: e.type.slice(0, 60),
        level: e.level ?? "info",
        summary: e.summary.replace(/\s+/g, " ").trim().slice(0, SUMMARY_MAX),
        data,
      },
    });
  } catch (err) {
    console.error("[agent] event not recorded", (err as Error).message);
  }
}

export function eventView(r: { id: string; createdAt: Date; actor: string; type: string; level: string; summary: string; runId: string | null; stepId: string | null }): EventView {
  return {
    id: r.id,
    at: r.createdAt.toISOString(),
    actor: r.actor as EventView["actor"],
    type: r.type,
    level: r.level as EventView["level"],
    summary: r.summary,
    runId: r.runId,
    stepId: r.stepId,
  };
}

/** Newest first. `next` is the cursor for the page after this one. */
export async function listEvents(ownerId: string, opts: { cursor?: string | null; runId?: string | null; take?: number } = {}): Promise<{ events: EventView[]; next: string | null }> {
  const take = Math.min(Math.max(opts.take ?? 20, 1), 50);
  const where = { ownerId, ...(opts.runId ? { runId: opts.runId } : {}) };
  let cursor: { createdAt: Date; id: string } | null = null;
  if (opts.cursor) {
    const c = await db.agentEvent.findFirst({ where: { id: opts.cursor, ownerId }, select: { id: true, createdAt: true } });
    if (c) cursor = c;
  }
  const rows = await db.agentEvent.findMany({
    where: cursor ? { ...where, OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: take + 1,
    select: { id: true, createdAt: true, actor: true, type: true, level: true, summary: true, runId: true, stepId: true },
  });
  const page = rows.slice(0, take);
  return { events: page.map(eventView), next: rows.length > take ? page[page.length - 1].id : null };
}
