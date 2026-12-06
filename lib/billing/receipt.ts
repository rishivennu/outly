import { db } from "@/lib/db";
import { receiptState, type Receipt } from "./receipt-core";

/** The receipt for one of this person's payments, straight from the database (null if it isn't theirs). */
export async function paymentReceipt(userId: string, paymentId: string, opts: { cancelled?: boolean } = {}): Promise<Receipt | null> {
  const p = await db.payment.findFirst({ where: { id: paymentId, userId }, include: { invoice: { select: { number: true } } } });
  if (!p) return null;
  const state = receiptState(p.status, opts.cancelled);
  if (!state) return null;
  const plan = p.planId ? await db.plan.findUnique({ where: { id: p.planId }, select: { name: true } }) : null;
  // 1096: a top-up has no plan; its slip names the pack.
  let pack: string | null = null;
  if (p.purpose === "topup") {
    try {
      pack = String(JSON.parse(p.meta ?? "{}").label ?? "") || null;
    } catch {}
  }
  return {
    paymentId: p.id,
    kind: p.purpose === "topup" ? "topup" : "plan",
    state,
    amountMinor: p.amountMinor,
    currency: p.currency,
    planName: p.purpose === "topup" ? `Top-up: ${pack ?? "usage pack"}` : (plan?.name ?? "Outlly plan"),
    interval: p.interval === "year" ? "year" : "month",
    provider: p.provider,
    invoice: p.invoice?.number ?? null,
    at: (state === "paid" ? p.updatedAt : p.createdAt).toISOString(),
    reason: state === "failed" ? p.failureReason : null,
  };
}
