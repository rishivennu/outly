import "server-only";
import { db } from "../db";
import type { WebPushMessage } from "../push/webpush";
import { pushAdminsNow } from "../admin/notify";
import { adminQuiet, parseAdminPrefs, type AdminPrefs } from "../admin/notify-core";
import type { AdminRole } from "../admin/perms";

/*
 * R1195: Web Push to admins' devices (AdminPushSub). Same payload, encryption, VAPID header and push-service
 * handling as member pushes (lib/push/webpush.ts); only the device table differs, so member cleanup never drops an
 * admin's alert device and an admin who is also a creator gets both. An alert the push service turned away is
 * reported as failed to the alert engine, which falls back to email for criticals. R1623: every try is a PushDelivery
 * row (Admin > Alerts reads them), and a temporary refusal stays queued for the minute sweep instead of being lost.
 * R1626: that one is "retrying", not "failed": it was counted as a failure although it arrived a minute later.
 */

export type AdminPushResult = { devices: number; sent: number; /** Not taken yet, still in the queue. */ retrying: number; failed: number; dropped: number; /** Devices left alone because their admin has quiet hours on. */ held: number; perAdmin: Record<string, { sent: number; retrying: number; failed: number; devices: number }> };

const SELECT = { id: true, adminId: true, device: true, client: true, admin: { select: { notifyPrefs: true } } } as const;

/** `m` may be a function of the admin's own settings, for words that carry a time of day. */
export async function webPushToAdmins(m: WebPushMessage | ((prefs: AdminPrefs) => WebPushMessage), opts: { /** An ordinary alert: admins in their quiet hours do not get it on their devices. */ ordinary?: boolean; adminIds?: string[]; roles?: AdminRole[]; only?: string; ttl?: number; urgency?: "normal" | "high"; /** Kept for callers from before R1623: a temporary refusal is now retried by the queue. */ retries?: number; /** A fresh record and a fresh alert each time (the test button). */ once?: boolean } = {}): Promise<AdminPushResult> {
  const res: AdminPushResult = { devices: 0, sent: 0, retrying: 0, failed: 0, dropped: 0, held: 0, perAdmin: {} };
  try {
    const subs = await db.adminPushSub.findMany({
      where: { ...(opts.only ? { id: opts.only } : {}), ...(opts.adminIds ? { adminId: { in: opts.adminIds } } : {}), muted: false, admin: { active: true, ...(opts.roles ? { role: { in: opts.roles } } : {}) } },
      select: SELECT,
      take: 50,
      orderBy: { lastSeenAt: "desc" },
    });
    const now = new Date();
    const mine = new Map<string, typeof subs>();
    for (const s of subs) mine.set(s.adminId, [...(mine.get(s.adminId) ?? []), s]);
    const sends = [...mine].flatMap(([adminId, list]) => {
      const prefs = parseAdminPrefs(list[0].admin.notifyPrefs);
      if (opts.ordinary && adminQuiet(prefs, now)) return (res.held += list.length), [];
      res.devices += list.length;
      res.perAdmin[adminId] = { sent: 0, retrying: 0, failed: 0, devices: list.length };
      const msg = typeof m === "function" ? m(prefs) : m;
      return [pushAdminsNow(msg, list, { ttl: opts.ttl ?? 6 * 3600, urgency: opts.urgency ?? "high", tag: opts.once ? `${msg.tag}:${Date.now()}` : msg.tag })];
    });
    for (const r of (await Promise.all(sends)).flat()) {
      const per = res.perAdmin[r.adminId];
      if (r.status === "accepted") res.sent++, per.sent++;
      else if (r.status === "retrying") res.retrying++, per.retrying++;
      else {
        per.failed++;
        if (r.status === "gone") res.dropped++;
        else res.failed++;
      }
    }
  } catch (e) {
    console.error("[watchdog] admin push", e);
  }
  return res;
}

/** Devices for the System Health page (no endpoints, ever). */
export async function adminDevices(adminId: string) {
  const rows = await db.adminPushSub.findMany({ where: { adminId }, orderBy: { lastSeenAt: "desc" }, select: { id: true, platform: true, device: true, client: true, failures: true, createdAt: true, lastSeenAt: true, lastPushAt: true } });
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), lastSeenAt: r.lastSeenAt.toISOString(), lastPushAt: r.lastPushAt?.toISOString() ?? null }));
}
