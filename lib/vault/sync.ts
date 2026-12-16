import "server-only";
import type { LibrarySync, SocialAccount } from "@prisma/client";
import { db } from "../db";
import { HttpError } from "../http";
import { enqueue } from "../queue";
import { isPlatform, type Platform } from "../domain";
import { isPracticeAccount } from "../social/registry";
import { asPublisherError, PublisherError } from "../social/types";
import { liveAccount } from "../live/account";
import { listProfiles } from "../profiles";
import type { Scope } from "../profiles-core";
import { readHistoryPage } from "./importers";
import { importable, SYNC_COOLDOWN_MS, SYNC_MAX_PAGES, SYNC_MIN_GAP_MS, SYNC_PAGES_PER_SLICE, SYNC_RETRY_MS, SYNC_STALE_MS, syncMessage, type ImportedItem, type SyncStatus, type SyncView } from "./core";

/*
 * R1495: the Content Vault import. One LibrarySync row per connected account holds where the import is, so a deploy,
 * a crash or a platform's "slow down" never loses the place:
 *  - backfill reads the whole history once, newest to oldest, then the row is marked backfillDone;
 *  - after that each run is "head": newest first, stopping at the first page where every post is already stored.
 * A run is a chain of LIBRARY_SYNC jobs of SYNC_PAGES_PER_SLICE pages each. Each job claims the row with a conditional
 * update, so two workers (or a worker and the sweeper) never read one account at once. Only the account's own posts
 * are read, through the official API and the scopes Outlly already has; nothing is stored the platform did not return.
 */

/** Pause between the slices of one run, so a long history never reads as a burst. */
export const SYNC_SLICE_GAP_MS = 3_000;
/** A run that lost its worker this many times stops with a plain reason instead of looping. */
export const SYNC_STALL_MAX = 3;
const SWEEP_BATCH = 10;

const g = globalThis as unknown as { __vaultLanes?: Set<string> };
const lanes: Set<string> = (g.__vaultLanes ??= new Set());

export type SyncSkip = "NOT_SUPPORTED" | "PRACTICE" | "NEEDS_RECONNECT" | "RUNNING" | "COOLDOWN" | "RECENT";
export type SyncStart = { accountId: string; platform: Platform; started: boolean; reason: SyncSkip | null; sync: SyncView | null };

export function syncView(row: LibrarySync, platform: Platform): SyncView {
  const speak = row.status === "failed" || (row.status === "cooldown" && row.lastError === "RATE_LIMITED");
  return {
    id: row.id,
    accountId: row.accountId,
    status: row.status as SyncStatus,
    phase: row.phase,
    imported: row.imported,
    pages: row.pages,
    total: row.total,
    lastError: row.lastError,
    message: speak ? syncMessage(row.lastError, platform) : null,
    cooldownUntil: row.cooldownUntil?.toISOString() ?? null,
    lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
    backfillDone: row.backfillDone,
  };
}

const fresh = (r: Pick<LibrarySync, "heartbeatAt">, now: number) => !!r.heartbeatAt && now - r.heartbeatAt.getTime() < SYNC_STALE_MS;
const busy = (r: LibrarySync, now: number) => (r.status === "queued" || r.status === "running") && fresh(r, now);

/** Why an account's history can't be read at all, or null when it can. */
function cannotRead(a: Pick<SocialAccount, "platform" | "platformUserId" | "status">): SyncSkip | null {
  if (!isPlatform(a.platform) || !importable(a.platform)) return "NOT_SUPPORTED";
  if (isPracticeAccount(a)) return "PRACTICE";
  if (a.status !== "connected") return "NEEDS_RECONNECT";
  return null;
}

const kick = (accountId: string, delayMs = 0) => enqueue("LIBRARY_SYNC", { accountId }, delayMs ? { delayMs } : undefined);

/**
 * "Sync now" for the accounts this person may see (every one when `accountIds` is null). An account outside their
 * scope is a 404 like a missing one. Accounts whose history can't be read, or that are already being read, are
 * answered and not queued again.
 */
