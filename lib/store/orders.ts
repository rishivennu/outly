import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { db } from "../db";
import { env } from "../env";
import { HttpError } from "../http";
import { getConfig } from "../settings";
import { sendEmail, templates } from "../email";
import { adminEvent } from "../admin/route";
import { dodoEventAction, type DodoPayment } from "../billing/dodo-core";
import { rateLimit } from "../rate-limit";
import {
  ATTACH_MAX_BYTES,
  CAN_DOWNLOAD,
  DOWNLOADS_PER_DAY,
  FULFILLMENT_LABEL,
  ORDER_STATUS_LABEL,
  SIGNED_URL_SECONDS,
  SOLD,
  STORE_POLICY,
  STORE_POLICY_VERSION,
  chargeMinor,
  money,
  pickUtm,
  sourceOf,
  type Fulfillment,
  type OrderStatus,
} from "./core";
import {
  ACCESS_LINK_DAYS,
  CONFIRM_LINK_DAYS,
  PAYABLE,
  REF_RE,
  TOKEN_RE,
  accessToken,
  csvCell,
  isFullRefund,
  istDay,
  linkFresh,
  maskEmail,
  newOrderRef,
  nextAttemptAt,
  previewOk,
  randomToken,
  refundedMinor,
  sameHash,
  storeVerdict,
  tokenHash,
  type StoreMode,
} from "./rules";
import { StoreDodoError, createCheckout, dodoPayment, dodoSession, ensureDodoProduct, invoicePdf, refundPayment, storeDodo } from "./dodo";
import { PRIVATE_BUCKET, StorageDown, storeFiles } from "./storage";
import { appBase, audit, bumpStat, productUrl, supportEmailOf, type Actor } from "./products";

/**
 * R1594 store orders: checkout, payment verification, fulfilment, email delivery, downloads and recovery.
 *
 * Money and access follow one rule (rules.ts storeVerdict): an order is paid only when Dodo's own API, read
 * server-to-server with the key of the order's mode, says a payment for THIS order succeeded for exactly this product,
 * currency and amount. Payment (order.status) and delivery (order.fulfillment) are kept apart, so an email that fails
 * never makes a paid order look unpaid. Deliveries are rows the cron sweep retries, so a restart loses nothing.
 */

const isUnique = (e: unknown) => (e as { code?: string })?.code === "P2002";
const idOf = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : null);
const ipHashOf = (ip: string) => (ip ? tokenHash(`${env.AUTH_SECRET}:store-ip:${ip}`).slice(0, 32) : "");
const DAY = 86_400_000;

// ------------------------------------------------------------------ policy

let policyRow: { id: string; version: string } | null = null;

/** The policy row matching the terms text in this build. Changing the wording without a new version still gets its own row. */
export async function currentPolicy(): Promise<{ id: string; version: string }> {
  if (policyRow) return policyRow;
  const body = JSON.stringify(STORE_POLICY);
  const sha = createHash("sha256").update(body).digest("hex");
  const found = await db.productPolicyVersion.findUnique({ where: { version: STORE_POLICY_VERSION } });
  const version = !found || found.sha256 === sha ? STORE_POLICY_VERSION : `${STORE_POLICY_VERSION}+${sha.slice(0, 8)}`;
  const row = await db.productPolicyVersion.upsert({ where: { version }, create: { version, body, sha256: sha }, update: {} });
  policyRow = { id: row.id, version: row.version };
  return policyRow;
}

// ------------------------------------------------------------------ checkout

export const CheckoutInput = z.object({
  slug: z.string().regex(/^[a-z0-9-]{1,60}$/, "That product link isn't right."),
  email: z.string().trim().toLowerCase().max(200).pipe(z.email("Enter a valid email address.")),
  name: z.string().trim().max(80).default(""),
  accept: z.literal(true, { error: "Please accept the purchase terms to continue." }),
  policyVersion: z.string().max(40),
  /** The price the page showed. Only compared with the real one (to catch a price change), never charged. */
  priceMinor: z.number().int().nonnegative(),
  preview: z.string().max(120).optional(),
  utm: z.record(z.string(), z.unknown()).optional(),
  referrer: z.string().max(500).optional(),
});
export type CheckoutInputT = z.infer<typeof CheckoutInput>;

export const returnUrlFor = (ref: string, key: string) => `${appBase()}/store/order/confirmation?o=${encodeURIComponent(ref)}&k=${encodeURIComponent(key)}`;

/**
 * Buy Now: the price comes from the database, never the browser. A pending order (and the buyer's acceptance of the
 * terms, with the policy version) exists before the buyer is sent to Dodo, and the session carries its id.
 */
export async function startCheckout(input: CheckoutInputT, meta: { ip: string; userAgent: string }): Promise<{ url: string; ref: string }> {
  const cfg = await getConfig("store");
  const p = await db.digitalProduct.findUnique({ where: { slug: input.slug } });
  if (!p || p.status === "archived" || p.sellerId) throw new HttpError(404, "This product isn't available any more.", "NOT_FOUND"); // R1597: seller products use /api/marketplace/checkout
  const preview = !!input.preview && previewOk(env.AUTH_SECRET, p.id, input.preview);
  const open = cfg.enabled && p.status === "published";
  if (!open && !(preview && cfg.mode === "test")) throw new HttpError(409, "This product isn't on sale right now.", "NOT_ON_SALE");
  if (!p.currentVersionId) throw new HttpError(409, "This product isn't ready to sell yet.", "NO_FILE");
  if (input.policyVersion !== STORE_POLICY_VERSION) throw new HttpError(409, "The purchase terms were updated. Refresh the page to read them, then try again.", "TERMS_CHANGED");
  const amount = chargeMinor(p);
  if (input.priceMinor !== amount) throw new HttpError(409, `The price is now ${money(amount, p.currency)}. Check it and press the button again.`, "PRICE_CHANGED", { priceMinor: amount });
  if (!rateLimit(`store-checkout:${input.email}`, 6, 10 * 60_000).ok) throw new HttpError(429, "Too many checkouts for this email. Wait a few minutes and try again.", "RATE_LIMITED");

  const c = await storeDodo();
  if (!c.apiKey) throw new HttpError(503, "Checkout is unavailable for a moment. Please try again later.", "NO_DODO");
  let dodoProductId: string;
  try {
    const r = await ensureDodoProduct(c, p, p.currency, amount);
    if (r.created || JSON.stringify(r.map) !== JSON.stringify(JSON.parse(p.dodoProducts || "{}")))
      await db.digitalProduct.update({ where: { id: p.id }, data: { dodoProducts: JSON.stringify(r.map), dodoSyncedAt: new Date(), dodoError: "" } });
    dodoProductId = r.productId;
  } catch (e) {
    console.error("[store] checkout product", (e as Error).message);
    await db.digitalProduct.update({ where: { id: p.id }, data: { dodoError: String((e as Error).message).slice(0, 300) } }).catch(() => {});
    throw new HttpError(502, "We couldn't reach the payment provider. Please try again in a minute.", "DODO");
  }

  const policy = await currentPolicy();
  const key = randomToken();
  const utm = pickUtm(input.utm);
  let order: { id: string; ref: string } | null = null;
  for (let i = 0; i < 4 && !order; i++) {
    try {
      order = await db.$transaction(async (tx) => {
        const o = await tx.digitalProductOrder.create({
          data: {
            ref: newOrderRef(),
            productId: p.id,
            versionId: p.currentVersionId!,
            email: input.email,
            name: input.name,
            currency: p.currency,
            amountMinor: amount,
            listPriceMinor: p.priceMinor,
            dodoProductId,
            mode: c.mode,
            accessHash: tokenHash(key),
            utm: JSON.stringify(utm),
            referrer: (input.referrer ?? "").slice(0, 300),
            ipHash: ipHashOf(meta.ip),
            note: preview && !open ? "Bought from an admin preview link (test mode)." : "",
          },
          select: { id: true, ref: true },
        });
        await tx.productTermsAcceptance.create({ data: { orderId: o.id, policyVersionId: policy.id, email: input.email, ipHash: ipHashOf(meta.ip), userAgent: meta.userAgent.slice(0, 300) } });
        return o;
      });
    } catch (e) {
      if (!isUnique(e) || i === 3) throw e;
    }
  }
  if (!order) throw new HttpError(500, "Something got in the way. Please try again.", "INTERNAL");

  try {
    const s = await createCheckout(c, {
      dodoProductId,
      email: input.email,
      name: input.name,
      currency: p.currency,
      orderId: order.id,
      orderRef: order.ref,
      versionId: p.currentVersionId,
      returnUrl: returnUrlFor(order.ref, key),
      cancelUrl: `${productUrl(p.slug)}?checkout=cancelled`,
    });
    await db.digitalProductOrder.update({ where: { id: order.id }, data: { checkoutSessionId: s.sessionId } });
    await bumpStat(p.id, "checkouts", istDay());
    return { url: s.url, ref: order.ref };
  } catch (e) {
    const msg = e instanceof StoreDodoError ? e.message : String((e as Error)?.message ?? e);
    console.error("[store] checkout session", msg);
    await db.digitalProductOrder.update({ where: { id: order.id }, data: { status: "failed", note: `Checkout did not start: ${msg}`.slice(0, 300) } }).catch(() => {});
    throw new HttpError(502, "We couldn't open the secure payment page. Nothing was charged. Please try again.", "DODO");
  }
}

