import { json, route } from "@/lib/http";
import { refreshSellerKyc, sellerKycEvents } from "@/lib/marketplace/sellers";
import { requireSeller } from "@/lib/marketplace/views";

export const dynamic = "force-dynamic";

/** R1597 payout setup as Razorpay states it, and its history. */
export const GET = route(async (_req, { user }) => {
  const s = await requireSeller(user);
  return json({ seller: s, events: await sellerKycEvents(s.id) }, { headers: { "cache-control": "private, no-store" } });
});

/** Ask Razorpay again (Razorpay sends no notice when a linked account is activated). */
export const POST = route(async (_req, { user }) => {
  const s = await requireSeller(user);
  const seller = await refreshSellerKyc(s.id, "api");
  return json({ seller, events: await sellerKycEvents(s.id) });
}, { limit: [6, 60_000] });
