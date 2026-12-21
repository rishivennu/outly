/**
 * R1384: the folding cards of Content Intelligence. Which card starts open, and the one line each card shows while it
 * is folded. Pure, so every line is tested against the engine's own shapes. A line only states what the data on
 * screen supports; otherwise it says what is missing. A proxy objective is worded as signals, never as clicks, leads
 * or sales that happened.
 */
import { MIN_SAMPLE, OBJECTIVE_METRICS } from "@/lib/intelligence/core";
import { objectiveOptions } from "@/lib/intelligence/brand-core";
import { METRIC_LABEL, formatMetric, type MetricKey } from "@/lib/insights/post-core";
import type { BaselinesNotice } from "@/lib/intelligence/backfill-core";
import { CONFIDENCE_WORD, bestGroups, byPlatform, confidenceNote, formatLabel, hasEnoughPosts, platformLabel, recControls } from "./view-core";
import type { FormatGroup, Objective, Overview, Signal, TopicInsight } from "./types";

export const FOLD_IDS = [
  "intel-overview",
  "intel-working",
  "intel-attention",
  "intel-formats",
  "intel-platforms",
  "intel-best",
  "intel-next",
  "intel-topics",
  "intel-baselines",
  "intel-personal",
  "intel-upgrade",
  "intel-weekly",
  // R1553: the "What to try next" summary card, Model learning and the pattern bars.
  "intel-try",
  "intel-learning",
  "intel-patterns",
] as const;
export type FoldId = (typeof FOLD_IDS)[number];
export type Folds = Partial<Record<string, boolean>>;

export const isFoldId = (x: unknown): x is FoldId => typeof x === "string" && (FOLD_IDS as readonly string[]).includes(x);

