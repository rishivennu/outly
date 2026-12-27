import { HttpError, json, route } from "@/lib/http";
import { createSellerProduct } from "@/lib/marketplace/moderation";
import { requireSeller, sellerProduct, sellerProducts, studioSeller } from "@/lib/marketplace/views";

export const dynamic = "force-dynamic";

/** R1597 the seller's own products, every state. */
export const GET = route(async (_req, { user }) => {
  const s = await requireSeller(user);
  return json({ products: await sellerProducts(s) }, { headers: { "cache-control": "private, no-store" } });
});

/** A new draft. It goes on sale only after it is sent for review and approved. */
export const POST = route(async (req, { user }) => {
  const st = await studioSeller(user);
  if (!st.gate.onboarding && !st.gate.storefront) throw new HttpError(503, "Selling on Outlly isn't open yet.", "MARKETPLACE_OFF");
  const s = await requireSeller(user);
  const id = await createSellerProduct(s, await req.json());
  return json({ product: await sellerProduct(s, id) });
}, { limit: [20, 60_000] });
