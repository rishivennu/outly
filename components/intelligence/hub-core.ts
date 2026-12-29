/**
 * R1553: the pure half of the Intelligence hub: the section nav, the scope picker's choices, the page URL, the three
 * summary cards, the model learning rows, the pattern bars, the baseline cards and the weekly editorial. Every line
 * comes from a read already on screen; a missing number says why, never 0, and nothing is added across platforms.
 */
import { MIN_SAMPLE } from "@/lib/intelligence/core";
import { METRIC_LABEL, formatMetric, type MetricKey } from "@/lib/insights/post-core";
import { LEVEL_LABEL, type Level, type Lift } from "@/lib/intelligence/profile-core";
import { accountParam, parseScope, sameScope, type IntelScope } from "@/lib/intelligence/scope-core";
import { directionAgrees, divergingSize, isNum, isThin, rangeBar } from "@/lib/intelligence/evidence-core";
import type { ScopeGroup as PickerGroup, ScopeOption as PickerOption } from "@/lib/scope-core";
import type { WeeklyIntelligence } from "@/lib/intelligence/report-core";
import { attentionLine, bestLine, foldFromHash, isActionable, workingLine, type FoldId } from "./fold-core";
import { byPlatform, confidenceNote, engagementCell, formatLabel, hasEnoughPosts, liftWord, platformLabel } from "./view-core";
import type { Confidence, Evidence, FormatGroup, Overview, Signal, StoredRecommendation, TopicInsight } from "./types";

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
const list = (xs: readonly string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/* ------------------------------------------------------------------ section nav */

export const SECTIONS = [
  { id: "intel-sec-overview", tab: "overview", label: "Overview" },
  { id: "intel-sec-recs", tab: "recommendations", label: "Recommendations" },
  { id: "intel-sec-patterns", tab: "patterns", label: "Content patterns" },
  { id: "intel-sec-baselines", tab: "baselines", label: "Personal baselines" },
  { id: "intel-sec-weekly", tab: "weekly", label: "Weekly report" },
] as const;
export type SectionId = (typeof SECTIONS)[number]["id"];

/* ------------------------------------------------------------------ tabs (R1618) */

/** R1618: the five sections are tabs; ?tab= opens one, Overview is the default and is left out of the address. */
export type TabKey = (typeof SECTIONS)[number]["tab"];
export const DEFAULT_TAB: TabKey = "overview";
export const isTabKey = (x: unknown): x is TabKey => SECTIONS.some((s) => s.tab === x);
export const tabFromParam = (v: unknown): TabKey => (isTabKey(v) ? v : DEFAULT_TAB);
export const sectionOfTab = (t: TabKey): SectionId => (SECTIONS.find((s) => s.tab === t) ?? SECTIONS[0]).id;

/** The tab that holds each card, so a #intel-* link (home, Pip, the weekly email) opens its tab, then the card. */
export const FOLD_TAB: Record<FoldId, TabKey> = {
  "intel-overview": "overview",
  "intel-working": "overview",
  "intel-attention": "overview",
  "intel-try": "overview",
  "intel-learning": "overview",
  "intel-next": "recommendations",
  "intel-personal": "recommendations",
  "intel-patterns": "patterns",
  "intel-formats": "patterns",
  "intel-platforms": "patterns",
  "intel-best": "patterns",
  "intel-topics": "patterns",
  "intel-baselines": "baselines",
  "intel-upgrade": "baselines",
  "intel-weekly": "weekly",
};

/** A hash to the tab it opens: a section id opens its tab, a card id its tab and that card. Null for anything else. */
export function tabForHash(hash: string, personal: boolean): { tab: TabKey; fold: FoldId | null } | null {
  const id = hash.replace(/^#/, "");
  const sec = SECTIONS.find((s) => s.id === id);
  if (sec) return { tab: sec.tab, fold: null };
  const fold = foldFromHash(hash, personal);
  return fold ? { tab: FOLD_TAB[fold], fold } : null;
}

/** The link a nav item points at: the page's own query (account, platform, window) kept, only the hash changes. */
export const sectionHref = (search: string, id: string) => `${search}#${id}`;

/* ------------------------------------------------------------------ scope */

export interface ScopeProfile {
  id: string;
  platform: string;
  name: string;
  /** R1618: the profile photo the picker shows, when the platform gave one. */
  avatar?: string | null;
}
export interface ScopeOption {
  value: string;
  label: string;
  disabled?: boolean;
}
export interface ScopeGroup {
  label: string;
  options: ScopeOption[];
}

export const ALL_VALUE = "all";
export const scopeValue = (s: IntelScope) => (s.kind === "all" ? ALL_VALUE : s.kind === "platform" ? `platform:${s.platform}` : `account:${s.id}`);

/** A picker value back to a scope; only a platform or account this person has reads as one, anything else is all. */
export function scopeFromValue(v: string, profiles: readonly ScopeProfile[]): IntelScope {
  const [kind, rest] = [v.slice(0, v.indexOf(":")), v.slice(v.indexOf(":") + 1)];
  if (kind === "platform" && profiles.some((p) => p.platform === rest)) return parseScope({ platform: rest });
  if (kind === "account" && profiles.some((p) => p.id === rest)) return parseScope({ account: rest });
  return { kind: "all" };
}

/** The picker's groups: every account, then each platform with an account, then each account. Null when there is nothing to choose. */
export function scopeGroups(profiles: readonly ScopeProfile[]): ScopeGroup[] | null {
  if (profiles.length < 2) return null;
  const platforms = [...new Set(profiles.map((p) => p.platform))];
  const groups: ScopeGroup[] = [{ label: "Everything", options: [{ value: ALL_VALUE, label: "All accounts" }] }];
  if (platforms.length > 1) groups.push({ label: "One platform", options: platforms.map((p) => ({ value: `platform:${p}`, label: `All ${platformLabel(p)}` })) });
  groups.push({ label: "One account", options: profiles.map((p) => ({ value: `account:${p.id}`, label: `${p.name} (${platformLabel(p.platform)})` })) });
  return groups;
}

/** Whether this person can see what a scope names: a typed or stale link can name an account or platform they cannot. */
export function scopeAvailable(s: IntelScope, profiles: readonly ScopeProfile[]): boolean {
  if (s.kind === "platform") return profiles.some((p) => p.platform === s.platform);
  if (s.kind === "account") return profiles.some((p) => p.id === s.id);
  return true;
}

export function scopeLabel(s: IntelScope, profiles: readonly ScopeProfile[]): string {
  if (!scopeAvailable(s, profiles)) return s.kind === "platform" ? `No ${platformLabel(s.platform)} account available` : "Account not available";
  if (s.kind === "platform") return `All ${platformLabel(s.platform)} accounts`;
  if (s.kind === "account") {
    const p = profiles.find((x) => x.id === s.id);
    return p ? `${p.name} (${platformLabel(p.platform)})` : "Account not available";
  }
  return "All accounts";
}

/** Said under the picker when the scope names nothing this person can see, so the empty read below is explained. */
export const unavailableText = (s: IntelScope) =>
  s.kind === "platform" ? `You have no ${platformLabel(s.platform)} account here, so there is nothing to read.` : "That account is not one you can see, so there is nothing to read.";

/** The picker's groups for the scope on screen: a scope this person cannot see stays selected as a disabled choice, so the label matches the empty read. */
export function pickerGroups(value: IntelScope, profiles: readonly ScopeProfile[]): ScopeGroup[] | null {
  const groups = scopeGroups(profiles);
  if (!groups || scopeAvailable(value, profiles)) return groups;
  const [first, ...rest] = groups;
  return [{ ...first, options: [...first.options, { value: scopeValue(value), label: scopeLabel(value, profiles), disabled: true }] }, ...rest];
}

/**
 * R1618: the same choices in the shape of the studio's one account picker (components/shared/ScopePicker.tsx), so
 * this page opens the same popover as Analytics: photos, platform marks, search once the list is long. A scope this
 * person cannot see stays the current choice, named as not available, and picking it again changes nothing.
 */
export function scopePickerGroups(value: IntelScope, profiles: readonly ScopeProfile[]): PickerGroup[] | null {
  const groups = pickerGroups(value, profiles);
  if (!groups) return null;
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const option = (o: ScopeOption): PickerOption => {
    if (o.value === ALL_VALUE) return { id: o.value, kind: "all", label: o.label, sub: plural(profiles.length, "account") };
    const at = o.value.indexOf(":");
    const kind = o.value.slice(0, at);
    const rest = o.value.slice(at + 1);
    if (kind === "platform") {
      const n = profiles.filter((p) => p.platform === rest).length;
      return { id: o.value, kind: "platform", label: o.label, sub: n ? plural(n, "account") : "Not available", platform: rest };
    }
    const p = byId.get(rest);
    return { id: o.value, kind: "profile", label: p ? p.name : o.label, sub: p ? platformLabel(p.platform) : "Not available", platform: p?.platform ?? null, avatar: p?.avatar ?? null };
  };
  return groups.map((g, i) => ({ id: `scope-${i}`, label: i === 0 ? "" : g.label, options: g.options.map(option) }));
}

/** Baselines and trait lifts come from the predictions read, which covers every account, so a narrower pick says so. */
export const ALL_ACCOUNTS_NOTE = "Baselines use all your accounts. The picker above narrows engagement and trend only.";
export const TRAITS_ALL_ACCOUNTS_NOTE = "Baselines use all your accounts, not only the one picked above.";

/** Only the newest request may land: a slow older read never sits under a newer choice. */
export function requestGate() {
  let n = 0;
  return { next: () => ++n, isLatest: (my: number) => my === n };
}

/** The choice one read was made for; a failed switch goes back to the last one that loaded. */
export interface ReadChoice {
  days: number;
  objective: string | null;
  client: string;
  scope: IntelScope;
}
export const sameChoice = (a: ReadChoice, b: ReadChoice) => a.days === b.days && a.objective === b.objective && a.client === b.client && sameScope(a.scope, b.scope);

/** Arrow keys, Home and End in a radiogroup (roving focus): the index to move to, or null for any other key. */
export function rovingIndex(key: string, at: number, n: number): number | null {
  if (n < 1) return null;
  if (key === "ArrowRight" || key === "ArrowDown") return (at + 1) % n;
  if (key === "ArrowLeft" || key === "ArrowUp") return (at - 1 + n) % n;
  if (key === "Home") return 0;
  if (key === "End") return n - 1;
  return null;
}

/** The page's query for a window, scope and tab: 28 days and Overview are the defaults and are left out. */
export function pageQuery(days: number, scope: IntelScope, tab: TabKey = DEFAULT_TAB): string {
  const q = new URLSearchParams();
  if (days !== 28) q.set("days", String(days));
  if (scope.kind === "account") q.set("account", accountParam(scope.id));
  if (scope.kind === "platform") q.set("platform", scope.platform);
  if (tab !== DEFAULT_TAB) q.set("tab", tab);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/* ------------------------------------------------------------------ time */

/** "just now", "12 min ago", "3 h ago", "2 days ago". Worked out on the client only, so the server HTML never carries a time. */
export function agoText(iso: string | null | undefined, now: number): string | null {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return null;
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return plural(Math.round(h / 24), "day") + " ago";
}

/* ------------------------------------------------------------------ summary cards */

export type SummaryId = "intel-working" | "intel-attention" | "intel-try";
export interface SummaryCard {
  id: SummaryId;
  title: string;
  headline: string;
  status: string | null;
  /** How the card decides, said once under the explanation. */
  rule: string;
}

export const firstActionable = (recs: readonly StoredRecommendation[]) => recs.find((r) => isActionable(r.status)) ?? null;

export function summaryCards(o: Pick<Overview, "working" | "attention" | "recommendations" | "recommendationsReason">): SummaryCard[] {
  const w = workingLine(o.working);
  const a = attentionLine(o.attention);
  const recs: StoredRecommendation[] = Array.isArray(o.recommendations) ? o.recommendations : [];
  const next = firstActionable(recs);
  const open = recs.filter((r) => isActionable(r.status)).length;
  return [
    { id: "intel-working", title: "What's working", headline: w.summary, status: w.status, rule: "A format or topic counts when its median is clearly ahead of the period before, with enough posts on each side." },
    { id: "intel-attention", title: "What needs improvement", headline: a.summary, status: a.status, rule: "The same measurement the other way round: clearly behind the period before, never a guess." },
    {
      id: "intel-try",
      title: "What to try next",
      headline: next ? next.title : (o.recommendationsReason ?? "Nothing to try yet: no format or topic is far enough ahead to build on."),
      status: open ? `${open.toLocaleString("en")} to act on` : null,
      rule: "Built only from measured lifts, strongest first. Each idea carries the numbers it rests on.",
    },
  ];
}

/** R1618: posts in this window against the window before, for the overview's paired bars. */
export interface PostsPair {
  now: number;
  before: number;
  nowLabel: string;
  beforeLabel: string;
  /** Each bar's share of the longer one, 0 to 100. */
  widths: [number, number];
  /** The read hit its post cap (newest first), so the period before is only partly counted and gets no bar. */
  capped: boolean;
}

export function postsPair(o: Pick<Overview, "posts" | "postsAnalyzed" | "period" | "previous"> & { postsCapped?: boolean }): PostsPair {
  const now = Math.max(0, isNum(o.posts) ? o.posts : 0);
  const before = Math.max(0, (isNum(o.postsAnalyzed) ? o.postsAnalyzed : 0) - now);
  const capped = !!o.postsCapped;
  const max = Math.max(now, capped ? 0 : before, 1);
  return { now, before, capped, nowLabel: o.period.label, beforeLabel: o.previous.label, widths: [Math.round((now / max) * 100), capped ? 0 : Math.round((before / max) * 100)] };
}

/** A period label inside a sentence: "The 28 days before" drops its capital, "4 Nov to 1 Dec" keeps its months. */
export const inSentence = (label: string) => label.charAt(0).toLowerCase() + label.slice(1);

/** "Up 40% views": the observed difference a card leads with. */
export const differenceText = (e: Pick<Evidence, "lift" | "metric">) => `${liftWord(e.lift)} ${METRIC_LABEL[e.metric].toLowerCase()}`;

/* ------------------------------------------------------------------ model learning */

export interface LearningStatus {
  levels: { platform: string; level: Level; label?: string; postsTotal: number; postsMeasured: number }[];
  featureRows: number;
  measuredRows: number;
  lastComputedAt: string | null;
  lastLearningAt: string | null;
  snapshots: number;
  thresholds?: { personal: number; blended: number; windowDays: number };
  coldStart?: boolean | null;
}

export interface LearningRow {
  key: string;
  label: string;
  value: string;
  /** A time the client words as "3 h ago" after mount; `value` is then the phrase it ends. */
  at?: string | null;
}

type LearningInput = Pick<Overview, "posts" | "postsAnalyzed" | "period" | "previous" | "formats" | "working" | "attention" | "topics" | "generatedAt">;

/** Platforms that give per-post numbers, and those that do not, among the ones with posts in this window. */
export function coverageText(formats: readonly FormatGroup[]): string {
  const groups = byPlatform([...formats]);
  if (!groups.length) return "No published posts in this window yet.";
  const silent = groups.filter((p) => p.groups.every((g) => g.status === "unavailable")).map((p) => platformLabel(p.platform));
  const loud = groups.filter((p) => !p.groups.every((g) => g.status === "unavailable")).map((p) => platformLabel(p.platform));
  const parts = [loud.length ? `${list(loud)} ${loud.length === 1 ? "reports" : "report"} per-post numbers` : "", silent.length ? `${list(silent)} ${silent.length === 1 ? "does" : "do"} not, so those posts are counted but not compared` : ""].filter(Boolean);
  return `${parts.join("; ")}.`;
}

export function patternsFound(o: Pick<Overview, "working" | "attention" | "topics">): string {
  const up = o.working?.length ?? 0;
  const down = o.attention?.length ?? 0;
  const topics = (o.topics ?? []).filter((t) => t.sufficient).length;
  if (!up && !down && !topics) return "None clear yet.";
  return [up ? `${up.toLocaleString("en")} ahead` : "", down ? `${down.toLocaleString("en")} behind` : "", topics ? `${plural(topics, "topic")} compared` : ""].filter(Boolean).join(", ") + ".";
}

/**
 * The Model learning rows. Without the personal layer (`status` null and `personal` false) the rows say what this
 * read was computed from and that the personal model is part of paid plans; nothing is turned into a percentage.
 */
export function learningRows(o: LearningInput, opts: { personal: boolean; status: LearningStatus | null; maxDays: number }): LearningRow[] {
  const rows: LearningRow[] = [
    { key: "posts", label: "Posts analysed", value: `${plural(o.postsAnalyzed, "post")}: ${o.posts.toLocaleString("en")} in ${inSentence(o.period.label)}, the rest from ${inSentence(o.previous.label)}.` },
    { key: "history", label: "History available", value: `${o.period.label}, compared with ${inSentence(o.previous.label)}.${Number.isFinite(opts.maxDays) ? ` Your plan keeps ${plural(opts.maxDays, "day")} of history.` : ""}` },
    { key: "patterns", label: "Patterns found", value: patternsFound(o) },
    { key: "confidence", label: "Confidence", value: confidenceNote(o.posts).text },
    { key: "coverage", label: "Coverage", value: coverageText(o.formats) },
  ];
  const s = opts.status;
  if (!opts.personal) {
    rows.push({ key: "model", label: "Last model update", value: "The personal model is part of paid plans. These numbers were worked out", at: o.generatedAt });
    return rows;
  }
  if (!s) {
    rows.push({ key: "model", label: "Last model update", value: "Reading your model's status." });
    return rows;
  }
  rows.push({ key: "measured", label: "Posts your model has measured", value: s.featureRows ? `${s.measuredRows.toLocaleString("en")} of ${plural(s.featureRows, "post")} have numbers to learn from.` : "None yet." });
  rows.push({ key: "model", label: "Last model update", value: s.lastComputedAt ? "Your profiles were last rebuilt" : s.coldStart ? "Your first profile is being built." : "Not built yet.", at: s.lastComputedAt ?? undefined });
  if (s.levels.length)
    rows.push({ key: "levels", label: "Personalization", value: s.levels.map((l) => `${platformLabel(l.platform)}: ${LEVEL_LABEL[l.level] ?? l.level} (${l.postsMeasured.toLocaleString("en")} measured)`).join("; ") + "." });
  return rows;
}

/** The short learning word in the header. Null without the personal layer or before the status has loaded. */
export function learningChip(status: LearningStatus | null, personal: boolean): string | null {
  if (!personal || !status) return null;
  if (status.coldStart || !status.levels.length) return "Model: learning your content";
  const personalOn = status.levels.filter((l) => l.level === "personal").length;
  if (personalOn) return `Model: personal on ${personalOn} of ${plural(status.levels.length, "platform")}`;
  return "Model: still learning";
}

/* ------------------------------------------------------------------ pattern bars */

export interface Bar {
  key: string;
  label: string;
  /** 0 to 100, the bar's share of the widest bar in its group. */
  width: number;
  value: string;
  note: string;
  direction: "up" | "down" | "flat";
  /** R1618: a side under THIN_SIDE posts, shown with a small-sample note. */
  thin?: boolean;
}
export interface BarGroup {
  key: string;
  title: string;
  caption: string;
  bars: Bar[];
  /** Where 100 (your usual) sits on the topic scale, 0 to 100; null on a plain scale. */
  marker: number | null;
  /** R1618: bars grow left or right of a centre line, and `width` is a share of the half track. */
  diverging?: boolean;
}

const dir = (lift: number): Bar["direction"] => (lift > 0 ? "up" : lift < 0 ? "down" : "flat");

/** Topics with enough posts, as an index where 100 is your usual post of the same platform and format. */
export function topicBars(topics: readonly TopicInsight[]): BarGroup | null {
  const rows = (Array.isArray(topics) ? ([...topics] as TopicInsight[]) : []).filter((t) => t.sufficient && t.lift !== null);
  if (!rows.length) return null;
  const idx = rows.map((t) => ({ t, i: Math.max(0, 100 + (t.lift as number)) }));
  const max = Math.max(100, ...idx.map((x) => x.i));
  const bars = idx
    .sort((a, b) => b.i - a.i || (a.t.topic < b.t.topic ? -1 : 1))
    .map(({ t, i }) => ({ key: t.topic, label: t.topic, width: Math.round((i / max) * 100), value: liftWord(t.lift as number), note: `${plural(t.scored, "post")} compared`, direction: dir(t.lift as number) }));
  return { key: "topics", title: "Topics and categories", caption: "Against your usual posts of the same platform and format (the line is your usual).", bars, marker: Math.round((100 / max) * 100) };
}

/** One platform's ranked formats by median engagement rate. Never two platforms on one scale. */
export function formatBars(formats: readonly FormatGroup[]): BarGroup[] {
  const out: BarGroup[] = [];
  for (const p of byPlatform([...formats])) {
    const ranked = p.groups.filter((g) => g.status === "ok" && g.engagementRate !== null);
    if (ranked.length < 2) continue;
    const max = Math.max(...ranked.map((g) => g.engagementRate as number));
    out.push({
      key: `formats:${p.platform}`,
      title: `Formats on ${platformLabel(p.platform)}`,
      caption: "Median engagement rate, each format against the others on this platform only.",
      marker: null,
      bars: [...ranked]
        .sort((a, b) => (b.engagementRate as number) - (a.engagementRate as number) || (a.format < b.format ? -1 : 1))
        .map((g) => ({ key: g.format, label: formatLabel(g.format), width: max > 0 ? Math.round(((g.engagementRate as number) / max) * 100) : 0, value: engagementCell(g), note: plural(g.n, "post"), direction: "flat" as const })),
    });
  }
  return out;
}

/** The dimensions that are not shown, and why, so a hidden chart is never mistaken for "nothing happened". */
export function hiddenDimensions(o: Pick<Overview, "topics" | "formats">): string[] {
  const out: string[] = [];
  if (!topicBars(o.topics)) out.push(`Topics: none has ${MIN_SAMPLE} posts with numbers yet.`);
  if (!formatBars(o.formats).length) out.push(`Formats: no platform has two formats with ${MIN_SAMPLE} or more posts with numbers yet.`);
  return out;
}

/**
 * Your traits (caption length, hashtags, video length, posting day and more) on one platform: with against without,
 * as a diverging chart (R1618). Right of the centre line the posts with the trait had the higher median, left the
 * posts without it; the longest bar is the largest gap, strongest first. One platform and one metric per chart.
 */
export function traitBars(platform: string, lifts: readonly Lift[]): BarGroup | null {
  const rows: Lift[] = (Array.isArray(lifts) ? [...lifts] : [])
    // R1618 review: a row whose percentage points the other way from its two medians (or rounds to a tie) is a broken
    // claim, so it is left out rather than drawn on the wrong side.
    .filter((l) => isNum(l.liftPct) && isNum(l.withMedian) && isNum(l.withoutMedian) && directionAgrees({ value: l.withMedian, baseline: l.withoutMedian, lift: l.liftPct }))
    .sort((a, b) => Math.abs(b.liftPct) - Math.abs(a.liftPct) || (a.trait < b.trait ? -1 : a.trait > b.trait ? 1 : 0))
    .slice(0, 6);
  if (!rows.length) return null;
  const maxAbs = Math.max(...rows.map((l) => Math.abs(l.liftPct)), 1);
  return {
    key: `traits:${platform}`,
    title: `${METRIC_LABEL[rows[0].metric]} with and without each trait on ${platformLabel(platform)}`,
    caption: "Right of the line, your posts with the trait had the higher median; left, the posts without it.",
    marker: 50,
    diverging: true,
    bars: rows.map((l) => {
      const d = divergingSize(l.liftPct, maxAbs);
      return {
        key: l.trait,
        label: `With ${l.label}`,
        width: d.size,
        value: `${l.liftPct > 0 ? "+" : ""}${l.liftPct}%`,
        note: `${formatMetric(l.metric, l.withMedian)} over ${plural(l.nWith, "post")} vs ${formatMetric(l.metric, l.withoutMedian)} over ${plural(l.nWithout, "post")} without`,
        direction: d.side,
        thin: isThin(l.nWith, l.nWithout),
      };
    }),
  };
}

/* ------------------------------------------------------------------ personal baselines */

export type FormatBaseline = { format: string; n: number; level: Exclude<Level, "none">; predicted: number; low: number; high: number; confidence: Confidence; explanation: string; prior?: { shared: boolean; n: number; owners: number | null } | null };
export type PlatformPredictions = { platform: string; level: Level; measured: number; byFormat: FormatBaseline[]; lifts: Lift[]; accuracy: { n: number; medianApe: number | null; within: number | null } | null; accuracyWords: string };

export interface BaselineCard {
  key: string;
  platform: string;
  format: string;
  views: string;
  range: string;
  engagement: string;
  posts: string;
  confidence: Confidence;
  confidenceN: number;
  confidenceOf: string | undefined;
  trend: string;
  trendDirection: "up" | "down" | "flat";
  explanation: string;
  /** R1618: the usual range and the estimate on this platform's scale (0 to 100), or null when a number is missing. */
  bar: { from: number; to: number; mark: number } | null;
}

const num = (n: number) => n.toLocaleString("en");

function trendOf(platform: string, format: string, metric: MetricKey | null, signals: readonly Signal[]): { text: string; direction: Bar["direction"] } {
  const s = signals.find((x) => !x.topic && x.platform === platform && x.format === format && (!metric || x.evidence.metric === metric)) ?? signals.find((x) => !x.topic && x.platform === platform && x.format === format);
  if (!s) return { text: "No clear move measured against the period before", direction: "flat" };
  return { text: `${differenceText(s.evidence)} on the period before`, direction: s.direction === "up" ? "up" : "down" };
}

/**
 * One card per platform and format: the typical views from your baselines, and from the overview on screen the
 * median engagement rate and the trend of the same platform and format. A gap says why.
 */
export function baselineCards(platforms: readonly PlatformPredictions[], o: Pick<Overview, "formats" | "working" | "attention" | "period"> | null): BaselineCard[] {
  const signals = o ? [...(o.working ?? []), ...(o.attention ?? [])] : [];
  const out: BaselineCard[] = [];
  for (const p of platforms) {
    // One scale per platform: the widest usual range among its formats. Never two platforms on one scale.
    const max = Math.max(0, ...p.byFormat.map((f) => (isNum(f.high) ? f.high : 0)));
    for (const f of p.byFormat) {
      const g = o?.formats.find((x) => x.platform === p.platform && x.format === f.format);
      const engagement = !o ? "Not read yet" : !g ? `No ${formatLabel(f.format).toLowerCase()} posts in ${inSentence(o.period.label)}` : g.engagementRate !== null ? `${engagementCell(g)} median, ${inSentence(o.period.label)}` : engagementCell(g);
      const cohort = f.n <= 0 && !!f.prior?.shared;
      const t = o ? trendOf(p.platform, f.format, g?.primary ?? null, signals) : { text: "Not read yet", direction: "flat" as const };
      out.push({
        key: `${p.platform}|${f.format}`,
        platform: p.platform,
        format: f.format,
        views: `~${num(f.predicted)}`,
        range: `usually ${num(f.low)} to ${num(f.high)}`,
        engagement,
        posts: f.n > 0 ? `${num(f.n)} of your post${f.n === 1 ? "" : "s"}` : cohort ? `None of yours yet; ${plural(f.prior!.n, "cohort post")}` : "None of yours yet; general guidance",
        confidence: f.confidence,
        confidenceN: cohort ? f.prior!.n : f.n,
        confidenceOf: cohort ? `cohort post${f.prior!.n === 1 ? "" : "s"}` : undefined,
        trend: t.text,
        trendDirection: t.direction,
        explanation: f.explanation,
        bar: rangeBar(f, max),
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ weekly editorial */

export interface WeeklyEditorial {
  summary: string;
  sub: string;
  improvement: { title: string; evidence: string } | null;
  strongest: string | null;
  attention: { title: string; evidence: string }[];
  next: { title: string; why: string; href: string | null } | null;
  nextNote: string | null;
}

export function weeklyEditorial(w: WeeklyIntelligence, formats: readonly FormatGroup[]): WeeklyEditorial {
  const best = bestLine(formats);
  return {
    summary: w.headline,
    sub: `${w.period}, judged on ${w.objectiveLabel.toLowerCase()}, ${plural(w.postsAnalyzed, "post")} analysed.`,
    improvement: w.movers[0] ? { title: w.movers[0].title, evidence: w.movers[0].evidence } : null,
    strongest: w.enough && best.status ? best.summary : null,
    attention: w.attention.map((l) => ({ title: l.title, evidence: l.evidence })),
    next: w.topRecommendation ? { title: w.topRecommendation.title, why: w.topRecommendation.why, href: w.topRecommendation.href } : null,
    nextNote: w.recommendationNote,
  };
}

export const enoughToCompare = (o: Pick<Overview, "posts">) => hasEnoughPosts(o.posts);
