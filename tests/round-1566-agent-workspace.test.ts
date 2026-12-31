/**
 * R1566 the Agent workspace: three panels that make room for the chat, cards that fold on a phone, and a composer
 * that only offers what is real. The rules live in components/agent/workspace-core.ts and are read here directly;
 * the suggested actions and the "@" mentions are checked against the agent's own tool registry and its own reader,
 * and the numbers behind them against a real database.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

import { parseTurn } from "../lib/agent/intent-core";
import { CAPABILITIES, type AccountCapsView, type Capability, type CapabilityCell, type OperationCounts, type OperationView, type RunView, type TaskView } from "../lib/agent/views";
import { QUICK_ACTIONS, quickActions } from "../components/agent/agent-core";
import {
  activeWork,
  addDictation,
  batchWords,
  expandMentions,
  finalWords,
  hasPlan,
  layoutOf,
  mentionAt,
  mentionMatches,
  mentionOptions,
  NO_COUNTS,
  PHONE,
  pickMention,
  readPanels,
  runShape,
  runSummary,
  sideOpen,
  speechCtor,
  speechProblem,
  startMention,
  stoppableTask,
  suggestions,
  taskShape,
  taskSummary,
  toggleSide,
  welcomeActions,
  workActive,
  type WorkspaceContext,
} from "../components/agent/workspace-core";

const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const DASH_OR_EMOJI = /[\u2013\u2014\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

const T = "2026-12-22T09:00:00.000Z";
const cell = (state: CapabilityCell["state"], reason: string = state): CapabilityCell => ({ state, reason });
const caps = (over: Partial<Record<Capability, CapabilityCell>> = {}) => Object.fromEntries(CAPABILITIES.map((c) => [c, over[c] ?? cell("unavailable", "Not offered")])) as Record<Capability, CapabilityCell>;
const acct = (o: Partial<AccountCapsView>): AccountCapsView => ({ accountId: "a1", platform: "instagram", handle: "me", displayName: null, avatarUrl: null, practice: false, status: "connected", caps: caps(), ...o });
/** An account that can do everything. */
const FULL = acct({ caps: Object.fromEntries(CAPABILITIES.map((c) => [c, cell("enabled")])) as Record<Capability, CapabilityCell> });
const OK = { ok: true };

const counts = (o: Partial<OperationCounts> = {}): OperationCounts => ({ posts: 0, total: 0, done: 0, pending: 0, changed: 0, already: 0, flagged: 0, skipped: 0, failed: 0, ...o });
const op = (o: Partial<OperationView> = {}): OperationView => ({ id: "op1", kind: "append_caption", what: "Add a line to the end of each caption", scope: "Scheduled posts this week", risk: "reversible", status: "preview", counts: counts(), platforms: [], accounts: [], unchanged: [], examples: [], canUndo: false, canRetry: false, undo: null, truncated: false, createdAt: T, finishedAt: null, ...o });
const task = (o: Partial<TaskView> = {}): TaskView => ({ id: "t1", conversationId: "c1", status: "completed", statusLabel: "Done", action: null, objective: "Add a line", question: null, replies: [], scope: null, operation: null, list: null, note: null, error: null, createdAt: T, updatedAt: T, ...o });
const run = (o: Partial<RunView> = {}): RunView => ({ id: "r1", instruction: "Plan my week", status: "running", stepsDone: 1, stepsTotal: 4, createdAt: T, updatedAt: T, conversationId: "c1", type: "content", question: null, outcome: null, error: null, completedAt: null, practice: false, steps: [], approvals: [], ...o });

const ASK = task({ id: "ask", status: "awaiting_clarification", statusLabel: "Needs your answer", question: "Which dates?", replies: ["This week", "All of them"] });
const PREVIEW = task({ id: "pre", status: "awaiting_approval", statusLabel: "Waiting for your approval", operation: op({ counts: counts({ posts: 7, total: 12, pending: 7 }) }) });
const RUNNING = task({ id: "go", status: "executing", statusLabel: "Working", operation: op({ status: "executing", counts: counts({ posts: 7, total: 12, done: 3 }) }) });
const PAUSED = task({ id: "held", status: "paused", statusLabel: "Paused", operation: op({ status: "executing", counts: counts({ posts: 7, total: 12, done: 5 }) }) });
const RESULT = task({ id: "end", status: "partial", statusLabel: "Partly done", operation: op({ status: "partial", counts: counts({ posts: 7, total: 12, done: 12, changed: 4, failed: 2, pending: 1 }) }) });
const LIST = task({ id: "list", list: { lines: [{}] as never, total: 7 } });
const NOTE = task({ id: "note", status: "unsupported", statusLabel: "Not available", error: "The agent can't do this yet." });

