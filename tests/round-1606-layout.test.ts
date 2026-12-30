/** R1606: the Analytics Home layout and wiring (source pins where markup is the contract). */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { ClipperSummary } from "../components/dashboard/ClipperSummary";
import { PlatformTable, phoneLine } from "../components/dashboard/PlatformTable";
import { EMPTY_INTEL, IntelPanel } from "../components/dashboard/IntelPanel";
import type { PlatformRow } from "../lib/dashboard/home-core";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const home = src("components/dashboard/PulseHome.tsx");
const page = src("app/(studio)/home/page.tsx");
const css = src("app/globals.css");

describe("one container, one grid", () => {
  test("every section sits in PulseHome's page-frame; Intelligence is a slot in the grid beside Platform performance", () => {
    expect(home.match(/page-frame/g)?.length).toBe(1);
    // R1617: one grid under the numbers (the chart, the recommendation, Top posts, platforms, baselines).
    expect(home.match(/lg:grid-cols-\[minmax\(0,1\.65fr\)_minmax\(0,1fr\)\]/g)?.length).toBe(1);
    // QA round 3: the column comes from hasIntel (the perk), so the table keeps its width while the panel streams in.
    expect(home).toContain('{hasIntel && <div className={cn("min-w-0 empty:hidden lg:row-start-2 lg:self-start", side)}>{intel}</div>}');
    expect(home).toContain('hasIntel ? "lg:row-span-2" : "lg:col-span-2"');
    expect(home).toContain('const side = showTable ? "lg:col-start-2" : "lg:col-span-2";');
    expect(home).toContain("grid grid-cols-2 gap-2 sm:mt-3 sm:gap-3 lg:grid-cols-4 lg:gap-4");
    // The old full-width card under the dashboard is gone; the panel streams into the grid instead.
    expect(page).not.toContain('<div className="mt-4"><IntelligencePulseCard p={intel} /></div>');
    expect(page).toContain("intel={hasIntel ? <Suspense fallback={null}><IntelSlot p={p.intel} /></Suspense> : null}");
    expect(page).toContain("clipper={<Suspense fallback={null}><ClipperSlot p={p.clipper} /></Suspense>}");
  });
  test("header: the greeting and the switch on one row, the day's posts under it, lime New post without the glow", () => {
    expect(home).toContain('<header data-enter className="flex min-w-0 flex-col gap-y-0.5 sm:gap-y-1">');
    expect(home).not.toContain("lime-glow");
    expect(home).not.toContain("Replay the dashboard animation");
    const sw = src("components/home/DashboardSwitch.tsx");
    expect(sw).toContain('className={cn("pulse-seg gseg inline-flex shrink-0 items-center", className)}');
    expect(sw).not.toContain("0_6px_16px_-8px_hsl(var(--lime)/0.75)");
  });
  test("the account bar is QuickBar, labelled All platforms; the Calendar page has the profiles bar (R1624)", () => {
    expect(home).toContain('<QuickBar accounts={accounts} pick={want.pick} onPick={onPick} allLabel="All platforms" fill />');
    const qb = src("components/calendar/QuickBar.tsx");
    expect(qb).toContain('allLabel = "All accounts"');
    expect(src("components/calendar/CalendarView.tsx")).toContain("<ProfilesBar wide accounts={bar} pick={pick} onPick={onPick}");
  });
  test("a profile pick fetches only its slot; a platform pick reads what is loaded", () => {
    expect(home).toContain("const urlOf = (r: number, ids: readonly string[]) => (ids.length ? `${rangeUrl(r)}&accounts=${accountsParam(ids)}` : rangeUrl(r));");
    expect(home).toMatch(/if \(data\[s\]\) \{\s*setLoading\(false\);\s*return setShown\(next\);/);
    expect(home).toContain("await cachedApi<Pulse>(urlOf(next.range, next.pick.accounts))");
    expect(src("app/api/dashboard/route.ts")).toContain("dashboardScope(user, asked.length ? asked : null)");
  });
  test("the remembered view is read on the server so the first paint is the picked one", () => {
    expect(page).toContain("parsePick(jar.get(HOME_PICK_COOKIE)?.value, user.id)");
    expect(home).toContain("serializePick(owner,");
  });
  test("chart gaps for unknown days, table and panels memoized", () => {
    expect(src("components/dashboard/ViewsChart.tsx")).toContain("export const ViewsChart = memo(function ViewsChart(");
    expect(src("components/dashboard/ViewsChart.tsx")).toContain(': "Not synced";');
    expect(home).toContain("known={curMask} prevKnown={prevMask}");
    expect(src("components/dashboard/PlatformTable.tsx")).toContain("export const PlatformTable = memo(");
    expect(src("components/dashboard/TopPosts.tsx")).toContain("export const TopPosts = memo(");
  });
  test("R1606 css block sits before the 1120 marker and keeps glass off the cards", () => {
    const at = css.indexOf("/* R1606 */");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(css.indexOf("1120: creator profile card"));
    const block = css.slice(at, css.indexOf("1120: creator profile card"));
    expect(block).not.toMatch(/backdrop-filter|transform/);
    expect(block).toContain(".pulse-delta.is-neutral");
  });
});

describe("Clipper summary markup", () => {
  test("three counts and Review clips, 44px target", () => {
    const h = renderToStaticMarkup(createElement(ClipperSummary, { s: { review: 2, ready: 1, published: 4, working: 0, failed: 1 } }));
    for (const t of ["Awaiting review", "Ready to publish", "Published", "Review clips", 'href="/clipper"', "h-11", "1 job failed"]) expect(h).toContain(t);
  });
});

describe("phone widths (390 and 320)", () => {
  const row = (platform: string, over: Partial<PlatformRow> = {}): PlatformRow => ({ platform, views: 1200, share: 40, shareText: "40%", posts: 3, rate: 2.5, state: "ok", note: null, ...over });
  const rows = [row("instagram"), row("youtube"), row("facebook", { state: "zero", note: "No activity in this period" }), row("tiktok", { views: 0, share: null, shareText: "-", state: "unavailable", note: "No analytics yet" }), row("linkedin", { views: 0, share: null, shareText: "-", state: "expired", note: "Reconnect to see numbers" })];
  const table = renderToStaticMarkup(createElement(PlatformTable, { rows, selected: "all", onSelect: () => {} }));
  test("platform table: names and notes never truncate, the icon never shrinks, the name column gets the room", () => {
    expect(table).not.toContain("truncate");
    for (const n of ["Instagram", "YouTube", "Facebook", "TikTok", "LinkedIn"]) expect(table).toContain(`>${n}</span>`);
    expect(table.match(/<span class="inline-flex shrink-0">/g)?.length).toBe(rows.length);
    // Below sm the table lays out by content (fixed layout gave Platform 60 px at 390): Platform is w-full, Views
    // never wraps, and the hidden headers carry no width outside sm, so only Platform and Views share the row.
    expect(table).toContain('class="mt-1.5 w-full table-auto border-collapse text-[14px] sm:table-fixed"');
    expect(table).not.toMatch(/class="[^"]*(?<!sm:)table-fixed/);
    expect(table).toContain('class="w-full px-2 pb-1 text-left font-medium sm:w-auto">Platform</th>');
    const heads = [...table.matchAll(/<th scope="col" class="([^"]*)"/g)].map((m) => m[1]);
    expect(heads.length).toBe(5);
    for (const c of heads.filter((c) => c.split(" ").includes("hidden"))) expect(c.split(" ").filter((x) => /^(min-)?w-/.test(x))).toEqual([]);
    expect(heads.filter((c) => c.split(" ").includes("hidden")).length).toBe(3);
    expect(table.match(/<td class="whitespace-nowrap/g)?.length).toBe(4 * rows.length);
    expect(table.match(/hidden [^"]*sm:table-cell/g)?.length).toBe(3 + 3 * rows.length);
    expect(table).toContain("40% share · 3 posts · 2.5% eng.");
  });
  test("the dates and the range switch are one row (R1621); a long range gives way before the buttons", () => {
    expect(home).toContain('cn("flex min-w-0 items-center justify-between gap-3", className)} data-range-row=""');
    expect(home).toContain('className="min-w-0 truncate text-[12.5px] tabular-nums text-muted-foreground sm:text-[13px]"');
    expect(home).toContain('className="pulse-seg gseg relative shrink-0"');
  });
  test("KPI labels wrap, and under 400 px the icon gives the word its room", () => {
    expect(home).toContain('<span className="min-w-0">{k.label}</span>');
    expect(css).toContain("@media (max-width: 399.98px) { :is([data-pulse-home], [data-pulse-skeleton]) [data-kpi] .pulse-ico { display: none; } }");
  });
  test("the chart's day labels come from axisTicks on the measured plot width", () => {
    expect(src("components/dashboard/ViewsChart.tsx")).toContain("const labelsAt = axisTicks(dates.length, days, plotW);");
  });
});

describe("QA round 3 (verifier M1, M2, L4-L7)", () => {
  test("M1: only the newest pick lands; a stale fetch never brings its view back", () => {
    const go = home.slice(home.indexOf("const go = useCallback("), home.indexOf("}, [data, shown]);"));
    expect(home).toContain("const seq = useRef(0);");
    expect(go).toContain("const my = ++seq.current;");
    // the result is still kept in data, then the guard, then the view
    expect(go).toMatch(/setData\(\(x\) => \(\{ \.\.\.x, \[s\]: d \}\)\);\s*if \(my !== seq\.current\) return;\s*setShown\(next\);/);
    expect(go).toMatch(/catch \{\s*if \(my !== seq\.current\) return;\s*setFailed\(true\);/);
    expect(go).toContain("if (my === seq.current) setLoading(false);");
  });
  test("M2: PulseBlock awaits only the numbers, accounts, pick and the perk; intel and clipper stream in their own slots", () => {
    const block = page.slice(page.indexOf("async function PulseBlock("), page.indexOf("async function IntelSlot("));
    expect(block).toContain("await Promise.all([p.data, p.accounts, p.pick.catch(() => null), p.hasIntel]);");
    expect(block).not.toMatch(/await[^;]*p\.(intel|clipper)/);
    expect(page).toContain("async function IntelSlot({ p }: { p: Promise<IntelligencePulse | null> }) {");
    expect(page).toContain("async function ClipperSlot({ p }: { p: Promise<ClipperPulse | null> }) {");
    expect(page).toContain('soft(hasIntelligence(user.id), CARD_MS, false, "home intelligence perk")');
  });
  test("L4: Engagement without views is a dash, never 0%", () => {
    expect(home).toContain('value: unread || !views ? dash : `${er.toFixed(1)}%`,');
    expect(home).not.toContain(': "0%"');
  });
  test("L5: the skeleton keeps the bar row only when QuickBar will draw it", () => {
    expect(page).toContain("const barRow = !scope.active && selectable(accountList).length >= 2;");
    expect(page).toContain("<PulseSkeleton firstName={firstName} nextPost={nextPost} bar={barRow} />");
    expect(src("components/dashboard/PulseSkeleton.tsx")).toContain('{bar && <Bar className="h-11 min-w-0 flex-1 rounded-[14px]" />}');
    expect(src("components/calendar/QuickBar.tsx")).toContain("if (live.length < 2) return null;");
  });
  test("L6 + L7: accountStates can't reject unhandled; the panel's read skips the Clipper counts ClipperSummary makes", () => {
    expect(page).toContain("const accounts = accountStates(user.id, user.scope).catch((): CalendarAccount[] => []);");
    expect(page).toContain('homeCached(user, "intel:panel", () => intelligencePulse(user.id, { clipper: false }))');
    expect(page).toContain('soft(intelPanelCard(user), CARD_MS, null, "home intelligence")');
    expect(src("components/dashboard/IntelPanel.tsx")).not.toContain(".clipper");
  });
});

describe("QA round 4 (delta D1-D3)", () => {
  test("D1: an entitled owner with nothing learned yet (or a timed-out read) gets the panel in words, not an empty column", () => {
    expect(page).toContain("return <IntelPanel p={x ?? EMPTY_INTEL} />;");
    const slot = page.slice(page.indexOf("async function IntelSlot("), page.indexOf("async function ClipperSlot("));
    expect(slot).not.toContain(": null");
    const h = renderToStaticMarkup(createElement(IntelPanel, { p: EMPTY_INTEL }));
    for (const t of ["Intelligence pulse", "No recommendation yet", 'href="/intelligence"', "data-intel-panel"]) expect(h).toContain(t);
  });
  test("D2: skeleton KPI cards wear data-kpi and a wrapping label, like the real cards under 400 px", () => {
    const k = src("components/dashboard/PulseSkeleton.tsx");
    expect(k).toContain('<article key={label} data-kpi="" className="pulse-card flex min-w-0 flex-col justify-between gap-1.5 px-3 py-2.5 sm:gap-2 sm:p-4">');
    expect(home).toContain('className="pulse-card group flex min-w-0 flex-col justify-between gap-1.5 px-3 py-2.5 sm:gap-2 sm:p-4"');
    expect(k).toContain('<span className="min-w-0">{label}</span>');
    expect(k).not.toContain('<span className="truncate">{label}</span>');
  });
  test("D3: the phone line names only the numbers a platform has", () => {
    expect(phoneLine({ views: 1200, share: 40, shareText: "40%", posts: 3, rate: 2.5 })).toBe("40% share · 3 posts · 2.5% eng.");
    expect(phoneLine({ views: 0, share: null, shareText: "-", posts: 0, rate: null })).toBe("No views yet · 0 posts");
    expect(phoneLine({ views: 0, share: 0, shareText: "0%", posts: 1, rate: null })).toBe("No views yet · 1 post");
    expect(phoneLine({ views: 50, share: 10, shareText: "10%", posts: 2, rate: null })).toBe("10% share · 2 posts");
    for (const x of [phoneLine({ views: 0, share: null, shareText: "-", posts: 0, rate: null })]) expect(x).not.toContain("-");
  });
});
