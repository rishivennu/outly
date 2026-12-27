/**
 * R1594 store rules that decide money and access, pure so the webhook, the confirmation page's reconcile and the
 * tests judge a payment the same way. Nothing here reads the database or the network.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cartProduct, type DodoPayment } from "../billing/dodo-core";

export type StoreMode = "test" | "live";

/** sha256 hex of a token: the only form any access token is stored in. */
export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;

/** OS-XXXXXXXX: 8 characters from an alphabet without look-alikes (no 0/O, 1/I/L). About 1e12 values. */
const REF_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export function newOrderRef(): string {
  const b = randomBytes(8);
  let s = "";
  for (let i = 0; i < 8; i++) s += REF_ALPHABET[b[i] % REF_ALPHABET.length];
  return `OS-${s}`;
}
export const REF_RE = /^OS-[2-9A-HJKMNP-Z]{8}$/;

/**
 * The download link token is derived, not stored: HMAC(secret, entitlement id + issue time). Only its sha256 sits in
 * the database, yet the delivery sweep can rebuild the link for every retry, and "new link" (a new issue time) makes
 * every older link stop working at once.
 */
export function accessToken(secret: string, entitlementId: string, issuedAt: Date): string {
  return createHmac("sha256", `${secret}:store-access`).update(`${entitlementId}.${issuedAt.getTime()}`).digest("base64url");
}

