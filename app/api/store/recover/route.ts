import { z } from "zod";
import { clientIp, json, route } from "@/lib/http";
import { recoverPurchases } from "@/lib/store/orders";

const Body = z.object({ email: z.string().trim().toLowerCase().max(200).pipe(z.email("Enter a valid email address.")) });

/** R1594 lost the email: fresh links go to the inbox that bought. The answer never says whether it bought anything. */
export const POST = route(
  async (req) => {
    const b = Body.parse(await req.json());
    await recoverPurchases(b.email, clientIp(req));
    return json({ ok: true, message: "If that email bought something here, a fresh download link is on its way. It can take a few minutes; check spam too." }, { headers: { "cache-control": "no-store" } });
  },
  { auth: false, limit: [5, 10 * 60_000], maxBody: 2_000 },
);
