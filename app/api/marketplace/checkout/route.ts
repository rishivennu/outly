import { clientIp, json, route } from "@/lib/http";
import { MpCheckoutInput, startMarketplaceCheckout } from "@/lib/marketplace/orders";

/**
 * R1597 Buy Now on a seller product: the pending order and the buyer's terms acceptance are written, then a Razorpay
 * order is made and its Checkout.js options returned. The price is the database's; the page's figure only detects a change.
 */
export const POST = route(
  async (req) => {
    const input = MpCheckoutInput.parse(await req.json());
    const r = await startMarketplaceCheckout(input, { ip: clientIp(req), userAgent: req.headers.get("user-agent") ?? "" });
    return json(r, { headers: { "cache-control": "no-store" } });
  },
  { auth: false, limit: [10, 60_000], maxBody: 16_000 },
);
