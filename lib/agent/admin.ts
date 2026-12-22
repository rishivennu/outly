import "server-only";
import { db } from "../db";
import { cached } from "../cache";
import { adminEmail } from "../admin/privacy";
import type { AdminRole } from "../admin/perms";
import { agentConfig, type AgentConfig } from "./config";
import { tailWindow } from "./usage";
import { PLAN_STAGES, avgSeconds, clipReason, groupReasons, platformsOfInput, rate, tally, toolsOfPlan, windowStart, type AgentAdminView, type AgentTasksAdmin, type AgentWindow } from "./admin-core";

/**
 * R1410 Admin > Agent: aggregates only. Every query here selects counts, statuses, ids, error strings (clipped and
 * scrubbed in admin-core) and cost. AgentInboxItem.draft / replyText, AgentMessage, AgentRun.instruction and step
 * inputs or outputs are never sent to the page; a step input is read only to pull out its platform name.
 * R1565: the same holds for tasks on existing posts: AgentTask.objective / question / entities / result and every
 * AgentOperationChange.before / after (captions, titles) are never selected here.
 */
const ACTIVE_RUN = ["planning", "queued", "running", "awaiting_info", "awaiting_approval"];
const DECIDED = ["approved", "rejected", "changes_requested", "executed"];
const OWNER_CAP = 1000;
const TASK_SAMPLE = 1000;
const TRACE_ROWS = 30;

/** Cached per window + role (the role decides email masking). The global switch is read fresh by agentAdminConfig. */
export const overviewCacheKey = (window: AgentWindow, role: AdminRole) => `agent:admin:overview:${window}:${role}`;
export const OVERVIEW_TTL_MS = 30_000;

export function agentAdminOverview(window: AgentWindow, role: AdminRole, now = new Date()): Promise<AgentAdminView> {
  return cached(overviewCacheKey(window, role), OVERVIEW_TTL_MS, () => overviewNow(window, role, now));
}

/**
 * Queries go out in batches of at most 4, one batch after the other: the pool has 5 connections (Render), and a
 * wide fan-out here would make every other request wait behind the admin page.
 */
