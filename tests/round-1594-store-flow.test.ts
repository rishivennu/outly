/**
 * R1594 Digital Products Store, end to end against the database with Dodo Payments faked at the fetch level and
 * an in-memory file store: publish (Dodo product made and read back), guest checkout (pending order and terms
 * acceptance first), the signed webhook (bad signature, mismatch, duplicate, race), delivery, downloads and their
 * limit, refund, failure, dispute, a product unpublished after a sale, and subscriptions left untouched.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { PDFDocument, StandardFonts } from "pdf-lib";

const realCache = require("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));

const SECRET = `whsec_${randomBytes(24).toString("base64")}`;
const BASE = "https://test.dodopayments.com";
const realFetch = globalThis.fetch;

const products = new Map<string, any>();
const checkouts = new Map<string, any>();
const payments = new Map<string, any>();
const refunds: any[] = [];
let n = 0;

function installFake() {
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    if (!url.startsWith(BASE)) return realFetch(input, init);
    const path = url.slice(BASE.length).split("?")[0];
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body) : {};
    let m: RegExpExecArray | null;
    if (path === "/products" && method === "POST") {
      const id = `pdt_r1594n${++n}`;
      products.set(id, { product_id: id, is_recurring: false, ...body });
      return Response.json({ product_id: id });
    }
    if ((m = /^\/products\/([\w-]+)$/.exec(path))) {
      const p = products.get(m[1]);
      if (!p) return Response.json({ code: "NOT_FOUND" }, { status: 404 });
      if (method === "PATCH") Object.assign(p, body);
      return Response.json(p);
    }
    if (path === "/checkouts" && method === "POST") {
      const id = `cks_r1594n${++n}`;
      checkouts.set(id, { ...body, session_id: id, payment_id: null });
      return Response.json({ session_id: id, checkout_url: `https://test.checkout.dodopayments.com/session/${id}` });
    }
    if ((m = /^\/checkouts\/([\w-]+)$/.exec(path))) {
      const c = checkouts.get(m[1]);
      if (!c) return Response.json({}, { status: 404 });
      return Response.json({ id: c.session_id, payment_id: c.payment_id, payment_status: c.payment_id ? payments.get(c.payment_id)?.status : null, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    }
    if ((m = /^\/payments\/([\w-]+)$/.exec(path))) {
      const p = payments.get(m[1]);
      return p ? Response.json(p) : Response.json({}, { status: 404 });
    }
    if (path === "/refunds" && method === "POST") {
      refunds.push(body);
      return Response.json({ refund_id: `rfd_${++n}` });
    }
    if ((m = /^\/invoices\/payments\/([\w-]+)$/.exec(path))) return new Response(Buffer.from("%PDF-1.4 receipt %%EOF"), { headers: { "content-type": "application/pdf" } });
    return Response.json({ message: `unhandled ${method} ${path}` }, { status: 500 });
  }) as typeof fetch;
}

const files = new Map<string, Uint8Array>();
const fakeFiles = {
  configured: () => true,
  ensureBuckets: async () => {},
  put: async (b: string, k: string, body: Uint8Array) => void files.set(`${b}/${k}`, body),
  get: async (b: string, k: string) => files.get(`${b}/${k}`) ?? null,
  remove: async (b: string, keys: string[]) => keys.forEach((k) => files.delete(`${b}/${k}`)),
  signedUrl: async (b: string, k: string, s: number) => `https://files.test/sign/${b}/${k}?ttl=${s}`,
  publicUrl: (b: string, k: string) => `https://files.test/public/${b}/${k}`,
};

let db: typeof import("../lib/db").db;
let settings: typeof import("../lib/settings");
let store: typeof import("../lib/store/products");
let orders: typeof import("../lib/store/orders");
let core: typeof import("../lib/store/core");
let rules: typeof import("../lib/store/rules");
let hook: typeof import("../app/api/store/webhooks/dodo/route");
let checkoutRoute: typeof import("../app/api/store/checkout/route");
let downloadRoute: typeof import("../app/api/store/download/route");
let origin = "http://localhost:3000";
const ADMIN = { id: "adm_r1594", login: "r1594-admin", role: "owner" };
const META = { ip: "203.0.113.9", userAgent: "r1594-test" };
let productId = "";
let slug = "";

async function pdf(pages = 3) {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) d.addPage([400, 600]).drawText(`Page ${i}`, { x: 50, y: 500, size: 20, font: f });
  return await d.save();
}

function signed(event: string, data: Record<string, unknown>, o: { id?: string; secret?: string; ts?: number } = {}) {
  const raw = JSON.stringify({ business_id: "bus_test", type: event, timestamp: new Date().toISOString(), data });
  const id = o.id ?? `msg_${randomBytes(8).toString("hex")}`;
  const ts = o.ts ?? Math.floor(Date.now() / 1000);
  const key = Buffer.from((o.secret ?? SECRET).slice(6), "base64");
  const sig = `v1,${createHmac("sha256", key).update(`${id}.${ts}.${raw}`).digest("base64")}`;
  return hook.POST(new NextRequest("http://localhost/api/store/webhooks/dodo", { method: "POST", body: raw, headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": sig } }));
}

/** A checkout through the real route, then the order key the return URL carries. */
async function buy(email: string, priceMinor = 13000) {
  const res = await checkoutRoute.POST(
    new NextRequest(`${origin}/api/store/checkout`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ slug, email, name: "Ravi", accept: true, policyVersion: core.STORE_POLICY_VERSION, priceMinor, utm: { utm_source: "instagram" } }),
    }),
    { params: Promise.resolve({}) } as any,
  );
  const body = (await res.json()) as any;
  if (res.status !== 200) return { res, body, ref: "", key: "", session: "", orderId: "" };
  const session = [...checkouts.values()].pop();
  const k = new URL(session.return_url).searchParams.get("k")!;
  const o = await db.digitalProductOrder.findUniqueOrThrow({ where: { ref: body.ref } });
  return { res, body, ref: body.ref as string, key: k, session: session.session_id as string, orderId: o.id };
}

