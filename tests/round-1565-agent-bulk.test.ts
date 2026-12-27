/**
 * R1565 Outlly Agent 2.0: changing existing posts from the chat, end to end through the engine and the database.
 * The sentence from the brief: Add "Try it free at outlly.com" in captions of all scheduled posts of this week.
 * It must find the right posts, show a preview, change nothing until approved, add the text once, leave everything
 * else alone, create no job, verify, and undo only what it changed.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
// The content planner must never see these messages. If it does, the run it makes is found by the assertions.
mock.module("../lib/agent/planner", () => ({ planRun: async () => ({ intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["What should I write about?"], source: "keywords" }) }));

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let bulk: typeof import("../lib/agent/bulk");
let tasks: typeof import("../lib/agent/task");
let encrypt: (s: string) => string;

// Jobs are recorded, never run: the tests count them.
const jobs: { name: string; data: unknown; opts?: { delayMs?: number; jobId?: string } }[] = [];

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async (name: string, data: unknown, opts?: { delayMs?: number; jobId?: string }) => void jobs.push({ name, data, opts }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  bulk = await import("../lib/agent/bulk");
  tasks = await import("../lib/agent/task");
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CTA = "Try it free at outlly.com";
const SENTENCE = `Add "${CTA}" in captions of all scheduled posts of this week.`;
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const key = () => `k-${tag()}`;
/** Monday 00:00 UTC of the week `now` is in (the workspace's time zone here is UTC, weeks start on Monday). */
const weekStart = (now = new Date()) => {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY);
};
const count = (s: string | null | undefined, needle: string) => (s ?? "").split(needle).length - 1;

async function creator(agentRuns = 10) {
  const t = tag();
  const user = await db.user.create({ data: { name: `B${t}`, email: `r1565-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1565-${t}`, name: "Agent test", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${t}`, username: "mayatube", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, yt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
/** A post going to Instagram and YouTube. `words` is the Instagram caption and the YouTube description. */
async function post(c: Creator, at: Date | null, o: { status?: string; words?: string; only?: "instagram" | "youtube" } = {}) {
  const n = ++seq;
  const status = o.status ?? "scheduled";
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `clip-${n}.mp4`, storageKey: `r1565/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title: `Post ${n}`, scheduledAt: at, publishedAt: status === "published" ? at : null } });
  const words = o.words ?? `Caption of post ${n}.`;
  const platformStatus = status === "published" ? "published" : "pending";
  if (o.only !== "youtube") await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: words, hashtags: "#one #two", platformStatus } });
  if (o.only !== "instagram") await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: c.yt.id, title: `Title ${n}`, description: words, hashtags: "#one #two", platformStatus } });
  return p;
}
const snapshot = async (postIds: string[]) => {
  const posts = await db.post.findMany({ where: { id: { in: postIds } }, select: { id: true, status: true, scheduledAt: true, title: true, targets: { select: { id: true, platform: true, socialAccountId: true, title: true, caption: true, description: true, hashtags: true, platformStatus: true }, orderBy: { platform: "asc" } } }, orderBy: { id: "asc" } });
  return posts;
};
const igCaption = async (postId: string) => (await db.postTarget.findFirst({ where: { postId, platform: "instagram" } }))?.caption ?? null;
const ytDescription = async (postId: string) => (await db.postTarget.findFirst({ where: { postId, platform: "youtube" } }))?.description ?? null;

/** The brief's fixture: 7 scheduled this week (one already has the CTA), 1 published, 1 next week, 1 of another creator. */
async function fixture() {
  const c = await creator();
  const other = await creator();
  const w = weekStart();
  const week: { id: string }[] = [];
  for (let i = 0; i < 7; i++) {
    const words = i === 2 ? `Caption with the link already.\n\n${CTA}` : i === 4 ? "Caption that ends with tags.\n\n#launch #video" : undefined;
    week.push(await post(c, new Date(w.getTime() + i * 20 * HOUR + HOUR), { words }));
  }
  const published = await post(c, new Date(w.getTime() + 2 * HOUR), { status: "published" });
  const nextWeek = await post(c, new Date(w.getTime() + 8 * DAY));
  const foreign = await post(other, new Date(w.getTime() + 3 * HOUR));
  return { c, other, week, published, nextWeek, foreign, all: [...week, published, nextWeek, foreign].map((p) => p.id) };
}
const send = (c: Creator, conversationId: string | null, text: string) => engine.sendMessage(c.session, conversationId, { text, clientKey: key() }, { budgetMs: 20_000 });

