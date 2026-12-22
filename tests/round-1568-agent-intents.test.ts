/**
 * R1568 Outlly Agent 2.0, the rules that read a message (pure: no database, no model).
 *  - A batch's name is a name: its words are never read as a date, a count, a platform or a status.
 *  - What the creator asks the agent to remember, and "my CTA", "my hashtags", "my usual time".
 *  - The best post as a draft somewhere else.
 *  - Requests for the Editor, and what must never be taken for one.
 *  - The autonomy level: what may run without a yes.
 */
import { describe, expect, test } from "bun:test";
import { holdBatchNames, memoryTurn, parseTurn, timesIn, type Entities, type Turn } from "../lib/agent/intent-core";
import { EDITOR_ACTIONS, EDITOR_TOOL, editorIntent, heightIn, isEditorIntent, nameAnswer, parseEditorTurn, projectNameIn } from "../lib/agent/editor-intent-core";
import { AUTO_ACTIONS, AUTO_MAX_POSTS, DEFAULT_SETTINGS, EMPTY_PREFS, SettingsInput, clampAutoMax, mayAutoRun, mergePrefs, parseAutonomy, parsePrefs } from "../lib/agent/settings-core";
import { WRITE_ACTIONS, decide, missingOf, riskOf, scopeLabel, statusesFor, type TaskCtx } from "../lib/agent/task-core";

// Tuesday 22 December 2026, 10:00 UTC. Weeks start on Monday.
const o = { tz: "UTC", now: new Date("2026-12-22T10:00:00Z") };
const read = (s: string) => parseTurn(s, o);
const ents = (s: string): Partial<Entities> & { action?: string } => {
  const t = read(s);
  if (t.kind !== "request") throw new Error(`"${s}" was read as ${t.kind}, not a request`);
  return { ...t.entities, action: t.action };
};
const EMPTY: Entities = { action: null, statuses: null, platforms: null, accountNames: null, range: null, allDates: false, limit: null, batch: null, query: null, text: null, find: null, tags: null, title: null, toDay: null, toTime: null, missingCaption: false, fromOperationId: null, excludeOperationId: null } as unknown as Entities;
const ctx = (more: Partial<TaskCtx> = {}): TaskCtx => ({ open: null, lastOp: null, last: null, ...more }) as unknown as TaskCtx;

