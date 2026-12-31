/* R1629 Outlly Live: the page's own logic (no browser, no database): the tab, the words, milestones, shares, the line. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { activeTab, LIVE_HREF, platformTabs } from "@/lib/analytics/nav-core";
import { cellsOf, changedCells, noSum, rollBy, type LiveNum, type Sum } from "@/lib/live-counts/core";
import { applyPatch, totalsOf, type Board, type LiveAccount, type LivePost, type Reached } from "@/lib/live-counts/types";
import {
  agoWords, chartOf, dayWords, followersLabel, freshReached, linkWords, liveHref, missing, modeOf, movingNow, numberNote, parseCheered, pickedAccounts, pickedPosts, postParam, progressOf,
  reachedWords, searchPosts, sessionGain, sessionWords, sortPosts, sourcesOf, span, stepWords, sumAsNum, sumNote, totalCheer, usualWords, watchOf,
} from "@/lib/live-counts/view-core";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 30, 12);

const sum = (v: number, n: number, of = n, miss: Sum["miss"] = {}): Sum => ({ v, n, of, at: n ? NOW - 5 * MIN : null, miss, late: 0 });
const num = (v: number | null, s: LiveNum["s"] = v === null ? "na" : "ok"): LiveNum => ({ v, s, at: v === null ? null : NOW - 5 * MIN });
function account(id: string, platform: LiveAccount["platform"], views: Sum, o: Partial<LiveAccount> = {}): LiveAccount {
  const sums = { views, likes: sum(10, 1), comments: sum(2, 1), shares: noSum(), saves: noSum(), impressions: noSum(), watchMin: noSum() };
  return { id, platform, name: `@${id}`, username: id, avatar: null, state: "ok", code: null, until: null, readAt: NOW - 5 * MIN, followers: num(100), followersWas: { v: 90, days: 7 }, posts: views.of, sums, engaged: { acts: 12, views: views.v }, day: { views: 40, likes: 1, comments: 0, shares: 0, saves: 0 }, before: { views: 20, likes: 0, comments: 0, shares: 0, saves: 0 }, ...o };
}
function post(id: string, accountId: string, views: number | null, o: Partial<LivePost> = {}): LivePost {
  const n = { views: num(views, views === null ? "syncing" : "ok"), likes: num(1), comments: num(0), shares: num(null), saves: num(null), reach: num(null), impressions: num(null), watchMin: num(null) };
  return { id, postId: `post_${id}`, accountId, platform: "instagram", noun: "Reel", title: `Title ${id}`, thumb: null, tall: true, url: null, publishedAt: NOW - DAY, n, day: 0, ...o };
}

describe("R1629 the Live Counts tab", () => {
  test("/analytics/live is the live tab, never a platform called live", () => {
    expect(LIVE_HREF).toBe("/analytics/live");
    expect(activeTab("/analytics/live", null)).toEqual({ kind: "live" });
    expect(activeTab("/analytics/instagram", null)).toEqual({ kind: "platform", platform: "instagram" });
    expect(activeTab("/analytics", "audience")).toEqual({ kind: "view", id: "audience" });
    // a platform tab is only ever made for a platform the studio offers
    expect(platformTabs(["instagram", "youtube"], { instagram: "connected" }, null).map((t) => t.platform)).toEqual(["instagram"]);
  });

  test("the tab bar lists it after the Overview, on the wide row and in the menu, with a dot that pulses only on an open stream", () => {
    const src = readFileSync("components/analytics/PlatformTabs.tsx", "utf8");
    expect(src).toContain("const tabs: Tab[] = [views[0], liveTab, ...views.slice(1)];");
    expect(src).toContain("useLiveOn()");
    expect(src).toMatch(/\{on && <span className="absolute[^"]*animate-ping[^"]*motion-reduce:hidden/);
    const hook = readFileSync("lib/client/live-board.ts", "utf8");
    // on only from the stream's own onopen, off whenever it closes
    expect(hook.match(/setOn\(true\)/g)).toHaveLength(1);
    expect(hook).toMatch(/s\.onopen = \(\) => \{[^}]*setOn\(true\)/s);
  });

  test("the address: a mode, or one post; junk is the Overall look", () => {
    expect(liveHref("overall", null)).toBe("/analytics/live");
    expect(liveHref("platform", null)).toBe("/analytics/live?mode=platform");
    expect(liveHref("content", "tgt_123456")).toBe("/analytics/live?post=tgt_123456");
    expect(modeOf("content")).toBe("content");
    expect(modeOf("x")).toBe("overall");
    expect(modeOf(["platform"])).toBe("overall");
    expect(postParam("tgt_123456")).toBe("tgt_123456");
    expect(postParam("../../x")).toBeNull();
    expect(postParam(undefined)).toBeNull();
  });
});

describe("R1629 a number, or the word in its place", () => {
  test("a missing number has a word and a reason, never a zero", () => {
    expect(missing("na", "saves", "youtube")).toEqual({ word: "Not available", why: "YouTube does not share saves here." });
    expect(missing("na", "views", "facebook").why).toBe("Facebook gives plays only with the insights permission.");
    expect(missing("na", "shares", "youtube").why).toBe("YouTube reports shares a day or two after the views.");
    expect(missing("na", "watchMin", "youtube").why).toBe("YouTube reports watch time a day or two after the views.");
    expect(missing("syncing", "views").word).toBe("Syncing");
    expect(missing("delayed", "likes", "instagram").word).toBe("Delayed");
    expect(missing("reconnect", "followers").word).toBe("Reconnect required");
    expect(missing("removed", "views").word).toBe("Removed");
    // a total with no post that has the number is not 0 either
    expect(sumAsNum(sum(0, 0, 3, { na: 3 }))).toMatchObject({ v: null, s: "na" });
    expect(sumAsNum(sum(0, 0, 2, { syncing: 1, na: 1 }))).toMatchObject({ v: null, s: "syncing" });
    expect(sumAsNum(sum(0, 2))).toMatchObject({ v: 0, s: "ok" }); // a real zero stays a zero
    const figure = readFileSync("components/live-counts/parts.tsx", "utf8");
    expect(figure).toMatch(/if \(num\.v === null\) \{\s*const m = missing\(/);
  });

  test("a number that may be behind says so beside it", () => {
    expect(numberNote(num(5))).toBeNull();
    expect(numberNote({ v: 5, s: "delayed", at: NOW })).toBe("May be behind");
    expect(numberNote({ v: 5, s: "ok", at: NOW, low: true })).toBe("A lower number came in and is being checked");
    expect(numberNote(num(null))).toBeNull();
  });

  test("totals say how many posts they are made of and why some are not in them", () => {
    expect(sumNote(sum(900, 12))).toBe("From 12 posts");
    expect(sumNote(sum(900, 1))).toBe("From 1 post");
    expect(sumNote(sum(900, 126, 135, { na: 7, syncing: 2 }))).toBe("From 126 of 135 posts (7 not shared by the platform, 2 still syncing)");
    expect(sumNote(noSum())).toBe("No published posts yet");
  });

  test("this session, and against the day before", () => {
    expect(sessionGain(sum(100, 2), sum(160, 2))).toBe(60);
    expect(sessionGain(sum(100, 2), sum(90, 2))).toBe(-10); // a correction downward is shown as it is
    expect(sessionGain(sum(0, 0, 2), sum(160, 2))).toBeNull(); // nothing to subtract from: not "+160"
    expect(sessionWords(null)).toBeNull();
    expect(sessionWords(0)).toBe("No change since you opened this page");
    expect(dayWords(1_204, 1_071)).toBe("+1,204 in the last 24 hours, up 12.4% on the day before");
    expect(dayWords(500, 1_000)).toBe("+500 in the last 24 hours, down 50% on the day before");
    expect(dayWords(500, null)).toBe("+500 in the last 24 hours");
    expect(dayWords(500, 0)).toBe("+500 in the last 24 hours, none the day before");
    expect(dayWords(0, 0)).toBe("0 in the last 24 hours");
  });

  test("followers or subscribers, by what is picked", () => {
    expect(followersLabel([{ platform: "youtube" }])).toBe("Subscribers");
    expect(followersLabel([{ platform: "instagram" }, { platform: "threads" }])).toBe("Followers");
    expect(followersLabel([{ platform: "instagram" }, { platform: "youtube" }])).toBe("Followers and subscribers");
    expect(followersLabel([])).toBe("Followers");
  });

  test("time in words that need no time zone, and the line under the title", () => {
    expect(agoWords(NOW - 20_000, NOW)).toBe("just now");
    expect(agoWords(NOW - 3 * MIN, NOW)).toBe("3 min ago");
    expect(agoWords(NOW - 3 * HOUR, NOW)).toBe("3 hours ago");
    expect(agoWords(NOW - 3 * DAY, NOW)).toBe("3 days ago");
    expect(agoWords(null, NOW)).toBe("not yet");
    expect(span(HOUR)).toBe("1 hour");
    expect(span(400 * DAY)).toBe("13 months");
    expect(linkWords("live", NOW - 2 * MIN, NOW)).toBe("Last sync 2 min ago. New numbers appear the moment a platform reports them.");
    expect(linkWords("refresh", NOW - 2 * MIN, NOW)).toBe("Last sync 2 min ago. Checking for new numbers every 30 seconds.");
    expect(linkWords("offline", NOW - 2 * MIN, NOW)).toBe("No connection. Showing the last numbers. Last sync 2 min ago.");
    expect(linkWords("paused", null, NOW)).toBe("Paused while you are away. No sync has finished yet.");
    expect(watchOf(45)).toEqual({ n: 45, unit: "min" });
    expect(watchOf(8_000)).toEqual({ n: 133, unit: "hours" });
  });
});

describe("R1629 milestones", () => {
  test("the tracker reads like the brief's example", () => {
    expect(progressOf("views", 64_120)).toEqual({ line: "64,120 / 100,000", left: "35,880 views remaining", pct: 64.1, pctWords: "64.1%", done: "50K milestone achieved", step: 100_000 });
    expect(progressOf("views", 40)!.done).toBeNull();
    expect(progressOf("views", null)).toBeNull();
    expect(progressOf("followers", 990, "youtube")!.left).toBe("10 subscribers remaining");
    expect(stepWords(10_000)).toBe("10K");
    expect(stepWords(2_500)).toBe("2.5K");
    expect(stepWords(1_000_000)).toBe("1M");
  });

  test("a post's milestone says how fast, an account's does not", () => {
    const r: Reached = { key: "k", targetId: "t1", accountId: "a1", metric: "views", step: 10_000, at: NOW, after: 3 * HOUR + 10 * MIN };
    expect(reachedWords(r)).toEqual({ what: "10K views", when: "within its first 3 hours" });
    expect(reachedWords({ ...r, targetId: null, metric: "followers", step: 1_000, after: null }, "youtube")).toEqual({ what: "1K subscribers", when: null });
  });

  test("celebrated once: only what is new since the page opened, fresh, and not celebrated on this device before", () => {
    const r = (key: string, at: number): Reached => ({ key, targetId: "t", accountId: "a", metric: "views", step: 1_000, at, after: null });
    const list = [r("old", NOW - 2 * DAY), r("known", NOW - MIN), r("done", NOW - MIN), r("new", NOW - MIN), r("stale", NOW - 20 * MIN)];
    expect(freshReached(list, new Set(["known"]), new Set(["done"]), NOW).map((x) => x.key)).toEqual(["new"]);
    expect(parseCheered('["a","b",3]')).toEqual(["a", "b"]);
    expect(parseCheered("not json")).toEqual([]);
    expect(parseCheered(null)).toEqual([]);
  });

  test("a total passing a step: only upward, with a key per selection and step", () => {
    expect(totalCheer("all", "views", 99_990, 100_004)).toEqual({ key: "total:all:views:100000", step: 100_000 });
    expect(totalCheer("all", "views", 100_004, 99_990)).toBeNull(); // a correction downward
    expect(totalCheer("all", "views", null, 100_004)).toBeNull(); // a first number is not growth
    expect(totalCheer("all", "views", 100_004, 100_900)).toBeNull();
    const view = readFileSync("components/live-counts/LiveView.tsx", "utf8");
    // never when the profiles picked changed, or when a post joined the total
    expect(view).toContain("if (was.key !== pickKey || was.n !== s.n) return;");
    expect(view).toContain("if (c && add(c.key)) fire(");
  });
});

describe("R1629 where the views come from", () => {
  const ig1 = account("ig1", "instagram", sum(60_000, 5));
  const ig2 = account("ig2", "instagram", sum(4_120, 3));
  const yt = account("yt1", "youtube", sum(35_880, 9));
  const fb = account("fb1", "facebook", sum(0, 0, 4, { na: 4 }));
  test("platform, then account, biggest first; shares of recorded views; no number is a word, not 0%", () => {
    const { whole, list } = sourcesOf([fb, ig2, yt, ig1]);
    expect(whole).toBe(100_000);
    expect(list.map((s) => [s.platform, s.views.v, s.views.n])).toEqual([["instagram", 64_120, 8], ["youtube", 35_880, 9], ["facebook", 0, 0]]);
    expect(list[0].accounts.map((a) => a.id)).toEqual(["ig1", "ig2"]);
    expect(sumAsNum(list[2].views)).toMatchObject({ v: null, s: "na" });
    const src = readFileSync("components/live-counts/Overall.tsx", "utf8");
    expect(src).toContain("It is not a unique person");
    expect(src).toContain("of recorded views");
  });

  test("picking profiles narrows accounts, posts and totals alike", () => {
    const b: Board = { rev: "r1", at: NOW, accounts: [ig1, ig2, yt, fb], posts: [post("p1", "ig1", 500), post("p2", "yt1", 900)], more: 0, reached: [] };
    expect(pickedAccounts(b, []).length).toBe(4);
    expect(pickedAccounts(b, ["yt1"]).map((a) => a.id)).toEqual(["yt1"]);
    expect(pickedPosts(b, ["yt1"]).map((p) => p.id)).toEqual(["p2"]);
    expect(totalsOf(pickedAccounts(b, ["ig1", "ig2"])).sums.views.v).toBe(64_120);
    // a patch replaces what changed and keeps the rest
    const next = applyPatch(b, { rev: "r2", at: NOW + 1, accounts: [{ ...yt, sums: { ...yt.sums, views: sum(36_000, 9) } }], posts: [post("p2", "yt1", 1_020)], gone: ["p1"], more: 0, reached: null });
    expect(next.rev).toBe("r2");
    expect(next.posts.map((p) => [p.id, p.n.views.v])).toEqual([["p2", 1_020]]);
    expect(totalsOf(next.accounts).sums.views.v).toBe(100_120);
  });
});

describe("R1629 posts", () => {
  const a = post("a", "x", 100, { publishedAt: NOW - 3 * DAY, day: 5, title: "Morning routine" });
  const b = post("b", "x", 900, { publishedAt: NOW - DAY, day: 0, title: "Studio tour" });
  const c = post("c", "x", null, { publishedAt: NOW - HOUR, day: 40, title: "Morning coffee" });
  test("sorting, searching, and what is moving", () => {
    expect(sortPosts([a, b, c], "new").map((p) => p.id)).toEqual(["c", "b", "a"]);
    expect(sortPosts([a, b, c], "views").map((p) => p.id)).toEqual(["b", "a", "c"]); // no number sorts last, not as 0 among the zeros
    expect(sortPosts([a, b, c], "moving").map((p) => p.id)).toEqual(["c", "a", "b"]);
    expect(searchPosts([a, b, c], "morning").map((p) => p.id)).toEqual(["a", "c"]);
    expect(searchPosts([a, b, c], "MORNING coffee").map((p) => p.id)).toEqual(["c"]);
    expect(searchPosts([a, b, c], "  ").length).toBe(3);
    expect(movingNow([a, b, c]).map((p) => p.id)).toEqual(["c", "a"]);
  });

  test("against the creator's own usual", () => {
    expect(usualWords({ post: post("p", "x", 2_300), usual: { total: 5_000, byNow: 1_000 } })).toBe("2.3 times your usual at this age (1,000 views)");
    expect(usualWords({ post: post("p", "x", 400), usual: { total: 5_000, byNow: 1_000 } })).toBe("60% under your usual at this age (1,000 views)");
    expect(usualWords({ post: post("p", "x", 1_050), usual: { total: 5_000, byNow: 1_000 } })).toBe("Right at your usual for this age (1,000 views)");
    expect(usualWords({ post: post("p", "x", 400), usual: { total: 5_000, byNow: null } })).toBe("Your usual post ends near 5,000 views");
    expect(usualWords({ post: post("p", "x", 400), usual: { total: null, byNow: null } })).toBeNull();
  });

  test("the line is drawn only from recorded reads", () => {
    expect(chartOf([], 600, 150)).toBeNull();
    expect(chartOf([[NOW, 5]], 600, 150)).toBeNull(); // one read is not a line
    const c2 = chartOf([[NOW - 2 * HOUR, 0], [NOW - HOUR, 600], [NOW, 1_000]], 600, 150, 0)!;
    expect(c2.d).toBe("M0 150 L300 60 L600 0");
    expect(c2).toMatchObject({ lo: 0, hi: 1_000, from: NOW - 2 * HOUR, to: NOW, last: { x: 600, y: 0 } });
    // exactly one point per read: nothing is filled in between
    expect(c2.d.match(/[ML]/g)).toHaveLength(3);
  });
});

describe("R1629 the odometer", () => {
  test("only the columns whose digit changed move, and always the way the number went", () => {
    expect(cellsOf(1_284).map((c) => c.id)).toEqual(["d3", "c3", "d2", "d1", "d0"]);
    expect([...changedCells(1_284, 1_291)].sort()).toEqual(["d0", "d1"]);
    expect([...changedCells(999, 1_000)].sort()).toEqual(["d0", "d1", "d2", "d3"]);
    expect(changedCells(500, 500).size).toBe(0);
    expect(rollBy(9, 0, true)).toBe(1);
    expect(rollBy(0, 9, false)).toBe(-1);
    expect(rollBy(3, 7, true)).toBe(4);
    const src = readFileSync("components/live-counts/Odometer.tsx", "utf8");
    expect(src).toContain("move={!reduce && (moved.has(c.id) || fresh(c))}"); // reduced motion: no roll
    expect(src).toContain('const moved = first.current ? new Set<string>() : changedCells(was.current, value);'); // the first paint stands still
    expect(src).toContain('<span className="sr-only">');
  });

  test("the page never moves a number by itself", () => {
    for (const f of ["LiveView", "Overall", "Platforms", "ContentList", "PostScreen", "LiveStudio", "Odometer", "parts"]) {
      const src = readFileSync(`components/live-counts/${f}.tsx`, "utf8");
      expect(src).not.toMatch(/Math\.random|requestAnimationFrame/);
    }
    const hook = readFileSync("lib/client/live-board.ts", "utf8");
    expect(hook).not.toMatch(/Math\.random/);
    // the only ways the board on the screen changes: a board or a patch from the server
    expect(hook.match(/\bput\(/g)!.length).toBe(3); // three callers: the read, `board`, `patch`
  });
});
