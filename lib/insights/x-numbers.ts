import "server-only";
import { z } from "zod";
import type { PostTarget, SocialAccount } from "@prisma/client";
import { db } from "../db";
import { storedTotals } from "./stored";
import { cached, invalidate } from "../cache";
import { liveAccount } from "../live/account";
import { asPublisherError, httpFailure, PublisherError } from "../social/types";
import { isPracticeAccount } from "../social/registry";
import { meterXReads } from "../costs/x-reads";
import { getEconomics } from "../subscriptions/policy";
import { entitlements, xNumbersOn } from "../billing/entitlements";
import { nextVerify } from "../posts/lifecycle";
import { engagementRate, type MetricKey, type TargetInsights } from "./post-core";
import {
  parseUsage,
  releaseFrom,
  reserveFrom,
  utcDay,
  utcMonth,
  X_IDS_PER_CALL,
  X_LOOKBACK_DAYS,
  X_BODY_TIMEOUT_MS,
  X_LOOKUP_TIMEOUT_MS,
  X_MAX_WAIT_MS,
  X_MISSING,
  X_MONTHLY_READS_DEFAULT,
  X_NOT_RETURNED,
  X_PARTIAL,
  X_PROBE_IDS,
  X_READ_AT_MS,
  X_REFRESHES_PER_STUDIO_DAY,
  X_STORED,
  xComplete,
  xDayCap,
  xInRefreshWindow,
  xMetrics,
  xNextCooldownMs,
  xReadDue,
  xRefreshAllowed,
  xRefreshDayCap,
  xRowsThatFit,
  xSlowPauseMs,
  type XPublicMetrics,
  type XUsage,
} from "./x-numbers-core";

/**
 * R1432: per-post numbers for X, switched off unless an admin turns them on (Setting "x-numbers:config").
 * While off, nothing here calls X and every answer is what it was before. While on, for paid plans only:
 *  - the minute sweeper reads due posts on the frugal schedule (x-numbers-core), newest first, grouped per
 *    account, up to 100 ids per GET /2/tweets call;
 *  - the post sheet shows the stored numbers and their age, and may refresh a post once per UTC day;
 *  - every call first RESERVES its reads on the ceiling's own counter (Setting "x-numbers:used:<month>",
 *    compare-and-set), so the ceiling holds across processes and does not depend on the cost ledger;
 *  - anything that would let reads go uncounted (counter or ledger write failed, no x_read rate) stops them.
 */
export const XNumbersConfig = z.object({
  enabled: z.boolean().default(false),
  monthlyReads: z.number().int().min(0).max(1_000_000).default(X_MONTHLY_READS_DEFAULT),
});
export type XNumbersConfig = z.infer<typeof XNumbersConfig>;
const KEY = "x-numbers:config";
const PAUSE_KEY = "x-numbers:pause";
const USAGE_PREFIX = "x-numbers:used:";
const REFRESH_PREFIX = "x-numbers:refresh:";
const CAS_TRIES = 6;
/** Ledger feature of these reads (category x_read, the GET /2/tweets price), for the cost reports. */
export const X_NUMBERS_FEATURE = "x-numbers";
/** How long a 402, a 429 without a reset hint, or a counter/ledger failure pauses X reads. */
export const X_PAUSE_MS = 30 * 60_000;
export const X_CALLS_PER_RUN = 10;
/**
 * The sweeper's X pass has its own time, separate from the other platforms' 8 s (lib/analytics/sync.ts): one call
 * needs its lookup bound (5 s) plus its body bound (10 s) plus its writes before it may start.
 */
export const X_PASS_BUDGET_MS = 20_000;
const SCAN_PAGE = 500;
/** duePosts looks at the clock every this many scanned rows. */
const SCAN_CHECK = 100;
const WRITES_AT_ONCE = 4;
const API = "https://api.x.com/2";

export const xNumbersConfig = () =>
  cached(KEY, 30_000, async (): Promise<XNumbersConfig> => {
    const row = await db.setting.findUnique({ where: { key: KEY } }).catch(() => null);
    try {
      return XNumbersConfig.parse(row ? JSON.parse(row.value) : {});
    } catch {
      return XNumbersConfig.parse({});
    }
  });

export async function saveXNumbersConfig(input: unknown) {
  const cfg = XNumbersConfig.parse(input);
  const value = JSON.stringify(cfg);
  await db.setting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  invalidate(KEY);
  return cfg;
}

/** Every reason X reads can be paused app-wide. The admin cards spell each one out. SLOW: a call X did not answer. */
export type XPauseCode = "OUT_OF_CREDITS" | "RATE_LIMITED" | "COUNTER" | "LEDGER" | "SLOW";
/**
 * `streak`: unanswered calls in a row. It outlives `until` and survives a pause of another code written over it
 * (a 429 between two slow calls), so the next SLOW pause is longer; only an answer from X (clearSlow) ends it.
 * `setAt`: wall clock of the last SLOW write, so calls that were in flight together count once.
 */
export type XPause = { until: number; code: XPauseCode; streak?: number; setAt?: number };

/** The stored pause, expired or not. */
async function storedPause(): Promise<XPause | null> {
  const row = await db.setting.findUnique({ where: { key: PAUSE_KEY } }).catch(() => null);
  if (!row) return null;
  try {
    const v = JSON.parse(row.value) as XPause;
    return typeof v.until === "number" ? v : null;
  } catch {
    return null;
  }
}

