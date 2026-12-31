import "server-only";
import { db } from "../db";
import { isPlatform, type Platform } from "../domain";
import { isPracticeAccount } from "../social/registry";
import { credentialPlatformUsable, linkedinNumbersOn } from "../social/keys";
import { snapshotTarget, targetInsights } from "../insights/post";
import { applyVerify, noteMissing } from "../posts/reconcile";
import { platformDashboard } from "../live";
import { dayKey } from "./core";
import { FAST_FOR_MS, HOT_STALE_MS, nextReadAfter, staleAfter } from "./read-core";
import { onFollowerRead } from "../milestones/engine";
import { syncXNumbers, X_PASS_BUDGET_MS, type XSyncReport } from "../insights/x-numbers";
import { markAccountAuth } from "../live/account";
import { reliabilityOn } from "../reliability";
import { FOLLOWERS_MS, isWatching, openPosts, waitWhileWatched } from "../live-counts/watch";

/**
 * 1140: the background metric sync. Before this, a post's numbers were only ever stored when somebody
 * opened its insights popup, so the analytics history had holes and follower growth could not be charted
 * at all. The minute sweeper now calls this with a small budget, so history fills itself in.
 *
 * It is deliberately modest:
 *  - only accounts on platforms with a real per-post reader (Instagram, YouTube, Facebook, Threads);
 *  - only posts published recently, whose stored numbers are already stale;
 *  - a hard budget and per-run caps, so one sweep never spends a minute on analytics;
 *  - a platform that asks us to slow down puts that account in cooldown instead of being retried;
 *  - one account-level snapshot per account per UTC day, which is what follower growth is drawn from.
 * Nothing here invents a number: a metric the platform did not return is simply not written.
 */

/** Platforms whose per-post numbers Outlly can read (lib/insights/post.ts SUPPORTED). */
export const SYNCABLE: Platform[] = ["instagram", "youtube", "facebook", "threads", "tiktok"];
/**
 * R1463: SYNCABLE plus LinkedIn while its numbers switch is on. While it is off nothing reads LinkedIn in the
 * background, not even a super admin's account: their insights sheet still reads it live and stores what it saw.
 */
export function syncablePlatforms(): Platform[] {
  return linkedinNumbersOn() ? [...SYNCABLE, "linkedin"] : SYNCABLE;
}
/**
 * 1151: a post in its first two days moves fast, so its numbers are read every 30 minutes (the cadence the app
 * promises); after that every 6 hours. R1623: faster for a new or running post, slower for one that stopped moving
 * (read-core.ts nextReadAfter).
 * R1619: defined in ./read-core.ts, so the read model judges "stale" by the same cadence.
 */
export { HOT_FOR_MS, HOT_STALE_MS, TARGET_STALE_MS, staleAfter } from "./read-core";
/** Without a successful sync for this long, an account's numbers are shown as cached, not live. */
export const SYNC_FRESH_MS = 30 * 60_000;

/**
 * Is this post due a read? `checked` is the newest of its last stored row and its last read (a read that found
 * nothing new writes no row, and without remembering it the same unchanged post was asked again every minute).
 */
export const isDue = (checked: number, publishedAt: number, now: number, force = false, moved?: { lastRowAt: number; recentViews: number }, /** R1629: read sooner because somebody has Outlly Live open */ most = Infinity) => {
  const wait = Math.min(most, moved ? nextReadAfter(publishedAt, now, moved) : staleAfter(publishedAt, now));
  return now - checked >= (force ? Math.min(HOT_STALE_MS, wait) : wait);
};
/** Posts older than this stop being synced: their counts barely move and the quota is better spent. */
export const RECENT_DAYS = 45;
export const TARGETS_PER_ACCOUNT = 6;
export const TARGETS_PER_RUN = 24;
export const ACCOUNTS_PER_RUN = 10;
/** R1629: of those, how many places people watching Outlly Live may take from the ones that waited longest. */
export const WATCHED_PER_RUN = 5;
/** How long a rate-limited account is left alone (longer when the platform says so). */
export const COOLDOWN_MS = 30 * 60_000;
/**
 * R1619: the cooldown used to mean one thing (30 minutes) for three different problems, so a revoked sign-in or a
 * missing permission was asked again every half hour for weeks. Now each kind of failure has its own wait.
 */