function pay(orderId: string, o: Record<string, unknown> = {}) {
  const id = `pay_${randomBytes(6).toString("hex")}`;
  const row = { payment_id: id, status: "succeeded", total_amount: 13000, tax: 1983, currency: "INR", product_cart: [{ product_id: [...products.keys()][0], quantity: 1 }], metadata: { storeOrderId: orderId }, customer: { email: "reader@example.com", customer_id: "cus_1" }, ...o };
  payments.set(id, row);
  return row;
}

const until = async (f: () => Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await f()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
};

let baseline = { payments: 0, subs: 0 };
beforeAll(async () => {
  db = (await import("../lib/db")).db;
  settings = await import("../lib/settings");
  store = await import("../lib/store/products");
  orders = await import("../lib/store/orders");
  core = await import("../lib/store/core");
  rules = await import("../lib/store/rules");
  hook = await import("../app/api/store/webhooks/dodo/route");
  checkoutRoute = await import("../app/api/store/checkout/route");
  downloadRoute = await import("../app/api/store/download/route");
  origin = new URL((await import("../lib/env")).env.APP_URL).origin;
  (await import("../lib/store/storage")).setStoreFiles(fakeFiles as any);
  await settings.saveConfig("store", { enabled: true, mode: "test", test: { apiKey: "dodo_test_r1594fake", webhookSecret: SECRET }, live: { webhookSecret: "" }, supportEmail: "" });
  installFake();
  // Other test files may share this database in a batch run, so the subscription check compares with what was there.
  baseline = { payments: await db.payment.count({ where: { provider: "dodo" } }), subs: await db.subscription.count() };
}, 60_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  (await import("../lib/store/storage")).setStoreFiles(null);
  await settings.saveConfig("store", { enabled: false, mode: "test", test: { apiKey: "", webhookSecret: "" }, live: { webhookSecret: "" }, supportEmail: "" });
});

describe("R1594 admin: product, file, publish", () => {
  test("a draft is not public; a bad file is refused; a real PDF becomes version 1", async () => {
    const input = core.ProductInput.parse({ title: "Reels Playbook", summary: "Plan a month of reels in an afternoon.", priceMinor: 49900, promoPriceMinor: 13000, benefits: ["30 hooks"], toc: [{ title: "Hooks", page: 2, items: ["Openers"] }] });
    const p = await store.createProduct(input, ADMIN);
    productId = p.id;
    slug = p.slug;
    expect(p.status).toBe("draft");
    expect(await store.publicProduct(slug)).toBeNull();
    await expect(store.uploadFile(p.id, new TextEncoder().encode("not a pdf"), "x.pdf", ADMIN)).rejects.toThrow(/isn't a PDF/);
    const v = await store.uploadFile(p.id, await pdf(3), "Reels Playbook.pdf", ADMIN);
    expect(v.file).toMatchObject({ version: 1, pageCount: 3, current: true });
    expect([...files.keys()].some((k) => k.startsWith(`store-files/p/${p.id}/`))).toBe(true);
  });
  test("publishing needs a cover, then makes the Dodo product (one-time, e-book, tax inclusive) and reads it back", async () => {
    await expect(store.setStatus(productId, "published", ADMIN)).rejects.toThrow(/cover/i);
    await db.digitalProduct.update({ where: { id: productId }, data: { coverUrl: "https://files.test/public/store-media/c.webp" } });
    const p = await store.setStatus(productId, "published", ADMIN);
    expect(p.status).toBe("published");
    const made = [...products.values()];
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ tax_category: "e_book", price: { type: "one_time_price", price: 13000, currency: "INR", tax_inclusive: true } });
    const pub = await store.publicProduct(slug);
    expect(pub?.product).toMatchObject({ chargeMinor: 13000, priceMinor: 49900, onPromo: true, pageCount: 3 });
    expect(JSON.stringify(pub)).not.toContain("store-files"); // nothing public leads to the paid file
    expect(await db.auditLog.count({ where: { targetId: productId } })).toBeGreaterThanOrEqual(3);
  });
});

