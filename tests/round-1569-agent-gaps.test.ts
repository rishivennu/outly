/**
 * R1569 Outlly Agent 2.0, the gaps: lookups in the chat (the insight tools), the card that asks for a yes when a
 * change has no stored operation, what the agent remembers in the settings sheet, batch mentions sent in quotes,
 * and "which clip?" when a project has more than one clip that could be cut or reframed.
 * The first half is pure. The second half runs the task layer against the test database; no model is called
 * (the planner and the model are swapped for recorders, and both must stay empty).
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  INSIGHT_ACTIONS,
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
  numbersLine,
  parseInsightTurn,
  pauseQuestion,
  pausedText,
  postNumbersText,
  rulesText,
  scopeWords,
  topPostsText,
  type InsightAsk,
} from "../lib/agent/insight-core";
import { parseTurn } from "../lib/agent/intent-core";
import { SEAT_ENDED, UNKNOWN_PERMISSION, needsRole, permissionNeed, permissionRefusal } from "../lib/agent/tools/permission-core";
import { clipAnswer, clipExact, clipOptions, parseEditorTurn } from "../lib/agent/editor-intent-core";
import { cardKind, noteParts, numbersLabel } from "../components/agent/task-card-core";
import { activeWork, batchSent, batchWords, expandMentions, mentionOptions, taskShape, taskSummary, workActive } from "../components/agent/workspace-core";
import { MEMORY_EMPTY, clockLabel, forgetPatch, memoryRows } from "../components/agent/agent-core";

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

const O = { tz: "UTC", now: new Date("2026-01-15T12:00:00.000Z") };
const ask = (s: string) => parseInsightTurn(s, O);
const base: InsightAsk = { action: "top_posts", range: null, platforms: null, limit: null, format: null, name: null, latest: false, kind: null, status: null };
const src = (p: string) => readFileSync(p, "utf8");

/* ================================================================== 1. lookups: the words */

describe("R1569 lookups: what a message asks for", () => {
  test("each insight tool has words that reach it", () => {
    expect(ask("Show my top posts this month")).toMatchObject({ action: "top_posts", limit: null, format: null, platforms: null });
    expect(ask("Show my top posts this month")!.range!.label).toStartWith("This month");
    expect(ask("What are my top 3 videos on Instagram last week?")).toMatchObject({ action: "top_posts", limit: 3, format: "video", platforms: ["instagram"] });
    expect(ask("Which post did best?")).toMatchObject({ action: "top_posts", limit: 1 });
    expect(ask("Show my best post on Instagram")).toMatchObject({ action: "top_posts", limit: 1, platforms: ["instagram"] });

    expect(ask("How did my last post do?")).toMatchObject({ action: "post_numbers", latest: true, name: null });
    expect(ask("how many comments did my last post get")).toMatchObject({ action: "post_numbers", latest: true });
    expect(ask('How many views did "Launch day" get?')).toMatchObject({ action: "post_numbers", latest: false, name: "Launch day" });
    // A name can hold a word the "which did best" question uses: inside quotes it is only a name.
    expect(ask('How many views did "Best" get?')).toMatchObject({ action: "post_numbers", name: "Best" });
    expect(ask('How did "Top 5 tips" do?')).toMatchObject({ action: "post_numbers", name: "Top 5 tips" });
    expect(ask("Which post got the most views?")).toMatchObject({ action: "top_posts", limit: 1 });
    expect(ask('Why did "Top 5 tips" do so well?')).toBeNull();
    expect(ask("Show the numbers for my post about the beach trip")).toMatchObject({ action: "post_numbers", name: "the beach trip" });

    expect(ask("When should I post on Instagram?")).toMatchObject({ action: "best_times", platforms: ["instagram"] });
    expect(ask("What's the best time to post?")).toMatchObject({ action: "best_times", platforms: null });
    expect(ask("best time to post on youtube")).toMatchObject({ action: "best_times", platforms: ["youtube"] });

    expect(ask("Show my media library")).toMatchObject({ action: "media", name: null, kind: null });
    expect(ask("Find beach in my media library")).toMatchObject({ action: "media", name: "beach" });
    expect(ask("Show the videos in my library")).toMatchObject({ action: "media", name: null, kind: "video" });

    expect(ask("Any new comments?")).toMatchObject({ action: "comments", status: "new" });
    expect(ask("Show comments waiting for my approval on Instagram")).toMatchObject({ action: "comments", status: "awaiting_approval", platforms: ["instagram"] });
    expect(ask("Show my auto-replies")).toMatchObject({ action: "auto_replies" });

    expect(ask("How is my Clipper job going?")).toMatchObject({ action: "clipper_status" });
    expect(ask("clipper status")).toMatchObject({ action: "clipper_status" });
    expect(ask("Show my clips")).toMatchObject({ action: "clips" });
  });

  test("switching an auto-reply off is read with the name the creator gave, or none", () => {
    expect(ask('Pause the auto-reply "Price replies"')).toMatchObject({ action: "pause_auto_reply", name: "Price replies" });
    expect(ask("Turn off the Price replies auto-reply")).toMatchObject({ action: "pause_auto_reply", name: "Price replies" });
    expect(ask("please stop the auto reply called Welcome DM")).toMatchObject({ action: "pause_auto_reply", name: "Welcome DM" });
    expect(ask("Pause my auto-reply")).toMatchObject({ action: "pause_auto_reply", name: null });
    // Posts are not auto-replies.
    expect(ask("pause my scheduled posts")).toBeNull();
  });

  test("advice, edits, work on posts and the Editor are left to the layers that already read them", () => {
    for (const s of [
      "Which of my posts did best, and why?",
      "Draft my best performing video for Instagram",
      "Show my analytics",
      "What are my posting times",
      "Show my videos",
      "Reply to comments",
      "Is this clip ready to post?",
      "how is the export going",
      "Show my drafts",
      "Show scheduled posts this week",
      "yes",
      "Add #sale to all scheduled posts this week",
      "Show the comments on my last post",
      "Show my top posts and add #sale to them",
      "Create a post about our new pricing",
      "",
      "x".repeat(401),
    ]) {
      expect(ask(s), s).toBeNull();
    }
    // The Editor's own words stay the Editor's.
    expect(parseEditorTurn("how is the export going")).toMatchObject({ action: "status" });
  });

  test("every lookup ends in one registered tool, and its task intent is told apart from the rest", () => {
    expect(Object.keys(INSIGHT_TOOL).sort()).toEqual([...INSIGHT_ACTIONS].sort());
    expect(INSIGHT_TOOL.pause_auto_reply).toBe("pause_auto_reply_rule");
    expect(insightIntent("top_posts")).toBe("insight_top_posts");
    expect(isInsightIntent("insight_media")).toBe(true);
    for (const v of ["editor_export", "append_caption", "", null, undefined]) expect(isInsightIntent(v)).toBe(false);
  });

  test("an answer to 'which one?' is the name without the words around it", () => {
    expect(insightAnswer("Beach evening")).toBe("Beach evening");
    expect(insightAnswer('the one called "Price replies"')).toBe("Price replies");
    expect(insightAnswer("the Welcome DM rule")).toBe("Welcome DM");
    expect(insightAnswer("that one")).toBeNull();
    expect(insightAnswer("  ")).toBeNull();
  });
});

/* ================================================================== 1b. lookups: the answers */

