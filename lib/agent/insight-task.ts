import "server-only";
import type { AgentTask } from "@prisma/client";
import { db } from "../db";
import { HttpError } from "../http";
import { agentEvent } from "./audit";
import type { DiagnoseOut } from "./diagnose";
import type { FollowUp } from "./diagnose-core";
import {
  INSIGHT_TOOL,
  alreadyOffText,
  bestTimesText,
  clipsText,
  commentsText,
  insightAnswer,
  insightIntent,
  isInsightIntent,
  jobsText,
  mediaText,
  pauseQuestion,
  pausedText,
  postNumbersText,
  rulesText,
  scopeWords,
  topPostsText,
  type ClipLine,
  type CommentsOut,
  type InsightAsk,
  type JobLine,
  type MediaOut,
  type Numbers,
  type RuleLine,
  type TimesOut,
  type TopOut,
} from "./insight-core";
import { parseTurn } from "./intent-core";
import { whereOf, type Who } from "./posts";
import { OPEN_STATUSES, type TaskStatus } from "./task-core";
import { makeRoom } from "./task-waiting";
import { getOpsTool, runOpsTool } from "./tools/posts";
import { insightTools } from "./tools/insights";
import { assertToolPermission, toolRefusal } from "./tools/permission";
import type { MessageData, PostLine } from "./views";

/**
 * R1569: lookups in the agent chat ("show my top posts this month", "when should I post on Instagram", "show my
 * auto-replies", "how is my Clipper job going") and the one change among them, switching a comment auto-reply off.
 * The words are read by rules (insight-core.ts). Everything a tool is given is looked up here, in tool results:
 * the post by its title or by words from it, the auto-reply by its name. A model never supplies an id, and no
 * model is called at all.
 *
 * A lookup answers in the same turn. Switching an auto-reply off is the tool's own `confirmation: "ask"`: it is
 * said first, in words, and waits as a task in awaiting_approval, so only the creator's yes, here or on the card,
 * runs it with `confirm: true`. Nothing here sends, publishes or deletes. The tool's declared permission decides who
 * may ask for it at all (an auto-reply is the owner's or a manager's): it is checked at the ask, at the yes and
 * again where the tool runs (runOpsTool).
 *
 * What a reply says is counts, names the creator gave (a file, an auto-reply, a clip) and numbers. Posts go on the
 * task's card (a title can be the start of a caption) and what people wrote in comments is never repeated.
 */

export type InsightState = {
  ask: InsightAsk;
  /** What the open question is waiting for. */
  need?: "post" | "rule" | null;
  /** post_numbers: the posts the question offered, from the search tool's list. */
  options?: { id: string; title: string }[];
  /** pause_auto_reply: the rule found by its name, from list_auto_reply_rules. */
  ruleId?: string;
  ruleName?: string;
};
type CardList = { lines: PostLine[]; total: number; title?: string };
type Step = { status: TaskStatus; text: string; state: InsightState; replies?: string[]; list?: CardList | null; plan?: string[]; error?: string | null; suggestions?: FollowUp[] };
type Ctx = { taskId: string; conversationId: string | null };
type Task = Pick<AgentTask, "id" | "conversationId">;

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const uniq = (xs: string[]) => [...new Set(xs)];

export const insightState = (t: Pick<AgentTask, "entities">): InsightState | null => parse<{ insight?: InsightState }>(t.entities, {}).insight ?? null;

const INSIGHT_BY_NAME = new Map(insightTools.map((t) => [t.name, t]));
function toolNamed(name: string) {
  const tool = INSIGHT_BY_NAME.get(name) ?? getOpsTool(name);
  if (!tool) throw new HttpError(500, `The ${name} tool is missing.`, "NO_TOOL");
  return tool;
}
/** One of the registered tools: the person's right to use it and its input are checked first (runOpsTool). */
async function call<O>(name: string, who: Who, input: unknown, ctx: Ctx): Promise<O> {
  return runOpsTool<O>(toolNamed(name), who, input, ctx);
}

