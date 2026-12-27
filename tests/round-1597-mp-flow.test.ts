/**
 * R1597 marketplace money flow against a fetch-level Razorpay: checkout gating (flags, listing, seller), the
 * Checkout.js handler (signature, amount, double capture, races), the webhook and the billing webhook ignoring each
 * other, Route transfers (held, lost answer, refused, retried, settled), refunds with reversals and seller debt,
 * disputes, admin holds with audit rows, the daily sweep, the cron route and monthly statements.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { checkoutSignature, makeRazorpay, rzpSignature } from "./fixtures/round-1597-rzp-fake";

const realCache = require("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));

const realFetch = globalThis.fetch;
const rz = makeRazorpay(realFetch);
const KS = `ks_${randomBytes(8).toString("hex")}`;
const WH = `wh_${randomBytes(8).toString("hex")}`;
const BWH = `bwh_${randomBytes(8).toString("hex")}`;
const ADMIN = { id: "adm_r1597f", login: "r1597-flow-admin", role: "owner" };
const tag = randomBytes(3).toString("hex");
const PRICE = 49_900;

let db: typeof import("../lib/db").db;
let settings: typeof import("../lib/settings");
let sellers: typeof import("../lib/marketplace/sellers");
let orders: typeof import("../lib/marketplace/orders");
let transfers: typeof import("../lib/marketplace/transfers");
let statements: typeof import("../lib/marketplace/statements");
let core: typeof import("../lib/marketplace/core");
let hook: typeof import("../app/api/marketplace/webhooks/razorpay/route");
let billingHook: typeof import("../app/api/billing/webhooks/razorpay/route");
let checkoutRoute: typeof import("../app/api/marketplace/checkout/route");
let cronRoute: typeof import("../app/api/cron/marketplace/route");
let origin = "http://localhost:3000";
let sellerId = "";
let acc = "";
let productId = "";
let n = 0;

const mpOn = (o: Record<string, unknown> = {}) => settings.saveConfig("marketplace", { enabled: true, sellerOnboarding: true, checkout: true, transfers: true, mode: "test", holdDays: 7, ...o });

function signed(event: string, payload: unknown, o: { secret?: string; accountId?: string; id?: string } = {}) {
  const raw = JSON.stringify({ entity: "event", account_id: o.accountId ?? "acc_platform0001", event, contains: [], payload, created_at: Math.floor(Date.now() / 1000) });
  return { raw, headers: { "content-type": "application/json", "x-razorpay-signature": rzpSignature(o.secret ?? WH, raw), "x-razorpay-event-id": o.id ?? `evt_${randomBytes(6).toString("hex")}` } };
}
const mpHook = (event: string, payload: unknown, o: Parameters<typeof signed>[2] = {}) => {
  const s = signed(event, payload, o);
  return hook.POST(new NextRequest("http://localhost/api/marketplace/webhooks/razorpay", { method: "POST", body: s.raw, headers: s.headers }));
};

async function start(o: Partial<{ email: string; shownMinor: number; productId: string }> = {}) {
  return orders.startMarketplaceCheckout(orders.MpCheckoutInput.parse({ productId: o.productId ?? productId, email: o.email ?? `buyer${++n}-${tag}@example.com`, name: "Asha", shownMinor: o.shownMinor ?? PRICE, accept: true }), { ip: "203.0.113.9", userAgent: "bun" });
}
async function buy(o: Record<string, unknown> = {}) {
  const s = await start();
  const pay = rz.pay(s.options.order_id, o);
  const r = await orders.verifyMarketplacePayment({ ref: s.ref, razorpay_order_id: s.options.order_id, razorpay_payment_id: pay.id, razorpay_signature: checkoutSignature(KS, s.options.order_id, pay.id) });
  const order = await db.digitalProductOrder.findUniqueOrThrow({ where: { ref: s.ref } });
  return { s, pay, r, order };
}
const transferOf = (orderId: string) => db.marketplaceTransfer.findUniqueOrThrow({ where: { orderId } });

beforeAll(async () => {
  db = (await import("../lib/db")).db;
  settings = await import("../lib/settings");
  sellers = await import("../lib/marketplace/sellers");
  orders = await import("../lib/marketplace/orders");
  transfers = await import("../lib/marketplace/transfers");
  statements = await import("../lib/marketplace/statements");
  core = await import("../lib/marketplace/core");
  hook = await import("../app/api/marketplace/webhooks/razorpay/route");
  billingHook = await import("../app/api/billing/webhooks/razorpay/route");
  checkoutRoute = await import("../app/api/marketplace/checkout/route");
  cronRoute = await import("../app/api/cron/marketplace/route");
  origin = new URL((await import("../lib/env")).env.APP_URL).origin;
  globalThis.fetch = rz.fetch;
  await settings.saveConfig("marketplace", { sellerOnboarding: true, test: { keyId: "rzp_test_flow", keySecret: KS, webhookSecret: WH } });
  const u = await db.user.create({ data: { name: "Meera", email: `meera-${tag}@example.com`, handle: `meera${tag}` } });
  const s = await sellers.applyAsSeller(u.id, sellers.SellerApplyInput.parse({ legalName: "Meera Rao", displayName: "Meera's Notes", email: "meera@example.com", phone: "9876543210", stateCode: "KA", pan: "ABCDE1234F", payout: { method: "upi", vpa: "meera@okbank" }, acceptTerms: true, termsVersion: "2026-12-draft" }));
  sellerId = s.id;
  acc = s.linkedAccountId!;
  rz.setRoute(acc, "activated");
  await sellers.refreshSellerKyc(sellerId, "admin");
  const p = await db.digitalProduct.create({ data: { slug: `s-${tag}flow`, title: "Meera's Exam Notes", summary: "Notes.", priceMinor: PRICE, status: "published", publishedAt: new Date(), sellerId } });
  // Bigger than the attachment limit: the email goes by link, so no storage read is needed here.
  const v = await db.digitalProductVersion.create({ data: { productId: p.id, version: 1, fileKey: `p/${p.id}/v1.pdf`, fileName: "notes.pdf", sizeBytes: 9 * 1024 * 1024, sha256: "0".repeat(64), pageCount: 3 } });
  await db.digitalProduct.update({ where: { id: p.id }, data: { currentVersionId: v.id } });
  await db.marketplaceListing.create({ data: { productId: p.id, sellerId, slug: "exam-notes", moderation: "approved" } });
  productId = p.id;
}, 60_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  await settings.saveConfig("marketplace", { enabled: false, sellerOnboarding: false, checkout: false, transfers: false, test: { keyId: "", keySecret: null, webhookSecret: null } });
  await settings.saveConfig("payments", { razorpay: { webhookSecret: null } });
});

describe("R1597 checkout gating", () => {
  test("flags off: 503 through the route, no Razorpay order", async () => {
    const before = rz.calls("POST", /^\/v1\/orders$/);
    const res = await checkoutRoute.POST(new NextRequest(`${origin}/api/marketplace/checkout`, { method: "POST", body: JSON.stringify({ productId, email: `off-${tag}@example.com`, shownMinor: PRICE, accept: true }), headers: { "content-type": "application/json", origin } }));
    expect(res.status).toBe(503);
    expect(((await res.json()) as any).code).toBe("CHECKOUT_OFF");
    expect(rz.calls("POST", /^\/v1\/orders$/)).toBe(before);
  });
  test("on sale only when published, listing approved and seller ready", async () => {
    await mpOn();
    for (const m of ["pending", "rejected", "taken_down", "draft"]) {
      await db.marketplaceListing.update({ where: { productId }, data: { moderation: m } });
      await expect(start()).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    }
    await db.marketplaceListing.update({ where: { productId }, data: { moderation: "approved" } });
    await db.digitalProduct.update({ where: { id: productId }, data: { status: "draft" } });
    await expect(start()).rejects.toMatchObject({ status: 404 });
    await db.digitalProduct.update({ where: { id: productId }, data: { status: "published" } });
    const ours = await db.digitalProduct.create({ data: { slug: `ours-${tag}`, title: "Ours", priceMinor: PRICE, status: "published" } });
    await expect(start({ productId: ours.id })).rejects.toMatchObject({ status: 404 });
    await db.sellerProfile.update({ where: { id: sellerId }, data: { status: "suspended" } });
    await expect(start()).rejects.toMatchObject({ status: 409, code: "SELLER_NOT_READY" });
    await db.sellerProfile.update({ where: { id: sellerId }, data: { status: "active" } });
    await expect(start({ shownMinor: PRICE - 100 })).rejects.toMatchObject({ status: 409, code: "PRICE_CHANGED" });
    expect(rz.calls("POST", /^\/v1\/orders$/)).toBe(0);
  });
  test("checkout writes the order and terms first, then a Razorpay order carrying only our order id", async () => {
    const s = await start();
    const o = await db.digitalProductOrder.findUniqueOrThrow({ where: { ref: s.ref }, include: { acceptance: true } });
    expect(o).toMatchObject({ provider: "razorpay", sellerId, status: "pending_payment", amountMinor: PRICE, rzpOrderId: s.options.order_id, mode: "test" });
    expect(o.acceptance).not.toBeNull();
    expect(s.options).toMatchObject({ key: "rzp_test_flow", amount: PRICE, currency: "INR", notes: { mpOrderId: o.id } });
    expect(rz.state.orders.get(s.options.order_id)).toMatchObject({ amount: PRICE, receipt: s.ref, notes: { mpOrderId: o.id }, payment_capture: 1 });
    expect(s.confirmUrl).toContain(encodeURIComponent(s.ref));
  });
});

describe("R1597 payment", () => {
  test("bad signature is refused and nothing is paid", async () => {
    const s = await start();
    const pay = rz.pay(s.options.order_id);
    await expect(orders.verifyMarketplacePayment({ ref: s.ref, razorpay_order_id: s.options.order_id, razorpay_payment_id: pay.id, razorpay_signature: "ab".repeat(32) })).rejects.toMatchObject({ status: 400, code: "BAD_SIGNATURE" });
    expect((await db.digitalProductOrder.findUniqueOrThrow({ where: { ref: s.ref } })).status).toBe("pending_payment");
  });
  test("a paid order: payment, download, email, split, ledger and a held transfer, from one verify", async () => {
    const { r, order, pay } = await buy();
    expect(r.state).toBe("paid");
    expect(order).toMatchObject({ status: "paid", paymentId: pay.id });
    const sp = await db.marketplaceSplit.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(sp).toMatchObject({ grossMinor: PRICE, commissionMinor: 2495, sellerNetMinor: PRICE - 2495, gatewayFeeMinor: 118, gatewayTaxMinor: 18 });
    const lines = await db.marketplaceLedgerLine.findMany({ where: { orderId: order.id } });
    expect(lines.filter((l) => l.kind !== "transfer").reduce((a, l) => a + l.amountMinor, 0)).toBe(sp.sellerNetMinor);
    expect(await db.digitalProductEntitlement.count({ where: { orderId: order.id, status: "active" } })).toBe(1);
    expect(await db.digitalProductEmailDelivery.count({ where: { orderId: order.id, kind: "purchase" } })).toBe(1);
    const t = await transferOf(order.id);
    expect(t).toMatchObject({ status: "created", amountMinor: sp.sellerNetMinor, onHold: true, linkedAccountId: acc });
    expect(Math.abs(t.onHoldUntil!.getTime() - (order.paidAt!.getTime() + 7 * 86_400_000))).toBeLessThan(2000);
    const sent = rz.state.log.filter((l) => l.method === "POST" && /\/transfers$/.test(l.path)).pop()!;
    expect(sent.body.transfers[0]).toMatchObject({ account: acc, amount: sp.sellerNetMinor, currency: "INR", on_hold: true, notes: { mpOrderId: order.id } });
    expect(lines.find((l) => l.kind === "transfer")?.amountMinor).toBe(-sp.sellerNetMinor);
    const v = (await orders.sellerOrders(sellerId, {})).rows.find((x) => x.id === order.id)!;
    expect(v.payout.text).toBe("Sending");
    expect(await orders.marketplaceOrderDetail(order.id, "someone_else")).toBeNull();
  });
  test("wrong amount: nothing delivered, admins told", async () => {
    const { r, order } = await buy({ amount: PRICE - 1 });
    expect(r.state).toBe("mismatch");
    expect(order.status).toBe("pending_payment");
    expect(await db.digitalProductEntitlement.count({ where: { orderId: order.id } })).toBe(0);
  });
  test("a captured payment on another order is refused", async () => {
    const a = await start();
    const b = await start();
    const pay = rz.pay(b.options.order_id);
    await expect(orders.verifyMarketplacePayment({ ref: a.ref, razorpay_order_id: b.options.order_id, razorpay_payment_id: pay.id, razorpay_signature: checkoutSignature(KS, b.options.order_id, pay.id) })).rejects.toMatchObject({ status: 400 });
  });
  test("double capture on one order: the second is flagged, never fulfilled twice", async () => {
    const { s, order } = await buy();
    const second = rz.pay(s.options.order_id);
    const r = await orders.verifyMarketplacePayment({ ref: s.ref, razorpay_order_id: s.options.order_id, razorpay_payment_id: second.id, razorpay_signature: checkoutSignature(KS, s.options.order_id, second.id) });
    expect(r.state).toBe("mismatch");
    expect(await db.digitalProductPayment.count({ where: { orderId: order.id } })).toBe(1);
    expect(await db.adminEvent.count({ where: { title: "A marketplace order was paid twice", body: { contains: s.ref } } })).toBe(1);
  });
  test("verify, webhook and reconcile racing pay it exactly once", async () => {
    const s = await start();
    const pay = rz.pay(s.options.order_id);
    const o = await db.digitalProductOrder.findUniqueOrThrow({ where: { ref: s.ref } });
    const out = await Promise.all([
      orders.verifyMarketplacePayment({ ref: s.ref, razorpay_order_id: s.options.order_id, razorpay_payment_id: pay.id, razorpay_signature: checkoutSignature(KS, s.options.order_id, pay.id) }),
      mpHook("payment.captured", { payment: { entity: { id: pay.id, order_id: s.options.order_id, amount: PRICE } } }),
      orders.reconcileMarketplaceOrder(o.id),
    ]);
    expect((out[0] as any).state === "paid" || (out[0] as any).state === "already").toBe(true);
    expect(await db.digitalProductPayment.count({ where: { orderId: o.id } })).toBe(1);
    expect(await db.marketplaceSplit.count({ where: { orderId: o.id } })).toBe(1);
    expect(await db.marketplaceTransfer.count({ where: { orderId: o.id } })).toBe(1);
    expect(rz.state.log.filter((l) => l.method === "POST" && l.path === `/v1/payments/${pay.id}/transfers`).length).toBe(1);
  });
  test("a forged webhook body is judged by the payment Razorpay returns", async () => {
    const s = await start();
    const pay = rz.pay(s.options.order_id, { status: "authorized", captured: false });
    const res = await mpHook("payment.captured", { payment: { entity: { id: pay.id, order_id: s.options.order_id, amount: PRICE, status: "captured" } } });
    expect(res.status).toBe(200);
    expect((await db.digitalProductOrder.findUniqueOrThrow({ where: { ref: s.ref } })).status).toBe("pending_payment");
    expect((await mpHook("payment.captured", { payment: { entity: { id: pay.id } } }, { secret: "wrong" })).status).toBe(400);
  });
});

describe("R1597 billing and marketplace ignore each other", () => {
  test("the marketplace webhook ignores a subscription payment", async () => {
    const res = await mpHook("payment.captured", { payment: { entity: { id: "pay_billing00001", order_id: "order_billing0001", amount: 99_900 } } });
    expect(res.status).toBe(200);
    const ev = await db.gatewayEvent.findFirst({ where: { provider: "razorpay-mp", entityId: "pay_billing00001" } });
    expect(ev).toMatchObject({ status: "ignored" });
  });
  test("the billing webhook ignores a marketplace payment", async () => {
    await settings.saveConfig("payments", { razorpay: { webhookSecret: BWH } });
    const s = await start();
    const pay = rz.pay(s.options.order_id);
    const body = signed("payment.captured", { payment: { entity: { id: pay.id, order_id: s.options.order_id, amount: PRICE, currency: "INR", notes: { mpOrderId: "x" } } } }, { secret: BWH });
    const res = await billingHook.POST(new NextRequest("http://localhost/api/billing/webhooks/razorpay", { method: "POST", body: body.raw, headers: body.headers }));
    expect(res.status).toBe(200);
    expect(await db.gatewayEvent.findFirst({ where: { provider: "razorpay", entityId: pay.id } })).toMatchObject({ status: "ignored" });
    expect((await db.digitalProductOrder.findUniqueOrThrow({ where: { ref: s.ref } })).status).toBe("pending_payment");
    // and the marketplace secret does not open the billing endpoint
    const mine = signed("payment.captured", { payment: { entity: { id: pay.id } } });
    expect((await billingHook.POST(new NextRequest("http://localhost/api/billing/webhooks/razorpay", { method: "POST", body: mine.raw, headers: mine.headers }))).status).toBe(400);
  });
});

describe("R1597 transfers", () => {
  test("a lost answer is read back from the payment's transfers, never posted twice", async () => {
    rz.fail({ method: "POST", path: /^\/v1\/payments\/\w+\/transfers$/, timeout: true, afterApply: true });
    const { order, pay } = await buy();
    const t = await transferOf(order.id);
    expect(t.status).toBe("created");
    expect(t.rzpTransferId).toMatch(/^trf_/);
    expect([...rz.state.transfers.values()].filter((x) => x.source === pay.id).length).toBe(1);
    expect(await db.marketplaceLedgerLine.count({ where: { orderId: order.id, kind: "transfer" } })).toBe(1);
  });
  test("refused by Razorpay: failed with its words, then an admin retry sends it, with an audit row", async () => {
    rz.fail({ method: "POST", path: /^\/v1\/payments\/\w+\/transfers$/, status: 400, description: "Linked account is not activated" });
    const { order } = await buy();
    expect(await transferOf(order.id)).toMatchObject({ status: "failed", error: "Linked account is not activated" });
    expect((await orders.marketplaceOrderDetail(order.id))?.payout.text).toBe("Failed");
    const v = await transfers.adminRetryTransfer(ADMIN, order.id);
    expect(v.status).toBe("created");
    await expect(transfers.adminRetryTransfer(ADMIN, order.id)).rejects.toMatchObject({ code: "NOT_FAILED" });
    expect(await db.auditLog.count({ where: { action: "marketplace.transfer.retry", targetId: v.id } })).toBe(1);
  });
  test("webhooks move it: processed (on hold), then settled, each read back", async () => {
    const { order } = await buy();
    const t = await transferOf(order.id);
    rz.process(t.rzpTransferId!);
    await mpHook("transfer.processed", { transfer: { entity: { id: t.rzpTransferId, status: "processed", settlement_status: "settled" } } });
    let v = (await orders.marketplaceOrderDetail(order.id))!;
    expect(v.transfer).toMatchObject({ status: "processed", settlementStatus: "on_hold" });
    expect(v.payout.text).toMatch(/^On hold in your Razorpay account until \d{4}-\d{2}-\d{2}$/);
    rz.settle(t.rzpTransferId!);
    await mpHook("settlement.processed", { settlement: { entity: { id: "setl_x", amount: t.amountMinor } } }, { accountId: acc });
    v = (await orders.marketplaceOrderDetail(order.id))!;
    expect(v.payout.text).toBe("Paid to your bank");
    const e = await transfers.sellerEarnings(sellerId);
    expect(e.paidToBankMinor).toBeGreaterThanOrEqual(t.amountMinor);
  });
  test("admin hold and release on one transfer are audited", async () => {
    const { order } = await buy();
    const t = await transferOf(order.id);
    rz.process(t.rzpTransferId!);
    const held = await transfers.adminSetTransferHold(ADMIN, t.id, true);
    expect(held).toMatchObject({ onHold: true, onHoldUntil: null });
    const until = new Date(Date.now() + 3 * 86_400_000);
    const back = await transfers.adminSetTransferHold(ADMIN, t.id, true, until);
    expect(Math.abs(new Date(back.onHoldUntil!).getTime() - until.getTime())).toBeLessThan(1500);
    expect(await db.auditLog.count({ where: { targetType: "marketplace_transfer", targetId: t.id, action: "marketplace.transfer.hold" } })).toBe(2);
  });
  test("seller payout hold holds every unsettled transfer; new ones are held with no end date", async () => {
    await sellers.adminSetPayoutHold(ADMIN, sellerId, true, "review");
    const open = await db.marketplaceTransfer.findMany({ where: { sellerId, status: { in: ["created", "processed"] }, NOT: { settlementStatus: "settled" } } });
    for (const t of open) expect(rz.state.transfers.get(t.rzpTransferId!)?.on_hold).toBe(true);
    const { order } = await buy();
    expect(await transferOf(order.id)).toMatchObject({ onHold: true, onHoldUntil: null });
    await sellers.adminSetPayoutHold(ADMIN, sellerId, false, "");
    const after = await transferOf(order.id);
    expect(after.onHoldUntil).not.toBeNull();
  });
  test("transfers off: paid orders say the share was not sent; nothing is posted", async () => {
    await mpOn({ transfers: false });
    const before = rz.calls("POST", /\/transfers$/);
    const { order } = await buy();
    expect(order.status).toBe("paid");
    expect(rz.calls("POST", /\/transfers$/)).toBe(before);
    const v = (await orders.marketplaceOrderDetail(order.id))!;
    expect(v.payoutNote).toBe(core.TRANSFERS_OFF_NOTE);
    expect(v.payout.text).toBe("Not sent (transfers off)");
    await mpOn();
    const r = await transfers.marketplaceSweep();
    expect(r.created).toBeGreaterThanOrEqual(1);
    expect((await transferOf(order.id)).status).toBe("created");
  });
});

describe("R1597 refunds", () => {
  test("partial refund before settlement: the seller's share is reversed first, access kept", async () => {
    const { order } = await buy();
    const t = await transferOf(order.id);
    rz.process(t.rzpTransferId!);
    const msg = await orders.adminMarketplaceRefund(ADMIN, order.id, { amountMinor: 10_000, reason: "goodwill" });
    expect(msg).toMatch(/taken back/);
    const sp = await db.marketplaceSplit.findUniqueOrThrow({ where: { orderId: order.id } });
    const share = core.sellerShareOf(10_000, sp);
    expect((await transferOf(order.id)).amountReversedMinor).toBe(share);
    expect(rz.state.refunds.at(-1)).toMatchObject({ amount: 10_000 });
    const o = await db.digitalProductOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(o.status).toBe("partially_refunded");
    expect(await db.digitalProductEntitlement.count({ where: { orderId: order.id, status: "active" } })).toBe(1);
    const lines = await db.marketplaceLedgerLine.findMany({ where: { orderId: order.id, kind: { in: ["refund", "reversal"] } } });
    expect(lines.map((l) => l.amountMinor).sort((a, b) => a - b)).toEqual([-share, share]);
    // the webhook for the same refund changes nothing
    const rf = rz.state.refunds.at(-1);
    await mpHook("refund.processed", { refund: { entity: { id: rf.id, payment_id: o.paymentId, amount: 10_000 } }, payment: { entity: { id: o.paymentId } } });
    expect(await db.marketplaceLedgerLine.count({ where: { orderId: order.id, kind: { in: ["refund", "reversal"] } } })).toBe(2);
    expect(await db.auditLog.count({ where: { action: "marketplace.order.refund", targetId: order.id } })).toBe(1);
  });
  test("full refund after settlement: Razorpay refuses the reversal, the buyer is still refunded, the seller owes it", async () => {
    const { order } = await buy();
    const t = await transferOf(order.id);
    rz.settle(t.rzpTransferId!);
    rz.state.balance.set(acc, 0);
    const msg = await orders.adminMarketplaceRefund(ADMIN, order.id, { reason: "not as described" });
    expect(msg).toMatch(/seller debt/);
    const o = await db.digitalProductOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(o.status).toBe("refunded");
    expect(await db.digitalProductEntitlement.count({ where: { orderId: order.id, status: "revoked" } })).toBe(1);
    const sp = await db.marketplaceSplit.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(await transfers.sellerDebt(sellerId)).toBe(sp.sellerNetMinor);
    // the next sale pays the debt first: nothing is transferred for it
    const next = await buy();
    expect(await db.marketplaceTransfer.findUnique({ where: { orderId: next.order.id } })).toBeNull();
    expect(await transfers.sellerDebt(sellerId)).toBe(0);
    const v = (await orders.marketplaceOrderDetail(next.order.id))!;
    expect(v.payoutNote).toMatch(/kept for an earlier refund/);
    await expect(orders.adminMarketplaceRefund(ADMIN, order.id, { reason: "again" })).rejects.toMatchObject({ code: "NOT_REFUNDABLE" });
  });
  test("a refund made in the Razorpay dashboard arrives by webhook and is reversed then", async () => {
    const { order } = await buy();
    const t = await transferOf(order.id);
    rz.process(t.rzpTransferId!);
    const p = rz.state.payments.get(order.paymentId!);
    p.amount_refunded = PRICE;
    await mpHook("refund.processed", { refund: { entity: { id: "rfnd_dash0001", payment_id: p.id, amount: PRICE } } });
    expect((await db.digitalProductOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("refunded");
    expect((await transferOf(order.id)).status).toBe("reversed");
  });
});

describe("R1597 disputes", () => {
  test("opened: downloads paused and the transfer held; won: restored and back to its normal hold", async () => {
    const { order } = await buy();
    const t = await transferOf(order.id);
    rz.process(t.rzpTransferId!);
    const d = rz.dispute(order.paymentId!, "open");
    await mpHook("payment.dispute.created", { dispute: { entity: { id: d.id, payment_id: order.paymentId } }, payment: { entity: { id: order.paymentId } } });
    expect((await db.digitalProductOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("disputed");
    expect(await db.digitalProductEntitlement.count({ where: { orderId: order.id, status: "suspended" } })).toBe(1);
    expect(rz.state.transfers.get(t.rzpTransferId!)).toMatchObject({ on_hold: true, on_hold_until: null });
    rz.dispute(order.paymentId!, "won", d.id);
    await mpHook("payment.dispute.won", { dispute: { entity: { id: d.id, payment_id: order.paymentId } }, payment: { entity: { id: order.paymentId } } });
    expect((await db.digitalProductOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("paid");
    expect(await db.digitalProductEntitlement.count({ where: { orderId: order.id, status: "active" } })).toBe(1);
    expect(rz.state.transfers.get(t.rzpTransferId!)?.on_hold_until).toBeGreaterThan(Date.now() / 1000);
    expect((await transfers.adminDisputes({})).rows.find((x) => x.rzpDisputeId === d.id)).toMatchObject({ status: "won", orderId: order.id });
  });
  test("lost: access revoked and the seller's share reversed", async () => {
    const { order } = await buy();
    const t = await transferOf(order.id);
    rz.process(t.rzpTransferId!);
    const d = rz.dispute(order.paymentId!, "open");
    await mpHook("payment.dispute.created", { dispute: { entity: { id: d.id, payment_id: order.paymentId } } });
    rz.dispute(order.paymentId!, "lost", d.id);
    await mpHook("payment.dispute.lost", { dispute: { entity: { id: d.id, payment_id: order.paymentId } } });
    expect((await db.digitalProductOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("dispute_lost");
    expect((await transfers.adminDisputes({})).rows.find((x) => x.rzpDisputeId === d.id)?.label).toBe("Lost");
    expect(core.disputeLabel("closed")).toBe("Closed (treated as lost)");
    expect(await db.digitalProductEntitlement.count({ where: { orderId: order.id, status: "revoked" } })).toBe(1);
    expect((await transferOf(order.id)).status).toBe("reversed");
    expect(await db.marketplaceLedgerLine.count({ where: { orderId: order.id, kind: "dispute" } })).toBe(1);
  });
});

describe("R1597 buyer confirmation page and sitemap", () => {
  test("the product link is the seller's listing; a pending order is read back from Razorpay while the buyer waits", async () => {
    const store = await import("../lib/store/orders");
    const st = await start();
    rz.pay(st.options.order_id);
    const b = (await store.buyerOrder(st.ref, st.accessKey))!;
    expect((await db.digitalProductOrder.findUniqueOrThrow({ where: { ref: st.ref } })).status).toBe("paid");
    expect(b).toMatchObject({ receipt: false, statusLabel: expect.any(String) });
    expect(b.product.url.endsWith(`/store/meera${tag}/exam-notes`)).toBe(true);
    expect(await db.digitalProductPayment.count({ where: { order: { ref: st.ref }, verifiedVia: "reconcile" } })).toBe(1);
  });
  test("approved listings are in the sitemap only while the marketplace is on", async () => {
    const sm = (await import("../app/sitemap")).default;
    const listed = async () => (await sm()).some((e) => e.url.endsWith(`/store/meera${tag}/exam-notes`));
    expect(await listed()).toBe(true);
    await mpOn({ enabled: false });
    expect(await listed()).toBe(false);
    await mpOn();
  });
});

describe("R1597 who bears the Razorpay fee", () => {
  const sent = () => rz.state.log.filter((l) => l.method === "POST" && /\/transfers$/.test(l.path)).pop()!.body.transfers[0];
  test("platform (default): the seller gets the whole share, no fee lines", async () => {
    await mpOn({ feeBearer: "platform" });
    const { order } = await buy();
    const sp = await db.marketplaceSplit.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(sp.feeBearer).toBe("platform");
    expect((await transferOf(order.id)).amountMinor).toBe(sp.sellerNetMinor);
    expect(await db.marketplaceLedgerLine.count({ where: { orderId: order.id, kind: { in: ["gateway_fee", "gateway_tax"] } } })).toBe(0);
    const v = (await orders.marketplaceOrderDetail(order.id))!;
    expect(v.split).toMatchObject({ sellerFeeMinor: 0, payoutMinor: sp.sellerNetMinor });
  });
  test("seller: the payment's real fee and its GST come off the transfer, as ledger lines; a full refund reverses only what was paid", async () => {
    await mpOn({ feeBearer: "seller" });
    const { order } = await buy({ fee: 1180, tax: 180 });
    const sp = await db.marketplaceSplit.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(sp).toMatchObject({ feeBearer: "seller", gatewayFeeMinor: 1180, gatewayTaxMinor: 180 });
    const t = await transferOf(order.id);
    expect(t.amountMinor).toBe(sp.sellerNetMinor - 1180);
    expect(sent()).toMatchObject({ amount: sp.sellerNetMinor - 1180, notes: { mpOrderId: order.id } });
    const fee = await db.marketplaceLedgerLine.findMany({ where: { orderId: order.id, kind: { in: ["gateway_fee", "gateway_tax"] } }, orderBy: { kind: "asc" } });
    expect(fee.map((l) => [l.kind, l.amountMinor])).toEqual([["gateway_fee", -1000], ["gateway_tax", -180]]);
    const v = (await orders.marketplaceOrderDetail(order.id))!;
    expect(v.split).toMatchObject({ sellerFeeMinor: 1180, payoutMinor: sp.sellerNetMinor - 1180 });
    // a second send (sweep, retry) never charges the fee twice
    await transfers.sendTransfer(order.id);
    expect(await db.marketplaceLedgerLine.count({ where: { orderId: order.id, kind: { in: ["gateway_fee", "gateway_tax"] } } })).toBe(2);
    rz.process(t.rzpTransferId!);
    await orders.adminMarketplaceRefund(ADMIN, order.id, { reason: "changed mind" });
    expect((await transferOf(order.id)).amountReversedMinor).toBe(sp.sellerNetMinor - 1180);
    const owed = await db.marketplaceLedgerLine.aggregate({ where: { orderId: order.id, NOT: { kind: "seller_debt" } }, _sum: { amountMinor: true } });
    expect(owed._sum.amountMinor).toBe(0);
  });
  test("seller, fee not known yet: no transfer until Razorpay reports it; the sweep sends it then", async () => {
    await mpOn({ feeBearer: "seller" });
    const { order } = await buy({ fee: null, tax: null });
    expect(await db.marketplaceTransfer.findUnique({ where: { orderId: order.id } })).toBeNull();
    expect((await orders.marketplaceOrderDetail(order.id))!.payoutNote).toBe("Waiting for Razorpay's fee");
    expect((await orders.marketplaceOrderDetail(order.id))!.split).toMatchObject({ sellerFeeMinor: null, payoutMinor: null });
    await transfers.marketplaceSweep();
    expect(await db.marketplaceTransfer.findUnique({ where: { orderId: order.id } })).toBeNull();
    const p = rz.state.payments.get(order.paymentId!);
    p.fee = 236;
    p.tax = 36;
    await transfers.marketplaceSweep();
    const sp = await db.marketplaceSplit.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(sp).toMatchObject({ gatewayFeeMinor: 236, gatewayTaxMinor: 36 });
    expect((await transferOf(order.id)).amountMinor).toBe(sp.sellerNetMinor - 236);
    await mpOn({ feeBearer: "platform" });
  });
});

describe("R1597 review 3 money fixes", () => {
  const TRF = /^\/v1\/payments\/\w+\/transfers$/;
  const sent = () => rz.state.log.filter((l) => l.method === "POST" && TRF.test(l.path)).pop()!.body.transfers[0];
  const baseOf = async (orderId: string) => {
    const sp = await db.marketplaceSplit.findUniqueOrThrow({ where: { orderId } });
    return { grossMinor: sp.grossMinor, sellerNetMinor: core.payableOf(sp) };
  };
  const owedOn = async (orderId: string) => (await db.marketplaceLedgerLine.aggregate({ where: { orderId, NOT: { kind: "seller_debt" } }, _sum: { amountMinor: true } }))._sum.amountMinor ?? 0;

  test("B1+S4: a refund kept out of the transfer is not reversed again; one reversal per admin refund", async () => {
    await mpOn({ transfers: false });
    const { order } = await buy();
    await orders.adminMarketplaceRefund(ADMIN, order.id, { amountMinor: 10_000, reason: "first" });
    await mpOn();
    const b = await baseOf(order.id);
    const s1 = core.sellerShareOf(10_000, b);
    const t = (await transfers.sendTransfer(order.id))!;
    expect(t).toMatchObject({ amountMinor: b.sellerNetMinor - s1, withheldMinor: s1 });
    rz.process(t.rzpTransferId!);
    const before = rz.calls("POST", /\/reversals$/);
    await orders.adminMarketplaceRefund(ADMIN, order.id, { amountMinor: 10_000, reason: "second" });
    const s2 = core.sellerShareOf(20_000, b) - s1;
    expect(rz.calls("POST", /\/reversals$/)).toBe(before + 1);
    expect((await transferOf(order.id)).amountReversedMinor).toBe(s2);
    expect(await owedOn(order.id)).toBe(0);
  });
  test("B1: same on the dispute path", async () => {
    await mpOn({ transfers: false });
    const { order } = await buy();
    await orders.adminMarketplaceRefund(ADMIN, order.id, { amountMinor: 10_000, reason: "first" });
    await mpOn();
    const b = await baseOf(order.id);
    const s1 = core.sellerShareOf(10_000, b);
    const t = (await transfers.sendTransfer(order.id))!;
    rz.process(t.rzpTransferId!);
    const d = rz.dispute(order.paymentId!, "open");
    d.amount = 10_000;
    await mpHook("payment.dispute.created", { dispute: { entity: { id: d.id, payment_id: order.paymentId } } });
    rz.dispute(order.paymentId!, "lost", d.id);
    await mpHook("payment.dispute.lost", { dispute: { entity: { id: d.id, payment_id: order.paymentId } } });
    expect((await transferOf(order.id)).amountReversedMinor).toBe(core.sellerShareOf(20_000, b) - s1);
    expect(await owedOn(order.id)).toBe(0);
  });
  test("B2: a retry after a refund sends only what is still owed; nothing owed cancels it with a note", async () => {
    rz.fail({ method: "POST", path: TRF, status: 400, description: "Linked account is not activated" });
    const { order } = await buy();
    expect((await transferOf(order.id)).status).toBe("failed");
    await orders.adminMarketplaceRefund(ADMIN, order.id, { amountMinor: 20_000, reason: "part" });
    const b = await baseOf(order.id);
    const share = core.sellerShareOf(20_000, b);
    await transfers.adminRetryTransfer(ADMIN, order.id);
    expect(sent()).toMatchObject({ amount: b.sellerNetMinor - share, notes: { mpOrderId: order.id } });
    expect(await transferOf(order.id)).toMatchObject({ status: "created", amountMinor: b.sellerNetMinor - share, withheldMinor: share });

    rz.fail({ method: "POST", path: TRF, status: 400, description: "Linked account is not activated" });
    const two = await buy();
    await orders.adminMarketplaceRefund(ADMIN, two.order.id, { reason: "all" });
    const posts = rz.calls("POST", TRF);
    await expect(transfers.adminRetryTransfer(ADMIN, two.order.id)).rejects.toMatchObject({ code: "NOTHING_TO_SEND" });
    expect(rz.calls("POST", TRF)).toBe(posts);
    expect(await transferOf(two.order.id)).toMatchObject({ status: "cancelled", amountMinor: 0, error: expect.stringMatching(/Nothing is owed/) });
  });
  test("B3: a transfer adopted already failed adds no adjustment; owed stays the share", async () => {
    rz.fail({ method: "POST", path: TRF, timeout: true, afterApply: true });
    rz.fail({ method: "GET", path: TRF, status: 500, description: "down" });
    const { order } = await buy();
    expect((await transferOf(order.id)).status).toBe("requesting");
    const owed = await owedOn(order.id);
    const t = [...rz.state.transfers.values()].find((x) => x.notes?.mpOrderId === order.id);
    rz.failTransfer(t.id);
    await transfers.sendTransfer(order.id);
    expect((await transferOf(order.id)).status).toBe("failed");
    expect(await db.marketplaceLedgerLine.count({ where: { orderId: order.id, kind: { in: ["transfer", "adjustment"] } } })).toBe(0);
    expect(await owedOn(order.id)).toBe(owed);
  });
  test("S3: an unanswered POST is not repeated within 15 minutes", async () => {
    rz.fail({ method: "POST", path: TRF, timeout: true });
    const { order } = await buy();
    expect((await transferOf(order.id)).status).toBe("requesting");
    const posts = rz.calls("POST", TRF);
    await expect(transfers.adminRetryTransfer(ADMIN, order.id)).rejects.toMatchObject({ code: "TOO_SOON" });
    expect(rz.calls("POST", TRF)).toBe(posts);
    await db.marketplaceTransfer.update({ where: { orderId: order.id }, data: { postedAt: new Date(Date.now() - 20 * 60_000) } });
    expect((await transfers.adminRetryTransfer(ADMIN, order.id)).status).toBe("created");
    expect(rz.calls("POST", TRF)).toBe(posts + 1);
  });
  test("recover adopts the new live transfer over the old failed one; a second forced retry sends nothing", async () => {
    const { order } = await buy();
    const t1 = (await transferOf(order.id)).rzpTransferId!;
    rz.failTransfer(t1);
    await transfers.syncTransfer(await transferOf(order.id));
    expect((await transferOf(order.id)).status).toBe("failed");
    rz.fail({ method: "POST", path: TRF, timeout: true, afterApply: true });
    // the unanswered POST is read back at once: the payment now lists the failed t1 first, then the new one
    await transfers.adminRetryTransfer(ADMIN, order.id).catch(() => null);
    const t2 = [...rz.state.transfers.values()].filter((x) => x.notes?.mpOrderId === order.id).pop()!;
    expect(t2.id).not.toBe(t1);
    expect(await transferOf(order.id)).toMatchObject({ rzpTransferId: t2.id, status: "created" });
    rz.process(t2.id);
    await transfers.syncTransfer(await transferOf(order.id));
    expect(await transferOf(order.id)).toMatchObject({ rzpTransferId: t2.id, status: "processed" });
    const posts = rz.calls("POST", TRF);
    await expect(transfers.adminRetryTransfer(ADMIN, order.id)).rejects.toMatchObject({ code: "NOT_FAILED" });
    expect(rz.calls("POST", TRF)).toBe(posts);
    expect(await owedOn(order.id)).toBe(0);
  });
  test("debt netted on a failed send goes back to seller debt when the row is cancelled", async () => {
    const debt0 = await transfers.sellerDebt(sellerId);
    await transfers.ledger({ sellerId, kind: "seller_debt", amountMinor: 3_000, ref: `debt:v4-${tag}`, note: "test" });
    rz.fail({ method: "POST", path: TRF, status: 400, description: "Linked account is not activated" });
    const { order } = await buy();
    expect((await transferOf(order.id)).status).toBe("failed");
    expect(await transfers.sellerDebt(sellerId)).toBeLessThan(debt0 + 3_000);
    await orders.adminMarketplaceRefund(ADMIN, order.id, { reason: "all" });
    await expect(transfers.adminRetryTransfer(ADMIN, order.id)).rejects.toMatchObject({ code: "NOTHING_TO_SEND" });
    expect((await transferOf(order.id)).status).toBe("cancelled");
    expect(await transfers.sellerDebt(sellerId)).toBe(debt0 + 3_000);
    await transfers.adminRetryTransfer(ADMIN, order.id).catch(() => null);
    expect(await transfers.sellerDebt(sellerId)).toBe(debt0 + 3_000);
    await transfers.ledger({ sellerId, kind: "seller_debt", amountMinor: -3_000, ref: `debt-clear:v4-${tag}`, note: "test" });
  });
  test("S1: the account is read with the keys of the mode it was made in; S5: a seller's own check waits while sign-up is off", async () => {
    expect((await db.sellerProfile.findUniqueOrThrow({ where: { id: sellerId } })).mode).toBe("test");
    await settings.saveConfig("marketplace", { mode: "live" });
    await sellers.refreshSellerKyc(sellerId, "admin");
    const last = rz.state.log.filter((l) => l.path.startsWith("/v2/accounts/")).pop()!;
    expect(Buffer.from(last.auth.replace(/^Basic /, ""), "base64").toString()).toStartWith("rzp_test_flow:");
    await settings.saveConfig("marketplace", { mode: "test" });
    await mpOn({ sellerOnboarding: false });
    const n = rz.state.log.length;
    await expect(sellers.refreshSellerKyc(sellerId, "api")).rejects.toMatchObject({ status: 503, code: "ONBOARDING_OFF" });
    expect(rz.state.log.length).toBe(n);
    await mpOn();
  });
  test("S2: earnings come from summed payout states", async () => {
    const e = await transfers.sellerEarnings(sellerId);
    const rows = await db.marketplaceTransfer.findMany({ where: { sellerId } });
    expect(e.reversedMinor).toBe(rows.reduce((a, r) => a + r.amountReversedMinor, 0));
    expect(e.failedMinor).toBe(rows.filter((r) => r.status === "failed").reduce((a, r) => a + r.amountMinor, 0));
  });
});

describe("R1597 sweep, cron and statements", () => {
  test("a stuck request Razorpay never saw becomes failed; a lost checkout answer is found and paid", async () => {
    const { order } = await buy();
    await db.marketplaceTransfer.update({ where: { orderId: order.id }, data: { status: "requesting", rzpTransferId: null, updatedAt: new Date(Date.now() - 600_000) } });
    rz.state.transfers.forEach((x, k) => x.notes?.mpOrderId === order.id && rz.state.transfers.delete(k));
    const s = await start();
    rz.pay(s.options.order_id);
    await db.digitalProductOrder.update({ where: { ref: s.ref }, data: { updatedAt: new Date(Date.now() - 600_000) } });
    const r = await transfers.marketplaceSweep();
    expect(r.recovered).toBeGreaterThanOrEqual(1);
    // a POST can land late: the first sweep only counts a miss
    expect(await transferOf(order.id)).toMatchObject({ status: "requesting", recoverMisses: 1 });
    await db.marketplaceTransfer.update({ where: { orderId: order.id }, data: { updatedAt: new Date(Date.now() - 600_000) } });
    await transfers.marketplaceSweep();
    expect((await transferOf(order.id)).status).toBe("failed");
    expect((await db.digitalProductOrder.findUniqueOrThrow({ where: { ref: s.ref } })).status).toBe("paid");
  });
  test("cron route needs the secret", async () => {
    const res = await cronRoute.GET(new NextRequest("http://localhost/api/cron/marketplace", { headers: { authorization: "Bearer wrong" } }));
    expect([401, 503]).toContain(res.status);
  });
  test("statements: closed months only, written once, they reconcile, PDF renders", async () => {
    const period = core.istPeriod(new Date());
    // generateStatements covers every seller: another file in the same run may already have written this seller's
    // month, before this file's last sales. Start this seller from none so "written once" is about this run.
    await db.marketplaceStatement.deleteMany({ where: { sellerId } });
    expect(await statements.generateStatements(period, new Date())).toEqual({ created: 0, skipped: 0 });
    const later = new Date(core.periodBounds(period).to.getTime() + 86_400_000);
    const first = await statements.generateStatements(period, later);
    expect(first.created).toBeGreaterThanOrEqual(1);
    expect((await statements.generateStatements(period, later)).created).toBe(0);
    const s = (await statements.statementFor(sellerId, period))!;
    expect(s.closingMinor).toBe(s.openingMinor + s.salesMinor - s.commissionMinor - s.tdsMinor - s.tcsMinor - s.refundsMinor - s.gatewayFeesMinor - s.transferredMinor);
    expect(s.gatewayFeesMinor).toBeGreaterThan(0);
    const owed = await db.marketplaceLedgerLine.aggregate({ where: { sellerId, NOT: { kind: "seller_debt" } }, _sum: { amountMinor: true } });
    expect(s.closingMinor).toBe(owed._sum.amountMinor ?? 0);
    expect((await statements.sellerStatements(sellerId)).map((x) => x.period)).toContain(period);
    const { pdf, fileName } = await statements.statementPdf(sellerId, period);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(fileName).toBe(`outlly-statement-meera${tag}-${period}.pdf`);
    await expect(statements.statementPdf(sellerId, "2001-01")).rejects.toMatchObject({ status: 404 });
  });
});
