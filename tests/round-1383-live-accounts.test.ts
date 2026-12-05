/**
 * R1383: "Live from your accounts" moves under "By account" and shows compact cards: connected accounts first
 * (logo, handle, followers, recent views and reach, sync status, refresh, dashboard link), then smaller dashed
 * cards for platforms with nothing linked. Numbers a platform does not give say "Not available", never 0.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { canConnect, cardStats, connectHref, dashboardHref, hasNumber, missingNote, okDash, slotNote, splitTiles, windowNote } from "../components/analytics/live-cards";
import type { AccountCard, PlatformSlot } from "../lib/analytics/cards";
import type { Headline, PlatformDashboard } from "../lib/live/types";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const view = src("components/analytics/AnalyticsView.tsx");
const live = src("components/analytics/LiveStrip.tsx");
const cards = src("components/analytics/live-cards.ts");

const dash = (over: Partial<PlatformDashboard> = {}): PlatformDashboard => ({
  platform: "instagram",
  status: "ok",
  fetchedAt: "2026-12-01T00:00:00.000Z",
  rangeDays: 28,
  headline: [],
  series: [],
  posts: [],
  notes: [],
  suggestions: [],
  ...over,
});
const card = (id: string, over: Partial<AccountCard> = {}): AccountCard => ({
  accountId: id,
  platform: "instagram",
  username: id,
  displayName: null,
  avatar: null,
  status: "connected",
  practice: false,
  lastSyncAt: null,
  lastError: null,
  dash: dash(),
  ...over,
});
const slot = (platform: PlatformSlot["platform"], over: Partial<PlatformSlot> = {}): PlatformSlot => ({ platform, status: "not_connected", message: null, connect: null, ...over });

describe("page order", () => {
  test("main view: By account, then the live cards, then the chart, standouts and compare", () => {
    const main = view.slice(view.indexOf("<StatGrid"));
    const at = (s: string) => {
      const i = main.indexOf(s);
      expect(i).toBeGreaterThan(-1);
      return i;
    };
    const order = [at("<AccountDrill"), at("<LiveStrip connected={connected} focus={drill}"), at('aria-labelledby="trend"'), at('aria-labelledby="where"'), at("<Standouts"), at("<Compare")];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(main.match(/<LiveStrip/g)?.length).toBe(1);
  });

  test("the no-posts view still shows the live cards", () => {
    const empty = view.slice(view.indexOf("if (!data.hasData) {"), view.indexOf("const viewsTrend"));
    expect(empty).toContain("<LiveStrip connected={connected} />");
  });
});

describe("card numbers", () => {
  test("followers or subscribers lead; reach only when the platform has it", () => {
    const s = cardStats(dash({ headline: [{ key: "followers", label: "Followers", value: 1200 }, { key: "views", label: "Views", value: 5000, delta: 12 }, { key: "reach", label: "Accounts reached", value: 900 }] }));
    expect(s.followers.value).toBe(1200);
    expect(s.views.value).toBe(5000);
    expect(s.reach?.label).toBe("Accounts reached");
    const yt = cardStats(dash({ platform: "youtube", headline: [{ key: "subscribers", label: "Subscribers", value: 40 }, { key: "views", label: "Views", value: 10 }] }));
    expect(yt.followers.label).toBe("Subscribers");
    expect(yt.reach).toBeNull();
  });

  test("a missing number stays null, never a made-up 0", () => {
    const s = cardStats(dash({ headline: [] }));
    expect(s.followers.value).toBeNull();
    expect(s.views.value).toBeNull();
    expect(hasNumber(s.followers)).toBe(false);
    expect(hasNumber(s.views)).toBe(false);
    expect(hasNumber({ key: "views", label: "Views", value: 0 })).toBe(true);
  });

  test("a hidden follower count falls back to the profile totals the platform gave", () => {
    const s = cardStats(dash({ headline: [{ key: "subscribers", label: "Subscribers", value: null }], totals: { followers: 77, posts: null, views: null } }));
    expect(s.followers).toMatchObject({ label: "Subscribers", value: 77 });
    expect(cardStats(dash({ totals: { followers: null, posts: null, views: null } })).followers.value).toBeNull();
  });

  test("the views window says what the platform counted, and is never claimed over rows with no data", () => {
    const st = (views: Headline, reach: Headline | null = null) => ({ followers: { key: "followers", label: "Followers", value: 1 }, views, reach });
    expect(windowNote(st({ key: "views", label: "Views", value: 1 }), 28)).toBe("Last 28 days");
    expect(windowNote(st({ key: "views", label: "Views", value: 1, hint: "Last 20 videos" }), 28)).toBe("Last 20 videos");
    expect(windowNote(st({ key: "views", label: "Reel plays", value: 1, hint: "3 Reels in 28 days" }), 28)).toBe("3 Reels in 28 days");
    expect(windowNote(st({ key: "views", label: "Views", value: null, hint: "1,000 all-time" }), 28)).toBeNull();
    expect(windowNote(st({ key: "views", label: "Views", value: null }, { key: "reach", label: "Reach", value: 5 }), 28)).toBe("Last 28 days");
  });

  test("a row with no number shows the platform's own note, else Not available", () => {
    expect(missingNote({ key: "views", label: "Views", value: null, hint: "1,000 all-time" })).toBe("1,000 all-time");
    expect(missingNote({ key: "views", label: "Views", value: null })).toBe("Not available");
    expect(missingNote({ key: "views", label: "Views", value: null, hint: "  " })).toBe("Not available");
  });

  test("only an ok dashboard draws numbers", () => {
    expect(okDash({ key: "a", platform: "instagram", card: card("a") })).not.toBeNull();
    expect(okDash({ key: "a", platform: "instagram", card: card("a", { dash: dash({ status: "needs_reconnect" }) }) })).toBeNull();
    expect(okDash({ key: "a", platform: "instagram", card: card("a", { dash: null }) })).toBeNull();
  });
});

describe("tiles", () => {
  const liveP = ["instagram", "youtube", "x"] as const;
  test("connected accounts first, one per account, in the platform order; practice accounts left out", () => {
    const r = splitTiles({
      cards: [card("zed", { platform: "youtube" }), card("b"), card("a"), card("p", { practice: true })],
      slots: [slot("x"), slot("tiktok")],
      live: [...liveP],
      connected: { instagram: true, youtube: true },
    });
    expect(r.on.map((t) => t.key)).toEqual(["a", "b", "zed"]);
    expect(r.off.map((t) => t.platform)).toEqual(["x"]);
  });

  test("while loading, the server's connected list holds the places", () => {
    const r = splitTiles({ cards: null, slots: [], live: [...liveP], connected: { youtube: true } });
    expect(r.on.map((t) => t.platform)).toEqual(["youtube"]);
    expect(r.on[0].card).toBeUndefined();
    expect(r.off.map((t) => t.platform)).toEqual(["instagram", "x"]);
  });

  test("an account picked in By account shows only its card; an unknown pick shows them all", () => {
    const base = { cards: [card("a"), card("b")], slots: [slot("x")], live: [...liveP], connected: { instagram: true } };
    const one = splitTiles({ ...base, focus: "b" });
    expect(one.on.map((t) => t.key)).toEqual(["b"]);
    expect(one.off).toEqual([]);
    expect(splitTiles({ ...base, focus: "nope" }).on.length).toBe(2);
  });

  test("loading with an account picked shows one skeleton, so the section never shrinks after", () => {
    const r = splitTiles({ cards: null, slots: [], live: [...liveP], connected: { instagram: true, youtube: true }, focus: "acc1", focusPlatform: "youtube" });
    expect(r.on).toEqual([{ key: "wait:acc1", platform: "youtube" }]);
    expect(r.off).toEqual([]);
    expect(view).toContain("focusPlatform={drilled?.platform ?? null}");
  });

  test("a platform the server cannot connect gets no Connect action", () => {
    expect(canConnect(slot("x", { status: "not_configured" }))).toBe(false);
    expect(canConnect(slot("x"))).toBe(true);
    expect(canConnect(undefined)).toBe(true);
    expect(live).toContain("!canConnect(t.slot) ? null :");
  });

  test("links go to the existing dashboard and connect flows", () => {
    expect(dashboardHref({ key: "a b", platform: "instagram", card: card("a b") })).toBe("/analytics/instagram?account=a%20b");
    expect(dashboardHref({ key: "slot:x", platform: "x" })).toBe("/analytics/x");
    expect(connectHref("youtube", slot("youtube", { connect: { oauth: true, token: false } }))).toBe("/api/accounts/youtube/connect?returnTo=/analytics");
    expect(connectHref("x", slot("x"))).toBe("/accounts");
    expect(connectHref("x", undefined)).toBe("/accounts");
    expect(slotNote(slot("x"))).toBe("Not connected yet");
    expect(slotNote(slot("x", { status: "not_configured", message: "needs X_CLIENT_ID" }))).not.toContain("CLIENT_ID");
  });
});

describe("card layout and behaviour", () => {
  test("compact grids: 1 column on phones, 2 from 460px, 3 on desktop; disconnected cards smaller", () => {
    expect(live).toContain('className="grid grid-cols-1 gap-3 min-[460px]:grid-cols-2 lg:grid-cols-3"');
    expect(live).toContain('"grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4"');
    expect(live).toContain("border border-dashed border-border");
    expect(live).not.toContain("blur-2xl");
    expect(live).not.toContain("min-h-[280px]");
    expect(live).not.toContain("overflow-x-auto");
  });

  test("keeps the existing data, refresh, sync and reconnect wiring", () => {
    expect(live).toContain('api<AccountsAnswer>("/api/analytics/accounts")');
    expect(live).toContain("/api/analytics/accounts?account=${encodeURIComponent(id)}&fresh=1");
    expect(live).toContain("freshness(card.lastSyncAt)");
    expect(live).toContain("aria-label={`Refresh ${fmtHandle(card.username)} on ${name}`}");
    expect(live).toContain("/api/accounts/${platform}/connect?returnTo=/analytics");
    expect(live).toContain("<PlatformOrb platform={p}");
    expect(live).toContain("Not available");
    expect(live).toContain("animate-spin motion-reduce:animate-none");
  });

  test("controls are big enough to tap and show a focus ring", () => {
    expect(live).toContain("min-w-[44px] touch:h-11");
    const action = live.slice(live.indexOf("const action ="));
    expect(action.slice(0, 200)).toContain("touch:h-11");
    expect(live).toContain("focus-visible:outline-ring");
  });

  test("the sync status gets its own line when Reconnect shows, so it is never squeezed out", () => {
    expect(live).toContain('<div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5">');
    expect(live).toContain('needsReconnect && "basis-full"');
  });

  test("animated counts are remembered per account", () => {
    expect(live).toContain("id={`strip:${at}:${h.key}`}");
  });

  test("no dashes or emoji in the copy", () => {
    for (const f of [live, cards]) {
      expect(f).not.toContain("\u2014");
      expect(f).not.toContain("\u2013");
      expect(f).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    }
  });
});
