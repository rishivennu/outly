import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/lib/db";
import {
  addTrail, cellsOf, changedCells, engagedOf, engagementOf, followersNum, gainedOver, growthPct, keepAll, keepOne, liveNum, nextStep, readsFrom, rollBy, sharePct, stepPassed, sumState, addNum, noSum,
  COLLAPSE_MS, LOW_AGAIN_MS, type Kept, type Trail,
} from "@/lib/live-counts/core";
import { keepAccountRead, keepPostRead, onLiveRead, saidOf } from "@/lib/live-counts/keep";
import { accountState, buildBoard, diffBoard, findPosts, postDetail } from "@/lib/live-counts/board";
import { applyPatch, totalsOf } from "@/lib/live-counts/types";
import { forgetWatchers, isWatching, openPosts, sawWatcher, waitWhileWatched, NEW_POST_MS, OPEN_POST_MS, WATCH_MS } from "@/lib/live-counts/watch";
import { join, roomStats } from "@/lib/live-counts/rooms";
import { snapshotTarget } from "@/lib/insights/post";
import { isDue } from "@/lib/analytics/sync";
import { forgetBooks } from "@/lib/milestones/engine";
import { invalidate } from "@/lib/cache";
import type { TargetInsights } from "@/lib/insights/post-core";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-30T12:00:00Z");

describe("R1629 what a platform said is what is kept", () => {
  test("a higher number and a small step down are taken at once", () => {
    expect(keepOne({ v: 1_000, at: 1 }, 1_050, 2)).toEqual({ kept: { v: 1_050, at: 2 }, changed: true });
    // an unlike, a spam comment removed
    expect(keepOne({ v: 1_000, at: 1 }, 990, 2)).toEqual({ kept: { v: 990, at: 2 }, changed: true });
    expect(keepOne({ v: 10, at: 1 }, 8, 2).kept.v).toBe(8);
    expect(keepOne({ v: 1_000, at: 1 }, 1_000, 2)).toEqual({ kept: { v: 1_000, at: 2 }, changed: false });
    expect(keepOne(undefined, 0, 2)).toEqual({ kept: { v: 0, at: 2 }, changed: true });
  });
  test("a big drop waits until the platform says it again, and the number on the page stays", () => {
    const one = keepOne({ v: 5_000, at: 1 }, 4_000, 10 * MIN);
    expect(one).toEqual({ kept: { v: 5_000, at: 1, low: { v: 4_000, at: 10 * MIN, n: 1 } }, changed: false });
    // the same minute again proves nothing
    const soon = keepOne(one.kept, 4_000, 10 * MIN + 60_000);
    expect(soon.kept.v).toBe(5_000);
    const again = keepOne(soon.kept, 3_990, 10 * MIN + LOW_AGAIN_MS);
    expect(again).toEqual({ kept: { v: 3_990, at: 10 * MIN + LOW_AGAIN_MS }, changed: true });
  });
  test("a count that falls to almost nothing is not believed for half a day (Instagram, 12-14)", () => {
    let k: Kept = { v: 554, at: 0 };
    for (const at of [HOUR, 2 * HOUR, 6 * HOUR]) k = keepOne(k, 0, at).kept;
    expect(k.v).toBe(554);
    expect(k.low).toMatchObject({ v: 0, at: HOUR });
    // it came back: the doubt is gone
    expect(keepOne(k, 560, 7 * HOUR).kept).toEqual({ v: 560, at: 7 * HOUR });
    expect(keepOne(k, 0, HOUR + COLLAPSE_MS).kept).toEqual({ v: 0, at: HOUR + COLLAPSE_MS });
  });
  test("a number the platform left out keeps its value and its own time", () => {
    const { numbers, changed } = keepAll({ views: { v: 900, at: 5 }, likes: { v: 40, at: 5 } }, { views: 950, watchMin: 12.345 }, 9);
    expect(numbers).toEqual({ views: { v: 950, at: 9 }, likes: { v: 40, at: 5 }, watchMin: { v: 12.3, at: 9 } });
    expect(changed).toEqual(["views", "watchMin"]);
    expect(keepAll({}, { views: -4, likes: NaN }, 9).numbers).toEqual({});
  });
  test("LinkedIn and X count a view as an impression; nothing else gets impressions", () => {
    expect(saidOf({ platform: "linkedin", metrics: { views: 300, likes: 4 } })).toEqual({ views: 300, likes: 4, impressions: 300 });
    expect(saidOf({ platform: "instagram", metrics: { views: 300, watchTimeMin: 9 } })).toEqual({ views: 300, watchMin: 9 });
  });
});

