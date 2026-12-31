/*
 * R1629 Outlly Live, pure and client-safe: what a kept number is, when a lower one is believed, the word shown where there
 * is no number, the next milestone, what was gained since when, and which digits of a counter really changed. Nothing here
 * reads a clock, a database or a platform.
 *
 * One rule holds everywhere: a number on this page is one a platform answered with. A missing one is a word, never 0,
 * and nothing is ever counted up between two answers.
 */
import { STEPS, type Read } from "../milestones/core";
import type { SyncStatus } from "../analytics/read-core";

export const POST_KEYS = ["views", "likes", "comments", "shares", "saves", "reach", "impressions", "watchMin"] as const;
export type PostKey = (typeof POST_KEYS)[number];
export const ACCOUNT_KEYS = ["followers"] as const;
export type AccountKey = (typeof ACCOUNT_KEYS)[number];
export type LiveKey = PostKey | AccountKey;
/** The counters that can be added up over posts. Reach is people, and the same person sees two posts, so it is not here. */
export const SUM_KEYS = ["views", "likes", "comments", "shares", "saves", "impressions", "watchMin"] as const;
export type SumKey = (typeof SUM_KEYS)[number];
/** What TargetMetric keeps increases of, so a gain over time can be told. */
export const GAIN_KEYS = ["views", "likes", "comments", "shares", "saves"] as const;
export type GainKey = (typeof GAIN_KEYS)[number];

/**
 * What each platform's reader can give for one post (lib/insights/post.ts CAN). LinkedIn and X count a view as an
 * impression, so there the two are one number; no other platform still reports impressions for a post.
 */
export const GIVES: Record<string, readonly PostKey[]> = {
  instagram: ["views", "likes", "comments", "shares", "saves", "reach", "watchMin"],
  youtube: ["views", "likes", "comments", "shares", "watchMin"],
  facebook: ["views", "likes", "comments", "shares", "reach", "watchMin"],
  threads: ["views", "likes", "comments", "shares"],
  tiktok: ["views", "likes", "comments", "shares"],
  bluesky: ["likes", "comments", "shares"],
  linkedin: ["views", "impressions", "likes", "comments", "shares", "reach"],
  x: ["views", "impressions", "likes", "comments", "shares", "saves"],
};
export const gives = (platform: string, key: PostKey) => (GIVES[platform] ?? []).includes(key);
/** The platforms whose accounts answer with a follower count (lib/live/*.ts). */
export const COUNTS_FOLLOWERS = new Set(["instagram", "youtube", "facebook", "threads", "tiktok", "x"]);

/* ------------------------------------------------------------ keeping what a platform said */

/** `low`: a lower number the platform gave since, not believed yet (first said `at`, last said `v`, `n` times). */
export type Kept = { v: number; at: number; low?: { v: number; at: number; n: number } };
export type Numbers = Partial<Record<LiveKey, Kept>>;

const MIN = 60_000;
const HOUR = 60 * MIN;
/** A step down this small is ordinary (an unlike, spam removed) and is shown at once. */
const smallDrop = (from: number, to: number) => from - to <= Math.max(3, from * 0.02);
/** A count that falls to almost nothing is nearly always a bad answer: Instagram said about 0 for old Reels on 12-14. */
const collapse = (from: number, to: number) => from >= 50 && to < from * 0.1;
export const LOW_AGAIN_MS = 5 * MIN;
export const COLLAPSE_MS = 12 * HOUR;

/** One number the platform just gave, against the one kept. */
export function keepOne(had: Kept | undefined, v: number, at: number): { kept: Kept; changed: boolean } {
  if (!had || v > had.v || smallDrop(had.v, v)) return { kept: { v, at }, changed: !had || had.v !== v };
  if (v === had.v) return { kept: { v, at }, changed: false };
  const low = had.low ? { v, at: had.low.at, n: had.low.n + 1 } : { v, at, n: 1 };
  const enough = low.n >= 2 && at - low.at >= (collapse(had.v, v) ? COLLAPSE_MS : LOW_AGAIN_MS);
  return enough ? { kept: { v, at }, changed: true } : { kept: { v: had.v, at: had.at, low }, changed: false };
}