export const AUTH_COOLDOWN_MS = 30 * 60_000;
export const MAX_AUTH_COOLDOWN_MS = 24 * 3600_000;
export const FORBIDDEN_COOLDOWN_MS = 24 * 3600_000;
export const FAIL_COOLDOWN_MS = 5 * 60_000;
export const MAX_FAIL_COOLDOWN_MS = 6 * 3600_000;
/** Refused sign-ins in a row before the sync may mark the account "reconnect needed" (switch reliability.syncAuth). */
export const AUTH_FAILS_TO_RECONNECT = 2;

/** R1619: the wait after the n-th failure in a row of one kind. Pure, exported for tests. */
export function syncCooldownMs(kind: "RATE_LIMITED" | "AUTH_EXPIRED" | "FORBIDDEN" | "FAILING", n: number, retryAfterMs?: number): number {
  const k = Math.max(1, n);
  if (kind === "RATE_LIMITED") return Math.max(COOLDOWN_MS, retryAfterMs ?? 0);
  if (kind === "FORBIDDEN") return FORBIDDEN_COOLDOWN_MS;
  if (kind === "AUTH_EXPIRED") return Math.min(AUTH_COOLDOWN_MS * 2 ** (k - 1), MAX_AUTH_COOLDOWN_MS);
  return Math.min(FAIL_COOLDOWN_MS * 2 ** (k - 1), MAX_FAIL_COOLDOWN_MS);
}
const DEFAULT_BUDGET_MS = 8_000;

export interface SyncReport {
  accounts: number;
  targets: number;
  /** Targets whose numbers came back and were stored (a delta of nothing still counts as confirmed). */
  synced: number;
  snapshots: number;
  cooled: number;
  failed: number;
  ranMs: number;
  /** 1151: what happened to each account this run, so a manual refresh can say exactly which came back. */
  outcomes: SyncOutcome[];
  /** R1432: the X pass (its own schedule, lib/insights/x-numbers.ts). Present only while "X post numbers" is on. */
  x?: XSyncReport;
}

/**
 * ok = fresh numbers came back (or every post was already fresh, confirmed this run).
 * The codes are short and safe to show: never a token or a response body.
 */
export type SyncOutcome = { accountId: string; ok: boolean; code: "SYNCED" | "UP_TO_DATE" | "RATE_LIMITED" | "AUTH_EXPIRED" | "FETCH_FAILED" | "SKIPPED"; synced: number; failed: number };

type Pick_ = { id: string; userId: string; platform: string; accessToken: string; lastTriedAt: number; failCount: number; authFails: number };

/** Accounts worth asking about, least recently tried first, skipping anything in cooldown. */
async function candidates(now: Date, accountIds?: string[]): Promise<Pick_[]> {
  // R1629: accounts of somebody watching Outlly Live go first, for at most half the places.
  const first = (list: Pick_[]) => {
    const watched = list.filter((a) => isWatching(a.userId)).slice(0, WATCHED_PER_RUN);
    return watched.length ? [...watched, ...list.filter((a) => !watched.includes(a))] : list;
  };
  const rows = await db.socialAccount.findMany({
    where: { status: "connected", platform: { in: syncablePlatforms() }, ...(accountIds ? { id: { in: accountIds } } : {}) },
    select: {
      id: true,
      userId: true,
      platform: true,
      platformUserId: true,
      username: true,
      accessToken: true,
      syncState: { select: { lastTriedAt: true, cooldownUntil: true, failCount: true, authFails: true } },
    },
  });
  const waiting = rows
    .filter((a) => isPlatform(a.platform) && !isPracticeAccount(a))
    .filter((a) => !a.syncState?.cooldownUntil || a.syncState.cooldownUntil <= now)
    .map((a) => ({
      id: a.id,
      userId: a.userId,
      platform: a.platform,
      accessToken: a.accessToken,
      lastTriedAt: a.syncState?.lastTriedAt?.getTime() ?? 0,
      failCount: a.syncState?.failCount ?? 0,
      authFails: a.syncState?.authFails ?? 0,
    }))
    .sort((a, b) => a.lastTriedAt - b.lastTriedAt);
  return first(waiting).slice(0, ACCOUNTS_PER_RUN);
}

