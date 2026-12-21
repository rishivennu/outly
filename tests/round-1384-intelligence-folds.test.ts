/**
 * R1384: Content Intelligence folds. Every section is a collapsible card with a one-line summary worked out from the
 * data on screen (components/intelligence/fold-core.ts), smart defaults per read, Expand all and Collapse all, and
 * proxy objectives worded as signals. Pure lines are tested with sample data, the card is rendered both ways, and
 * the wiring is pinned in source.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MIN_SAMPLE, type Evidence, type FormatGroup, type Objective, type Signal, type TopicInsight } from "../lib/intelligence/core";
import {
  FOLD_IDS, FOLD_LOADING, proxyNoun, attentionLine, baselinesLine, bestLine, defaultFolds, foldFromHash, foldOpen, formatsLine, isActionable, nextLine,
  overviewLine, personalLine, platformsLine, setAllFolds, toggleFold, topicsLine, upgradeLine, weeklyLine, workingLine, type FoldLine,
} from "../components/intelligence/fold-core";
import { FoldProvider } from "../components/intelligence/Fold";
import { Card } from "../components/intelligence/bits";
import type { Overview, StoredRecommendation } from "../components/intelligence/types";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

const evidence = (o: Partial<Evidence> = {}): Evidence => ({ metric: "views", value: 1200, baseline: 800, unit: "count", lift: 50, n: 6, baselineN: 5, period: "Last 28 days", ...o });
const signal = (o: Partial<Signal> = {}): Signal => ({
  id: "format:instagram:video:views",
  kind: "format_trend",
  direction: "up",
  title: "Instagram videos are ahead",
  platform: "instagram",
  format: "video",
  topic: null,
  evidence: evidence(),
  confidence: "medium",
  postsAnalyzed: 11,
  examples: [],
  ...o,
});
const group = (o: Partial<FormatGroup> = {}): FormatGroup => ({
  platform: "instagram",
  format: "video",
  n: 6,
  status: "ok",
  primary: "views",
  metrics: [],
  engagementRate: 4.5,
  postShare: 50,
  viewShare: 60,
  top: [{ id: "t-aaaaaa1", value: 2000 }],
  ...o,
});
const rec = (status: string, title = "Make another carousel"): StoredRecommendation => ({ id: `r-${status}`, status, title } as unknown as StoredRecommendation);
const overview = (o: Partial<Overview> = {}): Overview => ({
  period: { from: "2026-10-23", to: "2026-11-20", label: "Last 28 days", days: 28 },
  previous: { from: "2026-09-25", to: "2026-10-23", label: "The 28 days before", days: 28 },
  objective: "engagement",
  posts: 10,
  postsAnalyzed: 20,
  formats: [],
  topics: [],
  working: [],
  attention: [],
  recommendations: [],
  recommendationsReason: null,
  postsCapped: false,
  generatedAt: "2026-11-20T00:00:00.000Z",
  ...o,
});

const PROXIES: Objective[] = ["traffic", "leads", "sales"];
/** A proxy line may name its proxy ("as sales proxy signals"); with that taken out, nothing may read as a measured outcome. */
function honestProxy(line: string) {
  expect(line).not.toMatch(/conversion|confirmed|purchase|revenue|sold|bought/i);
  expect(line.replace(/(traffic|leads|sales) proxy signals?/g, "")).not.toMatch(/\b(sales?|leads?|clicks?|traffic)\b/i);
}
const noDashes = (l: FoldLine) => {
  expect(l.summary).not.toMatch(/[\u2013\u2014]/);
  if (l.status) expect(l.status).not.toMatch(/[\u2013\u2014]/);
};

describe("R1384 smart defaults", () => {
  test("only the overview starts open when there is nothing to act on", () => {
    const d = defaultFolds(overview());
    expect(Object.keys(d)).toEqual([...FOLD_IDS]);
    for (const id of FOLD_IDS) expect(d[id], id).toBe(id === "intel-overview");
  });
  test("what needs attention and the next recommendations open only with something actionable", () => {
    const d = defaultFolds(overview({ attention: [signal({ direction: "down", evidence: evidence({ lift: -40 }) })], recommendations: [rec("open")] }));
    expect(d["intel-attention"]).toBe(true);
    expect(d["intel-next"]).toBe(true);
    expect(d["intel-working"]).toBe(false);
    expect(d["intel-weekly"]).toBe(false);
    expect(defaultFolds(overview({ recommendations: [rec("done"), rec("rejected"), rec("expired")] }))["intel-next"]).toBe(false);
    for (const s of ["open", "saved", "edited", "accepted"]) expect(isActionable(s), s).toBe(true);
    for (const s of ["done", "rejected", "expired", "nonsense"]) expect(isActionable(s), s).toBe(false);
  });
  test("too few posts never opens a big empty section", () => {
    const d = defaultFolds(overview({ posts: MIN_SAMPLE - 1, attention: [signal({ direction: "down" })], recommendations: [rec("open")] }));
    expect(d["intel-attention"]).toBe(false);
    expect(d["intel-next"]).toBe(false);
    expect(d["intel-overview"]).toBe(true);
  });
});

