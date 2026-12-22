/**
 * R1568 Outlly Agent 2.0: Editor requests in the agent chat. The words are read by rules, the project and the file
 * are found by name in the test database, and the Editor's tools run only when their own `confirmation` allows:
 * "none" in the same turn, "ask" after the creator's yes (in the chat or on the card), exactly once.
 * The two cases that go through engine.sendMessage use the real tools. The rest swap `run` on the tools that need
 * ffmpeg, a transcriber or the render queue, and keep each tool's real input schema and confirmation.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const planner = { calls: [] as string[] };
mock.module("../lib/agent/planner", () => ({
  planRun: async (p: { instruction?: string }) => {
    planner.calls.push(p?.instruction ?? "");
    return { intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["Which video do you mean?"], source: "keywords" };
  },
}));
const model = { calls: [] as string[] };
mock.module("../lib/agent/ai", () => ({
  agentModel: async (_ownerId: string, _system: string, prompt: string) => {
    model.calls.push(prompt);
    return null;
  },
}));

type Session = import("../lib/auth").SessionUser;
type Tool = import("../lib/agent/tools/editor").EditorTool<any, any>;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let pj: typeof import("../lib/editor/projects");
let sw: typeof import("../lib/editor/switch");
let realTools: Tool[];
let HttpError: typeof import("../lib/http").HttpError;

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async () => {} };
  ({ db } = await import("../lib/db"));
  ({ HttpError } = await import("../lib/http"));
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  pj = await import("../lib/editor/projects");
  sw = await import("../lib/editor/switch");
  realTools = (await import("../lib/agent/tools/editor")).editorTools;
  await sw.saveEditorSwitch(true);
}, 60_000);
afterAll(async () => {
  await sw.saveEditorSwitch(false);
  await db.$disconnect();
});

const DAY = 24 * 3_600_000;
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function creator(agentRuns = 20) {
  const t = tag();
  const user = await db.user.create({ data: { name: `E${t}`, email: `r1568-editor-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1568-editor-${t}`, name: "Agent editor", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
const video = (c: Creator, name: string, minutesAgo = 0) =>
  db.media.create({ data: { userId: c.user.id, originalFilename: name, storageKey: `r1568-editor/${c.t}-${++seq}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready", createdAt: new Date(Date.now() - minutesAgo * 60_000) } });
/** A project with one 10 second video clip on it. */
async function project(c: Creator, name: string) {
  const m = await video(c, `${name.toLowerCase().replace(/\s+/g, "-")}.mp4`);
  const { project: p } = await pj.createProject(c.user.id, { id: c.user.id }, { mediaId: m.id, name });
  return p;
}
const projects = (c: Creator) => pj.listProjects(c.user.id, { limit: 50 });
const taskRow = (id: string) => db.agentTask.findUniqueOrThrow({ where: { id } });
const monthlyTasks = (ownerId: string) => db.featureUse.count({ where: { userId: ownerId, feature: "agent_run" } });
const state = async (id: string) => JSON.parse((await taskRow(id)).entities).editor as Record<string, unknown>;

type Call = { name: string; input: Record<string, unknown>; taskId: string | null };
/** The Editor's tools with `run` swapped where the real one needs a machine. Every call is written down. */
function kit(stubs: Record<string, (input: any) => unknown>) {
  const calls: Call[] = [];
  const tools: Tool[] = realTools.map((t) => ({
    ...t,
    run: async (who: any, input: any, ctx: any) => {
      calls.push({ name: t.name, input, taskId: ctx.taskId });
      return stubs[t.name] ? stubs[t.name]!(input) : t.run(who, input, ctx);
    },
  }));
  const of = (name: string) => calls.filter((c) => c.name === name);
  return { tools, calls, of };
}
type Kit = ReturnType<typeof kit>;

