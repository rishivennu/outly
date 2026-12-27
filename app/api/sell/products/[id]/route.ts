import { json, route } from "@/lib/http";
import { updateSellerProduct } from "@/lib/marketplace/moderation";
import { requireSeller, sellerProduct } from "@/lib/marketplace/views";

export const dynamic = "force-dynamic";

export const GET = route<{ params: { id: string } }>(async (_req, { user, params }) => {
  const s = await requireSeller(user);
  return json({ product: await sellerProduct(s, params.id) }, { headers: { "cache-control": "private, no-store" } });
});

/** R1597 save the editor (a full replace). An approved product goes back to review. */
export const PUT = route<{ params: { id: string } }>(async (req, { user, params }) => {
  const s = await requireSeller(user);
  await updateSellerProduct(s, params.id, await req.json());
  return json({ product: await sellerProduct(s, params.id) });
}, { limit: [60, 60_000] });