describe("R1568 batch names: a name is never a filter", () => {
  test('the default name "Batch · Dec 21 · 12 videos" is not a date and not a count', () => {
    const e = ents('Show posts in batch "Batch · Dec 21 · 12 videos"');
    expect(e.action).toBe("list");
    expect(e.batch).toBe("Batch · Dec 21 · 12 videos");
    expect(e.range).toBeUndefined();
    expect(e.limit).toBeUndefined();
    expect(e.statuses).toBeUndefined();
  });
  test('"Week 3" is not "3 posts", quoted or not', () => {
    for (const s of ['Show posts in batch "Week 3"', "Show the posts in batch Week 3", "Show batch Week 3 posts", "Show posts in the batch called “Week 3”", "Show posts in batch 'Week 3'"]) {
      const e = ents(s);
      expect(e.batch, s).toBe("Week 3");
      expect(e.limit, s).toBeUndefined();
      expect(e.range, s).toBeUndefined();
    }
  });
  test("a platform, a day, a time or a status inside a name stays in the name", () => {
    const yt = ents('Add #Outlly to the Instagram posts in batch "YouTube launch"');
    expect(yt).toMatchObject({ action: "add_hashtags", batch: "YouTube launch", platforms: ["instagram"], tags: ["#Outlly"] });
    const fri = ents('Move the posts in batch "Friday 5 PM drops" to Saturday at 8 PM');
    expect(fri).toMatchObject({ action: "reschedule", batch: "Friday 5 PM drops", toTime: { h: 20, min: 0 } });
    expect(fri.toDay!.name).toBe("Saturday");
    expect(fri.range).toBeUndefined();
    const drafts = ents("Show posts in batch 'Old drafts'");
    expect(drafts.batch).toBe("Old drafts");
    expect(drafts.statuses).toBeUndefined();
    const failed = ents('Show posts in campaign "Failed experiments 2027"');
    expect(failed.batch).toBe("Failed experiments 2027");
    expect(failed.statuses).toBeUndefined();
    expect(failed.range).toBeUndefined();
  });
  test("what the creator says around the name is still read", () => {
    const a = ents('Add "Link in bio" to the captions of all scheduled posts in batch "Week 3" this week');
    expect(a).toMatchObject({ action: "append_caption", batch: "Week 3", text: "Link in bio", statuses: ["scheduled"] });
    expect(a.range!.from).toBe("2026-12-21T00:00:00.000Z");
    expect(a.range!.to).toBe("2026-12-28T00:00:00.000Z");
    expect(a.limit).toBeUndefined();
    const b = ents('Show the first 3 posts in batch "Week 3"');
    expect(b).toMatchObject({ batch: "Week 3", limit: 3 });
    const c = ents("Show posts in batch Dec 21 uploads, this week");
    expect(c.batch).toBe("Dec 21 uploads");
    expect(c.range!.from).toBe("2026-12-21T00:00:00.000Z");
    const d = ents('Show scheduled posts in the batch called "Week 3" next week');
    expect(d).toMatchObject({ batch: "Week 3", statuses: ["scheduled"] });
    expect(d.range!.from).toBe("2026-12-28T00:00:00.000Z");
  });
  test("a quoted batch name is not the text to add, and a quoted text is not a batch", () => {
    const a = ents('Add "Link in bio" to the captions of batch "Batch · Dec 21 · 12 videos"');
    expect(a).toMatchObject({ action: "append_caption", text: "Link in bio", batch: "Batch · Dec 21 · 12 videos" });
    expect(a.range).toBeUndefined();
    const b = ents('Add "Week 3" to all scheduled captions this week');
    expect(b).toMatchObject({ action: "append_caption", text: "Week 3", statuses: ["scheduled"] });
    expect(b.batch).toBeUndefined();
    expect(b.limit).toBeUndefined();
  });
  test("other actions keep the name too, and the scope label shows it", () => {
    expect(ents('Unschedule the posts in batch "Batch · Dec 21 · 12 videos"')).toMatchObject({ action: "unschedule", batch: "Batch · Dec 21 · 12 videos", statuses: ["scheduled"] });
    const g = ents('Generate captions for the posts in batch "Batch · Dec 21 · 12 videos" with missing captions');
    expect(g).toMatchObject({ action: "generate_captions", batch: "Batch · Dec 21 · 12 videos", missingCaption: true });
    expect(g.range).toBeUndefined();
    expect(scopeLabel({ ...EMPTY, action: "list", batch: "Week 3" })).toContain('batch "Week 3"');
    // A batch is a scope: a change to it is not asked "which posts?".
    expect(missingOf({ ...EMPTY, action: "append_caption", text: "x", batch: "Week 3" })).toBeNull();
  });
  test("names are held aside one character each, and a message with no batch reads as before", () => {
    const h = holdBatchNames('batch "A 1" and campaign "B 2"');
    expect(h.names).toEqual(["A 1", "B 2"]);
    expect(h.text).not.toContain("A 1");
    expect(h.text).not.toContain("B 2");
    expect(holdBatchNames("Show my scheduled posts this week")).toEqual({ text: "Show my scheduled posts this week", names: [] });
    const plain = ents("Show my scheduled posts this week");
    expect(plain.batch).toBeUndefined();
    expect(plain.statuses).toEqual(["scheduled"]);
    expect(plain.range!.from).toBe("2026-12-21T00:00:00.000Z");
  });
});

