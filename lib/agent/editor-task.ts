import "server-only";
import type { AgentTask } from "@prisma/client";
import { db } from "../db";
import { listProjects } from "../editor/projects";
import { editorOpenFor } from "../editor/switch";
import { HttpError } from "../http";
import { mediaLibrary } from "../media/library";
import { agentEvent } from "./audit";
import { EDITOR_TOOL, clipAnswer, clipExact, clipOptions, editorIntent, isEditorIntent, nameAnswer, parseEditorTurn, type ClipOption, type EditorAsk } from "./editor-intent-core";
import { parseTurn } from "./intent-core";
import type { Who } from "./posts";
import { OPEN_STATUSES, type TaskStatus } from "./task-core";
import { makeRoom } from "./task-waiting";
import { asCreator } from "./tools/common";
import { editorTools, type EditorTool } from "./tools/editor";
import { assertToolPermission, toolRefusal } from "./tools/permission";
import { releaseAgentRun, reserveAgentRun } from "./usage";

/**
 * R1568: Editor requests in the agent chat ("make a project from my latest video", "add captions to project X",
 * "export project X in 1080p", "post the export"). The words are read by rules (editor-intent-core.ts); everything
 * a tool is given is looked up here: the project by its name, the newest video in the library, the export this
 * chat started. A model never supplies an id.
 *
 * The Editor's tools say how careful they are (lib/agent/tools/editor.ts `confirmation`), and that field decides
 * here: "none" runs in the same turn; "ask" (captions, cutting quiet parts, reframing, exporting) is shown first,
 * in words, and waits as a task in awaiting_approval, so only the creator's yes, here or on the card, runs it.
 * Cuts and reframing are looked at before the question (the tool's own look-only mode) and applied after the yes.
 * Nothing here publishes.
 */

export type EditorState = {
  ask: EditorAsk;
  /** What the open question is waiting for. */
  need?: "project" | "file" | "clip" | null;
  projectId?: string;
  projectName?: string;
  clipId?: string;
  /** R1569: the name of the clip the creator picked, when the project had more than one to pick from. */
  clipName?: string;
  /** R1569: the clips a "which clip?" question offered, from open_editing_project's lines. */
  clipOptions?: ClipOption[];
  /** new_project: the library file it starts from. */
  mediaId?: string;
  fileName?: string;
  exportId?: string;
  postId?: string;
};
type Step = { status: TaskStatus; text: string; state: EditorState; replies?: string[]; plan?: string[]; error?: string | null };
type Ctx = { taskId: string; conversationId: string | null };
export type EditorOpts = { editorTools?: EditorTool<any, any>[] };
type Tools = EditorTool<any, any>[];
type EditorWho = Pick<Who, "ownerId" | "actorId">;

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "1 min 20 s", "45 s". */
const span = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}` : `${s} s`;
};
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const stem = (name: string) => name.replace(/\.[A-Za-z0-9]{2,5}$/, "");

export const editorState = (t: Pick<AgentTask, "entities">): EditorState | null => parse<{ editor?: EditorState }>(t.entities, {}).editor ?? null;

async function call<O>(tools: Tools, name: string, who: EditorWho, input: unknown, ctx: Ctx): Promise<O> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new HttpError(500, `The ${name} tool is missing.`, "NO_TOOL");
  // R1569: the permission the tool declares is checked before it runs (lib/agent/tools/permission-core.ts).
  await assertToolPermission(tool, who);
  const parsed = tool.input.safeParse(input);
  if (!parsed.success) throw new HttpError(422, `The ${name} tool was given input it can't use.`, "BAD_TOOL_INPUT");
  return (await tool.run(who, parsed.data, ctx)) as O;
}
const asks = (tools: Tools, name: string) => tools.find((t) => t.name === name)?.confirmation === "ask";

type Opened = { projectId: string; name: string; aspect: string; durationMs: number; clips: number; link: string; lines: { id: string; kind: string; mediaId: string | null; captionOf: string | null; label?: string; startMs?: number }[] };
type Rendered = { exportId: string; status: string; progress: number; error: string | null; minutesLeft?: number };