describe("R1629 a number, or the word in its place: never 0", () => {
  const base = { platform: "facebook", kept: undefined, readAt: NOW as number | null, status: "ok" as const };
  test("Facebook answered and left plays out: Not available, not 0", () => {
    expect(liveNum("views", base)).toEqual({ v: null, s: "na", at: null });
    // 0 stored from before this page can also mean "left out"
    expect(liveNum("views", { ...base, readAt: null, stored: 0, storedAt: NOW })).toEqual({ v: null, s: "syncing", at: null });
    expect(liveNum("likes", { ...base, kept: { v: 0, at: NOW } })).toEqual({ v: 0, s: "ok", at: NOW });
  });
  test("a metric the platform never has, a post never read, an account signed out, a failing sync, a deleted post", () => {
    expect(liveNum("saves", { ...base, platform: "youtube", kept: { v: 3, at: NOW } }).s).toBe("na");
    expect(liveNum("views", { ...base, platform: "instagram", readAt: null, status: "pending" })).toEqual({ v: null, s: "syncing", at: null });
    expect(liveNum("views", { ...base, platform: "instagram", kept: { v: 812, at: NOW - DAY }, status: "expired" })).toEqual({ v: 812, s: "reconnect", at: NOW - DAY });
    expect(liveNum("views", { ...base, platform: "instagram", kept: { v: 812, at: NOW - DAY }, status: "stale" })).toEqual({ v: 812, s: "delayed", at: NOW - DAY });
    expect(liveNum("views", { ...base, platform: "instagram", kept: { v: 812, at: NOW }, removed: true })).toEqual({ v: 812, s: "removed", at: NOW });
    expect(liveNum("views", { ...base, platform: "instagram", readAt: null, status: "expired" }).s).toBe("reconnect");
  });
  test("left out of the newest answer: the last number stays and says it is behind; one being checked says so", () => {
    expect(liveNum("shares", { ...base, platform: "youtube", kept: { v: 14, at: NOW - 2 * DAY } })).toEqual({ v: 14, s: "delayed", at: NOW - 2 * DAY });
    expect(liveNum("views", { ...base, platform: "youtube", kept: { v: 900, at: NOW - HOUR, low: { v: 20, at: NOW, n: 1 } } })).toEqual({ v: 900, s: "ok", at: NOW - HOUR, low: true });
  });
  test("numbers from before this page are shown until the first answer is kept", () => {
    expect(liveNum("views", { ...base, platform: "instagram", readAt: null, stored: 4_200, storedAt: NOW - HOUR })).toEqual({ v: 4_200, s: "ok", at: NOW - HOUR });
  });
  test("followers: only where the platform counts them, the newer of today's read and the daily one", () => {
    expect(followersNum("linkedin", { v: 5, at: 1 }, null, "ok").s).toBe("na");
    expect(followersNum("instagram", undefined, null, "ok")).toEqual({ v: null, s: "syncing", at: null });
    expect(followersNum("instagram", { v: 1_204, at: 9 }, { v: 1_198, at: 3 }, "ok")).toEqual({ v: 1_204, s: "ok", at: 9 });
    expect(followersNum("instagram", { v: 1_204, at: 2 }, { v: 1_210, at: 3 }, "expired")).toEqual({ v: 1_210, s: "reconnect", at: 3 });
  });
  test("a sum says how many posts are in it, and why the others are not", () => {
    const s = noSum();
    addNum(s, { v: 100, s: "ok", at: 5 });
    addNum(s, { v: 40, s: "delayed", at: 3 });
    addNum(s, { v: null, s: "na", at: null });
    addNum(s, { v: null, s: "syncing", at: null });
    expect(s).toEqual({ v: 140, n: 2, of: 4, at: 5, miss: { na: 1, syncing: 1 }, late: 1 });
    expect(sumState(s)).toBe("ok");
    const none = noSum();
    addNum(none, { v: null, s: "na", at: null });
    addNum(none, { v: null, s: "reconnect", at: null });
    expect(sumState(none)).toBe("reconnect");
    expect(sumState(noSum())).toBe("na");
  });
  test("engagement only from posts with a view count; shares never round to a lie", () => {
    expect(engagedOf({ views: { v: null, s: "na", at: null }, likes: { v: 9, s: "ok", at: 1 } })).toBeNull();
    const e = engagedOf({ views: { v: 2_000, s: "ok", at: 1 }, likes: { v: 90, s: "ok", at: 1 }, comments: { v: 10, s: "ok", at: 1 }, shares: { v: null, s: "na", at: null } });
    expect(e).toEqual({ acts: 100, views: 2_000 });
    expect(engagementOf(e)).toBe(5);
    expect(engagementOf({ acts: 3, views: 0 })).toBeNull();
    expect(sharePct(21, 373_226)).toBe("under 0.1%");
    expect(sharePct(214_860, 373_226)).toBe("57.6%");
    expect(sharePct(999, 1000)).toBe("99.9%");
    expect(sharePct(9_999, 10_000)).toBe("99.9%");
    expect(sharePct(5, 5)).toBe("100%");
    expect(sharePct(0, 5)).toBe("0%");
    expect(growthPct(150, 100)).toBe(50);
    expect(growthPct(150, 0)).toBeNull();
  });
});

