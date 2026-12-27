import { json, route } from "@/lib/http";
import { MpVerifyInput, verifyMarketplacePayment } from "@/lib/marketplace/orders";

/**
 * R1597 the Checkout.js handler posts here. The signature only proves the browser saw this payment; the order is
 * paid only if the payment read back from Razorpay matches it. The webhook and the sweep reach the same result.
 */
export const POST = route(
  async (req) => {
    const r = await verifyMarketplacePayment(MpVerifyInput.parse(await req.json()));
    return json({ state: r.state }, { headers: { "cache-control": "no-store" } });
  },
  { auth: false, limit: [20, 60_000], maxBody: 4_000 },
);
