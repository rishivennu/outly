import { type NextRequest } from "next/server";
import { readTextCapped } from "@/lib/body-cap";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { clientIp, json } from "@/lib/http";
import { getConfig, type PaymentConfig } from "@/lib/settings";
import { razorpay } from "@/lib/billing/providers";
import { completePayment, failPayment, liftDispute, markExternalRefund, reconcileRazorpay, suspendForDispute } from "@/lib/billing/service";
import { onRazorpaySubscription } from "@/lib/billing/autorenew";
import { notePaymentKey } from "@/lib/subscriptions/lifecycle";
import { paymentKeyFromRazorpay } from "@/lib/subscriptions/keys";
import { adminEvent } from "@/lib/admin/route";
import { formatMoney } from "@/lib/billing/money";
import { rateLimit } from "@/lib/rate-limit";
import { bookRazorpayFee } from "@/lib/costs/fees";
import { isFullRefund, plainHttpHook, verdictForRazorpay } from "@/lib/billing/razorpay-verify-core";
import { claimEvent, eventKey, settleEvent, type EventOutcome } from "@/lib/billing/gateway-events";

/**
 * Point Razorpay at {APP_URL}/api/billing/webhooks/razorpay with order.paid, payment.captured, payment.failed,
 * refund.processed and payment.dispute.created / won / lost / closed. 1096 auto-renew also needs
 * subscription.authenticated, activated, charged, cancelled, halted, completed and paused.
 * R1386: this is the only place a Razorpay checkout turns into a plan or pack (reconcileRazorpay asks the same
 * questions of Razorpay's API). Each event is applied once, and only when the payment is captured for exactly
 * the order, amount and currency on our own payment row.
 */
export async function POST(req: NextRequest) {
  // Razorpay retries anything it doesn't get a 2xx for, so refusing a flood here loses no event.
  if (!rateLimit(`rzp-hook:${clientIp(req)}`, 300, 60_000).ok) return json({ error: "slow down" }, { status: 429 });
  if (plainHttpHook({ forwardedProto: req.headers.get("x-forwarded-proto"), cfVisitor: req.headers.get("cf-visitor") }, env.NODE_ENV === "production")) {
    console.warn("[razorpay webhook] refused a request that arrived over plain http");
    return json({ error: "https only" }, { status: 403 });
  }
  const raw = await readTextCapped(req, 256_000);
  if (raw === null || raw.length > 256_000) return json({ error: "too large" }, { status: 413 });
  const cfg = await getConfig("payments");
  if (!razorpay.verifyWebhook(cfg.razorpay.webhookSecret, raw, req.headers.get("x-razorpay-signature"))) return json({ error: "bad signature" }, { status: 400 });
  let ev: any;
  try {
    ev = JSON.parse(raw);
  } catch {
    return json({ error: "bad body" }, { status: 400 });
  }
  const event = typeof ev?.event === "string" ? ev.event.slice(0, 80) : "unknown";
  let row: string | null;
  try {
    row = await claimEvent("razorpay", eventKey(req.headers.get("x-razorpay-event-id"), raw), event, entityOf(ev));
  } catch (e) {
    console.error("[razorpay webhook] event log", event, (e as Error)?.message);
    return json({ error: "retry" }, { status: 500 });
  }
  if (!row) return json({ received: true, duplicate: true });
  try {
    const out = await apply(ev, event, cfg);
    await settleEvent(row, out.status, out);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    console.error("[razorpay webhook]", event, msg.slice(0, 200));
    await settleEvent(row, "failed", { note: msg });
    return json({ error: "retry" }, { status: 500 });
  }
  return json({ received: true });
}

type Outcome = { status: Exclude<EventOutcome, "failed">; paymentId?: string | null; note?: string | null };

function entityOf(ev: any): string | null {
  const p = ev?.payload ?? {};
  const id = p.payment?.entity?.id ?? p.order?.entity?.id ?? p.refund?.entity?.id ?? p.dispute?.entity?.id ?? p.subscription?.entity?.id;
  return typeof id === "string" ? id : null;
}

/** The payment row behind money Razorpay moved: our recorded gateway id, then the checkout order, then a renewal charge. */
async function rowFor(pay: any) {
  const payId = typeof pay?.id === "string" && pay.id ? pay.id : null;
  const orderId = typeof pay?.order_id === "string" && pay.order_id ? pay.order_id : null;
  return (
    (payId ? await db.payment.findFirst({ where: { provider: "razorpay", gatewayPaymentId: payId } }) : null) ??
    (orderId ? await db.payment.findFirst({ where: { provider: "razorpay", providerRef: orderId } }) : null) ??
    (payId ? await db.payment.findFirst({ where: { provider: "razorpay", providerRef: payId } }) : null)
  );
}