export async function xPause(now: Date): Promise<XPause | null> {
  const p = await storedPause();
  return p && p.until > now.getTime() ? p : null;
}

const parsePause = (raw: string | null): XPause | null => {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as XPause;
    return typeof v.until === "number" ? v : null;
  } catch {
    return null;
  }
};
const slowStreak = async () => (await storedPause())?.streak ?? 0;

/**
 * A call X did not answer, which started at `callStartedAt` (wall clock): one more in the streak, through the same
 * compare-and-set as the counter. A call that was already in flight when another SLOW pause was written adds nothing,
 * so two calls failing together give one step, not two.
 */
async function slowPause(now: Date, callStartedAt: number) {
  await cas(PAUSE_KEY, (cur) => {
    const p = parsePause(cur);
    if (p?.code === "SLOW" && (p.setAt ?? 0) >= callStartedAt) return null;
    const streak = (p?.streak ?? 0) + 1;
    return JSON.stringify({ until: now.getTime() + xSlowPauseMs(streak), code: "SLOW", streak, setAt: Date.now() } satisfies XPause);
  }).catch((e) => console.error("[x-numbers] pause", (e as Error).message));
}

/** X answered: the streak ends, and a SLOW pause with it. A pause of another code stays. */
async function clearSlow() {
  for (let i = 0; i < CAS_TRIES; i++) {
    const row = await db.setting.findUnique({ where: { key: PAUSE_KEY } }).catch(() => null);
    const p = parsePause(row?.value ?? null);
    if (!row || !p || (!p.streak && p.code !== "SLOW")) return;
    const done =
      p.code === "SLOW"
        ? await db.setting.deleteMany({ where: { key: PAUSE_KEY, value: row.value } }).catch(() => ({ count: 0 }))
        : await db.setting.updateMany({ where: { key: PAUSE_KEY, value: row.value }, data: { value: JSON.stringify({ until: p.until, code: p.code } satisfies XPause) } }).catch(() => ({ count: 0 }));
    if (done.count === 1) return;
  }
}

/** A pause of any code but SLOW. An open streak is kept on the row (see XPause). */
async function setPause(p: XPause) {
  await cas(PAUSE_KEY, (cur) => {
    const streak = parsePause(cur)?.streak;
    return JSON.stringify({ until: p.until, code: p.code, ...(streak ? { streak } : {}) } satisfies XPause);
  }).catch((e) => console.error("[x-numbers] pause", (e as Error).message));
}

const CALL_KEY = "x-numbers:call";
/** Longest one X call can take (status bound + body bound) plus room for its writes. A crashed holder frees it then. */
const CALL_LEASE_MS = X_LOOKUP_TIMEOUT_MS + X_BODY_TIMEOUT_MS + 5_000;

/**
 * One sweep call to X at a time across every process. Taken with the counter's compare-and-set before a call and freed
 * after, so when X stops answering only one call is ever waiting on it: a second sweep waits for the lease, then sees
 * the SLOW pause instead of sending its own full call. Null = another call holds it (or the row can't be written).
 */
async function takeCallLease(): Promise<string | null> {
  const mine = JSON.stringify({ until: Date.now() + CALL_LEASE_MS, id: crypto.randomUUID() });
  let got = false;
  await cas(CALL_KEY, (cur) => {
    let until = 0;
    try {
      until = cur === null ? 0 : Number((JSON.parse(cur) as { until?: number }).until) || 0;
    } catch {
      until = 0;
    }
    got = until <= Date.now();
    return got ? mine : null;
  }).catch(() => {
    got = false;
  });
  return got ? mine : null;
}
async function freeCallLease(lease: string) {
  await db.setting.deleteMany({ where: { key: CALL_KEY, value: lease } }).catch(() => {});
}
const LEASE_POLL_MS = 100;
/** Waits up to `waitMs` (wall clock) for the call lease. */
async function waitCallLease(waitMs: number): Promise<string | null> {
  const until = Date.now() + waitMs;
  for (;;) {
    const lease = await takeCallLease();
    if (lease || Date.now() + LEASE_POLL_MS > until) return lease;
    await new Promise((ok) => setTimeout(ok, LEASE_POLL_MS));
  }
}

/** The x_read rate prices every read in the ledger; without one, reads would cost money that no report shows. */
async function rateMissing(): Promise<boolean> {
  const econ = await getEconomics().catch(() => null);
  return !((econ?.rates.x_read ?? 0) > 0);
}

/**
 * Compare-and-set on one Setting row: `step` gets the stored value (null when there is none) and returns the
 * value to write, or null to leave it. Two writers can't both apply a step to the same value. Throws when the
 * row stays contended or the database refuses: callers treat that as "no reads" (fail closed).
 */
async function cas(key: string, step: (cur: string | null) => string | null): Promise<void> {
  for (let i = 0; i < CAS_TRIES; i++) {
    const row = await db.setting.findUnique({ where: { key } });
    const next = step(row?.value ?? null);
    if (next === null) return;
    if (!row) {
      try {
        await db.setting.create({ data: { key, value: next } });
        return;
      } catch (e) {
        if ((e as { code?: string }).code === "P2002") continue;
        throw e;
      }
    }
    if ((await db.setting.updateMany({ where: { key, value: row.value }, data: { value: next } })).count === 1) return;
  }
  throw new Error(`x-numbers: ${key} stayed contended`);
}

const usageKey = (now: Date) => `${USAGE_PREFIX}${utcMonth(now.getTime())}`;

