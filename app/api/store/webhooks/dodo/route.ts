import { type NextRequest } from "next/server";
import { readTextCapped } from "@/lib/body-cap";
import { env } from "@/lib/env";
import { clientIp, json } from "@/lib/http";
import { getConfig } from "@/lib/settings";
import { rateLimit } from "@/lib/rate-limit";
import { plainHttpHook } from "@/lib/billing/razorpay-verify-core";
import { claimEvent, eventKey, settleEvent } from "@/lib/billing/gateway-events";
import { verifyStoreWebhook } from "@/lib/store/dodo";
import { storeWebhook } from "@/lib/store/orders";
import type { StoreMode } from "@/lib/store/rules";

/**
 * R1594 the store's own Dodo webhook ({APP_URL}/api/store/webhooks/dodo), apart from the subscription one. Each store
 * mode has its own signing secret; the mode is whichever secret verifies the Standard Webhooks signature over the raw
 * body (timestamp checked). Even then the body is a hint: storeWebhook reads the payment from Dodo's API and judges it
 * against the order before anything is delivered. Every event is logged once (GatewayEvent "dodo_store"), so a retry
 * or a replay is answered without being applied twice.
 */
export async function POST(req: NextRequest) {
  if (!rateLimit(`dodo-store-hook:${clientIp(req)}`, 300, 60_000).ok) return json({ error: "slow down" }, { status: 429 });
  if (plainHttpHook({ forwardedProto: req.headers.get("x-forwarded-proto"), cfVisitor: req.headers.get("cf-visitor") }, env.NODE_ENV === "production")) {
    console.warn("[store webhook] refused a request that arrived over plain http");
    return json({ error: "https only" }, { status: 403 });
  }
  const raw = await readTextCapped(req, 256_000);
  if (raw === null || raw.length > 256_000) return json({ error: "too large" }, { status: 413 });
  const cfg = await getConfig("store");
  const modes: StoreMode[] = ["live", "test"];
  const mode = modes.find((m) => !!cfg[m].webhookSecret && verifyStoreWebhook(cfg[m].webhookSecret, raw, req.headers));
  if (!mode) return json({ error: "bad signature" }, { status: 400 });
  let ev: any;
  try {
    ev = JSON.parse(raw);
  } catch {
    return json({ error: "bad body" }, { status: 400 });
  }
  const event = typeof ev?.type === "string" ? ev.type.slice(0, 80) : "unknown";
  const data = ev?.data ?? {};
  const pid = typeof data.payment_id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(data.payment_id) ? data.payment_id : null;
  let row: string | null;
  try {
    row = await claimEvent("dodo_store", eventKey(req.headers.get("webhook-id"), raw), event, pid);
  } catch (e) {
    console.error("[store webhook] event log", event, (e as Error)?.message);
    return json({ error: "retry" }, { status: 500 });
  }
  if (!row) return json({ received: true, duplicate: true });
  try {
    const out = await storeWebhook(event, data, mode);
    await settleEvent(row, out.status, { paymentId: out.paymentId, note: `${mode}: ${out.note}` });
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    console.error("[store webhook]", event, msg.slice(0, 200));
    await settleEvent(row, "failed", { note: msg });
    return json({ error: "retry" }, { status: 500 });
  }
  return json({ received: true });
}