/** One chat through the task layer, the way the engine calls it, with this kit's tools. */
function chat(c: Creator, k: Kit) {
  let id: string | null = null;
  const say = async (text: string) => {
    const r = await tasks.taskTurn(c.session, id, text, async () => (id ??= (await engine.createConversation(c.user.id, c.user.id, "Editor")).id), { editorTools: k.tools });
    if (!r?.taskId) return { text: r?.text ?? null, task: null };
    return { text: r.text, task: await taskRow(r.taskId) };
  };
  return { say };
}
async function status(p: Promise<unknown>): Promise<{ status?: number; code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const h = e as { status?: number; code?: string; message: string };
    return { status: h.status, code: h.code, message: h.message };
  }
  throw new Error("expected a rejection");
}

const rendered = (o: Record<string, unknown> = {}) => ({ exportId: "exp_1", projectId: "p", status: "queued", stage: "queued", progress: 0, error: null, mediaId: null, downloadUrl: null, durationMs: 10_000, minutes: 0.5, created: true, minutesLeft: 41.5, ...o });

describe("R1568 Editor requests: the switch", () => {
  test("a closed Editor says so and runs nothing", async () => {
    const c = await creator();
    await project(c, "Launch teaser");
    const k = kit({});
    await sw.saveEditorSwitch(false);
    try {
      const r = await chat(c, k).say("Export project Launch teaser in 1080p");
      expect(r.text).toBe("The Editor isn't switched on for your account yet, so I can't do that.");
      expect(r.task!.status).toBe("unsupported");
      expect(r.task!.finishedAt).not.toBeNull();
      expect(k.calls).toEqual([]);
    } finally {
      await sw.saveEditorSwitch(true);
    }
  }, 60_000);
});

describe("R1568 Editor requests: what runs straight away", () => {
  test("a project from the newest video, or from a video by name, is made in the same turn (real tools)", async () => {
    const c = await creator();
    await video(c, "old-take.mp4", 60);
    await video(c, "launch-teaser.mp4", 1);
    const send = (conv: string | null, text: string) => engine.sendMessage(c.session, conv, { text, clientKey: `k-${tag()}` }, { budgetMs: 20_000 });

    const made = await send(null, "Make a project from my latest video");
    expect(made.run).toBeNull();
    expect(made.task!.status).toBe("completed");
    const all = await projects(c);
    expect(all.total).toBe(1);
    expect(all.projects[0]!.name).toBe("launch-teaser");
    expect(made.reply!.text).toBe(`I made a project called "launch-teaser" from launch-teaser.mp4. Open it in the Editor: /editor/${all.projects[0]!.id}`);
    expect(made.task!.note).toBe(made.reply!.text);
    expect(made.task!.operation).toBeNull();
    expect((await taskRow(made.task!.id)).intent).toBe("editor_new_project");
    expect(await state(made.task!.id)).toMatchObject({ projectId: all.projects[0]!.id, projectName: "launch-teaser" });
    // A project is not a change to posts: no monthly task, no model, no planner.
    expect(await monthlyTasks(c.user.id)).toBe(0);
    expect(planner.calls).toEqual([]);
    expect(model.calls).toEqual([]);

    const conv = made.task!.conversationId!;
    const named = await send(conv, "Create a project from old-take.mp4");
    expect(named.task!.status).toBe("completed");
    expect(named.reply!.text).toStartWith('I made a project called "old-take" from old-take.mp4.');
    expect((await projects(c)).total).toBe(2);

    const missing = await send(conv, "Make a project from holiday.mp4");
    expect(missing.task!.status).toBe("completed");
    expect(missing.reply!.text).toBe('I couldn\'t find a video called "holiday.mp4" in your Media Library. Check its name there, or say: make a project from my latest video.');
    expect((await projects(c)).total).toBe(2);

    const empty = await creator();
    const none = await engine.sendMessage(empty.session, null, { text: "Make a project from my latest video", clientKey: `k-${tag()}` }, { budgetMs: 20_000 });
    expect(none.reply!.text).toBe("There are no videos in your Media Library yet. Upload one, then ask again.");
    expect((await projects(empty)).total).toBe(0);
  }, 60_000);
});

