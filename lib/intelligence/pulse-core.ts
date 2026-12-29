import { PLATFORM_META, type Platform } from "../domain";
import { type Level } from "./profile-core";
import type { Evidence } from "./core";
import { personalEvidenceLine } from "./personal-reco-core";
import { formatMetric, METRIC_LABEL } from "../insights/post-core";

/**
 * R1325 (Phase 7): the one-glance "Intelligence pulse" that Home, Pip and the Monday email share. A pure summary of
 * numbers other modules already stand behind: per platform the honesty level and the best-read format baseline,
 * one personal recommendation, and the clipper's queue. Every line here says where its number came from and how
 * big the sample was; a missing number is said to be missing, never shown as 0.
 */

export interface PulseBaseline {
  format: string;
  predicted: number;
  low: number;
  high: number;
  /** The creator's own measured posts behind it. */
  n: number;
  /** Set when the number leans on the anonymised cohort instead (n is then 0 or small). */
  shared: { n: number; owners: number | null } | null;
}

export interface PulsePlatform {
  platform: string;
  level: Level;
  measured: number;
  /** The format with the deepest sample on this platform, or null when nothing is measured. */
  top: PulseBaseline | null;
  accuracyWords: string | null;
}

export interface PulseRecommendation {
  id: string;
  title: string;
  why: string;
  /** R1399: the gap and both samples in one short line (personalShort); the card shows it, `why` stays for Pip and older apps. */
  reason?: string;
  platform: string;
  confidence: string;
  /** R1606: both sides of the comparison with their samples, for the Home panel's supporting numbers. */
  evidence?: Evidence;
}

export interface ClipperPulse {
  /** Jobs created but with no executor driving them yet (a browser job whose tab is not open). */
  queued: number;
  /** Jobs transcribing or detecting right now. */
  running: number;
  /** Jobs whose candidates wait for a human. */
  review: number;
  /** Clips approved and rendered but not yet made into a post. */
  readyToPost: number;
  /** Clips that became a post. */
  published: number;
  /** Jobs that failed in the last FAILED_WINDOW_DAYS and want a retry (older ones are not nagged about). */
  failed: number;
}

/** Failed jobs older than this stop counting in the pulse (R1326 review). */
export const FAILED_WINDOW_DAYS = 30;
/** Accuracy words come only from an evaluation younger than this (R1326 review). */
export const ACCURACY_MAX_AGE_DAYS = 90;

export interface IntelligencePulse {
  platforms: PulsePlatform[];
  recommendation: PulseRecommendation | null;
  /** Null when the workspace never opened the clipper. */
  clipper: ClipperPulse | null;
  computedAt: string;
}

export const platformName = (p: string) => (Object.prototype.hasOwnProperty.call(PLATFORM_META, p) ? PLATFORM_META[p as Platform].name : p);
const num = (n: number) => Math.round(n).toLocaleString("en");
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** The format baseline worth leading with: the deepest own sample, else the first cohort-backed one. */
export function pickTop(byFormat: readonly PulseBaseline[]): PulseBaseline | null {
  if (!byFormat.length) return null;
  return [...byFormat].sort((a, b) => b.n - a.n || (b.shared?.n ?? 0) - (a.shared?.n ?? 0) || a.format.localeCompare(b.format))[0];
}

/**
 * Where a baseline's number came from, with every sample it leans on (R1326 review: a blended number names the cohort
 * sample too). Null when there is no sample to name; `pulse.ts` drops such formats before they reach anyone.
 */
export function sampleWords(t: PulseBaseline): string | null {
  const cohort = t.shared ? `${plural(t.shared.n, "cohort post")}${t.shared.owners ? ` by ${t.shared.owners} creators` : ""}` : null;
  if (t.n > 0 && cohort) return `from ${plural(t.n, "measured post")} of yours, blended with ${cohort}`;
  if (t.n > 0) return `from ${plural(t.n, "measured post")} of yours`;
  if (cohort) return `from ${cohort} scaled to your size; none of your own measured yet`;
  return null;
}

/**
 * R1399: the Home card's short sample: the same counts as sampleWords in fewer words. The full sentence stays in
 * baselineLine, pulseLines and the Monday email, and on the baselines page one tap away.
 */
export function sampleShort(t: PulseBaseline): string | null {
  if (t.n > 0 && t.shared) return `${t.n} of yours + ${t.shared.n} from similar creators`;
  if (t.n > 0) return `${plural(t.n, "post")} of yours`;
  if (t.shared) return `${plural(t.shared.n, "post")} by similar creators`;
  return null;
}

/** The card's range line: "usually 35 to 381 · 6 posts of yours". */
export function rangeShort(t: PulseBaseline): string {
  return `usually ${num(t.low)} to ${num(t.high)} · ${sampleShort(t) ?? "sample unknown"}`;
}

/** One honest sentence per platform baseline. */
export function baselineLine(p: PulsePlatform): string {
  const name = platformName(p.platform);
  if (!p.top) return `${name}: no measured post yet, so no number.`;
  const t = p.top;
  const range = `usually ${num(t.low)} to ${num(t.high)}`;
  const sample = sampleWords(t) ?? "sample unknown";
  return `${name} ${t.format}: ~${num(t.predicted)} views (${range}), ${sample}${p.accuracyWords && t.n > 0 ? `. ${p.accuracyWords}` : "."}`;
}