/** The project and the export this chat last worked with: what "the project" and "the export" mean. */
async function chatContext(ownerId: string, conversationId: string | null, notTaskId: string): Promise<{ projectId?: string; projectName?: string; exportId?: string }> {
  if (!conversationId) return {};
  const rows = await db.agentTask.findMany({ where: { ownerId, conversationId, intent: { startsWith: "editor_" }, id: { not: notTaskId } }, orderBy: { updatedAt: "desc" }, take: 20, select: { entities: true } });
  const out: { projectId?: string; projectName?: string; exportId?: string } = {};
  for (const r of rows) {
    const s = editorState(r);
    if (!s) continue;
    if (!out.projectId && s.projectId) Object.assign(out, { projectId: s.projectId, projectName: s.projectName });
    if (!out.exportId && s.exportId) out.exportId = s.exportId;
  }
  return out;
}

const done = (state: EditorState, text: string, plan?: string[]): Step => ({ status: "completed", text, state: { ...state, need: null }, plan });
const question = (state: EditorState, need: "project" | "file" | "clip", text: string, replies: string[]): Step => ({ status: "awaiting_clarification", text, state: { ...state, need }, replies });
const NO_PROJECTS = "You have no Editor projects yet. To start one, say: make a project from my latest video.";

async function findProject(who: EditorWho, st: EditorState, chat: { projectId?: string; projectName?: string }): Promise<{ id: string; name: string } | Step> {
  if (st.projectId) return { id: st.projectId, name: st.projectName ?? "the project" };
  const name = st.ask.project;
  if (!name) {
    if (chat.projectId) return { id: chat.projectId, name: chat.projectName ?? "the project" };
    const all = await listProjects(who.ownerId, { limit: 4 });
    if (!all.total) return done(st, NO_PROJECTS);
    if (all.total === 1) return { id: all.projects[0]!.id, name: all.projects[0]!.name };
    return question(st, "project", "Which project? Tell me its name.", all.projects.map((p) => p.name));
  }
  const found = await listProjects(who.ownerId, { q: name, limit: 5 });
  const hit = found.projects.find((p) => same(p.name, name)) ?? (found.projects.length === 1 ? found.projects[0] : null);
  if (hit) return { id: hit.id, name: hit.name };
  if (found.projects.length) return question(st, "project", `More than one project matches "${name}". Which one?`, found.projects.slice(0, 4).map((p) => p.name));
  const recent = await listProjects(who.ownerId, { limit: 4 });
  if (!recent.total) return done(st, NO_PROJECTS);
  return question(st, "project", `I couldn't find a project called "${name}". Which one did you mean?`, recent.projects.map((p) => p.name));
}

async function findFile(who: EditorWho, st: EditorState): Promise<{ id: string; name: string } | Step> {
  const name = st.ask.file;
  const lib = await asCreator(who, (u) => mediaLibrary(u, { q: name ?? undefined, kind: "video" }));
  if (!name) {
    const f = lib.files[0];
    return f ? { id: f.id, name: f.name } : done(st, "There are no videos in your Media Library yet. Upload one, then ask again.");
  }
  const hit = lib.files.find((f) => same(f.name, name) || same(stem(f.name), stem(name))) ?? (lib.files.length === 1 ? lib.files[0] : null);
  if (hit) return { id: hit.id, name: hit.name };
  if (!lib.files.length) return done(st, `I couldn't find a video called "${name}" in your Media Library. Check its name there, or say: make a project from my latest video.`);
  return question(st, "file", `More than one video matches "${name}". Which one?`, lib.files.slice(0, 4).map((f) => f.name));
}

const isStep = (v: { id: string; name: string } | Step): v is Step => "status" in v;
const waiting = (state: EditorState, text: string, plan: string[]): Step => ({ status: "awaiting_approval", text, state: { ...state, need: null, clipOptions: undefined }, plan });

/** Takes a request as far as it goes without the creator: a question, an answer, or a change waiting for a yes. */
async function advance(who: EditorWho, task: Pick<AgentTask, "id" | "conversationId">, st: EditorState, tools: Tools): Promise<Step> {
  const step = await prepare(who, task, st, tools);
  // `prepare` stops in front of every change. Whether the creator is asked first is the tool's own `confirmation`.
  if (step.status === "awaiting_approval" && !asks(tools, EDITOR_TOOL[step.state.ask.action])) return apply(who, task, step.state, tools);
  return step;
}

