import { z } from "zod";
import { HttpError, json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { adminSetPayoutHold, adminSetSellerStatus, refreshSellerKyc, sellerById, sellerKycEvents } from "@/lib/marketplace/sellers";
import { mpAudit, needPerm } from "@/lib/marketplace/moderation";

export const dynamic = "force-dynamic";

export const GET = adminRoute<{ params: { id: string } }>("store", async (_req, { params }) => {
  const seller = await sellerById(params.id.slice(0, 40));
  if (!seller) throw new HttpError(404, "That seller doesn't exist.", "NOT_FOUND");
  return json({ seller, events: await sellerKycEvents(seller.id) }, { headers: { "cache-control": "private, no-store" } });
});

const Body = z.object({ action: z.enum(["activate", "suspend", "reject", "close", "hold", "release", "refresh"]), reason: z.string().trim().max(500).default("") });

/**
 * R1597 seller status and payout hold are super-admin decisions; a KYC re-check is for super and finance. Suspending
 * stops sales at once and lane MA holds the seller's unsettled transfers.
 */
export const POST = adminRoute<{ params: { id: string } }>("store", async (req, { params, admin }) => {
  const b = Body.parse(await req.json());
  const id = params.id.slice(0, 40);
  if (b.action === "refresh") {
    needPerm(admin.role, "money");
    const seller = await refreshSellerKyc(id, "admin");
    await mpAudit(admin, "marketplace.seller.kyc_refresh", "marketplace_seller", id, { routeStatus: seller.routeStatus });
    return json({ seller, message: `Razorpay says: ${seller.routeLabel}.` });
  }
  needPerm(admin.role, "sellers");
  if (b.action !== "activate" && b.action !== "release" && b.reason.length < 3) throw new HttpError(400, "Write the reason. It is kept with the seller's record.", "NOTE_REQUIRED");
  if (b.action === "hold" || b.action === "release") {
    const seller = await adminSetPayoutHold(admin, id, b.action === "hold", b.reason);
    return json({ seller, message: b.action === "hold" ? "Payouts held." : "Payout hold released." });
  }
  const to = ({ activate: "active", suspend: "suspended", reject: "rejected", close: "closed" } as const)[b.action];
  const seller = await adminSetSellerStatus(admin, id, to, b.reason);
  return json({ seller, message: `Seller is now ${to}.` });
}, [30, 60_000]);
