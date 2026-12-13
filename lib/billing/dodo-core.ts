/**
 * R1482: Dodo Payments rules, pure so the return URL, the webhook and the tests read the same thing.
 * Dodo is the merchant of record: it charges a product, so Outlly makes one fixed-price one-time product per
 * exact price it shows (founding, offers and price tests included) and remembers it per mode.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type DodoMode = "test" | "live";
export const dodoBase = (mode: string) => (mode === "live" ? "https://live.dodopayments.com" : "https://test.dodopayments.com");
export const dodoCacheKey = (mode: string) => `dodo:products:${mode === "live" ? "live" : "test"}`;

export type DodoProductRef = { kind: "plan" | "topup"; ref: string; cycle: "month" | "year" | "once"; label: string };

export function productKey(p: Pick<DodoProductRef, "kind" | "ref" | "cycle">, currency: string, amountMinor: number) {
  return `${p.kind}:${p.ref}:${p.cycle}:${currency}:${amountMinor}`;
}

export function productBody(p: DodoProductRef, currency: string, amountMinor: number) {
  const name = p.kind === "topup" ? `Outlly top-up: ${p.label}` : `Outlly ${p.label}, 1 ${p.cycle === "year" ? "year" : "month"}`;
  const description = p.kind === "topup" ? "A one-time Outlly usage pack." : `One ${p.cycle === "year" ? "year" : "month"} of Outlly ${p.label}, paid once. It does not renew by itself.`;
  return {
    name: name.slice(0, 120),
    description,
    tax_category: "saas",
    price: { type: "one_time_price", price: amountMinor, currency, discount: 0, purchasing_power_parity: false, tax_inclusive: true },
    metadata: { outlly_key: productKey(p, currency, amountMinor) },
  };
}

/** The cache row holds key -> product id. Anything else in it is dropped. */
export function parseProductCache(value: string | null | undefined): Record<string, string> {
  try {
    const m = JSON.parse(value || "{}");
    if (!m || typeof m !== "object" || Array.isArray(m)) return {};
    return Object.fromEntries(Object.entries(m).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1]));
  } catch {
    return {};
  }
}

/** A product Dodo returned is ours for this key: made by Outlly for exactly this price, one-time, tax inclusive. */
export function productMatches(prod: any, key: string, currency: string, amountMinor: number) {
  if (!prod || prod.is_recurring) return false;
  const pr = prod.price ?? {};
  return prod.metadata?.outlly_key === key && pr.type === "one_time_price" && Number(pr.price) === amountMinor && String(pr.currency) === currency && pr.tax_inclusive === true;
}

/** A product we can no longer sell on: gone, or archived in the dashboard. */
export const productGone = (status: number, prod?: any) => status === 404 || status === 410 || !!prod?.is_archived || !!prod?.archived;

export type DodoPayment = {
  payment_id?: unknown;
  status?: unknown;
  total_amount?: unknown;
  currency?: unknown;
  metadata?: Record<string, unknown> | null;
  product_cart?: { product_id?: unknown; quantity?: unknown }[] | null;
  refund_status?: unknown;
};
export type OurDodoPayment = { id: string; provider: string; amountMinor: number; currency: string };
export type DodoVerdict = { ok: true; gatewayPaymentId: string } | { ok: false; reason: string; pending?: true; failed?: true };

const PENDING = new Set(["processing", "requires_customer_action", "requires_merchant_action", "requires_payment_method", "requires_confirmation", "requires_capture", "partially_captured", "partially_captured_and_capturable"]);

/** The single product a Dodo payment was charged for, if there is exactly one. */
export function cartProduct(pay: DodoPayment | null | undefined): string | null {
  const cart = Array.isArray(pay?.product_cart) ? pay!.product_cart! : [];
  const id = cart.length === 1 ? cart[0]?.product_id : null;
  return typeof id === "string" && id ? id : null;
}

/**
 * The one rule for when a Dodo payment may switch a plan or pack on. Everything is compared with OUR row and
 * what Dodo's API told the server; the query string and the browser never count. `productOk` says the product
 * in the cart is the one Outlly made for this payment's exact price.
 */
