import "server-only";
import { dodoBase, dodoKeyMode, verifyStandardWebhook, type DodoPayment } from "../billing/dodo-core";
import { getConfig } from "../settings";
import { dodoKey, parseDodoMap, storeProductMatches, type StoreMode } from "./rules";

/**
 * R1594 the store's own small Dodo Payments client (REST, like lib/billing/providers). It is separate from the
 * subscription adapter on purpose: its own mode (a full test purchase can run on production while subscriptions
 * stay live), its own webhook endpoint and secret, and products that are e-books, not SaaS.
 * Live mode uses the same Dodo account as subscriptions (the payments API key); test mode has its own key.
 */
export type StoreDodo = { mode: StoreMode; apiKey: string; webhookSecret: string };

export class StoreDodoError extends Error {
  constructor(message: string, readonly status = 0, readonly code?: string) {
    super(message);
  }
}

export async function storeDodo(mode?: StoreMode): Promise<StoreDodo> {
  const store = await getConfig("store");
  const m: StoreMode = (mode ?? store.mode) === "live" ? "live" : "test";
  if (m === "live") {
    const pay = await getConfig("payments");
    const key = dodoKeyMode(pay.dodo.apiKey) === "test" ? "" : pay.dodo.apiKey;
    return { mode: "live", apiKey: key, webhookSecret: store.live.webhookSecret };
  }
  return { mode: "test", apiKey: dodoKeyMode(store.test.apiKey) === "live" ? "" : store.test.apiKey, webhookSecret: store.test.webhookSecret };
}

async function call(c: StoreDodo, path: string, o: { method?: string; body?: unknown; timeout?: number; idem?: string } = {}) {
  if (!c.apiKey) throw new StoreDodoError(`No Dodo API key for ${c.mode} mode.`);
  let r: Response;
  try {
    r = await fetch(`${dodoBase(c.mode)}${path}`, {
      method: o.method ?? "GET",
      headers: {
        authorization: `Bearer ${c.apiKey}`,
        ...(o.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(o.idem ? { "idempotency-key": o.idem.slice(0, 200) } : {}),
      },
      ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(o.timeout ?? 15_000),
    });
  } catch (e) {
    throw new StoreDodoError(`Could not reach Dodo Payments (${(e as Error).name}).`);
  }
  const j: any = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, j };
}
const why = (j: any, status: number) => String(j?.message ?? j?.error?.message ?? j?.code ?? `Dodo answered ${status}`).slice(0, 200);
const fail = (j: any, status: number): never => {
  throw new StoreDodoError(why(j, status), status, typeof j?.code === "string" ? j.code : undefined);
};

export type StoreProductRef = { id: string; title: string; summary: string };

/** The metadata key that marks a Dodo product as this store product at this exact price. */
export const storeKeyFor = (productId: string, mode: StoreMode, currency: string, amountMinor: number) => `store:${productId}:${dodoKey(mode, currency, amountMinor)}`;

function productBody(p: StoreProductRef, mode: StoreMode, currency: string, amountMinor: number) {
  return {
    name: p.title.slice(0, 120),
    description: (p.summary || "A downloadable PDF from the Outlly Store.").slice(0, 500),
    tax_category: "e_book",
    price: { type: "one_time_price", price: amountMinor, currency, discount: 0, purchasing_power_parity: false, tax_inclusive: true },
    metadata: { outlly_store_key: storeKeyFor(p.id, mode, currency, amountMinor), outlly_store_product: p.id },
  };
}

/** The Dodo product, or null when Dodo no longer sells it (deleted or archived). */
export async function dodoProduct(c: StoreDodo, id: string): Promise<any | null> {
  const r = await call(c, `/products/${encodeURIComponent(id)}`);
  if (r.status === 404 || r.status === 410) return null;
  if (!r.ok) fail(r.j, r.status);
  return r.j?.is_archived || r.j?.archived ? null : r.j;
}

/**
 * The Dodo one-time product for this store product at exactly this price in this mode: the remembered one when Dodo
 * still sells it unchanged, else a new one. Returns the id and the updated map to save on the product row.
 * Read back after creating, so "it is purchasable" is Dodo's word, not ours.
 */
