/* R1629 Outlly Live: what the page works out from a board. Pure and client-safe, so the tests read the same words the screen shows. */
import type { Platform } from "../domain";
import { PLATFORM_META } from "../domain";
import { growthPct, nextStep, signed, STATE_WORDS, stepPassed, sumState, type GainKey, type LiveNum, type LiveState, type PostKey, type StepMetric, type Sum, type SumKey } from "./core";
import type { Board, LiveAccount, LivePost, PostDetail, Reached, Totals } from "./types";

export const MODES = [
  { id: "overall", label: "Overall" },
  { id: "platform", label: "By platform" },
  { id: "content", label: "By content" },
] as const;
export type Mode = (typeof MODES)[number]["id"];
export const modeOf = (v: unknown): Mode => (typeof v === "string" && MODES.some((m) => m.id === v) ? (v as Mode) : "overall");

/** The page's address: ?mode= (Overall leaves it out) and ?post= for an open post. */
export function liveHref(mode: Mode, post: string | null): string {
  const q = new URLSearchParams();
  if (post) q.set("post", post);
  else if (mode !== "overall") q.set("mode", mode);
  const s = q.toString();
  return `/analytics/live${s ? `?${s}` : ""}`;
}
const ID = /^[A-Za-z0-9_-]{6,40}$/;
export const postParam = (v: unknown): string | null => (typeof v === "string" && ID.test(v) ? v : null);

export const METRIC_LABEL: Record<PostKey | "followers", string> = { views: "Views", likes: "Likes", comments: "Comments", shares: "Shares", saves: "Saves", reach: "Reach", impressions: "Impressions", watchMin: "Watch time", followers: "Followers" };

export const pickedAccounts = (b: Board, pick: readonly string[]): LiveAccount[] => (pick.length ? b.accounts.filter((a) => pick.includes(a.id)) : b.accounts);
export const pickedPosts = (b: Board, pick: readonly string[]): LivePost[] => (pick.length ? b.posts.filter((p) => pick.includes(p.accountId)) : b.posts);

/** YouTube calls them subscribers; the tile says which it is counting. */
export function followersLabel(accounts: readonly { platform: string }[]): string {
  const yt = accounts.filter((a) => a.platform === "youtube").length;
  return !accounts.length || yt === 0 ? "Followers" : yt === accounts.length ? "Subscribers" : "Followers and subscribers";
}

/** What changed since this page was opened. Null = one of the two has no number, so there is nothing to subtract. */
export function sessionGain(first: Sum | null | undefined, now: Sum): number | null {
  return first && first.n > 0 && now.n > 0 ? now.v - first.v : null;
}
export const sessionWords = (d: number | null) => (d === null ? null : d === 0 ? "No change since you opened this page" : `${signed(d)} since you opened this page`);

/** "+1,204 in the last 24 hours, up 12.4% on the day before". The comparison is left out when there is no day before. */
export function dayWords(day: number, before: number | null): string {
  const head = `${signed(day)} in the last 24 hours`;
  if (before === null) return head;
  const g = growthPct(day, before);
  if (g === null) return day > 0 ? `${head}, none the day before` : head;
  if (g === 0) return `${head}, the same as the day before`;
  return `${head}, ${g > 0 ? "up" : "down"} ${Math.abs(g).toLocaleString("en-US")}% on the day before`;
}

/** How many posts a total is made of, and why some are not in it. Empty when every post is. */
export function sumNote(s: Sum): string {
  if (!s.of) return "No published posts yet";
  if (s.n === s.of) return `From ${s.of.toLocaleString("en-US")} ${s.of === 1 ? "post" : "posts"}`;
  const why = (["na", "syncing", "reconnect", "delayed", "removed"] as LiveState[])
    .filter((k) => (s.miss[k] ?? 0) > 0)
    .map((k) => `${s.miss[k]} ${MISS_WORDS[k]}`)
    .join(", ");
  return `From ${s.n.toLocaleString("en-US")} of ${s.of.toLocaleString("en-US")} posts${why ? ` (${why})` : ""}`;
}
const MISS_WORDS: Record<LiveState, string> = { ok: "", na: "not shared by the platform", syncing: "still syncing", reconnect: "need a reconnect", delayed: "delayed", removed: "removed" };

/** The word to put where a number is missing, and one plain sentence of why. Never a zero. */
export function missing(state: LiveState, key: PostKey | "followers", platform?: string | null): { word: string; why: string } {
  const name = platform && platform in PLATFORM_META ? PLATFORM_META[platform as Platform].name : "The platform";
  const what = METRIC_LABEL[key].toLowerCase();
  switch (state) {
    case "syncing":
      return { word: STATE_WORDS.syncing, why: "The first numbers are on their way." };
    case "delayed":
      return { word: STATE_WORDS.delayed, why: `${name} has not answered lately. Outlly keeps asking.` };
    case "reconnect":
      return { word: STATE_WORDS.reconnect, why: "Sign in to this account again to get its numbers." };
    case "removed":
      return { word: STATE_WORDS.removed, why: "This post is no longer on the platform, or it is private." };
    default:
      // YouTube has these two, only later: its analytics run a day or two behind the view count.
      if (platform === "youtube" && (key === "shares" || key === "watchMin")) return { word: STATE_WORDS.na, why: `YouTube reports ${what} a day or two after the views.` };
      return { word: STATE_WORDS.na, why: key === "views" && platform === "facebook" ? "Facebook gives plays only with the insights permission." : `${name} does not share ${what} here.` };
  }
}

