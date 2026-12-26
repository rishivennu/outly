/**
 * R1588 scheduling assistant, end to end through the engine on the test database (no model, no planner).
 * "Check my calendar and spread all scheduled reels across one reel per day at 10 PM.": the agent finds the reels
 * itself, sees the crowded days, plans new dates around what is already booked, shows one plan, applies it on one
 * yes, re-queues each post, reads the calendar back and finds no day with more than one reel. Then the follow-ups
 * ("At 10 PM", "Make it 8 AM instead"), a plan gone stale, undo, a cross-post the agent may not fully manage,
 * Autopilot, and the read-only scheduling tools.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
const planner = { calls: [] as string[] };
mock.module("../lib/agent/planner", () => ({
  planRun: async (p: { instruction?: string }) => {
    planner.calls.push(p?.instruction ?? "");
    return { intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["What should I write about?"], source: "keywords" };
  },
}));
const model = { calls: 0 };
mock.module("../lib/agent/ai", () => ({
  agentModel: async () => {
    model.calls++;
    return null;
  },
}));

type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let tasks: typeof import("../lib/agent/task");
let settings: typeof import("../lib/agent/settings");
let schedule: typeof import("../lib/agent/tools/schedule");
let encrypt: (s: string) => string;
const jobs: { name: string; data: unknown; opts?: { delayMs?: number; jobId?: string } }[] = [];

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async (name: string, data: unknown, opts?: { delayMs?: number; jobId?: string }) => void jobs.push({ name, data, opts }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  tasks = await import("../lib/agent/task");
  settings = await import("../lib/agent/settings");
  schedule = await import("../lib/agent/tools/schedule");
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const TZ = "Asia/Kolkata";
const OFF = 330 * 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ACCEPT = "Check my calendar and spread all scheduled reels across one reel per day at 10 PM.";
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const key = () => `k-${tag()}`;
/** Midnight in Kolkata, `d` days from today there. */
const midnight = (d = 0) => {
  const local = new Date(Date.now() + OFF);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + d * DAY - OFF);
};
const at = (d: number, h: number) => new Date(midnight(d).getTime() + h * HOUR);

async function creator() {
  const t = tag();
  const user = await db.user.create({ data: { name: `S${t}`, email: `r1588-${t}@test.dev`, passwordHash: "x", timezone: TZ } });
  const plan = await db.plan.create({ data: { slug: `r1588-${t}`, name: "Agent R1588", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 30, agentReplies: 5, aiDaily: 0 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "maya", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${t}`, username: "mayatube", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: TZ } as unknown as Session;
  return { user, session, ig, yt, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;

let seq = 0;
async function post(c: Creator, when: Date, o: { title?: string; status?: "scheduled" | "published"; format?: string; youtube?: boolean } = {}) {
  const n = ++seq;
  const status = o.status ?? "scheduled";
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `reel-${n}.mp4`, storageKey: `r1588/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title: o.title ?? `Reel ${n}`, format: o.format ?? "video", scheduledAt: when, publishedAt: status === "published" ? when : null } });
  const ps = status === "published" ? "published" : "pending";
  await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: `Caption ${n} #reel`, hashtags: "#one #two", platformStatus: ps } });
  if (o.youtube) await db.postTarget.create({ data: { postId: p.id, platform: "youtube", socialAccountId: c.yt.id, title: `Title ${n}`, description: `Caption ${n}`, platformStatus: ps } });
  return p;
}

/**
 * Today one reel already went out on Instagram. In two days: three Instagram reels and one video to Instagram and
 * YouTube; the day after: three more reels. Also a photo post, and another creator's reel.
 */
