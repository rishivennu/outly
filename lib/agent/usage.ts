import "server-only";
import { db } from "../db";
import { entitlements, periodKey, monthStart } from "../billing/entitlements";
import { hasPerk } from "../billing/plan-rules";
import { fxToInr } from "../costs/ledger";
import { getConfig } from "../settings";
import { consumeCredit, creditsLeft, refundCredit } from "../billing/topups";
import { normalizeTopups, type TopUpKind } from "../billing/topups-core";
import { zoneParts } from "../retention/core";
import type { UsageView } from "./views";

export const RUN_FEATURE = "agent_run";
export const REPLY_FEATURE = "agent_reply";

export type AgentLimits = { planName: string; perk: boolean; runsLimit: number; repliesLimit: number; aiOn: boolean };

/**
 * Plan.agentRuns / Plan.agentReplies of the owner's live plan (0 = not on the plan). Read from the entitlements object
 * when it carries them, else from the plan row itself, so an older entitlements shape can never open the agent.
 */
export async function agentLimits(ownerId: string): Promise<AgentLimits> {
  const e = await entitlements(ownerId);
  const ext = e as typeof e & { agentRuns?: number; agentReplies?: number };
  let runs = ext.agentRuns;
  let replies = ext.agentReplies;
  if (typeof runs !== "number" || typeof replies !== "number") {
    // R1619: a failed read throws; 0 would tell the creator the agent is not on their plan.
    const plan = await db.plan.findUnique({ where: { slug: e.planSlug }, select: { agentRuns: true, agentReplies: true } });
    runs = typeof runs === "number" ? runs : plan?.agentRuns ?? 0;
    replies = typeof replies === "number" ? replies : plan?.agentReplies ?? 0;
  }
  return { planName: e.planName, perk: hasPerk(e, "agent"), runsLimit: Math.max(0, runs), repliesLimit: Math.max(0, replies), aiOn: e.aiCaptions };
}

const month = (now: Date) => periodKey("month", now);

export const countRuns = (ownerId: string, now = new Date()) => db.featureUse.count({ where: { userId: ownerId, feature: RUN_FEATURE, period: month(now) } });
export const countReplies = (ownerId: string, now = new Date()) => db.featureUse.count({ where: { userId: ownerId, feature: REPLY_FEATURE, period: month(now) } });

/** R1440: this month's automatic replies by who paid for them: the plan's own allowance, or a top-up pack (FeatureUse.topUpId). */
export async function replyCounts(ownerId: string, now = new Date()) {
  const where = { userId: ownerId, feature: REPLY_FEATURE, period: month(now) };
  const [all, byPack] = await Promise.all([db.featureUse.count({ where }), db.featureUse.count({ where: { ...where, topUpId: { not: null } } })]);
  return { all, byPack, byPlan: Math.max(0, all - byPack) };
}

/** `byPack` (R1440): this use was paid from a top-up pack, not the plan's own allowance. */
export type Reservation = { ok: boolean; reason?: string; byPack?: boolean; release(): Promise<void> };
const noop = async () => {};

/**
 * Insert-then-count, like the reply and caption meters: the row is the claim, the same ref is counted once.
 * R1440 `credit`: over the plan's allowance, one unit of that top-up kind pays for this use (FeatureUse.topUpId)
 * and goes back to the pack on release, the same way lib/billing/entitlements.ts spends ai and x packs.
 * Only the plan's own rows count against the plan, so a plan slot that came back (a failed send) is used
 * before another pack unit is.
 */
async function reserve(ownerId: string, feature: string, ref: string, max: number, full: string, now: Date, credit?: TopUpKind): Promise<Reservation> {
  const period = month(now);
  const key = ref.slice(0, 120);
  if (await db.featureUse.findFirst({ where: { userId: ownerId, feature, period, ref: key }, select: { id: true } })) return { ok: true, release: noop };
  let id: string;
  try {
    id = (await db.featureUse.create({ data: { userId: ownerId, feature, period, ref: key }, select: { id: true } })).id;
  } catch {
    // A racing twin inserted the same ref first: it holds the slot for both.
    const had = await db.featureUse.findFirst({ where: { userId: ownerId, feature, period, ref: key }, select: { id: true } });
    return had ? { ok: true, release: noop } : { ok: false, reason: "Couldn't hold a slot. Try again.", release: noop };
  }
  const release = async () => {
    await db.featureUse.deleteMany({ where: { id } }).catch(() => {});
  };
  const n = await db.featureUse.count({ where: { userId: ownerId, feature, period, ...(credit ? { topUpId: null } : {}) } });
  if (n > max) {
    const pack = credit ? await consumeCredit(ownerId, credit, now) : null;
    if (!pack) {
      await release();
      return { ok: false, reason: full, release: noop };
    }
    try {
      await db.featureUse.update({ where: { id }, data: { topUpId: pack } });
    } catch {
      // The row could not be tied to its pack: give both back, never a paid unit counted against the plan.
      await release();
      await refundCredit(pack).catch(() => {});
      return { ok: false, reason: "Couldn't hold a slot. Try again.", release: noop };
    }
    return { ok: true, byPack: true, release: async () => { await release(); await refundCredit(pack); } };
  }
  return { ok: true, release };
}

