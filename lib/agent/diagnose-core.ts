/**
 * R1574: why a creator's posts do well or badly, from the numbers Outlly holds. Pure, rules only; the reads are in
 * ./diagnose.ts. Every number comes from the creator's own TargetMetric rows (increases, R1485) and ContentFeature
 * rows. Nothing is estimated: an age a post was not read at says so, and a pattern needs enough posts on each side.
 *
 * Like is compared with like: a post is measured against the median of the same platform (and format, when there
 * are enough) at the same age after it went out, never a 2-day-old total against a 30-day-old one.
 */
import { PLATFORM_META } from "../domain";
import { LIFT_MIN_EACH, LIFT_MIN_PCT } from "../intelligence/profile-core";

export const WINDOWS = [
  { key: "24h", hours: 24, label: "24 hours" },
  { key: "72h", hours: 72, label: "72 hours" },
  { key: "7d", hours: 168, label: "7 days" },
] as const;
export type WindowKey = (typeof WINDOWS)[number]["key"];
/** The age a comparison prefers: early enough to cover new posts, late enough to have settled. */
const PREFERRED: WindowKey[] = ["72h", "7d", "24h"];
/** A first read later than this many times the age is not a reading "at that age". */
const LATE = 1.5;
/** Posts needed to set a usual number for a platform at one age, and for one format of it. */
export const MIN_BASELINE = 3;
export const FORMAT_MIN = 5;
/** Newest posts compared with the ones before them, when each side has at least TREND_EACH. */
const TREND_NEWEST = 5;
export const DIAGNOSE_DAYS = 90;

export type Counts = { views: number; likes: number; comments: number; shares: number; saves: number };
export type MetricRow = Counts & { capturedAt: Date };
/** What ContentFeature recorded about a destination's copy, media and timing (lib/intelligence/features-core.ts). */
export type Traits = {
  hookType?: string;
  hasHook?: boolean;
  hasQuestion?: boolean;
  hasCta?: boolean;
  hasCover?: boolean;
  captionLen?: number;
  hashtagCount?: number;
  durationSec?: number | null;
  weekday?: number;
  hour?: number;
  gapDays?: number | null;
};
export type DiagTarget = {
  targetId: string;
  postId: string;
  title: string;
  platform: string;
  format: string | null;
  publishedAt: Date;
  /** PostTarget.metricsCheckedAt: the last sync read, even when nothing had changed. */
  checkedAt: Date | null;
  rows: MetricRow[];
  traits: Traits | null;
  /** R1619: the account needs reconnecting, so the numbers stopped updating (told apart from "not read yet"). */
  expired?: boolean;
};
export type DiagnoseFocus = "why" | "worst" | "more";
export type DiagnoseAsk = { platforms: string[] | null; format: "video" | null; focus: DiagnoseFocus; limit: number | null };

export type WindowRead = { measured: true; totals: Counts } | { measured: false; why: "too_young" | "no_numbers" | "not_read" };

const H = 3_600_000;
const zero = (): Counts => ({ views: 0, likes: 0, comments: 0, shares: 0, saves: 0 });
const KEYS = ["views", "likes", "comments", "shares", "saves"] as const;
const sum = (rows: Counts[]): Counts => {
  const out = zero();
  for (const r of rows) for (const k of KEYS) out[k] += Math.max(0, r[k] ?? 0);
  return out;
};
const engagement = (c: Counts) => c.likes + c.comments + c.shares + c.saves;

/**
 * The totals a destination had at an age. Rows are written only when a number changed, so the stored total up to
 * that age counts once a later read (a later row, or the last sync check) shows it was read past it. A first read that
 * came after the age counts only when it was close to it; else the age was not read.
 */