const done = (state: InsightState, text: string, plan: string[], list: CardList | null = null): Step => ({ status: "completed", text, state: { ...state, need: null, options: undefined }, plan, list });
const question = (state: InsightState, need: "post" | "rule", text: string, replies: string[], plan: string[]): Step => ({ status: "awaiting_clarification", text, state: { ...state, need }, replies, plan });

type Listed = { lines: PostLine[]; total: number; notAllowed: number };
type PostNumbers = { post: PostLine | null; targets: { platform: string; account: string | null; status: string; numbers: Numbers | null }[]; total: Numbers };

/** The one post a "how did it do" is about. The id comes from a list the tools gave, never from the words. */
async function findPost(who: Who, st: InsightState, ctx: Ctx): Promise<{ id: string; note: string } | Step> {
  const a = st.ask;
  if (a.latest) {
    const row = await db.post.findFirst({ where: whereOf(who, { statuses: ["published"] }), orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "desc" }], select: { id: true } });
    return row ? { id: row.id, note: "" } : done(st, "You have no published posts yet, so there are no numbers to show.", []);
  }
  const name = a.name;
  if (!name) return question(st, "post", "Which post? Tell me its title, or a few words from it.", [], []);
  // The answer to "which one?" is one of the posts that question offered.
  const offered = st.options?.filter((o) => same(o.title, name)) ?? [];
  if (offered.length) return { id: offered[offered.length - 1]!.id, note: offered.length > 1 ? " More than one post has that title; this is the newest one." : "" };
  const plan = ["search_posts"];
  const query = clip(name, 100);
  let out = await call<Listed>("search_posts", who, { query, statuses: ["published"] }, ctx);
  if (!out.total) out = await call<Listed>("search_posts", who, { query }, ctx);
  if (!out.lines.length) return done(st, `I couldn't find a post with "${name}" in its title, caption or hashtags. Check the words, or ask about the newest one: how did my last post do?`, plan);
  if (out.lines.length === 1) return { id: out.lines[0]!.id, note: "" };
  const exact = out.lines.filter((l) => same(l.title, name));
  if (exact.length) return { id: exact[exact.length - 1]!.id, note: exact.length > 1 ? " More than one post has that title; this is the newest one." : "" };
  const titles = uniq(out.lines.map((l) => l.title));
  // Every match has the same title: the newest one (the list is oldest first).
  if (titles.length === 1) return { id: out.lines[out.lines.length - 1]!.id, note: " More than one post has that title; this is the newest one." };
  return question({ ...st, options: out.lines.map((l) => ({ id: l.id, title: l.title })) }, "post", `${out.total} posts match "${name}". Which one?`, titles.slice(0, 4), plan);
}

const isStep = (v: { id: string } | Step): v is Step => "status" in v;

/** The auto-reply a "switch it off" is about, by its name among the rules the list tool gave. */
async function findRule(who: Who, st: InsightState, ctx: Ctx): Promise<{ id: string; name: string } | Step> {
  const plan = ["list_auto_reply_rules"];
  const { rules } = await call<{ rules: RuleLine[] }>("list_auto_reply_rules", who, {}, ctx);
  if (!rules.length) return done(st, "You have no comment auto-replies, so there is nothing to switch off.", plan);
  const on = rules.filter((r) => r.active);
  const name = st.ask.name;
  if (!name) {
    if (!on.length) return done(st, "No comment auto-reply is switched on right now, so there is nothing to switch off.", plan);
    if (on.length === 1) return { id: on[0]!.id, name: on[0]!.name };
    return question(st, "rule", `${on.length} comment auto-replies are on, and I switch off one at a time. Which one?`, uniq(on.map((r) => r.name)).slice(0, 4), plan);
  }
  const exact = rules.filter((r) => same(r.name, name));
  const hits = exact.length ? exact : rules.filter((r) => r.name.toLowerCase().includes(name.toLowerCase()));
  if (hits.length === 1) return { id: hits[0]!.id, name: hits[0]!.name };
  if (!hits.length) return question(st, "rule", `I couldn't find a comment auto-reply called "${name}". Which one did you mean?`, uniq((on.length ? on : rules).map((r) => r.name)).slice(0, 4), plan);
  const names = uniq(hits.map((r) => r.name));
  // Two rules with one name can't be told apart by words: the Auto-replies page is where to pick.
  if (names.length === 1) return done(st, `${hits.length} comment auto-replies are called "${names[0]}", so I can't tell which one you mean. Switch it off in Auto-replies, or rename one and ask again.`, plan);
  return question(st, "rule", `More than one comment auto-reply matches "${name}". Which one?`, names.slice(0, 4), plan);
}