/** A whole answer. A number the platform left out keeps its last value and its own time, so it reads as not fresh. */
export function keepAll(had: Numbers, said: Partial<Record<LiveKey, number>>, at: number): { numbers: Numbers; changed: LiveKey[] } {
  const numbers: Numbers = { ...had };
  const changed: LiveKey[] = [];
  for (const [k, raw] of Object.entries(said) as [LiveKey, number][]) {
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) continue;
    const r = keepOne(had[k], k === "watchMin" ? Math.round(raw * 10) / 10 : Math.round(raw), at);
    numbers[k] = r.kept;
    if (r.changed) changed.push(k);
  }
  return { numbers, changed };
}

export function parseNumbers(s: string | null | undefined): Numbers {
  if (!s) return {};
  try {
    const j = JSON.parse(s) as unknown;
    if (!j || typeof j !== "object") return {};
    const out: Numbers = {};
    for (const [k, x] of Object.entries(j as Record<string, Kept>)) if (x && Number.isFinite(x.v) && Number.isFinite(x.at)) out[k as LiveKey] = x;
    return out;
  } catch {
    return {};
  }
}

/* ------------------------------------------------------------ the reads of the last days */

/** [unix minute, views]: every read, also the ones that found nothing new, which TargetMetric does not keep. */
export type Trail = [number, number][];
const TRAIL_DAYS = 8;
/** How far apart two kept reads are, by their age: all of the last three hours, then half-hourly, then six-hourly. */
const spacing = (ageMin: number) => (ageMin <= 180 ? 0 : ageMin <= 2880 ? 30 : 360);

export function addTrail(trail: Trail, at: number, views: number): Trail {
  const now = Math.floor(at / MIN);
  const all: Trail = [...trail.filter(([m]) => m < now && now - m <= TRAIL_DAYS * 1440), [now, views]];
  // A count that did not move needs its first and its last read only.
  const flat = all.filter((p, i) => i === 0 || i === all.length - 1 || !(all[i - 1][1] === p[1] && all[i + 1][1] === p[1]));
  const out: Trail = [];
  for (let i = flat.length - 1; i >= 0; i--) {
    const p = flat[i];
    const newer = out.at(-1);
    if (!newer || i === 0 || newer[0] - p[0] >= spacing(now - p[0])) out.push(p);
  }
  return out.reverse();
}

export function parseTrail(s: string | null | undefined): Trail {
  if (!s) return [];
  try {
    const j = JSON.parse(s) as unknown;
    return Array.isArray(j) ? (j.filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) as Trail) : [];
  } catch {
    return [];
  }
}

/** The stored increases as running totals, with the trail's own reads between them. Oldest first, one per moment. */
export function readsFrom(rows: { at: number; views: number }[], trail: Trail): Read[] {
  let total = 0;
  const stored = rows.map((r) => ({ at: r.at, total: (total += Math.max(0, r.views)) }));
  const own = trail.map(([m, v]) => ({ at: m * MIN, total: v }));
  const from = own[0]?.at ?? Infinity;
  // Where both know, the trail is what the platform said; the stored total cannot go down.
  return [...stored.filter((r) => r.at < from), ...own].sort((a, b) => a.at - b.at);
}

export type Gain = { n: number; since: number } | null;
/**
 * What was gained in the last `ms`: from the read closest to its start to the newest one, with the moment it is
 * counted from. Null when nothing was read near the start or lately: then the true answer is that it is not known.
 */
export function gainedOver(reads: Read[], now: number, ms: number, publishedAt: number | null): Gain {
  const last = reads.at(-1);
  const start = now - ms;
  if (!last || last.at < now - ms / 2) return null;
  if (publishedAt !== null && publishedAt >= start) return { n: last.total, since: publishedAt };
  let best: Read | null = null;
  for (const r of reads) if (r !== last && Math.abs(r.at - start) <= ms / 4 && (!best || Math.abs(r.at - start) < Math.abs(best.at - start))) best = r;
  if (best) return { n: last.total - best.total, since: best.at };
  // Nothing read near the start, but the count is what it was before it: nothing was gained, and that is known.
  const earlier = reads.filter((r) => r.at <= start).at(-1);
  return earlier && earlier.total === last.total ? { n: 0, since: start } : null;
}