// ------------------------------------------------------------------ payment verification

export type Applied = { state: "paid" | "already" | "pending" | "failed" | "mismatch" | "ignored"; note: string; orderId?: string };
class Race extends Error {}

/** Only the fields worth keeping. Card details (last four, network, issuer) are never stored. */
function cleanRaw(pay: any): string {
  const keep = {
    payment_id: pay?.payment_id,
    status: pay?.status,
    total_amount: pay?.total_amount,
    tax: pay?.tax,
    currency: pay?.currency,
    settlement_amount: pay?.settlement_amount,
    settlement_currency: pay?.settlement_currency,
    payment_method_type: pay?.payment_method_type,
    refund_status: pay?.refund_status,
    checkout_session_id: pay?.checkout_session_id,
    created_at: pay?.created_at,
    customer: pay?.customer ? { customer_id: pay.customer.customer_id, email: pay.customer.email } : undefined,
    product_cart: pay?.product_cart,
    metadata: pay?.metadata,
    refunds: Array.isArray(pay?.refunds) ? pay.refunds.map((r: any) => ({ refund_id: r?.refund_id, amount: r?.amount, status: r?.status, is_partial: r?.is_partial, created_at: r?.created_at })) : undefined,
    disputes: Array.isArray(pay?.disputes) ? pay.disputes.map((d: any) => ({ dispute_id: d?.dispute_id, dispute_status: d?.dispute_status, amount: d?.amount })) : undefined,
  };
  return JSON.stringify(keep).slice(0, 8000);
}
const intOr = (v: unknown, d: number | null = null) => (Number.isInteger(v) ? (v as number) : d);

async function alert(title: string, body: string, ref?: string) {
  console.warn("[store]", title, body);
  await adminEvent("store_alert", title, body, ref ? `/admin/store/orders?q=${encodeURIComponent(ref)}` : "/admin/store/orders", { groupKey: `${title}:${ref ?? body}` }); // R1623: two orders with the same problem are two alerts
}

/**
 * Judge a Dodo payment (already read from Dodo's API) against an order and, when it pays it, mark the order paid,
 * record the payment, grant the download and queue the email in ONE transaction. Safe to call any number of times
 * from the webhook, the confirmation page and the sweep at once: the conditional update lets exactly one win, and the
 * payment id is unique across orders.
 */
export async function applyPayment(orderId: string, pay: DodoPayment | null, mode: StoreMode, via: "webhook" | "reconcile" | "admin"): Promise<Applied> {
  const o = await db.digitalProductOrder.findUnique({ where: { id: orderId }, include: { product: { select: { title: true } } } });
  if (!o) return { state: "ignored", note: "no such order" };
  const v = storeVerdict(o, pay, mode);
  if (!v.ok) {
    if (v.failed) {
      const to = String(pay?.status) === "cancelled" ? "cancelled" : "failed";
      await db.digitalProductOrder.updateMany({ where: { id: o.id, status: "pending_payment" }, data: { status: to, note: v.reason.slice(0, 300) } });
      return { state: "failed", note: v.reason, orderId: o.id };
    }
    if (v.mismatch) {
      await db.digitalProductOrder.update({ where: { id: o.id }, data: { note: `Payment check failed: ${v.reason}`.slice(0, 300) } });
      await alert("Store payment did not match its order", `${o.ref}: ${v.reason}. Nothing was delivered. Check it in Dodo.`, o.ref);
      return { state: "mismatch", note: v.reason, orderId: o.id };
    }
    return { state: v.pending ? "pending" : "ignored", note: v.reason, orderId: o.id };
  }
  if (o.paymentId === v.paymentId) return { state: "already", note: "already paid by this payment", orderId: o.id };
  if (o.paymentId) {
    await alert("A store order was paid twice", `${o.ref} was already paid by ${o.paymentId}; payment ${v.paymentId} also succeeded. Refund the second one in Dodo.`, o.ref);
    return { state: "mismatch", note: "second payment for a paid order", orderId: o.id };
  }
  const other = await db.digitalProductOrder.findUnique({ where: { paymentId: v.paymentId }, select: { ref: true } });
  if (other) return { state: "mismatch", note: `payment already fulfilled ${other.ref}`, orderId: o.id };
  if (!(PAYABLE as readonly string[]).includes(o.status)) return { state: "ignored", note: `order is ${o.status}`, orderId: o.id };

  const to = v.email || o.email;
  const entId = `ent_${randomBytes(12).toString("hex")}`;
  const issuedAt = new Date();
  const p = pay as Record<string, any>;
  let deliveryId: string;
  try {
    deliveryId = await db.$transaction(async (tx) => {
      const n = await tx.digitalProductOrder.updateMany({
        where: { id: o.id, paymentId: null, status: { in: [...PAYABLE] } },
        data: { status: "paid", paymentId: v.paymentId, paidAt: new Date(), paidEmail: v.email, fulfillment: "queued", note: v.email && v.email !== o.email ? `Dodo confirmed ${v.email}; the checkout form said ${o.email}. Delivered to the Dodo email.`.slice(0, 300) : o.note },
      });
      if (n.count !== 1) throw new Race();
      await tx.digitalProductPayment.create({
        data: {
          orderId: o.id,
          provider: "dodo",
          mode,
          providerPaymentId: v.paymentId,
          status: "succeeded",
          amountMinor: Number(p.total_amount),
          taxMinor: v.taxMinor,
          currency: o.currency,
          settlementMinor: intOr(p.settlement_amount),
          settlementCurrency: typeof p.settlement_currency === "string" ? p.settlement_currency.slice(0, 8) : "",
          method: v.method,
          customerEmail: v.email,
          verifiedVia: via,
          raw: cleanRaw(pay),
        },
      });
      await tx.digitalProductEntitlement.create({ data: { id: entId, orderId: o.id, productId: o.productId, versionId: o.versionId, email: to, tokenHash: tokenHash(accessToken(env.AUTH_SECRET, entId, issuedAt)), tokenIssuedAt: issuedAt } });
      const d = await tx.digitalProductEmailDelivery.create({ data: { orderId: o.id, kind: "purchase", to } });
      return d.id;
    });
  } catch (e) {
    if (e instanceof Race || isUnique(e)) return { state: "already", note: "another check paid it first", orderId: o.id };
    throw e;
  }
  await adminEvent("store_sale", `Store sale: ${o.product.title}`, `${money(o.amountMinor, o.currency)} · ${o.ref}${mode === "test" ? " · test mode" : ""}`, `/admin/store/orders?q=${o.ref}`);
  // Send now rather than wait for the next sweep; the sweep retries if this one fails or the server stops.
  void deliver(deliveryId).catch((e) => console.warn("[store] deliver", (e as Error).message));
  return { state: "paid", note: `paid via ${via}`, orderId: o.id };
}