/** The clipper queue in one line, or null when there is nothing to say. */
export function clipperLine(c: ClipperPulse | null): string | null {
  if (!c) return null;
  const parts: string[] = [];
  if (c.running) parts.push(`${plural(c.running, "job")} running`);
  if (c.queued) parts.push(`${plural(c.queued, "job")} waiting to start`);
  if (c.review) parts.push(`${plural(c.review, "job")} waiting for your review`);
  if (c.readyToPost) parts.push(`${plural(c.readyToPost, "clip")} rendered and ready to post`);
  if (c.failed) parts.push(`${plural(c.failed, "job")} failed`);
  if (!parts.length) return c.published ? `${plural(c.published, "clip")} published so far; nothing in the queue.` : "Nothing in the clipper queue.";
  return `${parts.join(", ")}${c.published ? `; ${plural(c.published, "clip")} published so far` : ""}.`;
}

/** R1606: the Analytics Home's recommendation, in observed-pattern words (never a promise). */
export type RecoView = { action: string; platform: string; confidence: string; support: string | null; sample: string | null; caveat: string };
export function recoView(r: PulseRecommendation): RecoView {
  const c = (r.confidence || "low").toLowerCase();
  const e = r.evidence;
  return {
    action: r.title,
    platform: platformName(r.platform),
    confidence: `${c.charAt(0).toUpperCase()}${c.slice(1)} confidence`,
    support: e ? personalEvidenceLine(e) : (r.reason ?? null),
    sample: e ? `${plural(e.n + e.baselineN, "post")} of yours compared (${e.n} vs ${e.baselineN})` : null,
    caveat: c === "low" ? "An early pattern in your past posts. Worth testing, not a guarantee." : "A pattern in your past posts, not a guarantee of future results.",
  };
}

/**
 * R1617: the Home card's side-by-side numbers: the better side and the other one, each with its median and its own
 * sample, plus the gap and the window they were measured over. Null when the pulse carries no evidence (an older one).
 * Sides the engine did not name read "Recommended" and "Your usual", which is what the comparison means.
 * Only a trait comparison (two named sides) carries medians of posts; a format one carries the model's estimates, so
 * its numbers say "Typical", never "Median".
 */
export type RecoSide = { label: string; value: string; n: number };
export type RecoCompare = { metric: string; better: RecoSide; worse: RecoSide; lift: number; period: string };
export function recoCompare(r: PulseRecommendation): RecoCompare | null {
  const e = r.evidence;
  if (!e) return null;
  const fmt = (v: number) => (e.unit === "index" ? String(Math.round(v)) : formatMetric(e.metric, v));
  const [a, b] = e.sides ?? ["Recommended", "Your usual"];
  return {
    metric: `${e.sides ? "Median" : "Typical"} ${METRIC_LABEL[e.metric].toLowerCase()}`,
    better: { label: a, value: fmt(e.value), n: e.n },
    worse: { label: b, value: fmt(e.baseline), n: e.baselineN },
    lift: Math.round(Math.abs(e.lift)),
    period: e.period,
  };
}

/** R1617: one Home baseline row as plain data (a client card filters them by the picked platform). */
export type BaselineRow = { platform: string; name: string; format: string | null; typical: string | null; range: string | null; sample: string | null };
export function baselineRows(p: IntelligencePulse): BaselineRow[] {
  return p.platforms.map((x) => ({
    platform: x.platform,
    name: platformName(x.platform),
    format: x.top?.format ?? null,
    typical: x.top ? num(x.top.predicted) : null,
    range: x.top ? `${num(x.top.low)} to ${num(x.top.high)}` : null,
    sample: x.top ? sampleShort(x.top) ?? "sample unknown" : null,
  }));
}

/** Plain lines for a chat answer or an email paragraph; the Home card's facts plus the accuracy words it leaves out. */
export function pulseLines(p: IntelligencePulse): string[] {
  const lines = p.platforms.map(baselineLine);
  if (p.recommendation) lines.push(`Made for you: ${p.recommendation.title} (${platformName(p.recommendation.platform)}, ${p.recommendation.confidence}). ${p.recommendation.why}`);
  const c = clipperLine(p.clipper);
  if (c) lines.push(`Shorts clipper: ${c}`);
  return lines;
}

/**
 * The Monday email's "Your baselines" items (title + detail per platform, at most three), or none when nothing is
 * measured: the email never shows a baseline without a sample behind it.
 */
export function baselineItems(p: IntelligencePulse | null, max = 3): { title: string; detail: string }[] {
  if (!p) return [];
  return p.platforms
    .filter((x) => x.top)
    .slice(0, max)
    .map((x) => {
      const t = x.top!;
      return { title: `${platformName(x.platform)} ${t.format}: ~${num(t.predicted)} views`, detail: `usually ${num(t.low)} to ${num(t.high)}, ${sampleWords(t) ?? "sample unknown"}${x.accuracyWords && t.n > 0 ? `. ${x.accuracyWords}` : "."}` };
    });
}