/** At most `max` points of a line that keep its first, its last and an even spread between. */
export function thin<T>(list: T[], max: number): T[] {
  if (list.length <= max) return list;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(list[Math.round((i * (list.length - 1)) / (max - 1))]);
  return out;
}

/* ------------------------------------------------------------ a number, or the word in its place */

export type LiveState = "ok" | "syncing" | "delayed" | "reconnect" | "na" | "removed";
/** `v` null = there is no number; `s` says why, and is not "ok" then. `at` = when the platform last gave it. */
export type LiveNum = { v: number | null; s: LiveState; at: number | null; /** the platform gave a lower number that is being checked */ low?: true };

export const STATE_WORDS: Record<LiveState, string> = { ok: "Live", syncing: "Syncing", delayed: "Delayed", reconnect: "Reconnect required", na: "Not available", removed: "Removed" };

export type NumberInput = {
  platform: string;
  kept: Kept | undefined;
  /** When the platform last answered about this post at all; null = no answer kept yet. */
  readAt: number | null;
  /** The stored total from before this page kept answers; 0 there can also mean "left out", so 0 is not a number here. */
  stored?: number;
  storedAt?: number | null;
  status: SyncStatus;
  removed?: boolean;
};

export function liveNum(key: PostKey, i: NumberInput): LiveNum {
  if (!gives(i.platform, key)) return { v: null, s: "na", at: null };
  const old = i.readAt === null && (i.stored ?? 0) > 0 ? { v: i.stored!, at: i.storedAt ?? 0 } : null;
  const k = i.kept ?? old;
  const v = k ? k.v : null;
  const at = k ? k.at || null : null;
  const low = i.kept?.low ? { low: true as const } : {};
  if (i.removed) return { v, s: "removed", at };
  // The platform answered and left this one out: it does not share it for this post (a hidden like count, plays without the permission).
  if (v === null && i.readAt !== null) return { v, s: i.status === "expired" ? "reconnect" : "na", at };
  if (i.status === "expired") return { v, s: "reconnect", at };
  if (i.status === "sync_failed" || i.status === "stale") return { v, s: "delayed", at };
  if (v === null) return { v, s: "syncing", at };
  if (i.kept && i.readAt !== null && i.kept.at < i.readAt && !i.kept.low) return { v, s: "delayed", at };
  return { v, s: "ok", at, ...low };
}

export function followersNum(platform: string, kept: Kept | undefined, day: { v: number; at: number } | null, status: SyncStatus): LiveNum {
  if (!COUNTS_FOLLOWERS.has(platform)) return { v: null, s: "na", at: null };
  const k = kept && (!day || kept.at >= day.at) ? kept : day;
  const v = k ? k.v : null;
  const at = k ? k.at : null;
  if (status === "expired") return { v, s: "reconnect", at };
  if (status === "sync_failed" || status === "stale") return { v, s: "delayed", at };
  return v === null ? { v, s: "syncing", at } : { v, s: "ok", at };
}

/** A sum over posts: how many of them have a number, and how many could have one. */
export type Sum = { v: number; n: number; of: number; /** newest answer in it */ at: number | null; /** posts left out, by reason */ miss: Partial<Record<LiveState, number>>; /** posts in it whose number may be behind */ late: number };
export const noSum = (): Sum => ({ v: 0, n: 0, of: 0, at: null, miss: {}, late: 0 });
export function addNum(s: Sum, x: LiveNum): void {
  s.of++;
  if (x.v === null) {
    s.miss[x.s] = (s.miss[x.s] ?? 0) + 1;
    return;
  }
  s.v += x.v;
  s.n++;
  if (x.s === "delayed" || x.s === "reconnect") s.late++;
  if (x.at !== null) s.at = Math.max(s.at ?? 0, x.at);
}
export function addSum(a: Sum, b: Sum): Sum {
  const miss = { ...a.miss };
  for (const [k, n] of Object.entries(b.miss) as [LiveState, number][]) miss[k] = (miss[k] ?? 0) + n;
  return { v: a.v + b.v, n: a.n + b.n, of: a.of + b.of, at: a.at === null ? b.at : b.at === null ? a.at : Math.max(a.at, b.at), miss, late: a.late + b.late };
}
/** The state of a sum. With no number at all, the reason that can still change comes before "Not available". */
export function sumState(s: Sum): LiveState {
  if (s.n > 0) return s.late === s.n ? "delayed" : "ok";
  return (["reconnect", "syncing", "delayed", "na"] as const).find((k) => (s.miss[k] ?? 0) > 0) ?? "na";
}

