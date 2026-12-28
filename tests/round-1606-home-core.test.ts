/** R1606: the Analytics Home's pure cores (change words, platform table, known days, pick cookie, clipper, reco). */
import { describe, expect, test } from "bun:test";
import { axisTicks, deltaView, fromFirstKnown, platformRows, clipperSummary, STATE_WORDS } from "../lib/dashboard/home-core";
import { knownDays, knownMask, prevDates, unionKnown, type Pulse, type Series } from "../lib/dashboard/pulse-core";
import { HOME_PICK_COOKIE, accountsParam, narrowAccounts, parsePick, serializePick } from "../lib/dashboard/home-pick-core";
import { recoView } from "../lib/intelligence/pulse-core";
import { resampleKnown } from "../components/dashboard/ViewsChart";

const s = (views: number[], posts: number[] = views.map(() => 0), inter: number[] = views.map(() => 0)): Series => ({ views, posts, interactions: inter });
const ch = (pct: number) => ({ kind: "change", pct }) as const;

describe("deltaView: colour by meaning, words always", () => {
  test("views up is good, down is bad, with arrows and words", () => {
    expect(deltaView("views", ch(25), 125, 100)).toMatchObject({ dir: "up", tone: "good", text: "+25.0%" });
    const d = deltaView("views", ch(-40), 60, 100);
    expect(d).toMatchObject({ dir: "down", tone: "bad", text: "-40.0%" });
    expect(d.long).toContain("Down 40.0%");
  });
  test("a tiny move is shown but neutral", () => {
    expect(deltaView("inter", ch(0.4), 1004, 1000)).toMatchObject({ dir: "up", tone: "neutral" });
    expect(deltaView("views", ch(0), 10, 10)).toMatchObject({ dir: "flat", tone: "neutral", text: "No change" });
  });
  test("Posts sent is a count, never judged", () => {
    expect(deltaView("posts", ch(200), 3, 1)).toMatchObject({ dir: "up", tone: "neutral", text: "+2 posts" });
    expect(deltaView("posts", ch(-50), 1, 2)).toMatchObject({ dir: "down", tone: "neutral", text: "-1 post" });
    expect(deltaView("posts", ch(0), 2, 2).text).toBe("Same as before");
  });
  test("engagement moves in points", () => {
    expect(deltaView("eng", ch(1.25), 5, 3.75).text).toBe("+1.3 pts");
    expect(deltaView("eng", ch(0.04), 5, 4.96).tone).toBe("neutral");
  });
  test("an unfair comparison keeps its reason, and falling to nothing is not -100%", () => {
    expect(deltaView("views", { kind: "pending" }, 0, 50)).toMatchObject({ dir: null, tone: "neutral", text: "Not synced" });
    expect(deltaView("views", { kind: "history" }, 5, 0).text).toBe("No history");
    expect(deltaView("views", ch(-100), 0, 50).text).toBe("None yet");
  });
});

describe("platformRows: one compact table, sorted, states told apart", () => {
  const known = { from: "2026-12-01", to: "2026-12-28" };
  const base: Pick<Pulse, "platforms" | "cur" | "health" | "known"> = {
    platforms: ["instagram", "youtube", "tiktok", "facebook", "linkedin"],
    cur: {
      instagram: s([100, 50], [1, 0], [10, 5]),
      youtube: s([300, 600], [1, 1], [9, 9]),
      tiktok: s([0, 0]),
      facebook: s([0, 0]),
      linkedin: s([0, 0]),
    },
    known: { instagram: known, youtube: known, tiktok: known, facebook: { from: null, to: null }, linkedin: known },
    health: {
      instagram: { accounts: 2, expired: 1, error: null, lastSync: 1 },
      youtube: { accounts: 1, expired: 0, error: null, lastSync: 1 },
      tiktok: { accounts: 1, expired: 0, error: null, lastSync: 1 },
      facebook: { accounts: 1, expired: 0, error: null, lastSync: null },
      linkedin: { accounts: 1, expired: 1, error: null, lastSync: 1 },
    },
  };
  test("sorted by views, share sums sensibly, rate is null without views", () => {
    const r = platformRows(base);
    expect(r.map((x) => x.platform).slice(0, 2)).toEqual(["youtube", "instagram"]);
    expect(r[0]).toMatchObject({ views: 900, posts: 2, share: 86, shareText: "86%" });
    expect(r[1]).toMatchObject({ views: 150, share: 14, rate: 10 });
    expect(r.find((x) => x.platform === "tiktok")!.rate).toBeNull();
  });
  test("zero, unavailable and expired each say so in words", () => {
    const r = platformRows(base);
    const by = (p: string) => r.find((x) => x.platform === p)!;
    expect(by("tiktok")).toMatchObject({ state: "zero", note: STATE_WORDS.zero });
    expect(by("facebook")).toMatchObject({ state: "unavailable", note: STATE_WORDS.unavailable });
    expect(by("linkedin")).toMatchObject({ state: "expired", note: STATE_WORDS.expired });
    expect(by("instagram")).toMatchObject({ state: "ok", note: "1 account needs reconnecting" });
    // At equal views: zero before unavailable before expired.
    expect(r.slice(2).map((x) => x.state)).toEqual(["zero", "unavailable", "expired"]);
  });
  test("a platform refusing numbers, and a platform with numbers but no account left", () => {
    const r = platformRows({ ...base, health: { ...base.health!, tiktok: { accounts: 1, expired: 0, error: "FORBIDDEN", lastSync: 1 }, youtube: { accounts: 0, expired: 0, error: null, lastSync: null } } });
    expect(r.find((x) => x.platform === "tiktok")).toMatchObject({ state: "unavailable", note: "The platform isn't sharing numbers" });
    expect(r.find((x) => x.platform === "youtube")).toMatchObject({ state: "expired", note: "Not connected" });
  });
  test("one platform alone holds 100%; nobody with views shows a dash; a sliver is <1%", () => {
    expect(platformRows({ platforms: ["youtube"], cur: { youtube: s([5]) } })[0].shareText).toBe("100%");
    expect(platformRows({ platforms: ["youtube"], cur: { youtube: s([0]) } })[0]).toMatchObject({ share: null, shareText: "-" });
    const r = platformRows({ platforms: ["youtube", "instagram"], cur: { youtube: s([100000]), instagram: s([1]) } });
    expect(r.map((x) => x.shareText)).toEqual(["99%", "<1%"]);
  });
  test("an older server without health or known keeps every row ok or zero", () => {
    const r = platformRows({ platforms: ["youtube", "tiktok"], cur: { youtube: s([3]), tiktok: s([0]) } });
    expect(r.map((x) => x.state)).toEqual(["ok", "zero"]);
  });
});

