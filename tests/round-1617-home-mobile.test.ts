/**
 * R1617: Analytics Home refined for a phone. The numbers first (a compact header, a 42px Classic / Analytics switch in
 * lime, KPI cards with the sparkline beside the change, a 180px chart plot), then the recommendation as a comparison
 * card right under the chart, the top three posts, platforms with activity first, the baselines closed, a one-row
 * Clipper task card, and Pip as a header button in place of the floating launcher. R1621 made the top of it one compact
 * set of rows (tests/round-1621-compact-home.test.ts); the pins below follow it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { baselineRows, recoCompare, type IntelligencePulse, type PulseRecommendation } from "../lib/intelligence/pulse-core";
import { TRAIT_SIDES } from "../lib/intelligence/personal-reco-core";
import { CHART_BOX } from "../lib/dashboard/chart-box";
import { clipperSummary, type PlatformRow } from "../lib/dashboard/home-core";
import { EMPTY_INTEL, IntelBaselines, IntelPanel } from "../components/dashboard/IntelPanel";
import { TOP_SHOWN, TopPosts } from "../components/dashboard/TopPosts";
import { PlatformTable, isActiveRow } from "../components/dashboard/PlatformTable";
import { DayPlan } from "../components/dashboard/DayPlan";
import { PipEntry } from "../components/support/PipEntry";
import { PulseScope } from "../components/dashboard/pulse-scope";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const home = src("components/dashboard/PulseHome.tsx");
const skel = src("components/dashboard/PulseSkeleton.tsx");
const css = src("app/globals.css");
const r1617 = css.slice(css.indexOf("/* R1617 */"), css.indexOf("/* end R1617 */"));
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe("the day's post line and the sending pill", () => {
  test("the publishing indicator shows only while a post sends: 3 s of Sent after, never for one already done", () => {
    const pill = src("components/shell/SendingPill.tsx");
    expect(pill).toContain("const SHOW_DONE_MS = 3000;");
    expect(pill).toContain("doneAt.current[p.id] = was === undefined ? now - SHOW_DONE_MS : now;");
  });
  test("DayPlan: one row closed, itself the 44px button that opens the day, also for a single post (R1621)", () => {
    const item = (t: string, time: string) => ({ platform: "youtube", handle: "@me", time, title: t });
    const many = { when: "today at 6:00 PM", title: "A", day: "today", dayKey: "2026-12-29", total: 3, items: [item("A", "6:00 PM"), item("B", "7:00 PM"), item("C", "8:00 PM")] };
    const h = html(createElement(DayPlan, { next: many }));
    expect(h).toContain("data-day-plan");
    expect(h).toContain('aria-expanded="false"');
    expect(h).toContain("3 posts today");
    expect(h).toContain("touch:min-h-11");
    expect(h).not.toContain("data-day-list");
    const one = html(createElement(DayPlan, { next: { ...many, total: 1, items: [item("A", "6:00 PM")] } }));
    expect(one).toContain("data-day-toggle");
    expect(one).toContain("1 post today");
  });
});

