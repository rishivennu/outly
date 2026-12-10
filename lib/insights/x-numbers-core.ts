import { engagementRate, type MetricKey } from "./post-core";

/**
 * R1432: X post numbers, the pure part (schedule and metric mapping). X bills every post a read returns
 * ($0.005 for GET /2/tweets), so each post is read on a fixed, frugal schedule instead of the 30 minute
 * cadence the free platforms get: about 1 hour, 1 day, 7 days and 30 days after it went live, never twice
 * in one UTC day (X charges a post once per UTC day anyway), and never again after the 30 day read.
 */
export const X_READ_AT_MS = [3600_000, 24 * 3600_000, 7 * 864e5, 30 * 864e5] as const;
/** GET /2/tweets takes up to 100 ids per call. */
export const X_IDS_PER_CALL = 100;
/** A post that missed its 30 day read by more than this (the switch was off then) is left alone. */
export const X_LOOKBACK_DAYS = 35;
/**
 * Billed post reads per calendar month (UTC) across the app. 2,000 reads at $0.005 is $10 a month, which covers
 * 500 X posts on the four-read schedule: 25 Creator studios at their typical 20 X posts a month.
 */
export const X_MONTHLY_READS_DEFAULT = 2000;
/** lastSyncError of a post X left out of two answers in a row (deleted or protected): it is not asked for again. */
export const X_NOT_RETURNED = "X_NOT_RETURNED";
/** lastSyncError of a post X left out once: it is asked again at its next mark. */
export const X_MISSING = "X_MISSING";
/** lastSyncError of a first read that lacked a count: nothing was stored, since history can't hold "unknown". */
export const X_PARTIAL = "X_PARTIAL";
/**
 * Share of the monthly ceiling one UTC day may spend. A tenth: normal use at the default ceiling is
 * 2,000 / 30 = about 67 reads a day, so 200 a day leaves 3x headroom, while switching on with a backlog
 * spends at most 200 reads ($1) on day one instead of the whole month.
 */
export const X_DAY_SHARE = 0.1;
/** Share of the day's reads that post-sheet refreshes may take, so clicks can't starve the scheduled reads. */
export const X_REFRESH_SHARE = 0.5;
/** Sheet refreshes one studio (the account owner) may make per UTC day. */
export const X_REFRESHES_PER_STUDIO_DAY = 10;
/** GET /2/tweets is aborted when its status and headers take longer than this (connecting included). */
export const X_LOOKUP_TIMEOUT_MS = 5_000;
/**
 * Once X has answered 200 the read is billed, so its body gets its own, longer bound instead of being dropped at the
 * lookup timeout. A call starts only when both bounds plus its writes fit in the time left (xRowsThatFit).
 */
export const X_BODY_TIMEOUT_MS = 10_000;
/**
 * A lookup X did not answer (timeout, dropped connection) may still have been billed, and nothing was stored. It
 * pauses every X read: this long the first time, doubling while unanswered calls continue, at most X_MAX_WAIT_MS.
 */
export const X_SLOW_PAUSE_MS = 30 * 60_000;
/** While that streak is open, a call carries this many posts: a probe, so a dead slow X costs one read per try. */
export const X_PROBE_IDS = 1;
/** Budgeted time to store one returned post (history row + target update, 4 at a time in practice). */
export const X_WRITE_MS_PER_ROW = 20;
/** A retry-after or x-rate-limit-reset longer than this is treated as this (an odd header can't pause for days). */
export const X_MAX_WAIT_MS = 6 * 3600_000;
/** First cooldown of an account whose read failed; it doubles on each failure in a row, up to a day. */
export const X_COOLDOWN_MS = 30 * 60_000;
export const X_MAX_COOLDOWN_MS = 24 * 3600_000;

export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const utcMonth = (ms: number) => new Date(ms).toISOString().slice(0, 7);

/** Is a scheduled read due? `lastRead` is the post's last X read (metricsCheckedAt), null when never read. */
export function xReadDue(publishedAt: number, lastRead: number | null, now: number): boolean {
  const age = now - publishedAt;
  if (age > X_LOOKBACK_DAYS * 864e5) return false;
  if (lastRead !== null && utcDay(lastRead) === utcDay(now)) return false;
  let mark = -1;
  for (const m of X_READ_AT_MS) if (age >= m) mark = publishedAt + m;
  if (mark < 0) return false;
  return lastRead === null || lastRead < mark;
}

/** One on-demand refresh per post per UTC day, counting scheduled reads too. */
export const xRefreshAllowed = (lastRead: number | null, now: number) => lastRead === null || utcDay(lastRead) !== utcDay(now);

/** Refresh only while the schedule would still read the post (35 days), so an old post can't be bought daily forever. */
export const xInRefreshWindow = (publishedAt: number, now: number) => now >= publishedAt && now - publishedAt <= X_LOOKBACK_DAYS * 864e5;

