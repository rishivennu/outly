/**
 * R1565 Outlly Agent 2.0: every registered tool for existing posts, run once against the test database. A tool is
 * only allowed in the registry when it really works, so this file calls each of them through its own contract
 * (runOpsTool checks the input first): the read tools return the creator's posts and nobody else's, and each change
 * tool stores a preview that changes nothing, then does exactly what it says once approved.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let tasks: typeof import("../lib/agent/task");
let bulk: typeof import("../lib/agent/bulk");
let registry: typeof import("../lib/agent/registry");
let tools: typeof import("../lib/agent/tools/posts");
let encrypt: (s: string) => string;
const jobs: { name: string }[] = [];

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async (name: string) => void jobs.push({ name }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  tasks = await import("../lib/agent/task");
  bulk = await import("../lib/agent/bulk");
  registry = await import("../lib/agent/registry");
  tools = await import("../lib/agent/tools/posts");
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const ALL = ["scheduled", "draft", "published", "failed"];

async function creator() {
  const t = tag();
  const user = await db.user.create({ data: { name: `T${t}`, email: `r1565-tools-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1565-tools-${t}`, name: "Agent tools", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 50, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${t}`, username: "mayatube", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, yt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
async function post(c: Creator, at: Date | null, o: { status?: string; words?: string; batch?: string } = {}) {
  const n = ++seq;
  const status = o.status ?? "scheduled";
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `clip-${n}.mp4`, storageKey: `r1565-tools/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title: `Post ${n}`, scheduledAt: at, publishedAt: status === "published" ? at : null, ...(o.batch ? { batchId: `b-${c.t}`, batchName: o.batch } : {}) } });
  const words = o.words ?? `Caption of post ${n}.`;
  const platformStatus = status === "published" ? "published" : status === "failed" ? "failed" : "pending";
  const fail = status === "failed" ? { errorCode: "PLATFORM_ERROR", errorMessage: "The platform did not answer." } : {};
  await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: words, hashtags: "#one #two", platformStatus, ...fail } });
  await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: c.yt.id, title: `Title ${n}`, description: words, hashtags: "#one #two", platformStatus, ...fail } });
  return p;
}
/** Three scheduled (two in the batch "Launch", one about pineapples), a draft, a published and a failed post. */
async function library(c: Creator) {
  const soon = (d: number) => new Date(Date.now() + d * DAY + HOUR);
  const s1 = await post(c, soon(1), { batch: "Launch" });
  const s2 = await post(c, soon(2), { batch: "Launch" });
  const s3 = await post(c, soon(3), { words: "A caption about pineapple season." });
  const draft = await post(c, null, { status: "draft" });
  const published = await post(c, new Date(Date.now() - 2 * DAY), { status: "published" });
  const failed = await post(c, new Date(Date.now() - DAY), { status: "failed" });
  return { s1, s2, s3, draft, published, failed, scheduled: [s1, s2, s3], all: [s1, s2, s3, draft, published, failed] };
}
const snapshot = (userId: string) =>
  db.post.findMany({ where: { userId }, select: { id: true, status: true, scheduledAt: true, title: true, targets: { select: { id: true, platform: true, title: true, caption: true, description: true, hashtags: true, platformStatus: true }, orderBy: { platform: "asc" } } }, orderBy: { id: "asc" } });
const ig = (postId: string) => db.postTarget.findFirstOrThrow({ where: { postId, platform: "instagram" } });
const yt = (postId: string) => db.postTarget.findFirstOrThrow({ where: { postId, platform: "youtube" } });
const CTX = { taskId: null, conversationId: null };
type ListOut = { lines: { id: string }[]; total: number; truncated: boolean; notAllowed: number };
type PreviewOut = { operationId: string | null; posts: number; toChange: number };
const run = async <O>(c: Creator, name: string, input: unknown) => tools.runOpsTool<O>(registry.getOpsTool(name)!, await tasks.whoOf(c.session), input, CTX);
const ids = (o: ListOut) => o.lines.map((l) => l.id).sort();
const sorted = (ps: { id: string }[]) => ps.map((p) => p.id).sort();