describe("header and controls", () => {
  test("phone header: less padding, a 22px greeting, New post only from sm (the tab bar has Create)", () => {
    expect(home).toContain('className="page-frame pb-3 pt-0 sm:pt-3 lg:pb-16 lg:pt-6"');
    expect(home).toContain("pwa:hidden hidden h-11");
    expect(home).toContain("sm:inline-flex");
    expect(r1617).toContain(".studio-root .st-title.pulse-hello { font-size: 22px;");
  });
  test("Classic / Analytics: a 42px trough, 36px panes with a 44px touch", () => {
    const sw = src("components/home/DashboardSwitch.tsx");
    expect(sw).toContain("seg-hit relative grid h-9 w-11");
    expect(sw).toContain('s === picked ? "dash-on"');
    // The glass segment rule (.gseg > [aria-checked="true"]) out-ranked a bare .dash-on, so the pick names that path.
    // No bare box-shadow: none, which would also wipe the keyboard focus ring (Tailwind's ring is a box-shadow).
    // R1621: a quiet raised pane, no longer lime.
    const on = css.match(/\.gseg > \.dash-on\[aria-checked="true"\]:not\(:has\(\.gseg-pane\)\) \{[^}]*\}/g) ?? [];
    expect(on.length).toBe(2);
    for (const r of on) {
      expect(r).not.toContain("--lime");
      expect(r).not.toContain("box-shadow: none");
    }
    expect(sw).not.toContain("sm:h-10");
    expect(src("components/dashboard/PulseSkeleton.tsx")).not.toContain("sm:h-[46px]");
    expect(r1617).toContain('.seg-hit::before { content: ""; position: absolute; inset: -4px 0; }');
    expect(home).toContain('className={cn("seg-hit relative z-[1] h-[30px] min-w-[46px]');
  });
  test("the range switch and the dates share one row", () => {
    // Under 360px the year steps out, so a 320px phone still fits the buttons and the dates on one line.
    expect(home).toContain('<span className="max-[359.98px]:hidden">, {f(end, { year: "numeric" })}</span>');
    expect(home).toContain('cn("flex min-w-0 items-center justify-between gap-3", className)} data-range-row=""');
  });
});