describe("R1568 memory: only what the creator asks to be remembered", () => {
  test("remember, with the words in the message", () => {
    expect(memoryTurn("Remember this CTA: Try it free at outlly.com")).toEqual({ kind: "memory", op: "remember", pref: "cta", value: "Try it free at outlly.com" });
    expect(memoryTurn('remember my CTA "Link in bio"')).toMatchObject({ op: "remember", pref: "cta", value: "Link in bio" });
    expect(memoryTurn("Remember my hashtags: #outlly #creators")).toMatchObject({ op: "remember", pref: "hashtags", value: "#outlly #creators" });
    expect(memoryTurn("remember my posting times: 9 am and 6:30 pm")).toMatchObject({ op: "remember", pref: "times", value: "9 am and 6:30 pm" });
    expect(memoryTurn("Remember my accounts: @maya and @mayatube")).toMatchObject({ op: "remember", pref: "accounts" });
    expect(memoryTurn("Save Link in bio as my CTA")).toMatchObject({ op: "remember", pref: "cta", value: "Link in bio" });
  });
  test('"remember this CTA" with no words points at the change being talked about', () => {
    expect(memoryTurn("Remember this CTA")).toEqual({ kind: "memory", op: "remember", pref: "cta", value: null });
    expect(memoryTurn("remember that CTA for later")).toMatchObject({ op: "remember", pref: "cta", value: null });
    const withOpen = ctx({ lastOp: { id: "op1", entities: { ...EMPTY, action: "append_caption", text: "Try it free" } } } as unknown as Partial<TaskCtx>);
    expect(decide(memoryTurn("Remember this CTA")!, withOpen, "Remember this CTA")).toEqual({ do: "memory", op: "remember", pref: "cta", value: "Try it free" });
    // Nothing earlier to point at: nothing is made up.
    expect(decide(memoryTurn("Remember this CTA")!, ctx(), "Remember this CTA")).toEqual({ do: "memory", op: "remember", pref: "cta", value: null });
  });
  test("forget and show", () => {
    expect(memoryTurn("Forget my CTA")).toEqual({ kind: "memory", op: "forget", pref: "cta", value: null });
    expect(memoryTurn("forget my hashtags.")).toMatchObject({ op: "forget", pref: "hashtags" });
    expect(memoryTurn("Forget everything you remember")).toMatchObject({ op: "forget", pref: null });
    expect(memoryTurn("What do you remember?")).toMatchObject({ op: "show", pref: null });
    expect(memoryTurn("what's my cta")).toMatchObject({ op: "show", pref: "cta" });
    expect(memoryTurn("Show my preferences")).toMatchObject({ op: "show", pref: null });
  });
  test("ordinary requests are not memory, and memory is read before undo", () => {
    for (const s of ['Add "Link in bio" to all scheduled captions this week', "Forget it", "Show my scheduled posts", "Remember to post tomorrow", "Undo the caption changes"]) expect(memoryTurn(s), s).toBeNull();
    expect(read("Remember this CTA: undo the doubt")).toMatchObject({ kind: "memory", op: "remember", pref: "cta", value: "undo the doubt" });
    expect(read("forget it")).toMatchObject({ kind: "control", control: "cancel" });
  });
  test('"add my CTA", "add my hashtags", "my usual time" are filled from the saved preferences, never guessed', () => {
    const prefs = { cta: "Try it free at outlly.com", hashtags: ["#outlly", "#creators"], times: ["18:30", "09:00"].sort(), accounts: [] };
    const cta = read("Add my CTA to all scheduled captions this week") as Extract<Turn, { kind: "request" }>;
    expect(cta).toMatchObject({ kind: "request", action: "append_caption", refs: { myCta: true } });
    expect(cta.entities.text ?? null).toBeNull();
    const started = decide(cta, ctx({ prefs } as Partial<TaskCtx>), "x");
    expect(started).toMatchObject({ do: "start", entities: { action: "append_caption", text: "Try it free at outlly.com", statuses: ["scheduled"] } });
    expect((started as { lead?: string }).lead).toBeUndefined();
    // Nothing saved: the agent says so and asks for the text, as it would for any missing text.
    const none = decide(cta, ctx({ prefs: EMPTY_PREFS } as Partial<TaskCtx>), "x") as { do: string; entities: Entities; lead?: string };
    expect(none.lead).toBe("You haven't asked me to remember a CTA yet.");
    expect(none.entities.text ?? null).toBeNull();
    expect(missingOf(none.entities)?.key).toBe("text");

    const tags = read("Add my usual hashtags to tomorrow's Instagram posts") as Extract<Turn, { kind: "request" }>;
    expect(tags).toMatchObject({ action: "add_hashtags", refs: { myTags: true } });
    expect(decide(tags, ctx({ prefs } as Partial<TaskCtx>), "x")).toMatchObject({ do: "start", entities: { tags: ["#outlly", "#creators"], platforms: ["instagram"] } });
    expect((decide(tags, ctx(), "x") as { lead?: string }).lead).toBe("You haven't asked me to remember any hashtags yet.");

    const time = read("Move tomorrow's posts to my usual time") as Extract<Turn, { kind: "request" }>;
    expect(time).toMatchObject({ action: "reschedule", refs: { myTime: true } });
    expect(decide(time, ctx({ prefs } as Partial<TaskCtx>), "x")).toMatchObject({ do: "start", entities: { toTime: { h: 9, min: 0 } } });
    expect((decide(time, ctx(), "x") as { lead?: string }).lead).toBe("You haven't asked me to remember a posting time yet.");
    // A time that was typed wins over the saved one.
    const typed = read("Move tomorrow's posts to 8 PM") as Extract<Turn, { kind: "request" }>;
    expect(typed.refs.myTime).toBeUndefined();
  });
  test("times: read as HH:MM, a bare number is left out and named", () => {
    expect(timesIn("9 am and 6:30 pm")).toEqual({ times: ["09:00", "18:30"], unclear: [] });
    expect(timesIn("8, 9 pm")).toEqual({ times: ["21:00"], unclear: ["8"] });
  });
  test("stored preferences: a bad value is empty, a patch changes only the keys it sends", () => {
    expect(parsePrefs(null)).toEqual(EMPTY_PREFS);
    expect(parsePrefs("not json")).toEqual(EMPTY_PREFS);
    expect(parsePrefs('{"cta":" Link in bio ","hashtags":["#a","#a","#b"],"times":["18:30","09:00","25:00"],"accounts":["x"],"extra":1}')).toEqual({ cta: "Link in bio", hashtags: ["#a", "#b"], times: [], accounts: ["x"] });
    const cur = { cta: "A", hashtags: ["#a"], times: ["09:00"], accounts: ["x"] };
    expect(mergePrefs(cur, undefined)).toBe(cur);
    expect(mergePrefs(cur, { cta: null })).toEqual({ ...cur, cta: null });
    expect(mergePrefs(cur, { hashtags: ["#b", "#b", " #c "] })).toEqual({ ...cur, hashtags: ["#b", "#c"] });
    expect(mergePrefs(cur, { times: ["18:30", "09:00"] }).times).toEqual(["09:00", "18:30"]);
    expect(SettingsInput.partial().safeParse({ preferences: { cta: "x".repeat(501) } }).success).toBe(false);
    expect(SettingsInput.partial().safeParse({ preferences: { times: ["9am"] } }).success).toBe(false);
    expect(SettingsInput.partial().safeParse({ preferences: { times: ["09:00"] }, autonomy: "auto_reversible", autoMaxPosts: 5 }).success).toBe(true);
  });
});

