/**
 * R1589: the shared calendar service against the test database: loading the calendar (cross-posts as one item,
 * holds), planning a batch around what is booked, the commit re-check inside the scheduling lock (409
 * calendar_conflict, nothing written), "keep selected dates" with confirmations, single-post posting limits,
 * the lock itself, and verification of rows and publishing jobs.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { addDays, atLocal, civilAt, civilKey } from "../lib/agent/dates-core";

const TZ = "Asia/Kolkata";
let db: typeof import("../lib/db").db;
let cal: typeof import("../lib/schedule/calendar-server");
let bulk: typeof import("../lib/posts/bulk-server");
let guard: typeof import("../lib/posts/guard-server");
let encrypt: typeof import("../lib/crypto").encrypt;
type Job = { name: string; data: unknown; opts?: { jobId?: string; delayMs?: number } };
const g = globalThis as unknown as { __queueBackend?: unknown };
let jobs: Job[] = [];
let previous: unknown;
/** When false, `waiting` says the job is missing (to see verify add it again). */
let jobsVisible = true;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  cal = await import("../lib/schedule/calendar-server");
  bulk = await import("../lib/posts/bulk-server");
  guard = await import("../lib/posts/guard-server");
  ({ encrypt } = await import("../lib/crypto"));
  previous = g.__queueBackend;
  g.__queueBackend = {
    add: async (name: string, data: unknown, opts?: Job["opts"]) => void jobs.push({ name, data, opts }),
    waiting: async (_q: string, jobId: string) => jobsVisible && jobs.some((j) => j.opts?.jobId === jobId),
  };
}, 60_000);
afterAll(() => {
  g.__queueBackend = previous;
});

