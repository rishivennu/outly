/**
 * R1617: Analytics Home refined for a phone. The numbers first (a compact header, a 42px Classic / Analytics switch in
 * lime, KPI cards with the sparkline beside the change, a 180px chart plot), then the recommendation as a comparison
 * card right under the chart, the top three posts, platforms with activity first, the baselines closed, a one-row
 * Clipper task card, and Pip as a header button in place of the floating launcher. The day's post line steps slower.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { NEXT_ROTATE_MS } from "../lib/home/next-post";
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
  test("each of the day's posts holds for 4 s (R1616 was 2 s)", () => {
    expect(NEXT_ROTATE_MS).toBe(4000);
  });
  test("the publishing indicator shows only while a post sends: 3 s of Sent after, never for one already done", () => {
    const pill = src("components/shell/SendingPill.tsx");
    expect(pill).toContain("const SHOW_DONE_MS = 3000;");
    expect(pill).toContain("doneAt.current[p.id] = was === undefined ? now - SHOW_DONE_MS : now;");
  });
  test("DayPlan: one line closed; with two or more posts a 44px chevron opens the day", () => {
    const item = (t: string, time: string) => ({ platform: "youtube", handle: "@me", time, title: t });
    const many = { when: "today at 6:00 PM", title: "A", day: "today", dayKey: "2026-12-29", total: 3, items: [item("A", "6:00 PM"), item("B", "7:00 PM"), item("C", "8:00 PM")] };
    const h = html(createElement(DayPlan, { next: many }));
    expect(h).toContain("data-day-plan");
    expect(h).toContain('aria-expanded="false"');
    expect(h).toContain("Show all 3 posts");
    expect(h).toContain("h-11 w-11");
    expect(h).not.toContain("data-day-list");
    const one = html(createElement(DayPlan, { next: { ...many, total: 1, items: [item("A", "6:00 PM")] } }));
    expect(one).not.toContain("data-day-toggle");
  });
});

describe("header and controls", () => {
  test("phone header: less padding, a 22px greeting with Pip's button, New post only from sm (the tab bar has Create)", () => {
    expect(home).toContain('className="page-frame pb-3 pt-2 sm:pt-5 lg:pb-16 lg:pt-8"');
    expect(home).toContain('<PipEntry className="-mb-0 -mr-1 -mt-2 lg:hidden" />');
    // Pip (42px, pulled up 8px) ends where the day toggle's 44px target starts (pulled up 2px): no shared tap strip.
    const day = readFileSync("components/dashboard/DayPlan.tsx", "utf8");
    expect(day).toContain('className="-mb-2.5 -mr-2 -mt-0.5 grid h-11 w-11');
    expect(day).not.toContain("-my-2.5");
    expect(readFileSync("components/dashboard/PulseSkeleton.tsx", "utf8")).toContain('className="-mb-0 -mr-1 -mt-2 h-[42px] w-[42px]');
    expect(home).toContain("pwa:hidden hidden h-11");
    expect(home).toContain("sm:inline-flex");
    expect(r1617).toContain(".studio-root .st-title.pulse-hello { font-size: 22px;");
  });
  test("Classic / Analytics: a 42px trough, 36px panes with a 44px touch, the pick in solid lime", () => {
    const sw = src("components/home/DashboardSwitch.tsx");
    expect(sw).toContain("seg-hit relative h-9 flex-1");
    expect(sw).toContain('s === picked ? "dash-on"');
    // The glass segment rule (.gseg > [aria-checked="true"]) out-ranked a bare .dash-on, so the pick names that path.
    // No bare box-shadow: none, which would also wipe the keyboard focus ring (Tailwind's ring is a box-shadow).
    expect(css).toContain('.dash-on, .gseg > .dash-on[aria-checked="true"]:not(:has(.gseg-pane)) { background: hsl(var(--lime)); color: hsl(var(--lime-foreground)); box-shadow: var(--tw-ring-offset-shadow, 0 0 #0000), var(--tw-ring-shadow, 0 0 #0000); }');
    expect(css).toContain('.dark .dash-on, html.dark .gseg > .dash-on[aria-checked="true"]:not(:has(.gseg-pane)) { background: hsl(var(--lime));');
    expect(sw).not.toContain("sm:h-10");
    expect(src("components/dashboard/PulseSkeleton.tsx")).not.toContain("sm:h-[46px]");
    expect(r1617).toContain('.seg-hit::before { content: ""; position: absolute; inset: -4px 0; }');
    expect(home).toContain('className={cn("seg-hit relative z-[1] h-9 min-w-[48px]');
  });
  test("the range switch and the dates share one row that wraps instead of cutting", () => {
    // Under 360px the year steps out, so a 320px phone still fits the buttons and the dates on one line.
    expect(home).toContain('<span className="max-[359.98px]:hidden">, {f(end, { year: "numeric" })}</span>');
    expect(home).toContain('className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 lg:justify-end"');
  });
});

describe("KPI cards and the chart", () => {
  test("label, number, then the change with the sparkline beside it; 10px between cards", () => {
    const card = home.slice(home.indexOf("const KpiCard = memo("), home.indexOf("const rangeUrl"));
    expect(card).toContain('data-kpi-foot=""');
    expect(card.indexOf("<Delta d={k.d} />")).toBeLessThan(card.indexOf("data-kpi-spark"));
    expect(card).toContain('<Sparkline data={k.spark} size="h-full"');
    expect(home).toContain("grid grid-cols-2 gap-2.5");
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
  test("the top three show; View all opens the rest; each row opens the post's own numbers", () => {
    expect(TOP_SHOWN).toBe(3);
    const h = html(createElement(TopPosts, { top: [0, 1, 2, 3, 4].map(post), empty: "none" }));
    expect(h.match(/<li[ >]/g)?.length).toBe(3);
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
    expect(r1617).toContain("html:has(:is([data-pip-entry], [data-pulse-skeleton])) .pc-dock:not([data-open]) { display: none; }");
    expect(r1617).toContain("html:has(.pc-dock[data-lift]:not(.hidden)):has([data-pip-entry]) .mmain { padding-bottom: calc(var(--sa-b) + 96px); }");
    expect(r1617).toContain("html[data-pip-unread] .pip-entry-dot { display: block; }");
    // The Android app: the Analytics Home's own greeting stands in for the large title, and the foot keeps room for
    // the tab bar only (never while the keyboard is up, which zeroes it in keyboard.css).
    expect(r1617).toContain("html[data-app]:has(:is([data-pulse-home], [data-pulse-skeleton])) .app-large { display: none; }");
    expect(r1617).toContain('html[data-app]:not([data-kb="open"]):has([data-pulse-home]) #main { padding-bottom: calc(max(14px, var(--sa-b)) + 74px); }');
    const chat = src("components/support/ChatWidget.tsx");
    expect(chat).toContain('h.toggleAttribute("data-pip-unread", unread > 0);');
    expect(chat).toContain('document.querySelector<HTMLElement>("[data-pip-entry]")');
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
