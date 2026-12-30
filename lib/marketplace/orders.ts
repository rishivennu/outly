/**
 * R1597 marketplace orders: Razorpay checkout, payment verification read back from the API, the one transaction
 * that marks an order paid with its split and ledger lines, refunds and disputes. The browser's handler response and
 * every webhook body are hints: only the payment Razorpay's API returns, judged by core.verdict, pays an order.
 */
import "server-only";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { db } from "../db";
import { env } from "../env";
import { HttpError } from "../http";
import { adminEvent } from "../admin/route";
import { rateLimit } from "../rate-limit";
import { chargeMinor, money, pickUtm } from "../store/core";
import { PAYABLE, accessToken, istDay, newOrderRef, randomToken, tokenHash } from "../store/rules";
import { currentPolicy, deliver, returnUrlFor } from "../store/orders";
import { bumpStat, type Actor } from "../store/products";
import { MP_CURRENCY, MP_PROVIDER, TRANSFERS_OFF_NOTE, checkoutSignatureOk, disputeLabel, payableOf, payoutLabel, saleLines, sellerFeeOf, sellerReady, sellerShareOf, split, verdict, type LedgerLineView, type MpOrderDetail, type MpOrderView, type Page, type RzpPayment, type SplitView } from "./core";
import { keysFor, marketplaceState, mpAudit } from "./sellers";
import { RzpError, rzp, type RzpDispute } from "./razorpay";
import { holdOneTransfer, ledger, mpAlert, releaseTransfer, reverseShare, sendTransfer, transferView } from "./transfers";

const isUnique = (e: unknown) => (e as { code?: string })?.code === "P2002";
const ipHashOf = (ip: string) => (ip ? tokenHash(`${env.AUTH_SECRET}:store-ip:${ip}`).slice(0, 32) : "");
const idOf = (v: unknown, prefix: string) => (typeof v === "string" && v.startsWith(prefix) && /^[A-Za-z0-9_]{6,60}$/.test(v) ? v : null);
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const SOLD = ["paid", "partially_refunded", "disputed"];
const EVER_PAID = ["paid", "partially_refunded", "refunded", "disputed", "dispute_lost"];
class Race extends Error {}

export const MpCheckoutInput = z.object({
  productId: z.string().min(1).max(40),
  email: z.string().trim().toLowerCase().email().max(200),
  name: z.string().trim().max(120).default(""),
  shownMinor: z.number().int().positive(),
  accept: z.literal(true),
  utm: z.record(z.string(), z.unknown()).optional(),
  referrer: z.string().max(500).optional(),
});
export type MpCheckoutInputT = z.infer<typeof MpCheckoutInput>;

/** Everything Checkout.js needs; the key id is public. */
export type MpCheckoutStart = {
  ref: string;
  accessKey: string;
  confirmUrl: string;
  options: { key: string; order_id: string; amount: number; currency: string; name: string; description: string; prefill: { email: string; name: string }; notes: { mpOrderId: string } };
};

export type MpApplied = { state: "paid" | "already" | "pending" | "failed" | "mismatch" | "ignored"; note: string; orderId?: string };

export const MpVerifyInput = z.object({
  ref: z.string().min(1).max(20),
  razorpay_order_id: z.string().min(1).max(40),
  razorpay_payment_id: z.string().min(1).max(40),
  razorpay_signature: z.string().min(1).max(200),
});
export type MpVerifyInputT = z.infer<typeof MpVerifyInput>;

// ------------------------------------------------------------------ checkout

/**
 * On sale = seller product, published, listing approved, seller ready, checkout gate on. The price comes from the
 * database; a pending order with the buyer's terms acceptance exists before the Razorpay order is made.
 */