describe("R1629 milestones and the counter", () => {
  test("the next step, what is left, and a share that never shows a step reached early", () => {
    expect(nextStep("views", 64_120)).toEqual({ step: 100_000, from: 50_000, left: 35_880, pct: 64.1 });
    expect(nextStep("views", 99_999)!.pct).toBe(99.9);
    expect(nextStep("views", 0)).toEqual({ step: 100, from: 0, left: 100, pct: 0 });
    expect(nextStep("views", 10_000_000)).toBeNull();
    expect(nextStep("followers", 2_499)!.step).toBe(2_500);
  });
  test("a step is passed only by a number that went up past it", () => {
    expect(stepPassed("views", 9_990, 10_020)).toBe(10_000);
    expect(stepPassed("views", 400, 5_200)).toBe(5_000);
    expect(stepPassed("views", 10_020, 10_040)).toBeNull();
    expect(stepPassed("views", null, 10_040)).toBeNull();
    expect(stepPassed("views", 10_040, 9_900)).toBeNull();
  });
  test("only the digits that changed move, each in its own column", () => {
    expect(cellsOf(1_284).map((c) => c.text).join("")).toBe("1,284");
    expect(cellsOf(1_284).map((c) => c.id)).toEqual(["d3", "c3", "d2", "d1", "d0"]);
    expect([...changedCells(1_284, 1_291)].sort()).toEqual(["d0", "d1"]);
    expect([...changedCells(1_284, 1_284)]).toEqual([]);
    // a new column on the left is a change; the comma is not a digit
    expect([...changedCells(999, 1_000)].sort()).toEqual(["d0", "d1", "d2", "d3"]);
    expect([...changedCells(1_299, 1_300)].sort()).toEqual(["d0", "d1", "d2"]);
  });
  test("a digit rolls the way the number went", () => {
    expect(rollBy(9, 0, true)).toBe(1);
    expect(rollBy(4, 7, true)).toBe(3);
    expect(rollBy(0, 9, false)).toBe(-1);
    expect(rollBy(7, 4, false)).toBe(-3);
    expect(rollBy(5, 5, true)).toBe(0);
  });
});

describe("R1629 what was gained, from reads only", () => {
  test("the trail keeps every recent read and thins the old ones; a flat stretch keeps its two ends", () => {
    let t: Trail = [];
    for (let m = 0; m <= 600; m += 10) t = addTrail(t, NOW - (600 - m) * MIN, 1_000 + m);
    const ages = t.map(([m]) => Math.round(NOW / MIN) - m);
    expect(ages.filter((a) => a <= 180)).toHaveLength(19);
    expect(ages.filter((a) => a > 180).every((a, i, l) => i === 0 || l[i - 1] - a >= 30 || i === l.length - 1)).toBe(true);
    expect(t.at(-1)).toEqual([Math.floor(NOW / MIN), 1_600]);
    let flat: Trail = [];
    for (let m = 0; m <= 60; m += 10) flat = addTrail(flat, NOW + m * MIN, 500);
    expect(flat).toHaveLength(2);
    // nothing older than eight days
    expect(addTrail([[Math.floor(NOW / MIN) - 9 * 1440, 5]], NOW, 9)).toEqual([[Math.floor(NOW / MIN), 9]]);
  });
  test("last hour and 24 hours: from the read nearest the start, said with the time it is counted from, or not at all", () => {
    const reads = readsFrom([{ at: NOW - 3 * DAY, views: 1_000 }, { at: NOW - 26 * HOUR, views: 500 }], [[(NOW - 65 * MIN) / MIN, 1_900], [(NOW - 30 * MIN) / MIN, 1_950], [(NOW - 2 * MIN) / MIN, 2_010]]);
    expect(reads.map((r) => r.total)).toEqual([1_000, 1_500, 1_900, 1_950, 2_010]);
    expect(gainedOver(reads, NOW, HOUR, NOW - 9 * DAY)).toEqual({ n: 110, since: NOW - 65 * MIN });
    expect(gainedOver(reads, NOW, DAY, NOW - 9 * DAY)).toEqual({ n: 510, since: NOW - 26 * HOUR });
    // a post younger than the window gained all it has, since it went out
    expect(gainedOver(reads, NOW, DAY, NOW - 5 * HOUR)).toEqual({ n: 2_010, since: NOW - 5 * HOUR });
    // nothing read near the start, or nothing read lately: not known
    expect(gainedOver(reads.slice(3), NOW, DAY, NOW - 9 * DAY)).toBeNull();
    expect(gainedOver(reads.slice(0, 2), NOW, HOUR, NOW - 9 * DAY)).toBeNull();
    expect(gainedOver([{ at: NOW - 5 * HOUR, total: 70 }, { at: NOW - MIN, total: 70 }], NOW, HOUR, NOW - 9 * DAY)).toEqual({ n: 0, since: NOW - HOUR });
    expect(gainedOver([], NOW, HOUR, null)).toBeNull();
  });
});