/** Refund state from Dodo's payment record. Full refunds end access; partial ones (a goodwill credit) keep it. */
async function applyRefund(o: { id: string; ref: string; amountMinor: number; status: string; currency: string }, pay: DodoPayment, event?: any): Promise<Applied> {
  const done = refundedMinor(pay) || (intOr(event?.amount, 0) as number);
  const full = isFullRefund(pay, o.amountMinor, event?.is_partial);
  const status: OrderStatus = full ? "refunded" : "partially_refunded";
  const keepLost = o.status === "dispute_lost";
  await db.$transaction([
    db.digitalProductOrder.update({ where: { id: o.id }, data: { ...(keepLost ? {} : { status }), refundedAt: new Date() } }),
    db.digitalProductPayment.updateMany({ where: { orderId: o.id, providerPaymentId: String(pay.payment_id) }, data: { status, refundedMinor: full ? Math.max(done, o.amountMinor) : done, raw: cleanRaw(pay) } }),
    ...(full ? [db.digitalProductEntitlement.updateMany({ where: { orderId: o.id }, data: { status: "revoked", reason: "Refunded" } })] : []),
  ]);
  await adminEvent("store_refund", `Store refund: ${o.ref}`, `${full ? "Full" : "Partial"} refund of ${money(done || o.amountMinor, o.currency)}.${full ? " Download access ended." : ""}`, `/admin/store/orders?q=${o.ref}`);
  return { state: "paid", note: full ? "full refund: access revoked" : "partial refund: access kept", orderId: o.id };
}

async function applyDispute(o: { id: string; ref: string; status: string }, action: "dispute_open" | "dispute_won" | "dispute_lost", paymentId: string): Promise<Applied> {
  if (action === "dispute_open") {
    if (!(SOLD as readonly string[]).includes(o.status)) return { state: "ignored", note: `order is ${o.status}`, orderId: o.id };
    await db.$transaction([
      db.digitalProductOrder.update({ where: { id: o.id }, data: { status: "disputed" } }),
      db.digitalProductPayment.updateMany({ where: { orderId: o.id, providerPaymentId: paymentId }, data: { status: "disputed" } }),
      db.digitalProductEntitlement.updateMany({ where: { orderId: o.id, status: "active" }, data: { status: "suspended", reason: "Payment dispute open" } }),
    ]);
    await alert("Store payment disputed", `${o.ref}: the buyer's bank opened a dispute. Downloads are paused until it closes. Answer it in Dodo.`, o.ref);
    return { state: "paid", note: "dispute opened: access suspended", orderId: o.id };
  }
  if (action === "dispute_won") {
    if (o.status !== "disputed") return { state: "ignored", note: `order is ${o.status}`, orderId: o.id };
    const pay = await db.digitalProductPayment.findFirst({ where: { orderId: o.id, providerPaymentId: paymentId }, select: { refundedMinor: true } });
    await db.$transaction([
      db.digitalProductOrder.update({ where: { id: o.id }, data: { status: pay?.refundedMinor ? "partially_refunded" : "paid" } }),
      db.digitalProductPayment.updateMany({ where: { orderId: o.id, providerPaymentId: paymentId }, data: { status: "dispute_won" } }),
      db.digitalProductEntitlement.updateMany({ where: { orderId: o.id, status: "suspended" }, data: { status: "active", reason: "" } }),
    ]);
    return { state: "paid", note: "dispute closed in our favour: access restored", orderId: o.id };
  }
  await db.$transaction([
    db.digitalProductOrder.update({ where: { id: o.id }, data: { status: "dispute_lost" } }),
    db.digitalProductPayment.updateMany({ where: { orderId: o.id, providerPaymentId: paymentId }, data: { status: "dispute_lost" } }),
    db.digitalProductEntitlement.updateMany({ where: { orderId: o.id }, data: { status: "revoked", reason: "Payment dispute lost" } }),
  ]);
  await alert("Store dispute lost", `${o.ref}: the dispute closed against us. Download access ended.`, o.ref);
  return { state: "paid", note: "dispute lost: access revoked", orderId: o.id };
}

/**
 * One verified store webhook. The body only says which payment to look at: what Dodo's API returns for it decides.
 * Payments that are not store orders (subscriptions on the same Dodo account) are ignored here, and the subscription
 * webhook ignores store payments, so neither side can switch the other on.
 */
export async function storeWebhook(event: string, data: any, mode: StoreMode): Promise<{ status: "processed" | "ignored" | "mismatch"; paymentId: string | null; note: string }> {
  const action = dodoEventAction(event);
  if (action === "ignore") return { status: "ignored", paymentId: null, note: "event not used" };
  const pid = idOf(data?.payment_id);
  if (!pid) return { status: "ignored", paymentId: null, note: "no payment id" };
  const c = await storeDodo(mode);
  const metaId = idOf(data?.metadata?.storeOrderId);
  let order = metaId ? await db.digitalProductOrder.findUnique({ where: { id: metaId } }) : null;
  order ??= await db.digitalProductOrder.findUnique({ where: { paymentId: pid } });
  let pay: DodoPayment | null = null;
  // Refund and dispute payloads may not carry the checkout metadata; the payment record does.
  if (!order && action !== "paid" && action !== "failed") {
    pay = await dodoPayment(c, pid);
    const oid = idOf(pay?.metadata?.storeOrderId);
    order = oid ? await db.digitalProductOrder.findUnique({ where: { id: oid } }) : null;
  }
  if (!order) return { status: "ignored", paymentId: null, note: "not a store order" };
  if (order.mode !== mode) return { status: "mismatch", paymentId: order.id, note: `the order is ${order.mode} mode, the event came signed for ${mode}` };
  pay ??= await dodoPayment(c, pid);
  if (!pay) return { status: "mismatch", paymentId: order.id, note: "Dodo has no such payment" };
  if (action === "paid" || action === "failed") {
    const r = await applyPayment(order.id, pay, mode, "webhook");
    return { status: r.state === "mismatch" ? "mismatch" : r.state === "ignored" ? "ignored" : "processed", paymentId: order.id, note: r.note };
  }
  if (order.paymentId !== pid) return { status: "ignored", paymentId: order.id, note: "event is for a payment that did not fulfil this order" };
  const r = action === "refund" ? await applyRefund(order, pay, data) : await applyDispute(order, action, pid);
  return { status: r.state === "ignored" ? "ignored" : "processed", paymentId: order.id, note: r.note };
}

// ------------------------------------------------------------------ reconcile (delayed or lost webhooks)

const lastCheck = new Map<string, number>();

/**
 * Ask Dodo about a pending order: its checkout session, then the payment behind it, judged by the same rule as the
 * webhook. Gives up (expired) only well after the session itself expired; a payment that still succeeds later
 * (slow UPI, 3-D Secure) pays the order then.
 */
