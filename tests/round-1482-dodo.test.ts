/**
 * R1482: Dodo Payments (merchant of record) for one-time plans and top-ups. Outlly makes one fixed-price product
 * per exact price and caches it; a payment only switches a plan on after Dodo's own record of it matches our row
 * and the product made for its price. Dodo is faked at the fetch level.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import * as realAdminAuth from "../lib/admin/auth";
import {
  cartProduct,
  dodoBase,
  dodoEventAction,
  dodoFullRefund,
  dodoKeyMode,
  dodoVerdict,
  parseProductCache,
  productBody,
  productKey,
  productMatches,
  verifyStandardWebhook,
} from "../lib/billing/dodo-core";
import { historyRows } from "../lib/billing/overview-core";
import { TOPUP_DEFAULT } from "../lib/billing/topups-core";

const realCache = require("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));
const g = globalThis as unknown as { __r1482User?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__r1482User !== undefined ? g.__r1482User : realGetCurrentUser()) }));
mock.module("../lib/admin/auth", () => ({ ...realAdminAuth, getAdmin: async () => null }));

const SECRET_BYTES = randomBytes(24);
const WEBHOOK_SECRET = `whsec_${SECRET_BYTES.toString("base64")}`;
const BASE = "https://test.dodopayments.com";
const realFetch = globalThis.fetch;

const products = new Map<string, any>();
const gone = new Set<string>();
const checkouts: any[] = [];
const payments = new Map<string, any>();
const refunds: any[] = [];
const calls: string[] = [];
let prodN = 0;
let ckN = 0;

function installFake() {
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    if (!url.startsWith(BASE)) return realFetch(input, init);
    const path = url.slice(BASE.length);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body) : {};
    calls.push(`${method} ${path.split("?")[0]}`);
    if (path === "/products" && method === "POST") {
      const id = `pdt_r1482n${++prodN}`;
      products.set(id, { product_id: id, is_recurring: false, ...body });
      return Response.json({ product_id: id });
    }
    if (path.startsWith("/products?")) return Response.json({ items: [] });
    let m = /^\/products\/([^/?]+)$/.exec(path);
    if (m) {
      const id = decodeURIComponent(m[1]);
      return products.has(id) && !gone.has(id) ? Response.json(products.get(id)) : Response.json({ message: "not found" }, { status: 404 });
    }
    if (path === "/checkouts" && method === "POST") {
      checkouts.push(body);
      const id = `cks_r1482n${++ckN}`;
      return Response.json({ session_id: id, checkout_url: `https://test.checkout.dodopayments.com/session/${id}` });
    }
    m = /^\/payments\/([^/?]+)$/.exec(path);
    if (m) {
      const pay = payments.get(decodeURIComponent(m[1]));
      return pay ? Response.json(pay) : Response.json({ message: "not found" }, { status: 404 });
    }
    if (path === "/refunds" && method === "POST") {
      refunds.push(body);
      return Response.json({ refund_id: `rfd_r1482n${refunds.length}`, payment_id: body.payment_id, status: "pending" });
    }
    m = /^\/invoices\/payments\/([^/?]+)$/.exec(path);
    if (m) return payments.has(decodeURIComponent(m[1])) ? new Response("%PDF-1.4 r1482", { headers: { "content-type": "application/pdf" } }) : new Response("", { status: 404 });
    return Response.json({ message: `unexpected ${method} ${path}` }, { status: 404 });
  }) as typeof fetch;
}

let db: typeof import("../lib/db").db;
let svc: typeof import("../lib/billing/service");
let settings: typeof import("../lib/settings");
let providers: typeof import("../lib/billing/providers");
let hook: typeof import("../app/api/billing/webhooks/dodo/route");
let invoiceRoute: typeof import("../app/api/billing/dodo-invoice/[id]/route");

beforeAll(async () => {
  db = (await import("../lib/db")).db;
  svc = await import("../lib/billing/service");
  settings = await import("../lib/settings");
  providers = await import("../lib/billing/providers");
  hook = await import("../app/api/billing/webhooks/dodo/route");
  invoiceRoute = await import("../app/api/billing/dodo-invoice/[id]/route");
  await (await import("../lib/billing/plans")).ensurePlans();
  await settings.saveConfig("payments", { provider: "dodo", mode: "test", dodo: { apiKey: "dodo_test_r1482fake", webhookSecret: WEBHOOK_SECRET } });
  installFake();
}, 60_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  delete g.__r1482User;
  await settings.saveConfig("payments", { provider: "mock", mode: "test" });
  await settings.saveConfig("topups", { enabled: false, packs: TOPUP_DEFAULT.packs });
});

let n = 0;
const mkUser = (tag: string) => db.user.create({ data: { name: `R1482 ${tag}`, email: `r1482-${tag}-${++n}-${Date.now()}@test.dev`, passwordHash: "x" } });
const asOwner = (u: { id: string } | null) => { g.__r1482User = u ? { ...u, actor: null, role: "owner", joinedAt: new Date(), scope: null } : null; };

/** What Dodo records once the buyer pays the checkout that `paymentId` started. */
function buyerPays(paymentId: string, over: Record<string, unknown> = {}) {
  const ck = [...checkouts].reverse().find((c) => c.metadata?.paymentId === paymentId);
  if (!ck) throw new Error("no checkout for this payment");
  const prod = products.get(ck.product_cart[0].product_id);
  const id = `pay_r1482_${payments.size + 1}`;
  payments.set(id, { payment_id: id, status: "succeeded", total_amount: prod.price.price, currency: prod.price.currency, metadata: { ...ck.metadata }, product_cart: ck.product_cart, refund_status: null, ...over });
  return id;
}