async function calendar() {
  const c = await creator();
  const other = await creator();
  const published = await post(c, new Date(midnight(0).getTime() + 60_000), { status: "published", title: "Went out today" });
  const reels = [
    await post(c, at(2, 9), { title: "Morning tip" }),
    await post(c, at(2, 12), { title: "Lunch hack" }),
    await post(c, at(2, 15), { title: "Studio tour" }),
    await post(c, at(2, 18), { title: "Launch", youtube: true }),
    await post(c, at(3, 9), { title: "Q and A" }),
    await post(c, at(3, 12), { title: "Behind the scenes" }),
    await post(c, at(3, 15), { title: "Outtakes" }),
  ];
  const photo = await post(c, at(2, 20), { format: "photo", title: "Poster" });
  const foreign = await post(other, at(2, 10), { title: "Not mine" });
  return { c, other, published, reels, photo, foreign, all: [published, ...reels, photo, foreign].map((p) => p.id) };
}
const send = (s: Session, conversationId: string | null, text: string) => engine.sendMessage(s, conversationId, { text, clientKey: key() }, { budgetMs: 20_000 });
const timeOf = async (id: string) => (await db.post.findUniqueOrThrow({ where: { id }, select: { scheduledAt: true } })).scheduledAt?.toISOString() ?? null;
const times = (ids: string[]) => Promise.all(ids.map(timeOf));
/** Everything but the dates: captions, hashtags, titles, destinations, statuses, media. */
const content = async (ids: string[]) =>
  (
    await db.post.findMany({
      where: { id: { in: ids } },
      select: { id: true, status: true, title: true, mediaId: true, format: true, targets: { select: { platform: true, socialAccountId: true, caption: true, hashtags: true, title: true, description: true, platformStatus: true }, orderBy: { platform: "asc" } } },
      orderBy: { id: "asc" },
    })
  ).map((p) => JSON.stringify(p));
const tenPm = (from: number, n: number) => Array.from({ length: n }, (_, i) => at(from + i, 22).toISOString());

describe("R1588 the acceptance sentence, end to end", () => {
  test("found, planned around what is booked, one approval, re-queued, read back, one reel a day", async () => {
    const f = await calendar();
    const ids = f.reels.map((p) => p.id);
    const before = await times(f.all);
    const looks = await content(f.all);
    const jobsBefore = jobs.length;

    const r = await send(f.c.session, null, ACCEPT);
    expect(r.run).toBeNull();
    const t = r.task!;
    expect(t.action).toBe("redistribute");
    expect(t.status).toBe("awaiting_approval");
    const op = t.operation!;
    expect(op.kind).toBe("redistribute");
    expect(op.status).toBe("preview");
    expect(op.schedule).toMatchObject({ total: 7, destinations: 8, conflictDays: 2, moving: 7, already: 0, blocked: 0, noSlot: 0, frequency: "one reel a day", time: "10:00 PM", timeSource: "asked", tz: TZ, start: "tomorrow", order: "original" });
    expect(op.schedule!.accounts.sort()).toEqual(["@maya", "@mayatube"]);
    const say = r.reply!.text;
    expect(say).toContain("I found 7 upcoming reels on @maya, @mayatube (8 destinations");
    expect(say).toContain("2 days go over one reel a day right now.");
    expect(say).toContain("I'll move all 7 to one reel a day at 10:00 PM (Asia/Kolkata), starting tomorrow");
    expect(say).toContain("Nothing moves until you approve.");
    expect(say).not.toMatch(/post id|\bIDs?\b/i);
    // A preview writes nothing and queues nothing; the planner and the model are never asked.
    expect(await times(f.all)).toEqual(before);
    expect(jobs.length).toBe(jobsBefore);
    expect(planner.calls).toEqual([]);

    const done = await tasks.approveTask(f.c.session, t.id, { budgetMs: 20_000 });
    expect(done.status).toBe("completed");
    expect(done.operation!.outcome).toBe("completed");
    expect(done.operation!.verify).toMatchObject({ rescheduled: 7, already: 0, blocked: 0, failed: 0, remainingConflicts: 0, lost: 0, duplicated: 0, queued: 7 });
    // In their original order, one a day at 10 PM from tomorrow (today's reel already went out).
    expect(await times(ids)).toEqual(tenPm(1, 7));
    // Only the dates moved; the photo, the published reel and the other creator's reel kept theirs.
    expect(await content(f.all)).toEqual(looks);
    expect(await times([f.published.id, f.photo.id, f.foreign.id])).toEqual([before[0]!, before[8]!, before[9]!]);
    // One publishing job per moved post, at its new time.
    const queued = jobs.slice(jobsBefore).filter((j) => j.name === "SCHEDULED_POST");
    expect(queued.map((j) => (j.data as { postId: string }).postId).sort()).toEqual([...ids].sort());
    expect(queued.every((j) => j.opts?.jobId?.startsWith("sched-"))).toBe(true);

    // The same yes again changes nothing and queues nothing.
    const jobsAfter = jobs.length;
    await tasks.approveTask(f.c.session, t.id, { budgetMs: 20_000 });
    expect(await times(ids)).toEqual(tenPm(1, 7));
    expect(jobs.length).toBe(jobsAfter);

    // Asked again, the calendar answers for itself: no day over one reel.
    const q = await send(f.c.session, t.conversationId, "Are there multiple reels scheduled on the same day?");
    expect(q.task!.action).toBe("check_schedule");
    expect(q.task!.status).toBe("completed");
    expect(q.reply!.text).toContain("7 reels are scheduled");
    expect(q.reply!.text).toContain("No account goes over one reel a day");
    expect(planner.calls).toEqual([]);
  }, 90_000);

  test("before the spread, the calendar question names the crowded days, titles, times and accounts", async () => {
    const f = await calendar();
    const q = await send(f.c.session, null, "Are there multiple reels scheduled on the same day?");
    expect(q.task!.action).toBe("check_schedule");
    expect(q.task!.status).toBe("completed");
    expect(q.task!.operation).toBeNull();
    const say = q.reply!.text;
    expect(say).toContain("7 reels are scheduled");
    expect(say).toContain("“Launch” goes to Instagram @maya and YouTube @mayatube: one reel on 2 accounts, not a clash.");
    expect(say).toContain("2 days go over one reel a day:");
    expect(say).toContain("on Instagram @maya: “Morning tip” at 9:00 AM, “Lunch hack” at 12:00 PM, “Studio tour” at 3:00 PM and “Launch” at 6:00 PM.");
    expect(say).toContain("Say “spread them out, one reel a day” and I'll plan the fix.");
    expect(q.task!.list!.lines.length).toBe(7);

    // The words it suggests, said in the same chat, plan those reels.
    const next = await send(f.c.session, q.task!.conversationId, "spread them out, one reel a day");
    expect(next.task!.id).not.toBe(q.task!.id);
    expect(next.task!.action).toBe("redistribute");
    expect(next.task!.status).toBe("awaiting_approval");
    // No time named: each reel keeps its time of day, so "Lunch hack" already sits on its right day.
    expect(next.task!.operation!.schedule).toMatchObject({ total: 7, moving: 6, already: 1, conflictDays: 2, timeSource: "kept", start: "tomorrow" });
  }, 60_000);
});

