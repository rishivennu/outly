import { z } from "zod";
import { db } from "@/lib/db";
import { json, route, HttpError } from "@/lib/http";
import { getConfig } from "@/lib/settings";
import { razorpay } from "@/lib/billing/providers";
import { failPayment, reconcileRazorpay } from "@/lib/billing/service";

const Body = z.object({ paymentId: z.string(), razorpay_order_id: z.string(), razorpay_payment_id: z.string().optional(), razorpay_signature: z.string().optional(), failed: z.string().optional() });

/**
 * Checkout.js reports back here. R1386: what the browser says never grants anything. A correctly signed callback
 * only marks the payment as being verified (no second checkout while it is) and asks Razorpay ourselves; the plan
 * or pack switches on from the signed webhook or from that server-side check, never from this request body.
 */
export const POST = route(async (req, { user }) => {
  const b = Body.parse(await req.json());
  const p = await db.payment.findUnique({ where: { id: b.paymentId } });
  if (!p || p.userId !== user.id || p.providerRef !== b.razorpay_order_id) throw new HttpError(404, "Payment not found", "NOT_FOUND");
  if (b.failed) {
    // A signed success already came back for this order: a later failure is an earlier attempt, not the outcome.
    if (!p.verifyingAt) await failPayment(p.id, b.failed);
    return json({ ok: false, error: b.failed });
  }
  const cfg = await getConfig("payments");
  if (!b.razorpay_payment_id || !b.razorpay_signature || !razorpay.verifyPayment(cfg, b.razorpay_order_id, b.razorpay_payment_id, b.razorpay_signature))
    throw new HttpError(400, "We couldn't verify that payment. If money left your account, contact support and we'll sort it out.", "BAD_SIGNATURE");
  // Razorpay keeps the popup open after a declined try, so a signed success can follow a "failed" report: that payment is
  // pending again, or the poll, the daily sweep and the second-checkout guard (all pending only) would never look at it.
  await db.payment.updateMany({ where: { id: p.id, status: { in: ["pending", "failed"] } }, data: { status: "pending", failureReason: null, verifyingAt: p.verifyingAt ?? new Date() } });
  await reconcileRazorpay(p.id).catch((e) => console.error("[razorpay verify] reconcile", (e as Error).message));
  const now = await db.payment.findUniqueOrThrow({ where: { id: p.id }, include: { invoice: { select: { number: true } } } });
  return json({ ok: true, paymentId: p.id, state: now.status === "succeeded" ? "paid" : "pending", invoice: now.invoice?.number ?? null });
});
