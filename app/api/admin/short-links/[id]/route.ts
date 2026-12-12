import { z } from "zod";
import { db } from "@/lib/db";
import { HttpError, json } from "@/lib/http";
import { adminEvent, adminRoute } from "@/lib/admin/route";

export const dynamic = "force-dynamic";

const Body = z.object({ off: z.boolean(), note: z.string().trim().max(300).default("") });

/** R1458: turn one short link off (a tap goes to the home page; for abuse such as phishing) or back on. Audit-logged. */
export const POST = adminRoute<{ params: { id: string } }>("users", async (req, { admin, params }) => {
  const b = Body.parse(await req.json());
  const id = params.id.slice(0, 40);
  const l = await db.shortLink.findUnique({ where: { id }, select: { code: true, url: true, blockedAt: true, blockedNote: true, user: { select: { email: true } } } });
  if (!l) throw new HttpError(404, "That short link is gone.", "NOT_FOUND");
  if (!!l.blockedAt === b.off) return json({ ok: true, changed: false });
  await db.shortLink.update({ where: { id }, data: b.off ? { blockedAt: new Date(), blockedBy: admin.login.slice(0, 120), blockedNote: b.note || null } : { blockedAt: null, blockedBy: null, blockedNote: null } });
  await db.auditLog
    .create({ data: { actor: admin.login.slice(0, 120), actorRole: admin.role, action: b.off ? "shortlink.off" : "shortlink.on", targetType: "shortlink", targetId: id, email: l.user.email.toLowerCase(), before: JSON.stringify({ blocked: !!l.blockedAt, url: l.url }), after: JSON.stringify({ blocked: b.off, note: b.note }), note: b.note.slice(0, 500) } })
    .catch((e) => console.error("[audit]", e));
  await adminEvent("account", `${admin.name} turned ${b.off ? "off" : "on"} short link /l/${l.code} of ${l.user.email}`, b.note || undefined, "/admin/link-pages");
  return json({ ok: true, changed: true });
}, [30, 60_000]);