describe("R1566 three panels that make room for the chat", () => {
  test("the layout comes from two media queries; the server draws everything in full", () => {
    expect(PHONE).toBe("(max-width: 767.98px)");
    expect(layoutOf(true, false)).toBe("desktop");
    expect(layoutOf(false, false)).toBe("tablet");
    expect(layoutOf(false, true)).toBe("phone");
    expect(layoutOf(null, null)).toBe("desktop");
    expect(layoutOf(true, true)).toBe("desktop");
  });

  test("a saved panel choice is read back; a bad one keeps both panels", () => {
    expect(readPanels(null)).toEqual({ history: true, side: true });
    expect(readPanels('{"history":false}')).toEqual({ history: false, side: true });
    expect(readPanels('{"history":true,"side":false}')).toEqual({ history: true, side: false });
    for (const bad of ["nope", "[]", '"x"', "", "null", "{"]) expect(readPanels(bad)).toEqual({ history: true, side: true });
  });

  test("the right panel is for work: something running, a change waiting or held, an approval waiting", () => {
    expect(workActive({ run: null, tasks: [], pending: 0 })).toBe(false);
    expect(workActive({ run: null, tasks: null, pending: 1 })).toBe(true);
    expect(workActive({ run: run({ status: "running" }), pending: 0 })).toBe(true);
    expect(workActive({ run: run({ status: "awaiting_approval" }), pending: 0 })).toBe(true);
    for (const done of ["completed", "failed", "cancelled"] as const) expect(workActive({ run: run({ status: done }), pending: 0 })).toBe(false);
    for (const t of [PREVIEW, RUNNING, PAUSED]) expect(workActive({ run: null, tasks: [RESULT, t], pending: 0 })).toBe(true);
    expect(workActive({ run: null, tasks: [RESULT, LIST, NOTE, ASK], pending: 0 })).toBe(false);
  });

  test("it collapses when nothing is active and comes back when something is", () => {
    expect(sideOpen(true, false, null)).toBe(false);
    expect(sideOpen(true, true, null)).toBe(true);
    // The creator chose to keep it away: work does not bring it back.
    expect(sideOpen(false, true, null)).toBe(false);
    expect(sideOpen(false, false, null)).toBe(false);
  });

  test("a panel opened or closed by hand stays that way for the visit, and the choice is what gets saved", () => {
    expect(toggleSide(true)).toEqual({ hand: "closed", saved: false });
    expect(toggleSide(false)).toEqual({ hand: "open", saved: true });
    // Work brought it up, the creator closed it: it stays closed while the work goes on and after.
    const closed = toggleSide(sideOpen(true, true, null));
    expect(sideOpen(closed.saved, true, closed.hand)).toBe(false);
    expect(sideOpen(closed.saved, false, closed.hand)).toBe(false);
    // Opened by hand with nothing active: it stays open.
    const opened = toggleSide(sideOpen(true, false, null));
    expect(sideOpen(opened.saved, false, opened.hand)).toBe(true);
    // On the next visit the hand is forgotten and the saved choice decides again.
    expect(sideOpen(opened.saved, false, null)).toBe(false);
    expect(sideOpen(opened.saved, true, null)).toBe(true);
    expect(sideOpen(closed.saved, true, null)).toBe(false);
  });
});

describe("R1566 execution cards", () => {
  test("a plain answer gets no run card; a plan, an open run or a failure does", () => {
    expect(hasPlan({ status: "completed", stepsTotal: 0 })).toBe(false);
    expect(hasPlan({ status: "cancelled", stepsTotal: 0 })).toBe(false);
    expect(hasPlan({ status: "completed", stepsTotal: 3 })).toBe(true);
    expect(hasPlan({ status: "running", stepsTotal: 0 })).toBe(true);
    expect(hasPlan({ status: "awaiting_info", stepsTotal: 0 })).toBe(true);
    expect(hasPlan({ status: "failed", stepsTotal: 0 })).toBe(true);
  });

  test("on a desktop or a tablet every card is drawn in full", () => {
    for (const layout of ["desktop", "tablet"] as const) {
      for (const kind of ["ask", "preview", "progress", "paused", "result", "list", "note"] as const) expect(taskShape(layout, kind)).toBe("full");
      for (const status of ["awaiting_approval", "awaiting_info", "running", "completed"] as const) expect(runShape(layout, status)).toBe("full");
    }
    expect(taskShape("phone", null)).toBeNull();
    expect(taskShape("desktop", null)).toBeNull();
  });

  test("on a phone execution cards fold, an approval opens in a bottom sheet, a question is never folded", () => {
    expect(taskShape("phone", "preview")).toBe("sheet");
    for (const kind of ["progress", "paused", "result", "list"] as const) expect(taskShape("phone", kind)).toBe("fold");
    for (const kind of ["ask", "note"] as const) expect(taskShape("phone", kind)).toBe("full");
    expect(runShape("phone", "awaiting_approval")).toBe("sheet");
    expect(runShape("phone", "awaiting_info")).toBe("full");
    for (const status of ["running", "queued", "completed", "failed", "partial"] as const) expect(runShape("phone", status)).toBe("fold");
  });

  test("the folded line says the server's status and the database's counts, never '0 of 0'", () => {
    expect(taskSummary(RUNNING)).toEqual({ tone: "busy", label: "Working", line: "3 of 12 changes done" });
    expect(taskSummary(PAUSED)).toEqual({ tone: "warn", label: "Paused", line: "5 of 12 changes done" });
    expect(taskSummary(RESULT)).toEqual({ tone: "warn", label: "Partly done", line: "4 updated, 2 failed, 1 not done" });
    expect(taskSummary(PREVIEW)).toEqual({ tone: "warn", label: "Waiting for your approval", line: "Add a line to the end of each caption" });
    expect(taskSummary(LIST).line).toBe("7 posts");
    expect(taskSummary(task({ list: { lines: [{}] as never, total: 1 } })).line).toBe("1 post");
    // Nothing to count: the change in words, not a made-up number.
    const empty = task({ status: "executing", statusLabel: "Working", operation: op({ status: "executing" }) });
    expect(taskSummary(empty).line).toBe("Add a line to the end of each caption");
    expect(taskSummary(task({ status: "completed", operation: op({ status: "completed" }) })).line).toBe("Add a line to the end of each caption");
    expect(taskSummary(task({ scope: "Scheduled posts" })).line).toBe("Scheduled posts");
    expect(taskSummary(task()).line).toBe("");

    expect(runSummary(run())).toEqual({ tone: "busy", label: "Working", line: "1 of 4 steps done" });
    const answer = runSummary(run({ status: "completed", stepsDone: 0, stepsTotal: 0 }));
    expect(answer).toEqual({ tone: "ok", label: "Done", line: "Plan my week" });
    for (const s of [taskSummary(empty), answer]) expect(s.line).not.toContain("0 of 0");
  });
});

