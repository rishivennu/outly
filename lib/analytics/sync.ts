import "server-only";
import { db } from "../db";
import { isPlatform, type Platform } from "../domain";
import { isPracticeAccount } from "../social/registry";
import { credentialPlatformUsable, linkedinNumbersOn } from "../social/keys";
import { snapshotTarget, targetInsights } from "../insights/post";
import { applyVerify, noteMissing } from "../posts/reconcile";
import { platformDashboard } from "../live";
import { dayKey } from "./core";
import { syncXNumbers, X_PASS_BUDGET_MS, type XSyncReport } from "../insights/x-numbers";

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
/** A target whose newest stored row is younger than this is already fresh enough. */
export const TARGET_STALE_MS = 6 * 3600_000;
/**
 * 1151: a post in its first two days moves fast, so its numbers are read every 30 minutes (the cadence the app
 * promises); after that every 6 hours. One row per post per 30 minutes is also snapshotTarget's own limit.
 */
export const HOT_STALE_MS = 30 * 60_000;
export const HOT_FOR_MS = 48 * 3600_000;
/** Without a successful sync for this long, an account's numbers are shown as cached, not live. */
export const SYNC_FRESH_MS = 30 * 60_000;

/** How long a post's stored numbers stay fresh enough, by its age. */
export const staleAfter = (publishedAt: number, now: number) => (now - publishedAt < HOT_FOR_MS ? HOT_STALE_MS : TARGET_STALE_MS);
/**
 * Is this post due a read? `checked` is the newest of its last stored row and its last read (a read that found
 * nothing new writes no row, and without remembering it the same unchanged post was asked again every minute).
 */
export const isDue = (checked: number, publishedAt: number, now: number, force = false) => now - checked >= (force ? HOT_STALE_MS : staleAfter(publishedAt, now));
/** Posts older than this stop being synced: their counts barely move and the quota is better spent. */
export const RECENT_DAYS = 45;
export const TARGETS_PER_ACCOUNT = 6;
export const TARGETS_PER_RUN = 24;
export const ACCOUNTS_PER_RUN = 10;
/** How long a rate-limited account is left alone. */
export const COOLDOWN_MS = 30 * 60_000;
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

type Pick_ = { id: string; userId: string; platform: string; lastTriedAt: number };

/** Accounts worth asking about, least recently tried first, skipping anything in cooldown. */
async function candidates(now: Date, accountIds?: string[]): Promise<Pick_[]> {
  const rows = await db.socialAccount.findMany({
    where: { status: "connected", platform: { in: syncablePlatforms() }, ...(accountIds ? { id: { in: accountIds } } : {}) },
    select: { id: true, userId: true, platform: true, platformUserId: true, username: true, syncState: { select: { lastTriedAt: true, cooldownUntil: true } } },
  });
  return rows
    .filter((a) => isPlatform(a.platform) && !isPracticeAccount(a))
    .filter((a) => !a.syncState?.cooldownUntil || a.syncState.cooldownUntil <= now)
    .map((a) => ({ id: a.id, userId: a.userId, platform: a.platform, lastTriedAt: a.syncState?.lastTriedAt?.getTime() ?? 0 }))
    .sort((a, b) => a.lastTriedAt - b.lastTriedAt)
    .slice(0, ACCOUNTS_PER_RUN);
}

/** The recently published destinations of one account whose stored numbers are stale, newest first. */
async function dueTargets(accountId: string, now: Date, force = false) {
  const since = new Date(now.getTime() - RECENT_DAYS * 864e5);
  const rows = await db.postTarget.findMany({
    where: {
      socialAccountId: accountId,
      practice: false,
      platformStatus: "published",
      platformPostId: { not: null },
      publishedAt: { gte: since },
      OR: [{ removeMode: null }, { removeMode: { not: "deleted" } }],
    },
    include: { socialAccount: true },
    orderBy: { publishedAt: "desc" },
    take: 40,
  });
  if (!rows.length) return [];
  const last = await db.targetMetric.groupBy({ by: ["targetId"], where: { targetId: { in: rows.map((r) => r.id) } }, _max: { capturedAt: true } });
  const seen = new Map(last.map((l) => [l.targetId, l._max.capturedAt?.getTime() ?? 0]));
  const checked = (r: (typeof rows)[number]) => Math.max(seen.get(r.id) ?? 0, r.metricsCheckedAt?.getTime() ?? 0);
  return rows.filter((r) => isDue(checked(r), (r.publishedAt ?? now).getTime(), now.getTime(), force)).slice(0, TARGETS_PER_ACCOUNT);
}