export function windowRead(t: Pick<DiagTarget, "publishedAt" | "checkedAt" | "rows">, hours: number, now: Date): WindowRead {
  const pub = t.publishedAt.getTime();
  const at = pub + hours * H;
  if (now.getTime() < at) return { measured: false, why: "too_young" };
  if (!t.rows.length) return { measured: false, why: "no_numbers" };
  const rows = [...t.rows].sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime());
  const before = rows.filter((r) => r.capturedAt.getTime() <= at);
  const after = rows.find((r) => r.capturedAt.getTime() > at);
  if (before.length) return after || (t.checkedAt && t.checkedAt.getTime() >= at) ? { measured: true, totals: sum(before) } : { measured: false, why: "not_read" };
  if (after && after.capturedAt.getTime() <= pub + hours * LATE * H) return { measured: true, totals: sum([after]) };
  return { measured: false, why: "not_read" };
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export type Metric = "views" | "engagement";
export type Scored = { targetId: string; postId: string; title: string; platform: string; format: string | null; publishedAt: Date; window: WindowKey; metric: Metric; value: number; median: number; ratio: number; traits: Traits | null };
export type Trend = { newest: number; newestMedian: number; before: number; beforeMedian: number; changePct: number };
export type PlatformStat = {
  platform: string;
  metric: Metric;
  /** The age this platform's posts are compared at; null when no age has enough of them. */
  window: WindowKey | null;
  /** Destinations on this platform, and how many were read at the compared age. */
  posts: number;
  n: number;
  median: number | null;
  formats: { format: string; n: number; median: number }[];
  trend: Trend | null;
};
export type Pattern = { key: string; label: string; withRatio: number; withoutRatio: number; nWith: number; nWithout: number; liftPct: number };
export type Diagnosis = {
  ask: DiagnoseAsk;
  /** Published destinations looked at; how many had no numbers at all; posts the agent may not use. */
  looked: number;
  unsynced: number;
  notAllowed: number;
  truncated: boolean;
  platforms: PlatformStat[];
  best: Scored[];
  worst: Scored[];
  patterns: Pattern[];
  /** Destinations left out of the comparison: too young for the age, or not read at it. */
  young: number;
  notRead: number;
  /** R1619: destinations without numbers at that age because their account needs reconnecting. */
  expired?: number;
  /** Destinations with recorded features, of the ones compared. */
  withTraits: number;
  /** The Intelligence perk: patterns and the recommendations made from them. */
  personal: boolean;
};

const valueOf = (c: Counts, m: Metric) => (m === "views" ? c.views : engagement(c));
const pctChange = (a: number, b: number) => Math.round(((a - b) / b) * 100);

type Trait = { key: string; label: string; test: (f: Traits) => boolean | null };
/** The same traits the Intelligence profile compares (lib/intelligence/profile-core.ts), plus timing and gaps. Null = not recorded. */
const TRAITS: Trait[] = [
  { key: "question", label: "a question in the opening", test: (f) => (f.hasQuestion === undefined && f.hookType === undefined ? null : f.hasQuestion === true || f.hookType === "question") },
  { key: "hook", label: "a written hook", test: (f) => f.hasHook ?? null },
  { key: "cta", label: "a call to action", test: (f) => f.hasCta ?? null },
  { key: "cover", label: "your own cover image", test: (f) => f.hasCover ?? null },
  { key: "longCaption", label: "a caption over 150 characters", test: (f) => (typeof f.captionLen === "number" ? f.captionLen > 150 : null) },
  { key: "manyTags", label: "five or more hashtags", test: (f) => (typeof f.hashtagCount === "number" ? f.hashtagCount >= 5 : null) },
  { key: "shortVideo", label: "a length under 30 seconds", test: (f) => (typeof f.durationSec === "number" ? f.durationSec < 30 : null) },
  { key: "weekend", label: "a weekend publish time", test: (f) => (typeof f.weekday === "number" ? f.weekday === 0 || f.weekday === 6 : null) },
  { key: "evening", label: "an evening publish time (6 PM to midnight)", test: (f) => (typeof f.hour === "number" ? f.hour >= 18 : null) },
  { key: "gap", label: "a gap of two or more days between posts", test: (f) => (typeof f.gapDays === "number" ? f.gapDays >= 2 : null) },
];

