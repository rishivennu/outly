import "server-only";
import { db } from "../db";
import type { Platform } from "../domain";
import { isPracticeAccount } from "../social/registry";

/** Which platforms have a real, working connection, for the tab dots. */
export async function connectedPlatforms(userId: string): Promise<Partial<Record<Platform, boolean>>> {
  const rows = await db.socialAccount.findMany({ where: { userId, status: "connected" }, select: { platform: true, platformUserId: true } });
  return Object.fromEntries(rows.filter((r) => !isPracticeAccount(r)).map((r) => [r.platform, true]));
}

/**
 * R1514: which platforms are linked at all, for the Analytics tabs. "connected" when at least one account works,
 * "reconnect" when the only accounts there need a sign-in again (so the tab, and its warning, stay visible).
 * Practice accounts never count.
 */
/** How many accounts on each platform need a sign-in again (practice ones aside), even when another one still works. */
export async function reconnectCounts(userId: string): Promise<Partial<Record<Platform, number>>> {
  const rows = await db.socialAccount.findMany({ where: { userId, status: "needs_reconnect" }, select: { platform: true, platformUserId: true } });
  const out: Partial<Record<Platform, number>> = {};
  for (const r of rows) if (!isPracticeAccount(r)) out[r.platform as Platform] = (out[r.platform as Platform] ?? 0) + 1;
  return out;
}

export async function platformLinks(userId: string): Promise<Partial<Record<Platform, "connected" | "reconnect">>> {
  const rows = await db.socialAccount.findMany({ where: { userId, status: { in: ["connected", "needs_reconnect"] } }, select: { platform: true, platformUserId: true, status: true } });
  const out: Partial<Record<Platform, "connected" | "reconnect">> = {};
  for (const r of rows) {
    if (isPracticeAccount(r)) continue;
    const p = r.platform as Platform;
    if (r.status === "connected") out[p] = "connected";
    else if (!out[p]) out[p] = "reconnect";
  }
  return out;
}