/** Preview, check nothing moved, approve, run to the end. Returns the finished operation. */
async function apply(c: Creator, name: string, input: unknown, want: { posts: number }) {
  const before = JSON.stringify(await snapshot(c.user.id));
  const p = await run<PreviewOut>(c, name, input);
  expect(p.posts, `${name} posts`).toBe(want.posts);
  expect(p.toChange, `${name} toChange`).toBeGreaterThan(0);
  expect(p.operationId, `${name} operation`).not.toBeNull();
  expect(JSON.stringify(await snapshot(c.user.id)), `${name} changes nothing before approval`).toBe(before);
  const who = await tasks.whoOf(c.session);
  await bulk.approveOperation(who, p.operationId!, { confirmed: true });
  const op = await bulk.runOperation(c.user.id, p.operationId!, { budgetMs: 20_000 });
  expect(op!.status, `${name} finished`).toBe("completed");
  expect(op!.failed, `${name} failed rows`).toBe(0);
  return { op: op!, who };
}

describe("R1565 tools: the registry", () => {
  test("45 tools (R1568: 24 for posts, R1595: +1 bulk_generate_hashtags, R1628: +1 that rewrites captions, 10 that read numbers, media, comments, rules and clips; R1574: one that explains how posts perform; R1588: 8 for the calendar), each with a whole contract, and no two with one name", () => {
    const all = registry.listOpsTools();
    expect(all.length).toBe(45);
    expect(new Set(all.map((t) => t.name)).size).toBe(45);
    for (const t of all) {
      expect(t.name).toMatch(/^[a-z][a-z_]+$/);
      expect(t.description.length, t.name).toBeGreaterThan(4);
      expect(typeof t.input.safeParse, t.name).toBe("function");
      expect(typeof t.output.safeParse, t.name).toBe("function");
      expect(t.plan).toBe("agent");
      expect(["read", "reversible", "high"]).toContain(t.risk);
      // A tool that can change a post always goes through a preview; one that changes a reply rule asks first; a
      // tool that only reads never asks. R1588: putting a schedule change back asks first (it undoes a change that
      // was already approved, so there is no new preview to show).
      expect(t.confirmation, t.name).toBe(t.name === "rollback_schedule_changes" ? "ask" : t.permission === "posts:write" ? "preview" : t.permission === "engagement:write" ? "ask" : "none");
      expect(t.risk === "read", t.name).toBe(t.permission.endsWith(":read"));
      expect(registry.getOpsTool(t.name)).toBe(t);
    }
    expect(registry.getOpsTool("bulk_retry_failed_publish")!.risk).toBe("high");
    expect(registry.getOpsTool("delete_posts")).toBeNull();
    expect(registry.getOpsTool("publish_now")).toBeNull();
  });
  test("input that does not fit a tool's contract is refused before the tool runs", async () => {
    const c = await creator();
    await library(c);
    const before = JSON.stringify(await snapshot(c.user.id));
    await expect(run(c, "bulk_append_caption_text", { statuses: ["scheduled"] })).rejects.toMatchObject({ status: 422, code: "BAD_TOOL_INPUT" });
    await expect(run(c, "list_posts", { statuses: ["everything"] })).rejects.toMatchObject({ status: 422, code: "BAD_TOOL_INPUT" });
    // A date that is words, not a resolved time (what a model would write), is not accepted.
    await expect(run(c, "list_scheduled_posts", { range: { from: "tomorrow", to: "next week", label: "x" } })).rejects.toMatchObject({ status: 422, code: "BAD_TOOL_INPUT" });
    await expect(run(c, "get_post", { id: "../../etc" })).rejects.toMatchObject({ status: 422, code: "BAD_TOOL_INPUT" });
    expect(JSON.stringify(await snapshot(c.user.id))).toBe(before);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id } })).toBe(0);
  }, 60_000);
});