describe("R1568 the best post as a draft somewhere else", () => {
  test("read by the rules, with where it should go", () => {
    expect(ents("Find my best-performing video and prepare a draft for another platform.")).toMatchObject({ action: "repurpose_best", statuses: ["published"], format: "video" });
    expect(ents("Find my best-performing video and prepare a draft for another platform.").platforms).toBeUndefined();
    expect(ents("Repurpose my best Instagram reel for YouTube")).toMatchObject({ action: "repurpose_best", platforms: ["youtube"], format: "video" });
    expect(ents("Take my top post from last month and draft it for LinkedIn")).toMatchObject({ action: "repurpose_best", platforms: ["linkedin"] });
    expect(ents("Take my top post from last month and draft it for LinkedIn").range!.from).toBe("2026-11-01T00:00:00.000Z");
    expect(ents("Take my top post from last month and draft it for LinkedIn").format).toBeUndefined();
  });
  test("a post ABOUT something is new content, and so is anything with no best in it", () => {
    for (const s of ["Write a post about my best video tips", "Draft a post for LinkedIn about our launch", "Create a post from my latest video"]) expect(read(s).kind, s).toBe("none");
  });
  test("it is a change like any other: previewed, reversible, only published posts are looked at, and it never asks which dates", () => {
    expect(WRITE_ACTIONS).toContain("repurpose_best");
    expect(WRITE_ACTIONS).toContain("generate_captions");
    expect(riskOf("repurpose_best", 1)).toBe("reversible");
    expect(riskOf("generate_captions", 12)).toBe("reversible");
    expect(statusesFor({ ...EMPTY, action: "repurpose_best" })).toEqual(["published"]);
    expect(missingOf({ ...EMPTY, action: "repurpose_best", statuses: ["published"] })).toBeNull();
    expect(missingOf({ ...EMPTY, action: "generate_captions", missingCaption: true })).toBeNull();
    // Where the draft goes is not which posts are looked at.
    expect(scopeLabel({ ...EMPTY, action: "repurpose_best", statuses: ["published"], platforms: ["youtube"], format: "video" } as Entities)).toBe("Published videos");
  });
});