/* ------------------------------------------------------------------ against a database */

let n = 0;
const uniq = () => `${Date.now()}${++n}${Math.random().toString(36).slice(2, 7)}`;
const person = () => db.user.create({ data: { name: "Maker One", email: `l${uniq()}@test.dev`, passwordHash: "x", timezone: "Asia/Kolkata" } });
const account = (userId: string, platform = "instagram", o: { status?: string; name?: string } = {}) => {
  const id = uniq();
  return db.socialAccount.create({ data: { userId, platform, platformUserId: id, username: o.name ?? `u${id}`, displayName: "Maker Daily", accessToken: "x", status: o.status ?? "connected" } });
};
async function post(userId: string, a: { id: string; platform: string }, publishedAt: Date, o: { title?: string; practice?: boolean; removeMode?: string } = {}) {
  const p = await db.post.create({ data: { userId, title: o.title ?? "How Ford won", format: "video", status: "published", publishedAt } });
  return db.postTarget.create({ data: { postId: p.id, platform: a.platform, socialAccountId: a.id, platformStatus: "published", platformPostId: uniq(), platformUrl: "https://example.com/p/1", practice: !!o.practice, publishedAt, removeMode: o.removeMode ?? null, caption: "The caption" } });
}
const answer = (targetId: string, platform: string, metrics: TargetInsights["metrics"], at = new Date()): TargetInsights => ({ targetId, platform, accountName: null, url: null, publishedAt: null, status: "live", metrics, unavailable: [], notes: [], fetchedAt: at.toISOString(), message: null });
const synced = (accountId: string, at = new Date(), o: { lastError?: string; cooldownUntil?: Date } = {}) => db.accountSyncState.create({ data: { accountId, lastSyncAt: at, lastTriedAt: at, ...o } });
const me = (id: string) => ({ id, scope: null });