export async function startSync(user: { id: string; scope: Scope }, accountIds: string[] | null, now = new Date()): Promise<SyncStart[]> {
  const profiles = await listProfiles(user.id, user.scope);
  let pool: { id: string; platform: Platform }[] = profiles;
  const missing = accountIds ? [...new Set(accountIds)].filter((id) => !profiles.some((p) => p.id === id)) : [];
  if (missing.length) {
    // A disconnected account stays in the vault (its posts do): asked to sync, it is answered "reconnect", not a 404.
    const mine = missing.filter((id) => user.scope === null || user.scope.includes(id));
    const rows = mine.length ? await db.socialAccount.findMany({ where: { id: { in: mine }, userId: user.id }, select: { id: true, platform: true } }) : [];
    pool = [...profiles, ...rows.filter((r) => isPlatform(r.platform)).map((r) => ({ id: r.id, platform: r.platform as Platform }))];
  }
  const picked = accountIds ? [...new Set(accountIds)].map((id) => pool.find((p) => p.id === id)) : pool;
  if (picked.some((p) => !p)) throw new HttpError(404, "We couldn't find that account.", "NOT_FOUND");
  const list = picked.filter((p): p is NonNullable<typeof p> => !!p);
  const ids = list.map((p) => p.id);
  const [accts, rows] = await Promise.all([
    db.socialAccount.findMany({ where: { id: { in: ids }, userId: user.id } }),
    db.librarySync.findMany({ where: { accountId: { in: ids } } }),
  ]);
  const t = now.getTime();
  const out: SyncStart[] = [];
  for (const p of list) {
    const a = accts.find((x) => x.id === p.id);
    const row = rows.find((r) => r.accountId === p.id) ?? null;
    const view = row ? syncView(row, p.platform) : null;
    const no = a ? cannotRead(a) : "NEEDS_RECONNECT";
    if (no) {
      out.push({ accountId: p.id, platform: p.platform, started: false, reason: no, sync: view });
      continue;
    }
    if (row && busy(row, t)) {
      out.push({ accountId: p.id, platform: p.platform, started: false, reason: "RUNNING", sync: view });
      continue;
    }
    if (row?.status === "cooldown" && row.cooldownUntil && row.cooldownUntil.getTime() > t) {
      out.push({ accountId: p.id, platform: p.platform, started: false, reason: "COOLDOWN", sync: view });
      continue;
    }
    if (row?.status === "done" && row.lastSuccessAt && t - row.lastSuccessAt.getTime() < SYNC_MIN_GAP_MS) {
      out.push({ accountId: p.id, platform: p.platform, started: false, reason: "RECENT", sync: view });
      continue;
    }
    // A backfill that stopped part way goes on from its cursor; a head run always starts from the newest post.
    const resume = row && !row.backfillDone && row.phase === "backfill" ? row.cursor : null;
    const data = { status: "queued", phase: row?.backfillDone ? "head" : "backfill", cursor: resume, imported: 0, pages: 0, attempts: 0, lastError: null, cooldownUntil: null, startedAt: now, heartbeatAt: now };
    const saved = await db.librarySync.upsert({ where: { accountId: p.id }, create: { accountId: p.id, ownerId: user.id, ...data }, update: data });
    await kick(p.id);
    out.push({ accountId: p.id, platform: p.platform, started: true, reason: null, sync: syncView(saved, p.platform) });
  }
  return out;
}

/** The import state of these accounts, for the vault's sync bar. */
export async function syncViews(ownerId: string, accounts: { id: string; platform: Platform }[]): Promise<SyncView[]> {
  if (!accounts.length) return [];
  const rows = await db.librarySync.findMany({ where: { ownerId, accountId: { in: accounts.map((a) => a.id) } } });
  return rows.map((r) => syncView(r, accounts.find((a) => a.id === r.accountId)!.platform));
}

/** GET /api/content-library/jobs/[jobId]: one import, if it belongs to an account this person may see. */
export async function syncJob(user: { id: string; scope: Scope }, jobId: string): Promise<SyncView> {
  const row = await db.librarySync.findFirst({ where: { id: jobId, ownerId: user.id } });
  const p = row ? (await listProfiles(user.id, user.scope)).find((x) => x.id === row.accountId) : undefined;
  if (!row || !p) throw new HttpError(404, "We couldn't find that import.", "NOT_FOUND");
  return syncView(row, p.platform);
}

/* ---------------- the job ---------------- */

/** Which code a failure is stored as. A request that timed out is a network problem worth retrying. */
function failureOf(e: unknown): PublisherError {
  if (e instanceof Error && e.name === "TimeoutError") return new PublisherError("NETWORK", "Connection problem", e.message);
  return asPublisherError(e);
}

/**
 * Store one page. Rows are keyed by account + platform post id, so reading a page twice changes nothing but the
 * numbers. A post Outlly published itself is tied to its PostTarget, so the vault shows it once.
 */
