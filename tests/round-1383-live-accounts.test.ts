/**
 * R1383: "Live from your accounts" moves under "By account" and shows compact cards: connected accounts first
 * (logo, handle, followers, recent views and reach, sync status, refresh, dashboard link), then smaller dashed
 * cards for platforms with nothing linked. Numbers a platform does not give say "Not available", never 0.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { canConnect, cardStats, connectHref, connectLine, dashboardHref, hasNumber, missingNote, okDash, splitTiles } from "../components/analytics/live-cards";
import type { AccountCard, PlatformSlot } from "../lib/analytics/cards";
import type { Headline, PlatformDashboard } from "../lib/live/types";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const view = src("components/analytics/AnalyticsView.tsx");
// R1403: the cards moved into LiveCard.tsx; the strip and its card are read as one.
const live = src("components/analytics/LiveStrip.tsx") + src("components/analytics/LiveCard.tsx");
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
  test("main view (R1514 groups): the profiles, overview, performance, standouts, the live cards, then compare", () => {
    expect(view).toContain('titleId="trend"');
    expect(view).toContain('titleId="where"');
    const main = view.slice(view.lastIndexOf("{header}"));
    const at = (s: string) => {
      const i = main.indexOf(s);
      expect(i).toBeGreaterThan(-1);
      return i;
    };
    const order = [at("{header}"), at('<FoldGroup id="ov"'), at('<FoldGroup id="perf"'), at("<Standouts"), at("<LiveStrip connected={connected} picked={pickedFaces}"), at("<Compare")];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(main.match(/<LiveStrip/g)?.length).toBe(1);
  });

  test("the no-posts view still shows the live cards", () => {
    const empty = view.slice(view.indexOf("// Nothing from these profiles in this range."), view.lastIndexOf("{header}"));
    expect(empty).toContain("<LiveStrip connected={connected} picked={pickedFaces} />");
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

  test("the picked profiles show only their own cards; a picked one with no card shows none, never everyone's (R1624)", () => {
    const base = { cards: [card("a"), card("b")], slots: [slot("x")], live: [...liveP], connected: { instagram: true } };
    const one = splitTiles({ ...base, picked: [{ id: "b", platform: "instagram" }] });
    expect(one.on.map((t) => t.key)).toEqual(["b"]);
    expect(one.off).toEqual([]);
    expect(splitTiles({ ...base, picked: [{ id: "a", platform: "instagram" }, { id: "b", platform: "instagram" }] }).on.map((t) => t.key)).toEqual(["a", "b"]);
    expect(splitTiles({ ...base, picked: [{ id: "nope", platform: "instagram" }] }).on).toEqual([]);
  });

  test("loading with profiles picked shows a skeleton each, so the section never shrinks after", () => {
    const r = splitTiles({ cards: null, slots: [], live: [...liveP], connected: { instagram: true, youtube: true }, picked: [{ id: "acc1", platform: "youtube" }] });
    expect(r.on).toEqual([{ key: "wait:acc1", platform: "youtube" }]);
    expect(r.off).toEqual([]);
  });

  test("a platform the server cannot connect gets no Connect action", () => {
    expect(canConnect(slot("x", { status: "not_configured" }))).toBe(false);
    expect(canConnect(slot("x"))).toBe(true);
    expect(canConnect(undefined)).toBe(true);
    expect(src("components/analytics/LivePill.tsx")).toContain("can = canConnect(t.slot)");
    expect(src("components/analytics/LivePill.tsx")).toContain(") : can ? (");
  });

  test("links go to the existing dashboard and connect flows", () => {
    expect(dashboardHref({ key: "a b", platform: "instagram", card: card("a b") })).toBe("/analytics/instagram?account=a%20b");
    expect(dashboardHref({ key: "slot:x", platform: "x" })).toBe("/analytics/x");
    expect(connectHref("youtube", slot("youtube", { connect: { oauth: true, token: false } }))).toBe("/api/accounts/youtube/connect?returnTo=/analytics");
    expect(connectHref("x", slot("x"))).toBe("/accounts");
    expect(connectHref("x", undefined)).toBe("/accounts");
    // R1403: the contract's short line; it still never shows the server's setup notes.
    expect(connectLine("X", slot("x"))).toBe("Not connected");
    expect(connectLine("X", slot("x", { status: "not_configured", message: "needs X_CLIENT_ID" }))).not.toContain("CLIENT_ID");
  });
});

describe("card layout and behaviour", () => {
  test("R1403: one uniform grid (tests/round-1403-live-cards.test.ts); nothing scrolls sideways", () => {
    // R1514: tighter under the Platform insights group heading, the same grid.
    expect(live).toContain('aria-label="Your accounts" className={cn("lv-grid", inGroup ? "mt-3" : "mt-5")}');
    expect(live).not.toContain("lg:grid-cols-3");
    expect(live).not.toContain("blur-2xl");
    expect(live).not.toContain("overflow-x-auto");
  });

  test("keeps the existing data, refresh, sync and reconnect wiring", () => {
    expect(live).toContain('api<AccountsAnswer>("/api/analytics/accounts")');
    expect(live).toContain("/api/analytics/accounts?account=${encodeURIComponent(id)}&fresh=1");
    expect(live).toContain("freshness(card.lastSyncAt)");
    expect(live).toContain("aria-label={`Refresh ${fmtHandle(card.username)} on ${name}`}");
    expect(live).toContain("/api/accounts/${t.platform}/connect?returnTo=/analytics");
    expect(live).toContain("<PlatformOrb platform={t.platform}");
    expect(live).toContain("missingNote(");
    expect(live).toContain("animate-spin motion-reduce:animate-none");
  });

  test("controls are big enough to tap and show a focus ring", () => {
    // R1403: a 44px round refresh, a 44px full-width Connect, a 44px hit area round the 32px Reconnect pill.
    expect(live).toContain("inline-flex h-11 w-11 shrink-0");
    expect(src("components/ui/button.tsx")).toContain('md: "h-11 px-5 text-sm"');
    expect(src("components/analytics/LivePill.tsx")).toContain('<Button asChild size="sm" variant="lime" className="lv-connect relative shrink-0 px-4">');
    expect(live).toContain('lv-reconnect inline-flex h-11');
    expect(live).toContain("focus-visible:outline-ring");
  });

  test("R1403: Reconnect takes the sync text's place in the footer row, so the row never wraps", () => {
    expect(live).toContain('<div className="lv-foot relative z-[1] mt-auto flex items-center gap-2 border-t border-border/60 pt-2">');
    expect(live).toContain("{needsReconnect(card) ? (");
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
