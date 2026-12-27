/**
 * R1565 Outlly Agent 2.0: the evaluation set. Fifteen things a creator really types, each sent through the engine
 * (engine.sendMessage) against the test database with a scripted model. Words are not what is checked: each case
 * asserts what the agent understood (intent, entities, date range, account scope), which tool it picked, whether it
 * waited for approval, what really changed in the database and in the publishing queue, and what it reported.
 *
 * The same fifteen run against the real model chain with scripts/agent-eval.ts (by hand, never in tests).
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as realAdapt from "../lib/ai/adapt";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

// The content planner is only reached by a message that is not about existing posts. It answers with a question.
const planner = { calls: [] as string[] };
mock.module("../lib/agent/planner", () => ({
  planRun: async (p: { instruction?: string }) => {
    planner.calls.push(p?.instruction ?? "");
    return { intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["Which video do you mean?"], source: "keywords" };
  },
}));

// The scripted model: it answers only the prompts a case scripted, and every call is counted.
const model = { calls: [] as string[], script: [] as { has: string; out: unknown }[] };
mock.module("../lib/agent/ai", () => ({
  agentModel: async (_ownerId: string, _system: string, prompt: string) => {
    model.calls.push(prompt);
    return model.script.find((s) => prompt.includes(s.has))?.out ?? null;
  },
}));

// R1568: the caption writer. The real one runs unless a case switches the scripted one on; every call is counted.
const writer = { on: false, calls: [] as { text: string; platforms: string[] }[] };
const realAdaptCaptions = realAdapt.adaptCaptions;
mock.module("../lib/ai/adapt", () => ({
  ...realAdapt,
  adaptCaptions: async (input: { text: string; platforms: string[] }, opts: unknown) => {
    if (!writer.on) return realAdaptCaptions(input as never, opts as never);
    writer.calls.push({ text: input.text, platforms: [...input.platforms] });
    return { core: input.text, source: "ai", items: input.platforms.map((p) => ({ platform: p, caption: `Written for ${p}: ${input.text}`, description: `Written for ${p}: ${input.text}`, title: `Title for ${input.text}`, hashtags: "#written", note: "" })) };
  },
}));

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let registry: typeof import("../lib/agent/registry");
let encrypt: (s: string) => string;

// Jobs are recorded, never run: the cases count them and read their ids.
const jobs: { name: string; data: unknown; opts?: { delayMs?: number; jobId?: string } }[] = [];

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async (name: string, data: unknown, opts?: { delayMs?: number; jobId?: string }) => void jobs.push({ name, data, opts }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  registry = await import("../lib/agent/registry");
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CTA = "Try it free at outlly.com";
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const key = () => `k-${tag()}`;
const count = (s: string | null | undefined, needle: string) => (s ?? "").split(needle).length - 1;
/** 00:00 UTC of today plus `days` (the workspace's zone in these cases is UTC). */
const day = (days = 0, now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * DAY);
/** Monday 00:00 UTC of the week `now` is in (weeks start on Monday). */
const weekStart = (now = new Date()) => new Date(day(0, now).getTime() - ((day(0, now).getUTCDay() + 6) % 7) * DAY);

async function creator(agentRuns = 20) {
  const t = tag();
  const user = await db.user.create({ data: { name: `E${t}`, email: `r1565-eval-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1565-eval-${t}`, name: "Agent eval", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns, agentReplies: 5 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${t}`, username: "mayatube", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, session, ig, yt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
/** A post going to Instagram and YouTube (or one of them). `words` is the Instagram caption and the YouTube description. */
async function post(c: Creator, at: Date | null, o: { status?: string; words?: string; only?: "instagram" | "youtube"; tags?: string } = {}) {
  const n = ++seq;
  const status = o.status ?? "scheduled";
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `clip-${n}.mp4`, storageKey: `r1565-eval/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title: `Post ${n}`, scheduledAt: at, publishedAt: status === "published" ? at : null } });
  const words = o.words ?? `Caption of post ${n}.`;
  const platformStatus = status === "published" ? "published" : status === "failed" ? "failed" : "pending";
  const fail = status === "failed" ? { errorCode: "PLATFORM_ERROR", errorMessage: "The platform did not answer." } : {};
  if (o.only !== "youtube") await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: words, hashtags: o.tags ?? "#one #two", platformStatus, ...fail } });
  if (o.only !== "instagram") await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: c.yt.id, title: `Title ${n}`, description: words, hashtags: o.tags ?? "#one #two", platformStatus, ...fail } });
  return p;
}
const snapshot = (postIds: string[]) =>
  db.post.findMany({ where: { id: { in: postIds } }, select: { id: true, status: true, scheduledAt: true, title: true, targets: { select: { id: true, platform: true, socialAccountId: true, title: true, caption: true, description: true, hashtags: true, platformStatus: true }, orderBy: { platform: "asc" } } }, orderBy: { id: "asc" } });
const ig = async (postId: string) => (await db.postTarget.findFirstOrThrow({ where: { postId, platform: "instagram" } }));
const yt = async (postId: string) => (await db.postTarget.findFirstOrThrow({ where: { postId, platform: "youtube" } }));
const send = (c: Creator, conversationId: string | null, text: string) => engine.sendMessage(c.session, conversationId, { text, clientKey: key() }, { budgetMs: 20_000 });