describe("R1629 keeping reads", () => {
  beforeEach(() => {
    forgetBooks();
    forgetWatchers();
    invalidate("live");
  });

  test("the sync's own storing keeps the answer, tells who listens, and Facebook's missing plays are not a 0", async () => {
    const u = await person();
    const a = await account(u.id, "facebook");
    const t = await post(u.id, a, new Date(Date.now() - HOUR));
    let told = 0;
    const off = onLiveRead(u.id, () => told++);
    await snapshotTarget(answer(t.id, "facebook", { likes: 12, comments: 3 }));
    expect(told).toBe(1);
    const r = await db.liveReading.findUnique({ where: { targetId: t.id } });
    expect(Object.keys(JSON.parse(r!.numbers)).sort()).toEqual(["comments", "likes"]);
    await synced(a.id);
    const b = await buildBoard(me(u.id));
    expect(b.posts[0].n.views).toEqual({ v: null, s: "na", at: null });
    expect(b.posts[0].n.likes).toMatchObject({ v: 12, s: "ok" });
    expect(b.posts[0].n.saves.s).toBe("na");
    expect(b.accounts[0].sums.views).toMatchObject({ v: 0, n: 0, of: 1, miss: { na: 1 } });
    expect(b.accounts[0].sums.likes).toMatchObject({ v: 12, n: 1, of: 1 });
    off();
    await snapshotTarget(answer(t.id, "facebook", { likes: 13 }));
    expect(told).toBe(1);
  });

  test("an answer older than the one kept, a practice post and a refused read change nothing", async () => {
    const u = await person();
    const a = await account(u.id);
    const t = await post(u.id, a, new Date(NOW - DAY));
    await keepPostRead(answer(t.id, "instagram", { views: 500 }, new Date(NOW)), new Date(NOW));
    // the X sheet hands back what it read hours ago
    await keepPostRead(answer(t.id, "instagram", { views: 400 }, new Date(NOW - HOUR)), new Date(NOW + MIN));
    await keepPostRead({ ...answer(t.id, "instagram", { views: 900 }), status: "error" }, new Date(NOW + MIN));
    expect(JSON.parse((await db.liveReading.findUnique({ where: { targetId: t.id } }))!.numbers).views.v).toBe(500);
    const p = await post(u.id, a, new Date(NOW - DAY), { practice: true });
    await keepPostRead(answer(p.id, "instagram", { views: 9 }), new Date(NOW));
    expect(await db.liveReading.findUnique({ where: { targetId: p.id } })).toBeNull();
  });

  test("a lowered count: the page keeps the number, the history never goes negative, and a second answer is believed", async () => {
    const u = await person();
    const a = await account(u.id);
    const t = await post(u.id, a, new Date(NOW - 20 * DAY));
    await db.targetMetric.create({ data: { targetId: t.id, views: 5_000, likes: 200, capturedAt: new Date(NOW - DAY) } });
    await keepPostRead(answer(t.id, "instagram", { views: 3_000, likes: 199 }, new Date(NOW)), new Date(NOW));
    let k = JSON.parse((await db.liveReading.findUnique({ where: { targetId: t.id } }))!.numbers);
    expect(k.views).toEqual({ v: 5_000, at: NOW - 1, low: { v: 3_000, at: NOW, n: 1 } });
    expect(k.likes).toEqual({ v: 199, at: NOW });
    await keepPostRead(answer(t.id, "instagram", { views: 3_010, likes: 199 }, new Date(NOW + 10 * MIN)), new Date(NOW + 10 * MIN));
    k = JSON.parse((await db.liveReading.findUnique({ where: { targetId: t.id } }))!.numbers);
    expect(k.views).toEqual({ v: 3_010, at: NOW + 10 * MIN });
    expect((await db.targetMetric.findMany({ where: { targetId: t.id, views: { lt: 0 } } })).length).toBe(0);
  });

  test("a read that passes a step is stored at once, not at the next ten-minute mark, and told once", async () => {
    const u = await person();
    const a = await account(u.id);
    const t = await post(u.id, a, new Date(Date.now() - 2 * HOUR));
    await snapshotTarget(answer(t.id, "instagram", { views: 940 }));
    await snapshotTarget(answer(t.id, "instagram", { views: 960 })); // two minutes later in real life: no row
    expect(await db.targetMetric.count({ where: { targetId: t.id } })).toBe(1);
    await snapshotTarget(answer(t.id, "instagram", { views: 1_015 }));
    expect(await db.targetMetric.count({ where: { targetId: t.id } })).toBe(2);
    await snapshotTarget(answer(t.id, "instagram", { views: 1_015 }));
    await snapshotTarget(answer(t.id, "instagram", { views: 1_020 }));
    expect(await db.targetMetric.count({ where: { targetId: t.id } })).toBe(2);
    const ms = await db.milestone.findMany({ where: { targetId: t.id, metric: "views", threshold: 1_000 } });
    expect(ms).toHaveLength(1);
    expect(await db.notifyEvent.count({ where: { userId: u.id, source: "milestones", idemKey: `ms:${t.id}:views:1000` } })).toBe(1);
  });

  test("followers are kept only from a real count", async () => {
    const u = await person();
    const a = await account(u.id);
    await keepAccountRead(a.id, null);
    expect(await db.liveReading.findUnique({ where: { accountId: a.id } })).toBeNull();
    await keepAccountRead(a.id, 1_204, new Date(NOW));
    await keepAccountRead(a.id, 1_210, new Date(NOW + HOUR));
    const r = await db.liveReading.findUnique({ where: { accountId: a.id } });
    expect(JSON.parse(r!.numbers)).toEqual({ followers: { v: 1_210, at: NOW + HOUR } });
  });

  test("deleting the account or the post takes its reading along", async () => {
    const u = await person();
    const a = await account(u.id);
    const t = await post(u.id, a, new Date(NOW));
    await keepPostRead(answer(t.id, "instagram", { views: 5 }, new Date(NOW)), new Date(NOW));
    await keepAccountRead(a.id, 10, new Date(NOW));
    await db.user.delete({ where: { id: u.id } });
    expect(await db.liveReading.count({ where: { OR: [{ targetId: t.id }, { accountId: a.id }] } })).toBe(0);
  });
});

