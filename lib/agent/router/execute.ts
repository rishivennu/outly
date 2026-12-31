import "server-only";
import { agentGate } from "../access";
import { accountRows, resolveAccountsFor } from "../accounts/resolver";
import { readyIds, type AccountRow } from "../accounts/resolver-core";
import { agentLog } from "../audit";
import { accountRefSchema, emptyTaskState, type AccountRef, type Objective, type OutcomeSummary, type Resolution, type RouteOut, type TaskState } from "../contract";
import { verifyOutcome } from "../services/bulk-pipeline";
import { evaluate, withReadRetry } from "./evaluate-core";
import { connectionsOf, connectionsText } from "../accounts/resolver-core";
import { platformsIn } from "../intent-core";
import { namedIn } from "./router-core";
import type { Entities } from "../intent-core";
import { mayDo, type Who } from "../posts";
import type { ScheduledPage } from "../contract";
import { scheduledTargets } from "../services/scheduled";
import { loadTaskState, saveTaskState } from "../state/task-state";
import { nextState, withFail, withResolution, withResult } from "../state/task-state-core";
import type { Decision, TaskCtx, TaskStatus } from "../task-core";
import type { MessageData } from "../views";
import { applyResolution, cardsFor, contentTypeOf, diagnostics, newCorrelationId, outcomeOf, scheduledCard, unreadAboutPosts } from "./execute-core";
import { refsOf, type RoutePlan } from "./router-core";
import { routeTurn } from "./route";
import type { TaskCards } from "@/components/agent/task-card-core";

/**
 * R1595: router v2 inside a chat turn (lib/agent/task.ts turnOf). The router names the objective and the scope, the
 * named accounts are resolved before anything runs, the deterministic tools do the work, and the chat's TaskState
 * and the structured logs (route, resolve, state, service, outcome) are written under one correlation id.
 */

export type V2 = {
  cid: string;
  started: number;
  state: TaskState | null;
  rows: AccountRow[];
  plan: RoutePlan | null;
  decision: Decision;
  source: "rules" | "model";
  aiCalls: number;
};

export const OPS_UNSURE = "I couldn't tell what to do with your posts from that. Say what to change and on which posts, for example: write captions for my scheduled Instagram reels.";


export async function routeV2(who: Who, conversationId: string | null, text: string, ctx: TaskCtx, recent: { role: string; text: string }[] = []): Promise<V2> {
  const started = Date.now();
  const cid = newCorrelationId();
  const [state, rows] = await Promise.all([loadTaskState(who.ownerId, conversationId), accountRows(who)]);
  const r = await routeTurn({ text, ctx, state, rows, recent, o: { tz: who.tz, now: who.now }, ownerId: who.ownerId, mayUseModel: async () => (await agentGate(who.ownerId, who.settings)).ok });
  // DECISIONS 5: posts work the rules could not build (named by the model, or unread while the model was out) is said
  // honestly, never handed to the planner.
  const opsUnsure = (r.modelObjective && r.modelObjective !== "create_content" && r.modelObjective !== "answer") || (r.unread && unreadAboutPosts(text));
  const decision: Decision = r.plan?.decision ?? (opsUnsure ? { do: "say", text: OPS_UNSURE } : { do: "pass" });
  const route: RouteOut | null = r.plan?.route ?? null;
  await agentLog(who.ownerId, {
    correlationId: cid,
    stage: "route",
    actorId: who.actorId,
    summary: `Routed: ${route?.kind ?? decision.do}${r.plan?.objective ? ` ${r.plan.objective}` : ""}.`,
    data: { route, decision: decision.do, objective: r.plan?.objective ?? r.modelObjective ?? null, askedModel: r.askedModel, unread: r.unread, answer: r.plan?.answer ?? null },
    ms: Date.now() - started,
  });
  return { cid, started, state, rows, plan: r.plan, decision, source: route?.source === "model" ? "model" : "rules", aiCalls: r.aiCalls };
}

/** Named accounts, resolved. `hold`: the turn's answer instead of running anything. */
export async function resolveV2(who: Who, v: V2, e: Entities): Promise<{ e: Entities; resolution: Resolution; hold: { text: string; data: MessageData } | null; note: string }> {
  const resolution = await resolveAccountsFor(who, refsOf(e), v.rows);
  const a = applyResolution(e, resolution);
  await agentLog(who.ownerId, {
    correlationId: v.cid,
    stage: "resolve",
    actorId: who.actorId,
    summary: `Accounts: ${resolution.status}.`,
    data: { status: resolution.status, accounts: resolution.accounts.map((x) => ({ id: x.id, platform: x.platform, state: x.state, typo: !!x.matchedFrom })), restricted: resolution.restricted?.length ?? 0, candidates: resolution.candidates?.length ?? 0, held: !!a.hold },
  });
  return { e: a.e, resolution, hold: a.hold ? { text: a.hold.text, data: { accounts: a.hold.accounts.slice(0, 10) } } : null, note: a.note };
}