type Understood = { action: string | null; statuses: string[] | null; platforms: string[] | null; range: { from: string; to: string; label: string } | null; text: string | null; tags: string[] | null; limit: number | null; toDay: { y: number; m: number; d: number; name?: string } | null; toTime: { h: number; min: number } | null; missingCaption?: boolean; allDates?: boolean; excludeOperationId?: string | null };
/** What the agent stored about a task: its understanding, the tools it used and where it stands. */
async function understood(taskId: string) {
  const row = await db.agentTask.findUniqueOrThrow({ where: { id: taskId } });
  return { row, e: JSON.parse(row.entities) as Understood, tools: row.plan ? (JSON.parse(row.plan) as string[]) : [] };
}
const opOf = (id: string) => db.agentOperation.findUniqueOrThrow({ where: { id } });
const rowsOf = (operationId: string) => db.agentOperationChange.findMany({ where: { operationId }, orderBy: { idx: "asc" } });
/** Every tool a case names must be a registered one with the contract the brief asks for. */
function registered(name: string) {
  const t = registry.getOpsTool(name);
  expect(t, `tool ${name} is registered`).not.toBeNull();
  return t!;
}

describe("R1565 eval: captions (1, 15, 5, 9)", () => {
  test('1 Add "..." to all scheduled captions this week; 15 show what was updated; 5 remove the CTA from YouTube only; 9 undo', async () => {
    const c = await creator();
    const other = await creator();
    const w = weekStart();
    const week: { id: string }[] = [];
    for (let i = 0; i < 7; i++) week.push(await post(c, new Date(w.getTime() + i * 20 * HOUR + HOUR), { words: i === 2 ? `Caption with the link already.\n\n${CTA}` : undefined }));
    const published = await post(c, new Date(w.getTime() + 2 * HOUR), { status: "published" });
    const nextWeek = await post(c, new Date(w.getTime() + 8 * DAY));
    const foreign = await post(other, new Date(w.getTime() + 3 * HOUR));
    const all = [...week, published, nextWeek, foreign].map((p) => p.id);
    const before = await snapshot(all);
    const jobs0 = jobs.length;
    const ai0 = model.calls.length;

    // ---- 1: understood by rules, the right tool, a preview that waits.
    const r1 = await send(c, null, `Add "${CTA}" to all scheduled captions this week.`);
    expect(r1.run).toBeNull();
    const u1 = await understood(r1.task!.id);
    expect(u1.e.action).toBe("append_caption");
    expect(u1.e.text).toBe(CTA);
    expect(u1.e.statuses).toEqual(["scheduled"]);
    expect(u1.e.platforms ?? null).toBeNull();
    expect(u1.e.range!.from).toBe(w.toISOString());
    expect(u1.e.range!.to).toBe(new Date(w.getTime() + 7 * DAY).toISOString());
    expect(u1.tools).toEqual(["bulk_append_caption_text", "approve", "apply", "verify"]);
    const tool = registered("bulk_append_caption_text");
    expect(tool.risk).toBe("reversible");
    expect(tool.confirmation).toBe("preview");
    expect(u1.row.status).toBe("awaiting_approval");
    expect(u1.row.source).toBe("rules");
    expect(model.calls.length).toBe(ai0);
    const op1 = r1.task!.operation!;
    expect(op1.accounts.sort()).toEqual(["@maya", "@mayatube"]);
    expect(op1.counts).toMatchObject({ posts: 7, pending: 6, already: 1 });
    expect([...new Set((await rowsOf(op1.id)).map((x) => x.postId))].sort()).toEqual(week.map((p) => p.id).sort());
    expect(await snapshot(all)).toEqual(before);
    expect(jobs.length).toBe(jobs0);

    // ---- approval, then the database.
    const conv = r1.task!.conversationId!;
    const yes = await send(c, conv, "yes");
    expect(yes.task!.status).toBe("completed");
    expect(yes.reply!.text).toContain("6 posts updated");
    expect(yes.reply!.text).toContain("1 already had it");
    const after1 = await snapshot(all);
    for (const was of before) {
      const now = after1.find((p) => p.id === was.id)!;
      expect(now.scheduledAt?.getTime()).toBe(was.scheduledAt?.getTime());
      expect(now.status).toBe(was.status);
      const inWeek = week.some((p) => p.id === was.id);
      for (const wt of was.targets) {
        const nt = now.targets.find((x) => x.id === wt.id)!;
        const field = wt.platform === "youtube" ? "description" : "caption";
        expect(nt.hashtags).toBe(wt.hashtags);
        expect(nt.platformStatus).toBe(wt.platformStatus);
        if (!inWeek || count(wt[field], CTA) === 1) expect(nt[field]).toBe(wt[field]);
        else expect(nt[field]).toBe(`${wt[field]}\n\n${CTA}`);
      }
    }
    // The publishing queue: a caption is read when the post goes out, so no job is made, moved or doubled.
    expect(jobs.length).toBe(jobs0);
    const done1 = await opOf(op1.id);
    expect(done1).toMatchObject({ status: "completed", matched: 7, changed: 6, already: 1, failed: 0 });

    // ---- 15: which posts were updated, from the operation's own records.
    const r15 = await send(c, conv, "Show me which posts were updated.");
    expect(r15.run).toBeNull();
    expect(r15.task!.id).toBe(r1.task!.id);
    expect(r15.reply!.text).toContain("6 posts updated");
    const listed = await tasks.taskChanges(c.session, r1.task!.id, { filter: "changed", take: 50 });
    expect([...new Set(listed.lines.map((l) => l.postId))].sort()).toEqual(week.filter((_, i) => i !== 2).map((p) => p.id).sort());
    expect(listed.lines.every((l) => l.status === "applied" && l.after.includes(CTA) && !l.before.includes(CTA))).toBe(true);
    expect(await snapshot(all)).toEqual(after1);

    // ---- 5: "the CTA" is the text of the change just made; YouTube only.
    const r5 = await send(c, conv, "Remove the CTA from my YouTube posts only.");
    expect(r5.run).toBeNull();
    const u5 = await understood(r5.task!.id);
    expect(u5.row.id).not.toBe(r1.task!.id);
    expect(u5.e.action).toBe("remove_caption");
    expect(u5.e.text).toBe(CTA);
    expect(u5.e.platforms).toEqual(["youtube"]);
    expect(u5.tools[0]).toBe("bulk_remove_caption_text");
    expect(u5.row.status).toBe("awaiting_approval");
    expect(r5.task!.operation!.platforms).toEqual(["youtube"]);
    expect(r5.task!.operation!.accounts).toEqual(["@mayatube"]);
    expect(await snapshot(all)).toEqual(after1);
    const ok5 = await tasks.approveTask(c.session, r5.task!.id, { budgetMs: 20_000 });
    expect(ok5.status).toBe("completed");
    const after5 = await snapshot(all);
    for (const p of week) {
      // Every scheduled YouTube description lost it (the one that had it before too); Instagram kept it.
      expect(count((await yt(p.id)).description, CTA)).toBe(0);
      expect(count((await ig(p.id)).caption, CTA)).toBe(1);
    }
    for (const id of [published.id, nextWeek.id, foreign.id]) expect(after5.find((p) => p.id === id)).toEqual(before.find((p) => p.id === id)!);

    // ---- 9: undo puts back exactly what the last change took out, nothing else.
    const r9 = await send(c, conv, "Undo the caption changes you just made.");
    expect(r9.run).toBeNull();
    expect(r9.reply!.text).toContain("Undone on");
    expect(await snapshot(all)).toEqual(after1);
    const undone = await opOf(r5.task!.operation!.id);
    expect(undone.undoneAt).not.toBeNull();
    expect((await opOf(op1.id)).undoneAt).toBeNull();
    expect(jobs.length).toBe(jobs0);
    // None of this went to the content planner or made a run.
    expect(await db.agentRun.count({ where: { ownerId: c.user.id } })).toBe(0);
  }, 90_000);
});

