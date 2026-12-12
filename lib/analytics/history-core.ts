import type { Platform } from "../domain";
import type { DashboardStatus, LivePost } from "../live/types";

/**
 * Day-one account history: the recent posts an Instagram or YouTube account already has, read from the live
 * dashboard the platform answered, so a creator who has not published through Outlly yet still sees real numbers.
 * Pure: the route reads the dashboards and the published targets, this decides what is shown.
 */
export const HISTORY_PLATFORMS = ["instagram", "youtube"] as const satisfies readonly Platform[];
export type HistoryPlatform = (typeof HISTORY_PLATFORMS)[number];
export const HISTORY_MAX_DAYS = 30;
/** Windows both the Instagram and YouTube dashboards answer (lib/live/ranges.ts); Instagram tops out at 28. */
const HISTORY_WINDOWS = [7, 28] as const;
export const HISTORY_TOP = 5;
/** Accounts read per request. Each is a cached dashboard read, but a large workspace must not fan out to every account. */
export const HISTORY_MAX_ACCOUNTS = 6;
/** How many posts the live dashboards ask the platform for (lib/live/instagram.ts and youtube.ts). */
export const DASHBOARD_POST_LIMIT = 24;
const DAY_MS = 86_400_000;
const TITLE_MAX = 120;

export const isHistoryPlatform = (p: string): p is HistoryPlatform => (HISTORY_PLATFORMS as readonly string[]).includes(p);

/**
 * The one window the posts are cut to AND the dashboards are read with, so the label, the cut and the cached
 * dashboard agree: 28 days when the plan keeps that much, else 7 (never past the plan, never over 30).
 */
export function historyDays(planMaxDays: number) {
  const fit = HISTORY_WINDOWS.filter((d) => d <= planMaxDays && d <= HISTORY_MAX_DAYS);
  return fit.length ? fit[fit.length - 1] : HISTORY_WINDOWS[0];
}

const HOSTS: Record<HistoryPlatform, RegExp> = {
  instagram: /^(www\.)?instagram\.com$/,
  youtube: /^((www|m)\.)?youtube\.com$|^youtu\.be$/,
};

/** A link out is only kept when it is https on the platform's own site; anything else is dropped, never rewritten. */
export function safePostUrl(platform: HistoryPlatform, raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password && HOSTS[platform].test(u.hostname) ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Thumbnails come from the platform's CDN; only https is shown. */
export function safeThumb(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).protocol === "https:" ? raw : null;
  } catch {
    return null;
  }
}

/** "outlly" = this account's published target holds this platform id. "unmatched" says only that no target matched. */
export type Provenance = "outlly" | "unmatched";

export type HistoryPost = {
  id: string;
  title: string;
  url: string | null;
  thumb: string | null;
  publishedAt: string;
  format: string;
  views: number | null;
  likes: number | null;
  comments: number | null;
  provenance: Provenance;
};

/** A sum over the posts that reported the metric; `value` is null when none did, so a missing count never reads as 0. */
export type MetricSum = { value: number | null; reported: number };

export type HistoryAccount = {
  accountId: string;
  platform: HistoryPlatform;
  username: string;
  status: DashboardStatus;
  /** The dashboard's own words when it has no numbers (reconnect, platform didn't answer). */
  message: string | null;
  /** Distinct posts the platform returned (its newest ones, any date): what the numbers below were sampled from. */
  sampled: number;
  /** Distinct posts in the window. */
  posts: number;
  /** Of those, published through Outlly: already scored by the direct post numbers, so left out of `totals` and `top`. */
  fromOutlly: number;
  /** Sums over the window's posts that did not come from Outlly. */
  totals: { views: MetricSum; likes: MetricSum; comments: MetricSum };
  top: HistoryPost[];
  /** The platform returned only its newest posts and all of them are in the window, so older ones in it may be missing. */
  partial: boolean;
};

/** `scope` is the key of the accounts this answer covers; the page sends it back so an answer for another pick is refused. */
export type HistoryAnswer = { scope: string; days: number; maxDays: number; accounts: HistoryAccount[]; skipped: number; fetchedAt: string };

export type HistoryFailure = "changed" | "gone" | "signed_out" | "error";