async function overviewNow(window: AgentWindow, role: AdminRole, now: Date): Promise<AgentAdminView> {
  const from = windowStart(window, now);
  const [runsByStatus, activeRuns, aiCalls, activeOwners] = await Promise.all([
    db.agentRun.groupBy({ by: ["status"], where: { createdAt: { gte: from } }, _count: { _all: true } }),
    db.agentRun.count({ where: { status: { in: ACTIVE_RUN } } }),
    db.agentRun.aggregate({ where: { createdAt: { gte: from } }, _sum: { aiCalls: true } }),
    db.agentRun.groupBy({ by: ["ownerId"], where: { createdAt: { gte: from } }, take: OWNER_CAP, orderBy: { ownerId: "asc" } }),
  ]);
  const [stepsByOutcome, stepsByStatus, errorRows, failedInputs] = await Promise.all([
    db.agentStep.groupBy({ by: ["outcome"], where: { updatedAt: { gte: from } }, _count: { _all: true } }),
    db.agentStep.groupBy({ by: ["status"], where: { updatedAt: { gte: from } }, _count: { _all: true } }),
    db.agentStep.groupBy({ by: ["error"], where: { updatedAt: { gte: from }, status: { in: ["failed", "blocked"] } }, _count: { _all: true }, orderBy: { _count: { error: "desc" } }, take: 50 }),
    db.agentStep.findMany({ where: { updatedAt: { gte: from }, status: "failed" }, select: { input: true }, orderBy: { updatedAt: "desc" }, take: 200 }),
  ]);
  const [pending, decided, expired, approvalsByKind] = await Promise.all([
    db.agentApproval.count({ where: { status: "pending" } }),
    db.agentApproval.count({ where: { status: { in: DECIDED }, decidedAt: { gte: from } } }),
    db.agentApproval.count({ where: { status: "expired", updatedAt: { gte: from } } }),
    db.agentApproval.groupBy({ by: ["kind"], where: { createdAt: { gte: from } }, _count: { _all: true } }),
  ]);
  const [escalations, stoppedNow, stoppedInWindow, stopEvents] = await Promise.all([
    db.agentApproval.count({ where: { kind: "escalation", createdAt: { gte: from } } }),
    db.agentSettings.count({ where: { stoppedAt: { not: null } } }),
    db.agentSettings.count({ where: { stoppedAt: { gte: from } } }),
    db.agentEvent.count({ where: { type: "agent_stopped", createdAt: { gte: from } } }),
  ]);
  const [automatic, replied, inboxFailed, costRows] = await Promise.all([
    db.featureUse.count({ where: { feature: "agent_reply", createdAt: { gte: from } } }),
    db.agentInboxItem.count({ where: { status: "replied", repliedAt: { gte: from } } }),
    db.agentInboxItem.groupBy({ by: ["platform"], where: { status: "failed", updatedAt: { gte: from } }, _count: { _all: true } }),
    db.costEvent.groupBy({ by: ["provider"], where: { feature: "agent", at: { gte: from } }, _sum: { inrMinor: true }, _count: { _all: true } }),
  ]);
  const [enabled, withSettings, top] = await Promise.all([
    db.agentSettings.count({ where: { enabled: true, stoppedAt: null } }),
    db.agentSettings.count(),
    db.agentRun.groupBy({ by: ["ownerId"], where: { createdAt: { gte: from } }, _count: { _all: true }, orderBy: { _count: { ownerId: "desc" } }, take: 10 }),
  ]);

  const ids = top.map((t) => t.ownerId);
  const [users, failedByOwner] = ids.length
    ? await Promise.all([
        db.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } }),
        db.agentRun.groupBy({ by: ["ownerId"], where: { ownerId: { in: ids }, createdAt: { gte: from }, status: "failed" }, _count: { _all: true } }),
      ])
    : [[], []];

  const stepPlatforms = failedInputs.flatMap((s) => platformsOfInput(s.input).map((key) => ({ key, count: 1 })));
  const byProvider = costRows.map((c) => ({ provider: c.provider, inrMinor: Math.round((c._sum.inrMinor ?? 0) * 100) / 100, events: c._count._all })).sort((a, b) => b.inrMinor - a.inrMinor);
  const runsTally = tally(runsByStatus.map((r) => ({ key: r.status, count: r._count._all })));
  const stepTally = tally(stepsByOutcome.map((r) => ({ key: r.outcome ?? "none", count: r._count._all })));

  return {
    window,
    from: from.toISOString(),
    to: now.toISOString(),
    runs: { total: runsTally.reduce((a, r) => a + r.count, 0), byStatus: runsTally, active: activeRuns },
    steps: { total: stepTally.reduce((a, r) => a + r.count, 0), byOutcome: stepTally, byStatus: tally(stepsByStatus.map((r) => ({ key: r.status, count: r._count._all }))) },
    failures: groupReasons(errorRows.map((r) => ({ error: r.error, count: r._count._all }))),
    approvals: { pending, decided, expired, byKind: tally(approvalsByKind.map((r) => ({ key: r.kind, count: r._count._all }))) },
    stops: { stoppedNow, stoppedInWindow, stopEvents },
    replies: { automatic, replied, escalations, failed: inboxFailed.reduce((a, r) => a + r._count._all, 0) },
    platformErrors: tally([...inboxFailed.map((r) => ({ key: r.platform, count: r._count._all })), ...stepPlatforms]),
    ai: { calls: aiCalls._sum.aiCalls ?? 0, costInrMinor: Math.round(byProvider.reduce((a, p) => a + p.inrMinor, 0) * 100) / 100, costEvents: byProvider.reduce((a, p) => a + p.events, 0), byProvider },
    owners: { enabled, withSettings, active: activeOwners.length },
    topOwners: top.map((t) => ({
      id: t.ownerId,
      email: adminEmail(users.find((u) => u.id === t.ownerId)?.email, role),
      runs: t._count._all,
      failed: failedByOwner.find((f) => f.ownerId === t.ownerId)?._count._all ?? 0,
    })),
    tasks: await tasksAdmin(from, role),
  };
}