/** A signed, expiring admin preview of a draft or hidden product: `<expiry>.<sig>`. Works on any host. */
export function previewToken(secret: string, productId: string, expiresAt: number): string {
  const sig = createHmac("sha256", `${secret}:store-preview`).update(`${productId}.${expiresAt}`).digest("base64url");
  return `${expiresAt}.${sig}`;
}
export function previewOk(secret: string, productId: string, token: string | null | undefined, now = Date.now()): boolean {
  if (!secret || !token || token.length > 120) return false;
  const [exp, sig] = token.split(".", 2);
  if (!/^\d{10,14}$/.test(exp ?? "") || !sig) return false;
  if (Number(exp) < now) return false;
  const want = Buffer.from(previewToken(secret, productId, Number(exp)).split(".")[1]);
  const got = Buffer.from(sig);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Email retry schedule after a failed send, in minutes. After the last one the delivery gives up and admins are told. */
export const DELIVERY_BACKOFF_MIN = [1, 5, 15, 60, 240];
export const DELIVERY_MAX_ATTEMPTS = DELIVERY_BACKOFF_MIN.length + 1;
export function nextAttemptAt(attempts: number, now = Date.now()): Date | null {
  const m = DELIVERY_BACKOFF_MIN[attempts - 1];
  return m === undefined ? null : new Date(now + m * 60_000);
}

/** How long an emailed access link works, and how long the confirmation page's own link may download. */
export const ACCESS_LINK_DAYS = 30;
export const CONFIRM_LINK_DAYS = 7;
export const linkFresh = (issuedAt: Date, days: number, now = Date.now()) => now - issuedAt.getTime() <= days * 86_400_000;

/** The Dodo product key for one exact price in one mode. Every price change makes (or finds) its own product. */
export const dodoKey = (mode: StoreMode, currency: string, amountMinor: number) => `${mode}:${currency}:${amountMinor}`;

export function parseDodoMap(raw: string | null | undefined): Record<string, string> {
  try {
    const v = JSON.parse(raw || "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(e[1])));
  } catch {
    return {};
  }
}

/** The Dodo product Outlly made for this store product at exactly this price: one-time, tax inclusive, our metadata. */
export function storeProductMatches(prod: any, storeKey: string, currency: string, amountMinor: number): boolean {
  if (!prod || prod.is_recurring || prod.is_archived || prod.archived) return false;
  const pr = prod.price ?? {};
  return prod.metadata?.outlly_store_key === storeKey && pr.type === "one_time_price" && Number(pr.price) === amountMinor && String(pr.currency) === currency && pr.tax_inclusive === true && !pr.pay_what_you_want;
}

export type StoreOrderFacts = { id: string; dodoProductId: string; currency: string; amountMinor: number; mode: string };
export type StoreVerdict =
  | { ok: true; paymentId: string; email: string; taxMinor: number | null; method: string }
  | { ok: false; reason: string; pending?: true; failed?: true; mismatch?: true };

const PENDING = new Set(["processing", "requires_customer_action", "requires_merchant_action", "requires_payment_method", "requires_confirmation", "requires_capture", "partially_captured", "partially_captured_and_capturable"]);

/**
 * The one rule for when a Dodo payment pays a store order. Everything is compared with OUR order row and with what
 * Dodo's API told the server (read with the key of the order's own mode, so a payment from another account or the
 * other mode cannot even be read). The browser, the return URL and the webhook body never count on their own.
 */
export function storeVerdict(o: StoreOrderFacts, pay: DodoPayment | null | undefined, mode: StoreMode): StoreVerdict {
  if (o.mode !== mode) return { ok: false, reason: `order is ${o.mode} mode, the payment was read in ${mode} mode`, mismatch: true };
  if (!pay || typeof pay.payment_id !== "string" || !pay.payment_id) return { ok: false, reason: "no payment from Dodo" };
  const meta = (pay.metadata ?? {}) as Record<string, unknown>;
  if (meta.storeOrderId !== o.id) return { ok: false, reason: "the payment names another order", mismatch: true };
  const status = String(pay.status ?? "");
  if (PENDING.has(status)) return { ok: false, reason: `payment status ${status}`, pending: true };
  if (status === "failed" || status === "cancelled") return { ok: false, reason: `payment status ${status}`, failed: true };
  if (status !== "succeeded") return { ok: false, reason: `payment status ${status || "missing"}` };
  const cart = Array.isArray(pay.product_cart) ? pay.product_cart : [];
  if (cart.length !== 1 || Number(cart[0]?.quantity ?? 1) !== 1) return { ok: false, reason: "the cart is not exactly one product", mismatch: true };
  const product = cartProduct(pay);
  if (product !== o.dodoProductId) return { ok: false, reason: `product ${product ?? "missing"} is not the one made for this order`, mismatch: true };
  if (String(pay.currency) !== o.currency) return { ok: false, reason: `currency ${String(pay.currency)} is not ${o.currency}`, mismatch: true };
  if (Number(pay.total_amount) !== o.amountMinor) return { ok: false, reason: `amount ${String(pay.total_amount)} is not ${o.amountMinor}`, mismatch: true };
  const p = pay as Record<string, any>;
  const email = typeof p.customer?.email === "string" ? p.customer.email.trim().toLowerCase().slice(0, 200) : "";
  const tax = Number.isInteger(p.tax) ? (p.tax as number) : null;
  const method = String(p.payment_method_type ?? p.payment_method ?? "").slice(0, 40);
  return { ok: true, paymentId: pay.payment_id, email, taxMinor: tax, method };
}

/** Money refunded on a Dodo payment so far: the succeeded refunds in its list. */
export function refundedMinor(pay: any): number {
  const list = Array.isArray(pay?.refunds) ? pay.refunds : [];
  return list.filter((r: any) => !r?.status || r.status === "succeeded").reduce((s: number, r: any) => s + (Number.isInteger(r?.amount) ? r.amount : 0), 0);
}

/** A refund that returns everything ends access; a partial one (a goodwill credit) keeps it. */
export function isFullRefund(pay: any, amountMinor: number, eventIsPartial?: unknown): boolean {
  if (pay?.refund_status === "full") return true;
  if (pay?.refund_status === "partial") return false;
  const done = refundedMinor(pay);
  if (done > 0) return done >= amountMinor;
  return eventIsPartial === false;
}

/** Order states a buyer may pay from: a payment that succeeds after we gave up waiting still counts (UPI, 3DS late). */
export const PAYABLE = ["pending_payment", "failed", "cancelled", "expired"] as const;

/** The IST calendar day, for the per-day stats rows. */
export const istDay = (d = new Date()) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** "na•••@gmail.com": enough for a buyer to recognise their address, not enough to read it off a shared screen. */
export function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  if (!domain) return "•••";
  return `${user.slice(0, Math.min(2, Math.max(1, user.length - 1)))}•••@${domain}`;
}

/** Constant-time compare of two hex digests. */
export function sameHash(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** A spreadsheet cell: quoted, and never read as a formula (=, +, -, @ at the start). */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}
