import { z } from "zod";
import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { runSupport, SUPPORT_ACTIONS } from "@/lib/admin/customers";

export const dynamic = "force-dynamic";

const Body = z.object({ action: z.enum(SUPPORT_ACTIONS), reason: z.string().max(300).default(""), confirm: z.string().max(200).optional() });

/**
 * R1539: the support fixes on the customer page. Reset two-step sign-in, sign out of every device, send the
 * confirm-email link, and (super admins only, typed email) delete the account. Each writes the audit log.
 */
export const POST = adminRoute<{ params: { id: string } }>("users", async (req, { admin, params }) => {
  const b = Body.parse(await req.json());
  const r = await runSupport(params.id.slice(0, 40), b.action, admin, { reason: b.reason, confirm: b.confirm });
  return json({ ok: true, ...r });
}, [10, 60_000]);