/** 409 = the page was drawn for another scope; 404 = that account is not one this person may see (any more); 401 = the session ended. */
export const historyFailure = (status: number | undefined): HistoryFailure => (status === 409 ? "changed" : status === 404 ? "gone" : status === 401 ? "signed_out" : "error");

/**
 * What the section may draw: only an answer fetched for the URL on screen now and for this page's scope. An answer
 * for an earlier pick (drill A landing after B was chosen) or another scope is never shown, not even for a frame.
 */
export function shownAnswer(want: string, scope: string, got: { url: string; data: HistoryAnswer } | null): HistoryAnswer | null {
  return got && got.url === want && got.data.scope === scope ? got.data : null;
}

/** The URL for one view of the section: the scope key is in it, so a remembered answer is never reused for another scope. */
export const historyUrl = (scope: string, account: string | null) => `/api/analytics/history?scope=${encodeURIComponent(scope)}${account ? `&account=${encodeURIComponent(account)}` : ""}`;

const num = (n: unknown): number | null => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null);

function sum(posts: HistoryPost[], k: "views" | "likes" | "comments"): MetricSum {
  const known = posts.map((p) => p[k]).filter((v): v is number => v !== null);
  return { value: known.length ? known.reduce((a, b) => a + b, 0) : null, reported: known.length };
}

function title(raw: string) {
  const t = raw.replace(/\s+/g, " ").trim();
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1).trimEnd()}…` : t || "Untitled post";
}

/** Most views first; a post the platform gave no view count for sorts after every counted one, newest first. */
export function rankHistory(posts: HistoryPost[]): HistoryPost[] {
  return [...posts].sort((a, b) => (b.views ?? -1) - (a.views ?? -1) || Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

export function buildAccountHistory(input: {
  account: { id: string; platform: HistoryPlatform; username: string };
  dash: { status: DashboardStatus; message?: string; posts: LivePost[]; totals?: { posts: number | null } } | null;
  /** Platform ids of this account's published, non-practice targets. */
  published: ReadonlySet<string>;
  days: number;
  now: number;
}): HistoryAccount {
  const { account, dash, published, days, now } = input;
  const base = { accountId: account.id, platform: account.platform, username: account.username };
  const blank = { sampled: 0, posts: 0, fromOutlly: 0, totals: { views: sum([], "views"), likes: sum([], "likes"), comments: sum([], "comments") }, top: [], partial: false };
  if (!dash) return { ...base, ...blank, status: "error", message: "We couldn't read this account just now. Try again in a minute." };
  if (dash.status !== "ok") return { ...base, ...blank, status: dash.status, message: dash.message ?? null };
  const since = now - days * DAY_MS;
  // A provider id seen twice (a paged list that shifted) is one post: the first copy wins, before anything is counted.
  const seen = new Set<string>();
  const all = dash.posts.filter((p) => p.id && Number.isFinite(Date.parse(p.publishedAt)) && !seen.has(p.id) && !!seen.add(p.id));
  const inside = all.filter((p) => Date.parse(p.publishedAt) >= since && Date.parse(p.publishedAt) <= now + DAY_MS);
  const posts: HistoryPost[] = inside.map((p) => ({
    id: p.id,
    title: title(p.title ?? ""),
    url: safePostUrl(account.platform, p.url),
    thumb: safeThumb(p.thumb),
    publishedAt: p.publishedAt,
    format: p.format,
    views: num(p.views),
    likes: num(p.likes),
    comments: num(p.comments),
    provenance: published.has(p.id) ? "outlly" : "unmatched",
  }));
  const total = dash.totals?.posts ?? null;
  const partial = all.length > 0 && inside.length === all.length && (total === null ? all.length >= DASHBOARD_POST_LIMIT : total > all.length);
  const own = posts.filter((p) => p.provenance !== "outlly");
  return {
    ...base,
    status: "ok",
    message: null,
    sampled: all.length,
    posts: posts.length,
    fromOutlly: posts.length - own.length,
    totals: { views: sum(own, "views"), likes: sum(own, "likes"), comments: sum(own, "comments") },
    top: rankHistory(own).slice(0, HISTORY_TOP),
    partial,
  };
}