const signRaw = (raw: string, id: string, ts: number, key = SECRET_BYTES) => `v1,${createHmac("sha256", key).update(`${id}.${ts}.${raw}`).digest("base64")}`;
let evN = 0;
function send(type: string, data: Record<string, unknown>, opts: { id?: string; ts?: number; sig?: string } = {}) {
  const raw = JSON.stringify({ business_id: "bus_r1482", type, timestamp: new Date().toISOString(), data });
  const id = opts.id ?? `msg_r1482_${++evN}`;
  const ts = opts.ts ?? Math.floor(Date.now() / 1000);
  return hook.POST(new NextRequest("http://localhost/api/billing/webhooks/dodo", { method: "POST", body: raw, headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": opts.sig ?? signRaw(raw, id, ts) } }));
}

describe("Standard Webhooks signature", () => {
  const raw = '{"type":"payment.succeeded"}';
  const now = 1_800_000_000_000;
  const ts = Math.floor(now / 1000);
  const h = (sig: string, t = ts) => ({ id: "msg_1", timestamp: String(t), signature: sig });
  test("a valid v1 signature passes, with or without the whsec_ prefix on the secret", () => {
    const sig = signRaw(raw, "msg_1", ts);
    expect(verifyStandardWebhook(WEBHOOK_SECRET, raw, h(sig), now)).toBe(true);
    expect(verifyStandardWebhook(SECRET_BYTES.toString("base64"), raw, h(sig), now)).toBe(true);
  });
  test("a wrong secret, an edited body or a missing header fails", () => {
    const sig = signRaw(raw, "msg_1", ts);
    expect(verifyStandardWebhook(`whsec_${randomBytes(24).toString("base64")}`, raw, h(sig), now)).toBe(false);
    expect(verifyStandardWebhook(WEBHOOK_SECRET, raw + " ", h(sig), now)).toBe(false);
    expect(verifyStandardWebhook(WEBHOOK_SECRET, raw, { id: null, timestamp: String(ts), signature: sig }, now)).toBe(false);
    expect(verifyStandardWebhook("", raw, h(sig), now)).toBe(false);
  });
  test("older than 5 minutes (or that far ahead) is refused", () => {
    const old = ts - 301;
    expect(verifyStandardWebhook(WEBHOOK_SECRET, raw, h(signRaw(raw, "msg_1", old), old), now)).toBe(false);
    const ahead = ts + 301;
    expect(verifyStandardWebhook(WEBHOOK_SECRET, raw, h(signRaw(raw, "msg_1", ahead), ahead), now)).toBe(false);
    const edge = ts - 299;
    expect(verifyStandardWebhook(WEBHOOK_SECRET, raw, h(signRaw(raw, "msg_1", edge), edge), now)).toBe(true);
  });
  test("any one of several space-separated signatures may match; other versions are skipped", () => {
    const good = signRaw(raw, "msg_1", ts);
    expect(verifyStandardWebhook(WEBHOOK_SECRET, raw, h(`v1,${Buffer.from("nope").toString("base64")} v2,${good.slice(3)} ${good}`), now)).toBe(true);
    expect(verifyStandardWebhook(WEBHOOK_SECRET, raw, h(`v1,${Buffer.from("nope").toString("base64")} v2,${good.slice(3)}`), now)).toBe(false);
  });
});

describe("products and the verdict (pure)", () => {
  const ref = { kind: "plan" as const, ref: "creator", cycle: "month" as const, label: "Creator" };
  test("one product key per exact price", () => {
    expect(productKey(ref, "INR", 49900)).toBe("plan:creator:month:INR:49900");
    expect(productKey({ kind: "topup", ref: "seat-1", cycle: "once" }, "USD", 500)).toBe("topup:seat-1:once:USD:500");
    expect(dodoBase("live")).toBe("https://live.dodopayments.com");
    expect(dodoBase("test")).toBe("https://test.dodopayments.com");
  });
  test("a fixed one-time, tax-inclusive price that nothing on the page can change", () => {
    const b = productBody({ ...ref, cycle: "year" }, "EUR", 9900);
    expect(b.name).toBe("Outlly Creator, 1 year");
    expect(b.tax_category).toBe("saas");
    expect(b.price).toEqual({ type: "one_time_price", price: 9900, currency: "EUR", discount: 0, purchasing_power_parity: false, tax_inclusive: true });
    expect(b.metadata.outlly_key).toBe("plan:creator:year:EUR:9900");
    expect(productBody({ kind: "topup", ref: "p", cycle: "once", label: "5 seats" }, "INR", 100).name).toBe("Outlly top-up: 5 seats");
    expect(productBody(ref, "INR", 100).name).toBe("Outlly Creator, 1 month");
  });
  test("a product is ours only with our key and exactly this price", () => {
    const p = { ...productBody(ref, "INR", 49900), is_recurring: false };
    expect(productMatches(p, "plan:creator:month:INR:49900", "INR", 49900)).toBe(true);
    expect(productMatches(p, "plan:creator:month:INR:49900", "INR", 100)).toBe(false);
    expect(productMatches({ ...p, metadata: {} }, "plan:creator:month:INR:49900", "INR", 49900)).toBe(false);
    expect(productMatches({ ...p, is_recurring: true }, "plan:creator:month:INR:49900", "INR", 49900)).toBe(false);
    expect(productMatches(null, "k", "INR", 1)).toBe(false);
  });
  test("the cache row survives junk", () => {
    expect(parseProductCache('{"a":"pdt_1","b":3,"c":""}')).toEqual({ a: "pdt_1" });
    expect(parseProductCache("not json")).toEqual({});
    expect(parseProductCache("[1]")).toEqual({});
  });
  const ours = { id: "pay_ours", provider: "dodo", amountMinor: 49900, currency: "INR" };
  const good = { payment_id: "pay_d1", status: "succeeded", total_amount: 49900, currency: "INR", metadata: { paymentId: "pay_ours" }, product_cart: [{ product_id: "pdt_1", quantity: 1 }] };
  const isOurs = (id: string) => id === "pdt_1";
  test("good: succeeded, ours, our product, same money", () => {
    expect(dodoVerdict(ours, good, isOurs)).toEqual({ ok: true, gatewayPaymentId: "pay_d1" });
    expect(cartProduct(good)).toBe("pdt_1");
  });
  test("wrong payment, wrong product, other money or not succeeded grants nothing", () => {
    expect(dodoVerdict(ours, { ...good, metadata: { paymentId: "someone_else" } }, isOurs)).toMatchObject({ ok: false });
    expect(dodoVerdict(ours, { ...good, product_cart: [{ product_id: "pdt_other", quantity: 1 }] }, isOurs)).toMatchObject({ ok: false });
    expect(dodoVerdict(ours, { ...good, product_cart: [{ product_id: "pdt_1", quantity: 2 }] }, isOurs)).toMatchObject({ ok: false });
    expect(dodoVerdict(ours, { ...good, product_cart: [{ product_id: "pdt_1", quantity: 1 }, { product_id: "pdt_1", quantity: 1 }] }, isOurs)).toMatchObject({ ok: false });
    expect(dodoVerdict(ours, { ...good, total_amount: 100 }, isOurs)).toMatchObject({ ok: false });
    expect(dodoVerdict(ours, { ...good, currency: "USD" }, isOurs)).toMatchObject({ ok: false });
    expect(dodoVerdict({ ...ours, provider: "stripe" }, good, isOurs)).toMatchObject({ ok: false });
    expect(dodoVerdict(ours, null, isOurs)).toMatchObject({ ok: false });
    expect(dodoVerdict(ours, { ...good, status: "processing" }, isOurs)).toMatchObject({ ok: false, pending: true });
    expect(dodoVerdict(ours, { ...good, status: "failed" }, isOurs)).toMatchObject({ ok: false, failed: true });
    expect(dodoVerdict(ours, { ...good, status: "cancelled" }, isOurs)).toMatchObject({ ok: false, failed: true });
    expect(dodoVerdict(ours, { ...good, status: "weird" }, isOurs)).toMatchObject({ ok: false });
  });
  test("event mapping", () => {
    expect(dodoEventAction("payment.succeeded")).toBe("paid");
    expect(dodoEventAction("payment.failed")).toBe("failed");
    expect(dodoEventAction("payment.cancelled")).toBe("failed");
    expect(dodoEventAction("payment.processing")).toBe("ignore");
    expect(dodoEventAction("refund.succeeded")).toBe("refund");
    expect(dodoEventAction("refund.failed")).toBe("ignore");
    expect(dodoEventAction("dispute.opened")).toBe("dispute_open");
    expect(dodoEventAction("dispute.challenged")).toBe("ignore");
    expect(dodoEventAction("dispute.won")).toBe("dispute_won");
    expect(dodoEventAction("dispute.cancelled")).toBe("dispute_won");
    expect(dodoEventAction("dispute.lost")).toBe("dispute_lost");
    expect(dodoEventAction("dispute.accepted")).toBe("dispute_lost");
    expect(dodoEventAction("dispute.expired")).toBe("dispute_lost");
    expect(dodoEventAction("subscription.active")).toBe("ignore");
    expect(dodoEventAction(undefined)).toBe("ignore");
  });
  test("full refunds only; keys name their mode", () => {
    expect(dodoFullRefund({ is_partial: false })).toBe(true);
    expect(dodoFullRefund({ is_partial: true })).toBe(false);
    expect(dodoFullRefund({}, { refund_status: "full" })).toBe(true);
    expect(dodoFullRefund({ is_partial: false }, { refund_status: "partial" })).toBe(false);
    expect(dodoFullRefund(null)).toBe(false);
    expect(dodoKeyMode("dodo_live_x")).toBe("live");
    expect(dodoKeyMode("dodo_test_x")).toBe("test");
    expect(dodoKeyMode("abc")).toBeNull();
  });
});

describe("checkout, product cache, return and webhook", () => {
  test("Dodo is only the gateway with both the API key and the webhook secret", async () => {
    expect((await svc.activeGateway()).provider).toBe("dodo");
    await settings.saveConfig("payments", { dodo: { apiKey: "dodo_test_r1482fake", webhookSecret: null } } as never);
    try {
      expect(await svc.activeGateway()).toMatchObject({ provider: "mock", misconfigured: true });
    } finally {
      await settings.saveConfig("payments", { dodo: { apiKey: "dodo_test_r1482fake", webhookSecret: WEBHOOK_SECRET } });
    }
  });

  test("a product is made once per exact price, reused, and made again when Dodo no longer has it", async () => {
    const before = prodN;
    const a = await svc.startCheckout((await mkUser("cache-a")).id, "creator");
    expect(a.kind).toBe("redirect");
    if (a.kind !== "redirect") throw new Error("no redirect");
    expect(a.url).toStartWith("https://test.checkout.dodopayments.com/session/");
    expect(prodN).toBe(before + 1);
    const ck = checkouts.at(-1);
    expect(ck.product_cart).toHaveLength(1);
    expect(ck.metadata).toEqual({ paymentId: a.paymentId });
    expect(ck.feature_flags).toEqual({ allow_discount_code: false, allow_currency_selection: false });
    expect(ck.return_url).toEndWith(`/billing?checkout=dodo&p=${a.paymentId}`);
    const pa = await db.payment.findUniqueOrThrow({ where: { id: a.paymentId } });
    expect(pa).toMatchObject({ provider: "dodo", status: "pending", providerRef: a.providerRef });
    expect(ck.billing_currency).toBe(pa.currency);
    const made = products.get(ck.product_cart[0].product_id);
    expect(made.price).toMatchObject({ type: "one_time_price", price: pa.amountMinor, currency: pa.currency, tax_inclusive: true });
    const cacheKey = `plan:creator:${pa.interval}:${pa.currency}:${pa.amountMinor}`;
    const cache = JSON.parse((await db.setting.findUniqueOrThrow({ where: { key: "dodo:products:test" } })).value);
    expect(cache[cacheKey]).toBe(ck.product_cart[0].product_id);

    await svc.startCheckout((await mkUser("cache-b")).id, "creator");
    expect(prodN).toBe(before + 1);
    expect(checkouts.at(-1).product_cart[0].product_id).toBe(ck.product_cart[0].product_id);

    gone.add(ck.product_cart[0].product_id);
    await svc.startCheckout((await mkUser("cache-c")).id, "creator");
    expect(prodN).toBe(before + 2);
    const fresh = checkouts.at(-1).product_cart[0].product_id;
    expect(fresh).not.toBe(ck.product_cart[0].product_id);
    expect(JSON.parse((await db.setting.findUniqueOrThrow({ where: { key: "dodo:products:test" } })).value)[cacheKey]).toBe(fresh);
  });

  test("the return URL grants the plan only after Dodo's own record matches; no Outlly invoice", async () => {
    const u = await mkUser("return");
    const start = await svc.startCheckout(u.id, "creator");
    // nothing paid yet, and a made-up payment id proves nothing
    expect((await svc.confirmDodo(start.paymentId, u.id, "pay_made_up")).state).toBe("pending");
    expect((await svc.confirmDodo(start.paymentId, u.id, undefined)).state).toBe("pending");
    const gid = buyerPays(start.paymentId);
    // another user can't confirm it
    expect((await svc.confirmDodo(start.paymentId, (await mkUser("other")).id, gid)).state).toBe("unknown");
    expect((await svc.confirmDodo(start.paymentId, u.id, gid)).state).toBe("paid");
    const p = await db.payment.findUniqueOrThrow({ where: { id: start.paymentId } });
    expect(p).toMatchObject({ status: "succeeded", gatewayPaymentId: gid, confirmedVia: "return" });
    expect(await db.subscription.findFirst({ where: { userId: u.id, status: "active", provider: "dodo" } })).not.toBeNull();
    expect(await db.invoice.count({ where: { paymentId: p.id } })).toBe(0);
    // repeat (webhook after return) is a no-op
    expect((await svc.confirmDodo(start.paymentId, null, gid, "webhook")).state).toBe("paid");
    expect(await db.subscription.count({ where: { userId: u.id, provider: "dodo" } })).toBe(1);
    expect(await (await import("../lib/billing/invoice")).issueInvoice(p.id).then(() => "issued", (e: Error) => e.message)).toMatch(/Dodo/);
    // the billing history links Dodo's tax invoice instead
    const rows = historyRows([], [{ ...p, failureReason: null }], []);
    expect(rows[0]).toMatchObject({ status: "paid", number: null, taxInvoice: p.id });
  });

  test("a payment for another Outlly payment or another product is a mismatch: nothing granted", async () => {
    const u = await mkUser("mismatch");
    const start = await svc.startCheckout(u.id, "creator");
    const other = buyerPays(start.paymentId, { metadata: { paymentId: "someone_else" } });
    expect((await svc.confirmDodo(start.paymentId, u.id, other)).state).toBe("mismatch");
    const stray = `pdt_stray_${Date.now()}`;
    products.set(stray, { product_id: stray, is_recurring: false, price: { type: "one_time_price", price: 1, currency: "INR", tax_inclusive: true }, metadata: {} });
    const wrongProd = buyerPays(start.paymentId, { product_cart: [{ product_id: stray, quantity: 1 }] });
    expect((await svc.confirmDodo(start.paymentId, u.id, wrongProd)).state).toBe("mismatch");
    expect(await db.payment.findUniqueOrThrow({ where: { id: start.paymentId } })).toMatchObject({ status: "pending", gatewayPaymentId: null });
    expect(await db.subscription.count({ where: { userId: u.id } })).toBe(0);
    expect(await db.gatewayEvent.count({ where: { provider: "dodo", event: "payment_review", entityId: start.paymentId } })).toBe(2);
  });

  test("a product the cache has since replaced still counts when Dodo says it was made for this price", async () => {
    const u = await mkUser("race");
    const start = await svc.startCheckout(u.id, "creator");
    const gid = buyerPays(start.paymentId);
    const row = await db.setting.findUniqueOrThrow({ where: { key: "dodo:products:test" } });
    const map = JSON.parse(row.value);
    for (const k of Object.keys(map)) if (k.startsWith("plan:creator:")) map[k] = "pdt_racing_winner";
    await db.setting.update({ where: { key: row.key }, data: { value: JSON.stringify(map) } });
    try {
      expect((await svc.confirmDodo(start.paymentId, u.id, gid)).state).toBe("paid");
    } finally {
      await db.setting.update({ where: { key: row.key }, data: { value: row.value } });
    }
  });

  test("a signed payment.succeeded confirms it once; a bad, stale or replayed event changes nothing", async () => {
    const u = await mkUser("hook");
    const start = await svc.startCheckout(u.id, "creator");
    const gid = buyerPays(start.paymentId);
    const data = { payload_type: "Payment", payment_id: gid, metadata: { paymentId: start.paymentId }, status: "succeeded" };
    expect((await send("payment.succeeded", data, { sig: "v1,AAAA" })).status).toBe(400);
    expect((await send("payment.succeeded", data, { ts: Math.floor(Date.now() / 1000) - 600 })).status).toBe(400);
    expect((await db.payment.findUniqueOrThrow({ where: { id: start.paymentId } })).status).toBe("pending");
    const r = await send("payment.succeeded", data, { id: "msg_r1482_once" });
    expect(r.status).toBe(200);
    expect(await db.payment.findUniqueOrThrow({ where: { id: start.paymentId } })).toMatchObject({ status: "succeeded", confirmedVia: "webhook", gatewayPaymentId: gid });
    expect(await (await send("payment.succeeded", data, { id: "msg_r1482_once" })).json()).toMatchObject({ duplicate: true });
    expect((await send("subscription.active", { payment_id: gid })).status).toBe(200);
  });

  test("payment.failed fails only a pending payment", async () => {
    const u = await mkUser("failed");
    const start = await svc.startCheckout(u.id, "creator");
    const gid = buyerPays(start.paymentId, { status: "failed" });
    expect((await send("payment.failed", { payment_id: gid, metadata: { paymentId: start.paymentId }, status: "failed" })).status).toBe(200);
    expect((await db.payment.findUniqueOrThrow({ where: { id: start.paymentId } })).status).toBe("failed");
  });

  async function paidPlan(tag: string) {
    const u = await mkUser(tag);
    const start = await svc.startCheckout(u.id, "creator");
    const gid = buyerPays(start.paymentId);
    expect((await svc.confirmDodo(start.paymentId, u.id, gid)).state).toBe("paid");
    const p = await db.payment.findUniqueOrThrow({ where: { id: start.paymentId } });
    return { u, p, gid };
  }

  test("refund.succeeded: a partial refund changes nothing, a full one ends the plan", async () => {
    const { u, p, gid } = await paidPlan("refund");
    expect((await send("refund.succeeded", { payment_id: gid, refund_id: "rfd_part", is_partial: true })).status).toBe(200);
    expect((await db.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("succeeded");
    payments.get(gid).refund_status = "full";
    expect((await send("refund.succeeded", { payment_id: gid, refund_id: "rfd_full", is_partial: false })).status).toBe(200);
    expect((await db.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("refunded");
    expect(await db.subscription.findFirstOrThrow({ where: { userId: u.id, provider: "dodo" } })).toMatchObject({ status: "canceled", endReason: "refunded" });
  });

  test("disputes: opened puts the plan on hold, won lifts it, lost ends it", async () => {
    const { u, p, gid } = await paidPlan("dispute");
    expect((await send("dispute.opened", { payment_id: gid, dispute_id: "dsp_1" })).status).toBe(200);
    expect((await db.subscription.findFirstOrThrow({ where: { userId: u.id, provider: "dodo" } })).status).toBe("suspended");
    expect((await send("dispute.won", { payment_id: gid, dispute_id: "dsp_1" })).status).toBe(200);
    expect((await db.subscription.findFirstOrThrow({ where: { userId: u.id, provider: "dodo" } })).status).toBe("active");
    expect((await send("dispute.lost", { payment_id: gid, dispute_id: "dsp_2" })).status).toBe(200);
    expect((await db.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("refunded");
  });

  test("an admin refund goes to Dodo's payment (not the checkout session) and issues no credit note", async () => {
    const { p, gid } = await paidPlan("admin-refund");
    await svc.refundPayment(p.id, "r1482 test", "asked");
    expect(refunds.at(-1)).toEqual({ payment_id: gid, reason: "asked" });
    expect((await db.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("refunded");
    expect(await db.invoice.count({ where: { paymentId: p.id } })).toBe(0);
  });

  test("a gateway without a refund path throws instead of falling through to Razorpay", async () => {
    const u = await mkUser("unknown-gw");
    const p = await db.payment.create({ data: { userId: u.id, amountMinor: 100, currency: "INR", provider: "weirdpay", providerRef: `wp_${Date.now()}`, status: "succeeded" } });
    const before = calls.length;
    const err = await svc.refundPayment(p.id, "r1482 test", "").then(() => null, (e: any) => e);
    expect(err).toMatchObject({ status: 409, code: "NO_REFUND_API" });
    expect(calls.length).toBe(before);
    expect((await db.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("succeeded");
    const d = await db.payment.create({ data: { userId: u.id, amountMinor: 100, currency: "INR", provider: "dodo", providerRef: `cks_noref_${Date.now()}`, status: "succeeded" } });
    expect(await svc.refundPayment(d.id, "r1482 test", "").then(() => null, (e: any) => e)).toMatchObject({ status: 409, code: "NO_REF" });
  });

  test("top-ups get their own product and the same verdict", async () => {
    const { u } = await paidPlan("topup");
    await settings.saveConfig("topups", { enabled: true, packs: [{ id: "r1482-seat", kind: "seat", units: 1, priceMinor: 9900, prices: {}, days: 30, label: "Test seat", plans: [] }] });
    const pack = (await svc.topUpOffer(u.id)).packs.find((x) => x.id === "r1482-seat" && !x.block);
    if (!pack) throw new Error("the test pack is not on sale");
    const start = await svc.startTopUp(u.id, pack.id);
    const prod = products.get(checkouts.at(-1).product_cart[0].product_id);
    expect(prod.name).toBe("Outlly top-up: Test seat");
    expect(prod.metadata.outlly_key).toStartWith("topup:r1482-seat:once:");
    const gid = buyerPays(start.paymentId);
    expect((await svc.confirmDodo(start.paymentId, u.id, gid)).state).toBe("paid");
    expect(await db.topUp.count({ where: { paymentId: start.paymentId } })).toBe(1);
    expect(await db.invoice.count({ where: { paymentId: start.paymentId } })).toBe(0);
  });

  test("Dodo's tax invoice downloads for the owner only", async () => {
    const { u, p } = await paidPlan("invoice");
    const get = (id: string) => invoiceRoute.GET(new NextRequest(`http://localhost/api/billing/dodo-invoice/${id}`), { params: Promise.resolve({ id }) });
    asOwner(u);
    const ok = await get(p.id);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/pdf");
    expect((await ok.text()).startsWith("%PDF-")).toBe(true);
    asOwner(await mkUser("stranger"));
    expect((await get(p.id)).status).toBe(404);
    asOwner(null);
    expect((await get(p.id)).status).toBe(404);
    delete g.__r1482User;
  });

  test("connection test: key mode mismatch and a rejected key say so", async () => {
    const cfg = await settings.getConfig("payments");
    expect((await providers.dodo.test({ ...cfg, mode: "test", dodo: { ...cfg.dodo, apiKey: "dodo_live_x" } })).message).toContain("live key");
    expect((await providers.dodo.test({ ...cfg, mode: "live", dodo: { ...cfg.dodo, apiKey: "dodo_test_x" } })).message).toContain("test key");
    expect(await providers.dodo.test(cfg)).toMatchObject({ ok: true });
    const prev = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    try {
      expect(await providers.dodo.test(cfg)).toMatchObject({ ok: false });
    } finally {
      globalThis.fetch = prev;
    }
  });
});
