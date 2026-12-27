/**
 * R1568 Outlly Agent 2.0: captions the agent writes, and a draft of the best post for another platform.
 * Each case goes through the engine (engine.sendMessage) against the test database. The caption writer is scripted
 * in this file only (no model is called); the numbers a post is ranked by are rows this file stores.
 * What is checked is the database: what was previewed, what was saved after the yes, what was charged, what undo put back.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as realAdapt from "../lib/ai/adapt";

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

// The caption writer. "ai": it writes; "offline": no model answered (the real writer's fallback); "real": the real one.
const writer = { mode: "ai" as "ai" | "offline" | "real", calls: [] as { text: string; platforms: string[]; seen?: string }[] };
const realAdaptCaptions = realAdapt.adaptCaptions;
const LONG = "x".repeat(2300);
mock.module("../lib/ai/adapt", () => ({
  ...realAdapt,
  adaptCaptions: async (input: { text: string; platforms: string[]; seen?: string }, opts: unknown) => {
    if (writer.mode === "real") return realAdaptCaptions(input as never, opts as never);
    writer.calls.push({ text: input.text, platforms: [...input.platforms], seen: input.seen });
    const items = input.platforms.map((p) => ({ platform: p, caption: input.text.includes("TOOLONG") ? LONG : `Written for ${p}: ${input.text}`, description: `Described for ${p}: ${input.text}`, title: `A title for ${p}`, hashtags: "#written #byagent", note: "" }));
    return { core: input.text, items, source: writer.mode === "ai" ? "ai" : "offline" };
  },
}));

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let bulk: typeof import("../lib/agent/bulk");
let encrypt: (s: string) => string;
const jobs: { name: string; data: unknown }[] = [];

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async (name: string, data: unknown) => void jobs.push({ name, data }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  bulk = await import("../lib/agent/bulk");
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const key = () => `k-${tag()}`;
const day = (days = 0, now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * DAY);

async function creator(o: { aiDaily?: number; tiktok?: boolean } = {}) {
  const t = tag();
  const user = await db.user.create({ data: { name: `C${t}`, email: `r1568-cap-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1568-cap-${t}`, name: "Agent captions", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 20, agentReplies: 5, aiDaily: o.aiDaily ?? 0 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const account = (platform: string, username: string) => db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${t}`, username, accessToken: encrypt("tok"), status: "connected" } });
  const ig = await account("instagram", "maya");
  const yt = await account("youtube", "mayatube");
  const tt = o.tiktok ? await account("tiktok", "mayatok") : null;
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, yt, tt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
type PostOpts = { status?: string; story?: string | null; title?: string | null; file?: string; only?: "instagram" | "youtube"; words?: string; tags?: string; ytTitle?: string | null };
/** A post with NO caption unless `words` is given. `story` is what the creator said about it. */
async function post(c: Creator, at: Date | null, o: PostOpts = {}) {
  const n = ++seq;
  const status = o.status ?? "scheduled";
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: o.file ?? `IMG_${4000 + n}.MOV`, storageKey: `r1568-cap/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title: o.title === undefined ? null : o.title, story: o.story ?? null, scheduledAt: at, publishedAt: status === "published" ? at : null } });
  const platformStatus = status === "published" ? "published" : "pending";
  const words = o.words ?? "";
  if (o.only !== "youtube") await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: words, hashtags: o.tags ?? "", platformStatus } });
  if (o.only !== "instagram") await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: c.yt.id, title: o.ytTitle === undefined ? null : o.ytTitle, description: words, hashtags: o.tags ?? "", platformStatus } });
  return p;
}
const snapshot = (ownerId: string) =>
  db.post.findMany({ where: { userId: ownerId }, orderBy: { id: "asc" }, select: { id: true, status: true, scheduledAt: true, title: true, targets: { orderBy: { id: "asc" }, select: { id: true, platform: true, socialAccountId: true, title: true, caption: true, description: true, hashtags: true, platformStatus: true } } } });
const ig = (postId: string) => db.postTarget.findFirstOrThrow({ where: { postId, platform: "instagram" } });
const yt = (postId: string) => db.postTarget.findFirstOrThrow({ where: { postId, platform: "youtube" } });
const send = (c: Creator, conversationId: string | null, text: string) => engine.sendMessage(c.session, conversationId, { text, clientKey: key() }, { budgetMs: 20_000 });
const aiUsed = async (ownerId: string) => (await db.aiUsage.findMany({ where: { userId: ownerId, kind: "ai" } })).reduce((n, u) => n + u.count, 0);
const rowsOf = (operationId: string) => db.agentOperationChange.findMany({ where: { operationId }, orderBy: { idx: "asc" } });
const taskRow = (id: string) => db.agentTask.findUniqueOrThrow({ where: { id } });
const SAY = "Write captions for all my posts with missing captions";

describe("R1568 captions the agent writes", () => {
  test("written from what each post says, shown as a preview, saved only after the yes, only into empty fields; undo empties them again", async () => {
    writer.mode = "ai";
    const c = await creator();
    const other = await creator();
    const told = await post(c, new Date(day(1).getTime() + 9 * HOUR), { story: "Our spring sale starts Friday. Everything is 20% off for one week." });
    const titled = await post(c, null, { status: "draft", title: "Behind the scenes", story: "Behind the scenes at the studio", only: "instagram", tags: "#keep" });
    const nameless = await post(c, new Date(day(2).getTime() + 9 * HOUR));
    const tooLong = await post(c, new Date(day(3).getTime() + 9 * HOUR), { story: "TOOLONG story about the launch", only: "instagram" });
    const full = await post(c, new Date(day(4).getTime() + 9 * HOUR), { story: "Has words", words: "Already written." });
    const sent = await post(c, new Date(day(-2).getTime()), { status: "published", story: "Went out with no caption" });
    const foreign = await post(other, new Date(day(1).getTime() + 9 * HOUR), { story: "Another creator's post" });
    const before = await snapshot(c.user.id);
    const foreignBefore = await snapshot(other.user.id);
    const w0 = writer.calls.length;
    const jobs0 = jobs.length;

    const r = await send(c, null, SAY);
    // R1598: the post with nothing to read is watched first (one analyze step) while the others wait in the preview.
    expect(r.run?.steps.map((x) => x.tool)).toEqual(["analyze_uploaded_video"]);
    const row = await taskRow(r.task!.id);
    expect(row.intent).toBe("generate_captions");
    expect(JSON.parse(row.plan!)).toEqual(["bulk_generate_captions", "approve", "apply", "verify"]);
    expect(row.status).toBe("awaiting_approval");
    // Scheduled posts and drafts with no caption: four. The one with a caption and the one that went out are not looked at.
    const op = r.task!.operation!;
    expect(op.counts).toMatchObject({ posts: 4, pending: 2, flagged: 1, skipped: 1 });
    // One AI request for each post there was something to write from, charged to the creator's allowance.
    expect(writer.calls.slice(w0).map((x) => x.text).sort()).toEqual(["Behind the scenes at the studio", "Our spring sale starts Friday. Everything is 20% off for one week.", "TOOLONG story about the launch"].sort());
    expect(writer.calls.slice(w0).find((x) => x.text.startsWith("Behind"))!.platforms).toEqual(["instagram"]);
    expect(await aiUsed(c.user.id)).toBe(3);
    expect(model.calls.length).toBe(0);
    expect(r.reply!.text).toContain("I found 4 posts");
    expect(r.reply!.text).toContain("with no caption");
    expect(r.reply!.text).toContain("on 2 of them? Nothing changes until you approve.");
    expect(r.reply!.text).toContain("Writing them used 3 AI requests.");
    // The preview holds the exact words; no post has them yet.
    const rows = await rowsOf(op.id);
    const of = (postId: string) => rows.filter((x) => x.postId === postId);
    expect(of(told.id).map((x) => `${x.platform}.${x.field}:${x.status}`).sort()).toEqual(["instagram.caption:pending", "instagram.hashtags:pending", "youtube.description:pending", "youtube.hashtags:pending", "youtube.title:pending"]);
    expect(of(titled.id).map((x) => `${x.platform}.${x.field}:${x.status}`)).toEqual(["instagram.caption:pending"]);
    expect(of(nameless.id)).toHaveLength(1);
    expect(of(nameless.id)[0]).toMatchObject({ status: "skipped", code: "cannot_analyze" });
    expect(of(nameless.id)[0].reason).toContain("so I didn't guess");
    expect(of(tooLong.id).every((x) => x.status === "flagged" && x.reason!.endsWith("Write this one by hand."))).toBe(true);
    expect(of(full.id)).toHaveLength(0);
    expect(of(sent.id)).toHaveLength(0);
    expect(rows.some((x) => x.postId === foreign.id)).toBe(false);
    expect(await snapshot(c.user.id)).toEqual(before);

    // Asking again for the same thing is the same preview: nothing is written or charged twice.
    const again = await send(c, r.task!.conversationId!, SAY);
    expect(again.task!.id).toBe(r.task!.id);
    expect(again.reply!.text).toContain("already written and waiting");
    expect(writer.calls.length).toBe(w0 + 3);
    expect(await aiUsed(c.user.id)).toBe(3);
    expect((await taskRow(r.task!.id)).status).toBe("awaiting_approval");

    const yes = await send(c, r.task!.conversationId!, "yes");
    expect(yes.task!.status).toBe("completed");
    expect(yes.reply!.text).toContain("2 posts updated");
    expect(yes.reply!.text).toContain("You can undo this.");
    // The yes saves what the preview showed. The writer is not asked again.
    expect(writer.calls.length).toBe(w0 + 3);
    expect(await aiUsed(c.user.id)).toBe(3);
    expect(await ig(told.id)).toMatchObject({ caption: "Written for instagram: Our spring sale starts Friday. Everything is 20% off for one week.", hashtags: "#written #byagent" });
    expect(await yt(told.id)).toMatchObject({ description: "Described for youtube: Our spring sale starts Friday. Everything is 20% off for one week.", title: "A title for youtube", hashtags: "#written #byagent" });
    // Hashtags the creator already wrote are kept.
    expect(await ig(titled.id)).toMatchObject({ caption: "Written for instagram: Behind the scenes at the studio", hashtags: "#keep" });
    // Skipped, flagged, already written, already out and someone else's: not a character.
    const after = await snapshot(c.user.id);
    for (const p of [nameless, tooLong, full, sent]) expect(after.find((x) => x.id === p.id)).toEqual(before.find((x) => x.id === p.id)!);
    expect(await snapshot(other.user.id)).toEqual(foreignBefore);
    // No time moved and nothing was queued: a draft stays a draft.
    expect(jobs.length).toBe(jobs0);
    expect((await db.post.findUniqueOrThrow({ where: { id: titled.id } })).status).toBe("draft");

    const back = await tasks.undoTask(c.session, r.task!.id, null);
    expect(back.operation!.undo).toMatchObject({ undone: 2, conflicts: 0, skipped: 0 });
    expect(await snapshot(c.user.id)).toEqual(before);
  }, 90_000);

  test("no model answered: nothing is made up, the AI request is given back, and there is nothing to approve", async () => {
    writer.mode = "offline";
    const c = await creator();
    const p = await post(c, new Date(day(1).getTime() + 9 * HOUR), { story: "A post about our new studio." });
    const before = await snapshot(c.user.id);
    const r = await send(c, null, SAY);
    writer.mode = "ai";
    expect(r.task!.status).toBe("completed");
    expect(r.reply!.text).toBe("I found 1 post with no caption, but couldn't write it. The writer couldn't come up with a caption for this one. Ask again in a moment.");
    expect(await aiUsed(c.user.id)).toBe(0);
    expect((await ig(p.id)).caption).toBe("");
    expect(await snapshot(c.user.id)).toEqual(before);
    // A yes after that has nothing to run.
    const yes = await send(c, r.task!.conversationId!, "yes");
    expect(await snapshot(c.user.id)).toEqual(before);
    expect(yes.reply!.text).not.toContain("updated");
  }, 60_000);

  test("the plan's AI allowance: what fits is written, the rest is named, and nothing goes over", async () => {
    writer.mode = "ai";
    const c = await creator({ aiDaily: 1 });
    await post(c, new Date(day(1).getTime() + 9 * HOUR), { story: "First post about the sale.", only: "instagram" });
    await post(c, new Date(day(2).getTime() + 9 * HOUR), { story: "Second post about the sale.", only: "instagram" });
    await post(c, new Date(day(3).getTime() + 9 * HOUR), { story: "Third post about the sale.", only: "instagram" });
    const w0 = writer.calls.length;
    const r = await send(c, null, SAY);
    expect(writer.calls.length).toBe(w0 + 1);
    expect(await aiUsed(c.user.id)).toBe(1);
    expect(r.task!.status).toBe("awaiting_approval");
    expect(r.task!.operation!.counts).toMatchObject({ posts: 3, pending: 1 });
    expect(r.reply!.text).toContain("Writing them used 1 AI request.");
    expect(r.reply!.text).toContain("2 more posts still need a caption.");
  }, 60_000);

  test("twelve at a time: a bigger set is written in rounds, and the reply says so", async () => {
    writer.mode = "ai";
    const c = await creator();
    for (let i = 0; i < bulk.GEN_MAX + 2; i++) await post(c, new Date(day(1).getTime() + i * HOUR), { story: `Post number ${i} about the sale.`, only: "instagram" });
    const w0 = writer.calls.length;
    const r = await send(c, null, SAY);
    expect(bulk.GEN_MAX).toBe(12);
    expect(writer.calls.length).toBe(w0 + 12);
    expect(await aiUsed(c.user.id)).toBe(12);
    expect(r.task!.operation!.counts).toMatchObject({ posts: 14, pending: 12 });
    expect(r.reply!.text).toContain("2 more posts still need a caption: I write 12 at a time. Approve these, then ask again for the rest.");
    // After the yes, asking again writes the two that are left.
    const yes = await send(c, r.task!.conversationId!, "yes");
    expect(yes.task!.status).toBe("completed");
    const rest = await send(c, r.task!.conversationId!, SAY);
    expect(rest.task!.id).not.toBe(r.task!.id);
    expect(writer.calls.length).toBe(w0 + 14);
    expect(rest.task!.operation!.counts).toMatchObject({ posts: 2, pending: 2 });
  }, 90_000);

  test("what a caption is written from: the creator's words only; a title or a file name is never a source", async () => {
    const caps = await import("../lib/agent/captions");
    expect(caps.wordsOfFilename("spring-sale-teaser.mp4")).toBe("spring sale teaser");
    for (const f of ["IMG_4032.MOV", "VID_20261221.mp4", "untitled.mp4", "a.mp4", "Screen Recording 2026-12-21.mov", "20261221_101500.mp4", null]) expect(caps.wordsOfFilename(f), String(f)).toBe("");
    const c = await creator();
    const told = await post(c, null, { status: "draft", story: "The story", title: "The title" });
    const titled = await post(c, null, { status: "draft", title: "Only a title" });
    const named = await post(c, null, { status: "draft", file: "spring-sale-teaser.mp4" });
    const bare = await post(c, null, { status: "draft" });
    const other = await creator();
    const foreign = await post(other, null, { status: "draft", story: "Not yours" });
    const src = await caps.captionSources(c.user.id, [told.id, titled.id, named.id, bare.id, foreign.id]);
    expect(src.get(told.id)!.text).toBe("The story");
    expect(src.has(titled.id)).toBe(false);
    expect(src.has(named.id)).toBe(false);
    expect(src.has(bare.id)).toBe(false);
    expect(src.has(foreign.id)).toBe(false);
  }, 60_000);
});

describe("R1568 the best post as a draft for another platform", () => {
  const numbers = (targetId: string, views: number, likes = 0) => db.targetMetric.create({ data: { targetId, views, likes } });

  test("best by the stored numbers; asks which platform when two could take it; makes ONE draft after the yes and publishes nothing", async () => {
    const c = await creator({ tiktok: true });
    const good = await post(c, new Date(day(-5).getTime()), { status: "published", only: "instagram", words: "The good one.", title: "Good" });
    const best = await post(c, new Date(day(-4).getTime()), { status: "published", only: "instagram", words: "The best one.", title: "Best" });
    const unmeasured = await post(c, new Date(day(-3).getTime()), { status: "published", only: "instagram", words: "No numbers yet." });
    const upcoming = await post(c, new Date(day(2).getTime()), { only: "instagram", words: "Not out yet." });
    await numbers((await ig(good.id)).id, 900, 50);
    // Increases over time: 5,000 then 7,340 more. A correction below zero is not counted.
    await numbers((await ig(best.id)).id, 5000, 10);
    await numbers((await ig(best.id)).id, 7340, 5);
    await numbers((await ig(best.id)).id, -200);
    // A scheduled post with numbers (it can't have any) is never "the best": only published posts are looked at.
    await numbers((await ig(upcoming.id)).id, 999_999);
    const before = await snapshot(c.user.id);
    const jobs0 = jobs.length;
    const p0 = planner.calls.length;

    const r = await send(c, null, "Find my best-performing video and prepare a draft for another platform.");
    expect(r.run).toBeNull();
    expect(planner.calls.length).toBe(p0);
    const row = await taskRow(r.task!.id);
    expect(row.intent).toBe("repurpose_best");
    expect(row.status).toBe("awaiting_clarification");
    expect(r.reply!.text).toBe("Your best video has 12,340 views, the most of 2 published videos with numbers. Which platform should the draft be for?");
    expect(JSON.parse(row.replies!)).toEqual(["YouTube", "TikTok"]);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id } })).toBe(0);

    const a = await send(c, r.task!.conversationId!, "YouTube");
    expect(a.task!.id).toBe(r.task!.id);
    expect(a.task!.status).toBe("awaiting_approval");
    expect(a.reply!.text).toContain("Make a draft of it for YouTube? It stays a draft: nothing is published or scheduled.");
    const op = a.task!.operation!;
    const rows = await rowsOf(op.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ postId: best.id, platform: "youtube", accountId: c.yt.id, field: "draft", status: "pending" });
    // A preview: no draft yet.
    expect(await snapshot(c.user.id)).toEqual(before);

    const yes = await send(c, r.task!.conversationId!, "yes");
    expect(yes.task!.status).toBe("completed");
    const after = await snapshot(c.user.id);
    expect(after).toHaveLength(before.length + 1);
    const made = after.find((p) => !before.some((b) => b.id === p.id))!;
    expect(made.status).toBe("draft");
    expect(made.scheduledAt).toBeNull();
    expect(made.targets.map((t) => [t.platform, t.socialAccountId, t.platformStatus])).toEqual([["youtube", c.yt.id, "pending"]]);
    // The original and every other post: untouched. Nothing was queued to publish.
    for (const b of before) expect(after.find((p) => p.id === b.id)).toEqual(b);
    expect(jobs.length).toBe(jobs0);
    expect((await rowsOf(op.id))[0]).toMatchObject({ status: "applied", after: `Draft made. Open it at /create?post=${made.id}` });
    expect(await db.republishLink.count({ where: { ownerId: c.user.id, sourcePostId: best.id, newPostId: made.id } })).toBe(1);

    // A second yes makes no second draft.
    await send(c, r.task!.conversationId!, "yes");
    expect(await db.post.count({ where: { userId: c.user.id } })).toBe(before.length + 1);
    // Undo says where the draft is: the agent deletes nothing.
    await expect(tasks.undoTask(c.session, r.task!.id, null)).rejects.toMatchObject({ status: 409, code: "NOT_UNDOABLE", message: "The draft is in Content under Drafts. Delete it there if you don't want it." });
    expect(await db.post.count({ where: { userId: c.user.id } })).toBe(before.length + 1);
    void unmeasured;
  }, 90_000);

  test("a platform named in the request is not asked for again, and one that already has the post is refused plainly", async () => {
    const c = await creator({ tiktok: true });
    const best = await post(c, new Date(day(-4).getTime()), { status: "published", words: "On Instagram and YouTube.", title: "Both" });
    await numbers((await ig(best.id)).id, 100);
    const named = await send(c, null, "Repurpose my best video for TikTok");
    expect(named.task!.status).toBe("awaiting_approval");
    expect(named.reply!.text).toContain("Your best video has 100 views.");
    expect(named.reply!.text).toContain("Make a draft of it for TikTok?");
    expect((await rowsOf(named.task!.operation!.id)).map((x) => x.accountId)).toEqual([c.tt!.id]);

    const taken = await send(c, null, "Repurpose my best video for YouTube");
    expect(taken.task!.status).toBe("completed");
    expect(taken.reply!.text).toContain("No connected account you named can take it, or it is already there.");
    expect(await db.post.count({ where: { userId: c.user.id } })).toBe(1);
  }, 60_000);

  test("published posts with no numbers: the agent says it can't tell which did best", async () => {
    const c = await creator();
    await post(c, new Date(day(-4).getTime()), { status: "published", words: "Out, not measured yet." });
    const r = await send(c, null, "Find my best-performing video and prepare a draft for another platform.");
    expect(r.task!.status).toBe("completed");
    expect(r.reply!.text).toBe("None of your published videos has numbers yet, so I can't tell which one did best. Numbers show up a few hours after a post goes out.");
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id } })).toBe(0);
    expect(await db.post.count({ where: { userId: c.user.id } })).toBe(1);
  }, 60_000);

  test("another creator's numbers never count", async () => {
    const c = await creator();
    const other = await creator();
    const mine = await post(c, new Date(day(-4).getTime()), { status: "published", only: "instagram", words: "Mine." });
    const theirs = await post(other, new Date(day(-4).getTime()), { status: "published", only: "instagram", words: "Theirs." });
    await numbers((await ig(mine.id)).id, 10);
    await numbers((await ig(theirs.id)).id, 1_000_000);
    const r = await send(c, null, "Repurpose my best video for YouTube");
    expect(r.reply!.text).toContain("Your best video has 10 views.");
    expect((await rowsOf(r.task!.operation!.id)).map((x) => x.postId)).toEqual([mine.id]);
  }, 60_000);
});
