/**
 * R1624: the Connected Profiles Bar on Calendar, Content, the vault, Content Intelligence and Profile Review. A pick is a
 * list of account ids over any platforms; the address, the database filter and the posts already on screen give the same
 * answer; two accounts on one platform are never mixed up.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { contentUrl } from "../components/content/content-view";
import { askUrl, NO_FILTERS, parseFilters, pickOnly } from "../lib/calendar/filters";
import { barPick, keepsPost, onlyPickChanged, savedPick, withBarPick } from "../lib/calendar/page-pick";
import type { Recommendation } from "../lib/intelligence/core";
import { withOwnNumbers } from "../lib/intelligence/reco-core";
import { parseScope, sameScope, scopeParams } from "../lib/intelligence/scope-core";
import { mergeAi, placeName, platformFacts, rulesReview, withToday, type ProfileReview, type ReviewFacts } from "../lib/live/review-core";
import type { LivePost } from "../lib/live/types";
import { defaultAccounts, pickPostWhere, postInPick, untiedPlatforms } from "../lib/posts/pick-where";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const acc = (id: string, platform: string, status = "connected") => ({ id, platform, status });
// Oldest first, as the server lists them.
const ACCTS = [acc("ig1", "instagram", "needs_reconnect"), acc("yt1", "youtube"), acc("ig2", "instagram"), acc("ig3", "instagram")];

describe("which posts belong to the picked profiles", () => {
  test("a post not tied to a profile yet belongs to its platform's default: the first connected one, else the first", () => {
    expect([...defaultAccounts(ACCTS)].sort()).toEqual([["instagram", "ig2"], ["youtube", "yt1"]]);
    expect(defaultAccounts([acc("x1", "x", "needs_reconnect")]).get("x")).toBe("x1");
    expect(untiedPlatforms(["ig2", "yt1"], ACCTS).sort()).toEqual(["instagram", "youtube"]);
    expect(untiedPlatforms(["ig3"], ACCTS)).toEqual([]);
  });

  test("the database filter: the picked ids, the untied platforms, and nothing at all for no ids", () => {
    expect(pickPostWhere(["ig3"], null)).toEqual({ targets: { some: { socialAccountId: { in: ["ig3"] } } } });
    expect(pickPostWhere(["ig2"], null, ["instagram"])).toEqual({ targets: { some: { OR: [{ socialAccountId: { in: ["ig2"] } }, { socialAccountId: null, platform: { in: ["instagram"] } }] } } });
    expect(pickPostWhere([], null)).toEqual({ id: { in: [] } });
    // A member never sees a post that also goes to an account outside their own.
    expect(pickPostWhere(["ig2"], ["ig2", "yt1"])).toEqual({ targets: { some: { socialAccountId: { in: ["ig2"] } }, none: { socialAccountId: { notIn: ["ig2", "yt1"] } } } });
  });

  test("a post in hand gets the same answer", () => {
    const on = (accountId: string | null, platform = "instagram") => [{ platform, accountId }];
    expect(postInPick(on("ig1"), [], ACCTS)).toBe(true);
    expect(postInPick(on("ig1"), ["ig2"], ACCTS)).toBe(false);
    expect(postInPick(on("yt1", "youtube"), ["ig2", "yt1"], ACCTS)).toBe(true);
    expect(postInPick(on(null), ["ig2"], ACCTS)).toBe(true);
    expect(postInPick(on(null), ["ig3"], ACCTS)).toBe(false);
  });
});

describe("Calendar", () => {
  test("the bar's pick rides on the account filter, over any platforms, in the bar's order", () => {
    const f = withBarPick({ ...NO_FILTERS, platform: "youtube", q: "reel" }, ["yt1", "ig3"]);
    expect(f).toMatchObject({ platform: null, account: "yt1,ig3", q: "reel" });
    expect(barPick(f, ACCTS)).toEqual(["ig3", "yt1"]);
    expect(barPick({ platform: null, account: "gone" }, ACCTS)).toEqual([]);
  });

  test("an old link with only a platform is every profile of it; a pick saved before R1624 reads the same way", () => {
    expect(barPick({ platform: "instagram", account: null }, ACCTS)).toEqual(["ig1", "ig2", "ig3"]);
    expect(barPick({ platform: "instagram", account: "ig2,yt1" }, ACCTS)).toEqual(["ig2"]);
    expect(savedPick({ platform: "instagram", accounts: ["ig3"] }, ACCTS)).toEqual(["ig3"]);
    expect(savedPick({ platform: "instagram", accounts: [] }, ACCTS)).toEqual(["ig1", "ig2", "ig3"]);
    expect(savedPick({ platform: null, accounts: ["ig1", "yt1", "gone"] }, ACCTS)).toEqual(["ig1", "yt1"]);
  });

  test("no pick is said as all, so the profile picked on Home does not narrow the page", () => {
    expect(askUrl("/api/calendar?list=range", NO_FILTERS)).toBe("/api/calendar?list=range&account=all");
    expect(askUrl("/api/calendar", { ...NO_FILTERS, account: "ig1" })).toBe("/api/calendar?account=ig1");
    expect(parseFilters(new URLSearchParams("account=all"))).toEqual({ ...NO_FILTERS, every: true });
    expect(parseFilters(new URLSearchParams())).toEqual(NO_FILTERS);
  });

  test("the counts follow the profiles, never the search or the other filters", () => {
    expect(pickOnly({ q: "reel", platform: null, account: "ig1", batch: "batch-0001", status: "draft" })).toEqual({ ...NO_FILTERS, account: "ig1" });
  });

  test("a change of profiles alone narrows the posts on screen at once", () => {
    const one = { ...NO_FILTERS, account: "ig2" };
    expect(onlyPickChanged(NO_FILTERS, one)).toBe(true);
    expect(onlyPickChanged(one, one)).toBe(false);
    expect(onlyPickChanged(NO_FILTERS, { ...one, status: "draft" })).toBe(false);
    const keep = keepsPost(one, ACCTS);
    expect(keep({ targets: [{ platform: "instagram", accountId: "ig2" }] })).toBe(true);
    expect(keep({ targets: [{ platform: "instagram", accountId: "ig3" }] })).toBe(false);
    expect(keepsPost({ platform: "youtube", account: null }, ACCTS)({ targets: [{ platform: "instagram", accountId: "ig2" }] })).toBe(false);
  });
});

describe("Content", () => {
  test("the status tab and the profiles share the address", () => {
    expect(contentUrl("all", null)).toBe("/content");
    expect(contentUrl("draft", null)).toBe("/content?filter=draft");
    expect(contentUrl("all", "ig1,yt1")).toBe("/content?account=ig1,yt1");
    expect(contentUrl("draft", "ig1")).toBe("/content?filter=draft&account=ig1");
  });
});

describe("Content Intelligence", () => {
  test("several accounts and All in the address", () => {
    expect(parseScope({ account: "ig1,yt1" })).toEqual({ kind: "accounts", ids: ["ig1", "yt1"] });
    expect(parseScope({ account: "ig1,ig1" })).toEqual({ kind: "account", id: "ig1" });
    // Nothing readable in the list is an account nobody has, never every account.
    expect(parseScope({ account: "<,>" })).toEqual({ kind: "account", id: "" });
    expect(parseScope({ account: "all" })).toEqual({ kind: "all", every: true });
    for (const s of [{ kind: "accounts" as const, ids: ["ig1", "yt1"] }, { kind: "all" as const, every: true as const }]) expect(sameScope(parseScope(scopeParams(s)), s)).toBe(true);
  });

  test("a stored card keeps its row and says this read's own numbers", () => {
    const draft: Recommendation = {
      id: "rule-1",
      title: "Make another Instagram video",
      format: "video",
      platform: "instagram",
      concept: "A short recipe",
      why: "Videos are ahead.",
      evidence: { metric: "views", value: 900, baseline: 600, unit: "count", lift: 50, n: 6, baselineN: 5, period: "Last 28 days" },
      postsAnalyzed: 11,
      period: "Last 28 days",
      confidence: "medium",
      nextAction: { kind: "create", label: "Create", prefill: { platform: "instagram", format: "video", topic: null, basedOn: [] } },
    };
    const row = { id: "row-1", status: "accepted", feedback: "helpful", title: "Old title", postsAnalyzed: 40 };
    expect(withOwnNumbers(row, draft, { from: "2026-12-01", to: "2026-12-29" })).toMatchObject({ id: "row-1", status: "accepted", feedback: "helpful", title: "Make another Instagram video", postsAnalyzed: 11, periodFrom: "2026-12-01", periodTo: "2026-12-29" });
  });
});

describe("Profile Review with two accounts on one platform", () => {
  const now = new Date("2026-12-29T12:00:00Z");
  const post = (i: number, views: number): LivePost => ({ id: `p${i}`, title: `Post ${i}`, thumb: null, url: null, publishedAt: new Date(now.getTime() - i * 3 * 864e5).toISOString(), format: "reel", views, likes: 10, comments: 2, shares: 1, captionLength: 100, hashtags: 3 });
  const facts = (platform: "instagram" | "youtube", accountId: string, handle: string, views: number) =>
    platformFacts({ platform, accountId, handle, headline: [{ key: platform === "youtube" ? "subscribers" : "followers", label: "Followers", value: 1000, delta: 2 }, { key: "views", label: "Views", value: views, delta: 5 }], posts: [post(1, views), post(2, views)], hours: [], rangeDays: 28, now });
  const one = facts("instagram", "ig1", "one", 5000);
  const two = facts("instagram", "ig2", "two", 900);
  const yt = facts("youtube", "yt1", "chan", 3000);
  const stored = { views: 0, prevViews: 0, engagement: 0, prevEngagement: 0, likes: 0, comments: 0, shares: 0, bestDay: null, top: null, hasData: false } as ReviewFacts["stored"];
  const base = rulesReview({ name: "Studio", goalPerWeek: 3, publishedLast30: 4, publishedPrev30: 2, platforms: [one, two, yt], stored }, now);

  test("each account has its own line; a platform is named once", () => {
    expect(base.perPlatform.map((p) => p.accountId)).toEqual(["ig1", "ig2", "yt1"]);
    expect(base.platforms).toEqual(["instagram", "youtube"]);
    expect(base.stats.find((s) => s.key === "followers")?.hint).toBe("Across Instagram, YouTube");
    expect(placeName(base.perPlatform[0]!, base.perPlatform)).toBe("@one");
    expect(placeName(base.perPlatform[0]!, base.perPlatform, true)).toBe("Instagram @one");
    expect(placeName(base.perPlatform[2]!, base.perPlatform)).toBe("YouTube");
  });

  test("a line the model wrote for a platform is used only where the platform has one account", () => {
    const ai = mergeAi(base, { perPlatform: [{ platform: "instagram", verdict: "About Instagram" }, { platform: "youtube", verdict: "About YouTube" }] }, now);
    expect(ai.perPlatform.map((p) => p.verdict)).toEqual([base.perPlatform[0]!.verdict, base.perPlatform[1]!.verdict, "About YouTube"]);
  });

  test("a saved review: its words, today's numbers and accounts", () => {
    const saved: ProfileReview = { ...base, headline: "Saved words", score: 1, perPlatform: [{ platform: "instagram", accountId: "ig2", verdict: "Saved line two", score: 1 }, { platform: "youtube", verdict: "Saved before ids", score: 1 }, { platform: "instagram", verdict: "Which one?", score: 1 }] };
    const r = withToday(saved, base);
    expect(r.headline).toBe("Saved words");
    expect(r.score).toBe(base.score);
    expect(r.perPlatform.map((p) => p.verdict)).toEqual([base.perPlatform[0]!.verdict, "Saved line two", "Saved before ids"]);
  });
});

describe("one picker on every page", () => {
  const FILES = ["components/calendar/CalendarView.tsx", "components/content/ContentLibrary.tsx", "components/content/vault/AccountSwitcher.tsx", "components/intelligence/ScopePicker.tsx", "components/analytics/ProfileReview.tsx"];
  test("each renders the shared bar with its own name, and lists the sign-ins that ended", () => {
    const labels = FILES.map((f) => {
      const s = src(f);
      expect([f, s.includes('import { ProfilesBar } from "@/components/accounts/ProfilesBar"')]).toEqual([f, true]);
      expect([f, s.includes("reconnectItems(")]).toEqual([f, true]);
      expect([f, /<ProfilesBar[^\n]*problems=\{/.test(s)]).toEqual([f, true]);
      expect(s).not.toContain("components/shared/ScopePicker");
      return /<ProfilesBar[^\n]*label="([^"]+)"/.exec(s)?.[1];
    });
    expect(new Set(labels).size).toBe(FILES.length);
  });
  test("the Calendar page no longer has Home's quick bar, and the Content toolbar no platform menu", () => {
    expect(src("components/calendar/CalendarView.tsx")).not.toContain("<QuickBar");
    expect(src("components/content/ContentToolbar.tsx")).not.toContain("All platforms");
  });
  test("a slow older answer never lands under a newer pick", () => {
    for (const f of ["components/content/ContentLibrary.tsx", "components/intelligence/IntelligenceView.tsx", "components/analytics/ProfileReview.tsx"]) expect([f, src(f).includes("useState(latest)")]).toEqual([f, true]);
  });
  test("the review and the live counter read only accounts this person may see", () => {
    for (const f of ["app/api/analytics/review/route.ts", "app/api/analytics/live/route.ts"]) expect(src(f)).toContain("user.scope)");
  });
});