export async function startMarketplaceCheckout(input: MpCheckoutInputT, meta: { ip: string; userAgent: string }): Promise<MpCheckoutStart> {
  const st = await marketplaceState();
  if (!st.gate.checkout) throw new HttpError(503, "Checkout isn't open yet.", "CHECKOUT_OFF");
  const p = await db.digitalProduct.findUnique({ where: { id: input.productId } });
  const listing = p?.sellerId ? await db.marketplaceListing.findUnique({ where: { productId: p.id } }) : null;
  if (!p || !p.sellerId || p.status !== "published" || !listing || listing.moderation !== "approved" || listing.sellerId !== p.sellerId) throw new HttpError(404, "This product isn't available.", "NOT_FOUND");
  const seller = await db.sellerProfile.findUnique({ where: { id: p.sellerId } });
  if (!seller || !sellerReady(seller)) throw new HttpError(409, "This seller can't take orders right now.", "SELLER_NOT_READY");
  if (!p.currentVersionId || p.currency !== MP_CURRENCY) throw new HttpError(409, "This product isn't ready to sell yet.", "NO_FILE");
  const amount = chargeMinor(p);
  if (amount < st.cfg.minPriceMinor || amount > st.cfg.maxPriceMinor) throw new HttpError(409, "This product isn't on sale right now.", "NOT_ON_SALE");
  if (input.shownMinor !== amount) throw new HttpError(409, `The price is now ${money(amount, p.currency)}. Check it and press the button again.`, "PRICE_CHANGED", { priceMinor: amount });
  if (!rateLimit(`mp-checkout:${input.email}`, 6, 10 * 60_000).ok) throw new HttpError(429, "Too many checkouts for this email. Wait a few minutes and try again.", "RATE_LIMITED");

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
            dodoProductId: "",
            provider: MP_PROVIDER,
            sellerId: seller.id,
            mode: st.cfg.mode,
            accessHash: tokenHash(key),
            utm: JSON.stringify(utm),
            referrer: (input.referrer ?? "").slice(0, 300),
            ipHash: ipHashOf(meta.ip),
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

  let rzpOrderId: string;
  try {
    const r = await rzp(st.keys).createOrder({ amount, currency: MP_CURRENCY, receipt: order.ref, notes: { mpOrderId: order.id } });
    if (!r?.id || r.amount !== amount) throw new RzpError("Razorpay answered with a different order", 0, "BAD_ORDER");
    rzpOrderId = r.id;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    await db.digitalProductOrder.update({ where: { id: order.id }, data: { status: "failed", note: `Checkout did not start: ${msg}`.slice(0, 300) } }).catch(() => {});
    throw new HttpError(502, "We couldn't open the secure payment window. Nothing was charged. Please try again.", "RAZORPAY");
  }
  await db.digitalProductOrder.update({ where: { id: order.id }, data: { rzpOrderId } });
  await bumpStat(p.id, "checkouts", istDay());
  return {
    ref: order.ref,
    accessKey: key,
    confirmUrl: returnUrlFor(order.ref, key),
    options: {
      key: st.keys.keyId,
      order_id: rzpOrderId,
      amount,
      currency: MP_CURRENCY,
      name: `Outlly · ${seller.displayName || seller.handle}`.slice(0, 60),
      description: p.title.slice(0, 250),
      prefill: { email: input.email, name: input.name },
      notes: { mpOrderId: order.id },
    },
  };
}

// ------------------------------------------------------------------ payment

function cleanRaw(p: RzpPayment & Record<string, any>): string {
  const keep = { id: p.id, status: p.status, amount: p.amount, currency: p.currency, order_id: p.order_id, method: p.method, fee: p.fee, tax: p.tax, amount_refunded: p.amount_refunded, refund_status: p.refund_status, captured: p.captured, created_at: p.created_at, notes: p.notes };
  return JSON.stringify(keep).slice(0, 4000);
}

/** India's s.194-O style exemption: the seller's gross this financial year (from 1 April IST) stays under the limit. */
async function tdsExempt(sellerId: string, grossMinor: number, limit: number): Promise<boolean> {
  const ist = new Date(Date.now() + 330 * 60_000);
  const y = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  const from = new Date(Date.UTC(y, 3, 1) - 330 * 60_000);
  const r = await db.marketplaceSplit.aggregate({ where: { sellerId, createdAt: { gte: from } }, _sum: { grossMinor: true } });
  return (r._sum.grossMinor ?? 0) + grossMinor <= limit;
}

/**
 * Judge a payment read from Razorpay against an order; when it pays it, mark the order paid with its payment,
 * download, email, split and ledger lines in ONE transaction. Any number of callers at once: one wins.
 */
