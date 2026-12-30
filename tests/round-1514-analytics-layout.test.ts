/**
 * R1514: Analytics as a workspace of folding sections. The views come first in the tab bar (Overview, Performance,
 * Audience, Content, Best time), then only the platforms this person has linked, in a fixed priority order. Every
 * group and card folds on its own, the choice is kept in a small cookie the server reads, and warnings, lost
 * connections and "not reported" lines never fold away. "What to do next" on the Overview is rule based, from the
 * numbers already on the page.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { activeTab, platformTabs, PLATFORM_PRIORITY, viewHref, viewOf, VIEWS, withView } from "../lib/analytics/nav-core";
import { FOLD_DEFAULTS, isFoldId, isOpen, parseFolds, serializeFolds } from "../lib/analytics/fold-core";
import { nextSteps, type NextFacts } from "../lib/analytics/next-steps";
import type { Platform } from "../lib/domain";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

describe("navigation model", () => {
  test("the views come in the brief's order, Overview first and the default", () => {
    expect(VIEWS.map((v) => v.id)).toEqual(["overview", "performance", "audience", "content", "best-time"]);
    expect(viewOf(undefined)).toBe("overview");
    expect(viewOf("audience")).toBe("audience");
    expect(viewOf(["content", "x"])).toBe("content");
    expect(viewOf("nope")).toBe("overview");
    expect(viewOf("a".repeat(40))).toBe("overview");
    expect(viewHref("overview")).toBe("/analytics");
    expect(viewHref("best-time")).toBe("/analytics?view=best-time");
    // A view switch keeps every other param (a spike alert's ?account=).
    expect(withView("?account=a1", "audience")).toBe("/analytics?account=a1&view=audience");
    expect(withView("?view=audience&account=a1", "overview")).toBe("/analytics?account=a1");
    expect(withView("", "overview")).toBe("/analytics");
  });

  test("platform tabs: only linked ones, in priority order, with the open page kept", () => {
    expect(PLATFORM_PRIORITY.slice(0, 7)).toEqual(["instagram", "youtube", "facebook", "tiktok", "linkedin", "x", "threads"]);
    const live = ["x", "threads", "youtube", "instagram", "bluesky", "facebook"] as Platform[];
    const tabs = platformTabs(live, { threads: "connected", instagram: "connected", x: "reconnect", youtube: "connected" });
    expect(tabs.map((t) => t.platform)).toEqual(["instagram", "youtube", "x", "threads"]);
    expect(tabs.find((t) => t.platform === "x")?.state).toBe("reconnect");
    expect(tabs[0].href).toBe("/analytics/instagram");
    // Nothing linked: no platform tabs at all, unless that platform's page is the one open.
    expect(platformTabs(live, {})).toEqual([]);
    expect(platformTabs(live, {}, "facebook" as Platform).map((t) => [t.platform, t.state])).toEqual([["facebook", "none"]]);
    // A platform the studio does not offer never gets a tab, even when an old link exists.
    expect(platformTabs(["instagram"] as Platform[], { youtube: "connected" })).toEqual([]);
  });

  test("the active tab follows the path and ?view=", () => {
    expect(activeTab("/analytics", null)).toEqual({ kind: "view", id: "overview" });
    expect(activeTab("/analytics", "performance")).toEqual({ kind: "view", id: "performance" });
    expect(activeTab("/analytics/youtube", null)).toEqual({ kind: "platform", platform: "youtube" });
    expect(activeTab("/analytics/links", null)).toEqual({ kind: "links" });
    expect(activeTab("/settings", null)).toBeNull();
  });
});

describe("fold preferences", () => {
  test("round trip, newest choice last, bad parts skipped", () => {
    const m = parseFolds(serializeFolds({ aud: true, "ov.trend": false }));
    expect(m).toEqual({ aud: true, "ov.trend": false });
    expect(parseFolds("aud:1,BAD:1,x:2,<script>:0,time:0")).toEqual({ aud: true, time: false });
    expect(parseFolds("%E0%A4%A")).toEqual({});
    expect(parseFolds("a:1".padEnd(2100, ","))).toEqual({});
    expect(parseFolds(undefined)).toEqual({});
    // A full cookie (48 of the longest ids) still reads back.
    const full = Object.fromEntries(Array.from({ length: 48 }, (_, i) => [`a${"b".repeat(21)}${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`, true]));
    expect(Object.keys(parseFolds(encodeURIComponent(serializeFolds(full)))).length).toBe(48);
    // Object prototype names are not saved choices.
    expect(isOpen({}, "constructor")).toBe(true);
    expect(isOpen({}, "aud")).toBe(false);
    expect(isFoldId("p.where")).toBe(true);
    expect(isFoldId("p.where1")).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`a${"b".repeat(i % 20)}${String.fromCharCode(97 + (i % 26))}`, true]));
    expect(serializeFolds(many).split(",").length).toBeLessThanOrEqual(48);
  });

  test("defaults follow the brief: the answers open, the details closed", () => {
    for (const id of ["ov", "perf", "content", "plat", "p.trend", "p.coach", "p.posts"]) expect(isOpen({}, id)).toBe(true);
    for (const id of ["aud", "time", "adv", "p.where", "p.formats", "p.when", "p.hours"]) expect(isOpen({}, id)).toBe(false);
    expect(isOpen({}, "ov.next")).toBe(true);
    expect(isOpen({ aud: true }, "aud")).toBe(true);
    expect(isOpen({ "p.trend": false }, "p.trend")).toBe(false);
    expect(isOpen({}, "unknown.card", false)).toBe(false);
    expect(Object.keys(FOLD_DEFAULTS).every(isFoldId)).toBe(true);
  });
});

describe("what to do next", () => {
  const base: NextFacts = {
    viewsTrend: { kind: "history" },
    engagementTrend: { kind: "none" },
    rangePhrase: "in the last 30 days",
    lead: null,
    bestDay: null,
    bestDayLift: null,
    top: null,
    quiet: [],
    posts: 4,
  };

  test("no pattern in the numbers, no advice", () => {
    expect(nextSteps(base)).toEqual([]);
  });

  test("every step names the number behind it, at most three", () => {
    const s = nextSteps({
      ...base,
      viewsTrend: { kind: "change", pct: -32.4 },
      bestDay: "Tuesday",
      bestDayLift: 1.8,
      top: { postId: "p1", title: "How I edit reels", views: 900, name: "Instagram", vsAverage: 140 },
      lead: { platform: "instagram", name: "Instagram", share: 71 },
    });
    expect(s.map((x) => x.id)).toEqual(["views-down", "best-day", "repeat-top"]);
    expect(s[0].why).toContain("32%");
    expect(s[0].action.href).toBe("/analytics?view=best-time");
    expect(s[1].title).toBe("Post on Tuesdays");
    expect(s[1].why).toContain("1.8 times");
    expect(s[2].why).toContain("140%");
    expect(s[2].action.href).toBe("/content?open=p1");
    expect(nextSteps({ ...base, lead: { platform: "youtube", name: "YouTube", share: 64 } }, 5)[0].why).toContain("64%");
  });

  test("small moves and missing comparisons are not called a trend", () => {
    expect(nextSteps({ ...base, viewsTrend: { kind: "change", pct: -4 } })).toEqual([]);
    expect(nextSteps({ ...base, viewsTrend: { kind: "change", pct: 6 } })).toEqual([]);
    expect(nextSteps({ ...base, bestDay: "Friday", bestDayLift: 1.1 })).toEqual([]);
    expect(nextSteps({ ...base, top: { postId: "p", title: "t", views: 10, name: "X", vsAverage: null } })).toEqual([]);
    const up = nextSteps({ ...base, viewsTrend: { kind: "change", pct: 25 } });
    expect(up[0].id).toBe("views-up");
    expect(up[0].why).toContain("from 4 posts");
  });

  test("a connected platform with nothing landed says so", () => {
    const s = nextSteps({ ...base, quiet: [{ platform: "x", name: "X" }, { platform: "threads", name: "Threads" }] });
    expect(s[0].title).toBe("Nothing landed on X and Threads yet");
  });
});

describe("page structure", () => {
  const view = src("components/analytics/AnalyticsView.tsx");
  const fold = src("components/analytics/Fold.tsx");
  const tabs = src("components/analytics/PlatformTabs.tsx");
  const layout = src("app/(studio)/analytics/layout.tsx");
  const dash = src("components/analytics/PlatformDashboardView.tsx");
  const extras = src("components/analytics/ProfileExtras.tsx");

  test("groups in the brief's order, each folding on its own on the Overview", () => {
    const ids = [...view.matchAll(/<FoldGroup id="([a-z]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(["ov", "perf", "aud", "content", "time", "plat", "adv"]);
    expect(view.match(/collapsible=\{!focus\}/g)?.length).toBe(7);
    expect(view).toContain("const view = viewOf(params?.get(\"view\"));");
    // Overview first: the numbers, then the trend, what to do next and the standout.
    const ov = view.slice(view.indexOf('<FoldGroup id="ov"'), view.indexOf('<FoldGroup id="perf"'));
    expect(ov.indexOf("kpis")).toBeLessThan(ov.indexOf("trendCard"));
    expect(ov).toContain("<NextSteps steps={steps}");
    expect(ov).toContain("<GrowthSince data={data}");
  });

  test("filters and warnings never fold away", () => {
    // R1624: the range, the profiles and account health are one header, above every group and on the "nothing here" screen too.
    const header = view.slice(view.indexOf("const header = ("), view.indexOf("// Nothing from these profiles in this range."));
    for (const s of ["<RangePicker ", "<ProfilesBar ", "problems={reconnectItems(", "{failed && ("]) expect(header).toContain(s);
    expect(header).not.toContain("<FoldGroup");
    expect(view.split("{header}").length).toBe(3);
    expect(view.lastIndexOf("{header}")).toBeLessThan(view.indexOf('<FoldGroup id="ov"'));
    // "Not connected" rows and "No views yet" are the card's footnote, outside its folding body.
    expect(view).toContain("footnote={");
    expect(fold).toContain("{footnote}\n    </section>");
    expect(fold.indexOf("{notice}")).toBeLessThan(fold.indexOf("<FoldBody fold={f} grow"));
    // Lost sign-ins are the account-health button beside the profiles (R1624), on the platform pages as well, and it
    // names a lost account even when another account on that platform still works.
    expect(layout).not.toMatch(/AnalyticsAlerts|reconnectCounts/);
    expect(tabs).not.toContain("AnalyticsAlerts");
    expect(dash).toContain("problems={reconnectItems(rows, `/analytics/${platform}`");
    // A card with no data does not fold, so its message always shows; a closed group still says what is not connected.
    expect(fold).toContain("{empty ? (");
    expect(fold).toContain("{collapsible && !f.open && notice}");
    for (const s of ["empty={!steps.length}", "empty={!history.length}", "empty={!day}", "empty={none}", "empty={!shown.length}"]) expect(view).toContain(s);
    for (const s of ["empty={!(s && s.points.length)}", "empty={suggestions.length === 0 && !thinking}", "empty={posts.length === 0}"]) expect(dash).toContain(s);
    // "Nothing landed" only for platforms Outlly can read views on.
    expect(view).toContain("quiet: quiet.filter((b) => b.reader)");
    // Platform dashboard: its notes and load errors stay outside the cards.
    const live = dash.slice(dash.indexOf("function Live("), dash.indexOf("function Kpi("));
    expect(live.indexOf("<Notes notes={data.notes} />")).toBeLessThan(live.indexOf("<Trend "));
    expect(dash).toContain('role="alert"');
    expect(live).toContain('id="audience" aria-labelledby="bd"');
  });

  // Found on production 12-18: usePressFx (lib/motion/useFluid) presses every button by setting `scale` on it, and a
  // scaled button becomes the containing block for its own ::after, so the row-wide hit area snapped back to the title
  // text between pointerdown and pointerup. The click then retargeted to the header row and the section never toggled
  // unless the title text itself was hit. The whole row must stay clickable, so this button opts out of that press.
  test("the whole header row stays clickable: the title button opts out of the global press", () => {
    const btn = fold.slice(fold.indexOf("export function FoldTitle"), fold.indexOf("export function FoldChevron"));
    expect(btn).toContain("after:absolute after:inset-0");
    expect(btn).toContain("data-no-press");
    expect(btn.indexOf("data-no-press")).toBeLessThan(btn.indexOf("onClick={fold.toggle}"));
    // The opt-out only works while usePressFx honours it.
    expect(src("lib/motion/useFluid.ts")).toContain('[data-no-press]');
    // Nothing inside the row may sit over that hit area except the controls that need their own clicks.
    expect(fold).toContain('<span aria-hidden="true" className={cn("pointer-events-none grid h-8 w-8');
    expect(fold).toContain('{actions && f.open && <div className="relative z-[1]');
  });

  test("one accessible pattern for every fold", () => {
    expect(fold).toContain("aria-expanded={fold.open}");
    expect(fold).toContain("aria-controls={fold.bodyId}");
    expect(fold).toContain("inert={!fold.open}");
    expect(fold).toContain("motion-reduce:transition-none");
    expect(fold).toContain("path=/analytics; max-age=31536000; samesite=lax");
    expect(fold).toContain('"grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"');
    expect(layout).toContain("<FoldProvider initial={parseFolds(jar.get(FOLD_COOKIE)?.value)}>");
    // R1625: the platforms come from the same list as the profiles bar.
    expect(layout).toContain("listProfiles(user.id, user.scope)");
    expect(layout).toContain("links={platformsLinked(profiles)}");
    // The layout is a server component: it may import the provider component, never client values.
    expect(layout.startsWith('"use client"')).toBe(false);
    expect(src("lib/analytics/fold-core.ts")).not.toContain("use client");
  });

  test("the tab bar: views, then linked platforms, one row from 1280px up, one menu button on a phone or a tablet (R1625), swapped in place", () => {
    expect(tabs).toContain("{tabs.map(item)}");
    expect(tabs.indexOf("{tabs.map(item)}")).toBeLessThan(tabs.indexOf("{plats.map(item)}"));
    expect(tabs).toContain("window.history.pushState(null, \"\", withView(window.location.search, t.view))");
    expect(tabs).toContain('data-route-tabs="" className="max-xl:hidden edge-fade');
    expect(tabs).toContain('<div ref={box} className="relative xl:hidden">');
    expect(tabs).toContain("<PlatformTabs links={links} />\n      <AnalyticsMenu links={links} />");
    expect(tabs).toContain("platformTabs(live, links, current)");
  });

  test("platform dashboard cards fold, with the brief's defaults", () => {
    for (const id of ["p.trend", "p.coach", "p.posts", "p.hours", "p.where"]) expect(dash).toContain(`id="${id}"`);
    for (const id of ["p.formats", "p.when"]) expect(extras).toContain(`id="${id}"`);
    // Recent posts come straight after the trend and the coaching, before the folded details.
    const live = dash.slice(dash.indexOf("function Live("), dash.indexOf("function Kpi("));
    expect(live.indexOf("<Posts ")).toBeLessThan(live.indexOf("<Hours "));
    expect(live.indexOf("<Posts ")).toBeLessThan(live.indexOf("<ProfileBreakdowns"));
    expect(dash).toContain('anchor="audience"');
  });

  test("no invented numbers: best hours come from the scheduler's own answer", () => {
    expect(view).toContain("/api/best-time?platforms=");
    expect(view).toContain("{ans.reason}");
    expect(view).not.toMatch(/Math\.random/);
  });
});