describe("R1565 tools: reading", () => {
  test("each list tool returns the creator's posts of that kind and never another creator's", async () => {
    const c = await creator();
    const other = await creator();
    const mine = await library(c);
    const theirs = await library(other);
    const foreign = new Set(theirs.all.map((p) => p.id));
    const before = JSON.stringify(await snapshot(c.user.id));

    const cases: [string, unknown, { id: string }[]][] = [
      ["list_posts", { statuses: ALL }, mine.all],
      ["list_scheduled_posts", {}, mine.scheduled],
      ["list_drafts", {}, [mine.draft]],
      ["list_published_posts", {}, [mine.published]],
      ["list_failed_posts", {}, [mine.failed]],
      ["list_posts_by_batch", { statuses: ALL, batch: "Launch" }, [mine.s1, mine.s2]],
      ["search_posts", { statuses: ALL, query: "pineapple" }, [mine.s3]],
      ["get_calendar", { range: { from: new Date(Date.now()).toISOString(), to: new Date(Date.now() + 2 * DAY + 2 * HOUR).toISOString(), label: "The next two days" } }, [mine.s1, mine.s2]],
      ["get_upcoming_posts", {}, mine.scheduled],
    ];
    for (const [name, input, want] of cases) {
      const out = await run<ListOut>(c, name, input);
      expect(ids(out), name).toEqual(sorted(want));
      expect(out.total, name).toBe(want.length);
      expect(out.truncated, name).toBe(false);
      for (const l of out.lines) expect(foreign.has(l.id), name).toBe(false);
    }
    // "The next two": a limit takes the soonest.
    const next = await run<ListOut>(c, "get_upcoming_posts", { limit: 2 });
    expect(next.lines.map((l) => l.id)).toEqual([mine.s1.id, mine.s2.id]);

    expect((await run<{ post: { id: string } | null }>(c, "get_post", { id: mine.s1.id })).post?.id).toBe(mine.s1.id);
    expect((await run<{ post: unknown }>(c, "get_post", { id: theirs.s1.id })).post).toBeNull();

    // Reading stores nothing and changes nothing.
    expect(JSON.stringify(await snapshot(c.user.id))).toBe(before);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id } })).toBe(0);
  }, 90_000);

  test("validate_schedule checks a time with the Calendar's rules and changes nothing", async () => {
    const c = await creator();
    const other = await creator();
    const mine = await library(c);
    const theirs = await library(other);
    const before = JSON.stringify(await snapshot(c.user.id));
    const past = await run<{ ok: boolean; problem: string | null }>(c, "validate_schedule", { postId: mine.s1.id, at: new Date(Date.now() - HOUR).toISOString() });
    expect(past).toEqual({ ok: false, problem: "That time has already passed. Pick a later one." });
    const free = await run<{ ok: boolean; problem: string | null }>(c, "validate_schedule", { postId: mine.s1.id, at: new Date(Date.now() + 9 * DAY).toISOString() });
    expect(free).toEqual({ ok: true, problem: null });
    await expect(run(c, "validate_schedule", { postId: theirs.s1.id, at: new Date(Date.now() + 9 * DAY).toISOString() })).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(JSON.stringify(await snapshot(c.user.id))).toBe(before);
  }, 60_000);
});