export async function applyMpPayment(orderId: string, pay: RzpPayment | null, via: "checkout" | "webhook" | "reconcile"): Promise<MpApplied> {
  const o = await db.digitalProductOrder.findUnique({ where: { id: orderId }, include: { product: { select: { title: true } } } });
  if (!o || o.provider !== MP_PROVIDER || !o.sellerId) return { state: "ignored", note: "not a marketplace order" };
  const v = verdict({ id: o.id, rzpOrderId: o.rzpOrderId, amountMinor: o.amountMinor, currency: o.currency }, pay);
  if (!v.ok) {
    if (v.kind === "failed") {
      await db.digitalProductOrder.updateMany({ where: { id: o.id, status: "pending_payment" }, data: { status: "failed", note: v.reason } });
      return { state: "failed", note: v.reason, orderId: o.id };
    }
    if (v.kind === "mismatch") {
      await db.digitalProductOrder.update({ where: { id: o.id }, data: { note: `Payment check failed: ${v.reason}`.slice(0, 300) } });
      await mpAlert("Marketplace payment did not match its order", `${o.ref}: ${v.reason}. Nothing was delivered. Check it in Razorpay.`, o.ref);
      return { state: "mismatch", note: v.reason, orderId: o.id };
    }
    return { state: "pending", note: v.reason, orderId: o.id };
  }
  if (o.paymentId === v.paymentId) return { state: "already", note: "already paid by this payment", orderId: o.id };
  if (o.paymentId) {
    await mpAlert("A marketplace order was paid twice", `${o.ref} was already paid by ${o.paymentId}; payment ${v.paymentId} also captured. Refund the second one in Razorpay.`, o.ref);
    return { state: "mismatch", note: "second payment for a paid order", orderId: o.id };
  }
  if (!(PAYABLE as readonly string[]).includes(o.status)) return { state: "ignored", note: `order is ${o.status}`, orderId: o.id };

  const st = await marketplaceState();
  const seller = await db.sellerProfile.findUniqueOrThrow({ where: { id: o.sellerId } });
  const exempt = st.cfg.tax.applyTds ? await tdsExempt(seller.id, o.amountMinor, st.cfg.tax.tdsExemptMinor) : true;
  const s = split({ grossMinor: o.amountMinor, cfg: st.cfg, seller, tdsExempt: exempt });
  const p = pay as RzpPayment & Record<string, any>;
  const email = typeof p.email === "string" ? p.email.toLowerCase().slice(0, 200) : "";
  const entId = `ent_${randomBytes(12).toString("hex")}`;
  const issuedAt = new Date();
  let deliveryId: string;
  try {
    deliveryId = await db.$transaction(async (tx) => {
      const n = await tx.digitalProductOrder.updateMany({ where: { id: o.id, paymentId: null, status: { in: [...PAYABLE] } }, data: { status: "paid", paymentId: v.paymentId, paidAt: new Date(), paidEmail: email, fulfillment: "queued" } });
      if (n.count !== 1) throw new Race();
      await tx.digitalProductPayment.create({
        data: { orderId: o.id, provider: MP_PROVIDER, mode: o.mode, providerPaymentId: v.paymentId, status: "succeeded", amountMinor: p.amount, currency: o.currency, method: typeof p.method === "string" ? p.method.slice(0, 30) : "", customerEmail: email, verifiedVia: via, raw: cleanRaw(p) },
      });
      await tx.digitalProductEntitlement.create({ data: { id: entId, orderId: o.id, productId: o.productId, versionId: o.versionId, email: o.email, tokenHash: tokenHash(accessToken(env.AUTH_SECRET, entId, issuedAt)), tokenIssuedAt: issuedAt } });
      const d = await tx.digitalProductEmailDelivery.create({ data: { orderId: o.id, kind: "purchase", to: o.email } });
      await tx.marketplaceSplit.create({
        data: { orderId: o.id, sellerId: seller.id, grossMinor: s.grossMinor, commissionBps: s.commissionBps, commissionMinor: s.commissionMinor, gstOnCommissionMinor: s.gstOnCommissionMinor, tdsBps: s.tdsBps, tdsMinor: s.tdsMinor, tcsBps: s.tcsBps, tcsMinor: s.tcsMinor, sellerNetMinor: s.sellerNetMinor, feeBearer: s.feeBearer, gatewayFeeMinor: v.fee, gatewayTaxMinor: v.tax, configVersion: s.configVersion },
      });
      for (const l of saleLines(s)) await tx.marketplaceLedgerLine.create({ data: { sellerId: seller.id, orderId: o.id, kind: l.kind, amountMinor: l.amountMinor, ref: o.id } });
      return d.id;
    });
  } catch (e) {
    if (e instanceof Race || isUnique(e)) return { state: "already", note: "another check paid it first", orderId: o.id };
    throw e;
  }
  await adminEvent("store_sale", `Marketplace sale: ${o.product.title}`, `${money(o.amountMinor, o.currency)} · ${o.ref} · @${seller.handle}${o.mode === "test" ? " · test mode" : ""}`, `/admin/marketplace/orders?q=${o.ref}`);
  await deliver(deliveryId).catch((e) => console.warn("[marketplace] deliver", (e as Error).message));
  await sendTransfer(o.id).catch((e) => console.warn("[marketplace] transfer", (e as Error).message));
  await import("../notify-moments").then((m) => m.saleMade(seller.userId, { id: o.id, title: o.product.title, amount: money(o.amountMinor, o.currency), test: o.mode === "test" })).catch(() => {}); // R1623
  return { state: "paid", note: `paid via ${via}`, orderId: o.id };
}

