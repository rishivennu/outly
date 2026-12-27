/**
 * R1595 lane B: written hashtags and captions through lib/agent/bulk.ts and the pipeline (services/bulk-pipeline.ts).
 * The writer is scripted here (no model). Checked in the database: preview rows, what the yes saved, what undo put back,
 * and that nothing else moved (verifyOutcome).
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as realAdapt from "../lib/ai/adapt";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const writer = { calls: [] as { text: string; platforms: string[] }[], tags: "#Studio #new" as string | null, fail: false };
mock.module("../lib/ai/adapt", () => ({
  ...realAdapt,
  adaptCaptions: async (input: { text: string; platforms: string[] }) => {
    writer.calls.push({ text: input.text, platforms: [...input.platforms] });
    if (writer.fail) return { core: input.text, items: [], source: "offline" };
    const items = input.platforms.map((p) => ({ platform: p, caption: `Written for ${p}`, description: `Described for ${p}`, title: `A title for ${p}`, hashtags: writer.tags ?? "", note: "" }));
    return { core: input.text, items, source: "ai" };
  },
}));

type Session = import("../lib/auth").SessionUser;
type Entities = import("../lib/agent/intent-core").Entities;
let db: typeof import("../lib/db").db;
let bulk: typeof import("../lib/agent/bulk");
let tasks: typeof import("../lib/agent/task");
let pipe: typeof import("../lib/agent/services/bulk-pipeline");
let readEntities: (v: unknown) => Entities;
let encrypt: (s: string) => string;
const jobs: { name: string; data: unknown }[] = [];

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async (name: string, data: unknown) => void jobs.push({ name, data }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  ({ readEntities } = await import("../lib/agent/task-core"));
  bulk = await import("../lib/agent/bulk");
  tasks = await import("../lib/agent/task");
  pipe = await import("../lib/agent/services/bulk-pipeline");
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const soon = (h: number) => new Date(Date.now() + DAY + h * HOUR);

async function creator() {
  const t = tag();
  const user = await db.user.create({ data: { name: `C${t}`, email: `r1595b-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1595b-${t}`, name: "Agent B", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 20, agentReplies: 5, aiDaily: 0 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const account = (platform: string, username: string) => db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${t}`, username, accessToken: encrypt("tok"), status: "connected" } });
  const ig = await account("instagram", "maya");
  const yt = await account("youtube", "mayatube");
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, yt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
type T = { caption?: string | null; description?: string | null; hashtags?: string; status?: string };
async function post(c: Creator, at: Date, o: { story?: string | null; title?: string | null; ig?: T | false; yt?: T | false; file?: string } = {}) {
  const n = ++seq;
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: o.file ?? `IMG_${5000 + n}.MOV`, storageKey: `r1595b/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status: "scheduled", title: o.title ?? null, story: o.story ?? null, scheduledAt: at } });
  if (o.ig !== false) await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: o.ig?.caption ?? "", hashtags: o.ig?.hashtags ?? "", platformStatus: o.ig?.status ?? "pending" } });
  if (o.yt !== false) await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: c.yt.id, description: o.yt?.description ?? "", hashtags: o.yt?.hashtags ?? "", platformStatus: o.yt?.status ?? "pending" } });
  return p;
}
const targets = (postId: string) => db.postTarget.findMany({ where: { postId }, orderBy: { platform: "asc" }, select: { platform: true, caption: true, description: true, hashtags: true, title: true } });
const rowsOf = (operationId: string) => db.agentOperationChange.findMany({ where: { operationId }, orderBy: { idx: "asc" } });
const ent = (o: Partial<Entities>) => readEntities({ statuses: ["scheduled"], allDates: true, ...o });
const HASHTAGS = () => ent({ action: "generate_hashtags" as Entities["action"] });
const CAPTIONS = () => ent({ action: "generate_captions", missingCaption: true });
const ctxOf = (c: Creator) => ({ ownerId: c.user.id, actorId: c.user.id, scope: null, pick: null });
const preview = (c: Creator, e: Entities) =>
  pipe.bulkPipeline.previewWith({ ctx: ctxOf(c), state: { objective: e.action === "generate_captions" ? "generate_missing_captions" : "generate_hashtags" }, autopilot: false } as never, { entities: e });

describe("R1595 hashtags the agent writes", () => {
  test("appended after the creator's own, never dropping one, deduped ignoring case; saved only after the yes; undo puts them back", async () => {
    writer.tags = "#Studio #new #KEEP";
    const c = await creator();
    const p = await post(c, soon(1), { story: "Our new studio is open for bookings.", ig: { caption: "A real caption about the studio", hashtags: "#keep #studio" }, yt: { description: "A long description of the studio", hashtags: "" } });
    const r = await preview(c, HASHTAGS());
    expect(r.operationId).not.toBe("");
    expect(r.empty).toBeNull();
    const rows = await rowsOf(r.operationId);
    const pend = rows.filter((x) => x.status === "pending").map((x) => `${x.platform}.${x.field}=${x.after}`).sort();
    expect(pend).toEqual(["instagram.hashtags=#keep #studio #new", "youtube.hashtags=#Studio #new #KEEP"]);
    expect(rows.some((x) => x.field !== "hashtags")).toBe(false);
    expect((await targets(p.id)).map((t) => t.hashtags)).toEqual(["#keep #studio", ""]);
    const op = await db.agentOperation.findUniqueOrThrow({ where: { id: r.operationId } });
    expect(op.summary).toContain("hashtags");
    expect(op.kind).toBe("generate_hashtags");

    const v = await pipe.bulkPipeline.apply(ctxOf(c), r.operationId, "corr");
    expect(v).toMatchObject({ status: "done", touched: 2, persisted: 2, unintended: [] });
    const after = await targets(p.id);
    expect(after.map((t) => t.hashtags)).toEqual(["#keep #studio #new", "#Studio #new #KEEP"]);
    // Only hashtags moved: the words are the creator's.
    expect(after.map((t) => [t.platform, t.caption, t.description])).toEqual([["instagram", "A real caption about the studio", null], ["youtube", null, "A long description of the studio"]]);

    const back = await pipe.bulkPipeline.undo(ctxOf(c), r.operationId, "corr");
    expect(back.unintended).toEqual([]);
    expect((await targets(p.id)).map((t) => t.hashtags)).toEqual(["#keep #studio", ""]);
  }, 60_000);

  test("nothing to read about a post: cannot_analyze, the writer is not asked, nothing is guessed", async () => {
    writer.tags = "#x";
    const c = await creator();
    const p = await post(c, soon(2), { title: "Studio tour", file: "studio-tour.mp4" });
    const w0 = writer.calls.length;
    const r = await preview(c, HASHTAGS());
    expect(writer.calls.length).toBe(w0);
    expect(r.empty).toBe("cannot_analyze");
    const rows = await rowsOf(r.operationId);
    expect(rows.filter((x) => x.postId === p.id).map((x) => x.code)).toEqual(["cannot_analyze"]);
    expect(rows.some((x) => x.status === "pending")).toBe(false);
  }, 60_000);

  test("a destination the agent may not manage is a blocked row, and the rest of the same post is still written", async () => {
    writer.tags = "#studio";
    const c = await creator();
    const p = await post(c, soon(3), { story: "Studio opening day." });
    const who = await tasks.whoOf(c.session);
    who.settings.permissions.accounts = [c.ig.id];
    const out = await bulk.buildPreview(who, { taskId: null, conversationId: null, entities: HASHTAGS() });
    expect(out.operationId).not.toBeNull();
    expect(out.toChange).toBe(1);
    const rows = await rowsOf(out.operationId!);
    expect(rows.map((x) => `${x.platform}:${x.status}:${x.code ?? ""}`).sort()).toEqual(["instagram:pending:", "youtube:skipped:blocked_agent_permission"]);
    expect(rows.every((x) => x.postId === p.id)).toBe(true);
  }, 60_000);
  test("verify names anything that moved besides the approved fields", async () => {
    writer.tags = "#night";
    const c = await creator();
    const p = await post(c, soon(9), { story: "Night shoot.", yt: false });
    const r = await preview(c, HASHTAGS());
    const ig = await db.postTarget.findFirstOrThrow({ where: { postId: p.id, platform: "instagram" } });
    await db.postTarget.update({ where: { id: ig.id }, data: { title: "Changed elsewhere" } });
    const v = await pipe.bulkPipeline.apply(ctxOf(c), r.operationId, "corr");
    expect(v.unintended).toEqual([`${p.id}:${ig.id}:title`]);
    expect(v.status).toBe("failed");
    expect(v.persisted).toBe(1);
  }, 60_000);
});

describe("R1595 captions the agent writes", () => {
  test("placeholders are rewritten (series tag kept), real captions are left alone, and a restricted other destination doesn't stop it", async () => {
    writer.fail = false;
    const c = await creator();
    const series = await post(c, soon(4), { story: "Lesson one: light from the side.", ig: { caption: "Part 1 of 10" }, yt: false });
    const named = await post(c, soon(5), { story: "The studio at night.", ig: { caption: "IMG_2041.mp4" }, yt: false });
    const real = await post(c, soon(6), { story: "Real one.", ig: { caption: "Come see the studio on Friday" }, yt: false });
    const mixed = await post(c, soon(7), { story: "Both places.", ig: { caption: "" }, yt: { description: "" } });
    const who = await tasks.whoOf(c.session);
    who.settings.permissions.accounts = [c.ig.id];
    const out = await bulk.buildPreview(who, { taskId: null, conversationId: null, entities: CAPTIONS() });
    const rows = await rowsOf(out.operationId!);
    const of = (id: string) => rows.filter((x) => x.postId === id);
    expect(of(series.id).find((x) => x.field === "caption")).toMatchObject({ status: "pending", after: "Part 1 of 10\n\nWritten for instagram" });
    expect(of(named.id).find((x) => x.field === "caption")).toMatchObject({ status: "pending", after: "Written for instagram" });
    expect(of(real.id)).toHaveLength(0);
    expect(of(mixed.id).find((x) => x.platform === "instagram" && x.field === "caption")!.status).toBe("pending");
    expect(of(mixed.id).find((x) => x.platform === "youtube")).toMatchObject({ status: "skipped", code: "blocked_agent_permission" });
    expect(out.toChange).toBe(3);
  }, 60_000);

  test("a writer that fails is a failed row, never 'nothing to change'", async () => {
    writer.fail = true;
    const c = await creator();
    await post(c, soon(8), { story: "Something to say.", yt: false });
    const r = await preview(c, CAPTIONS());
    writer.fail = false;
    const rows = await rowsOf(r.operationId);
    expect(rows.map((x) => x.code)).toEqual(["failed"]);
    expect(r.empty).toBe("generation_failed");
    expect(pipe.rowResult(rows[0])).toBe("failed");
  }, 60_000);
});

describe("R1595 REVIEW2 fixes", () => {
  test("S4: scheduled on Instagram means the Instagram destination is scheduled, not some other one", async () => {
    const c = await creator();
    const half = await post(c, soon(10), { story: "Half out.", ig: { caption: "Went out", status: "published" }, yt: { description: "", status: "pending" } });
    const both = await post(c, soon(11), { story: "Both waiting." });
    const posts = await import("../lib/agent/posts");
    const who = await tasks.whoOf(c.session);
    const ig = await posts.findPosts(who, { statuses: ["scheduled"], platforms: ["instagram"] });
    expect(ig.posts.map((p) => p.id)).toEqual([both.id]);
    const yt = await posts.findPosts(who, { statuses: ["scheduled"], platforms: ["youtube"] });
    expect(yt.posts.map((p) => p.id).sort()).toEqual([half.id, both.id].sort());
    const acct = await posts.findPosts(who, { statuses: ["scheduled"], accountIds: [c.ig.id] });
    expect(acct.posts.map((p) => p.id)).toEqual([both.id]);
  }, 60_000);

  test("S5: a hand edit on Instagram does not hide the file name still sitting in the YouTube description", async () => {
    const c = await creator();
    const p = await post(c, soon(12), { story: "Studio night.", ig: { caption: "Yes" }, yt: { description: "IMG_2041.mp4" } });
    await db.captionSignal.create({ data: { userId: c.user.id, postId: p.id, kind: "edited", finalText: "Yes" } });
    const out = await bulk.buildPreview(await tasks.whoOf(c.session), { taskId: null, conversationId: null, entities: CAPTIONS() });
    const rows = (await rowsOf(out.operationId!)).filter((x) => x.postId === p.id && x.status === "pending");
    expect(rows.map((x) => `${x.platform}.${x.field}`).sort()).toEqual(["youtube.description", "youtube.hashtags", "youtube.title"]);
  }, 60_000);

  test("S10: apply, undo and verify act only for the caller: another owner, or a member outside the accounts, gets nothing", async () => {
    writer.tags = "#scope";
    const c = await creator();
    const p = await post(c, soon(13), { story: "Scoped.", yt: false });
    const r = await preview(c, HASHTAGS());
    const stranger = await creator();
    const theirs = { ownerId: stranger.user.id, actorId: stranger.user.id, scope: null, pick: null };
    expect(await pipe.bulkPipeline.apply(theirs, r.operationId, "x")).toMatchObject({ status: "failed", unintended: ["operation_missing"] });
    expect(await pipe.bulkPipeline.verify(theirs, r.operationId)).toMatchObject({ unintended: ["operation_missing"] });
    // Someone acting in the owner's workspace with only the YouTube account, or who didn't start it, can't reach it.
    const member = { ownerId: c.user.id, actorId: c.user.id, scope: [c.yt.id], pick: null };
    expect(await pipe.bulkPipeline.apply(member, r.operationId, "x")).toMatchObject({ unintended: ["operation_missing"] });
    const other = { ownerId: c.user.id, actorId: stranger.user.id, scope: null, pick: null };
    expect(await pipe.bulkPipeline.undo(other, r.operationId, "x")).toMatchObject({ unintended: ["operation_missing"] });
    expect((await targets(p.id))[0].hashtags).toBe("");
    expect(await pipe.bulkPipeline.apply(ctxOf(c), r.operationId, "x")).toMatchObject({ status: "done", touched: 1 });
  }, 60_000);

  test("N9: in hashtags mode each destination gets its own reason", async () => {
    const c = await creator();
    const x = await db.socialAccount.create({ data: { userId: c.user.id, platform: "x", platformUserId: `mock-x-${c.t}`, username: "mayax", accessToken: encrypt("tok"), status: "connected" } });
    const p = await post(c, soon(14), { story: "On X.", ig: { caption: "Out already", status: "published" }, yt: false });
    await db.post.update({ where: { id: p.id }, data: { status: "publishing" } });
    await db.postTarget.create({ data: { postId: p.id, platform: "x", socialAccountId: x.id, caption: "Words on X", platformStatus: "pending" } });
    const out = await bulk.buildPreview(await tasks.whoOf(c.session), { taskId: null, conversationId: null, entities: HASHTAGS() });
    const rows = (await rowsOf(out.operationId!)).filter((r) => r.postId === p.id);
    expect(rows.map((r) => `${r.platform}:${r.code}`).sort()).toEqual(["instagram:already_publishing", "x:validation_failed"]);
    expect(rows.find((r) => r.platform === "instagram")!.reason).not.toContain("X keeps");
  }, 60_000);

  test("S2: underperforming posts are ranked by their stored numbers; with no numbers it says what is missing", async () => {
    const analytics = await import("../lib/agent/services/analytics");
    const { analyticsAskOf } = await import("../lib/agent/services/analytics-core");
    const ask = analyticsAskOf("Which of my posts are underperforming?");
    const c = await creator();
    const now = new Date();
    const views = [1000, 900, 800, 700, 100, 50];
    const ids: string[] = [];
    for (const [i, v] of views.entries()) {
      const pub = new Date(now.getTime() - (10 + i) * DAY);
      const p = await db.post.create({ data: { userId: c.user.id, status: "published", title: `Published ${i}`, scheduledAt: pub, publishedAt: pub } });
      const t = await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: "Out", platformStatus: "published", publishedAt: pub, metricsCheckedAt: now } });
      await db.targetMetric.create({ data: { targetId: t.id, capturedAt: new Date(pub.getTime() + 48 * HOUR), views: v } });
      ids.push(p.id);
    }
    const a = await analytics.analyticsAnswer(ctxOf(c), ask, { now });
    expect(a.empty).toBeNull();
    expect(a.looked).toBe(6);
    expect(a.lines.length).toBe(3);
    expect(a.lines.map((l) => l.id).sort()).toEqual([ids[3], ids[4], ids[5]].sort());
    expect(a.text.length).toBeGreaterThan(20);

    const bare = await creator();
    for (let i = 0; i < 3; i++) {
      const pub = new Date(now.getTime() - (5 + i) * DAY);
      const p = await db.post.create({ data: { userId: bare.user.id, status: "published", title: `No numbers ${i}`, scheduledAt: pub, publishedAt: pub } });
      await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: bare.ig.id, caption: "Out", platformStatus: "published", publishedAt: pub } });
    }
    const b = await analytics.analyticsAnswer(ctxOf(bare), ask, { now });
    expect(b.empty).toBe("no_numbers");
    expect(b.lines).toEqual([]);
    expect(b.text).toContain("no numbers in Outlly yet");
    const none = await analytics.analyticsAnswer(ctxOf(await creator()), ask, { now });
    expect(none.empty).toBe("no_posts");
  }, 60_000);
});