describe("R1568 Editor requests: what waits for a yes", () => {
  test("export: asked in words, started once after yes with the task's own key, then status and a draft from it", async () => {
    const c = await creator();
    const p = await project(c, "Launch teaser");
    let job = rendered({ projectId: p.id });
    const k = kit({ render_video: () => job, get_render_status: () => job, create_post_from_export: () => ({ postId: "post_1", mediaId: "m_1", link: "/content?post=post_1" }) });
    const ch = chat(c, k);

    const ask = await ch.say("Export project Launch teaser in 1080p");
    expect(ask.task!.status).toBe("awaiting_approval");
    expect(ask.text).toBe('Export "Launch teaser" as an MP4 at 1080p? It is 10 s long and uses your plan\'s export minutes. Nothing starts until you say yes.');
    expect(JSON.parse(ask.task!.plan!)).toEqual(["open_editing_project", "render_video", "approve"]);
    expect(k.calls.map((x) => x.name)).toEqual(["open_editing_project"]);
    expect(await monthlyTasks(c.user.id)).toBe(0);

    const yes = await ch.say("yes");
    expect(yes.task!.id).toBe(ask.task!.id);
    expect(yes.task!.status).toBe("completed");
    expect(yes.text).toBe('The export of "Launch teaser" is queued, with 41.5 export minutes left this month. Ask me "how is the export going" to check on it.');
    expect(k.of("render_video")).toEqual([{ name: "render_video", input: { projectId: p.id, p: 1080, idempotencyKey: `agt_${ask.task!.id}` }, taskId: ask.task!.id }]);
    expect(await monthlyTasks(c.user.id)).toBe(1);
    expect(await state(ask.task!.id)).toMatchObject({ projectId: p.id, exportId: "exp_1" });
    const events = (await db.agentEvent.findMany({ where: { ownerId: c.user.id }, orderBy: { createdAt: "asc" } })).map((e) => e.type);
    expect(events).toEqual(expect.arrayContaining(["task.started", "task.approved", "task.completed"]));

    // A second yes, in the chat or on the card, starts nothing more.
    await ch.say("yes");
    expect(await status(tasks.approveTask(c.session, ask.task!.id, { editorTools: k.tools }))).toMatchObject({ status: 409, code: "NO_OPERATION" });
    expect(k.of("render_video")).toHaveLength(1);
    expect(await monthlyTasks(c.user.id)).toBe(1);

    job = rendered({ projectId: p.id, status: "running", stage: "encode", progress: 0.4 });
    const going = await ch.say("How is the export going?");
    expect(going.text).toBe("The export is 40% done. Ask again in a minute.");
    expect(going.task!.status).toBe("completed");
    expect(k.of("get_render_status").at(-1)!.input).toEqual({ exportId: "exp_1" });
    job = rendered({ projectId: p.id, status: "done", progress: 1 });
    expect((await ch.say("Is the export done?")).text).toBe('The export is done and in your Media Library. Say "post the export" to make a draft from it.');
    job = rendered({ projectId: p.id, status: "failed", error: "The video file is missing." });
    expect((await ch.say("export status")).text).toBe("The export failed: The video file is missing. Ask me to export the project again.");

    // The draft is made in the same turn (the tool's confirmation is "none"): nothing is sent.
    const post = await ch.say("Post the export");
    expect(post.task!.status).toBe("completed");
    expect(post.text).toBe("I saved the export as a draft: /content?post=post_1. Nothing has been sent. Open it to pick where it goes and when.");
    expect(k.of("create_post_from_export")).toEqual([{ name: "create_post_from_export", input: { exportId: "exp_1" }, taskId: post.task!.id }]);
    expect(await state(post.task!.id)).toMatchObject({ exportId: "exp_1", postId: "post_1" });
    expect(await monthlyTasks(c.user.id)).toBe(1);
    expect(planner.calls).toEqual([]);
    expect(model.calls).toEqual([]);
  }, 60_000);

  test("status and a draft with no export in this chat say what to do first", async () => {
    const c = await creator();
    await project(c, "Launch teaser");
    const k = kit({});
    const ch = chat(c, k);
    const NONE = "I haven't started an export in this chat. Ask me to export a project first, for example: export project Launch teaser in 1080p.";
    expect((await ch.say("How is the export going?")).text).toBe(NONE);
    expect((await ch.say("Post the export")).text).toBe(NONE);
    expect(k.calls).toEqual([]);
  }, 60_000);

  test("captions: approved on the card, run once", async () => {
    const c = await creator();
    const p = await project(c, "Launch teaser");
    const k = kit({ generate_video_captions: () => ({ added: 7, language: "en", parts: 1 }) });
    const ask = await chat(c, k).say("Add captions to my project");
    expect(ask.task!.status).toBe("awaiting_approval");
    expect(ask.text).toBe('Add captions to "Launch teaser"? I will listen to 1 file. Each file counts once a month against your plan\'s AI captions. Nothing changes until you say yes.');
    expect(k.of("generate_video_captions")).toEqual([]);

    const card = await tasks.approveTask(c.session, ask.task!.id, { editorTools: k.tools });
    expect(card.status).toBe("completed");
    expect(card.note).toBe(`Captions added to "Launch teaser": 7 lines. To take them back, use History in the Editor. Open it: /editor/${p.id}`);
    expect(card.operation).toBeNull();
    expect(k.of("generate_video_captions").map((x) => x.input)).toEqual([{ projectId: p.id }]);
    expect(await monthlyTasks(c.user.id)).toBe(1);
    expect(await status(tasks.approveTask(c.session, ask.task!.id, { editorTools: k.tools }))).toMatchObject({ status: 409 });
    expect(k.of("generate_video_captions")).toHaveLength(1);

    // Someone else's task is not there.
    const other = await creator();
    expect((await status(tasks.approveTask(other.session, ask.task!.id, { editorTools: k.tools }))).status).toBe(404);
  }, 60_000);

  test("cuts and reframing look first, change only after yes, and no means no", async () => {
    const c = await creator();
    const p = await project(c, "Launch teaser");
    const clipId = (await realTools.find((t) => t.name === "open_editing_project")!.run({ ownerId: c.user.id, actorId: c.user.id }, { projectId: p.id }, { taskId: null, conversationId: null })).lines[0].id as string;
    let quiet = [{ startMs: 1000, endMs: 2500 }, { startMs: 4000, endMs: 5200 }, { startMs: 7000, endMs: 8500 }];
    const k = kit({
      apply_smart_cuts: (i) => ({ applied: !!i.apply, ranges: quiet, savedMs: 4200 }),
      reframe_video: (i) => ({ applied: !!i.apply, pieces: 2, summary: "The speaker moves left, then back to the middle.", note: "" }),
    });
    const ch = chat(c, k);

    const ask = await ch.say("Remove the silences from project Launch teaser");
    expect(ask.task!.status).toBe("awaiting_approval");
    expect(ask.text).toBe('I found 3 quiet parts in "Launch teaser", 4 s in total. Cut them out? History in the Editor takes it back. Nothing changes until you say yes.');
    expect(k.of("apply_smart_cuts").map((x) => x.input)).toEqual([{ projectId: p.id, clipId }]);
    const no = await ch.say("no");
    expect(no.text).toBe("Cancelled. Nothing was changed.");
    expect(no.task!.status).toBe("cancelled");
    expect(k.of("apply_smart_cuts").some((x) => x.input.apply)).toBe(false);
    expect(await monthlyTasks(c.user.id)).toBe(0);

    const again = await ch.say("Cut the quiet parts out of the project");
    expect(again.task!.id).not.toBe(ask.task!.id);
    expect(again.task!.status).toBe("awaiting_approval");
    const yes = await ch.say("yes");
    expect(yes.text).toBe(`Done: cut 3 quiet parts out of "Launch teaser", 4 s shorter. History in the Editor takes it back. Open it: /editor/${p.id}`);
    expect(k.of("apply_smart_cuts").at(-1)!.input).toEqual({ projectId: p.id, clipId, apply: true });
    expect(k.of("apply_smart_cuts").filter((x) => x.input.apply)).toHaveLength(1);

    // Nothing to cut: answered without a question, and nothing is counted.
    quiet = [];
    const clean = await ch.say("Remove the silences from the project");
    expect(clean.task!.status).toBe("completed");
    expect(clean.text).toBe('I found no quiet parts in "Launch teaser", so nothing needs cutting.');

    const frame = await ch.say("Reframe the project");
    expect(frame.task!.status).toBe("awaiting_approval");
    expect(frame.text).toBe('Reframe "Launch teaser" for 9:16? The speaker moves left, then back to the middle. History in the Editor takes it back. Nothing changes until you say yes.');
    const done = await ch.say("go ahead");
    expect(done.text).toBe(`Done: "Launch teaser" is reframed in 2 pieces. History in the Editor takes it back. Open it: /editor/${p.id}`);
    expect(k.of("reframe_video").map((x) => x.input)).toEqual([{ projectId: p.id, clipId }, { projectId: p.id, clipId, apply: true }]);
    expect(await monthlyTasks(c.user.id)).toBe(2);
  }, 60_000);

  test("a new request replaces one that was waiting; the old one can no longer be approved", async () => {
    const c = await creator();
    await project(c, "Launch teaser");
    const k = kit({ render_video: () => rendered(), generate_video_captions: () => ({ added: 1, language: "en", parts: 1 }) });
    const ch = chat(c, k);
    const first = await ch.say("Export the project in 720p");
    const second = await ch.say("Add captions to the project");
    expect(second.task!.status).toBe("awaiting_approval");
    expect((await taskRow(first.task!.id)).status).toBe("cancelled");
    expect(await status(tasks.approveTask(c.session, first.task!.id, { editorTools: k.tools }))).toMatchObject({ status: 409 });
    await ch.say("yes");
    expect(k.of("render_video")).toEqual([]);
    expect(k.of("generate_video_captions")).toHaveLength(1);
  }, 60_000);
});

