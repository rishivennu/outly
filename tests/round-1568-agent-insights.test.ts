/**
 * R1568 Outlly Agent 2.0: the tools that read numbers, the media library, the inbox, auto-replies and the Clipper
 * (lib/agent/tools/insights.ts). Each is run the way the task layer runs a tool (runOpsTool checks the input first)
 * against the test database: a creator sees their own rows and nobody else's, the read tools change nothing, and
 * the one tool that changes something does nothing until it is told the creator said yes.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let tasks: typeof import("../lib/agent/task");
let registry: typeof import("../lib/agent/registry");
let tools: typeof import("../lib/agent/tools/posts");
let encrypt: (s: string) => string;

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async () => {} };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  tasks = await import("../lib/agent/task");
  registry = await import("../lib/agent/registry");
  tools = await import("../lib/agent/tools/posts");
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const DAY = 24 * 3_600_000;
const CTX = { taskId: null, conversationId: null };
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const INSIGHT = ["get_top_performing_posts", "get_post_analytics", "get_best_posting_times", "list_media_assets", "search_media_assets", "list_comments", "list_auto_reply_rules", "pause_auto_reply_rule", "get_clipper_job_status", "list_generated_clips"];

async function creator() {
  const t = tag();
  const user = await db.user.create({ data: { name: `I${t}`, email: `r1568-insights-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1568-insights-${t}`, name: "Agent insights", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 20, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${t}`, username: "mayatube", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, yt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
const file = (c: Creator, name: string, mimeType = "video/mp4") => db.media.create({ data: { userId: c.user.id, originalFilename: name, storageKey: `r1568-insights/${c.t}-${++seq}`, mimeType, size: 10, status: "ready", createdAt: new Date(Date.now() + seq * 1000) } });
async function post(c: Creator, daysFromNow: number, status: "published" | "scheduled", title: string) {
  const media = await file(c, `${title.toLowerCase()}.mp4`);
  const at = new Date(Date.now() + daysFromNow * DAY);
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title, scheduledAt: at, publishedAt: status === "published" ? at : null } });
  const target = await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: `Caption of ${title}.`, platformStatus: status === "published" ? "published" : "pending", publishedAt: status === "published" ? at : null } });
  return { post: p, target };
}
const numbers = (targetId: string, views: number, likes = 0) => db.targetMetric.create({ data: { targetId, views, likes } });
const run = async <O = any>(c: Creator, name: string, input: unknown) => tools.runOpsTool<O>(registry.getOpsTool(name)!, await tasks.whoOf(c.session), input, CTX);
async function status(p: Promise<unknown>): Promise<{ status?: number; code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const h = e as { status?: number; code?: string; message: string };
    return { status: h.status, code: h.code, message: h.message };
  }
  throw new Error("expected a rejection");
}
/** Everything a read tool could have touched, as counts and the newest change time. */
const footprint = async (ownerId: string) => ({
  posts: await db.post.findMany({ where: { userId: ownerId }, orderBy: { id: "asc" }, select: { id: true, status: true, updatedAt: true } }),
  targets: await db.postTarget.findMany({ where: { post: { userId: ownerId } }, orderBy: { id: "asc" }, select: { id: true, caption: true, platformStatus: true } }),
  media: await db.media.count({ where: { userId: ownerId } }),
  rules: await db.commentRule.findMany({ where: { userId: ownerId }, orderBy: { id: "asc" }, select: { id: true, active: true } }),
  inbox: await db.agentInboxItem.findMany({ where: { ownerId }, orderBy: { id: "asc" }, select: { id: true, status: true } }),
  jobs: await db.clipJob.findMany({ where: { ownerId }, orderBy: { id: "asc" }, select: { id: true, status: true } }),
  events: await db.agentEvent.count({ where: { ownerId } }),
  tasks: await db.agentTask.count({ where: { ownerId } }),
  uses: await db.featureUse.count({ where: { userId: ownerId } }),
});