/** What a scheduled card pages with (kept on the task's result, never sent to the client). */
export type ScheduledQ = { refs: AccountRef[]; platforms?: Entities["platforms"]; contentType?: string; from?: string | null; to?: string | null };
export type V2Stored = { cards?: TaskCards; scheduledQ?: ScheduledQ };

/** R1598: an account left off the card because this chat isn't set to it is not one the agent is barred from. */
export function withReasons(who: Pick<Who, "scope" | "settings" | "op" | "once">, page: ScheduledPage): ScheduledPage {
  return { ...page, restricted: page.restricted.map((r) => ({ ...r, reason: mayDo(who, { id: r.accountId, platform: r.platform ?? "" }) ? "not_selected" : "not_allowed" })) };
}

/** spec 5: scheduled destinations through lane B's service, as the card next to the post list. */
export async function scheduledStep(who: Who, v: V2, e: Entities, resolution: Resolution): Promise<{ cards: TaskCards; q: ScheduledQ; postIds: string[]; targetIds: string[] }> {
  const t0 = Date.now();
  const q: ScheduledQ = { refs: resolution.refs, platforms: e.platforms, contentType: contentTypeOf(e), from: e.range?.from ?? null, to: e.range?.to ?? null };
  // spec 11: a failed read is tried again, a bounded number of times (evaluate-core).
  const { value: page, attempts } = await withReadRetry("retrieve_scheduled", v.state ?? emptyTaskState(who.now), () =>
    scheduledTargets({ ownerId: who.ownerId, scope: who.scope, accountIds: readyIds(resolution), platforms: e.platforms ?? undefined, contentType: contentTypeOf(e), from: q.from ? new Date(q.from) : null, to: q.to ? new Date(q.to) : null }, { now: who.now }).then((p) => withReasons(who, p)),
  );
  const card = scheduledCard(page, resolution);
  await agentLog(who.ownerId, { correlationId: v.cid, stage: "service", actorId: who.actorId, summary: `Scheduled: ${page.total}.`, data: { name: "scheduledTargets", attempts, counts: { total: page.total, rows: page.rows.length, restricted: card.restricted.length, unlinked: card.unlinked } }, ms: Date.now() - t0 });
  return { cards: cardsFor({ scheduled: card, resolution }), q, postIds: [...new Set(page.rows.map((r) => r.postId))], targetIds: page.rows.map((r) => r.targetId) };
}

/** The next page of a scheduled card, from what the task stored, with the accounts resolved again (access can change). */
export async function scheduledPage(who: Who, q: ScheduledQ, cursor: string | null) {
  const refs = q.refs.flatMap((r) => {
    const ok = accountRefSchema.safeParse(r);
    return ok.success ? [ok.data] : [];
  });
  const resolution = await resolveAccountsFor(who, refs.length ? refs : [{ kind: "selected" }]);
  const page = withReasons(who, await scheduledTargets({ ownerId: who.ownerId, scope: who.scope, accountIds: readyIds(resolution), platforms: q.platforms ?? undefined, contentType: contentTypeOf({ format: q.contentType === "video" ? "video" : null }), from: q.from ? new Date(q.from) : null, to: q.to ? new Date(q.to) : null, cursor }, { now: who.now }));
  return scheduledCard(page, resolution);
}

