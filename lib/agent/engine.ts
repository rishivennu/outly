import "server-only";
import { z } from "zod";
import { db } from "../db";
import { HttpError } from "../http";
import { fmtHandle } from "../handle";
import { apiKeyUser, realUserId, type SessionUser } from "../auth";
import { unschedulePost } from "../posts/compose";
import { isPracticeAccount } from "../social/registry";
import type { Platform } from "../domain";
import type { WorkspaceRole } from "../team/roles";
import { actionHash, approvalExpiresAt, canDecide, checkDecision } from "./approval-core";
import { dependencyMoves, deriveRunStatus, isRunFinal, leaseFrom, LEASE_MS, RUN_LABEL, stepAfter, type StepLite } from "./state-core";
import {
  actsNow,
  approvalViolation,
  boundedJson,
  buildStepRows,
  contextWindowEnd,
  dependantsOf,
  outcomeOfError,
  parseJson,
  payloadWhen,
  pickStep,
  readMessageData,
  repeatedFailure,
  runNextAt,
  runSummary,
  runTypeOf,
  storeMessageData,
} from "./engine-core";
import { getTool } from "./registry";
import { planRun } from "./planner";
import { chatHistory, HISTORY_MESSAGES, type PlanHistory } from "./planner-core";
import { getAgentSettings, nextOpening, ownerTimezone, settingsUpdatedAt, settingsView, withinHours } from "./settings";
import { agentAccess, agentGate, assertAgentAccess } from "./access";
import { actionsToday, agentUsage, localDayStart, reserveAgentRun } from "./usage";
import { agentEvent, listEvents } from "./audit";
import { notifyAgent } from "./notify";
import { agentConfig } from "./config";
import { accountCapabilities } from "./capabilities";
import { sweepOperations } from "./bulk";
import { reachOf, taskTurn, taskView, taskViews, type Reach } from "./task";
import { PREVIEW_STATUSES } from "./task-core";
import { chatTitle, isFollowUp } from "./title-core";
import { narrowToPick } from "./policy-core";
import { MAX_SCOPE, parseScope, scopeReply, scopeSwitch, scopeVerb, storeScope } from "./scope-core";
import { routerMode } from "./router/route";
import { yieldsScope } from "./router/router-core";
import { loadTaskState } from "./state/task-state";
import type {
  AgentPlan,
  AgentSettingsView,
  AgentTool,
  AgentToolName,
  ApprovalKind,
  ApprovalRequest,
  ApprovalStatus,
  Outcome,
  Risk,
  RunStatus,
  StepStatus,
  ToolCtx,
  ToolResult,
} from "./types";
import type {
  AgentHomeView,
  ApprovalView,
  ConversationListItem,
  ConversationView,
  LinkView,
  MessageData,
  MessageView,
  RunListItem,
  RunView,
  SendResult,
  StepView,
  TaskView,
} from "./views";

/** Tests inject fake tools; production reads the registry. */
export type ToolLookup = (name: string) => AgentTool | null;
export type AdvanceOpts = { budgetMs: number; tools?: ToolLookup };

type RunRow = NonNullable<Awaited<ReturnType<typeof db.agentRun.findFirst>>>;
type StepRow = NonNullable<Awaited<ReturnType<typeof db.agentStep.findFirst>>>;
type ApprovalRow = NonNullable<Awaited<ReturnType<typeof db.agentApproval.findFirst>>>;

const lookupOf = (tools?: ToolLookup): ToolLookup => tools ?? ((name) => getTool(name as AgentToolName));
const ids = (raw: string | null | undefined) => parseJson<string[]>(raw, []).filter((x) => typeof x === "string");
const FINAL_RUN: RunStatus[] = ["completed", "failed", "cancelled", "partial"];
const OPEN_STEP: StepStatus[] = ["pending", "ready", "waiting"];
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const HEARTBEAT_MS = 30_000;
const MAX_INSTRUCTION = 4000;

async function loadRun(ownerId: string, runId: string): Promise<RunRow> {
  const run = await db.agentRun.findFirst({ where: { id: runId, ownerId } });
  if (!run) throw new HttpError(404, "That task wasn't found.", "NOT_FOUND");
  return run;
}

async function loadStep(ownerId: string, runId: string, stepId: string): Promise<StepRow> {
  const step = await db.agentStep.findFirst({ where: { id: stepId, runId, ownerId } });
  if (!step) throw new HttpError(404, "That step wasn't found.", "NOT_FOUND");
  return step;
}

/** Ids from a request are re-checked against the owner's rows (and the teammate's scope) before a run stores them. */
async function checkIds(ownerId: string, scope: string[] | null, mediaIds: string[], accountIds: string[]) {
  const m = [...new Set(mediaIds)].slice(0, 10);
  const a = [...new Set(accountIds)].slice(0, 20);
  if (m.length) {
    const found = await db.media.count({ where: { id: { in: m }, userId: ownerId, deletedAt: null } });
    if (found !== m.length) throw new HttpError(400, "One of the attached files isn't available any more.", "BAD_MEDIA");
  }
  if (a.length) {
    if (scope && a.some((id) => !scope.includes(id))) throw new HttpError(403, "You can only use the accounts shared with you.", "SCOPE");
    const found = await db.socialAccount.count({ where: { id: { in: a }, userId: ownerId } });
    if (found !== a.length) throw new HttpError(400, "One of the chosen accounts isn't connected.", "BAD_ACCOUNT");
  }
  return { mediaIds: m, accountIds: a };
}

export type CreateRunInput = {
  ownerId: string;
  actorId: string;
  scope: string[] | null;
  role: WorkspaceRole;
  conversationId?: string | null;
  clientKey?: string | null;
  instruction: string;
  mediaIds: string[];
  accountIds: string[];
  /** R1598: a plan the agent made itself (watchRun), stored as it is instead of asking the planner. */
  plan?: AgentPlan;
};

/**
 * A new task: access + this month's allowance, then the plan and its steps. Sending the same clientKey twice
 * returns the first run (a double click or a retried request never makes two).
 */
export async function createRun(input: CreateRunInput): Promise<{ runId: string; created: boolean }> {
  const { ownerId, actorId } = input;
  const clientKey = input.clientKey ? clip(input.clientKey, 100) : null;
  if (clientKey) {
    const prior = await db.agentRun.findUnique({ where: { ownerId_clientKey: { ownerId, clientKey } }, select: { id: true } });
    if (prior) return { runId: prior.id, created: false };
  }
  const instruction = input.instruction.trim();
  if (!instruction) throw new HttpError(400, "Tell the agent what to do.", "EMPTY");
  await assertAgentAccess(ownerId, input.role, { newRun: true });
  const checked = await checkIds(ownerId, input.scope, input.mediaIds, input.accountIds);
  if (input.conversationId) {
    const conv = await db.agentConversation.findFirst({ where: { id: input.conversationId, ownerId }, select: { id: true } });
    if (!conv) throw new HttpError(404, "That chat wasn't found.", "NOT_FOUND");
  }
  let run: RunRow;
  try {
    run = await db.agentRun.create({
      data: {
        ownerId,
        actorId,
        conversationId: input.conversationId ?? null,
        clientKey,
        instruction: clip(instruction, MAX_INSTRUCTION),
        status: "planning",
        mediaIds: checked.mediaIds.length ? JSON.stringify(checked.mediaIds) : null,
        accountIds: checked.accountIds.length ? JSON.stringify(checked.accountIds) : null,
      },
    });
  } catch (e) {
    if (clientKey && (e as { code?: string })?.code === "P2002") {
      const prior = await db.agentRun.findUnique({ where: { ownerId_clientKey: { ownerId, clientKey } }, select: { id: true } });
      if (prior) return { runId: prior.id, created: false };
    }
    if (input.conversationId && (e as { code?: string })?.code === "P2003") throw new HttpError(404, "That chat was deleted.", "NOT_FOUND");
    throw e;
  }
  const slot = await reserveAgentRun(ownerId, run.id);
  if (!slot.ok) {
    await db.agentRun.delete({ where: { id: run.id } }).catch(() => null);
    throw new HttpError(402, slot.reason ?? "You've used all agent tasks on your plan this month.", "AGENT_RUNS_USED_UP", { feature: "agent", upgrade: "/billing" });
  }
  await agentEvent(ownerId, { runId: run.id, actorId, actor: "creator", type: "run_created", summary: `New task: ${clip(instruction, 200)}` });
  await planAndStore(run, input.scope, instruction, undefined, input.plan).catch(async (e) => {
    console.error("[agent] plan", e instanceof Error ? e.message : e);
    await db.agentRun.updateMany({ where: { id: run.id, status: "planning" }, data: { status: "failed", error: "The agent couldn't plan this. Try saying it another way." } });
    await slot.release();
  });
  return { runId: run.id, created: true };
}

/**
 * R1598: watch the videos first. One analyze_uploaded_video step per video; the tab sends its frames (RunCard
 * FrameWork answers needs_client) and the analysis is stored on the media, where the caption writer reads it.
 */
export function watchPlan(mediaIds: string[]): AgentPlan {
  const steps = mediaIds.slice(0, 10).map((mediaId, i) => ({ key: `watch${i + 1}`, tool: "analyze_uploaded_video" as const, title: mediaIds.length > 1 ? `Watch video ${i + 1}` : "Watch the video", input: { mediaId }, dependsOn: [] }));
  return { intent: { goal: WATCH_GOAL, platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps, questions: [], source: "keywords" };
}
const WATCH_GOAL = "Watch these videos so I can write their captions";

async function watchRun(user: SessionUser, conversationId: string, mediaIds: string[], key: string): Promise<RunView | null> {
  const plan = watchPlan(mediaIds);
  // Asked again while the same videos are still being watched: that run, not a second one.
  const live = await db.agentRun.findFirst({ where: { ownerId: user.id, conversationId, instruction: WATCH_GOAL, status: { in: ["planning", "queued", "running", "paused"] } }, orderBy: { createdAt: "desc" }, select: { id: true } });
  if (live) return runView(user.id, live.id).catch(() => null);
  const { runId } = await createRun({ ownerId: user.id, actorId: realUserId(user), scope: user.scope, role: user.role, conversationId, clientKey: `watch:${key}`, instruction: WATCH_GOAL, mediaIds: plan.steps.map((s) => (s.input as { mediaId: string }).mediaId), accountIds: [], plan });
  return runView(user.id, runId).catch(() => null);
}

/** R1574: the chat's last messages and the task before this one, for the planner (context, never instructions). */
async function chatContext(run: RunRow, instruction: string): Promise<PlanHistory | null> {
  if (!run.conversationId) return null;
  const where = { ownerId: run.ownerId, conversationId: run.conversationId };
  const [rows, prior] = await Promise.all([
    db.agentMessage.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: HISTORY_MESSAGES + 1, select: { role: true, text: true } }),
    db.agentRun.findFirst({ where: { ...where, id: { not: run.id }, createdAt: { lte: run.createdAt } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, instruction: true, status: true } }),
  ]);
  const tools = prior ? (await db.agentStep.findMany({ where: { runId: prior.id }, orderBy: { idx: "asc" }, take: 12, select: { tool: true } })).map((s) => s.tool) : [];
  return chatHistory(rows.reverse(), instruction, prior ? { instruction: prior.instruction, status: prior.status, tools } : null);
}