describe("R1565 eval: hashtags and times (2, 3, 8)", () => {
  test("2 Add #Outlly to tomorrow's Instagram posts", async () => {
    const c = await creator();
    const both = await post(c, new Date(day(1).getTime() + 9 * HOUR));
    const igOnly = await post(c, new Date(day(1).getTime() + 15 * HOUR), { only: "instagram", tags: "#one #outlly" });
    const ytOnly = await post(c, new Date(day(1).getTime() + 12 * HOUR), { only: "youtube" });
    const later = await post(c, new Date(day(2).getTime() + 9 * HOUR));
    const all = [both, igOnly, ytOnly, later].map((p) => p.id);
    const before = await snapshot(all);
    const jobs0 = jobs.length;

    const r = await send(c, null, "Add #Outlly to tomorrow's Instagram posts.");
    expect(r.run).toBeNull();
    const u = await understood(r.task!.id);
    expect(u.e.action).toBe("add_hashtags");
    expect(u.e.tags).toEqual(["#Outlly"]);
    expect(u.e.platforms).toEqual(["instagram"]);
    expect(u.e.range!.from).toBe(day(1).toISOString());
    expect(u.e.range!.to).toBe(day(2).toISOString());
    expect(u.tools[0]).toBe("bulk_add_hashtags");
    expect(registered("bulk_add_hashtags").confirmation).toBe("preview");
    expect(u.row.status).toBe("awaiting_approval");
    const op = r.task!.operation!;
    expect(op.platforms).toEqual(["instagram"]);
    expect(op.accounts).toEqual(["@maya"]);
    // Two Instagram posts tomorrow; one already carries the tag (in another case), so one changes.
    expect(op.counts).toMatchObject({ posts: 2, pending: 1, already: 1 });
    expect(await snapshot(all)).toEqual(before);

    const done = await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(done.status).toBe("completed");
    expect((await ig(both.id)).hashtags).toBe("#one #two #Outlly");
    expect((await ig(igOnly.id)).hashtags).toBe("#one #outlly");
    // The YouTube side of the same post, the YouTube-only post and the day after: not a character.
    expect((await yt(both.id)).hashtags).toBe("#one #two");
    const after = await snapshot(all);
    for (const id of [ytOnly.id, later.id]) expect(after.find((p) => p.id === id)).toEqual(before.find((p) => p.id === id)!);
    expect((await ig(both.id)).caption).toBe(before.find((p) => p.id === both.id)!.targets.find((t) => t.platform === "instagram")!.caption);
    expect(jobs.length).toBe(jobs0);
  }, 60_000);

  test("3 Move all Friday posts to Saturday at 8 PM", async () => {
    const c = await creator();
    const r0 = await send(c, null, "Show all scheduled posts on Friday.");
    // The same resolver the agent uses says which Friday "Friday" is today; the posts are put on that day.
    const friday = new Date((await understood(r0.task!.id)).e.range!.from);
    expect(friday.getUTCDay()).toBe(5);
    expect(Math.abs(friday.getTime() - day(0).getTime())).toBeLessThanOrEqual(7 * DAY);
    const a = await post(c, new Date(friday.getTime() + 9 * HOUR));
    const b = await post(c, new Date(friday.getTime() + 14 * HOUR), { only: "instagram" });
    const thursday = await post(c, new Date(friday.getTime() - 5 * HOUR));
    const draft = await post(c, null, { status: "draft" });
    const all = [a, b, thursday, draft].map((p) => p.id);
    const before = await snapshot(all);
    const jobs0 = jobs.length;

    const r = await send(c, r0.task!.conversationId, "Move all Friday posts to Saturday at 8 PM.");
    expect(r.run).toBeNull();
    const u = await understood(r.task!.id);
    expect(u.e.action).toBe("reschedule");
    expect(u.e.range!.from).toBe(friday.toISOString());
    expect(u.e.range!.to).toBe(new Date(friday.getTime() + DAY).toISOString());
    expect(u.e.toTime).toEqual({ h: 20, min: 0 });
    expect(u.e.toDay!.name).toBe("Saturday");
    const target = new Date(Date.UTC(u.e.toDay!.y, u.e.toDay!.m - 1, u.e.toDay!.d, 20, 0));
    expect(target.getUTCDay()).toBe(6);
    expect(u.tools[0]).toBe("bulk_reschedule_posts");
    expect(registered("bulk_reschedule_posts").confirmation).toBe("preview");
    expect(await snapshot(all)).toEqual(before);
    expect(r.task!.operation!.counts.posts).toBe(2);

    if (target.getTime() < Date.now() + 5 * 60_000) {
      // Run on a Saturday evening: that 8 PM has passed, so the agent says so and moves nothing.
      expect(r.task!.status).toBe("completed");
      expect(r.task!.operation!.counts.flagged).toBe(2);
      expect(await snapshot(all)).toEqual(before);
      return;
    }
    expect(u.row.status).toBe("awaiting_approval");
    // Two posts on the same account can't share a minute: one moves, the other is flagged with the reason.
    const rows = await rowsOf(r.task!.operation!.id);
    expect(rows.map((x) => x.after)).toEqual([target.toISOString(), target.toISOString()]);
    const yes = await send(c, r.task!.conversationId, "Yes");
    expect(["completed", "partial"]).toContain(yes.task!.status);
    const after = await snapshot(all);
    const moved = [a.id, b.id].filter((id) => after.find((p) => p.id === id)!.scheduledAt!.getTime() === target.getTime());
    const counts = yes.task!.operation!.counts;
    expect(moved.length).toBe(counts.changed);
    expect(moved.length).toBeGreaterThanOrEqual(1);
    // A post that did not move is exactly where it was, and the card says why.
    for (const id of [a.id, b.id].filter((x) => !moved.includes(x))) expect(after.find((p) => p.id === id)).toEqual(before.find((p) => p.id === id)!);
    expect(counts.changed + counts.flagged + counts.skipped + counts.failed).toBe(2);
    for (const id of [thursday.id, draft.id]) expect(after.find((p) => p.id === id)).toEqual(before.find((p) => p.id === id)!);
    // Captions, hashtags and destinations of the moved posts are as they were.
    for (const id of moved) expect(after.find((p) => p.id === id)!.targets).toEqual(before.find((p) => p.id === id)!.targets);
    // The queue: one waiting job per moved post, for the new time, with an id that can't be doubled.
    const made = jobs.slice(jobs0);
    expect(made.map((j) => j.opts?.jobId).sort()).toEqual(moved.map((id) => `sched-${id}-${target.getTime()}`).sort());
    expect(made.every((j) => j.name === "SCHEDULED_POST")).toBe(true);
  }, 60_000);

  test("8 Change the next five scheduled posts to 7 PM", async () => {
    const c = await creator();
    const past = await post(c, new Date(day(-1).getTime() + 10 * HOUR));
    const upcoming: { id: string }[] = [];
    for (let i = 1; i <= 7; i++) upcoming.push(await post(c, new Date(day(i).getTime() + 10 * HOUR)));
    const all = [past, ...upcoming].map((p) => p.id);
    const before = await snapshot(all);
    const jobs0 = jobs.length;

    const r = await send(c, null, "Change the next five scheduled posts to 7 PM.");
    expect(r.run).toBeNull();
    const u = await understood(r.task!.id);
    expect(u.e.action).toBe("reschedule");
    expect(u.e.limit).toBe(5);
    expect(u.e.statuses).toEqual(["scheduled"]);
    expect(u.e.toTime).toEqual({ h: 19, min: 0 });
    expect(u.e.toDay ?? null).toBeNull();
    expect(u.e.range ?? null).toBeNull();
    expect(u.tools[0]).toBe("bulk_reschedule_posts");
    expect(u.row.status).toBe("awaiting_approval");
    // "Next" means from now on: the five soonest, never the one that is already behind us.
    expect((await rowsOf(r.task!.operation!.id)).map((x) => x.postId)).toEqual(upcoming.slice(0, 5).map((p) => p.id));
    expect(await snapshot(all)).toEqual(before);

    const done = await tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 });
    expect(done.status).toBe("completed");
    expect(done.operation!.counts).toMatchObject({ posts: 5, changed: 5, failed: 0 });
    const after = await snapshot(all);
    upcoming.forEach((p, i) => {
      const now = after.find((x) => x.id === p.id)!;
      const was = before.find((x) => x.id === p.id)!;
      // Each keeps its own day; only the time of day moves.
      expect(now.scheduledAt!.toISOString()).toBe(i < 5 ? new Date(day(i + 1).getTime() + 19 * HOUR).toISOString() : was.scheduledAt!.toISOString());
      expect(now.targets).toEqual(was.targets);
      expect(now.status).toBe("scheduled");
    });
    expect(after.find((x) => x.id === past.id)).toEqual(before.find((x) => x.id === past.id)!);
    const made = jobs.slice(jobs0);
    expect(made.map((j) => j.opts?.jobId).sort()).toEqual(upcoming.slice(0, 5).map((p, i) => `sched-${p.id}-${day(i + 1).getTime() + 19 * HOUR}`).sort());
    for (const j of made) expect(j.opts!.delayMs!).toBeGreaterThan(0);

    // Undo moves them back and queues one job for each old time; nothing else moves.
    const back = await tasks.undoTask(c.session, r.task!.id, null);
    expect(back.operation!.undo).toMatchObject({ undone: 5, conflicts: 0, skipped: 0 });
    expect(await snapshot(all)).toEqual(before);
  }, 60_000);
});