describe("R1565 tools: changing", () => {
  test("prepend, replace, whole caption: each does what it says on every destination, once, and undo puts it back", async () => {
    const c = await creator();
    const other = await creator();
    const mine = await library(c);
    await library(other);
    const otherBefore = JSON.stringify(await snapshot(other.user.id));
    const start = await snapshot(c.user.id);
    const scope = { statuses: ["scheduled"], allDates: true };
    const old = async (id: string) => start.find((p) => p.id === id)!.targets.find((t) => t.platform === "instagram")!.caption!;

    const pre = await apply(c, "bulk_prepend_caption_text", { ...scope, text: "New this week." }, { posts: 3 });
    for (const p of mine.scheduled) {
      const cap = (await ig(p.id)).caption!;
      expect(cap.startsWith("New this week.")).toBe(true);
      expect(cap.endsWith(await old(p.id))).toBe(true);
      expect((await yt(p.id)).description!.startsWith("New this week.")).toBe(true);
    }
    // The same request again finds it already there: nothing to approve, nothing written twice.
    const again = await run<PreviewOut>(c, "bulk_prepend_caption_text", { ...scope, text: "New this week." });
    expect(again.toChange).toBe(0);
    expect((await bulk.undoOperation(pre.who, pre.op.id)).undone).toBe(3);
    for (const p of mine.scheduled) expect((await ig(p.id)).caption).toBe(await old(p.id));

    const rep = await apply(c, "bulk_replace_caption_text", { ...scope, find: "pineapple", text: "mango" }, { posts: 3 });
    expect((await ig(mine.s3.id)).caption).toBe("A caption about mango season.");
    expect((await yt(mine.s3.id)).description).toBe("A caption about mango season.");
    expect((await ig(mine.s1.id)).caption).toBe(await old(mine.s1.id));
    expect(rep.op.changed).toBe(1);
    expect((await bulk.undoOperation(rep.who, rep.op.id)).undone).toBe(1);
    expect((await ig(mine.s3.id)).caption).toBe("A caption about pineapple season.");

    const set = await apply(c, "bulk_update_post_caption", { ...scope, text: "One caption for all." }, { posts: 3 });
    for (const p of mine.scheduled) {
      expect((await ig(p.id)).caption).toBe("One caption for all.");
      expect((await yt(p.id)).description).toBe("One caption for all.");
      expect((await ig(p.id)).hashtags).toBe("#one #two");
    }
    expect((await bulk.undoOperation(set.who, set.op.id)).undone).toBe(3);
    expect(await snapshot(c.user.id)).toEqual(start);

    // The draft, the published post, the failed post and the other creator were never in reach; no job was made.
    expect(JSON.stringify(await snapshot(other.user.id))).toBe(otherBefore);
    expect(jobs.length).toBe(0);
  }, 120_000);

  test("remove hashtags and set titles: only that field moves", async () => {
    const c = await creator();
    const mine = await library(c);
    const start = await snapshot(c.user.id);
    const scope = { statuses: ["scheduled"], allDates: true };

    const tags = await apply(c, "bulk_remove_hashtags", { ...scope, tags: ["#TWO"] }, { posts: 3 });
    for (const p of mine.scheduled) {
      expect((await ig(p.id)).hashtags).toBe("#one");
      expect((await yt(p.id)).hashtags).toBe("#one");
      expect((await ig(p.id)).caption).toBe(start.find((x) => x.id === p.id)!.targets.find((t) => t.platform === "instagram")!.caption);
    }
    expect((await bulk.undoOperation(tags.who, tags.op.id)).undone).toBe(3);
    expect(await snapshot(c.user.id)).toEqual(start);

    const title = await apply(c, "bulk_update_post_title", { ...scope, title: "Big day" }, { posts: 3 });
    for (const p of mine.scheduled) {
      expect((await yt(p.id)).title).toBe("Big day");
      // Instagram has no title: its destination is left exactly as it was.
      expect(await ig(p.id)).toMatchObject({ title: null, caption: start.find((x) => x.id === p.id)!.targets.find((t) => t.platform === "instagram")!.caption });
    }
    expect((await bulk.undoOperation(title.who, title.op.id)).undone).toBe(3);
    expect(await snapshot(c.user.id)).toEqual(start);
    expect(jobs.length).toBe(0);
  }, 120_000);

  test("move to drafts takes scheduled posts off the schedule and touches nothing else", async () => {
    const c = await creator();
    const mine = await library(c);
    const start = await snapshot(c.user.id);
    const jobs0 = jobs.length;
    await apply(c, "bulk_move_posts_to_draft", { statuses: ["scheduled"], allDates: true }, { posts: 3 });
    const end = await snapshot(c.user.id);
    for (const p of mine.scheduled) {
      const now = end.find((x) => x.id === p.id)!;
      expect(now.status).toBe("draft");
      expect(now.targets).toEqual(start.find((x) => x.id === p.id)!.targets);
    }
    for (const p of [mine.draft, mine.published, mine.failed]) expect(end.find((x) => x.id === p.id)).toEqual(start.find((x) => x.id === p.id)!);
    // Nothing is queued for a post that is no longer scheduled.
    expect(jobs.length).toBe(jobs0);
  }, 90_000);
});
