import { json, route } from "@/lib/http";
import { sellerEarnings, sellerTransfers } from "@/lib/marketplace/transfers";
import { requireSeller } from "@/lib/marketplace/views";

export const dynamic = "force-dynamic";

/** R1597 "earned" (our split) and the transfer buckets (Razorpay states), never added together as paid. */
export const GET = route(async (req, { user }) => {
  const s = await requireSeller(user);
  const cursor = req.nextUrl.searchParams.get("cursor")?.slice(0, 60) || undefined;
  const [earnings, transfers] = await Promise.all([sellerEarnings(s.id), sellerTransfers(s.id, { cursor, take: 50 })]);
  return json({ earnings, transfers }, { headers: { "cache-control": "private, no-store" } });
});