describe("R1565 the sentence from the brief", () => {
  test("a preview first: the right posts, the exact change, nothing written, no plan, no '0 of 0 steps'", async () => {
    const f = await fixture();
    const before = await snapshot(f.all);
    const jobsBefore = jobs.length;
    const r = await send(f.c, null, SENTENCE);

    expect(r.run).toBeNull();
    expect(await db.agentRun.count({ where: { ownerId: f.c.user.id } })).toBe(0);
    expect(r.reply?.text).not.toContain("0 of 0");
    expect(r.reply?.text).toContain("7 posts");
    expect(r.reply?.text).toContain("Nothing changes until you approve");
    expect(r.message.taskId).toBe(r.task!.id);
    expect(r.reply?.taskId).toBe(r.task!.id);

    const t = r.task!;
    expect(t.status).toBe("awaiting_approval");
    expect(t.action).toBe("append_caption");
    expect(t.question).toBeNull();
    const op = t.operation!;
    expect(op.status).toBe("preview");
    expect(op.what).toBe(`Add "${CTA}" to the end of each caption`);
    expect(op.scope.toLowerCase()).toContain("scheduled posts");
    expect(op.counts).toMatchObject({ posts: 7, pending: 6, already: 1, changed: 0, failed: 0, total: 12, done: 0 });
    expect(op.platforms.sort()).toEqual(["instagram", "youtube"]);
    expect(op.accounts.sort()).toEqual(["@maya", "@mayatube"]);
    expect(op.unchanged).toContain("Scheduled times");
    expect(op.examples.length).toBeGreaterThanOrEqual(2);
    expect(op.examples.length).toBeLessThanOrEqual(3);
    for (const ex of op.examples) {
      expect(ex.after).toContain(CTA);
      expect(ex.before).not.toContain(CTA);
      expect(ex.after.startsWith(ex.before.split("\n\n#")[0]!)).toBe(true);
    }
    expect(op.canUndo).toBe(false);

    // The resolved range is this calendar week on the scheduled time, in the workspace's zone.
    const row = await db.agentTask.findUniqueOrThrow({ where: { id: t.id } });
    const e = JSON.parse(row.entities) as { range: { from: string; to: string }; statuses: string[] };
    expect(e.range.from).toBe(weekStart().toISOString());
    expect(e.range.to).toBe(new Date(weekStart().getTime() + 7 * DAY).toISOString());
    expect(e.statuses).toEqual(["scheduled"]);
    expect(JSON.parse(row.plan!)).toEqual(["bulk_append_caption_text", "approve", "apply", "verify"]);
    expect(row.source).toBe("rules");
    expect(row.aiCalls).toBe(0);

    // Nothing was written to any post, no job, and no monthly task is used before approval.
    expect(await snapshot(f.all)).toEqual(before);
    expect(jobs.length).toBe(jobsBefore);
    expect(await db.featureUse.count({ where: { userId: f.c.user.id, feature: "agent_run" } })).toBe(0);
    // Only this creator's scheduled posts of this week are in the preview.
    const rows = await db.agentOperationChange.findMany({ where: { operationId: op.id } });
    expect([...new Set(rows.map((x) => x.postId))].sort()).toEqual(f.week.map((p) => p.id).sort());
  });

  test("yes applies it: the CTA once, the rest untouched, hashtags and times and destinations as they were, no job, verified, undo offered", async () => {
    const f = await fixture();
    const before = await snapshot(f.all);
    const jobsBefore = jobs.length;
    const first = await send(f.c, null, SENTENCE);
    const conv = first.task!.conversationId!;
    const r = await send(f.c, conv, "yes");

    expect(r.run).toBeNull();
    expect(r.task!.id).toBe(first.task!.id);
    expect(r.task!.status).toBe("completed");
    expect(r.reply?.text).toContain("6 posts updated");
    expect(r.reply?.text).toContain("1 already had it");
    const op = r.task!.operation!;
    expect(op.status).toBe("completed");
    expect(op.counts).toMatchObject({ posts: 7, changed: 6, already: 1, skipped: 0, failed: 0, flagged: 0, pending: 0, total: 12, done: 12 });
    expect(op.canUndo).toBe(true);
    expect(op.canRetry).toBe(false);

    const after = await snapshot(f.all);
    for (const was of before) {
      const now = after.find((p) => p.id === was.id)!;
      // Times, status, title and the set of destinations never move.
      expect(now.scheduledAt?.getTime()).toBe(was.scheduledAt?.getTime());
      expect(now.status).toBe(was.status);
      expect(now.title).toBe(was.title);
      expect(now.targets.map((x) => [x.id, x.platform, x.socialAccountId, x.platformStatus])).toEqual(was.targets.map((x) => [x.id, x.platform, x.socialAccountId, x.platformStatus]));
      const inWeek = f.week.some((p) => p.id === was.id);
      for (const wt of was.targets) {
        const nt = now.targets.find((x) => x.id === wt.id)!;
        expect(nt.hashtags).toBe(wt.hashtags);
        expect(nt.title).toBe(wt.title);
        const field = wt.platform === "youtube" ? "description" : "caption";
        const other = wt.platform === "youtube" ? "caption" : "description";
        expect(nt[other]).toBe(wt[other]);
        if (!inWeek) {
          // Published, next week, another creator: not a character changed.
          expect(nt[field]).toBe(wt[field]);
          continue;
        }
        expect(count(nt[field], CTA)).toBe(1);
        if (count(wt[field], CTA) === 1) expect(nt[field]).toBe(wt[field]);
        else if (wt[field]!.includes("#launch")) expect(nt[field]).toBe(`Caption that ends with tags.\n\n${CTA}\n\n#launch #video`);
        else expect(nt[field]).toBe(`${wt[field]}\n\n${CTA}`);
      }
    }
    // A caption edit creates, moves or duplicates no job.
    expect(jobs.length).toBe(jobsBefore);
    // Each changed row was read back and checked.
    const rows = await db.agentOperationChange.findMany({ where: { operationId: op.id } });
    expect(rows.filter((x) => x.status === "applied").length).toBe(12);
    expect(rows.filter((x) => x.status === "applied").every((x) => x.verifiedAt && x.appliedAt)).toBe(true);
    expect(rows.filter((x) => x.status === "already").length).toBe(2);
    // The edit is on the post's trail like a hand edit, and one monthly agent task was used.
    expect((await db.post.findUniqueOrThrow({ where: { id: f.week[0]!.id } })).editedAt).not.toBeNull();
    expect(await db.featureUse.count({ where: { userId: f.c.user.id, feature: "agent_run" } })).toBe(1);
    // The events carry counts, never the caption or the CTA.
    const events = await db.agentEvent.findMany({ where: { ownerId: f.c.user.id } });
    expect(events.map((x) => x.type)).toEqual(expect.arrayContaining(["task.started", "operation.preview", "operation.approved", "operation.completed"]));
    expect(JSON.stringify(events)).not.toContain("outlly.com");
    expect(JSON.stringify(events)).not.toContain("Caption of post");
  });

  test("running it again, approving again and asking again change nothing twice", async () => {
    const f = await fixture();
    const first = await send(f.c, null, SENTENCE);
    const id = first.task!.id;
    const opId = first.task!.operation!.id;
    await tasks.approveTask(f.c.session, id, { budgetMs: 20_000 });
    const after = await snapshot(f.all);
    await tasks.approveTask(f.c.session, id, { budgetMs: 20_000 });
    await bulk.runOperation(f.c.user.id, opId, { budgetMs: 5_000 });
    expect(await snapshot(f.all)).toEqual(after);
    expect(await db.featureUse.count({ where: { userId: f.c.user.id, feature: "agent_run" } })).toBe(1);
    // The same sentence again finds the same posts, and every one already has it: nothing to approve, nothing written.
    const again = await send(f.c, first.task!.conversationId, SENTENCE);
    expect(again.task!.id).not.toBe(id);
    expect(again.task!.status).toBe("completed");
    expect(again.reply?.text).toContain("none of them needs this change");
    expect(await snapshot(f.all)).toEqual(after);
    for (const p of f.week) expect(count(await igCaption(p.id), CTA)).toBe(1);
  });

  test("a post edited or published between the preview and the yes is left alone and said so", async () => {
    const f = await fixture();
    const first = await send(f.c, null, SENTENCE);
    const edited = f.week[0]!.id;
    const gone = f.week[1]!.id;
    await db.postTarget.updateMany({ where: { postId: edited, platform: "instagram" }, data: { caption: "Rewritten by hand a moment ago." } });
    await db.post.update({ where: { id: gone }, data: { status: "published" } });
    const r = await send(f.c, first.task!.conversationId, "approve");
    expect(r.task!.status).toBe("partial");
    expect(await igCaption(edited)).toBe("Rewritten by hand a moment ago.");
    expect(count(await ytDescription(edited), CTA)).toBe(1);
    expect(count(await igCaption(gone), CTA)).toBe(0);
    const rows = await db.agentOperationChange.findMany({ where: { operationId: r.task!.operation!.id } });
    expect(rows.find((x) => x.postId === edited && x.platform === "instagram")).toMatchObject({ status: "conflict", reason: "It was edited after the preview, so it was left as it is." });
    expect(rows.filter((x) => x.postId === gone).every((x) => x.status === "skipped" && x.reason === "This post has already gone out, so it was left as it is.")).toBe(true);
    expect(r.task!.operation!.counts).toMatchObject({ changed: 5, already: 1, skipped: 1, failed: 0 });
  });
});