describe("KPI cards and the chart", () => {
  test("the label with the change on its line, then the number with the sparkline beside it; 8px between cards (R1621)", () => {
    const card = home.slice(home.indexOf("const KpiCard = memo("), home.indexOf("const rangeUrl"));
    expect(card).toContain('data-kpi-foot=""');
    expect(card.indexOf("<Delta d={k.d} />")).toBeLessThan(card.indexOf("data-kpi-spark"));
    expect(card).toContain('<Sparkline data={k.spark} size="h-full"');
    expect(home).toContain("grid grid-cols-2 gap-2 sm:mt-3");
    expect(skel).toContain('data-kpi-foot=""');
  });
  test("the chart box is 216px on a phone, a 180px plot; the skeleton draws the same box", () => {
    expect(CHART_BOX.base).toBe("h-[216px] sm:h-[240px]");
    const vc = src("components/dashboard/ViewsChart.tsx");
    const padB = Number(vc.match(/const PAD_B = (\d+);/)?.[1]);
    const padT = Number(vc.match(/const PAD_T = (\d+);/)?.[1]);
    const plot = 216 - padB - padT;
    expect(plot).toBe(180);
    expect(plot).toBeGreaterThanOrEqual(180);
    expect(plot).toBeLessThanOrEqual(220);
    expect(skel).toContain("${CHART_BOX.base} w-full");
    expect(skel).toContain('import { CHART_BOX } from "@/lib/dashboard/chart-box";');
  });
  test("a tap holds the tooltip, which names the day before; the chart expands with the period's figures", () => {
    const vc = src("components/dashboard/ViewsChart.tsx");
    expect(vc).toContain("fmtBefore");
    expect(vc).toContain("held");
    expect(home).toContain('aria-controls="vot-stats"');
    expect(home).toContain('data-chart-expand=""');
    expect(home).toContain('["Daily average", stats.avg]');
  });
  test("phone order: chart, recommendation, Top posts, Platform performance, baselines", () => {
    const at = (s: string) => {
      const i = home.indexOf(s);
      expect(i).toBeGreaterThan(0);
      return i;
    };
    const order = [at('data-chart-card=""'), at("{intel}</div>}"), at('aria-labelledby="tp-h"'), at('aria-labelledby="pp-h"'), at("{baselines}</div>}")];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

describe("Intelligence pulse as a comparison card", () => {
  const ev = { metric: "views" as const, value: 1400, baseline: 1000, unit: "count" as const, lift: 40, n: 6, baselineN: 9, period: "last 90 days" };
  const reco: PulseRecommendation = { id: "r1", title: "Publish on a weekend on YouTube", why: "w", platform: "youtube", confidence: "medium", evidence: { ...ev, sides: ["Weekend", "Weekday"] } };
  test("recoCompare: both sides with their medians and samples, the gap and the window", () => {
    expect(recoCompare(reco)).toEqual({ metric: "Median views", better: { label: "Weekend", value: "1.4K", n: 6 }, worse: { label: "Weekday", value: "1.0K", n: 9 }, lift: 40, period: "last 90 days" });
    expect(recoCompare({ ...reco, evidence: ev })?.better.label).toBe("Recommended");
    // Without two named sides the numbers are the model's estimates (a format reco), so never called medians.
    expect(recoCompare({ ...reco, evidence: ev })?.metric).toBe("Typical views");
    expect(recoCompare({ ...reco, evidence: undefined })).toBeNull();
    expect(TRAIT_SIDES.weekend).toEqual(["Weekend", "Weekday"]);
  });
  test("the card: action, platform, confidence, the two sides, observed not promised, the method folded away", () => {
    const p: IntelligencePulse = { ...EMPTY_INTEL, recommendation: reco };
    const h = html(createElement(IntelPanel, { p }));
    for (const t of ["Publish on a weekend on YouTube", "YouTube", "Medium confidence", "data-reco-compare", "Weekend", "Weekday", "observed, not a guarantee", "data-reco-evidence"]) expect(h).toContain(t);
    expect(h).toMatch(/<details[^>]*>/);
    expect(h).not.toMatch(/<details[^>]* open/);
    expect(h).not.toMatch(/will (get|grow|double)|guaranteed/i);
    // The window is said once: the evidence line already names it, so no separate "Measured over" line repeats it.
    expect(h.split("last 90 days").length - 1).toBe(1);
    expect(h).not.toContain("Measured over");
  });
  test("baselines: their own card, closed by default, typical views, range and sample", () => {
    const p: IntelligencePulse = { ...EMPTY_INTEL, platforms: [{ platform: "youtube", level: "medium" as never, measured: 12, top: { format: "Shorts", predicted: 1200, low: 800, high: 1900, n: 12, shared: null }, accuracyWords: null }] };
    expect(baselineRows(p)[0]).toMatchObject({ platform: "youtube", name: "YouTube", format: "Shorts", typical: "1,200", range: "800 to 1,900" });
    const h = html(createElement(IntelBaselines, { p }));
    expect(h).toContain("data-baselines-card");
    expect(h).toContain("Your baselines");
    expect(h).not.toMatch(/<details[^>]* open/);
    expect(h).toContain("800 to 1,900");
  });
});

describe("Top posts, platforms and the Clipper", () => {
  const post = (i: number) => ({ postId: `p${i}`, title: `Post ${i}`, thumbnailUrl: null, platform: "youtube", views: 1000 - i * 100 });
  test("the top three show on a phone (the whole list from 1024px); View all opens the rest; each row opens the post's own numbers", () => {
    expect(TOP_SHOWN).toBe(3);
    const h = html(createElement(TopPosts, { top: [0, 1, 2, 3, 4].map(post), empty: "none" }));
    expect(h.match(/<li[ >]/g)?.length).toBe(5);
    expect(h.match(/<li class="max-lg:hidden"/g)?.length).toBe(2);
    expect(h).toContain("View all 5");
    expect(h).toContain('aria-expanded="false"');
    expect(h).toContain('href="/content?post=p0"');
    expect(h).toContain("h-9 w-9");
    expect(html(createElement(TopPosts, { top: [0, 1, 2].map(post), empty: "none" }))).not.toContain("data-top-more");
  });
  const row = (platform: string, over: Partial<PlatformRow> = {}): PlatformRow => ({ platform, views: 1200, share: 40, shareText: "40%", posts: 3, rate: 2.5, state: "ok", note: null, ...over });
  const rows = [
    row("instagram"),
    row("youtube", { note: "1 account needs reconnecting" }),
    row("facebook", { views: 0, posts: 0, share: null, shareText: "-", rate: null, state: "zero", note: "No activity in this period" }),
    row("linkedin", { views: 0, posts: 0, share: null, shareText: "-", rate: null, state: "expired", note: "Reconnect to see numbers" }),
  ];
  test("activity first; quiet and disconnected platforms under Other platforms; Reconnect in the row, no global button", () => {
    expect(rows.map(isActiveRow)).toEqual([true, true, false, false]);
    const h = html(createElement(PlatformTable, { rows, selected: "all", onSelect: () => {} }));
    const table = h.slice(h.indexOf("<table"), h.indexOf("</table>"));
    expect(table).toContain(">Instagram</span>");
    expect(table).not.toContain(">Facebook</span>");
    expect(h).toContain("data-other-platforms");
    expect(h).toContain("Other platforms");
    expect(h).toContain('data-reconnect="youtube"');
    expect(h).toContain('data-reconnect="linkedin"');
    expect(h).not.toContain("Reconnect accounts");
  });
  test("a picked platform shows only its row, with a way back", () => {
    const h = html(createElement(PlatformTable, { rows, selected: "youtube", onSelect: () => {} }));
    expect(h).toContain(">YouTube</span>");
    expect(h).not.toContain(">Instagram</span>");
    expect(h).not.toContain("data-other-platforms");
    expect(h).toContain("Show all platforms");
  });
  test("the Clipper card only when something waits", () => {
    expect(clipperSummary({ queued: 0, running: 0, review: 0, readyToPost: 0, published: 0, failed: 0 })).toBeNull();
    expect(src("components/dashboard/ClipperSummary.tsx")).toContain('className="pulse-card flex min-w-0 items-center gap-3 p-3 sm:p-3.5"');
  });
});

describe("Intelligence keeps to the picked platform", () => {
  const ev = { metric: "views" as const, value: 1400, baseline: 1000, unit: "count" as const, lift: 40, n: 6, baselineN: 9, period: "last 90 days", sides: ["Weekend", "Weekday"] as [string, string] };
  const yt: PulseRecommendation = { id: "r1", title: "Publish on a weekend on YouTube", why: "w", platform: "youtube", confidence: "medium", evidence: ev };
  const base = (platform: string, format: string) => ({ platform, level: "medium" as never, measured: 12, top: { format, predicted: 1200, low: 800, high: 1900, n: 12, shared: null }, accuracyWords: null });
  const inScopeOf = (scope: string, el: Parameters<typeof createElement>[0], props: object) => html(createElement(PulseScope.Provider, { value: scope }, createElement(el as never, props)));
  test("a YouTube recommendation steps aside with Instagram picked, and shows with YouTube or everything", () => {
    const p: IntelligencePulse = { ...EMPTY_INTEL, recommendation: yt };
    expect(inScopeOf("instagram", IntelPanel, { p })).not.toContain("data-reco-compare");
    expect(inScopeOf("youtube", IntelPanel, { p })).toContain("data-reco-compare");
    expect(inScopeOf("all", IntelPanel, { p })).toContain("Publish on a weekend on YouTube");
  });
  test("the baselines keep only the picked platform's row", () => {
    const p: IntelligencePulse = { ...EMPTY_INTEL, platforms: [base("youtube", "Shorts"), base("instagram", "Reels")] };
    const ig = inScopeOf("instagram", IntelBaselines, { p });
    expect(ig).toContain("Reels");
    expect(ig).not.toContain("Shorts");
    const all = inScopeOf("all", IntelBaselines, { p });
    expect(all).toContain("Reels");
    expect(all).toContain("Shorts");
  });
  test("Show all platforms goes back to everything in one tap, even from a profile pick", () => {
    expect(home).toContain("const showEvery = useCallback(() => void go({ range: want.range, pick: NO_PICK }), [go, want.range]);");
    expect(home).toContain("onShowAll={showEvery}");
    expect(src("components/dashboard/PlatformTable.tsx")).toContain("onClick={() => (onShowAll ? onShowAll() : onSelect(selected))}");
    // A new scope starts from the top three again.
    expect(home).toContain("<TopPosts key={key} top={top} ");
  });
});

describe("Pip, the dock and the page's foot", () => {
  test("Pip's header button opens the same chat; the floating launcher steps aside below 1024px while it is there", () => {
    const h = html(createElement(PipEntry, {}));
    expect(h).toContain("data-pip-entry");
    expect(h).toContain('aria-label="Ask Pip, your assistant"');
    expect(h).toContain("h-[42px] w-[42px]");
    expect(src("components/support/PipEntry.tsx")).toContain('window.dispatchEvent(new CustomEvent("outly:chat-open"))');
    // The skeleton counts too, so the launcher never flashes in before Home lands.
    expect(css).toContain("html:has(:is([data-pulse-home], [data-pulse-skeleton])) .pc-dock:not([data-open]) { display: none; }");
    expect(r1617).toContain("html:has(.pc-dock[data-lift]:not(.hidden)):has([data-pip-entry]) .mmain { padding-bottom: calc(var(--sa-b) + 96px); }");
    expect(r1617).toContain("html[data-pip-unread] .pip-entry-dot { display: block; }");
    // The Android app: the Analytics Home's own greeting stands in for the large title, and the foot keeps room for
    // the tab bar only (never while the keyboard is up, which zeroes it in keyboard.css).
    expect(r1617).toContain("html[data-app]:has(:is([data-pulse-home], [data-pulse-skeleton])) .app-large { display: none; }");
    expect(r1617).toContain('html[data-app]:not([data-kb="open"]):has([data-pulse-home]) #main { padding-bottom: calc(max(14px, var(--sa-b)) + 74px); }');
    const chat = src("components/support/ChatWidget.tsx");
    expect(chat).toContain('h.toggleAttribute("data-pip-unread", unread > 0);');
    // R1621: two entries exist (the phone header's and the desktop greeting row's); focus returns to the one on screen.
    expect(chat).toContain('[...document.querySelectorAll<HTMLElement>("[data-pip-entry]")].find((el) => el.getClientRects().length > 0)');
  });
  test("a lighter dock: less blur, a softer shadow, no lime glow under the pill", () => {
    const ind = css.slice(css.indexOf(".mtab-ind::before {"), css.indexOf("}", css.indexOf(".mtab-ind::before {")));
    expect(ind).not.toMatch(/hsl\(var\(--lime\) \/ \.7\)/);
    expect(css).toContain("backdrop-filter: blur(14px) saturate(1.5);");
    const app = src("app/mobile-app.css");
    expect(app).toContain("flex: 1; height: 58px; border-radius: 29px;");
    expect(app).not.toContain("0 10px 26px -6px hsl(var(--lime) / .55)");
  });
  test("16px page edges on a phone, 16px card corners (18 from sm), flat cards that out-rank the studio glass", () => {
    // Home only: every other page keeps the one 20px phone gutter (1104).
    expect(r1617).toContain("@media (max-width: 639.98px) { :root:has(:is([data-pulse-home], [data-pulse-skeleton])) { --frame-gutter: 16px; } }");
    expect(r1617).toContain(":is([data-pulse-home], [data-pulse-skeleton]) .pulse-card { border-radius: 16px; }");
    expect(r1617).toContain("html:not([data-app]) .mmain :is([data-pulse-home], [data-pulse-skeleton]) .pulse-card {");
    expect(css.indexOf("/* R1617 */")).toBeGreaterThan(css.indexOf("1100: Liquid glass on every studio card"));
    expect(r1617).not.toMatch(/linear-gradient|radial-gradient/);
  });
});