/** Takes up to `n` reads off this month's and today's allowance before a call. Returns how many it got. Throws = no reads. */
async function reserve(n: number, ceiling: number, now: Date, refresh = false): Promise<number> {
  const day = utcDay(now.getTime());
  let got = 0;
  await cas(usageKey(now), (cur) => {
    const r = reserveFrom(parseUsage(cur), n, ceiling, day, refresh);
    got = r.got;
    return got ? JSON.stringify(r.next) : null;
  });
  return got;
}

/** Gives back reads X did not bill. A failure here only over-counts (reads stop early), so it is logged, not thrown. */
async function release(n: number, now: Date, refresh = false) {
  if (n <= 0) return;
  const day = utcDay(now.getTime());
  await cas(usageKey(now), (cur) => (cur === null ? null : JSON.stringify(releaseFrom(parseUsage(cur), n, day, refresh)))).catch((e) =>
    console.error("[x-numbers] release", (e as Error).message),
  );
}

export async function xUsage(now: Date): Promise<XUsage> {
  const row = await db.setting.findUnique({ where: { key: usageKey(now) } });
  const u = parseUsage(row?.value ?? null);
  return u.day === utcDay(now.getTime()) ? u : { ...u, day: utcDay(now.getTime()), dayUsed: 0, dayRefresh: 0 };
}

/** Reads counted against the ceiling in `now`'s UTC month (the ceiling's own counter, not the ledger). */
export async function xReadsThisMonth(now: Date): Promise<number> {
  return (await xUsage(now)).used;
}

/** Reads booked in the cost ledger this month. Normally equal to the counter; lower after a crash between reserve and answer. */
async function xBookedThisMonth(now: Date): Promise<number> {
  const m = utcMonth(now.getTime());
  const s = await db.costDaily.aggregate({ where: { provider: "x", feature: X_NUMBERS_FEATURE, day: { gte: `${m}-01`, lte: `${m}-31` } }, _sum: { units: true } });
  return Math.round(s._sum.units ?? 0);
}

export type XNumbersStatus = {
  enabled: true;
  month: string;
  ceiling: number;
  used: number;
  booked: number;
  dayCap: number;
  dayUsed: number;
  budgetReached: boolean;
  dayReached: boolean;
  pausedUntil: string | null;
  pauseCode: XPauseCode | null;
  /** Reads are off although the switch is on: no x_read rate, or the counter can't be read. */
  blocked: "NO_RATE" | "COUNTER" | null;
  /** The counter's Setting key, and its stored value when it can't be read, so an admin can repair it knowingly. */
  counterKey: string;
  counterRaw: string | null;
};

/** For the admin pages. Null while the switch is off. */
export async function xNumbersStatus(now = new Date()): Promise<XNumbersStatus | null> {
  const cfg = await xNumbersConfig();
  if (!cfg.enabled) return null;
  const [usage, booked, pause, noRate] = await Promise.all([xUsage(now).catch(() => null), xBookedThisMonth(now).catch(() => 0), xPause(now), rateMissing()]);
  const used = usage?.used ?? 0;
  const dayCap = xDayCap(cfg.monthlyReads);
  const counterRaw = usage ? null : await db.setting.findUnique({ where: { key: usageKey(now) } }).then((r) => r?.value.slice(0, 300) ?? null).catch(() => null);
  return {
    enabled: true,
    month: utcMonth(now.getTime()),
    ceiling: cfg.monthlyReads,
    used,
    booked,
    dayCap,
    dayUsed: usage?.dayUsed ?? 0,
    budgetReached: used >= cfg.monthlyReads,
    dayReached: (usage?.dayUsed ?? 0) >= dayCap,
    pausedUntil: pause ? new Date(pause.until).toISOString() : null,
    pauseCode: pause?.code ?? null,
    blocked: noRate ? "NO_RATE" : usage ? null : "COUNTER",
    counterKey: usageKey(now),
    counterRaw,
  };
}

type Row = PostTarget & { socialAccount: SocialAccount | null };

/**
 * GET /2/tweets?ids=...&tweet.fields=public_metrics: the posts X returned, by id. A refused call throws its
 * PublisherError marked `answered` (X sent a status, so it billed nothing). No status within X_LOOKUP_TIMEOUT_MS
 * (connecting included), a dropped connection, or a 200 whose body did not arrive within X_BODY_TIMEOUT_MS throws
 * one marked `unanswered` (X may have billed); a timeout is NETWORK.
 */
