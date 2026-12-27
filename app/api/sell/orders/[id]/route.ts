import { HttpError, json, route } from "@/lib/http";
import { marketplaceOrderDetail } from "@/lib/marketplace/orders";
import { requireSeller } from "@/lib/marketplace/views";

export const dynamic = "force-dynamic";

/** R1597 one order, only if it is this seller's. */
export const GET = route<{ params: { id: string } }>(async (_req, { user, params }) => {
  const s = await requireSeller(user);
  const order = await marketplaceOrderDetail(params.id.slice(0, 40), s.id);
  if (!order) throw new HttpError(404, "That order doesn't exist.", "NOT_FOUND");
  return json({ order }, { headers: { "cache-control": "private, no-store" } });
});