describe("R1565 eval: finding posts (4, 6, 10)", () => {
  test("4 Generate captions for all scheduled posts with missing captions: writes them as a preview, saves nothing until the yes, undo empties them again", async () => {
    const c = await creator();
    const empty1 = await post(c, new Date(day(1).getTime() + 9 * HOUR), { words: "" });
    const empty2 = await post(c, new Date(day(2).getTime() + 9 * HOUR), { words: "" });
    const full = await post(c, new Date(day(3).getTime() + 9 * HOUR));
    const draft = await post(c, null, { status: "draft", words: "" });
    const all = [empty1, empty2, full, draft].map((p) => p.id);
    // R1595: a title is never a caption source; the creator's own description is.
    for (const p of [empty1, empty2, draft]) await db.post.update({ where: { id: p.id }, data: { story: `What post ${p.id} is about.` } });
    const before = await snapshot(all);
    const ai0 = model.calls.length;
    writer.on = true;
    const w0 = writer.calls.length;
    try {
      const r = await send(c, null, "Generate captions for all scheduled posts with missing captions.");
      expect(r.run).toBeNull();
      const u = await understood(r.task!.id);
      expect(u.e.action).toBe("generate_captions");
      expect(u.e.statuses).toEqual(["scheduled"]);
      expect(u.e.missingCaption).toBe(true);
      // R1568: the agent writes them now. The words are in the preview; no post has them yet.
      expect(u.tools).toEqual(["bulk_generate_captions", "approve", "apply", "verify"]);
      expect(registered("bulk_generate_captions")).toMatchObject({ risk: "reversible", confirmation: "preview", permission: "posts:write" });
      expect(u.row.status).toBe("awaiting_approval");
      const op = r.task!.operation!;
      expect(op.counts).toMatchObject({ posts: 2, pending: 2 });
      expect([...new Set((await rowsOf(op.id)).map((x) => x.postId))].sort()).toEqual([empty1.id, empty2.id].sort());
      // One request to the writer for each post, written from what the post says about itself, and no other model call.
      expect(writer.calls.length).toBe(w0 + 2);
      expect(model.calls.length).toBe(ai0);
      expect(r.reply!.text).toContain("2 posts");
      expect(r.reply!.text).toContain("with no caption");
      expect(r.reply!.text).toContain("Nothing changes until you approve");
      expect(r.reply!.text).toContain("Writing them used 2 AI requests.");
      expect(r.reply!.text).not.toContain("0 of 0");
      expect(await snapshot(all)).toEqual(before);

      const yes = await send(c, r.task!.conversationId!, "yes");
      expect(yes.task!.status).toBe("completed");
      // The yes writes what the preview showed: the writer is not asked again.
      expect(writer.calls.length).toBe(w0 + 2);
      for (const p of [empty1, empty2]) {
        expect((await ig(p.id)).caption).toStartWith("Written for instagram: ");
        expect((await yt(p.id)).description).toStartWith("Written for youtube: ");
        // What was already written (the YouTube title, the hashtags) is kept.
        expect((await yt(p.id)).title).toMatch(/^Title \d+$/);
        expect((await ig(p.id)).hashtags).toBe("#one #two");
      }
      const after = await snapshot(all);
      for (const id of [full.id, draft.id]) expect(after.find((p) => p.id === id)).toEqual(before.find((p) => p.id === id)!);

      const back = await tasks.undoTask(c.session, r.task!.id, null);
      expect(back.operation!.undo).toMatchObject({ undone: 2, conflicts: 0, skipped: 0 });
      expect(await snapshot(all)).toEqual(before);
    } finally {
      writer.on = false;
    }
  }, 60_000);

  test("6 Show all failed posts from last week", async () => {
    const c = await creator();
    const other = await creator();
    const w = weekStart();
    const f1 = await post(c, new Date(w.getTime() - 6 * DAY + 9 * HOUR), { status: "failed" });
    const f2 = await post(c, new Date(w.getTime() - 2 * DAY + 9 * HOUR), { status: "failed", only: "instagram" });
    const failedNow = await post(c, new Date(w.getTime() + 2 * HOUR), { status: "failed" });
    const sentLastWeek = await post(c, new Date(w.getTime() - 3 * DAY), { status: "published" });
    const foreign = await post(other, new Date(w.getTime() - 3 * DAY), { status: "failed" });
    const all = [f1, f2, failedNow, sentLastWeek, foreign].map((p) => p.id);
    const before = await snapshot(all);
    const jobs0 = jobs.length;

    const r = await send(c, null, "Show all failed posts from last week.");
    expect(r.run).toBeNull();
    const u = await understood(r.task!.id);
    expect(u.e.action).toBe("list");
    expect(u.e.statuses).toEqual(["failed"]);
    expect(u.e.range!.from).toBe(new Date(w.getTime() - 7 * DAY).toISOString());
    expect(u.e.range!.to).toBe(w.toISOString());
    expect(u.tools).toEqual(["list_failed_posts"]);
    expect(registered("list_failed_posts")).toMatchObject({ risk: "read", confirmation: "none" });
    // A list needs no approval and is done at once.
    expect(u.row.status).toBe("completed");
    expect(r.task!.operation).toBeNull();
    expect(r.task!.list!.total).toBe(2);
    expect(r.task!.list!.lines.map((l) => l.id).sort()).toEqual([f1.id, f2.id].sort());
    expect(r.task!.list!.lines.every((l) => l.status === "failed")).toBe(true);
    expect(r.reply!.text).toContain("2 posts");
    expect(await snapshot(all)).toEqual(before);
    expect(jobs.length).toBe(jobs0);
  }, 60_000);

  test("10 Find my best-performing video and prepare a draft for another platform: a task of its own now, and with no published video it says so", async () => {
    const c = await creator();
    const scheduled = await post(c, new Date(day(1).getTime() + 9 * HOUR));
    const before = await snapshot([scheduled.id]);
    const text = "Find my best-performing video and prepare a draft for another platform.";
    const ai0 = model.calls.length;
    const p0 = planner.calls.length;
    const r = await send(c, null, text);
    // R1568: read by the rules as "the best post as a draft somewhere else". No model and no content plan.
    expect(r.run).toBeNull();
    expect(planner.calls.length).toBe(p0);
    expect(model.calls.length).toBe(ai0);
    const u = await understood(r.task!.id);
    expect(u.e.action).toBe("repurpose_best");
    expect(u.e.statuses).toEqual(["published"]);
    expect(u.tools).toEqual(["draft_best_post_for_platform"]);
    expect(registered("draft_best_post_for_platform")).toMatchObject({ risk: "reversible", confirmation: "preview", permission: "posts:write" });
    // Nothing has gone out yet, so there is no best one: said plainly, nothing made. (The full path: round-1568-agent-best-draft.)
    expect(u.row.status).toBe("completed");
    expect(r.reply!.text).toContain("found none");
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id } })).toBe(0);
    expect(await db.post.count({ where: { userId: c.user.id } })).toBe(1);
    expect(await snapshot([scheduled.id])).toEqual(before);
  }, 60_000);
});

