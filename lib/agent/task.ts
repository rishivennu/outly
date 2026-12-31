import "server-only";
import type { AgentOperation, AgentTask } from "@prisma/client";
import { realUserId, type SessionUser } from "../auth";
import { db } from "../db";
import { isPlatform, type Platform } from "../domain";
import { HttpError } from "../http";
import { agentGate, assertAgentAccess } from "./access";
import { agentModel } from "./ai";
import { canDecide } from "./approval-core";
import { agentEvent } from "./audit";
import { approveOperation, cancelOperation, captionLanguageOf, decidePastTime, editPreview, listChanges, operationEntities, operationView, postCounts, retryFailed, rewriteAgain, runOperation, settlePreview, undoOperation, UNDOABLE, whatOf, writeMore, type ChangeFilter, type PastChoice, type PreviewResult } from "./bulk";
import { accessText, canGrantNow, deniedIn, grantable, needOf, readOnce } from "./access-need-core";
import { resolveAccountsFor } from "./accounts/resolver";
import { isCaptionLanguage, LANGUAGE_LABEL, languageIn, languageNote, type CaptionLanguage } from "./captions/caption-language-core";
import { parseTags } from "./caption-edit-core";
import { EDITOR_TOOL, isEditorIntent, parseEditorTurn } from "./editor-intent-core";
import { approveEditorTask, editorState, editorTurn, type EditorOpts } from "./editor-task";
import { insightIntent, isInsightIntent, parseInsightTurn } from "./insight-core";
import { approveInsightTask, insightTurn } from "./insight-task";
import { makeRoom } from "./task-waiting";
import { INTENT_SYSTEM, IntentModel, looksOperational, parseTurn, timesIn, turnFromModel, type Entities, type PrefKey, type Turn } from "./intent-core";
import { blockerText, isWhyFailed } from "./outcome-core";
import { hasSecretDetails, NO_ACCOUNT } from "./policy-core";
import { accountNames, resolveAccounts, type Who } from "./posts";
import { permOf, type OnceGrant } from "./operations-core";
import { conversationScope, getAgentSettings, ownerTimezone, saveAgentSettings, savePreferences } from "./settings";
import { mayAutoRun } from "./settings-core";
import { OPEN_STATUSES, PREVIEW_STATUSES, READY_TEXT, TASK_STATUS_LABEL, decide, doneText, isPreviewStatus, isTaskStatus, isWrite, materiallyChanged, missingOf, planChange, readEntities, riskOf, scopeLabel, spreadText, verifyText, type Decision, type TaskCtx, type TaskStatus } from "./task-core";
import { editorTools } from "./tools/editor";
import { runOpsTool } from "./tools/posts";
import { taskToolFor } from "./tools/schedule";
import type { AgentPermissions, AgentPrefs } from "./types";
import { meterTask } from "./usage";
import { heldListText, previewSummaryText, type HeldList } from "./outcome/empty-core";
import type { Resolution } from "./contract";
import { applyResolution } from "./router/execute-core";
import { connectionsStep, diagnosticsOf, finishV2, OPS_UNSURE, resolveV2, routeV2, scheduledPage, scheduledStep, verifyOperation, type V2, type V2Stored } from "./router/execute";
import { countsOf as rowCounts, savePrint } from "./services/bulk-pipeline";
import { analyticsAskOf } from "./services/analytics-core";
import { routerMode } from "./router/route";
import { objectiveOf, refsOf } from "./router/router-core";
import type { ScheduledCard } from "@/components/agent/task-card-core";
import type { AccessAccount, AccessNeed, ChangeLine, MessageData, PostLine, ScheduleVerify, TaskView } from "./views";

/**
 * R1565 Outlly Agent 2.0: a chat turn about EXISTING posts. A task lives across messages: what is known about it
 * (lib/agent/task-core.ts Entities) is stored on AgentTask, so "this week", "Instagram only", "yes" and "undo" are
 * read against the task in progress and never start a new plan.
 *
 *  understand  rules first (lib/agent/intent-core.ts); a model only when the rules don't recognise the message,
 *              and it returns words, never ids or dates.
 *  decide      lib/agent/task-core.ts decide(): start, update, approve, cancel, continue, retry, undo, or pass.
 *  act         through the tools in lib/agent/tools/posts.ts. A change is always a stored preview first; only the
 *              creator's yes (here or on the card) applies it (lib/agent/bulk.ts).
 *
 * `pass` hands the message to the content planner unchanged, so making new content works as before.
 * What the agent says here is counts and labels only; captions never enter a reply, an event or a log.
 */

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const FINISHED_OP = ["completed", "partial", "failed", "cancelled"];
/** `onCard`: the note is the outcome of a yes given on the card, which no chat message carries (R1569). */
/** `captionLanguage` (R1598): the language a caption preview was written in, for its card's language switch. */
type Stored = { list?: { lines: PostLine[]; total: number; title?: string }; note?: string; onCard?: boolean; captionLanguage?: CaptionLanguage; /** R1628: what the task waits to be allowed. */ access?: AccessNeed } & V2Stored;
/** `canGrant` (R1628): this person may let the agent into an account; anyone else is told whom to ask. */
type Doer = Who & { canGrant?: boolean };

export async function whoOf(user: SessionUser, now = new Date()): Promise<Doer> {
  const [settings, tz] = await Promise.all([getAgentSettings(user.id), ownerTimezone(user.id).catch(() => "")]);
  return { ownerId: user.id, actorId: realUserId(user), scope: user.scope ?? null, settings, tz: tz || user.timezone || "UTC", now, reachesAll: !reachOf(user).actorId, canGrant: canDecide(user.role) };
}

/**
 * Who may reach a task, its card and its changes. The owner and a manager with every account reach all of the
 * workspace's tasks. An editor, and anyone limited to some accounts, reaches only the tasks they started: another
 * person's task can be about posts on accounts the rest of the app hides from them. A workspace picked in the top
 * bar narrows `scope` for everyone, so the limit is read from `baseScope` (what the person may work on at all).
 */
export type Reach = { actorId?: string };
/** The accounts this person may work on at all (null: every account). */
function limitOf(user: SessionUser): string[] | null {
  const base = (user as { baseScope?: string[] | null }).baseScope;
  return (base === undefined ? user.scope : base) ?? null;
}
export function reachOf(user: SessionUser): Reach {
  return canDecide(user.role) && limitOf(user) === null ? {} : { actorId: realUserId(user) };
}

/**
 * A person's accounts can be cut down after they started a change. From then on that change is out of their reach
 * like any other they may not see: every button on its card, and a yes, retry, undo, cancel or continue in the
 * chat, finds nothing. It is out of reach when a line is for an account outside their limit, or when one of its
 * posts also goes to such an account (the rule the rest of the app uses for posts, lib/profiles-core.ts).
 */
async function offLimits(user: SessionUser, operationId: string | null): Promise<boolean> {
  const limit = limitOf(user);
  if (limit === null || !operationId) return false;
  if (await db.agentOperationChange.count({ where: { operationId, ownerId: user.id, accountId: { not: null, notIn: limit } } })) return true;
  const posts = (await db.agentOperationChange.groupBy({ by: ["postId"], where: { operationId, ownerId: user.id } })).map((g) => g.postId);
  for (let i = 0; i < posts.length; i += 500) {
    // NOT IN skips destinations with no account yet, the same as postAccountWhere.
    if (await db.postTarget.count({ where: { postId: { in: posts.slice(i, i + 500) }, socialAccountId: { notIn: limit } } })) return true;
  }
  return false;
}

/** A retry sends a post to its platform again: a launch under another name, so it is the owner's or a manager's (lib/team/roles.ts). */
const RETRY_ROLE = "Editors can't publish. Ask the owner or a manager to retry it.";
const MEMORY_ROLE = "Editors can't change what the agent remembers. Ask the owner or a manager.";
const DECIDE_ONLY = new Set<string>(["retry_failed", insightIntent("pause_auto_reply")]);

/** Before a yes, a retry or a continue: an editor never starts a change that publishes. */
async function assertMayRun(user: SessionUser, operationId: string): Promise<void> {
  if (canDecide(user.role)) return;
  const op = await db.agentOperation.findFirst({ where: { id: operationId, ownerId: user.id }, select: { kind: true } });
  if (op?.kind === "retry_failed") throw new HttpError(403, RETRY_ROLE, "ROLE");
}

/* ------------------------------------------------------------------ state */

/**
 * "yes", "retry", "undo", "cancel" and "continue" only ever act on a task this person may reach (reachOf, offLimits).
 * A shared chat can hold a change of the owner's and one of an editor's, both waiting: a person's own waiting task
 * comes first, so their yes is for their own change. Only with none of their own is it the newest one they reach.
 */
async function loadCtx(user: SessionUser, conversationId: string | null): Promise<{ ctx: TaskCtx; open: AgentTask | null; lastOp: AgentOperation | null }> {
  if (!conversationId) return { ctx: { open: null, lastOp: null, lastList: null }, open: null, lastOp: null };
  const ownerId = user.id;
  const reach = reachOf(user);
  const [own, newest, latestOp, list] = await Promise.all([
    reach.actorId ? null : db.agentTask.findFirst({ where: { ownerId, conversationId, actorId: realUserId(user), status: { in: ["planning", "awaiting_clarification", ...PREVIEW_STATUSES] } }, orderBy: { updatedAt: "desc" } }),
    db.agentTask.findFirst({ where: { ownerId, conversationId, ...reach, status: { in: [...OPEN_STATUSES] } }, orderBy: { updatedAt: "desc" } }),
    // The latest change that was approved: previews that were never approved are not something to undo or continue.
    db.agentOperation.findFirst({ where: { ownerId, conversationId, ...reach, approvedAt: { not: null }, status: { notIn: ["preview", "superseded", "preparing"] } }, orderBy: { approvedAt: "desc" } }),
    // R1588: a calendar check is a list too: "spread them out" right after it means the posts it looked at.
    db.agentTask.findFirst({ where: { ownerId, conversationId, ...reach, intent: { in: ["list", "check_schedule"] }, status: "completed" }, orderBy: { updatedAt: "desc" }, select: { entities: true } }),
  ]);
  const picked = own ?? newest;
  const [openOff, lastOff] = await Promise.all([offLimits(user, picked?.operationId ?? null), offLimits(user, latestOp?.id ?? null)]);
  const open = openOff ? null : picked;
  const lastOp = lastOff ? null : latestOp;
  let last: TaskCtx["lastOp"] = null;
  if (lastOp) {
    const [applied, failed] = await Promise.all([db.agentOperationChange.count({ where: { operationId: lastOp.id, status: "applied" } }), db.agentOperationChange.count({ where: { operationId: lastOp.id, status: "failed" } })]);
    const finished = FINISHED_OP.includes(lastOp.status);
    last = { id: lastOp.id, entities: operationEntities(lastOp), status: lastOp.status, undoable: finished && UNDOABLE.has(lastOp.kind) && applied > 0, hasFailed: finished && failed > 0, unfinished: !finished };
  }
  return {
    ctx: {
      // R1568: an Editor task keeps its own state (lib/agent/editor-task.ts); the rules for posts never read it.
      // R1569: so does a lookup task (lib/agent/insight-task.ts).
      open: open && !isEditorIntent(open.intent) && !isInsightIntent(open.intent) && isTaskStatus(open.status) ? { id: open.id, status: open.status, entities: readEntities(parse(open.entities, {})), operationId: open.operationId, access: !!accessOf(open) } : null,
      lastOp: last,
      lastList: list ? readEntities(parse(list.entities, {})) : null,
    },
    open,
    lastOp,
  };
}

