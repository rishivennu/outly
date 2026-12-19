/**
 * R1399: less text on the cards, web and app alike. A card keeps one short line; the method sentence behind a number
 * ("medians, not averages", "never added up") moves behind a "How this is counted" tap (components/ui/InfoNote.tsx),
 * and long hints are rewritten short. The facts the honesty rules need stay: every number still names its sample, the
 * level word keeps its full label for screen readers, and the long sentences still reach Pip and the Monday email.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InfoNote } from "../components/ui/InfoNote";
import { Card } from "../components/intelligence/bits";
import { FoldProvider } from "../components/intelligence/Fold";
import { CONFIDENCE_RULE, confidenceNote } from "../components/intelligence/view-core";
import { LEVEL_LABEL, LEVEL_SHORT } from "../lib/intelligence/profile-core";
import { baselineLine, rangeShort, sampleShort, type PulseBaseline } from "../lib/intelligence/pulse-core";
import { personalShort } from "../lib/intelligence/personal-reco-core";
import { EVENT_INFO, CATEGORIES } from "../lib/notify-core";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const base = (o: Partial<PulseBaseline> = {}): PulseBaseline => ({ format: "video", predicted: 212, low: 35, high: 381, n: 6, shared: null, ...o });

describe("R1399 Home pulse: one short line per tile", () => {
  test("the sample in a few words, with every count it leans on", () => {
    expect(sampleShort(base())).toBe("6 posts of yours");
    expect(sampleShort(base({ n: 1 }))).toBe("1 post of yours");
    expect(sampleShort(base({ n: 3, shared: { n: 40, owners: 6 } }))).toBe("3 of yours + 40 from similar creators");
    expect(sampleShort(base({ n: 0, shared: { n: 40, owners: 6 } }))).toBe("40 posts by similar creators");
    expect(sampleShort(base({ n: 0 }))).toBeNull();
    expect(rangeShort(base())).toBe("usually 35 to 381 · 6 posts of yours");
    expect(rangeShort(base({ n: 0 }))).toBe("usually 35 to 381 · sample unknown");
  });
  test("the long sentence is unchanged for Pip and the email", () => {
    expect(baselineLine({ platform: "instagram", level: "blended", measured: 6, top: base(), accuracyWords: null })).toBe("Instagram video: ~212 views (usually 35 to 381), from 6 measured posts of yours.");
  });
  test("every level has a chip word, and the chip keeps the full label", () => {
    for (const k of Object.keys(LEVEL_LABEL) as (keyof typeof LEVEL_LABEL)[]) {
      expect(LEVEL_SHORT[k].length).toBeGreaterThan(0);
      expect(LEVEL_SHORT[k].length).toBeLessThanOrEqual(16);
    }
    const card = read("components/home/IntelligencePulse.tsx");
    expect(card).toContain('title={LEVEL_LABEL[x.level]}');
    expect(card).toContain('<span className="sr-only">{LEVEL_LABEL[x.level]}</span>');
    expect(card).toContain("{rangeShort(x.top)}");
    expect(card).toContain("p.recommendation.reason ?? p.recommendation.why");
    expect(read("app/api/intelligence/pulse/route.ts")).toContain("short: LEVEL_SHORT[p.level]");
    expect(read("lib/intelligence/pulse.ts")).toContain("reason: personalShort(r.evidence)");
  });
  test("the recommendation's reason names the gap and both samples, in the same words as its why", () => {
    const e = { metric: "views", value: 900, baseline: 100, unit: "count", lift: 91, n: 5, baselineN: 3, period: "7 Jun to 3 Dec 2026" } as const;
    expect(personalShort(e)).toBe("Your own pattern: 91% apart on views, 5 posts vs 3");
    expect(personalShort({ ...e, metric: "engagementRate", unit: "percent", n: 1 })).toBe("Your own pattern: 91% apart on engagement rate, 1 post vs 3");
  });
});

describe("R1399 InfoNote: the method behind one tap", () => {
  test("closed by default, a real button with its state, the note hidden until asked for", () => {
    const h = renderToStaticMarkup(createElement(InfoNote, null, "Medians, not averages."));
    expect(h).toContain('type="button"');
    expect(h).toContain('aria-expanded="false"');
    expect(h).toContain("How this is counted");
    expect(h).toContain("min-h-11");
    expect(h).toMatch(/<div id="[^"]+" hidden=""/);
    expect(h).toContain("Medians, not averages.");
    expect(renderToStaticMarkup(createElement(InfoNote, { label: "Why" }, "x"))).toContain("Why");
  });
  test("an intelligence card puts `method` behind the note and keeps `desc` as a line", () => {
    const open = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(FoldProvider, { value: { isOpen: () => true, toggle: () => undefined } }, el));
    const h = open(createElement(Card, { id: "intel-x", title: "Formats", method: "A carousel is not a video." }, createElement("p", null, "Body")));
    expect(h).toContain('aria-expanded="false"');
    expect(h).toContain("A carousel is not a video.");
    expect(h).toMatch(/hidden=""[^>]*>A carousel is not a video\./);
    const d = open(createElement(Card, { id: "intel-y", title: "Weekly", desc: "Steady week." }, createElement("p", null, "Body")));
    expect(d).toContain('<p class="max-w-2xl text-[13px] leading-relaxed text-muted-foreground">Steady week.</p>');
  });
  test("every long method sentence of Content Intelligence moved to `method`", () => {
    for (const f of ["GrowthOverview", "SignalSection", "FormatPerformance", "PlatformComparison", "BestPerformingContent", "TopicInsights", "PersonalBaselines", "NextContentRecommendations", "PersonalRecommendations"]) {
      const s = read(`components/intelligence/${f}.tsx`);
      expect(s).toContain("method=");
      expect(s).not.toMatch(/\bdesc="/);
    }
    expect(read("components/intelligence/WeeklyReport.tsx")).toContain("desc={weeklyReportNote(");
    expect(read("components/intelligence/IntelligenceView.tsx")).toContain('<InfoNote label="How this page works"');
  });
  test("the confidence line is short, the thresholds still reach the overview note and the weekly email", () => {
    expect(confidenceNote(4).text).toBe("Low confidence overall from 4 posts.");
    expect(read("components/intelligence/GrowthOverview.tsx")).toContain("${CONFIDENCE_RULE}");
    expect(read("lib/intelligence/report-core.ts")).toContain("`${confidenceNote(o.posts).text} ${CONFIDENCE_RULE}`");
    expect(CONFIDENCE_RULE).toContain("low under 5 posts, medium under 12 and high from 12");
  });
  test("analytics, the platform dashboard and Profile Review use the note", () => {
    expect(read("components/analytics/AnalyticsView.tsx")).toContain('<InfoNote label="How these totals are counted"');
    const dash = read("components/analytics/PlatformDashboardView.tsx");
    expect(dash).toContain('<InfoNote label="How engagement is counted"');
    expect(dash).toContain('<InfoNote label="Why"');
    expect(read("components/analytics/ProfileReview.tsx")).toContain('<InfoNote label="How the score is worked out"');
  });
});

describe("R1399 short hints", () => {
  test("no notification hint runs past one short line, and none uses a dash", () => {
    for (const e of Object.values(EVENT_INFO)) {
      expect(e.hint.length).toBeLessThanOrEqual(90);
      expect(e.hint).not.toMatch(/[\u2013\u2014]/);
    }
    for (const c of CATEGORIES) for (const n of c.notYet ?? []) expect(n.why.length).toBeLessThanOrEqual(90);
  });
  test("the rewritten page lines", () => {
    expect(read("components/settings/AccountsView.tsx")).toContain("You sign in on each platform&apos;s own page, so we never see your password. Practice accounts do not publish to the platform.");
    expect(read("components/approvals/ApprovalsBoard.tsx")).toContain("Send a review link; your teammate or client approves or asks for changes, no account needed.");
    expect(read("components/content/MediaLibrary.tsx")).toContain("Everything you upload in Create. Pick one to reuse it in a new post.");
    expect(read("components/analytics/LiveStrip.tsx")).toContain("Followers and views straight from each platform. Open an account for its full dashboard."); // R1403 spec line
  });
});

// The Android repo sits beside this one in the working tree only; a clean clone of the web repo skips this block.
const APP = "../../outlly-compose/app/src/main/java/com/outlly/app";
describe.skipIf(!existsSync(new URL(`../${APP}/ui/components/InfoNote.kt`, import.meta.url)))("R1399 the app says the same", () => {
  const app = (p: string) => read(`${APP}/${p}`);
  test("same InfoNote words and the same short pulse lines", () => {
    expect(app("ui/components/InfoNote.kt")).toContain('"How this is counted"');
    const words = app("data/analytics/PulseWords.kt");
    expect(words).toContain('"usually ${num(t.low)} to ${num(t.high)} · ${sampleShort(t) ?: SAMPLE_UNKNOWN}"');
    expect(words).toContain('"${t.n} of yours + ${s.n} from similar creators"');
  });
  test("the app's notification hints match the web's", () => {
    const s = app("ui/settings/SettingsNotificationsScreen.kt");
    for (const k of ["new_message", "new_comment", "payment_failed", "partner_update"] as const) expect(s).toContain(`"${EVENT_INFO[k].hint}"`);
  });
});