describe("R1568 insight tools: the registry", () => {
  test("ten tools, each says what it may do; only pausing an auto-reply changes anything, and it asks", () => {
    const all = registry.listOpsTools();
    for (const name of INSIGHT) {
      const t = registry.getOpsTool(name);
      expect(t, name).not.toBeNull();
      expect(all.some((x) => x.name === name), name).toBe(true);
      expect(t!.description.length, name).toBeGreaterThan(30);
      expect(t!.plan).toBe("agent");
      if (name === "pause_auto_reply_rule") expect(t).toMatchObject({ permission: "engagement:write", risk: "reversible", confirmation: "ask" });
      else {
        expect(t!.permission, name).toEndWith(":read");
        expect(t, name).toMatchObject({ risk: "read", confirmation: "none", idempotent: true });
      }
    }
    expect(new Set(all.map((t) => t.name)).size).toBe(all.length);
  });

  test("input is checked before a tool runs", async () => {
    const c = await creator();
    await expect(run(c, "get_post_analytics", {})).rejects.toThrow();
    await expect(run(c, "get_post_analytics", { id: "../etc" })).rejects.toThrow();
    await expect(run(c, "get_top_performing_posts", { limit: 500 })).rejects.toThrow();
    await expect(run(c, "search_media_assets", { query: "" })).rejects.toThrow();
    await expect(run(c, "list_comments", { status: "everything" })).rejects.toThrow();
  }, 60_000);
});

describe("R1568 insight tools: numbers", () => {
  test("top posts and one post's numbers come from what Outlly holds, for this creator only", async () => {
    const c = await creator();
    const other = await creator();
    const good = await post(c, -5, "published", "Good");
    const best = await post(c, -4, "published", "Best");
    const quiet = await post(c, -3, "published", "Quiet");
    const upcoming = await post(c, 2, "scheduled", "Upcoming");
    const theirs = await post(other, -2, "published", "Theirs");
    await numbers(good.target.id, 900, 50);
    await numbers(best.target.id, 5000, 10);
    await numbers(best.target.id, 7340, 5);
    await numbers(upcoming.target.id, 999_999);
    await numbers(theirs.target.id, 1_000_000);
    const before = await footprint(c.user.id);

    const top = await run(c, "get_top_performing_posts", {});
    expect(top.posts.map((p: { id: string }) => p.id)).toEqual([best.post.id, good.post.id]);
    expect(top.posts[0].numbers).toMatchObject({ views: 12_340, likes: 15 });
    expect(top).toMatchObject({ rankedBy: "views", looked: 3, measured: 2, truncated: false, notAllowed: 0, unknownAccounts: [] });
    expect((await run(c, "get_top_performing_posts", { limit: 1 })).posts.map((p: { id: string }) => p.id)).toEqual([best.post.id]);
    expect((await run(c, "get_top_performing_posts", { platforms: ["youtube"] })).posts).toEqual([]);
    // Nobody with numbers: nothing is ranked, and nothing is made up.
    expect(await run(await creator(), "get_top_performing_posts", {})).toMatchObject({ posts: [], rankedBy: null, looked: 0, measured: 0 });

    const one = await run(c, "get_post_analytics", { id: best.post.id });
    expect(one.post).toMatchObject({ id: best.post.id, title: "Best" });
    expect(one.total).toEqual({ views: 12_340, likes: 15, comments: 0, shares: 0, saves: 0 });
    expect(one.targets).toHaveLength(1);
    expect(one.targets[0]).toMatchObject({ platform: "instagram", status: "published", numbers: { views: 12_340, likes: 15 } });
    // A post with no numbers yet reads as zero; one that has not gone out has no numbers at all.
    expect((await run(c, "get_post_analytics", { id: quiet.post.id })).total.views).toBe(0);
    const notOut = await run(c, "get_post_analytics", { id: upcoming.post.id });
    expect(notOut.targets[0].numbers).toBeNull();
    expect(notOut.total.views).toBe(0);
    // Someone else's post is not there.
    expect(await run(c, "get_post_analytics", { id: theirs.post.id })).toEqual({ post: null, targets: [], total: { views: 0, likes: 0, comments: 0, shares: 0, saves: 0 } });

    expect(await footprint(c.user.id)).toEqual(before);
  }, 60_000);

  test("best times: no suggestion without enough of the creator's own posts, per connected platform", async () => {
    const c = await creator();
    await post(c, -2, "published", "Only one");
    const before = await footprint(c.user.id);
    const all = await run(c, "get_best_posting_times", {});
    expect(all.timezone).toBe("UTC");
    expect(all.platforms.map((p: { platform: string }) => p.platform).sort()).toEqual(["instagram", "youtube"]);
    for (const p of all.platforms) {
      expect(p.source, p.platform).toBe("none");
      expect(p.slots, p.platform).toEqual([]);
      expect(p.samples).toBeLessThan(p.needed);
    }
    const ig = await run(c, "get_best_posting_times", { platforms: ["instagram", "tiktok"] });
    expect(ig.platforms.map((p: { platform: string }) => p.platform)).toEqual(["instagram"]);
    expect(await footprint(c.user.id)).toEqual(before);
  }, 60_000);
});