describe("R1568 Editor requests", () => {
  const ask = (action: string, more: Record<string, unknown> = {}) => ({ action, project: null, file: null, p: null, ...more });
  test("the four sentences from the brief", () => {
    expect(parseEditorTurn("make a project from my latest video")).toEqual(ask("new_project"));
    expect(parseEditorTurn("add captions to project Launch teaser")).toEqual(ask("captions", { project: "Launch teaser" }));
    expect(parseEditorTurn("export project Launch teaser in 1080p")).toEqual(ask("export", { project: "Launch teaser", p: 1080 }));
    expect(parseEditorTurn("post the export")).toEqual(ask("post"));
  });
  test("other ways to say them", () => {
    expect(parseEditorTurn("Make a project from my latest video.")).toEqual(ask("new_project"));
    expect(parseEditorTurn("create a project from spring-sale.mp4")).toEqual(ask("new_project", { file: "spring-sale.mp4" }));
    expect(parseEditorTurn("start a new project with my video called Beach day")).toEqual(ask("new_project", { file: "Beach day" }));
    expect(parseEditorTurn("edit my latest video in the editor")).toEqual(ask("new_project"));
    expect(parseEditorTurn('add captions to project "Launch teaser"')).toEqual(ask("captions", { project: "Launch teaser" }));
    expect(parseEditorTurn("add captions to the project")).toEqual(ask("captions"));
    expect(parseEditorTurn("caption this project")).toEqual(ask("captions"));
    expect(parseEditorTurn("export the Launch teaser project in 4K")).toEqual(ask("export", { project: "Launch teaser", p: 2160 }));
    expect(parseEditorTurn("Export project Launch teaser")).toEqual(ask("export", { project: "Launch teaser" }));
    expect(parseEditorTurn("remove the silences from project Launch teaser")).toEqual(ask("cuts", { project: "Launch teaser" }));
    expect(parseEditorTurn("reframe project Launch teaser")).toEqual(ask("reframe", { project: "Launch teaser" }));
    expect(parseEditorTurn("how is the export going")).toEqual(ask("status"));
    expect(parseEditorTurn("is the export done?")).toEqual(ask("status"));
    expect(parseEditorTurn("Post the export to Instagram")).toEqual(ask("post"));
    expect(parseEditorTurn("make a draft post from the export")).toEqual(ask("post"));
    expect(parseEditorTurn("save the export as a draft")).toEqual(ask("post"));
  });
  test("work on posts, new content and anything else is never taken for the Editor", () => {
    for (const s of [
      "Post my latest video to Instagram tomorrow at 9 AM",
      "Add captions to all scheduled posts with missing captions",
      "add captions to my project launch posts",
      'Generate captions for the posts in batch "Project X" with missing captions',
      "Write a post about my new project",
      "Schedule a post about the project launch",
      "Create a post from my latest video",
      "export my analytics",
      "export it in 720p",
      "Add #Outlly to tomorrow's Instagram posts",
      "Show me my projects",
      "undo the project changes",
      "yes",
      "",
    ]) expect(parseEditorTurn(s), s).toBeNull();
    expect(parseEditorTurn(`export project ${"x".repeat(700)}`)).toBeNull();
  });
  test("names, heights and intents", () => {
    expect(projectNameIn("export the Launch teaser project in 4K")).toBe("Launch teaser");
    expect(projectNameIn("add captions to the project")).toBeNull();
    // Words before an earlier "the" are not the project's name.
    expect(projectNameIn("cut the quiet parts out of the project")).toBeNull();
    expect(parseEditorTurn("Cut the quiet parts out of the project")).toEqual(ask("cuts"));
    expect(parseEditorTurn("remove the silences from the Launch teaser project")).toEqual(ask("cuts", { project: "Launch teaser" }));
    expect(parseEditorTurn("keep the speaker in frame in my Launch teaser project")).toEqual(ask("reframe", { project: "Launch teaser" }));
    expect(nameAnswer("Launch teaser")).toBe("Launch teaser");
    expect(nameAnswer("the Launch teaser project")).toBe("Launch teaser");
    expect(nameAnswer("project Beach day.")).toBe("Beach day");
    expect(nameAnswer("The Big One")).toBe("The Big One");
    expect(nameAnswer('"Week 3"')).toBe("Week 3");
    expect(nameAnswer("it")).toBeNull();
    expect([heightIn("in 1080p"), heightIn("full hd"), heightIn("4k"), heightIn("720p"), heightIn("as an mp4")]).toEqual([1080, 1080, 2160, 720, null]);
    for (const a of EDITOR_ACTIONS) {
      expect(isEditorIntent(editorIntent(a))).toBe(true);
      expect(EDITOR_TOOL[a]).toMatch(/^[a-z_]+$/);
    }
    expect(isEditorIntent("append_caption")).toBe(false);
    expect(isEditorIntent(null)).toBe(false);
  });
});