describe("R1565 undo", () => {
  test("only what the agent changed goes back: an edit made since is a conflict, a published post is skipped with the reason, and one platform can be undone alone", async () => {
    const f = await fixture();
    const first = await send(f.c, null, SENTENCE);
    const conv = first.task!.conversationId!;
    await send(f.c, conv, "yes");
    const applied = await snapshot(f.all);
    const edited = f.week[0]!.id;
    const gone = f.week[1]!.id;
    await db.postTarget.updateMany({ where: { postId: edited, platform: "instagram" }, data: { caption: `Caption of the first post, reworded.\n\n${CTA}\n\nP.S. new line` } });
    await db.post.update({ where: { id: gone }, data: { status: "published" } });
    await db.postTarget.updateMany({ where: { postId: gone }, data: { platformStatus: "published" } });
    const jobsBefore = jobs.length;

    const r = await send(f.c, conv, "Undo only on Instagram");
    expect(r.run).toBeNull();
    expect(r.task!.id).toBe(first.task!.id);
    expect(r.reply?.text).toContain("Undone on 4 posts.");
    expect(r.reply?.text).toContain("1 was edited after the change");
    expect(r.reply?.text).toContain("Undo in Outlly can't change a post on the platform.");
    expect(r.task!.operation!.undo).toMatchObject({ undone: 4, conflicts: 1, skipped: 1, platforms: ["instagram"] });
    // Instagram went back on the four untouched posts; YouTube still has the CTA everywhere it was added.
    for (const i of [3, 4, 5, 6]) {
      expect(count(await igCaption(f.week[i]!.id), CTA)).toBe(0);
      expect(count(await ytDescription(f.week[i]!.id), CTA)).toBe(1);
    }
    expect(await igCaption(f.week[4]!.id)).toBe("Caption that ends with tags.\n\n#launch #video");
    expect(await igCaption(edited)).toBe(`Caption of the first post, reworded.\n\n${CTA}\n\nP.S. new line`);
    expect(count(await igCaption(gone), CTA)).toBe(1);
    // The post that already had the CTA before the agent keeps it: the agent never wrote it.
    expect(count(await igCaption(f.week[2]!.id), CTA)).toBe(1);
    const rows = await db.agentOperationChange.findMany({ where: { operationId: r.task!.operation!.id, platform: "instagram" } });
    expect(rows.find((x) => x.postId === edited)).toMatchObject({ status: "undo_conflict" });
    expect(rows.find((x) => x.postId === gone)).toMatchObject({ status: "undo_skipped", reason: "This post has already been published. Undo in Outlly can't change the post on the platform." });
    expect(r.task!.operation!.canUndo).toBe(true);

    // The rest: YouTube goes back too, except on the published post.
    const all = await send(f.c, conv, "undo");
    expect(all.reply?.text).toContain("Undone on 5 posts.");
    const after = await snapshot(f.all);
    for (const p of after) {
      const was = applied.find((x) => x.id === p.id)!;
      // Times, destinations and hashtags were never part of it.
      expect(p.scheduledAt?.getTime()).toBe(was.scheduledAt?.getTime());
      expect(p.targets.map((x) => [x.id, x.hashtags, x.title])).toEqual(was.targets.map((x) => [x.id, x.hashtags, x.title]));
    }
    expect(count(await ytDescription(edited), CTA)).toBe(0);
    expect(count(await ytDescription(gone), CTA)).toBe(1);
    expect(jobs.length).toBe(jobsBefore);
    // Nothing is left to undo: saying it again changes nothing and says so.
    const none = await send(f.c, conv, "undo");
    expect(none.reply?.text).toContain("can't be undone");
    expect(await snapshot(f.all)).toEqual(after);
    expect(await db.agentRun.count({ where: { ownerId: f.c.user.id } })).toBe(0);
  });

  test("undo is refused while the change is still running, and a retry or a move to drafts is not offered an undo", async () => {
    const f = await fixture();
    const first = await send(f.c, null, SENTENCE);
    const opId = first.task!.operation!.id;
    const who = await tasks.whoOf(f.c.session);
    await bulk.approveOperation(who, opId);
    await expect(bulk.undoOperation(who, opId)).rejects.toMatchObject({ status: 409, code: "STILL_RUNNING" });
    await bulk.runOperation(f.c.user.id, opId, { budgetMs: 20_000 });
    const off = await send(f.c, first.task!.conversationId, "Move this week's scheduled posts back to drafts");
    expect(off.task!.action).toBe("unschedule");
    expect(off.task!.status).toBe("awaiting_approval");
    expect(off.task!.operation!.unchanged).toContain("Captions and hashtags");
    await expect(bulk.undoOperation(who, off.task!.operation!.id)).rejects.toMatchObject({ status: 409 });
  });
});

