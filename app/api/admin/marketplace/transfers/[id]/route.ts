import { z } from "zod";
import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { adminSetTransferHold } from "@/lib/marketplace/transfers";
import { needPerm } from "@/lib/marketplace/moderation";

export const dynamic = "force-dynamic";

const Body = z.object({ hold: z.boolean(), until: z.string().datetime().nullable().optional() });

/** R1597 hold or release one transfer's settlement on Razorpay (PATCH /v1/transfers/:id). Super and finance. */
export const POST = adminRoute<{ params: { id: string } }>("store", async (req, { params, admin }) => {
  needPerm(admin.role, "money");
  const b = Body.parse(await req.json());
  const t = await adminSetTransferHold(admin, params.id.slice(0, 40), b.hold, b.until ? new Date(b.until) : null);
  return json({ transfer: t, message: t.label.text });
}, [30, 60_000]);
