import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/lib/db";
import { atAge, followerNotice, growthNotice, isShort, judge, nounOf, passed, span, timing, usualOf, wanted, type History, type PostContext } from "@/lib/milestones/core";
import { forgetBooks, morningOf, onFollowerRead, onPostRead } from "@/lib/milestones/engine";
import { FAST_MS, HOT_STALE_MS, IDLE_MS, TARGET_STALE_MS, nextReadAfter } from "@/lib/analytics/read-core";
import { NOTIFY_DEFAULTS, applyPatch } from "@/lib/notify-core";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-30T12:00:00Z");
const SMART = NOTIFY_DEFAULTS.ms;
const none: History = { usual: { views: null, likes: null, comments: null, shares: null, saves: null }, best30: null, bestAll: null, paceUsual: null };
const ctx = (o: Partial<PostContext> = {}): PostContext => ({ platform: "instagram", format: "video", title: "How Ford won", handle: "@biz", firstName: "Rishi", publishedAt: NOW - 42 * MIN, prevReadAt: NOW - 42 * MIN + 1, now: NOW, ...o });
const say = (b: object, a: object, c: PostContext, h: History, p = SMART, said: string[] = []) => judge(b, a, c, h, p, new Set(said));

describe("R1623 what may be said", () => {
  test("two reads that round to the same time give the time; anything else says 'within its first'", () => {
    const p = NOW - 2 * HOUR;
    expect(timing(p, NOW - 30_000, NOW)).toEqual({ text: "in 2 hours", exact: true });
    expect(timing(p, NOW - 50 * MIN, NOW)).toEqual({ text: "in 2 hours", exact: true });
    expect(timing(p, NOW - 70 * MIN, NOW)).toEqual({ text: "within its first 2 hours", exact: false });
    expect(timing(p, null, NOW)!.exact).toBe(false);
    expect(timing(NOW - 50 * MIN - HOUR * 0, null, NOW)!.text).toBe("within its first 50 minutes");
    expect(timing(NOW - 1 * HOUR, null, NOW)!.text).toBe("within its first hour");
    expect(timing(null, null, NOW)).toBeNull();
  });
  test("durations round up, so 'within' is never too short", () => {
    expect(span(61 * MIN)).toBe("2 hours");
    expect(span(1)).toBe("1 minute");
    expect(span(47 * HOUR)).toBe("47 hours");
    expect(span(3 * DAY)).toBe("3 days");
  });
  test("several steps in one read become the highest one", () => {
    const v = say({ views: 40 }, { views: 1_200 }, ctx(), none);
    expect(v.notice!.title).toBe("Your Reel passed 1K views");
    expect(v.found.map((f) => f.key)).toEqual(["views:100", "views:500", "views:1000"]);
    expect(v.notice!.body).toContain('"How Ford won" got there within its first 42 minutes.');
  });
  test("an unknown publish time gives the count, never a time", () => {
    const v = say({ views: 900 }, { views: 1_050 }, ctx({ publishedAt: null, prevReadAt: null }), none);
    expect(v.notice!.body).toContain("is now at 1,050 views");
    expect(v.notice!.body).not.toMatch(/minute|hour|day/);
  });
  test("the same step is never said twice, even when a platform lowers a count and raises it again", () => {
    expect(say({ views: 990 }, { views: 1_010 }, ctx(), none, SMART, ["views:1000"]).notice).toBeNull();
  });
  test("smart leaves out what every post of the account passes; 'all' and 'custom' do as told", () => {
    const usual = { ...none, usual: { ...none.usual, views: 16_000 } };
    expect(say({ views: 90 }, { views: 1_200 }, ctx(), usual).notice).toBeNull();
    expect(say({ views: 90 }, { views: 1_200 }, ctx(), usual).quiet).toHaveLength(3);
    expect(say({ views: 9_000 }, { views: 10_500 }, ctx(), usual).notice!.title).toContain("10K");
    expect(say({ views: 90 }, { views: 1_200 }, ctx(), usual, { mode: "all", views: [] }).notice!.title).toContain("1K");
    expect(say({ views: 90 }, { views: 1_200 }, ctx(), none, { mode: "custom", views: [500] }).notice!.title).toContain("500");
    expect(wanted("followers", 100, SMART, 90_000)).toBe(true);
  });
  test("a pace needs a usual; it is the ratio of two counts", () => {
    const c = ctx({ publishedAt: NOW - 3 * HOUR, prevReadAt: NOW - 2.5 * HOUR });
    const v = say({ views: 3_000 }, { views: 3_400 }, c, { ...none, paceUsual: 850 });
    expect(v.notice!.kind).toBe("trending");
    expect(v.notice!.body).toContain("3.4K views after 3 hours, about 4x your usual by now.");
    expect(say({ views: 3_000 }, { views: 3_400 }, c, none).notice).toBeNull();
    // too few views to mean anything
    expect(say({ views: 20 }, { views: 45 }, c, { ...none, paceUsual: 10 }).notice).toBeNull();
  });
  test("a record is news once, on the read that passes the old best", () => {
    const h = { ...none, best30: 700, bestAll: 5_000 };
    expect(say({ views: 650 }, { views: 720 }, ctx(), h).notice).toMatchObject({ kind: "record", title: "New personal record" });
    expect(say({ views: 720 }, { views: 760 }, ctx(), h).notice).toBeNull();
    expect(say({ views: 650 }, { views: 720 }, ctx(), h, SMART, ["record:30"]).notice).toBeNull();
  });
  test("a view step and a record in one read are one notice", () => {
    const v = say({ views: 900 }, { views: 1_100 }, ctx(), { ...none, best30: 1_000, bestAll: 9_000 });
    expect(v.notice!.kind).toBe("milestone");
    expect(v.notice!.body).toContain("Your most viewed on @biz in 30 days.");
    expect(v.found.map((f) => f.key)).toContain("record:30");
  });
  test("likes, comments, shares and saves count too, after views", () => {
    expect(say({ views: 600, likes: 90 }, { views: 640, likes: 104 }, ctx(), none).notice).toMatchObject({ kind: "engagement_milestone", title: "Your Reel passed 100 likes" });
  });
  test("nothing grew, nothing said", () => {
    expect(say({ views: 1_200 }, { views: 1_200 }, ctx(), { ...none, paceUsual: 100, bestAll: 50 }).notice).toBeNull();
  });
  test("words are plain: no emoji, no dashes, in every notice", () => {
    const all = [say({}, { views: 1_000 }, ctx(), none), say({}, { views: 60 }, ctx({ publishedAt: NOW - HOUR }), { ...none, paceUsual: 12 }), say({ views: 60 }, { views: 90 }, ctx(), { ...none, bestAll: 70 }), say({}, { shares: 25 }, ctx(), none)];
    for (const v of all) expect(`${v.notice!.title} ${v.notice!.body}`).not.toMatch(/[\u2013\u2014\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  });
  test("a YouTube video is a Short only when its file says so", () => {
    expect(isShort({ duration: 58, width: 1080, height: 1920 })).toBe(true);
    expect(isShort({ duration: 58, width: 1080, height: 1080 })).toBe(true);
    expect(isShort({ duration: 600, width: 1080, height: 1920 })).toBe(false);
    expect(isShort({ duration: 58, width: 1920, height: 1080 })).toBe(false);
    expect(nounOf("youtube", "video", null)).toBe("video");
    expect(nounOf("youtube", "video", { duration: 58, width: 1080, height: 1920 })).toBe("Short");
    expect(nounOf("instagram", "photo")).toBe("photo");
  });
  test("usual needs five posts, and a figure between two reads needs reads close enough", () => {
    expect(usualOf([1, 2, 3, 4])).toBeNull();
    expect(usualOf([1, 2, 3, 4, 100])).toBe(3);
    expect(atAge([{ at: 2 * HOUR, total: 200 }], 0, HOUR)).toBe(100);
    expect(atAge([{ at: 30 * HOUR, total: 200 }], 0, HOUR)).toBeNull();
    expect(atAge([], 0, HOUR)).toBeNull();
  });
  test("followers: the step, the word, and growth only past 5% and 20 people", () => {
    expect(passed("followers", 990, 1_004)).toEqual([1_000]);
    expect(followerNotice("youtube", "@biz", "Rishi", 990, 1_004)!.title).toBe("1K subscribers on YouTube");
    expect(growthNotice("instagram", "@biz", 1_000, 1_049)).toBeNull();
    expect(growthNotice("instagram", "@biz", 1_000, 1_060)!.body).toContain("grew 6% in 7 days");
    expect(growthNotice("instagram", "@biz", 100, 110)).toBeNull();
    expect(growthNotice("instagram", "@biz", 0, 5_000)).toBeNull();
  });
});

describe("R1623 how often a post is read", () => {
  test("young and moving posts often, quiet and old ones rarely", () => {
    const idle = { lastRowAt: NOW - 10 * DAY, recentViews: 0 };
    expect(nextReadAfter(NOW - HOUR, NOW, idle)).toBe(FAST_MS);
    expect(nextReadAfter(NOW - 10 * HOUR, NOW, { lastRowAt: NOW - HOUR, recentViews: 5_000 })).toBe(FAST_MS);
    expect(nextReadAfter(NOW - 10 * HOUR, NOW, { lastRowAt: NOW - HOUR, recentViews: 5 })).toBe(HOT_STALE_MS);
    expect(nextReadAfter(NOW - 5 * DAY, NOW, { lastRowAt: NOW - HOUR, recentViews: 5 })).toBe(TARGET_STALE_MS);
    expect(nextReadAfter(NOW - 60 * DAY, NOW, idle)).toBe(IDLE_MS);
  });
});

/* ------------------------------------------------------------------ against a database */

let n = 0;
const uniq = () => `${Date.now()}${++n}${Math.random().toString(36).slice(2, 7)}`;
async function person(prefs?: string) {
  return db.user.create({ data: { name: "Rishi V", email: `m${uniq()}@test.dev`, passwordHash: "x", timezone: "Asia/Kolkata", notifyPrefs: prefs } });
}
const account = (userId: string, platform = "instagram", id = uniq()) => db.socialAccount.create({ data: { userId, platform, platformUserId: id, username: `u${id}`, accessToken: "x" } });
async function live(userId: string, accountId: string, publishedAt: Date, practice = false) {
  const p = await db.post.create({ data: { userId, title: "How Ford won", format: "video", status: "published", publishedAt } });
  return db.postTarget.create({ data: { postId: p.id, platform: "instagram", socialAccountId: accountId, platformStatus: "published", practice, publishedAt } });
}
const events = (userId: string) => db.notifyEvent.findMany({ where: { userId, source: "milestones" } });
const at = new Date(NOW);

describe("R1623 the engine", () => {
  beforeEach(() => forgetBooks());

  test("one event per post and step, across repeats, a restart and two workers at once", async () => {
    const u = await person();
    const a = await account(u.id);
    const t = await live(u.id, a.id, new Date(NOW - 3 * HOUR));
    await Promise.all([onPostRead(t.id, { views: 80 }, { views: 1_100 }, new Date(NOW - HOUR), at), onPostRead(t.id, { views: 80 }, { views: 1_100 }, new Date(NOW - HOUR), at)]);
    forgetBooks(); // what a restarted server knows
    await onPostRead(t.id, { views: 80 }, { views: 1_100 }, new Date(NOW - HOUR), at);
    await onPostRead(t.id, { views: 990 }, { views: 1_120 }, new Date(NOW - HOUR), new Date(NOW + HOUR));
    const ev = await events(u.id);
    expect(ev).toHaveLength(1);
    expect(ev[0].idemKey).toBe(`ms:${t.id}:views:1000`);
    const rows = await db.milestone.findMany({ where: { targetId: t.id, metric: "views" }, orderBy: { threshold: "asc" } });
    expect(rows.map((r) => [r.threshold, r.outcome])).toEqual([[100, "folded"], [500, "folded"], [1_000, "notified"]]);
    // two reads two hours apart: detected, not confirmed
    expect(rows[2].confirmedAt).toBeNull();
    expect(rows[2].detectedAt.getTime()).toBe(NOW);
    expect(Number(rows[2].elapsedMs)).toBe(3 * HOUR);
    const said = JSON.parse(ev[0].payload);
    expect(said).toMatchObject({ kind: "milestone", platform: "instagram", accountId: a.id, postId: t.postId, href: `/content?open=${t.postId}&stats=1` });
  });

  test("the first read of an old post is a starting point, not news", async () => {
    const u = await person();
    const a = await account(u.id);
    const t = await live(u.id, a.id, new Date(NOW - 30 * DAY));
    expect(await onPostRead(t.id, {}, { views: 84_000, likes: 900 }, null, at)).toBeNull();
    expect(await events(u.id)).toHaveLength(0);
    const rows = await db.milestone.findMany({ where: { targetId: t.id } });
    expect(rows.every((r) => r.outcome === "baseline" && r.elapsedMs === null && r.confirmedAt === null)).toBe(true);
    // what it passes from here on is
    expect((await onPostRead(t.id, { views: 84_000 }, { views: 100_200 }, new Date(NOW), new Date(NOW + DAY)))!.title).toContain("100K");
  });

  test("a count a platform starts to answer late is a starting point too, while the rest goes on", async () => {
    const u = await person();
    const a = await account(u.id);
    const t = await live(u.id, a.id, new Date(NOW - 20 * DAY));
    // saves were never answered for this post; today they are, with three weeks of them
    expect(await onPostRead(t.id, { views: 4_000, saves: 0 }, { views: 4_100, saves: 640 }, new Date(NOW - HOUR), at)).toBeNull();
    expect((await db.milestone.findMany({ where: { targetId: t.id } })).map((r) => [r.metric, r.outcome])).toEqual([["saves", "baseline"], ["saves", "baseline"], ["saves", "baseline"]]);
    expect((await onPostRead(t.id, { views: 4_100, saves: 640 }, { views: 5_050, saves: 660 }, at, new Date(NOW + HOUR)))!.title).toContain("5K");
  });

  test("a kind switched off never takes the place of one that is on", async () => {
    const u = await person(JSON.stringify(applyPatch(NOTIFY_DEFAULTS, { ev: { milestone: false } })));
    const a = await account(u.id);
    const t = await live(u.id, a.id, new Date(NOW - 3 * HOUR));
    const v = await onPostRead(t.id, { views: 80, likes: 40 }, { views: 1_100, likes: 120 }, new Date(NOW - HOUR), at);
    expect(v?.kind).toBe("engagement_milestone");
    const rows = await db.milestone.findMany({ where: { targetId: t.id }, orderBy: { threshold: "asc" } });
    expect(rows.filter((r) => r.metric === "views").every((r) => r.outcome === "muted")).toBe(true);
    expect(rows.find((r) => r.key.endsWith("likes:100"))?.outcome).toBe("notified");
  });

  test("one step stored by somebody else does not swallow the one above it", async () => {
    const u = await person();
    const a = await account(u.id);
    const t = await live(u.id, a.id, new Date(NOW - 3 * HOUR));
    // both reads began before either had stored anything; the smaller one lands first
    const [x, y] = await Promise.all([onPostRead(t.id, { views: 80 }, { views: 510 }, new Date(NOW - HOUR), at), onPostRead(t.id, { views: 80 }, { views: 1_100 }, new Date(NOW - HOUR), at)]);
    expect(y?.title).toContain("1K");
    expect(new Set((await db.milestone.findMany({ where: { targetId: t.id, metric: "views" } })).map((r) => r.threshold))).toEqual(new Set([100, 500, 1_000]));
    expect(x === null || x.title.includes("500")).toBe(true);
  });

  test("follower news read in the middle of the night waits for nine in the morning there", () => {
    expect(morningOf(new Date("2026-12-30T00:05:00Z"), "Asia/Kolkata").toISOString()).toBe("2026-12-30T03:30:00.000Z");
    const noon = new Date("2026-12-30T06:30:00Z");
    expect(morningOf(noon, "Asia/Kolkata")).toBe(noon);
  });

  test("practice posts and practice accounts never celebrate", async () => {
    const u = await person();
    const a = await account(u.id);
    const m = await account(u.id, "instagram", `mock-${uniq()}`);
    const t = await live(u.id, a.id, new Date(NOW - HOUR), true);
    const t2 = await live(u.id, m.id, new Date(NOW - HOUR));
    expect(await onPostRead(t.id, {}, { views: 5_000 }, null, at)).toBeNull();
    expect(await onPostRead(t2.id, {}, { views: 5_000 }, null, at)).toBeNull();
    expect(await db.milestone.count({ where: { userId: u.id } })).toBe(0);
  });

  test("two accounts of one person keep their own usual, and two people never mix", async () => {
    const u = await person();
    const [small, big] = [await account(u.id), await account(u.id)];
    for (let i = 0; i < 6; i++) {
      for (const [acc, v] of [[small, 150], [big, 40_000]] as const) {
        const old = await live(u.id, acc.id, new Date(NOW - (i + 5) * DAY));
        await db.targetMetric.create({ data: { targetId: old.id, views: v, capturedAt: new Date(NOW - (i + 4) * DAY) } });
      }
    }
    const s = await live(u.id, small.id, new Date(NOW - HOUR));
    const b = await live(u.id, big.id, new Date(NOW - HOUR));
    expect((await onPostRead(s.id, { views: 300 }, { views: 1_000 }, new Date(NOW - MIN * 30), at))!.title).toContain("1K");
    // 1K is ordinary where 40,000 is usual
    const v = await onPostRead(b.id, { views: 300 }, { views: 1_000 }, new Date(NOW - MIN * 30), at);
    expect(v?.kind).not.toBe("milestone");
    const other = await person();
    expect(await events(other.id)).toHaveLength(0);
    for (const e of await events(u.id)) expect([small.id, big.id]).toContain(e.accountId!);
  });

  test("switched off = remembered as muted, and never said later when switched on again", async () => {
    const off = JSON.stringify(applyPatch(NOTIFY_DEFAULTS, { ev: { milestone: false } }));
    const u = await person(off);
    const a = await account(u.id);
    const t = await live(u.id, a.id, new Date(NOW - 3 * HOUR));
    expect(await onPostRead(t.id, { views: 80 }, { views: 1_100 }, new Date(NOW - HOUR), at)).toBeNull();
    await db.user.update({ where: { id: u.id }, data: { notifyPrefs: null } });
    expect(await onPostRead(t.id, { views: 1_100 }, { views: 1_150 }, at, new Date(NOW + HOUR))).toBeNull();
    expect(await events(u.id)).toHaveLength(0);
  });

  test("an account switched off as a source is quiet; its neighbour is not", async () => {
    const u = await person();
    const [a, b] = [await account(u.id), await account(u.id)];
    await db.user.update({ where: { id: u.id }, data: { notifyPrefs: JSON.stringify(applyPatch(NOTIFY_DEFAULTS, { source: { account: a.id, on: false } })) } });
    const [x, y] = [await live(u.id, a.id, new Date(NOW - 3 * HOUR)), await live(u.id, b.id, new Date(NOW - 3 * HOUR))];
    expect(await onPostRead(x.id, {}, { views: 1_100 }, new Date(NOW - HOUR), at)).toBeNull();
    expect(await onPostRead(y.id, {}, { views: 1_100 }, new Date(NOW - HOUR), at)).not.toBeNull();
  });

  test("followers: the first count is a starting point, a step is said once, a dip and return is not", async () => {
    const u = await person();
    const a = await account(u.id, "youtube");
    expect(await onFollowerRead(a.id, "2026-12-20", 1_400, at)).toBeNull();
    await db.accountSnapshot.create({ data: { accountId: a.id, day: "2026-12-20", followers: 2_480 } });
    expect(await onFollowerRead(a.id, "2026-12-21", 2_510, at)).toBe("follower_milestone");
    await db.accountSnapshot.create({ data: { accountId: a.id, day: "2026-12-21", followers: 2_490 } });
    expect(await onFollowerRead(a.id, "2026-12-22", 2_505, at)).toBeNull();
    const ev = await events(u.id);
    expect(ev).toHaveLength(1);
    expect(JSON.parse(ev[0].payload).title).toBe("2.5K subscribers on YouTube");
  });
});
