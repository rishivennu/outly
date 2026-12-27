import { z } from "zod";
import { json, route } from "@/lib/http";
import { archiveSellerProduct, createAppeal, submitForReview } from "@/lib/marketplace/moderation";
import { requireSeller, sellerProduct } from "@/lib/marketplace/views";

export const dynamic = "force-dynamic";

const Body = z.object({ action: z.enum(["submit", "archive", "appeal"]), details: z.string().max(4000).default("") });

/** R1597 send for review (needs payout setup finished), archive, or appeal a rejection or takedown. */
export const POST = route<{ params: { id: string } }>(async (req, { user, params }) => {
  const s = await requireSeller(user);
  const b = Body.parse(await req.json());
  if (b.action === "submit") await submitForReview(s, params.id);
  else if (b.action === "archive") await archiveSellerProduct(s, params.id);
  else await createAppeal(s, params.id, b.details);
  const message = b.action === "submit" ? "Sent for review." : b.action === "archive" ? "Archived. Buyers keep their downloads." : "Appeal sent. We reply by email.";
  return json({ product: await sellerProduct(s, params.id), message });
}, { limit: [20, 60_000] });