/** The recently published destinations of one account whose stored numbers are stale, newest first. */
async function dueTargets(a: Pick<Pick_, "id" | "userId">, now: Date, force = false) {
  const accountId = a.id;
  const since = new Date(now.getTime() - RECENT_DAYS * 864e5);
  // R1629: a post open on its Live screen is read however old it is, and before the others.
  const open = new Set(openPosts(a.userId));
  const watching = isWatching(a.userId);
  const rows = await db.postTarget.findMany({
    where: {
      // R1619: never a destination without an account (a removed one): it has nobody to ask and only logged refusals.
      socialAccountId: { equals: accountId, not: null },
      practice: false,
      platformStatus: "published",
      platformPostId: { not: null },
      OR: [{ removeMode: null }, { removeMode: { not: "deleted" } }],
      AND: [open.size ? { OR: [{ publishedAt: { gte: since } }, { id: { in: [...open] } }] } : { publishedAt: { gte: since } }],
    },
    include: { socialAccount: true },
    orderBy: { publishedAt: "desc" },
    take: 40,
  });
  if (open.size) {
    // Past the newest 40 it would never be in the list.
    const far = [...open].filter((id) => !rows.some((r) => r.id === id));
    if (far.length) rows.push(...(await db.postTarget.findMany({ where: { id: { in: far }, socialAccountId: accountId, practice: false, platformStatus: "published", platformPostId: { not: null }, OR: [{ removeMode: null }, { removeMode: { not: "deleted" } }] }, include: { socialAccount: true } })));
    rows.sort((x, y) => +open.has(y.id) - +open.has(x.id));
  }
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [last, lately] = await Promise.all([
    db.targetMetric.groupBy({ by: ["targetId"], where: { targetId: { in: ids } }, _max: { capturedAt: true } }),
    db.targetMetric.groupBy({ by: ["targetId"], where: { targetId: { in: ids }, capturedAt: { gte: new Date(now.getTime() - FAST_FOR_MS) }, views: { gt: 0 } }, _sum: { views: true } }),
  ]);
  const run = new Map(lately.map((l) => [l.targetId, l._sum.views ?? 0]));
  const seen = new Map(last.map((l) => [l.targetId, l._max.capturedAt?.getTime() ?? 0]));
  const checked = (r: (typeof rows)[number]) => Math.max(seen.get(r.id) ?? 0, r.metricsCheckedAt?.getTime() ?? 0);
  return rows.filter((r) => r.socialAccountId === accountId && r.socialAccount).filter((r) => isDue(checked(r), (r.publishedAt ?? now).getTime(), now.getTime(), force, { lastRowAt: seen.get(r.id) ?? 0, recentViews: run.get(r.id) ?? 0 }, waitWhileWatched({ watching, open: open.has(r.id), publishedAt: (r.publishedAt ?? now).getTime(), now: now.getTime() }))).slice(0, TARGETS_PER_ACCOUNT);
}

type SyncNote = {
  lastSyncAt?: Date;
  lastTriedAt: Date;
  lastError?: string | null;
  lastErrorAt?: Date | null;
  cooldownUntil?: Date | null;
  targetsDone?: number;
  failCount?: number;
  authFails?: number;
};
async function noteSync(accountId: string, data: SyncNote) {
  await db.accountSyncState
    .upsert({ where: { accountId }, create: { accountId, ...data }, update: data })
    .catch((e) => console.warn(`[sync] state ${accountId}: ${(e as Error).message}`));
}

/**
 * One row per account per UTC day, from the platform's own totals (followers, posts, views in that
 * platform's own window). Written once a day: the dashboard call behind it is cached, so this costs at
 * most one round trip per account per day. A total the platform did not give stays null.
 */
