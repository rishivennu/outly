import "server-only";
import { db } from "../db";
import { syncablePlatforms } from "./sync";
import { lastReadAt, metaOf, targetSyncStatus, type AccountSyncInput, type AnalyticsMeta, type SyncStatus, type TargetReadInput } from "./read-core";

/**
 * R1619: the server half of the analytics read model (./read-core.ts). Two reads every surface that shows stored
 * numbers uses: how fresh each account's numbers are (analyticsMeta), and what each destination's numbers are
 * (targetStates). Both are a couple of indexed queries, whatever the number of rows behind them.
 */

const CHUNK = 500;
const chunks = <T>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));
const SYNC_SELECT = { lastSyncAt: true, lastError: true, lastErrorAt: true, cooldownUntil: true } as const;

/** Per account freshness, and an overall "as of" (the oldest good sync) with a stale flag. Unknown ids read as removed. */
export async function analyticsMeta(accountIds: string[], now: Date = new Date()): Promise<AnalyticsMeta> {
  const ids = [...new Set(accountIds)];
  if (!ids.length) return { accounts: {}, overall: { asOf: null, stale: false } };
  const rows = (await Promise.all(chunks(ids).map((c) => db.socialAccount.findMany({ where: { id: { in: c } }, select: { id: true, status: true, syncState: { select: SYNC_SELECT } } })))).flat();
  const byId = new Map(rows.map((r) => [r.id, { status: r.status, sync: r.syncState } as AccountSyncInput]));
  return metaOf(ids.map((id) => ({ id, account: byId.get(id) ?? null })), now.getTime());
}

export type SyncEvidence = {
  /** Platform to the accounts with rows here; only platforms the background sync reads (the rest have no cadence). */
  byPlatform: Map<string, string[]>;
  /** Account to the YYYY-MM-DD days it synced. */
  synced: Map<string, Set<string>>;
  /** Account to the first day a snapshot was ever kept: before it, a missed day can't be told from a quiet one. */
  firstDay: Map<string, string>;
};

/**
 * Which days each tracked account synced, from what a successful sync leaves behind: its day snapshot
 * (AccountSnapshot, one per good day), the rows it wrote, and its last good sync. `from` is inclusive, `to`
 * exclusive (day keys). Null when there is nothing to judge or the evidence could not be read: callers then keep the
 * numbers rather than invent gaps.
 */
export async function syncEvidence(rows: { capturedAt: Date; target: { platform: string; socialAccountId: string | null } }[], from: string, to: string): Promise<SyncEvidence | null> {
  const syncable = new Set<string>(syncablePlatforms());
  const byPlatform = new Map<string, string[]>();
  const synced = new Map<string, Set<string>>();
  const mark = (a: string, day: string) => (synced.get(a) ?? synced.set(a, new Set()).get(a)!).add(day);
  for (const r of rows) {
    const a = r.target.socialAccountId;
    if (!a || !syncable.has(r.target.platform)) continue;
    const list = byPlatform.get(r.target.platform) ?? byPlatform.set(r.target.platform, []).get(r.target.platform)!;
    if (!list.includes(a)) list.push(a);
    mark(a, r.capturedAt.toISOString().slice(0, 10));
  }
  const ids = [...synced.keys()];
  if (!ids.length) return null;
  const [snaps, states, firsts] = await Promise.all([
    db.accountSnapshot.findMany({ where: { accountId: { in: ids }, day: { gte: from, lt: to } }, select: { accountId: true, day: true } }).catch(() => null),
    db.accountSyncState.findMany({ where: { accountId: { in: ids } }, select: { accountId: true, lastSyncAt: true } }).catch(() => null),
    db.accountSnapshot.groupBy({ by: ["accountId"], where: { accountId: { in: ids } }, _min: { day: true } }).catch(() => null),
  ]);
  if (!snaps || !states || !firsts) return null;
  for (const s of snaps) mark(s.accountId, s.day);
  for (const s of states) if (s.lastSyncAt) mark(s.accountId, s.lastSyncAt.toISOString().slice(0, 10));
  return { byPlatform, synced, firstDay: new Map(firsts.flatMap((f) => (f._min.day ? [[f.accountId, f._min.day] as const] : []))) };
}

export type TargetState = { input: TargetReadInput; status: SyncStatus; asOf: string | null; accountId: string | null };

/** What each destination's stored numbers are worth right now. */
export async function targetStates(targetIds: string[], now: Date = new Date()): Promise<Map<string, TargetState>> {
  const ids = [...new Set(targetIds)];
  const out = new Map<string, TargetState>();
  if (!ids.length) return out;
  const [targets, last] = await Promise.all([
    Promise.all(
      chunks(ids).map((c) =>
        db.postTarget.findMany({
          where: { id: { in: c } },
          select: { id: true, platform: true, publishedAt: true, metricsCheckedAt: true, lastSyncError: true, socialAccountId: true, socialAccount: { select: { status: true, syncState: { select: SYNC_SELECT } } } },
        }),
      ),
    ).then((x) => x.flat()),
    Promise.all(chunks(ids).map((c) => db.targetMetric.groupBy({ by: ["targetId"], where: { targetId: { in: c } }, _max: { capturedAt: true } }))).then((x) => x.flat()),
  ]);
  const lastRow = new Map(last.map((l) => [l.targetId, l._max.capturedAt]));
  for (const t of targets) {
    const input: TargetReadInput = {
      platform: t.platform,
      publishedAt: t.publishedAt,
      lastRowAt: lastRow.get(t.id) ?? null,
      checkedAt: t.metricsCheckedAt,
      lastSyncError: t.lastSyncError,
      account: t.socialAccountId && t.socialAccount ? { status: t.socialAccount.status, sync: t.socialAccount.syncState } : null,
    };
    const read = lastReadAt(input);
    out.set(t.id, { input, status: targetSyncStatus(input, now.getTime()), asOf: read === null ? null : new Date(read).toISOString(), accountId: t.socialAccountId });
  }
  return out;
}