/** Likes, comments, shares and saves over views, only from posts that gave a view count. Null = nothing to divide. */
export type Engaged = { acts: number; views: number };
export function engagedOf(n: Partial<Record<PostKey, LiveNum>>): Engaged | null {
  const views = n.views?.v ?? 0;
  const parts = [n.likes, n.comments, n.shares, n.saves].map((x) => x?.v ?? null).filter((x): x is number => x !== null);
  return views > 0 && parts.length ? { acts: parts.reduce((a, b) => a + b, 0), views } : null;
}
export const engagementOf = (e: Engaged | null | undefined): number | null => (e && e.views > 0 ? Math.round((e.acts / e.views) * 10_000) / 100 : null);

/** One share of a whole in words: 62.4%, and never a rounded 0% or 100% for something that is neither. */
export function sharePct(part: number, whole: number): string {
  if (whole <= 0 || part <= 0) return "0%";
  const p = (part / whole) * 100;
  if (part >= whole) return "100%";
  if (p < 0.1) return "under 0.1%";
  return `${Math.min(99.9, Math.round(p * 10) / 10)}%`;
}

/** Growth against the period before; null when that period had nothing to compare with. */
export function growthPct(now: number, before: number): number | null {
  return before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null;
}

/* ------------------------------------------------------------ milestones */

export type StepMetric = GainKey | "followers";
export type Next = { step: number; from: number; left: number; /** 0 to 99.9, rounded down so a step never looks reached early */ pct: number };
export function nextStep(metric: StepMetric, v: number): Next | null {
  const list = STEPS[metric];
  const i = list.findIndex((s) => s > v);
  if (i === -1) return null;
  const step = list[i];
  return { step, from: i ? list[i - 1] : 0, left: step - v, pct: Math.min(99.9, Math.floor((Math.max(0, v) / step) * 1000) / 10) };
}
/** The highest step between two numbers on the screen; null when none was passed. */
export function stepPassed(metric: StepMetric, before: number | null, after: number | null): number | null {
  if (before === null || after === null || after <= before) return null;
  return STEPS[metric].filter((s) => before < s && after >= s).at(-1) ?? null;
}

/* ------------------------------------------------------------ the rolling counter */

export type Cell = { /** place from the right, so a digit keeps its column when the number grows */ id: string; digit: number | null; text: string };
/** 1,284 as columns: digits and separators, keyed from the right. */
export function cellsOf(n: number): Cell[] {
  const s = Math.max(0, Math.floor(n)).toLocaleString("en-US");
  const out: Cell[] = [];
  let place = 0;
  for (let i = s.length - 1; i >= 0; i--) {
    const c = s[i];
    if (c === ",") out.push({ id: `c${place}`, digit: null, text: c });
    else out.push({ id: `d${place++}`, digit: +c, text: c });
  }
  return out.reverse();
}
/** The columns whose digit differs between two numbers: only these move. */
export function changedCells(before: number, after: number): Set<string> {
  const was = new Map(cellsOf(before).map((c) => [c.id, c.text]));
  return new Set(cellsOf(after).filter((c) => c.digit !== null && was.get(c.id) !== c.text).map((c) => c.id));
}
/** How far one column travels, always the way the number went: 9 to 0 is one step up, not nine down. */
export function rollBy(from: number, to: number, up: boolean): number {
  const d = to - from;
  return up ? (d < 0 ? d + 10 : d) : d > 0 ? d - 10 : d;
}

export const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "\u2212" : ""}${Math.abs(Math.round(n)).toLocaleString("en-US")}`;
