/**
 * R1624 (user, 12-30): the Connected Profiles Bar is the one way to pick profiles across Outlly. The rules behind it,
 * tested as data: what a tap, a second tap, Ctrl or a long press, a tick and a platform do; what the address may ask
 * for; who a request may read; the badge and the "+4"; reconnect links; and "the last request wins".
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as core from "../lib/accounts-bar-core";
import { latest } from "../lib/client/latest";
import { cachedApi } from "../lib/client/api";
import { headline, type HeadlineFacts } from "../lib/analytics/core";
import { hushOf, HUSH_MAX, parseUiPrefs } from "../lib/nav-config";
import { issueMark, putAway, stillAway, visibleIssues, type Issue } from "../lib/posts/issues-core";

const P = (id: string, platform: core.BarProfile["platform"], name = id, more: Partial<core.BarProfile> = {}): core.BarProfile => ({ id, platform, name, ...more });
const list = [P("i1", "instagram", "one"), P("i2", "instagram", "two", { displayName: "Second" }), P("y1", "youtube", "Chan"), P("x1", "x", "me")];

describe("picking profiles", () => {
  test("a tap shows only that profile; a tap on the only one goes back to all", () => {
    expect(core.tapOnly([], "i1", list)).toEqual(["i1"]);
    expect(core.tapOnly(["i1"], "y1", list)).toEqual(["y1"]);
    expect(core.tapOnly(["i1"], "i1", list)).toEqual([]);
    expect(core.tapOnly(["i1", "y1"], "i1", list)).toEqual(["i1"]);
  });
  test("adding one keeps the others, in the bar's order; the same again takes it away", () => {
    expect(core.tapAdd([], "y1", list)).toEqual(["y1"]);
    expect(core.tapAdd(["y1"], "i1", list)).toEqual(["i1", "y1"]);
    expect(core.tapAdd(["i1", "y1"], "i1", list)).toEqual(["y1"]);
    expect(core.tapAdd(["i1"], "not-mine", list)).toEqual(["i1"]);
  });
  test("ticks start from everything on; clearing one leaves the rest, clearing the last is all again", () => {
    expect(core.tickOne([], "i1", list)).toEqual(["i2", "y1", "x1"]);
    expect(core.tickOne(["y1"], "y1", list)).toEqual([]);
    expect(core.tickOne(["i2", "y1", "x1"], "i1", list)).toEqual([]);
  });
  test("a platform picks exactly its profiles, and once more goes back to all", () => {
    expect(core.tapPlatform([], "instagram", list)).toEqual(["i1", "i2"]);
    expect(core.wholePlatform(["i1", "i2"], list)).toBe("instagram");
    expect(core.wholePlatform(["i1"], list)).toBeNull();
    expect(core.tapPlatform(["i1", "i2"], "instagram", list)).toEqual([]);
  });
  test("two accounts on one platform never stand in for each other", () => {
    const one = core.tapOnly([], "i1", list);
    expect(core.picks(one, "i1")).toBe(true);
    expect(core.picks(one, "i2")).toBe(false);
    expect(core.picks(one, null)).toBe(false);
    expect(core.picks([], null)).toBe(true);
  });
  test("every profile picked one by one is the same as all, and unknown ids drop out", () => {
    expect(core.cleanPick(["x1", "y1", "i2", "i1"], list)).toEqual([]);
    expect(core.cleanPick(["gone", "y1"], list)).toEqual(["y1"]);
    expect(core.cleanPick(["gone"], list)).toEqual([]);
  });
  test("what is shown, in words", () => {
    expect(core.pickText([], list)).toBe("all 4 profiles");
    expect(core.pickText(["i1", "i2"], list)).toBe("all 2 Instagram profiles");
    expect(core.pickText(["i1", "y1"], list)).toBe("2 of 4 profiles");
    expect(core.pickText(["y1"], list)).toContain("on YouTube");
  });
  test("search finds a handle, a name or a platform", () => {
    expect(core.searchProfiles(list, "@TWO").map((a) => a.id)).toEqual(["i2"]);
    expect(core.searchProfiles(list, "second").map((a) => a.id)).toEqual(["i2"]);
    expect(core.searchProfiles(list, "youtube").map((a) => a.id)).toEqual(["y1"]);
    expect(core.searchProfiles(list, "zz")).toEqual([]);
  });
});

describe("the address and the APIs", () => {
  test("?account= takes ids with commas, once each; anything else is dropped", () => {
    expect(core.readPick("a1,b2,a1")).toEqual(["a1", "b2"]);
    expect(core.readPick("a1,<script>,../x, ,b2")).toEqual(["a1", "b2"]);
    expect(core.readPick(core.ALL_PROFILES)).toEqual([]);
    expect(core.readPick(null)).toEqual([]);
    expect(core.readPick(Array.from({ length: 300 }, (_, i) => `a${i}`).join())).toHaveLength(core.PICK_MAX);
    expect(core.pickParam([])).toBeNull();
    expect(core.pickParam(["a", "b"])).toBe("a,b");
  });
  test("a request reads only what this person may see; asking only for others' accounts reads none, never all", () => {
    expect(core.pickInScope([], null)).toBeNull();
    expect(core.pickInScope([], ["a"])).toEqual(["a"]);
    expect(core.pickInScope(["a", "b"], ["a"])).toEqual(["a"]);
    expect(core.pickInScope(["b"], ["a"])).toEqual([]);
    expect(core.pickInScope(["b"], null)).toEqual(["b"]);
  });
});

describe("badges, order and account health", () => {
  test("no badge for zero, 99+ past 99, and the sum follows the pick", () => {
    expect([core.badgeCount(0), core.badgeCount(undefined), core.badgeCount(7), core.badgeCount(120)]).toEqual([null, null, "7", "99+"]);
    const n = { i1: 3, i2: 4, y1: 5 };
    expect(core.countFor([], n)).toBe(12);
    expect(core.countFor(["i1", "y1"], n)).toBe(8);
  });
  test("how many photos are not on screen", () => {
    expect(core.hiddenItems(500, 44, 4, 9)).toBe(0);
    expect(core.hiddenItems(236, 44, 4, 9)).toBe(4);
    expect(core.hiddenItems(147 - 4, 44, 4, 9)).toBe(6); // three whole photos on a 320px phone
    expect(core.hiddenItems(0, 44, 4, 9)).toBe(0);
  });
  test("platform order, then the order they were connected", () => {
    expect(core.orderProfiles([list[3]!, list[2]!, list[1]!, list[0]!]).map((a) => a.id)).toEqual(["i2", "i1", "y1", "x1"]);
    expect(core.platformsOf(list)).toEqual([{ platform: "instagram", n: 2 }, { platform: "youtube", n: 1 }, { platform: "x", n: 1 }]);
  });
  test("only an ended sign-in asks for a reconnect: that very account, back to the page it came from", () => {
    const rows = [
      { id: "x1", platform: "x" as const, username: "me", status: "needs_reconnect" },
      { id: "i1", platform: "instagram" as const, username: "one", status: "connected" },
    ];
    const items = core.reconnectItems(rows, "/analytics?view=audience", "Sign in again.");
    expect(items.map((i) => i.id)).toEqual(["x1"]);
    expect(items[0]!.fix).toEqual({ label: "Reconnect", href: "/api/accounts/x/connect?returnTo=%2Fanalytics%3Fview%3Daudience&intent=reconnect&expect=x1" });
    expect(rows.map(core.toBarProfile).map((a) => a.issue)).toEqual(["Reconnect needed", null]);
  });
});

describe("a reload and a small screen", () => {
  const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  test("the pick survives a reload: read after the first draw, unless the address asked for one", () => {
    expect(src("lib/client/tab-state.ts")).toContain("const late = (): T | null => (saved === null && key ? valid(readTab(key)) : null);");
    expect(src("lib/client/profile-pick.ts")).toContain("const was = initial ? null : late();");
    expect(src("components/analytics/AnalyticsView.tsx")).toContain("const was = focusAccount ? null : kept.late();");
    // Profile Review must say "nobody asked" when there is no ?account=, not "asked for everyone".
    expect(src("app/(studio)/profile-review/page.tsx")).toContain('typeof account === "string" ? readPick(account) : undefined');
  });
  test("a phone shows whole photos only, and the initial of a profile without a picture is not in the picked colour", () => {
    expect(src("components/accounts/ProfilesBar.tsx")).toContain("round(down,100%_-_2px,48px)_+_4px");
    expect(src("components/accounts/ProfileFace.tsx")).toContain("<AccountAvatar src={avatar} name={name} quiet");
  });
});

describe("the last request wins", () => {
  const real = globalThis.fetch;
  afterEach(() => void (globalThis.fetch = real));
  test("a newer ask cancels the one before it, and leaving the page cancels the last", () => {
    const turns = latest();
    const a = turns.next();
    expect(a.live()).toBe(true);
    const b = turns.next();
    expect([a.live(), a.signal.aborted, b.live(), b.signal.aborted]).toEqual([false, true, true, false]);
    turns.stop();
    expect([b.live(), b.signal.aborted]).toEqual([false, true]);
    expect(turns.next().live()).toBe(true);
  });
  test("a shared request is cancelled only when nobody waits for it any more", async () => {
    const signals: AbortSignal[] = [];
    globalThis.fetch = ((_: unknown, init?: RequestInit) => {
      signals.push(init!.signal!);
      return new Promise((_res, rej) => init!.signal!.addEventListener("abort", () => rej(new DOMException("gone", "AbortError"))));
    }) as typeof fetch;
    const one = new AbortController();
    const two = new AbortController();
    const url = "/api/analytics?days=7&account=r1624";
    const p1 = cachedApi(url, 60_000, one.signal).catch(() => "gone");
    const p2 = cachedApi(url, 60_000, two.signal).catch(() => "gone");
    expect(signals).toHaveLength(1);
    one.abort();
    expect(signals[0]!.aborted).toBe(false);
    two.abort();
    expect(signals[0]!.aborted).toBe(true);
    expect(await Promise.all([p1, p2])).toEqual(["gone", "gone"]);
    // Forgotten, so asking again asks the server again.
    const three = new AbortController();
    const p3 = cachedApi(url, 60_000, three.signal).catch(() => "gone");
    expect(signals).toHaveLength(2);
    three.abort();
    await p3;
  });
});

describe("the Analytics sentence", () => {
  const facts: HeadlineFacts = { views: 1000, previousViews: 0, followerGain: null, bestPlatform: null, bestDay: null, posts: 4, rangePhrase: "", accountName: null };
  test("the dates have their own line, so the sentence ends without them", () => {
    const h = headline({ ...facts, viewsTrend: { kind: "new" } });
    expect(h.before + h.value + h.after).toBe("Your content got 1000 views.");
    expect(h.compare).toBe("No earlier period to compare with.");
    expect(headline({ ...facts, viewsTrend: { kind: "change", pct: 12.4 } }).compare).toBe("12% more views than the period before.");
  });
  test("it follows the pick: a named profile, or the account a gain belongs to when a platform has several", () => {
    expect(headline({ ...facts, accountName: "@one" }).before).toBe("@one got ");
    const gain = { platform: "instagram", name: "Instagram", metric: "followers", gain: 435 };
    expect(headline({ ...facts, followerGain: gain }).before).toBe("Your Instagram profile gained ");
    expect(headline({ ...facts, followerGain: { ...gain, who: "@two" } }).before).toBe("@two gained ");
  });
  test("no numbers is said as such, never as a zero", () => {
    const h = headline({ ...facts, views: 0, posts: 0 });
    expect(h.value).toBeNull();
    expect(h.before + h.after).toBe("Nothing published through Outlly in this range.");
  });
});

describe("Home: putting a problem away", () => {
  const issue = (over: Partial<Issue>): Issue => ({ key: "a:x1", kind: "account", targetId: null, postId: null, accountId: "x1", platform: "x", handle: "me", title: "X account", state: "reconnect_required", status: "Reconnect needed", reason: "", failClass: null, info: false, retryAt: null, at: "2026-12-30T04:00:00.000Z", actions: [], ...over });
  const withMark = (i: Issue, signIn?: string): Issue => ({ ...i, mark: issueMark(i, signIn) });
  test("it stays away while nothing changes, and only for the person and workspace that put it away", () => {
    const now = [withMark(issue({}), "aaa")];
    const hush = putAway([], now, ["a:x1"], "me");
    expect(hush).toEqual([{ owner: "me", key: "a:x1", mark: "reconnect_required:aaa" }]);
    expect(visibleIssues(now, hush, "me")).toEqual([]);
    expect(visibleIssues([withMark(issue({ at: "2026-12-31T04:00:00.000Z" }), "aaa")], hush, "me")).toEqual([]);
    const other = visibleIssues(now, hush, "someone-else");
    expect(other).toHaveLength(1);
    // The mark is the server's business and never leaves it.
    expect("mark" in other[0]!).toBe(false);
  });
  test("a new sign-in that ends too brings it back, and so does a new failure of the same post", () => {
    const hush = putAway([], [withMark(issue({}), "aaa")], ["a:x1"], "me");
    expect(visibleIssues([withMark(issue({}), "bbb")], hush, "me")).toHaveLength(1);
    const failed = issue({ key: "t:9", kind: "destination", state: "failed" });
    const h2 = putAway([], [withMark(failed)], ["t:9"], "me");
    expect(visibleIssues([withMark(failed)], h2, "me")).toEqual([]);
    expect(visibleIssues([withMark({ ...failed, at: "2026-12-30T05:00:00.000Z" })], h2, "me")).toHaveLength(1);
  });
  test("undo brings it back; an item that is not on the list cannot be put away", () => {
    const now = [withMark(issue({}), "aaa")];
    const hush = putAway([], now, ["a:x1", "a:nope"], "me");
    // Fixed (not on the list any more): forgotten, so losing the same permission again shows. Another workspace's stays.
    const theirs = { owner: "you", key: "a:x1", mark: "missing_permissions" };
    expect(stillAway(hush, now, "me")).toBe(hush);
    expect(stillAway([...hush, theirs], [], "me")).toEqual([theirs]);
    expect(stillAway(undefined, [], "me")).toBeUndefined();
    expect(hush).toHaveLength(1);
    expect(putAway(hush, now, ["a:x1"], "me", true)).toEqual([]);
  });
  test("what is saved is read back strictly", () => {
    expect(hushOf({ owner: "me", key: "a:x1", mark: "reconnect_required:aaa" })).toEqual({ owner: "me", key: "a:x1", mark: "reconnect_required:aaa" });
    for (const bad of [null, {}, { owner: "me", key: "z:1", mark: "a" }, { owner: "me", key: "a:x1", mark: "<b>" }]) expect(hushOf(bad)).toBeNull();
    const many = Array.from({ length: HUSH_MAX + 20 }, (_, i) => ({ owner: "me", key: `t:${i}`, mark: "failed:1" }));
    expect(parseUiPrefs(JSON.stringify({ v: 1, hush: many })).hush?.length).toBeLessThanOrEqual(HUSH_MAX);
  });
});