describe("known days: missing data is never a 0", () => {
  test("span from first row or connection to newest sync or row", () => {
    const d = (k: string) => Date.parse(`${k}T10:00:00Z`);
    expect(knownDays([d("2026-12-10"), d("2026-12-05"), null], [d("2026-12-20"), null, d("2026-12-26")])).toEqual({ from: "2026-12-05", to: "2026-12-26" });
    expect(knownDays([null], [null])).toEqual({ from: null, to: null });
    expect(unionKnown([{ from: "2026-12-05", to: "2026-12-20" }, { from: "2026-12-01", to: "2026-12-10" }, { from: null, to: null }])).toEqual({ from: "2026-12-01", to: "2026-12-20" });
  });
  test("mask marks the days outside the span; no span means unknown; an old server means known", () => {
    const dates = ["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
    expect(knownMask(dates, { from: "2026-12-04", to: "2026-12-05" })).toEqual([false, true, true, false]);
    expect(knownMask(dates, { from: null, to: "2026-12-05" })).toEqual([false, false, false, false]);
    expect(knownMask(dates, undefined)).toEqual([true, true, true, true]);
    expect(prevDates(["2026-12-08", "2026-12-09"], 7)).toEqual(["2026-12-01", "2026-12-02"]);
  });
  test("the chart's resampled mask needs both neighbours known", () => {
    expect(resampleKnown(undefined, 3)).toEqual([true, true, true]);
    expect(resampleKnown([false, true, true], 5)).toEqual([false, false, true, true, true]);
    expect(resampleKnown([true], 2)).toEqual([true, true]);
  });
});

describe("remembered pick (cookie)", () => {
  test("round trip, per workspace, tamper refused", () => {
    const v = serializePick("own1", { range: 30, platform: "youtube", accounts: ["a1", "b2"] });
    expect(HOME_PICK_COOKIE).toBe("outly-home-pick");
    expect(parsePick(encodeURIComponent(v), "own1")).toEqual({ range: 30, platform: "youtube", accounts: ["a1", "b2"] });
    expect(parsePick(v, "own2")).toBeNull();
    expect(parsePick(v.replace(".30.", ".45."), "own1")).toBeNull();
    expect(parsePick("v1.own1.7.myspace.", "own1")).toBeNull();
    expect(parsePick("v1.own1.7.-.a1", "own1")).toBeNull(); // profiles without a platform
    expect(parsePick("v1.own1.7.youtube.a<b", "own1")).toBeNull();
    expect(parsePick("%E0%A4%A", "own1")).toBeNull();
    expect(parsePick(serializePick("own1", { range: 7, platform: null, accounts: [] }), "own1")).toEqual({ range: 7, platform: null, accounts: [] });
  });
  test("narrowing never widens scope and stays on one platform", () => {
    const allowed = [
      { id: "y1", platform: "youtube", status: "connected" },
      { id: "y2", platform: "youtube", status: "needs_reconnect" },
      { id: "i1", platform: "instagram", status: "connected" },
      { id: "gone", platform: "youtube", status: "disconnected" },
    ];
    expect(narrowAccounts(["y2", "y1", "y1"], allowed, null)).toEqual(["y1", "y2"]);
    expect(narrowAccounts(["y1", "nope", "gone"], allowed, null)).toEqual(["y1"]);
    expect(narrowAccounts(["y1", "i1"], allowed, null)).toBeNull();
    expect(narrowAccounts(["y1"], allowed, ["i1"])).toBeNull(); // a member scoped to i1 cannot ask for y1
    expect(narrowAccounts([], allowed, null)).toBeNull();
    expect(accountsParam(["b", "a"])).toBe("a,b");
  });
});

describe("clipper summary visibility", () => {
  const c = { queued: 0, running: 0, review: 0, readyToPost: 0, published: 0, failed: 0 };
  test("hidden with no job or nothing pending", () => {
    expect(clipperSummary(null)).toBeNull();
    expect(clipperSummary(c)).toBeNull();
    expect(clipperSummary({ ...c, published: 9 })).toBeNull();
  });
  test("shown when anything waits", () => {
    expect(clipperSummary({ ...c, review: 2, published: 4 })).toEqual({ review: 2, ready: 0, published: 4, working: 0, failed: 0 });
    expect(clipperSummary({ ...c, readyToPost: 1 })?.ready).toBe(1);
    expect(clipperSummary({ ...c, running: 1, queued: 1 })?.working).toBe(2);
    expect(clipperSummary({ ...c, failed: 1 })?.failed).toBe(1);
  });
});

describe("recommendation wording", () => {
  const r = { id: "r1", title: "Publish on a weekend on YouTube", why: "w", reason: "Your own pattern: 40% apart on views, 6 posts vs 9", platform: "youtube", confidence: "medium" };
  test("action, platform, confidence, numbers, sample, never a promise", () => {
    const v = recoView({ ...r, evidence: { metric: "views", value: 1400, baseline: 1000, unit: "count", lift: 40, n: 6, baselineN: 9, period: "last 90 days" } });
    expect(v.action).toBe("Publish on a weekend on YouTube");
    expect(v.platform).toBe("YouTube");
    expect(v.confidence).toBe("Medium confidence");
    expect(v.support).toContain("over 6 posts vs");
    expect(v.sample).toBe("15 posts of yours compared (6 vs 9)");
    expect(v.caveat).toContain("not a guarantee");
    expect(JSON.stringify(v)).not.toMatch(/will (get|grow|double)|guaranteed/i);
  });
  test("an older pulse without evidence falls back to its short reason; low confidence says early", () => {
    const v = recoView({ ...r, confidence: "low" });
    expect(v.support).toBe(r.reason);
    expect(v.sample).toBeNull();
    expect(v.caveat).toContain("early pattern");
  });
});

describe("axisTicks", () => {
  test("7 days: every day on a wide plot, every other day (ends kept) on a phone", () => {
    expect(axisTicks(7, 7, 600)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(axisTicks(7, 7, 216)).toEqual([0, 2, 4, 6]);
    expect(axisTicks(8, 7, 200)).toEqual([0, 2, 4, 7]);
  });
  test("long ranges: up to 6 dates, fewer when narrow, never overlapping", () => {
    expect(axisTicks(30, 30, 700)).toEqual([0, 6, 12, 17, 23, 29]);
    const narrow = axisTicks(30, 30, 216);
    expect(narrow).toEqual([0, 10, 19, 29]);
    expect(216 / (narrow.length - 1)).toBeGreaterThanOrEqual(58);
    expect(axisTicks(1, 7, 300)).toEqual([0]);
    expect(axisTicks(0, 7, 300)).toEqual([]);
  });
});

describe("fromFirstKnown: sparklines start where the chart starts", () => {
  test("Facebook at 90D, first sync on day 70: the sparkline starts on day 70, no flat zero before it", () => {
    const pulse = { dates: Array.from({ length: 90 }, (_, i) => new Date(Date.UTC(2026, 8, 30 + i)).toISOString().slice(0, 10)) };
    const first = pulse.dates[70];
    const mask = knownMask(pulse.dates, { from: first, to: pulse.dates[89] });
    const views = pulse.dates.map((_, i) => (i < 70 ? 0 : 10 + i));
    expect(mask.indexOf(true)).toBe(70);
    const s = fromFirstKnown(views, mask);
    expect(s.length).toBe(20);
    expect(s[0]).toBe(80);
    // the same day the chart's line starts on: the first known index of the same mask
    expect(resampleKnown(mask, 90).indexOf(true)).toBe(70);
  });
  test("all known or no mask: unchanged; nothing known: unchanged; last-day-only keeps two points", () => {
    expect(fromFirstKnown([1, 2, 3], [true, true, true])).toEqual([1, 2, 3]);
    expect(fromFirstKnown([1, 2, 3], undefined)).toEqual([1, 2, 3]);
    expect(fromFirstKnown([0, 0, 0], [false, false, false])).toEqual([0, 0, 0]);
    expect(fromFirstKnown([0, 0, 0, 5], [false, false, false, true])).toEqual([0, 5]);
  });
});
