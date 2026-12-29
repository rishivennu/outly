/**
 * R1618: the one evidence object behind every comparison Content Intelligence draws. A card never sizes a bar or
 * prints a difference from raw numbers on its own; it asks this file, which checks the claim first:
 *  - a side that was not reported is "Not reported", never a zero bar (missing is not zero);
 *  - the stored difference must point the same way as the two numbers (the direction check), else none is printed;
 *  - a side under THIN_SIDE posts is flagged as a small sample;
 *  - the words stay descriptive: "with", "against", "apart", never "caused" or "will grow" (CAUSAL_RE).
 * Pure: no clock, no DOM, no database.
 */
import { formatMetric, METRIC_LABEL, type MetricKey } from "../insights/post-core";
import { confidenceOf, type Confidence, type Evidence, type FormatGroup } from "./core";

export type Direction = "up" | "down" | "flat";

/** Below this many posts on either side a comparison is shown with a small-sample note (the low-confidence cut). */
export const THIN_SIDE = 5;
export const NOT_REPORTED = "Not reported";
export const MISSING_TEXT = "One side of this comparison was not reported, so no difference is shown.";
export const DISAGREE_TEXT = "The two numbers and the stored difference do not agree, so no difference is claimed.";

export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

/** Which way the group sits against its baseline; null when either side is missing. */
export function directionOf(value: unknown, baseline: unknown): Direction | null {
  if (!isNum(value) || !isNum(baseline)) return null;
  return value > baseline ? "up" : value < baseline ? "down" : "flat";
}

/** The difference the two numbers show, in percent of the baseline; null when it cannot be worked out. */
export function observedLift(value: unknown, baseline: unknown): number | null {
  if (!isNum(value) || !isNum(baseline) || baseline <= 0) return null;
  return Math.round(((value - baseline) / baseline) * 100);
}

/** The direction check: a stored lift of +40% over a smaller value is a broken claim and is never printed. */
export function directionAgrees(e: Pick<Evidence, "value" | "baseline" | "lift">): boolean {
  const d = directionOf(e.value, e.baseline);
  if (d === null || !isNum(e.lift)) return false;
  if (d === "flat") return Math.round(e.lift) === 0;
  return d === "up" ? e.lift > 0 : e.lift < 0;
}

/**
 * Confidence of a two-sided comparison: twice its thinner side, the post count of an even split. Never more than
 * both sides together support, so 6 posts against 100 reads like 6 against 6, not like 106 posts.
 */
export const confidenceFromSides = (n: number, baselineN: number): Confidence => confidenceOf(2 * Math.min(isNum(n) ? n : 0, isNum(baselineN) ? baselineN : 0));

/** "6 vs 9 posts": both samples, so a confidence word never stands without its counts. */
export const sampleText = (n: number, baselineN: number) => `${n.toLocaleString("en")} vs ${plural(baselineN, "post")}`;

export const isThin = (n: number, baselineN: number) => Math.min(isNum(n) ? n : 0, isNum(baselineN) ? baselineN : 0) < THIN_SIDE;

/** How a value of this evidence is written: a count, a rate, or an index where 100 is your usual post. */
export function valueText(e: Pick<Evidence, "metric" | "unit">, v: unknown): string {
  if (!isNum(v)) return NOT_REPORTED;
  if (e.unit === "index") return `index ${Math.round(v)}`;
  return formatMetric(e.unit === "percent" ? "engagementRate" : e.metric, v);
}

export interface EvidenceSide {
  label: string;
  value: number | null;
  text: string;
  n: number;
  /** 0 to 100: this side's share of the larger side. 0 for a missing side, never a stand-in. */
  width: number;
}

export interface Comparison {
  metric: MetricKey;
  metricLabel: string;
  /** The group first, its baseline second. */
  sides: [EvidenceSide, EvidenceSide];
  direction: Direction | null;
  /** The printed difference ("+40%", "40% apart"); null when a side is missing or the check failed. */
  liftText: string | null;
  agrees: boolean;
  thin: boolean;
  /** Why no difference is shown, in words; null when the comparison stands. */
  problem: string | null;
  period: string;
  sample: string;
}

/** The default names of the two sides: the evidence's own, else what the engine compared. */
export function sideLabels(e: Pick<Evidence, "unit" | "sides">): [string, string] {
  if (Array.isArray(e.sides) && e.sides.length === 2 && e.sides.every((s) => typeof s === "string" && s.trim())) return [e.sides[0], e.sides[1]];
  return e.unit === "index" ? ["These posts", "Your usual"] : ["This period", "Period before"];
}

/**
 * The comparison a card draws. `apart`: the lift is a gap measured from the better side (personal advice to drop
 * a trait), so it is written "40% apart" instead of a signed change.
 */
