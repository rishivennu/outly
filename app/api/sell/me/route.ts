import { HttpError, json, route } from "@/lib/http";
import { setSellerSupportEmail, studioSeller } from "@/lib/marketplace/views";

export const dynamic = "force-dynamic";

/** R1597 the signed-in owner's seller profile (null before applying) and what the marketplace allows right now. */
export const GET = route(async (_req, { user }) => {
  const s = await studioSeller(user);
  return json({ seller: s.seller, gate: { storefront: s.gate.storefront, onboarding: s.gate.onboarding, checkout: s.gate.checkout, transfers: s.gate.transfers } }, { headers: { "cache-control": "private, no-store" } });
});

/** The public grievance contact shown on the seller's pages; nothing else here is editable. Owner only. */
export const PATCH = route(async (req, { user }) => {
  const s = await studioSeller(user);
  if (!s.seller) throw new HttpError(404, "You haven't applied to sell yet.", "NOT_FOUND");
  const body = (await req.json()) as { supportEmail?: unknown };
  return json({ supportEmail: await setSellerSupportEmail(s.seller.id, body.supportEmail) });
}, { limit: [10, 60_000] });