/** What a waiting task asked to be allowed, or null once it no longer waits for it. */
const accessOf = (t: Pick<AgentTask, "status" | "result">): AccessNeed | null => (t.status === "needs_permission" ? (parse<Stored>(t.result, {}).access ?? null) : null);

/** The one-time yes given to this task, as long as it is still about the same change. */
function onceOf(t: Pick<AgentTask, "entities">, e: Pick<Entities, "action">): OnceGrant | null {
  const raw = parse<{ action?: unknown }>(t.entities, {});
  return raw.action === e.action ? readOnce(raw, permOf(e.action)) : null;
}

/** Rules first. A model is asked only when they don't recognise the message and it could be about existing posts. */
async function understand(who: Who, text: string, ctx: TaskCtx): Promise<{ turn: Turn; source: "rules" | "model"; aiCalls: number }> {
  const o = { tz: who.tz, now: who.now };
  const turn = parseTurn(text, o);
  if (turn.kind !== "none") return { turn, source: "rules", aiCalls: 0 };
  // While a question waits for words (the text to add, a title), the message is the answer: no model needed.
  const waitingForWords = ctx.open?.status === "awaiting_clarification" && ["text", "find", "title", "tags"].includes(missingOf(ctx.open.entities)?.key ?? "");
  if (waitingForWords || !(looksOperational(text) || ctx.open)) return { turn, source: "rules", aiCalls: 0 };
  if (!(await agentGate(who.ownerId, who.settings)).ok) return { turn, source: "rules", aiCalls: 0 };
  const progress = ctx.open ? `\nTask in progress: ${ctx.open.entities.action ?? "unknown"} (${ctx.open.status}).` : "";
  const raw = await agentModel<unknown>(who.ownerId, INTENT_SYSTEM, `Message: """${clip(text, 2000)}"""${progress}`, { temperature: 0, timeoutMs: 8_000, maxTokens: 500 }).catch((e) => {
    // The plan's AI allowance is off or used up: the rules' answer stands.
    if (e instanceof HttpError) return null;
    throw e;
  });
  const parsed = raw ? IntentModel.safeParse(raw) : null;
  if (!parsed?.success) return { turn, source: "rules", aiCalls: 1 };
  return { turn: turnFromModel(parsed.data, o), source: "model", aiCalls: 1 };
}

/* ------------------------------------------------------------------ acting */

/** `data` (R1574): follow-up suggestions stored on the agent's reply. */
/** `watch` (R1598): videos to watch before their captions can be written; the engine starts that run (engine.ts watchRun). */
export type TurnResult = { taskId: string | null; text: string; data?: MessageData | null; watch?: string[] };
/** `auto`: the change was applied without a yes (the creator's autonomy level); the operation already set the task's status. */
/** `seen` (R1595): what the step looked at and what its rows say (REVIEW2 S8), for the chat's TaskState and its outcome. */
type Seen = { inspected: number; blocked?: number; changed?: number; failed?: number; cannot?: number; postIds?: string[]; targetIds?: string[] };
type Step = { status: TaskStatus; text: string; auto?: boolean; /** R1628: the task was stopped or taken further by someone else meanwhile: its row is theirs, not this answer's. */ gone?: boolean; seen?: Seen; watch?: string[]; data: { question?: string | null; replies?: string[]; result?: Stored | null; operationId?: string | null; plan?: string[]; error?: string | null; clarified?: boolean } };

const more = (truncated: boolean, notAllowed: number, unknown: string[], accounts: { name: string }[]) => {
  const bits: string[] = [];
  if (truncated) bits.push("More posts matched than one change takes, so this covers the first 2,000.");
  if (notAllowed) bits.push(`${notAllowed} more ${notAllowed === 1 ? "post is" : "posts are"} on accounts the agent isn't allowed to use, so ${notAllowed === 1 ? "it is" : "they are"} left out.`);
  if (unknown.length) bits.push(`I couldn't find a connected account called ${unknown.map((u) => `@${u.replace(/^@/, "")}`).join(", ")}.${accounts.length ? ` Your accounts: ${accounts.slice(0, 8).map((a) => a.name).join(", ")}.` : ""}`);
  return bits.length ? ` ${bits.join(" ")}` : "";
};

const watchOf = (x: { watch?: string[] }) => (x.watch?.length ? { watch: x.watch } : {});

/** R1628: the same task waits here until the accounts it needs can be used. Nothing was looked up or changed. */
function accessStep(who: Doer, need: AccessNeed, said = ""): Step {
  const text = said || accessText(need, { canGrant: who.canGrant });
  return { status: "needs_permission", text, seen: { inspected: 0 }, data: { operationId: null, result: { note: text, access: need }, plan: ["review_permissions"] } };
}

/** The accounts of a blocked preview, as something to allow on the card. */
async function blockedAccounts(ownerId: string, operationId: string): Promise<{ accounts: AccessAccount[]; flag: AccessNeed["flag"] }> {
  const op = await db.agentOperation.findFirst({ where: { id: operationId, ownerId }, select: { scope: true } });
  const scope = parse<{ restricted?: { id?: unknown }[]; flag?: unknown }>(op?.scope, {});
  const ids = (Array.isArray(scope.restricted) ? scope.restricted : []).flatMap((r) => (typeof r?.id === "string" ? [r.id] : []));
  const rows = ids.length ? await db.socialAccount.findMany({ where: { userId: ownerId, id: { in: ids } }, select: { id: true, platform: true, username: true, displayName: true } }) : [];
  return { accounts: rows.map((a) => ({ id: a.id, platform: a.platform, handle: a.username || a.displayName || a.platform, name: a.displayName, state: "agent_denied" as const, required: true })), flag: scope.flag === "editCaptions" || scope.flag === "manageSchedules" ? scope.flag : null };
}

const writingText = (ready: number, left: number) => `I'm writing the new captions: ${ready} ready, ${left} to go. They'll wait for your approval here.`;