describe("R1384 one rule across objectives and windows", () => {
  test("new defaults apply, except to a card the creator toggled in this visit", () => {
    const first = defaultFolds(overview({ attention: [signal({ direction: "down" })] }));
    let choice = toggleFold({}, first, "intel-working");
    expect(foldOpen(choice, first, "intel-working")).toBe(true);
    // Another objective with nothing behind: attention follows the new default, the toggled card keeps its choice.
    const next = defaultFolds(overview({ objective: "awareness" }));
    expect(foldOpen(choice, next, "intel-attention")).toBe(false);
    expect(foldOpen(choice, next, "intel-working")).toBe(true);
    choice = toggleFold(choice, next, "intel-working");
    expect(foldOpen(choice, next, "intel-working")).toBe(false);
  });
  test("expand all and collapse all set every card, present or not", () => {
    const d = defaultFolds(overview());
    const all = setAllFolds({}, true);
    for (const id of FOLD_IDS) expect(foldOpen(all, d, id)).toBe(true);
    const none = setAllFolds(all, false);
    for (const id of FOLD_IDS) expect(foldOpen(none, d, id)).toBe(false);
    // One card can still open on its own after that.
    expect(foldOpen(toggleFold(none, d, "intel-topics"), d, "intel-topics")).toBe(true);
    expect(foldOpen(toggleFold(none, d, "intel-topics"), d, "intel-formats")).toBe(false);
  });
  test("a deep link opens its card, and the personal cards map to the upgrade card when locked", () => {
    expect(foldFromHash("#intel-baselines", true)).toBe("intel-baselines");
    expect(foldFromHash("#intel-personal", false)).toBe("intel-upgrade");
    expect(foldFromHash("#intel-weekly", false)).toBe("intel-weekly");
    expect(foldFromHash("#elsewhere", true)).toBeNull();
    expect(foldFromHash("", true)).toBeNull();
  });
});