async function writeDaySnapshot(a: Pick_, now: Date): Promise<boolean> {
  const day = dayKey(now);
  if (await db.accountSnapshot.findUnique({ where: { accountId_day: { accountId: a.id, day } }, select: { id: true } })) return false;
  const d = await platformDashboard(a.userId, a.platform as Platform, { accountId: a.id }).catch(() => null);
  if (!d || d.status !== "ok" || !d.totals) return false;
  const t = d.totals;
  if (t.followers === null && t.posts === null && t.views === null) return false;
  await db.accountSnapshot.create({ data: { accountId: a.id, day, followers: t.followers, posts: t.posts, views: t.views, viewsScope: t.viewsScope ?? null } }).catch(() => {});
  await onFollowerRead(a.id, day, t.followers, now); // R1623: follower milestones and a fast week; never throws
  return true;
}

/**
 * R1629: a follower count is read once a day (writeDaySnapshot). While somebody has Outlly Live open it is asked again
 * every 20 minutes, one account a run, through the same account dashboard; that call keeps it (lib/live/index.ts).
 */
const followersAsked = new Map<string, number>();
async function followersForWatcher(a: Pick_, now: Date): Promise<boolean> {
  if (!isWatching(a.userId)) return false;
  // Remembered here too, so an account that did not answer is not asked again at the next run.
  if (now.getTime() - (followersAsked.get(a.id) ?? 0) < FOLLOWERS_MS) return false;
  const last = await db.liveReading.findUnique({ where: { accountId: a.id }, select: { readAt: true } });
  if (last && now.getTime() - last.readAt.getTime() < FOLLOWERS_MS) return false;
  followersAsked.set(a.id, now.getTime());
  await platformDashboard(a.userId, a.platform as Platform, { accountId: a.id, fresh: true });
  return true;
}