describe("R1568 insight tools: the media library", () => {
  test("lists and searches this creator's files", async () => {
    const c = await creator();
    const other = await creator();
    await file(c, "beach-day.mp4");
    await file(c, "cover.jpg", "image/jpeg");
    await file(c, "launch-teaser.mp4");
    await file(other, "beach-secret.mp4");
    const before = await footprint(c.user.id);

    const all = await run(c, "list_media_assets", {});
    expect(all.files.map((f: { name: string }) => f.name)).toEqual(["launch-teaser.mp4", "cover.jpg", "beach-day.mp4"]);
    expect(all.next).toBeNull();
    expect(all.files[0]).toMatchObject({ kind: "video", usedIn: 0 });
    expect((await run(c, "list_media_assets", { kind: "image" })).files.map((f: { name: string }) => f.name)).toEqual(["cover.jpg"]);
    expect((await run(c, "search_media_assets", { query: "beach" })).files.map((f: { name: string }) => f.name)).toEqual(["beach-day.mp4"]);
    expect((await run(c, "search_media_assets", { query: "secret" })).files).toEqual([]);
    expect(await footprint(c.user.id)).toEqual(before);
  }, 60_000);
});

describe("R1568 insight tools: comments and auto-replies", () => {
  test("the inbox is read, never answered", async () => {
    const c = await creator();
    const other = await creator();
    const item = (o: Creator, id: string, text: string, st = "new") =>
      db.agentInboxItem.create({ data: { ownerId: o.user.id, accountId: o.ig.id, platform: "instagram", kind: "comment", itemId: id, status: st, incoming: encrypt(text), author: "fan_one", category: "question" } });
    await item(c, "c1", "How much is it?");
    await item(c, "c2", "Love this!", "replied");
    await item(other, "c3", "Not yours.");
    const before = await footprint(c.user.id);

    const all = await run(c, "list_comments", {});
    expect(all.items.map((i: { text: string }) => i.text).sort()).toEqual(["How much is it?", "Love this!"]);
    expect(all.items[0]).toMatchObject({ platform: "instagram", kind: "comment", author: "fan_one" });
    const fresh = await run(c, "list_comments", { status: "new" });
    expect(fresh.items.map((i: { text: string }) => i.text)).toEqual(["How much is it?"]);
    expect(await footprint(c.user.id)).toEqual(before);
  }, 60_000);

  test("pausing an auto-reply does nothing until the creator has said yes, and only to their own", async () => {
    const c = await creator();
    const other = await creator();
    const rule = (o: Creator, name: string, active = true) => db.commentRule.create({ data: { userId: o.user.id, socialAccountId: o.ig.id, name, postMode: "any", keywords: '["price"]', replies: '["Sent you a message."]', dmText: "Here is the link.", active } });
    const mine = await rule(c, "Price replies");
    const off = await rule(c, "Old giveaway", false);
    const theirs = await rule(other, "Their rule");

    const list = await run(c, "list_auto_reply_rules", {});
    expect(list.rules.map((r: { name: string }) => r.name).sort()).toEqual(["Old giveaway", "Price replies"]);
    expect(list.rules.find((r: { id: string }) => r.id === mine.id)).toMatchObject({ active: true, keywords: ["price"], matched: 0, sent: 0, failed: 0 });

    const before = await footprint(c.user.id);
    const asked = await run(c, "pause_auto_reply_rule", { id: mine.id });
    expect(asked).toMatchObject({ paused: false, already: false, needsConfirmation: true, rule: { id: mine.id, active: true } });
    expect(await run(c, "pause_auto_reply_rule", { id: mine.id, confirm: false })).toMatchObject({ paused: false, needsConfirmation: true });
    expect(await run(c, "pause_auto_reply_rule", { id: off.id, confirm: true })).toMatchObject({ paused: false, already: true, needsConfirmation: false });
    expect(await status(run(c, "pause_auto_reply_rule", { id: theirs.id, confirm: true }))).toMatchObject({ status: 404, code: "NOT_FOUND", message: "That auto-reply wasn't found." });
    expect(await footprint(c.user.id)).toEqual(before);

    const done = await run(c, "pause_auto_reply_rule", { id: mine.id, confirm: true });
    expect(done).toMatchObject({ paused: true, already: false, needsConfirmation: false, rule: { id: mine.id, active: false } });
    expect((await db.commentRule.findUniqueOrThrow({ where: { id: mine.id } })).active).toBe(false);
    expect((await db.commentRule.findUniqueOrThrow({ where: { id: theirs.id } })).active).toBe(true);
    const events = await db.agentEvent.findMany({ where: { ownerId: c.user.id, type: "auto_reply.paused" } });
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain("Here is the link");
    // The same call again changes nothing more.
    expect(await run(c, "pause_auto_reply_rule", { id: mine.id, confirm: true })).toMatchObject({ paused: false, already: true });
    expect(await db.agentEvent.count({ where: { ownerId: c.user.id, type: "auto_reply.paused" } })).toBe(1);
    // Nothing was deleted.
    expect(await db.commentRule.count({ where: { userId: c.user.id } })).toBe(2);
  }, 60_000);
});