describe("R1384 summaries say what the data supports, per objective", () => {
  test("Awareness leads with reach and visibility metrics", () => {
    const o = overviewLine(overview({ objective: "awareness", posts: 12 }));
    expect(o.summary).toBe("Last 28 days: 12 posts, judged on views, reach, impressions and shares.");
    expect(o.status).toBe("High confidence");
    const w = workingLine([signal({ evidence: evidence({ metric: "reach", lift: 42.4 }) })]);
    expect(w).toEqual({ summary: "Instagram video: reach up 42% on the period before.", status: "1 signal" });
    expect(bestLine([group({ primary: "views", top: [{ id: "p1", value: 12500 }] })]).summary).toBe("Top Instagram video post: 13K views.");
    expect(formatsLine([group(), group({ format: "carousel", status: "insufficient", primary: null })], "awareness").summary).toBe("1 of 2 platform and format groups have enough posts to rank, by views.");
  });
  test("Engagement names the strongest engagement rate inside one platform", () => {
    expect(overviewLine(overview({ posts: 4 })).summary).toBe("Last 28 days: 4 posts, judged on engagement rate, comments, likes, shares and saves.");
    const formats = [group({ engagementRate: 3.1, n: 5 }), group({ format: "carousel", engagementRate: 5.2, n: 4, primary: "engagementRate" }), group({ platform: "youtube", engagementRate: 9, n: 3 })];
    const f = formatsLine(formats, "engagement");
    expect(f.summary).toBe("On Instagram, carousel has the highest median engagement rate (5.20%).");
    expect(f.status).toBe("3 of 3 ranked");
    const a = attentionLine([signal({ direction: "down", evidence: evidence({ metric: "comments", lift: -30 }) }), signal({ id: "b", direction: "down", evidence: evidence({ lift: -60 }), platform: "youtube" })]);
    expect(a).toEqual({ summary: "YouTube video: views down 60% on the period before.", status: "2 to review" });
    expect(bestLine([group({ primary: "comments", top: [{ id: "p1", value: 17 }] })]).summary).toBe("Top Instagram video post: 17 comments.");
    expect(bestLine([group({ primary: "engagementRate", top: [{ id: "p1", value: 6.25 }] })]).summary).toBe("Top Instagram video post: 6.25% engagement rate.");
  });
  test("Community keeps its own metrics", () => {
    expect(overviewLine(overview({ objective: "community" })).summary).toBe("Last 28 days: 10 posts, judged on comments, shares, saves and likes.");
  });
  test("a topic signal is against your usual posts, not the period before", () => {
    expect(workingLine([signal({ kind: "topic_lift", topic: "Recipes", evidence: evidence({ unit: "index", metric: "comments", lift: 36 }) })]).summary).toBe("Recipes posts: comments up 36% vs your usual posts.");
  });
  test("proxy objectives are signals, said once on the overview, never measured clicks, leads or sales", () => {
    for (const objective of PROXIES) {
      expect(proxyNoun(objective)).toMatch(/ proxy$/);
      const head = overviewLine(overview({ objective }));
      expect(head.summary).toContain(`as ${proxyNoun(objective)} signals`);
      const rest = [
        workingLine([signal({ evidence: evidence({ metric: "saves" }) })]),
        attentionLine([signal({ direction: "down", evidence: evidence({ metric: "comments", lift: -25 }) })]),
        formatsLine([group({ primary: "saves" })], objective),
        bestLine([group({ primary: "saves", top: [{ id: "p", value: 30 }] })]),
      ];
      for (const l of [head, ...rest]) {
        honestProxy(l.summary);
        noDashes(l);
      }
      // R1384 review: the proxy explanation is not repeated on every folded card.
      for (const l of rest) expect(l.summary).not.toContain("proxy");
    }
    expect(overviewLine(overview({ objective: "sales" })).summary).toBe("Last 28 days: 10 posts, judged on saves, comments and shares as sales proxy signals.");
    expect(overviewLine(overview({ objective: "leads" })).summary).toBe("Last 28 days: 10 posts, judged on comments, saves and shares as leads proxy signals.");
    expect(workingLine([signal({ evidence: evidence({ metric: "shares", lift: 25 }) })]).summary).toBe("Instagram video: shares up 25% on the period before.");
    // Derived from OBJECTIVE_METRICS: the direct objectives carry no proxy wording.
    for (const objective of ["awareness", "engagement", "community"] as Objective[]) {
      expect(proxyNoun(objective)).toBeNull();
      expect(overviewLine(overview({ objective })).summary).not.toContain("proxy");
    }
  });
  test("missing data gives a short availability line, never a made-up number", () => {
    const empty = [
      overviewLine(overview({ posts: 1 })),
      workingLine([]),
      attentionLine([]),
      formatsLine([], "engagement"),
      formatsLine([group({ status: "insufficient", primary: null })], "engagement"),
      platformsLine([]),
      bestLine([group({ status: "insufficient", primary: null, top: [] })]),
      nextLine([], null),
      topicsLine([]),
    ];
    for (const l of empty) {
      noDashes(l);
      expect(l.summary.length).toBeLessThan(120);
    }
    expect(empty[0]).toEqual({ summary: `Last 28 days: 1 of the ${MIN_SAMPLE} posts needed to compare.`, status: null });
    expect(empty[1].summary).toBe("Nothing is clearly ahead of the period before yet.");
    expect(empty[1].status).toBeNull();
    expect(empty[2].summary).toBe("Nothing is clearly behind the period before.");
    expect(empty[4].summary).toBe(`No platform and format group has ${MIN_SAMPLE} posts with numbers yet.`);
    expect(empty[6].summary).toBe("No group has enough posts with numbers to rank yet.");
    expect(nextLine([], "Nothing ahead yet.").summary).toBe("Nothing ahead yet.");
  });
  test("platforms, recommendations, topics and the weekly report", () => {
    const p = platformsLine([group({ n: 5 }), group({ format: "carousel", n: 3 }), group({ platform: "tiktok", status: "unavailable", n: 2, primary: null })]);
    expect(p).toEqual({ summary: "Instagram 8 posts, TikTok 2 posts (no per-post numbers).", status: "2 platforms" });
    expect(nextLine([rec("open", "Film a recipe reel"), rec("done")], null)).toEqual({ summary: "First up: Film a recipe reel", status: "1 to act on" });
    expect(nextLine([rec("done", "Old idea")], null).status).toBe("1 idea");
    const t = (o: Partial<TopicInsight>) => ({ topic: "Gear", scored: 2, sufficient: false, lift: null, rank: null, ...o });
    expect(topicsLine([t({})]).summary).toBe(`No topic has ${MIN_SAMPLE} posts with numbers yet (closest: Gear, 2 of ${MIN_SAMPLE}).`);
    expect(topicsLine([t({}), t({ topic: "Recipes", scored: 4, sufficient: true, lift: 36.2, rank: 1 })])).toEqual({ summary: "Recipes: up 36% vs your usual posts of the same platform and format.", status: "1 compared" });
    expect(weeklyLine({ headline: "Steady: nothing moved far enough from the period before to call." }).summary).toContain("Steady");
  });
  test("the personal cards say Loading quietly, then their own line; the locked card shows its upgrade line", () => {
    expect(baselinesLine("loading", null).summary).toBe(FOLD_LOADING);
    expect(baselinesLine("error", null).summary).toContain("did not load");
    expect(baselinesLine("empty", { platforms: [] }).summary).toContain("Nothing measured yet");
    expect(baselinesLine("cold-start", { platforms: [] }).summary).toBe("Your first profile is being built.");
    const mine = { n: 5, prior: null };
    const cohort = { n: 0, prior: { shared: true } };
    const general = { n: 0, prior: { shared: false } };
    expect(baselinesLine(null, { platforms: [{ byFormat: [mine, mine] }, { byFormat: [mine] }, { byFormat: [] }] }).summary).toBe("3 personal benchmarks across 2 platforms.");
    // R1384 review: a cohort prior or general guidance is an estimate, never counted as personal.
    expect(baselinesLine(null, { platforms: [{ byFormat: [mine, mine, cohort] }, { byFormat: [mine, cohort] }] }).summary).toBe("3 personal benchmarks across 2 platforms, plus 2 estimates from creators your size.");
    expect(baselinesLine(null, { platforms: [{ byFormat: [cohort] }, { byFormat: [cohort, general] }] }).summary).toBe("No personal benchmarks yet: 2 estimates from creators your size and 1 general estimate.");
    expect(baselinesLine(null, { platforms: [{ byFormat: [mine] }, { byFormat: [cohort] }] }).summary).toBe("1 personal benchmark across 1 platform, plus 1 estimate from creators your size.");
    expect(personalLine({ data: null, error: null }).summary).toBe(FOLD_LOADING);
    expect(personalLine({ data: null, error: "x" }).summary).toContain("did not load");
    expect(personalLine({ data: { recommendations: [], reason: "Not enough of your own posts yet." }, error: null }).summary).toBe("Not enough of your own posts yet.");
    expect(personalLine({ data: { recommendations: [{ title: "More hooks", status: "open" }], reason: null }, error: null })).toEqual({ summary: "First up: More hooks", status: "1 idea" });
    expect(upgradeLine("Starter").summary).toBe("Not part of Starter. See plans to turn on your baselines and Made for you.");
  });
});

