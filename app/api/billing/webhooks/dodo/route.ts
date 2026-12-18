import { type NextRequest } from "next/server";
import { readTextCapped } from "@/lib/body-cap";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { clientIp, json } from "@/lib/http";
import { getConfig, type PaymentConfig } from "@/lib/settings";
import { dodo } from "@/lib/billing/providers";
import { confirmDodo, failPayment, liftDispute, markExternalRefund, suspendForDispute } from "@/lib/billing/service";
import { rateLimit } from "@/lib/rate-limit";
import { plainHttpHook } from "@/lib/billing/razorpay-verify-core";
import { dodoEventAction, dodoFullRefund } from "@/lib/billing/dodo-core";
import { claimEvent, eventKey, settleEvent, type EventOutcome } from "@/lib/billing/gateway-events";

/**
 * R1482: point Dodo at {APP_URL}/api/billing/webhooks/dodo with payment.succeeded, payment.failed,
 * payment.cancelled, refund.succeeded and dispute.opened / won / lost / accepted / expired / cancelled.
 * Signed with Standard Webhooks. Even a signed body is only a hint for payments: confirmDodo reads the payment
 * from Dodo's API and judges it against our own row before anything is switched on.
 */
export async function POST(req: NextRequest) {
  // Dodo retries anything it doesn't get a 2xx for, so refusing a flood here loses no event.
  if (!rateLimit(`dodo-hook:${clientIp(req)}`, 300, 60_000).ok) return json({ error: "slow down" }, { status: 429 });
  if (plainHttpHook({ forwardedProto: req.headers.get("x-forwarded-proto"), cfVisitor: req.headers.get("cf-visitor") }, env.NODE_ENV === "production")) {
    console.warn("[dodo webhook] refused a request that arrived over plain http");
    return json({ error: "https only" }, { status: 403 });
  }
  const raw = await readTextCapped(req, 256_000);
  if (raw === null || raw.length > 256_000) return json({ error: "too large" }, { status: 413 });
  const cfg = await getConfig("payments");
  if (!dodo.verifyWebhook(cfg.dodo.webhookSecret, raw, req.headers)) return json({ error: "bad signature" }, { status: 400 });
  let ev: any;
  try {
    ev = JSON.parse(raw);
  } catch {
    return json({ error: "bad body" }, { status: 400 });
  }
  const event = typeof ev?.type === "string" ? ev.type.slice(0, 80) : "unknown";
  const data = ev?.data ?? {};
  let row: string | null;
  try {
    row = await claimEvent("dodo", eventKey(req.headers.get("webhook-id"), raw), event, str(data.payment_id));
  } catch (e) {
    console.error("[dodo webhook] event log", event, (e as Error)?.message);
    return json({ error: "retry" }, { status: 500 });
  }
  if (!row) return json({ received: true, duplicate: true });
  try {
    const out = await apply(event, data, cfg);
    await settleEvent(row, out.status, out);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    console.error("[dodo webhook]", event, msg.slice(0, 200));
    await settleEvent(row, "failed", { note: msg });
    return json({ error: "retry" }, { status: 500 });
  }
  return json({ received: true });
}

type Outcome = { status: Exclude<EventOutcome, "failed">; paymentId?: string | null; note?: string | null };

const str = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : null);

/** Our payment behind a Dodo payment: the id we recorded when it was confirmed, else the paymentId we sent in metadata. */
async function rowFor(data: any, cfg: PaymentConfig) {
  const gid = str(data?.payment_id);
  const byGateway = gid ? await db.payment.findFirst({ where: { provider: "dodo", gatewayPaymentId: gid } }) : null;
  if (byGateway) return byGateway;
  // Refund and dispute payloads may not carry our metadata: Dodo's own payment record does.
  const ours = str(data?.metadata?.paymentId) ?? (gid ? str((await dodo.payment(cfg, gid))?.metadata?.paymentId) : null);
  return ours ? db.payment.findFirst({ where: { id: ours, provider: "dodo" } }) : null;
}

async function apply(event: string, data: any, cfg: PaymentConfig): Promise<Outcome> {
  const action = dodoEventAction(event);
  if (action === "ignore") return { status: "ignored", note: "event not used" };
  const p = await rowFor(data, cfg);
  if (!p) return { status: "ignored", note: "no Outlly payment for this event" };
  if (action === "paid") {
    const r = await confirmDodo(p.id, null, str(data.payment_id), "webhook");
    if (r.state === "paid") return { status: "processed", paymentId: p.id };
    if (r.state === "mismatch") return { status: "mismatch", paymentId: p.id, note: r.reason };
    return { status: "ignored", paymentId: p.id, note: `payment ${r.state}` };
  }
  if (action === "failed") {
    if (p.status !== "pending") return { status: "ignored", paymentId: p.id, note: `payment is ${p.status}` };
    await failPayment(p.id, `Dodo: ${String(data.error_message ?? data.status ?? event).slice(0, 120)}`);
    return { status: "processed", paymentId: p.id };
  }
  if (action === "refund") {
    const gid = str(data.payment_id);
    const pay = gid ? await dodo.payment(cfg, gid) : null;
    // Only a full refund ends the plan; a partial one (a goodwill credit) changes nothing here.
    if (!dodoFullRefund(data, pay)) return { status: "ignored", paymentId: p.id, note: "partial refund" };
    await markExternalRefund(p.id, "refund", String(data.refund_id ?? "").slice(0, 60));
    return { status: "processed", paymentId: p.id };
  }
  const why = String(data.reason ?? data.dispute_id ?? "").slice(0, 80);
  if (action === "dispute_open") {
    await markExternalRefund(p.id, "chargeback", why);
    await suspendForDispute(p.id); // on hold until the bank decides
  } else if (action === "dispute_won") await liftDispute(p.id);
  else await markExternalRefund(p.id, "chargeback_lost", why);
  return { status: "processed", paymentId: p.id };
}