describe("R1568 autonomy: what may run without a yes", () => {
  const on = { autonomy: "auto_reversible" as const, autoMaxPosts: 10 };
  test("the default asks before every change, and a value that can't be read is the default", () => {
    expect(DEFAULT_SETTINGS.autonomy).toBe("ask");
    expect(DEFAULT_SETTINGS.autoMaxPosts).toBe(10);
    expect(DEFAULT_SETTINGS.preferences).toEqual(EMPTY_PREFS);
    for (const raw of [null, undefined, "", "auto", "AUTO_REVERSIBLE", "always"]) expect(parseAutonomy(raw), String(raw)).toBe("ask");
    expect(parseAutonomy("auto_reversible")).toBe("auto_reversible");
    expect([clampAutoMax(0), clampAutoMax(7.4), clampAutoMax(500), clampAutoMax(null), clampAutoMax(Number.NaN)]).toEqual([AUTO_MAX_POSTS.min, 7, AUTO_MAX_POSTS.max, AUTO_MAX_POSTS.default, AUTO_MAX_POSTS.default]);
    expect(mayAutoRun({ autonomy: "ask", autoMaxPosts: 50 }, { action: "append_caption", risk: "reversible", posts: 1 })).toBe(false);
  });
  test("with the level on: words on a post and its time, up to the number of posts the creator set", () => {
    for (const a of AUTO_ACTIONS) expect(mayAutoRun(on, { action: a, risk: "reversible", posts: 10 }), a).toBe(true);
    expect(mayAutoRun(on, { action: "append_caption", risk: "reversible", posts: 11 })).toBe(false);
    expect(mayAutoRun(on, { action: "append_caption", risk: "reversible", posts: 0 })).toBe(false);
    expect(mayAutoRun({ ...on, autoMaxPosts: 9999 }, { action: "reschedule", risk: "reversible", posts: 51 })).toBe(false);
  });
  test("a retry, taking posts off the schedule, AI captions, a new draft and anything high risk always ask", () => {
    for (const a of ["retry_failed", "unschedule", "generate_captions", "repurpose_best", "list", null]) expect(mayAutoRun(on, { action: a, risk: "reversible", posts: 1 }), String(a)).toBe(false);
    expect(mayAutoRun(on, { action: "append_caption", risk: "high", posts: 1 })).toBe(false);
    expect(riskOf("retry_failed", 1)).toBe("high");
    expect(riskOf("unschedule", 11)).toBe("high");
    expect(riskOf("list")).toBe("read");
  });
});

describe("R1568 the settings sheet sends the autonomy level", () => {
  test("only the fields that changed, so saving the level never resets another setting", async () => {
    const { settingsPatch } = await import("../components/agent/agent-core");
    const { DEFAULT_SETTINGS } = await import("../lib/agent/settings-core");
    const a = { ...DEFAULT_SETTINGS, updatedAt: null } as unknown as Parameters<typeof settingsPatch>[0];
    expect(settingsPatch(a, a)).toEqual({});
    expect(settingsPatch(a, { ...a, autonomy: "auto_reversible" })).toEqual({ autonomy: "auto_reversible" });
    expect(settingsPatch(a, { ...a, autonomy: "auto_reversible", autoMaxPosts: 5 })).toEqual({ autonomy: "auto_reversible", autoMaxPosts: 5 });
    // What the agent remembers is changed in the chat, never by the sheet.
    expect(settingsPatch(a, { ...a, preferences: { cta: "x", hashtags: [], times: [], accounts: [] } })).toEqual({});
  });
});