export async function lookupX(token: string, ids: string[]): Promise<Map<string, XPublicMetrics | undefined>> {
  const startedAt = Date.now();
  const q = ids.slice(0, X_IDS_PER_CALL).map(encodeURIComponent).join(",");
  const ac = new AbortController();
  // Each bound aborts the request (a real fetch stops) and also settles the wait itself (whatever the fetch does).
  const bound = <T,>(p: Promise<T>, ms: number) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const e = new DOMException("X did not answer in time", "TimeoutError");
        ac.abort(e);
        reject(e);
      }, ms);
    });
    return Promise.race([p, late]).finally(() => clearTimeout(timer));
  };
  try {
    const r = await bound(fetch(`${API}/tweets?ids=${q}&tweet.fields=public_metrics`, { headers: { authorization: `Bearer ${token}` }, signal: ac.signal, cache: "no-store" }), X_LOOKUP_TIMEOUT_MS);
    if (!r.ok) {
      const pe = await bound(httpFailure(r, "x post lookup"), X_BODY_TIMEOUT_MS).catch(
        () => new PublisherError(r.status === 402 ? "OUT_OF_CREDITS" : r.status === 429 ? "RATE_LIMITED" : r.status === 401 ? "AUTH_EXPIRED" : "PLATFORM_DOWN", `HTTP ${r.status}`, `x post lookup: HTTP ${r.status}`),
      );
      throw Object.assign(pe, { answered: true });
    }
    // A 200 is billed: its body gets its own bound rather than the lookup's.
    const j = (await bound(r.json() as Promise<{ data?: { id: string; public_metrics?: XPublicMetrics }[] }>, X_BODY_TIMEOUT_MS)) ?? {};
    return new Map((j.data ?? []).map((d) => [d.id, d.public_metrics]));
  } catch (e) {
    if (answered(e)) throw e;
    const name = (e as { name?: string } | null)?.name;
    const pe = name === "TimeoutError" || name === "AbortError" ? new PublisherError("NETWORK", "X did not answer in time", String((e as Error).message ?? e)) : asPublisherError(e);
    throw Object.assign(pe, { unanswered: true, startedAt });
  }
}
const answered = (e: unknown) => !!(e as { answered?: boolean } | null)?.answered;
const unanswered = (e: unknown) => !!(e as { unanswered?: boolean } | null)?.unanswered;
/** Failed before anything was sent to X (token refresh, decrypt): nothing billed. */
const beforeCall = (e: unknown) => !!(e as { beforeCall?: boolean } | null)?.beforeCall;

/** Runs `fn` over `items`, `n` at a time. */
async function inGroups<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += n) await Promise.all(items.slice(i, i + n).map(fn));
}

/**
 * Claims a post for one read: only one caller can move its metricsCheckedAt from the value it read, and never from a
 * value inside today (UTC). Every caller of one sweep minute writes the same `now`, so without the day test a caller
 * holding a row read after another's claim would "move" now to now, succeed, and read the post a second time.
 */
async function claim(t: Row, now: Date): Promise<boolean> {
  const dayStart = new Date(Date.parse(`${utcDay(now.getTime())}T00:00:00.000Z`));
  if (t.metricsCheckedAt && t.metricsCheckedAt >= dayStart) return false;
  return (await db.postTarget.updateMany({ where: { id: t.id, metricsCheckedAt: t.metricsCheckedAt }, data: { metricsCheckedAt: now } }).catch(() => ({ count: 0 }))).count === 1;
}
/** Hands a claim back when no read happened, so the post stays due. */
async function unclaim(t: Row, now: Date) {
  await db.postTarget.updateMany({ where: { id: t.id, metricsCheckedAt: now }, data: { metricsCheckedAt: t.metricsCheckedAt } }).catch(() => {});
}

export type XBatch = { returned: number; missing: number; ledgerFailed: boolean };

/**
 * ONE GET /2/tweets call for up to 100 posts of one account, already claimed and reserved by the caller.
 * Returned posts are stored (a history row, never skipped: they were paid for) and metered; reads X did not
 * bill are given back to the counter. A post left out once is asked again at its next mark; twice, never again.
 * Throws the PublisherError of a failed call, after giving the claims back (and the reservation, when X answered).
 */
async function readClaimed(acct: SocialAccount, list: Row[], now: Date, refresh = false): Promise<XBatch> {
  let byId: Map<string, XPublicMetrics | undefined>;
  let token: string;
  try {
    token = (await liveAccount(acct)).accessToken;
  } catch (e) {
    await release(list.length, now, refresh);
    await inGroups(list, WRITES_AT_ONCE, (t) => unclaim(t, now));
    throw Object.assign(asPublisherError(e), { beforeCall: true });
  }
  try {
    byId = await lookupX(token, list.map((t) => t.platformPostId!));
  } catch (e) {
    // No answer from X (timeout, dropped connection): it may have billed, so the reservation stays spent.
    const pe = asPublisherError(e);
    if (answered(e) || pe.code === "AUTH_EXPIRED") await release(list.length, now, refresh);
    await inGroups(list, WRITES_AT_ONCE, (t) => unclaim(t, now));
    throw pe;
  }
  await clearSlow();
  const returned = list.filter((t) => byId.has(t.platformPostId!));
  await release(list.length - returned.length, now, refresh);
  const booked = returned.length ? await meterXReads(acct.userId, "x", returned.length, false, now, X_NUMBERS_FEATURE) : true;
  const { snapshotTarget } = await import("./post");
  const store = async (t: Row) => {
    if (!byId.has(t.platformPostId!)) {
      const lastSyncError = t.lastSyncError === X_MISSING ? X_NOT_RETURNED : X_MISSING;
      await db.postTarget.update({ where: { id: t.id }, data: { metricsCheckedAt: now, lastSyncError } }).catch(() => {});
      return;
    }
    const metrics = xMetrics(byId.get(t.platformPostId!));
    // History can't say "unknown" (its columns default to 0), so a post's first row needs every count.
    const hasHistory = !!(await db.targetMetric.findFirst({ where: { targetId: t.id }, select: { id: true } }));
    const partial = !hasHistory && !xComplete(metrics);
    if (!partial)
      await snapshotTarget({ targetId: t.id, platform: "x", accountName: null, url: t.platformUrl, publishedAt: null, status: "live", metrics, unavailable: [], notes: [], fetchedAt: now.toISOString(), message: null }, { always: true }).catch((e) =>
        console.error(`[x-numbers] snapshot ${t.id}: ${(e as Error).message}`),
      );
    await db.postTarget.update({ where: { id: t.id }, data: { ...nextVerify(t, "live", now), metricsCheckedAt: now, ...(partial ? { lastSyncError: X_PARTIAL } : {}) } }).catch(() => {});
  };
  await inGroups(list, WRITES_AT_ONCE, store);
  return { returned: returned.length, missing: list.length - returned.length, ledgerFailed: !booked };
}

