/**
 * R1619: the one read model for stored post numbers. Pure and client-safe. Before, about ten readers each summed
 * TargetMetric rows their own way and showed `?? 0`, so a post never read, an account signed out, or a metric the
 * platform never reports all looked like a real 0. Every number now comes with what it is:
 *  - ok: read, and the platform reports it (a real 0 stays 0);
 *  - pending: never read yet (a new post, or the first read has not happened);
 *  - not_exposed: the platform never reports this metric for a post;
 *  - expired: the account needs reconnecting, is disconnected, or was removed, so the number cannot update;
 *  - sync_failed: the last read failed and nothing was read since;
 *  - stale: the last good read is older than the cadence allows while the account is cooling down or failing.
 */
import type { StoredMetric } from "./core";

export type MetricStatus = "ok" | "pending" | "not_exposed" | "expired" | "sync_failed" | "stale";
export type MetricRead = { value: number | null; status: MetricStatus; asOf: string | null };
export type SyncStatus = Exclude<MetricStatus, "not_exposed">;

/** A post's numbers are read every 30 minutes in its first two days, every 6 hours after (lib/analytics/sync.ts). */
export const HOT_STALE_MS = 30 * 60_000;
export const HOT_FOR_MS = 48 * 3600_000;
export const TARGET_STALE_MS = 6 * 3600_000;
export const staleAfter = (publishedAt: number, now: number) => (now - publishedAt < HOT_FOR_MS ? HOT_STALE_MS : TARGET_STALE_MS);
/**
 * R1623: when the background sync reads a post again. A post in its first three hours, or one that is running right
 * now, is read every 10 minutes, so a milestone is told while it is news; an old post whose numbers have not moved for
 * three days is read once a day. Everything between keeps the two steps above. The platforms' own limits still win:
 * an account they slow down cools off as a whole (lib/analytics/sync.ts).
 */
export const FAST_MS = 10 * 60_000;
export const FAST_FOR_MS = 3 * 3600_000;
/** Views in the last three hours that make a post of up to two weeks count as running. */
export const RUNNING_VIEWS = 300;
export const IDLE_MS = 24 * 3600_000;
export function nextReadAfter(publishedAt: number, now: number, moved: { /** the last read that found something new */ lastRowAt: number; /** views gained in the last three hours */ recentViews: number }): number {
  const age = now - publishedAt;
  if (age < FAST_FOR_MS || (moved.recentViews >= RUNNING_VIEWS && age < 14 * 24 * 3600_000)) return FAST_MS;
  if (age > 7 * 24 * 3600_000 && moved.lastRowAt > 0 && now - moved.lastRowAt > 3 * 24 * 3600_000) return IDLE_MS;
  return staleAfter(publishedAt, now);
}
/** An account whose last good sync is older than this, while it is failing or cooling, shows "stale". */
export const ACCOUNT_STALE_MS = 6 * 3600_000;
/** With no failure recorded, numbers older than this still mean the sync is not reaching the account. */
export const ACCOUNT_LOST_MS = 24 * 3600_000;

/**
 * What each platform's per-post reader can ever store (lib/insights/post.ts CAN, X from x-numbers X_CAN). A metric
 * outside this list is "not reported by <platform>", never 0.
 */
export const EXPOSED_BY_PLATFORM: Record<string, StoredMetric[]> = {
  instagram: ["views", "likes", "comments", "shares", "saves"],
  youtube: ["views", "likes", "comments", "shares"],
  facebook: ["views", "likes", "comments"],
  threads: ["views", "likes", "comments", "shares"],
  tiktok: ["views", "likes", "comments", "shares"],
  bluesky: ["likes", "comments", "shares"],
  linkedin: ["views", "likes", "comments", "shares"],
  x: ["views", "likes", "comments", "shares", "saves"],
};
export const exposes = (platform: string, metric: StoredMetric) => (EXPOSED_BY_PLATFORM[platform] ?? []).includes(metric);

type When = Date | string | number | null | undefined;
const ms = (d: When) => (d == null ? null : typeof d === "number" ? d : new Date(d).getTime());
const iso = (n: number | null) => (n === null ? null : new Date(n).toISOString());

