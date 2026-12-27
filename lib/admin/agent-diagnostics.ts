import "server-only";
import { db } from "../db";
import { adminEmail } from "./privacy";
import type { AdminRole } from "./perms";
import { AGENT_LOG_STAGES, type AgentLogStage } from "../agent/contract";
import { isCorrelationId, redactData, redactText } from "../agent/redact-core";
import { windowStart, type AgentWindow } from "../agent/admin-core";

/**
 * R1595 Admin > Agent > Diagnostics: router v2 turns, one per correlation id, with what each stage logged (route
 * output, state before and after, service calls, counts, outcome). Everything shown is redacted again on read, so a
 * row written before redaction existed still shows no caption, token, email or phone number.
 */

export type DiagEvent = { at: string; stage: AgentLogStage | "other"; type: string; level: string; summary: string; data: Record<string, unknown> | null };
export type DiagTurn = {
  correlationId: string;
  ownerId: string;
  owner: string;
  startedAt: string;
  endedAt: string;
  ms: number;
  route: Record<string, unknown> | null;
  stateBefore: unknown;
  stateAfter: unknown;
  services: Record<string, unknown>[];
  counts: Record<string, number>;
  outcome: Record<string, unknown> | null;
  errors: number;
  events: DiagEvent[];
};

type Row = { id: string; ownerId: string; createdAt: Date; type: string; level: string; summary: string; data: string | null; correlationId: string | null };

export const stageOf = (type: string): AgentLogStage | "other" => {
  const s = type.startsWith("v2.") ? type.slice(3) : type;
  return (AGENT_LOG_STAGES as readonly string[]).includes(s) ? (s as AgentLogStage) : "other";
};

function parse(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? redactData(v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const cidOf = (r: Pick<Row, "correlationId" | "data">): string | null => {
  if (isCorrelationId(r.correlationId)) return r.correlationId;
  const m = r.data?.match(/"cid":"([A-Za-z0-9_-]{8,64})"/);
  return m ? m[1]! : null;
};

const numbers = (o: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  return out;
};

/** Events (any order) into turns, newest turn first, each turn's events oldest first. Pure: the tests call it directly. */
export function turnsOf(rows: Row[], emailOf: (ownerId: string) => string = () => ""): DiagTurn[] {
  const by = new Map<string, Row[]>();
  for (const r of rows) {
    const cid = cidOf(r);
    if (!cid) continue;
    const list = by.get(cid) ?? [];
    list.push(r);
    by.set(cid, list);
  }
  const turns: DiagTurn[] = [];
  for (const [cid, list] of by) {
    list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
    const events: DiagEvent[] = list.map((r) => ({ at: r.createdAt.toISOString(), stage: stageOf(r.type), type: r.type, level: r.level, summary: redactText(r.summary), data: parse(r.data) }));
    const first = (s: AgentLogStage) => events.find((e) => e.stage === s)?.data ?? null;
    const last = (s: AgentLogStage) => [...events].reverse().find((e) => e.stage === s)?.data ?? null;
    const state = events.filter((e) => e.stage === "state").map((e) => e.data ?? {});
    const outcome = last("outcome");
    const counts: Record<string, number> = {};
    for (const e of events) if (e.stage === "service" || e.stage === "outcome") Object.assign(counts, numbers(e.data?.counts ?? (e.stage === "outcome" ? e.data : null)));
    delete counts.ms;
    const start = list[0]!.createdAt;
    const end = list[list.length - 1]!.createdAt;
    turns.push({
      correlationId: cid,
      ownerId: list[0]!.ownerId,
      owner: emailOf(list[0]!.ownerId),
      startedAt: start.toISOString(),
      endedAt: end.toISOString(),
      ms: end.getTime() - start.getTime(),
      route: first("route"),
      stateBefore: state.length ? (state[0]!.before ?? null) : null,
      stateAfter: state.length ? (state[state.length - 1]!.after ?? null) : null,
      services: events.filter((e) => e.stage === "service").map((e) => e.data ?? {}),
      counts,
      outcome,
      errors: events.filter((e) => e.level === "error" || e.level === "warn").length,
      events,
    });
  }
  return turns.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
}

export const SCAN = 1_000;
export const TURNS_MAX = 30;

/** The latest turns in the window (or one turn, or one owner's). Reads at most 1,000 events. */
export async function agentDiagnostics(o: { window: AgentWindow; role: AdminRole; correlationId?: string | null; ownerId?: string | null; now?: Date }): Promise<{ turns: DiagTurn[]; scanned: number; capped: boolean; from: string }> {
  const from = windowStart(o.window, o.now ?? new Date());
  const cid = isCorrelationId(o.correlationId) ? o.correlationId : null;
  const owner = o.ownerId && /^[A-Za-z0-9_-]{8,64}$/.test(o.ownerId) ? o.ownerId : null;
  const rows = await db.agentEvent.findMany({
    where: {
      createdAt: { gte: from },
      ...(owner ? { ownerId: owner } : {}),
      ...(cid ? { OR: [{ correlationId: cid }, { data: { contains: `"cid":"${cid}"` } }] } : { OR: [{ correlationId: { not: null } }, { type: { startsWith: "v2." } }] }),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: SCAN,
    select: { id: true, ownerId: true, createdAt: true, type: true, level: true, summary: true, data: true, correlationId: true },
  });
  const ids = [...new Set(rows.map((r) => r.ownerId))];
  const users = ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } }) : [];
  const mail = new Map(users.map((u) => [u.id, adminEmail(u.email, o.role)]));
  return { turns: turnsOf(rows, (id) => mail.get(id) ?? "").slice(0, TURNS_MAX), scanned: rows.length, capped: rows.length >= SCAN, from: from.toISOString() };
}