/** A refused call that affects every X read: pause them all. Never touches the posting-credits marker (R1407). */
async function pauseFor(pe: PublisherError, now: Date): Promise<XPauseCode | null> {
  // X may have billed a call it never answered, and nothing was stored: every read waits, longer each time.
  if (unanswered(pe)) {
    await slowPause(now, (pe as { startedAt?: number }).startedAt ?? Date.now());
    return "SLOW";
  }
  if (pe.code === "OUT_OF_CREDITS") {
    await setPause({ until: now.getTime() + X_PAUSE_MS, code: "OUT_OF_CREDITS" });
    return "OUT_OF_CREDITS";
  }
  if (pe.code === "RATE_LIMITED") {
    const wait = pe.retryAfterMs && pe.retryAfterMs > 0 ? Math.min(pe.retryAfterMs, X_MAX_WAIT_MS) : X_PAUSE_MS;
    await setPause({ until: now.getTime() + wait, code: "RATE_LIMITED" });
    return "RATE_LIMITED";
  }
  return null;
}

/** Any other failed call: this account waits, longer each time it fails again in a row. */
async function coolAccount(accountId: string, code: string, now: Date) {
  const prev = await db.accountSyncState.findUnique({ where: { accountId } }).catch(() => null);
  const prevMs = prev?.lastError && prev.cooldownUntil && prev.lastTriedAt ? prev.cooldownUntil.getTime() - prev.lastTriedAt.getTime() : null;
  const data = { lastTriedAt: now, lastError: code.slice(0, 40), cooldownUntil: new Date(now.getTime() + xNextCooldownMs(prevMs)) };
  await db.accountSyncState.upsert({ where: { accountId }, create: { accountId, ...data }, update: data }).catch(() => {});
}
/** A pass that read nothing for this account (another sweep had its posts) leaves its sync state alone. */
async function accountOk(accountId: string, done: number, now: Date) {
  if (done <= 0) return;
  const data = { lastSyncAt: now, lastTriedAt: now, lastError: null, cooldownUntil: null, targetsDone: done };
  await db.accountSyncState.upsert({ where: { accountId }, create: { accountId, ...data }, update: data }).catch(() => {});
}

export type XStop = "OUT_OF_CREDITS" | "RATE_LIMITED" | "SLOW" | "PAUSED" | "BUDGET" | "COUNTER" | "LEDGER" | "NO_RATE" | "TIME";
export type XSyncReport = { accounts: number; calls: number; returned: number; missing: number; failed: number; stopped: XStop | null };

/** States that already explain a read with nothing stored, so such a post is not taken for a lost claim. */
const STORED_NOTHING = new Set<string>([X_MISSING, X_PARTIAL, X_NOT_RETURNED]);

/**
 * Due posts newest first (never read, then least recently read, within one publish time), as many as `want`. The
 * parts of "due" a portable query can say (window, at least an hour old, not read this UTC day, not dropped) are in
 * the where; the mark test needs publishedAt + interval, which Prisma can't express on SQLite and Postgres alike, so
 * it runs per row on a slim select while paging (accounts are looked up once each). There is no fixed window: a page
 * of not-due rows only costs a scan, it can't hide a due post behind it. The clock is checked every SCAN_CHECK rows.
 *
 * A lost claim (the process died between claiming a post and storing its read) leaves metricsCheckedAt set with no
 * history row and no state: that post counts as never read, so its latest mark is read again, on a later UTC day
 * (the where skips posts touched today, so this can't loop).
 */
