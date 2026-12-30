/**
 * R1403: "Live from your accounts" is one uniform grid of one card component (LiveCard). Columns follow the section's
 * width (1 under 300px, 2, 3 from 700, 4 from 1080), every tile is one cell of one size, an odd last row stays short.
 * A card shows its lead number and exactly two secondary places; a missing number reads "Not available", never 0.
 * Also: the page's foot clears the tab bar by 24px and Pip's footprint, and Pip tucks aside while the page scrolls.
 * Replaces round-1390-live-bento (the bento, the phone pills and the lone card are gone); its data rules live on here.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cardName, cardNumbers, cardSlots, connectLine, emptyCells, gridColumns, isWait, LV_BREAKS, metricLabel, missingNote, needsReconnect, splitTiles } from "../components/analytics/live-cards";
import type { AccountCard, PlatformSlot } from "../lib/analytics/cards";
import type { Headline, PlatformDashboard } from "../lib/live/types";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const strip = src("components/analytics/LiveStrip.tsx");
const cardSrc = src("components/analytics/LiveCard.tsx");
const pillSrc = src("components/analytics/LivePill.tsx");
const rules = src("components/analytics/live-cards.ts");
const css = src("app/globals.css");
const block = css.slice(css.indexOf("/* R1403: \"Live from your accounts\""), css.indexOf("@media (forced-colors: active) { .lv-halo { display: none; } }"));
const widget = src("components/support/ChatWidget.tsx");
const layout = src("app/(studio)/layout.tsx");

const dash = (over: Partial<PlatformDashboard> = {}): PlatformDashboard => ({
  platform: "instagram", status: "ok", fetchedAt: "2026-01-01T00:00:00.000Z", rangeDays: 28,
  headline: [], series: [], posts: [], notes: [], suggestions: [], ...over,
});
const card = (id: string, platform: AccountCard["platform"], over: Partial<AccountCard> = {}): AccountCard => ({
  accountId: id, platform, username: id, displayName: null, avatar: null, status: "connected", practice: false, lastSyncAt: null, lastError: null, dash: dash({ platform }), ...over,
});
const slot = (platform: PlatformSlot["platform"]): PlatformSlot => ({ platform, status: "not_connected", message: null, connect: { oauth: true, token: false } });
const h = (key: string, value: number | null, label = key, hint?: string): Headline => ({ key, label, value, ...(hint ? { hint } : {}) });

describe("grid columns", () => {
  test("by the section's width: 1 under 300, 2 to 700, 3 to 1080, then 4", () => {
    expect([279, 299.9, 300, 318, 346, 699, 709, 1079, 1080, 1097, 1600].map(gridColumns)).toEqual([1, 1, 2, 2, 2, 2, 3, 3, 4, 4, 4]);
    expect(LV_BREAKS).toEqual([300, 700, 1080]);
  });
  test("the CSS container queries use the same breaks, 12px gaps both ways, rows of one height", () => {
    expect(block).toContain(".lv-wrap { container: lv / inline-size; }");
    for (const [w, n] of [[300, 2], [700, 3], [1080, 4]]) expect(block).toContain(`@container lv (min-width: ${w}px) { .lv-grid { grid-template-columns: repeat(${n}, minmax(0, 1fr)); } }`);
    expect(block).toContain("display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr); grid-auto-rows: 1fr;");
    expect(block).toContain(".lv-grid > li { min-width: 0; min-height: var(--lv-min); }");
  });
  test("an odd count leaves the last cells empty; cards never stretch to fill them", () => {
    expect(emptyCells(7, 2)).toBe(1);
    expect(emptyCells(7, 3)).toBe(2);
    expect(emptyCells(7, 4)).toBe(1);
    expect(emptyCells(6, 3)).toBe(0);
    expect(emptyCells(1, 2)).toBe(1);
    expect(emptyCells(0, 2)).toBe(0);
    expect(css).not.toMatch(/\.lv-grid > [^{]*\{[^}]*grid-column/);
    expect(css).not.toMatch(/\.lv-grid > [^{]*\{[^}]*grid-row/);
  });
  test("the bento, the phone pills and the lone card are gone", () => {
    for (const gone of ["bentoSpans", "pillOnPhone", "loneOnPhone", "BentoSpan", "trendFor"]) expect(rules).not.toContain(gone);
    for (const gone of ["lv-lead", "lv-card-form", "SlotPill", "data-span", "data-tall", "data-wide", "data-lone", "data-slot", "data-solo", "<Feature", "<Small", "<Spark"]) {
      expect(strip).not.toContain(gone);
      expect(cardSrc).not.toContain(gone);
      expect(css).not.toContain(`.${gone}`);
    }
  });
});

describe("tile order", () => {
  test("connected accounts first (one per account), then platforms to connect", () => {
    const r = splitTiles({ cards: [card("yt", "youtube"), card("ig2", "instagram"), card("ig1", "instagram")], slots: [slot("tiktok"), slot("x")], live: ["instagram", "youtube", "x", "tiktok"], connected: { instagram: true, youtube: true } });
    expect([...r.on, ...r.off].map((t) => t.key)).toEqual(["ig1", "ig2", "yt", "slot:x", "slot:tiktok"]);
    expect(strip).toContain("{on.map((t) => (");
    expect(strip).toContain("{off.map((t) => (");
    expect(strip.match(/<LiveCard /g)?.length).toBe(1);
    expect(strip.match(/<LivePill /g)?.length).toBe(1);
  });
  test("an account on a platform no longer offered comes after the offered ones", () => {
    const r = splitTiles({ cards: [card("fb", "facebook"), card("li", "linkedin"), card("yt", "youtube"), card("ig", "instagram")], slots: [], live: ["instagram", "youtube", "x"], connected: {} });
    expect(r.on.map((t) => t.key)).toEqual(["ig", "yt", "fb", "li"]);
  });
  test("loading holds a place per connected platform; focus keeps one card, one cell", () => {
    const wait = splitTiles({ cards: null, slots: [], live: ["instagram", "x"], connected: { instagram: true } });
    expect(wait.on.map((t) => t.key)).toEqual(["wait:instagram"]);
    expect(isWait(wait.on[0])).toBe(true);
    expect(isWait(wait.off[0])).toBe(false);
    const f = splitTiles({ cards: [card("a", "instagram"), card("b", "youtube")], slots: [slot("x")], live: ["instagram", "youtube", "x"], connected: {}, picked: [{ id: "b", platform: "youtube" }] });
    expect([...f.on, ...f.off].map((t) => t.key)).toEqual(["b"]);
  });
});

describe("card numbers", () => {
  test("the lead plus exactly two secondary places, in the platform's order", () => {
    const d = dash({ headline: [h("views", 600, "Views"), h("followers", 15, "Followers"), h("reach", 400), h("saves", null), h("engaged", 30)] });
    const s = cardSlots(d);
    expect(s.lead.key).toBe("followers");
    expect(s.extra.map((x) => x?.key)).toEqual(["views", "reach"]);
    expect(s.extra).toHaveLength(2);
  });
  test("fewer numbers: a listed metric without a value fills in (Not available), then the place stays blank", () => {
    const one = cardSlots(dash({ headline: [h("followers", 9), h("views", null, "Reel plays", "1 Reel in 28 days")] }));
    expect(one.extra[0]?.key).toBe("views");
    expect(one.extra[0]?.value).toBeNull();
    expect(missingNote(one.extra[0]!)).toBe("1 Reel in 28 days");
    expect(one.extra[1]).toBeNull();
    const bare = cardSlots(dash({ headline: [h("followers", 9)] }));
    expect(bare.extra).toEqual([null, null]);
  });
  test("never 0 for a missing number: the lead without a value reads Not available", () => {
    const none = cardSlots(dash());
    expect(none.lead).toEqual({ key: "followers", label: "Followers", value: null });
    expect(missingNote(none.lead)).toBe("Not available");
    for (const x of [none.lead, ...none.extra]) expect(x?.value ?? null).not.toBe(0);
    const s = cardSlots(dash({ headline: [h("followers", null), h("sent", 0, "Sent from Outlly"), h("views", null)] }));
    expect(s.lead).toEqual(h("sent", 0, "Sent from Outlly")); // a real 0 the platform gave stays
    expect(s.extra[0]?.key).toBe("followers");
    expect(s.extra[0]?.value).toBeNull();
  });
  test("cardNumbers keeps its rules: followers lead, only numbers the platform gave", () => {
    const d = dash({ headline: [h("views", 675), h("followers", 15), h("reach", 489), h("saves", null), h("engaged", 32)] });
    expect(cardNumbers(d, 4).map((x) => x.value)).toEqual([15, 675, 489, 32]);
    expect(cardNumbers(dash({ headline: [], totals: { followers: 120 } } as Partial<PlatformDashboard>), 1)[0].value).toBe(120);
  });
  test("views say their window", () => {
    expect(metricLabel(h("views", 1, "Views"), 28)).toBe("Views, 28 days");
    expect(metricLabel(h("views", 1, "Views", "Last 20 videos"), 28)).toBe("Views, last 20 videos");
    expect(metricLabel(h("reach", 1, "Accounts reached"), 28)).toBe("Accounts reached");
  });
  test("the card shows Not available in place of the number, and a blank place is aria-hidden", () => {
    expect(cardSrc).toContain("{missingNote(shown.lead)}");
    expect(cardSrc).toContain("{missingNote(h)}");
    expect(cardSrc).toContain('<span key={`blank${i}`} aria-hidden="true" />');
    expect(cardSrc).not.toContain("<Spark");
  });
});

describe("the card", () => {
  test("names: the link says platform, handle, open dashboard; refresh says which account", () => {
    expect(cardName("Instagram", "@sample")).toBe("Instagram, @sample, open dashboard");
    expect(cardSrc).toContain("aria-label={cardName(name, handle)}");
    expect(cardSrc).toContain("aria-label={`Refresh ${fmtHandle(card.username)} on ${name}`}");
    expect(cardSrc).toContain("ml-auto inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full");
  });
  test("Reconnect replaces the sync text when the platform stopped answering; refresh stays", () => {
    expect(needsReconnect(card("a", "instagram", { status: "needs_reconnect" }))).toBe(true);
    expect(needsReconnect(card("a", "instagram", { dash: dash({ status: "needs_reconnect" }) }))).toBe(true);
    expect(needsReconnect(card("a", "instagram"))).toBe(false);
    expect(cardSrc).toContain("{needsReconnect(card) ? (");
    expect(cardSrc).toContain('lv-reconnect inline-flex h-11');
    expect(cardSrc).toContain('{needsReconnect(card) ? "Sign in again to see its numbers." :');
  });
  test("not connected (amendment A): a slim pill in its own list under the grid, never a card", () => {
    expect(connectLine("TikTok", slot("tiktok"))).toBe("Not connected");
    expect(connectLine("X", { platform: "x", status: "not_configured", message: "Add X_CLIENT_ID", connect: null })).toBe("X can't be connected right now.");
    expect(pillSrc).toContain('lv-pill glass relative flex h-full items-center gap-3 overflow-hidden rounded-full py-1.5 pl-3 pr-1.5');
    expect(pillSrc).toContain('<PlatformOrb platform={t.platform} size={28}');
    expect(pillSrc).toContain('block truncate text-[15px] font-medium leading-5');
    expect(pillSrc).toContain('block truncate text-xs leading-4 text-muted-foreground');
    expect(pillSrc).toContain('const label = <>Connect<span className="sr-only"> {name}</span></>;');
    expect(pillSrc).toContain('<Button asChild size="sm" variant="lime" className="lv-connect relative shrink-0 px-4">');
    expect(pillSrc).toContain('h-9 w-[92px] shrink-0 animate-pulse rounded-full bg-secondary motion-reduce:animate-none touch:h-11');
    expect(pillSrc).toContain(") : can ? (");
    expect(cardSrc).not.toContain("Not connected");
    expect(cardSrc).not.toContain("connectHref");
    expect(strip).toContain('<ul aria-label="Not connected yet" className={cn("lv-pills", on.length || nudge ? "mt-3" : "mt-5")}>');
    expect(strip).toContain("{!!on.length && (");
    expect(strip).toContain("{nudge && <ConnectNudge");
  });
  test("pill list: 1 column under 560, 2 to 1080, then 3; gap 8; equal heights, 56px", () => {
    expect(block).toContain(".lv-pills { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr); grid-auto-rows: 1fr; }");
    expect(block).toContain("@container lv (min-width: 560px) { .lv-pills { grid-template-columns: repeat(2, minmax(0, 1fr)); } }");
    expect(block).toContain("@container lv (min-width: 1080px) { .lv-pills { grid-template-columns: repeat(3, minmax(0, 1fr)); } }");
    expect(block).toContain(".lv-pill { min-height: 56px;");
    expect(block).toContain(".lv-pill:has(.lv-connect:active) { transform: scale(.98);");
  });
  test("header 40px, padding 16 (12 on a card under 170px), radius 22; delta chip only from 180px", () => {
    expect(cardSrc).toContain("lv-head flex h-10 min-w-0 items-center");
    expect(cardSrc).toContain("rounded-[22px]");
    expect(block).toContain(".lv-in { padding: 16px; }");
    expect(block).toContain("@container lvc (max-width: 169.98px) {");
    expect(block).toContain(".lv-logo { width: 24px; height: 24px; }");
    expect(block).toContain("@container lvc (max-width: 179.98px) { .lv-delta { display: none; } }");
  });
  test("platform tint: a soft top-right glow, lighter in dark, TikTok's pink second stop, none in forced colours", () => {
    expect(cardSrc).toContain("var(${PLATFORM_META[p].colorVar})");
    expect(block).toContain(".lv-halo { --lv-a: .30;");
    expect(block).toContain(".dark .lv-halo { --lv-a: .20; }");
    expect(block).toContain(':is(.lv-card, .lv-pill)[data-p="tiktok"] > .lv-halo { --lv-c2: 349 100% 62%; }');
    expect(css).toContain("@media (forced-colors: active) { .lv-halo { display: none; } }");
  });
  test("section copy", () => {
    expect(strip).toContain("Live from your accounts");
    expect(strip).toContain("Followers and views straight from each platform. Open an account for its full dashboard.");
    expect(strip).toContain("Showing ${fmtHandle(one.username)} only.");
    expect(strip).toContain('<span className="live-dot" aria-hidden="true" />');
  });
});

describe("motion", () => {
  test("entrance: once, when the grid first comes into view, GSAP on demand, reduced motion untouched", () => {
    expect(strip).toContain('import { loadGsap, type GsapApi } from "@/lib/motion/gsap-lazy";');
    expect(strip).not.toMatch(/^import gsap/m);
    expect(strip).toContain("if (!grid || done.current || typeof IntersectionObserver === \"undefined\" || !matchMedia(MOTION_OK).matches) return;");
    expect(strip).toContain("io.disconnect();");
    expect(strip).toContain('{ opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.42, ease: "expo.out", stagger: Math.min(0.04, 0.18 / Math.max(1, items.length - 1))');
    expect(strip).toContain("mm?.revert();");
    expect(block).toContain("@media (prefers-reduced-motion: no-preference) { .lv-stage[data-lv-hold] > ul > li { opacity: 0; } }");
    expect(strip).toContain('grid.querySelectorAll<HTMLElement>(":scope > ul > li")');
    expect(strip).not.toContain("scrub");
  });
  test("the whole entrance stays within 600ms for any number of cards", () => {
    for (const n of [1, 2, 7, 12, 40]) expect(0.42 + Math.min(0.04, 0.18 / Math.max(1, n - 1)) * (n - 1)).toBeLessThanOrEqual(0.6 + 1e-9);
  });
  test("press 98%, hover lift 2px on pointer devices, none under reduced motion; refresh dips 180ms", () => {
    expect(block).toContain(".lv-card:has(.lv-link:active) { transform: scale(.98);");
    expect(block).toContain("transform: translateY(-2px);");
    expect(block).toContain(".lv-card:has(.lv-link:active), .lv-card:has(.lv-link:hover) { transform: none !important; }");
    expect(cardSrc).toContain('.to(el, { opacity: 0.85, duration: 0.09, ease: "sine.out" }).to(el, { opacity: 1, duration: 0.09, ease: "sine.in" })');
  });
});

describe("dock and Pip", () => {
  test("the page's foot clears the tab bar by 24px: 60 + 12 + 24 portrait, 54 + 8 + 24 landscape", () => {
    expect(layout).toContain("pb-[calc(var(--sa-b)+96px)]");
    expect(css).toContain(".mmain { padding-bottom: calc(var(--sa-b) + 86px); }");
    expect(css).toContain("--sa-float: calc(var(--sa-b) + 84px);");
  });
  test("with Pip showing, the foot also clears Pip (60px over --sa-float) plus 24px", () => {
    expect(css).toContain("html:has(.pc-dock[data-lift]:not(.hidden)) .mmain { padding-bottom: calc(var(--sa-float) + 84px); }");
  });
  test("Pip tucks while the page scrolls, back 700ms after, a touch brings it back and opens", () => {
    expect(widget).toContain('el.dataset.tuck = "";');
    expect(widget).toContain("timer = window.setTimeout(untuck, 700);");
    expect(widget).toContain('el.addEventListener("pointerdown", onDown, true);');
    expect(widget).toContain("if (tuckTap.current && Math.hypot(u.clientX - x, u.clientY - y) < 12) { setOpen(true); setNudge(false); }");
    expect(widget).toContain('window.addEventListener("pointercancel", cancel);');
    expect(css).toContain(".pc-dock[data-tuck]:not([data-open]):not([data-aside]):not(:focus-within) {\n    transform: translateX(calc(65% + var(--pc-r))); opacity: .6;\n    transition: transform .22s var(--ease-liquid), opacity .22s var(--ease-liquid);");
    expect(css).toContain(".pc-dock[data-tuck]:not([data-open]):not([data-aside]):not(:focus-within) { transform: none; transition: opacity .22s linear; }");
  });
});
