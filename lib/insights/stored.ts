import "server-only";
import { db } from "../db";

export const STORED_KEYS = ["views", "likes", "comments", "shares", "saves"] as const;
export type StoredKey = (typeof STORED_KEYS)[number];

/**
 * R1485: what is stored for one destination, counting increases only. TargetMetric rows are increases; rows written
 * before R1485 could be negative (a platform's bad answer, e.g. Instagram reporting about 0 views for old Reels) and
 * count as 0 here, in snapshotTarget and in the X sheet alike, so the next good answer is never counted twice.
 * One query: a destination has at most a few hundred rows (one per 30 minutes at most).
 */
export async function storedTotals(targetId: string): Promise<Record<StoredKey, number> & { rows: number }> {
  const rows = await db.targetMetric.findMany({ where: { targetId }, select: { views: true, likes: true, comments: true, shares: true, saves: true } });
  const out = { views: 0, likes: 0, comments: 0, shares: 0, saves: 0, rows: rows.length };
  for (const r of rows) for (const k of STORED_KEYS) out[k] += Math.max(0, r[k]);
  return out;
}