export async function ensureDodoProduct(c: StoreDodo, p: StoreProductRef & { dodoProducts: string }, currency: string, amountMinor: number): Promise<{ productId: string; map: Record<string, string>; created: boolean }> {
  const map = parseDodoMap(p.dodoProducts);
  const key = dodoKey(c.mode, currency, amountMinor);
  const storeKey = storeKeyFor(p.id, c.mode, currency, amountMinor);
  const known = map[key];
  if (known) {
    const prod = await dodoProduct(c, known);
    if (storeProductMatches(prod, storeKey, currency, amountMinor)) {
      // Keep the name on Dodo's receipt in step with the title (best effort; the price never changes in place).
      if (prod.name !== p.title.slice(0, 120)) await call(c, `/products/${encodeURIComponent(known)}`, { method: "PATCH", body: { name: p.title.slice(0, 120) } }).catch(() => null);
      return { productId: known, map, created: false };
    }
  }
  const r = await call(c, "/products", { method: "POST", body: productBody(p, c.mode, currency, amountMinor), idem: `${storeKey}:${Math.floor(Date.now() / 600_000)}` });
  if (!r.ok || !r.j?.product_id) fail(r.j, r.status);
  const id = String(r.j.product_id);
  const back = await dodoProduct(c, id);
  if (!storeProductMatches(back, storeKey, currency, amountMinor)) throw new StoreDodoError("Dodo did not keep the product as sent (price, currency or tax setting differ).");
  return { productId: id, map: { ...map, [key]: id }, created: true };
}

export type CheckoutArgs = {
  dodoProductId: string;
  email: string;
  name: string;
  currency: string;
  orderId: string;
  orderRef: string;
  versionId: string;
  returnUrl: string;
  cancelUrl: string;
};

/** A hosted Dodo checkout for one order. Nothing on the page may change what is charged or who it is for. */
export async function createCheckout(c: StoreDodo, a: CheckoutArgs): Promise<{ url: string; sessionId: string }> {
  const r = await call(c, "/checkouts", {
    method: "POST",
    idem: `store-checkout:${a.orderId}`,
    body: {
      product_cart: [{ product_id: a.dodoProductId, quantity: 1 }],
      customer: { email: a.email, ...(a.name ? { name: a.name } : {}) },
      return_url: a.returnUrl,
      cancel_url: a.cancelUrl,
      metadata: { storeOrderId: a.orderId, storeOrderRef: a.orderRef, productVersionId: a.versionId, outllyStore: "1" },
      billing_currency: a.currency,
      session_expires_in_minutes: 120,
      feature_flags: { allow_discount_code: false, allow_currency_selection: false, allow_customer_editing_email: false, redirect_immediately: true },
    },
  });
  if (!r.ok) fail(r.j, r.status);
  const url = typeof r.j?.checkout_url === "string" ? r.j.checkout_url : "";
  if (!url.startsWith("https://") || !r.j?.session_id) throw new StoreDodoError("Dodo didn't return a checkout link.");
  return { url, sessionId: String(r.j.session_id).slice(0, 100) };
}

/** Server-to-server read of a payment. This, never the return URL or a webhook body alone, is what pays an order. */
export async function dodoPayment(c: StoreDodo, id: string): Promise<DodoPayment | null> {
  const r = await call(c, `/payments/${encodeURIComponent(id)}`);
  if (r.status === 404) return null;
  if (!r.ok) fail(r.j, r.status);
  return r.j as DodoPayment;
}

/** A checkout session's payment, if the buyer has submitted one. */
export async function dodoSession(c: StoreDodo, id: string): Promise<{ paymentId: string | null; status: string | null; expiresAt: string | null } | null> {
  const r = await call(c, `/checkouts/${encodeURIComponent(id)}`);
  if (r.status === 404) return null;
  if (!r.ok) fail(r.j, r.status);
  return { paymentId: typeof r.j?.payment_id === "string" ? r.j.payment_id : null, status: typeof r.j?.payment_status === "string" ? r.j.payment_status : null, expiresAt: typeof r.j?.expires_at === "string" ? r.j.expires_at : null };
}

/** Stop an unpaid session (product taken off sale, order cancelled). A 409 means it already has a payment: fine. */
export async function expireSession(c: StoreDodo, id: string) {
  const r = await call(c, `/checkouts/${encodeURIComponent(id)}/expire`, { method: "POST", body: {} }).catch(() => null);
  return !!r && (r.ok || r.status === 409);
}