/** The Checkout.js handler's answer: signature first, then the payment read back from Razorpay decides. */
/** No gate check: an order only exists if checkout was on, and a payment already taken must still be honoured. */
export async function verifyMarketplacePayment(input: MpVerifyInputT): Promise<MpApplied> {
  const o = await db.digitalProductOrder.findUnique({ where: { ref: input.ref } });
  if (!o || o.provider !== MP_PROVIDER) throw new HttpError(404, "We couldn't find that order.", "NOT_FOUND");
  if (!o.rzpOrderId || o.rzpOrderId !== input.razorpay_order_id) throw new HttpError(400, "That payment is for a different order.", "MISMATCH");
  const keys = await keysFor(o.mode);
  if (!checkoutSignatureOk(keys.keySecret, o.rzpOrderId, input.razorpay_payment_id, input.razorpay_signature)) throw new HttpError(400, "We couldn't verify that payment.", "BAD_SIGNATURE");
  if (o.paymentId === input.razorpay_payment_id) return { state: "already", note: "already paid by this payment", orderId: o.id };
  let pay: RzpPayment;
  try {
    pay = await rzp(keys).fetchPayment(input.razorpay_payment_id);
  } catch (e) {
    if (e instanceof RzpError && !e.unknown) return { state: "mismatch", note: e.message, orderId: o.id };
    return { state: "pending", note: "Razorpay did not answer; the order is checked again shortly", orderId: o.id };
  }
  return applyMpPayment(o.id, pay, "checkout");
}

/** A pending order whose answer may have been lost: Razorpay's list of the order's payments says. */
export async function reconcileMarketplaceOrder(orderId: string): Promise<MpApplied> {
  const o = await db.digitalProductOrder.findUnique({ where: { id: orderId } });
  if (!o || o.provider !== MP_PROVIDER || !o.rzpOrderId || o.status !== "pending_payment") return { state: "ignored", note: "nothing to check" };
  await db.digitalProductOrder.update({ where: { id: o.id }, data: { updatedAt: new Date() } });
  const api = rzp(await keysFor(o.mode));
  const items = (await api.orderPayments(o.rzpOrderId))?.items ?? [];
  const paid = items.find((p) => p.status === "captured");
  if (paid?.id) return applyMpPayment(o.id, await api.fetchPayment(paid.id), "reconcile");
  return { state: "pending", note: `${items.length} attempts, none captured`, orderId: o.id };
}

// ------------------------------------------------------------------ refunds

/** Refund and dispute shares come out of what the seller is paid, so a gateway fee they bore stays borne by them. */
const base = (sp: Parameters<typeof payableOf>[0] & { grossMinor: number }) => ({ grossMinor: sp.grossMinor, sellerNetMinor: payableOf(sp) });

type ORow = Awaited<ReturnType<typeof db.digitalProductOrder.findUniqueOrThrow>>;

/** Refund state from the payment Razorpay returns: status, buyer access and the seller's share of it, once. */
async function applyRefundState(o: ORow, pay: RzpPayment, refundId: string | null, opt: { reversed?: boolean } = {}): Promise<MpApplied> {
  const row = await db.digitalProductPayment.findFirst({ where: { orderId: o.id, provider: MP_PROVIDER, providerPaymentId: pay.id } });
  if (!row) return { state: "ignored", note: "payment did not fulfil this order", orderId: o.id };
  const total = Math.min(o.amountMinor, typeof pay.amount_refunded === "number" ? pay.amount_refunded : 0);
  if (total <= row.refundedMinor) return { state: "already", note: "refund already recorded", orderId: o.id };
  const full = total >= o.amountMinor;
  const status = full ? "refunded" : "partially_refunded";
  const n = await db.digitalProductPayment.updateMany({ where: { id: row.id, refundedMinor: row.refundedMinor }, data: { refundedMinor: total, status, raw: cleanRaw(pay as any) } });
  if (n.count !== 1) return { state: "already", note: "another check recorded it", orderId: o.id };
  await db.$transaction([
    db.digitalProductOrder.update({ where: { id: o.id }, data: { ...(o.status === "dispute_lost" ? {} : { status }), refundedAt: new Date() } }),
    ...(full ? [db.digitalProductEntitlement.updateMany({ where: { orderId: o.id }, data: { status: "revoked", reason: "Refunded" } })] : []),
  ]);
  const sp = await db.marketplaceSplit.findUnique({ where: { orderId: o.id } });
  if (sp && o.sellerId) {
    const ref = refundId ?? `refund:${o.id}:${total}`;
    await ledger({ sellerId: o.sellerId, orderId: o.id, kind: "refund", amountMinor: -(sellerShareOf(total, base(sp)) - sellerShareOf(row.refundedMinor, base(sp))), ref, note: full ? "Full refund" : "Partial refund" });
    // A refund made in the Razorpay dashboard reaches us only here: take the seller's share back now. An admin
    // refund already reversed it before refunding (opt.reversed), so it is never asked for twice.
    if (!opt.reversed) await reverseShare(o.id, sellerShareOf(total, base(sp)), ref, "refund");
  }
  await adminEvent("store_refund", `Marketplace refund: ${o.ref}`, `${full ? "Full" : "Partial"} refund, ${money(total, o.currency)} in total.${full ? " Download access ended." : ""}`, `/admin/marketplace/orders?q=${o.ref}`);
  return { state: "paid", note: full ? "full refund: access revoked" : "partial refund: access kept", orderId: o.id };
}