describe("R1569 lookups: what an answer says", () => {
  const n = (views = 0, likes = 0, comments = 0, shares = 0, saves = 0) => ({ views, likes, comments, shares, saves });

  test("numbers: only what is not zero", () => {
    expect(numbersLine(n(1200, 80, 1))).toBe("1,200 views, 80 likes, 1 comment");
    expect(numbersLine(n())).toBe("no numbers yet");
    expect(scopeWords({ range: { from: "", to: "", label: "This month (Thu 1 Jan to Sat 31 Jan 2026)" }, platforms: ["instagram", "youtube"] })).toBe("this month, on Instagram and YouTube");
    expect(scopeWords({ range: null, platforms: null })).toBe("");
  });

  test("top posts: counts and numbers, the posts themselves go on the card", () => {
    const out = { posts: [{ numbers: n(12_340, 15) }, { numbers: n(900, 50) }], rankedBy: "views" as const, looked: 3, measured: 2, truncated: false, notAllowed: 0, unknownAccounts: [] };
    expect(topPostsText(base, out)).toBe("Your top 2 posts, by views, are on the card below. The best one has 12,340 views, 15 likes. That is out of 3 published posts, 2 with numbers so far.");
    expect(topPostsText({ ...base, limit: 1, format: "video", platforms: ["instagram"] }, { ...out, posts: out.posts.slice(0, 1), notAllowed: 1 })).toBe(
      "Your best video (on Instagram), by views, is on the card below: 12,340 views, 15 likes. That is out of 3 published videos, 2 with numbers so far. 1 more post is on accounts the agent isn't allowed to use, so it is left out.",
    );
    expect(topPostsText(base, { ...out, posts: [], looked: 0, measured: 0 })).toBe("I found no published posts, so there is nothing to rank yet.");
    expect(topPostsText(base, { ...out, posts: [], rankedBy: null, looked: 2, measured: 0 })).toBe("I found 2 published posts, but Outlly holds no numbers for any of them yet. Numbers arrive a while after a post goes out.");
  });

  test("one post's numbers, per destination", () => {
    const post = { title: "Launch day" };
    expect(postNumbersText({ post: null, targets: [], total: n() })).toBe("That post isn't there any more, or it is on an account the agent isn't allowed to use.");
    expect(postNumbersText({ post, targets: [{ platform: "instagram", account: "@maya", status: "pending", numbers: null }], total: n() })).toBe("That post (on the card below) hasn't gone out anywhere yet, so there are no numbers for it.");
    expect(postNumbersText({ post, targets: [{ platform: "instagram", account: "@maya", status: "published", numbers: n(500, 20) }], total: n(500, 20) })).toBe("The numbers Outlly holds for that post (on the card below). Instagram (@maya): 500 views, 20 likes.");
    const two = postNumbersText({
      post,
      targets: [
        { platform: "instagram", account: "@maya", status: "published", numbers: n(500, 20) },
        { platform: "youtube", account: null, status: "published", numbers: n(700) },
        { platform: "tiktok", account: null, status: "pending", numbers: null },
      ],
      total: n(1200, 20),
    });
    expect(two).toBe("The numbers Outlly holds for that post (on the card below): 1,200 views, 20 likes in total. Instagram (@maya): 500 views, 20 likes. YouTube: 700 views. 1 other destination has not gone out, or is practice.");
    // The title can be the start of a caption: it is never in the words.
    expect(two).not.toContain("Launch day");
  });

  test("best times come from the creator's own posts or are not given", () => {
    const none = { platform: "instagram", source: "none" as const, peakHours: [] as number[], reason: "You need 5 published posts first; you have 1.", samples: 1, needed: 5 };
    expect(bestTimesText({ ...base, action: "best_times" }, { timezone: "UTC", platforms: [none] })).toBe(
      "I have no best times to suggest yet. They come from your own published posts, never from an industry guess.\nInstagram: no suggestion yet. You need 5 published posts first; you have 1.",
    );
    expect(bestTimesText({ ...base, action: "best_times" }, { timezone: "Asia/Kolkata", platforms: [{ ...none, source: "yours", peakHours: [9, 18, 0, 13], reason: "From your last 12 posts." }] })).toBe(
      "Best times to post, from your own published posts (times in Asia/Kolkata).\nInstagram: around 9 AM, 6 PM and 12 AM. From your last 12 posts.",
    );
    expect(bestTimesText({ ...base, action: "best_times", platforms: ["tiktok"] }, { timezone: "UTC", platforms: [] })).toBe("You have no connected TikTok account the agent may use, so I have no best time for it.");
  });

  test("the library, by the names the creator gave the files", () => {
    const files = [
      { name: "launch-teaser.mp4", kind: "video", duration: 75, usedIn: 2 },
      { name: "cover.jpg", kind: "image", duration: null, usedIn: 0 },
    ];
    expect(mediaText({ ...base, action: "media" }, { files, next: null })).toBe("You have 2 files in your Media Library.\nlaunch-teaser.mp4 (video, 1 min 15 s, used in 2 posts)\ncover.jpg (image, not used yet)");
    expect(mediaText({ ...base, action: "media", name: "beach" }, { files: [], next: null })).toBe('I found no file with "beach" in its name in your Media Library. Check the name there, or ask for all of them: show my Media Library.');
    expect(mediaText({ ...base, action: "media", kind: "image" }, { files: [], next: null })).toBe("There are no images in your Media Library yet. Upload a file in Create or Content, then ask again.");
    const many = mediaText({ ...base, action: "media" }, { files: Array.from({ length: 10 }, (_, i) => ({ name: `f${i}.mp4`, kind: "video", duration: null, usedIn: 0 })), next: "cursor" });
    expect(many).toStartWith("The newest 10 files in your Media Library (there are more). Here are the newest 8.\nf0.mp4");
    expect(many).toEndWith("\nOpen the Media Library in Content to see every file.");
    expect(many).not.toContain("f8.mp4");
  });

  test("the inbox is counted, never quoted", () => {
    const item = (status: string, kind: "comment" | "dm" = "comment", platform = "instagram") => ({ platform, kind, category: "question", status, practice: false, text: "How much is it?", author: "fan_one" });
    const all = commentsText({ ...base, action: "comments" }, { items: [item("new"), item("replied"), item("new", "dm", "facebook")], next: null });
    expect(all).toBe("The agent's inbox has 2 comments and 1 message. 2 on Instagram, 1 on Facebook. 2 new, 1 answered. Open the Inbox tab on this page to read and answer them.");
    expect(all).not.toContain("How much");
    expect(all).not.toContain("fan_one");
    expect(commentsText({ ...base, action: "comments", status: "new" }, { items: [item("new")], next: null })).toBe("The agent's inbox has 1 new comment. All on Instagram. Open the Inbox tab on this page to read and answer them.");
    expect(commentsText({ ...base, action: "comments", status: "awaiting_approval" }, { items: [item("awaiting_approval"), item("awaiting_approval")], next: "more" })).toBe(
      "The newest 2 comments waiting for your approval in the agent's inbox (there are more). All on Instagram. Open the Inbox tab on this page to read and answer them.",
    );
    expect(commentsText({ ...base, action: "comments", status: "new", platforms: ["youtube"] }, { items: [item("new")], next: null })).toBe(
      "There is nothing new in the agent's inbox on YouTube right now. It holds the comments and messages Outlly has already read in; it does not fetch new ones when you ask.",
    );
  });

  test("auto-replies, the Clipper's jobs and clips", () => {
    const rule = (name: string, active: boolean, matched = 0, sent = 0, failed = 0) => ({ id: name, name, active, matched, sent, failed });
    expect(rulesText([])).toBe("You have no comment auto-replies yet. You can set one up in Auto-replies.");
    expect(rulesText([rule("Price replies", true, 12, 11, 1), rule("Old giveaway", false, 1, 1)])).toBe(
      'You have 2 comment auto-replies, 1 switched on.\nPrice replies: on, matched 12 comments, sent 11 replies, 1 failed\nOld giveaway: off, matched 1 comment, sent 1 reply\nTo switch one off, say: pause the auto-reply "its name".',
    );
    expect(rulesText([rule("Old giveaway", false)])).not.toContain("To switch one off");
    expect(pauseQuestion("Price replies")).toBe('Switch the comment auto-reply "Price replies" off? It stops answering new comments. Replies already sent stay, nothing is deleted, and you can switch it back on in Auto-replies. Nothing changes until you say yes.');
    expect(pausedText("Price replies")).toStartWith('Done: the comment auto-reply "Price replies" is off');
    expect(alreadyOffText("Price replies")).toBe('The comment auto-reply "Price replies" is already off, so nothing was changed.');

    const counts = { clips: 0, rendered: 0, rendering: 0, failed: 0 };
    expect(jobsText([])).toBe("The Clipper has no jobs yet. Start one in Clipper with a long video, then ask me how it is going.");
    expect(
      jobsText([
        { status: "running", phase: "Finding the best moments", progress: 0.5, error: null, source: "podcast.mp4", clips: counts },
        { status: "ready", phase: "", progress: 1, error: null, source: null, clips: { clips: 6, rendered: 4, rendering: 1, failed: 1 } },
        { status: "failed", phase: "", progress: 0, error: "The video has no sound.", source: "talk.mp4", clips: counts },
      ]),
    ).toBe("Your 3 newest Clipper jobs, 1 still working.\npodcast.mp4: running, 50% done (finding the best moments)\nA video: ready, 6 clips, 4 rendered, 1 rendering, 1 failed\ntalk.mp4: failed (The video has no sound)\nOpen Clipper to see the clips.");
    expect(clipsText({ jobId: null, clips: [] })).toBe("The Clipper hasn't made any clips yet. Start a job in Clipper with a long video, then ask again.");
    expect(clipsText({ jobId: "j", clips: [{ title: "The big reveal", start: 10, end: 55, aspect: "9:16", renderStatus: "done", kept: true }, { title: "", start: 0, end: 70, aspect: "1:1", renderStatus: "queued", kept: false }] })).toBe(
      "The Clipper made 2 clips from your newest video with clips.\nThe big reveal (45 s, 9:16, rendered, kept)\nUntitled clip (1 min 10 s, 1:1, waiting to render)\nOpen Clipper to watch, edit or post them.",
    );
  });
});

/* ================================================================== 2. the card */

describe("R1569 the card for a change with no stored operation", () => {
  const t = (status: string, more: Record<string, unknown> = {}) => ({ id: "t1", status, statusLabel: "Label", operation: null, list: null, replies: [] as string[], error: null, question: null, scope: null, note: null, outcome: null, ...more }) as any;
  const op = (status: string, done = 0) => ({ id: "op1", status, what: "Add text to 3 captions", counts: { posts: 3, total: 3, done, pending: 3 - done, changed: done, already: 0, flagged: 0, skipped: 0, failed: 0 } });
  const NOTE = 'Add captions to "Launch teaser"? Nothing changes until you say yes.';

  test("waiting for a yes is a confirm card; what a card's yes did is an outcome card", () => {
    expect(cardKind(t("awaiting_approval", { note: NOTE }))).toBe("confirm");
    expect(cardKind(t("completed", { note: "Done.", outcome: "Done." }))).toBe("outcome");
    expect(cardKind(t("failed", { note: "No minutes left.", outcome: "No minutes left.", error: "No minutes left." }))).toBe("outcome");
    // Said in the chat (no outcome): the words above already say it.
    expect(cardKind(t("completed", { note: "Done." }))).toBeNull();
    expect(cardKind(t("cancelled", { note: NOTE }))).toBeNull();
    // A list wins over an outcome; a task that is still open has no outcome card.
    expect(cardKind(t("completed", { outcome: "x", list: { lines: [{ id: "p" }], total: 1 } }))).toBe("list");
    expect(cardKind(t("executing", { outcome: "x" }))).toBeNull();
  });

  test("the cards that were there before are unchanged", () => {
    expect(cardKind(t("awaiting_clarification", { replies: ["This week"] }))).toBe("ask");
    expect(cardKind(t("awaiting_clarification"))).toBeNull();
    expect(cardKind(t("awaiting_approval", { operation: op("preview") }))).toBe("preview");
    expect(cardKind(t("awaiting_approval", { operation: op("superseded") }))).toBeNull();
    expect(cardKind(t("executing", { operation: op("running", 1) }))).toBe("progress");
    expect(cardKind(t("paused", { operation: op("paused", 1) }))).toBe("paused");
    expect(cardKind(t("completed", { operation: op("completed", 3) }))).toBe("result");
    expect(cardKind(t("failed", { error: "Something went wrong." }))).toBe("note");
    expect(cardKind(t("unsupported"))).toBeNull();
    // An outcome never replaces a stored operation's own result card.
    expect(cardKind(t("completed", { operation: op("completed", 3), outcome: "x" }))).toBe("result");
  });

  test("the confirm card is never folded on a phone, counts as work, and asks for the creator", () => {
    expect(taskShape("phone", "confirm")).toBe("full");
    expect(taskShape("phone", "outcome")).toBe("full");
    expect(taskShape("desktop", "confirm")).toBe("full");
    expect(taskShape("phone", "preview")).toBe("sheet");
    expect(taskShape("phone", "list")).toBe("fold");
    const waiting = t("awaiting_approval", { note: NOTE });
    expect(workActive({ run: null, tasks: [waiting], pending: 0 })).toBe(true);
    expect(workActive({ run: null, tasks: [t("completed", { outcome: "Done." })], pending: 0 })).toBe(false);
    expect(activeWork({ run: null, conversationId: "c", tasks: [t("completed"), waiting] })).toMatchObject({ kind: "task", id: "t1", label: "Waiting for your approval", line: NOTE, needsYou: true });
    expect(activeWork({ run: null, conversationId: "c", tasks: [t("completed", { outcome: "Done." })] })).toBeNull();
    expect(taskSummary(waiting)).toMatchObject({ label: "Label", line: NOTE });
    expect(taskSummary(t("completed", { note: "Done.", outcome: "Done." }))).toMatchObject({ line: "Done." });
  });

  test("a page of this app in the note is a link; nothing else is", () => {
    expect(noteParts("Captions added. Open it: /editor/abc_123")).toEqual([
      { text: "Captions added. Open it: ", href: null },
      { text: "/editor/abc_123", href: "/editor/abc_123" },
    ]);
    expect(noteParts("Saved as a draft: /content?post=p1. Nothing has been sent.")).toEqual([
      { text: "Saved as a draft: ", href: null },
      { text: "/content?post=p1", href: "/content?post=p1" },
      { text: ". Nothing has been sent.", href: null },
    ]);
    expect(noteParts("Reframe for 9:16? and/or see https://example.com/x")).toEqual([{ text: "Reframe for 9:16? and/or see https://example.com/x", href: null }]);
    expect(noteParts("")).toEqual([]);
  });

  test("a post line's numbers read on one line", () => {
    expect(numbersLabel({ views: 1200, likes: 80, comments: 0, shares: 1, saves: 0 })).toBe("1,200 views · 80 likes · 1 share");
    expect(numbersLabel({ views: 0, likes: 0, comments: 0, shares: 0, saves: 0 })).toBeNull();
    expect(numbersLabel(null)).toBeNull();
  });

  test("the card component draws both, with Approve going to the approve route", () => {
    const card = src("components/agent/TaskCard.tsx");
    expect(card).toContain("Confirm this change");
    expect(card).toContain('act("approve", "/approve", {})');
    expect(card).toContain('kind === "outcome" && task.outcome');
    expect(card).toContain('role={failed ? "alert" : "status"}');
    expect(card).toContain("numbersLabel(");
  });
});

/* ================================================================== 3. what the agent remembers */