async function prepare(who: EditorWho, task: Pick<AgentTask, "id" | "conversationId">, st: EditorState, tools: Tools): Promise<Step> {
  const ctx: Ctx = { taskId: task.id, conversationId: task.conversationId };
  const a = st.ask.action;
  const tool = EDITOR_TOOL[a];
  if (!(await editorOpenFor(who.ownerId))) return { status: "unsupported", text: "The Editor isn't switched on for your account yet, so I can't do that.", state: st };
  const chat = await chatContext(who.ownerId, task.conversationId, task.id);

  if (a === "status" || a === "post") {
    const exportId = st.exportId ?? chat.exportId;
    if (!exportId) return done(st, "I haven't started an export in this chat. Ask me to export a project first, for example: export project Launch teaser in 1080p.");
    const state = { ...st, exportId };
    if (a === "post") return waiting(state, "Save the export as a draft post? Nothing is sent: you pick where it goes and when.", [tool]);
    const r = await call<Rendered>(tools, tool, who, { exportId }, ctx);
    const text =
      r.status === "done"
        ? 'The export is done and in your Media Library. Say "post the export" to make a draft from it.'
        : r.status === "failed"
          ? `The export failed${r.error ? `: ${r.error}` : "."} Ask me to export the project again.`
          : r.status === "canceled"
            ? "That export was cancelled. Ask me to export the project again."
            : r.status === "running"
              ? `The export is ${Math.round(Math.min(1, Math.max(0, r.progress)) * 100)}% done. Ask again in a minute.`
              : "The export is waiting for its turn. Ask again in a minute.";
    return done(state, text, [tool]);
  }

  if (a === "new_project") {
    const file = await findFile(who, st);
    if (isStep(file)) return file;
    return waiting({ ...st, mediaId: file.id, fileName: file.name }, `Make a new Editor project from ${file.name}?`, [tool]);
  }

  const project = await findProject(who, st, chat);
  if (isStep(project)) return project;
  const p = await call<Opened>(tools, "open_editing_project", who, { projectId: project.id }, ctx);
  const state: EditorState = { ...st, projectId: p.projectId, projectName: p.name };
  const plan = ["open_editing_project", tool, ...(asks(tools, tool) ? ["approve"] : [])];
  const sound = p.lines.filter((l) => (l.kind === "video" || l.kind === "audio") && l.mediaId && !l.captionOf);

  if (a === "captions") {
    const files = new Set(sound.map((l) => l.mediaId)).size;
    if (!files) return done(state, `"${p.name}" has no video or sound to listen to, so there is nothing to caption. Open it in the Editor: ${p.link}`, plan);
    return waiting(state, `Add captions to "${p.name}"? I will listen to ${plural(files, "file")}. Each file counts once a month against your plan's AI captions. Nothing changes until you say yes.`, plan);
  }
  if (a === "export") {
    if (!p.clips) return done(state, `"${p.name}" is empty, so there is nothing to export. Open it in the Editor: ${p.link}`, plan);
    return waiting(state, `Export "${p.name}" as an MP4${st.ask.p ? ` at ${st.ask.p}p` : ""}? It is ${span(p.durationMs)} long and uses your plan's export minutes. Nothing starts until you say yes.`, plan);
  }
  // Cutting and reframing work on one clip. With one candidate there is nothing to pick.
  const clips = a === "reframe" ? p.lines.filter((l) => l.kind === "video" && l.mediaId) : sound;
  const what = a === "reframe" ? "video clip" : "clip with sound";
  const whats = a === "reframe" ? "video clips" : "clips with sound";
  const verb = a === "reframe" ? "reframe" : "cut";
  if (!clips.length) return done(state, `"${p.name}" has no ${what}, so there is nothing to ${verb}. Open it in the Editor: ${p.link}`, plan);
  // R1569: with more than one, the creator says which, by the clip's own name. The id comes from the project's lines.
  const options = clips.length > 1 ? clipOptions(clips) : [];
  const picked = options.find((o) => o.id === st.clipId) ?? null;
  if (clips.length > 1 && !picked) {
    const shown = options.slice(0, 4);
    const rest = options.length > shown.length ? ` These are the first ${shown.length}. Tell me the name of another one, or pick it in the Editor: ${p.link}` : "";
    return { ...question({ ...state, clipId: undefined, clipOptions: options.slice(0, 40) }, "clip", `"${p.name}" has ${clips.length} ${whats}, and I can ${verb} one clip at a time. Which one?${rest}`, shown.map((o) => o.name)), plan };
  }
  const clipId = picked?.id ?? clips[0]!.id;
  const where = picked ? `"${picked.name}" in "${p.name}"` : `"${p.name}"`;
  if (a === "cuts") {
    const r = await call<{ ranges: unknown[]; savedMs: number }>(tools, tool, who, { projectId: p.projectId, clipId }, ctx);
    if (!r.ranges.length) return done(state, `I found no quiet parts in ${where}, so nothing needs cutting.`, plan);
    return waiting({ ...state, clipId, clipName: picked?.name }, `I found ${plural(r.ranges.length, "quiet part")} in ${where}, ${span(r.savedMs)} in total. Cut them out? History in the Editor takes it back. Nothing changes until you say yes.`, plan);
  }
  const r = await call<{ pieces: number; summary: string; note: string }>(tools, tool, who, { projectId: p.projectId, clipId }, ctx);
  if (!r.pieces) return done(state, `${r.note || `I found nothing to reframe in ${where}.`}`.trim(), plan);
  return waiting({ ...state, clipId, clipName: picked?.name }, `Reframe ${where} for ${p.aspect}? ${[r.summary, r.note].filter(Boolean).join(" ")} History in the Editor takes it back. Nothing changes until you say yes.`.replace(/\s+/g, " "), plan);
}