/** R1574: the same request failed in this chat minutes ago and that failure is the last thing said here. */
async function repeatTurn(ownerId: string, conversationId: string | null, text: string): Promise<string | null> {
  if (!conversationId) return null;
  const [last, said] = await Promise.all([
    db.agentRun.findFirst({ where: { ownerId, conversationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, instruction: true, status: true, error: true, updatedAt: true } }),
    db.agentMessage.findFirst({ where: { ownerId, conversationId, role: "agent" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { runId: true } }),
  ]);
  // Once this has been said, sending the same words again runs them: the creator chose to try anyway.
  if (!last || last.status !== "failed" || said?.runId !== last.id) return null;
  const failedStep = await db.agentStep.findFirst({ where: { runId: last.id, status: "failed" }, orderBy: { idx: "asc" }, select: { title: true, message: true } });
  return repeatedFailure(text, { instruction: last.instruction, status: last.status, error: last.error, failedStep, at: last.updatedAt }, new Date());
}

/** Plans (or re-plans after an answer) and stores the steps. Never trusts the plan beyond what the planner validated. */
async function planAndStore(run: RunRow, scope: string[] | null, instruction: string, lookup?: ToolLookup, given?: AgentPlan) {
  const [settings, tz, cfg] = await Promise.all([getAgentSettings(run.ownerId), ownerTimezone(run.ownerId), agentConfig()]);
  const now = new Date();
  const plan: AgentPlan | null = given ?? await planRun({
    ownerId: run.ownerId,
    actorId: run.actorId ?? run.ownerId,
    scope,
    tz,
    now,
    instruction,
    mediaIds: ids(run.mediaIds),
    accountIds: ids(run.accountIds),
    settings,
    runId: run.id,
    history: await chatContext(run, instruction).catch(() => null),
  }).catch((e: unknown) => {
    console.error("[agent] planner", e instanceof Error ? e.message : e);
    return null;
  });
  const steps = (plan?.steps ?? []).slice(0, cfg.maxStepsPerRun);
  const question = (plan?.questions ?? []).find((q) => typeof q === "string" && q.trim())?.trim() ?? null;
  // A plan that still asks something runs nothing: its steps would finish and read as done while the real work waits.
  if (!plan || !steps.length || question) {
    await db.agentRun.updateMany({
      where: { id: run.id, status: "planning" },
      data: question
        ? { status: "awaiting_info", question: clip(question, 500), intent: JSON.stringify(plan?.intent ?? {}), plan: boundedJson(plan) ?? "{}" }
        : { status: "failed", error: "The agent couldn't work out the steps for this. Try saying it another way." },
    });
    if (question) await notifyAgent(run.ownerId, "agent_needs_info", { runId: run.id, title: "The agent has a question", body: clip(question, 200), href: `/agent?run=${run.id}` });
    return;
  }
  const lk = lookupOf(lookup);
  const rows = buildStepRows(run.id, { ...plan, steps }, (t) => lk(t)?.maxAttempts ?? 1);
  await db.agentStep.createMany({ data: rows.map((r) => ({ ...r, runId: run.id, ownerId: run.ownerId })) });
  await db.agentRun.updateMany({
    where: { id: run.id, status: "planning" },
    data: {
      status: "queued",
      nextAt: now,
      question: null,
      intent: JSON.stringify(plan.intent ?? {}),
      plan: boundedJson(plan) ?? "{}",
      type: runTypeOf(plan),
    },
  });
  await agentEvent(run.ownerId, { runId: run.id, actor: "agent", type: "run_planned", summary: `Planned ${steps.length} step${steps.length === 1 ? "" : "s"} (${plan.source}).` });
}

const lite = (s: StepRow): StepLite => ({ key: s.key, status: s.status as StepStatus, outcome: s.outcome, dependsOn: ids(s.dependsOn) });

/** Pending steps whose dependencies finished become ready; those behind a failed one are skipped (with the reason). */
async function settle(runId: string): Promise<StepRow[]> {
  for (let i = 0; i < 25; i++) {
    const steps = await db.agentStep.findMany({ where: { runId }, orderBy: { idx: "asc" } });
    const moves = dependencyMoves(steps.map(lite));
    if (!moves.ready.length && !moves.skip.length) return steps;
    const byKey = new Map(steps.map((s) => [s.key, s]));
    for (const key of moves.ready) {
      const s = byKey.get(key)!;
      await db.agentStep.updateMany({ where: { id: s.id, status: "pending" }, data: { status: "ready" } });
    }
    for (const { key, because } of moves.skip) {
      const s = byKey.get(key)!;
      const dep = byKey.get(because);
      await db.agentStep.updateMany({
        where: { id: s.id, status: "pending" },
        data: { status: "skipped", message: `Skipped because "${dep?.title ?? because}" didn't finish.`, error: `dep:${because}`, finishedAt: new Date() },
      });
    }
  }
  return db.agentStep.findMany({ where: { runId }, orderBy: { idx: "asc" } });
}

async function skipDependants(runId: string, key: string, title: string, now: Date) {
  const steps = await db.agentStep.findMany({ where: { runId }, select: { id: true, key: true, dependsOn: true } });
  const keys = new Set(dependantsOf(steps.map((s) => ({ key: s.key, dependsOn: ids(s.dependsOn) })), key));
  const want = steps.filter((s) => keys.has(s.key)).map((s) => s.id);
  if (want.length)
    await db.agentStep.updateMany({ where: { id: { in: want }, status: { in: ["pending", "ready"] } }, data: { status: "skipped", message: `Skipped because "${title}" didn't happen.`, error: `dep:${key}`, finishedAt: now } });
}

/** Requests nobody answered in time end; their steps are skipped so the run can finish honestly. */
async function expireApprovals(ownerId: string, runId: string, now: Date) {
  const old = await db.agentApproval.findMany({ where: { ownerId, runId, status: "pending", expiresAt: { lte: now } }, select: { id: true, stepId: true }, take: 50 });
  for (const a of old) {
    const moved = await db.agentApproval.updateMany({ where: { id: a.id, status: "pending" }, data: { status: "expired", decidedAt: now } });
    if (!moved.count || !a.stepId) continue;
    await db.agentStep.updateMany({
      where: { id: a.stepId, status: "waiting_approval" },
      data: { status: "skipped", outcome: "needs_approval", message: "The approval request expired, so nothing was sent.", finishedAt: now },
    });
    const s = await db.agentStep.findUnique({ where: { id: a.stepId }, select: { key: true, title: true } });
    if (s) await skipDependants(runId, s.key, s.title, now);
    await agentEvent(ownerId, { runId, stepId: a.stepId, actor: "system", type: "approval_expired", level: "warn", summary: "An approval request expired." });
  }
}

/** The run's lease: one runner per run at a time, so its steps never run in parallel. */
async function claimRun(ownerId: string, runId: string, now: Date): Promise<Date | null> {
  const until = leaseFrom(now);
  const got = await db.agentRun.updateMany({
    where: {
      id: runId,
      ownerId,
      status: { in: ["queued", "running", "awaiting_approval", "awaiting_info"] },
      OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
    },
    data: { leaseUntil: until, heartbeatAt: now },
  });
  return got.count === 1 ? until : null;
}

const releaseRun = (runId: string, until: Date) => db.agentRun.updateMany({ where: { id: runId, leaseUntil: until }, data: { leaseUntil: null } });

type Turn = { run: RunRow; settings: AgentSettingsView; tz: string; lookup: ToolLookup; deadline: number };

/**
 * Runs ready steps one at a time until the budget is spent, an approval or an answer is needed, or nothing is
 * runnable. Safe to call from several places at once: the run lease and each step's conditional claim make sure a
 * step's action happens once.
 */
export async function advanceRun(ownerId: string, runId: string, opts: AdvanceOpts): Promise<{ ran: number; status: RunStatus }> {
  const start = Date.now();
  const lease = await claimRun(ownerId, runId, new Date());
  if (!lease) {
    const r = await db.agentRun.findFirst({ where: { id: runId, ownerId }, select: { status: true } });
    if (!r) throw new HttpError(404, "That task wasn't found.", "NOT_FOUND");
    return { ran: 0, status: r.status as RunStatus };
  }
  let ran = 0;
  try {
    ran = await drive(ownerId, runId, opts, start + Math.max(opts.budgetMs, 0));
  } finally {
    await releaseRun(runId, lease).catch(() => null);
  }
  const status = await syncRun(ownerId, runId);
  return { ran, status };
}

async function drive(ownerId: string, runId: string, opts: AdvanceOpts, deadline: number, first?: { stepId: string; client: unknown }): Promise<number> {
  const tz = await ownerTimezone(ownerId);
  const lookup = lookupOf(opts.tools);
  let ran = 0;
  let pending = first;
  for (let guard = 0; guard < 40; guard++) {
    const now = new Date();
    const run = await db.agentRun.findFirst({ where: { id: runId, ownerId } });
    if (!run || run.status === "paused" || isRunFinal(run.status as RunStatus)) break;
    await expireApprovals(ownerId, runId, now);
    const steps = await settle(runId);
    // Fresh each loop so an Emergency stop or a disable during this drive holds the next step.
    const settings = await getAgentSettings(ownerId);
    const gate = await agentGate(ownerId, settings);
    if (!gate.ok) {
      await agentEvent(ownerId, { runId, actor: "system", type: "run_held", level: "warn", summary: gate.reason ?? "The agent can't work right now." });
      break;
    }
    if (Date.now() >= deadline) break;
    const step = pending ? steps.find((s) => s.id === pending!.stepId) ?? null : pickStep(steps.map((s) => ({ ...s, status: s.status as StepStatus })), now);
    if (!step) break;
    const client = pending?.client;
    pending = undefined;
    const acted = await runStep({ run, settings, tz, lookup, deadline }, step, steps, client);
    if (!acted) break;
    ran++;
    await syncRun(ownerId, runId);
  }
  return ran;
}

async function approvedFor(ownerId: string, stepId: string) {
  return db.agentApproval.findFirst({ where: { ownerId, stepId, status: "approved" }, orderBy: { version: "desc" } });
}

function toolCtx(t: Turn, step: StepRow, deps: Record<string, unknown>, extra: Partial<ToolCtx> = {}): ToolCtx {
  const permissions = narrowToPick(t.settings.permissions, ids(t.run.accountIds));
  return {
    ownerId: t.run.ownerId,
    actorId: t.run.actorId ?? t.run.ownerId,
    scope: null,
    tz: t.tz,
    now: new Date(),
    runId: t.run.id,
    stepId: step.id,
    idemKey: step.idemKey,
    // R1453: the accounts picked in the composer narrow the settings for every step of this task (the planner already
    // used them). Before, only the plan saw the pick, so a step could read or list accounts the creator did not pick.
    settings: { ...t.settings, permissions },
    picked: permissions !== t.settings.permissions,
    deps,
    log: (type, summary, data) => agentEvent(t.run.ownerId, { runId: t.run.id, stepId: step.id, actor: "agent", type, summary, data }),
    ...extra,
  };
}

/** The teammate's scope (null for the owner): re-read from their seat, so a seat that shrank is respected. */
async function actorScope(run: RunRow): Promise<string[] | null> {
  if (!run.actorId || run.actorId === run.ownerId) return null;
  const u = await apiKeyUser(run.actorId, run.ownerId).catch(() => null);
  return u ? u.scope : [];
}

function depsOf(step: StepRow, steps: StepRow[]): Record<string, unknown> {
  const want = ids(step.dependsOn);
  const out: Record<string, unknown> = {};
  for (const s of steps) if (want.includes(s.key) && s.status === "done") out[s.key] = parseJson<unknown>(s.output, null);
  return out;
}

const blockedStep = (id: string, status: StepStatus, outcome: Outcome, message: string) =>
  db.agentStep.updateMany({ where: { id, status }, data: { status: outcome === "failed" ? "failed" : "blocked", outcome, message, finishedAt: new Date(), leaseUntil: null } });

/** Holds an external step until the creator's hours open or tomorrow's allowance starts. Returns true when held. */
async function holdExternal(t: Turn, step: StepRow): Promise<boolean> {
  const now = new Date();
  let nextAt: Date | null = null;
  let message = "";
  if (!withinHours(t.settings, t.tz, now)) {
    nextAt = nextOpening(t.settings, t.tz, now) ?? new Date(now.getTime() + 60 * 60_000);
    message = "Waiting for your operating hours to start.";
  } else if ((await actionsToday(t.run.ownerId, t.tz, now)) >= t.settings.maxActionsDay) {
    nextAt = localDayStart(t.tz, new Date(now.getTime() + 24 * 60 * 60_000));
    message = "Today's limit of agent actions is used up. This continues tomorrow.";
  }
  if (!nextAt) return false;
  await db.agentStep.updateMany({ where: { id: step.id, status: step.status }, data: { status: "waiting", outcome: "waiting", message, nextAt } });
  return true;
}

async function callTool(tool: AgentTool, ctx: ToolCtx, input: unknown, timeoutMs: number): Promise<{ result: ToolResult | null; error: unknown; timedOut: boolean }> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => (ctrl.abort(), resolve("timeout")), Math.max(timeoutMs, 1000));
  });
  try {
    const r = await Promise.race([tool.run({ ...ctx, signal: ctrl.signal }, input), timeout]);
    if (r === "timeout") return { result: null, error: null, timedOut: true };
    return { result: r, error: null, timedOut: false };
  } catch (e) {
    return { result: null, error: e, timedOut: ctrl.signal.aborted };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * One step: checks, claim, the tool, then the honest result. Returns false when nothing was done (someone else
 * holds the step, or it is waiting for hours or tomorrow's allowance).
 */
async function runStep(t: Turn, step: StepRow, steps: StepRow[], client?: unknown): Promise<boolean> {
  const tool = t.lookup(step.tool);
  const status = step.status as StepStatus;
  if (!tool) {
    await blockedStep(step.id, status, "not_supported", "This step isn't something the agent can do yet.");
    return true;
  }
  const parsed = tool.input.safeParse(parseJson<unknown>(step.input, {}));
  if (!parsed.success) {
    await blockedStep(step.id, status, "failed", "This step's details weren't valid, so it didn't run.");
    return true;
  }
  const scope = await actorScope(t.run);
  const deps = depsOf(step, steps);
  const stored = parseJson<Record<string, unknown> | null>(step.output, null);
  const clientData = client ?? (stored && typeof stored === "object" && "client" in stored ? stored.client : undefined);
  const approval = await approvedFor(t.run.ownerId, step.id);
  let approved: ToolCtx["approved"];
  if (approval) {
    const base = toolCtx(t, step, deps, { scope });
    const shape = { kind: approval.kind as ApprovalKind, accountId: approval.accountId, platform: approval.platform, payload: parseJson<unknown>(approval.payload, null) };
    const current = tool.current ? await tool.current(base, parsed.data, shape).catch(() => null) : shape;
    if (!current || actionHash(current) !== approval.actionHash) {
      await db.agentApproval.updateMany({ where: { id: approval.id, status: "approved" }, data: { status: "superseded" } });
      await blockedStep(step.id, status, "failed", "This changed after you approved it, so nothing was sent. Ask the agent to prepare it again.");
      await agentEvent(t.run.ownerId, { runId: t.run.id, stepId: step.id, actor: "system", type: "approval_changed", level: "warn", summary: "An approved action changed before it ran, so it was not sent." });
      return true;
    }
    approved = { approvalId: approval.id, version: approval.version, payload: shape.payload };
  }
  if (actsNow(tool, t.settings, !!approved) && (await holdExternal(t, step))) return false;
  const now = new Date();
  const until = leaseFrom(now);
  const claim = await db.agentStep.updateMany({
    where: { id: step.id, status, attempts: step.attempts, OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
    data: { status: "running", attempts: step.attempts + 1, leaseUntil: until, startedAt: step.startedAt ?? now, nextAt: null },
  });
  if (claim.count !== 1) return false;
  const beat = setInterval(() => {
    const at = new Date();
    db.agentStep.updateMany({ where: { id: step.id, status: "running" }, data: { leaseUntil: leaseFrom(at) } }).catch(() => null);
    db.agentRun.updateMany({ where: { id: t.run.id }, data: { leaseUntil: leaseFrom(at), heartbeatAt: at } }).catch(() => null);
  }, HEARTBEAT_MS);
  let result: ToolResult;
  try {
    const ctx = toolCtx(t, step, deps, { scope, approved, client: clientData, now });
    const room = Math.max(t.deadline - Date.now(), 0) + tool.timeoutMs;
    const call = await callTool(tool, ctx, parsed.data, Math.min(tool.timeoutMs, room, LEASE_MS - 5_000));
    result = call.result ?? outcomeOfError(call.error, tool.sideEffect, call.timedOut);
  } finally {
    clearInterval(beat);
  }
  if (approvalViolation(tool, t.settings, result.outcome, !!approved)) {
    result = { outcome: "failed", message: "The agent stopped this because it would have acted without your approval." };
  }
  if (result.outcome === "needs_approval" && !result.approval) result = { outcome: "failed", message: "This step asked for an approval without saying what for." };
  await finishStep(t, step, tool, result, approved);
  return true;
}

async function finishStep(t: Turn, step: StepRow, tool: AgentTool, result: ToolResult, approved: ToolCtx["approved"]) {
  const now = new Date();
  const verdict = stepAfter({
    outcome: result.outcome,
    attempts: step.attempts + 1,
    maxAttempts: step.maxAttempts,
    sideEffect: tool.sideEffect,
    retryAfterMs: result.retryAfterMs,
    waitMs: result.outcome === "waiting" ? result.retryAfterMs : null,
    now,
  });
  const message = clip(result.message || "", 1000);
  const output = result.output === undefined ? undefined : boundedJson(result.output);
  const final = ["done", "failed", "blocked"].includes(verdict.status);
  const moved = await db.agentStep.updateMany({
    where: { id: step.id, status: "running" },
    data: {
      status: verdict.status,
      outcome: result.outcome,
      message: message || null,
      ...(output !== undefined ? { output } : {}),
      nextAt: verdict.nextAt,
      leaseUntil: null,
      finishedAt: final ? now : null,
      error: verdict.reconcile ? "reconcile" : null,
    },
  });
  if (!moved.count) return;
  const ownerId = t.run.ownerId;
  const level = verdict.status === "failed" ? "error" : verdict.status === "blocked" ? "warn" : "info";
  await agentEvent(ownerId, { runId: t.run.id, stepId: step.id, actor: "agent", type: `step_${verdict.status}`, level, summary: `${step.title}: ${message || result.outcome}`, data: { tool: step.tool, outcome: result.outcome } });
  if (result.outcome === "ok" && tool.sideEffect === "external") {
    await agentEvent(ownerId, { runId: t.run.id, stepId: step.id, actor: "agent", type: "action", summary: `${step.title} done.`, data: { tool: step.tool, approved: !!approved } });
  }
  // Only ok uses the approval up: a waiting step keeps it so the retry reconciles instead of asking again.
  if (approved && result.outcome === "ok") {
    await db.agentApproval.updateMany({ where: { id: approved.approvalId, status: "approved" }, data: { status: "executed" } });
  }
  if (result.outcome === "needs_approval" && result.approval) await storeApproval(t.run, step, result.approval);
  if (result.outcome === "needs_info") {
    const q = clip(result.question ?? message ?? "The agent needs an answer.", 500);
    await db.agentRun.updateMany({ where: { id: t.run.id }, data: { question: q } });
    await notifyAgent(ownerId, "agent_needs_info", { runId: t.run.id, stepId: step.id, title: "The agent has a question", body: clip(q, 200), href: `/agent?run=${t.run.id}` });
  }
}

/** Stores the exact action as a new approval version; any earlier open request for the same step is superseded. */
async function storeApproval(run: Pick<RunRow, "id" | "ownerId">, step: Pick<StepRow, "id"> | null, req: ApprovalRequest): Promise<ApprovalRow> {
  const now = new Date();
  const prior = step ? await db.agentApproval.findFirst({ where: { ownerId: run.ownerId, stepId: step.id }, orderBy: { version: "desc" }, select: { version: true } }) : null;
  if (step) await db.agentApproval.updateMany({ where: { ownerId: run.ownerId, stepId: step.id, status: "pending" }, data: { status: "superseded" } });
  const shape = { kind: req.kind, accountId: req.accountId ?? null, platform: req.platform ?? null, payload: req.payload };
  const row = await db.agentApproval.create({
    data: {
      ownerId: run.ownerId,
      runId: run.id,
      stepId: step?.id ?? null,
      kind: req.kind,
      platform: req.platform ?? null,
      accountId: req.accountId ?? null,
      summary: clip(req.summary || "Approve this action", 300),
      payload: JSON.stringify(req.payload ?? null),
      actionHash: actionHash(shape),
      version: (prior?.version ?? 0) + 1,
      risk: req.risk,
      reason: req.reason ? clip(req.reason, 500) : null,
      context: req.context === undefined ? null : boundedJson(req.context),
      expiresAt: approvalExpiresAt(req.kind, now, { windowEndsAt: contextWindowEnd(req.context), when: payloadWhen(req.payload) }),
    },
  });
  const esc = req.kind === "escalation";
  await agentEvent(run.ownerId, { runId: run.id, stepId: step?.id, actor: "agent", type: "approval_requested", summary: `Asked for approval: ${clip(row.summary, 200)}`, data: { kind: req.kind, risk: req.risk, version: row.version } });
  await notifyAgent(run.ownerId, esc ? "agent_escalation" : "agent_approval", {
    runId: run.id,
    stepId: step?.id,
    ref: `${row.id}:${row.version}`,
    title: esc ? "A message needs you" : "The agent needs your approval",
    body: clip(row.summary, 200),
    href: `/agent?approval=${row.id}`,
  });
  return row;
}

/** Brings the run's status in line with its steps and tells the creator when it finishes. */
async function syncRun(ownerId: string, runId: string): Promise<RunStatus> {
  const run = await db.agentRun.findFirst({ where: { id: runId, ownerId } });
  if (!run) return "failed";
  const cur = run.status as RunStatus;
  if (cur === "planning" || cur === "draft") return cur;
  const steps = cur === "paused" || cur === "cancelled" ? await db.agentStep.findMany({ where: { runId } }) : await settle(runId);
  if (!steps.length) return cur;
  const now = new Date();
  const status = deriveRunStatus(steps.map(lite), cur);
  let nextAt = runNextAt(steps.map((s) => ({ ...s, status: s.status as StepStatus })), now);
  if (status === "awaiting_approval") {
    const soon = await db.agentApproval.findFirst({ where: { ownerId, runId, status: "pending", expiresAt: { not: null } }, orderBy: { expiresAt: "asc" }, select: { expiresAt: true } });
    if (soon?.expiresAt && (!nextAt || soon.expiresAt < nextAt)) nextAt = soon.expiresAt;
  }
  const final = FINAL_RUN.includes(status);
  const data = {
    status,
    nextAt: final || status === "paused" || status === "cancelled" ? null : nextAt,
    ...(final && !run.completedAt ? { completedAt: now } : {}),
    ...(status !== "awaiting_info" && cur === "awaiting_info" ? { question: null } : {}),
  };
  const moved = await db.agentRun.updateMany({ where: { id: runId, status: cur }, data });
  if (moved.count && status !== cur) {
    await agentEvent(ownerId, { runId, actor: "system", type: "run_status", level: status === "failed" ? "error" : "info", summary: `Task is now: ${RUN_LABEL[status].toLowerCase()}.` });
    const href = `/agent?run=${runId}`;
    const title = clip(run.instruction, 80);
    if (status === "completed" || status === "partial")
      await notifyAgent(ownerId, "agent_done", { runId, title: status === "completed" ? "Agent task done" : "Agent task partly done", body: title, href });
    if (status === "failed") await notifyAgent(ownerId, "agent_failed", { runId, title: "Agent task failed", body: title, href });
  }
  return moved.count ? status : ((await db.agentRun.findFirst({ where: { id: runId }, select: { status: true } }))?.status as RunStatus) ?? status;
}

/* ------------------------------------------------------------------ creator controls */

export async function pauseRun(ownerId: string, runId: string, actorId?: string): Promise<RunView> {
  const run = await loadRun(ownerId, runId);
  const moved = await db.agentRun.updateMany({ where: { id: runId, ownerId, status: { notIn: [...FINAL_RUN, "paused"] } }, data: { status: "paused", nextAt: null } });
  if (!moved.count) throw new HttpError(409, run.status === "paused" ? "This task is already paused." : "This task already finished.", "NOT_ACTIVE");
  await agentEvent(ownerId, { runId, actorId, actor: "creator", type: "run_paused", summary: "Task paused." });
  return runView(ownerId, runId);
}

export async function resumeRun(ownerId: string, runId: string, opts: { actorId?: string; role?: WorkspaceRole } = {}): Promise<RunView> {
  await loadRun(ownerId, runId);
  await assertAgentAccess(ownerId, opts.role ?? "owner", { newRun: false });
  const moved = await db.agentRun.updateMany({ where: { id: runId, ownerId, status: "paused" }, data: { status: "queued", nextAt: new Date() } });
  if (!moved.count) throw new HttpError(409, "This task isn't paused.", "NOT_PAUSED");
  await agentEvent(ownerId, { runId, actorId: opts.actorId, actor: "creator", type: "run_resumed", summary: "Task resumed." });
  await syncRun(ownerId, runId);
  return runView(ownerId, runId);
}

/** Cancels what has not happened yet. A step mid-way finishes on its own; nothing already sent is undone. */
export async function cancelRun(ownerId: string, runId: string, actorId?: string): Promise<RunView> {
  await loadRun(ownerId, runId);
  const now = new Date();
  const moved = await db.agentRun.updateMany({ where: { id: runId, ownerId, status: { notIn: FINAL_RUN } }, data: { status: "cancelled", nextAt: null, completedAt: now } });
  if (!moved.count) throw new HttpError(409, "This task already finished.", "NOT_ACTIVE");
  await db.agentStep.updateMany({ where: { runId, ownerId, status: { in: [...OPEN_STEP, "waiting_approval"] } }, data: { status: "cancelled", finishedAt: now, nextAt: null } });
  await db.agentApproval.updateMany({ where: { ownerId, runId, status: { in: ["pending", "approved"] } }, data: { status: "expired", decidedAt: now } });
  await agentEvent(ownerId, { runId, actorId, actor: "creator", type: "run_cancelled", summary: "Task cancelled." });
  return runView(ownerId, runId);
}

/** The creator's answer to the agent's question: re-plans a run that had no steps, or hands it to the waiting step. */
export async function answerRun(ownerId: string, runId: string, text: string, opts: { actorId?: string; role?: WorkspaceRole; scope?: string[] | null; tools?: ToolLookup } = {}): Promise<RunView> {
  const answer = text.trim().slice(0, 2000);
  if (!answer) throw new HttpError(400, "Type an answer first.", "EMPTY");
  const run = await loadRun(ownerId, runId);
  await assertAgentAccess(ownerId, opts.role ?? "owner", { newRun: false });
  const step = await db.agentStep.findFirst({ where: { runId, ownerId, status: "waiting", outcome: "needs_info" }, orderBy: { idx: "asc" } });
  if (step) {
    await db.agentStep.updateMany({ where: { id: step.id, status: "waiting" }, data: { status: "ready", outcome: null, nextAt: null, output: JSON.stringify({ client: { answer } }) } });
    await db.agentRun.updateMany({ where: { id: runId, status: { in: ["awaiting_info", "running", "queued"] } }, data: { status: "queued", question: null, nextAt: new Date() } });
  } else {
    const count = await db.agentStep.count({ where: { runId } });
    if (run.status !== "awaiting_info" || count) throw new HttpError(409, "The agent isn't waiting for an answer on this task.", "NOT_WAITING");
    const moved = await db.agentRun.updateMany({ where: { id: runId, status: "awaiting_info" }, data: { status: "planning", question: null } });
    if (!moved.count) throw new HttpError(409, "The agent isn't waiting for an answer on this task.", "NOT_WAITING");
    const fresh = await loadRun(ownerId, runId);
    const instruction = clip(`${run.instruction}\n\nAnswer to "${run.question ?? "your question"}": ${answer}`, MAX_INSTRUCTION);
    await db.agentRun.update({ where: { id: runId }, data: { instruction } });
    await planAndStore({ ...fresh, instruction }, opts.scope ?? null, instruction, opts.tools).catch(async () => {
      await db.agentRun.updateMany({ where: { id: runId, status: "planning" }, data: { status: "failed", error: "The agent couldn't plan this. Try saying it another way." } });
    });
  }
  await agentEvent(ownerId, { runId, actorId: opts.actorId, actor: "creator", type: "run_answered", summary: "You answered the agent's question." });
  return runView(ownerId, runId);
}

/** Tries a failed or blocked step again (after a reconnect, more credits...). Steps skipped only because of it reopen. */
export async function retryStep(ownerId: string, runId: string, stepId: string, opts: { actorId?: string; role?: WorkspaceRole } = {}): Promise<RunView> {
  const run = await loadRun(ownerId, runId);
  const step = await loadStep(ownerId, runId, stepId);
  if (run.status === "cancelled") throw new HttpError(409, "This task was cancelled. Start a new one.", "CANCELLED");
  await assertAgentAccess(ownerId, opts.role ?? "owner", { newRun: false });
  const moved = await db.agentStep.updateMany({
    where: { id: step.id, status: { in: ["failed", "blocked"] } },
    data: { status: "ready", outcome: null, message: null, error: null, attempts: 0, nextAt: null, finishedAt: null, leaseUntil: null },
  });
  if (!moved.count) throw new HttpError(409, "Only a failed step can be tried again.", "NOT_FAILED");
  const steps = await db.agentStep.findMany({ where: { runId }, select: { id: true, key: true, dependsOn: true, status: true, error: true } });
  const reopen = new Set(dependantsOf(steps.map((s) => ({ key: s.key, dependsOn: ids(s.dependsOn) })), step.key));
  for (const s of steps) {
    if (!reopen.has(s.key) || s.status !== "skipped" || !s.error?.startsWith("dep:")) continue;
    await db.agentStep.updateMany({ where: { id: s.id, status: "skipped" }, data: { status: "pending", message: null, error: null, finishedAt: null } });
  }
  if (run.status !== "paused") await db.agentRun.updateMany({ where: { id: runId, status: run.status }, data: { status: "queued", nextAt: new Date(), completedAt: null } });
  await agentEvent(ownerId, { runId, stepId, actorId: opts.actorId, actor: "creator", type: "step_retry", summary: `Trying again: ${step.title}` });
  return runView(ownerId, runId);
}

/**
 * The open tab finished a needs_client step (frames of a video). The data is handed straight to the tool in this
 * request and never stored: only the tool's result (the analysis) is kept.
 */
export async function submitClientResult(ownerId: string, runId: string, stepId: string, data: unknown, opts: Partial<AdvanceOpts> = {}): Promise<RunView> {
  const step = await loadStep(ownerId, runId, stepId);
  if (step.status !== "waiting" || step.outcome !== "needs_client") throw new HttpError(409, "This step isn't waiting for the tab.", "NOT_WAITING");
  const start = Date.now();
  const lease = await claimRun(ownerId, runId, new Date());
  if (!lease) throw new HttpError(409, "The agent is busy with this task. Try again in a moment.", "BUSY");
  try {
    await drive(ownerId, runId, { budgetMs: opts.budgetMs ?? 15_000, tools: opts.tools }, start + (opts.budgetMs ?? 15_000), { stepId, client: data });
  } finally {
    await releaseRun(runId, lease).catch(() => null);
  }
  await syncRun(ownerId, runId);
  return runView(ownerId, runId);
}

/* ------------------------------------------------------------------ approvals */

export type Decision = "approve" | "reject" | "request_changes" | "edit";
export type DecideOpts = { version?: number; note?: string | null; changes?: unknown; tools?: ToolLookup; budgetMs?: number; scope?: string[] | null };

const DECIDE_CODE: Record<"forbidden" | "not_pending" | "expired" | "changed", [number, string]> = {
  forbidden: [403, "ROLE"],
  not_pending: [409, "NOT_PENDING"],
  expired: [409, "APPROVAL_EXPIRED"],
  changed: [409, "APPROVAL_CHANGED"],
};

/**
 * The creator's decision on one request. Approve re-builds the action from the current state and only runs it
 * when it still hashes the same; it never covers any other request. Edit writes the change through the tool and
 * approves the new version.
 */
export async function decideApproval(ownerId: string, actorId: string, role: WorkspaceRole, approvalId: string, decision: Decision, opts: DecideOpts = {}): Promise<{ approval: ApprovalView; run: RunView | null }> {
  const a = await db.agentApproval.findFirst({ where: { id: approvalId, ownerId } });
  if (!a) throw new HttpError(404, "That request wasn't found.", "NOT_FOUND");
  if (opts.version !== undefined && opts.version !== a.version)
    throw new HttpError(409, "This request has a newer version. Review it first.", "APPROVAL_CHANGED");
  const now = new Date();
  const note = opts.note ? clip(opts.note.trim(), 1000) : null;
  const lookup = lookupOf(opts.tools);
  const run = a.runId ? await db.agentRun.findFirst({ where: { id: a.runId, ownerId } }) : null;
  const step = a.stepId ? await db.agentStep.findFirst({ where: { id: a.stepId, ownerId } }) : null;
  const tool = step ? lookup(step.tool) : null;
  const shape = { kind: a.kind as ApprovalKind, accountId: a.accountId, platform: a.platform, payload: parseJson<unknown>(a.payload, null) };
  if (run && isRunFinal(run.status as RunStatus) && decision !== "reject")
    throw new HttpError(409, "This task already finished, so this request can't be used.", "NOT_ACTIVE");
  if (decision !== "reject") await assertAgentAccess(ownerId, role, { newRun: false });

  const turn = async (): Promise<Turn | null> =>
    run && step ? { run, settings: await getAgentSettings(ownerId), tz: await ownerTimezone(ownerId), lookup, deadline: Date.now() + 5000 } : null;
  const fail = (code: keyof typeof DECIDE_CODE, message: string): never => {
    const [status, c] = DECIDE_CODE[code];
    throw new HttpError(status, message, c);
  };

  let current: typeof shape | null = shape;
  if (decision === "approve" || decision === "edit") {
    const t = await turn();
    if (t && step && tool?.current) {
      const parsed = tool.input.safeParse(parseJson<unknown>(step.input, {}));
      const ctx = toolCtx(t, step, depsOf(step, await db.agentStep.findMany({ where: { runId: step.runId } })), { scope: opts.scope ?? null });
      current = parsed.success ? await tool.current(ctx, parsed.data, shape).then((c) => (c ? { kind: c.kind, accountId: c.accountId ?? null, platform: c.platform ?? null, payload: c.payload } : null)).catch(() => null) : null;
    } else if (!step && (a.kind === "comment_reply" || a.kind === "dm_reply")) {
      const p = shape.payload as { inboxItemId?: string } | null;
      const { currentReplyAction } = await import("./community");
      current = p?.inboxItemId ? await currentReplyAction(ownerId, p.inboxItemId) : null;
    }
  }
  const check = checkDecision({ approval: a, current, role, now, decision: decision === "edit" ? "request_changes" : decision });
  if (!check.ok) {
    if (check.code === "expired") await db.agentApproval.updateMany({ where: { id: a.id, status: "pending" }, data: { status: "expired", decidedAt: now } });
    fail(check.code, check.message);
  }

  if (decision === "edit") {
    if (!step && (a.kind === "comment_reply" || a.kind === "dm_reply")) return editReplyApproval(ownerId, actorId, a, opts);
    const t = await turn();
    if (!t || !step || !tool?.edit) throw new HttpError(409, "This can't be edited here. Change it where it was made, then ask again.", "NOT_EDITABLE");
    const parsed = tool.input.safeParse(parseJson<unknown>(step.input, {}));
    if (!parsed.success) throw new HttpError(409, "This step can't be edited any more.", "NOT_EDITABLE");
    const ctx = toolCtx(t, step, depsOf(step, await db.agentStep.findMany({ where: { runId: step.runId } })), { scope: opts.scope ?? null });
    const r = await tool.edit(ctx, parsed.data, { payload: shape.payload }, opts.changes);
    if (r.outcome !== "needs_approval" || !r.approval) throw new HttpError(400, r.message || "That change couldn't be used.", "EDIT_REFUSED");
    const lock = await db.agentApproval.updateMany({ where: { id: a.id, status: "pending" }, data: { status: "superseded", decidedById: actorId, decidedAt: now, note } });
    if (!lock.count) fail("not_pending", "This request was already decided.");
    const fresh = await storeApproval(run!, step, r.approval);
    await agentEvent(ownerId, { runId: run!.id, stepId: step.id, actorId, actor: "creator", type: "approval_edited", summary: "You edited the request." });
    return decideApproval(ownerId, actorId, role, fresh.id, "approve", { ...opts, version: fresh.version, changes: undefined });
  }

  const status: ApprovalStatus = decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "changes_requested";
  const moved = await db.agentApproval.updateMany({ where: { id: a.id, status: "pending", version: a.version }, data: { status, decidedById: actorId, decidedAt: now, note } });
  if (!moved.count) fail("not_pending", "This request was already decided.");
  await agentEvent(ownerId, { runId: a.runId, stepId: a.stepId, actorId, actor: "creator", type: `approval_${status}`, summary: `${status === "approved" ? "Approved" : status === "rejected" ? "Turned down" : "Asked for changes"}: ${clip(a.summary, 200)}` });

  if (step) {
    if (decision === "approve") {
      await db.agentStep.updateMany({ where: { id: step.id, status: "waiting_approval" }, data: { status: "ready", nextAt: null } });
    } else if (decision === "reject") {
      const off = await db.agentStep.updateMany({ where: { id: step.id, status: "waiting_approval" }, data: { status: "skipped", message: "You turned this down, so it was not done.", finishedAt: now } });
      // A turned-down action did not happen, so what builds on it is skipped too (settle would do the same a pass later).
      if (off.count) await skipDependants(step.runId, step.key, step.title, now);
    } else {
      await db.agentStep.updateMany({ where: { id: step.id, status: "waiting_approval" }, data: { status: "ready", nextAt: null, output: JSON.stringify({ client: { changes: note ?? "" } }) } });
    }
    if (run && run.status !== "paused") {
      await db.agentRun.updateMany({ where: { id: run.id, status: run.status }, data: { status: "queued", nextAt: now } });
      if (decision === "reject") await syncRun(ownerId, run.id);
      else await advanceRun(ownerId, run.id, { budgetMs: opts.budgetMs ?? 8000, tools: opts.tools }).catch((e) => console.error("[agent] advance after decision", e instanceof Error ? e.message : e));
    }
  } else if (decision === "approve" && (a.kind === "comment_reply" || a.kind === "dm_reply")) {
    const { executeReplyApproval } = await import("./community");
    const sent = await executeReplyApproval({ ownerId, actorId, scope: opts.scope ?? null, approval: a });
    if (sent.outcome === "unknown") {
      // The reply may be live already: never reopen it, or one more click could post it twice.
      await db.agentApproval.updateMany({ where: { id: a.id, status: "approved" }, data: { status: "expired", note: UNCLEAR_SEND } });
      throw new HttpError(409, UNCLEAR_SEND, sent.code ?? "SEND_UNCLEAR");
    }
    if (sent.outcome !== "ok") {
      await db.agentApproval.updateMany({ where: { id: a.id, status: "approved" }, data: { status: "pending", decidedById: null, decidedAt: null } });
      throw new HttpError(sent.outcome === "rate_limited" ? 429 : 409, sent.message, sent.code ?? "NOT_SENT");
    }
  }
  return { approval: await approvalViewOf(ownerId, a.id), run: a.runId ? await runView(ownerId, a.runId).catch(() => null) : null };
}

const UNCLEAR_SEND = "The result of sending was unclear. Check the platform, then send from the inbox if the reply is not there.";

/**
 * Edit-and-approve for a reply request made outside a step (inbox sync, monitoring). Only the text comes from the
 * browser; which message it answers comes from the stored request. checkDecision (role, pending, expiry) already ran.
 */
async function editReplyApproval(ownerId: string, actorId: string, a: ApprovalRow, opts: DecideOpts): Promise<{ approval: ApprovalView; run: RunView | null }> {
  const { replyLimit } = await import("./policy-core");
  const payload = parseJson<{ inboxItemId?: unknown } | null>(a.payload, null);
  const inboxItemId = typeof payload?.inboxItemId === "string" ? payload.inboxItemId : null;
  if (!inboxItemId) throw new HttpError(409, "This request can't be read, so nothing was sent.", "NOT_EDITABLE");
  const max = replyLimit(a.platform as Platform, a.kind === "dm_reply" ? "dm" : "comment");
  const parsed = z.object({ text: z.string().trim().min(1, "Write the reply first.").max(max, `Keep the reply under ${max} characters.`) }).safeParse(opts.changes);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "That reply couldn't be used.", "EDIT_REFUSED");
  const { sendInboxReply } = await import("./community");
  const sent = await sendInboxReply({ ownerId, actorId, scope: opts.scope ?? null, inboxItemId, text: parsed.data.text, source: "creator", approvalId: a.id });
  if (sent.outcome === "unknown") {
    // The edited reply may be live already: close the request, so Approve can't post the first draft on top of it.
    await db.agentApproval.updateMany({ where: { id: a.id, ownerId, status: "pending" }, data: { status: "expired", decidedById: actorId, decidedAt: new Date(), note: UNCLEAR_SEND } });
    throw new HttpError(409, UNCLEAR_SEND, sent.code ?? "SEND_UNCLEAR");
  }
  if (sent.outcome !== "ok") throw new HttpError(sent.outcome === "rate_limited" ? 429 : 409, sent.message, sent.code ?? "NOT_SENT");
  await agentEvent(ownerId, { runId: a.runId, actorId, actor: "creator", type: "approval_edited", summary: "You edited and sent a reply." });
  return { approval: await approvalViewOf(ownerId, a.id), run: a.runId ? await runView(ownerId, a.runId).catch(() => null) : null };
}

/* ------------------------------------------------------------------ stop */

export type StopResult = { runsPaused: number; stepsCancelled: number; approvalsExpired: number; postsUnscheduled: number; postsKept: { id: string; scheduledAt: string | null }[] };

/**
 * Stops everything at once: no new step starts, waiting steps that can be cancelled are, open reply requests end.
 * Posts the agent scheduled stay booked (and are listed) unless the creator asked to take them off the schedule.
 */
export async function emergencyStop(ownerId: string, actorId: string, opts: { reason?: string | null; unscheduleAgentPosts?: boolean; tools?: ToolLookup } = {}): Promise<StopResult> {
  const now = new Date();
  const reason = opts.reason ? clip(opts.reason.trim(), 300) : null;
  await db.agentSettings.upsert({
    where: { ownerId },
    create: { ownerId, stoppedAt: now, stoppedById: actorId, stopReason: reason },
    update: { stoppedAt: now, stoppedById: actorId, stopReason: reason },
  });
  const runs = await db.agentRun.findMany({ where: { ownerId, status: { notIn: [...FINAL_RUN, "paused"] } }, select: { id: true }, take: 200 });
  const runIds = runs.map((r) => r.id);
  const paused = runIds.length ? await db.agentRun.updateMany({ where: { id: { in: runIds }, status: { notIn: [...FINAL_RUN, "paused"] } }, data: { status: "paused", nextAt: null } }) : { count: 0 };
  const lookup = lookupOf(opts.tools);
  const open = await db.agentStep.findMany({ where: { ownerId, status: { in: OPEN_STEP }, run: { status: "paused" } }, select: { id: true, tool: true, status: true }, take: 500 });
  let stepsCancelled = 0;
  for (const s of open) {
    const tool = lookup(s.tool);
    if (tool && !tool.cancellable) continue;
    const c = await db.agentStep.updateMany({ where: { id: s.id, status: s.status }, data: { status: "cancelled", message: "Stopped by the emergency stop.", finishedAt: now, nextAt: null } });
    stepsCancelled += c.count;
  }
  const expired = await db.agentApproval.updateMany({ where: { ownerId, status: "pending", kind: { in: ["comment_reply", "dm_reply"] } }, data: { status: "expired", decidedAt: now, note: "Ended by the emergency stop." } });
  const scheduled = await db.post.findMany({ where: { userId: ownerId, status: "scheduled", clientKey: { startsWith: "agent:" } }, select: { id: true, scheduledAt: true }, take: 50 });
  let postsUnscheduled = 0;
  const kept: StopResult["postsKept"] = [];
  const user = opts.unscheduleAgentPosts && scheduled.length ? await apiKeyUser(actorId, ownerId).catch(() => null) : null;
  for (const p of scheduled) {
    if (user) {
      const r = await unschedulePost(user, p.id).catch((e) => (console.error("[agent] stop unschedule", e instanceof Error ? e.message : e), null));
      if (r && "unscheduled" in r && r.unscheduled) {
        postsUnscheduled++;
        continue;
      }
    }
    kept.push({ id: p.id, scheduledAt: iso(p.scheduledAt) });
  }
  const result: StopResult = { runsPaused: paused.count, stepsCancelled, approvalsExpired: expired.count, postsUnscheduled, postsKept: kept };
  await agentEvent(ownerId, { actorId, actor: "creator", type: "agent_stopped", level: "warn", summary: `Emergency stop: ${paused.count} task(s) paused, ${stepsCancelled} step(s) cancelled.`, data: { ...result, postsKept: kept.length, reason: reason ?? undefined } });
  await notifyAgent(ownerId, "agent_stopped", { ref: String(now.getTime()), title: "The agent is stopped", body: "Nothing new runs until you reactivate it.", href: "/agent" });
  return result;
}

/** Lifts the stop. Paused runs stay paused until the creator resumes each one. */
export async function reactivate(ownerId: string, actorId: string) {
  await db.agentSettings.upsert({ where: { ownerId }, create: { ownerId }, update: { stoppedAt: null, stoppedById: null, stopReason: null } });
  await agentEvent(ownerId, { actorId, actor: "creator", type: "agent_reactivated", summary: "The agent was reactivated. Paused tasks stay paused until you resume them." });
  return settingsView(await getAgentSettings(ownerId), await settingsUpdatedAt(ownerId));
}

/* ------------------------------------------------------------------ sweep */

/**
 * Called by the cron sweep (skipped when the sweep is shed): a few due runs, one per owner, inside a small time
 * budget. advanceRun re-checks every gate (stop, suspension, plan, admin switch) before each step.
 */
export async function sweepAgents(now: Date, opts: { tools?: ToolLookup } = {}): Promise<{ ran: number; runs: number; off?: boolean }> {
  const cfg = await agentConfig();
  if (!cfg.enabled || cfg.maxRunsPerTick <= 0) return { ran: 0, runs: 0, off: true };
  const deadline = Date.now() + cfg.sweepBudgetMs;
  const due = await db.agentRun.findMany({
    where: {
      status: { in: ["queued", "running", "awaiting_approval"] },
      OR: [{ nextAt: { lte: now } }, { status: "running", leaseUntil: { lt: now } }],
    },
    orderBy: { nextAt: "asc" },
    select: { id: true, ownerId: true },
    take: 20,
  });
  const owners = new Set<string>();
  let ran = 0;
  let runs = 0;
  for (const r of due) {
    if (runs >= cfg.maxRunsPerTick || Date.now() >= deadline) break;
    if (owners.has(r.ownerId)) continue;
    owners.add(r.ownerId);
    runs++;
    const res = await advanceRun(r.ownerId, r.id, { budgetMs: deadline - Date.now(), tools: opts.tools }).catch((e) => (console.error("[agent] sweep", e instanceof Error ? e.message : e), null));
    ran += res?.ran ?? 0;
  }
  // R1565: approved changes to existing posts whose tab was closed carry on here, inside the same budget.
  await sweepOperations(now, deadline).catch((e) => console.error("[agent] sweep operations", e instanceof Error ? e.message : e));
  return { ran, runs };
}

/* ------------------------------------------------------------------ views */

function safeOutput(raw: string | null): unknown {
  const v = parseJson<unknown>(raw, null);
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  const { client: _client, ...rest } = v as Record<string, unknown>;
  return rest;
}

/** What a step links to: a tool's own `links`, the post it made (`link`) and the plans page (`upgrade`). Own-site paths only. */
export function linksOf(output: unknown): LinkView[] {
  if (!output || typeof output !== "object" || Array.isArray(output)) return [];
  const o = output as { links?: unknown; link?: unknown; upgrade?: unknown };
  const raw: unknown[] = Array.isArray(o.links) ? [...o.links] : [];
  if (typeof o.link === "string") raw.push({ label: "Open post", href: o.link });
  if (typeof o.upgrade === "string") raw.push({ label: "See plans", href: o.upgrade });
  return raw
    .filter((l): l is LinkView => !!l && typeof (l as LinkView).label === "string" && typeof (l as LinkView).href === "string" && /^\/(?![\/\\])/.test((l as LinkView).href))
    .slice(0, 5)
    .map((l) => ({ label: clip(l.label, 80), href: clip(l.href, 300) }));
}

export function stepView(s: StepRow, approvalId: string | null): StepView {
  const output = safeOutput(s.output);
  const input = parseJson<Record<string, unknown>>(s.input, {});
  const mediaId = (output && typeof output === "object" ? (output as { mediaId?: unknown }).mediaId : null) ?? input.mediaId;
  return {
    id: s.id,
    key: s.key,
    idx: s.idx,
    tool: s.tool as AgentToolName,
    title: s.title,
    status: s.status as StepStatus,
    outcome: (s.outcome as Outcome | null) ?? null,
    message: s.message,
    attempts: s.attempts,
    maxAttempts: s.maxAttempts,
    nextAt: iso(s.nextAt),
    startedAt: iso(s.startedAt),
    finishedAt: iso(s.finishedAt),
    approvalId,
    output,
    links: linksOf(output),
    needsClient: s.status === "waiting" && s.outcome === "needs_client" && typeof mediaId === "string" ? { kind: "frames", mediaId } : null,
  };
}

type AccountLite = { id: string; platform: string; username: string; displayName: string | null; platformUserId: string };

async function accountsById(ownerId: string, idList: (string | null)[]): Promise<Map<string, AccountLite>> {
  const want = [...new Set(idList.filter((x): x is string => !!x))];
  if (!want.length) return new Map();
  const rows = await db.socialAccount.findMany({ where: { userId: ownerId, id: { in: want } }, select: { id: true, platform: true, username: true, displayName: true, platformUserId: true } });
  return new Map(rows.map((r) => [r.id, r]));
}

function approvalView(a: ApprovalRow, acct: AccountLite | undefined): ApprovalView {
  return {
    id: a.id,
    runId: a.runId,
    stepId: a.stepId,
    kind: a.kind as ApprovalKind,
    platform: (a.platform as Platform | null) ?? null,
    accountId: a.accountId,
    accountLabel: acct ? (fmtHandle(acct.username) || acct.displayName) : null,
    summary: a.summary,
    payload: parseJson<unknown>(a.payload, null),
    risk: a.risk as Risk,
    reason: a.reason,
    context: parseJson<unknown>(a.context, null),
    status: a.status as ApprovalStatus,
    version: a.version,
    practice: !!acct && isPracticeAccount(acct),
    expiresAt: iso(a.expiresAt),
    createdAt: a.createdAt.toISOString(),
    decidedAt: iso(a.decidedAt),
    note: a.note,
  };
}

async function approvalViews(ownerId: string, rows: ApprovalRow[]): Promise<ApprovalView[]> {
  const accts = await accountsById(ownerId, rows.map((r) => r.accountId));
  return rows.map((r) => approvalView(r, r.accountId ? accts.get(r.accountId) : undefined));
}

async function approvalViewOf(ownerId: string, id: string): Promise<ApprovalView> {
  const row = await db.agentApproval.findFirst({ where: { id, ownerId } });
  if (!row) throw new HttpError(404, "That request wasn't found.", "NOT_FOUND");
  return (await approvalViews(ownerId, [row]))[0];
}

/** Practice when every account the run touches is a practice account (and it touches at least one). */
async function runPractice(ownerId: string, run: RunRow, approvals: ApprovalRow[]): Promise<boolean> {
  let want = ids(run.accountIds);
  if (!want.length) want = approvals.map((a) => a.accountId).filter((x): x is string => !!x);
  const rows = want.length
    ? [...(await accountsById(ownerId, want)).values()]
    : await db.socialAccount.findMany({ where: { userId: ownerId, status: "connected" }, select: { id: true, platform: true, username: true, displayName: true, platformUserId: true }, take: 50 });
  return rows.length > 0 && rows.every((r) => isPracticeAccount(r));
}

function listItem(run: RunRow, steps: { status: string }[]): RunListItem {
  return {
    id: run.id,
    instruction: run.instruction,
    status: run.status as RunStatus,
    stepsDone: steps.filter((s) => s.status === "done").length,
    stepsTotal: steps.length,
    createdAt: run.createdAt.toISOString(),
    updatedAt: run.updatedAt.toISOString(),
  };
}

export async function runView(ownerId: string, runId: string): Promise<RunView> {
  const run = await loadRun(ownerId, runId);
  const [steps, approvals] = await Promise.all([
    db.agentStep.findMany({ where: { runId, ownerId }, orderBy: { idx: "asc" }, take: 50 }),
    db.agentApproval.findMany({ where: { runId, ownerId }, orderBy: { createdAt: "desc" }, take: 50 }),
  ]);
  const latest = new Map<string, string>();
  for (const a of approvals) if (a.stepId && !latest.has(a.stepId)) latest.set(a.stepId, a.id);
  const open = approvals.filter((a) => a.status === "pending");
  return {
    ...listItem(run, steps),
    conversationId: run.conversationId,
    type: run.type,
    question: run.question,
    outcome: run.outcome,
    error: run.error,
    completedAt: iso(run.completedAt),
    practice: await runPractice(ownerId, run, approvals),
    steps: steps.map((s) => stepView(s, latest.get(s.id) ?? null)),
    approvals: await approvalViews(ownerId, open),
  };
}

export async function listRuns(ownerId: string, opts: { cursor?: string | null; take?: number } = {}): Promise<{ runs: RunListItem[]; next: string | null }> {
  const take = Math.min(Math.max(opts.take ?? 20, 1), 50);
  const rows = await db.agentRun.findMany({
    where: { ownerId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: take + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, take);
  const steps = page.length ? await db.agentStep.findMany({ where: { ownerId, runId: { in: page.map((r) => r.id) } }, select: { runId: true, status: true } }) : [];
  return { runs: page.map((r) => listItem(r, steps.filter((s) => s.runId === r.id))), next: rows.length > take ? page[page.length - 1].id : null };
}

export async function listApprovals(ownerId: string, opts: { status?: ApprovalStatus | null; take?: number } = {}): Promise<ApprovalView[]> {
  const rows = await db.agentApproval.findMany({
    where: { ownerId, ...(opts.status ? { status: opts.status } : {}) },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(opts.take ?? 50, 1), 50),
  });
  return approvalViews(ownerId, rows);
}

/* ------------------------------------------------------------------ conversations */

type ConvRow = { id: string; title: string; createdAt: Date; updatedAt: Date; archivedAt: Date | null; actorId: string | null };
type ConvActor = { actorId: string; role: WorkspaceRole };
/** The person who started a chat, the owner or a manager may change it; another editor only reads it. */
const mayChange = (c: Pick<ConvRow, "actorId">, who: ConvActor) => canDecide(who.role) || !c.actorId || c.actorId === who.actorId;
const convItem = (c: ConvRow, status: RunStatus | null = null, who?: ConvActor): ConversationListItem => ({
  id: c.id,
  title: c.title || "New chat",
  updatedAt: c.updatedAt.toISOString(),
  createdAt: c.createdAt.toISOString(),
  archived: !!c.archivedAt,
  status,
  ...(who ? { mine: mayChange(c, who) } : {}),
});
const CONV_SELECT = { id: true, title: true, createdAt: true, updatedAt: true, archivedAt: true, actorId: true } as const;
const messageView = (m: { id: string; role: string; text: string; runId: string | null; taskId?: string | null; createdAt: Date; data?: string | null }): MessageView => ({
  id: m.id,
  role: m.role as MessageView["role"],
  text: m.text,
  runId: m.runId,
  taskId: m.taskId ?? null,
  createdAt: m.createdAt.toISOString(),
  data: readMessageData(m.data),
});
/** R1574: the follow-ups a task turn's answer offers (lib/agent/insight-task.ts), when it has any. */
const turnData = (t: { text: string; data?: MessageData | null }) => storeMessageData(t.data);

/** R1554: the newest run of each chat, so the history list can say what each one is doing. */
async function latestRunStatus(ownerId: string, convIds: string[]): Promise<Map<string, RunStatus>> {
  const out = new Map<string, RunStatus>();
  if (!convIds.length) return out;
  // Only each chat's newest run is read, not every run the chats ever had.
  const tops = await db.agentRun.groupBy({ by: ["conversationId"], where: { ownerId, conversationId: { in: convIds } }, _max: { createdAt: true } });
  const newest = tops.flatMap((t) => (t.conversationId && t._max.createdAt ? [{ conversationId: t.conversationId, createdAt: t._max.createdAt }] : []));
  if (!newest.length) return out;
  const runs = await db.agentRun.findMany({ where: { ownerId, OR: newest }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { conversationId: true, status: true } });
  for (const r of runs) if (r.conversationId && !out.has(r.conversationId)) out.set(r.conversationId, r.status as RunStatus);
  return out;
}

export async function listConversations(ownerId: string, opts: { archived?: boolean; who?: ConvActor } = {}): Promise<ConversationListItem[]> {
  const rows = await db.agentConversation.findMany({ where: { ownerId, archivedAt: opts.archived ? { not: null } : null }, orderBy: { updatedAt: "desc" }, take: 50, select: CONV_SELECT });
  const status = await latestRunStatus(ownerId, rows.map((r) => r.id));
  return rows.map((r) => convItem(r, status.get(r.id) ?? null, opts.who));
}

/**
 * R1574: a chat's account pick kept to the owner's own accounts (and a teammate's scope). Foreign ids are dropped; a
 * pick that keeps none of its ids is refused, so it never turns into "every account". No pick = null (all).
 */
async function ownPick(ownerId: string, scope: readonly string[] | null, ids: readonly string[] | null | undefined): Promise<string[] | null> {
  const want = [...new Set((ids ?? []).filter((x) => typeof x === "string" && x.length > 0))].slice(0, MAX_SCOPE);
  if (!want.length) return null;
  const owned = await db.socialAccount.findMany({ where: { userId: ownerId, id: { in: want } }, select: { id: true } });
  const ok = new Set(owned.map((a) => a.id));
  const kept = want.filter((id) => ok.has(id) && (!scope || scope.includes(id)));
  if (!kept.length) throw new HttpError(400, "None of those accounts are connected to this workspace.", "BAD_ACCOUNT");
  return kept;
}

/** R1574 `pick`: the accounts the new chat starts on (its first message's pick); none = every account the agent may use. */
export async function createConversation(ownerId: string, actorId: string, title?: string | null, pick: { accountIds?: string[] | null; scope?: string[] | null } = {}): Promise<ConversationListItem & { accountIds: string[] | null }> {
  const accountIds = await ownPick(ownerId, pick.scope ?? null, pick.accountIds);
  const c = await db.agentConversation.create({ data: { ownerId, actorId, title: clip((title ?? "").trim(), 120), accountIds: storeScope(accountIds) } });
  return { ...convItem(c), accountIds };
}

const MESSAGE_PAGE = 50;

/**
 * `reach` is who is looking (lib/agent/task.ts reachOf): a member limited to some accounts sees only the tasks they started.
 * R1572 `before` (a message id): the page of messages older than that one, with only the runs and task cards those
 * messages point at, for the chat to merge above what it shows. `hasMore`: there are older messages still.
 */
export async function conversationView(ownerId: string, id: string, reach: Reach = {}, opts: { before?: string | null } = {}): Promise<ConversationView> {
  const c = await db.agentConversation.findFirst({ where: { id, ownerId } });
  if (!c) throw new HttpError(404, "That chat wasn't found.", "NOT_FOUND");
  const anchor = opts.before ? await db.agentMessage.findFirst({ where: { id: opts.before, conversationId: id, ownerId }, select: { id: true, createdAt: true } }) : null;
  if (opts.before && !anchor) throw new HttpError(404, "That message wasn't found.", "NOT_FOUND");
  // Same time, then id: two messages stored in the same millisecond still page in one order.
  const older = anchor ? { OR: [{ createdAt: { lt: anchor.createdAt } }, { createdAt: anchor.createdAt, id: { lt: anchor.id } }] } : {};
  const page = await db.agentMessage.findMany({ where: { conversationId: id, ownerId, ...older }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: MESSAGE_PAGE + 1 });
  const msgs = page.slice(0, MESSAGE_PAGE).reverse();
  const runIds = anchor ? [...new Set(msgs.map((m) => m.runId).filter((r): r is string => !!r))] : null;
  const runs = runIds && !runIds.length ? [] : await db.agentRun.findMany({ where: { conversationId: id, ownerId, ...(runIds ? { id: { in: runIds } } : {}) }, orderBy: { createdAt: "desc" }, take: 50 });
  const steps = runs.length ? await db.agentStep.findMany({ where: { ownerId, runId: { in: runs.map((r) => r.id) } }, select: { runId: true, status: true } }) : [];
  return {
    id: c.id,
    title: c.title || "New chat",
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    archived: !!c.archivedAt,
    accountIds: parseScope(c.accountIds),
    messages: msgs.map(messageView),
    hasMore: page.length > MESSAGE_PAGE,
    runs: runs.reverse().map((r) => listItem(r, steps.filter((s) => s.runId === r.id))),
    // R1565: the tasks on existing posts this chat holds, so their cards come back after a refresh.
    tasks: anchor ? await pageTasks(ownerId, id, msgs, reach) : await taskViews(ownerId, id, 20, reach),
  };
}

/** R1572: the task cards an older page of messages points at, oldest first, for the person looking. */
async function pageTasks(ownerId: string, conversationId: string, msgs: { taskId: string | null }[], reach: Reach): Promise<TaskView[]> {
  const out: TaskView[] = [];
  for (const id of new Set(msgs.map((m) => m.taskId).filter((t): t is string => !!t))) {
    const v = await taskView(ownerId, id, reach);
    if (v && v.conversationId === conversationId) out.push(v);
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * R1554: rename or archive (and bring back) a chat. Only the title and the archive mark change; runs are untouched.
 * R1574 `accountIds`: the chat's account scope (null or [] = every account the agent may use). Tasks and changes it
 * already started keep the accounts they were given.
 */
export const ConversationPatch = z
  .object({ title: z.string().trim().min(1, "Give the chat a name.").max(120), archived: z.boolean(), accountIds: z.array(z.string().min(1).max(64)).max(MAX_SCOPE).nullable() })
  .partial()
  .strict()
  .refine((p) => p.title !== undefined || p.archived !== undefined || p.accountIds !== undefined, "Nothing to change.");

async function ownConversation(ownerId: string, id: string, who: ConvActor) {
  const c = await db.agentConversation.findFirst({ where: { id, ownerId }, select: CONV_SELECT });
  if (!c) throw new HttpError(404, "That chat wasn't found.", "NOT_FOUND");
  if (!mayChange(c, who)) throw new HttpError(403, "Only the person who started this chat, the owner or a manager can change it.", "FORBIDDEN");
  return c;
}

export async function updateConversation(ownerId: string, id: string, patch: { title?: string; archived?: boolean; accountIds?: string[] | null }, who: ConvActor & { scope?: string[] | null }): Promise<ConversationListItem & { accountIds: string[] | null }> {
  const before = await ownConversation(ownerId, id, who);
  // updatedAt is kept: the history orders chats by their last message, and a rename is not one.
  const data: { title?: string; archivedAt?: Date | null; accountIds?: string | null; updatedAt: Date } = { updatedAt: before.updatedAt };
  if (patch.title !== undefined) data.title = clip(patch.title.trim(), 120);
  if (patch.archived !== undefined) data.archivedAt = patch.archived ? new Date() : null;
  if (patch.accountIds !== undefined) data.accountIds = storeScope(await ownPick(ownerId, who.scope ?? null, patch.accountIds));
  await db.agentConversation.updateMany({ where: { id, ownerId }, data });
  const c = await db.agentConversation.findFirst({ where: { id, ownerId }, select: { ...CONV_SELECT, accountIds: true } });
  if (!c) throw new HttpError(404, "That chat wasn't found.", "NOT_FOUND");
  return { ...convItem(c, (await latestRunStatus(ownerId, [id])).get(id) ?? null, who), accountIds: parseScope(c.accountIds) };
}

/**
 * R1574: a message that only changes this chat's accounts ("switch to my YouTube account", "only @handle", "use all
 * accounts"): the answer line and the new scope (undefined: unchanged, when it asks which one or names no account).
 * A chat waiting for an answer keeps the message as that answer, so it is null there.
 */
async function scopeTurn(user: SessionUser, conversationId: string | null, text: string): Promise<{ text: string; accountIds?: string[] | null } | null> {
  if (!scopeVerb(text)) return null;
  const ownerId = user.id;
  let current: string[] | null = null;
  let locked = false;
  if (conversationId) {
    const [c, run, asking] = await Promise.all([
      db.agentConversation.findFirst({ where: { id: conversationId, ownerId }, select: { accountIds: true, actorId: true } }),
      db.agentRun.findFirst({ where: { ownerId, conversationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { status: true } }),
      db.agentTask.count({ where: { ownerId, conversationId, status: "awaiting_clarification" } }),
    ]);
    if (!c || run?.status === "awaiting_info" || asking > 0) return null;
    current = parseScope(c.accountIds);
    // The same rule as changing the chat's accounts from the bar: the person who started it, the owner or a manager.
    locked = !mayChange(c, { actorId: realUserId(user), role: user.role });
  }
  const rows = await db.socialAccount.findMany({ where: { userId: ownerId, ...(user.scope ? { id: { in: user.scope } } : {}) }, orderBy: { createdAt: "asc" }, select: { id: true, platform: true, username: true, displayName: true } });
  const accounts = rows.map((a) => ({ id: a.id, platform: a.platform, handle: a.username, displayName: a.displayName }));
  const sw = scopeSwitch(text, accounts, current);
  if (!sw) return null;
  await assertAgentAccess(ownerId, user.role, { newRun: false, talk: true });
  if (locked && (sw.kind === "all" || sw.kind === "set")) return { text: "Only the person who started this chat, the owner or a manager can change its accounts. Start a new chat to work on other accounts." };
  const settings = await getAgentSettings(ownerId);
  const reply = scopeReply(sw, accounts, settings.permissions, user.scope);
  if (sw.kind === "all") return { text: reply, accountIds: null };
  if (sw.kind === "set") return { text: reply, accountIds: sw.ids };
  return { text: reply };
}

/**
 * R1554: deletes a chat and its messages. A run still working in it would lose the place its answers go, so the
 * delete is refused until that run ends (archive hides it meanwhile). Finished runs are kept: the relation sets
 * their conversationId to null, so Recent tasks and the activity log still show them. Tasks on existing posts that
 * were still waiting for an answer or a yes are cancelled, and their previews are closed.
 */
export async function deleteConversation(ownerId: string, id: string, who: ConvActor): Promise<{ deleted: true; id: string }> {
  await ownConversation(ownerId, id, who);
  // The running check and the deletes are one transaction, so a message sent in between can't start a task in a
  // chat that is going away (sendMessage answers 404 for a chat deleted under it).
  await db.$transaction(async (tx) => {
    const working = await tx.agentRun.count({ where: { ownerId, conversationId: id, status: { notIn: FINAL_RUN } } });
    if (working > 0) throw new HttpError(409, "A task in this chat is still going. Stop it or let it finish, then delete the chat. You can archive it now.", "RUN_ACTIVE");
    await tx.agentRun.updateMany({ where: { ownerId, conversationId: id }, data: { conversationId: null } });
    // A question or a preview that waits in this chat can never be answered once the chat is gone: it is closed
    // with it. Left waiting, written captions would hold their posts ("already written in another chat") for good.
    // R1574: a change blocked on access or waiting for a time decision is a preview too.
    const open = ["awaiting_clarification", ...PREVIEW_STATUSES];
    const waiting = await tx.agentTask.findMany({ where: { ownerId, conversationId: id, status: { in: open } }, select: { id: true, operationId: true } });
    const previews = waiting.map((t) => t.operationId).filter((x): x is string => !!x);
    await tx.agentOperation.updateMany({ where: { ownerId, status: { in: ["preview", "preparing"] }, OR: [{ conversationId: id }, { id: { in: previews } }] }, data: { status: "superseded", idemKey: null } });
    if (waiting.length) await tx.agentTask.updateMany({ where: { ownerId, id: { in: waiting.map((t) => t.id) }, status: { in: open } }, data: { status: "cancelled", finishedAt: new Date(), question: null, replies: null } });
    await tx.agentMessage.deleteMany({ where: { ownerId, conversationId: id } });
    await tx.agentConversation.deleteMany({ where: { id, ownerId } });
  });
  await agentEvent(ownerId, { actorId: who.actorId, actor: "creator", type: "conversation.deleted", summary: "A chat was deleted. Its finished tasks stay in Recent tasks." });
  return { deleted: true, id };
}

export type SendInput = { text: string; mediaIds?: string[]; accountIds?: string[]; clientKey: string };
/** R1572: what the agent says to a request it would have to run while it is paused or switched off. */
export const HELD_REPLY = {
  stopped: "Automation is paused, so I can't start that now. I can still answer questions, look things up and prepare changes for you to approve. Activate the agent in the header to run it.",
  disabled: "The agent is off, so I can't start that now. I can still answer questions, look things up and prepare changes for you to approve. Turn it on in Settings to run it.",
} as const;
/** How long after a first message the same key is still taken as that message sent again. */
const RESEND_WINDOW_MS = 60 * 60_000;
/** A turn answers within seconds. A message this old with no answer lost its turn (the process died): it is run again. */
const CLAIM_STALE_MS = 60_000;

/**
 * A chat turn: stores the creator's message, starts the task, works on it for a few seconds, then answers in
 * plain words with only what the steps report. The same clientKey twice returns the first turn: in a chat the
 * message claims its key before any work starts, so a double send never does the work twice.
 */
export async function sendMessage(user: SessionUser, conversationId: string | null, input: SendInput, opts: { tools?: ToolLookup; budgetMs?: number } = {}): Promise<SendResult> {
  const ownerId = user.id;
  const actorId = realUserId(user);
  const text = input.text.trim();
  if (!text) throw new HttpError(400, "Tell the agent what to do.", "EMPTY");
  const key = clip(input.clientKey, 100);
  const reach = reachOf(user);
  const media = input.mediaIds?.length ? JSON.stringify(input.mediaIds) : null;
  // R1572: a chat is named after what was asked; a short answer ("yes", "this week") leaves it to the next message.
  const title = isFollowUp(text) ? null : chatTitle(text);
  // A new message brings an archived chat back into the list, and names a chat that has no name yet. A name
  // someone gave the chat is never replaced.
  const touch = async (cid: string) => {
    if (title) await db.agentConversation.updateMany({ where: { id: cid, ownerId, title: "" }, data: { title } });
    await db.agentConversation.updateMany({ where: { id: cid, ownerId }, data: { updatedAt: new Date(), archivedAt: null } });
  };
  type Sent = { id: string; conversationId: string; role: string; text: string; runId: string | null; taskId: string | null; createdAt: Date };
  // The first turn's answer, for a message that was already sent with this key. While that turn is still working
  // there is no reply yet: the chat shows it on its next load.
  // The answer to a message: its run's, or its task's (a shared chat can hold someone else's answer in between).
  const replyTo = (prior: Sent) => {
    const mine = { conversationId: prior.conversationId, ownerId, role: "agent" };
    if (prior.runId) return db.agentMessage.findFirst({ where: { ...mine, runId: prior.runId }, orderBy: { createdAt: "desc" } });
    return db.agentMessage.findFirst({ where: { ...mine, runId: null, taskId: prior.taskId, createdAt: { gte: prior.createdAt } }, orderBy: { createdAt: "asc" } });
  };
  const again = async (prior: Sent): Promise<SendResult> => {
    const reply = await replyTo(prior);
    return { message: messageView(prior), reply: reply ? messageView(reply) : null, run: prior.runId ? await runView(ownerId, prior.runId).catch(() => null) : null, task: prior.taskId ? await taskView(ownerId, prior.taskId, reach) : null };
  };
  // A message whose turn never answered and is past any turn's time is taken away, so this send runs it fresh
  // instead of coming back with no reply for ever.
  const lostTurn = async (prior: Sent): Promise<boolean> => {
    if (prior.role !== "user" || prior.createdAt.getTime() > Date.now() - CLAIM_STALE_MS) return false;
    if (await replyTo(prior)) return false;
    await db.agentMessage.deleteMany({ where: { id: prior.id, ownerId } });
    return true;
  };
  let convId = conversationId;
  if (!convId) {
    // A first message sent again (a retry after a dropped answer) gets the chat it already made, not a second one.
    // Looked up through the workspace's latest chats, which is where the indexes are (owner + time, chat + key).
    const latest = await db.agentConversation.findMany({ where: { ownerId, updatedAt: { gte: new Date(Date.now() - RESEND_WINDOW_MS) } }, orderBy: { updatedAt: "desc" }, take: 20, select: { id: true } });
    const prior = latest.length ? await db.agentMessage.findFirst({ where: { conversationId: { in: latest.map((c) => c.id) }, ownerId, role: "user", clientKey: key } }) : null;
    if (prior) {
      if (!(await lostTurn(prior))) return again(prior);
      // The turn that was lost had made the chat: the fresh one carries on in it.
      convId = prior.conversationId;
    }
  }
  // The creator's message, stored before the work so its key is taken (a chat that exists already).
  let claim: Sent | null = null;
  if (convId) {
    const c = await db.agentConversation.findFirst({ where: { id: convId, ownerId }, select: { id: true } });
    if (!c) throw new HttpError(404, "That chat wasn't found.", "NOT_FOUND");
    const sent = await db.agentMessage.findUnique({ where: { conversationId_clientKey: { conversationId: convId, clientKey: key } } });
    if (sent && !(await lostTurn(sent))) return again(sent);
    try {
      claim = await db.agentMessage.create({ data: { conversationId: convId, ownerId, role: "user", text: clip(text, MAX_INSTRUCTION), clientKey: key, mediaIds: media } });
    } catch (e) {
      if ((e as { code?: string })?.code === "P2003") throw new HttpError(404, "That chat was deleted.", "NOT_FOUND");
      if ((e as { code?: string })?.code !== "P2002") throw e;
      const prior = await db.agentMessage.findUnique({ where: { conversationId_clientKey: { conversationId: convId, clientKey: key } } });
      if (!prior) throw e;
      return again(prior);
    }
  }
  // A turn that fails leaves no message behind, so sending it again is a fresh try and not an empty answer.
  let sentId: string | null = claim?.id ?? null;
  const unclaim = async () => {
    if (sentId) await db.agentMessage.deleteMany({ where: { id: sentId, ownerId } }).catch(() => null);
  };
  // R1565: a message about existing posts, or an answer to a task in progress, is a task turn (lib/agent/task.ts):
  // it never starts a new plan. Anything else falls through to the content planner below, unchanged.
  let chatId = convId;
  const newChat = async () => (await createConversation(ownerId, actorId, title, { accountIds: input.accountIds, scope: user.scope })).id;
  // R1574: a message that only switches this chat's accounts is answered in one line and starts no task.
  // R1595: "only Instagram" while the chat is on posts work narrows that work (router v2), not the chat's accounts.
  const narrows = !!convId && yieldsScope(text) && (await routerMode()) === "v2" && yieldsScope(text, (await loadTaskState(ownerId, convId))?.objective ?? null);
  const switched = narrows ? null : await scopeTurn(user, convId, text).catch(async (e) => {
    await unclaim();
    throw e;
  });
  let turn = switched ? { taskId: null, text: switched.text } : await taskTurn(user, convId, text, async () => (chatId ??= await newChat()), { budgetMs: opts.budgetMs }).catch(async (e) => {
    await unclaim();
    throw e;
  });
  if (!turn) {
    // R1572: paused or switched off, the agent still answers. What would start a new plan is held, and it says so;
    // the message and the answer are stored like any task turn's, so a resend with the same key gets this answer.
    const held = await agentGate(ownerId).catch(async (e) => {
      await unclaim();
      throw e;
    });
    if (held.code === "stopped" || held.code === "disabled") turn = { taskId: null, text: HELD_REPLY[held.code] };
  }
  if (!turn) {
    // R1574: the same request that just failed here is not run into the same failure again.
    const again = await repeatTurn(ownerId, convId, text).catch(() => null);
    if (again) turn = { taskId: null, text: again };
  }
  if (turn) {
    const cid = chatId ?? (await newChat());
    if (switched && switched.accountIds !== undefined) await db.agentConversation.updateMany({ where: { id: cid, ownerId }, data: { accountIds: storeScope(switched.accountIds) } });
    let message: MessageView;
    if (claim) {
      if (turn.taskId) await db.agentMessage.updateMany({ where: { id: claim.id, ownerId }, data: { taskId: turn.taskId } });
      message = messageView({ ...claim, taskId: turn.taskId });
    } else {
      try {
        message = messageView(await db.agentMessage.create({ data: { conversationId: cid, ownerId, role: "user", text: clip(text, MAX_INSTRUCTION), taskId: turn.taskId, clientKey: key } }));
        sentId = message.id;
      } catch (e) {
        if ((e as { code?: string })?.code === "P2003") throw new HttpError(404, "That chat was deleted.", "NOT_FOUND");
        if ((e as { code?: string })?.code !== "P2002") throw e;
        const twin = await db.agentMessage.findUnique({ where: { conversationId_clientKey: { conversationId: cid, clientKey: key } } });
        if (!twin) throw e;
        return { message: messageView(twin), reply: null, run: null, task: twin.taskId ? await taskView(ownerId, twin.taskId, reach) : null };
      }
    }
    let reply: MessageView;
    try {
      reply = messageView(await db.agentMessage.create({ data: { conversationId: cid, ownerId, role: "agent", text: turn.text, taskId: turn.taskId, data: turnData(turn) } }));
    } catch (e) {
      // No answer could be stored: the message goes too, so the same send again is a fresh turn with an answer.
      await unclaim();
      if ((e as { code?: string })?.code === "P2003") throw new HttpError(404, "That chat was deleted.", "NOT_FOUND");
      throw e;
    }
    await touch(cid);
    // R1598: captions wait on videos nobody has watched yet: the agent watches them now, in a run of its own.
    const watched = turn.watch?.length ? await watchRun(user, cid, turn.watch, key).catch((e) => {
      console.error("[agent] watch", e instanceof Error ? e.message : e);
      return null;
    }) : null;
    return { message, reply, run: watched, task: turn.taskId ? await taskView(ownerId, turn.taskId, reach) : null, scope: switched && switched.accountIds !== undefined ? { accountIds: switched.accountIds } : null };
  }
  // R1572: the chat's newest run asked a question, and its question is the last thing the agent said here: this
  // message is the answer ("This week"), so the same run carries on instead of a second task starting.
  const answered = convId ? await answerWaiting(user, convId, text, reach, opts.tools).catch(async (e) => {
    await unclaim();
    throw e;
  }) : null;
  const { runId, created } = answered ? { runId: answered, created: false } : await createRun({
    ownerId,
    actorId,
    scope: user.scope,
    role: user.role,
    conversationId: convId,
    clientKey: `chat:${key}`,
    instruction: text,
    mediaIds: input.mediaIds ?? [],
    accountIds: input.accountIds ?? [],
  }).catch(async (e) => {
    await unclaim();
    throw e;
  });
  if (!convId) {
    const run = await db.agentRun.findFirst({ where: { id: runId, ownerId }, select: { conversationId: true } });
    convId = run?.conversationId ?? (await newChat());
    await db.agentRun.updateMany({ where: { id: runId, ownerId, conversationId: null }, data: { conversationId: convId } });
  }
  let message: MessageView;
  // The chat was deleted between the check and this write: the task it just started has nowhere to answer.
  const chatGone = async (): Promise<never> => {
    if (created) await cancelRun(ownerId, runId, actorId).catch(() => null);
    throw new HttpError(404, "That chat was deleted.", "NOT_FOUND");
  };
  if (claim) {
    const kept = await db.agentMessage.updateMany({ where: { id: claim.id, ownerId }, data: { runId } });
    if (!kept.count) await chatGone();
    message = messageView({ ...claim, runId });
  } else {
    try {
      message = messageView(await db.agentMessage.create({ data: { conversationId: convId, ownerId, role: "user", text: clip(text, MAX_INSTRUCTION), runId, clientKey: key, mediaIds: media } }));
      sentId = message.id;
    } catch (e) {
      if ((e as { code?: string })?.code === "P2003") await chatGone();
      if ((e as { code?: string })?.code !== "P2002") throw e;
      const prior = await db.agentMessage.findUnique({ where: { conversationId_clientKey: { conversationId: convId, clientKey: key } } });
      if (!prior) throw e;
      return { message: messageView(prior), reply: null, run: await runView(ownerId, runId).catch(() => null) };
    }
  }
  await advanceRun(ownerId, runId, { budgetMs: opts.budgetMs ?? 8000, tools: opts.tools }).catch((e) => console.error("[agent] advance", e instanceof Error ? e.message : e));
  const run = await runView(ownerId, runId);
  const replyText = runSummary(run, run.steps);
  const reply = messageView(
    await db.agentMessage.create({ data: { conversationId: convId, ownerId, role: "agent", text: replyText, runId } }).catch(async (e) => {
      await unclaim();
      throw e;
    }),
  );
  await touch(convId);
  return { message, reply, run };
}

/**
 * R1572: the run this message answers, or null. A person limited to some accounts answers only their own run. Lost a
 * race (the run stopped waiting in between): null, and the message starts its own run as before.
 */
async function answerWaiting(user: SessionUser, conversationId: string, text: string, reach: Reach, tools?: ToolLookup): Promise<string | null> {
  const ownerId = user.id;
  const [run, said] = await Promise.all([
    db.agentRun.findFirst({ where: { ownerId, conversationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, status: true, actorId: true } }),
    db.agentMessage.findFirst({ where: { ownerId, conversationId, role: "agent" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { runId: true } }),
  ]);
  if (!run || run.status !== "awaiting_info" || said?.runId !== run.id) return null;
  if (reach.actorId && run.actorId !== reach.actorId) return null;
  try {
    await answerRun(ownerId, run.id, text, { actorId: realUserId(user), role: user.role, scope: user.scope, tools });
  } catch (e) {
    if (e instanceof HttpError && e.code === "NOT_WAITING") return null;
    throw e;
  }
  return run.id;
}

/* ------------------------------------------------------------------ home */

export async function homeView(user: SessionUser): Promise<AgentHomeView> {
  const ownerId = user.id;
  const now = new Date();
  const [settings, updatedAt, tz] = await Promise.all([getAgentSettings(ownerId), settingsUpdatedAt(ownerId), ownerTimezone(ownerId)]);
  const [access, usage, accounts, runs, pending, first, activity, conversations, active] = await Promise.all([
    agentAccess(ownerId, user.role),
    agentUsage(ownerId, tz, now),
    accountCapabilities(ownerId, user.scope, settings, now).catch((e) => (console.error("[agent] caps", e instanceof Error ? e.message : e), [])),
    listRuns(ownerId, { take: 10 }),
    db.agentApproval.count({ where: { ownerId, status: "pending" } }),
    db.agentApproval.findMany({ where: { ownerId, status: "pending" }, orderBy: { createdAt: "desc" }, take: 5 }),
    listEvents(ownerId, { take: 10 }),
    listConversations(ownerId, { who: { actorId: realUserId(user), role: user.role } }),
    db.agentRun.findFirst({ where: { ownerId, status: { notIn: FINAL_RUN } }, orderBy: { createdAt: "desc" }, select: { id: true } }),
  ]);
  return {
    settings: settingsView(settings, updatedAt),
    access,
    usage,
    accounts,
    runs: runs.runs,
    activeRun: active ? await runView(ownerId, active.id).catch(() => null) : null,
    approvals: { pending, first: await approvalViews(ownerId, first) },
    activity: activity.events,
    conversations: conversations.slice(0, 20),
  };
}