async function duePosts(now: Date, want: number, startedAt: number, budgetMs: number | undefined): Promise<Row[]> {
  const dayStart = new Date(Date.parse(`${utcDay(now.getTime())}T00:00:00.000Z`));
  const where = {
    platform: "x",
    practice: false,
    platformStatus: "published",
    platformPostId: { not: null },
    publishedAt: { gte: new Date(now.getTime() - X_LOOKBACK_DAYS * 864e5), lte: new Date(now.getTime() - X_READ_AT_MS[0]) },
    socialAccount: { status: "connected" },
    AND: [
      { OR: [{ removeMode: null }, { removeMode: { not: "deleted" } }] },
      { OR: [{ lastSyncError: null }, { lastSyncError: { not: X_NOT_RETURNED } }] },
      { OR: [{ metricsCheckedAt: null }, { metricsCheckedAt: { lt: dayStart } }] },
    ],
  };
  const picked: string[] = [];
  const usable = new Map<string, boolean>();
  const allowed = new Map<string, boolean>();
  const accountOkToRead = async (accountId: string) => {
    if (!usable.has(accountId)) {
      const [a, st] = await Promise.all([db.socialAccount.findUnique({ where: { id: accountId } }), db.accountSyncState.findUnique({ where: { accountId }, select: { cooldownUntil: true } })]);
      let ok = !!a && !isPracticeAccount(a) && !(st?.cooldownUntil && st.cooldownUntil > now);
      if (ok && a) {
        if (!allowed.has(a.userId)) allowed.set(a.userId, xNumbersOn(await entitlements(a.userId)));
        ok = !!allowed.get(a.userId);
      }
      usable.set(accountId, ok);
    }
    return usable.get(accountId)!;
  };
  const late = () => budgetMs !== undefined && Date.now() - startedAt > budgetMs;
  let cursor: string | undefined;
  scan: for (;;) {
    const page = await db.postTarget.findMany({
      where,
      select: { id: true, publishedAt: true, metricsCheckedAt: true, lastSyncError: true, socialAccountId: true, _count: { select: { metrics: true } } },
      orderBy: [{ publishedAt: "desc" }, { metricsCheckedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
      take: SCAN_PAGE,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    for (let k = 0; k < page.length; k++) {
      if (k % SCAN_CHECK === 0 && late()) break scan;
      const t = page[k];
      if (!t.publishedAt || !t.socialAccountId) continue;
      const lost = t.metricsCheckedAt !== null && t._count.metrics === 0 && !STORED_NOTHING.has(t.lastSyncError ?? "");
      const lastRead = lost ? null : (t.metricsCheckedAt?.getTime() ?? null);
      if (!xReadDue(t.publishedAt.getTime(), lastRead, now.getTime())) continue;
      if (!(await accountOkToRead(t.socialAccountId))) continue;
      picked.push(t.id);
      if (picked.length >= want) break scan;
    }
    if (page.length < SCAN_PAGE) break;
    cursor = page[page.length - 1].id;
  }
  if (!picked.length) return [];
  const rows = await db.postTarget.findMany({ where: { id: { in: picked } }, include: { socialAccount: true } });
  const at = new Map(picked.map((id, i) => [id, i]));
  return rows.sort((x, y) => at.get(x.id)! - at.get(y.id)!);
}

/** The sweeper's X pass. Null while the switch is off (nothing is read, not even the database). */
export async function syncXNumbers(opts: { now?: Date; budgetMs?: number } = {}): Promise<XSyncReport | null> {
  const startedAt = Date.now();
  const now = opts.now ?? new Date();
  const cfg = await xNumbersConfig();
  if (!cfg.enabled) return null;
  const r: XSyncReport = { accounts: 0, calls: 0, returned: 0, missing: 0, failed: 0, stopped: null };
  if (await rateMissing()) return { ...r, stopped: "NO_RATE" };
  if (await xPause(now)) return { ...r, stopped: "PAUSED" };
  const timeLeft = () => (opts.budgetMs === undefined ? Infinity : opts.budgetMs - (Date.now() - startedAt));
  let usage: XUsage;
  try {
    usage = await xUsage(now);
  } catch (e) {
    console.error("[x-numbers] counter", (e as Error).message);
    await setPause({ until: now.getTime() + X_PAUSE_MS, code: "COUNTER" });
    return { ...r, stopped: "COUNTER" };
  }
  const left = Math.min(cfg.monthlyReads - usage.used, xDayCap(cfg.monthlyReads) - usage.dayUsed);
  if (left <= 0) return { ...r, stopped: "BUDGET" };
  await pruneRefreshRows(now);
  // After a call X never answered, the first call carries one post (a probe) until X answers again.
  let probing = (await slowStreak()) > 0;

  const due = await duePosts(now, Math.min(left, X_CALLS_PER_RUN * X_IDS_PER_CALL), startedAt, opts.budgetMs);
  // Grouped per account in the order of each account's newest due post, so the newest posts are served first.
  const groups = new Map<string, Row[]>();
  for (const t of due) groups.set(t.socialAccountId!, [...(groups.get(t.socialAccountId!) ?? []), t]);
  outer: for (const [accountId, rows] of groups) {
    const acct = rows[0].socialAccount!;
    r.accounts++;
    let done = 0;
    for (let i = 0; i < rows.length; ) {
      if (r.calls >= X_CALLS_PER_RUN) break outer;
      const fit = xRowsThatFit(timeLeft());
      if (fit <= 0) {
        r.stopped = "TIME";
        break outer;
      }
      const chunk = rows.slice(i, i + (probing ? Math.min(fit, X_PROBE_IDS) : fit));
      i += chunk.length;
      const mine: Row[] = [];
      await inGroups(chunk, WRITES_AT_ONCE, async (t) => {
        if (await claim(t, now)) mine.push(t);
      });
      if (!mine.length) continue;
      let got: number;
      try {
        got = await reserve(mine.length, cfg.monthlyReads, now);
      } catch (e) {
        console.error("[x-numbers] reserve", (e as Error).message);
        await inGroups(mine, WRITES_AT_ONCE, (t) => unclaim(t, now));
        await setPause({ until: now.getTime() + X_PAUSE_MS, code: "COUNTER" });
        r.stopped = "COUNTER";
        break outer;
      }
      const list = mine.slice(0, got);
      await inGroups(mine.slice(got), WRITES_AT_ONCE, (t) => unclaim(t, now));
      if (!list.length) {
        r.stopped = "BUDGET";
        break outer;
      }
      // The wait leaves room for this call's own bound, so the sweep still ends inside its budget.
      const lease = await waitCallLease(Math.min(CALL_LEASE_MS, timeLeft() - CALL_LEASE_MS));
      const paused = lease ? !!(await xPause(now)) : false;
      if (!lease || paused) {
        if (lease) await freeCallLease(lease);
        await inGroups(list, WRITES_AT_ONCE, (t) => unclaim(t, now));
        await release(list.length, now);
        r.stopped = paused ? "PAUSED" : "TIME";
        break outer;
      }
      r.calls++;
      try {
        const b = await readClaimed(acct, list, now).finally(() => freeCallLease(lease));
        probing = false;
        r.returned += b.returned;
        r.missing += b.missing;
        done += list.length;
        if (b.ledgerFailed) {
          await setPause({ until: now.getTime() + X_PAUSE_MS, code: "LEDGER" });
          r.stopped = "LEDGER";
          break outer;
        }
      } catch (e) {
        const pe = asPublisherError(e);
        const stop = await pauseFor(pe, now);
        if (stop) {
          r.stopped = stop;
          break outer;
        }
        r.failed++;
        await coolAccount(accountId, pe.code, now);
        continue outer;
      }
      if (list.length < mine.length) {
        r.stopped = "BUDGET";
        await accountOk(accountId, done, now);
        break outer;
      }
    }
    await accountOk(accountId, done, now);
  }
  // Every read the day (or month) still allowed was asked for: more may be due, but they wait for the next allowance.
  if (!r.stopped && due.length >= left) r.stopped = "BUDGET";
  return r;
}

/**
 * Studio refresh rows of days at least two before today (UTC). Yesterday's and later ones stay: another instance whose
 * clock is already past midnight may be counting on a row this one would call old.
 */
async function pruneRefreshRows(now: Date) {
  const keepFrom = utcDay(now.getTime() - 864e5);
  const rows = await db.setting.findMany({ where: { key: { startsWith: REFRESH_PREFIX } }, select: { key: true } }).catch(() => []);
  const old = rows.map((r) => r.key).filter((k) => k.slice(REFRESH_PREFIX.length, REFRESH_PREFIX.length + 10) < keepFrom);
  if (old.length) await db.setting.deleteMany({ where: { key: { in: old } } }).catch(() => {});
}

/** One studio's sheet refreshes today: takes one, or says there is none left. Throws = no refresh (fail closed). */
async function takeRefresh(userId: string, now: Date, give = false): Promise<boolean> {
  let ok = false;
  await cas(`${REFRESH_PREFIX}${utcDay(now.getTime())}:${userId}`, (cur) => {
    const n = cur === null ? 0 : Number(cur);
    if (!Number.isInteger(n) || n < 0) throw new Error("x-numbers: bad refresh counter");
    if (give) return n > 0 ? String(n - 1) : null;
    ok = n < X_REFRESHES_PER_STUDIO_DAY;
    return ok ? String(n + 1) : null;
  });
  return ok;
}

const PAUSED = "X numbers are paused for now. Nothing is wrong with your X account, and Outlly picks them up again on its own.";
const SCHEDULE = "Outlly reads X numbers about 1 hour, 1 day, 7 days and 30 days after posting, so these are as of its last read.";
const MAPPING = "X counts impressions as views, replies as comments, reposts and quotes together as shares, and bookmarks as saves.";
const GONE = "X didn't return this post when Outlly asked twice. It may be deleted or protected on X, so Outlly stopped asking.";
const MISSED = "X didn't return this post on Outlly's last read. Outlly asks once more at the next read.";
const PARTIAL = "X sent this post's numbers without every count, so Outlly didn't store them. It tries again at the next read.";
const ONCE_A_DAY = "Outlly reads each X post at most once a day. Refresh again after midnight UTC.";
const TOO_OLD = "Outlly reads X numbers for 35 days after posting. These are from its last read.";
const NO_REFRESHES = `Today's ${X_REFRESHES_PER_STUDIO_DAY} X refreshes for this studio are used up. They come back after midnight UTC.`;
const DAY_FULL = "Outlly's X reads for today are used up. This post is read again at its next scheduled read, or refresh after midnight UTC.";
const REFRESH_OFF = "Refresh is off for X posts right now. Outlly still reads each post on its own schedule.";
const READING = "Outlly is reading this post's X numbers right now. Check again in a moment.";
export const X_CAN: MetricKey[] = ["views", "likes", "comments", "shares", "saves", "engagementRate"];
const ALL: MetricKey[] = ["views", "reach", "impressions", "likes", "comments", "shares", "saves", "engagementRate", "watchTimeMin", "avgWatchSec"];

/**
 * The sheet's Refresh: one read of this post, at most once per UTC day, only in its first 35 days, at most
 * X_REFRESHES_PER_STUDIO_DAY a day per studio, through the same claim and counter as the sweeper. Returns a note
 * for the sheet, or null when the read went through.
 */
async function refreshOne(t: Row, now: Date): Promise<{ note: string | null; row: Row } | { gone: true }> {
  const acct = t.socialAccount!;
  const cfg = await xNumbersConfig();
  if ((await rateMissing()) || (await xPause(now))) return { note: PAUSED, row: t };
  if (xRefreshDayCap(cfg.monthlyReads) === 0) return { note: REFRESH_OFF, row: t };
  if (!t.publishedAt || !xInRefreshWindow(t.publishedAt.getTime(), now.getTime())) return { note: TOO_OLD, row: t };
  if (!xRefreshAllowed(t.metricsCheckedAt?.getTime() ?? null, now.getTime())) return { note: ONCE_A_DAY, row: t };
  if (!(await claim(t, now))) return { note: READING, row: t };
  const back = async (note: string, giveRefresh: boolean) => {
    if (giveRefresh) await takeRefresh(acct.userId, now, true).catch(() => {});
    await unclaim(t, now);
    return { note, row: t };
  };
  let can: boolean;
  try {
    can = await takeRefresh(acct.userId, now);
  } catch {
    return back(PAUSED, false);
  }
  if (!can) return back(NO_REFRESHES, false);
  let got: number;
  try {
    got = await reserve(1, cfg.monthlyReads, now, true);
  } catch (e) {
    console.error("[x-numbers] reserve", (e as Error).message);
    await setPause({ until: now.getTime() + X_PAUSE_MS, code: "COUNTER" });
    return back(PAUSED, true);
  }
  if (!got) return back(DAY_FULL, true);
  try {
    const b = await readClaimed(acct, [t], now, true);
    if (b.ledgerFailed) await setPause({ until: now.getTime() + X_PAUSE_MS, code: "LEDGER" });
    const fresh = await db.postTarget.findUniqueOrThrow({ where: { id: t.id }, include: { socialAccount: true } });
    if (fresh.lastSyncError === X_NOT_RETURNED) return { gone: true };
    return { note: null, row: fresh };
  } catch (e) {
    const pe = asPublisherError(e);
    // Nothing billed (X refused, or the call never left): the studio keeps its refresh, as readClaimed gave the read back.
    if (answered(e) || beforeCall(e) || pe.code === "AUTH_EXPIRED") await takeRefresh(acct.userId, now, true).catch(() => {});
    const stop = await pauseFor(pe, now);
    if (!stop) await coolAccount(acct.id, pe.code, now);
    console.warn(`[x-numbers] refresh ${t.id}: ${pe.code}`);
    if (pe.code === "AUTH_EXPIRED") throw pe;
    return { note: stop === "OUT_OF_CREDITS" || stop === "SLOW" ? PAUSED : stop === "RATE_LIMITED" ? "X asked us to slow down. Try again in a few minutes." : "We couldn't reach X just now. Try again in a minute.", row: t };
  }
}

/**
 * The post sheet for an X destination while the switch is on. Opening it never calls X: it shows what is stored.
 * `refresh` (the sheet's Refresh button) may read this one post (refreshOne).
 */
export async function xTargetInsights(t: Row, base: TargetInsights, opts: { refresh?: boolean; now?: Date } = {}): Promise<TargetInsights> {
  const now = opts.now ?? new Date();
  const acct = t.socialAccount!;
  if (!xNumbersOn(await entitlements(acct.userId))) return { ...base, status: "unavailable", code: "PLAN_LIMIT", message: "X post numbers come with the paid plans. Upgrade in Billing to see them here." };
  if (t.lastSyncError === X_NOT_RETURNED) return { ...base, status: "unavailable", code: X_NOT_RETURNED, message: GONE };
  const notes: string[] = [];
  if (opts.refresh) {
    try {
      const r = await refreshOne(t, now);
      if ("gone" in r) return { ...base, status: "unavailable", code: X_NOT_RETURNED, message: GONE };
      t = r.row;
      if (r.note) notes.push(r.note);
    } catch {
      return { ...base, status: "error", code: "AUTH_EXPIRED", message: "X needs you to sign in again. Reconnect it in Accounts." };
    }
  }
  const lastRead = t.metricsCheckedAt?.getTime() ?? null;
  const paused = !!(await xPause(now)) || (await rateMissing());
  // R1485: the same stored totals as snapshotTarget (an old negative row counts as 0).
  const st = await storedTotals(t.id);
  const sum = { _sum: st, _count: { _all: st.rows } };
  if (lastRead === null || sum._count._all === 0) {
    if (t.lastSyncError === X_PARTIAL) return { ...base, status: "unavailable", code: X_PARTIAL, message: PARTIAL };
    if (t.lastSyncError === X_MISSING) return { ...base, status: "unavailable", code: X_MISSING, message: MISSED };
    if (paused) return { ...base, status: "unavailable", code: "OUT_OF_CREDITS", message: PAUSED };
    const waitNote = notes.find((n) => n === NO_REFRESHES || n === TOO_OLD || n === DAY_FULL || n === REFRESH_OFF);
    if (waitNote) return { ...base, status: "unavailable", code: "WAITING", message: waitNote };
    const young = t.publishedAt && now.getTime() - t.publishedAt.getTime() < X_READ_AT_MS[0];
    return { ...base, status: "unavailable", code: "WAITING", message: young ? "Outlly reads this post's X numbers about an hour after it goes live. Check back then." : "Outlly hasn't read this post's X numbers yet. They show here after its next read." };
  }
  // The first stored row had every count (X_PARTIAL), and a later answer that left one out kept the last known
  // value, so every stored total is a number X sent: none of them is an invented 0.
  const metrics: Partial<Record<MetricKey, number>> = {};
  for (const k of X_STORED) metrics[k] = sum._sum[k] ?? 0;
  const er = engagementRate(metrics, "views");
  if (er !== null) metrics.engagementRate = er;
  if (t.lastSyncError === X_MISSING) notes.push(MISSED);
  if (paused && !notes.includes(PAUSED)) notes.push(PAUSED);
  notes.push(SCHEDULE, MAPPING);
  return { ...base, status: "live", metrics, notes, unavailable: ALL.filter((k) => metrics[k] === undefined), fetchedAt: new Date(lastRead).toISOString(), supported: X_CAN };
}