describe("R1568 Editor requests: which project", () => {
  test("asked by name when there is more than one, and remembered for the rest of the chat", async () => {
    const c = await creator();
    const teaser = await project(c, "Launch teaser");
    const scenes = await project(c, "Behind the scenes");
    const k = kit({ render_video: () => rendered(), generate_video_captions: () => ({ added: 3, language: "en", parts: 1 }) });
    const ch = chat(c, k);

    const which = await ch.say("Export the project in 720p");
    expect(which.task!.status).toBe("awaiting_clarification");
    expect(which.text).toBe("Which project? Tell me its name.");
    expect(JSON.parse(which.task!.replies!).sort()).toEqual(["Behind the scenes", "Launch teaser"]);
    expect(k.calls).toEqual([]);
    // A yes is not a name.
    expect((await ch.say("yes")).text).toBe("I still need one thing before I can start. Which project? Tell me its name.");
    const picked = await ch.say("Behind the scenes");
    expect(picked.task!.id).toBe(which.task!.id);
    expect(picked.task!.status).toBe("awaiting_approval");
    expect(picked.text).toStartWith('Export "Behind the scenes" as an MP4 at 720p?');
    expect(picked.task!.question).toBeNull();
    await ch.say("yes");
    expect(k.of("render_video").map((x) => x.input)).toEqual([{ projectId: scenes.id, p: 720, idempotencyKey: `agt_${which.task!.id}` }]);

    // "the project" now means the one this chat last worked on.
    const same = await ch.say("Add captions to the project");
    expect(same.text).toStartWith('Add captions to "Behind the scenes"?');
    await ch.say("cancel");

    const unknown = await ch.say("Add captions to project Holiday");
    expect(unknown.task!.status).toBe("awaiting_clarification");
    expect(unknown.text).toBe('I couldn\'t find a project called "Holiday". Which one did you mean?');
    const fixed = await ch.say("the Launch teaser project");
    expect(fixed.text).toStartWith('Add captions to "Launch teaser"?');
    await ch.say("yes");
    expect(k.of("generate_video_captions").map((x) => x.input)).toEqual([{ projectId: teaser.id }]);

    // A name in quotes, and a project that belongs to someone else.
    expect((await ch.say('Export "launch teaser"  project in 4K')).text).toStartWith('Export "Launch teaser" as an MP4 at 2160p?');
    await ch.say("no");
    const other = await creator();
    const theirs = await chat(other, k).say("Export project Launch teaser");
    expect(theirs.text).toBe("You have no Editor projects yet. To start one, say: make a project from my latest video.");
    expect(theirs.task!.status).toBe("completed");
  }, 60_000);

  test("work on posts that mentions a project is not the Editor's", async () => {
    const c = await creator();
    await project(c, "Launch teaser");
    const k = kit({});
    await chat(c, k).say("Add captions to my project launch posts scheduled this week");
    expect(await db.agentTask.count({ where: { ownerId: c.user.id, intent: { startsWith: "editor_" } } })).toBe(0);
    expect(k.calls).toEqual([]);
  }, 60_000);
});