/** The account as the read model needs it; null = the destination's account was removed. */
export type AccountSyncInput = {
  status: string;
  sync?: { lastSyncAt?: When; lastError?: string | null; lastErrorAt?: When; cooldownUntil?: When } | null;
} | null;

/** Errors that mean the sync is failing for the account (PARTIAL is a good run with some posts refused). */
const FAILING = new Set(["FETCH_FAILED", "FORBIDDEN", "RATE_LIMITED", "NETWORK", "PLATFORM_DOWN"]);

export function accountSyncStatus(a: AccountSyncInput, now: number): SyncStatus {
  if (!a || a.status === "disconnected" || a.status === "needs_reconnect") return "expired";
  const s = a.sync ?? null;
  if (s?.lastError === "AUTH_EXPIRED") return "expired";
  const last = ms(s?.lastSyncAt);
  const failing = (!!s?.lastError && FAILING.has(s.lastError)) || (ms(s?.cooldownUntil) ?? 0) > now;
  if (last === null) return s?.lastError && s.lastError !== "PARTIAL" ? "sync_failed" : "pending";
  if (failing && now - last > ACCOUNT_STALE_MS) return "stale";
  if (now - last > ACCOUNT_LOST_MS) return "stale";
  return "ok";
}

export type TargetReadInput = {
  platform: string;
  publishedAt: When;
  /** Newest stored row for the destination (null: never read with numbers). */
  lastRowAt: When;
  /** PostTarget.metricsCheckedAt and lastSyncError: the last read, failed or not. */
  checkedAt?: When;
  lastSyncError?: string | null;
  account: AccountSyncInput;
};

/** When the numbers were last confirmed: the newest row, or a later read that found nothing new. */
export function lastReadAt(t: TargetReadInput): number | null {
  const row = ms(t.lastRowAt);
  const checked = t.lastSyncError ? null : ms(t.checkedAt);
  if (row === null) return null;
  return Math.max(row, checked ?? 0);
}

export function targetSyncStatus(t: TargetReadInput, now: number): SyncStatus {
  const acc = accountSyncStatus(t.account, now);
  if (acc === "expired") return "expired";
  const read = lastReadAt(t);
  if (t.lastSyncError) return "sync_failed";
  if (read === null) return acc === "sync_failed" ? "sync_failed" : "pending";
  const pub = ms(t.publishedAt) ?? read;
  if ((acc === "stale" || acc === "sync_failed") && now - read > 2 * staleAfter(pub, now)) return "stale";
  return "ok";
}

/** One metric of one destination. `sum` is the stored total (window or lifetime) the caller read; null = no rows. */
export function metricRead(t: TargetReadInput, metric: StoredMetric, sum: number | null | undefined, now: number): MetricRead {
  if (!exposes(t.platform, metric)) return { value: null, status: "not_exposed", asOf: null };
  const status = targetSyncStatus(t, now);
  const read = lastReadAt(t);
  const value = read === null ? null : Math.max(0, sum ?? 0);
  return { value: status === "pending" ? null : value, status, asOf: iso(read) };
}

/** Whether a destination's numbers can be ranked as a best or worst post. */
export const rankable = (s: SyncStatus) => s === "ok" || s === "stale";

export type AccountMeta = {
  lastSyncAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  cooldownUntil: string | null;
  partial: boolean;
  state: SyncStatus;
};
export type AnalyticsMeta = { accounts: Record<string, AccountMeta>; overall: { asOf: string | null; stale: boolean } };

export function metaOf(rows: { id: string; account: AccountSyncInput }[], now: number): AnalyticsMeta {
  const accounts: Record<string, AccountMeta> = {};
  for (const r of rows) {
    const s = r.account?.sync ?? null;
    accounts[r.id] = {
      lastSyncAt: iso(ms(s?.lastSyncAt)),
      lastError: s?.lastError ?? null,
      lastErrorAt: iso(ms(s?.lastErrorAt)),
      cooldownUntil: iso(ms(s?.cooldownUntil)),
      partial: s?.lastError === "PARTIAL",
      state: accountSyncStatus(r.account, now),
    };
  }
  const list = Object.values(accounts);
  const times = list.map((a) => ms(a.lastSyncAt)).filter((n): n is number => n !== null);
  // The oldest good sync: "as of" never claims more freshness than the least fresh account has.
  return { accounts, overall: { asOf: times.length ? iso(Math.min(...times)) : null, stale: list.some((a) => a.state !== "ok") } };
}

