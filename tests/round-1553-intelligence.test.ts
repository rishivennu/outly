/**
 * R1553 (12-21): the Content Intelligence hub. Three scopes (all, one platform, one account) parsed in one place and
 * honoured by the overview route; the section nav and its links; the three summary cards; Model learning rows with
 * no made-up percentage; the pattern bars that hide a dimension without enough posts; compact baseline cards; the
 * weekly editorial; Dismiss and Helpful / Not helpful on a recommendation; "Help improve Outlly AI" in a settings
 * Sheet. Pure helpers are tested with sample data, components are rendered, the wiring is pinned in source.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Evidence, FormatGroup, Signal, TopicInsight } from "../lib/intelligence/core";
import { NO_ACCOUNT, parseScope, platformAccountIds, sameScope, scopeParams } from "../lib/intelligence/scope-core";
import { weeklyIntelligence } from "../lib/intelligence/report-core";
import {
  ALL_ACCOUNTS_NOTE, ALL_VALUE, SECTIONS, TRAITS_ALL_ACCOUNTS_NOTE, agoText, baselineCards, coverageText, differenceText, formatBars, hiddenDimensions, learningChip, learningRows, pageQuery,
  pickerGroups, requestGate, rovingIndex, sameChoice, scopeAvailable, scopeFromValue, scopeGroups, scopeLabel, scopeValue, sectionHref, unavailableText, summaryCards, topicBars, traitBars, weeklyEditorial, type LearningStatus, type PlatformPredictions, type ScopeProfile,
} from "../components/intelligence/hub-core";
import { overviewUrl } from "../components/intelligence/view-core";
import { FOLD_IDS, defaultFolds } from "../components/intelligence/fold-core";
import { RecActionsView, feedbackPayload, type RecActionsViewProps } from "../components/intelligence/RecActions";
import { SummaryCards } from "../components/intelligence/SummaryCards";
import { PatternBars } from "../components/intelligence/PatternBars";
import { ModelLearning } from "../components/intelligence/ModelLearning";
import { WeeklyReport } from "../components/intelligence/WeeklyReport";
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
const group = (o: Partial<FormatGroup> = {}): FormatGroup => ({ platform: "instagram", format: "video", n: 6, status: "ok", primary: "views", metrics: [], engagementRate: 4.5, postShare: 50, viewShare: 60, top: [{ id: "t-aaaaaa1", value: 2000 }], ...o });
const topic = (o: Partial<TopicInsight> = {}): TopicInsight => ({ topic: "Recipes", n: 6, scored: 6, metrics: [], engagementRate: 5, postShare: 30, lift: 40, metric: "views", confidence: "medium", sufficient: true, rank: 1, platform: "instagram", format: "video", ...o }) as TopicInsight;
const rec = (o: Partial<StoredRecommendation> = {}): StoredRecommendation =>
  ({ id: "rec1", status: "open", title: "Make another Instagram video", concept: "A 30 second recipe video", why: "Videos are ahead of the period before.", evidence: evidence(), confidence: "medium", postsAnalyzed: 11, period: "Last 28 days", platform: "instagram", format: "video", feedback: null, ...o }) as unknown as StoredRecommendation;
const overview = (o: Partial<Overview> = {}): Overview =>
  ({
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
  }) as Overview;
const profiles: ScopeProfile[] = [
  { id: "ig1", platform: "instagram", name: "Cafe" },
  { id: "ig2", platform: "instagram", name: "Cafe two" },
  { id: "yt1", platform: "youtube", name: "Cafe TV" },
];
const DASH = /[\u2013\u2014]/;
const EMOJI = /\p{Extended_Pictographic}/u;

describe("R1553 scopes", () => {
  test("parseScope: one account wins, a platform must be real, a malformed account reads empty, never all", () => {
    expect(parseScope({ account: "ig1", platform: "youtube" })).toEqual({ kind: "account", id: "ig1" });
    expect(parseScope({ platform: "youtube" })).toEqual({ kind: "platform", platform: "youtube" });
    expect(parseScope({ platform: "myspace" })).toEqual({ kind: "all" });
    expect(parseScope({ account: "x".repeat(65) })).toEqual({ kind: "account", id: "" });
    expect(parseScope({ account: "../etc" })).toEqual({ kind: "account", id: "" });
    expect(parseScope({ account: "../etc", platform: "youtube" })).toEqual({ kind: "account", id: "" });
    expect(parseScope({ account: "" })).toEqual({ kind: "all" });
    expect(parseScope({})).toEqual({ kind: "all" });
  });
  test("a malformed account travels as a value that parses malformed again, so the API and a reload read it empty", () => {
    const bad = parseScope({ account: "<script>" });
    expect(scopeParams(bad)).toEqual({ account: NO_ACCOUNT });
    expect(parseScope({ account: NO_ACCOUNT })).toEqual(bad);
    expect(pageQuery(28, bad)).toBe(`?${new URLSearchParams({ account: NO_ACCOUNT })}`);
    expect(parseScope({ account: new URLSearchParams(pageQuery(28, bad)).get("account") })).toEqual(bad);
    expect(scopeAvailable(bad, profiles)).toBe(false);
    expect(scopeFromValue(scopeValue(bad), profiles)).toEqual({ kind: "all" });
    const view = read("components/intelligence/IntelligenceView.tsx");
    expect(view).toContain('s.kind === "account" ? accountParam(s.id) : null');
  });
  test("a scope this person cannot see keeps its own label, as a disabled choice over the empty read", () => {
    const stranger = parseScope({ account: "stranger" });
    expect(scopeAvailable(stranger, profiles)).toBe(false);
    expect(scopeAvailable({ kind: "account", id: "ig1" }, profiles)).toBe(true);
    expect(scopeAvailable({ kind: "platform", platform: "tiktok" }, profiles)).toBe(false);
    expect(scopeAvailable({ kind: "all" }, [])).toBe(true);
    expect(scopeLabel(stranger, profiles)).toBe("Account not available");
    expect(scopeLabel({ kind: "platform", platform: "tiktok" }, profiles)).toBe("No TikTok account available");
    const g = pickerGroups(stranger, profiles)!;
    const opts = g.flatMap((x) => x.options);
    const picked = opts.find((o) => o.value === scopeValue(stranger))!;
    expect(picked).toEqual({ value: "account:stranger", label: "Account not available", disabled: true });
    expect(opts.filter((o) => o.value === scopeValue(stranger))).toHaveLength(1);
    expect(pickerGroups({ kind: "account", id: "ig1" }, profiles)).toEqual(scopeGroups(profiles));
    expect(unavailableText(stranger)).toContain("not one you can see");
    for (const s of [unavailableText(stranger), unavailableText({ kind: "platform", platform: "tiktok" })]) expect(s).not.toMatch(DASH);
    const picker = read("components/intelligence/ScopePicker.tsx");
    expect(picker).toContain("pickerGroups(value, profiles)");
    expect(picker).toContain("disabled={o.disabled}");
    expect(picker).toContain("value={scopeValue(value)}");
  });
  test("a platform scope is exactly that platform's visible accounts, and none is an empty read", () => {
    expect(platformAccountIds(profiles, "instagram")).toEqual(["ig1", "ig2"]);
    expect(platformAccountIds(profiles, "tiktok")).toEqual([]);
    expect(scopeParams({ kind: "platform", platform: "youtube" })).toEqual({ platform: "youtube" });
    expect(sameScope({ kind: "all" }, parseScope({ platform: "nope" }))).toBe(true);
  });
  test("the picker groups, values and labels; a value for an account not listed reads as all", () => {
    const g = scopeGroups(profiles)!;
    expect(g.map((x) => x.label)).toEqual(["Everything", "One platform", "One account"]);
    expect(g[0].options[0]).toEqual({ value: ALL_VALUE, label: "All accounts" });
    expect(g[1].options.map((o) => o.value)).toEqual(["platform:instagram", "platform:youtube"]);
    expect(scopeGroups(profiles.slice(0, 1))).toBeNull();
    expect(scopeFromValue("account:yt1", profiles)).toEqual({ kind: "account", id: "yt1" });
    expect(scopeFromValue("account:stranger", profiles)).toEqual({ kind: "all" });
    expect(scopeFromValue("platform:tiktok", profiles)).toEqual({ kind: "all" });
    expect(scopeValue({ kind: "platform", platform: "instagram" })).toBe("platform:instagram");
    expect(scopeLabel({ kind: "platform", platform: "instagram" }, profiles)).toBe("All Instagram accounts");
    expect(scopeLabel({ kind: "account", id: "yt1" }, profiles)).toBe("Cafe TV (YouTube)");
  });
  test("the page query and the API url carry the scope and the window", () => {
    expect(pageQuery(28, { kind: "all" })).toBe("");
    expect(pageQuery(7, { kind: "platform", platform: "youtube" })).toBe("?days=7&platform=youtube");
    expect(pageQuery(90, { kind: "account", id: "ig1" })).toBe("?days=90&account=ig1");
    expect(overviewUrl(28, null, null, null, "youtube")).toBe("/api/intelligence/overview?days=28&platform=youtube");
    expect(overviewUrl(28, null, "ig1", null, "youtube")).toBe("/api/intelligence/overview?days=28&account=ig1");
  });
  test("the route and the page resolve accounts through intelligenceAccounts, member scoped", () => {
    const route = read("app/api/intelligence/overview/route.ts");
    expect(route).toContain("intelligenceAccounts(user, parseScope(");
    expect(route).toContain("BAD_PLATFORM");
    const scope = read("lib/intelligence/scope.ts");
    expect(scope).toContain('import "server-only"');
    expect(scope).toContain("listProfiles(user.id, user.scope)");
    expect(scope).toContain("analyticsScope(user, null)");
    expect(scope).toContain("? [scope.id] : []");
    const page = read("app/(studio)/intelligence/page.tsx");
    expect(page).toContain("intelligenceAccounts(user, scope)");
    expect(page).toContain("parseScope({ account: search.account, platform: search.platform })");
    expect(page).not.toContain("analyticsScope");
    expect(read("lib/intelligence/scope-core.ts")).not.toMatch(/server-only|prisma|from "\.\.\/db"/);
  });
});

describe("R1553 nav, time and summary cards", () => {
  test("five sections in the spec's order; a link keeps the query", () => {
    expect(SECTIONS.map((s) => s.label)).toEqual(["Overview", "Recommendations", "Content patterns", "Personal baselines", "Weekly report"]);
    expect(sectionHref("?days=7&account=ig1", "intel-sec-recs")).toBe("?days=7&account=ig1#intel-sec-recs");
  });
  test("agoText words a time, and an unknown time is null", () => {
    const now = Date.parse("2026-11-20T12:00:00Z");
    expect(agoText("2026-11-20T11:59:40Z", now)).toBe("just now");
    expect(agoText("2026-11-20T11:48:00Z", now)).toBe("12 min ago");
    expect(agoText("2026-11-20T09:00:00Z", now)).toBe("3 h ago");
    expect(agoText("2026-11-18T12:00:00Z", now)).toBe("2 days ago");
    expect(agoText(null, now)).toBeNull();
    expect(agoText("nope", now)).toBeNull();
  });
  test("three cards; the third leads with the first idea still open, else the engine's reason", () => {
    const o = overview({ working: [signal()], attention: [], recommendations: [rec({ status: "done", title: "Old" }), rec({ id: "r2", title: "Try a carousel" })] });
    const cards = summaryCards(o);
    expect(cards.map((c) => c.title)).toEqual(["What's working", "What needs improvement", "What to try next"]);
    expect(cards.map((c) => c.id)).toEqual(["intel-working", "intel-attention", "intel-try"]);
    expect(cards[2].headline).toBe("Try a carousel");
    expect(cards[2].status).toBe("1 to act on");
    expect(summaryCards(overview({ recommendationsReason: "Nothing is ahead yet." }))[2].headline).toBe("Nothing is ahead yet.");
    for (const c of cards) expect(`${c.headline} ${c.rule}`).not.toMatch(DASH);
    for (const id of ["intel-working", "intel-attention", "intel-try", "intel-learning", "intel-patterns"]) expect(FOLD_IDS as readonly string[]).toContain(id);
    expect(defaultFolds(o)["intel-try"]).toBe(false);
  });
  test("the cards render folded explanations that Expand all reaches, with evidence and confidence", () => {
    const out = html(createElement(SummaryCards, { data: overview({ working: [signal()] }) }));
    expect(out.match(/aria-expanded="false"/g)?.length).toBe(3);
    expect(out).toContain("Why we say this");
    expect(out).toContain("Instagram videos are ahead");
    expect(out).toContain("from 11");
    expect(out).toContain("inert");
    expect(differenceText(evidence())).toBe("Up 50% views");
  });
});

describe("R1553 model learning, patterns, baselines, weekly", () => {
  const status: LearningStatus = { levels: [{ platform: "instagram", level: "personal", postsTotal: 40, postsMeasured: 30 }, { platform: "youtube", level: "general", postsTotal: 2, postsMeasured: 0 }], featureRows: 42, measuredRows: 30, lastComputedAt: "2026-11-20T00:00:00.000Z", lastLearningAt: null, snapshots: 3, coldStart: false };
  test("the rows are counts and words, never a percentage, and say what the free plan does not have", () => {
    const o = overview({ formats: [group(), group({ platform: "x", format: "text", status: "unavailable", engagementRate: null })], working: [signal()] });
    const free = learningRows(o, { personal: false, status: null, maxDays: 90 });
    expect(free.map((r) => r.label)).toEqual(["Posts analysed", "History available", "Patterns found", "Confidence", "Coverage", "Last model update"]);
    expect(free.find((r) => r.key === "model")!.value).toContain("part of paid plans");
    expect(free.find((r) => r.key === "history")!.value).toContain("90 days of history");
    const paid = learningRows(o, { personal: true, status, maxDays: Infinity });
    expect(paid.find((r) => r.key === "measured")!.value).toBe("30 of 42 posts have numbers to learn from.");
    expect(paid.find((r) => r.key === "model")!.at).toBe(status.lastComputedAt);
    for (const r of [...free, ...paid]) {
      expect(r.value).not.toMatch(/\d%/);
      expect(r.value).not.toMatch(DASH);
    }
    expect(coverageText(o.formats)).toContain("do");
    expect(learningChip(status, true)).toBe("Model: personal on 1 of 2 platforms");
    expect(learningChip(status, false)).toBeNull();
    expect(learningChip({ ...status, levels: [], coldStart: true }, true)).toBe("Model: learning your content");
  });
  test("Model learning renders no relative time on the server", () => {
    const out = html(createElement(ModelLearning, { data: overview(), personal: false, status: null, failed: false, maxDays: 28, now: null }));
    expect(out).toContain("Model learning");
    expect(out).not.toContain("ago");
  });
  test("bars: topics on a usual-is-100 scale, formats per platform only, traits with and without", () => {
    const t = topicBars([topic(), topic({ topic: "Travel", lift: -20 }), topic({ topic: "Thin", sufficient: false, lift: null })])!;
    expect(t.bars.map((b) => b.label)).toEqual(["Recipes", "Travel"]);
    expect(t.bars[0].width).toBe(100);
    expect(t.marker).toBe(71);
    expect(t.bars[1].direction).toBe("down");
    expect(topicBars([topic({ sufficient: false })])).toBeNull();
    const f = formatBars([group(), group({ format: "image", engagementRate: 9 }), group({ platform: "youtube", format: "video" })]);
    expect(f.map((g) => g.key)).toEqual(["formats:instagram"]);
    expect(f[0].bars.map((b) => b.key)).toEqual(["image", "video"]);
    expect(f[0].bars[1].width).toBe(50);
    const tr = traitBars("instagram", [{ trait: "hasHook", label: "a hook", metric: "views", withMedian: 900, withoutMedian: 600, nWith: 8, nWithout: 9, liftPct: 50 }])!;
    expect(tr.title).toBe("What moved your views on Instagram");
    expect(tr.bars[0].value).toBe("+50%");
    expect(traitBars("instagram", [])).toBeNull();
    expect(hiddenDimensions(overview())).toHaveLength(2);
  });
  test("PatternBars hides what it cannot show and says so", () => {
    const out = html(createElement(PatternBars, { data: overview({ topics: [topic()] }), personal: false, predictions: null }));
    expect(out).toContain("Topics and categories");
    expect(out).toContain("Formats: no platform has two formats");
    expect(out).toContain("personal layer of paid plans");
    expect(out).not.toMatch(DASH);
  });
  test("baseline cards: typical views, engagement and trend from the read on screen, a gap said in words", () => {
    const p: PlatformPredictions = { platform: "instagram", level: "personal", measured: 12, lifts: [], accuracy: null, accuracyWords: "", byFormat: [{ format: "video", n: 12, level: "personal", predicted: 1500, low: 900, high: 2400, confidence: "high", explanation: "From your 12 videos." }, { format: "image", n: 0, level: "blended", predicted: 300, low: 100, high: 500, confidence: "low", explanation: "Cohort.", prior: { shared: true, n: 40, owners: 9 } }] };
    const cards = baselineCards([p], overview({ formats: [group()], working: [signal()] }));
    expect(cards[0]).toMatchObject({ views: "~1,500", range: "usually 900 to 2,400", posts: "12 of your posts", trend: "Up 50% views on the period before", trendDirection: "up" });
    expect(cards[0].engagement).toContain("median, last 28 days");
    expect(cards[1].engagement).toBe("No image posts in last 28 days");
    expect(cards[1]).toMatchObject({ confidenceN: 40, confidenceOf: "cohort posts" });
    expect(baselineCards([p], null)[0].engagement).toBe("Not read yet");
  });
  test("the weekly editorial comes from the same report as the email, and only this week is shown", () => {
    const o = overview({ working: [signal()], formats: [group()], recommendations: [rec()] });
    const w = weeklyIntelligence(o);
    const e = weeklyEditorial(w, o.formats);
    expect(e.summary).toBe(w.headline);
    expect(e.improvement?.title).toBe(w.movers[0]?.title);
    const out = html(createElement(WeeklyReport, { data: o, savedObjective: null }));
    expect(out).toContain("Weekly intelligence report");
    expect(out).not.toMatch(/Previous reports|Last week&#x27;s report/);
  });
});

describe("R1553 actions and settings", () => {
  const props = (o: Partial<RecActionsViewProps> = {}): RecActionsViewProps => ({ id: "rec1", status: "open", confirming: false, feedbackGiven: false, pending: false, error: null, thanks: false, note: "", noting: false, onMove: () => {}, onAskReject: () => {}, onCancelReject: () => {}, onNote: () => {}, onToggleNote: () => {}, onFeedback: () => {}, ...o });
  test("No note sends no note, and closing the field drops what was typed", () => {
    expect(feedbackPayload(true, "  too long  ", true)).toEqual({ helpful: true, note: "too long" });
    expect(feedbackPayload(false, "typed then closed", false)).toEqual({ helpful: false, note: null });
    expect(feedbackPayload(true, "   ", true)).toEqual({ helpful: true, note: null });
    expect(html(createElement(RecActionsView, props({ noting: true })))).toMatch(/aria-expanded="true"[^>]*>No note</);
    const src = read("components/intelligence/RecActions.tsx");
    expect(src).toContain('send("feedback", feedbackPayload(helpful, note, noting))');
    expect(src).toContain('if (noting) setNote("");');
  });
  test("Dismiss, Helpful and Not helpful, with the note behind Add a note", () => {
    const out = html(createElement(RecActionsView, props()));
    for (const l of ["Create from this", "Save for later", "Dismiss", "Helpful", "Not helpful", "Add a note"]) expect(out).toContain(`>${l}<`);
    expect(out).toMatch(/aria-expanded="false"[^>]*>Add a note</);
    expect(html(createElement(RecActionsView, props({ confirming: true })))).toContain(">Yes, dismiss<");
  });
  test("the recommendation card is compact with its reasons behind Why this recommendation?", () => {
    const src = read("components/intelligence/NextContentRecommendations.tsx");
    expect(src).toContain("Why this recommendation?");
    expect(src).toContain("aria-expanded={why}");
    expect(src).toContain("<PlatformOrb");
    expect(src).toContain("differenceText(r.evidence)");
  });
  test("Help improve Outlly AI lives in the settings Sheet, not on the cards", () => {
    const set = read("components/intelligence/IntelligenceSettings.tsx");
    expect(set).toContain('import { Sheet } from "@/components/shared/Sheet"');
    expect(set).toContain("<SharingRow />");
    expect(set).toContain('href="/settings?tab=privacy"');
    for (const f of ["PersonalBaselines", "IntelligenceUpgrade"]) expect(read(`components/intelligence/${f}.tsx`)).not.toContain("SharingRow");
    expect(read("components/intelligence/IntelligenceView.tsx")).toContain("<IntelligenceSettings open={settings}");
    expect(read("components/settings/AiConsentCard.tsx")).toContain("SharingRow");
  });
  test("Refresh posts to the engine only with the personal layer", () => {
    const r = read("components/intelligence/RefreshButton.tsx");
    expect(r).toContain('if (personal) await api("/api/intelligence/refresh", { method: "POST" });');
    expect(read("components/intelligence/useLearningStatus.ts")).toContain("if (!personal) return;");
  });
});

describe("R1553 wiring and house rules", () => {
  const view = read("components/intelligence/IntelligenceView.tsx");
  const files = ["IntelligenceView", "SectionNav", "ScopePicker", "SummaryCards", "ModelLearning", "PatternBars", "PersonalBaselines", "NextContentRecommendations", "WeeklyReport", "IntelligenceSettings", "RefreshButton", "RecActions"].map((f) => read(`components/intelligence/${f}.tsx`));
  const pure = [read("components/intelligence/hub-core.ts"), read("lib/intelligence/scope-core.ts")];
  test("the sections in order, each with its nav id and scroll margin", () => {
    let at = -1;
    for (const s of SECTIONS) {
      const i = view.indexOf(`<Section id="${s.id}">`);
      expect(i, s.id).toBeGreaterThan(at);
      at = i;
    }
    expect(view).toContain("scroll-mt-28");
    expect(view).toContain("<SectionNav search={search} ready={!!data} />");
    expect(view).toContain("window.history.replaceState(");
    const nav = read("components/intelligence/SectionNav.tsx");
    expect(nav).toContain("scrollPageTo(");
    expect(nav).toContain('"location"');
    expect(nav).toContain("}, [ready]);");
    expect(nav).toContain("sticky");
  });
  test("the header: subtitle, scope, last analysis, model state, Refresh, settings", () => {
    expect(view).toContain("Here&apos;s what your content is telling us.");
    expect(view).toContain("<ScopePicker value={scope}");
    expect(view).toContain("Last analysis {analysed}");
    expect(view).toContain("learningChip(learning.status, personal.enabled)");
    expect(view).toContain("<RefreshButton");
    expect(view).toContain('aria-label="Intelligence settings"');
  });
  test("no dashes, no emoji, no transition-all, no scroll boxes; the pure files stay pure", () => {
    for (const s of [...files, ...pure]) {
      expect(s).not.toMatch(DASH);
      expect(s).not.toMatch(EMOJI);
      expect(s).not.toContain("transition-all");
    }
    for (const s of files) expect(s).not.toContain("overflow-y-auto");
    for (const s of pure) {
      expect(s).not.toContain('"use client"');
      expect(s).not.toContain("Date.now");
      expect(s).not.toMatch(/\bwindow\.[a-z]/);
    }
    expect(existsSync("components/intelligence/SignalSection.tsx")).toBe(false);
  });
});

describe("R1553 fixes: stale reads, failed switches, all-accounts notes, keys, headings", () => {
  const view = read("components/intelligence/IntelligenceView.tsx");
  test("a slower older read never lands over a newer choice", async () => {
    const gate = requestGate();
    const landed: string[] = [];
    const read1 = (label: string, ms: number) => {
      const my = gate.next();
      return new Promise<void>((done) => setTimeout(() => {
        if (gate.isLatest(my)) landed.push(label);
        done();
      }, ms));
    };
    await Promise.all([read1("A (slow, first)", 30), read1("B (fast, newest)", 5)]);
    expect(landed).toEqual(["B (fast, newest)"]);
    expect(view).toContain("const my = gate.current.next();");
    expect(view.match(/if \(!gate\.current\.isLatest\(my\)\) return;/g)).toHaveLength(2);
    expect(view).toContain("if (gate.current.isLatest(my)) setLoading(false);");
  });
  test("the adopted flag is only set when the read really changes the objective on screen", () => {
    expect(view).toContain("if (r.objective !== objectiveRef.current) {");
    expect(view).not.toContain("if (r.objective !== o) adopted.current = true;");
  });
  test("a failed switch puts the last good choice back, so a label never sits over another read", () => {
    const a = { days: 28, objective: "engagement", client: "", scope: { kind: "all" as const } };
    expect(sameChoice(a, { ...a })).toBe(true);
    expect(sameChoice(a, { ...a, scope: { kind: "account", id: "ig1" } })).toBe(false);
    expect(sameChoice(a, { ...a, days: 7 })).toBe(false);
    expect(view).toContain("good.current = { days: d, objective: r.objective, client: c, scope: s };");
    expect(view).toContain("if (!sameChoice(g, { days: d, objective: o, client: c, scope: s })) {");
    for (const s of ["setDays(g.days);", "setObjective(g.objective);", "setClient(g.client);", "setScope(g.scope);"]) expect(view).toContain(s);
    expect(view).toContain("went back to the last read that loaded");
  });
  test("baselines and trait bars say they use all accounts whenever the pick is narrower", () => {
    expect(view).toContain('const narrowed = scope.kind !== "all" ||');
    expect(view).toContain("allAccountsNote={narrowed}");
    expect(read("components/intelligence/PersonalBaselines.tsx")).toContain("{allAccountsNote && <p");
    const p: PlatformPredictions = { platform: "instagram", level: "personal", measured: 12, byFormat: [], accuracy: null, accuracyWords: "", lifts: [{ trait: "hasHook", label: "a hook", metric: "views", withMedian: 900, withoutMedian: 600, nWith: 8, nWithout: 9, liftPct: 50 }] };
    const on = html(createElement(PatternBars, { data: overview(), personal: true, predictions: [p], allAccountsNote: true }));
    expect(on).toContain(TRAITS_ALL_ACCOUNTS_NOTE);
    expect(html(createElement(PatternBars, { data: overview(), personal: true, predictions: [p] }))).not.toContain(TRAITS_ALL_ACCOUNTS_NOTE);
    expect(ALL_ACCOUNTS_NOTE).toContain("Baselines use all your accounts");
    for (const s of [ALL_ACCOUNTS_NOTE, TRAITS_ALL_ACCOUNTS_NOTE]) expect(s).not.toMatch(DASH);
  });
  test("arrow keys move the radiogroups, with one radio in the tab order", () => {
    expect(rovingIndex("ArrowRight", 0, 3)).toBe(1);
    expect(rovingIndex("ArrowRight", 2, 3)).toBe(0);
    expect(rovingIndex("ArrowLeft", 0, 3)).toBe(2);
    expect(rovingIndex("ArrowUp", 1, 3)).toBe(0);
    expect(rovingIndex("Home", 2, 3)).toBe(0);
    expect(rovingIndex("End", 0, 3)).toBe(2);
    expect(rovingIndex("Enter", 0, 3)).toBeNull();
    expect(view.match(/onKeyDown=\{onRadioKeys\}/g)).toHaveLength(2);
    expect(view.match(/tabIndex=\{/g)!.length).toBeGreaterThanOrEqual(2);
  });
  test("one heading outline: section h2, card h3, card parts h4", () => {
    expect(read("components/intelligence/Fold.tsx")).toContain('<h3 className="text-lg font-semibold tracking-tight">');
    expect(read("components/intelligence/SummaryCards.tsx")).toContain("<h3 id={card.id}");
    expect(view).toContain('<h3 id="intel-empty"');
    for (const f of ["NextContentRecommendations", "PersonalBaselines", "WeeklyReport", "TopicInsights", "PersonalRecommendations", "PlatformComparison"]) expect(read(`components/intelligence/${f}.tsx`)).not.toContain("<h3");
  });
});