/**
 * The seller's share comes back first (reversal), then the buyer is refunded. A reversal Razorpay refuses becomes
 * seller debt; the refund still goes out. A retry never reverses or refunds the same paise twice.
 */
export async function adminMarketplaceRefund(actor: Actor, orderId: string, o: { amountMinor?: number; reason: string }): Promise<string> {
  const order = await db.digitalProductOrder.findUnique({ where: { id: orderId } });
  if (!order || order.provider !== MP_PROVIDER) throw new HttpError(404, "That order doesn't exist.", "NOT_FOUND");
  if (!order.paymentId || !["paid", "partially_refunded"].includes(order.status)) throw new HttpError(409, `This order is ${order.status}; it can't be refunded.`, "NOT_REFUNDABLE");
  const why = o.reason.trim().slice(0, 300);
  if (!why) throw new HttpError(400, "Give a reason.", "VALIDATION");
  const row = await db.digitalProductPayment.findFirstOrThrow({ where: { orderId, provider: MP_PROVIDER, providerPaymentId: order.paymentId } });
  const left = order.amountMinor - row.refundedMinor;
  const amount = o.amountMinor ?? left;
  if (!Number.isInteger(amount) || amount <= 0 || amount > left) throw new HttpError(400, `Refund between 1 and ${left} paise.`, "VALIDATION");
  const target = row.refundedMinor + amount;
  const sp = await db.marketplaceSplit.findUnique({ where: { orderId } });
  const ref = `refund:${orderId}:${target}`;
  const keys = await keysFor(order.mode);
  let rev = { reversedMinor: 0, debtMinor: 0 };
  if (sp) rev = await reverseShare(orderId, sellerShareOf(target, base(sp)), ref, "refund");
  let refundId: string;
  try {
    refundId = (await rzp(keys).refund(order.paymentId, { amount, notes: { mpOrderId: orderId, reason: why.slice(0, 200) } }, `mp-refund-${orderId}-${row.refundedMinor}-${amount}`)).id;
  } catch (e) {
    await mpAudit(actor, "marketplace.order.refund_failed", "marketplace_order", orderId, { amount, error: (e as Error).message, ...rev });
    throw e instanceof RzpError ? new HttpError(502, `Razorpay: ${e.message}`, "RAZORPAY") : e;
  }
  const fresh = await db.digitalProductOrder.findUniqueOrThrow({ where: { id: orderId } });
  await applyRefundState(fresh, await rzp(keys).fetchPayment(order.paymentId), ref, { reversed: true });
  await mpAudit(actor, "marketplace.order.refund", "marketplace_order", orderId, { amount, refundId, reason: why, ...rev }, { status: order.status, refundedMinor: row.refundedMinor });
  const tail = rev.debtMinor ? ` The seller's balance had already settled, so ${money(rev.debtMinor, order.currency)} is recorded as seller debt.` : rev.reversedMinor ? ` ${money(rev.reversedMinor, order.currency)} was taken back from the seller's transfer.` : "";
  return `Refunded ${money(amount, order.currency)}.${tail}`;
}

// ------------------------------------------------------------------ disputes