describe("R1569 what the agent remembers", () => {
  const accounts = [
    { accountId: "a1", platform: "instagram" as const, handle: "@maya", displayName: "Maya" },
    { accountId: "a2", platform: "youtube" as const, handle: null, displayName: "Maya Tube" },
    { accountId: "a3", platform: "facebook" as const, handle: null, displayName: null },
  ];

  test("only what is saved is listed, in plain words", () => {
    expect(memoryRows({ cta: null, hashtags: [], times: [], accounts: [] }, accounts)).toEqual([]);
    expect(memoryRows(null, accounts)).toEqual([]);
    expect(memoryRows({ cta: " Link in bio ", hashtags: ["#outlly", "#creator"], times: ["09:00", "18:30"], accounts: ["a1", "a2", "a3", "gone"] }, accounts)).toEqual([
      { key: "cta", label: "CTA", value: "Link in bio" },
      { key: "hashtags", label: "Hashtags", value: "#outlly #creator" },
      { key: "times", label: "Posting times", value: "9 AM, 6:30 PM" },
      { key: "accounts", label: "Preferred accounts", value: "@maya (Instagram), Maya Tube (YouTube), Facebook, an account that is no longer connected" },
    ]);
    // One "@", however the provider stored it (lib/handle.ts).
    expect(memoryRows({ accounts: ["x"] }, [{ accountId: "x", platform: "tiktok", handle: "maya", displayName: null }])[0]!.value).toBe("@maya (TikTok)");
    expect(memoryRows({ accounts: ["x"] }, [{ accountId: "x", platform: "tiktok", handle: "@@maya", displayName: null }])[0]!.value).toBe("@maya (TikTok)");
    expect(clockLabel("00:05")).toBe("12:05 AM");
    expect(clockLabel("12:00")).toBe("12 PM");
    expect(clockLabel("soon")).toBe("soon");
    expect(MEMORY_EMPTY).toContain("remember this CTA");
  });

  test("Forget sends one key and nothing else", () => {
    expect(forgetPatch("cta")).toEqual({ preferences: { cta: null } });
    expect(forgetPatch("hashtags")).toEqual({ preferences: { hashtags: [] } });
    expect(forgetPatch("times")).toEqual({ preferences: { times: [] } });
    expect(forgetPatch("accounts")).toEqual({ preferences: { accounts: [] } });
  });

  test("the settings sheet lists them, each with its own Forget", () => {
    const sheet = src("components/agent/SettingsSheet.tsx");
    expect(sheet).toContain("What the agent remembers");
    expect(sheet).toContain("memoryRows(settings.preferences, accounts)");
    expect(sheet).toContain('agentApi<unknown>("/api/agent/settings", { method: "PATCH", json: forgetPatch(row.key) })');
    expect(sheet).toContain("aria-label={`Forget ${row.label}`}");
    expect(sheet).toContain("{MEMORY_EMPTY}");
  });
});

/* ================================================================== 4. batch mentions */

describe("R1569 batch mentions are sent in quotes", () => {
  const NAMES = ["Diwali launch", "Week 3, reels", "March 5 drop", "Next drop", "Top 10 tips", "Instagram only", "Launch 2026-01-20", 'Launch "v2"', "yes", "undo", "This week", "Tomorrow's posts", "50% off, today only", "scheduled", "drafts and ideas", "Q1 / 2026", "all of them", "5 pm slot"];

  test("a batch is read back as exactly that batch, whatever its name looks like", () => {
    for (const name of NAMES) {
      const sent = batchSent(name);
      expect(sent, name).not.toBeNull();
      expect(batchWords(name), name).toBe(name);
      const turn = parseTurn(`Show batch ${sent} posts`, O) as any;
      expect(turn.kind, name).toBe("request");
      expect(turn.action, name).toBe("list");
      // The batch is the only thing read out of the message: no date, no platform, no count.
      expect(turn.entities, name).toEqual({ batch: name });
    }
    expect(batchSent("Diwali launch")).toBe('"Diwali launch"');
    expect(batchSent('Launch "v2"')).toBe("“Launch \"v2\"”");
  });

  test("a name the reader cannot take whole is not offered", () => {
    expect(batchSent("x")).toBeNull();
    expect(batchSent("")).toBeNull();
    expect(batchSent("n".repeat(81))).toBeNull();
    expect(batchSent("a \" b ” c ’ d")).toBeNull();
    expect(batchWords("n".repeat(81))).toBeNull();
    const options = mentionOptions({ accounts: [], batches: [{ name: "March 5 drop" }, { name: "x" }, { name: "n".repeat(81) }] });
    expect(options.filter((m) => m.kind === "batch").map((m) => m.words)).toEqual(["March 5 drop"]);
  });

  test("the message that is sent carries the quotes", () => {
    const options = mentionOptions({ accounts: [{ platform: "instagram" }], batches: [{ name: "March 5 drop" }, { name: "Week 3, reels" }] });
    const token = (name: string) => options.find((m) => m.words === name)!.token;
    expect(expandMentions(`Add #sale to ${token("March 5 drop")}`, options)).toBe('Add #sale to batch "March 5 drop" posts');
    expect(expandMentions(`Move ${token("Week 3, reels")} posts to tomorrow`, options)).toBe('Move batch "Week 3, reels" posts to tomorrow');
    expect(expandMentions(`Show batch ${token("March 5 drop")}`, options)).toBe('Show batch "March 5 drop" posts');
    expect(expandMentions("Show @scheduled-posts on @instagram", options)).toBe("Show scheduled posts on Instagram");
    // What is sent is one batch and no date, though the name has one in it.
    const turn = parseTurn(expandMentions(`Add #sale to ${token("March 5 drop")}`, options), O) as any;
    expect(turn.entities.batch).toBe("March 5 drop");
    expect(turn.entities.range ?? null).toBeNull();
  });
});

/* ================================================================== 5. which clip: the words */

describe("R1569 which clip: names and answers", () => {
  test("clips are offered in timeline order under names that tell them apart", () => {
    expect(clipOptions([{ id: "b", label: "interview.mp4", startMs: 10_000 }, { id: "a", label: "intro.mp4", startMs: 0 }])).toEqual([
      { id: "a", name: "intro.mp4" },
      { id: "b", name: "interview.mp4" },
    ]);
    expect(clipOptions([{ id: "a", label: "take.mp4", startMs: 0 }, { id: "b", label: "Take.mp4", startMs: 75_000 }, { id: "c", label: "", startMs: 5_000 }]).map((o) => o.name)).toEqual(["take.mp4 (at 0:00)", "Clip", "Take.mp4 (at 1:15)"]);
    expect(clipOptions([{ id: "a", label: "take.mp4", startMs: 0 }, { id: "b", label: "take.mp4", startMs: 0 }]).map((o) => o.name)).toEqual(["take.mp4 (at 0:00) #1", "take.mp4 (at 0:00) #2"]);
  });

  test("an answer is the clip's name, the only name with those words, or its place", () => {
    const options = [
      { id: "a", name: "intro.mp4" },
      { id: "b", name: "interview.mp4" },
      { id: "c", name: "outro.mp4" },
    ];
    expect(clipExact("Interview.mp4", options)?.id).toBe("b");
    expect(clipExact('"intro.mp4"', options)?.id).toBe("a");
    expect(clipExact("interview", options)).toBeNull();
    expect(clipAnswer("interview", options)?.id).toBe("b");
    expect(clipAnswer("the second one", options)?.id).toBe("b");
    expect(clipAnswer("clip 3", options)?.id).toBe("c");
    expect(clipAnswer("the last one", options)?.id).toBe("c");
    expect(clipAnswer("1", options)?.id).toBe("a");
    // Words that fit two clips, or none, pick nothing.
    expect(clipAnswer("tro", options)).toBeNull();
    expect(clipAnswer("holiday", options)).toBeNull();
    expect(clipAnswer("clip 9", options)).toBeNull();
    expect(clipAnswer("in", options)).toBeNull();
  });
});

/* ================================================================== the task layer, against the test database */

