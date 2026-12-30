import { z } from "zod";
import { db } from "@/lib/db";
import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { can } from "@/lib/admin/perms";
import { areaOf } from "@/lib/admin/notify-core";

/**
 * Polled by the bell. Each role only sees events for areas it can open (R1520: a kind nobody mapped is super only;
 * R1623: the map is lib/admin/notify-core.ts). R1623: `seenAt` is how far this admin has read, kept on their account, so
 * reading the bell on the phone clears it on the laptop. A repeat of a grouped problem comes back with its new count.
 */
export const GET = adminRoute("overview", async (req, { admin }) => {
  const since = req.nextUrl.searchParams.get("since");
  const from = since ? new Date(since) : null;
  const [recent, moved, me] = await Promise.all([
    db.adminEvent.findMany({ where: from && !Number.isNaN(from.getTime()) ? { OR: [{ createdAt: { gt: from } }, { lastAt: { gt: from } }] } : {}, orderBy: { createdAt: "desc" }, take: 60 }),
    // R1626: a problem that opened days ago can have news today (still critical, recovered): its row is not a recent one.
    db.adminEvent.findMany({ where: { lastAt: from && !Number.isNaN(from.getTime()) ? { gt: from } : { not: null } }, orderBy: { lastAt: "desc" }, take: 30 }),
    db.adminUser.findUnique({ where: { id: admin.id }, select: { eventsSeenAt: true } }),
  ]);
  const events = [...recent, ...moved.filter((e) => !recent.some((r) => r.id === e.id))]
    .filter((e) => can(admin.role, areaOf(e.kind)))
    .map(({ groupKey: _g, lastAt, ...e }) => ({ ...e, at: (lastAt ?? e.createdAt).toISOString() }))
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, 30);
  return json({ events, now: new Date().toISOString(), seenAt: me?.eventsSeenAt?.toISOString() ?? null });
}, [30, 60_000]);

/** Read up to here, on every device. Only ever moves forward. */
export const POST = adminRoute("overview", async (req, { admin }) => {
  const { seenAt } = z.object({ seenAt: z.string().datetime() }).parse(await req.json());
  const at = new Date(Math.min(Date.parse(seenAt), Date.now()));
  await db.adminUser.updateMany({ where: { id: admin.id, OR: [{ eventsSeenAt: null }, { eventsSeenAt: { lt: at } }] }, data: { eventsSeenAt: at } });
  return json({ ok: true });
}, [60, 60_000]);

export const dynamic = "force-dynamic";