/** What a folded card shows next to its title: one line, and a short status when there is one worth showing. */
export interface FoldLine {
  summary: string;
  status: string | null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
const metricWord = (m: MetricKey) => METRIC_LABEL[m].toLowerCase();
const list = (xs: readonly string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/**
 * "sales proxy" for an objective no platform measures directly (OBJECTIVE_METRICS marks it), else null. The overview
 * line says it once; the other folded lines name only the measured metric, so the explanation is not repeated.
 */
export function proxyNoun(o: Objective): string | null {
  if (!OBJECTIVE_METRICS[o].proxy) return null;
  const label = objectiveOptions().find((x) => x.id === o)?.label ?? o;
  return `${label.toLowerCase()} proxy`;
}

/* ------------------------------------------------------------------ which cards start open */

/** A recommendation the creator can still act on: anything with a legal move besides feedback. */
export const isActionable = (status: string) => recControls(status).some((c) => c !== "feedback");

/**
 * The smart defaults for one read. The overview is open; what needs attention and the next recommendations open
 * only when there is something to act on; everything else starts folded.
 */
export function defaultFolds(o: Pick<Overview, "posts" | "attention" | "recommendations">): Record<FoldId, boolean> {
  const enough = hasEnoughPosts(o.posts);
  const out = Object.fromEntries(FOLD_IDS.map((id) => [id, false])) as Record<FoldId, boolean>;
  out["intel-overview"] = true;
  out["intel-attention"] = enough && (o.attention?.length ?? 0) > 0;
  out["intel-next"] = enough && (o.recommendations ?? []).some((r) => isActionable(r.status));
  return out;
}

/**
 * The one rule for a new read (another window, objective or client): the defaults are worked out again from it, but a
 * card the creator opened or folded in this visit keeps their choice. Nothing is stored past the visit.
 */
export const foldOpen = (choice: Folds, defaults: Folds, id: string): boolean => choice[id] ?? defaults[id] ?? false;
export const toggleFold = (choice: Folds, defaults: Folds, id: string): Folds => ({ ...choice, [id]: !foldOpen(choice, defaults, id) });
/** Expand all and Collapse all: every card, shown or not, so a card that appears later follows the same choice. */
export const setAllFolds = (choice: Folds, open: boolean): Folds => ({ ...choice, ...Object.fromEntries(FOLD_IDS.map((id) => [id, open])) });

/**
 * A link like /intelligence#intel-baselines (the home pulse, Pip and the weekly email use it) opens its card. Without
 * the personal layer those two cards are the upgrade card.
 */
export function foldFromHash(hash: string, personal: boolean): FoldId | null {
  const id = hash.replace(/^#/, "");
  if (!isFoldId(id)) return null;
  if (!personal && (id === "intel-baselines" || id === "intel-personal")) return "intel-upgrade";
  return id;
}

/* ------------------------------------------------------------------ one line per card */

export function overviewLine(o: Pick<Overview, "posts" | "period" | "objective">): FoldLine {
  const period = o.period.label;
  if (!hasEnoughPosts(o.posts)) return { summary: `${period}: ${o.posts.toLocaleString("en")} of the ${MIN_SAMPLE} posts needed to compare.`, status: null };
  const meta = OBJECTIVE_METRICS[o.objective];
  const metrics = list(meta.metrics.map(metricWord));
  const noun = proxyNoun(o.objective);
  return {
    summary: `${period}: ${plural(o.posts, "post")}, judged on ${metrics}${noun ? ` as ${noun} signals` : ""}.`,
    status: CONFIDENCE_WORD[confidenceNote(o.posts).level],
  };
}

const strongest = (xs: readonly Signal[]) => [...(Array.isArray(xs) ? xs : [])].sort((a, b) => Math.abs(b.evidence.lift) - Math.abs(a.evidence.lift) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];

/** "Instagram video: comments up 40% on the period before". A topic signal is against your usual posts instead. */
function signalPhrase(s: Signal): string {
  const move = `${metricWord(s.evidence.metric)} ${s.direction === "up" ? "up" : "down"} ${Math.round(Math.abs(s.evidence.lift))}%`;
  if (s.topic) return `${s.topic} posts: ${move} vs your usual posts`;
  return `${platformLabel(s.platform)} ${formatLabel(s.format).toLowerCase()}: ${move} on the period before`;
}

function signalLine(signals: readonly Signal[], empty: string, count: (n: number) => string): FoldLine {
  const top = strongest(signals);
  if (!top) return { summary: empty, status: null };
  return { summary: `${signalPhrase(top)}.`, status: count(signals.length) };
}

export const workingLine = (signals: readonly Signal[]) =>
  signalLine(signals, "Nothing is clearly ahead of the period before yet.", (n) => plural(n, "signal"));

export const attentionLine = (signals: readonly Signal[]) =>
  signalLine(signals, "Nothing is clearly behind the period before.", (n) => `${n.toLocaleString("en")} to review`);

/** The highest median engagement rate among one platform's ranked formats, the platform with the most such posts. */
function bestRate(formats: readonly FormatGroup[]): { platform: string; format: string; rate: number } | null {
  let pick: { platform: string; format: string; rate: number; posts: number } | null = null;
  for (const p of byPlatform([...formats])) {
    const ranked = p.groups.filter((g) => g.status === "ok" && g.engagementRate !== null);
    if (ranked.length < 2) continue;
    const top = ranked.reduce((a, b) => ((b.engagementRate ?? 0) > (a.engagementRate ?? 0) ? b : a));
    const posts = ranked.reduce((n, g) => n + g.n, 0);
    if (!pick || posts > pick.posts) pick = { platform: p.platform, format: top.format, rate: top.engagementRate!, posts };
  }
  return pick && { platform: pick.platform, format: pick.format, rate: pick.rate };
}

/**
 * Engagement and Community judge reactions, so the line names the format with the best engagement rate inside one
 * platform. The other objectives lead with counts that differ by format, so the line says how many groups are ranked
 * and on which metrics, without ranking a carousel against a video.
 */
export function formatsLine(formats: readonly FormatGroup[], objective: Objective): FoldLine {
  if (!formats.length) return { summary: "No published posts in this period yet.", status: null };
  const ranked = formats.filter((g) => g.status === "ok" && g.primary !== null);
  const status = `${ranked.length.toLocaleString("en")} of ${formats.length.toLocaleString("en")} ranked`;
  if (!ranked.length) return { summary: `No platform and format group has ${MIN_SAMPLE} posts with numbers yet.`, status };
  if (objective === "engagement" || objective === "community") {
    const b = bestRate(formats);
    if (b) return { summary: `On ${platformLabel(b.platform)}, ${formatLabel(b.format).toLowerCase()} has the highest median engagement rate (${formatMetric("engagementRate", b.rate)}).`, status };
  }
  const by = list([...new Set(ranked.map((g) => metricWord(g.primary!)))]);
  return { summary: `${ranked.length.toLocaleString("en")} of ${plural(formats.length, "platform and format group")} have enough posts to rank, by ${by}.`, status };
}

export function platformsLine(formats: readonly FormatGroup[]): FoldLine {
  const groups = byPlatform([...formats]);
  if (!groups.length) return { summary: "No published posts in this period yet.", status: null };
  const parts = groups.map((p) => {
    const posts = p.groups.reduce((n, g) => n + g.n, 0);
    const silent = p.groups.every((g) => g.status === "unavailable");
    return `${platformLabel(p.platform)} ${plural(posts, "post")}${silent ? " (no per-post numbers)" : ""}`;
  });
  return { summary: `${parts.join(", ")}.`, status: plural(groups.length, "platform") };
}

const valueWords = (m: MetricKey, v: number) => (m === "engagementRate" ? `${formatMetric(m, v)} engagement rate` : `${formatMetric(m, v)} ${metricWord(m)}`);

export function bestLine(formats: readonly FormatGroup[]): FoldLine {
  const groups = bestGroups([...formats]);
  const first = groups[0];
  if (!first || !first.top[0]) return { summary: "No group has enough posts with numbers to rank yet.", status: null };
  return {
    summary: `Top ${platformLabel(first.platform)} ${formatLabel(first.format).toLowerCase()} post: ${valueWords(first.metric, first.top[0].value)}.`,
    status: plural(groups.length, "ranked group"),
  };
}

export function nextLine(recs: readonly { title: string; status: string }[], reason: string | null): FoldLine {
  if (!recs.length) return { summary: reason ?? "No recommendation yet: nothing is far enough ahead of the period before to act on.", status: null };
  const open = recs.filter((r) => isActionable(r.status)).length;
  return { summary: `First up: ${recs[0].title}`, status: open ? `${open.toLocaleString("en")} to act on` : plural(recs.length, "idea") };
}

export function topicsLine(topics: readonly Pick<TopicInsight, "topic" | "scored" | "sufficient" | "lift" | "rank">[]): FoldLine {
  const rows = Array.isArray(topics) ? topics : [];
  const compared = rows.filter((t) => t.sufficient);
  if (!rows.length) return { summary: "No post in this period has a topic or category yet.", status: null };
  if (!compared.length) {
    const closest = [...rows].sort((a, b) => b.scored - a.scored)[0];
    return { summary: `No topic has ${MIN_SAMPLE} posts with numbers yet (closest: ${closest.topic}, ${closest.scored} of ${MIN_SAMPLE}).`, status: null };
  }
  const lead = compared.find((t) => t.rank === 1) ?? compared[0];
  const status = `${compared.length.toLocaleString("en")} compared`;
  if (lead.lift === null) return { summary: `${plural(compared.length, "topic")} compared with your usual posts.`, status };
  return { summary: `${lead.topic}: ${lead.lift >= 0 ? "up" : "down"} ${Math.round(Math.abs(lead.lift))}% vs your usual posts of the same platform and format.`, status };
}

export const FOLD_LOADING = "Loading";

type BaselineRow = { n: number; prior?: { shared: boolean } | null };

/**
 * Only a row from the creator's own measured posts (n > 0) is a personal benchmark. A row with none is an estimate:
 * from creators their size when the shared prior was used, else general guidance. The card says which, so does this.
 */
export function baselinesLine(notice: BaselinesNotice, data: { platforms: readonly { byFormat: readonly BaselineRow[] }[] } | null): FoldLine {
  if (notice === "loading") return { summary: FOLD_LOADING, status: null };
  if (notice === "error") return { summary: "Your baselines did not load just now.", status: null };
  const rows = (data?.platforms ?? []).flatMap((p) => p.byFormat);
  const personal = rows.filter((f) => f.n > 0).length;
  const cohort = rows.filter((f) => f.n <= 0 && f.prior?.shared).length;
  const general = rows.length - personal - cohort;
  const platforms = (data?.platforms ?? []).filter((p) => p.byFormat.some((f) => f.n > 0)).length;
  if (notice === "cold-start" && !rows.length) return { summary: "Your first profile is being built.", status: null };
  if (!rows.length) return { summary: "Nothing measured yet, so no personal benchmarks.", status: null };
  const extras = [cohort ? `${plural(cohort, "estimate")} from creators your size` : "", general ? plural(general, "general estimate") : ""].filter(Boolean);
  if (!personal) return { summary: `No personal benchmarks yet: ${list(extras)}.`, status: null };
  const lead = `${plural(personal, "personal benchmark")} across ${plural(platforms, "platform")}`;
  return { summary: extras.length ? `${lead}, plus ${list(extras)}.` : `${lead}.`, status: null };
}

export function personalLine(state: { data: { recommendations: readonly { title: string; status: string }[]; reason: string | null } | null; error: string | null }): FoldLine {
  if (state.error) return { summary: "Your personal recommendations did not load just now.", status: null };
  if (!state.data) return { summary: FOLD_LOADING, status: null };
  const recs = state.data.recommendations;
  if (!recs.length) return { summary: state.data.reason ?? "Nothing made for you yet.", status: null };
  return { summary: `First up: ${recs[0].title}`, status: plural(recs.length, "idea") };
}

export const upgradeLine = (planName: string): FoldLine => ({ summary: `Not part of ${planName}. See plans to turn on your baselines and Made for you.`, status: "Paid plans" });

export const weeklyLine = (w: { headline: string }): FoldLine => ({ summary: w.headline, status: null });
