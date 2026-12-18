import "server-only";
import { db } from "../db";
import { env } from "../env";
import { adminEvent } from "../admin/route";
import { cleanupDelay } from "../account-cleanup-core";
import { storage as bucket, type StorageDriver } from "./index";
import { mediaBytes } from "./quota";
import { ORPHAN_DELETE_AGE_MS, RECONCILE_PAGE, RECONCILE_PREFIXES, advance, orphansOf, parseCursor, sizeMismatches, tooManyOrphans, type ReconcileMode } from "./reconcile-core";

/**
 * R1508: the daily bucket reconcile (retention cron), so storage and the database cannot drift apart unnoticed.
 *
 *   orphans   objects under a Media prefix (reconcile-core.ts) that no Media row, upload session or pending
 *             StorageCleanup row names, older than two days. STORAGE_RECONCILE=report (the default) counts them
 *             for the admin feed; =delete removes those a week old, and a delete that fails leaves a StorageCleanup
 *             row (purpose "orphan") that runCleanups retries. Each key is checked again just before it goes.
 *             After restoring the database from a backup, set report until the restore is a week behind you.
 *   mismatch  a Media row whose object is a different size from the row, which is what the storage meter counts.
 *   missing   a live, ready Media row whose object is gone (checked a batch at a time with stat).
 *
 * Mismatches and missing objects are reported only: the row is the owner's record and staff decide.
 * Bounded by budgetMs and resumable: the list cursor and the missing-check cursor are Setting rows.
 */
const CURSOR_KEY = "storage:reconcile-cursor";
const MISSING_KEY = "storage:reconcile-missing";
const MISSING_BATCH = 100;
const SAMPLES = 5;

export type ReconcileResult = {
  mode: ReconcileMode;
  skipped?: "off" | "driver";
  listed: number;
  orphans: number;
  orphanBytes: number;
  removed: number;
  queued: number;
  /** Orphans too young to delete yet (ORPHAN_DELETE_AGE_MS): reported only. */
  held: number;
  mismatched: number;
  checked: number;
  missing: number;
  paused: boolean;
  passDone: boolean;
};