describe("R1566 the active task above the composer", () => {
  test("nothing at rest", () => {
    expect(activeWork({ run: null, conversationId: "c1", tasks: [] })).toBeNull();
    expect(activeWork({ run: null, conversationId: null })).toBeNull();
    expect(activeWork({ run: null, conversationId: "c1", tasks: [RESULT, LIST, NOTE] })).toBeNull();
  });

  test("a task that asks, waits for a yes, runs or is held is named with what it needs", () => {
    expect(activeWork({ run: null, conversationId: "c1", tasks: [ASK] })).toEqual({ kind: "task", id: "ask", tone: "warn", label: "Waiting for your answer", line: "Which dates?", needsYou: true });
    expect(activeWork({ run: null, conversationId: "c1", tasks: [PREVIEW] })).toEqual({ kind: "task", id: "pre", tone: "warn", label: "Waiting for your approval", line: "Add a line to the end of each caption", needsYou: true });
    expect(activeWork({ run: null, conversationId: "c1", tasks: [RUNNING] })).toEqual({ kind: "task", id: "go", tone: "busy", label: "Working", line: "3 of 12 changes done", needsYou: false });
    expect(activeWork({ run: null, conversationId: "c1", tasks: [PAUSED] })).toMatchObject({ kind: "task", id: "held", label: "Paused", needsYou: true });
    // No count yet: no line, never "0 of 0".
    expect(activeWork({ run: null, conversationId: "c1", tasks: [task({ id: "new", status: "queued", statusLabel: "Queued", operation: op({ status: "approved" }) })] })).toMatchObject({ id: "new", line: null });
  });

  test("the newest task that is in the middle of something wins, ahead of the chat's run", () => {
    expect(activeWork({ run: run(), conversationId: "c1", tasks: [PREVIEW, RUNNING] })?.id).toBe("go");
    expect(activeWork({ run: run(), conversationId: "c1", tasks: [RUNNING, RESULT] })?.id).toBe("go");
  });

  test("otherwise this chat's own run that has not finished", () => {
    expect(activeWork({ run: run(), conversationId: "c1", tasks: [RESULT] })).toEqual({ kind: "run", id: "r1", tone: "busy", label: "Working", line: "1 of 4 steps done", needsYou: false });
    expect(activeWork({ run: run({ status: "awaiting_info", question: "Which account?" }), conversationId: "c1" })).toMatchObject({ kind: "run", line: "Which account?", needsYou: true });
    expect(activeWork({ run: run({ status: "awaiting_approval" }), conversationId: "c1" })).toMatchObject({ label: "Waiting for your approval", needsYou: true });
    expect(activeWork({ run: run({ status: "planning", stepsDone: 0, stepsTotal: 0 }), conversationId: "c1" })).toMatchObject({ kind: "run", line: null });
    // A run of another chat, a finished run, or no chat open: not this chat's work.
    expect(activeWork({ run: run({ conversationId: "c2" }), conversationId: "c1" })).toBeNull();
    expect(activeWork({ run: run({ status: "completed" }), conversationId: "c1" })).toBeNull();
    expect(activeWork({ run: run(), conversationId: null })).toBeNull();
  });

  test("Stop in the composer applies to the newest change that is running or held", () => {
    expect(stoppableTask(null)).toBeNull();
    expect(stoppableTask([])).toBeNull();
    expect(stoppableTask([ASK, PREVIEW, RESULT, LIST])).toBeNull();
    expect(stoppableTask([RUNNING, RESULT])?.id).toBe("go");
    expect(stoppableTask([RUNNING, PAUSED])?.id).toBe("held");
  });
});

const O = { tz: "UTC", now: new Date(T) };
/** What the agent's own reader makes of a sentence: the action and the filters. */
const read1 = (text: string) => {
  const t = parseTurn(text, O);
  if (t.kind === "request") return { kind: t.kind, action: t.action as string, e: t.entities };
  if (t.kind === "patch" || t.kind === "control") return { kind: t.kind, action: null, e: t.patch };
  return { kind: t.kind, action: null, e: {} };
};
const CAPTION_TOOL = /^bulk_generate_(missing_)?captions?$/;