describe("R1565 one task across messages", () => {
  test("which posts is asked once, the answer narrows the same task, a narrower scope makes a fresh preview and the old one can't be approved", async () => {
    const f = await fixture();
    const before = await snapshot(f.all);
    const a = await send(f.c, null, `Add "${CTA}" to the captions of my scheduled posts`);
    expect(a.run).toBeNull();
    expect(a.task!.status).toBe("awaiting_clarification");
    expect(a.task!.question).toBe("Which posts? Pick a date range, or say all of them.");
    expect(a.task!.replies).toEqual(["This week", "Next week", "Tomorrow", "All scheduled posts"]);
    expect(a.task!.operation).toBeNull();
    const conv = a.task!.conversationId!;

    const b = await send(f.c, conv, "this week");
    expect(b.task!.id).toBe(a.task!.id);
    expect(b.task!.status).toBe("awaiting_approval");
    expect(b.task!.question).toBeNull();
    expect(b.task!.operation!.counts).toMatchObject({ posts: 7, pending: 6, already: 1, total: 12 });
    const wide = b.task!.operation!.id;

    const c = await send(f.c, conv, "Instagram only");
    expect(c.task!.id).toBe(a.task!.id);
    expect(c.task!.status).toBe("awaiting_approval");
    expect(c.task!.operation!.id).not.toBe(wide);
    expect(c.task!.operation!.platforms).toEqual(["instagram"]);
    expect(c.task!.operation!.counts).toMatchObject({ posts: 7, pending: 6, already: 1, total: 6 });
    expect((await db.agentOperation.findUniqueOrThrow({ where: { id: wide } })).status).toBe("superseded");
    await expect(bulk.approveOperation(await tasks.whoOf(f.c.session), wide)).rejects.toMatchObject({ status: 409, code: "STALE_PREVIEW" });

    const d = await send(f.c, conv, "cancel");
    expect(d.task!.id).toBe(a.task!.id);
    expect(d.task!.status).toBe("cancelled");
    expect(d.reply?.text).toBe("Cancelled. Nothing was changed.");
    expect(await snapshot(f.all)).toEqual(before);
    expect(await db.agentTask.count({ where: { ownerId: f.c.user.id } })).toBe(1);
    expect(await db.agentRun.count({ where: { ownerId: f.c.user.id } })).toBe(0);
    expect(await db.featureUse.count({ where: { userId: f.c.user.id, feature: "agent_run" } })).toBe(0);
    const row = await db.agentTask.findUniqueOrThrow({ where: { id: a.task!.id } });
    expect(row).toMatchObject({ turns: 3, clarifications: 1 });
    // The chat view carries the task for a refresh, and every message of it points at it.
    const view = await engine.conversationView(f.c.user.id, conv);
    expect(view.tasks?.map((t) => t.id)).toEqual([a.task!.id]);
    expect(view.messages.every((m) => m.taskId === a.task!.id)).toBe(true);
  });

  test("the text is asked for when it is missing, and the answer is taken as typed", async () => {
    const f = await fixture();
    const a = await send(f.c, null, "Add a line to the captions of this week's scheduled posts");
    expect(a.task!.status).toBe("awaiting_clarification");
    expect(a.task!.question).toBe("What text should I add? Paste it exactly as it should appear.");
    const b = await send(f.c, a.task!.conversationId, "Try it free at outlly.com");
    expect(b.task!.id).toBe(a.task!.id);
    expect(b.task!.status).toBe("awaiting_approval");
    expect(b.task!.operation!.what).toBe(`Add "${CTA}" to the end of each caption`);
    expect(b.task!.operation!.counts).toMatchObject({ posts: 7, pending: 6, already: 1 });
  });

  test("the same message sent twice is one turn", async () => {
    const f = await fixture();
    const k = key();
    const a = await engine.sendMessage(f.c.session, null, { text: SENTENCE, clientKey: k });
    const b = await engine.sendMessage(f.c.session, a.task!.conversationId, { text: SENTENCE, clientKey: k });
    expect(b.message.id).toBe(a.message.id);
    expect(b.reply?.id).toBe(a.reply?.id);
    expect(b.task?.id).toBe(a.task!.id);
    expect(await db.agentTask.count({ where: { ownerId: f.c.user.id } })).toBe(1);
  });
});