/** After the yes: the tool runs for real. */
async function apply(who: EditorWho, task: Pick<AgentTask, "id" | "conversationId">, st: EditorState, tools: Tools): Promise<Step> {
  const ctx: Ctx = { taskId: task.id, conversationId: task.conversationId };
  const tool = EDITOR_TOOL[st.ask.action];
  const projectId = st.projectId;
  const name = st.projectName ?? "the project";
  const link = `/editor/${encodeURIComponent(projectId ?? "")}`;
  const where = st.clipName ? `"${st.clipName}" in "${name}"` : `"${name}"`;
  if (st.ask.action === "new_project") {
    if (!st.mediaId) return { status: "failed", text: "I lost track of which video this was. Ask again.", state: st, error: "No file." };
    // The task's own key: a retry of this turn returns the same project, never a second one.
    const p = await call<{ projectId: string; name: string; link: string }>(tools, tool, who, { mediaId: st.mediaId, clientKey: `agt_${task.id}` }, ctx);
    return done({ ...st, projectId: p.projectId, projectName: p.name }, `I made a project called "${p.name}" from ${st.fileName ?? "that video"}. Open it in the Editor: ${p.link}`);
  }
  if (st.ask.action === "post") {
    if (!st.exportId) return { status: "failed", text: "I lost track of which export this was. Ask again.", state: st, error: "No export." };
    const p = await call<{ postId: string; link: string }>(tools, tool, who, { exportId: st.exportId }, ctx);
    return done({ ...st, postId: p.postId }, `I saved the export as a draft: ${p.link}. Nothing has been sent. Open it to pick where it goes and when.`);
  }
  if (!projectId) return { status: "failed", text: "I lost track of which project this was. Ask again with the project's name.", state: st, error: "No project." };
  switch (st.ask.action) {
    case "captions": {
      const r = await call<{ added: number; language: string }>(tools, tool, who, { projectId }, ctx);
      return done(st, `Captions added to "${name}": ${plural(r.added, "line")}. To take them back, use History in the Editor. Open it: ${link}`);
    }
    case "cuts": {
      const r = await call<{ applied: boolean; ranges: unknown[]; savedMs: number }>(tools, tool, who, { projectId, clipId: st.clipId, apply: true }, ctx);
      return done(st, r.applied ? `Done: cut ${plural(r.ranges.length, "quiet part")} out of ${where}, ${span(r.savedMs)} shorter. History in the Editor takes it back. Open it: ${link}` : `Nothing was cut: I found no quiet parts in ${where} this time.`);
    }
    case "reframe": {
      const r = await call<{ applied: boolean; pieces: number }>(tools, tool, who, { projectId, clipId: st.clipId, apply: true }, ctx);
      return done(st, r.applied ? `Done: ${where} is reframed in ${plural(r.pieces, "piece")}. History in the Editor takes it back. Open it: ${link}` : `Nothing was changed: there was nothing to reframe in ${where} this time.`);
    }
    case "export": {
      // The task's own key: a second yes, or a retry, returns the same export and spends no more minutes.
      const r = await call<Rendered>(tools, tool, who, { projectId, ...(st.ask.p ? { p: st.ask.p } : {}), idempotencyKey: `agt_${task.id}` }, ctx);
      return done({ ...st, exportId: r.exportId }, `The export of "${name}" is queued${typeof r.minutesLeft === "number" ? `, with ${Math.max(0, Math.round(r.minutesLeft * 10) / 10)} export minutes left this month` : ""}. Ask me "how is the export going" to check on it.`);
    }
    default:
      return { status: "unsupported", text: "The agent can't do that yet.", state: st };
  }
}

