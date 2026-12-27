import { clientIp, json, route } from "@/lib/http";
import { CheckoutInput, startCheckout } from "@/lib/store/orders";

/**
 * R1594 Buy Now. No account: the order (Pending Payment) and the buyer's acceptance of the terms are written first,
 * then the buyer goes to Dodo's hosted checkout. The price is the database's; the page's figure only detects a change.
 */
export const POST = route(
  async (req) => {
    const input = CheckoutInput.parse(await req.json());
    const r = await startCheckout(input, { ip: clientIp(req), userAgent: req.headers.get("user-agent") ?? "" });
    return json(r, { headers: { "cache-control": "no-store" } });
  },
  { auth: false, limit: [10, 60_000], maxBody: 16_000 },
);