export async function reconcileOrder(orderId: string, force = false): Promise<void> {
  const o = await db.digitalProductOrder.findUnique({ where: { id: orderId } });
  if (!o || o.status !== "pending_payment" || o.provider !== "dodo") return; // R1597
  if (!force && Date.now() - (lastCheck.get(o.id) ?? 0) < 6_000) return;
  lastCheck.set(o.id, Date.now());
  if (lastCheck.size > 5000) lastCheck.clear();
  const age = Date.now() - o.createdAt.getTime();
  if (!o.checkoutSessionId) {
    if (age > 30 * 60_000) await db.digitalProductOrder.updateMany({ where: { id: o.id, status: "pending_payment" }, data: { status: "expired" } });
    return;
  }
  const c = await storeDodo(o.mode as StoreMode);
  if (!c.apiKey) return;
  await db.digitalProductOrder.update({ where: { id: o.id }, data: { updatedAt: new Date() } });
  const s = await dodoSession(c, o.checkoutSessionId);
  if (s?.paymentId) {
    await applyPayment(o.id, await dodoPayment(c, s.paymentId), c.mode, "reconcile");
    return;
  }
  const gone = s ? (s.expiresAt ? Date.parse(s.expiresAt) < Date.now() - 15 * 60_000 : age > 3 * 3_600_000) : age > 30 * 60_000;
  if (gone) await db.digitalProductOrder.updateMany({ where: { id: o.id, status: "pending_payment" }, data: { status: "expired" } });
}

// ------------------------------------------------------------------ email delivery

type DeliveryKind = "purchase" | "resend" | "recovery" | "new_link";

/** Rotates the access link: every earlier emailed link stops working at once. */
async function rotateLink(entitlementId: string) {
  const at = new Date();
  await db.digitalProductEntitlement.update({ where: { id: entitlementId }, data: { tokenIssuedAt: at, tokenHash: tokenHash(accessToken(env.AUTH_SECRET, entitlementId, at)) } });
}

/** Queue one more email for a paid order. Resends keep the current link unless it is close to expiring. */
async function queueDelivery(orderId: string, kind: DeliveryKind, requestedBy: string, o: { to?: string; rotate?: boolean } = {}): Promise<string> {
  const e = await db.digitalProductEntitlement.findUnique({ where: { orderId } });
  if (!e) throw new HttpError(409, "This order has no download yet.", "NOT_PAID");
  if (o.rotate || !linkFresh(e.tokenIssuedAt, ACCESS_LINK_DAYS - 3)) await rotateLink(e.id);
  const d = await db.digitalProductEmailDelivery.create({ data: { orderId, kind, to: o.to ?? e.email, requestedBy } });
  await db.digitalProductOrder.updateMany({ where: { id: orderId, fulfillment: { not: "sent" } }, data: { fulfillment: "queued" } });
  return d.id;
}

/**
 * Sends one queued delivery. The PDF rides along when it is small enough; the button always opens the buyer's private
 * download page. The link token is rebuilt from the entitlement (never stored), and blanked out of the Outbox copy.
 */
export async function deliver(id: string): Promise<"sent" | "retry" | "gave_up" | "skipped"> {
  const now = new Date();
  const claim = await db.digitalProductEmailDelivery.updateMany({ where: { id, status: { in: ["queued", "failed"] }, nextAt: { lte: now } }, data: { status: "sending" } });
  if (claim.count !== 1) return "skipped";
  const d = await db.digitalProductEmailDelivery.findUnique({ where: { id }, include: { order: { include: { product: { select: { title: true } }, entitlement: { include: { version: true } } } } } });
  if (!d) return "skipped";
  const o = d.order;
  const e = o.entitlement;
  if (!e || e.status !== "active" || !(CAN_DOWNLOAD as readonly string[]).includes(o.status)) {
    await db.digitalProductEmailDelivery.update({ where: { id }, data: { status: "gave_up", error: "Download access ended before this email went out." } });
    return "gave_up";
  }
  const cfg = await getConfig("store");
  const token = accessToken(env.AUTH_SECRET, e.id, e.tokenIssuedAt);
  const url = `${appBase()}/store/access/${token}`;
  let file: Buffer | null = null;
  if (e.version.sizeBytes <= ATTACH_MAX_BYTES) {
    try {
      const b = await storeFiles().get(PRIVATE_BUCKET, e.version.fileKey);
      if (b) file = Buffer.from(b);
      else await alert("A sold PDF is missing from storage", `${o.ref}: ${e.version.fileName} (version ${e.version.version}) could not be read. The email went out with the link only.`, o.ref);
    } catch {
      /* storage down: send the link now; the download page works once storage is back */
    }
  }
  const days = Math.max(1, ACCESS_LINK_DAYS - Math.floor((Date.now() - e.tokenIssuedAt.getTime()) / DAY));
  const kind = (["purchase", "resend", "recovery", "new_link"].includes(d.kind) ? d.kind : "resend") as DeliveryKind;
  const html = templates.storeDelivery({ name: o.name, product: o.product.title, amount: money(o.amountMinor, o.currency), ref: o.ref, url, attached: !!file, supportEmail: supportEmailOf(cfg), kind, days });
  const subject = kind === "new_link" ? `Your new download link for ${o.product.title}` : `Your purchase is ready! Download ${o.product.title}`;
  let r: { ok: boolean; status: string; error?: string; id: string; providerId?: string };
  try {
    r = await sendEmail({
      to: d.to,
      subject,
      html,
      kind: "store",
      attachments: file ? [{ filename: e.version.fileName, content: file }] : undefined,
      idempotencyKey: `store-delivery:${d.id}:${file ? "a" : "l"}`,
      redact: [token],
    });
  } catch (err) {
    r = { ok: false, status: "failed", error: String((err as Error)?.message ?? err), id: "" };
  }
  // A mocked send (no email provider) only counts outside production; on the live site it is a failure to retry.
  const delivered = r.status === "sent" || (r.status === "mocked" && env.NODE_ENV !== "production");
  if (delivered) {
    await db.$transaction([
      db.digitalProductEmailDelivery.update({ where: { id }, data: { status: "sent", attempts: { increment: 1 }, sentAt: new Date(), attached: !!file, emailLogId: r.id, providerId: r.providerId ?? "", error: "" } }),
      db.digitalProductOrder.update({ where: { id: o.id }, data: { fulfillment: "sent" } }),
    ]);
    return "sent";
  }
  const attempts = d.attempts + 1;
  const next = nextAttemptAt(attempts);
  const error = (r.error || (r.status === "mocked" ? "No email provider is set up (Admin > Integrations > Email)." : r.status)).slice(0, 300);
  await db.digitalProductEmailDelivery.update({ where: { id }, data: { status: next ? "failed" : "gave_up", attempts, nextAt: next ?? new Date(), error, emailLogId: r.id } });
  if (!next) {
    await db.digitalProductOrder.updateMany({ where: { id: o.id, fulfillment: { not: "sent" } }, data: { fulfillment: "failed" } });
    await alert("Store email could not be delivered", `${o.ref} to ${d.to}: ${error}. Use Resend or New link in Orders once fixed.`, o.ref);
    return "gave_up";
  }
  return "retry";
}

/**
 * The cron sweep's store step: due deliveries, stuck sends, pending orders whose webhook may be late or lost.
 * Bounded per run so one minute's work stays small on the shared instance.
 */
export async function storeSweep(): Promise<{ sent: number; retry: number; gaveUp: number; reconciled: number }> {
  const out = { sent: 0, retry: 0, gaveUp: 0, reconciled: 0 };
  await db.digitalProductEmailDelivery.updateMany({ where: { status: "sending", updatedAt: { lt: new Date(Date.now() - 10 * 60_000) } }, data: { status: "failed", error: "The send was interrupted; retrying." } });
  const due = await db.digitalProductEmailDelivery.findMany({ where: { status: { in: ["queued", "failed"] }, nextAt: { lte: new Date() } }, orderBy: { nextAt: "asc" }, take: 8, select: { id: true } });
  for (const d of due) {
    const r = await deliver(d.id).catch((e) => (console.warn("[store] sweep deliver", (e as Error).message), "retry" as const));
    if (r === "sent") out.sent++;
    else if (r === "retry") out.retry++;
    else if (r === "gave_up") out.gaveUp++;
  }
  const pending = await db.digitalProductOrder.findMany({
    where: { provider: "dodo", status: "pending_payment", updatedAt: { lt: new Date(Date.now() - 3 * 60_000) }, createdAt: { gt: new Date(Date.now() - 7 * DAY) } },
    orderBy: { updatedAt: "asc" },
    take: 5,
    select: { id: true },
  });
  for (const o of pending) {
    await reconcileOrder(o.id, true).catch((e) => console.warn("[store] sweep reconcile", (e as Error).message));
    out.reconciled++;
  }
  await db.digitalProductOrder.updateMany({ where: { provider: "dodo", status: "pending_payment", createdAt: { lt: new Date(Date.now() - 7 * DAY) } }, data: { status: "expired" } });
  return out;
}