/** The short state beside a number that is there: nothing when it is current. */
export function numberNote(x: LiveNum): string | null {
  if (x.v === null) return null;
  if (x.low) return "A lower number came in and is being checked";
  if (x.s === "delayed") return "May be behind";
  if (x.s === "reconnect") return "Last number before the sign-in ended";
  if (x.s === "removed") return "Last number before it was removed";
  return null;
}

export const sumAsNum = (s: Sum): LiveNum => ({ v: s.n > 0 ? s.v : null, s: sumState(s), at: s.at });

/* ------------------------------------------------------------ time, in words that need no time zone */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
export function span(ms: number): string {
  if (ms < MIN) return "under a minute";
  if (ms < HOUR) return `${Math.floor(ms / MIN)} min`;
  if (ms < 2 * DAY) return plural(Math.floor(ms / HOUR), "hour");
  if (ms < 60 * DAY) return plural(Math.floor(ms / DAY), "day");
  if (ms < 730 * DAY) return plural(Math.floor(ms / (30.44 * DAY)), "month");
  return plural(Math.floor(ms / (365.25 * DAY)), "year");
}
export const agoWords = (at: number | null, now: number): string => (at === null ? "not yet" : now - at < MIN ? "just now" : `${span(now - at)} ago`);

export type Link = "live" | "refresh" | "offline" | "paused" | "hidden";
/** The line under the title: how the page is getting its numbers, and when the last ones came. */
export function linkWords(link: Link, readAt: number | null, now: number): string {
  const last = readAt === null ? "No sync has finished yet" : `Last sync ${agoWords(readAt, now)}`;
  if (link === "offline") return `No connection. Showing the last numbers. ${last}.`;
  if (link === "paused" || link === "hidden") return `Paused while you are away. ${last}.`;
  return `${last}. ${link === "live" ? "New numbers appear the moment a platform reports them." : "Checking for new numbers every 30 seconds."}`;
}

/* ------------------------------------------------------------ milestones */

export function stepWords(n: number): string {
  if (n >= 1_000_000_000) return `${+(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${+(n / 1_000).toFixed(1)}K`;
  return String(n);
}
const METRIC_WORD: Record<StepMetric, string> = { views: "views", likes: "likes", comments: "comments", shares: "shares", saves: "saves", followers: "followers" };
export const metricWord = (m: StepMetric, platform?: string | null) => (m === "followers" && platform === "youtube" ? "subscribers" : METRIC_WORD[m]);

export type Progress = { line: string; left: string; pct: number; pctWords: string; done: string | null; step: number };
/** "64,120 / 100,000", "35,880 views remaining", "64.1%", and "50K milestone achieved" once one is behind. */
export function progressOf(metric: StepMetric, v: number | null, platform?: string | null): Progress | null {
  if (v === null) return null;
  const n = nextStep(metric, v);
  if (!n) return null;
  return {
    line: `${v.toLocaleString("en-US")} / ${n.step.toLocaleString("en-US")}`,
    left: `${n.left.toLocaleString("en-US")} ${metricWord(metric, platform)} remaining`,
    pct: n.pct,
    pctWords: `${n.pct}%`,
    done: n.from > 0 ? `${stepWords(n.from)} milestone achieved` : null,
    step: n.step,
  };
}

/** "10K views", and "within its first 3 hours" when the platform's own clock says so. */
export function reachedWords(r: Reached, platform?: string | null): { what: string; when: string | null } {
  const what = `${stepWords(r.step)} ${metricWord(r.metric, platform)}`;
  return { what, when: r.after !== null && r.after > 0 && r.targetId ? `within its first ${span(r.after)}` : null };
}