export const UNAVAILABLE = "I couldn't check that just now.";

const warnUnavailable = (what: string, ownerId: string, e: unknown) =>
  console.warn(JSON.stringify({ evt: "agent.usage", code: "UNAVAILABLE", what, owner: ownerId, error: e instanceof Error ? e.message.slice(0, 200) : String(e) }));

/** R1619: automatic replies left in agent top-up packs (live, unexpired), or null when they could not be read. */
export async function agentReplyCreditsRead(ownerId: string, now = new Date()): Promise<number | null> {
  try {
    return await creditsLeft(ownerId, "agent", now);
  } catch (e) {
    warnUnavailable("reply_credits", ownerId, e);
    return null;
  }
}

/** R1440: automatic replies left in agent top-up packs. Unreadable counts as none, so the autopilot gate drafts instead. */
export const agentReplyCredits = async (ownerId: string, now = new Date()) => (await agentReplyCreditsRead(ownerId, now)) ?? 0;

/** R1440: limit messages offer a pack only when one is on sale. */
async function agentPackOnSale() {
  try {
    const c = normalizeTopups(await getConfig("topups"));
    return c.enabled && c.packs.some((p) => p.kind === "agent");
  } catch {
    return false;
  }
}

export async function reserveAgentRun(ownerId: string, runId: string, now = new Date()): Promise<Reservation> {
  const l = await agentLimits(ownerId);
  if (l.runsLimit <= 0 || !l.perk) return { ok: false, reason: `The Outlly Agent isn't part of ${l.planName}. Upgrade in Billing to turn it on.`, release: noop };
  return reserve(ownerId, RUN_FEATURE, runId, l.runsLimit, `You've used all ${l.runsLimit} agent tasks on ${l.planName} this month. They come back on the 1st.`, now);
}

/** Does this run already hold a monthly slot, in any month? A retry in a new month then costs nothing more. */
export async function holdsAgentRun(ownerId: string, runId: string): Promise<boolean> {
  return !!(await db.featureUse.findFirst({ where: { userId: ownerId, feature: RUN_FEATURE, ref: runId.slice(0, 120) }, select: { id: true } }));
}

/** R1565: gives back the monthly slot an approved change held when nothing was changed in the end. */
export async function releaseAgentRun(ownerId: string, runId: string): Promise<void> {
  const rows = await db.featureUse.findMany({ where: { userId: ownerId, feature: RUN_FEATURE, ref: runId.slice(0, 120) }, select: { id: true, topUpId: true } });
  for (const r of rows) {
    const gone = await db.featureUse.deleteMany({ where: { id: r.id } }).catch(() => ({ count: 0 }));
    if (gone.count && r.topUpId) await refundCredit(r.topUpId).catch(() => {});
  }
}

/** The plan's monthly automatic replies first, then agent top-up packs (R1440). */
export async function reserveAgentReply(ownerId: string, itemId: string, now = new Date()): Promise<Reservation> {
  const l = await agentLimits(ownerId);
  if (!l.perk || l.runsLimit <= 0) return { ok: false, reason: `The Outlly Agent isn't part of ${l.planName}. Upgrade in Billing to turn it on.`, release: noop };
  const packs = l.repliesLimit > 0 ? 0 : await agentReplyCreditsRead(ownerId, now);
  if (packs === null) return { ok: false, reason: `${UNAVAILABLE} The agent drafts this reply for you to send.`, release: noop };
  if (l.repliesLimit <= 0 && packs <= 0) return { ok: false, reason: `Automatic replies aren't part of ${l.planName}. The agent can still draft replies for you to send.`, release: noop };
  const used = l.repliesLimit > 0 ? `You've used all ${l.repliesLimit} automatic replies on ${l.planName} this month` : "You've used the automatic replies from your top-up";
  const next = (await agentPackOnSale()) ? "Add a pack of automatic replies in Billing, or the agent drafts them for you to send" : "The agent drafts them for you to send";
  return reserve(ownerId, REPLY_FEATURE, itemId, l.repliesLimit, `${used}. ${next}${l.repliesLimit > 0 ? " until the 1st" : ""}.`, now, "agent");
}