// ------------------------------------------------------------------ the buyer's side

export type BuyerOrder = {
  ref: string;
  state: "processing" | "paid" | "failed" | "cancelled" | "expired" | "refunded" | "disputed";
  statusLabel: string;
  product: { title: string; slug: string; coverUrl: string; url: string };
  amount: string;
  email: string;
  delivery: { status: Fulfillment; label: string; sentAt: string | null; error: string };
  canDownload: boolean;
  canResend: boolean;
  receipt: boolean;
  paidAt: string | null;
  createdAt: string;
  supportEmail: string;
  mode: string;
  downloadsLeft: number;
};

const stateOf = (s: string): BuyerOrder["state"] =>
  s === "pending_payment" ? "processing" : s === "paid" || s === "partially_refunded" ? "paid" : s === "refunded" ? "refunded" : s === "disputed" || s === "dispute_lost" ? "disputed" : s === "cancelled" ? "cancelled" : s === "expired" ? "expired" : "failed";

/** R1597 a seller's product lives at /store/<handle>/<listing slug>; /store/<slug> is Outlly's own products only. */
async function sellerProductUrl(productId: string): Promise<string | null> {
  const l = await db.marketplaceListing.findUnique({ where: { productId }, select: { slug: true, sellerId: true } });
  const s = l ? await db.sellerProfile.findUnique({ where: { id: l.sellerId }, select: { handle: true } }) : null;
  return l && s ? `${appBase()}/store/${s.handle}/${l.slug}` : null;
}

async function loadBuyer(ref: string, key: string) {
  if (!REF_RE.test(ref) || !TOKEN_RE.test(key)) return null;
  const o = await db.digitalProductOrder.findUnique({ where: { ref }, include: { product: { select: { title: true, slug: true, coverUrl: true } }, entitlement: true, deliveries: { orderBy: { createdAt: "desc" }, take: 1 } } });
  if (!o || !sameHash(o.accessHash, tokenHash(key))) return null;
  return o;
}

/** The confirmation page's own link may download for a week after payment; after that the emailed link is the way. */
const confirmOpen = (paidAt: Date | null) => !!paidAt && linkFresh(paidAt, CONFIRM_LINK_DAYS);

async function downloadsToday(entitlementId: string) {
  return db.digitalProductDownload.count({ where: { entitlementId, outcome: "ok", createdAt: { gte: new Date(Date.now() - DAY) } } });
}

/** What the confirmation page shows. A pending order is checked with Dodo first, so a late webhook never strands a buyer. */
export async function buyerOrder(ref: string, key: string): Promise<BuyerOrder | null> {
  let o = await loadBuyer(ref, key);
  if (!o) return null;
  if (o.status === "pending_payment") {
    // R1597: a marketplace order is paid by Razorpay; its payment is read back here when the buyer's verify was lost.
    if (o.provider === "razorpay") await import("../marketplace/orders").then((m) => m.reconcileMarketplaceOrder(o!.id)).catch((e) => console.warn("[store] mp reconcile", (e as Error).message));
    else await reconcileOrder(o.id).catch((e) => console.warn("[store] reconcile", (e as Error).message));
    o = (await loadBuyer(ref, key))!;
  }
  const cfg = await getConfig("store");
  const url = (o.sellerId && (await sellerProductUrl(o.productId))) || productUrl(o.product.slug);
  const ent = o.entitlement;
  const live = !!ent && ent.status === "active" && (CAN_DOWNLOAD as readonly string[]).includes(o.status);
  const last = o.deliveries[0];
  const used = ent ? await downloadsToday(ent.id) : 0;
  return {
    ref: o.ref,
    state: stateOf(o.status),
    statusLabel: ORDER_STATUS_LABEL[o.status as OrderStatus] ?? o.status,
    product: { title: o.product.title, slug: o.product.slug, coverUrl: o.product.coverUrl, url },
    amount: money(o.amountMinor, o.currency),
    email: maskEmail(ent?.email || o.paidEmail || o.email),
    delivery: { status: o.fulfillment as Fulfillment, label: FULFILLMENT_LABEL[o.fulfillment as Fulfillment] ?? o.fulfillment, sentAt: last?.sentAt?.toISOString() ?? null, error: last?.status === "gave_up" ? "We couldn't deliver the email." : "" },
    canDownload: live && confirmOpen(o.paidAt),
    canResend: live,
    receipt: !!o.paymentId && o.provider === "dodo",
    paidAt: o.paidAt?.toISOString() ?? null,
    createdAt: o.createdAt.toISOString(),
    supportEmail: supportEmailOf(cfg),
    mode: o.mode,
    downloadsLeft: Math.max(0, DOWNLOADS_PER_DAY - used),
  };
}

/** "Resend email" on the confirmation page: three an hour per order, to the address the purchase is under. */
export async function buyerResend(ref: string, key: string): Promise<{ to: string }> {
  const o = await loadBuyer(ref, key);
  if (!o) throw new HttpError(404, "We couldn't find that order.", "NOT_FOUND");
  if (!o.entitlement || o.entitlement.status !== "active" || !(CAN_DOWNLOAD as readonly string[]).includes(o.status)) throw new HttpError(409, "This order has no download to send.", "NO_ACCESS");
  if (!rateLimit(`store-resend:${o.id}`, 3, 3_600_000).ok) throw new HttpError(429, "We've sent it a few times already. Check your spam folder, or wait an hour and try again.", "RATE_LIMITED");
  const id = await queueDelivery(o.id, "resend", "buyer");
  void deliver(id).catch(() => {});
  return { to: maskEmail(o.entitlement.email) };
}

/**
 * Lost the email: a purchase is found again by proving the inbox, never by showing anything on screen. The answer is
 * the same whether or not the email bought anything.
 */
export async function recoverPurchases(email: string, ip: string): Promise<void> {
  const e = email.trim().toLowerCase();
  if (!rateLimit(`store-recover:${e}`, 3, 3_600_000).ok || !rateLimit(`store-recover-ip:${ip}`, 10, 3_600_000).ok) return;
  const ents = await db.digitalProductEntitlement.findMany({
    where: { status: "active", order: { status: { in: [...CAN_DOWNLOAD] } }, OR: [{ email: e }, { order: { email: e } }, { order: { paidEmail: e } }] },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { orderId: true },
  });
  for (const x of ents) {
    const id = await queueDelivery(x.orderId, "recovery", "buyer");
    void deliver(id).catch(() => {});
  }
}