async function applyDispute(o: ORow, d: RzpDispute): Promise<MpApplied> {
  const data = { orderId: o.id, paymentId: d.payment_id, phase: (d.phase ?? "").slice(0, 40), amountMinor: d.amount, respondBy: d.respond_by ? new Date(d.respond_by * 1000) : null, status: d.status, raw: JSON.stringify(d).slice(0, 4000) };
  await db.marketplaceDispute.upsert({ where: { rzpDisputeId: d.id }, create: { rzpDisputeId: d.id, ...data }, update: data });
  const tr = await db.marketplaceTransfer.findUnique({ where: { orderId: o.id } });
  if (["open", "under_review", "action_required"].includes(d.status)) {
    if (!SOLD.includes(o.status) || o.status === "disputed") return { state: "ignored", note: `order is ${o.status}`, orderId: o.id };
    await db.$transaction([
      db.digitalProductOrder.update({ where: { id: o.id }, data: { status: "disputed" } }),
      db.digitalProductPayment.updateMany({ where: { orderId: o.id, providerPaymentId: d.payment_id }, data: { status: "disputed" } }),
      db.digitalProductEntitlement.updateMany({ where: { orderId: o.id, status: "active" }, data: { status: "suspended", reason: "Payment dispute open" } }),
    ]);
    if (tr) await holdOneTransfer(tr).catch((e) => console.warn("[marketplace] dispute hold", (e as Error).message));
    await mpAlert("Marketplace payment disputed", `${o.ref}: the buyer's bank opened a dispute. Downloads and the seller's transfer are on hold. Answer it in Razorpay.`, o.ref);
    return { state: "paid", note: "dispute opened: access suspended, transfer held", orderId: o.id };
  }
  if (d.status === "won") {
    if (o.status !== "disputed") return { state: "ignored", note: `order is ${o.status}`, orderId: o.id };
    const pay = await db.digitalProductPayment.findFirst({ where: { orderId: o.id, providerPaymentId: d.payment_id }, select: { refundedMinor: true } });
    await db.$transaction([
      db.digitalProductOrder.update({ where: { id: o.id }, data: { status: pay?.refundedMinor ? "partially_refunded" : "paid" } }),
      db.digitalProductPayment.updateMany({ where: { orderId: o.id, providerPaymentId: d.payment_id }, data: { status: "dispute_won" } }),
      db.digitalProductEntitlement.updateMany({ where: { orderId: o.id, status: "suspended" }, data: { status: "active", reason: "" } }),
    ]);
    if (tr) await releaseTransfer(tr).catch((e) => console.warn("[marketplace] dispute release", (e as Error).message));
    else await sendTransfer(o.id).catch(() => null);
    return { state: "paid", note: "dispute won: access restored, transfer released", orderId: o.id };
  }
  if (!["lost", "closed"].includes(d.status)) return { state: "ignored", note: `dispute ${d.status}`, orderId: o.id };
  if (o.status === "dispute_lost") return { state: "already", note: "dispute already lost", orderId: o.id };
  await db.$transaction([
    db.digitalProductOrder.update({ where: { id: o.id }, data: { status: "dispute_lost" } }),
    db.digitalProductPayment.updateMany({ where: { orderId: o.id, providerPaymentId: d.payment_id }, data: { status: "dispute_lost" } }),
    db.digitalProductEntitlement.updateMany({ where: { orderId: o.id }, data: { status: "revoked", reason: "Payment dispute lost" } }),
  ]);
  const sp = await db.marketplaceSplit.findUnique({ where: { orderId: o.id } });
  if (sp && o.sellerId) {
    const pay = await db.digitalProductPayment.findFirst({ where: { orderId: o.id, providerPaymentId: d.payment_id }, select: { refundedMinor: true } });
    const refunded = pay?.refundedMinor ?? 0;
    // A chargeback is counted on top of refunds already made, capped at the sale: Razorpay disputes the captured
    // amount, so an overlap with an earlier partial refund costs the seller at most their whole share.
    const lost = Math.min(o.amountMinor, refunded + d.amount);
    await ledger({ sellerId: o.sellerId, orderId: o.id, kind: "dispute", amountMinor: -(sellerShareOf(lost, base(sp)) - sellerShareOf(refunded, base(sp))), ref: d.id, note: `Dispute ${disputeLabel(d.status).toLowerCase()}` });
    await reverseShare(o.id, sellerShareOf(lost, base(sp)), d.id, "dispute");
  }
  await mpAlert("Marketplace dispute lost", `${o.ref}: the dispute closed against us. Download access ended and the seller's share was taken back.`, o.ref);
  return { state: "paid", note: "dispute lost: access revoked", orderId: o.id };
}

// ------------------------------------------------------------------ webhook

const PAYMENT_EVENTS = ["payment.captured", "payment.failed", "order.paid"];
export const isOrderEvent = (e: string) => PAYMENT_EVENTS.includes(e) || e.startsWith("refund.") || e.startsWith("payment.dispute.");

/**
 * Payment, refund and dispute events. Orders that are not marketplace orders (subscription payments on the same
 * Razorpay account) are ignored, and the billing webhook ignores marketplace orders, so neither can switch the other.
 */
