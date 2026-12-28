/**
 * R1603 L4 (spec 8, the "times" policy for the Agent). A move the agent plans keeps to the creator's gap, not only
 * exact clashes and the day limit; when the asked time breaks the gap or clashes, the preview suggests the first free
 * time that SAME day for that post only, saying why. Nothing is applied until the creator asks; no other booked post
 * moves. A spread with no time asked falls back to the posting time saved in Settings > Scheduling.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
mock.module("../lib/agent/planner", () => ({ planRun: async () => ({ intent: { goal: "test", platforms: [], when: null, monitor: false, autoReplySimple: false, escalate: [] }, steps: [], questions: ["What should I write about?"], source: "keywords" }) }));
mock.module("../lib/agent/ai", () => ({ agentModel: async () => null }));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type Session = import("../lib/auth").SessionUser;
let db: typeof import("../lib/db").db;
let engine: typeof import("../lib/agent/engine");
let bulk: typeof import("../lib/agent/bulk");
let cal: typeof import("../lib/schedule/calendar-server");
let encrypt: (s: string) => string;

beforeAll(async () => {
  (globalThis as unknown as { __queueBackend: unknown }).__queueBackend = { add: async () => undefined };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  engine = await import("../lib/agent/engine");
  bulk = await import("../lib/agent/bulk");
  cal = await import("../lib/schedule/calendar-server");
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const day = (days = 0, now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * DAY);
const at = (d: number, h: number, min = 0) => new Date(day(d).getTime() + h * HOUR + min * 60_000);

async function creator() {
  const t = tag();
  const user = await db.user.create({ data: { name: `R${t}`, email: `r1603-a-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1603-a-${t}`, name: "Agent R1603", priceMinor: 100, state: "hidden", perks: '["agent"]', agentRuns: 20, agentReplies: 5, aiDaily: 0 } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * DAY), autoRenew: false } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${t}`, username: "me_instagram", accessToken: encrypt("tok"), status: "connected" } });
  const session = { id: user.id, role: "owner", scope: null, actor: null, timezone: "UTC" } as unknown as Session;
  return { user, ig, session, t };
}
type Creator = Awaited<ReturnType<typeof creator>>;
let seq = 0;
async function post(c: Creator, when: Date, status = "scheduled") {
  const n = ++seq;
  const media = await db.media.create({ data: { userId: c.user.id, originalFilename: `clip-${n}.mp4`, storageKey: `r1603-a/${c.t}-${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const p = await db.post.create({ data: { userId: c.user.id, mediaId: media.id, status, title: `Post ${n}`, scheduledAt: when } });
  await db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: c.ig.id, caption: `Caption of post ${n}.`, platformStatus: "pending" } });
  return p;
}
const who = (c: Creator) => ({ ownerId: c.user.id, tz: "UTC", now: new Date() });
const timeOf = async (id: string) => (await db.post.findUniqueOrThrow({ where: { id }, select: { scheduledAt: true } })).scheduledAt!.getTime();

describe("same-day suggestion", () => {
  test("a time inside the creator's gap is a problem; the first free time that day is suggested, nothing moves", async () => {
    const c = await creator();
    await cal.saveSchedulePrefs(c.user.id, { intervalMin: 120 });
    const blocker = await post(c, at(3, 12), "publishing");
    const mine = await post(c, at(4, 15));
    const asked = at(3, 12, 30);
    expect(await bulk.gapProblem(who(c), mine.id, asked)).toBe("That is less than your gap of 2 hours from another post on the same account.");
    expect(await bulk.gapProblem(who(c), mine.id, at(3, 16))).toBeNull();
    const slot = await bulk.sameDaySlot(who(c), mine.id, asked);
    expect(slot).not.toBeNull();
    expect(slot!.toISOString().slice(0, 10)).toBe(asked.toISOString().slice(0, 10));
    expect(Math.abs(slot!.getTime() - at(3, 12).getTime())).toBeGreaterThanOrEqual(120 * 60_000);
    const hint = await bulk.sameDayHint(who(c), mine.id, asked, "interval");
    expect(hint).toContain("Keeping to the gap between posts");
    expect(hint).toContain("that day is free");
    // An exact clash is named as one, never as the gap or the limit.
    const clash = await bulk.sameDayHint(who(c), mine.id, asked, "schedule_conflict");
    expect(clash).toContain("Keeping to not clashing with another post on the same account");
    expect(clash).not.toContain("gap");
    expect(await bulk.sameDayHint(who(c), mine.id, asked, "calendar_conflict")).toContain("Keeping to your posting limit");
    expect(await timeOf(mine.id)).toBe(at(4, 15).getTime());
    expect(await timeOf(blocker.id)).toBe(at(3, 12).getTime());
  });

  test("no gap set: no gap problem", async () => {
    const c = await creator();
    await post(c, at(3, 12), "publishing");
    const mine = await post(c, at(4, 15));
    expect(await bulk.gapProblem(who(c), mine.id, at(3, 12, 30))).toBeNull();
  });

  test("a day already at the limit has no same-day time to suggest", async () => {
    const c = await creator();
    await cal.saveSchedulePrefs(c.user.id, { limit: { perDay: 1 } });
    await post(c, at(3, 12));
    const mine = await post(c, at(4, 15));
    expect(await bulk.sameDaySlot(who(c), mine.id, at(3, 18))).toBeNull();
    expect(await bulk.sameDayHint(who(c), mine.id, at(3, 18), "calendar_conflict")).toBeNull();
  });
});

describe("through the agent", () => {
  test("a move into the gap waits in the preview with the reason and the suggestion; no post changes", async () => {
    const c = await creator();
    await cal.saveSchedulePrefs(c.user.id, { intervalMin: 120 });
    const blocker = await post(c, at(3, 8, 30), "publishing");
    const mine = await post(c, at(3, 15));
    const r = await engine.sendMessage(c.session, null, { text: "Update all scheduled posts to morning 8 AM.", clientKey: `k-${tag()}` }, { budgetMs: 20_000 });
    expect(r.task!.action).toBe("reschedule");
    const rows = await db.agentOperationChange.findMany({ where: { operationId: r.task!.operation!.id } });
    const row = rows.find((x) => x.postId === mine.id)!;
    expect(row.status).toBe("flagged");
    expect(row.reason).toContain("less than your gap of 2 hours");
    expect(row.reason).toContain("that day is free");
    expect(rows.filter((x) => x.status === "pending")).toEqual([]);
    expect(rows.find((x) => x.postId === blocker.id)?.status ?? "skipped").toBe("skipped");
    expect(await timeOf(mine.id)).toBe(at(3, 15).getTime());
    expect(await timeOf(blocker.id)).toBe(at(3, 8, 30).getTime());
  }, 60_000);
});

describe("spread time", () => {
  const settings = { preferences: { times: [] as string[] } } as never;
  test("asked, then the agent's saved time, then Settings > Scheduling, then each post keeps its own", () => {
    expect(bulk.spreadTime({ settings }, { toTime: { h: 9, min: 15 } } as never, { h: 18, min: 0 })).toEqual({ time: { h: 9, min: 15 }, source: "asked" });
    expect(bulk.spreadTime({ settings: { preferences: { times: ["07:30"] } } as never }, {} as never, { h: 18, min: 0 })).toEqual({ time: { h: 7, min: 30 }, source: "saved" });
    expect(bulk.spreadTime({ settings }, {} as never, { h: 18, min: 0 })).toEqual({ time: { h: 18, min: 0 }, source: "saved" });
    expect(bulk.spreadTime({ settings }, {} as never)).toEqual({ time: null, source: "kept" });
    expect(bulk.spreadTime({ settings }, { keepTime: true } as never, { h: 18, min: 0 })).toEqual({ time: null, source: "kept" });
  });
});