export const xDayCap = (monthly: number) => (monthly > 0 ? Math.max(1, Math.floor(monthly * X_DAY_SHARE)) : 0);
export const xRefreshDayCap = (monthly: number) => Math.floor(xDayCap(monthly) * X_REFRESH_SHARE);
/** Under this monthly ceiling the refresh share rounds to 0 reads a day: the sheet's Refresh is off. */
export const X_REFRESH_MIN_CEILING = 20;

/** Posts one call may carry so its writes fit in `leftMs` after the lookup timeout (0 = don't start it). */
export const xRowsThatFit = (leftMs: number) => Math.max(0, Math.min(X_IDS_PER_CALL, Math.floor((leftMs - X_LOOKUP_TIMEOUT_MS - X_BODY_TIMEOUT_MS) / X_WRITE_MS_PER_ROW)));

/** The pause after the `streak`th unanswered call in a row (1 = the first): 30 min, 1 h, 2 h, 4 h, then 6 h. */
export const xSlowPauseMs = (streak: number) => Math.min(X_SLOW_PAUSE_MS * 2 ** Math.max(0, streak - 1), X_MAX_WAIT_MS);

/** The next account cooldown: 30 minutes, doubling while the failures continue, at most a day. */
export const xNextCooldownMs = (previousMs: number | null) => (previousMs && previousMs > 0 ? Math.min(previousMs * 2, X_MAX_COOLDOWN_MS) : X_COOLDOWN_MS);

/** The ceiling's own counter for one UTC month (a Setting row): reads reserved this month, today, and today by refreshes. */
export type XUsage = { used: number; day: string; dayUsed: number; dayRefresh: number };
const count = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

/** Throws on a value that isn't a counter: the caller then stops reading (fail closed). */
export function parseUsage(raw: string | null): XUsage {
  if (raw === null) return { used: 0, day: "", dayUsed: 0, dayRefresh: 0 };
  const v = JSON.parse(raw) as Record<string, unknown>;
  const used = count(v.used);
  const dayUsed = count(v.dayUsed);
  const dayRefresh = count(v.dayRefresh);
  if (used === null || dayUsed === null || dayRefresh === null || typeof v.day !== "string") throw new Error("x-numbers: bad usage counter");
  return { used, day: v.day, dayUsed, dayRefresh };
}

const onDay = (u: XUsage, day: string): XUsage => (u.day === day ? u : { ...u, day, dayUsed: 0, dayRefresh: 0 });

/** How many of `n` reads fit under the month, the day and (for a refresh) the refresh share, and the counter after taking them. */
export function reserveFrom(u: XUsage, n: number, monthly: number, day: string, refresh = false): { got: number; next: XUsage } {
  const s = onDay(u, day);
  let got = Math.min(n, monthly - s.used, xDayCap(monthly) - s.dayUsed);
  if (refresh) got = Math.min(got, xRefreshDayCap(monthly) - s.dayRefresh);
  got = Math.max(0, Math.floor(got));
  return { got, next: got ? { used: s.used + got, day, dayUsed: s.dayUsed + got, dayRefresh: s.dayRefresh + (refresh ? got : 0) } : s };
}

/** Gives back reads X did not bill (posts it left out, or a call it refused). Today's counts only when still today. */
export function releaseFrom(u: XUsage, n: number, day: string, refresh = false): XUsage {
  const sameDay = u.day === day;
  return {
    used: Math.max(0, u.used - n),
    day: u.day,
    dayUsed: sameDay ? Math.max(0, u.dayUsed - n) : u.dayUsed,
    dayRefresh: sameDay && refresh ? Math.max(0, u.dayRefresh - n) : u.dayRefresh,
  };
}

/** Every count the history stores for X. A post's first stored row needs all of them (see X_PARTIAL). */
export const X_STORED = ["views", "likes", "comments", "shares", "saves"] as const;
export const xComplete = (m: Partial<Record<MetricKey, number>>) => X_STORED.every((k) => m[k] !== undefined);

export type XPublicMetrics = {
  impression_count?: number;
  like_count?: number;
  reply_count?: number;
  retweet_count?: number;
  repost_count?: number;
  quote_count?: number;
  bookmark_count?: number;
};

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Impressions as views, replies as comments, reposts plus quotes as shares, bookmarks as saves. A field X left out stays out. */
export function xMetrics(pm: XPublicMetrics | undefined): Partial<Record<MetricKey, number>> {
  const m: Partial<Record<MetricKey, number>> = {};
  if (!pm) return m;
  const put = (k: MetricKey, v: number | null) => {
    if (v !== null) m[k] = v;
  };
  put("views", n(pm.impression_count));
  put("likes", n(pm.like_count));
  put("comments", n(pm.reply_count));
  const reposts = n(pm.retweet_count) ?? n(pm.repost_count);
  const quotes = n(pm.quote_count);
  if (reposts !== null || quotes !== null) m.shares = (reposts ?? 0) + (quotes ?? 0);
  put("saves", n(pm.bookmark_count));
  const er = engagementRate(m, "views");
  if (er !== null) m.engagementRate = er;
  return m;
}
