import { json, route } from "@/lib/http";
import { buyerOrder } from "@/lib/store/orders";
import { REF_RE, TOKEN_RE } from "@/lib/store/rules";

/** R1594 the confirmation page's poll. The order link's key is the only way in; nothing unlocks before the backend says paid. */
export const GET = route(
  async (req) => {
    const ref = req.nextUrl.searchParams.get("o") ?? "";
    const key = req.nextUrl.searchParams.get("k") ?? "";
    const o = REF_RE.test(ref) && TOKEN_RE.test(key) ? await buyerOrder(ref, key) : null;
    if (!o) return json({ error: "We couldn't find that order. Use the link from your email, or contact support.", code: "NOT_FOUND" }, { status: 404, headers: { "cache-control": "no-store" } });
    return json(o, { headers: { "cache-control": "no-store" } });
  },
  { auth: false, limit: [60, 60_000] },
);