/** `force` (a manual Refresh Data): read every recent post older than 30 minutes, not only the stale ones. */
export async function syncMetrics(opts: { budgetMs?: number; now?: Date; accountIds?: string[]; force?: boolean } = {}): Promise<SyncReport> {
  const started = Date.now();
  const budget = opts.budgetMs ?? DEFAULT_BUDGET_MS;
  const now = opts.now ?? new Date();
  const r: SyncReport = { accounts: 0, targets: 0, synced: 0, snapshots: 0, cooled: 0, failed: 0, ranMs: 0, outcomes: [] };
  const left = () => budget - (Date.now() - started);

  const accts = await candidates(now, opts.accountIds);
  let asked = false; // R1629: one follower count a run
  for (const a of accts) {
    if (left() <= 500 || r.targets >= TARGETS_PER_RUN) break;
    if (!(await credentialPlatformUsable(a.platform, a.userId))) continue; // R1426/R1427: switched off, skipped quietly
    r.accounts++;
    let listed = true;
    const targets = await dueTargets(a, now, opts.force).catch(() => ((listed = false), []));
    let ok = 0;
    let bad = 0;
    let tried = 0;
    let stop: string | null = null;
    let wait: number | undefined;
    // R1619: failures that say nothing about this one post (no answer, network, platform down): they drive the backoff.
    let passing = listed ? 0 : 1;
    for (const t of targets) {
      if (left() <= 500 || r.targets >= TARGETS_PER_RUN) break;
      r.targets++;
      tried++;
      const ins = await targetInsights(t, { quiet: true }).catch(() => null);
      if (!ins) {
        r.failed++;
        bad++;
        passing++;
        continue;
      }
      if (ins.status === "error") {
        // R1454: flagged as missing, and the platform now says the post is there: unflagged, whatever this read said.
        if (ins.seen) await applyVerify(t, "live", now).catch(() => {});
        // The whole account is affected by these two, so stop asking it anything else this run.
        if (ins.code === "RATE_LIMITED" || ins.code === "AUTH_EXPIRED") {
          stop = ins.code;
          wait = ins.retryAfterMs;
          break;
        }
        // R1463 (LinkedIn), R1619 (every platform): a permission refusal is about the account, not the post (Instagram
        // code 10 was asked again per post for 45 days). One refusal stops the account for 24 hours.
        if (ins.code === "FORBIDDEN") {
          await applyVerify(t, { error: "FORBIDDEN" }, now).catch(() => {});
          bad++;
          r.failed++;
          // Other posts were read this run, so the account's permission is fine and this refusal is about the one
          // post: it waits its own cadence like any post-level refusal, and the account is not stopped.
          if (ok > 0) continue;
          stop = "FORBIDDEN";
          break;
        }
        // R1454: "gone" worked out from the platform's existence check (Instagram), which answers the same way for
        // a post the app may no longer read. This sync only flags it; the creator's own check records the delete.
        if (ins.code === "GONE" && ins.inferred) await noteMissing(t, now).catch(() => {});
        // R1219: the platform says it has no such post. Recorded as "needs verification" first; only a second
        // miss, CONFIRM_MS later, marks it deleted there. Never from this one answer.
        else if (ins.code === "GONE") await applyVerify(t, "missing", now).catch(() => {});
        // R1297: a refusal for this one post (MEDIA_REJECTED: a story or a media type with no insights, FORBIDDEN,
        // UNKNOWN) used to leave it "never checked", so every run asked it again (two Graph calls each, for weeks).
        // Recorded like a Sync now does (lastSyncError, metricsCheckedAt): it waits its normal cadence like a post
        // that answered (30 min hot, 6 h after). A blip (NETWORK, PLATFORM_DOWN) is worth asking again next run.
        else if (ins.code !== "NETWORK" && ins.code !== "PLATFORM_DOWN") await applyVerify(t, { error: ins.code ?? "FETCH_FAILED" }, now).catch(() => {});
        else passing++;
        r.failed++;
        bad++;
        continue;
      }
      if (ins.status !== "live") continue;
      await snapshotTarget(ins).catch((e) => console.warn(`[sync] snapshot ${ins.targetId}: ${(e as Error).message}`));
      // Remembered even when nothing changed (no row is written then), so an unchanged post isn't re-read every minute.
      // R1219: fresh numbers are also proof the post is still there (lastVerifiedAt, any "needs verification" cleared).
      await applyVerify(t, "live", now).catch(() => {});
      ok++;
      r.synced++;
    }
    const until = (ms: number) => new Date(now.getTime() + ms);
    if (stop === "RATE_LIMITED") {
      r.cooled++;
      const ms = syncCooldownMs("RATE_LIMITED", 1, wait);
      await noteSync(a.id, { lastTriedAt: now, lastError: stop, lastErrorAt: now, cooldownUntil: until(ms), targetsDone: ok });
      logOutcome(a, stop, ms);
      r.outcomes.push({ accountId: a.id, ok: false, code: "RATE_LIMITED", synced: ok, failed: bad });
      continue;
    }
    if (stop === "FORBIDDEN") {
      await noteSync(a.id, { lastTriedAt: now, lastError: "FORBIDDEN", lastErrorAt: now, cooldownUntil: until(FORBIDDEN_COOLDOWN_MS), targetsDone: ok });
      logOutcome(a, stop, FORBIDDEN_COOLDOWN_MS);
      r.outcomes.push({ accountId: a.id, ok: false, code: "FETCH_FAILED", synced: ok, failed: bad });
      continue;
    }
    if (stop === "AUTH_EXPIRED") {
      r.failed++;
      const fails = a.authFails + 1;
      // R1619: two refusals in a row is a revoked sign-in, not a blip. markAccountAuth is the one writer of
      // needs_reconnect: the account leaves the candidates and the account health sweep sends the reconnect notice.
      const moved = fails >= AUTH_FAILS_TO_RECONNECT && (await reliabilityOn("syncAuth")) && (await markAccountAuth(a.id, a.accessToken, "analytics_auth_expired"));
      const ms = syncCooldownMs("AUTH_EXPIRED", fails);
      // Once moved, the count starts again: after a reconnect one stray refusal is not "twice in a row".
      await noteSync(a.id, { lastTriedAt: now, lastError: stop, lastErrorAt: now, cooldownUntil: moved ? null : until(ms), authFails: moved ? 0 : fails, targetsDone: ok });
      logOutcome(a, stop, moved ? 0 : ms);
      r.outcomes.push({ accountId: a.id, ok: false, code: "AUTH_EXPIRED", synced: ok, failed: bad });
      continue;
    }
    // 1151: every post asked failed (or the list itself couldn't be read). That is a failed sync, not a
    // successful one: lastSyncAt stays where it was, so the app can say how old the numbers really are.
    if (!listed || (tried > 0 && ok === 0 && bad > 0)) {
      // R1619: a passing failure backs off (5 min, doubling, at most 6 h) instead of being asked every minute. A
      // refusal about the posts themselves (MEDIA_REJECTED) already waits each post's own cadence, so no cooldown.
      const fails = passing ? a.failCount + 1 : a.failCount;
      const ms = passing ? syncCooldownMs("FAILING", fails) : 0;
      await noteSync(a.id, { lastTriedAt: now, lastError: "FETCH_FAILED", lastErrorAt: now, targetsDone: 0, failCount: fails, ...(ms ? { cooldownUntil: until(ms) } : {}) });
      logOutcome(a, "FETCH_FAILED", ms);
      r.outcomes.push({ accountId: a.id, ok: false, code: "FETCH_FAILED", synced: 0, failed: bad });
      continue;
    }
    if (left() > 1_000 && (await writeDaySnapshot(a, now).catch(() => false))) r.snapshots++;
    if (!asked && left() > 3_000) asked = await followersForWatcher(a, now).catch(() => true);
    await noteSync(a.id, {
      lastSyncAt: now,
      lastTriedAt: now,
      lastError: bad ? "PARTIAL" : null,
      lastErrorAt: bad ? now : null,
      cooldownUntil: null,
      targetsDone: ok,
      failCount: 0,
      authFails: 0,
    });
    r.outcomes.push({ accountId: a.id, ok: true, code: ok ? "SYNCED" : "UP_TO_DATE", synced: ok, failed: bad });
  }
  // R1432: X is not in SYNCABLE (every read is billed); the sweeper's own run gives it one batched pass instead,
  // with its own time (X_PASS_BUDGET_MS) so the other platforms can't leave it too little to finish a call.
  // A manual Refresh Data (accountIds) never reads X.
  if (!opts.accountIds) {
    const x = await syncXNumbers({ now, budgetMs: X_PASS_BUDGET_MS }).catch((e) => (console.error("[sync] x numbers", e), null));
    if (x) r.x = x;
  }
  r.ranMs = Date.now() - started;
  return r;
}

