import "server-only";
import { db } from "../db";
import { PLATFORM_META, isPlatform } from "../domain";
import { fmtBytes } from "../storage/quota-core";
import { adminEvent } from "./route";
import { dbIsPostgres, OPS, overLimit, tally } from "./ops-core";

/*
 * R1623: operational alerts that Watchdog does not raise on its own (it already covers the queue, stuck jobs, memory,
 * the sweeper, sync lag, storage reachability and backups). Runs on the housekeeping slot, reads recent rows only and
 * writes nothing but the alert; adminEvent folds repeats of the same problem into one row.
 */
const name = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : p);
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

export async function sweepOps(now = new Date()) {
  const since = new Date(now.getTime() - 60 * 60_000);
  const [failed, syncs] = await Promise.all([
    db.postTarget.findMany({ where: { platformStatus: "failed", practice: false, updatedAt: { gte: since } }, select: { platform: true, errorCode: true, post: { select: { userId: true } } }, take: 200 }),
    db.accountSyncState.findMany({ where: { lastErrorAt: { gte: since }, lastError: { in: ["RATE_LIMITED", "AUTH_EXPIRED"] } }, select: { lastError: true, authFails: true, account: { select: { platform: true, userId: true } } }, take: 200 }),
  ]);
  let raised = 0;

  for (const [platform, t] of tally(failed.map((f) => ({ platform: f.platform, userId: f.post.userId }))))
    if (t.count >= OPS.failures) {
      raised++;
      await adminEvent("ops_publish_failures", `${name(platform)} posts are failing`, `${plural(t.count, "post")} from ${plural(t.people, "creator")} failed in the last hour.`, "/admin/health", { refresh: true, groupKey: platform });
    }

  const limited = [...failed.filter((f) => f.errorCode === "RATE_LIMITED").map((f) => ({ platform: f.platform, userId: f.post.userId })), ...syncs.filter((s) => s.lastError === "RATE_LIMITED").map((s) => s.account)];
  for (const [platform, t] of tally(limited))
    if (t.count >= OPS.rateLimits) {
      raised++;
      await adminEvent("ops_rate_limit", `${name(platform)} is limiting our requests`, `${plural(t.count, "request")} turned away in the last hour. Numbers and posts there may run late.`, "/admin/health", { refresh: true, groupKey: platform });
    }

  // One creator's lapsed sign-in is theirs to fix. Several people refused on one platform in an hour points at our app.
  // Only sign-ins that just began to fail: a lapsed one is asked again for days and says nothing about now.
  for (const [platform, t] of tally(syncs.filter((s) => s.lastError === "AUTH_EXPIRED" && s.authFails <= 2).map((s) => s.account)))
    if (t.people >= OPS.signIns) {
      raised++;
      await adminEvent("ops_oauth", `${name(platform)} sign-ins are being refused`, `${plural(t.people, "creator")} were refused in the last hour. Check the ${name(platform)} app and its permissions.`, "/admin/platforms", { refresh: true, groupKey: platform });
    }

  // Storage moves slowly: once an hour is plenty.
  if (now.getMinutes() < 5) raised += await storageAlerts();
  return { failed: failed.length, syncs: syncs.length, raised };
}

async function storageAlerts() {
  let raised = 0;
  const files = await db.media.aggregate({ _sum: { sizeBytes: true } }).then((r) => Number(r._sum.sizeBytes ?? 0)).catch(() => 0);
  const database = dbIsPostgres() ? await db.$queryRaw<{ n: bigint }[]>`select pg_database_size(current_database()) as n`.then((r) => Number(r[0]?.n ?? 0)).catch(() => 0) : 0;
  for (const s of [
    { key: "files", label: "File storage", used: files, limit: OPS.filesGb() * 1024 ** 3 },
    { key: "database", label: "The database", used: database, limit: OPS.databaseMb() * 1024 ** 2 },
  ]) {
    const step = overLimit(s.used, s.limit);
    if (!step) continue;
    raised++;
    await adminEvent("ops_storage", `${s.label} is ${step}% full`, `${fmtBytes(s.used)} of ${fmtBytes(s.limit)} used.`, "/admin/uploads", { refresh: true, groupKey: `${s.key}:${step}` });
  }
  return raised;
}