export function compareEvidence(e: Evidence, opts: { labels?: [string, string]; apart?: boolean } = {}): Comparison {
  const [a, b] = opts.labels ?? sideLabels(e);
  const value = isNum(e.value) ? e.value : null;
  const baseline = isNum(e.baseline) ? e.baseline : null;
  const n = isNum(e.n) ? e.n : 0;
  const baselineN = isNum(e.baselineN) ? e.baselineN : 0;
  const max = Math.max(value ?? 0, baseline ?? 0);
  const width = (v: number | null) => (v === null || max <= 0 ? 0 : v === 0 ? 0 : Math.max(3, Math.round((v / max) * 100)));
  const missing = value === null || baseline === null;
  const agrees = !missing && directionAgrees(e);
  const lift = Math.round(Math.abs(e.lift));
  return {
    metric: e.metric,
    metricLabel: METRIC_LABEL[e.metric] ?? e.metric,
    sides: [
      { label: a, value, text: valueText(e, value), n, width: width(value) },
      { label: b, value: baseline, text: valueText(e, baseline), n: baselineN, width: width(baseline) },
    ],
    direction: directionOf(value, baseline),
    liftText: agrees ? (opts.apart ? `${lift}% apart` : `${e.lift > 0 ? "+" : e.lift < 0 ? "-" : ""}${lift}%`) : null,
    agrees,
    thin: isThin(n, baselineN),
    problem: missing ? MISSING_TEXT : agrees ? null : DISAGREE_TEXT,
    period: typeof e.period === "string" ? e.period : "",
    sample: sampleText(n, baselineN),
  };
}

/** What a screen reader hears for a comparison: both sides with their samples, then the difference. */
export function comparisonLabel(c: Comparison): string {
  const [x, y] = c.sides;
  const sides = `${c.metricLabel}: ${x.label} ${x.text} over ${plural(x.n, "post")}, ${y.label} ${y.text} over ${plural(y.n, "post")}`;
  return c.liftText ? `${sides}. ${c.liftText}.` : `${sides}. ${c.problem ?? ""}`.trim();
}

/* ------------------------------------------------------------------ charts */

/** A diverging bar: its side of the zero line and its length as a share of the half track (0 to 100). */
export function divergingSize(lift: number, maxAbs: number): { side: Direction; size: number } {
  if (!isNum(lift) || lift === 0 || !(maxAbs > 0)) return { side: "flat", size: 0 };
  return { side: lift > 0 ? "up" : "down", size: Math.max(4, Math.round((Math.abs(lift) / maxAbs) * 100)) };
}

/** A typical range on one platform's scale: where the low and high ends and the estimate sit, 0 to 100. */
export function rangeBar(b: { low: unknown; high: unknown; predicted: unknown }, max: number): { from: number; to: number; mark: number } | null {
  if (!isNum(b.low) || !isNum(b.high) || !isNum(b.predicted) || !(max > 0) || b.high < b.low) return null;
  const pct = (v: number) => Math.max(0, Math.min(100, Math.round((v / max) * 1000) / 10));
  return { from: pct(b.low), to: pct(b.high), mark: pct(b.predicted) };
}

/* ------------------------------------------------------------------ coverage */

export interface Coverage {
  /** Posts on platforms that report per-post numbers for this objective. */
  measured: number;
  /** Posts counted but not compared: their platform gives no per-post numbers. Never read as zero views. */
  unmeasured: number;
  total: number;
  platforms: { platform: string; posts: number; measured: boolean }[];
}

export function coverageOf(formats: readonly Pick<FormatGroup, "platform" | "status" | "n">[]): Coverage {
  const by = new Map<string, { posts: number; measured: boolean }>();
  let measured = 0;
  let unmeasured = 0;
  for (const g of Array.isArray(formats) ? formats : []) {
    const n = isNum(g.n) ? g.n : 0;
    const on = g.status !== "unavailable";
    if (on) measured += n;
    else unmeasured += n;
    const row = by.get(g.platform) ?? { posts: 0, measured: false };
    row.posts += n;
    row.measured = row.measured || on;
    by.set(g.platform, row);
  }
  return { measured, unmeasured, total: measured + unmeasured, platforms: [...by].map(([platform, r]) => ({ platform, ...r })) };
}

/* ------------------------------------------------------------------ wording */

/** Words that claim a cause. Every comparison here is an observed difference, so no card may use them. */
export const CAUSAL_RE = /\b(caus(?:e|es|ed|ing)|because of|drives?|drove|driven|leads? to|led to|results? in|will (?:get|grow|increase|boost|double)|guarantee[sd]?|boosts?)\b/i;
export const hasCausalWording = (s: string) => CAUSAL_RE.test(s);