/** Takes a request as far as it goes without the creator: an answer, a question, or the one change waiting for a yes. */
async function advance(who: Who, task: Task, st: InsightState): Promise<Step> {
  const ctx: Ctx = { taskId: task.id, conversationId: task.conversationId };
  const a = st.ask;
  const tool = INSIGHT_TOOL[a.action];
  switch (a.action) {
    case "top_posts": {
      const out = await call<TopOut & { posts: (PostLine & { numbers: Numbers })[] }>(tool, who, { range: a.range, platforms: a.platforms, format: a.format, limit: Math.min(a.limit ?? 5, 30) }, ctx);
      const scope = scopeWords(a);
      const list = out.posts.length ? { lines: out.posts, total: out.posts.length, title: `Top ${a.format === "video" ? "videos" : "posts"}${scope ? `, ${scope}` : ""}` } : null;
      return done(st, topPostsText(a, out), [tool], list);
    }
    case "post_numbers": {
      const post = await findPost(who, st, ctx);
      if (isStep(post)) return post;
      const out = await call<PostNumbers>(tool, who, { id: post.id }, ctx);
      const went = out.targets.some((t) => t.numbers);
      const list = out.post ? { lines: [{ ...out.post, ...(went ? { numbers: out.total } : {}) }], total: 1, title: "Post numbers" } : null;
      return done(st, postNumbersText(out) + (out.post ? post.note : ""), [...(a.latest ? [] : ["search_posts"]), tool], list);
    }
    case "best_times":
      return done(st, bestTimesText(a, await call<TimesOut>(tool, who, { platforms: a.platforms }, ctx)), [tool]);
    case "media": {
      const name = a.name ? clip(a.name, 100) : null;
      const used = name ? "search_media_assets" : tool;
      return done(st, mediaText(a, await call<MediaOut>(used, who, name ? { query: name, kind: a.kind } : { kind: a.kind }, ctx)), [used]);
    }
    case "comments":
      return done(st, commentsText(a, await call<CommentsOut>(tool, who, { status: a.status, limit: 50 }, ctx)), [tool]);
    case "auto_replies":
      return done(st, rulesText((await call<{ rules: RuleLine[] }>(tool, who, {}, ctx)).rules), [tool]);
    case "clipper_status":
      return done(st, jobsText((await call<{ jobs: JobLine[] }>(tool, who, { limit: 5 }, ctx)).jobs), [tool]);
    case "clips":
      return done(st, clipsText(await call<{ jobId: string | null; clips: ClipLine[] }>(tool, who, {}, ctx)), [tool]);
    case "diagnose": {
      // R1574: answered here in one turn from the creator's own numbers; the planner and its steps are not involved.
      const out = await call<DiagnoseOut>(tool, who, { platforms: a.platforms, format: a.format, focus: a.focus ?? "why", limit: a.limit }, ctx);
      const noun = a.format === "video" ? "videos" : "posts";
      const list = out.lines.length ? { lines: out.lines, total: out.lines.length, title: a.focus === "worst" ? `Weakest ${noun}` : `Best and weakest ${noun}` } : null;
      return { ...done(st, out.text, [tool], list), suggestions: out.suggestions };
    }
    case "pause_auto_reply": {
      // A new ask is refused before its task exists (insightTurn). This is for the answer to "which one?", which
      // comes back here: someone who may not switch one off by then is told so before anything is looked up.
      await assertToolPermission(toolNamed(tool), who);
      const rule = await findRule(who, st, ctx);
      if (isStep(rule)) return rule;
      const plan = ["list_auto_reply_rules", tool, "approve"];
      // Without `confirm` the tool only looks: it says whether there is anything to switch off.
      const r = await call<{ already: boolean; needsConfirmation: boolean }>(tool, who, { id: rule.id }, ctx);
      const state: InsightState = { ...st, need: null, options: undefined, ruleId: rule.id, ruleName: rule.name };
      if (r.already) return done(state, alreadyOffText(rule.name), plan);
      return { status: "awaiting_approval", text: pauseQuestion(rule.name), state, plan };
    }
  }
}