/** After the step: the chat's TaskState and the outcome log. Never throws into the reply. */
export async function finishV2(
  who: Who,
  conversationId: string | null,
  v: V2,
  x: { exec: Entities | null; objective: Objective | null; status: TaskStatus | null; inspected?: number; blocked?: number; changed?: number; failed?: number; cannot?: number; operationId?: string | null; resolution?: Resolution | null; taskId?: string | null; postIds?: string[]; targetIds?: string[]; held?: boolean; /** R1628: what stopped this ask, null when it went through, absent when the turn asked for nothing. */ fail?: string | null },
): Promise<{ state: TaskState; outcome: OutcomeSummary | null }> {
  const route = v.plan?.route ?? { kind: "question" as const, patch: {}, confidence: 1, source: "rules" as const };
  let state = nextState(v.state, { objective: x.objective ?? v.plan?.objective ?? null, patch: route.patch, kind: route.kind }, x.exec, who.now, v.cid);
  if (x.resolution) state = withResolution(state, x.resolution);
  const objective = state.objective;
  const outcome = objective && x.status ? outcomeOf(objective, { status: x.status, inspected: x.inspected, blocked: x.blocked, changed: x.changed, failed: x.failed, cannot: x.cannot, operationId: x.operationId, resolution: x.resolution }, new Date()) : null;
  if (outcome) state = withResult(state, outcome, { postIds: x.postIds, targetIds: x.targetIds, pendingApprovalOpId: x.status === "awaiting_approval" ? (x.operationId ?? null) : undefined });
  if (x.fail !== undefined) state = withFail(state, x.fail, who.now);
  try {
    await saveTaskState(who.ownerId, conversationId, state);
    await agentLog(who.ownerId, { correlationId: v.cid, stage: "state", actorId: who.actorId, summary: `State turn ${state.turn}.`, data: { before: brief(v.state), after: brief(state) } });
    // spec 11: the evaluator's verdict on the outcome. A read was already retried inside its step (withReadRetry);
    // a change is never run again here, it is verified when it finishes (verifyOperation).
    if (outcome) {
      const verdict = evaluate(state, outcome, 0);
      await agentLog(who.ownerId, { correlationId: v.cid, stage: "evaluate", actorId: who.actorId, summary: verdict.ok ? "Evaluate: ok." : `Evaluate: ${verdict.reason}.`, level: verdict.ok ? "info" : "warn", data: verdict });
    }
    await agentLog(who.ownerId, {
      correlationId: v.cid,
      stage: "outcome",
      actorId: who.actorId,
      summary: outcome ? `Outcome: ${outcome.status}${outcome.empty ? ` (${outcome.empty})` : ""}.` : `Outcome: ${v.decision.do}.`,
      level: outcome?.status === "failed" ? "warn" : "info",
      data: { ...(outcome ?? { status: v.decision.do }), taskId: x.taskId ?? null, held: !!x.held },
      ms: Date.now() - v.started,
    });
  } catch (e) {
    console.error("[agent v2] finish", e instanceof Error ? e.message : e);
  }
  return { state, outcome };
}

/** The diagnostics card of a turn, from the state it saved. */
export function diagnosticsOf(state: TaskState, v: V2, resolution: Resolution | null, counts: Record<string, number>) {
  return diagnostics(state, resolution, counts, v.plan?.route ?? null, v.cid);
}

/**
 * spec 9: a finished change, read back against the fingerprint taken at preview time (lane B's verifyOutcome). The
 * verdict is logged; a sentence is said only when something outside the change moved or a write did not hold.
 */
export async function verifyOperation(ownerId: string, operationId: string, cid: string | null): Promise<string> {
  try {
    const r = await verifyOutcome(ownerId, operationId);
    await agentLog(ownerId, { correlationId: cid ?? newCorrelationId(), stage: "evaluate", summary: `Verify: ${r.status}.`, level: r.unintended.length || r.persisted < r.touched ? "warn" : "info", data: { operationId, status: r.status, touched: r.touched, persisted: r.persisted, queueSynced: r.queueSynced, unintended: r.unintended.length } });
    const posts = new Set(r.unintended.map((u) => u.split(":")[0])).size;
    const bits: string[] = [];
    if (posts) bits.push(`Something else on ${posts === 1 ? "1 post" : `${posts} posts`} changed while this ran, outside this change. Check ${posts === 1 ? "it" : "them"} on the card.`);
    if (r.persisted < r.touched) bits.push(`${r.touched - r.persisted} of the changes didn't hold when I read them back. Open the card to see which.`);
    return bits.join(" ");
  } catch (e) {
    console.error("[agent v2] verify", e instanceof Error ? e.message : e);
    return "";
  }
}

/** REVIEW2 S2: the accounts a message asks about, with what fixes each one (chips: MessageData.accounts). */
export async function connectionsStep(who: Who, v: V2, text: string): Promise<{ text: string; data: MessageData; resolution: Resolution }> {
  const n = namedIn(text, v.rows);
  const platforms = n.platforms.length ? n.platforms : platformsIn(text);
  const refs: AccountRef[] = [...n.handles.map((h) => ({ kind: "handle" as const, text: h.text })), ...platforms.map((p) => ({ kind: "platform" as const, platform: p }))];
  const resolution = connectionsOf(v.rows, refs, { limits: who.settings.permissions, pick: who.pick ?? null });
  const chips = resolution.status === "resolved" ? resolution.accounts.filter((a) => a.action) : (resolution.candidates ?? []);
  return { text: connectionsText(resolution, platforms), data: chips.length ? { accounts: chips.slice(0, 10) } : {}, resolution };
}

const brief = (s: TaskState | null) => (s ? { objective: s.objective, platforms: s.platforms, accountRefs: s.accountRefs, statuses: s.statuses, range: s.range ?? null, contentType: s.contentType, turn: s.turn, lastResult: s.lastResult?.status } : null);
