/**
 * R1386: the seven billing states (Pending, Active, Failed, Expired, Cancelled, Refunded, Suspended), read from
 * what is stored. Subscription.status keeps its old values (active, canceled, plus "suspended" for a payment
 * under dispute) because every access check filters on "active"; endReason says why a plan stopped.
 * Rows from before endReason existed fall back on what they still show.
 */
export type BillingState = "pending" | "active" | "failed" | "expired" | "cancelled" | "refunded" | "suspended";

export function paymentState(status: string): BillingState {
  if (status === "succeeded") return "active";
  if (status === "refunded") return "refunded";
  if (status === "failed") return "failed";
  return "pending";
}

export function subscriptionState(
  s: { status: string; currentPeriodEnd: Date; cancelAtPeriodEnd: boolean; endReason?: string | null },
  now = new Date(),
  legacy: { refunded?: boolean } = {},
): BillingState {
  if (s.status === "suspended") return "suspended";
  if (s.status === "active" || s.status === "past_due") {
    if (s.currentPeriodEnd <= now) return "expired";
    return s.cancelAtPeriodEnd ? "cancelled" : "active";
  }
  if (s.endReason === "refunded" || s.endReason === "chargeback" || (!s.endReason && legacy.refunded)) return "refunded";
  if (s.endReason === "cancelled" || (!s.endReason && s.cancelAtPeriodEnd)) return "expired";
  return "cancelled";
}