/** After the yes: the tool runs for real. */
async function apply(who: Who, task: Task, st: InsightState): Promise<Step> {
  if (st.ask.action !== "pause_auto_reply" || !st.ruleId) return { status: "failed", text: "I lost track of which auto-reply this was. Ask again with its name.", state: st, error: "No rule." };
  const name = st.ruleName ?? "that one";
  const r = await call<{ paused: boolean; already: boolean }>(INSIGHT_TOOL.pause_auto_reply, who, { id: st.ruleId, confirm: true }, { taskId: task.id, conversationId: task.conversationId });
  if (r.paused) return done(st, pausedText(name), []);
  if (r.already) return done(st, alreadyOffText(name), []);
  return { status: "failed", text: "The auto-reply could not be switched off. Nothing was changed. Try again, or switch it off in Auto-replies.", state: st, error: "Not switched off." };
}

async function save(ownerId: string, taskId: string, step: Step, turn = true): Promise<void> {
  const asking = step.status === "awaiting_clarification";
  await db.agentTask.updateMany({
    where: { id: taskId, ownerId },
    data: {
      status: step.status,
      entities: JSON.stringify({ insight: step.state }),
      question: asking ? step.text : null,
      replies: asking && step.replies?.length ? JSON.stringify(step.replies) : null,
      result: asking ? null : JSON.stringify({ note: step.text, ...(step.list ? { list: step.list } : {}) }),
      ...(step.plan?.length ? { plan: JSON.stringify(step.plan) } : {}),
      error: step.error ?? null,
      ...(asking ? { clarifications: { increment: 1 } } : {}),
      ...(turn ? { turns: { increment: 1 } } : {}),
      finishedAt: (OPEN_STATUSES as readonly string[]).includes(step.status) ? null : new Date(),
    },
  });
}

/** A tool's refusal a creator can act on becomes the agent's answer and the task's error; anything else is a real error. */
async function guarded(ownerId: string, taskId: string, st: InsightState, fn: () => Promise<Step>): Promise<Step> {
  try {
    return await fn();
  } catch (e) {
    const known = e instanceof HttpError && e.status < 500;
    const text = known ? e.message : "Something went wrong while looking that up. Nothing was changed. Try again.";
    if (!known) {
      await db.agentTask.updateMany({ where: { id: taskId, ownerId }, data: { status: "failed", error: text, finishedAt: new Date() } }).catch(() => {});
      throw e;
    }
    return { status: "failed", text, state: st, error: text };
  }
}

/**
 * The creator's yes to switching an auto-reply off, from the chat or the card. Runs once: a second yes finds it
 * already taken. Switching something off is not counted as one of the month's agent tasks (no AI is used, and a
 * creator who has used them up must still be able to stop an auto-reply from here).
 * Throws 403 ROLE, before the task is taken, for someone who may not make this change: the task keeps waiting for
 * the owner or a manager.
 */
export async function approveInsightTask(who: Who, task: AgentTask): Promise<string> {
  const st = insightState(task);
  if (!st || task.status !== "awaiting_approval") return "There is nothing waiting for your approval.";
  await assertToolPermission(toolNamed(INSIGHT_TOOL[st.ask.action]), who);
  const taken = await db.agentTask.updateMany({ where: { id: task.id, ownerId: who.ownerId, status: "awaiting_approval" }, data: { status: "executing" } });
  if (!taken.count) return "That is already under way.";
  const tool = INSIGHT_TOOL[st.ask.action];
  await agentEvent(who.ownerId, { actorId: who.actorId, actor: "creator", type: "task.approved", summary: `Approved: ${tool}.`, data: { taskId: task.id, tool } });
  const step = await guarded(who.ownerId, task.id, st, () => apply(who, task, st));
  await save(who.ownerId, task.id, step, false);
  await agentEvent(who.ownerId, { actorId: who.actorId, actor: "agent", type: step.status === "completed" ? "task.completed" : "task.failed", summary: `${tool}: ${step.status}.`, data: { taskId: task.id, tool } });
  return step.text;
}