async function apply(ev: any, event: string, cfg: PaymentConfig): Promise<Outcome> {
  if (event.startsWith("subscription.")) {
    await onRazorpaySubscription(ev);
    return { status: "processed" };
  }
  if (event === "order.paid" || event === "payment.captured") return paid(ev, event, cfg);
  const pay = ev?.payload?.payment?.entity;
  if (event === "payment.failed") {
    const p = typeof pay?.order_id === "string" ? await db.payment.findFirst({ where: { provider: "razorpay", providerRef: pay.order_id } }) : null;
    if (!p) return { status: "ignored", note: "no payment for this order" };
    // The checkout already reported a correctly signed payment on this order: this failure is an earlier attempt.
    if (p.verifyingAt) return { status: "ignored", paymentId: p.id, note: "an earlier attempt on a verifying payment" };
    await failPayment(p.id, pay?.error_description ?? "Payment failed");
    return { status: "processed", paymentId: p.id };
  }
  if (event === "refund.processed") {
    const p = await rowFor(pay);
    if (!p) return { status: "ignored", note: "no payment for this refund" };
    // Only a full refund ends the plan; a partial one (a goodwill credit) changes nothing here.
    if (!isFullRefund(pay)) return { status: "ignored", paymentId: p.id, note: "partial refund" };
    await markExternalRefund(p.id, "refund", ev?.payload?.refund?.entity?.id ?? "");
    return { status: "processed", paymentId: p.id };
  }
  if (event.startsWith("payment.dispute.")) {
    const dispute = ev?.payload?.dispute?.entity ?? {};
    const p = await rowFor(pay ?? { id: dispute.payment_id });
    if (!p) return { status: "ignored", note: "no payment for this dispute" };
    const why = String(dispute.reason_code ?? "");
    if (event === "payment.dispute.created") {
      await markExternalRefund(p.id, "chargeback", why);
      await suspendForDispute(p.id); // D3: on hold until the bank decides
    } else if (event === "payment.dispute.won") await liftDispute(p.id);
    else if (event === "payment.dispute.lost") await markExternalRefund(p.id, "chargeback_lost", why);
    else if (event === "payment.dispute.closed") await adminEvent("refund", `Dispute closed: ${p.id}`, `${formatMoney(p.amountMinor, p.currency)}. Check the outcome in Razorpay.`, "/admin/payments");
    else return { status: "ignored", paymentId: p.id, note: "dispute update" };
    return { status: "processed", paymentId: p.id };
  }
  return { status: "ignored", note: "event not used" };
}

async function paid(ev: any, event: string, cfg: PaymentConfig): Promise<Outcome> {
  const ent = ev?.payload?.payment?.entity;
  const order = ev?.payload?.order?.entity ?? null;
  const orderId: string = typeof ent?.order_id === "string" ? ent.order_id : typeof order?.id === "string" ? order.id : "";
  if (!orderId) return { status: "ignored", note: "no order" };
  let p = await db.payment.findFirst({ where: { provider: "razorpay", providerRef: orderId } });
  // startCheckout reuses a pending payment but asks Razorpay for a fresh order, so an order paid in an older tab
  // is no longer the one on the payment row. The order's notes name that payment (Outlly set them when it created
  // the order, and the signature above proves this body is Razorpay's): honour it, but only for the same money.
  if (!p) {
    const noted = order?.notes?.paymentId ?? ent?.notes?.paymentId;
    const cand = typeof noted === "string" && noted ? await db.payment.findUnique({ where: { id: noted } }) : null;
    const money = order ?? ent;
    if (cand && cand.provider === "razorpay" && cand.amountMinor === Number(money?.amount) && cand.currency === String(money?.currency)) {
      // Settled already: a second order for the same payment was paid too, so the buyer was charged twice. Never silent.
      if (cand.status === "succeeded" || cand.status === "refunded") {
        const title = `Refund a twice paid order: ${cand.id}`;
        if (!(await db.adminEvent.findFirst({ where: { kind: "payment_review", title, body: { contains: orderId } }, select: { id: true } })))
          await adminEvent("payment_review", title, `Razorpay order ${orderId} paid ${formatMoney(cand.amountMinor, cand.currency)} for a payment already settled as ${cand.providerRef}. Refund one of the two in Razorpay.`, "/admin/payments");
        return { status: "ignored", paymentId: cand.id, note: "second order paid for a settled payment" };
      }
      p = cand;
    }
  }
  if (!p) return { status: "ignored", note: "no payment for this order" };
  const v = verdictForRazorpay(p, orderId, ent, order);
  if (!v.ok && v.capturable) {
    // Authorized only (manual capture on the account): the server reads the order itself and captures it.
    const r = await reconcileRazorpay(p.id);
    return { status: r === "paid" ? "processed" : r === "mismatch" ? "mismatch" : "ignored", paymentId: p.id, note: v.reason };
  }
  if (!v.ok) {
    if (p.status !== "succeeded")
      await adminEvent("payment_review", `Check a Razorpay payment by hand: ${p.id}`, `${formatMoney(p.amountMinor, p.currency)} on ${orderId}: ${v.reason}. Nothing was granted.`, "/admin/payments");
    return { status: "mismatch", paymentId: p.id, note: v.reason };
  }
  await completePayment(p.id, orderId, { gatewayPaymentId: v.gatewayPaymentId, via: "webhook" });
  // 1147: the card / UPI behind the payment joins the offer ledger as a one-way hash (never throws).
  await notePaymentKey(p.userId, paymentKeyFromRazorpay(ent));
  // R1331: Razorpay's fee on this payment into the cost ledger (idempotent on the payment id, never throws). The
  // fee rides on the captured payment; a payload that arrived without it gets one fetch of the payment instead.
  const src = Number(ent?.fee) > 0 || typeof ent?.id !== "string" ? ent : ((await razorpay.paymentFor(cfg, ent.id).catch(() => null)) ?? ent);
  await bookRazorpayFee(src, p.userId, "checkout");
  return { status: "processed", paymentId: p.id, note: event };
}