describe("R1588 one plan through the conversation", () => {
  test("spread, then 'At 10 PM', then 'Make it 8 AM instead': the same task, a fresh plan each time, applied on yes", async () => {
    const f = await calendar();
    const ids = f.reels.map((p) => p.id);
    const before = await times(ids);
    const a = await send(f.c.session, null, "Spread all my scheduled reels across one post per day.");
    expect(a.task!.status).toBe("awaiting_approval");
    expect(a.task!.operation!.schedule).toMatchObject({ total: 7, time: null, timeSource: "kept" });
    expect(a.reply!.text).toContain("each keeping its time of day");

    const b = await send(f.c.session, a.task!.conversationId, "At 10 PM.");
    expect(b.task!.id).toBe(a.task!.id);
    expect(b.task!.status).toBe("awaiting_approval");
    expect(b.task!.operation!.id).not.toBe(a.task!.operation!.id);
    expect(b.task!.operation!.schedule).toMatchObject({ time: "10:00 PM", timeSource: "asked", total: 7 });
    expect(b.reply!.text.startsWith("Updated the plan: 10:00 PM.")).toBe(true);

    const c = await send(f.c.session, a.task!.conversationId, "Make it 8 AM instead");
    expect(c.task!.id).toBe(a.task!.id);
    expect(c.task!.operation!.schedule).toMatchObject({ time: "8:00 AM", total: 7, frequency: "one reel a day" });
    expect(c.reply!.text.startsWith("Updated the plan: 8:00 AM instead of 10:00 PM.")).toBe(true);
    // Nothing moved while the plan was being shaped, and nothing was asked for.
    expect(await times(ids)).toEqual(before);
    expect(planner.calls).toEqual([]);
    expect(`${a.reply!.text} ${b.reply!.text} ${c.reply!.text}`).not.toMatch(/upload|post id|which posts/i);

    const yes = await send(f.c.session, a.task!.conversationId, "yes");
    expect(yes.task!.id).toBe(a.task!.id);
    const view = await tasks.taskView(f.c.user.id, a.task!.id);
    expect(view!.status).toBe("completed");
    expect(await times(ids)).toEqual(Array.from({ length: 7 }, (_, i) => at(1 + i, 8).toISOString()));
  }, 90_000);

  test("two per day, then weekdays only: the count stays when the day rule is added", async () => {
    const f = await calendar();
    const a = await send(f.c.session, null, ACCEPT);
    const b = await send(f.c.session, a.task!.conversationId, "two per day instead");
    expect(b.task!.id).toBe(a.task!.id);
    expect(b.task!.operation!.schedule!.frequency).toBe("two reels a day");
    const c = await send(f.c.session, a.task!.conversationId, "weekdays only");
    expect(c.task!.id).toBe(a.task!.id);
    expect(c.task!.operation!.schedule!.frequency).toBe("two reels a day, weekdays only");
  }, 90_000);
});

