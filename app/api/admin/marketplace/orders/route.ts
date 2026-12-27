import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { adminMarketplaceOrders } from "@/lib/marketplace/orders";

export const dynamic = "force-dynamic";

export const GET = adminRoute("store", async (req) => {
  const q = req.nextUrl.searchParams;
  return json(await adminMarketplaceOrders({ sellerId: q.get("seller")?.slice(0, 40) || undefined, status: q.get("status")?.slice(0, 30) || undefined, q: q.get("q")?.slice(0, 100) || undefined, cursor: q.get("cursor")?.slice(0, 60) || undefined, take: 50 }), { headers: { "cache-control": "private, no-store" } });
});