export async function storePage(acct: Pick<SocialAccount, "id" | "userId" | "platform" | "username">, items: ImportedItem[], now = new Date()) {
  if (!items.length) return { added: 0, known: 0 };
  const ids = [...new Set(items.map((i) => i.platformPostId))];
  const [have, ours] = await Promise.all([
    db.externalPost.findMany({ where: { socialAccountId: acct.id, platformPostId: { in: ids } }, select: { platformPostId: true, availability: true, availabilityReason: true } }),
    db.postTarget.findMany({
      // Older posts went out on the platform default without naming the account (socialAccountId null).
      where: { platform: acct.platform, platformPostId: { in: ids }, platformStatus: "published", practice: false, post: { userId: acct.userId }, OR: [{ socialAccountId: acct.id }, { socialAccountId: null }] },
      select: { id: true, platformPostId: true, socialAccountId: true },
    }),
  ]);
  const known = new Map(have.map((h) => [h.platformPostId, h]));
  const target = new Map<string, string>();
  for (const t of ours) if (t.platformPostId && (t.socialAccountId === acct.id || !target.has(t.platformPostId))) target.set(t.platformPostId, t.id);
  let added = 0;
  for (const id of ids) {
    const i = items.find((x) => x.platformPostId === id)!;
    const fields = {
      platform: acct.platform,
      accountLabel: acct.username,
      mediaType: i.mediaType,
      caption: i.caption,
      title: i.title,
      permalink: i.permalink,
      thumbUrl: i.thumbUrl,
      thumbAt: i.thumbUrl ? now : null,
      publishedAt: i.publishedAt,
      durationSec: i.durationSec,
      width: i.width,
      height: i.height,
      metrics: Object.keys(i.metrics).length ? JSON.stringify(i.metrics) : null,
      availability: i.availability,
      availabilityReason: i.availabilityReason,
      seenAt: now,
    };
    const tid = target.get(id);
    const was = known.get(id);
    const held = was && was.availability === "unavailable" ? was : null;
    await db.externalPost.upsert({
      where: { socialAccountId_platformPostId: { socialAccountId: acct.id, platformPostId: id } },
      create: { ownerId: acct.userId, socialAccountId: acct.id, platformPostId: id, outllyTargetId: tid ?? null, ...fields },
      // savedMediaId is never touched here: a saved original stays saved. Neither is an "unavailable" this account
      // learned by actually asking for the file: a listing cannot know that, so it must not talk over it.
      update: { ...fields, ...(held ? { availability: held.availability, availabilityReason: held.availabilityReason } : {}), ...(tid ? { outllyTargetId: tid } : {}) },
    });
    if (!known.has(id)) added++;
  }
  return { added, known: ids.length - added };
}

/** Head runs stop at the first page with nothing new. Facebook keeps its Reels in a second list, read the same way. */
function afterHeadStop(platform: Platform, readCursor: string | null): string | null {
  if (platform === "facebook" && !readCursor?.startsWith("r:")) return "r:";
  return null;
}

/** May this job take the row? Queued, a cooldown that is over, or a run whose worker went quiet. */
function claimable(r: LibrarySync, now: number) {
  if (r.status === "queued") return true;
  if (r.status === "cooldown") return !r.cooldownUntil || r.cooldownUntil.getTime() <= now;
  if (r.status === "running") return !fresh(r, now);
  return false;
}

/** LIBRARY_SYNC: read up to SYNC_PAGES_PER_SLICE pages of one account, then hand the rest to the next job. */
export async function runSyncSlice(accountId: string, now = () => new Date()): Promise<void> {
  if (lanes.has(accountId)) return;
  const row = await db.librarySync.findUnique({ where: { accountId }, include: { account: true } });
  if (!row || !claimable(row, now().getTime())) return;
  const won = await db.librarySync.updateMany({ where: { id: row.id, status: row.status, heartbeatAt: row.heartbeatAt }, data: { status: "running", heartbeatAt: now() } });
  if (!won.count) return;
  lanes.add(accountId);
  try {
    await slice(row, row.account, now);
  } finally {
    lanes.delete(accountId);
  }
}