let n = 0;
async function creator(platforms: string[] = ["instagram", "youtube"]) {
  const u = await db.user.create({ data: { name: "Cal", email: `r1589-${++n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: TZ } });
  const accounts: Record<string, string> = {};
  for (const p of platforms) accounts[p] = (await db.socialAccount.create({ data: { userId: u.id, platform: p, platformUserId: `${p}-${u.id}`, username: `me_${p}`, accessToken: encrypt("tok"), status: "connected" } })).id;
  const media = await Promise.all(
    Array.from({ length: 6 }, (_, i) => db.media.create({ data: { userId: u.id, originalFilename: `part${i + 1}.mp4`, storageKey: `r1589/${u.id}-${i}.mp4`, mimeType: "video/mp4", size: 1000, duration: 50, status: "ready" } })),
  );
  return { u, accounts, media };
}
/** `days` from today in IST at hh:mm local. */
const at = (days: number, h: number, min = 0) => atLocal(addDays(civilAt(new Date(), TZ), days), { h, min }, TZ);
const dayOf = (d: Date | string) => civilKey(civilAt(new Date(d), TZ));
async function booked(userId: string, when: Date, o: { mediaId?: string | null; platform?: string; accountId?: string | null; title?: string } = {}) {
  return db.post.create({
    data: {
      userId,
      mediaId: o.mediaId ?? null,
      title: o.title ?? "Already booked",
      status: "scheduled",
      scheduledAt: when,
      targets: { create: [{ platform: o.platform ?? "instagram", socialAccountId: o.accountId ?? null, platformStatus: "pending" }] },
    },
  });
}

describe("loadCalendar", () => {
  test("a cross-post (same video, same minute, two accounts) is one content item; holds count; teammates see no titles outside their accounts", async () => {
    const { u, accounts, media } = await creator();
    const when = at(3, 10);
    await booked(u.id, when, { mediaId: media[0]!.id, platform: "instagram", accountId: accounts.instagram! });
    await booked(u.id, when, { mediaId: media[0]!.id, platform: "youtube", accountId: accounts.youtube! });
    const hold = await cal.createHold(u.id, [{ at: at(5, 9), accounts: [accounts.instagram!] }]);
    const snap = await cal.loadCalendar(u.id, { tz: TZ });
    const posts = snap.entries.filter((e) => e.kind === "scheduled");
    expect(posts).toHaveLength(1);
    expect(new Set(posts[0]!.accounts)).toEqual(new Set([accounts.instagram!, accounts.youtube!]));
    expect(snap.info.get(posts[0]!.id)!.posts).toBe(2);
    expect(snap.entries.filter((e) => e.kind === "hold")).toHaveLength(1);
    expect((await cal.loadCalendar(u.id, { tz: TZ, excludeHold: hold })).entries.some((e) => e.kind === "hold")).toBe(false);
    const teammate = await cal.loadCalendar(u.id, { tz: TZ, scope: [accounts.youtube!] });
    expect(teammate.entries.find((e) => e.kind === "scheduled")!.accounts).toEqual([accounts.youtube!]);
    const onlyOther = await cal.loadCalendar(u.id, { tz: TZ, scope: ["c" + "0".repeat(24)] });
    const hidden = onlyOther.entries.find((e) => e.kind === "scheduled")!;
    expect(hidden.accounts).toEqual([]);
    expect(onlyOther.info.get(hidden.id)!.title).toBeNull();
    await cal.releaseHold(u.id, hold);
    expect((await cal.loadCalendar(u.id, { tz: TZ })).entries.some((e) => e.kind === "hold")).toBe(false);
  });
});

describe("planning a batch", () => {
  test("planBatch skips a day that already has a post (8 AM there, a new one at 10 PM is still that day)", async () => {
    const { u, accounts } = await creator(["instagram"]);
    await booked(u.id, at(1, 8), { accountId: accounts.instagram! });
    await booked(u.id, at(2, 8), { accountId: accounts.instagram! });
    const plan = await bulk.planBatch(u.id, ["instagram"], 3, TZ, { time: { h: 22, min: 0 }, start: addDays(civilAt(new Date(), TZ), 1) });
    expect(plan.slots).toHaveLength(3);
    const days = plan.slots.map(dayOf);
    expect(days).not.toContain(dayOf(at(1, 8)));
    expect(days).not.toContain(dayOf(at(2, 8)));
    expect(new Set(days).size).toBe(3);
    expect([...plan.slots].sort()).toEqual(plan.slots);
    expect(plan.calendar.conflicts.days).toEqual([]);
    expect(plan.calendar.grid.find((d) => d.key === dayOf(at(1, 8)))!.state).toBe("full");
    // The same times kept as asked ("keep") are reported as conflicts with what is there.
    const kept = await cal.planSchedule({ ownerId: u.id, tz: TZ, scope: null, items: [{ id: "1", at: at(1, 22) }], accounts: [accounts.instagram!], freq: null, limitScope: "workspace", times: [], policy: "keep" });
    expect(kept.conflicts.days.map((d) => d.day)).toEqual([dayOf(at(1, 8))]);
    expect(kept.conflicts.withExisting).toBe(1);
  });

  test("workspace limit: a post on one account fills the day for another account; per-account scope does not", async () => {
    const { u, accounts } = await creator(["instagram", "youtube"]);
    await booked(u.id, at(1, 9), { platform: "instagram", accountId: accounts.instagram! });
    const base = { ownerId: u.id, tz: TZ, scope: null, items: [{ id: "a", at: at(1, 19) }], accounts: [accounts.youtube!], freq: null, times: [], policy: "keep" as const };
    expect((await cal.planSchedule({ ...base, limitScope: "workspace" })).conflicts.days).toHaveLength(1);
    expect((await cal.planSchedule({ ...base, limitScope: "account" })).conflicts.days).toHaveLength(0);
  });

  test("a hold from another flow keeps its days; the flow's own hold does not block it", async () => {
    const { u, accounts } = await creator(["instagram"]);
    const start = addDays(civilAt(new Date(), TZ), 1);
    const hold = await cal.createHold(u.id, [{ at: at(1, 19), accounts: [accounts.instagram!] }]);
    const input = { ownerId: u.id, tz: TZ, scope: null, items: [{ id: "x" }], accounts: [accounts.instagram!], freq: null, limitScope: "workspace" as const, times: [{ h: 19, min: 0 }], start, policy: "find" as const };
    expect(dayOf((await cal.planSchedule(input)).slots[0]!.at)).toBe(dayOf(at(2, 19)));
    expect(dayOf((await cal.planSchedule({ ...input, excludeHold: hold })).slots[0]!.at)).toBe(dayOf(at(1, 19)));
  });
});

describe("booking a batch", () => {
  test("find: the calendar changed since the preview -> 409 calendar_conflict with a fresh plan, nothing written", async () => {
    jobs = [];
    const { u, accounts, media } = await creator(["instagram"]);
    const plan = await bulk.planBatch(u.id, ["instagram"], 2, TZ, { time: { h: 19, min: 0 }, start: addDays(civilAt(new Date(), TZ), 1) });
    // Another tab books the first planned day meanwhile.
    await booked(u.id, new Date(new Date(plan.slots[0]!).getTime() - 3 * 3600e3), { accountId: accounts.instagram! });
    const before = await db.post.count({ where: { userId: u.id } });
    const err = await bulk
      .bookBatch(u.id, { platforms: ["instagram"], items: plan.slots.map((s, i) => ({ mediaId: media[i]!.id, scheduledAt: s })), schedule: { policy: "find", frequency: null } }, { timezone: TZ })
      .then(() => null, (e) => e);
    expect(err?.status).toBe(409);
    expect(err?.code).toBe("calendar_conflict");
    expect(err?.extra?.plan?.slots).toHaveLength(2);
    expect(err.extra.plan.slots.map((s: { at: string }) => dayOf(s.at))).not.toContain(dayOf(plan.slots[0]!));
    expect(await db.post.count({ where: { userId: u.id } })).toBe(before);
    expect(jobs).toHaveLength(0);
  });

  test("keep: conflicts need the creator's confirmation per day; confirmed, both go on that day", async () => {
    jobs = [];
    const { u, accounts, media } = await creator(["instagram"]);
    await booked(u.id, at(2, 8), { accountId: accounts.instagram! });
    const items = [{ mediaId: media[0]!.id, scheduledAt: at(2, 22).toISOString() }, { mediaId: media[1]!.id, scheduledAt: at(3, 22).toISOString() }];
    const no = await bulk.bookBatch(u.id, { platforms: ["instagram"], items, schedule: { policy: "keep", frequency: { perDay: 1 } } }, { timezone: TZ }).then(() => null, (e) => e);
    expect(no?.code).toBe("calendar_conflict");
    expect(no.extra.unconfirmed).toEqual([dayOf(at(2, 8))]);
    const ok = await bulk.bookBatch(u.id, { platforms: ["instagram"], items, schedule: { policy: "keep", frequency: { perDay: 1 }, confirmedDays: [dayOf(at(2, 8))] } }, { timezone: TZ });
    expect(ok.failed).toEqual([]);
    expect(ok.verified).toBe(2);
    expect(ok.conflicts).toBe(1);
    const sameDay = await db.post.findMany({ where: { userId: u.id, status: "scheduled", scheduledAt: { gte: at(2, 0), lt: at(3, 0) } } });
    expect(sameDay).toHaveLength(2);
    // The existing post was never moved.
    expect(sameDay.some((p) => p.scheduledAt!.getTime() === at(2, 8).getTime())).toBe(true);
  });

  test("an older app (no schedule field) and no limit set books as before; with a limit set it is held to it", async () => {
    jobs = [];
    const { u, accounts, media } = await creator(["instagram"]);
    await booked(u.id, at(2, 8), { accountId: accounts.instagram! });
    const r = await bulk.bookBatch(u.id, { platforms: ["instagram"], items: [{ mediaId: media[0]!.id, scheduledAt: at(2, 20).toISOString() }] }, { timezone: TZ });
    expect(r.failed).toEqual([]);
    await cal.saveSchedulePrefs(u.id, { limit: { perDay: 1 } });
    const err = await bulk.bookBatch(u.id, { platforms: ["instagram"], items: [{ mediaId: media[1]!.id, scheduledAt: at(2, 21).toISOString() }] }, { timezone: TZ }).then(() => null, (e) => e);
    expect(err?.code).toBe("calendar_conflict");
  });

  test("a Part series keeps its order and the batch's hold is released after booking", async () => {
    jobs = [];
    const { u, accounts, media } = await creator(["instagram"]);
    await booked(u.id, at(2, 9), { accountId: accounts.instagram! });
    const start = addDays(civilAt(new Date(), TZ), 1);
    const items = media.slice(0, 4).map((m, i) => ({ id: `p${i + 1}`, title: `Part 0${i + 1}` }));
    const plan = await cal.planSchedule({ ownerId: u.id, tz: TZ, scope: null, items, accounts: [accounts.instagram!], freq: { perDay: 1, everyDays: null, perWeek: null, days: null }, limitScope: "workspace", times: [{ h: 18, min: 0 }], start, policy: "find" });
    expect(plan.slots.map((s) => s.id)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(plan.slots.map((s) => dayOf(s.at))).not.toContain(dayOf(at(2, 9)));
    // Free has a few posts a week: book the first two parts.
    const two = plan.slots.slice(0, 2);
    const hold = await cal.createHold(u.id, two.map((s) => ({ at: new Date(s.at), accounts: [accounts.instagram!] })));
    const r = await bulk.bookBatch(
      u.id,
      { platforms: ["instagram"], items: two.map((s, i) => ({ mediaId: media[i]!.id, title: `Part 0${i + 1}`, scheduledAt: s.at })), schedule: { policy: "find", frequency: { perDay: 1 }, holdId: hold } },
      { timezone: TZ },
    );
    expect(r.failed).toEqual([]);
    expect(r.posts.map((p) => p.title)).toEqual(["Part 01", "Part 02"]);
    expect(await db.setting.count({ where: { key: { startsWith: `schedhold:${u.id}:` } } })).toBe(0);
  });

  test("verify adds a missing publishing job again before saying it is booked", async () => {
    jobs = [];
    const { u, media } = await creator(["instagram"]);
    jobsVisible = false;
    try {
      const r = await bulk.bookBatch(u.id, { platforms: ["instagram"], items: [{ mediaId: media[0]!.id, scheduledAt: at(4, 12).toISOString() }], schedule: { policy: "keep" } }, { timezone: TZ });
      expect(r.verified).toBe(0);
      expect(r.failed[0]!.message).toMatch(/publishing job/);
      expect(jobs.filter((j) => j.name === "SCHEDULED_POST")).toHaveLength(2);
    } finally {
      jobsVisible = true;
    }
  });
});

describe("one post", () => {
  test("the posting limit holds for one post too, unless confirmed; no limit = as before", async () => {
    jobs = [];
    const { u, accounts, media } = await creator(["instagram"]);
    await booked(u.id, at(3, 8), { accountId: accounts.instagram! });
    const draft = await db.post.create({ data: { userId: u.id, mediaId: media[0]!.id, title: "Mine", targets: { create: [{ platform: "instagram", socialAccountId: accounts.instagram!, caption: "hi" }] } } });
    await guard.assertPostSchedulable(u.id, draft.id, at(3, 22), undefined, { tz: TZ });
    await cal.saveSchedulePrefs(u.id, { limit: { perDay: 1 } });
    const err = await guard.assertPostSchedulable(u.id, draft.id, at(3, 22), undefined, { tz: TZ }).then(() => null, (e) => e);
    expect(err?.status).toBe(409);
    expect(err?.code).toBe("calendar_conflict");
    expect(err?.message).toMatch(/your limit is one post a day/);
    expect(dayOf(err.extra.next)).toBe(dayOf(at(4, 22)));
    await guard.assertPostSchedulable(u.id, draft.id, at(3, 22), undefined, { tz: TZ, allowConflicts: true });
    await guard.assertPostSchedulable(u.id, draft.id, at(4, 22), undefined, { tz: TZ });
    // Two a day leaves room for it.
    await cal.saveSchedulePrefs(u.id, { limit: { perDay: 2 } });
    await guard.assertPostSchedulable(u.id, draft.id, at(3, 22), undefined, { tz: TZ });
    expect((await cal.readSchedulePrefs(u.id)).limit?.perDay).toBe(2);
    await cal.saveSchedulePrefs(u.id, { limit: null });
    expect((await cal.readSchedulePrefs(u.id)).limit).toBeNull();
  });
});

describe("the scheduling lock", () => {
  test("writes in one workspace take turns; a nested call doesn't wait for itself; a busy lock says so", async () => {
    const { u } = await creator([]);
    const order: string[] = [];
    const a = cal.withScheduleLock(u.id, async () => {
      order.push("a1");
      await cal.withScheduleLock(u.id, async () => order.push("nested"));
      await new Promise((r) => setTimeout(r, 300));
      order.push("a2");
    });
    await new Promise((r) => setTimeout(r, 30));
    const b = cal.withScheduleLock(u.id, async () => void order.push("b"));
    await Promise.all([a, b]);
    expect(order).toEqual(["a1", "nested", "a2", "b"]);
    const slow = cal.withScheduleLock(u.id, () => new Promise((r) => setTimeout(r, 700)));
    await new Promise((r) => setTimeout(r, 30));
    const busy = await cal.withScheduleLock(u.id, async () => 1, { waitMs: 200 }).then(() => null, (e) => e);
    expect(busy?.code).toBe("SCHEDULE_BUSY");
    await slow;
    expect(await db.setting.count({ where: { key: `schedlock:${u.id}` } })).toBe(0);
  });

  test("a lock left by a request that died is taken over", async () => {
    const { u } = await creator([]);
    await db.setting.create({ data: { key: `schedlock:${u.id}`, value: "dead" } });
    await db.setting.update({ where: { key: `schedlock:${u.id}` }, data: { updatedAt: new Date(Date.now() - 5 * 60_000) } });
    const v = await cal.withScheduleLock(u.id, async () => 42, { waitMs: 2000 });
    expect(v).toBe(42);
  });
});
