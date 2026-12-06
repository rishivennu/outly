/**
 * R1386: a Razorpay plan or pack only switches on from verified gateway data. The checkout callback starts
 * verification; a signed webhook (or Razorpay's own API, asked by the server) confirms it, once, and only for
 * the exact order, amount and currency on our payment row. Razorpay is faked at the fetch level.
 * Run with TEST_DB=r1386-a.db.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { isFullRefund, plainHttpHook, renewalVerdict, verdictForRazorpay } from "../lib/billing/razorpay-verify-core";
import { paymentState, subscriptionState } from "../lib/billing/sub-state-core";
import { billingStatus } from "../lib/billing/overview-core";
import { TOPUP_DEFAULT } from "../lib/billing/topups-core";

const realCache = require("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));

const g = globalThis as unknown as { __r1386User?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__r1386User !== undefined ? g.__r1386User : realGetCurrentUser()) }));

const KEY_SECRET = "rzp-key-secret-r1386-0123456789";
const WEBHOOK_SECRET = "rzp-webhook-secret-r1386-0123456789";
const realFetch = globalThis.fetch;

type FakeOrder = { amount: number; currency: string; notes: Record<string, string>; status: string };
const orders = new Map<string, FakeOrder>();
const orderPays = new Map<string, any[]>();
const orderBodies: any[] = [];
const captures: { id: string; body: any }[] = [];
let orderN = 0;

let db: typeof import("../lib/db").db;
let svc: typeof import("../lib/billing/service");
let settings: typeof import("../lib/settings");
let autorenew: typeof import("../lib/billing/autorenew");
let access: typeof import("../lib/billing/access");
let hook: typeof import("../app/api/billing/webhooks/razorpay/route");
let verifyRoute: typeof import("../app/api/billing/razorpay/verify/route");
let statusRoute: typeof import("../app/api/billing/payments/[id]/route");

function installFake() {
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    if (!url.startsWith("https://api.razorpay.com/")) return realFetch(input, init);
    const path = url.slice("https://api.razorpay.com".length).split("?")[0];
    const body = init?.body ? JSON.parse(init.body) : {};
    const method = init?.method ?? "GET";
    if (path === "/v1/orders" && method === "POST") {
      const id = `order_r1386n${++orderN}`;
      orderBodies.push(body);
      orders.set(id, { amount: body.amount, currency: body.currency, notes: body.notes ?? {}, status: "created" });
      return Response.json({ id, amount: body.amount, currency: body.currency, status: "created" });
    }
    let m = /^\/v1\/orders\/([^/]+)\/payments$/.exec(path);
    if (m) return Response.json({ items: orderPays.get(decodeURIComponent(m[1])) ?? [] });
    m = /^\/v1\/orders\/([^/]+)$/.exec(path);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const o = orders.get(id);
      return o ? Response.json({ id, ...o }) : Response.json({ error: { description: "no such order" } }, { status: 404 });
    }
    m = /^\/v1\/payments\/([^/]+)\/capture$/.exec(path);
    if (m && method === "POST") {
      const id = decodeURIComponent(m[1]);
      captures.push({ id, body });
      for (const [oid, list] of orderPays) {
        const pay = list.find((x) => x.id === id);
        if (pay) {
          pay.status = "captured";
          orders.get(oid)!.status = "paid";
          return Response.json(pay);
        }
      }
      return Response.json({ error: { description: "no such payment" } }, { status: 400 });
    }
    m = /^\/v1\/payments\/([^/]+)$/.exec(path);
    if (m) {
      const id = decodeURIComponent(m[1]);
      for (const list of orderPays.values()) {
        const pay = list.find((x) => x.id === id);
        if (pay) return Response.json(pay);
      }
      return Response.json({ id, method: "card" });
    }
    if (path === "/v1/customers" && method === "POST") return Response.json({ id: "cust_r1386" });
    if (/^\/v1\/customers\/[^/]+\/tokens$/.test(path)) return Response.json({ items: [] });
    if (/^\/v1\/subscriptions\/[^/]+\/cancel$/.test(path)) return Response.json({ status: "cancelled" });
    return Response.json({ error: { description: `unexpected ${path}` } }, { status: 404 });
  }) as typeof fetch;
}

beforeAll(async () => {
  db = (await import("../lib/db")).db;
  svc = await import("../lib/billing/service");
  settings = await import("../lib/settings");
  autorenew = await import("../lib/billing/autorenew");
  access = await import("../lib/billing/access");
  hook = await import("../app/api/billing/webhooks/razorpay/route");
  verifyRoute = await import("../app/api/billing/razorpay/verify/route");
  statusRoute = await import("../app/api/billing/payments/[id]/route");
  await (await import("../lib/billing/plans")).ensurePlans();
  await settings.saveConfig("payments", { provider: "razorpay", mode: "test", razorpay: { keyId: "rzp_test_r1386", keySecret: KEY_SECRET, webhookSecret: WEBHOOK_SECRET } });
  installFake();
}, 60_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  delete g.__r1386User;
  await settings.saveConfig("payments", { provider: "mock", mode: "test" });
});

let n = 0;
const mkUser = async (tag: string) => db.user.create({ data: { name: `R1386 ${tag}`, email: `r1386-${tag}-${++n}-${Date.now()}@test.dev`, passwordHash: "x" } });
const asOwner = (u: { id: string }) => { g.__r1386User = { ...u, actor: null, role: "owner", joinedAt: new Date(), scope: null }; };

const sign = (raw: string) => createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex");
let evN = 0;
const send = (ev: unknown, eventId: string | null = `evt_r1386_${++evN}`) => {
  const raw = JSON.stringify(ev);
  return hook.POST(new NextRequest("http://localhost/api/billing/webhooks/razorpay", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-razorpay-signature": sign(raw), ...(eventId ? { "x-razorpay-event-id": eventId } : {}) } }));
};
const payEntity = (orderId: string, over: Record<string, unknown> = {}) => {
  const o = orders.get(orderId);
  return { id: `pay_${orderId}`, order_id: orderId, amount: o?.amount, currency: o?.currency, status: "captured", notes: o?.notes ?? {}, ...over };
};
const orderPaid = (orderId: string, pay: Record<string, unknown> = {}, order: Record<string, unknown> = {}) => {
  const o = orders.get(orderId);
  return { event: "order.paid", payload: { order: { entity: { id: orderId, amount: o?.amount, currency: o?.currency, status: "paid", notes: o?.notes ?? {}, ...order } }, payment: { entity: payEntity(orderId, pay) } } };
};
const captured = (orderId: string, pay: Record<string, unknown> = {}) => ({ event: "payment.captured", payload: { payment: { entity: payEntity(orderId, pay) } } });
const counts = async (userId: string) => ({
  active: await db.subscription.count({ where: { userId, status: "active" } }),
  invoices: await db.invoice.count({ where: { userId } }),
});
async function started(tag: string, plan = "creator") {
  const u = await mkUser(tag);
  const start = await svc.startCheckout(u.id, plan);
  if (start.kind !== "razorpay") throw new Error(`expected a razorpay checkout, got ${start.kind}`);
  return { u, paymentId: start.paymentId, orderId: start.orderId };
}
const verify = (body: unknown) =>
  verifyRoute.POST(new NextRequest("http://localhost/api/billing/razorpay/verify", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "http://localhost", host: "localhost" } }), {} as never);
const callbackSig = (orderId: string, payId: string) => createHmac("sha256", KEY_SECRET).update(`${orderId}|${payId}`).digest("hex");
const thrown = async (p: Promise<unknown>) => p.then(() => null, (e) => e as { status?: number; code?: string; extra?: Record<string, unknown> });
const eventRow = (eventId: string) => db.gatewayEvent.findUnique({ where: { provider_eventId: { provider: "razorpay", eventId } } });

// ------------------------------------------------------------------ pure rules

describe("R1386 verdict (pure)", () => {
  const ours = { id: "pmt_1", provider: "razorpay", amountMinor: 49900, currency: "INR" };
  const pay = { id: "pay_1", order_id: "order_1", amount: 49900, currency: "INR", status: "captured" };
  const order = { id: "order_1", amount: 49900, currency: "INR", status: "paid", notes: { paymentId: "pmt_1" } };

  test("only a captured payment for exactly our order, amount and currency passes", () => {
    expect(verdictForRazorpay(ours, "order_1", pay, order)).toEqual({ ok: true, gatewayPaymentId: "pay_1" });
    expect(verdictForRazorpay(ours, "order_1", pay)).toEqual({ ok: true, gatewayPaymentId: "pay_1" });
    expect(verdictForRazorpay(ours, "order_1", pay, { ...order, status: undefined })).toMatchObject({ ok: true });
    const no = (r: ReturnType<typeof verdictForRazorpay>) => (r.ok ? "ok" : r.reason);
    expect(no(verdictForRazorpay({ ...ours, provider: "stripe" }, "order_1", pay, order))).toBe("not a Razorpay payment");
    expect(no(verdictForRazorpay(ours, "order_1", null, order))).toBe("no payment in the event");
    expect(no(verdictForRazorpay(ours, "order_1", { ...pay, id: "" }, order))).toBe("no payment in the event");
    expect(no(verdictForRazorpay(ours, "order_1", { ...pay, order_id: "order_2" }, order))).toBe("the payment is for another order");
    expect(no(verdictForRazorpay(ours, "", pay, order))).toBe("the payment is for another order");
    expect(no(verdictForRazorpay(ours, "order_1", { ...pay, amount: 100 }, order))).toBe("amount 100 is not 49900");
    expect(no(verdictForRazorpay(ours, "order_1", { ...pay, currency: "USD" }, order))).toBe("currency USD is not INR");
    expect(no(verdictForRazorpay(ours, "order_1", { ...pay, status: "failed" }, order))).toBe("payment status failed");
    expect(no(verdictForRazorpay(ours, "order_1", { ...pay, status: undefined }, order))).toBe("payment status missing");
    expect(no(verdictForRazorpay(ours, "order_1", pay, { ...order, id: "order_9" }))).toBe("the order is not the paid one");
    expect(no(verdictForRazorpay(ours, "order_1", pay, { ...order, amount: 1 }))).toBe("the order is for other money");
    expect(no(verdictForRazorpay(ours, "order_1", pay, { ...order, notes: { paymentId: "pmt_other" } }))).toBe("the order names another payment");
    expect(no(verdictForRazorpay(ours, "order_1", pay, { ...order, status: "attempted" }))).toBe("order status attempted");
  });

  test("an authorized payment is only ever capturable when everything else matches", () => {
    expect(verdictForRazorpay(ours, "order_1", { ...pay, status: "authorized" }, order)).toEqual({ ok: false, reason: "authorized, not captured", capturable: true });
    expect(verdictForRazorpay(ours, "order_1", { ...pay, status: "authorized", amount: 1 }, order)).not.toHaveProperty("capturable");
    expect(verdictForRazorpay(ours, "order_1", { ...pay, status: "authorized", currency: "USD" }, order)).not.toHaveProperty("capturable");
    expect(verdictForRazorpay(ours, "order_1", { ...pay, status: "authorized" }, { ...order, notes: { paymentId: "x" } })).not.toHaveProperty("capturable");
  });

  test("a renewal charge must be captured at the subscription's own price", () => {
    const sub = { priceMinor: 49900, currency: "INR" };
    expect(renewalVerdict(sub, { amount: 49900, currency: "INR", status: "captured" })).toEqual({ ok: true });
    expect(renewalVerdict(sub, { amount: 100, currency: "INR", status: "captured" })).toEqual({ ok: false, reason: "amount 100 is not 49900" });
    expect(renewalVerdict(sub, { amount: 49900, currency: "USD", status: "captured" })).toEqual({ ok: false, reason: "currency USD is not INR" });
    expect(renewalVerdict(sub, { amount: 49900, currency: "INR", status: "authorized" })).toEqual({ ok: false, reason: "payment status authorized" });
  });

  test("a production webhook over plain http is refused; Cloudflare's scheme wins over x-forwarded-proto", () => {
    expect(plainHttpHook({ forwardedProto: "http", cfVisitor: null }, false)).toBe(false);
    expect(plainHttpHook({ forwardedProto: null, cfVisitor: null }, true)).toBe(false);
    expect(plainHttpHook({ forwardedProto: "https", cfVisitor: null }, true)).toBe(false);
    expect(plainHttpHook({ forwardedProto: "http", cfVisitor: null }, true)).toBe(true);
    expect(plainHttpHook({ forwardedProto: "https, http", cfVisitor: null }, true)).toBe(false);
    expect(plainHttpHook({ forwardedProto: "http", cfVisitor: '{"scheme":"https"}' }, true)).toBe(false);
    expect(plainHttpHook({ forwardedProto: "https", cfVisitor: '{"scheme":"http"}' }, true)).toBe(true);
  });

  test("only a full refund counts", () => {
    expect(isFullRefund({ refund_status: "full" })).toBe(true);
    expect(isFullRefund({ amount: 500, amount_refunded: 500 })).toBe(true);
    expect(isFullRefund({ amount: 500, amount_refunded: 100, refund_status: "partial" })).toBe(false);
    expect(isFullRefund(null)).toBe(false);
  });
});

describe("R1386 states (pure)", () => {
  const now = new Date("2026-12-06T10:00:00Z");
  const later = new Date("2027-01-06T10:00:00Z");
  const earlier = new Date("2026-11-06T10:00:00Z");
  const sub = (o: Partial<{ status: string; currentPeriodEnd: Date; cancelAtPeriodEnd: boolean; endReason: string | null }>) => ({ status: "active", currentPeriodEnd: later, cancelAtPeriodEnd: false, endReason: null, ...o });

  test("the seven states, including rows from before endReason existed", () => {
    expect(paymentState("pending")).toBe("pending");
    expect(paymentState("succeeded")).toBe("active");
    expect(paymentState("failed")).toBe("failed");
    expect(paymentState("refunded")).toBe("refunded");
    expect(subscriptionState(sub({}), now)).toBe("active");
    expect(subscriptionState(sub({ cancelAtPeriodEnd: true }), now)).toBe("cancelled");
    expect(subscriptionState(sub({ currentPeriodEnd: earlier }), now)).toBe("expired");
    expect(subscriptionState(sub({ status: "suspended", endReason: "dispute" }), now)).toBe("suspended");
    expect(subscriptionState(sub({ status: "canceled", endReason: "refunded" }), now)).toBe("refunded");
    expect(subscriptionState(sub({ status: "canceled", endReason: "chargeback" }), now)).toBe("refunded");
    expect(subscriptionState(sub({ status: "canceled", endReason: "cancelled" }), now)).toBe("expired");
    expect(subscriptionState(sub({ status: "canceled", endReason: "replaced" }), now)).toBe("cancelled");
    expect(subscriptionState(sub({ status: "canceled" }), now, { refunded: true })).toBe("refunded");
    expect(subscriptionState(sub({ status: "canceled", cancelAtPeriodEnd: true }), now)).toBe("expired");
    expect(subscriptionState(sub({ status: "canceled" }), now)).toBe("cancelled");
  });

  test("the billing page names a plan on hold, a payment being verified and a refund", () => {
    expect(billingStatus({ current: null, held: { kind: "suspended", planName: "Creator", at: now.toISOString() } }, now)).toEqual({ key: "suspended", label: "On hold", tone: "bad", date: null, dateLabel: null, planName: "Creator" });
    expect(billingStatus({ current: null, verifying: true }, now)).toMatchObject({ key: "pending", label: "Verifying payment" });
    expect(billingStatus({ current: null, held: { kind: "refunded", planName: "Creator", at: now.toISOString() } }, now)).toMatchObject({ key: "refunded", label: "Refunded", date: now.toISOString() });
    expect(billingStatus({ current: null }, now)).toEqual({ key: "free", label: "Free", tone: "muted", date: null, dateLabel: null });
  });

  test("an account the team put on hold shows On hold, even over a live subscription", () => {
    const live = { planSlug: "creator", planName: "Creator", priceMinor: 40900, currency: "INR", interval: "month", periodEnd: later.toISOString(), cancelAtPeriodEnd: false, pausedUntil: null, provider: "razorpay", autoRenew: true, gift: false };
    expect(billingStatus({ current: live }, now)).toMatchObject({ key: "active", label: "Active" });
    expect(billingStatus({ current: live, accountHeld: true }, now)).toEqual({ key: "suspended", label: "On hold", tone: "bad", date: null, dateLabel: null, hold: "account", planName: "Creator" });
    expect(billingStatus({ current: null, accountHeld: true }, now)).toEqual({ key: "suspended", label: "On hold", tone: "bad", date: null, dateLabel: null, hold: "account" });
    expect(billingStatus({ current: null, held: { kind: "suspended", planName: "Creator", at: now.toISOString() } }, now).hold).toBeUndefined();
    const view = readFileSync("components/billing/BillingView.tsx", "utf8");
    expect(view).toContain('s.hold === "account"');
    expect(view).toContain("Your account is on hold, so Free limits apply for now");
    expect(readFileSync("app/(studio)/billing/page.tsx", "utf8")).toContain("accountHeld: !!me?.suspendedAt");
  });
});

// ------------------------------------------------------------------ the checkout callback never grants

describe("R1386 checkout callback", () => {
  test("a signed callback stays pending with verifyingAt set, however often it is replayed; a bad one writes nothing", async () => {
    const { u, paymentId, orderId } = await started("cb");
    asOwner(u);
    const bad = await verify({ paymentId, razorpay_order_id: orderId, razorpay_payment_id: "pay_cb", razorpay_signature: "0".repeat(64) });
    expect(bad.status).toBe(400);
    expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).verifyingAt).toBeNull();
    const body = { paymentId, razorpay_order_id: orderId, razorpay_payment_id: "pay_cb", razorpay_signature: callbackSig(orderId, "pay_cb") };
    for (let i = 0; i < 3; i++) {
      const r = await verify(body);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ ok: true, paymentId, state: "pending", invoice: null });
    }
    const p = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(p.status).toBe("pending");
    expect(p.verifyingAt).toBeInstanceOf(Date);
    expect(p.confirmedVia).toBeNull();
    expect(await counts(u.id)).toEqual({ active: 0, invoices: 0 });
    // the popup reporting a failure after a signed success is an earlier attempt, not the outcome
    expect((await verify({ paymentId, razorpay_order_id: orderId, failed: "Card declined" })).status).toBe(200);
    expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("pending");
  });
});

describe("R1386 a signed success after a failed try", () => {
  const get = (id: string) => statusRoute.GET(new NextRequest(`http://localhost/api/billing/payments/${id}`, { headers: { host: "localhost" } }), { params: { id } } as never);

  test("a failed payment the buyer then pays is pending and verifying again, and the status poll settles it", async () => {
    const { u, paymentId, orderId } = await started("retry");
    asOwner(u);
    expect((await verify({ paymentId, razorpay_order_id: orderId, failed: "Card declined" })).status).toBe(200);
    expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({ status: "failed", verifyingAt: null });
    // Razorpay has not listed the retry yet when the callback lands, so the inline check finds nothing
    const r = await verify({ paymentId, razorpay_order_id: orderId, razorpay_payment_id: `pay_${orderId}`, razorpay_signature: callbackSig(orderId, `pay_${orderId}`) });
    expect(await r.json()).toEqual({ ok: true, paymentId, state: "pending", invoice: null });
    const p = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(p).toMatchObject({ status: "pending", failureReason: null });
    expect(p.verifyingAt).toBeInstanceOf(Date);
    expect(await counts(u.id)).toEqual({ active: 0, invoices: 0 });
    await db.payment.update({ where: { id: paymentId }, data: { verifyingAt: new Date(Date.now() - 30_000) } });
    orders.get(orderId)!.status = "paid";
    orderPays.set(orderId, [payEntity(orderId)]);
    expect((await (await get(paymentId)).json()).receipt).toMatchObject({ state: "paid", kind: "plan" });
    expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({ status: "succeeded", confirmedVia: "reconcile" });
    expect(await counts(u.id)).toEqual({ active: 1, invoices: 1 });
  });

  test("a replayed signed callback keeps the first verifyingAt", async () => {
    const { u, paymentId, orderId } = await started("retry-replay");
    asOwner(u);
    const body = { paymentId, razorpay_order_id: orderId, razorpay_payment_id: "pay_rr", razorpay_signature: callbackSig(orderId, "pay_rr") };
    await verify(body);
    const first = new Date(Date.now() - 60_000);
    await db.payment.update({ where: { id: paymentId }, data: { verifyingAt: first } });
    await verify(body);
    expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).verifyingAt?.getTime()).toBe(first.getTime());
  });

  test("a refunded or succeeded payment is never moved back to pending", async () => {
    for (const status of ["refunded", "succeeded"] as const) {
      const { u, paymentId, orderId } = await started(`retry-${status}`);
      asOwner(u);
      await db.payment.update({ where: { id: paymentId }, data: { status } });
      const r = await verify({ paymentId, razorpay_order_id: orderId, razorpay_payment_id: `pay_x${status}`, razorpay_signature: callbackSig(orderId, `pay_x${status}`) });
      expect(r.status).toBe(200);
      expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({ status, verifyingAt: null });
    }
  });
});

// ------------------------------------------------------------------ webhook grants once

describe("R1386 webhook", () => {
  test("order.paid grants once and records who confirmed it; the same event id is a duplicate; a new id adds nothing", async () => {
    const { u, paymentId, orderId } = await started("op");
    const first = await send(orderPaid(orderId), "evt_r1386_op");
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ received: true });
    const p = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(p).toMatchObject({ status: "succeeded", gatewayPaymentId: `pay_${orderId}`, confirmedVia: "webhook" });
    expect(await eventRow("evt_r1386_op")).toMatchObject({ status: "processed", paymentId, attempts: 1, event: "order.paid" });
    const dup = await send(orderPaid(orderId), "evt_r1386_op");
    expect(await dup.json()).toEqual({ received: true, duplicate: true });
    expect((await send(orderPaid(orderId))).status).toBe(200);
    expect(await counts(u.id)).toEqual({ active: 1, invoices: 1 });
  });

  test("payment.captured alone activates; a later order.paid is a no-op", async () => {
    const { u, paymentId, orderId } = await started("cap");
    expect((await send(captured(orderId))).status).toBe(200);
    expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({ status: "succeeded", confirmedVia: "webhook" });
    expect((await send(orderPaid(orderId))).status).toBe(200);
    expect(await counts(u.id)).toEqual({ active: 1, invoices: 1 });
  });

  test("an event without Razorpay's id is keyed on its signed body", async () => {
    const { u, orderId } = await started("nokey");
    const ev = orderPaid(orderId);
    expect((await send(ev, null)).status).toBe(200);
    expect(await (await send(ev, null)).json()).toEqual({ received: true, duplicate: true });
    expect(await counts(u.id)).toEqual({ active: 1, invoices: 1 });
  });

  test("wrong amount, wrong currency, a failed status or notes naming another payment grant nothing and are flagged", async () => {
    const cases: [string, (o: string) => unknown][] = [
      ["amount", (o) => orderPaid(o, { amount: 100 })],
      ["currency", (o) => orderPaid(o, { currency: "USD" })],
      ["status", (o) => captured(o, { status: "failed" })],
      ["notes", (o) => orderPaid(o, {}, { notes: { paymentId: "pmt_someone_else" } })],
    ];
    for (const [tag, ev] of cases) {
      const { u, paymentId, orderId } = await started(`mm-${tag}`);
      const id = `evt_r1386_mm_${tag}`;
      expect((await send(ev(orderId), id)).status).toBe(200);
      expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("pending");
      expect(await counts(u.id)).toEqual({ active: 0, invoices: 0 });
      expect(await eventRow(id)).toMatchObject({ status: "mismatch", paymentId });
      expect(await db.adminEvent.count({ where: { kind: "payment_review", title: { contains: paymentId } } })).toBe(1);
    }
  });

  test("an order Outlly never created is ignored", async () => {
    orders.set("order_r1386_foreign", { amount: 49900, currency: "INR", notes: {}, status: "paid" });
    expect((await send(orderPaid("order_r1386_foreign"), "evt_r1386_foreign")).status).toBe(200);
    expect((await eventRow("evt_r1386_foreign"))?.status).toBe("ignored");
  });

  test("a refund that overtakes order.paid leaves the payment refunded and starts no plan", async () => {
    const { u, paymentId, orderId } = await started("rfirst");
    const amount = orders.get(orderId)!.amount;
    await send({ event: "refund.processed", payload: { payment: { entity: { id: `pay_${orderId}`, order_id: orderId, amount, amount_refunded: amount, refund_status: "full" } }, refund: { entity: { id: "rfnd_r1386" } } } });
    expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("refunded");
    await send(orderPaid(orderId));
    expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("refunded");
    expect(await counts(u.id)).toEqual({ active: 0, invoices: 0 });
  });

  test("a failure while applying answers 500 and marks the event failed; Razorpay's retry applies it", async () => {
    const u = await mkUser("throw");
    const plan = await db.plan.findFirstOrThrow({ where: { slug: "creator" } });
    // a plan payment with no plan makes completePayment throw: the stand-in for any crash mid-event
    const p = await db.payment.create({ data: { userId: u.id, amountMinor: 49900, currency: "INR", interval: "month", provider: "razorpay", status: "pending", providerRef: "order_r1386_throw" } });
    orders.set("order_r1386_throw", { amount: 49900, currency: "INR", notes: { paymentId: p.id }, status: "paid" });
    const res = await send(orderPaid("order_r1386_throw"), "evt_r1386_throw");
    expect(res.status).toBe(500);
    expect(await eventRow("evt_r1386_throw")).toMatchObject({ status: "failed", attempts: 1 });
    await db.payment.update({ where: { id: p.id }, data: { planId: plan.id } });
    expect((await send(orderPaid("order_r1386_throw"), "evt_r1386_throw")).status).toBe(200);
    expect(await eventRow("evt_r1386_throw")).toMatchObject({ status: "processed", attempts: 2, paymentId: p.id });
    expect(await counts(u.id)).toEqual({ active: 1, invoices: 1 });
  });
});

// ------------------------------------------------------------------ renewals

describe("R1386 renewals", () => {
  async function mandate(tag: string, status = "active") {
    const u = await mkUser(tag);
    const plan = await db.plan.findFirstOrThrow({ where: { slug: "creator" } });
    const end = new Date(Date.now() + 2 * 86_400_000);
    const s = await db.subscription.create({ data: { userId: u.id, planId: plan.id, status, priceMinor: 49900, currency: "INR", interval: "month", provider: "razorpay", providerSubId: `sub_r1386_${tag}_${n}`, currentPeriodStart: new Date(), currentPeriodEnd: end, autoRenew: true } });
    return { u, s, end };
  }

  test("a charge at the wrong amount is recorded as stray and never extends the plan", async () => {
    const { s, end } = await mandate("wrongamt");
    const r = await autorenew.renewFromCharge(s.providerSubId!, { id: "pay_r1386_wrongamt", amount: 100, currency: "INR", status: "captured" });
    expect(r?.stray).toBe(true);
    expect((await db.subscription.findUniqueOrThrow({ where: { id: s.id } })).currentPeriodEnd.getTime()).toBe(end.getTime());
    expect(await db.adminEvent.count({ where: { kind: "payment_review", title: { contains: "amount 100 is not 49900" } } })).toBeGreaterThan(0);
  });

  test("a charge that isn't captured records nothing", async () => {
    const { s } = await mandate("authonly");
    expect(await autorenew.renewFromCharge(s.providerSubId!, { id: "pay_r1386_authonly", amount: 49900, currency: "INR", status: "authorized" })).toBeNull();
    expect(await db.payment.count({ where: { providerRef: "pay_r1386_authonly" } })).toBe(0);
  });

  test("a charge on a plan on hold is stray", async () => {
    const { s, end } = await mandate("onhold", "suspended");
    const r = await autorenew.renewFromCharge(s.providerSubId!, { id: "pay_r1386_onhold", amount: 49900, currency: "INR", status: "captured" });
    expect(r?.stray).toBe(true);
    expect(await db.subscription.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ status: "suspended", currentPeriodEnd: end });
  });

  test("a full refund of a renewal, matched by its payment id, ends the plan", async () => {
    const { u, s } = await mandate("rnwrefund");
    const r = await autorenew.renewFromCharge(s.providerSubId!, { id: "pay_r1386_rnw", amount: 49900, currency: "INR", status: "captured" });
    expect(r?.stray).toBeFalsy();
    expect(await db.payment.findUniqueOrThrow({ where: { id: r!.paymentId } })).toMatchObject({ gatewayPaymentId: "pay_r1386_rnw", confirmedVia: "webhook" });
    await send({ event: "refund.processed", payload: { payment: { entity: { id: "pay_r1386_rnw", amount: 49900, amount_refunded: 49900, refund_status: "full" } }, refund: { entity: { id: "rfnd_r1386_rnw" } } } });
    expect((await db.payment.findUniqueOrThrow({ where: { id: r!.paymentId } })).status).toBe("refunded");
    expect(await db.subscription.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ status: "canceled", endReason: "refunded" });
    expect((await counts(u.id)).active).toBe(0);
  });
});

// ------------------------------------------------------------------ disputes (D3 option a)

describe("R1386 disputes", () => {
  const dispute = (event: string, orderId: string) => ({ event, payload: { payment: { entity: { id: `pay_${orderId}`, order_id: orderId } }, dispute: { entity: { id: `disp_${orderId}`, reason_code: "fraud" } } } });

  test("created puts the plan on hold with no paid access; won puts it back", async () => {
    const { u, orderId } = await started("dwon");
    await send(orderPaid(orderId));
    await send(dispute("payment.dispute.created", orderId));
    expect(await db.subscription.findFirstOrThrow({ where: { userId: u.id } })).toMatchObject({ status: "suspended", endReason: "dispute" });
    expect((await access.accessFor(u.id)).best).toMatchObject({ source: "free", plan: { slug: "free" } });
    await send(dispute("payment.dispute.won", orderId));
    expect(await db.subscription.findFirstOrThrow({ where: { userId: u.id } })).toMatchObject({ status: "active", endReason: null });
    expect((await access.accessFor(u.id)).best?.plan.slug).toBe("creator");
  });

  test("lost ends the plan as a chargeback and refunds the payment", async () => {
    const { u, paymentId, orderId } = await started("dlost");
    await send(orderPaid(orderId));
    await send(dispute("payment.dispute.created", orderId));
    await send(dispute("payment.dispute.lost", orderId));
    expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("refunded");
    expect(await db.subscription.findFirstOrThrow({ where: { userId: u.id } })).toMatchObject({ status: "canceled", endReason: "chargeback" });
    await send(dispute("payment.dispute.won", orderId)); // too late to restore anything
    expect((await counts(u.id)).active).toBe(0);
  });
});

// ------------------------------------------------------------------ no pay-again while verifying

describe("R1386 no second checkout while a payment is verifying", () => {
  test("checkout answers 409 PAYMENT_VERIFYING with that payment, without a new order; after 24 h it opens again", async () => {
    const { u, paymentId } = await started("hold");
    await db.payment.update({ where: { id: paymentId }, data: { verifyingAt: new Date() } });
    const before = orderBodies.length;
    expect(await thrown(svc.startCheckout(u.id, "creator"))).toMatchObject({ status: 409, code: "PAYMENT_VERIFYING", extra: { paymentId } });
    expect(orderBodies.length).toBe(before);
    await db.payment.update({ where: { id: paymentId }, data: { verifyingAt: new Date(Date.now() - 25 * 3_600_000) } });
    expect((await svc.startCheckout(u.id, "creator")).kind).toBe("razorpay");
  });

  test("a verifying payment Razorpay has meanwhile captured is confirmed, not charged again", async () => {
    const { u, paymentId, orderId } = await started("holdpaid");
    await db.payment.update({ where: { id: paymentId }, data: { verifyingAt: new Date() } });
    orders.get(orderId)!.status = "paid";
    orderPays.set(orderId, [payEntity(orderId)]);
    expect(await thrown(svc.startCheckout(u.id, "creator"))).toMatchObject({ status: 409, code: "PAYMENT_CONFIRMED", extra: { paymentId } });
    expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({ status: "succeeded", confirmedVia: "reconcile" });
  });

  test("a top-up waits the same way", async () => {
    const { u, orderId } = await started("holdpack");
    await send(orderPaid(orderId));
    await settings.saveConfig("topups", { enabled: true, packs: [{ id: "r1386-seat", kind: "seat", units: 1, priceMinor: 9900, prices: {}, days: 30, label: "Test seat", plans: [] }] });
    try {
      const pack = (await svc.topUpOffer(u.id)).packs.find((p) => p.id === "r1386-seat" && !p.block);
      if (!pack) throw new Error("the test pack is not on sale");
      const start = await svc.startTopUp(u.id, pack.id);
      await db.payment.update({ where: { id: start.paymentId }, data: { verifyingAt: new Date() } });
      expect(await thrown(svc.startTopUp(u.id, pack.id))).toMatchObject({ status: 409, code: "PAYMENT_VERIFYING", extra: { paymentId: start.paymentId } });
      // a pack waiting doesn't block a plan change
      expect((await svc.startCheckout(u.id, "studio")).kind).toBe("razorpay");
    } finally {
      await settings.saveConfig("topups", { enabled: false, packs: TOPUP_DEFAULT.packs });
    }
  });
});

// ------------------------------------------------------------------ the status endpoint

describe("R1386 status endpoint", () => {
  const get = (id: string) => statusRoute.GET(new NextRequest(`http://localhost/api/billing/payments/${id}`, { headers: { host: "localhost" } }), { params: { id } } as never);

  test("the owner sees the receipt; another account gets 404 and a teammate is refused", async () => {
    const { u, paymentId } = await started("status");
    asOwner(u);
    const r = await get(paymentId);
    expect(r.status).toBe(200);
    expect((await r.json()).receipt).toMatchObject({ paymentId, kind: "plan", state: "pending" });
    asOwner(await mkUser("stranger"));
    expect((await get(paymentId)).status).toBe(404);
    g.__r1386User = { ...u, actor: { id: "m1", name: "Ed", email: "ed@test.dev" }, role: "editor", joinedAt: new Date(), scope: null };
    expect((await get(paymentId)).status).toBe(403); // billing is owner only (ROLE), before the route's own actor check
    g.__r1386User = { ...u, actor: { id: "m2", name: "Al", email: "al@test.dev" }, role: "admin", joinedAt: new Date(), scope: null };
    expect([403, 404]).toContain((await get(paymentId)).status);
  });

  test("a payment verifying for over 20 s is asked about, and settles", async () => {
    const { u, paymentId, orderId } = await started("status-rc");
    asOwner(u);
    await db.payment.update({ where: { id: paymentId }, data: { verifyingAt: new Date(Date.now() - 30_000) } });
    orders.get(orderId)!.status = "paid";
    orderPays.set(orderId, [payEntity(orderId)]);
    const r = await get(paymentId);
    expect((await r.json()).receipt).toMatchObject({ state: "paid", kind: "plan" });
    expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({ confirmedVia: "reconcile", gatewayPaymentId: `pay_${orderId}` });
  });

  test("the slip says exactly what was asked for", () => {
    const s = readFileSync("components/billing/PaymentReceipt.tsx", "utf8");
    for (const line of [
      "Verifying your payment. Your subscription will activate once confirmation is received.",
      "Payment successful! Your Outlly plan is now active.",
      "Verifying your payment. Your pack will be added once confirmation is received.",
      "Payment successful! Your pack is ready to use.",
    ])
      expect(s).toContain(line);
  });
});

// ------------------------------------------------------------------ D1 reconcile

describe("R1386 reconcile (D1)", () => {
  test("paid on Razorpay: granted once via reconcile", async () => {
    const { u, paymentId, orderId } = await started("rc-paid");
    orders.get(orderId)!.status = "paid";
    orderPays.set(orderId, [payEntity(orderId)]);
    expect(await svc.reconcileRazorpay(paymentId)).toBe("paid");
    expect(await svc.reconcileRazorpay(paymentId)).toBe("paid");
    expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({ status: "succeeded", confirmedVia: "reconcile" });
    expect(await counts(u.id)).toEqual({ active: 1, invoices: 1 });
  });

  test("not paid yet: still pending", async () => {
    const { u, paymentId } = await started("rc-unpaid");
    expect(await svc.reconcileRazorpay(paymentId)).toBe("pending");
    expect(await counts(u.id)).toEqual({ active: 0, invoices: 0 });
  });

  test("wrong amount: never granted, flagged once", async () => {
    const { u, paymentId, orderId } = await started("rc-wrong");
    orders.get(orderId)!.status = "paid";
    orderPays.set(orderId, [payEntity(orderId, { amount: 100 })]);
    expect(await svc.reconcileRazorpay(paymentId)).toBe("mismatch");
    expect(await svc.reconcileRazorpay(paymentId)).toBe("mismatch");
    expect(await counts(u.id)).toEqual({ active: 0, invoices: 0 });
    expect(await db.adminEvent.count({ where: { kind: "payment_review", title: { contains: paymentId } } })).toBe(1);
  });

  test("authorized only: captured for exactly our amount and currency, then granted", async () => {
    const { u, paymentId, orderId } = await started("rc-auth");
    orders.get(orderId)!.status = "attempted";
    orderPays.set(orderId, [payEntity(orderId, { status: "authorized" })]);
    const p = await db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(await svc.reconcileRazorpay(paymentId)).toBe("paid");
    expect(captures.filter((c) => c.id === `pay_${orderId}`)).toEqual([{ id: `pay_${orderId}`, body: { amount: p.amountMinor, currency: p.currency } }]);
    expect(await counts(u.id)).toEqual({ active: 1, invoices: 1 });
  });

  test("authorized at the wrong amount is never captured", async () => {
    const { u, paymentId, orderId } = await started("rc-authwrong");
    orders.get(orderId)!.status = "attempted";
    orderPays.set(orderId, [payEntity(orderId, { status: "authorized", amount: 100 })]);
    expect(await svc.reconcileRazorpay(paymentId)).toBe("mismatch");
    expect(captures.some((c) => c.id === `pay_${orderId}`)).toBe(false);
    expect(await counts(u.id)).toEqual({ active: 0, invoices: 0 });
  });

  test("a webhook for money that is only authorized asks Razorpay and captures the same way", async () => {
    const { u, orderId } = await started("rc-hook");
    orders.get(orderId)!.status = "attempted";
    orderPays.set(orderId, [payEntity(orderId, { status: "authorized" })]);
    expect((await send(captured(orderId, { status: "authorized" }))).status).toBe(200);
    expect(captures.some((c) => c.id === `pay_${orderId}`)).toBe(true);
    expect(await counts(u.id)).toEqual({ active: 1, invoices: 1 });
  });

  test("the daily sweep settles what it can and flags a payment stuck verifying, once", async () => {
    const paid = await started("sweep-paid");
    orders.get(paid.orderId)!.status = "paid";
    orderPays.set(paid.orderId, [payEntity(paid.orderId)]);
    const stuck = await started("sweep-stuck");
    await db.payment.update({ where: { id: stuck.paymentId }, data: { verifyingAt: new Date(Date.now() - 40 * 60_000) } });
    const first = await svc.reconcilePending();
    expect(first.paid).toBeGreaterThanOrEqual(1);
    expect(first.flagged).toBeGreaterThanOrEqual(1);
    expect((await db.payment.findUniqueOrThrow({ where: { id: paid.paymentId } })).status).toBe("succeeded");
    const flags = () => db.adminEvent.count({ where: { kind: "payment_review", title: { contains: stuck.paymentId } } });
    expect(await flags()).toBe(1);
    await svc.reconcilePending();
    expect(await flags()).toBe(1);
  });

  test("new orders ask Razorpay for automatic capture", () => {
    expect(orderBodies.length).toBeGreaterThan(0);
    for (const b of orderBodies) expect(b.payment).toEqual({ capture: "automatic", capture_options: { automatic_expiry_period: 12, manual_expiry_period: 7200, refund_speed: "normal" } });
  });
});

// ------------------------------------------------------------------ source pins

describe("R1386 source pins", () => {
  const read = (f: string) => readFileSync(f, "utf8");
  test("the checkout callback can't activate anything", () => {
    expect(read("app/api/billing/razorpay/verify/route.ts")).not.toContain("completePayment");
  });
  test("the browser shows the server's slip, never a ?paid= link for Razorpay", () => {
    const v = read("components/billing/BillingView.tsx");
    expect(v).not.toContain("/billing?paid=");
    expect(v).toContain("await showReceipt(r.paymentId);");
    expect(v).toContain('err.code === "PAYMENT_VERIFYING"');
  });
  test("the admin hint lists every event the webhook needs", () => {
    const f = read("components/admin/IntegrationsForm.tsx");
    for (const e of ["order.paid", "payment.captured", "payment.failed", "refund.processed", "payment.dispute.created", "payment.dispute.won", "payment.dispute.lost", "payment.dispute.closed", "subscription.authenticated", "subscription.activated", "subscription.charged", "subscription.cancelled", "subscription.halted", "subscription.completed", "subscription.paused"])
      expect(f).toContain(`"${e}"`);
  });
  test("the daily cron runs the reconcile sweep", () => {
    expect(read("app/api/cron/retention/route.ts")).toContain("await reconcilePending()");
  });
});