/** The buyer's private download page (the emailed link). Old links (rotated away) find nothing. */
export async function accessByToken(token: string) {
  if (!TOKEN_RE.test(token)) return null;
  const e = await db.digitalProductEntitlement.findUnique({ where: { tokenHash: tokenHash(token) }, include: { version: true, order: { include: { product: { select: { title: true, slug: true, coverUrl: true, subtitle: true } } } } } });
  if (!e) return null;
  const cfg = await getConfig("store");
  const active = e.status === "active" && (CAN_DOWNLOAD as readonly string[]).includes(e.order.status);
  return {
    ref: e.order.ref,
    title: e.order.product.title,
    subtitle: e.order.product.subtitle,
    coverUrl: e.order.product.coverUrl,
    productUrl: productUrl(e.order.product.slug),
    fileName: e.version.fileName,
    sizeBytes: e.version.sizeBytes,
    pageCount: e.version.pageCount,
    version: e.version.version,
    amount: money(e.order.amountMinor, e.order.currency),
    paidAt: e.order.paidAt?.toISOString() ?? null,
    email: maskEmail(e.email),
    fresh: linkFresh(e.tokenIssuedAt, ACCESS_LINK_DAYS),
    active,
    reason: e.status === "suspended" ? "Downloads are paused while a payment dispute is open." : !active ? "This purchase no longer includes download access (it was refunded or reversed)." : "",
    downloadsLeft: Math.max(0, DOWNLOADS_PER_DAY - (await downloadsToday(e.id))),
    supportEmail: supportEmailOf(cfg),
  };
}

type Meta = { ip: string; userAgent: string };

/**
 * Every download passes here: the purchase still grants access, the daily limit, then a signed storage link that
 * lives SIGNED_URL_SECONDS for the exact version bought. Every attempt is logged, allowed or not.
 */
async function grantDownload(entitlementId: string, meta: Meta): Promise<string> {
  const e = await db.digitalProductEntitlement.findUnique({ where: { id: entitlementId }, include: { order: { select: { status: true, ref: true } }, version: true } });
  if (!e) throw new HttpError(404, "We couldn't find that purchase.", "NOT_FOUND");
  const log = (outcome: string) => db.digitalProductDownload.create({ data: { entitlementId: e.id, outcome, ipHash: ipHashOf(meta.ip), userAgent: meta.userAgent.slice(0, 200) } }).catch(() => {});
  if (e.status !== "active" || !(CAN_DOWNLOAD as readonly string[]).includes(e.order.status)) {
    await log("inactive");
    throw new HttpError(403, e.status === "suspended" ? "Downloads are paused while a payment dispute is open." : "This purchase no longer includes download access. Contact support with your order reference.", "NO_ACCESS");
  }
  if ((await downloadsToday(e.id)) >= DOWNLOADS_PER_DAY) {
    await log("limited");
    throw new HttpError(429, `This purchase was downloaded ${DOWNLOADS_PER_DAY} times in the last 24 hours. Please try again later, or contact support.`, "LIMIT");
  }
  let url: string;
  try {
    url = await storeFiles().signedUrl(PRIVATE_BUCKET, e.version.fileKey, SIGNED_URL_SECONDS, e.version.fileName);
  } catch (err) {
    if (err instanceof StorageDown) {
      await log("error");
      throw new HttpError(503, "Downloads are briefly unavailable. Please try again in a few minutes.", "STORAGE_DOWN");
    }
    await log("missing");
    await alert("A sold PDF could not be downloaded", `${e.order.ref}: ${e.version.fileName} (version ${e.version.version}): ${String((err as Error).message).slice(0, 150)}`, e.order.ref);
    throw new HttpError(404, "We couldn't fetch your file just now. Our team has been told and will email you.", "FILE_MISSING");
  }
  await log("ok");
  await db.digitalProductEntitlement.update({ where: { id: e.id }, data: { downloads: { increment: 1 }, lastDownloadAt: new Date() } });
  return url;
}

export async function downloadByToken(token: string, meta: Meta): Promise<string> {
  if (!TOKEN_RE.test(token)) throw new HttpError(404, "That download link isn't right.", "NOT_FOUND");
  const e = await db.digitalProductEntitlement.findUnique({ where: { tokenHash: tokenHash(token) }, select: { id: true, tokenIssuedAt: true } });
  if (!e) throw new HttpError(404, "This download link was replaced by a newer one, or isn't right. Get a fresh link at outlly.com/store/recover.", "NOT_FOUND");
  if (!linkFresh(e.tokenIssuedAt, ACCESS_LINK_DAYS)) throw new HttpError(410, "This download link has expired. Get a fresh one at outlly.com/store/recover.", "EXPIRED");
  return grantDownload(e.id, meta);
}

export async function downloadByOrder(ref: string, key: string, meta: Meta): Promise<string> {
  const o = await loadBuyer(ref, key);
  if (!o?.entitlement) throw new HttpError(404, "We couldn't find a paid order there.", "NOT_FOUND");
  if (!confirmOpen(o.paidAt)) throw new HttpError(410, "This page's download has expired. Use the link in your email, or get a fresh one at outlly.com/store/recover.", "EXPIRED");
  return grantDownload(o.entitlement.id, meta);
}

/** Dodo's tax invoice for the order, for the buyer holding the order link. */
export async function buyerReceipt(ref: string, key: string): Promise<{ pdf: Buffer; ref: string }> {
  const o = await loadBuyer(ref, key);
  if (!o?.paymentId || o.provider !== "dodo") throw new HttpError(404, "There's no receipt for this order yet.", "NOT_FOUND"); // R1597: Dodo invoices only
  const pdf = await invoicePdf(await storeDodo(o.mode as StoreMode), o.paymentId);
  if (!pdf) throw new HttpError(404, "The receipt isn't ready yet. Dodo Payments also emails it to you.", "NOT_READY");
  return { pdf, ref: o.ref };
}

// ------------------------------------------------------------------ admin

const STATUS_GROUPS: Record<string, string[]> = {
  paid: ["paid", "partially_refunded"],
  pending: ["pending_payment"],
  failed: ["failed", "cancelled", "expired"],
  refunded: ["refunded", "partially_refunded"],
  disputed: ["disputed", "dispute_lost"],
};
export const ORDER_FILTERS = ["all", "paid", "pending", "failed", "refunded", "disputed", "delivery_failed"] as const;

export type OrderFilter = { q?: string; status?: string; productId?: string; mode?: string; page?: number };

async function whereOf(f: OrderFilter) {
  const mode = f.mode === "test" || f.mode === "live" ? f.mode : (await getConfig("store")).mode;
  const q = (f.q ?? "").trim().slice(0, 120);
  return {
    mode,
    provider: "dodo", // R1597
    ...(f.productId ? { productId: f.productId } : {}),
    ...(f.status === "delivery_failed" ? { fulfillment: "failed" } : f.status && STATUS_GROUPS[f.status] ? { status: { in: STATUS_GROUPS[f.status] } } : {}),
    ...(q ? { OR: [{ ref: q.toUpperCase() }, { email: { contains: q.toLowerCase() } }, { paidEmail: { contains: q.toLowerCase() } }, { paymentId: q }, { checkoutSessionId: q }] } : {}),
  };
}

export type AdminOrderRow = {
  id: string;
  ref: string;
  email: string;
  name: string;
  product: string;
  productId: string;
  amount: string;
  amountMinor: number;
  currency: string;
  status: string;
  statusLabel: string;
  fulfillment: string;
  fulfillmentLabel: string;
  downloads: number;
  createdAt: string;
  paidAt: string | null;
  mode: string;
  source: string;
};

type RowIn = { id: string; ref: string; email: string; paidEmail: string; name: string; productId: string; amountMinor: number; currency: string; status: string; fulfillment: string; createdAt: Date; paidAt: Date | null; mode: string; utm: string; product: { title: string }; entitlement: { email: string; downloads: number } | null };