describe("R1629 the board", () => {
  beforeEach(() => {
    forgetBooks();
    forgetWatchers();
    invalidate("live");
  });

  async function studio() {
    const u = await person();
    const now = Date.now();
    const ig = await account(u.id, "instagram", { name: "makerdaily" });
    const yt = await account(u.id, "youtube");
    const fb = await account(u.id, "facebook");
    const gone = await account(u.id, "threads", { status: "needs_reconnect" });
    for (const a of [ig, yt, fb]) await synced(a.id, new Date(now - 5 * MIN));
    const reel = await post(u.id, ig, new Date(now - 3 * DAY), { title: "Ford against Ferrari" });
    const short = await post(u.id, yt, new Date(now - 5 * DAY), { title: "Ford in sixty seconds" });
    const fbReel = await post(u.id, fb, new Date(now - 3 * DAY));
    const old = await post(u.id, gone, new Date(now - 9 * DAY));
    const fresh = await post(u.id, ig, new Date(now - 20 * MIN), { title: "Just out" });
    // history: what the sync stored
    await db.targetMetric.createMany({
      data: [
        { targetId: reel.id, views: 60_000, likes: 3_000, comments: 100, shares: 400, saves: 900, capturedAt: new Date(now - 2 * DAY - HOUR) },
        { targetId: reel.id, views: 3_000, likes: 100, capturedAt: new Date(now - 30 * HOUR) },
        { targetId: reel.id, views: 1_120, likes: 40, capturedAt: new Date(now - 2 * HOUR) },
        { targetId: short.id, views: 20_000, likes: 500, comments: 30, capturedAt: new Date(now - 4 * DAY) },
        { targetId: short.id, views: 400, likes: 10, capturedAt: new Date(now - 3 * HOUR) },
        { targetId: old.id, views: 21, likes: 2, capturedAt: new Date(now - 8 * DAY) },
      ],
    });
    await keepPostRead(answer(reel.id, "instagram", { views: 64_120, likes: 3_140, comments: 100, shares: 400, saves: 900, reach: 41_000, watchTimeMin: 8_000 }, new Date(now - 5 * MIN)), new Date(now - 5 * MIN));
    await keepPostRead(answer(short.id, "youtube", { views: 20_400, likes: 510, comments: 30 }, new Date(now - 5 * MIN)), new Date(now - 5 * MIN));
    await keepPostRead(answer(fbReel.id, "facebook", { likes: 9, comments: 1 }, new Date(now - 5 * MIN)), new Date(now - 5 * MIN));
    await keepAccountRead(ig.id, 12_480, new Date(now - 5 * MIN));
    await db.accountSnapshot.createMany({ data: [{ accountId: ig.id, day: new Date(now - 7 * DAY).toISOString().slice(0, 10), followers: 12_100, capturedAt: new Date(now - 7 * DAY) }, { accountId: yt.id, day: new Date(now).toISOString().slice(0, 10), followers: 804, capturedAt: new Date(now - HOUR) }] });
    await db.milestone.create({ data: { userId: u.id, accountId: ig.id, targetId: reel.id, key: `ms:${reel.id}:views:50000`, metric: "views", threshold: 50_000, value: 51_000, elapsedMs: BigInt(20 * HOUR), detectedAt: new Date(now - 2 * DAY), outcome: "notified" } });
    await db.milestone.create({ data: { userId: u.id, accountId: ig.id, targetId: reel.id, key: `ms:${reel.id}:views:100`, metric: "views", threshold: 100, value: 60_000, detectedAt: new Date(now - 2 * DAY), outcome: "baseline" } });
    return { u, ig, yt, fb, gone, reel, short, fbReel, old, fresh, now };
  }

  test("every account and post with what is known about it, and a word where nothing is", async () => {
    const s = await studio();
    const b = await buildBoard(me(s.u.id), s.now);
    const acct = (id: string) => b.accounts.find((a) => a.id === id)!;
    const p = (id: string) => b.posts.find((x) => x.id === id)!;
    expect(b.accounts).toHaveLength(4);
    expect(acct(s.ig.id)).toMatchObject({ name: "@makerdaily", state: "ok", posts: 2, followers: { v: 12_480, s: "ok" }, followersWas: { v: 12_100, days: 7 } });
    expect(acct(s.ig.id).sums.views).toMatchObject({ v: 64_120, n: 1, of: 2, miss: { syncing: 1 } });
    expect(acct(s.ig.id).engaged).toEqual({ acts: 3_140 + 100 + 400 + 900, views: 64_120 });
    expect(acct(s.ig.id).day.views).toBe(1_120);
    expect(acct(s.ig.id).before!.views).toBe(3_000);
    expect(acct(s.yt.id)).toMatchObject({ name: "Maker Daily", followers: { v: 804, s: "ok" }, followersWas: null });
    // YouTube: no saves, no reach; shares not in this answer yet
    expect(p(s.short.id).n).toMatchObject({ views: { v: 20_400, s: "ok" }, saves: { v: null, s: "na" }, reach: { v: null, s: "na" }, shares: { v: null, s: "na" } });
    expect(p(s.fbReel.id).n.views).toEqual({ v: null, s: "na", at: null });
    expect(acct(s.fb.id).sums.views).toMatchObject({ n: 0, of: 1 });
    // the account that needs a sign-in keeps its last numbers, from before this page
    expect(acct(s.gone.id).state).toBe("reconnect");
    expect(p(s.old.id).n.views).toMatchObject({ v: 21, s: "reconnect" });
    expect(p(s.fresh.id).n.views).toEqual({ v: null, s: "syncing", at: null });
    expect(p(s.reel.id)).toMatchObject({ title: "Ford against Ferrari", noun: "Reel", day: 1_120, url: "https://example.com/p/1" });
    expect(b.more).toBe(0);
    // a starting point is not a milestone reached
    expect(b.reached.map((r) => r.step)).toEqual([50_000]);
    expect(b.reached[0]).toMatchObject({ targetId: s.reel.id, metric: "views", after: 20 * HOUR });
    const t = totalsOf(b.accounts);
    expect(t.sums.views).toMatchObject({ v: 64_120 + 20_400 + 21, n: 3, of: 5 });
    expect(t.posts).toBe(5);
    // Threads never gave a follower count, so the total says one is missing rather than adding a 0
    expect(t.followers).toMatchObject({ v: 12_480 + 804, n: 2 });
    expect(t.before).not.toBeNull();
    expect(t.day.views).toBe(1_120 + 400);
  });

  test("somebody else's studio, a member's scope and a practice post stay out", async () => {
    const s = await studio();
    const other = await person();
    expect((await buildBoard(me(other.id))).accounts).toHaveLength(0);
    const scoped = await buildBoard({ id: s.u.id, scope: [s.yt.id] }, s.now);
    expect(scoped.accounts.map((a) => a.id)).toEqual([s.yt.id]);
    expect(scoped.posts.map((x) => x.id)).toEqual([s.short.id]);
    expect(scoped.reached).toHaveLength(0);
    await post(s.u.id, s.ig, new Date(s.now), { practice: true });
    expect((await buildBoard(me(s.u.id), s.now)).posts).toHaveLength(5);
    await expect(postDetail({ id: s.u.id, scope: [s.yt.id] }, s.reel.id, s.now)).rejects.toMatchObject({ status: 404 });
    await expect(postDetail(me(other.id), s.reel.id, s.now)).rejects.toMatchObject({ status: 404 });
  });

  test("a patch carries only what changed, and applying it gives the new board", async () => {
    const s = await studio();
    const a = await buildBoard(me(s.u.id), s.now);
    expect(diffBoard(a, await buildBoard(me(s.u.id), s.now))).toBeNull();
    await keepPostRead(answer(s.reel.id, "instagram", { views: 64_300, likes: 3_150, comments: 100, shares: 400, saves: 900, reach: 41_100, watchTimeMin: 8_020 }, new Date(s.now)), new Date(s.now));
    const b = await buildBoard(me(s.u.id), s.now);
    const p = diffBoard(a, b)!;
    expect(p.posts.map((x) => x.id)).toEqual([s.reel.id]);
    expect(p.accounts.map((x) => x.id)).toEqual([s.ig.id]);
    expect(p.gone).toEqual([]);
    expect(p.reached).toBeNull();
    const applied = applyPatch(a, p);
    expect(applied.rev).toBe(b.rev);
    expect(applied.posts.find((x) => x.id === s.reel.id)!.n.views.v).toBe(64_300);
    expect(applied.posts.map((x) => x.id).sort()).toEqual(b.posts.map((x) => x.id).sort());
  });

  test("one post's screen: its line, the last hour and day, the account's usual, its milestones", async () => {
    const s = await studio();
    const d = await postDetail(me(s.u.id), s.reel.id, s.now);
    expect(d.post.n.views.v).toBe(64_120);
    expect(d.caption).toBe("The caption");
    expect(d.line[0]).toEqual([d.post.publishedAt!, 0]);
    expect(d.line.at(-1)![1]).toBe(64_120);
    // the last two are two reads that found the same count: a flat end, drawn as one
    expect(d.line.map((p) => p[1])).toEqual([0, 60_000, 63_000, 64_120, 64_120]);
    expect(d.last24).toMatchObject({ n: 1_120 });
    // read two hours ago and five minutes ago with the same count: nothing gained in the hour, and that is known
    expect(d.hour).toEqual({ n: 0, since: s.now - HOUR });
    expect(d.usual).toEqual({ total: null, byNow: null });
    // a step passed before tracking began has no real moment, so it is not listed as reached
    expect(d.milestones.map((m) => m.step)).toEqual([50_000]);
    // Facebook without plays has no line
    expect((await postDetail(me(s.u.id), s.fbReel.id, s.now)).line).toEqual([]);
  });

  test("search finds a post by its words", async () => {
    const s = await studio();
    expect((await findPosts(me(s.u.id), "sixty")).map((p) => p.id)).toEqual([s.short.id]);
    expect(await findPosts(me(s.u.id), "s")).toEqual([]);
    expect(await findPosts({ id: s.u.id, scope: [s.ig.id] }, "sixty")).toEqual([]);
  });
});