async function readSetting(key: string) {
  return (await db.setting.findUnique({ where: { key } }))?.value ?? null;
}
async function saveSetting(key: string, value: string) {
  await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

/** Still nobody's? A row can have claimed the key since the page was read (a thumbnail saved late). */
async function stillOrphan(key: string) {
  const [media, sessions, open] = await Promise.all([
    db.media.count({ where: { OR: [{ storageKey: key }, { thumbnailKey: key }] } }),
    db.uploadSession.count({ where: { objectKey: key } }),
    db.storageCleanup.count({ where: { key, doneAt: null } }),
  ]);
  return media + sessions + open === 0;
}

export async function reconcileStorage(
  now = new Date(),
  opts: { budgetMs?: number; pages?: number; mode?: ReconcileMode; driver?: StorageDriver; minAgeMs?: number; deleteAgeMs?: number } = {},
): Promise<ReconcileResult> {
  const mode = opts.mode ?? env.STORAGE_RECONCILE;
  const s = opts.driver ?? bucket;
  const out: ReconcileResult = { mode, listed: 0, orphans: 0, orphanBytes: 0, removed: 0, queued: 0, held: 0, mismatched: 0, checked: 0, missing: 0, paused: false, passDone: false };
  const deleteAge = opts.deleteAgeMs ?? ORPHAN_DELETE_AGE_MS;
  if (mode === "off") return { ...out, skipped: "off" };
  if (!s.list) return { ...out, skipped: "driver" };
  const started = Date.now();
  const budget = opts.budgetMs ?? 15_000;
  const left = () => Date.now() - started < budget;
  const samples = { orphan: [] as string[], mismatch: [] as string[], missing: [] as string[] };

  let cur = parseCursor(await readSetting(CURSOR_KEY));
  for (let page = 0; page < (opts.pages ?? 20) && left(); page++) {
    const { items, truncated } = await s.list(RECONCILE_PREFIXES[cur.i], cur.after, RECONCILE_PAGE);
    out.listed += items.length;
    if (items.length) {
      const keys = items.map((o) => o.key);
      const [rows, thumbs, sessions, open] = await Promise.all([
        db.media.findMany({ where: { storageKey: { in: keys } }, select: { storageKey: true, size: true, sizeBytes: true } }),
        db.media.findMany({ where: { thumbnailKey: { in: keys } }, select: { thumbnailKey: true } }),
        db.uploadSession.findMany({ where: { objectKey: { in: keys } }, select: { objectKey: true } }),
        db.storageCleanup.findMany({ where: { key: { in: keys }, doneAt: null }, select: { key: true } }),
      ]);
      const known = new Set<string>([...rows.map((r) => r.storageKey), ...thumbs.map((t) => t.thumbnailKey!), ...sessions.map((u) => u.objectKey), ...open.map((c) => c.key)]);
      const orphans = orphansOf(items, known, now, opts.minAgeMs);
      const off = sizeMismatches(items, rows.map((r) => ({ storageKey: r.storageKey, bytes: mediaBytes(r) })));
      out.orphans += orphans.length;
      out.orphanBytes += orphans.reduce((n, o) => n + o.size, 0);
      out.mismatched += off.length;
      samples.orphan.push(...orphans.slice(0, SAMPLES - samples.orphan.length).map((o) => o.key));
      samples.mismatch.push(...off.slice(0, SAMPLES - samples.mismatch.length).map((m) => `${m.key} (${m.stored} stored, ${m.recorded} recorded)`));
      if (mode === "delete" && orphans.length && !out.paused && tooManyOrphans(items.length, orphans.length)) out.paused = true;
      if (mode === "delete" && !out.paused) {
        for (const o of orphans) {
          if (now.getTime() - o.modified.getTime() < deleteAge) {
            out.held++;
            continue;
          }
          if (!(await stillOrphan(o.key))) continue;
          try {
            await s.remove(o.key);
            out.removed++;
          } catch (e) {
            await db.storageCleanup.create({ data: { purpose: "orphan", key: o.key, attempts: 1, nextAt: new Date(now.getTime() + cleanupDelay(1)), lastError: String((e as Error)?.message ?? e).slice(0, 300) } });
            out.queued++;
          }
        }
      }
    }
    const next = advance(cur, items, truncated);
    cur = next.cursor;
    if (next.passDone) {
      out.passDone = true;
      break;
    }
  }
  await saveSetting(CURSOR_KEY, JSON.stringify(cur));

  // Rows whose object went missing: a batch per run, oldest id first, round and round.
  if (left()) {
    const after = (await readSetting(MISSING_KEY)) ?? "";
    const rows = await db.media.findMany({
      where: { id: { gt: after }, status: "ready", deletedAt: null, createdAt: { lt: new Date(now.getTime() - 36e5) }, OR: RECONCILE_PREFIXES.map((p) => ({ storageKey: { startsWith: p } })) },
      orderBy: { id: "asc" },
      take: MISSING_BATCH,
      select: { id: true, storageKey: true },
    });
    let last = after;
    for (const r of rows) {
      if (!left()) break;
      const st = await s.stat(r.storageKey).catch(() => undefined); // a failed call is not a missing file
      if (st === null) {
        out.missing++;
        if (samples.missing.length < SAMPLES) samples.missing.push(`media ${r.id}`);
      }
      out.checked++;
      last = r.id;
    }
    await saveSetting(MISSING_KEY, rows.length < MISSING_BATCH && out.checked === rows.length ? "" : last);
  }

  console.info(`[storage:reconcile] ${JSON.stringify(out)}`);
  if (out.orphans || out.mismatched || out.missing || out.queued) {
    const lines = [
      out.orphans ? `${out.orphans} stored file${out.orphans === 1 ? "" : "s"} (${Math.round(out.orphanBytes / 1048576)} MB) belong to no file row${mode === "delete" ? (out.paused ? "; deleting paused: too many in one page, check that this database owns the bucket" : `; ${out.removed} deleted, ${out.queued} left for the cleanup sweeper${out.held ? `, ${out.held} under a week old kept for now` : ""}`) : "; STORAGE_RECONCILE=report, so none were deleted"}. e.g. ${samples.orphan.join(", ")}` : "",
      out.mismatched ? `${out.mismatched} file${out.mismatched === 1 ? "" : "s"} differ in size from their row: ${samples.mismatch.join(", ")}` : "",
      out.missing ? `${out.missing} live file row${out.missing === 1 ? " has" : "s have"} no stored object: ${samples.missing.join(", ")}` : "",
    ].filter(Boolean);
    await adminEvent("storage", "Storage and database disagree", lines.join("\n")).catch(() => {});
  }
  return out;
}
