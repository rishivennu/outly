import { z } from "zod";
import { json, route } from "@/lib/http";
import { buyerResend } from "@/lib/store/orders";
import { REF_RE, TOKEN_RE } from "@/lib/store/rules";

const Body = z.object({ o: z.string().regex(REF_RE, "That order reference isn't right."), k: z.string().regex(TOKEN_RE, "That order link isn't right.") });

/** R1594 "Resend email" on the confirmation page: to the purchase's own address, never one typed here. */
export const POST = route(
  async (req) => {
    const b = Body.parse(await req.json());
    return json(await buyerResend(b.o, b.k), { headers: { "cache-control": "no-store" } });
  },
  { auth: false, limit: [6, 60_000], maxBody: 2_000 },
);
