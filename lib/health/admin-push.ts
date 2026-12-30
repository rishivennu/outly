import "server-only";
import { db } from "../db";
import type { WebPushMessage } from "../push/webpush";
import { pushAdminsNow } from "../admin/notify";
import type { AdminRole } from "../admin/perms";

/*
 * R1195: Web Push to admins' devices (AdminPushSub). Same payload, encryption, VAPID header and push-service
 * handling as member pushes (lib/push/webpush.ts); only the device table differs, so member cleanup never drops an
 * admin's alert device and an admin who is also a creator gets both. An alert the push service turned away is
 * reported as failed to the alert engine, which falls back to email for criticals. R1623: every try is a PushDelivery
 * row (Admin > Alerts reads them), and a temporary refusal stays queued for the minute sweep instead of being lost.
 */

export type AdminPushResult = { devices: number; sent: number; failed: number; dropped: number; perAdmin: Record<string, { sent: number; failed: number; devices: number }> };

const SELECT = { id: true, adminId: true, device: true, client: true } as const;

export async function webPushToAdmins(m: WebPushMessage, opts: { adminIds?: string[]; roles?: AdminRole[]; only?: string; ttl?: number; urgency?: "normal" | "high"; /** Kept for callers from before R1623: a temporary refusal is now retried by the queue. */ retries?: number; /** A fresh record and a fresh alert each time (the test button). */ once?: boolean } = {}): Promise<AdminPushResult> {
  const res: AdminPushResult = { devices: 0, sent: 0, failed: 0, dropped: 0, perAdmin: {} };
  try {
    const subs = await db.adminPushSub.findMany({
      where: { ...(opts.only ? { id: opts.only } : {}), ...(opts.adminIds ? { adminId: { in: opts.adminIds } } : {}), muted: false, admin: { active: true, ...(opts.roles ? { role: { in: opts.roles } } : {}) } },
      select: SELECT,
      take: 50,
      orderBy: { lastSeenAt: "desc" },
    });
    res.devices = subs.length;
    if (!subs.length) return res;
    for (const s of subs) (res.perAdmin[s.adminId] ??= { sent: 0, failed: 0, devices: 0 }).devices++;
    for (const r of await pushAdminsNow(m, subs, { ttl: opts.ttl ?? 6 * 3600, urgency: opts.urgency ?? "high", tag: opts.once ? `${m.tag}:${Date.now()}` : m.tag })) {
      const per = res.perAdmin[r.adminId];
      if (r.status === "accepted") res.sent++, per.sent++;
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