describe("R1384 the folding card", () => {
  const card = (open: boolean) =>
    html(createElement(FoldProvider, { value: { isOpen: () => open, toggle: () => undefined } }, createElement(Card, { id: "intel-x", title: "Format performance", desc: "Long explanation.", summary: "Carousel leads.", status: "2 of 3 ranked" }, createElement("p", null, "Full table"))));
  test("folded: title, one line, status and chevron; the body stays in the DOM but inert", () => {
    const out = card(false);
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain('aria-controls="intel-x-body"');
    expect(out).toContain('id="intel-x-body"');
    expect(out).toContain('inert=""');
    expect(out).toContain("grid-rows-[0fr]");
    expect(out).toContain("Carousel leads.");
    expect(out).toContain("2 of 3 ranked");
    expect(out).toContain("Full table");
    expect(out).toContain('aria-labelledby="intel-x"');
    expect(out).toContain('<button type="button"');
    expect(out).not.toContain("rotate-180");
    // R1384 review: the title names the button, the line and the status describe it, and the status is there once.
    expect(out).toContain('aria-labelledby="intel-x" aria-describedby="intel-x-summary intel-x-status"');
    expect(out).toContain('<span id="intel-x" class="block">Format performance</span>');
    expect(out).toContain('id="intel-x-summary"');
    expect(out.match(/2 of 3 ranked/g)?.length).toBe(1);
  });
  test("a card whose body repeats its line shows the line only while folded", () => {
    const weekly = (open: boolean) =>
      html(createElement(FoldProvider, { value: { isOpen: () => open, toggle: () => undefined } }, createElement(Card, { id: "intel-w", title: "Weekly", summary: "Steady week.", summaryFoldedOnly: true }, createElement("p", null, "Body"))));
    expect(weekly(false)).toContain("Steady week.");
    expect(weekly(false)).toContain('aria-describedby="intel-w-summary"');
    expect(weekly(true)).not.toContain("Steady week.");
    expect(weekly(true)).not.toContain("aria-describedby");
    expect(read("components/intelligence/WeeklyReport.tsx")).toContain("summaryFoldedOnly");
  });
  test("open: the same card with the body live and the chevron turned", () => {
    const out = card(true);
    expect(out).toContain('aria-expanded="true"');
    expect(out).not.toContain("inert");
    expect(out).toContain("grid-rows-[1fr]");
    expect(out).toContain("rotate-180");
    expect(out).toContain("Long explanation.");
  });
  test("outside the view a card is simply open, with no switch", () => {
    const out = html(createElement(Card, { id: "intel-y", title: "Alone", summary: "Hidden line" }, createElement("p", null, "Body")));
    expect(out).toContain('<h2 id="intel-y"');
    expect(out).toContain("Body");
    expect(out).not.toContain("<button");
    expect(out).not.toContain("Hidden line");
  });
});