/** One line for a screen of stored numbers when some accounts stopped updating; null when every account is fine. */
export function metaNote(meta: AnalyticsMeta | null | undefined): string | null {
  const list = meta ? Object.values(meta.accounts) : [];
  const expired = list.filter((a) => a.state === "expired").length;
  if (expired) return `Reconnect to update: ${expired === 1 ? "1 account" : `${expired} accounts`} stopped syncing, so ${expired === 1 ? "its" : "their"} numbers here are from before.`;
  const failing = list.filter((a) => a.state === "stale" || a.state === "sync_failed").length;
  if (failing) return `${failing === 1 ? "1 account" : `${failing} accounts`} didn't sync lately, so some numbers here may be behind.`;
  return null;
}

const PLATFORM_NAME: Record<string, string> = { instagram: "Instagram", youtube: "YouTube", facebook: "Facebook", threads: "Threads", tiktok: "TikTok", bluesky: "Bluesky", linkedin: "LinkedIn", x: "X" };

/** The words a screen shows in place of a number whose status is not ok. Null = show the number. */
export function statusLabel(r: Pick<MetricRead, "status" | "asOf">, platform: string, fmtTime?: (iso: string) => string): string | null {
  if (r.status === "ok") return null;
  if (r.status === "not_exposed") return `Not reported by ${PLATFORM_NAME[platform] ?? platform}`;
  if (r.status === "pending") return "Not available yet";
  if (r.status === "expired") return "Reconnect to update";
  return r.asOf ? `Last synced ${fmtTime ? fmtTime(r.asOf) : r.asOf.slice(0, 10)}` : "Not available yet";
}

/**
 * R1619: stored rows are increases dated when they were read, so a day the sync could not reach an account used to
 * read 0 and the next good day a spike. A platform's day is null when none of its tracked accounts had a successful
 * sync that day (`synced`: account id to the YYYY-MM-DD days it synced). Platforms with no tracked account keep
 * their numbers, except on a day when no tracked platform synced at all: a 0 there was never read either, and left
 * in place it would turn the whole day's total into a 0. Changes the rows in place and returns them.
 */
export function gapUnsyncedDays<R extends { date: string }>(series: R[], accountsByPlatform: Map<string, string[]>, synced: Map<string, Set<string>>): R[] {
  for (const row of series) {
    const day = row.date.slice(0, 10);
    for (const [platform, accts] of accountsByPlatform) {
      if (!accts.length || accts.some((a) => synced.get(a)?.has(day))) continue;
      (row as Record<string, unknown>)[platform] = null;
    }
    const tracked = [...accountsByPlatform].filter(([, accts]) => accts.length).map(([p]) => p);
    const r = row as Record<string, unknown>;
    if (!tracked.length || tracked.some((p) => r[p] !== null)) continue;
    for (const k of Object.keys(r)) if (k !== "date" && r[k] === 0) r[k] = null;
  }
  return series;
}

/**
 * R1619: a stored total for a destination that has rows (so it was read): the number, or null when the platform
 * never reports that metric. For lists built from rows, where "never read" cannot happen.
 */
export const readTotal = (platform: string, metric: StoredMetric, sum: number | null | undefined): number | null => (exposes(platform, metric) ? Math.max(0, sum ?? 0) : null);

/** A day's views across platforms; null when no platform has a number that day (a sync gap), never 0. */
export function dailyTotal(row: Record<string, unknown>): number | null {
  let any = false;
  let n = 0;
  for (const [k, v] of Object.entries(row)) {
    if (k === "date" || typeof v !== "number") continue;
    any = true;
    n += v;
  }
  return any ? n : null;
}
export const dailyViews = (series: ({ date: string } & Record<string, unknown>)[]) => series.map((s) => ({ date: s.date, views: dailyTotal(s) }));