export async function paymentWebhook(event: string, ev: any, mode: string): Promise<{ status: "processed" | "ignored" | "mismatch"; paymentId: string | null; note: string }> {
  const p = ev?.payload ?? {};
  const pe = p.payment?.entity ?? {};
  const rzpOrderId = idOf(pe.order_id, "order_") ?? idOf(p.order?.entity?.id, "order_");
  const pid = idOf(pe.id, "pay_") ?? idOf(p.refund?.entity?.payment_id, "pay_") ?? idOf(p.dispute?.entity?.payment_id, "pay_");
  let order: ORow | null = rzpOrderId ? await db.digitalProductOrder.findUnique({ where: { rzpOrderId } }) : null;
  if (!order && pid) order = await db.digitalProductOrder.findUnique({ where: { paymentId: pid } });
  if (!order || order.provider !== MP_PROVIDER) return { status: "ignored", paymentId: null, note: "not a marketplace order" };
  if (order.mode !== mode) return { status: "mismatch", paymentId: pid, note: `the order is ${order.mode} mode, the event came signed for ${mode}` };
  const api = rzp(await keysFor(order.mode));
  const as = (r: MpApplied) => ({ status: r.state === "mismatch" ? ("mismatch" as const) : r.state === "ignored" ? ("ignored" as const) : ("processed" as const), paymentId: pid, note: r.note });

  if (PAYMENT_EVENTS.includes(event)) return as(pid ? await applyMpPayment(order.id, await api.fetchPayment(pid), "webhook") : await reconcileMarketplaceOrder(order.id));
  if (!pid || order.paymentId !== pid) return { status: "ignored", paymentId: pid, note: "event is for a payment that did not fulfil this order" };
  if (event.startsWith("refund.")) return as(await applyRefundState(order, await api.fetchPayment(pid), idOf(p.refund?.entity?.id, "rfnd_")));
  const did = idOf(p.dispute?.entity?.id, "disp_");
  if (!did) return { status: "ignored", paymentId: pid, note: "no dispute id" };
  const d = await api.fetchDispute(did);
  if (d.payment_id !== pid) return { status: "mismatch", paymentId: pid, note: "dispute is for another payment" };
  return as(await applyDispute(order, d));
}

// ------------------------------------------------------------------ reads

type VRow = ORow & { product: { title: string } };

async function views(rows: VRow[]): Promise<MpOrderView[]> {
  const ids = rows.map((r) => r.id);
  const [splits, transfers, netted, st] = await Promise.all([
    db.marketplaceSplit.findMany({ where: { orderId: { in: ids } } }),
    db.marketplaceTransfer.findMany({ where: { orderId: { in: ids } } }),
    db.marketplaceLedgerLine.findMany({ where: { orderId: { in: ids }, kind: "seller_debt", OR: [{ ref: { startsWith: "net:" } }, { ref: { startsWith: "unnet:" } }] }, select: { orderId: true, amountMinor: true } }),
    marketplaceState(),
  ]);
  const sp = new Map(splits.map((s) => [s.orderId, s]));
  const tr = new Map(transfers.map((t) => [t.orderId, t]));
  const net = new Map<string | null, number>();
  for (const l of netted) net.set(l.orderId, (net.get(l.orderId) ?? 0) - l.amountMinor);
  return rows.map((o) => {
    const s = sp.get(o.id);
    const t = tr.get(o.id);
    const split: SplitView | null = s
      ? { grossMinor: s.grossMinor, commissionBps: s.commissionBps, commissionMinor: s.commissionMinor, gstOnCommissionMinor: s.gstOnCommissionMinor, tdsBps: s.tdsBps, tdsMinor: s.tdsMinor, tcsBps: s.tcsBps, tcsMinor: s.tcsMinor, sellerNetMinor: s.sellerNetMinor, feeBearer: s.feeBearer as "platform" | "seller", configVersion: s.configVersion, gatewayFeeMinor: s.gatewayFeeMinor, gatewayTaxMinor: s.gatewayTaxMinor, ...feeView(s) }
      : null;
    const n = net.get(o.id) ?? 0;
    const payoutNote = t || !EVER_PAID.includes(o.status) ? "" : n ? `${money(n, o.currency)} kept for an earlier refund` : !st.gate.transfers ? TRANSFERS_OFF_NOTE : s && !sellerFeeOf(s) ? "Waiting for Razorpay's fee" : "Not sent yet";
    return {
      id: o.id,
      ref: o.ref,
      productId: o.productId,
      productTitle: o.product.title,
      sellerId: o.sellerId ?? "",
      email: o.email,
      amountMinor: o.amountMinor,
      currency: o.currency,
      mode: o.mode,
      status: o.status,
      fulfillment: o.fulfillment,
      paymentId: o.paymentId,
      createdAt: o.createdAt.toISOString(),
      paidAt: iso(o.paidAt),
      split,
      transfer: t ? transferView(t, o.ref) : null,
      payout: payoutLabel(t ?? null),
      payoutNote,
    };
  });
}