describe("R1566 suggested actions are only what the agent can really do", () => {
  let tools: string[] = [];
  beforeAll(async () => {
    const reg = await import("../lib/agent/registry");
    tools = [...new Set([...reg.listOpsTools(), ...reg.plannerTools()].map((t) => t.name as string))];
  }, 60_000);
  const ctx = (c: Partial<WorkspaceContext["counts"]> = {}, t = tools): WorkspaceContext => ({ tools: t, counts: { ...NO_COUNTS, ...c }, batches: [] });
  const ids = (list: { id: string }[]) => list.map((s) => s.id);
  const BUSY = { scheduled: 12, drafts: 3, failed: 2, noCaption: 5 };

  test("nothing before the server has answered, and nothing when the plan does not let the agent run", () => {
    expect(suggestions(null, [FULL], OK)).toEqual([]);
    expect(suggestions(ctx(BUSY), [FULL], { ok: false })).toEqual([]);
  });

  test("at most four, what needs the creator first, with the real counts in the words", () => {
    const withCaptions = tools.some((t) => CAPTION_TOOL.test(t));
    const all = ["retry-failed", ...(withCaptions ? ["missing-captions"] : []), "scheduled", "hashtags", "reschedule", "drafts", "reply", "analyze"];
    const four = suggestions(ctx(BUSY), [FULL], OK);
    expect(ids(four)).toEqual(all.slice(0, 4));
    expect(four[0]!.label).toBe("Retry 2 failed posts");
    const every = suggestions(ctx(BUSY), [FULL], OK, 99);
    expect(ids(every)).toEqual(all);
    const label = (id: string) => every.find((s) => s.id === id)?.label;
    expect(label("scheduled")).toBe("Review 12 scheduled posts");
    expect(label("drafts")).toBe("Review 3 drafts");
    expect(suggestions(ctx({ failed: 1, drafts: 1, scheduled: 1 }), [FULL], OK, 99).map((s) => s.label)).toEqual(expect.arrayContaining(["Retry 1 failed post", "Review 1 scheduled post", "Review 1 draft"]));
  });

  test("work on posts is offered only when such posts exist", () => {
    expect(ids(suggestions(ctx(), [FULL], OK, 99))).toEqual(["reply", "analyze"]);
    expect(ids(suggestions(ctx({ drafts: 2 }), [FULL], OK, 99))).toEqual(["drafts", "reply", "analyze"]);
    expect(ids(suggestions(ctx({ failed: 2 }), [FULL], OK, 99))).toEqual(["retry-failed", "reply", "analyze"]);
  });

  test("an action whose tool the agent does not have is never offered", () => {
    expect(suggestions(ctx(BUSY, []), [FULL], OK, 99)).toEqual([]);
    for (const [gone, id] of [["bulk_retry_failed_publish", "retry-failed"], ["list_scheduled_posts", "scheduled"], ["bulk_add_hashtags", "hashtags"], ["bulk_reschedule_posts", "reschedule"], ["list_drafts", "drafts"], ["reply_to_comments", "reply"], ["retrieve_post_analytics", "analyze"]] as const) {
      expect(tools).toContain(gone);
      expect(ids(suggestions(ctx(BUSY, tools.filter((t) => t !== gone)), [FULL], OK, 99))).not.toContain(id);
    }
    // Writing missing captions needs a tool of its own: with the tools of today it is shown only if one exists.
    const without = tools.filter((t) => !CAPTION_TOOL.test(t));
    expect(ids(suggestions(ctx(BUSY, without), [FULL], OK, 99))).not.toContain("missing-captions");
    expect(ids(suggestions(ctx(BUSY, [...without, "bulk_generate_missing_captions"]), [FULL], OK, 99))).toContain("missing-captions");
    expect(ids(suggestions(ctx({ ...BUSY, noCaption: 0 }, [...without, "bulk_generate_missing_captions"]), [FULL], OK, 99))).not.toContain("missing-captions");
  });

  test("an action no connected account can do is never offered", () => {
    const busy = ctx({ ...BUSY, noCaption: 0 });
    expect(ids(suggestions(busy, [], OK, 99))).toEqual(["scheduled", "hashtags", "drafts"]);
    expect(ids(suggestions(busy, [acct({})], OK, 99))).toEqual(["scheduled", "hashtags", "drafts"]);
    expect(ids(suggestions(busy, [acct({ caps: caps({ schedule: cell("enabled") }) })], OK, 99))).toEqual(["scheduled", "hashtags", "reschedule", "drafts"]);
    expect(ids(suggestions(busy, [acct({ caps: caps({ publish_text: cell("enabled"), analytics: cell("reconnect") }) })], OK, 99))).toEqual(["retry-failed", "scheduled", "hashtags", "drafts"]);
    expect(ids(suggestions(busy, [acct({}), acct({ accountId: "a2", caps: caps({ reply_comments: cell("enabled") }) })], OK, 99))).toContain("reply");
  });

  test("each suggestion fills the composer with words the agent's reader takes as that exact job", () => {
    const every = suggestions(ctx(BUSY, [...tools, "bulk_generate_missing_captions"]), [FULL], OK, 99);
    const prompt = (id: string) => every.find((s) => s.id === id)!.prompt;
    expect(read1(prompt("retry-failed"))).toMatchObject({ kind: "request", action: "retry_failed", e: { statuses: ["failed"] } });
    expect(read1(prompt("retry-failed")).e.range?.label).toContain("last 30 days");
    expect(read1(prompt("missing-captions"))).toMatchObject({ kind: "request", action: "generate_captions", e: { statuses: ["scheduled"], missingCaption: true } });
    expect(read1(prompt("scheduled"))).toEqual({ kind: "request", action: "list", e: { statuses: ["scheduled"] } });
    expect(read1(prompt("drafts"))).toEqual({ kind: "request", action: "list", e: { statuses: ["draft"] } });
    // These two end where the creator finishes the sentence.
    expect(prompt("hashtags").endsWith(" ")).toBe(true);
    expect(read1(`${prompt("hashtags")}#launch #video`)).toMatchObject({ kind: "request", action: "add_hashtags", e: { statuses: ["scheduled"], tags: ["#launch", "#video"] } });
    expect(read1(`${prompt("hashtags")}#launch`).e.range?.label).toContain("This week");
    expect(prompt("reschedule").endsWith(" ")).toBe(true);
    expect(read1(`${prompt("reschedule")}8 PM`)).toMatchObject({ kind: "request", action: "reschedule", e: { statuses: ["scheduled"], toTime: { h: 20, min: 0 } } });
    expect(read1(`${prompt("reschedule")}8 PM`).e.range?.label).toContain("Tomorrow");
    for (const s of every) {
      expect(DASH_OR_EMOJI.test(s.label + s.prompt)).toBe(false);
      expect(s.label).not.toMatch(/[.!]$/);
    }
  });

  test("the welcome cards stand on real tools too", () => {
    expect(welcomeActions(QUICK_ACTIONS, tools)).toEqual(QUICK_ACTIONS);
    expect(welcomeActions(QUICK_ACTIONS, null)).toBe(QUICK_ACTIONS);
    expect(welcomeActions(QUICK_ACTIONS, tools.filter((t) => t !== "reply_to_comments")).map((a) => a.id)).not.toContain("reply");
    expect(welcomeActions(QUICK_ACTIONS, []).length).toBe(0);
    expect(welcomeActions(quickActions([]), tools)).toEqual(quickActions([]));
  });
});