/** Full refund. Dodo, as merchant of record, sends the buyer the refund receipt. */
export async function refundPayment(c: StoreDodo, paymentId: string, reason: string, orderId: string): Promise<string> {
  const r = await call(c, "/refunds", { method: "POST", idem: `store-refund:${orderId}`, body: { payment_id: paymentId, ...(reason ? { reason: reason.slice(0, 500) } : {}) } });
  if (!r.ok) fail(r.j, r.status);
  if (!r.j?.refund_id) throw new StoreDodoError("Dodo returned no refund id.");
  return String(r.j.refund_id);
}

/** Dodo's tax invoice (the receipt) for a payment, as a PDF, or null when Dodo has none yet. */
export async function invoicePdf(c: StoreDodo, paymentId: string): Promise<Buffer | null> {
  if (!c.apiKey) return null;
  let r: Response;
  try {
    r = await fetch(`${dodoBase(c.mode)}/invoices/payments/${encodeURIComponent(paymentId)}`, { headers: { authorization: `Bearer ${c.apiKey}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20_000) });
  } catch {
    return null;
  }
  if (!r.ok) return null;
  const b = Buffer.from(await r.arrayBuffer());
  return b.subarray(0, 5).toString("latin1") === "%PDF-" ? b : null;
}

export const STORE_WEBHOOK_EVENTS = [
  "payment.succeeded",
  "payment.failed",
  "payment.processing",
  "payment.cancelled",
  "refund.succeeded",
  "refund.failed",
  "dispute.opened",
  "dispute.expired",
  "dispute.accepted",
  "dispute.cancelled",
  "dispute.challenged",
  "dispute.won",
  "dispute.lost",
];

/**
 * Registers (or finds) the store webhook endpoint on Dodo for this mode and returns its signing secret, so an admin
 * never has to copy a secret by hand. The endpoint only receives the payment, refund and dispute events it uses.
 */
export async function connectWebhook(c: StoreDodo, url: string): Promise<{ id: string; secret: string; created: boolean }> {
  const list = await call(c, "/webhooks?limit=100");
  if (!list.ok) fail(list.j, list.status);
  const items: any[] = Array.isArray(list.j?.data) ? list.j.data : Array.isArray(list.j?.items) ? list.j.items : Array.isArray(list.j) ? list.j : [];
  let hook = items.find((w) => w?.url === url);
  let created = false;
  if (!hook) {
    const r = await call(c, "/webhooks", { method: "POST", idem: `store-webhook:${c.mode}:${url}`, body: { url, description: "Outlly Store (digital products)", filter_types: STORE_WEBHOOK_EVENTS } });
    if (!r.ok || !r.j?.id) fail(r.j, r.status);
    hook = r.j;
    created = true;
  } else if (hook.disabled) {
    await call(c, `/webhooks/${encodeURIComponent(hook.id)}`, { method: "PATCH", body: { disabled: false } }).catch(() => null);
  }
  const s = await call(c, `/webhooks/${encodeURIComponent(hook.id)}/secret`);
  if (!s.ok || typeof s.j?.secret !== "string" || !s.j.secret) fail(s.j, s.status);
  return { id: String(hook.id), secret: s.j.secret as string, created };
}

/** A quick "does this key work in this mode" check for the settings page. */
export async function pingDodo(c: StoreDodo): Promise<{ ok: boolean; message: string }> {
  if (!c.apiKey) return { ok: false, message: c.mode === "live" ? "Add the live Dodo API key under Payments first." : "Add the Dodo test API key." };
  const r = await call(c, "/products?page_size=1", { timeout: 10_000 }).catch(() => null);
  if (!r) return { ok: false, message: "Could not reach Dodo Payments." };
  if (r.status === 401 || r.status === 403) return { ok: false, message: `Dodo rejected the ${c.mode} API key.` };
  if (!r.ok) return { ok: false, message: `Dodo answered ${r.status}.` };
  return { ok: true, message: `Connected to Dodo Payments (${c.mode} mode).` };
}

export function verifyStoreWebhook(secret: string, raw: string, h: Headers, nowMs = Date.now()) {
  return verifyStandardWebhook(secret, raw, { id: h.get("webhook-id"), timestamp: h.get("webhook-timestamp"), signature: h.get("webhook-signature") }, nowMs);
}