describe("R1629 watching hurries the sync that exists, and adds none", () => {
  beforeEach(() => forgetWatchers());

  test("who watches is forgotten after a minute and a half", () => {
    sawWatcher("u1", "t1", NOW);
    expect(isWatching("u1", NOW + WATCH_MS)).toBe(true);
    expect(isWatching("u1", NOW + WATCH_MS + 1)).toBe(false);
    expect(openPosts("u1", NOW + WATCH_MS + 1)).toEqual([]);
    expect(isWatching("u2", NOW)).toBe(false);
  });
  test("one person can hurry five posts at most", () => {
    for (let i = 0; i < 8; i++) sawWatcher("u1", `t${i}`, NOW + i);
    expect(openPosts("u1", NOW + 10)).toEqual(["t3", "t4", "t5", "t6", "t7"]);
  });
  test("an open post is read every four minutes, a new one every ten, and nobody watching changes nothing", () => {
    const old = NOW - 20 * DAY;
    expect(waitWhileWatched({ watching: true, open: true, publishedAt: old, now: NOW })).toBe(OPEN_POST_MS);
    expect(waitWhileWatched({ watching: true, open: false, publishedAt: NOW - DAY, now: NOW })).toBe(NEW_POST_MS);
    expect(waitWhileWatched({ watching: true, open: false, publishedAt: old, now: NOW })).toBe(Infinity);
    expect(waitWhileWatched({ watching: false, open: false, publishedAt: NOW - HOUR, now: NOW })).toBe(Infinity);
    const moved = { lastRowAt: NOW - HOUR, recentViews: 0 };
    expect(isDue(NOW - 5 * MIN, old, NOW, false, moved)).toBe(false);
    expect(isDue(NOW - 5 * MIN, old, NOW, false, moved, OPEN_POST_MS)).toBe(true);
    expect(isDue(NOW - 3 * MIN, old, NOW, false, moved, OPEN_POST_MS)).toBe(false);
    // watching never slows a post down
    expect(isDue(NOW - 11 * MIN, NOW - HOUR, NOW, false, moved, Infinity)).toBe(true);
  });
});