describe("R1588 safety", () => {
  test("a plan the calendar has moved past is never applied: a fresh plan comes back for a new yes", async () => {
    const f = await calendar();
    const ids = f.reels.map((p) => p.id);
    const a = await send(f.c.session, null, ACCEPT);
    const old = a.task!.operation!.id;
    // A hand edit in the Calendar after the plan was shown.
    await db.post.update({ where: { id: ids[6]! }, data: { scheduledAt: at(9, 7) } });
    const before = await times(ids);

    const fresh = await tasks.approveTask(f.c.session, a.task!.id, { budgetMs: 20_000 });
    expect(fresh.status).toBe("awaiting_approval");
    expect(fresh.operation!.id).not.toBe(old);
    expect((await db.agentOperation.findUniqueOrThrow({ where: { id: old } })).status).toBe("superseded");
    expect(JSON.stringify(fresh)).toContain("Your calendar changed since this plan was made");
    expect(await times(ids)).toEqual(before);

    const done = await tasks.approveTask(f.c.session, a.task!.id, { budgetMs: 20_000 });
    expect(done.status).toBe("completed");
    expect(done.operation!.verify).toMatchObject({ rescheduled: 7, remainingConflicts: 0, failed: 0 });
    expect(await times(ids)).toEqual(tenPm(1, 7));
  }, 90_000);

  test("undo puts every reel back on its own date", async () => {
    const f = await calendar();
    const ids = f.reels.map((p) => p.id);
    const before = await times(ids);
    const a = await send(f.c.session, null, ACCEPT);
    await tasks.approveTask(f.c.session, a.task!.id, { budgetMs: 20_000 });
    expect(await times(ids)).toEqual(tenPm(1, 7));
    const u = await send(f.c.session, a.task!.conversationId, "undo that");
    expect(u.reply!.text).not.toContain("can't be undone");
    expect(await times(ids)).toEqual(before);
  }, 90_000);

  test("a cross-post the agent may not fully manage keeps its date and is reported as blocked, never 'nothing to change'", async () => {
    const f = await calendar();
    await settings.saveAgentSettings(f.c.user.id, f.c.user.id, { permissions: { accounts: [f.c.ig.id] } });
    const ids = f.reels.map((p) => p.id);
    const launch = f.reels[3]!.id;
    const launchAt = await timeOf(launch);
    const a = await send(f.c.session, null, ACCEPT);
    expect(a.task!.status).toBe("awaiting_approval");
    expect(a.task!.operation!.schedule).toMatchObject({ total: 7, moving: 6, blocked: 1 });
    expect(a.reply!.text).toContain("1 reel can't be moved yet");
    expect(a.reply!.text).not.toMatch(/nothing needs to move|no changes required/i);

    const done = await tasks.approveTask(f.c.session, a.task!.id, { budgetMs: 20_000 });
    expect(done.operation!.verify).toMatchObject({ rescheduled: 6, blocked: 1, failed: 0, remainingConflicts: 0 });
    expect(done.operation!.outcome).not.toBe("no_changes");
    // The blocked video keeps its day on Instagram, so the spread steps over that day.
    expect(await timeOf(launch)).toBe(launchAt);
    const moved = await times(ids.filter((x) => x !== launch));
    expect(moved).toEqual([at(1, 22), at(3, 22), at(4, 22), at(5, 22), at(6, 22), at(7, 22)].map((d) => d.toISOString()));
  }, 90_000);

  test("under Autopilot the spread runs without a question and still reads the calendar back", async () => {
    const f = await calendar();
    await settings.saveAgentSettings(f.c.user.id, f.c.user.id, { autonomy: "auto_reversible", autoMaxPosts: 20 });
    const ids = f.reels.map((p) => p.id);
    const r = await send(f.c.session, null, ACCEPT);
    const view = await tasks.taskView(f.c.user.id, r.task!.id);
    expect(["completed", "verifying", "executing"]).toContain(view!.status);
    expect(r.reply!.text).toContain("I moved all 7");
    expect(r.reply!.text).not.toContain("until you approve");
    if (view!.status !== "completed") await tasks.advanceTask(f.c.session, r.task!.id, { budgetMs: 20_000 });
    expect(await times(ids)).toEqual(tenPm(1, 7));
  }, 90_000);
});