describe("R1566 @ mentions resolve to real filters", () => {
  const ACCOUNTS = [acct({ platform: "instagram" }), acct({ accountId: "a2", platform: "x" }), acct({ accountId: "a3", platform: "instagram" })];
  const BATCHES = [{ name: "Diwali launch" }, { name: "Spring sale" }, { name: "Batch · Dec 21 · 12 videos" }, { name: "Week 3, reels" }, { name: "diwali LAUNCH" }, { name: "Drafts" }];
  const OPTS = mentionOptions({ accounts: ACCOUNTS, batches: BATCHES, counts: { scheduled: 3, drafts: 1, failed: 0, noCaption: 0 } });
  const tokens = (list: { token: string }[]) => list.map((m) => m.token);
  const send = (text: string) => read1(expandMentions(text, OPTS));

  test("what can be named: kinds of posts, the Media Library, each connected platform once, each batch", () => {
    expect(tokens(OPTS)).toEqual(["@scheduled-posts", "@drafts", "@failed-posts", "@published-posts", "@media-library", "@instagram", "@x", "@diwali-launch", "@spring-sale", "@batch-dec-21-12-videos", "@week-3-reels"]);
    expect(OPTS.slice(0, 4).map((m) => m.hint)).toEqual(["3 posts", "1 post", "0 posts", "Posts"]);
    expect(OPTS.find((m) => m.token === "@x")).toMatchObject({ label: "X", kind: "platform" });
    expect(OPTS.find((m) => m.token === "@diwali-launch")).toMatchObject({ label: "Diwali launch", hint: "Batch", kind: "batch", words: "Diwali launch" });
    // Before the server has answered: no counts, no batches, no platform that is not connected.
    const bare = mentionOptions({ accounts: [] });
    expect(tokens(bare)).toEqual(["@scheduled-posts", "@drafts", "@failed-posts", "@published-posts", "@media-library"]);
    expect(bare[0]!.hint).toBe("Posts");
  });

  test("a batch is offered only when the agent's reader takes its name as that batch and nothing else", () => {
    expect(batchWords("Diwali launch")).toBe("Diwali launch");
    expect(batchWords("  Spring   sale ")).toBe("Spring sale");
    // Too short to be a name.
    for (const name of ["x", ""]) expect(batchWords(name)).toBeNull();
    // R1568: the reader takes the name out before it looks for dates, counts, platforms and statuses, so these are names now.
    for (const name of ["Batch · Dec 21 · 12 videos", "Week 3", "Instagram promo", "Old drafts"]) expect(batchWords(name)).toBe(name);
    // R1569: a mention is sent with the name in quotes, so a comma, a quote or a word like "next" in it is part of the name too.
    for (const name of ["Week 3, reels", 'Launch "v2"', "Next drop"]) expect(batchWords(name)).toBe(name);
    for (const m of OPTS.filter((o) => o.kind === "batch")) expect(read1(expandMentions(`Show ${m.token}`, OPTS))).toEqual({ kind: "request", action: "list", e: { batch: m.words } });
  });

  test("the '@word' at the caret, and never an email", () => {
    expect(mentionAt("Show @sch", 9)).toEqual({ from: 5, to: 9, query: "sch" });
    expect(mentionAt("@", 1)).toEqual({ from: 0, to: 1, query: "" });
    expect(mentionAt("(@Dr", 4)).toEqual({ from: 1, to: 4, query: "dr" });
    // The caret in the middle of the word: the whole word is what a pick replaces.
    expect(mentionAt("Show @sch posts", 7)).toEqual({ from: 5, to: 9, query: "s" });
    expect(mentionAt("mail a@b", 8)).toBeNull();
    expect(mentionAt("Show @sch ", 10)).toBeNull();
    expect(mentionAt("no at here", 5)).toBeNull();
  });

  test("typing narrows the list: names that start with it first, then names that contain it", () => {
    expect(mentionMatches(OPTS, "")).toEqual(OPTS.slice(0, 8));
    expect(tokens(mentionMatches(OPTS, "s")).slice(0, 2)).toEqual(["@scheduled-posts", "@spring-sale"]);
    expect(tokens(mentionMatches(OPTS, "insta"))).toEqual(["@instagram"]);
    expect(tokens(mentionMatches(OPTS, "launch"))).toEqual(["@diwali-launch"]);
    expect(tokens(mentionMatches(OPTS, "POST"))).toEqual(["@scheduled-posts", "@failed-posts", "@published-posts"]);
    expect(mentionMatches(OPTS, "zzz")).toEqual([]);
    expect(mentionMatches(OPTS, "", 3).length).toBe(3);
  });

  test("a pick replaces the typed word; the Media Library opens the picker and leaves nothing behind", () => {
    const by = (t: string) => OPTS.find((m) => m.token === t)!;
    const text = "Show @sch on monday";
    expect(pickMention(text, mentionAt(text, 9)!, by("@scheduled-posts"))).toEqual({ text: "Show @scheduled-posts on monday", caret: 22, library: false });
    expect(pickMention("Show @dr", mentionAt("Show @dr", 8)!, by("@drafts"))).toEqual({ text: "Show @drafts ", caret: 13, library: false });
    expect(pickMention("Attach @med now", mentionAt("Attach @med now", 11)!, by("@media-library"))).toEqual({ text: "Attach now", caret: 7, library: true });
  });

  test("the @ button starts a mention at the caret without gluing it to a word", () => {
    expect(startMention("", 0, 100)).toEqual({ text: "@", caret: 1 });
    expect(startMention("Show", 4, 100)).toEqual({ text: "Show @", caret: 6 });
    expect(startMention("Show ", 5, 100)).toEqual({ text: "Show @", caret: 6 });
    expect(startMention("ab", 1, 100)).toEqual({ text: "a @b", caret: 3 });
    expect(startMention("abcd", 4, 4)).toEqual({ text: "abcd", caret: 4 });
    expect(mentionAt("Show @", 6)).toEqual({ from: 5, to: 6, query: "" });
  });

  test("what is sent is plain words; an '@word' that is not a mention is left as typed", () => {
    expect(expandMentions("Show @scheduled-posts for @x", OPTS)).toBe("Show scheduled posts for X");
    expect(expandMentions("Show @published-posts @instagram", OPTS)).toBe("Show published posts on Instagram");
    expect(expandMentions("Show @Scheduled-Posts", OPTS)).toBe("Show scheduled posts");
    // R1569: a batch's name is sent in quotes, the form the agent's reader takes whole.
    expect(expandMentions("Add #sale to @diwali-launch", OPTS)).toBe('Add #sale to batch "Diwali launch" posts');
    expect(expandMentions("Show @diwali-launch posts", OPTS)).toBe('Show batch "Diwali launch" posts');
    expect(expandMentions("Show the batch @diwali-launch", OPTS)).toBe('Show the batch "Diwali launch" posts');
    expect(expandMentions("mail me at a@instagram or ping @maya", OPTS)).toBe("mail me at a@instagram or ping @maya");
    expect(expandMentions("Show my drafts", OPTS)).toBe("Show my drafts");
    // R1569: a name with a comma can be offered now, in quotes. A batch that is not offered is not expanded.
    expect(expandMentions("Show @week-3-reels", OPTS)).toBe('Show batch "Week 3, reels" posts');
    expect(expandMentions("Show @no-such-batch", OPTS)).toBe("Show @no-such-batch");
  });

  test("the agent's reader takes a mention as the same filter as typing it out", () => {
    expect(send("Show @scheduled-posts on @instagram")).toEqual({ kind: "request", action: "list", e: { statuses: ["scheduled"], platforms: ["instagram"] } });
    expect(send("Show @drafts")).toEqual(read1("Show my drafts"));
    expect(send("Show @published-posts @instagram")).toEqual({ kind: "request", action: "list", e: { statuses: ["published"], platforms: ["instagram"] } });
    expect(send("Retry @failed-posts")).toMatchObject({ kind: "request", action: "retry_failed", e: { statuses: ["failed"] } });
    expect(send("Add #sale to @diwali-launch")).toMatchObject({ kind: "request", action: "add_hashtags", e: { batch: "Diwali launch", tags: ["#sale"] } });
    expect(send("Move @spring-sale to 8 PM")).toMatchObject({ kind: "request", action: "reschedule", e: { batch: "Spring sale", toTime: { h: 20, min: 0 } } });
    expect(send("Show @scheduled-posts in @spring-sale on @instagram")).toEqual({ kind: "request", action: "list", e: { statuses: ["scheduled"], platforms: ["instagram"], batch: "Spring sale" } });
    for (const m of OPTS.filter((o) => o.kind === "platform")) expect(send(`Show my posts ${m.token}`).e.platforms).toEqual([m.token.slice(1)] as never);
    for (const m of OPTS.filter((o) => o.kind === "posts")) expect(send(`Show ${m.token}`).e.statuses?.length).toBe(1);
  });
});