async function noteSync(accountId: string, data: { lastSyncAt?: Date; lastTriedAt: Date; lastError?: string | null; cooldownUntil?: Date | null; targetsDone?: number }) {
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
  for (const a of accts) {
    if (left() <= 500 || r.targets >= TARGETS_PER_RUN) break;
    if (!(await credentialPlatformUsable(a.platform, a.userId))) continue; // R1426/R1427: switched off, skipped quietly
    r.accounts++;
    let listed = true;
    const targets = await dueTargets(a.id, now, opts.force).catch(() => ((listed = false), []));
    let ok = 0;
    let bad = 0;
    let tried = 0;
    let stop: string | null = null;
    for (const t of targets) {
      if (left() <= 500 || r.targets >= TARGETS_PER_RUN) break;
      r.targets++;
      tried++;
      const ins = await targetInsights(t).catch(() => null);
      if (!ins) {
        r.failed++;
        bad++;
        continue;
      }
      if (ins.status === "error") {
        // R1454: flagged as missing, and the platform now says the post is there: unflagged, whatever this read said.
        if (ins.seen) await applyVerify(t, "live", now).catch(() => {});
        // The whole account is affected by these two, so stop asking it anything else this run.
        if (ins.code === "RATE_LIMITED" || ins.code === "AUTH_EXPIRED") {
          stop = ins.code;
          break;
        }
        // R1463: LinkedIn refuses a member's numbers for the whole account until they reconnect with the scope, so one
        // refusal stops the account and cools it, instead of every post asking again each run.
        if (ins.code === "FORBIDDEN" && a.platform === "linkedin") {
          await applyVerify(t, { error: "FORBIDDEN" }, now).catch(() => {});
          bad++;
          r.failed++;
          stop = "LINKEDIN_FORBIDDEN";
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
    if (stop === "RATE_LIMITED") {
      r.cooled++;
      await noteSync(a.id, { lastTriedAt: now, lastError: stop, cooldownUntil: new Date(now.getTime() + COOLDOWN_MS), targetsDone: ok });
      r.outcomes.push({ accountId: a.id, ok: false, code: "RATE_LIMITED", synced: ok, failed: bad });
      continue;
    }
    if (stop === "LINKEDIN_FORBIDDEN") {
      await noteSync(a.id, { lastTriedAt: now, lastError: "FORBIDDEN", cooldownUntil: new Date(now.getTime() + COOLDOWN_MS), targetsDone: ok });
      r.outcomes.push({ accountId: a.id, ok: false, code: "FETCH_FAILED", synced: ok, failed: bad });
      continue;
    }
    if (stop === "AUTH_EXPIRED") {
      r.failed++;
      await noteSync(a.id, { lastTriedAt: now, lastError: stop, cooldownUntil: new Date(now.getTime() + COOLDOWN_MS), targetsDone: ok });
      r.outcomes.push({ accountId: a.id, ok: false, code: "AUTH_EXPIRED", synced: ok, failed: bad });
      continue;
    }
    // 1151: every post asked failed (or the list itself couldn't be read). That is a failed sync, not a
    // successful one: lastSyncAt stays where it was, so the app can say how old the numbers really are.
    if (!listed || (tried > 0 && ok === 0 && bad > 0)) {
      await noteSync(a.id, { lastTriedAt: now, lastError: "FETCH_FAILED", targetsDone: 0 });
      r.outcomes.push({ accountId: a.id, ok: false, code: "FETCH_FAILED", synced: 0, failed: bad });
      continue;
    }
    if (left() > 1_000 && (await writeDaySnapshot(a, now).catch(() => false))) r.snapshots++;
    await noteSync(a.id, { lastSyncAt: now, lastTriedAt: now, lastError: bad ? "PARTIAL" : null, cooldownUntil: null, targetsDone: ok });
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
