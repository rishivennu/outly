import { z } from "zod";
import { HttpError, json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { adminMarketplaceRefund, marketplaceOrderDetail } from "@/lib/marketplace/orders";
import { adminRetryTransfer } from "@/lib/marketplace/transfers";
import { needPerm } from "@/lib/marketplace/moderation";

export const dynamic = "force-dynamic";

export const GET = adminRoute<{ params: { id: string } }>("store", async (_req, { params }) => {
  const order = await marketplaceOrderDetail(params.id.slice(0, 40));
  if (!order) throw new HttpError(404, "That order doesn't exist.", "NOT_FOUND");
  return json({ order }, { headers: { "cache-control": "private, no-store" } });
});

const Body = z.object({ action: z.enum(["refund", "retry_transfer"]), amountMinor: z.number().int().positive().optional(), reason: z.string().trim().max(500).default("") });

/** R1597 refund (seller share reversed through Razorpay) or retry a failed transfer. Super and finance only. */
export const POST = adminRoute<{ params: { id: string } }>("store", async (req, { params, admin }) => {
  needPerm(admin.role, "money");
  const b = Body.parse(await req.json());
  const id = params.id.slice(0, 40);
  if (b.action === "refund") {
    if (b.reason.length < 3) throw new HttpError(400, "Write the reason for the refund.", "NOTE_REQUIRED");
    const message = await adminMarketplaceRefund(admin, id, { amountMinor: b.amountMinor, reason: b.reason });
    return json({ message, order: await marketplaceOrderDetail(id) });
  }
  const t = await adminRetryTransfer(admin, id);
  return json({ message: `Transfer: ${t.label.text}.`, order: await marketplaceOrderDetail(id) });
}, [20, 60_000]);