describe("R1565 who may do what", () => {
  test("a workspace without the agent on its plan is refused before anything is stored", async () => {
    const f = await fixture();
    const t = tag();
    const plain = await db.user.create({ data: { name: `P${t}`, email: `r1565-plain-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
    const session = { id: plain.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
    await expect(engine.sendMessage(session, null, { text: SENTENCE, clientKey: key() })).rejects.toMatchObject({ status: expect.any(Number) });
    expect(await db.agentTask.count({ where: { ownerId: plain.id } })).toBe(0);
    expect(await db.agentConversation.count({ where: { ownerId: plain.id } })).toBe(0);
    // And another workspace's task or change is a 404 for this one.
    const first = await send(f.c, null, SENTENCE);
    await expect(tasks.approveTask(f.other.session, first.task!.id)).rejects.toMatchObject({ status: 404 });
    await expect(tasks.advanceTask(f.other.session, first.task!.id)).rejects.toMatchObject({ status: 404 });
    await expect(bulk.listChanges(f.other.user.id, first.task!.operation!.id)).rejects.toMatchObject({ status: 404 });
    expect(await bulk.operationView(f.other.user.id, first.task!.operation!.id)).toBeNull();
  });

  test("a team member limited to one account reaches only the posts the app shows them: none that also go to another account", async () => {
    const f = await fixture();
    const w = weekStart();
    const mine = [await post(f.c, new Date(w.getTime() + 4 * HOUR), { only: "instagram" }), await post(f.c, new Date(w.getTime() + 6 * HOUR), { only: "instagram" })];
    const member = { ...(f.c.session as unknown as Record<string, unknown>), scope: [f.c.ig.id] } as unknown as Session;
    const r = await engine.sendMessage(member, null, { text: SENTENCE, clientKey: key() }, { budgetMs: 20_000 });
    expect(r.task!.operation!.platforms).toEqual(["instagram"]);
    expect(r.task!.operation!.counts).toMatchObject({ posts: 2, total: 2, pending: 2 });
    await tasks.approveTask(member, r.task!.id, { budgetMs: 20_000 });
    for (const p of mine) expect(count(await igCaption(p.id), CTA)).toBe(1);
    // The posts that also go to YouTube are outside what this member may see, so not one of them changed.
    for (const i of [0, 1, 3]) {
      expect(count(await igCaption(f.week[i]!.id), CTA)).toBe(0);
      expect(count(await ytDescription(f.week[i]!.id), CTA)).toBe(0);
    }
  });

  test("the monthly agent tasks are counted at approval: when they are used up the change is not made and the chat says why", async () => {
    const c = await creator(1);
    const w = weekStart();
    const a = await post(c, new Date(w.getTime() + 5 * HOUR));
    const one = await send(c, null, SENTENCE);
    await send(c, one.task!.conversationId, "yes");
    expect(count(await igCaption(a.id), CTA)).toBe(1);
    const two = await send(c, one.task!.conversationId, 'Add "Second line" to the captions of this week\'s scheduled posts');
    expect(two.task!.status).toBe("awaiting_approval");
    const said = await send(c, one.task!.conversationId, "yes");
    expect(said.reply?.text).toContain("used all 1 agent tasks");
    expect(said.task!.status).toBe("awaiting_approval");
    expect(count(await igCaption(a.id), "Second line")).toBe(0);
    await expect(tasks.approveTask(c.session, two.task!.id)).rejects.toMatchObject({ status: 402, code: "AGENT_RUNS_USED_UP" });
  });
});

describe("R1565 reading, and what is not built", () => {
  test("show me this week's scheduled posts: a list, no approval, nothing changed", async () => {
    const f = await fixture();
    const before = await snapshot(f.all);
    const r = await send(f.c, null, "Show me my scheduled posts for this week");
    expect(r.run).toBeNull();
    expect(r.task!.status).toBe("completed");
    expect(r.task!.action).toBe("list");
    expect(r.task!.operation).toBeNull();
    expect(r.task!.list!.total).toBe(7);
    expect(r.task!.list!.lines.map((l) => l.id)).toEqual(f.week.map((p) => p.id));
    expect(r.task!.list!.lines.every((l) => l.status === "scheduled" && l.platforms.length === 2 && l.hasCaption)).toBe(true);
    expect(r.reply?.text).toContain("I found 7 posts");
    expect(await snapshot(f.all)).toEqual(before);
    // "Instagram only" after a list narrows that list instead of starting a plan.
    const n = await send(f.c, r.task!.conversationId, "next week");
    expect(n.run).toBeNull();
    expect(n.task!.list!.lines.map((l) => l.id)).toEqual([f.nextWeek.id]);
  });

  test("captions for posts that have none, with no model to write them: the post is found, nothing is made up, nothing is charged", async () => {
    const c = await creator();
    const w = weekStart();
    const bare = await post(c, new Date(w.getTime() + 9 * DAY), { words: "" });
    await post(c, new Date(w.getTime() + 9 * DAY + HOUR));
    // R1568: the agent writes these now (round-1568-agent-captions). Tests run with no model key, and a caption
    // from the offline fitter is never passed off as written: the agent says it couldn't, and there is nothing to approve.
    // R1598: a video nobody has watched is watched first (one analyze step), never captioned from nothing.
    const r = await send(c, null, "Generate captions for posts that are missing captions");
    expect(r.run?.steps.map((x) => x.tool)).toEqual(["analyze_uploaded_video"]);
    expect(r.task!.status).toBe("completed");
    expect(r.reply?.text).toContain("I haven't watched this video yet");
    expect(r.reply?.text).not.toContain("Nothing changes until you approve");
    expect(await igCaption(bare.id)).toBe("");
    // The AI request was given back.
    const used = await db.aiUsage.findMany({ where: { userId: c.user.id } });
    expect(used.reduce((n, u) => n + u.count, 0)).toBe(0);
  });

  test("nothing found is said plainly, never an empty plan", async () => {
    const c = await creator();
    const r = await send(c, null, SENTENCE);
    expect(r.run).toBeNull();
    expect(r.task!.status).toBe("completed");
    expect(r.task!.operation).toBeNull();
    expect(r.reply?.text).toContain("found none, so there is nothing to change");
    expect(r.reply?.text).not.toContain("0 of 0");
  });
});

describe("R1565 long changes", () => {
  async function many(n: number) {
    const c = await creator();
    const w = weekStart();
    const ids: string[] = [];
    for (let i = 0; i < n; i++) ids.push((await post(c, new Date(w.getTime() + HOUR + i * 60_000), { only: "instagram" })).id);
    return { c, ids };
  }

  test("a change bigger than one time budget stops between batches with real counts, and carries on where it was", async () => {
    const { c, ids } = await many(45);
    const first = await send(c, null, SENTENCE);
    expect(first.task!.operation!.counts).toMatchObject({ posts: 45, total: 45, pending: 45 });
    const part = await tasks.approveTask(c.session, first.task!.id, { budgetMs: 1 });
    expect(part.status).toBe("executing");
    expect(part.operation!.counts).toMatchObject({ total: 45, done: 40, changed: 40, pending: 5 });
    expect(part.operation!.canUndo).toBe(false);
    // The cron sweep picks up a change nobody is watching (idle for a while, no runner holding it).
    const ran = await bulk.sweepOperations(new Date(Date.now() + 60_000), Date.now() + 20_000);
    expect(ran).toBeGreaterThanOrEqual(1);
    const done = await tasks.advanceTask(c.session, first.task!.id);
    expect(done.status).toBe("completed");
    expect(done.operation!.counts).toMatchObject({ total: 45, done: 45, changed: 45, pending: 0, failed: 0 });
    for (const id of [ids[0]!, ids[39]!, ids[40]!, ids[44]!]) expect(count(await igCaption(id), CTA)).toBe(1);
  }, 60_000);

  test("cancel stops it between batches: what was changed stays and can be undone, the rest is left and said", async () => {
    const { c, ids } = await many(45);
    const first = await send(c, null, SENTENCE);
    await tasks.approveTask(c.session, first.task!.id, { budgetMs: 1 });
    const r = await send(c, first.task!.conversationId, "cancel");
    expect(r.task!.status).toBe("cancelled");
    expect(r.reply?.text).toContain("Stopped.");
    expect(r.reply?.text).toContain("40 posts updated");
    expect(r.task!.operation!.counts).toMatchObject({ changed: 40, skipped: 5, pending: 0 });
    expect(count(await igCaption(ids[44]!), CTA)).toBe(0);
    const left = await db.agentOperationChange.findFirst({ where: { operationId: r.task!.operation!.id, postId: ids[44]! } });
    expect(left).toMatchObject({ status: "skipped", reason: "Cancelled before it was changed." });
    expect(r.task!.operation!.canUndo).toBe(true);
    const u = await tasks.undoTask(c.session, first.task!.id, null);
    expect(u.operation!.undo).toMatchObject({ undone: 40, conflicts: 0, skipped: 0 });
    expect(count(await igCaption(ids[0]!), CTA)).toBe(0);
    // The list behind "Review posts" is paged and filtered.
    const page = await bulk.listChanges(c.user.id, r.task!.operation!.id, { filter: "problems", take: 3 });
    expect(page.lines.length).toBe(3);
    expect(page.next).not.toBeNull();
    expect(page.lines.every((l) => l.status === "skipped")).toBe(true);
  }, 60_000);

  test("emergency stop pauses an approved change between batches, and it goes on when the agent is back", async () => {
    const { c, ids } = await many(45);
    const first = await send(c, null, SENTENCE);
    await tasks.approveTask(c.session, first.task!.id, { budgetMs: 1 });
    await db.agentSettings.upsert({ where: { ownerId: c.user.id }, create: { ownerId: c.user.id, stoppedAt: new Date() }, update: { stoppedAt: new Date() } });
    await bulk.runOperation(c.user.id, first.task!.operation!.id, { budgetMs: 5_000 });
    const paused = (await tasks.taskView(c.user.id, first.task!.id))!;
    expect(paused.status).toBe("paused");
    expect(paused.operation!.counts.done).toBe(40);
    expect(count(await igCaption(ids[44]!), CTA)).toBe(0);
    await db.agentSettings.update({ where: { ownerId: c.user.id }, data: { stoppedAt: null } });
    const done = await tasks.advanceTask(c.session, first.task!.id);
    expect(done.status).toBe("completed");
    expect(count(await igCaption(ids[44]!), CTA)).toBe(1);
  }, 60_000);
});
