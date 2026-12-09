import "server-only";
import { db } from "../db";
import { entitlements, periodKey, monthStart } from "../billing/entitlements";
import { hasPerk } from "../billing/plan-rules";
import { fxToInr } from "../costs/ledger";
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
    const plan = await db.plan.findUnique({ where: { slug: e.planSlug }, select: { agentRuns: true, agentReplies: true } }).catch(() => null);
    runs = typeof runs === "number" ? runs : plan?.agentRuns ?? 0;
    replies = typeof replies === "number" ? replies : plan?.agentReplies ?? 0;
  }
  return { planName: e.planName, perk: hasPerk(e, "agent"), runsLimit: Math.max(0, runs), repliesLimit: Math.max(0, replies), aiOn: e.aiCaptions };
}

const month = (now: Date) => periodKey("month", now);

export const countRuns = (ownerId: string, now = new Date()) => db.featureUse.count({ where: { userId: ownerId, feature: RUN_FEATURE, period: month(now) } });
export const countReplies = (ownerId: string, now = new Date()) => db.featureUse.count({ where: { userId: ownerId, feature: REPLY_FEATURE, period: month(now) } });

export type Reservation = { ok: boolean; reason?: string; release(): Promise<void> };
const noop = async () => {};

/** Insert-then-count, like the reply and caption meters: the row is the claim, the same ref is counted once. */
async function reserve(ownerId: string, feature: string, ref: string, max: number, full: string, now: Date): Promise<Reservation> {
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
  const n = await db.featureUse.count({ where: { userId: ownerId, feature, period } });
  if (n > max) {
    await release();
    return { ok: false, reason: full, release: noop };
  }
  return { ok: true, release };
}

export async function reserveAgentRun(ownerId: string, runId: string, now = new Date()): Promise<Reservation> {
  const l = await agentLimits(ownerId);
  if (l.runsLimit <= 0 || !l.perk) return { ok: false, reason: `The Outlly Agent isn't part of ${l.planName}. Upgrade in Billing to turn it on.`, release: noop };
  return reserve(ownerId, RUN_FEATURE, runId, l.runsLimit, `You've used all ${l.runsLimit} agent tasks on ${l.planName} this month. They come back on the 1st.`, now);
}

export async function reserveAgentReply(ownerId: string, itemId: string, now = new Date()): Promise<Reservation> {
  const l = await agentLimits(ownerId);
  if (l.repliesLimit <= 0) return { ok: false, reason: `Automatic replies aren't part of ${l.planName}. The agent can still draft replies for you to send.`, release: noop };
  return reserve(ownerId, REPLY_FEATURE, itemId, l.repliesLimit, `You've used all ${l.repliesLimit} automatic replies on ${l.planName} this month. The agent drafts them for you until the 1st.`, now);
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
async function costThisMonth(ownerId: string, now: Date): Promise<number> {
  const from = monthStart(now).toISOString().slice(0, 10);
  const rows = await db.costEvent.groupBy({ by: ["currency"], where: { userId: ownerId, feature: "agent", day: { gte: from } }, _sum: { amountMinor: true, inrMinor: true } }).catch(() => []);
  if (!rows.length) return 0;
  const usd = rows.some((r) => r.currency !== "USD") ? await fxToInr("USD").catch(() => 0) : 0;
  let total = 0;
  for (const r of rows) total += r.currency === "USD" ? r._sum.amountMinor ?? 0 : usd > 0 ? (r._sum.inrMinor ?? 0) / usd : 0;
  return Math.round(total * 100) / 100;
}

export async function agentUsage(ownerId: string, _tz: string, now = new Date()): Promise<UsageView> {
  const from = monthStart(now);
  const [l, runs, replies, stepsDone, ai, costMinor] = await Promise.all([
    agentLimits(ownerId),
    countRuns(ownerId, now),
    countReplies(ownerId, now),
    db.agentStep.count({ where: { ownerId, status: "done", finishedAt: { gte: from } } }),
    db.agentRun.aggregate({ where: { ownerId, createdAt: { gte: from } }, _sum: { aiCalls: true } }),
    costThisMonth(ownerId, now),
  ]);
  return {
    month: month(now),
    runs: { used: runs, limit: l.perk ? l.runsLimit : 0 },
    replies: { used: replies, limit: l.repliesLimit },
    stepsDone,
    aiCalls: ai._sum.aiCalls ?? 0,
    costMinor,
  };
}
