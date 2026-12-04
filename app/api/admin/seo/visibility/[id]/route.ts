import { json, HttpError } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { db } from "@/lib/db";
import { toView } from "@/lib/seo/visibility";
import { seoAudit } from "@/lib/seo/audit";

export const dynamic = "force-dynamic";

// The log is evidence over time: only a super admin removes an entry, and the audit keeps a copy.
export const DELETE = adminRoute<{ params: { id: string } }>("seo", async (_req, { params, admin }) => {
  if (admin.role !== "super") throw new HttpError(403, "Only a super admin can remove an entry.", "FORBIDDEN");
  const row = await db.aiVisibilityRun.findUnique({ where: { id: params.id } });
  if (!row) throw new HttpError(404, "That entry is gone.", "NOT_FOUND");
  await db.aiVisibilityRun.delete({ where: { id: row.id } });
  await seoAudit(admin, "seo.visibility.delete", { targetId: row.id, before: toView(row) });
  return json({ ok: true });
});
