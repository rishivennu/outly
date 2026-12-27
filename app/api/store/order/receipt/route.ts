import { HttpError, route } from "@/lib/http";
import { buyerReceipt } from "@/lib/store/orders";
import { REF_RE, TOKEN_RE } from "@/lib/store/rules";

/** R1594 Dodo's tax invoice for the order, for the holder of the order link. */
export const GET = route(
  async (req) => {
    const ref = req.nextUrl.searchParams.get("o") ?? "";
    const key = req.nextUrl.searchParams.get("k") ?? "";
    if (!REF_RE.test(ref) || !TOKEN_RE.test(key)) throw new HttpError(404, "We couldn't find that order.", "NOT_FOUND");
    const r = await buyerReceipt(ref, key);
    return new Response(new Uint8Array(r.pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="outlly-receipt-${r.ref}.pdf"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  },
  { auth: false, limit: [10, 60_000] },
);
