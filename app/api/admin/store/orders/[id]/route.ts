import { z } from "zod";
import { HttpError, json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { canManageStoreMoney } from "@/lib/admin/perms";
import { adminCheck, adminNewLink, adminRefund, adminResend, orderDetail } from "@/lib/store/orders";

export const dynamic = "force-dynamic";

export const GET = adminRoute<{ params: { id: string } }>("store", async (_req, { params }) => json({ order: await orderDetail(params.id.slice(0, 40)) }, { headers: { "cache-control": "private, no-store" } }));

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("resend") }),
  z.object({ action: z.literal("new_link"), email: z.string().trim().max(200).optional() }),
  z.object({ action: z.literal("check") }),
  z.object({ action: z.literal("refund"), reason: z.string().trim().min(3, "Say why, for the record.").max(300) }),
]);

/** R1594 order actions. A refund moves money, so only super and finance admins can ask for one. */
export const POST = adminRoute<{ params: { id: string } }>("store", async (req, { params, admin }) => {
  const id = params.id.slice(0, 40);
  const b = Body.parse(await req.json());
  let message: string;
  if (b.action === "resend") message = await adminResend(id, admin);
  else if (b.action === "new_link") message = await adminNewLink(id, admin, b.email);
  else if (b.action === "check") message = await adminCheck(id, admin);
  else {
    if (!canManageStoreMoney(admin.role)) throw new HttpError(403, "Only super and finance admins can refund.", "FORBIDDEN");
    message = await adminRefund(id, b.reason, admin);
  }
  return json({ message, order: await orderDetail(id) });
}, [30, 60_000]);
