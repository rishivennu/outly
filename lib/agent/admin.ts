import "server-only";
import { db } from "../db";
import { cached } from "../cache";
import { adminEmail } from "../admin/privacy";
import type { AdminRole } from "../admin/perms";
import { agentConfig, type AgentConfig } from "./config";
import { groupReasons, platformsOfInput, tally, windowStart, type AgentAdminView, type AgentWindow } from "./admin-core";

/**
 * R1410 Admin > Agent: aggregates only. Every query here selects counts, statuses, ids, error strings (clipped and
 * scrubbed in admin-core) and cost. AgentInboxItem.draft / replyText, AgentMessage, AgentRun.instruction and step
 * inputs or outputs are never sent to the page; a step input is read only to pull out its platform name.
 */
const ACTIVE_RUN = ["planning", "queued", "running", "awaiting_info", "awaiting_approval"];
const DECIDED = ["approved", "rejected", "changes_requested", "executed"];
const OWNER_CAP = 1000;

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
