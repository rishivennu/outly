import { z } from "zod";
import { json } from "@/lib/http";
import { adminEvent, adminRoute } from "@/lib/admin/route";
import { setSuspended } from "@/lib/billing/access";

export const dynamic = "force-dynamic";

const Body = z.object({ suspend: z.boolean(), reason: z.string().trim().max(300).default("") });

/** R1388b: put one account on hold (Free floor, no new purchases) or restore it. Nothing is cancelled; the audit log keeps who and why. */
export const POST = adminRoute<{ params: { id: string } }>("users", async (req, { admin, params }) => {
  const b = Body.parse(await req.json());
  const id = params.id.slice(0, 40);
  const r = await setSuspended(id, b.suspend, { login: admin.login, role: admin.role }, b.reason);
  if (r.changed) await adminEvent("account", `${admin.name} ${b.suspend ? "put on hold" : "restored"} ${r.email}`, b.reason || undefined, `/admin/users?q=${encodeURIComponent(r.email)}`);
  return json({ ok: true, changed: r.changed, suspended: !!r.suspendedAt, suspendedAt: r.suspendedAt });
}, [30, 60_000]);
