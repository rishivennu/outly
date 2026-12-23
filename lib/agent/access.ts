import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import type { WorkspaceRole } from "../team/roles";
import { canDecide } from "./approval-core";
import { agentConfig } from "./config";
import { getAgentSettings } from "./settings";
import { agentLimits, countReplies, countRuns } from "./usage";
import type { AgentSettingsView } from "./types";
import type { AccessCode, AccessView } from "./views";

type Gate = { ok: boolean; code: AccessCode; reason: string | null };

const REASON: Record<Exclude<AccessCode, "ok">, string> = {
  suspended: "Your account is on hold, so the agent can't act. Contact support to restore it.",
  admin_off: "The Outlly Agent is switched off for everyone right now. Your drafts and posts are safe.",
  not_on_plan: "The Outlly Agent isn't part of your plan. Upgrade in Billing to turn it on.",
  stopped: "The agent is stopped. Reactivate it to let it work again.",
  disabled: "The agent is switched off in its settings.",
  runs_used_up: "You've used all agent tasks on your plan this month. They come back on the 1st.",
};

const STATUS: Record<Exclude<AccessCode, "ok">, [number, string]> = {
  suspended: [403, "ACCOUNT_SUSPENDED"],
  admin_off: [503, "AGENT_OFF"],
  not_on_plan: [402, "AGENT_NOT_ON_PLAN"],
  stopped: [423, "AGENT_STOPPED"],
  disabled: [409, "AGENT_DISABLED"],
  runs_used_up: [402, "AGENT_RUNS_USED_UP"],
};

async function gate(ownerId: string, settings?: AgentSettingsView) {
  const [user, cfg, limits, s] = await Promise.all([
    db.user.findUnique({ where: { id: ownerId }, select: { suspendedAt: true } }),
    agentConfig(),
    agentLimits(ownerId),
    settings ? Promise.resolve(settings) : getAgentSettings(ownerId),
  ]);
  let code: AccessCode = "ok";
  if (!user || user.suspendedAt) code = "suspended";
  else if (!cfg.enabled) code = "admin_off";
  else if (!limits.perk || limits.runsLimit <= 0) code = "not_on_plan";
  else if (s.stoppedAt) code = "stopped";
  else if (!s.enabled) code = "disabled";
  return { code, limits, settings: s, cfg };
}

const reasonFor = (code: AccessCode, planName: string) =>
  code === "ok" ? null : code === "not_on_plan" ? `The Outlly Agent isn't part of ${planName}. Upgrade in Billing to turn it on.` : REASON[code];

/** Everything the page needs to know about whether the agent can work, for whom, and how much is left. */
export async function agentAccess(ownerId: string, role: WorkspaceRole): Promise<AccessView> {
  const g = await gate(ownerId);
  const [runsUsed, repliesUsed] = await Promise.all([countRuns(ownerId), countReplies(ownerId)]);
  let code: AccessCode = g.code;
  if (code === "ok" && runsUsed >= g.limits.runsLimit) code = "runs_used_up";
  return {
    ok: code === "ok",
    code,
    reason: reasonFor(code, g.limits.planName),
    runsLimit: g.limits.perk ? g.limits.runsLimit : 0,
    runsUsed,
    repliesLimit: g.limits.repliesLimit,
    repliesUsed,
    aiOn: g.limits.aiOn,
    role,
    canDecide: canDecide(role),
    autopilot: g.cfg.autopilot,
  };
}

/**
 * Throws the HttpError for the first gate that is shut. `newRun` (default) also checks this month's task count;
 * decisions on runs that already exist pass that one.
 * R1572 `talk`: a turn that only reads, asks or stores a preview for a later yes. Pausing the agent (the emergency
 * stop) or switching it off holds what it DOES, not the conversation, so those two pass; every other gate holds.
 */
export async function assertAgentAccess(ownerId: string, _role: WorkspaceRole, opts: { newRun?: boolean; talk?: boolean } = {}): Promise<void> {
  const g = await gate(ownerId);
  let code: AccessCode = g.code;
  if (opts.talk && (code === "stopped" || code === "disabled")) return;
  if (code === "ok" && opts.newRun !== false && (await countRuns(ownerId)) >= g.limits.runsLimit) code = "runs_used_up";
  if (code === "ok") return;
  const [status, err] = STATUS[code];
  const extra = code === "not_on_plan" || code === "runs_used_up" ? { feature: "agent", upgrade: "/billing" } : undefined;
  throw new HttpError(status, reasonFor(code, g.limits.planName)!, err, extra);
}

/** Background check before every step (no session): suspended, admin switch, plan, stop, settings switch. */
export async function agentGate(ownerId: string, settings?: AgentSettingsView): Promise<Gate> {
  const g = await gate(ownerId, settings);
  return { ok: g.code === "ok", code: g.code, reason: reasonFor(g.code, g.limits.planName) };
}