/** Takes a task as far as it can go without the creator: a question, a list, or a preview waiting for a yes. */
async function proceed(asker: Doer, task: Pick<AgentTask, "id" | "conversationId" | "operationId" | "entities">, e0: Entities, budgetMs = 6_000, v2?: { v: V2; resolution: Resolution; note: string }): Promise<Step> {
  // Writing captions is always about posts that have none, scheduled or still a draft unless the creator said which.
  const e: Entities = e0.action === "generate_captions" ? { ...e0, missingCaption: !e0.rewrite, statuses: e0.statuses ?? ["scheduled", "draft"] } : e0;
  const ask = missingOf(e);
  if (ask) return { status: "awaiting_clarification", text: ask.question, data: { question: ask.question, replies: ask.chips, operationId: null, result: null, clarified: true } };
  const ctx = { taskId: task.id, conversationId: task.conversationId };
  // R1628: every account is judged for the kind of work asked for, with the yes given to this very task counted in.
  const who: Doer = { ...asker, op: permOf(e.action), once: onceOf(task, e) };
  if (!v2 && e.accountNames?.length) {
    // The task goes on after a yes, a reconnect or a "check": the named accounts are looked at again.
    const r = await resolveAccountsFor(who, refsOf(e));
    const need = applyResolution(e, r).hold ? needOf(e, whatOf(e), deniedIn(r, true)) : null;
    if (need) return accessStep(who, need);
  }
  if (e.action === "check_schedule") {
    // R1588: a question about the calendar is answered from the calendar itself. Read-only: no approval, no preview.
    const tool = taskToolFor(e)!;
    const out = await runOpsTool<{ say: string; lines: PostLine[]; total: number; conflictIds: string[]; conflictDays: number }>(tool, who, e, ctx);
    return { status: "completed", text: out.say, data: { result: { list: { lines: out.lines, total: out.total, title: "Your calendar" }, ...(out.total ? {} : { note: out.say }) }, plan: [tool.name] } };
  }
  if (e.action === "list") {
    const scoped: Entities = e;
    const tool = taskToolFor(scoped);
    if (!tool) return { status: "unsupported", text: "The agent can't do that yet.", data: { result: { note: "The agent can't do that yet." } } };
    const out = await runOpsTool<{ lines: PostLine[]; total: number; truncated: boolean; notAllowed: number; unknownAccounts: string[]; held?: HeldList }>(tool, who, scoped, ctx);
    const label = scopeLabel({ ...scoped, action: "list" });
    const tail = more(out.truncated, out.held ? 0 : out.notAllowed, out.unknownAccounts, []);
    // R1628: posts matched, all of them on accounts the agent may not see: this very list waits for a yes on its card.
    const off = out.held && out.held.accounts.length && out.held.accounts.every((a) => a.allowed === false && a.id) ? out.held.accounts : [];
    const barred = needOf(e, whatOf(e), off.map((a) => ({ id: a.id!, platform: a.platform, handle: a.name.replace(/^@+/, ""), name: null, state: "agent_denied" as const, required: true })));
    if (barred) return accessStep(who, barred, who.canGrant === false ? "" : `${heldListText(label, { ...out.held!, askOnCard: true })}${tail}`);
    const text = out.total ? `I found ${out.total} ${out.total === 1 ? "post" : "posts"} (${label}).${out.total > out.lines.length ? ` Here are the first ${out.lines.length}.` : ""}` : out.held ? heldListText(label, out.held) : `I looked for ${label.charAt(0).toLowerCase()}${label.slice(1)} and found none.`;
    const said = (v2?.note ? `${v2.note} ` : "") + text + tail;
    const list = { lines: out.lines, total: out.total };
    // R1595: scheduled posts are also read by destination (lib/agent/services/scheduled.ts), for their own card.
    if (v2 && objectiveOf(e) === "retrieve_scheduled") {
      const s = await scheduledStep(who, v2.v, e, v2.resolution);
      return { status: "completed", text: said, seen: { inspected: out.total, postIds: s.postIds, targetIds: s.targetIds }, data: { result: { list, cards: s.cards, scheduledQ: s.q, ...(out.total ? {} : { note: said }) }, plan: [tool.name, "scheduled_targets"] } };
    }
    return { status: "completed", text: text + tail, data: { result: { list, ...(out.total ? {} : { note: text }) }, plan: [tool.name] } };
  }
  if (isWrite(e.action)) {
    const tool = taskToolFor(e);
    if (!tool) return { status: "unsupported", text: "The agent can't make that change yet.", data: { result: { note: "The agent can't make that change yet." } } };
    const p = await runOpsTool<PreviewResult>(tool, who, e, ctx);
    if (p.gone) return { gone: true, status: "cancelled", text: "I stopped writing those captions. Nothing was changed.", data: {} };
    const seen: Seen = { inspected: p.posts, blocked: p.blocked ?? 0, ...(p.operationId ? await seenOf(p.operationId) : {}) };
    // spec 9: what every post looked like at preview time, so the finished change can be checked against it.
    if (p.operationId && p.toChange) await savePrint(who.ownerId, p.operationId).catch((err) => console.error("[agent task] print", err instanceof Error ? err.message : err));
    // The tool needs one more answer (which platform the draft is for): a question, never a guess.
    if (p.ask) return { status: "awaiting_clarification", text: p.ask.question, data: { question: p.ask.question, replies: p.ask.chips, operationId: null, result: null, clarified: true } };
    const what = whatOf(e);
    // R1628: some captions are still being written: the card shows how far, and the same task becomes the preview.
    if (p.operationId && p.writing) return { seen, ...watchOf(p), status: "planning", text: writingText(p.writing.ready, p.writing.left), data: { operationId: p.operationId, result: null, plan: [tool.name, "write", "approve", "apply", "verify"] } };
    const rows = e.action === "rewrite_captions" && p.operationId ? await postCounts(p.operationId) : null;
    const redo = rows?.reasons.find((r) => r.code === "not_written")?.posts ?? 0;
    const missed = [...deniedIn(v2?.resolution, false)];
    const barred = p.operationId && p.blocked ? await blockedAccounts(who.ownerId, p.operationId) : null;
    const need = barred ? needOf(e, what, [...barred.accounts, ...missed], barred.flag) : null;
    const language: Stored | null = e.action === "generate_captions" ? { captionLanguage: captionLanguageOf(who, e) ?? "video" } : null;
    // R1574: posts held back by access, or waiting for a decision about a time that has passed, are said as such.
    const held = { blocked: p.blocked ?? 0, needsInput: p.needsInput ?? 0, moves: e.action === "reschedule" || e.action === "unschedule" || e.action === "redistribute" };
    const spread = e.action === "redistribute" && p.schedule ? p.schedule : null;
    const text = (p.say ?? (spread ? spreadText(spread) : previewSummaryText(what, scopeLabel(e), { posts: p.posts, toChange: p.toChange, ...held, ...(p.unlinked ? { unlinked: p.unlinked, restrictedNames: p.restrictedNames } : {}), cannotAnalyze: p.cannotAnalyze, watching: p.watch?.length, toFix: rows?.flagged, failed: redo, askOnCard: !!need && canGrantNow(need) }))) + (p.note ? ` ${p.note}` : "") + more(p.truncated, p.notAllowed, p.unknownAccounts, p.accounts) + (p.toChange && language ? languageNote(language.captionLanguage) : "");
    if (p.operationId && !p.toChange && rows && (rows.flagged || redo)) {
      // R1628: captions that need an edit, or another try at writing: the preview stays open for exactly that.
      return { seen, ...watchOf(p), status: "awaiting_approval", text, data: { operationId: p.operationId, result: null, plan: [tool.name, "review", "approve", "apply", "verify"] } };
    }
    if (p.operationId && !p.toChange && (held.blocked || held.needsInput)) {
      // Nothing to approve yet, but it isn't finished: the preview stays, so Review permissions or a decision on the
      // card resumes this very request (spec section 28), and it never reads as "nothing needed changing".
      return { seen, ...watchOf(p), status: held.blocked ? "needs_permission" : "needs_attention", text, data: { operationId: p.operationId, result: held.blocked && need ? { ...language, access: need } : language, plan: [tool.name, held.blocked ? "review_permissions" : "decide", "approve", "apply", "verify"] } };
    }
    if (!p.operationId || !p.toChange) {
      // Nothing to approve: the preview (when there is one) is kept as a record of why, never as a plan to run.
      if (p.operationId) await db.agentOperation.updateMany({ where: { id: p.operationId, ownerId: who.ownerId, status: "preview" }, data: { status: "completed", finishedAt: new Date(), idemKey: null } });
      return { seen, ...watchOf(p), status: "completed", text, data: { operationId: p.operationId, result: { note: text }, plan: [tool.name] } };
    }
    const plan = [tool.name, "approve", "apply", "verify"];
    // R1568 autonomy: a small reversible edit runs without the yes when the creator chose that level. The preview is
    // stored first all the same, so the card shows every post before and after, and Undo puts it back.
    // R1572: a turn can reach here while the agent is paused or off (it may still prepare); nothing runs then.
    // R1574: never on its own while some posts are held back: the creator sees them on the card first.
    if (e.action && !held.blocked && !held.needsInput && mayAutoRun(who.settings, { action: e.action, risk: riskOf(e.action, p.toChange), posts: p.toChange, reapprove: p.reapprove }) && (await agentGate(who.ownerId, who.settings)).ok) {
      const opId = p.operationId;
      const STALE = Symbol("stale");
      const ran = await (async (): Promise<string | null | typeof STALE> => {
        try {
          // The task points at its operation before the yes, so the operation can carry the task's status from here on.
          await db.agentTask.updateMany({ where: { id: task.id, ownerId: who.ownerId }, data: { operationId: opId } });
          await approveOperation(who, opId);
        } catch (err) {
          // R1588: the calendar moved between the plan and its run: the plan is gone, so no card offers it.
          if (err instanceof HttpError && err.code === "STALE_PREVIEW") return STALE;
          // No monthly task left, or the preview moved on: the change waits for a yes like any other.
          if (err instanceof HttpError && err.status < 500) return null;
          throw err;
        }
        await db.agentOperation.updateMany({ where: { id: opId, ownerId: who.ownerId }, data: { autoApproved: true } });
        await agentEvent(who.ownerId, { actorId: who.actorId, actor: "agent", type: "operation.auto_approved", summary: `Ran without asking (autonomy: reversible edits): ${e.action}, ${p.toChange} posts.`, data: { operationId: opId, taskId: task.id, kind: e.action } });
        return progressText(who.ownerId, await runOperation(who.ownerId, opId, { budgetMs }));
      })();
      if (ran === STALE) return { seen, status: "needs_attention", text: "Your calendar changed while I was making this plan, so I didn't apply it. Ask again and I'll plan from the calendar as it is now.", data: { operationId: null, result: null, plan: [tool.name, "auto_approve"] } };
      if (ran !== null) {
        const now = await db.agentTask.findFirst({ where: { id: task.id, ownerId: who.ownerId }, select: { status: true } });
        const lead = spread
          ? `${spreadText(spread, { auto: true })} Your agent settings let me make reversible schedule changes without asking, so I went ahead.`
          : `I found ${p.posts} ${p.posts === 1 ? "post" : "posts"} (${scopeLabel(e)}). Your agent settings let me make small reversible edits without asking, so I went ahead.`;
        return { seen: { ...seen, ...(await seenOf(opId)) }, status: now && isTaskStatus(now.status) ? now.status : "executing", auto: true, text: `${lead} ${ran}${more(p.truncated, p.notAllowed, p.unknownAccounts, p.accounts)}`, data: { operationId: opId, result: null, plan: [tool.name, "auto_approve", "apply", "verify"] } };
      }
    }
    return { seen, ...watchOf(p), status: "awaiting_approval", text, data: { operationId: p.operationId, result: language, plan } };
  }
  return { status: "unsupported", text: "The agent can't do that yet.", data: { result: { note: "The agent can't do that yet." } } };
}

const withOnce = (e: Entities, once: OnceGrant | null) => JSON.stringify(once ? { ...e, _once: once } : e);

async function save(ownerId: string, taskId: string, e: Entities | null, step: Step, extra: { turns?: boolean } = {}): Promise<void> {
  if (step.gone) return;
  const d = step.data;
  // R1628: the yes given to this task stays with it, until the task is about something else.
  const was = e ? await db.agentTask.findFirst({ where: { id: taskId, ownerId }, select: { entities: true } }) : null;
  const once = e && was ? onceOf(was, e) : null;
  await db.agentTask.updateMany({
    where: { id: taskId, ownerId },
    data: {
      // After an auto-run the operation keeps the task's status (lib/agent/bulk.ts syncTask): it is not written over here.
      ...(step.auto ? {} : { status: step.status, finishedAt: (OPEN_STATUSES as readonly string[]).includes(step.status) ? null : new Date() }),
      ...(e ? { entities: withOnce(e, once), intent: e.action ?? "" } : {}),
      ...(d.question !== undefined || step.status !== "awaiting_clarification" ? { question: d.question ?? null, replies: d.replies?.length ? JSON.stringify(d.replies) : null, missing: JSON.stringify(e ? [missingOf(e)?.key].filter(Boolean) : []) } : {}),
      ...(d.result !== undefined ? { result: d.result ? JSON.stringify(d.result) : null } : {}),
      ...(d.operationId !== undefined ? { operationId: d.operationId } : {}),
      ...(d.plan ? { plan: JSON.stringify(d.plan) } : {}),
      error: d.error ?? null,
      ...(d.clarified ? { clarifications: { increment: 1 } } : {}),
      ...(extra.turns ? { turns: { increment: 1 } } : {}),
    },
  });
}

/** A preview that no longer matches what the creator wants is dropped before a new one is made. */
async function dropPreview(who: Who, operationId: string | null): Promise<void> {
  if (!operationId) return;
  await db.agentOperation.updateMany({ where: { id: operationId, ownerId: who.ownerId, status: { in: ["preview", "preparing"] } }, data: { status: "superseded", idemKey: null } });
}