async function slice(row: LibrarySync, acct: SocialAccount, now: () => Date) {
  const stop = (data: Partial<LibrarySync>) => db.librarySync.updateMany({ where: { id: row.id, status: "running" }, data: { ...data, heartbeatAt: now() } });
  const no = cannotRead(acct);
  if (no) {
    await stop({ status: "failed", lastError: no === "NEEDS_RECONNECT" ? (acct.status === "disconnected" ? "DISCONNECTED" : "AUTH_EXPIRED") : "NOT_SUPPORTED" });
    return;
  }
  const platform = acct.platform as Platform;
  let cursor = row.cursor;
  let pages = row.pages;
  let imported = row.imported;
  let total = row.total;
  try {
    const ctx = await liveAccount(acct);
    for (let n = 0; n < SYNC_PAGES_PER_SLICE; n++) {
      const read = cursor;
      const page = await readHistoryPage(platform, ctx, read);
      const { added } = await storePage(acct, page.items, now());
      pages++;
      imported += page.items.length;
      if (page.total != null) total = page.total;
      cursor = page.next;
      if (row.phase === "head" && page.items.length && !added) cursor = afterHeadStop(platform, read);
      const finished = !cursor || pages >= SYNC_MAX_PAGES;
      const moved = await stop(
        finished
          ? { status: "done", phase: "head", cursor: null, backfillDone: true, pages, imported, total, attempts: 0, lastError: null, cooldownUntil: null, lastSuccessAt: now() }
          : { cursor, pages, imported, total, attempts: 0, lastError: null },
      );
      if (!moved.count || finished) return; // the account was removed meanwhile, or the run is complete
    }
    const handed = await stop({ status: "queued" });
    if (handed.count) await kick(acct.id, SYNC_SLICE_GAP_MS);
  } catch (e) {
    const pe = failureOf(e);
    if (pe.code === "RATE_LIMITED") {
      const wait = Math.max(SYNC_COOLDOWN_MS, pe.retryAfterMs ?? 0);
      const moved = await stop({ status: "cooldown", cooldownUntil: new Date(now().getTime() + wait), lastError: "RATE_LIMITED", cursor, pages, imported, total });
      if (moved.count) await kick(acct.id, wait);
      return;
    }
    if (pe.retryable && row.attempts < SYNC_RETRY_MS.length) {
      const wait = SYNC_RETRY_MS[row.attempts];
      const moved = await stop({ status: "cooldown", cooldownUntil: new Date(now().getTime() + wait), lastError: pe.code, attempts: row.attempts + 1, cursor, pages, imported, total });
      if (moved.count) await kick(acct.id, wait);
      return;
    }
    const code = pe.code === "PLATFORM_OFF" ? "NOT_SUPPORTED" : pe.code === "NOT_CONNECTED" ? "DISCONNECTED" : pe.code;
    if (code === "AUTH_EXPIRED") {
      // As publishing does (R1433): a change from connected only, and only that change tells the webhooks.
      const moved = await db.socialAccount.updateMany({ where: { id: acct.id, status: "connected", accessToken: acct.accessToken }, data: { status: "needs_reconnect" } }).catch(() => ({ count: 0 }));
      if (moved.count === 1) await import("../webhooks").then((w) => w.emitAccountDisconnected(acct.id, "import_auth_expired")).catch(() => {});
    }
    if (code === "UNKNOWN") console.error("[vault] import", platform, pe.technical?.slice(0, 300) ?? pe.message);
    await stop({ status: "failed", lastError: code, cursor, pages, imported, total });
  }
}

/**
 * Restart safety, on every sweep tick (three indexed reads when nothing is wrong):
 *  - a run whose heartbeat went quiet (a deploy or a crash took its worker) is queued again, up to SYNC_STALL_MAX times;
 *  - a cooldown that is over is queued (its delayed job may have died with the process);
 *  - a queued run no job picked up is offered again.
 */
export async function sweepVaultSyncs(now = new Date()) {
  const cutoff = new Date(now.getTime() - SYNC_STALE_MS);
  let requeued = 0;
  let failed = 0;
  const lost = await db.librarySync.findMany({ where: { status: { in: ["running", "queued"] }, OR: [{ heartbeatAt: { lt: cutoff } }, { heartbeatAt: null }] }, take: SWEEP_BATCH });
  const due = await db.librarySync.findMany({ where: { status: "cooldown", cooldownUntil: { lte: now } }, take: SWEEP_BATCH });
  for (const r of [...lost, ...due]) {
    if (lanes.has(r.accountId)) continue;
    const stalled = r.status === "running";
    const give = stalled && r.attempts >= SYNC_STALL_MAX;
    const won = await db.librarySync.updateMany({
      where: { id: r.id, status: r.status, heartbeatAt: r.heartbeatAt },
      data: give ? { status: "failed", lastError: "STALLED", heartbeatAt: now } : { status: "queued", heartbeatAt: now, ...(stalled ? { attempts: r.attempts + 1 } : {}) },
    });
    if (!won.count) continue;
    if (give) failed++;
    else {
      await kick(r.accountId);
      requeued++;
    }
  }
  return { requeued, failed };
}