describe("R1566 voice input only where the browser has it", () => {
  const heard = (transcript: string, isFinal: boolean) => Object.assign([{ transcript }], { isFinal });

  test("no speech recognition, no microphone button", () => {
    class Std {}
    class Webkit {}
    expect(speechCtor(null)).toBeNull();
    expect(speechCtor(undefined)).toBeNull();
    expect(speechCtor({})).toBeNull();
    expect(speechCtor({ SpeechRecognition: "yes" })).toBeNull();
    expect(speechCtor({ webkitSpeechRecognition: Webkit })).toBe(Webkit as never);
    expect(speechCtor({ SpeechRecognition: Std, webkitSpeechRecognition: Webkit })).toBe(Std as never);
  });

  test("only final words are added, with one space, never past the limit", () => {
    expect(finalWords({ resultIndex: 0, results: [heard("show my ", true), heard("dra", false)] })).toBe("show my");
    expect(finalWords({ resultIndex: 1, results: [heard("show my ", true), heard("drafts", true)] })).toBe("drafts");
    expect(finalWords({ resultIndex: 0, results: [heard("dra", false)] })).toBe("");
    expect(addDictation("", "hello", 100)).toBe("hello");
    expect(addDictation("Show", "my drafts", 100)).toBe("Show my drafts");
    expect(addDictation("Show ", " my drafts ", 100)).toBe("Show my drafts");
    expect(addDictation("abc", "  ", 100)).toBe("abc");
    expect(addDictation("abc", "defgh", 6)).toBe("abc de");
  });

  test("a problem says what to do; stopping it yourself says nothing", () => {
    expect(speechProblem("aborted")).toBeNull();
    expect(speechProblem("not-allowed")).toContain("microphone is blocked");
    expect(speechProblem("service-not-allowed")).toBe(speechProblem("not-allowed"));
    expect(speechProblem("no-speech")).toContain("try again");
    expect(speechProblem("anything-else")).toBe("Voice input stopped. Try again, or type instead.");
    for (const code of ["not-allowed", "no-speech", "audio-capture", "network", "other"]) expect(DASH_OR_EMOJI.test(speechProblem(code)!)).toBe(false);
  });
});

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let encrypt: (s: string) => string;
let workspaceContext: typeof import("../app/api/agent/workspace/context").workspaceContext;

