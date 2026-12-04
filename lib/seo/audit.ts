import "server-only";
import { db } from "../db";
import type { AdminSession } from "../admin/auth";

/** R1370: SEO admin changes go to the append-only AuditLog with targetType "seo". */
export async function seoAudit(admin: AdminSession, action: string, o: { targetId?: string; before?: unknown; after?: unknown; note?: string } = {}) {
  const snap = (v: unknown) => (v === undefined ? null : JSON.stringify(v).slice(0, 20_000));
  await db.auditLog
    .create({ data: { actor: admin.login.slice(0, 120), actorRole: admin.role, action, targetType: "seo", targetId: o.targetId ?? null, before: snap(o.before), after: snap(o.after), note: (o.note ?? "").slice(0, 500) } })
    .catch((e) => console.error("[audit]", e));
}