function rowOf(o: RowIn): AdminOrderRow {
  let source = "direct";
  try {
    source = sourceOf(JSON.parse(o.utm || "{}"));
  } catch {
    /* keep direct */
  }
  return {
    id: o.id,
    ref: o.ref,
    email: o.entitlement?.email || o.paidEmail || o.email,
    name: o.name,
    product: o.product.title,
    productId: o.productId,
    amount: money(o.amountMinor, o.currency),
    amountMinor: o.amountMinor,
    currency: o.currency,
    status: o.status,
    statusLabel: ORDER_STATUS_LABEL[o.status as OrderStatus] ?? o.status,
    fulfillment: o.fulfillment,
    fulfillmentLabel: FULFILLMENT_LABEL[o.fulfillment as Fulfillment] ?? o.fulfillment,
    downloads: o.entitlement?.downloads ?? 0,
    createdAt: o.createdAt.toISOString(),
    paidAt: o.paidAt?.toISOString() ?? null,
    mode: o.mode,
    source,
  };
}

export async function listOrders(f: OrderFilter): Promise<{ rows: AdminOrderRow[]; total: number; page: number; pages: number; mode: string }> {
  const where = await whereOf(f);
  const page = Math.max(1, Math.min(500, Math.floor(f.page ?? 1)));
  const [total, rows] = await Promise.all([
    db.digitalProductOrder.count({ where }),
    db.digitalProductOrder.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * 50, take: 50, include: { product: { select: { title: true } }, entitlement: { select: { email: true, downloads: true } } } }),
  ]);
  return { rows: rows.map(rowOf), total, page, pages: Math.max(1, Math.ceil(total / 50)), mode: where.mode };
}

/** The orders table as CSV (up to 5,000 rows, filters applied). No card data exists to export. */
export async function ordersCsv(f: OrderFilter): Promise<string> {
  const where = await whereOf(f);
  const rows = await db.digitalProductOrder.findMany({ where, orderBy: { createdAt: "desc" }, take: 5000, include: { product: { select: { title: true } }, entitlement: { select: { email: true, downloads: true } }, payments: { select: { taxMinor: true, refundedMinor: true, method: true } } } });
  const head = ["Order reference", "Created (UTC)", "Paid (UTC)", "Email", "Name", "Product", "Currency", "Amount", "Tax", "Refunded", "Payment status", "Delivery", "Downloads", "Payment id", "Method", "Source", "Mode"];
  const dec = (minor: number | null | undefined) => (minor === null || minor === undefined ? "" : (minor / 100).toFixed(2));
  const lines = rows.map((o) => {
    const r = rowOf(o);
    const pay = o.payments[0];
    return [r.ref, r.createdAt, r.paidAt ?? "", r.email, r.name, r.product, r.currency, dec(o.amountMinor), dec(pay?.taxMinor), dec(pay?.refundedMinor), r.statusLabel, r.fulfillmentLabel, r.downloads, o.paymentId ?? "", pay?.method ?? "", r.source, r.mode].map(csvCell).join(",");
  });
  return [head.map(csvCell).join(","), ...lines].join("\r\n") + "\r\n";
}

export async function orderDetail(id: string) {
  const o = await db.digitalProductOrder.findUnique({
    where: { id },
    include: {
      product: { select: { title: true, slug: true } },
      payments: { orderBy: { createdAt: "asc" } },
      entitlement: { include: { version: { select: { version: true, fileName: true } }, downloadLogs: { orderBy: { createdAt: "desc" }, take: 20 } } },
      deliveries: { orderBy: { createdAt: "desc" }, take: 20 },
      acceptance: { include: { policy: { select: { version: true } } } },
    },
  });
  if (!o || o.provider !== "dodo") throw new HttpError(404, "That order doesn't exist.", "NOT_FOUND"); // R1597
  const events = await db.gatewayEvent.findMany({ where: { provider: "dodo_store", OR: [{ paymentId: o.id }, ...(o.paymentId ? [{ entityId: o.paymentId }] : [])] }, orderBy: { createdAt: "desc" }, take: 30 });
  const ent = o.entitlement;
  return {
    ...rowOf(o),
    paidEmail: o.paidEmail,
    typedEmail: o.email,
    note: o.note,
    listPrice: money(o.listPriceMinor, o.currency),
    paymentId: o.paymentId,
    checkoutSessionId: o.checkoutSessionId,
    dodoProductId: o.dodoProductId,
    utm: o.utm,
    referrer: o.referrer,
    refundedAt: o.refundedAt?.toISOString() ?? null,
    productSlug: o.product.slug,
    payments: o.payments.map((p) => ({ id: p.id, providerPaymentId: p.providerPaymentId, status: p.status, amount: money(p.amountMinor, p.currency), tax: p.taxMinor === null ? null : money(p.taxMinor, p.currency), refunded: money(p.refundedMinor, p.currency), method: p.method, verifiedVia: p.verifiedVia, createdAt: p.createdAt.toISOString() })),
    entitlement: ent ? { status: ent.status, reason: ent.reason, version: ent.version.version, fileName: ent.version.fileName, downloads: ent.downloads, lastDownloadAt: ent.lastDownloadAt?.toISOString() ?? null, linkIssuedAt: ent.tokenIssuedAt.toISOString(), linkFresh: linkFresh(ent.tokenIssuedAt, ACCESS_LINK_DAYS) } : null,
    downloadLog: (ent?.downloadLogs ?? []).map((d) => ({ outcome: d.outcome, at: d.createdAt.toISOString() })),
    deliveries: o.deliveries.map((d) => ({ id: d.id, kind: d.kind, to: d.to, status: d.status, attempts: d.attempts, attached: d.attached, error: d.error, requestedBy: d.requestedBy, createdAt: d.createdAt.toISOString(), sentAt: d.sentAt?.toISOString() ?? null })),
    acceptance: o.acceptance ? { version: o.acceptance.policy.version, acceptedAt: o.acceptance.acceptedAt.toISOString() } : null,
    events: events.map((e) => ({ event: e.event, status: e.status, note: e.note, at: e.createdAt.toISOString() })),
  };
}
export type AdminOrderDetail = Awaited<ReturnType<typeof orderDetail>>;

async function orderRow(id: string) {
  const o = await db.digitalProductOrder.findUnique({ where: { id }, include: { entitlement: true } });
  if (!o || o.provider !== "dodo") throw new HttpError(404, "That order doesn't exist.", "NOT_FOUND");
  return o;
}

const SENT_WORD = { sent: "Email sent.", retry: "The email didn't go out yet; it will retry automatically.", gave_up: "The email could not be sent.", skipped: "The email is already on its way." } as const;

export async function adminResend(id: string, by: Actor): Promise<string> {
  const o = await orderRow(id);
  if (!o.entitlement || o.entitlement.status !== "active") throw new HttpError(409, "This order has no active download to send.", "NO_ACCESS");
  const d = await queueDelivery(o.id, "resend", by.login);
  await audit(by, "store.order.resend", "digital_order", o.id, { delivery: d }, undefined, o.entitlement.email);
  return SENT_WORD[await deliver(d)];
}

/** A fresh link (every older one stops working), optionally to a corrected email address. */
export async function adminNewLink(id: string, by: Actor, email?: string): Promise<string> {
  const o = await orderRow(id);
  if (!o.entitlement) throw new HttpError(409, "This order has no download yet.", "NOT_PAID");
  if (o.entitlement.status !== "active") throw new HttpError(409, "Download access for this order has ended.", "NO_ACCESS");
  const was = o.entitlement.email;
  const to = (email ?? "").trim().toLowerCase() || was;
  if (to !== was) {
    if (!z.email().safeParse(to).success) throw new HttpError(400, "Enter a valid email address.", "VALIDATION");
    await db.digitalProductEntitlement.update({ where: { id: o.entitlement.id }, data: { email: to } });
    await db.digitalProductOrder.update({ where: { id: o.id }, data: { note: `Delivery email changed from ${was} to ${to} by ${by.login}.`.slice(0, 300) } });
  }
  const d = await queueDelivery(o.id, "new_link", by.login, { rotate: true, to });
  await audit(by, to !== was ? "store.order.change_email" : "store.order.new_link", "digital_order", o.id, { to }, { to: was }, was);
  return SENT_WORD[await deliver(d)];
}