export function dodoVerdict(p: OurDodoPayment, pay: DodoPayment | null | undefined, productOk: (productId: string) => boolean): DodoVerdict {
  if (p.provider !== "dodo") return { ok: false, reason: "not a Dodo payment" };
  if (!pay || typeof pay.payment_id !== "string" || !pay.payment_id) return { ok: false, reason: "no payment from Dodo" };
  if (pay.metadata?.paymentId !== p.id) return { ok: false, reason: "the payment names another Outlly payment" };
  const status = String(pay.status ?? "");
  if (PENDING.has(status)) return { ok: false, reason: `payment status ${status}`, pending: true };
  if (status === "failed" || status === "cancelled") return { ok: false, reason: `payment status ${status}`, failed: true };
  if (status !== "succeeded") return { ok: false, reason: `payment status ${status || "missing"}` };
  const cart = Array.isArray(pay.product_cart) ? pay.product_cart : [];
  if (cart.length !== 1 || Number(cart[0]?.quantity ?? 1) !== 1) return { ok: false, reason: "the cart is not one product" };
  const productId = String(cart[0]?.product_id ?? "");
  if (!productId || !productOk(productId)) return { ok: false, reason: `product ${productId || "missing"} is not the one made for this price` };
  if (String(pay.currency) !== p.currency) return { ok: false, reason: `currency ${String(pay.currency)} is not ${p.currency}` };
  if (Number(pay.total_amount) !== p.amountMinor) return { ok: false, reason: `amount ${String(pay.total_amount)} is not ${p.amountMinor}` };
  return { ok: true, gatewayPaymentId: pay.payment_id };
}

/**
 * Standard Webhooks: HMAC-SHA256 over `${id}.${timestamp}.${body}` with the base64 secret after `whsec_`,
 * base64 signatures listed as space-separated `v1,<sig>`. Older than 5 minutes (or that far ahead) is refused.
 */
export function verifyStandardWebhook(secret: string, raw: string, h: { id: string | null; timestamp: string | null; signature: string | null }, nowMs = Date.now(), toleranceS = 300) {
  if (!secret || !h.id || !h.timestamp || !h.signature) return false;
  if (!/^\d{1,12}$/.test(h.timestamp)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - Number(h.timestamp)) > toleranceS) return false;
  let key: Buffer;
  try {
    key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  } catch {
    return false;
  }
  if (!key.length) return false;
  const want = Buffer.from(createHmac("sha256", key).update(`${h.id}.${h.timestamp}.${raw}`).digest("base64"));
  return h.signature.split(" ").some((part) => {
    const [v, sig] = part.split(",", 2);
    if (v !== "v1" || !sig) return false;
    const got = Buffer.from(sig);
    return got.length === want.length && timingSafeEqual(got, want);
  });
}

export type DodoAction = "paid" | "failed" | "refund" | "dispute_open" | "dispute_won" | "dispute_lost" | "ignore";

export function dodoEventAction(type: unknown): DodoAction {
  switch (type) {
    case "payment.succeeded":
      return "paid";
    case "payment.failed":
    case "payment.cancelled":
      return "failed";
    case "refund.succeeded":
      return "refund";
    case "dispute.opened":
      return "dispute_open";
    case "dispute.won":
    case "dispute.cancelled":
      return "dispute_won";
    case "dispute.lost":
    case "dispute.accepted":
    case "dispute.expired":
      return "dispute_lost";
    default:
      return "ignore";
  }
}

/** Only a full refund ends the plan; a partial one is a goodwill credit and changes nothing. */
export function dodoFullRefund(refund: { is_partial?: unknown } | null | undefined, pay?: DodoPayment | null) {
  if (pay?.refund_status === "full") return true;
  if (pay?.refund_status === "partial") return false;
  return refund?.is_partial === false;
}

/** `dodo_test_` / `dodo_live_` keys say which mode they belong to; anything else can't be told apart. */
export function dodoKeyMode(apiKey: string): DodoMode | null {
  return apiKey.startsWith("dodo_live_") ? "live" : apiKey.startsWith("dodo_test_") ? "test" : null;
}