/** Traits whose posts differ clearly from the rest, on each post's ratio to its own usual number. */
export function patternsOf(scored: Scored[]): Pattern[] {
  const out: Pattern[] = [];
  for (const t of TRAITS) {
    const yes: number[] = [];
    const no: number[] = [];
    for (const s of scored) {
      const v = s.traits ? t.test(s.traits) : null;
      if (v === true) yes.push(s.ratio);
      else if (v === false) no.push(s.ratio);
    }
    if (yes.length < LIFT_MIN_EACH || no.length < LIFT_MIN_EACH) continue;
    const a = median(yes)!;
    const b = median(no)!;
    if (!(b > 0)) continue;
    const lift = pctChange(a, b);
    if (Math.abs(lift) < LIFT_MIN_PCT) continue;
    out.push({ key: t.key, label: t.label, withRatio: a, withoutRatio: b, nWith: yes.length, nWithout: no.length, liftPct: lift });
  }
  return out.sort((x, y) => Math.abs(y.liftPct) - Math.abs(x.liftPct) || (x.key < y.key ? -1 : 1)).slice(0, 3);
}

const traitOf = (key: string) => TRAITS.find((t) => t.key === key);

export function diagnose(targets: DiagTarget[], ask: DiagnoseAsk, o: { now: Date; personal: boolean; notAllowed?: number; truncated?: boolean }): Diagnosis {
  const reads = new Map<string, Map<WindowKey, WindowRead>>();
  for (const t of targets) reads.set(t.targetId, new Map(WINDOWS.map((w) => [w.key, windowRead(t, w.hours, o.now)])));
  const read = (t: DiagTarget, w: WindowKey) => reads.get(t.targetId)!.get(w)!;
  const byPlatform = new Map<string, DiagTarget[]>();
  for (const t of targets) byPlatform.set(t.platform, [...(byPlatform.get(t.platform) ?? []), t]);

  const platforms: PlatformStat[] = [];
  const scored: Scored[] = [];
  let young = 0;
  let notRead = 0;
  const expired = new Set(targets.filter((t) => t.expired && !t.rows.length).map((t) => t.targetId));
  for (const [platform, list] of byPlatform) {
    // Views decide where the platform reports them; a platform that reports none is judged on engagement.
    const anyViews = list.some((t) => WINDOWS.some((w) => {
      const r = read(t, w.key);
      return r.measured && r.totals.views > 0;
    }));
    const metric: Metric = anyViews ? "views" : "engagement";
    const measuredAt = (w: WindowKey) => list.filter((t) => read(t, w).measured);
    const window = PREFERRED.find((w) => measuredAt(w).length >= MIN_BASELINE) ?? null;
    const shown = window ?? PREFERRED.reduce((a, b) => (measuredAt(b).length > measuredAt(a).length ? b : a));
    const inWindow = measuredAt(shown);
    const values = (xs: DiagTarget[]) => xs.map((t) => valueOf((read(t, shown) as { totals: Counts }).totals, metric));
    const med = window ? median(values(inWindow)) : null;
    const formats: PlatformStat["formats"] = [];
    if (window) {
      const kinds = new Map<string, DiagTarget[]>();
      for (const t of inWindow) if (t.format) kinds.set(t.format, [...(kinds.get(t.format) ?? []), t]);
      for (const [format, xs] of kinds) if (xs.length >= FORMAT_MIN && kinds.size > 1) formats.push({ format, n: xs.length, median: median(values(xs))! });
    }
    for (const t of list) {
      if (!t.rows.length) continue;
      const r = read(t, window ?? shown);
      if (!r.measured) {
        if (r.why === "too_young") young++;
        else if (t.expired) expired.add(t.targetId);
        else notRead++;
      }
    }
    let trend: Trend | null = null;
    if (window && med !== null) {
      const newestFirst = [...inWindow].sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
      const k = Math.min(TREND_NEWEST, Math.floor(newestFirst.length / 2));
      if (k >= LIFT_MIN_EACH) {
        const a = median(values(newestFirst.slice(0, k)))!;
        const b = median(values(newestFirst.slice(k)))!;
        if (b > 0) trend = { newest: k, newestMedian: a, before: newestFirst.length - k, beforeMedian: b, changePct: pctChange(a, b) };
      }
      for (const t of inWindow) {
        const value = valueOf((read(t, window) as { totals: Counts }).totals, metric);
        const f = formats.find((x) => x.format === t.format);
        const base = f ? f.median : med;
        if (base > 0) scored.push({ targetId: t.targetId, postId: t.postId, title: t.title, platform, format: t.format, publishedAt: t.publishedAt, window, metric, value, median: base, ratio: value / base, traits: t.traits });
      }
    }
    platforms.push({ platform, metric, window, posts: list.length, n: inWindow.length, median: med, formats, trend });
  }
  platforms.sort((a, b) => b.n - a.n || a.platform.localeCompare(b.platform));

  const order = [...scored].sort((a, b) => b.ratio - a.ratio || b.value - a.value || a.targetId.localeCompare(b.targetId));
  const wantWorst = ask.focus === "worst" ? Math.max(1, Math.min(ask.limit ?? 3, 10)) : 3;
  const best = ask.focus === "worst" ? [] : order.filter((s) => s.ratio > 1).slice(0, order.length > 3 ? 2 : 1);
  const taken = new Set(best.map((s) => s.targetId));
  const worst = order
    .slice()
    .reverse()
    .filter((s) => !taken.has(s.targetId) && (ask.focus === "worst" || s.ratio < 1))
    .slice(0, wantWorst);
  const withTraits = scored.filter((s) => s.traits).length;
  return {
    ask,
    looked: targets.length,
    unsynced: targets.filter((t) => !t.rows.length && !t.expired).length,
    notAllowed: o.notAllowed ?? 0,
    truncated: o.truncated ?? false,
    platforms,
    best,
    worst,
    patterns: o.personal ? patternsOf(scored) : [],
    young,
    notRead,
    expired: expired.size,
    withTraits,
    personal: o.personal,
  };
}