const DAY = 86_400_000;
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function creator(onPlan = true) {
  const t = tag();
  const user = await db.user.create({ data: { name: `W${t}`, email: `r1566-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  if (onPlan) {
    const plan = await db.plan.create({ data: { slug: `r1566-${t}`, name: "Agent test", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 10, agentReplies: 5 } });
    await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  }
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${t}`, username: "mayatube", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, yt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
async function post(c: Creator, o: { status?: string; at?: Date | null; to?: ("instagram" | "youtube")[]; words?: string | null; batch?: string }) {
  const n = ++seq;
  const status = o.status ?? "scheduled";
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `clip-${n}.mp4`, storageKey: `r1566/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title: `Post ${n}`, scheduledAt: o.at ?? null, publishedAt: status === "published" ? o.at ?? null : null, ...(o.batch ? { batchId: `b-${c.t}-${o.batch}`, batchName: o.batch } : {}) } });
  const words = o.words === undefined ? `Caption of post ${n}.` : o.words;
  for (const platform of o.to ?? ["instagram", "youtube"]) {
    const account = platform === "instagram" ? c.ig : c.yt;
    await db.postTarget.create({ data: { postId: p.id, platform, socialAccountId: account.id, ...(platform === "instagram" ? { caption: words } : { title: `Title ${n}`, description: words }), platformStatus: status === "published" ? "published" : "pending" } });
  }
  return p;
}

describe("R1566 /api/agent/workspace answers from the registry and the database", () => {
  const NOW = new Date();
  let c: Creator;
  let other: Creator;

  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    ({ encrypt } = await import("../lib/crypto"));
    ({ workspaceContext } = await import("../app/api/agent/workspace/context"));
    c = await creator();
    other = await creator();
    await post(c, { at: new Date(NOW.getTime() + DAY), batch: "Diwali launch" });
    await post(c, { at: new Date(NOW.getTime() + 2 * DAY), to: ["instagram"], batch: "Diwali launch" });
    await post(c, { at: new Date(NOW.getTime() + 3 * DAY), to: ["youtube"], words: null, batch: "Spring sale" });
    // Scheduled for a time that has passed: not upcoming.
    await post(c, { at: new Date(NOW.getTime() - 2 * DAY) });
    await post(c, { status: "draft", to: ["instagram"], batch: "Old drafts" });
    await post(c, { status: "failed", at: new Date(NOW.getTime() - 3 * DAY) });
    await post(c, { status: "failed", at: new Date(NOW.getTime() - 40 * DAY) });
    await post(c, { status: "published", at: new Date(NOW.getTime() - 5 * DAY), batch: "Published only" });
    await post(other, { at: new Date(NOW.getTime() + DAY), batch: "Someone else" });
  }, 60_000);
  afterAll(async () => {
    await db.$disconnect();
  });

  test("the tool names are the registry's own", async () => {
    const reg = await import("../lib/agent/registry");
    const ctx = await workspaceContext(c.session, NOW);
    const real = [...new Set([...reg.listOpsTools(), ...reg.plannerTools()].map((t) => t.name as string))].sort();
    expect(ctx.tools).toEqual(real);
    expect(ctx.tools).toEqual(expect.arrayContaining(["bulk_add_hashtags", "bulk_retry_failed_publish", "list_scheduled_posts", "reply_to_comments"]));
  });

  test("the counts are this creator's posts: upcoming, drafts, failed in the last 30 days, upcoming with no caption", async () => {
    const ctx = await workspaceContext(c.session, NOW);
    expect(ctx.counts).toEqual({ scheduled: 3, drafts: 1, failed: 1, noCaption: 1 });
    expect((await workspaceContext(other.session, NOW)).counts).toEqual({ scheduled: 1, drafts: 0, failed: 0, noCaption: 0 });
  });

  test("the batches are the ones that still have scheduled posts or drafts, each once", async () => {
    const ctx = await workspaceContext(c.session, NOW);
    expect(ctx.batches.map((b) => b.name).sort()).toEqual(["Diwali launch", "Old drafts", "Spring sale"]);
    expect((await workspaceContext(other.session, NOW)).batches).toEqual([{ name: "Someone else" }]);
  });

  test("a team member only counts posts on the accounts they may use", async () => {
    const member = { ...c.session, role: "editor", scope: [c.ig.id], actor: { id: other.user.id, name: "Sam", email: "sam@test.dev" } } as unknown as Session;
    const ctx = await workspaceContext(member, NOW);
    expect(ctx.counts).toEqual({ scheduled: 1, drafts: 1, failed: 0, noCaption: 0 });
    expect(ctx.batches.map((b) => b.name).sort()).toEqual(["Diwali launch", "Old drafts"]);
  });

  test("without the agent on the plan it is empty, so nothing is suggested", async () => {
    const free = await creator(false);
    await post(free, { at: new Date(NOW.getTime() + DAY), batch: "Free batch" });
    const ctx = await workspaceContext(free.session, NOW);
    expect(ctx).toEqual({ tools: [], counts: NO_COUNTS, batches: [] });
    expect(suggestions(ctx, [FULL], { ok: false })).toEqual([]);
  });

  test("the real answer drives real suggestions and mentions, and reading it writes nothing", async () => {
    const before = await db.post.findMany({ where: { userId: c.user.id }, select: { id: true, status: true, updatedAt: true, scheduledAt: true }, orderBy: { id: "asc" } });
    const ctx = await workspaceContext(c.session, NOW);
    const offered = suggestions(ctx, [FULL], OK);
    expect(offered.map((s) => s.label)).toEqual(expect.arrayContaining(["Retry 1 failed post", "Review 3 scheduled posts"]));
    const mentions = mentionOptions({ accounts: [acct({ platform: "instagram" }), acct({ accountId: "a2", platform: "youtube" })], batches: ctx.batches, counts: ctx.counts });
    expect(mentions.map((m) => m.token)).toEqual(expect.arrayContaining(["@instagram", "@youtube", "@diwali-launch", "@spring-sale", "@old-drafts"]));
    // R1568: "Old drafts" is read as the batch's name, not as "only drafts".
    expect(read1(expandMentions("Show @old-drafts", mentions))).toEqual({ kind: "request", action: "list", e: { batch: "Old drafts" } });
    expect(mentions.find((m) => m.token === "@scheduled-posts")?.hint).toBe("3 posts");
    expect(await db.post.findMany({ where: { userId: c.user.id }, select: { id: true, status: true, updatedAt: true, scheduledAt: true }, orderBy: { id: "asc" } })).toEqual(before);
    expect(await db.agentRun.count({ where: { ownerId: c.user.id } })).toBe(0);
  });

  test("the route is a GET that needs a signed-in creator", async () => {
    const { NextRequest } = await import("next/server");
    const mod = await import("../app/api/agent/workspace/route");
    expect(Object.keys(mod).sort()).toEqual(["GET", "dynamic"]);
    const res = await mod.GET(new NextRequest("http://localhost/api/agent/workspace", { headers: { origin: "http://localhost", host: "localhost" } }), { params: {} } as never);
    expect(res.status).toBe(401);
  });
});

describe("R1566 the page, in the source", () => {
  const view = read("components/agent/AgentView.tsx");
  const composer = read("components/agent/Composer.tsx");
  const thread = read("components/agent/ChatThread.tsx");
  const card = read("components/agent/ExecCard.tsx");
  const core = read("components/agent/workspace-core.ts");
  const route = read("app/api/agent/workspace/route.ts");
  const context = read("app/api/agent/workspace/context.ts");
  const count = (s: string, needle: string) => s.split(needle).length - 1;

  test("the workspace uses the wide frame; the conversation keeps a readable width in the middle of it", () => {
    // R1572: the wide frame, at the height of the screen; messages and composer share one reading width.
    expect(count(view, 'className="page-frame frame-wide pb-6"')).toBe(2);
    expect(view).toContain('className="page-frame frame-wide flex h-[var(--agent-h,calc(100dvh-9rem))] min-h-[360px] flex-col overflow-hidden');
    expect(read("app/globals.css")).toContain(".page-frame.frame-wide {");
    expect(view).toContain('const READ_COL = "mx-auto w-full min-w-0 max-w-[50rem] px-3 sm:px-5";');
    expect(view).toContain('<div ref={content} className={cn(READ_COL, "flex min-h-full flex-col")}>');
  });

  test("the right panel follows the work, a tap on its button wins, and the choice is saved", () => {
    // R1572: the same rule plus a pin; the header's toggle and the panel's close are the hand that wins.
    expect(view).toContain("const busyNow = workActive({ run: live ?? home.activeRun, tasks: conv?.tasks, pending: home.approvals.pending });");
    expect(view).toContain("const sideShown = activityOpen(prefs, busyNow, hand);");
    expect(view).toContain("const t = toggleSide(sideShown);");
    expect(view).toContain('aria-label="Close activity" onClick={() => (toggleActivity(), ');
    expect(view).toContain("localStorage.setItem(PANELS_KEY");
    expect(view).toContain("const layout = layoutOf(wide, phone);");
    expect(view).toContain('role="group" aria-label="Working on now"');
  });

  test("what is offered comes from /api/agent/workspace, and a chip only fills the composer", () => {
    expect(view).toContain('agentApi<WorkspaceContext>("/api/agent/workspace")');
    expect(view).toContain("const offered = suggestions(ctx, home.accounts, access);");
    expect(view).toContain("welcomeActions(quickActions(home.accounts), ctx?.tools)");
    expect(view).toContain("mentionOptions({ accounts: home.accounts, batches: ctx?.batches, counts: ctx?.counts })");
    expect(view).toContain("suggested={inChat ? (messageSuggestions(conv?.messages) ?? offered) : []}");
    expect(view).toContain("onSuggest={fillWith}");
    expect(composer).toContain("onClick={() => onSuggest?.(c.prompt)}");
    expect(composer).toContain('<ul aria-label="Suggested actions"');
  });

  test("the composer: the active task with View and Stop, mentions as a listbox, a microphone only where it works", () => {
    expect(composer).toContain('role="group" aria-label="Active task"');
    expect(composer).toContain("aria-label={`Show the task in the chat. Now: ${active.label}`}");
    expect(composer).toContain("aria-label={`Stop the task. Now: ${RUN_LABEL[stopRun.status]}`}");
    expect(composer).toContain("aria-label={`Stop the change. Now: ${stopTask.statusLabel}`}");
    expect(composer).toContain('id="agent-mentions" role="listbox" aria-label="Mentions"');
    expect(composer).toContain('role="option" aria-selected={i === shown}');
    expect(composer).toContain('aria-controls={picking ? "agent-mentions" : undefined}');
    expect(composer).toContain("aria-activedescendant={picking ? `agent-mention-${shown}` : undefined}");
    expect(composer).toContain('aria-label="Mention posts, a platform or a batch"');
    expect(composer).toContain("setSpeech(() => speechCtor(window));");
    expect(composer).toContain("{Speech && (");
    expect(composer).toContain('aria-pressed={listening} aria-label={listening ? "Stop dictating" : "Dictate your message"}');
    // A mention is never required: what is sent is the typed words, with known mentions as plain words.
    expect(composer).toContain("const said = expandMentions(text.trim(), mentions).slice(0, MAX_TEXT);");
    expect(view).toContain("/api/agent/tasks/${encodeURIComponent(taskToStop.id)}/cancel");
    expect(view).toContain('window.matchMedia("(prefers-reduced-motion: reduce)").matches');
  });

  test("cards in the chat: no card for a plain answer, folded on a phone, an approval in a sheet", () => {
    // R1572: a card only for a real plan; a question with no steps is a message with quick answers.
    expect(thread).toContain("{current && showRunCard(current) ? (");
    expect(thread).toContain(") : rid && item && run?.id !== rid && showRunCard(item) ? (");
    expect(thread).toContain('<ExecCard shape={runShape(layout, current.status)} summary={runSummary(current)} title="Plan">');
    expect(thread).toContain('<ExecCard shape={shape} summary={taskSummary(task)} title={isRewrite(task.operation) ? "Review caption changes" : "Review this change"}>');
    expect(thread).toContain("const shape = task ? taskShape(layout, cardKind(task)) : null;");
    expect(view).toContain("layout={layout}");
    expect(card).toContain('if (shape === "full") return <>{children}</>;');
    expect(card).toContain('aria-expanded={sheet ? undefined : open} aria-controls={sheet ? undefined : id} aria-haspopup={sheet ? "dialog" : undefined}');
    // A folded card stays mounted (its progress keeps reading), hidden from everyone until it is opened.
    expect(card).toContain("<div id={id} hidden={!open}");
    expect(card).toContain("<Sheet open={sheet && open} onOpenChange={setOpen} title={title}>");
    expect(card).toContain("min-h-11");
    expect(read("components/agent/TaskCard.tsx")).toContain("You asked: </span>");
  });

  test("the route only reads", () => {
    expect(route).toContain("export const GET = route(");
    expect(route).not.toMatch(/export const (POST|PUT|PATCH|DELETE)\b/);
    expect(route).toContain('const NO_STORE = { "Cache-Control": "no-store" };');
    expect(route).toContain("{ limit: [60, 60_000] }");
    expect(route).toContain('export const dynamic = "force-dynamic";');
    expect(context).toContain('import "server-only";');
    expect(context).toContain('if (access.code === "not_on_plan") return { tools: [], counts: NO_COUNTS, batches: [] };');
    expect(context).not.toMatch(/\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|\$executeRaw|\$transaction/);
  });

  test("the rules have no React and no browser in them", () => {
    expect(core).not.toContain('"use client"');
    expect(core).not.toMatch(/from "react"|\bwindow\.|\bdocument\.|localStorage/);
  });

  test("motion only where the creator allows it; plain words, no dashes, no emoji", () => {
    const dir = "components/agent";
    for (const f of readdirSync(join(ROOT, dir)).filter((n) => /\.tsx?$/.test(n))) {
      const src = read(`${dir}/${f}`);
      const loose = src.match(/(?<!motion-safe:)\b(?:animate-in|fade-in-\d+|slide-in-from-[a-z]+-\d+)\b/g) ?? [];
      expect({ f, loose }).toEqual({ f, loose: [] });
    }
    const mine = ["components/agent/workspace-core.ts", "components/agent/ExecCard.tsx", "components/agent/AgentView.tsx", "components/agent/Composer.tsx", "components/agent/ChatThread.tsx", "components/agent/TaskCard.tsx", "app/api/agent/workspace/route.ts", "app/api/agent/workspace/context.ts", "tests/round-1566-agent-workspace.test.ts"];
    for (const f of mine) {
      const src = read(f);
      expect({ f, bad: DASH_OR_EMOJI.test(src) }).toEqual({ f, bad: false });
      expect({ f, bad: /active:scale-|(?<![\w/-])border-border(?![\w/-])|AI-powered/.test(f.startsWith("tests/") ? "" : src) }).toEqual({ f, bad: false });
    }
  });
});