/**
 * R1565: tasks on existing posts in the window. Same rule as above: at most 4 queries at a time, and only columns
 * that hold no creator content.
 */
async function tasksAdmin(from: Date, role: AdminRole): Promise<AgentTasksAdmin> {
  const inWindow = { createdAt: { gte: from } };
  const [byStatus, byIntent, sums, clarified] = await Promise.all([
    db.agentTask.groupBy({ by: ["status"], where: inWindow, _count: { _all: true } }),
    db.agentTask.groupBy({ by: ["intent"], where: inWindow, _count: { _all: true } }),
    db.agentTask.aggregate({ where: inWindow, _sum: { aiCalls: true, tokensIn: true, tokensOut: true, costInrMinor: true }, _count: { _all: true } }),
    db.agentTask.count({ where: { ...inWindow, clarifications: { gt: 0 } } }),
  ]);
  const [bySource, sample, opsByStatus, opsByKind] = await Promise.all([
    db.agentTask.groupBy({ by: ["source"], where: inWindow, _count: { _all: true } }),
    db.agentTask.findMany({ where: inWindow, select: { plan: true, createdAt: true, finishedAt: true }, orderBy: { createdAt: "desc" }, take: TASK_SAMPLE }),
    db.agentOperation.groupBy({ by: ["status"], where: inWindow, _count: { _all: true } }),
    db.agentOperation.groupBy({ by: ["kind"], where: inWindow, _count: { _all: true } }),
  ]);
  const [approved, declined, opSums, undone] = await Promise.all([
    db.agentOperation.count({ where: { ...inWindow, approvedAt: { not: null } } }),
    db.agentOperation.count({ where: { ...inWindow, approvedAt: null, status: { in: ["cancelled", "superseded"] } } }),
    db.agentOperation.aggregate({ where: inWindow, _sum: { changed: true, failed: true }, _count: { _all: true } }),
    db.agentOperation.count({ where: { undoneAt: { gte: from } } }),
  ]);
  const [autoRun, failReasons, rows] = await Promise.all([
    db.agentOperation.count({ where: { ...inWindow, autoApproved: true } }),
    db.agentOperationChange.groupBy({ by: ["reason"], where: { ...inWindow, status: "failed" }, _count: { _all: true }, orderBy: { _count: { reason: "desc" } }, take: 50 }),
    db.agentTask.findMany({
      where: inWindow,
      orderBy: { createdAt: "desc" },
      take: TRACE_ROWS,
      select: { id: true, ownerId: true, intent: true, status: true, source: true, plan: true, turns: true, clarifications: true, aiCalls: true, tokensIn: true, tokensOut: true, costInrMinor: true, meterTo: true, error: true, operationId: true, createdAt: true, finishedAt: true },
    }),
  ]);
  const opIds = rows.map((r) => r.operationId).filter((x): x is string => !!x);
  const ownerIds = [...new Set(rows.map((r) => r.ownerId))];
  // R1568: a model call booked just after its turn ended (lib/agent/usage.ts): read for the listed tasks in one query.
  const tails = rows.flatMap((r) => (r.meterTo ? [{ id: r.id, ownerId: r.ownerId, ...tailWindow(r.meterTo) }] : []));
  const [ops, users, late] = await Promise.all([
    opIds.length ? db.agentOperation.findMany({ where: { id: { in: opIds } }, select: { id: true, kind: true, status: true, risk: true, matched: true, changed: true, already: true, skipped: true, flagged: true, failed: true, undoneAt: true, autoApproved: true } }) : [],
    ownerIds.length ? db.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, email: true } }) : [],
    tails.length
      ? db.costEvent.findMany({ where: { feature: "agent", category: "ai", OR: tails.map((w) => ({ userId: w.ownerId, at: { gte: w.from, lte: w.to } })) }, select: { userId: true, at: true, unit: true, units: true, inrMinor: true }, take: 2000 })
      : [],
  ]);
  const costOf = new Map<string, { tokensIn: number; tokensOut: number; inrMinor: number }>();
  for (const w of tails) {
    const c = { tokensIn: 0, tokensOut: 0, inrMinor: 0 };
    for (const ev of late) {
      if (ev.userId !== w.ownerId || ev.at < w.from || ev.at > w.to) continue;
      if (ev.unit === "token-in") c.tokensIn += ev.units;
      else if (ev.unit === "token-out") c.tokensOut += ev.units;
      c.inrMinor += ev.inrMinor;
    }
    costOf.set(w.id, c);
  }
  const lateSum = [...costOf.values()].reduce((a, c) => ({ tokensIn: a.tokensIn + c.tokensIn, tokensOut: a.tokensOut + c.tokensOut, inrMinor: a.inrMinor + c.inrMinor }), { tokensIn: 0, tokensOut: 0, inrMinor: 0 });

  const total = sums._count._all;
  const tools = sample.flatMap((t) => toolsOfPlan(t.plan).filter((n) => !PLAN_STAGES.has(n)).map((key) => ({ key, count: 1 })));
  return {
    total,
    byStatus: tally(byStatus.map((r) => ({ key: r.status, count: r._count._all }))),
    byIntent: tally(byIntent.map((r) => ({ key: r.intent || "not understood", count: r._count._all }))),
    bySource: tally(bySource.map((r) => ({ key: r.source, count: r._count._all }))),
    clarified,
    clarificationRate: rate(clarified, total),
    avgSeconds: avgSeconds(sample),
    aiCalls: sums._sum.aiCalls ?? 0,
    tokensIn: Math.round((sums._sum.tokensIn ?? 0) + lateSum.tokensIn),
    tokensOut: Math.round((sums._sum.tokensOut ?? 0) + lateSum.tokensOut),
    costInrMinor: (sums._sum.costInrMinor ?? 0) + lateSum.inrMinor,
    topTools: tally(tools).slice(0, 12),
    operations: {
      total: opSums._count._all,
      byStatus: tally(opsByStatus.map((r) => ({ key: r.status, count: r._count._all }))),
      byKind: tally(opsByKind.map((r) => ({ key: r.kind, count: r._count._all }))),
      approved,
      declined,
      approvalRate: rate(approved, approved + declined),
      changed: opSums._sum.changed ?? 0,
      failed: opSums._sum.failed ?? 0,
      undone,
      auto: autoRun,
    },
    toolFailures: groupReasons(failReasons.map((r) => ({ error: r.reason, count: r._count._all }))),
    trace: rows.map((r) => {
      const op = ops.find((o) => o.id === r.operationId);
      return {
        id: r.id,
        owner: adminEmail(users.find((u) => u.id === r.ownerId)?.email, role),
        intent: r.intent || "not understood",
        status: r.status,
        source: r.source,
        tools: toolsOfPlan(r.plan),
        turns: r.turns,
        clarifications: r.clarifications,
        aiCalls: r.aiCalls,
        tokensIn: Math.round(r.tokensIn + (costOf.get(r.id)?.tokensIn ?? 0)),
        tokensOut: Math.round(r.tokensOut + (costOf.get(r.id)?.tokensOut ?? 0)),
        costInrMinor: r.costInrMinor + (costOf.get(r.id)?.inrMinor ?? 0),
        seconds: avgSeconds([r]),
        operation: op ? { kind: op.kind, status: op.status, risk: op.risk, matched: op.matched, changed: op.changed, already: op.already, skipped: op.skipped, flagged: op.flagged, failed: op.failed, undone: !!op.undoneAt, auto: op.autoApproved } : null,
        error: r.error ? clipReason(r.error) : null,
        createdAt: r.createdAt.toISOString(),
      };
    }),
  };
}

export const AGENT_AUDIT_ID = "agent";

/** The global switch plus who changed it last (from the admin audit log). */
export async function agentAdminConfig(): Promise<{ config: AgentConfig; changedAt: string | null; changedBy: string | null }> {
  const [config, last] = await Promise.all([
    agentConfig(),
    db.auditLog.findFirst({ where: { targetType: "config", targetId: AGENT_AUDIT_ID }, orderBy: { createdAt: "desc" }, select: { actor: true, createdAt: true } }),
  ]);
  return { config, changedAt: last?.createdAt.toISOString() ?? null, changedBy: last?.actor ?? null };
}