function feeView(s: Parameters<typeof payableOf>[0]): { sellerFeeMinor: number | null; payoutMinor: number | null } {
  const f = sellerFeeOf(s);
  return f ? { sellerFeeMinor: f.feeMinor + f.taxMinor, payoutMinor: payableOf(s) } : { sellerFeeMinor: null, payoutMinor: null };
}

async function orderPage(where: Record<string, unknown>, f: { cursor?: string; take?: number }): Promise<Page<MpOrderView>> {
  const take = Math.max(1, Math.min(100, f.take ?? 50));
  const rows = await db.digitalProductOrder.findMany({ where: { provider: MP_PROVIDER, ...where }, include: { product: { select: { title: true } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: take + 1, ...(f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}) });
  return { rows: await views(rows.slice(0, take)), nextCursor: rows.length > take ? rows[take - 1].id : null };
}

/** Paid-ever orders unless a status is asked for: a seller never sees abandoned checkouts. */
export async function sellerOrders(sellerId: string, f: { status?: string; cursor?: string; take?: number }): Promise<Page<MpOrderView>> {
  return orderPage({ sellerId, status: f.status && EVER_PAID.includes(f.status) ? f.status : { in: EVER_PAID } }, f);
}

export async function adminMarketplaceOrders(f: { sellerId?: string; status?: string; q?: string; cursor?: string; take?: number }): Promise<Page<MpOrderView>> {
  const q = (f.q ?? "").trim().slice(0, 80);
  return orderPage({ ...(f.sellerId ? { sellerId: f.sellerId } : {}), ...(f.status ? { status: f.status } : {}), ...(q ? { OR: [{ ref: q.toUpperCase() }, { email: { contains: q.toLowerCase() } }, { paymentId: q }, { rzpOrderId: q }] } : {}) }, f);
}

/** sellerId given = only that seller's order (null otherwise). */
export async function marketplaceOrderDetail(orderId: string, sellerId?: string): Promise<MpOrderDetail | null> {
  const o = await db.digitalProductOrder.findUnique({ where: { id: orderId }, include: { product: { select: { title: true } } } });
  if (!o || o.provider !== MP_PROVIDER || (sellerId !== undefined && o.sellerId !== sellerId)) return null;
  const [v] = await views([o]);
  const [lines, tr, disputes] = await Promise.all([
    db.marketplaceLedgerLine.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } }),
    db.marketplaceTransfer.findUnique({ where: { orderId }, select: { id: true } }),
    db.marketplaceDispute.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } }),
  ]);
  const reversals = tr ? await db.marketplaceReversal.findMany({ where: { transferId: tr.id }, orderBy: { createdAt: "asc" } }) : [];
  const ledgerView: LedgerLineView[] = lines.map((l) => ({ id: l.id, orderId: l.orderId, kind: l.kind, amountMinor: l.amountMinor, ref: l.ref, note: l.note, createdAt: l.createdAt.toISOString() }));
  return {
    ...v,
    ledger: ledgerView,
    reversals: reversals.map((r) => ({ id: r.id, rzpReversalId: r.rzpReversalId, amountMinor: r.amountMinor, reason: r.reason, createdAt: r.createdAt.toISOString() })),
    disputes: disputes.map((d) => ({ id: d.id, rzpDisputeId: d.rzpDisputeId, status: d.status, phase: d.phase, amountMinor: d.amountMinor, respondBy: iso(d.respondBy) })),
  };
}

export async function sellerMetrics(sellerId: string, days = 30): Promise<{ orders: number; grossMinor: number; earnedMinor: number; refunds: number }> {
  const since = new Date(Date.now() - Math.max(1, Math.min(366, days)) * 86_400_000);
  const [splits, fees, refunds] = await Promise.all([
    db.marketplaceSplit.aggregate({ where: { sellerId, createdAt: { gte: since } }, _count: { _all: true }, _sum: { grossMinor: true, sellerNetMinor: true } }),
    db.marketplaceSplit.aggregate({ where: { sellerId, feeBearer: "seller", createdAt: { gte: since } }, _sum: { gatewayFeeMinor: true } }),
    db.digitalProductOrder.count({ where: { provider: MP_PROVIDER, sellerId, status: { in: ["refunded", "partially_refunded"] }, refundedAt: { gte: since } } }),
  ]);
  return { orders: splits._count._all, grossMinor: splits._sum.grossMinor ?? 0, earnedMinor: (splits._sum.sellerNetMinor ?? 0) - (fees._sum.gatewayFeeMinor ?? 0), refunds };
}