/** R1628: writes on for a few seconds, then says where the captions are: still being written, ready, or why not. */
async function writeOn(ownerId: string, t: Pick<AgentTask, "id" | "operationId">, budgetMs: number): Promise<string> {
  if (!t.operationId) return "That change isn't there any more.";
  const op = await writeMore(ownerId, t.operationId, { budgetMs });
  if (op?.status === "preparing") {
    const c = await postCounts(op.id);
    return writingText(c.pending, c.writing);
  }
  if (op?.status !== "preview") return op ? progressText(ownerId, op) : "That change isn't there any more.";
  await settlePreview(ownerId, t.id, op.id);
  const c = await postCounts(op.id);
  const now = await db.agentTask.findFirst({ where: { id: t.id, ownerId }, select: { status: true, result: true } });
  if (now?.status === "completed") return parse<Stored>(now.result, {}).note ?? "Nothing was changed.";
  const redo = c.reasons.find((r) => r.code === "not_written")?.posts ?? 0;
  const bits = [c.pending ? `The new captions are ready for ${c.pending === 1 ? "1 post" : `${c.pending} posts`}. Check them on the card, then approve.` : "None of the new captions can be saved yet."];
  if (c.flagged) bits.push(`${c.flagged === 1 ? "1 needs" : `${c.flagged} need`} an edit first.`);
  if (redo) bits.push(`${redo === 1 ? "1 couldn't" : `${redo} couldn't`} be written. Say try again to write ${redo === 1 ? "it" : "them"} again.`);
  return bits.join(" ");
}

/** What an operation's rows say, post by post (lane B's countsOf): written, failed, nothing to read. */
async function seenOf(operationId: string): Promise<Pick<Seen, "changed" | "failed" | "cannot">> {
  const c = rowCounts(await db.agentOperationChange.findMany({ where: { operationId }, select: { postId: true, status: true, code: true } }));
  return { changed: c.changed ?? 0, failed: c.failed ?? 0, cannot: c.cannot_analyze ?? 0 };
}

const countsOf = (op: AgentOperation) => ({ matched: op.matched, total: op.total, changed: op.changed, already: op.already, skipped: op.skipped, failed: op.failed, flagged: op.flagged });

/** What to say about an operation right now, from its own counts. */
async function progressText(ownerId: string, op: AgentOperation | null): Promise<string> {
  if (!op) return "That change isn't there any more.";
  if (FINISHED_OP.includes(op.status)) {
    const t = await postCounts(op.id);
    const said = doneText(op.summary, { ...countsOf(op), blocked: t.blocked, needsInput: t.needsInput }, op.status === "cancelled") + (op.status !== "cancelled" && UNDOABLE.has(op.kind) && op.changed ? " You can undo this." : "");
    // spec 9: a change that wrote something is read back; anything unintended is said, never only logged.
    const checked = op.changed && op.status !== "cancelled" ? await verifyOperation(ownerId, op.id, op.taskId ? ((await db.agentTask.findFirst({ where: { id: op.taskId, ownerId }, select: { correlationId: true } }))?.correlationId ?? null) : null) : "";
    if (checked) return `${said} ${checked}`;
    // R1588: a spread reports what the calendar shows afterwards, not only what the updates answered.
    const spread = op.kind === "redistribute" ? parse<{ verify?: ScheduleVerify; schedule?: { frequency?: string } }>(op.scope, {}) : null;
    return spread?.verify ? `${said} ${verifyText(spread.verify, spread.schedule?.frequency ?? "")}` : said;
  }
  const task = op.taskId ? await db.agentTask.findFirst({ where: { id: op.taskId, ownerId }, select: { status: true, error: true } }) : null;
  if (task?.status === "paused") return `Paused: ${task.error ?? "the agent is stopped."} Say continue when it is back on.`;
  return `Working on it: ${op.done} of ${op.total} changes made so far. It carries on if you close this tab.`;
}

async function undoText(who: Who, operationId: string, platforms: Platform[] | null): Promise<string> {
  const r = await undoOperation(who, operationId, { platforms });
  const bits = [r.undone ? `Undone on ${r.undone} ${r.undone === 1 ? "post" : "posts"}.` : "Nothing could be put back."];
  if (r.conflicts) bits.push(`${r.conflicts} ${r.conflicts === 1 ? "was" : "were"} edited after the change, so I left ${r.conflicts === 1 ? "it" : "them"} as ${r.conflicts === 1 ? "it is" : "they are"}.`);
  if (r.skipped) bits.push(`${r.skipped} ${r.skipped === 1 ? "has" : "have"} already been published or can't be moved back, so ${r.skipped === 1 ? "it stays" : "they stay"} as ${r.skipped === 1 ? "it is" : "they are"}. Undo in Outlly can't change a post on the platform.`);
  return bits.join(" ");
}

/** Errors a creator can act on become the agent's answer in the chat; anything else is a real error. */
async function spoken(fn: () => Promise<string>): Promise<string> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpError && [402, 403, 409, 422].includes(e.status)) return e.message;
    throw e;
  }
}

/**
 * R1574: the real blocker of the newest change in this chat, a preview included, from its stored rows. Null when the
 * chat has none this person may reach, so the message goes on to the usual rules.
 */
async function whyText(user: SessionUser, who: Who, conversationId: string | null): Promise<TurnResult | null> {
  if (!conversationId) return null;
  const op = await db.agentOperation.findFirst({ where: { ownerId: who.ownerId, conversationId, ...reachOf(user), status: { notIn: ["superseded", "preparing"] } }, orderBy: { createdAt: "desc" } });
  if (!op || (await offLimits(user, op.id))) return null;
  // A plan run or another task asked after this change is what the question is about: the usual rules answer it.
  const [run, other] = await Promise.all([
    db.agentRun.count({ where: { ownerId: who.ownerId, conversationId, createdAt: { gt: op.createdAt } } }),
    db.agentTask.count({ where: { ownerId: who.ownerId, conversationId, createdAt: { gt: op.createdAt }, ...(op.taskId ? { id: { not: op.taskId } } : {}) } }),
  ]);
  if (run || other) return null;
  await assertAgentAccess(who.ownerId, user.role, { newRun: false, talk: true });
  const t = await postCounts(op.id);
  const finished = FINISHED_OP.includes(op.status);
  if (!t.reasons.length && op.status === "preview" && t.pending) return { taskId: op.taskId, text: `Nothing has failed: the change is ready for ${t.pending === 1 ? "1 post" : `${t.pending} posts`} and waits for your approval on the card.` };
  if (!t.reasons.length && !finished && op.status !== "preview") return { taskId: op.taskId, text: await progressText(who.ownerId, op) };
  const v = t.reasons.some((r) => r.code === "blocked_agent_permission") ? await operationView(who.ownerId, op.id) : null;
  const names = (v?.result?.restrictedAccounts ?? []).filter((a) => a.id).map((a) => a.name);
  return { taskId: op.taskId, text: blockerText({ kind: op.kind, finished, changed: t.changed, reasons: t.reasons, canGrant: canDecide(user.role), restrictedNames: names }) };
}

/* ------------------------------------------------------------------ R1568: what the agent remembers */

const PREF_WORDS: Record<PrefKey, string> = { cta: "CTA", hashtags: "hashtags", times: "posting times", accounts: "preferred accounts", language: "caption language" };
const PREF_HINT: Record<PrefKey, string> = {
  cta: "Tell me the CTA to remember, for example: remember this CTA: Link in bio.",
  hashtags: "Tell me the hashtags to remember, for example: remember my hashtags: #outlly #creators.",
  times: "Tell me the times to remember, for example: remember my posting times: 9 AM and 6:30 PM.",
  accounts: "Tell me the accounts to remember, for example: remember my accounts: @yourname.",
  language: "Tell me the language, for example: always write captions in Telugu.",
};
const clock = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
};

async function prefsText(who: Who, prefs: AgentPrefs, only: PrefKey | null): Promise<string> {
  const names = prefs.accounts.length ? await accountNames(who.ownerId, prefs.accounts) : new Map<string, string>();
  const lines: [PrefKey, string | null][] = [
    ["cta", prefs.cta ? `CTA: ${prefs.cta}` : null],
    ["hashtags", prefs.hashtags.length ? `Hashtags: ${prefs.hashtags.join(" ")}` : null],
    ["times", prefs.times.length ? `Posting times: ${prefs.times.map(clock).join(", ")}` : null],
    ["accounts", prefs.accounts.length ? `Preferred accounts: ${prefs.accounts.map((id) => names.get(id) || "an account that is no longer connected").join(", ")}` : null],
    ["language", prefs.captionLanguage && prefs.captionLanguage !== "video" ? `Caption language: ${LANGUAGE_LABEL[prefs.captionLanguage]}` : null],
  ];
  if (only) return lines.find(([k]) => k === only)?.[1] ?? `I haven't been asked to remember your ${PREF_WORDS[only]} yet. ${PREF_HINT[only]}`;
  const have = lines.map(([, l]) => l).filter(Boolean);
  return have.length ? `Here is what you asked me to remember. ${have.join(". ")}. Say "forget my CTA" (or hashtags, posting times, accounts) to clear one.` : "I haven't been asked to remember anything yet. I only save a preference when you tell me to, for example: remember this CTA: Link in bio.";
}

const PRIVATE_DETAILS = "That looks like private details, such as a password, a card or an ID number, so I didn't save it. Send it again without them.";