describe("R1588 the scheduling tools read Outlly's own calendar", () => {
  test("availability, conflicts, accounts and a dry-run plan change nothing", async () => {
    const f = await calendar();
    const ids = f.reels.map((p) => p.id);
    const before = await times(ids);
    const who = await tasks.whoOf(f.c.session);
    const ctx = { taskId: null, conversationId: null };
    const run = (name: string, input: unknown) => schedule.getScheduleTool(name)!.run(who, input, ctx);

    const scope = await run("resolve_account_scope", {});
    expect(scope.accounts.map((a: { name: string }) => a.name).sort()).toEqual(["@maya", "@mayatube"]);

    const avail = await run("get_calendar_availability", { format: "video", toTime: { h: 22, min: 0 }, days: 5 });
    expect(avail.tz).toBe(TZ);
    expect(avail.days.map((d: { free: boolean }) => d.free)).toEqual([false, true, false, false, true]);
    expect(avail.firstFree).toBe("Tomorrow");

    const conflicts = await run("detect_scheduling_conflicts", { format: "video", allDates: true });
    expect(conflicts.total).toBe(7);
    expect(conflicts.conflictDays).toBe(2);
    expect(conflicts.exact).toBe(0);
    expect(conflicts.conflictIds.sort()).toEqual([...ids].sort());

    const plan = await run("generate_redistribution_plan", { format: "video", frequency: { perDay: 1, everyDays: null, perWeek: null, days: null }, toTime: { h: 22, min: 0 } });
    expect(plan.total).toBe(7);
    expect(plan.schedule).toMatchObject({ moving: 7, start: "tomorrow" });
    expect(plan.moves.map((m: { title: string }) => m.title)).toEqual(["Morning tip", "Lunch hack", "Studio tour", "Launch", "Q and A", "Behind the scenes", "Outtakes"]);
    expect(plan.moves.map((m: { to: string }) => m.to)).toEqual(tenPm(1, 7));

    expect(await times(ids)).toEqual(before);
    expect(await db.agentOperation.count({ where: { ownerId: f.c.user.id } })).toBe(0);
    expect(jobs.filter((j) => ids.includes((j.data as { postId?: string })?.postId ?? "")).length).toBe(0);
  }, 60_000);

  test("list_scheduled_posts reads past the first page: every post counted, later lines by offset", async () => {
    const c = await creator();
    const made: string[] = [];
    for (let i = 0; i < 34; i++) made.push((await post(c, at(1 + (i % 9), 8 + (i % 12)), { title: `Paged ${i}` })).id);
    const posts = await import("../lib/agent/tools/posts");
    const registry = await import("../lib/agent/registry");
    const who = await tasks.whoOf(c.session);
    type Out = { lines: { id: string }[]; total: number; truncated: boolean; next: number | null };
    const list = (input: unknown) => posts.runOpsTool<Out>(registry.getOpsTool("list_scheduled_posts")!, who, input, { taskId: null, conversationId: null });
    const first = await list({});
    expect(first.total).toBe(34);
    expect(first.truncated).toBe(false);
    expect(first.lines.length).toBe(posts.LIST_LINES);
    expect(first.next).toBe(posts.LIST_LINES);
    const rest = await list({ offset: first.next });
    expect(rest.lines.length).toBe(34 - posts.LIST_LINES);
    expect(rest.next).toBeNull();
    const seen = [...first.lines, ...rest.lines].map((l) => l.id);
    expect(new Set(seen).size).toBe(34);
    expect([...seen].sort()).toEqual([...made].sort());
  }, 90_000);

  test("validate, verify and roll back a stored plan", async () => {
    const f = await calendar();
    const ids = f.reels.map((p) => p.id);
    const before = await times(ids);
    const who = await tasks.whoOf(f.c.session);
    const ctx = { taskId: null, conversationId: null };
    const run = (name: string, input: unknown) => schedule.getScheduleTool(name)!.run(who, input, ctx);
    const a = await send(f.c.session, null, ACCEPT);
    const opId = a.task!.operation!.id;

    expect(await run("validate_scheduling_plan", { operationId: opId })).toMatchObject({ ok: true, stale: false, pending: 7, conflicts: 0 });
    await tasks.approveTask(f.c.session, a.task!.id, { budgetMs: 20_000 });
    const v = await run("verify_schedule_changes", { operationId: opId });
    expect(v.verify).toMatchObject({ rescheduled: 7, remainingConflicts: 0 });

    const ask = await run("rollback_schedule_changes", { operationId: opId });
    expect(ask).toMatchObject({ needsConfirmation: true, undone: 0, posts: 7 });
    expect(await times(ids)).toEqual(tenPm(1, 7));
    const back = await run("rollback_schedule_changes", { operationId: opId, confirm: true });
    expect(back.needsConfirmation).toBe(false);
    expect(await times(ids)).toEqual(before);
  }, 90_000);
});

