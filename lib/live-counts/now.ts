import "server-only";
import { db } from "../db";
import { cached } from "../cache";
import { snapshotTarget, targetInsights } from "../insights/post";
import { syncablePlatforms } from "../analytics/sync";
import { applyVerify } from "../posts/reconcile";
import type { Platform } from "../domain";
import { OPEN_POST_MS } from "./watch";

/**
 * R1629: somebody opened a post's Live screen and its numbers are a while old: read it now instead of at the next run.
 * The same reader, the same storing and the same limits as the sync: never while the account cools down, never X (every
 * read there is billed), and at most once per post every four minutes however many people open it.
 */
export async function readSoon(targetId: string, now = new Date()): Promise<boolean> {
  return cached(`live:soon:${targetId}`, OPEN_POST_MS, async () => {
    const t = await db.postTarget.findUnique({ where: { id: targetId }, include: { socialAccount: { include: { syncState: true } }, live: { select: { readAt: true } } } });
    if (!t?.socialAccount || t.practice || t.platformStatus !== "published" || t.removeMode === "deleted" || t.socialAccount.status !== "connected") return false;
    if (!syncablePlatforms().includes(t.platform as Platform)) return false;
    const cooling = t.socialAccount.syncState?.cooldownUntil;
    if (cooling && cooling > now) return false;
    const last = Math.max(t.live?.readAt.getTime() ?? 0, t.metricsCheckedAt?.getTime() ?? 0);
    if (now.getTime() - last < OPEN_POST_MS) return false;
    const ins = await targetInsights(t, { quiet: true });
    if (ins.status !== "live") return false;
    await snapshotTarget(ins);
    await applyVerify(t, "live", now);
    return true;
  }).catch(() => false);
}