async function save(ownerId: string, taskId: string, step: Step, turn = true): Promise<void> {
  const asking = step.status === "awaiting_clarification";
  await db.agentTask.updateMany({
    where: { id: taskId, ownerId },
    data: {
      status: step.status,
      entities: JSON.stringify({ editor: step.state }),
      question: asking ? step.text : null,
      replies: asking && step.replies?.length ? JSON.stringify(step.replies) : null,
      result: asking ? null : JSON.stringify({ note: step.text }),
      ...(step.plan ? { plan: JSON.stringify(step.plan) } : {}),
      error: step.error ?? null,
      ...(asking ? { clarifications: { increment: 1 } } : {}),
      ...(turn ? { turns: { increment: 1 } } : {}),
      finishedAt: (OPEN_STATUSES as readonly string[]).includes(step.status) ? null : new Date(),
    },
  });
}

/** A tool's refusal a creator can act on becomes the agent's answer and the task's error; anything else is a real error. */
async function guarded(ownerId: string, taskId: string, st: EditorState, fn: () => Promise<Step>): Promise<Step> {
  try {
    return await fn();
  } catch (e) {
    const known = e instanceof HttpError && e.status < 500;
    const text = known ? e.message : "Something went wrong in the Editor. Nothing was changed. Try again.";
    if (!known) {
      await db.agentTask.updateMany({ where: { id: taskId, ownerId }, data: { status: "failed", error: text, finishedAt: new Date() } }).catch(() => {});
      throw e;
    }
    return { status: "failed", text, state: st, error: text };
  }
}

/** The creator's yes to an Editor change, from the chat or the card. Runs once: a second yes finds it already taken. */
export async function approveEditorTask(who: EditorWho, task: AgentTask, opts: EditorOpts = {}): Promise<string> {
  const st = editorState(task);
  if (!st || task.status !== "awaiting_approval") return "There is nothing waiting for your approval.";
  const taken = await db.agentTask.updateMany({ where: { id: task.id, ownerId: who.ownerId, status: "awaiting_approval" }, data: { status: "executing" } });
  if (!taken.count) return "That is already under way.";
  // An approved Editor change is one of the month's agent tasks, as an approved change to posts is.
  const run = `task:${task.id}`;
  const slot = await reserveAgentRun(who.ownerId, run);
  if (!slot.ok) {
    await db.agentTask.updateMany({ where: { id: task.id, ownerId: who.ownerId }, data: { status: "awaiting_approval" } });
    return slot.reason ?? "The agent can't run right now.";
  }
  await agentEvent(who.ownerId, { actorId: who.actorId, actor: "creator", type: "task.approved", summary: `Approved: ${EDITOR_TOOL[st.ask.action]}.`, data: { taskId: task.id, tool: EDITOR_TOOL[st.ask.action] } });
  const step = await guarded(who.ownerId, task.id, st, () => apply(who, task, st, opts.editorTools ?? editorTools)).catch(async (e) => {
    await releaseAgentRun(who.ownerId, run).catch(() => {});
    throw e;
  });
  if (step.status !== "completed") await releaseAgentRun(who.ownerId, run).catch(() => {});
  await save(who.ownerId, task.id, step, false);
  await agentEvent(who.ownerId, { actorId: who.actorId, actor: "agent", type: step.status === "completed" ? "task.completed" : "task.failed", summary: `${EDITOR_TOOL[st.ask.action]}: ${step.status}.`, data: { taskId: task.id, tool: EDITOR_TOOL[st.ask.action] } });
  return step.text;
}

export type EditorTurnResult = { taskId: string | null; text: string };

/** R1569: the clip the creator picked from the ones the question offered. The request then carries on with it. */
async function chosen(who: Who, mine: AgentTask, st: EditorState, pick: ClipOption, allow: () => Promise<void>, tools: Tools): Promise<EditorTurnResult> {
  await allow();
  const next: EditorState = { ...st, need: null, clipId: pick.id };
  const step = await guarded(who.ownerId, mine.id, next, () => advance(who, mine, next, tools));
  await save(who.ownerId, mine.id, step);
  return { taskId: mine.id, text: step.text };
}