/** A scheduled (or published) reel to exactly these destinations; `account: null` is a destination not pinned to an account. */
async function reelTo(c: Creator, when: Date, to: { platform: string; account: string | null }[], o: { title?: string; status?: "scheduled" | "published" } = {}) {
  const n = ++seq;
  const status = o.status ?? "scheduled";
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `reel-${n}.mp4`, storageKey: `r1588/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title: o.title ?? `Reel ${n}`, format: "video", scheduledAt: when, publishedAt: status === "published" ? when : null } });
  for (const t of to) await db.postTarget.create({ data: { postId: p.id, platform: t.platform, socialAccountId: t.account, caption: `Caption ${n}`, platformStatus: status === "published" ? "published" : "pending" } });
  return p;
}
/** The creator's calendar day of a time, as a day number. */
const dayOf = (iso: string | null) => (iso ? Math.floor((new Date(iso).getTime() + OFF) / DAY) : null);
const verifyTool = async (c: Creator, operationId: string) => schedule.getScheduleTool("verify_schedule_changes")!.run(await tasks.whoOf(c.session), { operationId }, { taskId: null, conversationId: null });

describe("R1588 review fixes", () => {
  test("destinations not pinned to an account still use up their day: never stacked on one evening", async () => {
    const c = await creator();
    const ids = [
      (await reelTo(c, at(2, 9), [{ platform: "instagram", account: null }])).id,
      (await reelTo(c, at(2, 12), [{ platform: "instagram", account: null }])).id,
      (await reelTo(c, at(2, 15), [{ platform: "instagram", account: null }])).id,
    ];
    const a = await send(c.session, null, ACCEPT);
    expect(a.task!.action).toBe("redistribute");
    if (a.task!.status === "awaiting_approval") await tasks.approveTask(c.session, a.task!.id, { budgetMs: 20_000 });
    const days = (await times(ids)).map(dayOf);
    expect(new Set(days).size).toBe(3);
  }, 90_000);

  test("a post the plan can't move stays, keeps its day, and the plan still applies around it", async () => {
    const c = await creator();
    await reelTo(c, new Date(midnight(0).getTime() + 60_000), [{ platform: "instagram", account: c.ig.id }], { status: "published" });
    const first = await reelTo(c, at(3, 8), [{ platform: "instagram", account: c.ig.id }], { title: "First" });
    const stuck = await reelTo(c, at(3, 9), [{ platform: "instagram", account: c.ig.id }], { title: "Stuck" });
    const last = await reelTo(c, at(3, 10), [{ platform: "instagram", account: c.ig.id }], { title: "Last" });
    // The same file is already booked as a photo at the evening the plan would give "Stuck": the Calendar refuses that.
    const s = await db.post.findUniqueOrThrow({ where: { id: stuck.id }, select: { mediaId: true } });
    const twin = await db.post.create({ data: { userId: c.user.id, mediaId: s.mediaId, status: "scheduled", title: "Twin", format: "photo", scheduledAt: at(2, 22) } });
    await db.postTarget.create({ data: { postId: twin.id, platform: "instagram", socialAccountId: c.ig.id, caption: "Twin", platformStatus: "pending" } });
    const a = await send(c.session, null, ACCEPT);
    const op = a.task!.operation!;
    expect(op.kind).toBe("redistribute");
    expect(op.schedule).toMatchObject({ moving: 2 });
    const done = await tasks.approveTask(c.session, a.task!.id, { budgetMs: 20_000 });
    // Never refused as "your calendar changed" for a calendar nobody touched.
    expect(done.operation!.status).not.toBe("superseded");
    expect(await timeOf(stuck.id)).toBe(at(3, 9).toISOString());
    expect(await times([first.id, last.id])).toEqual([at(1, 22).toISOString(), at(2, 22).toISOString()]);
    expect((await verifyTool(c, op.id)).verify).toMatchObject({ rescheduled: 2, remainingConflicts: 0 });
  }, 90_000);

  test("a post going to an account that needs reconnecting keeps its date and is reported as blocked", async () => {
    const c = await creator();
    const old = await db.socialAccount.create({ data: { userId: c.user.id, platform: "instagram", platformUserId: `mock-ig-old-${c.t}`, username: "maya.old", accessToken: encrypt("tok"), status: "needs_reconnect" } });
    const ok = await reelTo(c, at(2, 9), [{ platform: "instagram", account: c.ig.id }]);
    const down = await reelTo(c, at(2, 12), [{ platform: "instagram", account: c.ig.id }, { platform: "instagram", account: old.id }]);
    const a = await send(c.session, null, ACCEPT);
    expect(a.task!.operation!.schedule).toMatchObject({ total: 2, moving: 1, blocked: 1 });
    await tasks.approveTask(c.session, a.task!.id, { budgetMs: 20_000 });
    expect(await timeOf(down.id)).toBe(at(2, 12).toISOString());
    expect(dayOf(await timeOf(ok.id))).not.toBe(dayOf(at(2, 12).toISOString()));
    const row = await db.agentOperationChange.findFirstOrThrow({ where: { operationId: a.task!.operation!.id, postId: down.id } });
    expect(row.code).toBe("blocked_account_auth");
    expect(row.reason).toContain("@maya.old needs you to reconnect");
  }, 90_000);

  test("spreading Instagram reels never double-books the YouTube account a cross-post also goes to", async () => {
    const c = await creator();
    // YouTube is taken every day from today to day 4 by its own videos.
    await reelTo(c, new Date(midnight(0).getTime() + 60_000), [{ platform: "youtube", account: c.yt.id }], { status: "published" });
    for (let d = 1; d <= 4; d++) await reelTo(c, at(d, 9), [{ platform: "youtube", account: c.yt.id }]);
    const solo = await reelTo(c, at(2, 9), [{ platform: "instagram", account: c.ig.id }], { title: "Solo" });
    const cross = await reelTo(c, at(2, 12), [{ platform: "instagram", account: c.ig.id }, { platform: "youtube", account: c.yt.id }], { title: "Cross" });
    const a = await send(c.session, null, "spread my instagram reels one per day at 10 PM");
    expect(a.task!.action).toBe("redistribute");
    const done = await tasks.approveTask(c.session, a.task!.id, { budgetMs: 20_000 });
    expect(done.operation!.verify).toMatchObject({ remainingConflicts: 0 });
    const today = dayOf(new Date().toISOString())!;
    expect(dayOf(await timeOf(cross.id))! - today).toBeGreaterThanOrEqual(5);
    expect(dayOf(await timeOf(solo.id))).not.toBe(dayOf(await timeOf(cross.id)));
  }, 90_000);
});