/**
 * `replies.used` counts every automatic reply this month. `extra` is this month's top-up replies, sent and still
 * left, so `used` of `limit + extra` always adds up; `packUsed` is the part of `used` a pack paid for.
 */
export type AgentAllowance = { on: boolean; planName: string; runs: { used: number; limit: number }; replies: { used: number; limit: number; extra: number; packUsed: number }; unavailable?: string };

/** R1440: the billing page's agent meters (tasks, then automatic replies with top-up units on top). */
export async function agentAllowance(ownerId: string, now = new Date()): Promise<AgentAllowance> {
  const l = await agentLimits(ownerId);
  const on = l.perk && l.runsLimit > 0;
  if (!on) return { on, planName: l.planName, runs: { used: 0, limit: 0 }, replies: { used: 0, limit: 0, extra: 0, packUsed: 0 } };
  const [runs, replies, left] = await Promise.all([countRuns(ownerId, now), replyCounts(ownerId, now), agentReplyCreditsRead(ownerId, now)]);
  return { on, planName: l.planName, runs: { used: runs, limit: l.runsLimit }, replies: { used: replies.all, limit: l.repliesLimit, extra: (left ?? 0) + replies.byPack, packUsed: replies.byPack }, ...(left === null ? { unavailable: UNAVAILABLE } : {}) };
}

/** Midnight in the creator's timezone, as an instant. */
export function localDayStart(tz: string, now: Date): Date {
  const { hour, minute } = zoneParts(now, tz);
  const ms = now.getTime() - hour * 36e5 - minute * 6e4;
  return new Date(Math.floor(ms / 6e4) * 6e4);
}

/** External actions the agent took today (the engine logs one "action" event per external step it ran). */
export async function actionsToday(ownerId: string, tz: string, now = new Date()): Promise<number> {
  return db.agentEvent.count({ where: { ownerId, type: "action", createdAt: { gte: localDayStart(tz, now) } } });
}

/** Replies the agent sent today (AgentInboxItem.repliedAt). */
export async function repliesToday(ownerId: string, tz: string, now = new Date()): Promise<number> {
  return db.agentInboxItem.count({ where: { ownerId, status: "replied", repliedAt: { gte: localDayStart(tz, now) } } });
}

/** Estimated agent cost this month, in minor units of USD (CostEvent feature "agent"). */
async function costThisMonth(ownerId: string, now: Date): Promise<number | null> {
  const from = monthStart(now).toISOString().slice(0, 10);
  const rows = await db.costEvent.groupBy({ by: ["currency"], where: { userId: ownerId, feature: "agent", day: { gte: from } }, _sum: { amountMinor: true, inrMinor: true } }).catch((e) => (warnUnavailable("cost", ownerId, e), null));
  if (!rows) return null;
  if (!rows.length) return 0;
  const usd = rows.some((r) => r.currency !== "USD") ? await fxToInr("USD").catch(() => 0) : 0;
  let total = 0;
  for (const r of rows) total += r.currency === "USD" ? r._sum.amountMinor ?? 0 : usd > 0 ? (r._sum.inrMinor ?? 0) / usd : 0;
  return Math.round(total * 100) / 100;
}

/* ------------------------------------------------------------------ R1568: tokens and cost per task */

/**
 * Model calls book their tokens in the cost ledger a moment after they answer (lib/ai/llm.ts meterTokens, not
 * awaited). Nearly always that is before the turn ends; a turn's last call can land just after. So a turn is read
 * from the ledger when it ends, and what lands in the few seconds after it (the tail) is added when the task is
 * next read or next has a turn.
 */