/** Ask Dodo again: a pending order's payment, or a paid order's refund state. */
export async function adminCheck(id: string, by: Actor): Promise<string> {
  const o = await orderRow(id);
  await audit(by, "store.order.check", "digital_order", o.id);
  if (o.status === "pending_payment") {
    await reconcileOrder(o.id, true);
    const after = await db.digitalProductOrder.findUnique({ where: { id }, select: { status: true } });
    const s = (after?.status ?? o.status) as OrderStatus;
    return `Checked with Dodo: ${ORDER_STATUS_LABEL[s] ?? s}.`;
  }
  if (!o.paymentId) return "There is no payment to check.";
  const pay = await dodoPayment(await storeDodo(o.mode as StoreMode), o.paymentId);
  if (!pay) return "Dodo has no record of this payment in this mode.";
  if (refundedMinor(pay) > 0 && !["refunded", "dispute_lost"].includes(o.status)) await applyRefund(o, pay);
  return `Dodo says the payment ${String(pay.status)}${pay.refund_status ? ` (refund: ${String(pay.refund_status)})` : ""}.`;
}

/** A full refund through Dodo (merchant of record: Dodo returns the money and emails the buyer). Access ends with it. */
export async function adminRefund(id: string, reason: string, by: Actor): Promise<string> {
  const o = await orderRow(id);
  if (!o.paymentId || !(SOLD as readonly string[]).includes(o.status)) throw new HttpError(409, "Only paid orders can be refunded.", "NOT_PAID");
  const c = await storeDodo(o.mode as StoreMode);
  let refundId: string;
  try {
    refundId = await refundPayment(c, o.paymentId, reason, o.id);
  } catch (e) {
    throw new HttpError(502, `Dodo Payments: ${(e as Error).message}`, "DODO");
  }
  await audit(by, "store.order.refund", "digital_order", o.id, { refundId, reason }, undefined, o.entitlement?.email ?? o.email);
  const pay = await dodoPayment(c, o.paymentId).catch(() => null);
  if (pay && refundedMinor(pay) > 0) await applyRefund(o, pay);
  return `Refund ${refundId} requested. Dodo returns the money and emails the buyer; access ends when Dodo confirms it.`;
}

// ------------------------------------------------------------------ metrics

const EVER_PAID = ["paid", "partially_refunded", "refunded", "disputed", "dispute_lost"];

export type StoreMetrics = {
  mode: string;
  days: number;
  money: { currency: string; gross: string; refunds: string; disputesLost: string; tax: string; net: string }[];
  sales: number;
  pending: number;
  failed: number;
  refunds: number;
  disputes: number;
  views: number;
  checkouts: number;
  conversion: number | null;
  email: { sent: number; failed: number; rate: number | null };
  downloads: number;
  products: { id: string; title: string; slug: string; status: string; views: number; checkouts: number; sales: number; revenue: string; conversion: number | null }[];
};

/**
 * The sales dashboard for the last `days` days in one store mode. Gross is everything charged (tax inclusive); net
 * takes off refunds, lost disputes and the tax on the money kept. Dodo's own fees are not known here.
 */
export async function storeMetrics(days = 30, modeIn?: StoreMode): Promise<StoreMetrics> {
  const mode = modeIn ?? (await getConfig("store")).mode;
  const d = Math.max(1, Math.min(365, Math.floor(days)));
  const since = new Date(Date.now() - d * DAY);
  const [byStatus, pays, deliveries, downloads, stats, perProduct, products] = await Promise.all([
    db.digitalProductOrder.groupBy({ by: ["status", "currency"], where: { mode, provider: "dodo", createdAt: { gte: since } }, _count: { _all: true }, _sum: { amountMinor: true } }),
    db.digitalProductPayment.findMany({ where: { mode, provider: "dodo", createdAt: { gte: since } }, select: { currency: true, amountMinor: true, taxMinor: true, refundedMinor: true, order: { select: { status: true } } } }),
    db.digitalProductEmailDelivery.groupBy({ by: ["status"], where: { createdAt: { gte: since }, order: { mode, provider: "dodo" } }, _count: { _all: true } }),
    db.digitalProductDownload.count({ where: { outcome: "ok", createdAt: { gte: since }, entitlement: { order: { mode, provider: "dodo" } } } }),
    db.digitalProductStat.groupBy({ by: ["productId"], where: { day: { gte: istDay(since) } }, _sum: { views: true, checkouts: true } }),
    db.digitalProductOrder.groupBy({ by: ["productId", "currency"], where: { mode, provider: "dodo", createdAt: { gte: since }, status: { in: [...SOLD] } }, _count: { _all: true }, _sum: { amountMinor: true } }),
    db.digitalProduct.findMany({ where: { status: { not: "archived" }, sellerId: null }, select: { id: true, title: true, slug: true, status: true }, orderBy: { updatedAt: "desc" }, take: 100 }),
  ]);
  const count = (statuses: readonly string[]) => byStatus.filter((r) => statuses.includes(r.status)).reduce((s, r) => s + r._count._all, 0);
  const currencies = [...new Set(byStatus.filter((r) => EVER_PAID.includes(r.status)).map((r) => r.currency))];
  const moneyRows = currencies.map((cur) => {
    const gross = byStatus.filter((r) => r.currency === cur && EVER_PAID.includes(r.status)).reduce((s, r) => s + (r._sum.amountMinor ?? 0), 0);
    const lost = byStatus.filter((r) => r.currency === cur && r.status === "dispute_lost").reduce((s, r) => s + (r._sum.amountMinor ?? 0), 0);
    const mine = pays.filter((x) => x.currency === cur);
    const refunds = mine.reduce((s, x) => s + x.refundedMinor, 0);
    // Tax is only owed on money kept: a refund returns its share of the tax, and a lost dispute returns all of it.
    const tax = mine.reduce((s, x) => (x.order.status === "dispute_lost" || !x.amountMinor ? s : s + Math.round(((x.taxMinor ?? 0) * Math.max(0, x.amountMinor - x.refundedMinor)) / x.amountMinor)), 0);
    const net = Math.max(0, gross - refunds - lost - tax);
    return { currency: cur, gross: money(gross, cur), refunds: money(refunds, cur), disputesLost: money(lost, cur), tax: money(tax, cur), net: money(net, cur) };
  });
  const sent = deliveries.filter((x) => x.status === "sent").reduce((s, x) => s + x._count._all, 0);
  const bad = deliveries.filter((x) => x.status === "gave_up").reduce((s, x) => s + x._count._all, 0);
  const views = stats.reduce((s, r) => s + (r._sum.views ?? 0), 0);
  const checkouts = stats.reduce((s, r) => s + (r._sum.checkouts ?? 0), 0);
  const sales = count(SOLD);
  return {
    mode,
    days: d,
    money: moneyRows,
    sales,
    pending: count(["pending_payment"]),
    failed: count(["failed", "cancelled", "expired"]),
    refunds: count(["refunded", "partially_refunded"]),
    disputes: count(["disputed", "dispute_lost"]),
    views,
    checkouts,
    conversion: views ? sales / views : null,
    email: { sent, failed: bad, rate: sent + bad ? sent / (sent + bad) : null },
    downloads,
    products: products.map((p) => {
      const st = stats.find((s) => s.productId === p.id);
      const rows = perProduct.filter((r) => r.productId === p.id);
      const n = rows.reduce((s, r) => s + r._count._all, 0);
      const v = st?._sum.views ?? 0;
      return { id: p.id, title: p.title, slug: p.slug, status: p.status, views: v, checkouts: st?._sum.checkouts ?? 0, sales: n, revenue: rows.map((r) => money(r._sum.amountMinor ?? 0, r.currency)).join(" + ") || "-", conversion: v ? n / v : null };
    }),
  };
}
