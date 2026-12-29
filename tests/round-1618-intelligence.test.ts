/**
 * R1618 (user, 12-29: "design all and push all at once"): Content Intelligence as five tabs with a bento overview,
 * comparison bars on every recommendation, diverging trait charts, a best content gallery, range bars on the
 * baselines, coverage tiles and a visual weekly report; Profile Review as a compact score overview with score cards;
 * and one evidence core that checks a difference's direction, never reads a missing number as zero and never words
 * a cause. Pure helpers are tested with sample data, components are rendered, the wiring is pinned in source.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Evidence, FormatGroup } from "../lib/intelligence/core";
import {
  CAUSAL_RE, DISAGREE_TEXT, MISSING_TEXT, NOT_REPORTED, THIN_SIDE, compareEvidence, comparisonLabel, confidenceFromSides, coverageOf, directionAgrees, directionOf, divergingSize, hasCausalWording, isThin, observedLift, rangeBar, sideLabels,
} from "../lib/intelligence/evidence-core";
import { confidenceOf } from "../lib/intelligence/core";
import { pillarMethod, type PillarKey } from "../lib/live/review-core";
import { DEFAULT_TAB, FOLD_TAB, SECTIONS, baselineCards, pageQuery, postsPair, scopePickerGroups, sectionOfTab, tabForHash, tabFromParam, traitBars, type PlatformPredictions, type ScopeProfile } from "../components/intelligence/hub-core";
import { FOLD_IDS } from "../components/intelligence/fold-core";
import { CREATE_LABEL, primaryLabel } from "../components/intelligence/view-core";
import { CompareBars } from "../components/intelligence/bits";
import { RecActionsView, type RecActionsViewProps } from "../components/intelligence/RecActions";
import { GrowthOverview } from "../components/intelligence/GrowthOverview";
import { BestPerformingContent, safeUrl } from "../components/intelligence/BestPerformingContent";
import { PatternBars } from "../components/intelligence/PatternBars";
import { WeeklyReport } from "../components/intelligence/WeeklyReport";
import type { Overview } from "../components/intelligence/types";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const DASH = /[\u2013\u2014]/;
const EMOJI = /\p{Extended_Pictographic}/u;

const ev = (o: Partial<Evidence> = {}): Evidence => ({ metric: "views", value: 1200, baseline: 800, unit: "count", lift: 50, n: 6, baselineN: 5, period: "Last 28 days", ...o });
const group = (o: Partial<FormatGroup> = {}): FormatGroup => ({ platform: "instagram", format: "video", n: 6, status: "ok", primary: "views", metrics: [], engagementRate: 4.5, postShare: 50, viewShare: 60, top: [{ id: "t-aaaaaa1", value: 2000 }], ...o });
const overview = (o: Partial<Overview> = {}): Overview =>
  ({
    period: { from: "2026-10-23", to: "2026-11-20", label: "Last 28 days", days: 28 },
    previous: { from: "2026-09-25", to: "2026-10-23", label: "The 28 days before", days: 28 },
    objective: "engagement",
    posts: 10,
    postsAnalyzed: 24,
    formats: [],
    topics: [],
    working: [],
    attention: [],
    recommendations: [],
    recommendationsReason: null,
    postsCapped: false,
    generatedAt: "2026-11-20T00:00:00.000Z",
    ...o,
  }) as Overview;

describe("R1618 evidence core", () => {
  test("a difference is printed only when it points the same way as the two numbers", () => {
    const ok = compareEvidence(ev());
    expect(ok).toMatchObject({ direction: "up", agrees: true, liftText: "+50%", problem: null, period: "Last 28 days", sample: "6 vs 5 posts" });
    expect(ok.sides.map((s) => s.label)).toEqual(["This period", "Period before"]);
    expect(ok.sides[0].width).toBe(100);
    expect(ok.sides[1].width).toBe(67);
    const bad = compareEvidence(ev({ lift: -50 }));
    expect(bad.liftText).toBeNull();
    expect(bad.problem).toBe(DISAGREE_TEXT);
    expect(directionAgrees({ value: 800, baseline: 1200, lift: -33 })).toBe(true);
    expect(directionAgrees({ value: 800, baseline: 1200, lift: 33 })).toBe(false);
    expect(directionAgrees({ value: 800, baseline: 800, lift: 0 })).toBe(true);
    expect(directionAgrees({ value: 800, baseline: 800, lift: 12 })).toBe(false);
    expect(directionOf(1, 2)).toBe("down");
    expect(observedLift(1200, 800)).toBe(50);
    expect(observedLift(1200, 0)).toBeNull();
  });
  test("a side that was not reported is named, its track is empty, and no difference is claimed; a real zero stays a number", () => {
    const c = compareEvidence(ev({ baseline: null as unknown as number }));
    expect(c.sides[1]).toMatchObject({ value: null, text: NOT_REPORTED, width: 0 });
    expect(c.liftText).toBeNull();
    expect(c.problem).toBe(MISSING_TEXT);
    expect(c.direction).toBeNull();
    expect(comparisonLabel(c)).toContain(MISSING_TEXT);
    const z = compareEvidence(ev({ baseline: 0, lift: 100 }));
    expect(z.sides[1].value).toBe(0);
    expect(z.sides[1].text).not.toBe(NOT_REPORTED);
    expect(z.liftText).toBe("+100%");
    const out = html(createElement(CompareBars, { c }));
    expect(out).toContain(NOT_REPORTED);
    expect(out).not.toContain("+50%");
  });
  test("samples: confidence is twice the thinner side, exactly as before; a side under five posts is a small sample", () => {
    for (const [a, b] of [[6, 100], [12, 12], [2, 40], [0, 9]] as const) expect(confidenceFromSides(a, b)).toBe(confidenceOf(Math.min(a, b) * 2));
    expect(THIN_SIDE).toBe(5);
    expect(isThin(4, 30)).toBe(true);
    expect(isThin(5, 5)).toBe(false);
    expect(compareEvidence(ev({ n: 3 })).thin).toBe(true);
    expect(html(createElement(CompareBars, { c: compareEvidence(ev({ n: 3 })), confidence: "low" }))).toContain("Small sample");
  });
  test("personal cards name their own sides and write the gap apart, since it is measured from the better side", () => {
    expect(sideLabels(ev({ sides: ["Weekend", "Weekday"] }))).toEqual(["Weekend", "Weekday"]);
    expect(sideLabels(ev({ unit: "index" }))).toEqual(["These posts", "Your usual"]);
    const c = compareEvidence(ev({ sides: ["Without a hook", "With a hook"], value: 900, baseline: 600, lift: 50 }), { apart: true });
    expect(c.liftText).toBe("50% apart");
    expect(c.sides[0].label).toBe("Without a hook");
    expect(comparisonLabel(c)).toBe("Views: Without a hook 900 over 6 posts, With a hook 600 over 5 posts. 50% apart.");
  });
  test("chart helpers: diverging bars by sign and size, range bars on one scale, coverage counts a silent platform without zeroing it", () => {
    expect(divergingSize(40, 80)).toEqual({ side: "up", size: 50 });
    expect(divergingSize(-80, 80)).toEqual({ side: "down", size: 100 });
    expect(divergingSize(0, 80)).toEqual({ side: "flat", size: 0 });
    expect(divergingSize(1, 1000).size).toBe(4);
    expect(rangeBar({ low: 900, high: 2400, predicted: 1500 }, 2400)).toEqual({ from: 37.5, to: 100, mark: 62.5 });
    expect(rangeBar({ low: null, high: 2400, predicted: 1500 }, 2400)).toBeNull();
    expect(rangeBar({ low: 3, high: 2, predicted: 2 }, 10)).toBeNull();
    const cov = coverageOf([group(), group({ format: "image", n: 4 }), group({ platform: "tiktok", status: "unavailable", n: 5 })]);
    expect(cov).toMatchObject({ measured: 10, unmeasured: 5, total: 15 });
    expect(cov.platforms).toEqual([{ platform: "instagram", posts: 10, measured: true }, { platform: "tiktok", posts: 5, measured: false }]);
  });
  test("no card words a cause: the regex catches the usual claims, and every Intelligence and Profile Review file is clean", () => {
    for (const s of ["Hooks cause more views", "this drives reach", "will grow your audience", "led to more saves", "guaranteed"]) expect(hasCausalWording(s)).toBe(true);
    for (const s of ["Posts with a hook had a higher median", "40% apart", "against the period before"]) expect(hasCausalWording(s)).toBe(false);
    const files = ["IntelligenceView", "SectionNav", "ScopePicker", "GrowthOverview", "SummaryCards", "ModelLearning", "NextContentRecommendations", "PersonalRecommendations", "PatternBars", "BestPerformingContent", "PersonalBaselines", "WeeklyReport", "bits"].map((f) => `components/intelligence/${f}.tsx`);
    for (const f of [...files, "components/intelligence/hub-core.ts", "lib/intelligence/evidence-core.ts"]) {
      const s = read(f).replace(/CAUSAL_RE = .*$/m, "");
      const strings = s.match(/"[^"\n]{12,}"|`[^`\n]{12,}`|>[^<>{}\n]{12,}</g) ?? [];
      for (const t of strings) expect(t, `${f}: ${t}`).not.toMatch(CAUSAL_RE);
    }
  });
});

describe("R1618 tabs", () => {
  test("five tabs in the spec's order; ?tab= opens one, Overview is the default and left out of the address", () => {
    expect(SECTIONS.map((s) => s.tab)).toEqual(["overview", "recommendations", "patterns", "baselines", "weekly"]);
    expect(DEFAULT_TAB).toBe("overview");
    expect(tabFromParam("patterns")).toBe("patterns");
    expect(tabFromParam("nope")).toBe("overview");
    expect(tabFromParam(undefined)).toBe("overview");
    expect(sectionOfTab("baselines")).toBe("intel-sec-baselines");
    expect(pageQuery(28, { kind: "all" })).toBe("");
    expect(pageQuery(28, { kind: "all" }, "overview")).toBe("");
    expect(pageQuery(7, { kind: "platform", platform: "youtube" }, "weekly")).toBe("?days=7&platform=youtube&tab=weekly");
  });
  test("a #card link opens its tab and that card; a section link its tab; anything else nothing", () => {
    for (const id of FOLD_IDS) expect(FOLD_TAB[id], id).toBeDefined();
    expect(tabForHash("#intel-baselines", true)).toEqual({ tab: "baselines", fold: "intel-baselines" });
    expect(tabForHash("#intel-best", true)).toEqual({ tab: "patterns", fold: "intel-best" });
    expect(tabForHash("#intel-sec-weekly", false)).toEqual({ tab: "weekly", fold: null });
    expect(tabForHash("#elsewhere", true)).toBeNull();
    expect(tabForHash("", true)).toBeNull();
  });
  test("the view: real tabs over panels that stay mounted, the address follows, a hash opens the tab", () => {
    const view = read("components/intelligence/IntelligenceView.tsx");
    const nav = read("components/intelligence/SectionNav.tsx");
    expect(nav).toContain('role="tablist"');
    expect(nav).toContain('role="tab"');
    expect(nav).toContain("aria-selected={on}");
    expect(nav).toContain("tabIndex={on ? 0 : -1}");
    expect(nav).toContain("rovingIndex(e.key");
    expect(nav).toContain("transition-[transform,width] duration-nav ease-swap motion-reduce:transition-none");
    expect(nav).toContain("min-h-11");
    expect(nav).toContain("sticky");
    expect(nav).toContain("scrollPageTo(");
    expect(view).toContain('role="tabpanel"');
    expect(view).toContain('hidden={!on}');
    expect(view).toContain('on ? "grid" : "hidden"');
    expect(view).toContain("pageQuery(days, scope, tab)");
    expect(view).toContain("tabForHash(window.location.hash, personalOn.current)");
    expect(view).toContain("<SectionNav tab={tab} onTab={setTab} ready={!!data} />");
    expect(view).toContain("initialTab = DEFAULT_TAB");
    expect(view).not.toContain("Outlly Intelligence</p>");
    // the name starts with the words on screen (WCAG 2.5.3), so a voice user can say "Judged by"
    expect(view).toContain('label="Judged by"');
    expect(view).toContain("<BestPerformingContent formats={data.formats} info={data.postInfo} />");
    const page = read("app/(studio)/intelligence/page.tsx");
    expect(page).toContain("initialTab={tabFromParam(search.tab)}");
    expect(page).toContain("avatar: p.avatar ?? null");
  });
  test("the phone header is compact: one status band with icon actions, scope and objective share a row, the window spans the next", () => {
    const view = read("components/intelligence/IntelligenceView.tsx");
    const head = view.slice(view.indexOf("<header"), view.indexOf("</header>"));
    // last analysis, model state, Refresh and settings in one wrapping band; the text column takes the free width
    expect(head).toContain('data-testid="intel-status" className="flex w-full flex-wrap items-center gap-2 sm:w-auto"');
    expect(head).toContain("min-w-0 flex-1 flex-col items-start gap-0.5");
    expect(head).toContain("max-sm:bg-transparent max-sm:p-0 max-sm:font-medium max-sm:shadow-none");
    // controls in DOM order scope, objective, window, so the phone rows read and tab the same way
    const at = (s: string) => head.indexOf(s);
    expect(at("<ScopePicker value={scope}")).toBeGreaterThan(-1);
    expect(at("<SelectMenu")).toBeGreaterThan(at("<ScopePicker value={scope}"));
    expect(at('aria-label="Time window"')).toBeGreaterThan(at("<SelectMenu"));
    expect(head).toContain('<span className="text-muted-foreground max-sm:hidden">Judged by </span>');
    expect(head).toContain('<Target className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true"');
    expect(head).toContain('className={cn(seg, "max-sm:w-full")}');
    expect(head).toContain('"max-sm:flex-1 max-sm:justify-center"');
    // Refresh is its icon on a phone, the word kept for screen readers, still a 44px target; a refusal takes its own row
    const r = read("components/intelligence/RefreshButton.tsx");
    expect(r).toContain('<span className="max-sm:sr-only">{spinning ? "Refreshing" : "Refresh"}</span>');
    expect(r).toContain("min-h-11 min-w-11");
    expect(r).toContain('className="basis-full text-[13px] text-destructive sm:max-w-sm" role="alert"');
    expect(r).not.toContain("inline-flex flex-wrap items-center gap-2");
  });
  test("the scope picker is the studio's one account picker, with photos and a disabled-looking unknown scope", () => {
    const profiles: ScopeProfile[] = [
      { id: "ig1", platform: "instagram", name: "Cafe", avatar: "/a.jpg" },
      { id: "ig2", platform: "instagram", name: "Cafe two" },
      { id: "yt1", platform: "youtube", name: "Cafe TV" },
    ];
    const g = scopePickerGroups({ kind: "all" }, profiles)!;
    const opts = g.flatMap((x) => x.options);
    expect(opts[0]).toMatchObject({ id: "all", kind: "all", sub: "3 accounts" });
    expect(opts.find((o) => o.id === "account:ig1")).toMatchObject({ kind: "profile", label: "Cafe", avatar: "/a.jpg", platform: "instagram", sub: "Instagram" });
    expect(opts.find((o) => o.id === "platform:instagram")).toMatchObject({ kind: "platform", sub: "2 accounts" });
    const stranger = scopePickerGroups({ kind: "account", id: "zz" }, profiles)!.flatMap((x) => x.options);
    expect(stranger.find((o) => o.id === "account:zz")).toMatchObject({ sub: "Not available" });
    const picker = read("components/intelligence/ScopePicker.tsx");
    expect(picker).toContain('from "@/components/shared/ScopePicker"');
    expect(picker).toContain("id !== current && onChange(scopeFromValue(id, profiles))");
  });
});

describe("R1618 cards", () => {
  test("the primary action is routed by the trait the card is about", () => {
    expect(primaryLabel({ rule: "personal:trait:hasHook+:instagram|instagram||" })).toBe("Draft one with a hook");
    expect(primaryLabel({ rule: "personal:trait:hasHook-:instagram|instagram||" })).toBe("Draft one without a scripted hook");
    expect(primaryLabel({ rule: "personal:trait:weekend+:youtube|youtube||" })).toBe("Plan one for a weekend");
    expect(primaryLabel({ rule: "personal:trait:unknown+:x" })).toBe(CREATE_LABEL);
    expect(primaryLabel({ rule: "personal:format:instagram|instagram|carousel|", nextAction: { label: "Plan a carousel" } })).toBe("Plan a carousel");
    expect(primaryLabel({ rule: "format_trend|instagram|video|" })).toBe(CREATE_LABEL);
    expect(primaryLabel({})).toBe(CREATE_LABEL);
    const props = (o: Partial<RecActionsViewProps> = {}): RecActionsViewProps => ({ id: "r1", status: "open", confirming: false, feedbackGiven: false, pending: false, error: null, thanks: false, note: "", noting: false, onMove: () => {}, onAskReject: () => {}, onCancelReject: () => {}, onNote: () => {}, onToggleNote: () => {}, onFeedback: () => {}, ...o });
    expect(html(createElement(RecActionsView, props({ createLabel: "Draft one with a hook" })))).toContain(">Draft one with a hook<");
    expect(html(createElement(RecActionsView, props()))).toContain(">Create from this<");
    for (const f of ["NextContentRecommendations", "PersonalRecommendations"]) {
      const s = read(`components/intelligence/${f}.tsx`);
      expect(s, f).toContain("createLabel={primaryLabel(r)}");
      expect(s, f).toContain("<CompareBars c={c} confidence={r.confidence}");
      expect(s, f).toContain("aria-expanded={why}");
    }
    expect(read("components/intelligence/PersonalRecommendations.tsx")).toContain("compareEvidence(r.evidence, { apart: true })");
  });
  test("traits diverge from a centre line, strongest first, with a small-sample flag", () => {
    const tr = traitBars("instagram", [
      { trait: "hasHook", label: "a hook", metric: "views", withMedian: 900, withoutMedian: 600, nWith: 8, nWithout: 9, liftPct: 50 },
      { trait: "weekend", label: "a weekend slot", metric: "views", withMedian: 500, withoutMedian: 1000, nWith: 3, nWithout: 20, liftPct: -50 },
      { trait: "manyTags", label: "5 or more hashtags", metric: "views", withMedian: 700, withoutMedian: 640, nWith: 10, nWithout: 10, liftPct: 9 },
    ])!;
    expect(tr.diverging).toBe(true);
    // A row whose percentage disagrees with its two medians is left out, never drawn on the wrong side.
    expect(traitBars("instagram", [{ trait: "x", label: "x", metric: "views", withMedian: 500, withoutMedian: 900, nWith: 8, nWithout: 8, liftPct: 40 }])).toBeNull();
    expect(traitBars("instagram", [{ trait: "x", label: "x", metric: "views", withMedian: 0, withoutMedian: 0, nWith: 8, nWithout: 8, liftPct: 33 }])).toBeNull();
    expect(tr.title).toBe("Views with and without each trait on Instagram");
    expect(tr.bars.map((b) => [b.key, b.direction, b.width, !!b.thin])).toEqual([["hasHook", "up", 100, false], ["weekend", "down", 100, true], ["manyTags", "up", 18, false]]);
    const p: PlatformPredictions = { platform: "instagram", level: "personal", measured: 12, lifts: [{ trait: "hasHook", label: "a hook", metric: "views", withMedian: 900, withoutMedian: 600, nWith: 3, nWithout: 9, liftPct: 50 }], accuracy: null, accuracyWords: "", byFormat: [] };
    const out = html(createElement(PatternBars, { data: overview(), personal: true, predictions: [p] }));
    expect(out).toContain("Higher without");
    expect(out).toContain("Higher with");
    expect(out).toContain("Small sample");
    expect(out).toContain("left-1/2");
  });
  test("baselines: one scale per platform, the estimate marked on the usual range", () => {
    const p: PlatformPredictions = { platform: "instagram", level: "personal", measured: 12, lifts: [], accuracy: null, accuracyWords: "", byFormat: [{ format: "video", n: 12, level: "personal", predicted: 1500, low: 900, high: 2400, confidence: "high", explanation: "x" }, { format: "image", n: 6, level: "personal", predicted: 300, low: 100, high: 600, confidence: "medium", explanation: "y" }] };
    const cards = baselineCards([p], null);
    expect(cards[0].bar).toEqual({ from: 37.5, to: 100, mark: 62.5 });
    expect(cards[1].bar).toEqual({ from: 4.2, to: 25, mark: 12.5 });
    expect(read("components/intelligence/PersonalBaselines.tsx")).toContain("{c.bar && (");
  });
  test("the overview bento: posts, the two periods as bars, coverage with a silent platform named, confidence, objective, history", () => {
    expect(postsPair(overview())).toMatchObject({ now: 10, before: 14, widths: [71, 100] });
    expect(postsPair(overview({ posts: 0, postsAnalyzed: 0 })).widths).toEqual([0, 0]);
    // A capped read (newest first) undercounts the period before: no bar for it, and the card says so.
    expect(postsPair({ ...overview(), postsCapped: true })).toMatchObject({ capped: true, widths: [100, 0] });
    expect(read("components/intelligence/GrowthOverview.tsx")).toContain('pair.capped ? "Not fully counted"');
    const out = html(createElement(GrowthOverview, { data: overview({ formats: [group(), group({ platform: "tiktok", status: "unavailable", n: 4 })] }), objectiveLabel: "Engagement" }));
    for (const s of ["Posts in this period", "This period and the one before", "Posts with numbers", "Confidence", "Judged by", "History", "6</span> of 10 posts can be compared", "4 posts, no per-post numbers", "14 posts"]) expect(out, s).toContain(s);
    expect(out).not.toMatch(DASH);
  });
  test("the best content gallery: the post's cover and title when the read has them, its platform mark and a plain title when not", () => {
    const formats = [group({ top: [{ id: "t-aaaaaa1", value: 2000 }, { id: "t-bbbbbb2", value: 900 }] })];
    const out = html(createElement(BestPerformingContent, { formats, info: { "t-aaaaaa1": { title: "Five breakfast ideas", thumb: "/api/media/1/thumb", url: "https://example.com/p/1" } } }));
    expect(out).toContain('src="/api/media/1/thumb"');
    expect(out).toContain("Five breakfast ideas");
    expect(out).toContain('href="https://example.com/p/1"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain("Untitled post");
    expect(out).not.toContain("bbbbb2");
    expect(html(createElement(BestPerformingContent, { formats }))).toContain("Untitled post");
    // Only an https link is followed.
    expect(safeUrl("https://example.com/p/1")).toBe("https://example.com/p/1");
    for (const u of ["javascript:alert(1)", "http://example.com/p", "/relative", "", null, 7]) expect(safeUrl(u)).toBeNull();
    expect(html(createElement(BestPerformingContent, { formats, info: { "t-aaaaaa1": { title: "x", thumb: null, url: "javascript:alert(1)" } } }))).not.toContain("javascript:");
  });
  test("the weekly report opens on its counts as tiles", () => {
    const out = html(createElement(WeeklyReport, { data: overview(), savedObjective: null }));
    for (const s of ["Posts this period", "Posts analysed", "Ahead of before", "Behind before"]) expect(out).toContain(s);
  });
});

describe("R1618 Profile Review", () => {
  const review = read("components/analytics/ProfileReview.tsx");
  test("a compact score overview and score cards that each say how they are worked out", () => {
    expect(review).toContain("<ScoreRing score={r?.score ?? null} size={112} />");
    expect(review).toContain('<InfoNote label="How this is calculated" className="mt-0.5">{pillarMethod(p.key)}</InfoNote>');
    expect(review).toContain('<li key={p.key} className="min-w-0 rounded-2xl bg-secondary/50 p-3.5">');
    expect(review).not.toContain("ai-kicker");
    expect(review).not.toMatch(/\{a\.impact\}|high impact/i);
    for (const k of ["reach", "engagement", "consistency", "growth", "content"] as PillarKey[]) {
      const m = pillarMethod(k);
      expect(m, k).toMatch(/It carries \d+% of the overall score/);
      expect(m, k).not.toMatch(DASH);
      expect(hasCausalWording(m), k).toBe(false);
    }
    expect(pillarMethod("reach")).toContain("25%");
    expect(pillarMethod("growth")).toContain("15%");
  });
});

describe("R1618 house rules", () => {
  test("no dashes, no emoji, no transition-all, no scroll boxes; the pure files stay pure", () => {
    const files = ["IntelligenceView", "SectionNav", "ScopePicker", "GrowthOverview", "ModelLearning", "NextContentRecommendations", "PersonalRecommendations", "PatternBars", "BestPerformingContent", "PersonalBaselines", "WeeklyReport", "bits", "RecActions"].map((f) => read(`components/intelligence/${f}.tsx`));
    for (const s of [...files, read("components/analytics/ProfileReview.tsx")]) {
      expect(s).not.toMatch(DASH);
      expect(s).not.toMatch(EMOJI);
      expect(s).not.toContain("transition-all");
      expect(s).not.toContain("active:scale-");
    }
    for (const s of files) expect(s).not.toContain("overflow-y-auto");
    for (const p of ["lib/intelligence/evidence-core.ts", "components/intelligence/hub-core.ts", "lib/live/review-core.ts"]) {
      const s = read(p);
      expect(s, p).not.toContain('"use client"');
      expect(s, p).not.toContain("Date.now");
      expect(s, p).not.toMatch(/\bwindow\.[a-z]/);
      expect(s, p).not.toMatch(DASH);
    }
  });
});