export const METER_GRACE_MS = 5_000;
export type TaskCost = { tokensIn: number; tokensOut: number; inrMinor: number };
const NO_COST: TaskCost = { tokensIn: 0, tokensOut: 0, inrMinor: 0 };
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Agent model calls of one owner between two instants (both included): tokens in, tokens out, estimated cost in paise. */
export async function ledgerCost(ownerId: string, from: Date, to: Date): Promise<TaskCost> {
  const out = { ...NO_COST };
  if (to.getTime() < from.getTime()) return out;
  const rows = await db.costEvent.groupBy({ by: ["unit"], where: { userId: ownerId, feature: "agent", category: "ai", day: { gte: dayOf(from), lte: dayOf(to) }, at: { gte: from, lte: to } }, _sum: { units: true, inrMinor: true } });
  for (const r of rows) {
    if (r.unit === "token-in") out.tokensIn += r._sum.units ?? 0;
    else if (r.unit === "token-out") out.tokensOut += r._sum.units ?? 0;
    out.inrMinor += r._sum.inrMinor ?? 0;
  }
  return out;
}

/** The tail of a turn that ended at `meterTo`: from just after it to the grace, and never into `before` (the next turn). */
export function tailWindow(meterTo: Date, before?: Date): { from: Date; to: Date } {
  const from = new Date(meterTo.getTime() + 1);
  const end = meterTo.getTime() + METER_GRACE_MS;
  return { from, to: new Date(before ? Math.min(end, before.getTime() - 1) : end) };
}

/**
 * Called at the end of a task turn with the turn's own start and end: adds the turn's model calls to the task, and
 * the tail of the turn before it. An estimate: the ledger knows the owner and the feature, not the task, so two
 * agent jobs of one owner in the same seconds are counted together.
 */
export async function meterTask(ownerId: string, taskId: string, from: Date, to: Date): Promise<void> {
  const t = await db.agentTask.findFirst({ where: { id: taskId, ownerId }, select: { meterTo: true } });
  if (!t) return;
  const tail = t.meterTo && t.meterTo.getTime() < from.getTime() ? tailWindow(t.meterTo, from) : null;
  const [late, turn] = await Promise.all([tail ? ledgerCost(ownerId, tail.from, tail.to) : { ...NO_COST }, ledgerCost(ownerId, from, to)]);
  await db.agentTask.updateMany({
    where: { id: taskId, ownerId },
    data: { tokensIn: { increment: Math.round(late.tokensIn + turn.tokensIn) }, tokensOut: { increment: Math.round(late.tokensOut + turn.tokensOut) }, costInrMinor: { increment: late.inrMinor + turn.inrMinor }, meterFrom: from, meterTo: to },
  });
}

/** A task's tokens and estimated cost so far: what its turns added, plus the tail of its newest turn. */
export async function taskCost(t: { ownerId: string; tokensIn: number; tokensOut: number; costInrMinor: number; meterTo: Date | null }): Promise<TaskCost> {
  const w = t.meterTo ? tailWindow(t.meterTo) : null;
  const late = w ? await ledgerCost(t.ownerId, w.from, w.to).catch(() => ({ ...NO_COST })) : { ...NO_COST };
  return { tokensIn: t.tokensIn + Math.round(late.tokensIn), tokensOut: t.tokensOut + Math.round(late.tokensOut), inrMinor: t.costInrMinor + late.inrMinor };
}

/** R1619 `unavailable`: the parts that could not be read (their numbers then read 0), never a silent "none left". */
export type AgentUsage = UsageView & { unavailable?: ("reply_credits" | "cost")[] };

export async function agentUsage(ownerId: string, _tz: string, now = new Date()): Promise<AgentUsage> {
  const from = monthStart(now);
  const [l, runs, replies, stepsDone, ai, costMinor, left] = await Promise.all([
    agentLimits(ownerId),
    countRuns(ownerId, now),
    replyCounts(ownerId, now),
    db.agentStep.count({ where: { ownerId, status: "done", finishedAt: { gte: from } } }),
    db.agentRun.aggregate({ where: { ownerId, createdAt: { gte: from } }, _sum: { aiCalls: true } }),
    costThisMonth(ownerId, now),
    agentReplyCreditsRead(ownerId, now),
  ]);
  const unavailable = [...(left === null ? (["reply_credits"] as const) : []), ...(costMinor === null ? (["cost"] as const) : [])];
  return {
    month: month(now),
    runs: { used: runs, limit: l.perk ? l.runsLimit : 0 },
    // A plan with no replies of its own shows the packs alone: only what they sent counts against them.
    replies: { used: l.repliesLimit > 0 ? replies.all : replies.byPack, limit: l.repliesLimit, extra: (left ?? 0) + replies.byPack },
    stepsDone,
    aiCalls: ai._sum.aiCalls ?? 0,
    costMinor: costMinor ?? 0,
    ...(unavailable.length ? { unavailable } : {}),
  };
}