/** R1619: one line per account that did not sync, instead of one per post asked. Codes only, never a token or body. */
function logOutcome(a: Pick_, code: string, cooldownMs: number) {
  console.warn(JSON.stringify({ evt: "analytics.sync", account: a.id, platform: a.platform, code, cooldownMin: Math.round(cooldownMs / 60_000) }));
}

export type SyncTimes = Record<string, { lastSyncAt: string | null; lastError: string | null; cooldownUntil: string | null; lastTriedAt?: string | null }>;

/** When each account was last synced, for the cards that have to say how fresh a number is. */
export async function syncTimes(accountIds: string[]): Promise<SyncTimes> {
  if (!accountIds.length) return {};
  const rows = await db.accountSyncState.findMany({ where: { accountId: { in: accountIds } }, select: { accountId: true, lastSyncAt: true, lastError: true, cooldownUntil: true, lastTriedAt: true } });
  return Object.fromEntries(
    rows.map((s) => [s.accountId, { lastSyncAt: s.lastSyncAt?.toISOString() ?? null, lastError: s.lastError, cooldownUntil: s.cooldownUntil?.toISOString() ?? null, lastTriedAt: s.lastTriedAt?.toISOString() ?? null }]),
  );
}

/** The daily history Outlly has for these accounts, oldest first. Only real rows: no gap filling. */
export async function accountHistory(accountIds: string[], from: string, to: string) {
  if (!accountIds.length) return [];
  return db.accountSnapshot.findMany({
    where: { accountId: { in: accountIds }, day: { gte: from.slice(0, 10), lt: to.slice(0, 10) } },
    select: { accountId: true, day: true, followers: true, posts: true, views: true, viewsScope: true },
    orderBy: { day: "asc" },
  });
}
