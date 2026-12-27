import { HttpError, json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { decideListing, reviewProduct } from "@/lib/marketplace/moderation";

export const dynamic = "force-dynamic";

export const GET = adminRoute<{ params: { id: string } }>("store", async (_req, { params }) => {
  const r = await reviewProduct(params.id);
  if (!r) throw new HttpError(404, "That listing doesn't exist.", "NOT_FOUND");
  return json(r, { headers: { "cache-control": "private, no-store" } });
});

/** R1597 approve, reject, take down or restore a seller product (super and marketing). Buyers keep their access. */
export const POST = adminRoute<{ params: { id: string } }>("store", async (req, { params, admin }) => {
  const to = await decideListing(admin, params.id, await req.json());
  return json({ moderation: to, message: to === "approved" ? "Approved. It is listed while the marketplace is on." : to === "rejected" ? "Rejected. The seller sees your reason." : "Taken down. Buyers keep their downloads." });
}, [60, 60_000]);
