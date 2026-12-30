import { z } from "zod";
import { db } from "@/lib/db";
import { HttpError, json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { adminAlertState, adminPrefsOf } from "@/lib/admin/notify";
import { patchAdminPrefs } from "@/lib/admin/notify-core";
import { webPushToAdmins } from "@/lib/health/admin-push";
import { vapidKeys } from "@/lib/push/vapid";

export const dynamic = "force-dynamic";

/**
 * R1623: an admin's own alert devices, choices and delivery record. Saving and removing a device stay in
 * /api/admin/health/devices, which every role may now use for itself.
 * `?key=1` answers only the public key: it is all the console needs on each page to keep a device registered.
 */
export const GET = adminRoute("overview", async (req, { admin }) => {
  const { publicKey } = await vapidKeys();
  if (req.nextUrl.searchParams.get("key")) return json({ publicKey });
  return json({ publicKey, ...(await adminAlertState(admin)) });
}, [60, 60_000]);

const Patch = z.union([
  z.object({ action: z.literal("test"), id: z.string().min(10).max(40).optional() }),
  z.object({ action: z.literal("mute"), id: z.string().min(10).max(40), muted: z.boolean() }),
  z.object({ action: z.literal("prefs"), prefs: z.record(z.string(), z.unknown()) }),
]);

export const PATCH = adminRoute("overview", async (req, { admin }) => {
  const b = Patch.parse(await req.json());
  if (b.action === "mute") {
    const r = await db.adminPushSub.updateMany({ where: { id: b.id, adminId: admin.id }, data: { muted: b.muted } });
    if (!r.count) throw new HttpError(404, "That device is no longer on your list.", "NOT_FOUND");
    return json(await adminAlertState(admin));
  }
  if (b.action === "prefs") {
    const next = patchAdminPrefs(await adminPrefsOf(admin.id), b.prefs);
    await db.adminUser.update({ where: { id: admin.id }, data: { notifyPrefs: JSON.stringify(next) } });
    return json(await adminAlertState(admin));
  }
  const r = await webPushToAdmins(
    { title: "Test alert", body: `Alerts are working on this device, ${admin.name}.`, href: "/admin/alerts", tag: `test:${admin.id}`, kind: "test" },
    { adminIds: [admin.id], only: b.id, urgency: "high", ttl: 600, once: true },
  );
  return json({ test: { devices: r.devices, accepted: r.sent, retrying: r.retrying, failed: r.failed + r.dropped }, ...(await adminAlertState(admin)) });
}, [30, 60_000]);