describe("R1568 insight tools: the Clipper", () => {
  test("job status and clips for this creator; someone else's job is not there", async () => {
    const c = await creator();
    const other = await creator();
    const empty = await footprint(c.user.id);
    expect(await run(c, "get_clipper_job_status", {})).toEqual({ jobs: [] });
    expect(await run(c, "list_generated_clips", {})).toEqual({ jobId: null, clips: [] });
    expect(await footprint(c.user.id)).toEqual(empty);

    const src = await file(c, "podcast.mp4");
    const job = await db.clipJob.create({ data: { ownerId: c.user.id, mediaId: src.id, status: "running", stage: "detect", progress: 0.5 } });
    const failed = await db.clipJob.create({ data: { ownerId: c.user.id, mediaId: src.id, status: "failed", stage: "transcribe", error: "The video has no sound.", createdAt: new Date(Date.now() - 60_000) } });
    const theirs = await db.clipJob.create({ data: { ownerId: other.user.id, status: "running", stage: "detect" } });
    const before = await footprint(c.user.id);

    const all = await run(c, "get_clipper_job_status", {});
    expect(all.jobs.map((j: { id: string }) => j.id)).toEqual([job.id, failed.id]);
    expect(all.jobs[0]).toMatchObject({ status: "running", stage: "detect", progress: 0.5, source: "podcast.mp4", clips: { clips: 0, rendered: 0 } });
    expect((await run(c, "get_clipper_job_status", { status: "failed" })).jobs.map((j: { id: string; error: string }) => [j.id, j.error])).toEqual([[failed.id, "The video has no sound."]]);
    expect((await run(c, "get_clipper_job_status", { jobId: job.id })).jobs.map((j: { id: string }) => j.id)).toEqual([job.id]);
    expect((await status(run(c, "get_clipper_job_status", { jobId: theirs.id }))).status).toBe(404);
    expect((await status(run(c, "list_generated_clips", { jobId: theirs.id }))).status).toBe(404);
    expect(await run(c, "list_generated_clips", { jobId: job.id })).toEqual({ jobId: job.id, clips: [] });
    expect(await footprint(c.user.id)).toEqual(before);
  }, 60_000);
});