describe("R1629 rooms", () => {
  test("many tabs of one creator share one room and one build; the room is gone with its last page", async () => {
    const u = await person();
    const a = await account(u.id);
    await post(u.id, a, new Date());
    const got: string[] = [];
    const before = roomStats();
    const leave = await Promise.all([1, 2, 3].map((i) => join(me(u.id), { board: (b) => got.push(`board${i}:${b.accounts.length}`), patch: () => got.push(`patch${i}`) }, null)));
    expect(got.sort()).toEqual(["board1:1", "board2:1", "board3:1"]);
    expect(roomStats()).toEqual({ rooms: before.rooms + 1, streams: before.streams + 3 });
    // a page that already shows this board is sent nothing
    let again = 0;
    const rev = (await buildBoard(me(u.id))).rev;
    const out = await join(me(u.id), { board: () => again++, patch: () => {} }, rev);
    expect(again).toBe(0);
    out();
    leave.forEach((l) => l());
    expect(roomStats()).toEqual(before);
  });
});

describe("an account its platform paused", () => {
  test("says Delayed while the wait lasts, and a sign-in that ended still says Reconnect", () => {
    expect(accountState("ok", null)).toBe("ok");
    expect(accountState("ok", Date.now() + 40 * 60_000)).toBe("delayed");
    expect(accountState("expired", Date.now() + 40 * 60_000)).toBe("reconnect");
    expect(accountState("pending", null)).toBe("syncing");
  });
});
