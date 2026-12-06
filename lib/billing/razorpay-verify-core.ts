/**
 * R1386: the one rule for when a Razorpay payment may switch a plan or pack on. Pure, so the webhook, the
 * reconcile check and the tests all read the same thing. Everything is compared with OUR payment row; the
 * browser's word never counts, only a signed webhook body or what Razorpay's API told the server.
 */
export type RzpPayment = { id?: unknown; status?: unknown; order_id?: unknown; amount?: unknown; currency?: unknown };
export type RzpOrder = { id?: unknown; status?: unknown; amount?: unknown; currency?: unknown; notes?: { paymentId?: unknown } | null };
export type OurPayment = { id: string; provider: string; amountMinor: number; currency: string };

/** `capturable`: everything matches but the money is only authorized, so the server may capture it (and only then). */
export type RzpVerdict = { ok: true; gatewayPaymentId: string } | { ok: false; reason: string; capturable?: true };

export function verdictForRazorpay(p: OurPayment, orderId: string, pay: RzpPayment | null | undefined, order?: RzpOrder | null): RzpVerdict {
  if (p.provider !== "razorpay") return { ok: false, reason: "not a Razorpay payment" };
  if (!pay || typeof pay.id !== "string" || !pay.id) return { ok: false, reason: "no payment in the event" };
  if (!orderId || pay.order_id !== orderId) return { ok: false, reason: "the payment is for another order" };
  if (Number(pay.amount) !== p.amountMinor) return { ok: false, reason: `amount ${String(pay.amount)} is not ${p.amountMinor}` };
  if (String(pay.currency) !== p.currency) return { ok: false, reason: `currency ${String(pay.currency)} is not ${p.currency}` };
  if (order) {
    if (order.id !== orderId) return { ok: false, reason: "the order is not the paid one" };
    if (Number(order.amount) !== p.amountMinor || String(order.currency) !== p.currency) return { ok: false, reason: "the order is for other money" };
    const noted = order.notes?.paymentId;
    if (typeof noted === "string" && noted && noted !== p.id) return { ok: false, reason: "the order names another payment" };
  }
  if (pay.status === "authorized") return { ok: false, reason: "authorized, not captured", capturable: true };
  if (pay.status !== "captured") return { ok: false, reason: `payment status ${String(pay.status ?? "missing")}` };
  if (order && order.status !== undefined && order.status !== "paid") return { ok: false, reason: `order status ${String(order.status)}` };
  return { ok: true, gatewayPaymentId: pay.id };
}

/** A renewal charge only moves the plan on when it was captured at the subscription's own price. */
export function renewalVerdict(sub: { priceMinor: number; currency: string }, charge: { amount: number; currency: string; status: string }): { ok: true } | { ok: false; reason: string } {
  if (charge.status !== "captured") return { ok: false, reason: `payment status ${charge.status || "missing"}` };
  if (charge.amount !== sub.priceMinor) return { ok: false, reason: `amount ${charge.amount} is not ${sub.priceMinor}` };
  if (charge.currency !== sub.currency) return { ok: false, reason: `currency ${charge.currency} is not ${sub.currency}` };
  return { ok: true };
}

/**
 * Behind Cloudflare and Render the request reaches Node over plain http, so the scheme the sender used is in
 * the proxy headers: Cloudflare's cf-visitor, else x-forwarded-proto. A production webhook that says it came in
 * over http is refused; a request with neither header (a direct local call) is not.
 */
export function plainHttpHook(h: { forwardedProto: string | null; cfVisitor: string | null }, production: boolean) {
  if (!production) return false;
  const cf = /"scheme"\s*:\s*"(\w+)"/.exec(h.cfVisitor ?? "")?.[1]?.toLowerCase();
  if (cf) return cf !== "https";
  if (!h.forwardedProto) return false;
  return h.forwardedProto.split(",")[0].trim().toLowerCase() !== "https";
}

/** A full refund (a partial one is a goodwill credit and changes nothing). */
export function isFullRefund(pay: { refund_status?: unknown; amount?: unknown; amount_refunded?: unknown } | null | undefined) {
  if (!pay) return false;
  return pay.refund_status === "full" || (Number(pay.amount) > 0 && Number(pay.amount_refunded) >= Number(pay.amount));
}