describe("R1384 wiring and house rules", () => {
  const view = read("components/intelligence/IntelligenceView.tsx");
  const fold = read("components/intelligence/Fold.tsx");
  const core = read("components/intelligence/fold-core.ts");
  test("the view provides the folds, the two global controls and the objective to each section", () => {
    expect(view).toContain("<FoldProvider value={folds}>");
    expect(view).toContain("Expand all");
    expect(view).toContain("Collapse all");
    expect(view).toContain("setAllFolds(c, true)");
    expect(view).toContain("setAllFolds(c, false)");
    expect(view).toContain("defaultFolds(data)");
    expect(view).toContain("<FormatPerformance formats={data.formats} objective={data.objective} />");
    // R1384 review: the hash is applied on mount and on hashchange only, the plan flag read through a ref.
    expect(view).toContain("foldFromHash(window.location.hash, personalOn.current)");
    expect(view).toMatch(/window\.removeEventListener\("hashchange", openHash\);\n  \}, \[\]\);/);
    // The plan gating is untouched.
    expect(view).toContain("{personal.enabled ? (");
    expect(view).toContain("<IntelligenceUpgrade planName={personal.planName} />");
    // Nothing is kept past the visit, so the server HTML and the first render agree.
    expect(view).not.toContain("localStorage");
    expect(fold).not.toContain("localStorage");
  });
  test("every section card passes its summary", () => {
    const files = ["GrowthOverview", "FormatPerformance", "PlatformComparison", "BestPerformingContent", "NextContentRecommendations", "TopicInsights", "PersonalBaselines", "PersonalRecommendations", "IntelligenceUpgrade", "WeeklyReport"];
    for (const f of files) expect(read(`components/intelligence/${f}.tsx`), f).toMatch(/summary=\{line\.summary\}/);
    // R1553: the two signal cards became summary cards; their lines are still workingLine and attentionLine.
    const hub = read("components/intelligence/hub-core.ts");
    expect(hub).toContain("const w = workingLine(o.working);");
    expect(hub).toContain("const a = attentionLine(o.attention);");
  });
  test("smooth, short, reduced-motion safe, keyboard and touch friendly", () => {
    expect(fold).toContain("transition-[grid-template-rows,opacity]");
    expect(fold).toContain("duration-menu");
    expect(fold.match(/motion-reduce:transition-none/g)?.length).toBe(2);
    expect(fold).toContain("min-h-0 overflow-hidden");
    expect(fold).toContain("inert={!open || undefined}");
    expect(fold).toContain("aria-expanded={open}");
    expect(fold).toContain("min-h-11 w-full");
    expect(fold).toContain("focus-visible:outline");
    expect(view).toContain("touch:min-h-11");
    for (const s of [view, fold, core, read("components/intelligence/bits.tsx")]) {
      expect(s).not.toContain("transition-all");
      expect(s).not.toMatch(/[\u2013\u2014]/);
      expect(s).not.toMatch(/overflow-y-auto|overflow-y-scroll/);
    }
    expect(core).not.toContain('"use client"');
    expect(core).not.toMatch(/Date\.now|window\./);
  });
});