export type InsightTurnResult = { taskId: string | null; text: string; data?: MessageData | null };

/**
 * One chat message, when it is a lookup (`ask`, read by parseInsightTurn) or a yes, a no or an answer to an open
 * lookup task. Null = not this layer's; the caller carries on as before. `allow` is called once before anything is
 * stored or run (the plan check), `conversation` only when a task is about to be stored.
 */
export async function insightTurn(who: Who, open: AgentTask | null, text: string, ask: InsightAsk | null, conversation: () => Promise<string>, allow: () => Promise<void>): Promise<InsightTurnResult | null> {
  if (ask) {
    await allow();
    // Someone who may not use the tool is told so before anything else happens: no task is stored for the ask,
    // and what they had waiting keeps waiting.
    const tool = toolNamed(INSIGHT_TOOL[ask.action]);
    const no = await toolRefusal(tool, who);
    if (no) return { taskId: null, text: no };
    // A new request replaces what the asker still had waiting for an answer or a yes; a question that only reads
    // leaves a change that is waiting for a yes where it is (./task-waiting.ts).
    await makeRoom(who.ownerId, open, tool.risk === "read", who.actorId);
    const st: InsightState = { ask };
    const intent = insightIntent(ask.action);
    const task = await db.agentTask.create({ data: { ownerId: who.ownerId, actorId: who.actorId, conversationId: await conversation(), objective: clip(text, 2000), intent, status: "understanding", entities: JSON.stringify({ insight: st }), source: "rules", aiCalls: 0 } });
    await agentEvent(who.ownerId, { actorId: who.actorId, actor: "creator", type: "task.started", summary: `Task started: ${intent}.`, data: { taskId: task.id, action: intent, source: "rules" } });
    const step = await guarded(who.ownerId, task.id, st, () => advance(who, task, st));
    await save(who.ownerId, task.id, step, false);
    return { taskId: task.id, text: step.text, ...(step.suggestions?.length ? { data: { suggestions: step.suggestions } } : {}) };
  }

  const mine = open && isInsightIntent(open.intent) ? open : null;
  if (!mine) return null;
  const st = insightState(mine);
  if (!st) return null;
  const turn = parseTurn(text, { tz: who.tz, now: who.now });
  if (turn.kind === "control") {
    if (turn.control === "approve") {
      await allow();
      if (mine.status === "awaiting_approval") {
        // In the chat a refusal is an answer, and the change keeps waiting for someone who may say yes.
        const no = await toolRefusal(toolNamed(INSIGHT_TOOL[st.ask.action]), who);
        return { taskId: mine.id, text: no ?? (await approveInsightTask(who, mine)) };
      }
      if (mine.status === "awaiting_clarification") return { taskId: mine.id, text: `I still need one thing first. ${mine.question ?? ""}`.trim() };
      return { taskId: mine.id, text: "That is already under way." };
    }
    if (turn.control === "reject" || turn.control === "cancel") {
      const stopped = await db.agentTask.updateMany({ where: { id: mine.id, ownerId: who.ownerId, status: { in: ["awaiting_clarification", "awaiting_approval"] } }, data: { status: "cancelled", finishedAt: new Date(), question: null, replies: null } });
      return { taskId: mine.id, text: stopped.count ? "Cancelled. Nothing was changed." : "That is already under way, so it can't be stopped from here." };
    }
    return null;
  }
  // The answer to "which post?" or "which auto-reply?" is the name itself.
  if (mine.status === "awaiting_clarification" && st.need && (turn.kind === "none" || turn.kind === "patch")) {
    const name = insightAnswer(text);
    if (!name) return { taskId: mine.id, text: mine.question ?? "Which one? Tell me its name." };
    await allow();
    const next: InsightState = { ...st, need: null, ask: { ...st.ask, name, latest: false } };
    const step = await guarded(who.ownerId, mine.id, next, () => advance(who, mine, next));
    await save(who.ownerId, mine.id, step);
    return { taskId: mine.id, text: step.text };
  }
  return null;
}