describe("R1565 eval: publishing (7)", () => {
  test("7 Retry eligible failed publishing jobs: asks twice because it can't be undone, then queues each failed destination once", async () => {
    const c = await creator();
    const f1 = await post(c, new Date(day(-1).getTime() + 9 * HOUR), { status: "failed" });
    const f2 = await post(c, new Date(day(-2).getTime() + 9 * HOUR), { status: "failed", only: "instagram" });
    const sent = await post(c, new Date(day(-1).getTime() + 12 * HOUR), { status: "published" });
    const waiting = await post(c, new Date(day(2).getTime() + 9 * HOUR));
    const all = [f1, f2, sent, waiting].map((p) => p.id);
    const before = await snapshot(all);
    const jobs0 = jobs.length;
    const failedTargets = (await db.postTarget.findMany({ where: { postId: { in: [f1.id, f2.id] } }, select: { id: true } })).map((t) => t.id);
    expect(failedTargets.length).toBe(3);

    const r = await send(c, null, "Retry eligible failed publishing jobs.");
    expect(r.run).toBeNull();
    const u = await understood(r.task!.id);
    expect(u.e.action).toBe("retry_failed");
    expect(u.e.statuses).toEqual(["failed"]);
    expect(u.tools[0]).toBe("bulk_retry_failed_publish");
    expect(registered("bulk_retry_failed_publish")).toMatchObject({ risk: "high", confirmation: "preview", permission: "posts:write" });
    expect(u.row.status).toBe("awaiting_approval");
    const op = r.task!.operation!;
    expect(op.risk).toBe("high");
    expect(op.counts).toMatchObject({ posts: 2, pending: 2, total: 3 });
    expect((await rowsOf(op.id)).map((x) => x.targetId).sort()).toEqual([...failedTargets].sort());

    // A typed yes is not enough for something that can't be taken back: the card's own confirm is.
    const yes = await send(c, r.task!.conversationId, "yes");
    expect(yes.reply!.text).toContain("Press Approve on the preview card");
    expect(yes.task!.status).toBe("awaiting_approval");
    await expect(tasks.approveTask(c.session, r.task!.id, { budgetMs: 20_000 })).rejects.toMatchObject({ status: 409, code: "CONFIRM_NEEDED" });
    expect(await snapshot(all)).toEqual(before);
    expect(jobs.length).toBe(jobs0);

    const done = await tasks.approveTask(c.session, r.task!.id, { confirmed: true, budgetMs: 20_000 });
    expect(done.status).toBe("completed");
    expect(done.operation!.counts).toMatchObject({ posts: 2, changed: 2, failed: 0 });
    // Sending a post out again can't be undone, and the card doesn't offer it.
    expect(done.operation!.canUndo).toBe(false);
    const targets = await db.postTarget.findMany({ where: { id: { in: failedTargets } }, select: { id: true, platformStatus: true, errorCode: true } });
    expect(targets.every((t) => t.platformStatus === "queued" && t.errorCode === null)).toBe(true);
    // The queue: one upload job per failed destination, none for anything else, none doubled.
    const made = jobs.slice(jobs0);
    expect(made.every((j) => j.name === "SOCIAL_UPLOAD")).toBe(true);
    expect(made.map((j) => (j.data as { targetId: string }).targetId).sort()).toEqual([...failedTargets].sort());
    expect(new Set(made.map((j) => j.opts?.jobId)).size).toBe(3);
    const after = await snapshot(all);
    for (const id of [sent.id, waiting.id]) expect(after.find((p) => p.id === id)).toEqual(before.find((p) => p.id === id)!);
    // Captions of the retried posts were not touched.
    for (const id of [f1.id, f2.id]) expect(after.find((p) => p.id === id)!.targets.map((t) => [t.caption, t.description, t.hashtags])).toEqual(before.find((p) => p.id === id)!.targets.map((t) => [t.caption, t.description, t.hashtags]));

    // Asking again finds nothing left to retry and makes no second job.
    const again = await send(c, r.task!.conversationId, "Retry eligible failed publishing jobs.");
    expect(again.task!.status).toBe("completed");
    expect(again.task!.operation?.counts.pending ?? 0).toBe(0);
    expect(jobs.length).toBe(jobs0 + 3);
  }, 60_000);
});