/** Milestones to celebrate now: new since the page opened, fresh (a quarter of an hour), and not celebrated before on this device. */
export const CHEER_FRESH_MS = 15 * MIN;
export function freshReached(reached: readonly Reached[], known: ReadonlySet<string>, cheered: ReadonlySet<string>, now: number): Reached[] {
  return reached.filter((r) => !known.has(r.key) && !cheered.has(r.key) && now - r.at <= CHEER_FRESH_MS && now - r.at >= -MIN);
}
/** A total on the screen went over a step: the key says which total, so one celebration per step and selection. */
export function totalCheer(pickKey: string, metric: StepMetric, before: number | null, after: number | null): { key: string; step: number } | null {
  const step = stepPassed(metric, before, after);
  return step === null ? null : { key: `total:${pickKey}:${metric}:${step}`, step };
}
export const CHEERED_MAX = 300;
export function parseCheered(s: string | null | undefined): string[] {
  try {
    const v: unknown = JSON.parse(s ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= 120).slice(-CHEERED_MAX) : [];
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------ where the views come from */

export type Source = { platform: Platform; views: Sum; day: number; accounts: LiveAccount[] };
/** Per platform, biggest first; a platform with no view count comes last, with its word instead of a share. */
export function sourcesOf(accounts: readonly LiveAccount[]): { whole: number; list: Source[] } {
  const by = new Map<Platform, Source>();
  for (const a of accounts) {
    const s = by.get(a.platform) ?? { platform: a.platform, views: { v: 0, n: 0, of: 0, at: null, miss: {}, late: 0 }, day: 0, accounts: [] };
    const v = a.sums.views;
    const miss = { ...s.views.miss };
    for (const [k, n] of Object.entries(v.miss) as [LiveState, number][]) miss[k] = (miss[k] ?? 0) + n;
    s.views = { v: s.views.v + v.v, n: s.views.n + v.n, of: s.views.of + v.of, at: s.views.at === null ? v.at : v.at === null ? s.views.at : Math.max(s.views.at, v.at), miss, late: s.views.late + v.late };
    s.day += a.day.views;
    s.accounts.push(a);
    by.set(a.platform, s);
  }
  const list = [...by.values()].sort((a, b) => Number(b.views.n > 0) - Number(a.views.n > 0) || b.views.v - a.views.v);
  for (const s of list) s.accounts.sort((a, b) => b.sums.views.v - a.sums.views.v);
  return { whole: list.reduce((n, s) => n + s.views.v, 0), list };
}

/* ------------------------------------------------------------ posts */

export const SORTS = [
  { id: "new", label: "Newest" },
  { id: "views", label: "Most views" },
  { id: "moving", label: "Moving now" },
] as const;
export type Sort = (typeof SORTS)[number]["id"];
export function sortPosts(posts: readonly LivePost[], by: Sort): LivePost[] {
  const list = [...posts];
  if (by === "views") return list.sort((a, b) => (b.n.views.v ?? -1) - (a.n.views.v ?? -1));
  if (by === "moving") return list.sort((a, b) => b.day - a.day || (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
  return list.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
}
export function searchPosts(posts: readonly LivePost[], q: string): LivePost[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length ? posts.filter((p) => words.every((w) => p.title.toLowerCase().includes(w))) : [...posts];
}
/** Posts gaining views today, most first. */
export const movingNow = (posts: readonly LivePost[], n = 5): LivePost[] => sortPosts(posts.filter((p) => p.day > 0), "moving").slice(0, n);

/** Against the creator's own usual: "2.3x your usual at this age", or the plain usual when the post is too young to compare. */
export function usualWords(d: Pick<PostDetail, "usual" | "post">): string | null {
  const v = d.post.n.views.v;
  const at = d.usual.byNow ?? null;
  if (v !== null && at !== null && at > 0) {
    const x = v / at;
    if (x >= 1.15) return `${x >= 10 ? Math.round(x) : Math.round(x * 10) / 10} times your usual at this age (${at.toLocaleString("en-US")} views)`;
    if (x <= 0.85) return `${Math.round((1 - x) * 100)}% under your usual at this age (${at.toLocaleString("en-US")} views)`;
    return `Right at your usual for this age (${at.toLocaleString("en-US")} views)`;
  }
  return d.usual.total !== null ? `Your usual post ends near ${d.usual.total.toLocaleString("en-US")} views` : null;
}

/** Watch time is kept in minutes; from ten hours it reads better in hours. */
export function watchOf(min: number): { n: number; unit: string } {
  return min >= 600 ? { n: Math.round(min / 60), unit: "hours" } : { n: Math.round(min), unit: "min" };
}

/* ------------------------------------------------------------ the growth line */

export type Chart = { d: string; area: string; lo: number; hi: number; from: number; to: number; last: { x: number; y: number } };
/** An SVG path through the recorded reads, in a w by h box. Null under two reads: one point is not a line. */
export function chartOf(line: readonly [number, number][], w: number, h: number, pad = 4): Chart | null {
  if (line.length < 2) return null;
  const from = line[0][0];
  const to = line[line.length - 1][0];
  if (to <= from) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const [, v] of line) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const range = hi - lo || 1;
  const x = (t: number) => pad + ((t - from) / (to - from)) * (w - 2 * pad);
  const y = (v: number) => h - pad - ((v - lo) / range) * (h - 2 * pad);
  const pts = line.map(([t, v]) => [Math.round(x(t) * 10) / 10, Math.round(y(v) * 10) / 10] as const);
  const d = pts.map(([px, py], i) => `${i ? "L" : "M"}${px} ${py}`).join(" ");
  const end = pts[pts.length - 1];
  return { d, area: `${d} L${end[0]} ${h} L${pts[0][0]} ${h} Z`, lo, hi, from, to, last: { x: end[0], y: end[1] } };
}

export const SUM_TILES: readonly SumKey[] = ["likes", "comments", "shares", "saves", "impressions", "watchMin"];
export const POST_TILES: readonly PostKey[] = ["likes", "comments", "shares", "saves", "reach", "impressions", "watchMin"];
export const GAIN_SET: ReadonlySet<string> = new Set<GainKey>(["views", "likes", "comments", "shares", "saves"]);
export type { Totals };