describe("R1594 checkout and verification", () => {
  let a: Awaited<ReturnType<typeof buy>>;
  test("checkout writes a pending order and the terms acceptance before sending the buyer to Dodo", async () => {
    a = await buy("Reader@Example.com");
    expect(a.res.status).toBe(200);
    expect(a.body.url).toStartWith("https://test.checkout.dodopayments.com/");
    const o = await db.digitalProductOrder.findUniqueOrThrow({ where: { ref: a.ref }, include: { acceptance: { include: { policy: true } } } });
    expect(o).toMatchObject({ status: "pending_payment", amountMinor: 13000, currency: "INR", email: "reader@example.com", mode: "test" });
    expect(o.acceptance?.policy.version).toBe(core.STORE_POLICY_VERSION);
    expect(JSON.parse(o.utm)).toEqual({ utm_source: "instagram" });
    const s = checkouts.get(a.session);
    expect(s.metadata).toMatchObject({ storeOrderId: o.id, storeOrderRef: a.ref, productVersionId: o.versionId });
    expect(s.customer.email).toBe("reader@example.com");
    expect(s.feature_flags).toMatchObject({ allow_customer_editing_email: false, allow_currency_selection: false });
    expect(s.return_url).toContain("/store/order/confirmation?o=");
  });
  test("the browser's price is only a check: a stale one is refused with the real price; terms must be ticked", async () => {
    const stale = await buy("stale@example.com", 49900);
    expect(stale.res.status).toBe(409);
    expect(stale.body).toMatchObject({ code: "PRICE_CHANGED", priceMinor: 13000 });
    const r = await checkoutRoute.POST(
      new NextRequest(`${origin}/api/store/checkout`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ slug, email: "x@example.com", accept: false, policyVersion: core.STORE_POLICY_VERSION, priceMinor: 13000 }) }),
      { params: Promise.resolve({}) } as any,
    );
    expect(r.status).toBe(400);
  });
  test("coming back from Dodo without a payment unlocks nothing; a wrong key sees nothing", async () => {
    expect((await orders.buyerOrder(a.ref, a.key))?.state).toBe("processing");
    expect(await orders.buyerOrder(a.ref, rules.randomToken())).toBeNull();
    await expect(orders.downloadByOrder(a.ref, a.key, META)).rejects.toThrow();
  });
  test("a bad signature or a replayed timestamp is refused before anything is read", async () => {
    const p = pay(a.orderId);
    expect((await signed("payment.succeeded", { payment_id: p.payment_id }, { secret: `whsec_${randomBytes(24).toString("base64")}` })).status).toBe(400);
    expect((await signed("payment.succeeded", { payment_id: p.payment_id }, { ts: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(400);
    expect((await db.digitalProductOrder.findUniqueOrThrow({ where: { id: a.orderId } })).status).toBe("pending_payment");
  });
  test("a payment for the wrong amount does not pay the order", async () => {
    const p = pay(a.orderId, { total_amount: 1000 });
    const r = await signed("payment.succeeded", { payment_id: p.payment_id, metadata: { storeOrderId: a.orderId } });
    expect(r.status).toBe(200);
    const o = await db.digitalProductOrder.findUniqueOrThrow({ where: { id: a.orderId } });
    expect(o.status).toBe("pending_payment");
    expect(o.note).toMatch(/amount 1000 is not 13000/);
    expect(await db.digitalProductEntitlement.count({ where: { orderId: a.orderId } })).toBe(0);
  });
  test("the matching payment pays once: order, payment, access and the delivery email; repeats change nothing", async () => {
    const p = pay(a.orderId);
    checkouts.get(a.session).payment_id = p.payment_id;
    const id = "msg_r1594_paid_1";
    expect((await (await signed("payment.succeeded", { payment_id: p.payment_id, metadata: { storeOrderId: a.orderId } }, { id })).json()) as any).toEqual({ received: true });
    expect((await (await signed("payment.succeeded", { payment_id: p.payment_id, metadata: { storeOrderId: a.orderId } }, { id })).json()) as any).toMatchObject({ duplicate: true });
    await signed("payment.succeeded", { payment_id: p.payment_id, metadata: { storeOrderId: a.orderId } });
    await Promise.all([orders.applyPayment(a.orderId, p as any, "test", "reconcile"), orders.applyPayment(a.orderId, p as any, "test", "reconcile")]);
    const o = await db.digitalProductOrder.findUniqueOrThrow({ where: { id: a.orderId } });
    expect(o).toMatchObject({ status: "paid", paymentId: p.payment_id, paidEmail: "reader@example.com" });
    expect(await db.digitalProductPayment.count({ where: { orderId: a.orderId } })).toBe(1);
    expect(await db.digitalProductEntitlement.count({ where: { orderId: a.orderId } })).toBe(1);
    expect(await until(async () => (await db.digitalProductEmailDelivery.findFirst({ where: { orderId: a.orderId } }))?.status === "sent")).toBe(true);
    const d = await db.digitalProductEmailDelivery.findFirstOrThrow({ where: { orderId: a.orderId } });
    expect(d).toMatchObject({ to: "reader@example.com", attached: true, kind: "purchase" });
    const log = await db.emailLog.findFirstOrThrow({ where: { id: d.emailLogId! } });
    expect(log.subject).toBe("Your purchase is ready! Download Reels Playbook");
    expect((await db.gatewayEvent.findUniqueOrThrow({ where: { provider_eventId: { provider: "dodo_store", eventId: id } } })).status).toBe("processed");
  });
  test("a store sale never creates a subscription payment or plan", async () => {
    expect(await db.payment.count({ where: { provider: "dodo" } })).toBe(baseline.payments);
    expect(await db.subscription.count()).toBe(baseline.subs);
  });
  test("the confirmation page now says paid, and the download is a short-lived signed link, counted and capped", async () => {
    const b = await orders.buyerOrder(a.ref, a.key);
    expect(b).toMatchObject({ state: "paid", canDownload: true, canResend: true, receipt: true });
    expect(b!.email).not.toContain("reader@");
    const url = await orders.downloadByOrder(a.ref, a.key, META);
    expect(url).toMatch(/^https:\/\/files\.test\/sign\/store-files\/p\/.+\?ttl=120$/);
    const ent = await db.digitalProductEntitlement.findFirstOrThrow({ where: { orderId: a.orderId } });
    const token = rules.accessToken((await import("../lib/env")).env.AUTH_SECRET, ent.id, ent.tokenIssuedAt);
    expect((await orders.accessByToken(token))).toMatchObject({ ref: a.ref, active: true, fresh: true, pageCount: 3 });
    for (let i = 0; i < core.DOWNLOADS_PER_DAY - 1; i++) await orders.downloadByToken(token, META);
    await expect(orders.downloadByToken(token, META)).rejects.toThrow(/downloaded 10 times/);
    expect(await db.digitalProductDownload.count({ where: { entitlementId: ent.id, outcome: "ok" } })).toBe(core.DOWNLOADS_PER_DAY);
    const res = await downloadRoute.GET(new NextRequest(`${origin}/api/store/download?t=${token}`, { headers: { "sec-fetch-mode": "navigate", accept: "text/html" } }), { params: Promise.resolve({}) } as any);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain(`/store/access/${token}?e=LIMIT`);
    await expect(orders.downloadByToken(rules.randomToken(), META)).rejects.toThrow(/replaced by a newer one/);
  });
  test("a full refund ends access", async () => {
    const o = await db.digitalProductOrder.findUniqueOrThrow({ where: { id: a.orderId } });
    Object.assign(payments.get(o.paymentId!), { refund_status: "full", refunds: [{ refund_id: "rfd_x", amount: 13000, status: "succeeded" }] });
    expect((await signed("refund.succeeded", { payment_id: o.paymentId, refund_id: "rfd_x", amount: 13000, is_partial: false })).status).toBe(200);
    expect((await db.digitalProductOrder.findUniqueOrThrow({ where: { id: a.orderId } })).status).toBe("refunded");
    expect((await db.digitalProductEntitlement.findFirstOrThrow({ where: { orderId: a.orderId } })).status).toBe("revoked");
    expect((await orders.buyerOrder(a.ref, a.key))?.state).toBe("refunded");
    await expect(orders.downloadByOrder(a.ref, a.key, META)).rejects.toThrow(/no longer includes download access/);
  });
});

describe("R1594 failures, disputes and late changes", () => {
  test("a failed payment marks the order failed and delivers nothing", async () => {
    const b = await buy("failed@example.com");
    const p = pay(b.orderId, { status: "failed" });
    await signed("payment.failed", { payment_id: p.payment_id, metadata: { storeOrderId: b.orderId } });
    expect((await db.digitalProductOrder.findUniqueOrThrow({ where: { id: b.orderId } })).status).toBe("failed");
    expect((await orders.buyerOrder(b.ref, b.key))?.state).toBe("failed");
    expect(await db.digitalProductEntitlement.count({ where: { orderId: b.orderId } })).toBe(0);
  });
  test("a late webhook is not needed: the confirmation page's check with Dodo pays the order", async () => {
    const b = await buy("late@example.com");
    const p = pay(b.orderId, { customer: { email: "late@example.com" } });
    checkouts.get(b.session).payment_id = p.payment_id;
    expect((await orders.buyerOrder(b.ref, b.key))?.state).toBe("paid");
    const pr = await db.digitalProductPayment.findFirstOrThrow({ where: { orderId: b.orderId } });
    expect(pr.verifiedVia).toBe("reconcile");
  });
  test("a dispute pauses downloads and a won dispute restores them; unpublishing later keeps a buyer's access", async () => {
    const b = await buy("dispute@example.com");
    const p = pay(b.orderId, { customer: { email: "dispute@example.com" } });
    await signed("payment.succeeded", { payment_id: p.payment_id, metadata: { storeOrderId: b.orderId } });
    expect((await db.digitalProductOrder.findUniqueOrThrow({ where: { id: b.orderId } })).status).toBe("paid");
    await signed("dispute.opened", { payment_id: p.payment_id, dispute_id: "dsp_1" });
    expect((await db.digitalProductEntitlement.findFirstOrThrow({ where: { orderId: b.orderId } })).status).toBe("suspended");
    await expect(orders.downloadByOrder(b.ref, b.key, META)).rejects.toThrow(/dispute/);
    await signed("dispute.won", { payment_id: p.payment_id, dispute_id: "dsp_1" });
    expect((await db.digitalProductEntitlement.findFirstOrThrow({ where: { orderId: b.orderId } })).status).toBe("active");
    await store.setStatus(productId, "unpublished", ADMIN);
    expect(await store.publicProduct(slug)).toBeNull();
    expect(await orders.downloadByOrder(b.ref, b.key, META)).toContain("store-files");
    await store.setStatus(productId, "published", ADMIN);
  });
  test("a price change makes a new Dodo product; an order keeps the price it was made at", async () => {
    const before = products.size;
    const cur = await store.getAdminProduct(productId);
    await store.updateProduct(productId, core.ProductInput.parse({ ...cur, priceMinor: 99900, promoPriceMinor: null }), ADMIN);
    expect(products.size).toBe(before + 1);
    const stale = await buy("change@example.com", 13000);
    expect(stale.body).toMatchObject({ code: "PRICE_CHANGED", priceMinor: 99900 });
  });
  test("lost the email: recovery queues a fresh email only for paid purchases, and says the same either way", async () => {
    const before = await db.digitalProductEmailDelivery.count({ where: { kind: "recovery" } });
    await orders.recoverPurchases("late@example.com", META.ip);
    await orders.recoverPurchases("nobody@example.com", META.ip);
    expect(await db.digitalProductEmailDelivery.count({ where: { kind: "recovery" } })).toBe(before + 1);
  });
  test("the sweep and the sales numbers run", async () => {
    const s = await orders.storeSweep();
    expect(s).toHaveProperty("reconciled");
    const m = await orders.storeMetrics(30, "test");
    expect(m.sales).toBeGreaterThanOrEqual(2);
    // Tax counts only on money kept: the fully refunded sale above gives its tax back too (every refund here is full).
    const pays = await db.digitalProductPayment.findMany({ where: { mode: "test", currency: "INR" }, include: { order: { select: { status: true } } } });
    expect(pays.some((p) => p.refundedMinor > 0 && (p.taxMinor ?? 0) > 0)).toBe(true);
    const kept = pays.filter((p) => p.refundedMinor === 0 && p.order.status !== "dispute_lost").reduce((s, p) => s + (p.taxMinor ?? 0), 0);
    expect(m.money.find((x) => x.currency === "INR")?.tax).toBe(core.money(kept, "INR"));
    const csv = await orders.ordersCsv({ mode: "test" });
    expect(csv.split("\n")[0]).toMatch(/Order|ref/i);
    expect(csv).not.toMatch(/\b4242\b|card_number|last4/i);
  });
});