/* ------------------------------------------------------------------ the words */

const fmt = (n: number) => Math.max(0, Math.round(n)).toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
export const platformName = (p: string) => (PLATFORM_META as Record<string, { name: string } | undefined>)[p]?.name ?? p;
const windowLabel = (w: WindowKey) => WINDOWS.find((x) => x.key === w)!.label;
const metricWord = (m: Metric, n?: number) => (m === "views" ? (n === 1 ? "view" : "views") : "likes, comments, shares and saves");
const amount = (n: number, m: Metric) => `${fmt(n)} ${metricWord(m, Math.round(n))}`;
const clipTitle = (s: string) => {
  const t = s.replace(/\s+/g, " ").replace(/"/g, "'").trim();
  return t.length > 60 ? `${t.slice(0, 59).trimEnd()}...` : t || "Untitled post";
};
/** "40% above your usual", "25% below your usual", "at your usual". */
export function relWords(ratio: number): string {
  const p = Math.round(Math.abs(ratio - 1) * 100);
  if (!p) return "at your usual";
  return `${p}% ${ratio > 1 ? "above" : "below"} your usual`;
}
const nounOf = (a: DiagnoseAsk) => (a.format === "video" ? "videos" : "posts");
const nounOne = (a: DiagnoseAsk) => (a.format === "video" ? "video" : "post");
const videoish = (d: Diagnosis) => d.ask.format === "video" || d.platforms.some((p) => ["youtube", "tiktok", "instagram"].includes(p.platform));

function postWords(s: Scored): string {
  return `"${clipTitle(s.title)}" on ${platformName(s.platform)}: ${amount(s.value, s.metric)} at ${windowLabel(s.window)}, ${relWords(s.ratio)} of ${fmt(s.median)}`;
}

/** The platform the answer leads with: the one with the most posts compared. */
const mainOf = (d: Diagnosis) => d.platforms.find((p) => p.window && p.median !== null) ?? null;

export const MISSING_WATCH = "Watch time and retention: Outlly does not store them for published videos, so I can't tell where viewers stop watching.";
export const MISSING_FRAMES = "The videos themselves: I can't watch or listen to published posts, so nothing here judges the picture, sound or editing.";
export const FREE_LINE = "Personal recommendations from your Intelligence profile need the Personal Intelligence perk on your plan. The numbers above are yours on every plan.";

export function missingOf(d: Diagnosis): string[] {
  const out: string[] = [];
  const noun = nounOf(d.ask);
  if (!d.looked) out.push(`Published ${noun}: I found none from the last ${DIAGNOSE_DAYS} days${d.ask.platforms?.length ? ` on ${d.ask.platforms.map(platformName).join(" or ")}` : ""} in the accounts this chat uses.`);
  if (d.unsynced) out.push(`${plural(d.unsynced, `published ${nounOne(d.ask)}`)} ${d.unsynced === 1 ? "has" : "have"} no numbers in Outlly yet. Numbers arrive a while after a post goes out.`);
  if (d.young) out.push(`${plural(d.young, nounOne(d.ask))} ${d.young === 1 ? "is" : "are"} too new to compare at the same age as the rest.`);
  if (d.notRead) out.push(`${plural(d.notRead, nounOne(d.ask))} ${d.notRead === 1 ? "was" : "were"} not read at that age, so ${d.notRead === 1 ? "it is" : "they are"} left out of the comparison.`);
  if (d.expired) out.push(`${plural(d.expired, nounOne(d.ask))} ${d.expired === 1 ? "is" : "are"} on an account that needs reconnecting, so ${d.expired === 1 ? "its" : "their"} numbers stopped updating. Reconnect it in Accounts to bring ${d.expired === 1 ? "it" : "them"} back into the comparison.`);
  for (const p of d.platforms) if (!p.window) out.push(`${platformName(p.platform)}: only ${plural(p.n, `${nounOne(d.ask)} with numbers`, `${noun} with numbers`)} at the same age. I need at least ${MIN_BASELINE} to set your usual number.`);
  if (d.notAllowed) out.push(`${plural(d.notAllowed, "post")} ${d.notAllowed === 1 ? "is" : "are"} on accounts the agent isn't allowed to use, so ${d.notAllowed === 1 ? "it is" : "they are"} left out.`);
  if (d.personal && d.best.length + d.worst.length && !d.withTraits) out.push("Hooks, captions and timing: no details are recorded for these posts yet, so I can't test what your best ones have in common.");
  if (d.looked && videoish(d)) out.push(MISSING_WATCH, MISSING_FRAMES);
  return out;
}

export function observedOf(d: Diagnosis): string[] {
  const out: string[] = [];
  const noun = nounOf(d.ask);
  for (const p of d.platforms) {
    if (!p.window || p.median === null) continue;
    const formats = p.formats.length ? ` By format: ${p.formats.map((f) => `${f.format} ${fmt(f.median)} (${plural(f.n, nounOne(d.ask), noun)})`).join(", ")}.` : "";
    out.push(`${platformName(p.platform)}: your usual is ${amount(p.median, p.metric)} at ${windowLabel(p.window)} (the median of ${plural(p.n, nounOne(d.ask), noun)}).${formats}`);
    if (p.trend && Math.abs(p.trend.changePct) >= LIFT_MIN_PCT) {
      out.push(`${platformName(p.platform)}: your newest ${fmt(p.trend.newest)} ${noun} had a median of ${amount(p.trend.newestMedian, p.metric)} at ${windowLabel(p.window)}, against ${fmt(p.trend.beforeMedian)} for the ${fmt(p.trend.before)} before them (${Math.abs(p.trend.changePct)}% ${p.trend.changePct < 0 ? "lower" : "higher"}).`);
    }
  }
  for (const s of d.best) out.push(`Best: ${postWords(s)}.`);
  for (const s of d.worst) out.push(`${d.ask.focus === "worst" ? "Weak" : "Weakest"}: ${postWords(s)}.`);
  for (const p of d.patterns) {
    out.push(`${p.liftPct > 0 ? "Did better" : "Did worse"} with ${p.label}: ${relWords(p.withRatio)} (${plural(p.nWith, nounOne(d.ask), noun)}), against ${relWords(p.withoutRatio)} without it (${plural(p.nWithout, nounOne(d.ask), noun)}).`);
  }
  return out;
}

/** Hypotheses only: where the weakest posts line up with a pattern from the creator's own numbers. */
export function explanationsOf(d: Diagnosis): string[] {
  if (!d.personal) return [];
  const out: string[] = [];
  const weak = d.worst;
  for (const p of d.patterns) {
    const t = traitOf(p.key);
    if (!t || !weak.length) continue;
    const helps = p.liftPct > 0;
    const hits = weak.filter((s) => s.traits && t.test(s.traits) === !helps).length;
    if (hits && hits * 2 >= weak.length) out.push(`${fmt(hits)} of your ${plural(weak.length, `weakest ${nounOne(d.ask)}`, `weakest ${nounOf(d.ask)}`)} went out ${helps ? "without" : "with"} ${p.label}, and your ${nounOf(d.ask)} ${helps ? "with" : "without"} it do better.`);
  }
  const main = mainOf(d);
  if (main?.trend && main.trend.changePct <= -LIFT_MIN_PCT && d.patterns.length) out.push(`Your newest ${platformName(main.platform)} ${nounOf(d.ask)} are below the ones before them; check whether they moved away from what the patterns above favour.`);
  if (!out.length && d.withTraits && !d.patterns.length) out.push(`No clear pattern yet: hooks, captions, hashtags, length and timing show no gap of ${LIFT_MIN_PCT}% or more with at least ${LIFT_MIN_EACH} ${nounOf(d.ask)} on each side.`);
  return out;
}

/** 1 to 3 measurable experiments, each against a number from the creator's own data. */
export function experimentsOf(d: Diagnosis): string[] {
  const out: string[] = [];
  const main = mainOf(d);
  if (main?.window && main.median !== null) {
    const against = `compare their ${windowLabel(main.window)} ${metricWord(main.metric)} with your ${platformName(main.platform)} median of ${fmt(main.median)}`;
    const noun = `${platformName(main.platform)} ${nounOf(d.ask)}`;
    for (const p of d.patterns.slice(0, 2)) out.push(p.liftPct > 0 ? `Post your next 4 ${noun} with ${p.label}, then ${against}.` : `Post your next 4 ${noun} without ${p.label}, then ${against}.`);
  }
  const top = d.best[0];
  if (top && top.ratio >= 1.5 && out.length < 3) out.push(`Make 2 more ${nounOf(d.ask)} on the same idea as "${clipTitle(top.title)}" (${relWords(top.ratio)} on ${platformName(top.platform)}), then compare them at ${windowLabel(top.window)}.`);
  return out.slice(0, 3);
}

function leadOf(d: Diagnosis): string {
  const noun = nounOf(d.ask);
  const main = mainOf(d);
  if (!d.looked) return `I can't say how your ${noun} are doing yet: I found no published ${noun} from the last ${DIAGNOSE_DAYS} days in the accounts this chat uses.`;
  if (!main) return `I can't compare your ${noun} yet: ${d.looked === 1 ? "the one" : `none of the ${fmt(d.looked)}`} published in the last ${DIAGNOSE_DAYS} days has enough numbers read at the same age (24 hours, 72 hours or 7 days) to set your usual number.`;
  const out: string[] = [];
  const w = windowLabel(main.window!);
  const name = platformName(main.platform);
  if (d.ask.focus === "worst") {
    out.push(d.worst.length ? `Your ${plural(d.worst.length, `weakest ${nounOne(d.ask)}`, `weakest ${noun}`)}, each against your own usual number at the same age, are below.` : `None of your ${noun} is below your usual number at the same age.`);
  } else {
    if (d.ask.focus === "more") out.push(`To get more ${metricWord(main.metric)}, start from what already works for you.`);
    const t = main.trend;
    if (t && t.changePct <= -LIFT_MIN_PCT) out.push(`Your newest ${name} ${noun} are getting fewer ${metricWord(main.metric)}: the last ${fmt(t.newest)} had a median of ${fmt(t.newestMedian)} at ${w}, against ${fmt(t.beforeMedian)} for the ${fmt(t.before)} before them.`);
    else if (t && t.changePct >= LIFT_MIN_PCT) out.push(`Your newest ${name} ${noun} are doing better than before: the last ${fmt(t.newest)} had a median of ${fmt(t.newestMedian)} at ${w}, against ${fmt(t.beforeMedian)} for the ${fmt(t.before)} before them.`);
    else out.push(`Your ${name} ${noun} usually get ${amount(main.median!, main.metric)} in the first ${w}${t ? ", and your newest ones are close to that" : ""}.`);
    const weakest = d.worst[0];
    if (weakest) out.push(`The weakest, "${clipTitle(weakest.title)}" on ${platformName(weakest.platform)}, got ${amount(weakest.value, weakest.metric)}, ${relWords(weakest.ratio)}.`);
  }
  const p = d.patterns[0];
  if (p) out.push(`The clearest difference in your own posts: with ${p.label} they get ${relWords(p.withRatio)}, against ${relWords(p.withoutRatio)} without it.`);
  if (videoish(d)) out.push("I can't see watch time or the videos themselves, so treat the reasons below as leads to test.");
  return out.slice(0, 4).join(" ");
}

/** Whether an answer answers: a finding with a number, or exactly what is missing. */
export function answers(observed: string[], missing: string[]): boolean {
  return observed.some((l) => /\d/.test(l)) || missing.length > 0;
}

export function diagnosisText(d: Diagnosis): string {
  const observed = observedOf(d);
  const missing = missingOf(d);
  if (!answers(observed, missing)) return `I can't answer that from your numbers yet: nothing in the last ${DIAGNOSE_DAYS} days was read at the same age for enough ${nounOf(d.ask)} to compare.`;
  const why = explanationsOf(d);
  const tries = experimentsOf(d);
  if (!d.personal) tries.push(FREE_LINE);
  else if (!tries.length && d.looked) tries.push(`Keep posting and ask again: patterns need at least ${LIFT_MIN_EACH} ${nounOf(d.ask)} on each side with numbers read at the same age.`);
  const section = (title: string, lines: string[]) => (lines.length ? `\n\n### ${title}\n${lines.map((l) => `- ${l}`).join("\n")}` : "");
  return `${leadOf(d)}${section("Observed findings", observed)}${section("Possible explanations", why)}${section("Missing information", missing)}${section("What to try", tries)}`;
}

export type FollowUp = { label: string; prompt: string };

/** What to ask next, from what this answer found. "Same for" only names a platform that has numbers. */
export function diagnosisSuggestions(d: Diagnosis, measuredPlatforms: string[]): FollowUp[] {
  const noun = nounOf(d.ask);
  const out: FollowUp[] = [];
  const compared = d.best.length + d.worst.length;
  if (d.ask.focus !== "worst" && compared >= 2) out.push({ label: `Show my 3 weakest ${noun}`, prompt: `Show my 3 weakest ${noun}` });
  if (d.ask.focus === "worst" && compared) out.push({ label: "Why are they weak?", prompt: `Why aren't my ${noun} performing well?` });
  // Only when the question named platforms: otherwise every platform with numbers is already in the answer.
  const asked = new Set(d.ask.platforms ?? []);
  const other = asked.size ? measuredPlatforms.find((p) => !asked.has(p)) : undefined;
  if (other) out.push({ label: `Same for ${platformName(other)}`, prompt: `Why aren't my ${platformName(other)} ${noun} performing well?` });
  if (mainOf(d)) out.push({ label: "Compare with last month", prompt: `Compare my ${noun} this month with last month` });
  if (mainOf(d)) out.push({ label: "Plan next week's posts", prompt: "Plan next week's posts around what worked best" });
  return out.slice(0, 4);
}