describe("R1568 Editor requests: when it can't be done", () => {
  test("a tool's refusal is the answer, the task fails and the monthly task is given back", async () => {
    const c = await creator();
    await project(c, "Launch teaser");
    const k = kit({
      render_video: () => {
        throw new HttpError(402, "You have no export minutes left this month. They come back on the 1st, or upgrade in Billing.", "EXPORT_MINUTES");
      },
    });
    const ch = chat(c, k);
    const ask = await ch.say("Export project Launch teaser");
    expect(ask.text).toStartWith('Export "Launch teaser" as an MP4? It is 10 s long');
    const yes = await ch.say("yes");
    expect(yes.text).toBe("You have no export minutes left this month. They come back on the 1st, or upgrade in Billing.");
    expect(yes.task!.status).toBe("failed");
    expect(yes.task!.error).toBe(yes.text);
    expect(yes.task!.finishedAt).not.toBeNull();
    expect(await monthlyTasks(c.user.id)).toBe(0);
    expect((await db.agentEvent.findMany({ where: { ownerId: c.user.id, type: "task.failed" } })).length).toBe(1);
  }, 60_000);

  test("a crash is a failed task, never a half answer, and costs nothing", async () => {
    const c = await creator();
    await project(c, "Launch teaser");
    const k = kit({
      generate_video_captions: () => {
        throw new Error("boom");
      },
    });
    const ch = chat(c, k);
    const ask = await ch.say("Add captions to project Launch teaser");
    expect((await status(ch.say("yes"))).message).toBe("boom");
    const row = await taskRow(ask.task!.id);
    expect(row.status).toBe("failed");
    expect(row.error).toBe("Something went wrong in the Editor. Nothing was changed. Try again.");
    expect(await monthlyTasks(c.user.id)).toBe(0);
  }, 60_000);

  test("no monthly task left: the change keeps waiting and the tool is not run", async () => {
    const c = await creator(1);
    await project(c, "Launch teaser");
    const k = kit({ render_video: () => rendered(), generate_video_captions: () => ({ added: 1, language: "en", parts: 1 }) });
    const ch = chat(c, k);
    await ch.say("Export project Launch teaser");
    await ch.say("yes");
    expect(await monthlyTasks(c.user.id)).toBe(1);
    const ask = await ch.say("Add captions to the project");
    const yes = await ch.say("yes");
    expect(yes.text).toBe("You've used all 1 agent tasks on Agent editor this month. They come back on the 1st.");
    expect(yes.task!.id).toBe(ask.task!.id);
    expect(yes.task!.status).toBe("awaiting_approval");
    expect(k.of("generate_video_captions")).toEqual([]);
    expect(await monthlyTasks(c.user.id)).toBe(1);
  }, 60_000);
});