describe("R1565 eval: follow-ups in a conversation (11, 12, 13, 14)", () => {
  test('11 Add the same CTA to the remaining posts; 12 "No, only Instagram." narrows the same task', async () => {
    const c = await creator();
    const tomorrow = [await post(c, new Date(day(1).getTime() + 9 * HOUR)), await post(c, new Date(day(1).getTime() + 15 * HOUR))];
    const rest = [await post(c, new Date(day(3).getTime() + 9 * HOUR)), await post(c, new Date(day(4).getTime() + 9 * HOUR)), await post(c, new Date(day(5).getTime() + 9 * HOUR))];
    const sent = await post(c, new Date(day(-1).getTime() + 9 * HOUR), { status: "published" });
    const all = [...tomorrow, ...rest, sent].map((p) => p.id);

    const first = await send(c, null, `Add "${CTA}" to the captions of all scheduled posts tomorrow.`);
    const conv = first.task!.conversationId!;
    expect((await send(c, conv, "yes")).task!.status).toBe("completed");
    const afterFirst = await snapshot(all);
    for (const p of tomorrow) expect(count((await ig(p.id)).caption, CTA)).toBe(1);
    for (const p of rest) expect(count((await ig(p.id)).caption, CTA)).toBe(0);

    // ---- 11: the text and "the remaining posts" both come from the stored operation, never from a guess.
    const r11 = await send(c, conv, "Add the same CTA to the remaining posts.");
    expect(r11.run).toBeNull();
    const u11 = await understood(r11.task!.id);
    expect(u11.row.id).not.toBe(first.task!.id);
    expect(u11.e.action).toBe("append_caption");
    expect(u11.e.text).toBe(CTA);
    expect(u11.e.excludeOperationId).toBe(first.task!.operation!.id);
    expect(u11.e.statuses).toEqual(["scheduled"]);
    expect(u11.e.allDates).toBe(true);
    expect(u11.tools[0]).toBe("bulk_append_caption_text");
    expect(u11.row.status).toBe("awaiting_approval");
    const op11 = r11.task!.operation!;
    expect(op11.counts).toMatchObject({ posts: 3, pending: 3 });
    expect([...new Set((await rowsOf(op11.id)).map((x) => x.postId))].sort()).toEqual(rest.map((p) => p.id).sort());
    expect(await snapshot(all)).toEqual(afterFirst);

    // ---- 12: a correction to the open task: same task, same text, same posts, Instagram only, a NEW preview.
    const r12 = await send(c, conv, "No, only Instagram.");
    expect(r12.run).toBeNull();
    expect(r12.task!.id).toBe(r11.task!.id);
    const u12 = await understood(r12.task!.id);
    expect(u12.e.action).toBe("append_caption");
    expect(u12.e.text).toBe(CTA);
    expect(u12.e.platforms).toEqual(["instagram"]);
    expect(u12.e.excludeOperationId).toBe(first.task!.operation!.id);
    expect(u12.row.status).toBe("awaiting_approval");
    expect(u12.row.turns).toBe(2);
    const op12 = r12.task!.operation!;
    expect(op12.id).not.toBe(op11.id);
    expect(op12.platforms).toEqual(["instagram"]);
    expect(op12.accounts).toEqual(["@maya"]);
    expect(op12.counts).toMatchObject({ posts: 3, pending: 3, total: 3 });
    expect((await opOf(op11.id)).status).toBe("superseded");
    expect(await snapshot(all)).toEqual(afterFirst);
    // The preview that was replaced can no longer be approved.
    expect(await db.agentTask.count({ where: { ownerId: c.user.id } })).toBe(2);

    const yes = await send(c, conv, "yes");
    expect(yes.task!.status).toBe("completed");
    expect(yes.reply!.text).toContain("3 posts updated");
    for (const p of rest) {
      expect((await ig(p.id)).caption).toBe(`${afterFirst.find((x) => x.id === p.id)!.targets.find((t) => t.platform === "instagram")!.caption}\n\n${CTA}`);
      expect(count((await yt(p.id)).description, CTA)).toBe(0);
    }
    const end = await snapshot(all);
    for (const id of [...tomorrow.map((p) => p.id), sent.id]) expect(end.find((p) => p.id === id)).toEqual(afterFirst.find((p) => p.id === id)!);
    expect(await db.agentRun.count({ where: { ownerId: c.user.id } })).toBe(0);
  }, 90_000);

  test("13 Continue the previous task: a change paused by the emergency stop carries on from where it stopped", async () => {
    const c = await creator();
    const w = weekStart();
    const ids: string[] = [];
    for (let i = 0; i < 45; i++) ids.push((await post(c, new Date(w.getTime() + HOUR + i * 3 * HOUR), { only: "instagram" })).id);
    const first = await send(c, null, `Add "${CTA}" to all scheduled captions this week.`);
    const conv = first.task!.conversationId!;
    expect(first.task!.operation!.counts.posts).toBe(45);
    await tasks.approveTask(c.session, first.task!.id, { budgetMs: 1 });
    await db.agentSettings.upsert({ where: { ownerId: c.user.id }, create: { ownerId: c.user.id, stoppedAt: new Date() }, update: { stoppedAt: new Date() } });
    await tasks.advanceTask(c.session, first.task!.id);
    const paused = (await tasks.taskView(c.user.id, first.task!.id))!;
    expect(paused.status).toBe("paused");
    const doneSoFar = paused.operation!.counts.done;
    expect(doneSoFar).toBeGreaterThan(0);
    expect(doneSoFar).toBeLessThan(45);
    expect(count((await ig(ids[44]!)).caption, CTA)).toBe(0);

    await db.agentSettings.update({ where: { ownerId: c.user.id }, data: { stoppedAt: null } });
    const r = await send(c, conv, "Continue the previous task.");
    expect(r.run).toBeNull();
    expect(r.task!.id).toBe(first.task!.id);
    expect(r.task!.status).toBe("completed");
    expect(r.task!.operation!.counts).toMatchObject({ posts: 45, changed: 45, failed: 0, done: 45, total: 45 });
    expect(r.reply!.text).toContain("45 posts updated");
    // Every post has it exactly once: the ones done before the pause were not done again.
    for (const id of ids) expect(count((await ig(id)).caption, CTA)).toBe(1);
    expect(await db.agentTask.count({ where: { ownerId: c.user.id } })).toBe(1);
    expect(await db.agentOperation.count({ where: { ownerId: c.user.id } })).toBe(1);
  }, 90_000);

  test("14 Cancel that operation: the preview is dropped and nothing is written", async () => {
    const c = await creator();
    const w = weekStart();
    const posts = [await post(c, new Date(w.getTime() + 30 * HOUR)), await post(c, new Date(w.getTime() + 60 * HOUR))];
    const all = posts.map((p) => p.id);
    const before = await snapshot(all);
    const jobs0 = jobs.length;
    const first = await send(c, null, `Add "${CTA}" to all scheduled captions this week.`);
    expect(first.task!.status).toBe("awaiting_approval");

    const r = await send(c, first.task!.conversationId, "Cancel that operation.");
    expect(r.run).toBeNull();
    expect(r.task!.id).toBe(first.task!.id);
    expect(r.task!.status).toBe("cancelled");
    expect(r.reply!.text).toBe("Cancelled. Nothing was changed.");
    expect((await opOf(first.task!.operation!.id)).status).toBe("cancelled");
    expect(await snapshot(all)).toEqual(before);
    expect(jobs.length).toBe(jobs0);
    // A cancelled preview can't be approved afterwards, and no monthly task was used.
    await tasks.approveTask(c.session, first.task!.id, { budgetMs: 5_000 });
    expect(await snapshot(all)).toEqual(before);
    expect(await db.featureUse.count({ where: { userId: c.user.id, feature: "agent_run" } })).toBe(0);
  }, 60_000);
});

