import { type NextRequest } from "next/server";
import { readTextCapped } from "@/lib/body-cap";
import { env } from "@/lib/env";
import { clientIp, json } from "@/lib/http";
import { getConfig } from "@/lib/settings";
import { rateLimit } from "@/lib/rate-limit";
import { plainHttpHook } from "@/lib/billing/razorpay-verify-core";
import { claimEvent, eventKey, settleEvent } from "@/lib/billing/gateway-events";
import { MP_EVENT_PROVIDER, webhookSignatureOk, type MpMode } from "@/lib/marketplace/core";
import { kycWebhook, marketplaceState } from "@/lib/marketplace/sellers";
import { isOrderEvent, paymentWebhook } from "@/lib/marketplace/orders";
import { transferWebhook } from "@/lib/marketplace/transfers";

/**
 * R1597 the marketplace's own Razorpay webhook ({APP_URL}/api/marketplace/webhooks/razorpay), apart from the
 * subscription one, with its own secret per mode (HMAC-SHA256 of the raw body, compared with timingSafeEqual). The
 * mode is whichever secret verifies. The body only names an entity: every handler reads it back from Razorpay's API
 * before changing anything. Each event is logged once (GatewayEvent "razorpay-mp"), so a retry is not applied twice.
 */
export async function POST(req: NextRequest) {
  if (!rateLimit(`rzp-mp-hook:${clientIp(req)}`, 300, 60_000).ok) return json({ error: "slow down" }, { status: 429 });
  if (plainHttpHook({ forwardedProto: req.headers.get("x-forwarded-proto"), cfVisitor: req.headers.get("cf-visitor") }, env.NODE_ENV === "production")) {
    console.warn("[marketplace webhook] refused a request that arrived over plain http");
    return json({ error: "https only" }, { status: 403 });
  }
  const raw = await readTextCapped(req, 256_000);
  if (raw === null || raw.length > 256_000) return json({ error: "too large" }, { status: 413 });
  // Raw config on purpose: secrets only, never a gate. Events for orders and transfers already made must land even
  // with every marketplace flag off.
  const cfg = await getConfig("marketplace");
  const sig = req.headers.get("x-razorpay-signature");
  const secrets: [MpMode, string][] = [["live", cfg.live.webhookSecret], ["test", cfg.test.webhookSecret]];
  const mode = secrets.find(([, s]) => webhookSignatureOk(s, raw, sig))?.[0];
  if (!mode) return json({ error: "bad signature" }, { status: 400 });
  let ev: any;
  try {
    ev = JSON.parse(raw);
  } catch {
    return json({ error: "bad body" }, { status: 400 });
  }
  const event = typeof ev?.event === "string" ? ev.event.slice(0, 80) : "unknown";
  const p = ev?.payload ?? {};
  const entity = [p.payment?.entity?.id, p.transfer?.entity?.id, p.refund?.entity?.id, p.dispute?.entity?.id, p.merchant_product?.entity?.id, ev?.account_id].find((v) => typeof v === "string" && /^[A-Za-z0-9_]{1,64}$/.test(v)) ?? null;
  const eventId = req.headers.get("x-razorpay-event-id");
  let row: string | null;
  try {
    row = await claimEvent(MP_EVENT_PROVIDER, eventKey(eventId, raw), event, entity);
  } catch (e) {
    console.error("[marketplace webhook] event log", event, (e as Error)?.message);
    return json({ error: "retry" }, { status: 500 });
  }
  if (!row) return json({ received: true, duplicate: true });
  try {
    let out: { status: "processed" | "ignored" | "mismatch"; paymentId?: string | null; note: string };
    if (event.startsWith("product.route.") || event.startsWith("account.")) {
      const { cfg: now } = await marketplaceState();
      out = now.mode === mode ? await kycWebhook(event, ev, eventId) : { status: "ignored", note: `signed for ${mode}, settings are ${now.mode}` };
    } else if (isOrderEvent(event)) out = await paymentWebhook(event, ev, mode);
    else if (event.startsWith("transfer.") || event.startsWith("settlement.")) out = await transferWebhook(event, ev, mode);
    else out = { status: "ignored", note: "event not used" };
    await settleEvent(row, out.status, { paymentId: out.paymentId ?? null, note: `${mode}: ${out.note}` });
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    console.error("[marketplace webhook]", event, msg.slice(0, 200));
    await settleEvent(row, "failed", { note: msg });
    return json({ error: "retry" }, { status: 500 });
  }
  return json({ received: true });
}
