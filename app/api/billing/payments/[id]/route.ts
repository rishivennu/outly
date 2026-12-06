import { db } from "@/lib/db";
import { HttpError, json, route } from "@/lib/http";
import { limitShared } from "@/lib/rate-limit";
import { paymentReceipt } from "@/lib/billing/receipt";
import { reconcileRazorpay } from "@/lib/billing/service";

export const dynamic = "force-dynamic";

const RECONCILE_AFTER_MS = 20_000;

/**
 * A pending receipt checks back here until the payment settles (1053). Owner only, like billing. 1386: a
 * Razorpay payment still verifying after 20 s is asked about server to server, at most once per 20 s per
 * payment across instances, so a lost webhook doesn't leave the buyer waiting.
 */
export const GET = route<{ params: { id: string } }>(
  async (_req, { user, params }) => {
    if (user.actor) throw new HttpError(404, "Not found", "not_found");
    const id = params.id.slice(0, 64);
    const p = await db.payment.findFirst({ where: { id, userId: user.id }, select: { provider: true, status: true, verifyingAt: true } });
    if (p?.provider === "razorpay" && p.status === "pending" && p.verifyingAt && Date.now() - p.verifyingAt.getTime() >= RECONCILE_AFTER_MS) {
      const gate = await limitShared(`rzp-reconcile:${id}`, 1, RECONCILE_AFTER_MS);
      if (gate.ok) await reconcileRazorpay(id).catch((e) => console.error("[billing] reconcile on status check failed", e));
    }
    const r = await paymentReceipt(user.id, id);
    if (!r) throw new HttpError(404, "Not found", "not_found");
    return json({ receipt: r }, { headers: { "cache-control": "private, no-store" } });
  },
  { limit: [60, 60_000] },
);
