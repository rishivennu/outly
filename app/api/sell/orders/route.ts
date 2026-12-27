import { json, route } from "@/lib/http";
import { sellerOrders } from "@/lib/marketplace/orders";
import { requireSeller } from "@/lib/marketplace/views";

export const dynamic = "force-dynamic";

/** R1597 the seller's orders with each one's payout state as Razorpay reports it. */
export const GET = route(async (req, { user }) => {
  const s = await requireSeller(user);
  const q = req.nextUrl.searchParams;
  const page = await sellerOrders(s.id, { status: q.get("status")?.slice(0, 30) || undefined, cursor: q.get("cursor")?.slice(0, 60) || undefined, take: 50 });
  return json(page, { headers: { "cache-control": "private, no-store" } });
});
