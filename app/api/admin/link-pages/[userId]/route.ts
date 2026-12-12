import { z } from "zod";
import { db } from "@/lib/db";
import { HttpError, json } from "@/lib/http";
import { adminEvent, adminRoute } from "@/lib/admin/route";

export const dynamic = "force-dynamic";

const Body = z.object({ off: z.boolean(), note: z.string().trim().max(300).default("") });

/**
 * R1457: turn one creator's link-in-bio page off (it answers 404, for abuse such as phishing buttons) or back on.
 * The creator's buttons are kept; the editor tells them it was turned off and shows the note. Audit-logged.
 */
export const POST = adminRoute<{ params: { userId: string } }>("users", async (req, { admin, params }) => {
  const b = Body.parse(await req.json());
  const userId = params.userId.slice(0, 40);
  const page = await db.bioPage.findUnique({ where: { userId }, select: { blockedAt: true, blockedNote: true, publishedAt: true, user: { select: { email: true, handle: true } } } });
  if (!page) throw new HttpError(404, "That page is gone.", "NOT_FOUND");
  if (!!page.blockedAt === b.off) return json({ ok: true, changed: false });
  const after = b.off ? { blockedAt: new Date(), blockedBy: admin.login.slice(0, 120), blockedNote: b.note || null } : { blockedAt: null, blockedBy: null, blockedNote: null };
  await db.bioPage.update({ where: { userId }, data: after });
  await db.auditLog
    .create({ data: { actor: admin.login.slice(0, 120), actorRole: admin.role, action: b.off ? "bio.off" : "bio.on", targetType: "bio", targetId: userId, email: page.user.email.toLowerCase(), before: JSON.stringify({ blocked: !!page.blockedAt, note: page.blockedNote }), after: JSON.stringify({ blocked: b.off, note: b.note }), note: b.note.slice(0, 500) } })
    .catch((e) => console.error("[audit]", e));
  await adminEvent("account", `${admin.name} turned ${b.off ? "off" : "on"} the link page of ${page.user.email}`, b.note || undefined, "/admin/link-pages");
  return json({ ok: true, changed: true });
}, [30, 60_000]);