/** Saves only what the creator said to save, in their own words. Nothing is learned from what they do. */
async function remember(who: Who, pref: PrefKey, value: string): Promise<string> {
  const v = value.trim();
  if (pref === "language") {
    const l = isCaptionLanguage(v) ? v : languageIn(v) ?? languageIn(`in ${v}`);
    if (!l) return `I can write captions in English, Telugu, Hindi, Tamil, Telugu and English mixed, or the same language as the video. ${PREF_HINT.language}`;
    await savePreferences(who.ownerId, who.actorId, { captionLanguage: l });
    return l === "video" ? "Saved. I'll write captions in the same language as the video." : `Saved. I'll write captions in ${LANGUAGE_LABEL[l]} unless you ask for another language in the chat.`;
  }
  if (pref === "cta") {
    const cta = clip(v.replace(/^["“'‘`]+|["”'’`]+$/g, "").trim(), 500);
    if (!cta) return PREF_HINT.cta;
    // This text is put on posts later ("add my CTA"), so a password, a card or an ID number is never kept.
    if (hasSecretDetails(cta)) return PRIVATE_DETAILS;
    await savePreferences(who.ownerId, who.actorId, { cta });
    return 'Saved. When you say "add my CTA", I will use exactly that text.';
  }
  if (pref === "hashtags") {
    if (hasSecretDetails(v)) return PRIVATE_DETAILS;
    const tags = parseTags(v.split(/[\s,]+/).filter(Boolean).map((t) => (t.startsWith("#") ? t : `#${t}`)));
    if (!tags.length) return PREF_HINT.hashtags;
    const saved = await savePreferences(who.ownerId, who.actorId, { hashtags: tags });
    return `Saved ${saved.hashtags.length} ${saved.hashtags.length === 1 ? "hashtag" : "hashtags"}. When you say "add my hashtags", I will use them.`;
  }
  if (pref === "times") {
    const t = timesIn(v);
    if (!t.times.length) return `I couldn't read a time in that. ${PREF_HINT.times}`;
    const saved = await savePreferences(who.ownerId, who.actorId, { times: t.times });
    return `Saved: ${saved.times.map(clock).join(", ")}. "Move them to my usual time" uses the first one.${t.unclear.length ? ` I left out ${t.unclear.map((u) => `"${u}"`).join(", ")}: say AM or PM.` : ""}`;
  }
  const typed = v.split(/,|;|\band\b|\s+/i).map((n) => n.trim().replace(/^@/, "")).filter(Boolean).slice(0, 20);
  if (!typed.length) return PREF_HINT.accounts;
  const found = await resolveAccounts(who, typed);
  const missing = found.unknown.length ? ` I couldn't find a connected account called ${found.unknown.map((u) => `@${u.replace(/^@/, "")}`).join(", ")}.` : "";
  if (!found.ids.length) return `Nothing was saved.${missing}${found.all.length ? ` Your accounts: ${found.all.slice(0, 8).map((a) => a.name).join(", ")}.` : ""}`;
  const saved = await savePreferences(who.ownerId, who.actorId, { accounts: found.ids });
  return `Saved ${saved.accounts.length} preferred ${saved.accounts.length === 1 ? "account" : "accounts"}. I will pick ${saved.accounts.length === 1 ? "it" : "them"} first when a draft could go to more than one account.${missing}`;
}

export type TurnOpts = { budgetMs?: number } & EditorOpts;

/*
 * R1572: while the agent is paused or switched off it still talks: a turn that reads, asks, or stores a change for
 * a later yes passes (assertAgentAccess `talk`). A yes, and anything that changes posts, publishes, exports or runs
 * a tool that acts without asking first, stays held.
 */
const isYes = (who: Who, text: string) => {
  const t = parseTurn(text, { tz: who.tz, now: who.now });
  return t.kind === "control" && t.control === "approve";
};
/** An Editor turn talks only when every tool it could reach reads, or asks before it acts (new project and post-from-export act at once). */
function editorTalks(who: Who, open: AgentTask | null, text: string, opts: EditorOpts): boolean {
  if (isYes(who, text)) return false;
  const tools = opts.editorTools ?? editorTools;
  const actions = [parseEditorTurn(text)?.action, open && isEditorIntent(open.intent) ? editorState(open)?.ask.action : undefined].filter((a): a is NonNullable<typeof a> => !!a);
  return actions.every((a) => {
    const tool = tools.find((t) => t.name === EDITOR_TOOL[a]);
    return !!tool && (tool.confirmation === "ask" || tool.risk === "read");
  });
}
/** The same request as the one that waits, said again. */
const sameAsk = (open: Pick<AgentTask, "entities">, e: Entities) => !materiallyChanged(readEntities(parse(open.entities, {})), e);
/** Work that can wait for access: anything on existing posts this person could go on with. */
const isWaitable = (e: Entities, user: SessionUser) => !!e.action && !missingOf(e) && (e.action !== "retry_failed" || canDecide(user.role));

/** What a posts turn does, by Decision: these act on posts (or publish), so they wait while the agent is paused. */
const ACTS = new Set<Decision["do"]>(["approve", "continue", "retry", "undo"]);

/**
 * One chat message. Returns null when the message is not about a task on existing posts (the content planner takes
 * it). `conversation` is called only when a task is about to be stored, so a passed message creates nothing.
 * R1568: the model calls a turn made are read from the cost ledger onto its task (lib/agent/usage.ts meterTask).
 */
export async function taskTurn(user: SessionUser, conversationId: string | null, text: string, conversation: () => Promise<string>, opts: TurnOpts = {}): Promise<TurnResult | null> {
  const from = new Date();
  // R1595: every routed turn ends with a state and an outcome log, also when it was a control or it threw.
  const trace: Trace = {};
  const out = await turnOf(user, conversationId, text, conversation, opts, trace).finally(async () => {
    const unsure = trace.v2?.decision.do === "say" && trace.v2.decision.text === OPS_UNSURE ? OPS_UNSURE : undefined;
    if (trace.v2 && trace.who && !trace.done) await finishV2(trace.who, conversationId, trace.v2, { exec: null, objective: null, status: null, taskId: null, fail: trace.fail ?? unsure });
  });
  if (out?.taskId) await meterTask(user.id, out.taskId, from, new Date()).catch((e) => console.error("[agent task] meter", e instanceof Error ? e.message : e));
  return out;
}

type Trace = { v2?: V2; who?: Who; done?: boolean; fail?: string };

const BROKE = "Something went wrong while looking at your posts.";

/** What the chat said just before this message, so a short follow-up ("do all of them") is read with it. */
async function lastWords(ownerId: string, conversationId: string | null, text: string): Promise<{ role: string; text: string }[]> {
  if (!conversationId) return [];
  const rows = await db.agentMessage.findMany({ where: { ownerId, conversationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 7, select: { role: true, text: true } });
  if (rows[0]?.role === "user" && rows[0].text === clip(text, rows[0].text.length || 1)) rows.shift();
  return rows.slice(0, 6).reverse();
}

/** Why an ask did not go through, for a later "why?"; null when it did. */
function failOf(e: Entities, step: Step): string | null {
  if (["needs_permission", "needs_attention", "failed", "unsupported"].includes(step.status)) return step.text;
  return step.status === "completed" && !step.auto && (isWrite(e.action) || step.seen?.inspected === 0) ? step.text : null;
}

async function turnOf(user: SessionUser, conversationId: string | null, text: string, conversation: () => Promise<string>, opts: TurnOpts, trace: Trace = {}): Promise<TurnResult | null> {
  const who = await whoOf(user);
  // R1574: the accounts this chat works on narrow every search it makes (never past what the settings allow).
  if (conversationId) who.pick = await conversationScope(user.id, conversationId, user.scope ?? null);
  const { ctx, open, lastOp } = await loadCtx(user, conversationId);
  ctx.prefs = who.settings.preferences;
  // R1574 (spec 90): "why did it fail?" is answered from the last change in this chat, never with a question back.
  if (isWhyFailed(text)) {
    const why = await whyText(user, who, conversationId);
    if (why) return why;
  }
  // R1568: Editor requests ("export project X in 1080p") and the answers to them have their own rules and tools.
  const editorTalk = editorTalks(who, open, text, opts);
  const edited = await editorTurn(who, open, text, conversation, () => assertAgentAccess(who.ownerId, user.role, { newRun: false, talk: editorTalk }), opts);
  if (edited) return edited;
  // R1569: lookups ("show my top posts this month", "show my auto-replies") and the answers to them. A posts task
  // that is waiting for words keeps the message (the answer to "what should the caption say?" can be a question),
  // and so does an open lookup question when the message is one of the answers it offered.
  const offered = open && isInsightIntent(open.intent) && open.status === "awaiting_clarification" ? parse<string[]>(open.replies, []) : [];
  const answered = offered.some((r) => r.trim().toLowerCase() === text.trim().toLowerCase());
  const lookup = ctx.open?.status === "awaiting_clarification" || answered ? null : parseInsightTurn(text, { tz: who.tz, now: who.now });
  const lookupTalk = !isYes(who, text);
  const looked = await insightTurn(who, open, text, lookup, conversation, () => assertAgentAccess(who.ownerId, user.role, { newRun: false, talk: lookupTalk }));
  if (looked) return looked;
  // R1595: router v2 (lib/agent/router) names the objective and the scope; "legacy" (agent config) is the old path.
  const v2 = (await routerMode()) === "v2" ? await routeV2(who, conversationId, text, ctx, await lastWords(who.ownerId, conversationId, text)) : null;
  if (v2) Object.assign(trace, { v2, who });
  // REVIEW2 S2: performance and account questions are answered by their own services, never as a posts task.
  if (v2?.plan?.answer === "analytics") {
    const a = analyticsAskOf(text, { platforms: v2.state?.platforms ?? null });
    // "Show my best posts" keeps its own lookup (top posts); only performance questions are diagnosed.
    const ask = parseInsightTurn(text, { tz: who.tz, now: who.now }) ?? { action: "diagnose" as const, range: null, platforms: a.platforms, limit: a.limit, format: a.format, name: null, latest: false, kind: null, status: null, focus: a.focus };
    const answered = await insightTurn(who, open, text, ask, conversation, () => assertAgentAccess(who.ownerId, user.role, { newRun: false, talk: true }));
    trace.done = true;
    await finishV2(who, conversationId, v2, { exec: null, objective: "analytics", status: "completed", taskId: answered?.taskId ?? null });
    if (answered) return answered;
  }
  if (v2?.plan?.answer === "manage_connections") {
    await assertAgentAccess(who.ownerId, user.role, { newRun: false, talk: true });
    const c = await connectionsStep(who, v2, text);
    trace.done = true;
    await finishV2(who, conversationId, v2, { exec: null, objective: "manage_connections", status: "completed", inspected: c.resolution.accounts.length, resolution: c.resolution, taskId: null });
    return { taskId: null, text: c.text, data: c.data };
  }
  const u = v2 ? null : await understand(who, text, ctx);
  const source = v2 ? v2.source : u!.source;
  const aiCalls = v2 ? v2.aiCalls : u!.aiCalls;
  let d: Decision = v2 ? v2.decision : decide(u!.turn, ctx, text);
  if (d.do === "pass") return null;
  // A task turn is free. The monthly agent task is counted when a change is approved (approveOperation).
  await assertAgentAccess(who.ownerId, user.role, { newRun: false, talk: !ACTS.has(d.do) });
  // R1595: named accounts are resolved before anything runs. One that can't be used is said, with what fixes it.
  let resolved: { resolution: Resolution; note: string } | null = null;
  if (v2 && (d.do === "start" || d.do === "update")) {
    const e = d.entities;
    const r = await resolveV2({ ...who, op: permOf(e.action), once: open && (d.do === "update" || sameAsk(open, e)) ? onceOf(open, e) : null }, v2, e);
    // R1628: the account it named is known and only has to be allowed (or connected again): the request is kept as a
    // task that waits for that, so the creator never types it twice.
    const denied = r.hold && isWaitable(e, user) ? deniedIn(r.resolution, true) : [];
    const need = denied.length ? needOf({ ...e, accountNames: denied.map((a) => a.handle) }, whatOf(e), denied) : null;
    if (r.hold && need) {
      const kept: Entities = { ...e, accountNames: [...new Set(denied.map((a) => a.handle.replace(/^@+/, "")))] };
      const step = accessStep(who, need);
      let task = open && (d.do === "update" || (accessOf(open) && sameAsk(open, kept))) ? open : null;
      if (task) await dropPreview(who, task.operationId);
      else {
        await makeRoom(who.ownerId, open, false, who.actorId);
        task = await db.agentTask.create({ data: { ownerId: who.ownerId, actorId: who.actorId, conversationId: await conversation(), objective: clip(text, 2000), intent: e.action ?? "", status: "understanding", entities: JSON.stringify(kept), source, aiCalls, correlationId: v2.cid } });
        await agentEvent(who.ownerId, { actorId: who.actorId, actor: "creator", type: "task.started", summary: `Task started: ${e.action ?? "unknown"}.`, data: { taskId: task.id, action: e.action, source } });
      }
      await save(who.ownerId, task.id, kept, step, { turns: true });
      trace.done = true;
      await finishV2(who, task.conversationId, v2, { exec: kept, objective: objectiveOf(kept), status: "needs_permission", resolution: r.resolution, held: true, taskId: task.id, fail: step.text });
      return { taskId: task.id, text: step.text, data: r.hold.data };
    }
    if (r.hold) {
      trace.done = true;
      await finishV2(who, conversationId, v2, { exec: d.entities, objective: objectiveOf(d.entities), status: "awaiting_clarification", resolution: r.resolution, held: true, taskId: open?.id ?? null, fail: r.hold.text });
      return { taskId: null, text: r.hold.text, data: r.hold.data };
    }
    d = d.do === "start" ? { ...d, entities: r.e } : { do: "update", entities: r.e };
    resolved = { resolution: r.resolution, note: r.note };
  }
  const v2Of = () => (v2 && resolved ? { v: v2, ...resolved } : undefined);
  const said = (step: Step) => (resolved?.note && !step.data.result?.cards ? `${resolved.note} ${step.text}` : step.text);
  /** Saves the chat's state before the task, so the task's card carries the diagnostics of this very turn. */
  const finished = async (taskId: string, convId: string | null, e: Entities, step: Step) => {
    if (!v2) return;
    trace.done = true;
    const { state } = await finishV2(who, convId, v2, { exec: e, objective: objectiveOf(e), status: step.status, inspected: step.seen?.inspected, blocked: step.seen?.blocked, changed: step.seen?.changed, failed: step.seen?.failed, cannot: step.seen?.cannot, operationId: step.data.operationId ?? null, resolution: resolved?.resolution ?? null, taskId, postIds: step.seen?.postIds, targetIds: step.seen?.targetIds, fail: failOf(e, step) });
    const cards = step.data.result?.cards;
    if (cards) cards.diagnostics = diagnosticsOf(state, v2, resolved?.resolution ?? null, { inspected: step.seen?.inspected ?? 0, shown: cards.scheduled?.rows.length ?? 0 });
  };
  const budgetMs = opts.budgetMs ?? 6_000;
  const lastTaskId = lastOp?.taskId ?? null;
  /** "Check", "try again" and the same request once more: the waiting task goes on from where it is. */
  const recheck = async (t: AgentTask): Promise<TurnResult> => {
    if (t.status === "planning") return { taskId: t.id, text: await writeOn(who.ownerId, t, budgetMs) };
    if (t.status === "awaiting_approval" && t.operationId && t.intent === "rewrite_captions" && (await rewriteAgain(who.ownerId, t.operationId))) {
      await db.agentTask.updateMany({ where: { id: t.id, ownerId: who.ownerId }, data: { status: "planning" } });
      return { taskId: t.id, text: await writeOn(who.ownerId, t, budgetMs) };
    }
    if (t.status !== "needs_permission") return { taskId: t.id, text: READY_TEXT };
    const e = readEntities(parse(t.entities, {}));
    await dropPreview(who, t.operationId);
    const step = await proceed(who, t, e, budgetMs);
    await save(who.ownerId, t.id, e, step, { turns: true });
    return { taskId: t.id, text: step.text, ...watchOf(step) };
  };

  switch (d.do) {
    case "start": {
      // A retry is a launch under another name: an editor is told before a task or a card exists.
      if (d.entities.action === "retry_failed" && !canDecide(user.role)) return { taskId: null, text: RETRY_ROLE };
      // R1568: captions that are already written and waiting are not written (or charged) again when asked for twice.
      if (open?.status === "awaiting_approval" && open.operationId && d.entities.action === "generate_captions" && !materiallyChanged(readEntities(parse(open.entities, {})), d.entities)) {
        await db.agentTask.updateMany({ where: { id: open.id, ownerId: who.ownerId }, data: { turns: { increment: 1 } } });
        return { taskId: open.id, text: "Those captions are already written and waiting for you. Say yes to save them, or tell me what to change." };
      }
      // R1628: the same request again is the same task: what is being written, waiting or blocked goes on, never twice.
      if (open && sameAsk(open, d.entities) && (accessOf(open) || (d.entities.action === "rewrite_captions" && (open.status === "planning" || open.status === "awaiting_approval")))) {
        await db.agentTask.updateMany({ where: { id: open.id, ownerId: who.ownerId }, data: { turns: { increment: 1 } } });
        return await recheck(open);
      }
      // A new request replaces a task that was still waiting for an answer or a yes; one that is running carries on.
      // R1569: and everything of this person's still waiting behind it (a lookup question can sit in front of an older
      // preview), so one change is on the table and a later yes can only mean the newest.
      // R1588: a read-only look at the calendar leaves a plan in progress where it is ("yes" still applies it).
      if (d.entities.action !== "check_schedule") await makeRoom(who.ownerId, open, false, who.actorId);
      const task = await db.agentTask.create({ data: { ownerId: who.ownerId, actorId: who.actorId, conversationId: await conversation(), objective: clip(text, 2000), intent: d.entities.action ?? "", status: "understanding", entities: JSON.stringify(d.entities), source, aiCalls, ...(v2 ? { correlationId: v2.cid } : {}) } });
      await agentEvent(who.ownerId, { actorId: who.actorId, actor: "creator", type: "task.started", summary: `Task started: ${d.entities.action ?? "unknown"}.`, data: { taskId: task.id, action: d.entities.action, source } });
      const step = await proceed(who, task, d.entities, budgetMs, v2Of()).catch(async (e) => {
        await db.agentTask.updateMany({ where: { id: task.id }, data: { status: "failed", error: e instanceof HttpError ? e.message : BROKE, finishedAt: new Date() } });
        trace.fail = e instanceof HttpError ? e.message : BROKE;
        throw e;
      });
      await finished(task.id, task.conversationId, d.entities, step);
      await save(who.ownerId, task.id, d.entities, step);
      return { taskId: task.id, text: d.lead ? `${d.lead} ${said(step)}` : said(step), ...watchOf(step) };
    }
    case "update": {
      if (!open) return null;
      if (d.entities.action === "retry_failed" && !canDecide(user.role)) return { taskId: open.id, text: RETRY_ROLE };
      const before = readEntities(parse(open.entities, {}));
      if (aiCalls) await db.agentTask.updateMany({ where: { id: open.id }, data: { aiCalls: { increment: aiCalls } } });
      if (open.status === "planning" && !materiallyChanged(before, d.entities)) return await recheck(open);
      if (open.status === "awaiting_approval" && !materiallyChanged(before, d.entities)) {
        await db.agentTask.updateMany({ where: { id: open.id }, data: { turns: { increment: 1 } } });
        return { taskId: open.id, text: "That is what the preview already covers. Say yes to apply it, or tell me what to change." };
      }
      // The selection or the change moved: the old preview is no longer what would be approved.
      await dropPreview(who, open.operationId);
      const step = await proceed(who, open, d.entities, budgetMs, v2Of());
      await finished(open.id, open.conversationId, d.entities, step);
      if (v2) await db.agentTask.updateMany({ where: { id: open.id, ownerId: who.ownerId }, data: { correlationId: v2.cid } });
      await save(who.ownerId, open.id, d.entities, step, { turns: true });
      // R1588: "make it 8 AM instead" says what moved in the plan before the plan itself.
      const changed = before.action === "redistribute" && d.entities.action === "redistribute" ? planChange(before, d.entities) : "";
      return { taskId: open.id, text: changed ? `${changed} ${said(step)}` : said(step), ...watchOf(step) };
    }
    case "approve": {
      if (!open?.operationId) return { taskId: open?.id ?? null, text: "There is nothing waiting for your approval." };
      const opId = open.operationId;
      const said = await spoken(async () => {
        await assertMayRun(user, opId);
        try {
          await approveOperation(who, opId);
        } catch (err) {
          // R1588: the calendar changed under a spread plan: a fresh plan from the calendar as it is now, never the old one.
          const stale = err instanceof HttpError && err.code === "STALE_PREVIEW" && open.intent === "redistribute";
          if (!stale) throw err;
          const e = readEntities(parse(open.entities, {}));
          const step = await proceed(who, open, e, budgetMs);
          await save(who.ownerId, open.id, e, step, { turns: true });
          return `Your calendar changed since that plan, so I made a fresh one. ${step.text}`;
        }
        return progressText(who.ownerId, await runOperation(who.ownerId, opId, { budgetMs }));
      });
      return { taskId: open.id, text: said };
    }
    case "reject":
    case "cancel": {
      const opId = open?.operationId ?? (ctx.lastOp?.unfinished ? ctx.lastOp.id : null);
      if (opId) {
        const op = await cancelOperation(who, opId);
        const text = op.changed ? doneText(op.summary, countsOf(op), true) + (UNDOABLE.has(op.kind) ? " You can undo what was changed." : "") : op.status === "cancelled" ? "Cancelled. Nothing was changed." : await progressText(who.ownerId, op);
        return { taskId: open?.id ?? op.taskId, text };
      }
      if (open) await db.agentTask.updateMany({ where: { id: open.id, ownerId: who.ownerId }, data: { status: "cancelled", finishedAt: new Date(), question: null, replies: null } });
      return { taskId: open?.id ?? null, text: "Cancelled. Nothing was changed." };
    }
    case "continue": {
      const opId = open?.operationId ?? ctx.lastOp?.id ?? null;
      if (!opId) return { taskId: open?.id ?? null, text: "There is no unfinished task to continue." };
      const said = await spoken(async () => {
        await assertMayRun(user, opId);
        return progressText(who.ownerId, await runOperation(who.ownerId, opId, { budgetMs }));
      });
      return { taskId: open?.id ?? lastTaskId, text: said };
    }
    case "retry": {
      if (!ctx.lastOp) return { taskId: null, text: "There is nothing to try again." };
      const opId = ctx.lastOp.id;
      const said = await spoken(async () => {
        await assertMayRun(user, opId);
        if (!ctx.lastOp!.unfinished) await retryFailed(who, opId);
        return progressText(who.ownerId, await runOperation(who.ownerId, opId, { budgetMs }));
      });
      return { taskId: lastTaskId, text: said };
    }
    case "undo": {
      if (!ctx.lastOp) return { taskId: null, text: "There is nothing to undo." };
      return { taskId: lastTaskId, text: await spoken(() => undoText(who, ctx.lastOp!.id, d.platforms)) };
    }
    case "show_changes": {
      if (!lastOp) return { taskId: null, text: "I haven't changed any posts in this chat yet." };
      return { taskId: lastTaskId, text: `${await progressText(who.ownerId, lastOp)} Open the list on the card to see each post before and after.` };
    }
    case "reask": {
      const q = open?.question ?? (open ? missingOf(readEntities(parse(open.entities, {})))?.question : null) ?? "";
      if (open) await db.agentTask.updateMany({ where: { id: open.id }, data: { turns: { increment: 1 } } });
      return { taskId: open?.id ?? null, text: `${d.lead} ${q}`.trim() };
    }
    case "grant": {
      if (!open) return { taskId: null, text: "Nothing is waiting for access right now." };
      if (!canDecide(user.role)) return { taskId: open.id, text: GRANT_ROLE };
      const need = accessOf(open);
      // Only a reconnect or a connect is missing: a yes can't give that, so what is there now is looked at again.
      if (!need || !canGrantNow(need)) return await recheck(open);
      return { taskId: open.id, text: await spoken(async () => `Access granted. ${(await allow(user, who, open, need, { mode: "once", ids: grantable(need) }, budgetMs)).text}`) };
    }
    case "recheck": {
      if (open) return await recheck(open);
      return { taskId: lastTaskId, text: lastOp ? await progressText(who.ownerId, lastOp) : "Nothing is running right now." };
    }
    case "explain": {
      const need = open ? accessOf(open) : null;
      if (open && need) return { taskId: open.id, text: accessText(need, { canGrant: who.canGrant }) };
      if (open?.status === "planning") return await recheck(open);
      return { taskId: open?.id ?? null, text: v2?.state?.lastFail?.text ?? "Nothing has failed in this chat." };
    }
    // R1628: an answer that is not about a task shows no card: an old change under a new question reads as its result.
    case "say":
      return { taskId: open?.id ?? null, text: d.text };
    case "memory": {
      // Saving a preference is not a task: no task row, no monthly task, nothing changed on any post.
      const taskId = ctx.open?.id ?? null;
      if (d.op === "show") return { taskId, text: await prefsText(who, who.settings.preferences, d.pref) };
      // What the agent remembers is one set for the whole workspace, so changing it is the owner's or a manager's,
      // the same as the settings sheet (review M4).
      if (!canDecide(user.role)) return { taskId, text: MEMORY_ROLE };
      if (d.op === "forget") {
        await savePreferences(who.ownerId, who.actorId, d.pref ? (d.pref === "cta" ? { cta: null } : d.pref === "language" ? { captionLanguage: "video" } : { [d.pref]: [] }) : { cta: null, hashtags: [], times: [], accounts: [], captionLanguage: "video" });
        return { taskId, text: d.pref ? `Forgotten. I no longer remember your ${PREF_WORDS[d.pref]}.` : "Forgotten. I no longer remember any of your preferences." };
      }
      if (!d.pref) return { taskId, text: "Tell me what to remember: a CTA, hashtags, posting times or preferred accounts. For example: remember this CTA: Link in bio." };
      if (!d.value) return { taskId, text: PREF_HINT[d.pref] };
      return { taskId, text: await remember(who, d.pref, d.value) };
    }
  }
}

/* ------------------------------------------------------------------ views and the card's buttons */

/** `reach` (reachOf): the task comes back only when this person may reach it. Left out, the caller has already checked. */
export async function taskView(ownerId: string, id: string, reach: Reach = {}): Promise<TaskView | null> {
  const t = await db.agentTask.findFirst({ where: { id, ownerId, ...reach } });
  if (!t) return null;
  const e = readEntities(parse(t.entities, {}));
  const result = parse<Stored>(t.result, {});
  const access = accessOf(t);
  return {
    id: t.id,
    conversationId: t.conversationId,
    status: t.status,
    statusLabel: isTaskStatus(t.status) ? TASK_STATUS_LABEL[t.status] : t.status,
    action: e.action,
    objective: t.objective,
    question: t.status === "awaiting_clarification" ? t.question : null,
    replies: t.status === "awaiting_clarification" ? parse<string[]>(t.replies, []) : [],
    scope: e.action ? scopeLabel(e) : null,
    operation: t.operationId ? await operationView(ownerId, t.operationId) : null,
    list: result.list ?? null,
    cards: result.cards ?? null,
    captionLanguage: e.action === "generate_captions" && isCaptionLanguage(result.captionLanguage) ? result.captionLanguage : null,
    note: result.note ?? null,
    ...(access ? { access } : {}),
    outcome: result.onCard ? (result.note ?? null) : null,
    decideOnly: DECIDE_ONLY.has(t.intent),
    error: t.error,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

/** The task cards of one chat, for the person looking: `reach` (reachOf) leaves out the tasks they may not reach. */
export async function taskViews(ownerId: string, conversationId: string, take: number, reach: Reach): Promise<TaskView[]> {
  const rows = await db.agentTask.findMany({ where: { ownerId, conversationId, ...reach }, orderBy: { createdAt: "desc" }, take, select: { id: true } });
  const out: TaskView[] = [];
  for (const r of rows.reverse()) {
    const v = await taskView(ownerId, r.id);
    if (v) out.push(v);
  }
  return out;
}

/**
 * Every button on the card starts here: a task the person may not reach (reachOf), or whose change is on an account
 * they may no longer work on (offLimits), is "not found", never "forbidden".
 */
async function owned(user: SessionUser, id: string): Promise<AgentTask> {
  const t = await db.agentTask.findFirst({ where: { id, ownerId: user.id, ...reachOf(user) } });
  if (!t || (await offLimits(user, t.operationId))) throw new HttpError(404, "That task wasn't found.", "NOT_FOUND");
  return t;
}
const view = async (ownerId: string, id: string): Promise<TaskView> => {
  const v = await taskView(ownerId, id);
  if (!v) throw new HttpError(404, "That task wasn't found.", "NOT_FOUND");
  return v;
};
/**
 * R1569: after a yes from the card to a change that has no stored operation (an Editor change, an auto-reply
 * switched off). A yes that could not start says why, the way approveOperation does. Otherwise what happened is in
 * the task's note, and no chat message carries it, so it is marked for the card to show (TaskView.outcome).
 */
async function cardOutcome(ownerId: string, id: string, said: string): Promise<TaskView> {
  const row = await db.agentTask.findFirst({ where: { id, ownerId }, select: { status: true, result: true } });
  if (row?.status === "awaiting_approval") throw new HttpError(402, said, "AGENT_RUNS_USED_UP", { feature: "agent", upgrade: "/billing" });
  const r = parse<Stored>(row?.result, {});
  if (row && r.note && !r.onCard) await db.agentTask.updateMany({ where: { id, ownerId }, data: { result: JSON.stringify({ ...r, onCard: true }) } });
  return view(ownerId, id);
}
const opOf = (t: AgentTask): string => {
  if (!t.operationId) throw new HttpError(409, "This task has no change to act on.", "NO_OPERATION");
  return t.operationId;
};

/** The card asking for progress. Carries an approved change on for a few seconds, so an open tab keeps it moving. */
export async function advanceTask(user: SessionUser, id: string, opts: { budgetMs?: number } = {}): Promise<TaskView> {
  const t = await owned(user, id);
  if (t.operationId && t.status === "planning") {
    await writeOn(user.id, t, opts.budgetMs ?? 5_000).catch((e) => console.error("[agent task] write", e instanceof Error ? e.message : e));
  } else if (t.operationId && ["queued", "executing", "verifying", "paused"].includes(t.status)) {
    await runOperation(user.id, t.operationId, { budgetMs: opts.budgetMs ?? 5_000 }).catch((e) => console.error("[agent task] advance", e instanceof Error ? e.message : e));
  }
  return view(user.id, id);
}

export async function approveTask(user: SessionUser, id: string, opts: { confirmed?: boolean; rev?: string | null; budgetMs?: number } & EditorOpts = {}): Promise<TaskView> {
  const t = await owned(user, id);
  await assertAgentAccess(user.id, user.role, { newRun: false });
  const who = await whoOf(user);
  // R1568: an Editor change has no stored operation: the yes runs its tool (lib/agent/editor-task.ts).
  if (isEditorIntent(t.intent)) {
    if (t.status !== "awaiting_approval") throw new HttpError(409, "This task has no change waiting for approval.", "NO_OPERATION");
    return cardOutcome(user.id, id, await approveEditorTask(who, t, opts));
  }
  // R1569: switching a comment auto-reply off waits the same way (lib/agent/insight-task.ts).
  if (isInsightIntent(t.intent)) {
    if (t.status !== "awaiting_approval") throw new HttpError(409, "This task has no change waiting for approval.", "NO_OPERATION");
    return cardOutcome(user.id, id, await approveInsightTask(who, t));
  }
  await assertMayRun(user, opOf(t));
  try {
    await approveOperation(who, opOf(t), { confirmed: opts.confirmed, rev: opts.rev });
  } catch (err) {
    // R1588: the calendar changed under a spread plan since it was shown. The card gets a fresh plan to look at (and
    // approve) instead of an error, and says why.
    if (!(err instanceof HttpError && err.code === "STALE_PREVIEW" && t.intent === "redistribute")) throw err;
    const e = readEntities(parse(t.entities, {}));
    const step = await proceed(who, t, e, opts.budgetMs ?? 4_000);
    await save(user.id, id, e, { ...step, data: { ...step.data, error: "Your calendar changed since this plan was made, so here is a fresh one. Check it and approve again." } });
    return view(user.id, id);
  }
  await runOperation(user.id, opOf(t), { budgetMs: opts.budgetMs ?? 4_000 }).catch((e) => console.error("[agent task] run", e instanceof Error ? e.message : e));
  return view(user.id, id);
}

export async function cancelTask(user: SessionUser, id: string): Promise<TaskView> {
  const t = await owned(user, id);
  if (t.operationId) await cancelOperation({ ownerId: user.id, actorId: realUserId(user) }, t.operationId);
  // A task that never got as far as a change (a question still open) is closed here.
  await db.agentTask.updateMany({ where: { id, ownerId: user.id, status: { in: ["understanding", "planning", "awaiting_clarification", ...PREVIEW_STATUSES] } }, data: { status: "cancelled", finishedAt: new Date(), question: null, replies: null } });
  return view(user.id, id);
}

export const GRANT_ROLE = "Only the owner or a manager can change what the agent may manage. Ask them to review permissions.";

/**
 * R1574 (spec 27-28): "Allow agent to manage these accounts" on a blocked preview. Grants exactly what that preview
 * was blocked on (its accounts, their platform, the switch for this kind of change), only on the owner's own accounts
 * and only within the person's own reach, then makes the preview again from the stored request: the creator never
 * types it twice, and the new preview still waits for its yes.
 */
/** R1575: what a task says when access was granted but the fresh preview could not be made. */
export const GRANTED_NO_PREVIEW = "Access was granted, but the preview couldn't be made again. Ask again in the chat.";

export async function grantAndResume(user: SessionUser, id: string, opts: { budgetMs?: number } = {}): Promise<TaskView> {
  const t = await owned(user, id);
  if (!canDecide(user.role)) throw new HttpError(403, GRANT_ROLE, "ROLE");
  await assertAgentAccess(user.id, user.role, { newRun: false });
  // R1628: an app that only knows this button, on a request that waits for access before any preview was made.
  if (!t.operationId && accessOf(t)) return answerAccess(user, id, { mode: "future" }, opts);
  if (!t.operationId || !isPreviewStatus(t.status)) throw new HttpError(409, "This task has no blocked change waiting.", "NO_OPERATION");
  const op = await db.agentOperation.findFirst({ where: { id: t.operationId, ownerId: user.id }, select: { status: true, scope: true, idemKey: true } });
  if (op?.status !== "preview") throw new HttpError(409, "This preview was replaced by a newer one.", "STALE_PREVIEW");
  const scope = parse<{ restricted?: { id?: unknown }[]; flag?: unknown }>(op.scope, {});
  const ids = (Array.isArray(scope.restricted) ? scope.restricted : []).map((r) => r?.id).filter((x): x is string => typeof x === "string");
  const limit = limitOf(user);
  const mine = ids.length ? await db.socialAccount.findMany({ where: { userId: user.id, id: { in: ids } }, select: { id: true, platform: true } }) : [];
  const grantable = mine.filter((a) => !limit || limit.includes(a.id));
  const cur = (await getAgentSettings(user.id)).permissions;
  const patch: Partial<AgentPermissions> = {};
  if (cur.accounts.length) {
    const add = grantable.map((a) => a.id).filter((x) => !cur.accounts.includes(x));
    if (add.length) patch.accounts = [...cur.accounts.filter((x) => x !== NO_ACCOUNT), ...add];
  }
  if (cur.platforms.length) {
    const add = [...new Set(grantable.map((a) => a.platform))].filter((p): p is Platform => isPlatform(p) && !cur.platforms.includes(p));
    // A platform is every account on it, so it is granted only by someone who reaches every account.
    if (add.length && limit) throw new HttpError(403, "Allowing this turns a whole platform on for the agent, which reaches accounts outside yours. Ask the owner to review permissions.", "ROLE");
    if (add.length) patch.platforms = [...cur.platforms, ...add];
  }
  if (scope.flag === "editCaptions" || scope.flag === "manageSchedules") patch[scope.flag] = true;
  if (!Object.keys(patch).length) throw new HttpError(409, "There is nothing left to allow for this change.", "NOTHING_TO_DO");
  // R1575: only the press that retires this preview grants and remakes it; a double press or a second tab gets a 409.
  const claimed = await db.agentOperation.updateMany({ where: { id: t.operationId, ownerId: user.id, status: "preview" }, data: { status: "superseded", idemKey: null } });
  if (!claimed.count) throw new HttpError(409, "This preview was replaced by a newer one.", "STALE_PREVIEW");
  try {
    await saveAgentSettings(user.id, realUserId(user), { permissions: patch });
  } catch (err) {
    // Nothing was granted, so the blocked preview comes back as it was.
    const back = { where: { id: t.operationId, ownerId: user.id, status: "superseded" } };
    await db.agentOperation.updateMany({ ...back, data: { status: "preview", idemKey: op.idemKey } }).catch(() => db.agentOperation.updateMany({ ...back, data: { status: "preview" } })).catch(() => null);
    throw err;
  }
  await agentEvent(user.id, { actorId: realUserId(user), actor: "creator", type: "operation.permissions_granted", summary: `Access granted from a blocked change: ${Object.keys(patch).join(", ")}.`, data: { operationId: t.operationId, taskId: t.id, keys: Object.keys(patch), accounts: patch.accounts ? grantable.length : 0 } });
  // Spec section 28: fresh permissions, the same request, a fresh preview that still waits for its yes.
  const who = await whoOf(user);
  if (t.conversationId) who.pick = await conversationScope(user.id, t.conversationId, user.scope ?? null);
  const e = readEntities(parse(t.entities, {}));
  const step = await proceed(who, t, e, opts.budgetMs ?? 6_000).catch(async (err) => {
    // R1575: access is granted but the fresh preview failed: the task says so instead of pointing at the old preview.
    await db.agentTask.updateMany({ where: { id: t.id, ownerId: user.id }, data: { status: "failed", error: GRANTED_NO_PREVIEW, finishedAt: new Date() } }).catch(() => null);
    throw err;
  });
  await save(who.ownerId, t.id, e, step);
  if (t.conversationId) await db.agentMessage.create({ data: { conversationId: t.conversationId, ownerId: user.id, role: "agent", text: `Access granted. ${step.text}`.slice(0, 4000), taskId: t.id } }).catch(() => null);
  return view(user.id, id);
}

/**
 * R1628: the yes to an access request, on the task that asked. "once" is kept with the task and ends with it;
 * "future" lets this one kind of change into these accounts from now on (Agent settings can take it back). Then the
 * same request goes on by itself. Only accounts the task asked for, on this owner, within this person's own reach.
 */
async function allow(user: SessionUser, who: Doer, t: AgentTask, need: AccessNeed, d: { mode: "once" | "future"; ids: string[] }, budgetMs: number): Promise<Step> {
  const op = permOf(need.action);
  const limit = limitOf(user);
  const wanted = new Set(grantable(need));
  const ids = d.ids.filter((x) => wanted.has(x) && (!limit || limit.includes(x)));
  const mine = ids.length ? (await db.socialAccount.findMany({ where: { userId: user.id, id: { in: ids } }, select: { id: true } })).map((a) => a.id) : [];
  if (!mine.length && !need.flag) throw new HttpError(409, "There is nothing left to allow for this change.", "NOTHING_TO_DO");
  const claimed = await db.agentTask.updateMany({ where: { id: t.id, ownerId: user.id, status: "needs_permission", updatedAt: t.updatedAt }, data: { status: "resolving" } });
  if (!claimed.count) throw new HttpError(409, "This request has already moved on. Look at the card again.", "STALE_PREVIEW");
  const e = readEntities(parse(t.entities, {}));
  // A name that was left out because it was not allowed is part of the request again.
  const handles = need.accounts.filter((a) => mine.includes(a.id)).map((a) => a.handle.replace(/^@+/, ""));
  if (e.accountNames?.length) e.accountNames = [...new Set([...e.accountNames, ...handles])];
  let once: OnceGrant | null = null;
  try {
    if (d.mode === "future") {
      const cur = (await getAgentSettings(user.id)).permissions;
      const grants = { ...(cur.grants ?? {}) };
      for (const id of mine) grants[id] = [...new Set([...(grants[id] ?? []), op])];
      await saveAgentSettings(user.id, realUserId(user), { permissions: { ...(mine.length ? { grants } : {}), ...(need.flag ? { [need.flag]: true } : {}) } });
    } else {
      const had = onceOf(t, e);
      once = { op, accounts: [...new Set([...(had?.accounts ?? []), ...mine])].slice(0, 60), ...(need.flag || had?.flag ? { flag: true } : {}) };
    }
    await db.agentTask.updateMany({ where: { id: t.id, ownerId: user.id }, data: { entities: withOnce(e, once ?? onceOf(t, e)) } });
  } catch (err) {
    await db.agentTask.updateMany({ where: { id: t.id, ownerId: user.id, status: "resolving" }, data: { status: "needs_permission" } }).catch(() => null);
    throw err;
  }
  await agentEvent(user.id, { actorId: realUserId(user), actor: "creator", type: "operation.permissions_granted", summary: `Access granted for ${op}, ${d.mode === "once" ? "this task only" : "from now on"}.`, data: { operationId: t.operationId, taskId: t.id, op, mode: d.mode, accounts: mine.length, flag: need.flag ?? null } });
  await dropPreview(who, t.operationId);
  const fresh = await db.agentTask.findFirst({ where: { id: t.id, ownerId: user.id } });
  const now: Doer = { ...(await whoOf(user)), pick: who.pick };
  try {
    const step = await proceed(now, fresh ?? t, e, budgetMs);
    await save(user.id, t.id, e, step);
    return step;
  } catch (err) {
    await db.agentTask.updateMany({ where: { id: t.id, ownerId: user.id }, data: { status: "failed", error: GRANTED_NO_PREVIEW, finishedAt: new Date() } }).catch(() => null);
    throw err;
  }
}

/** R1628: "Grant access and continue" on the access card. */
export async function answerAccess(user: SessionUser, id: string, d: { mode: "once" | "future"; accountIds?: string[] }, opts: { budgetMs?: number } = {}): Promise<TaskView> {
  const t = await owned(user, id);
  if (!canDecide(user.role)) throw new HttpError(403, GRANT_ROLE, "ROLE");
  await assertAgentAccess(user.id, user.role, { newRun: false });
  const need = accessOf(t);
  if (!need) throw new HttpError(409, "This task isn't waiting for access any more.", "NOT_PENDING");
  const who = await whoOf(user);
  if (t.conversationId) who.pick = await conversationScope(user.id, t.conversationId, user.scope ?? null);
  const step = await allow(user, who, t, need, { mode: d.mode, ids: d.accountIds ?? grantable(need) }, opts.budgetMs ?? 6_000);
  if (t.conversationId) await db.agentMessage.create({ data: { conversationId: t.conversationId, ownerId: user.id, role: "agent", text: `Access granted. ${step.text}`.slice(0, 4000), taskId: t.id } }).catch(() => null);
  return view(user.id, id);
}

/** R1628: the account was connected again, or access was given somewhere else: the waiting request is tried again. */
export async function recheckTask(user: SessionUser, id: string, opts: { budgetMs?: number } = {}): Promise<TaskView> {
  const t = await owned(user, id);
  await assertAgentAccess(user.id, user.role, { newRun: false });
  if (!accessOf(t)) return view(user.id, id);
  const who = await whoOf(user);
  if (t.conversationId) who.pick = await conversationScope(user.id, t.conversationId, user.scope ?? null);
  const e = readEntities(parse(t.entities, {}));
  await dropPreview(who, t.operationId);
  await save(user.id, id, e, await proceed(who, t, e, opts.budgetMs ?? 5_000));
  return view(user.id, id);
}

/** R1628: before the yes, the creator rewords a caption on the card, or leaves a post out. */
export async function editTaskChange(user: SessionUser, id: string, d: { rowId?: string; postId?: string; after?: string; selected?: boolean }): Promise<TaskView> {
  const t = await owned(user, id);
  await assertAgentAccess(user.id, user.role, { newRun: false });
  await editPreview(await whoOf(user), opOf(t), d);
  await settlePreview(user.id, t.id, opOf(t));
  return view(user.id, id);
}

/** R1574 (spec 22): keep, move to the next day, or a picked time, for posts whose requested time has passed. */
export async function decideTask(user: SessionUser, id: string, d: { choice: PastChoice; postId?: string | null; at?: Date | null }): Promise<TaskView> {
  const t = await owned(user, id);
  await assertAgentAccess(user.id, user.role, { newRun: false });
  if (!t.operationId || !isPreviewStatus(t.status)) throw new HttpError(409, "This change is no longer waiting for a decision.", "NOT_PENDING");
  await decidePastTime(await whoOf(user), t.operationId, d);
  await settlePreview(user.id, t.id, t.operationId);
  return view(user.id, id);
}

export async function undoTask(user: SessionUser, id: string, platforms: Platform[] | null): Promise<TaskView> {
  const t = await owned(user, id);
  await assertAgentAccess(user.id, user.role, { newRun: false });
  await undoOperation(await whoOf(user), opOf(t), { platforms });
  return view(user.id, id);
}

export async function retryTask(user: SessionUser, id: string, opts: { budgetMs?: number } = {}): Promise<TaskView> {
  const t = await owned(user, id);
  await assertAgentAccess(user.id, user.role, { newRun: false });
  await assertMayRun(user, opOf(t));
  // R1628: captions that couldn't be written are tried again on the same preview; nothing on a post has run yet.
  if (t.status === "planning" || (isPreviewStatus(t.status) && t.intent === "rewrite_captions")) {
    if (t.status === "planning" || (await rewriteAgain(user.id, opOf(t)))) {
      await db.agentTask.updateMany({ where: { id, ownerId: user.id }, data: { status: "planning" } });
      await writeOn(user.id, t, opts.budgetMs ?? 4_000);
    }
    return view(user.id, id);
  }
  await retryFailed(await whoOf(user), opOf(t));
  await runOperation(user.id, opOf(t), { budgetMs: opts.budgetMs ?? 4_000 }).catch((e) => console.error("[agent task] run", e instanceof Error ? e.message : e));
  return view(user.id, id);
}

export async function continueTask(user: SessionUser, id: string, opts: { budgetMs?: number } = {}): Promise<TaskView> {
  const t = await owned(user, id);
  await assertAgentAccess(user.id, user.role, { newRun: false });
  await assertMayRun(user, opOf(t));
  if (t.status === "planning") await writeOn(user.id, t, opts.budgetMs ?? 4_000);
  else await runOperation(user.id, opOf(t), { budgetMs: opts.budgetMs ?? 4_000 });
  return view(user.id, id);
}

/** One page of the posts a task touched. A task with no change yet has nothing to list. */
/** R1595: the next page of a task's scheduled card. Owner-scoped like every task read: another owner's id is a 404. */
export async function taskScheduledPage(user: SessionUser, id: string, cursor: string | null): Promise<{ page: ScheduledCard }> {
  const t = await owned(user, id);
  const q = parse<Stored>(t.result, {}).scheduledQ;
  if (!q) throw new HttpError(404, "This task has no scheduled posts to show.", "NOT_FOUND");
  const who = await whoOf(user);
  if (t.conversationId) who.pick = await conversationScope(user.id, t.conversationId, user.scope ?? null);
  return { page: await scheduledPage(who, q, cursor) };
}

export async function taskChanges(user: SessionUser, id: string, opts: { filter?: ChangeFilter; platform?: Platform; cursor?: number; take?: number } = {}): Promise<{ lines: ChangeLine[]; next: number | null }> {
  const t = await owned(user, id);
  if (!t.operationId) throw new HttpError(404, "This task has no changes to show.", "NOT_FOUND");
  return listChanges(user.id, t.operationId, { filter: opts.filter, platform: opts.platform, cursor: opts.cursor ?? null, take: opts.take });
}