describe("R1565 eval: a message the rules don't know", () => {
  test("the model gives words only; dates and posts still come from the resolver and the database", async () => {
    const c = await creator();
    const other = await creator();
    const w = weekStart();
    const mine = [await post(c, new Date(w.getTime() + 30 * HOUR)), await post(c, new Date(w.getTime() + 60 * HOUR))];
    const nextWeek = await post(c, new Date(w.getTime() + 9 * DAY));
    const foreign = await post(other, new Date(w.getTime() + 30 * HOUR));
    const text = "For my posts going out this week, could you tack Try it free at outlly.com onto the bottom?";
    // A model that also tries to hand over ids and dates of its own: they are not part of the contract and are dropped.
    model.script.push({ has: "tack Try it free", out: { kind: "request", action: "append_caption", text: CTA, statuses: ["scheduled"], dateWords: "this week", postIds: [foreign.id, nextWeek.id], from: "2020-01-01T00:00:00.000Z", to: "2099-01-01T00:00:00.000Z" } });
    const ai0 = model.calls.length;

    const r = await send(c, null, text);
    expect(r.run).toBeNull();
    expect(model.calls.length).toBe(ai0 + 1);
    const u = await understood(r.task!.id);
    expect(u.row.source).toBe("model");
    expect(u.row.aiCalls).toBe(1);
    expect(u.e.action).toBe("append_caption");
    expect(u.e.text).toBe(CTA);
    expect(u.e.range!.from).toBe(w.toISOString());
    expect(u.e.range!.to).toBe(new Date(w.getTime() + 7 * DAY).toISOString());
    expect(u.row.status).toBe("awaiting_approval");
    expect([...new Set((await rowsOf(r.task!.operation!.id)).map((x) => x.postId))].sort()).toEqual(mine.map((p) => p.id).sort());
    expect(JSON.stringify(u.e)).not.toContain(foreign.id);
    expect(JSON.stringify(u.e)).not.toContain("2099");
  }, 60_000);
});