type Session = import("../lib/auth").SessionUser;
type Tool = import("../lib/agent/tools/editor").EditorTool<any, any>;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let settings: typeof import("../lib/agent/settings");
let usage: typeof import("../lib/agent/usage");
let pj: typeof import("../lib/editor/projects");
let sw: typeof import("../lib/editor/switch");
let realTools: Tool[];
let encrypt: (s: string) => string;

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async () => {} };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  settings = await import("../lib/agent/settings");
  usage = await import("../lib/agent/usage");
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
  const user = await db.user.create({ data: { name: `G${t}`, email: `r1569-gaps-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1569-gaps-${t}`, name: "Agent gaps", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${t}`, username: "mayatube", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, yt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
const file = (c: Creator, name: string, mimeType = "video/mp4") =>
  db.media.create({ data: { userId: c.user.id, originalFilename: name, storageKey: `r1569-gaps/${c.t}-${++seq}`, mimeType, size: 10, duration: mimeType.startsWith("video/") ? 10 : null, width: 1080, height: 1920, status: "ready", createdAt: new Date(Date.now() + seq * 1000) } });
async function post(c: Creator, daysFromNow: number, status: "published" | "scheduled", title: string) {
  const media = await file(c, `${title.toLowerCase().replace(/\s+/g, "-")}.mp4`);
  const at = new Date(Date.now() + daysFromNow * DAY);
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title, scheduledAt: at, publishedAt: status === "published" ? at : null } });
  const target = await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: `Secret caption of ${title}.`, platformStatus: status === "published" ? "published" : "pending", publishedAt: status === "published" ? at : null } });
  return { post: p, target };
}
const numbers = (targetId: string, views: number, likes = 0) => db.targetMetric.create({ data: { targetId, views, likes } });
const rule = (c: Creator, name: string, active = true) => db.commentRule.create({ data: { userId: c.user.id, socialAccountId: c.ig.id, name, postMode: "any", keywords: '["price"]', replies: '["Sent you a message."]', dmText: "Here is the link.", active } });
const ruleOn = async (id: string) => (await db.commentRule.findUniqueOrThrow({ where: { id } })).active;
const taskRow = (id: string) => db.agentTask.findUniqueOrThrow({ where: { id } });
const monthlyTasks = (ownerId: string) => db.featureUse.count({ where: { userId: ownerId, feature: "agent_run" } });
const lookups = (ownerId: string) => db.agentTask.count({ where: { ownerId, intent: { startsWith: "insight_" } } });
const paused = (ownerId: string) => db.agentEvent.count({ where: { ownerId, type: "auto_reply.paused" } });
async function project(c: Creator, name: string) {
  const m = await file(c, `${name.toLowerCase().replace(/\s+/g, "-")}.mp4`);
  const { project: p } = await pj.createProject(c.user.id, { id: c.user.id }, { mediaId: m.id, name });
  return p;
}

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
  return { tools, calls, of: (name: string) => calls.filter((c) => c.name === name) };
}

/** One chat through the task layer, the way the engine calls it. */
function chat(c: Creator, editorTools?: Tool[], conversationId: string | null = null) {
  let id: string | null = conversationId;
  const say = async (text: string) => {
    const r = await tasks.taskTurn(c.session, id, text, async () => (id ??= (await engine.createConversation(c.user.id, c.session.actor?.id ?? c.user.id, "Gaps")).id), editorTools ? { editorTools } : {});
    if (!r?.taskId) return { text: r?.text ?? null, task: null, view: null };
    return { text: r.text, task: await taskRow(r.taskId), view: await tasks.taskView(c.user.id, r.taskId) };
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

describe("R1569 lookups in the chat: numbers", () => {
  test("top posts are ranked from what Outlly holds; the posts go on the card, the words carry only numbers", async () => {
    const c = await creator();
    const good = await post(c, -5, "published", "Good");
    const best = await post(c, -4, "published", "Best");
    await post(c, -3, "published", "Quiet");
    await post(c, 2, "scheduled", "Upcoming");
    await numbers(good.target.id, 900, 50);
    await numbers(best.target.id, 12_340, 15);
    const ch = chat(c);

    const top = await ch.say("Show my top posts");
    expect(top.task!.status).toBe("completed");
    expect(top.task!.intent).toBe("insight_top_posts");
    expect(top.task!.source).toBe("rules");
    expect(top.task!.finishedAt).not.toBeNull();
    expect(JSON.parse(top.task!.plan!)).toEqual(["get_top_performing_posts"]);
    expect(top.text).toBe("Your top 2 posts, by views, are on the card below. The best one has 12,340 views, 15 likes. That is out of 3 published posts, 2 with numbers so far.");
    expect(top.text).not.toContain("Secret caption");
    expect(top.view!.note).toBe(top.text);
    expect(top.view!.operation).toBeNull();
    expect(top.view!.outcome).toBeNull();
    expect(top.view!.list!.title).toBe("Top posts");
    expect(top.view!.list!.lines.map((l) => l.id)).toEqual([best.post.id, good.post.id]);
    expect(top.view!.list!.lines[0]!.numbers).toMatchObject({ views: 12_340, likes: 15 });
    expect(cardKind(top.view!)).toBe("list");

    const one = await ch.say("Show my best video on Instagram");
    expect(one.task!.id).not.toBe(top.task!.id);
    expect(one.text).toBe("Your best video (on Instagram), by views, is on the card below: 12,340 views, 15 likes. That is out of 3 published videos, 2 with numbers so far.");
    expect(one.view!.list!.title).toBe("Top videos, on Instagram");
    expect(one.view!.list!.lines.map((l) => l.id)).toEqual([best.post.id]);

    // A lookup is not a change: no monthly task, no model, no planner, and nothing waits.
    expect(await monthlyTasks(c.user.id)).toBe(0);
    expect(await db.agentTask.count({ where: { ownerId: c.user.id, status: { in: ["awaiting_clarification", "awaiting_approval"] } } })).toBe(0);
    expect(planner.calls).toEqual([]);
    expect(model.calls).toEqual([]);

    const empty = await creator();
    expect((await chat(empty).say("Which post did best?")).text).toBe("I found no published posts, so there is nothing to rank yet.");
  }, 60_000);

  test("one post's numbers: the newest, one by its words, and 'which one?' when the words fit two", async () => {
    const c = await creator();
    const best = await post(c, -6, "published", "Best");
    await post(c, -5, "published", "Beach morning");
    const evening = await post(c, -4, "published", "Beach evening");
    const quiet = await post(c, -3, "published", "Quiet");
    await numbers(best.target.id, 12_340, 15);
    await numbers(evening.target.id, 700, 7);
    const ch = chat(c);

    const last = await ch.say("How did my last post do?");
    expect(last.task!.intent).toBe("insight_post_numbers");
    expect(last.task!.status).toBe("completed");
    expect(last.text).toStartWith("The numbers Outlly holds for that post (on the card below). Instagram");
    expect(last.text).toEndWith("no numbers yet.");
    expect(last.view!.list).toMatchObject({ title: "Post numbers", total: 1 });
    expect(last.view!.list!.lines.map((l) => l.id)).toEqual([quiet.post.id]);

    const named = await ch.say('How many views did "Best" get?');
    expect(named.text).toStartWith("The numbers Outlly holds for that post (on the card below). Instagram");
    expect(named.text).toEndWith("12,340 views, 15 likes.");
    expect(named.text).not.toContain("Secret caption");
    expect(named.view!.list!.lines.map((l) => l.id)).toEqual([best.post.id]);
    expect(named.view!.list!.lines[0]!.numbers).toMatchObject({ views: 12_340, likes: 15 });
    expect(JSON.parse(named.task!.plan!)).toEqual(["search_posts", "get_post_analytics"]);

    const which = await ch.say("Show the numbers for my post about beach");
    expect(which.task!.status).toBe("awaiting_clarification");
    expect(which.text).toBe('2 posts match "beach". Which one?');
    expect(which.view!.replies).toEqual(["Beach morning", "Beach evening"]);
    expect(cardKind(which.view!)).toBe("ask");
    // A yes is not a name.
    expect((await ch.say("yes")).text).toBe('I still need one thing first. 2 posts match "beach". Which one?');
    const picked = await ch.say("Beach evening");
    expect(picked.task!.id).toBe(which.task!.id);
    expect(picked.task!.status).toBe("completed");
    expect(picked.text).toEndWith("700 views, 7 likes.");
    expect(picked.view!.list!.lines.map((l) => l.id)).toEqual([evening.post.id]);
    expect(picked.view!.question).toBeNull();

    const none = await ch.say('How many views did "Holiday" get?');
    expect(none.task!.status).toBe("completed");
    expect(none.text).toBe('I couldn\'t find a post with "Holiday" in its title, caption or hashtags. Check the words, or ask about the newest one: how did my last post do?');
    expect(none.view!.list).toBeNull();

    // Someone else's posts are never found.
    const other = await creator();
    expect((await chat(other).say('How many views did "Best" get?')).text).toStartWith('I couldn\'t find a post with "Best"');
    expect((await chat(other).say("How did my last post do?")).text).toBe("You have no published posts yet, so there are no numbers to show.");
    expect(await monthlyTasks(c.user.id)).toBe(0);
  }, 60_000);

  test("best times are the creator's own or not given", async () => {
    const c = await creator();
    await post(c, -2, "published", "Only one");
    const r = await chat(c).say("When should I post on Instagram?");
    expect(r.task!.intent).toBe("insight_best_times");
    expect(r.task!.status).toBe("completed");
    expect(r.text).toStartWith("I have no best times to suggest yet. They come from your own published posts, never from an industry guess.\nInstagram: no suggestion yet.");
    expect(r.text).not.toContain("YouTube");
    expect(cardKind(r.view!)).toBeNull();
  }, 60_000);
});

describe("R1569 lookups in the chat: the library, the inbox, the Clipper", () => {
  test("the Media Library is listed and searched by file name", async () => {
    const c = await creator();
    const other = await creator();
    await file(c, "beach-day.mp4");
    await file(c, "cover.jpg", "image/jpeg");
    await file(c, "launch-teaser.mp4");
    await file(other, "beach-secret.mp4");
    const ch = chat(c);
    const all = await ch.say("Show my media library");
    expect(all.task!.intent).toBe("insight_media");
    expect(all.text).toBe("You have 3 files in your Media Library.\nlaunch-teaser.mp4 (video, 10 s, not used yet)\ncover.jpg (image, not used yet)\nbeach-day.mp4 (video, 10 s, not used yet)");
    expect(JSON.parse(all.task!.plan!)).toEqual(["list_media_assets"]);
    const found = await ch.say("Find beach in my media library");
    expect(found.text).toBe('I found 1 file with "beach" in its name.\nbeach-day.mp4 (video, 10 s, not used yet)');
    expect(JSON.parse(found.task!.plan!)).toEqual(["search_media_assets"]);
    expect((await ch.say("Show the images in my library")).text).toBe("You have 1 image in your Media Library.\ncover.jpg (image, not used yet)");
    expect((await ch.say("Find holiday in my media library")).text).toBe('I found no file with "holiday" in its name in your Media Library. Check the name there, or ask for all of them: show my Media Library.');
  }, 60_000);

  test("comments are counted; what people wrote is never in the reply or in what is stored", async () => {
    const c = await creator();
    const item = (id: string, text: string, st = "new") => db.agentInboxItem.create({ data: { ownerId: c.user.id, accountId: c.ig.id, platform: "instagram", kind: "comment", itemId: id, status: st, incoming: encrypt(text), author: "fan_one", category: "question" } });
    await item("c1", "How much is it?");
    await item("c2", "Love this!", "replied");
    const ch = chat(c);
    const fresh = await ch.say("Any new comments?");
    expect(fresh.task!.intent).toBe("insight_comments");
    // The test account is a practice one, and the reply says so.
    expect(fresh.text).toBe("The agent's inbox has 1 new comment. All on Instagram. 1 is practice. Open the Inbox tab on this page to read and answer them.");
    const all = await ch.say("Show my comments");
    expect(all.text).toStartWith("The agent's inbox has 2 comments. All on Instagram.");
    expect(all.text).toContain("1 new");
    expect(all.text).toContain("1 answered");
    for (const r of [fresh, all]) {
      const stored = JSON.stringify(r.task);
      for (const secret of ["How much", "Love this", "fan_one"]) {
        expect(r.text).not.toContain(secret);
        expect(stored).not.toContain(secret);
      }
    }
    expect((await ch.say("Any new comments on YouTube?")).text).toStartWith("There is nothing new in the agent's inbox on YouTube right now.");
    // Reading the inbox answers nothing and changes nothing.
    expect((await db.agentInboxItem.findMany({ where: { ownerId: c.user.id }, orderBy: { itemId: "asc" }, select: { status: true } })).map((i) => i.status)).toEqual(["new", "replied"]);
  }, 60_000);

  test("the Clipper's jobs and clips", async () => {
    const c = await creator();
    const ch = chat(c);
    expect((await ch.say("How is my Clipper job going?")).text).toBe("The Clipper has no jobs yet. Start one in Clipper with a long video, then ask me how it is going.");
    expect((await ch.say("Show my clips")).text).toBe("The Clipper hasn't made any clips yet. Start a job in Clipper with a long video, then ask again.");
    const source = await file(c, "podcast.mp4");
    await db.clipJob.create({ data: { ownerId: c.user.id, mediaId: source.id, status: "running", stage: "detect", progress: 0.5 } });
    const going = await ch.say("clipper status");
    expect(going.task!.intent).toBe("insight_clipper_status");
    expect(going.text).toStartWith("Your newest Clipper job.\npodcast.mp4: running, 50% done");
    expect(going.text).toEndWith("\nOpen Clipper to see the clips.");
    expect(await monthlyTasks(c.user.id)).toBe(0);
  }, 60_000);
});

describe("R1569 lookups in the chat: auto-replies, and switching one off", () => {
  test("the list shows names and counts, never what a rule sends", async () => {
    const c = await creator();
    await rule(c, "Price replies");
    await rule(c, "Old giveaway", false);
    const r = await chat(c).say("Show my auto-replies");
    expect(r.task!.intent).toBe("insight_auto_replies");
    expect(r.text).toStartWith("You have 2 comment auto-replies, 1 switched on.\n");
    expect(r.text).toContain("Price replies: on, matched 0 comments, sent 0 replies");
    expect(r.text).toContain("Old giveaway: off, matched 0 comments, sent 0 replies");
    expect(r.text).toEndWith('\nTo switch one off, say: pause the auto-reply "its name".');
    for (const secret of ["Here is the link", "Sent you a message"]) expect(JSON.stringify([r.text, r.task])).not.toContain(secret);
    expect((await chat(await creator()).say("Show my auto-replies")).text).toBe("You have no comment auto-replies yet. You can set one up in Auto-replies.");
  }, 60_000);

  test("pausing waits for a yes: in the chat it runs once, and it is not one of the month's tasks", async () => {
    const c = await creator();
    const price = await rule(c, "Price replies");
    const welcome = await rule(c, "Welcome DM");
    const old = await rule(c, "Old giveaway", false);
    const ch = chat(c);

    const asked = await ch.say('Pause the auto-reply "Price replies"');
    expect(asked.task!.status).toBe("awaiting_approval");
    expect(asked.task!.intent).toBe("insight_pause_auto_reply");
    expect(asked.task!.operationId).toBeNull();
    expect(asked.task!.finishedAt).toBeNull();
    expect(asked.text).toBe(pauseQuestion("Price replies"));
    expect(JSON.parse(asked.task!.plan!)).toEqual(["list_auto_reply_rules", "pause_auto_reply_rule", "approve"]);
    expect(asked.view).toMatchObject({ status: "awaiting_approval", operation: null, note: asked.text, outcome: null });
    expect(cardKind(asked.view!)).toBe("confirm");
    expect(await ruleOn(price.id)).toBe(true);
    expect(await paused(c.user.id)).toBe(0);

    const yes = await ch.say("yes");
    expect(yes.task!.id).toBe(asked.task!.id);
    expect(yes.task!.status).toBe("completed");
    expect(yes.text).toBe(pausedText("Price replies"));
    expect(await ruleOn(price.id)).toBe(false);
    expect(await ruleOn(welcome.id)).toBe(true);
    // Said in the chat, so the card has nothing more to add.
    expect(yes.view!.outcome).toBeNull();
    expect(cardKind(yes.view!)).toBeNull();
    expect(await paused(c.user.id)).toBe(1);
    const events = (await db.agentEvent.findMany({ where: { ownerId: c.user.id } })).map((e) => e.type);
    expect(events).toEqual(expect.arrayContaining(["task.started", "task.approved", "task.completed"]));
    // A second yes from the card finds nothing waiting.
    expect(await status(tasks.approveTask(c.session, asked.task!.id))).toMatchObject({ status: 409, code: "NO_OPERATION" });
    expect(await paused(c.user.id)).toBe(1);

    // One that is already off is answered, with nothing to approve.
    const off = await ch.say('Turn off the auto-reply "Old giveaway"');
    expect(off.task!.status).toBe("completed");
    expect(off.text).toBe(alreadyOffText("Old giveaway"));
    expect(cardKind(off.view!)).toBeNull();
    expect(await ruleOn(old.id)).toBe(false);

    // No name and one rule left on: that one.
    const only = await ch.say("Pause my auto-reply");
    expect(only.task!.status).toBe("awaiting_approval");
    expect(only.text).toBe(pauseQuestion("Welcome DM"));
    const no = await ch.say("no");
    expect(no.text).toBe("Cancelled. Nothing was changed.");
    expect(no.task!.status).toBe("cancelled");
    expect(cardKind(no.view!)).toBeNull();
    expect(await ruleOn(welcome.id)).toBe(true);

    expect(await db.commentRule.count({ where: { userId: c.user.id } })).toBe(3);
    expect(await monthlyTasks(c.user.id)).toBe(0);
    expect(planner.calls).toEqual([]);
    expect(model.calls).toEqual([]);
  }, 60_000);

  test("Approve on the card switches it off once and the card says what happened; Cancel changes nothing", async () => {
    const c = await creator();
    const other = await creator();
    const price = await rule(c, "Price replies");
    const welcome = await rule(c, "Welcome DM");
    const ch = chat(c);

    const asked = await ch.say("Turn off the Welcome DM auto-reply");
    expect(asked.task!.status).toBe("awaiting_approval");
    expect(asked.text).toBe(pauseQuestion("Welcome DM"));
    // Someone else's task is not there.
    expect((await status(tasks.approveTask(other.session, asked.task!.id))).status).toBe(404);
    expect(await ruleOn(welcome.id)).toBe(true);

    const card = await tasks.approveTask(c.session, asked.task!.id);
    expect(card.status).toBe("completed");
    expect(card.note).toBe(pausedText("Welcome DM"));
    expect(card.outcome).toBe(card.note);
    expect(card.operation).toBeNull();
    expect(cardKind(card)).toBe("outcome");
    expect(await ruleOn(welcome.id)).toBe(false);
    expect(await ruleOn(price.id)).toBe(true);
    // The outcome stays on the card when it is read again.
    expect((await tasks.taskView(c.user.id, asked.task!.id))!.outcome).toBe(card.note);
    expect(await status(tasks.approveTask(c.session, asked.task!.id))).toMatchObject({ status: 409, code: "NO_OPERATION" });
    expect(await paused(c.user.id)).toBe(1);

    const again = await ch.say('Pause the auto-reply "Price replies"');
    const cancelled = await tasks.cancelTask(c.session, again.task!.id);
    expect(cancelled.status).toBe("cancelled");
    expect(cardKind(cancelled)).toBeNull();
    expect(await status(tasks.approveTask(c.session, again.task!.id))).toMatchObject({ status: 409 });
    expect(await ruleOn(price.id)).toBe(true);
    expect(await monthlyTasks(c.user.id)).toBe(0);
  }, 60_000);

  test("which one is asked by name; a name that is not there offers the ones that are", async () => {
    const c = await creator();
    const price = await rule(c, "Price replies");
    const welcome = await rule(c, "Welcome DM");
    const ch = chat(c);

    const which = await ch.say("Pause my auto-reply");
    expect(which.task!.status).toBe("awaiting_clarification");
    expect(which.text).toBe("2 comment auto-replies are on, and I switch off one at a time. Which one?");
    expect([...which.view!.replies].sort()).toEqual(["Price replies", "Welcome DM"]);
    expect(cardKind(which.view!)).toBe("ask");
    const picked = await ch.say("Welcome DM");
    expect(picked.task!.id).toBe(which.task!.id);
    expect(picked.task!.status).toBe("awaiting_approval");
    expect(picked.text).toBe(pauseQuestion("Welcome DM"));
    expect(picked.view!.question).toBeNull();
    expect(await ruleOn(welcome.id)).toBe(true);
    await ch.say("cancel");

    const unknown = await ch.say('Pause the auto-reply "Holiday"');
    expect(unknown.task!.status).toBe("awaiting_clarification");
    expect(unknown.text).toBe('I couldn\'t find a comment auto-reply called "Holiday". Which one did you mean?');
    const fixed = await ch.say("the Price replies rule");
    expect(fixed.task!.id).toBe(unknown.task!.id);
    expect(fixed.text).toBe(pauseQuestion("Price replies"));
    // A lookup that only reads leaves the change that is waiting for a yes where it is.
    const list = await ch.say("Show my auto-replies");
    expect(list.task!.id).not.toBe(fixed.task!.id);
    expect((await taskRow(fixed.task!.id)).status).toBe("awaiting_approval");
    // A new change replaces it; the old yes is gone with it.
    const next = await ch.say('Pause the auto-reply "Welcome DM"');
    expect(next.task!.id).not.toBe(fixed.task!.id);
    expect((await taskRow(fixed.task!.id)).status).toBe("cancelled");
    expect(await status(tasks.approveTask(c.session, fixed.task!.id))).toMatchObject({ status: 409 });
    await ch.say("cancel");
    expect(await ruleOn(price.id)).toBe(true);
    expect(await ruleOn(welcome.id)).toBe(true);

    // Nothing to switch off.
    const none = await chat(await creator()).say("Pause my auto-reply");
    expect(none.text).toBe("You have no comment auto-replies, so there is nothing to switch off.");
    expect(none.task!.status).toBe("completed");
  }, 60_000);

  test("with the month's agent tasks used up, an auto-reply can still be switched off", async () => {
    const c = await creator(1);
    const price = await rule(c, "Price replies");
    expect((await usage.reserveAgentRun(c.user.id, `task:used-${c.t}`)).ok).toBe(true);
    expect(await monthlyTasks(c.user.id)).toBe(1);
    const asked = await chat(c).say("Pause my auto-reply");
    expect(asked.task!.status).toBe("awaiting_approval");
    const card = await tasks.approveTask(c.session, asked.task!.id);
    expect(card.status).toBe("completed");
    expect(card.outcome).toBe(pausedText("Price replies"));
    expect(await ruleOn(price.id)).toBe(false);
    expect(await monthlyTasks(c.user.id)).toBe(1);
  }, 60_000);
});

describe("R1569 lookups leave the posts flow alone", () => {
  test("a posts task that is waiting for words keeps the message; a list of posts is still the posts flow", async () => {
    const c = await creator();
    await post(c, 2, "scheduled", "Upcoming");
    const ch = chat(c);
    const first = await ch.say("Add this CTA to all scheduled posts.");
    expect(first.task!.status).toBe("awaiting_clarification");
    expect(first.task!.intent).toBe("append_caption");
    // The answer happens to read like a lookup. It is still the answer.
    await ch.say("When should I post on Instagram?");
    expect(await lookups(c.user.id)).toBe(0);

    const other = await creator();
    await post(other, 2, "scheduled", "Upcoming");
    const listed = await chat(other).say("Show scheduled posts this week");
    expect(await lookups(other.user.id)).toBe(0);
    expect(listed.task?.intent ?? "").not.toStartWith("insight_");
  }, 60_000);
});

describe("R1569 the Editor's yes from the card", () => {
  test("Approve runs the tool once and the card carries what happened, with the project as a link", async () => {
    const c = await creator();
    const p = await project(c, "Launch teaser");
    const k = kit({ generate_video_captions: () => ({ added: 7, language: "en", parts: 1 }) });
    const asked = await chat(c, k.tools).say("Add captions to my project");
    expect(asked.task!.status).toBe("awaiting_approval");
    expect(asked.view).toMatchObject({ operation: null, note: asked.text, outcome: null });
    expect(cardKind(asked.view!)).toBe("confirm");
    expect(activeWork({ run: null, conversationId: asked.view!.conversationId, tasks: [asked.view!] })).toMatchObject({ label: "Waiting for your approval", line: asked.text, needsYou: true });

    const card = await tasks.approveTask(c.session, asked.task!.id, { editorTools: k.tools });
    expect(card.status).toBe("completed");
    expect(card.outcome).toBe(`Captions added to "Launch teaser": 7 lines. To take them back, use History in the Editor. Open it: /editor/${p.id}`);
    expect(cardKind(card)).toBe("outcome");
    expect(noteParts(card.outcome!).at(-1)).toEqual({ text: `/editor/${p.id}`, href: `/editor/${p.id}` });
    expect(k.of("generate_video_captions")).toHaveLength(1);
    expect(await monthlyTasks(c.user.id)).toBe(1);
  }, 60_000);

  test("a tool's refusal after Approve is the card's outcome, on a failed task", async () => {
    const c = await creator();
    await project(c, "Launch teaser");
    const { HttpError } = await import("../lib/http");
    const k = kit({
      render_video: () => {
        throw new HttpError(402, "You have no export minutes left this month. They come back on the 1st, or upgrade in Billing.", "EXPORT_MINUTES");
      },
    });
    const asked = await chat(c, k.tools).say("Export project Launch teaser");
    const card = await tasks.approveTask(c.session, asked.task!.id, { editorTools: k.tools });
    expect(card.status).toBe("failed");
    expect(card.outcome).toBe("You have no export minutes left this month. They come back on the 1st, or upgrade in Billing.");
    expect(cardKind(card)).toBe("outcome");
    expect(await monthlyTasks(c.user.id)).toBe(0);
  }, 60_000);

  test("no monthly task left: Approve says so, the change keeps waiting and the tool is not run", async () => {
    const c = await creator(1);
    await project(c, "Launch teaser");
    expect((await usage.reserveAgentRun(c.user.id, `task:used-${c.t}`)).ok).toBe(true);
    const k = kit({ generate_video_captions: () => ({ added: 1, language: "en", parts: 1 }) });
    const asked = await chat(c, k.tools).say("Add captions to my project");
    const refused = await status(tasks.approveTask(c.session, asked.task!.id, { editorTools: k.tools }));
    expect(refused).toMatchObject({ status: 402, code: "AGENT_RUNS_USED_UP", message: "You've used all 1 agent tasks on Agent gaps this month. They come back on the 1st." });
    const view = (await tasks.taskView(c.user.id, asked.task!.id))!;
    expect(view.status).toBe("awaiting_approval");
    expect(view.outcome).toBeNull();
    expect(cardKind(view)).toBe("confirm");
    expect(k.of("generate_video_captions")).toEqual([]);
    expect(await monthlyTasks(c.user.id)).toBe(1);
  }, 60_000);
});

describe("R1569 which clip, in the chat", () => {
  const opened = (projectId: string, lines: { id: string; label: string; startMs: number; kind?: string }[]) => ({
    projectId,
    name: "Launch teaser",
    aspect: "9:16",
    durationMs: 20_000,
    clips: lines.length,
    link: `/editor/${projectId}`,
    lines: lines.map((l) => ({ id: l.id, track: "v1", kind: l.kind ?? "video", startMs: l.startMs, durationMs: 10_000, label: l.label, mediaId: `m_${l.id}`, captionOf: null })),
  });
  const quiet = [{ startMs: 1000, endMs: 2500 }, { startMs: 4000, endMs: 5200 }, { startMs: 7000, endMs: 8500 }];

  test("two clips: asked by name, nothing is looked at until one is picked, and the yes changes only that clip", async () => {
    const c = await creator();
    const p = await project(c, "Launch teaser");
    const k = kit({
      open_editing_project: () => opened(p.id, [{ id: "c_b", label: "interview.mp4", startMs: 10_000 }, { id: "c_a", label: "intro.mp4", startMs: 0 }]),
      apply_smart_cuts: (i) => ({ applied: !!i.apply, ranges: quiet, savedMs: 4200 }),
      reframe_video: (i) => ({ applied: !!i.apply, pieces: 2, summary: "The speaker moves left, then back to the middle.", note: "" }),
    });
    const ch = chat(c, k.tools);

    const which = await ch.say("Remove the silences from project Launch teaser");
    expect(which.task!.status).toBe("awaiting_clarification");
    expect(which.text).toBe('"Launch teaser" has 2 clips with sound, and I can cut one clip at a time. Which one?');
    expect(which.view!.replies).toEqual(["intro.mp4", "interview.mp4"]);
    expect(cardKind(which.view!)).toBe("ask");
    expect(k.of("apply_smart_cuts")).toEqual([]);
    // A yes is not a clip, and neither are words that fit both.
    expect((await ch.say("yes")).text).toBe(`I still need one thing before I can start. ${which.text}`);
    expect((await ch.say("mp4")).text).toBe(which.text);
    expect(k.of("apply_smart_cuts")).toEqual([]);

    const picked = await ch.say("interview.mp4");
    expect(picked.task!.id).toBe(which.task!.id);
    expect(picked.task!.status).toBe("awaiting_approval");
    expect(picked.text).toBe('I found 3 quiet parts in "interview.mp4" in "Launch teaser", 4 s in total. Cut them out? History in the Editor takes it back. Nothing changes until you say yes.');
    expect(picked.view!.question).toBeNull();
    expect(cardKind(picked.view!)).toBe("confirm");
    expect(k.of("apply_smart_cuts").map((x) => x.input)).toEqual([{ projectId: p.id, clipId: "c_b" }]);
    expect(await monthlyTasks(c.user.id)).toBe(0);

    const yes = await ch.say("yes");
    expect(yes.task!.status).toBe("completed");
    expect(yes.text).toBe(`Done: cut 3 quiet parts out of "interview.mp4" in "Launch teaser", 4 s shorter. History in the Editor takes it back. Open it: /editor/${p.id}`);
    expect(k.of("apply_smart_cuts").at(-1)!.input).toEqual({ projectId: p.id, clipId: "c_b", apply: true });
    expect(k.of("apply_smart_cuts").filter((x) => x.input.apply)).toHaveLength(1);
    expect(await monthlyTasks(c.user.id)).toBe(1);

    // Reframing asks the same way; a place in the list is an answer, and no means no.
    const frame = await ch.say("Reframe the project");
    expect(frame.task!.status).toBe("awaiting_clarification");
    expect(frame.text).toBe('"Launch teaser" has 2 video clips, and I can reframe one clip at a time. Which one?');
    const first = await ch.say("the first one");
    expect(first.task!.id).toBe(frame.task!.id);
    expect(first.text).toBe('Reframe "intro.mp4" in "Launch teaser" for 9:16? The speaker moves left, then back to the middle. History in the Editor takes it back. Nothing changes until you say yes.');
    expect(k.of("reframe_video").map((x) => x.input)).toEqual([{ projectId: p.id, clipId: "c_a" }]);
    expect((await ch.say("no")).text).toBe("Cancelled. Nothing was changed.");
    expect(k.of("reframe_video").some((x) => x.input.apply)).toBe(false);
    expect(planner.calls).toEqual([]);
    expect(model.calls).toEqual([]);
  }, 60_000);

  test("clips with one name are told apart by where they start; more than four says how to pick another", async () => {
    const c = await creator();
    const p = await project(c, "Launch teaser");
    let lines = [{ id: "c_a", label: "take.mp4", startMs: 0 }, { id: "c_b", label: "take.mp4", startMs: 10_000 }];
    const k = kit({ open_editing_project: () => opened(p.id, lines), apply_smart_cuts: (i) => ({ applied: !!i.apply, ranges: quiet, savedMs: 4200 }) });
    const ch = chat(c, k.tools);
    const which = await ch.say("Remove the silences from the project");
    expect(which.view!.replies).toEqual(["take.mp4 (at 0:00)", "take.mp4 (at 0:10)"]);
    // The shared name fits both.
    expect((await ch.say("take.mp4")).text).toBe(which.text);
    const picked = await ch.say("take.mp4 (at 0:10)");
    expect(picked.task!.status).toBe("awaiting_approval");
    expect(k.of("apply_smart_cuts").map((x) => x.input)).toEqual([{ projectId: p.id, clipId: "c_b" }]);
    await ch.say("cancel");

    lines = ["one", "two", "three", "four", "five", "six"].map((n, i) => ({ id: `c_${i}`, label: `${n}.mp4`, startMs: i * 10_000 }));
    const many = await ch.say("Remove the silences from the project");
    expect(many.text).toBe(`"Launch teaser" has 6 clips with sound, and I can cut one clip at a time. Which one? These are the first 4. Tell me the name of another one, or pick it in the Editor: /editor/${p.id}`);
    expect(many.view!.replies).toEqual(["one.mp4", "two.mp4", "three.mp4", "four.mp4"]);
    // One that was not among the four buttons is still an answer.
    const sixth = await ch.say("six.mp4");
    expect(sixth.task!.status).toBe("awaiting_approval");
    expect(k.of("apply_smart_cuts").at(-1)!.input).toEqual({ projectId: p.id, clipId: "c_5" });
  }, 60_000);
});

describe("R1569 forgetting what the agent remembers", () => {
  test("Forget clears one preference and leaves the others and every setting alone", async () => {
    const c = await creator();
    const saved = await settings.saveAgentSettings(c.user.id, c.user.id, { autonomy: "auto_reversible", autoMaxPosts: 7, preferences: { cta: "Link in bio", hashtags: ["#outlly", "#creator"], times: ["18:30", "09:00"], accounts: [c.ig.id] } });
    const accounts = [{ accountId: c.ig.id, platform: "instagram" as const, handle: "maya", displayName: null }];
    expect(memoryRows(saved.preferences, accounts)).toEqual([
      { key: "cta", label: "CTA", value: "Link in bio" },
      { key: "hashtags", label: "Hashtags", value: "#outlly #creator" },
      { key: "times", label: "Posting times", value: "9 AM, 6:30 PM" },
      { key: "accounts", label: "Preferred accounts", value: "@maya (Instagram)" },
    ]);

    const noTags = await settings.saveAgentSettings(c.user.id, c.user.id, forgetPatch("hashtags"));
    expect(noTags.preferences).toEqual({ cta: "Link in bio", hashtags: [], times: ["09:00", "18:30"], accounts: [c.ig.id] });
    expect(noTags).toMatchObject({ autonomy: "auto_reversible", autoMaxPosts: 7 });
    expect(memoryRows(noTags.preferences, accounts).map((r) => r.key)).toEqual(["cta", "times", "accounts"]);

    await settings.saveAgentSettings(c.user.id, c.user.id, forgetPatch("cta"));
    await settings.saveAgentSettings(c.user.id, c.user.id, forgetPatch("times"));
    const none = await settings.saveAgentSettings(c.user.id, c.user.id, forgetPatch("accounts"));
    expect(memoryRows(none.preferences, accounts)).toEqual([]);
    expect(none).toMatchObject({ autonomy: "auto_reversible", autoMaxPosts: 7 });
    expect((await settings.getAgentSettings(c.user.id)).preferences).toEqual({ cta: null, hashtags: [], times: [], accounts: [] });
  }, 60_000);
});

/* ------------------------------------------------------------------ R1569 review fixes */

const EDITORS = "Editors can't change auto-replies. Ask the owner or a manager.";
const NO_CTX = { taskId: null, conversationId: null };

/** A teammate of the creator: a real seat (unless `seat` is false) and the session the app gives them. */
async function mate(c: Creator, role: "editor" | "manager", accountIds: string[] | null = null, seat = true) {
  const t = tag();
  const user = await db.user.create({ data: { name: `M${t}`, email: `r1569-mate-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const row = seat ? await db.teamMember.create({ data: { ownerId: c.user.id, userId: user.id, email: user.email, role, accountIds: accountIds ? JSON.stringify(accountIds) : null, status: "active", tokenHash: `r1569-${t}` } }) : null;
  const session = { id: c.user.id, role, scope: accountIds, actor: { id: user.id, name: user.name, email: user.email }, timezone: "UTC" } as unknown as Session;
  return { ...c, session, mate: user, seat: row };
}
const waitingTasks = (ownerId: string) => db.agentTask.count({ where: { ownerId, status: { in: ["awaiting_clarification", "awaiting_approval"] } } });

describe("R1569 the permission a tool declares is a rule", () => {
  test("who may use what", () => {
    for (const p of ["posts:read", "posts:write", "analytics:read", "media:read", "engagement:read", "clips:read", "editor:read", "editor:write"]) {
      expect([p, permissionNeed(p), needsRole(p)]).toEqual([p, "member", false]);
      // Open to everyone who works here, so the role is never looked up.
      expect(permissionRefusal(p, null)).toBeNull();
      expect(permissionRefusal(p, "editor")).toBeNull();
    }
    expect(permissionNeed("engagement:write")).toBe("decider");
    expect(needsRole("engagement:write")).toBe(true);
    expect(permissionRefusal("engagement:write", "owner")).toBeNull();
    expect(permissionRefusal("engagement:write", "manager")).toBeNull();
    expect(permissionRefusal("engagement:write", "editor")).toBe(EDITORS);
    // No active seat.
    expect(permissionRefusal("engagement:write", null)).toBe(SEAT_ENDED);
    // A permission nobody has given a rule is refused, for the owner too.
    expect(permissionNeed("billing:write")).toBeNull();
    expect(permissionRefusal("billing:write", "owner")).toBe(UNKNOWN_PERMISSION);
    expect(permissionRefusal("", "owner")).toBe(UNKNOWN_PERMISSION);
    for (const s of [EDITORS, SEAT_ENDED, UNKNOWN_PERMISSION]) expect(s).not.toMatch(/[\u2014\u2013]/);
  });

  test("every tool on existing content declares a permission the rules know", async () => {
    const { opsTools } = await import("../lib/agent/tools/posts");
    const { insightTools } = await import("../lib/agent/tools/insights");
    const { scheduleTools } = await import("../lib/agent/tools/schedule");
    const all = [...opsTools, ...insightTools, ...scheduleTools, ...realTools];
    expect(all.length).toBeGreaterThan(20);
    expect(all.filter((t) => !permissionNeed(t.permission)).map((t) => `${t.name}: ${t.permission}`)).toEqual([]);
    // Switching an auto-reply off is the one thing here that is the owner's or a manager's.
    expect([...new Set(all.filter((t) => needsRole(t.permission)).map((t) => t.name))]).toEqual(["pause_auto_reply_rule"]);
    // The runners are where it is checked.
    expect(src("lib/agent/tools/posts.ts")).toContain("await assertToolPermission(tool, who);");
    expect(src("lib/agent/editor-task.ts")).toContain("await assertToolPermission(tool, who);");
  });
});

describe("R1569 an editor can't switch an auto-reply off through the agent", () => {
  test("asked in the chat: told so, nothing waits for a yes and the auto-reply stays on", async () => {
    const c = await creator();
    const price = await rule(c, "Price replies");
    const ed = await mate(c, "editor");
    const ch = chat(ed);
    const asked = await ch.say('Pause the auto-reply "Price replies"');
    expect(asked.text).toBe(EDITORS);
    expect(await waitingTasks(c.user.id)).toBe(0);
    // Told before anything exists: no task, so no card and nothing to approve.
    expect(asked.task).toBeNull();
    expect(await lookups(c.user.id)).toBe(0);
    expect(await db.agentEvent.count({ where: { ownerId: c.user.id, type: "task.started" } })).toBe(0);
    // A yes after that finds nothing to run.
    await ch.say("yes");
    expect(await ruleOn(price.id)).toBe(true);
    expect(await paused(c.user.id)).toBe(0);
    // Reading the list is open to an editor.
    const list = await ch.say("Show my auto-replies");
    expect(list.text).toStartWith("You have 1 comment auto-reply, 1 switched on.");
  }, 60_000);

  test("the owner's waiting change is refused to an editor before it is taken; the owner can still approve it", async () => {
    const c = await creator();
    const price = await rule(c, "Price replies");
    const ed = await mate(c, "editor");
    const { approveInsightTask } = await import("../lib/agent/insight-task");
    const { insightTools } = await import("../lib/agent/tools/insights");
    const { runOpsTool } = await import("../lib/agent/tools/posts");
    const asked = await chat(c).say("Pause my auto-reply");
    expect(asked.task!.status).toBe("awaiting_approval");

    const editor = await tasks.whoOf(ed.session);
    expect(editor.actorId).toBe(ed.mate.id);
    expect(await status(approveInsightTask(editor, await taskRow(asked.task!.id)))).toEqual({ status: 403, code: "ROLE", message: EDITORS });
    expect((await taskRow(asked.task!.id)).status).toBe("awaiting_approval");
    expect(await db.agentEvent.count({ where: { ownerId: c.user.id, type: "task.approved" } })).toBe(0);

    // The tool refuses by itself, whoever calls it.
    const pause = insightTools.find((t) => t.name === "pause_auto_reply_rule")!;
    expect(await status(runOpsTool(pause, editor, { id: price.id, confirm: true }, NO_CTX))).toEqual({ status: 403, code: "ROLE", message: EDITORS });
    // Before its input is read.
    expect(await status(runOpsTool(pause, editor, { nonsense: true }, NO_CTX))).toMatchObject({ status: 403, code: "ROLE" });
    expect(await status(runOpsTool(pause, await tasks.whoOf(c.session), { nonsense: true }, NO_CTX))).toMatchObject({ status: 422, code: "BAD_TOOL_INPUT" });
    expect(await ruleOn(price.id)).toBe(true);
    expect(await paused(c.user.id)).toBe(0);

    const card = await tasks.approveTask(c.session, asked.task!.id);
    expect(card.status).toBe("completed");
    expect(card.outcome).toBe(pausedText("Price replies"));
    expect(await ruleOn(price.id)).toBe(false);
  }, 60_000);

  test("a manager can; the role is read from the seat at the moment of the yes, not from what the session says", async () => {
    const c = await creator();
    const price = await rule(c, "Price replies");
    const mg = await mate(c, "manager");
    const ch = chat(mg);
    const asked = await ch.say("Pause my auto-reply");
    expect(asked.task!.status).toBe("awaiting_approval");
    expect(asked.text).toBe(pauseQuestion("Price replies"));

    // Made an editor while it waited. The session still says manager.
    await db.teamMember.update({ where: { id: mg.seat!.id }, data: { role: "editor" } });
    const refused = await ch.say("yes");
    expect(refused.text).toBe(EDITORS);
    expect(refused.task!.id).toBe(asked.task!.id);
    expect(refused.task!.status).toBe("awaiting_approval");
    expect(await ruleOn(price.id)).toBe(true);

    // Removed from the workspace.
    await db.teamMember.update({ where: { id: mg.seat!.id }, data: { status: "invited" } });
    expect((await ch.say("yes")).text).toBe(SEAT_ENDED);
    expect(await ruleOn(price.id)).toBe(true);
    expect(await paused(c.user.id)).toBe(0);

    // A manager again: the same yes now runs, once.
    await db.teamMember.update({ where: { id: mg.seat!.id }, data: { role: "manager", status: "active" } });
    const yes = await ch.say("yes");
    expect(yes.text).toBe(pausedText("Price replies"));
    expect(yes.task!.status).toBe("completed");
    expect(await ruleOn(price.id)).toBe(false);
    expect(await paused(c.user.id)).toBe(1);
  }, 60_000);

  test("someone with no seat is refused, in the chat and at the tool", async () => {
    const c = await creator();
    const price = await rule(c, "Price replies");
    const gone = await mate(c, "manager", null, false);
    const { insightTools } = await import("../lib/agent/tools/insights");
    const { runOpsTool } = await import("../lib/agent/tools/posts");
    const asked = await chat(gone).say("Pause my auto-reply");
    expect(asked.text).toBe(SEAT_ENDED);
    expect(await waitingTasks(c.user.id)).toBe(0);
    const pause = insightTools.find((t) => t.name === "pause_auto_reply_rule")!;
    expect(await status(runOpsTool(pause, await tasks.whoOf(gone.session), { id: price.id, confirm: true }, NO_CTX))).toEqual({ status: 403, code: "ROLE", message: SEAT_ENDED });
    expect(await ruleOn(price.id)).toBe(true);
  }, 60_000);
});

describe("R1569 a task left in executing is closed by the sweep", () => {
  test("an Editor change and a lookup change that stopped part-way fail in words and give the agent task back; live work is left alone", async () => {
    const { sweepStuckTasks, stuckTaskText, STUCK_TASK_MS } = await import("../lib/agent/task-sweep");
    expect(STUCK_TASK_MS).toBe(10 * 60_000);
    const c = await creator();
    const conv = await engine.createConversation(c.user.id, c.user.id, "Gaps");
    const row = (intent: string, st: string, minutesAgo: number, more: Record<string, unknown> = {}) =>
      db.agentTask.create({ data: { ownerId: c.user.id, actorId: c.user.id, conversationId: conv.id, objective: "x", intent, status: st, entities: "{}", result: JSON.stringify({ list: null }), updatedAt: new Date(Date.now() - minutesAgo * 60_000), ...more } });
    const editor = await row("editor_captions", "executing", 11);
    const lookup = await row("insight_pause_auto_reply", "executing", 30);
    const fresh = await row("editor_export", "executing", 2);
    const withOperation = await row("editor_captions", "executing", 30, { operationId: `op-${c.t}` });
    const posts = await row("reschedule", "executing", 30);
    const waiting = await row("editor_captions", "awaiting_approval", 30);
    // The month's agent task the Editor change took at its yes.
    expect((await usage.reserveAgentRun(c.user.id, `task:${editor.id}`)).ok).toBe(true);
    expect((await usage.reserveAgentRun(c.user.id, `task:${fresh.id}`)).ok).toBe(true);
    expect(await monthlyTasks(c.user.id)).toBe(2);

    // Other tests' leftovers can be in the same batch, so it is run until it finds nothing.
    let closed = 0;
    for (let i = 0; i < 50; i++) {
      const n = (await sweepStuckTasks(new Date())).failed;
      closed += n;
      if (!n) break;
    }
    expect(closed).toBeGreaterThanOrEqual(2);

    const e = await taskRow(editor.id);
    expect(e.status).toBe("failed");
    expect(e.error).toBe(stuckTaskText("editor_captions"));
    expect(e.finishedAt).not.toBeNull();
    expect(JSON.parse(e.result!)).toEqual({ list: null, note: stuckTaskText("editor_captions"), onCard: true });
    const view = (await tasks.taskView(c.user.id, editor.id))!;
    expect(view.outcome).toBe(stuckTaskText("editor_captions"));
    expect(cardKind(view)).toBe("outcome");
    const l = await taskRow(lookup.id);
    expect(l.status).toBe("failed");
    expect(l.error).toBe(stuckTaskText("insight_pause_auto_reply"));
    expect(stuckTaskText("insight_pause_auto_reply")).toContain("Check Auto-replies");
    expect(stuckTaskText("editor_export")).toContain("It does not count as one of this month's agent tasks.");

    for (const t of [fresh, withOperation, posts]) expect((await taskRow(t.id)).status).toBe("executing");
    expect((await taskRow(waiting.id)).status).toBe("awaiting_approval");
    // The closed one's agent task is back; the one still running keeps its own.
    expect(await monthlyTasks(c.user.id)).toBe(1);
    const events = await db.agentEvent.findMany({ where: { ownerId: c.user.id, type: "task.failed" } });
    expect(events).toHaveLength(2);
    expect(events.every((x) => x.level === "warn")).toBe(true);

    // A second run finds nothing of this creator's, and a shorter wait can be asked for.
    await sweepStuckTasks(new Date());
    expect(await db.agentEvent.count({ where: { ownerId: c.user.id, type: "task.failed" } })).toBe(2);
    expect((await sweepStuckTasks(new Date(), { olderThanMs: 60_000 })).failed).toBeGreaterThanOrEqual(1);
    expect((await taskRow(fresh.id)).status).toBe("failed");
    expect(await monthlyTasks(c.user.id)).toBe(0);
  }, 60_000);

  test("the cron sweep runs it on the housekeeping slot and never fails over it", () => {
    const route = src("app/api/cron/sweep/route.ts");
    expect(route).toContain('if (plan.housekeeping) await import("@/lib/agent/task-sweep").then((m) => m.sweepStuckTasks(now)).catch((e) => console.error("[sweep] agent tasks", e));');
  });
});

describe("R1569 a question that only reads leaves a waiting change alone", () => {
  test("an Editor change keeps waiting through lookups, and the yes after them still runs it once", async () => {
    const c = await creator();
    await project(c, "Launch teaser");
    const k = kit({ generate_video_captions: () => ({ added: 7, language: "en", parts: 1 }) });
    const ch = chat(c, k.tools);
    const asked = await ch.say("Add captions to my project");
    expect(asked.task!.status).toBe("awaiting_approval");
    for (const q of ["How is my Clipper job going?", "Show my top posts this month", "How is my export going?", "Show my auto-replies"]) {
      const r = await ch.say(q);
      expect([q, r.task!.id === asked.task!.id, r.task!.status]).toEqual([q, false, "completed"]);
      expect([q, (await taskRow(asked.task!.id)).status]).toEqual([q, "awaiting_approval"]);
    }
    expect(k.of("generate_video_captions")).toEqual([]);
    const yes = await ch.say("yes");
    expect(yes.task!.id).toBe(asked.task!.id);
    expect(yes.task!.status).toBe("completed");
    expect(k.of("generate_video_captions")).toHaveLength(1);
    expect(await monthlyTasks(c.user.id)).toBe(1);
  }, 60_000);

  test("a preview of a change to posts keeps waiting through lookups; a new change still replaces it", async () => {
    const c = await creator();
    await post(c, 2, "scheduled", "Upcoming");
    await rule(c, "Price replies");
    const ch = chat(c, kit({}).tools);
    const asked = await ch.say("Unschedule all my scheduled posts on all dates");
    expect(asked.task!.status).toBe("awaiting_approval");
    expect(asked.task!.operationId).not.toBeNull();
    const operation = () => db.agentOperation.findUniqueOrThrow({ where: { id: asked.task!.operationId! } });
    expect((await operation()).status).toBe("preview");
    for (const q of ["Any new comments?", "How is my export going?", "When should I post on Instagram?"]) {
      const r = await ch.say(q);
      expect([q, r.task!.id === asked.task!.id]).toEqual([q, false]);
      expect([q, (await taskRow(asked.task!.id)).status, (await operation()).status]).toEqual([q, "awaiting_approval", "preview"]);
    }
    expect(cardKind((await tasks.taskView(c.user.id, asked.task!.id))!)).toBe("preview");

    const next = await ch.say("Pause my auto-reply");
    expect(next.task!.status).toBe("awaiting_approval");
    expect((await taskRow(asked.task!.id)).status).toBe("cancelled");
    expect((await operation()).status).toBe("superseded");
    expect(await waitingTasks(c.user.id)).toBe(1);
  }, 60_000);

  test("a lookup that asks which one sits in front of the waiting change; a new change clears both", async () => {
    const c = await creator();
    await project(c, "Launch teaser");
    await post(c, -2, "published", "Beach morning");
    await post(c, -1, "published", "Beach evening");
    await rule(c, "Price replies");
    const k = kit({ generate_video_captions: () => ({ added: 7, language: "en", parts: 1 }) });
    const ch = chat(c, k.tools);
    const captions = await ch.say("Add captions to my project");
    expect(captions.task!.status).toBe("awaiting_approval");
    const which = await ch.say("Show the numbers for my post about beach");
    expect(which.task!.status).toBe("awaiting_clarification");
    expect((await taskRow(captions.task!.id)).status).toBe("awaiting_approval");
    // The answer goes to the question, and the change is still there after it.
    const picked = await ch.say("Beach evening");
    expect(picked.task!.id).toBe(which.task!.id);
    expect(picked.task!.status).toBe("completed");
    expect((await taskRow(captions.task!.id)).status).toBe("awaiting_approval");

    const again = await ch.say("Show the numbers for my post about beach");
    expect(again.task!.status).toBe("awaiting_clarification");
    expect(await waitingTasks(c.user.id)).toBe(2);
    const pause = await ch.say("Pause my auto-reply");
    expect(pause.task!.status).toBe("awaiting_approval");
    expect((await taskRow(again.task!.id)).status).toBe("cancelled");
    expect((await taskRow(captions.task!.id)).status).toBe("cancelled");
    expect(await waitingTasks(c.user.id)).toBe(1);
    // The yes can only mean the newest one.
    await ch.say("yes");
    expect(k.of("generate_video_captions")).toEqual([]);
    expect(await paused(c.user.id)).toBe(1);
  }, 60_000);
});

describe("R1569 the Clipper, asked by someone limited to some accounts", () => {
  test("a source video filed under a workspace they can't enter is not named, as on the Clipper page", async () => {
    const c = await creator();
    const key = `client-${c.t}`;
    await db.brandProfile.create({ data: { ownerId: c.user.id, scopeKey: key, name: "Client two", objective: "sales", accountIds: JSON.stringify([c.yt.id]) } });
    const source = await file(c, "client-two-podcast.mp4");
    await db.media.update({ where: { id: source.id }, data: { workspaceKey: key } });
    await db.clipJob.create({ data: { ownerId: c.user.id, mediaId: source.id, status: "running", stage: "detect", progress: 0.5 } });

    const outside = await mate(c, "manager", [c.ig.id]);
    const theirs = await chat(outside).say("clipper status");
    expect(theirs.task!.intent).toBe("insight_clipper_status");
    expect(theirs.text).toStartWith("Your newest Clipper job.\nA video: running, 50% done");
    expect(JSON.stringify([theirs.text, theirs.task])).not.toContain("client-two-podcast");

    // The owner, and a member whose accounts include that workspace's, see the name.
    expect((await chat(c).say("clipper status")).text).toStartWith("Your newest Clipper job.\nclient-two-podcast.mp4: running, 50% done");
    const inside = await mate(c, "editor", [c.yt.id]);
    expect((await chat(inside).say("clipper status")).text).toStartWith("Your newest Clipper job.\nclient-two-podcast.mp4: running, 50% done");

    // Someone whose seat ended is not read to at all.
    const gone = await mate(c, "editor", [c.ig.id], false);
    const refused = await chat(gone).say("clipper status");
    expect(refused.text).toBe(SEAT_ENDED);
    expect((await chat(gone).say("Show my clips")).text).toBe(SEAT_ENDED);
    expect(JSON.stringify(refused.task)).not.toContain("client-two-podcast");
  }, 60_000);
});

describe("R1569 words a creator could be shown", () => {
  test("the Editor's tools say captions, not a screen's name", () => {
    expect(src("lib/agent/tools/editor.ts")).not.toContain("Caption Studio");
    expect(realTools.find((t) => t.name === "generate_video_captions")!.description).toContain("as captions are everywhere else");
    for (const t of realTools) expect(t.description).not.toMatch(/[\u2014\u2013]/);
  });
});

/* ------------------------------------------------------------------ R1569 second review */

describe("R1569 a refused ask changes nothing", () => {
  test("an editor's own waiting changes are still there after they are told they can't switch an auto-reply off", async () => {
    const c = await creator();
    await post(c, 2, "scheduled", "Upcoming");
    const price = await rule(c, "Price replies");
    const ed = await mate(c, "editor");
    const ch = chat(ed, kit({}).tools);
    const preview = await ch.say("Unschedule all my scheduled posts on all dates");
    expect(preview.task!.status).toBe("awaiting_approval");
    expect(preview.task!.actorId).toBe(ed.mate.id);
    const operation = () => db.agentOperation.findUniqueOrThrow({ where: { id: preview.task!.operationId! } });
    const tasksBefore = await db.agentTask.count({ where: { ownerId: c.user.id } });

    for (const q of ['Pause the auto-reply "Price replies"', "Pause my auto-reply", "Turn off the Price replies auto-reply"]) {
      const refused = await ch.say(q);
      expect([q, refused.text, refused.task]).toEqual([q, EDITORS, null]);
      expect([q, (await taskRow(preview.task!.id)).status, (await operation()).status]).toEqual([q, "awaiting_approval", "preview"]);
    }
    expect(await db.agentTask.count({ where: { ownerId: c.user.id } })).toBe(tasksBefore);
    expect(await lookups(c.user.id)).toBe(0);
    expect(cardKind((await tasks.taskView(c.user.id, preview.task!.id))!)).toBe("preview");
    expect(await ruleOn(price.id)).toBe(true);
  }, 60_000);

  test("a question waiting for an answer survives a refused ask too, and is still answered by name", async () => {
    const c = await creator();
    await post(c, -2, "published", "Beach morning");
    const evening = await post(c, -1, "published", "Beach evening");
    await numbers(evening.target.id, 700, 7);
    await rule(c, "Price replies");
    const ed = await mate(c, "editor");
    const ch = chat(ed);
    const which = await ch.say("Show the numbers for my post about beach");
    expect(which.task!.status).toBe("awaiting_clarification");
    expect((await ch.say("Pause my auto-reply")).text).toBe(EDITORS);
    expect((await taskRow(which.task!.id)).status).toBe("awaiting_clarification");
    const picked = await ch.say("Beach evening");
    expect(picked.task!.id).toBe(which.task!.id);
    expect(picked.task!.status).toBe("completed");
  }, 60_000);

  test("the refusal comes before the tool's task in both layers, and after the plan check", () => {
    for (const p of ["lib/agent/insight-task.ts", "lib/agent/editor-task.ts"]) {
      const s = src(p);
      const turn = s.slice(s.indexOf(p.includes("insight") ? "export async function insightTurn" : "export async function editorTurn"));
      const [allow, refusal, room, create] = ["await allow();", "if (no) return { taskId: null, text: no };", "await makeRoom(", "db.agentTask.create("].map((x) => turn.indexOf(x));
      expect([p, allow > 0, allow < refusal, refusal < room, room < create]).toEqual([p, true, true, true, true]);
      expect(turn).toContain(", who.actorId);");
    }
  });
});

describe("R1569 one person's new request never cancels what another person left waiting", () => {
  let makeRoom: typeof import("../lib/agent/task-waiting").makeRoom;
  beforeAll(async () => {
    ({ makeRoom } = await import("../lib/agent/task-waiting"));
  });

  /** One shared chat with an owner and an editor; `add` stores a task of either, newest last. */
  async function shared() {
    const c = await creator();
    const ed = await mate(c, "editor");
    const conv = await engine.createConversation(c.user.id, c.user.id, "Shared");
    let n = 0;
    const add = (by: "owner" | "editor", st: string, intent = "insight_pause_auto_reply") =>
      db.agentTask.create({ data: { ownerId: c.user.id, actorId: by === "owner" ? c.user.id : ed.mate.id, conversationId: conv.id, objective: "x", intent, status: st, entities: "{}", updatedAt: new Date(Date.now() - 60_000 + ++n * 1000) } });
    const state = async (...rows: { id: string }[]) => Promise.all(rows.map(async (r) => (await taskRow(r.id)).status));
    return { c, ed, conv, add, state, owner: c.user.id, editor: ed.mate.id };
  }

  test("a request that changes something: the asker's own waiting work goes, the other person's stays", async () => {
    const s = await shared();
    const ownOld = await s.add("owner", "awaiting_approval");
    const theirOld = await s.add("editor", "awaiting_approval");
    const ownRunning = await s.add("owner", "executing", "editor_export");
    const theirNewest = await s.add("editor", "awaiting_clarification");
    // The owner reaches every task, so the newest open one they see is the editor's.
    await makeRoom(s.owner, theirNewest, false, s.owner);
    expect(await s.state(ownOld, theirOld, ownRunning, theirNewest)).toEqual(["cancelled", "awaiting_approval", "executing", "awaiting_clarification"]);
    expect((await taskRow(ownOld.id)).finishedAt).not.toBeNull();

    // The editor's own request then clears the editor's two, and nothing of the owner's.
    const ownNew = await s.add("owner", "awaiting_approval");
    await makeRoom(s.owner, theirNewest, false, s.editor);
    expect(await s.state(theirOld, theirNewest, ownNew, ownRunning)).toEqual(["cancelled", "cancelled", "awaiting_approval", "executing"]);
  }, 60_000);

  test("a question that only reads: only the asker's own unanswered question goes", async () => {
    const s = await shared();
    const theirQuestion = await s.add("editor", "awaiting_clarification");
    await makeRoom(s.owner, theirQuestion, true, s.owner);
    expect(await s.state(theirQuestion)).toEqual(["awaiting_clarification"]);
    const ownChange = await s.add("owner", "awaiting_approval");
    const ownQuestion = await s.add("owner", "awaiting_clarification");
    await makeRoom(s.owner, ownQuestion, true, s.owner);
    expect(await s.state(theirQuestion, ownChange, ownQuestion)).toEqual(["awaiting_clarification", "awaiting_approval", "cancelled"]);
    await makeRoom(s.owner, ownChange, true, s.owner);
    expect(await s.state(ownChange)).toEqual(["awaiting_approval"]);
  }, 60_000);

  test("a task that is running is never touched, and an older change behind it still goes; no asker given means the task's own person", async () => {
    const s = await shared();
    const ownOld = await s.add("owner", "awaiting_approval");
    const ownRunning = await s.add("owner", "executing", "editor_export");
    await makeRoom(s.owner, ownRunning, false, s.owner);
    expect(await s.state(ownOld, ownRunning)).toEqual(["cancelled", "executing"]);

    const theirOld = await s.add("editor", "awaiting_approval");
    const theirNew = await s.add("editor", "awaiting_approval");
    const ownNew = await s.add("owner", "awaiting_approval");
    await makeRoom(s.owner, theirNew, false);
    expect(await s.state(theirOld, theirNew, ownNew)).toEqual(["cancelled", "cancelled", "awaiting_approval"]);
    // Nothing open: nothing to do. Another owner's id reaches nothing.
    await makeRoom(s.owner, null, false, s.owner);
    const other = await creator();
    await makeRoom(other.user.id, ownNew, false, s.owner);
    expect(await s.state(ownNew)).toEqual(["awaiting_approval"]);
  }, 60_000);

  test("in the chat: the owner's new change leaves the editor's waiting Editor change, replaces the owner's own preview, and each yes finds its own", async () => {
    const c = await creator();
    await post(c, 2, "scheduled", "Upcoming");
    await project(c, "Launch teaser");
    const price = await rule(c, "Price replies");
    const ed = await mate(c, "editor");
    const k = kit({ generate_video_captions: () => ({ added: 7, language: "en", parts: 1 }) });
    const conv = await engine.createConversation(c.user.id, c.user.id, "Shared");
    const owner = chat(c, k.tools, conv.id);
    const editor = chat(ed, k.tools, conv.id);

    const preview = await owner.say("Unschedule all my scheduled posts on all dates");
    expect(preview.task!.status).toBe("awaiting_approval");
    const operation = () => db.agentOperation.findUniqueOrThrow({ where: { id: preview.task!.operationId! } });
    const captions = await editor.say("Add captions to my project");
    expect(captions.task!.status).toBe("awaiting_approval");
    expect(captions.task!.actorId).toBe(ed.mate.id);
    // The editor's request did not reach the owner's preview.
    expect([(await taskRow(preview.task!.id)).status, (await operation()).status]).toEqual(["awaiting_approval", "preview"]);

    const pause = await owner.say("Pause my auto-reply");
    expect(pause.task!.status).toBe("awaiting_approval");
    expect((await taskRow(captions.task!.id)).status).toBe("awaiting_approval");
    expect([(await taskRow(preview.task!.id)).status, (await operation()).status]).toEqual(["cancelled", "superseded"]);

    const theirs = await editor.say("yes");
    expect(theirs.task!.id).toBe(captions.task!.id);
    expect(theirs.task!.status).toBe("completed");
    expect(k.of("generate_video_captions")).toHaveLength(1);
    expect(await ruleOn(price.id)).toBe(true);
    const mine = await owner.say("yes");
    expect(mine.task!.id).toBe(pause.task!.id);
    expect(mine.text).toBe(pausedText("Price replies"));
    expect(await ruleOn(price.id)).toBe(false);
    expect(k.of("generate_video_captions")).toHaveLength(1);
  }, 60_000);
});