/**
 * One chat message, when it is about the Editor: a new request, or a yes, a no or an answer to an open Editor task.
 * Null = not about the Editor; the caller carries on as before. `allow` is called once before anything is stored
 * or run (the plan check), `conversation` only when a task is about to be stored.
 */
export async function editorTurn(who: Who, open: AgentTask | null, text: string, conversation: () => Promise<string>, allow: () => Promise<void>, opts: EditorOpts = {}): Promise<EditorTurnResult | null> {
  const tools = opts.editorTools ?? editorTools;
  const mine = open && isEditorIntent(open.intent) ? open : null;
  // R1569: a clip's whole name, typed or tapped, answers "which clip?" whatever else those words could be read as.
  const asked = mine?.status === "awaiting_clarification" ? editorState(mine) : null;
  if (mine && asked?.need === "clip") {
    const pick = clipExact(text, asked.clipOptions ?? []);
    if (pick) return chosen(who, mine, asked, pick, allow, tools);
  }
  const ask = parseEditorTurn(text);

  if (ask) {
    await allow();
    // R1569: someone who may not use the tool is told so before anything else happens: no task is stored for the
    // ask, and what they had waiting keeps waiting.
    const tool = tools.find((t) => t.name === EDITOR_TOOL[ask.action]);
    const no = tool ? await toolRefusal(tool, who) : null;
    if (no) return { taskId: null, text: no };
    // A new request replaces what the asker still had waiting for an answer or a yes. R1569: a question that only
    // reads (how is my export going) leaves a change that is waiting for a yes where it is (./task-waiting.ts).
    await makeRoom(who.ownerId, open, tool?.risk === "read", who.actorId);
    const st: EditorState = { ask };
    const task = await db.agentTask.create({ data: { ownerId: who.ownerId, actorId: who.actorId, conversationId: await conversation(), objective: clip(text, 2000), intent: editorIntent(ask.action), status: "understanding", entities: JSON.stringify({ editor: st }), source: "rules", aiCalls: 0 } });
    await agentEvent(who.ownerId, { actorId: who.actorId, actor: "creator", type: "task.started", summary: `Task started: ${editorIntent(ask.action)}.`, data: { taskId: task.id, action: editorIntent(ask.action), source: "rules" } });
    const step = await guarded(who.ownerId, task.id, st, () => advance(who, task, st, tools));
    await save(who.ownerId, task.id, step, false);
    return { taskId: task.id, text: step.text };
  }

  if (!mine) return null;
  const st = editorState(mine);
  if (!st) return null;
  const turn = parseTurn(text, { tz: who.tz, now: who.now });
  if (turn.kind === "control") {
    if (turn.control === "approve") {
      await allow();
      if (mine.status === "awaiting_approval") return { taskId: mine.id, text: await approveEditorTask(who, mine, opts) };
      if (mine.status === "awaiting_clarification") return { taskId: mine.id, text: `I still need one thing before I can start. ${mine.question ?? ""}`.trim() };
      return { taskId: mine.id, text: "That is already under way." };
    }
    if (turn.control === "reject" || turn.control === "cancel") {
      const stopped = await db.agentTask.updateMany({ where: { id: mine.id, ownerId: who.ownerId, status: { in: ["awaiting_clarification", "awaiting_approval"] } }, data: { status: "cancelled", finishedAt: new Date(), question: null, replies: null } });
      return { taskId: mine.id, text: stopped.count ? "Cancelled. Nothing was changed." : "That is already under way, so it can't be stopped from here." };
    }
    return null;
  }
  // The answer to "which project?" or "which video?" is the name itself.
  if (mine.status === "awaiting_clarification" && st.need && (turn.kind === "none" || turn.kind === "patch")) {
    if (st.need === "clip") {
      const pick = clipAnswer(text, st.clipOptions ?? []);
      return pick ? chosen(who, mine, st, pick, allow, tools) : { taskId: mine.id, text: mine.question ?? "Which clip? Tell me its name." };
    }
    const name = nameAnswer(text);
    if (!name) return { taskId: mine.id, text: mine.question ?? "Which one? Tell me its name." };
    await allow();
    const next: EditorState = { ...st, need: null, ask: st.need === "file" ? { ...st.ask, file: name } : { ...st.ask, project: name } };
    const step = await guarded(who.ownerId, mine.id, next, () => advance(who, mine, next, tools));
    await save(who.ownerId, mine.id, step);
    return { taskId: mine.id, text: step.text };
  }
  return null;
}
