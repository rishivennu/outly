/**
 * R1597 marketplace isolation: Part 1 (the Dodo store) never shows, sells, counts, reconciles or lists a seller
 * product or a Razorpay marketplace order, and a product slug never takes a seller handle. Database only; any
 * network call fails the test.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";

const realCache = require("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));

const realFetch = globalThis.fetch;
const calls: string[] = [];

let db: typeof import("../lib/db").db;
let settings: typeof import("../lib/settings");
let store: typeof import("../lib/store/products");
let orders: typeof import("../lib/store/orders");
let core: typeof import("../lib/store/core");
let origin = "http://localhost:3000";
const ADMIN = { id: "adm_r1597g", login: "r1597-admin", role: "owner" };
const tag = randomBytes(3).toString("hex");
let ours = { id: "", slug: "" };
let theirs = { id: "", slug: "" };
let mpOrder = { id: "", ref: "" };
const KEY = "k".repeat(43);

async function product(o: { sellerId?: string | null; slug: string }) {
  const p = await db.digitalProduct.create({ data: { slug: o.slug, title: `Guide ${o.slug}`, summary: "A short guide.", priceMinor: 9900, status: "published", publishedAt: new Date(), coverUrl: "https://files.test/c.webp", sellerId: o.sellerId ?? null } });
  const v = await db.digitalProductVersion.create({ data: { productId: p.id, version: 1, fileKey: `p/${p.id}/v1.pdf`, fileName: "g.pdf", sizeBytes: 1000, sha256: "0".repeat(64), pageCount: 3 } });
  await db.digitalProduct.update({ where: { id: p.id }, data: { currentVersionId: v.id } });
  return { id: p.id, slug: p.slug, versionId: v.id };
}

async function order(productId: string, versionId: string, o: { provider: string; sellerId?: string; status: string; createdAt?: Date }) {
  const rules = await import("../lib/store/rules");
  const ref = rules.newOrderRef();
  const row = await db.digitalProductOrder.create({
    data: { ref, productId, versionId, email: `buyer-${tag}@example.com`, currency: "INR", amountMinor: 9900, listPriceMinor: 9900, dodoProductId: "", mode: "test", status: o.status, accessHash: rules.tokenHash(KEY), provider: o.provider, sellerId: o.sellerId ?? null, rzpOrderId: o.provider === "razorpay" ? `order_${randomBytes(6).toString("hex")}` : null, paymentId: o.status === "paid" ? `pay_${randomBytes(6).toString("hex")}` : null, paidAt: o.status === "paid" ? new Date() : null, createdAt: o.createdAt, updatedAt: o.createdAt },
  });
  return { id: row.id, ref };
}

beforeAll(async () => {
  db = (await import("../lib/db")).db;
  settings = await import("../lib/settings");
  store = await import("../lib/store/products");
  orders = await import("../lib/store/orders");
  core = await import("../lib/store/core");
  origin = new URL((await import("../lib/env")).env.APP_URL).origin;
  await settings.saveConfig("store", { enabled: true, mode: "test", test: { apiKey: "dodo_test_r1597guard", webhookSecret: "whsec_dGVzdA==" } });
  globalThis.fetch = (async (input: any) => {
    calls.push(String(input));
    return Response.json({ message: "network is off in this test" }, { status: 500 });
  }) as typeof fetch;
  const seller = await db.sellerProfile.create({ data: { userId: `usr_${tag}`, handle: `maker${tag}`, displayName: "Maker", status: "active", routeStatus: "activated", linkedAccountId: `acc_${tag}` } });
  const a = await product({ slug: `ours-${tag}` });
  const b = await product({ slug: `s-${tag}x`, sellerId: seller.id });
  ours = a;
  theirs = b;
  await order(a.id, a.versionId, { provider: "dodo", status: "paid" });
  mpOrder = await order(b.id, b.versionId, { provider: "razorpay", sellerId: seller.id, status: "paid" });
  await order(b.id, b.versionId, { provider: "razorpay", sellerId: seller.id, status: "pending_payment", createdAt: new Date(Date.now() - 3_600_000) });
  await order(b.id, b.versionId, { provider: "razorpay", sellerId: seller.id, status: "pending_payment", createdAt: new Date(Date.now() - 8 * 86_400_000) });
}, 60_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  await settings.saveConfig("store", { enabled: false, mode: "test", test: { apiKey: null, webhookSecret: null } });
});

describe("R1597 Part 1 ignores seller products", () => {
  test("product page and list show Outlly products only", async () => {
    expect(await store.publicProduct(ours.slug)).not.toBeNull();
    expect(await store.publicProduct(theirs.slug)).toBeNull();
    const list = (await store.listPublicProducts()).map((p) => p.slug);
    expect(list).toContain(ours.slug);
    expect(list).not.toContain(theirs.slug);
  });
  test("admin product list and sales skip seller rows; Part 1 cannot publish one", async () => {
    const list = await store.listAdminProducts();
    expect(list.some((p) => p.id === theirs.id)).toBe(false);
    expect(list.find((p) => p.id === ours.id)?.sales).toBe(1);
    await expect(store.setStatus(theirs.id, "published", ADMIN)).rejects.toThrow(/moderation/);
  });
  test("Part 1 checkout refuses a seller product before any Dodo call", async () => {
    const route = await import("../app/api/store/checkout/route");
    const res = await route.POST(
      new NextRequest(`${origin}/api/store/checkout`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ slug: theirs.slug, email: "a@example.com", name: "A", accept: true, policyVersion: core.STORE_POLICY_VERSION, priceMinor: 9900 }) }),
      { params: Promise.resolve({}) } as any,
    );
    expect(res.status).toBe(404);
    expect(calls).toEqual([]);
  });
  test("sitemap lists Outlly products only", async () => {
    await settings.saveConfig("store", { mode: "live" });
    const sm = (await import("../app/sitemap")).default;
    const urls = (await sm()).map((e) => e.url);
    await settings.saveConfig("store", { mode: "test" });
    expect(urls.some((u) => u.endsWith(`/store/${ours.slug}`))).toBe(true);
    expect(urls.some((u) => u.includes(theirs.slug))).toBe(false);
  });
  test("a product slug never takes a seller handle", async () => {
    const p = await store.createProduct(core.ProductInput.parse({ title: "Clash", slug: `maker${tag}`, summary: "x", priceMinor: 9900 }), ADMIN);
    expect(p.slug).not.toBe(`maker${tag}`);
    expect(p.slug.startsWith(`maker${tag}`)).toBe(true);
  });
});

describe("R1597 Part 1 ignores marketplace orders", () => {
  test("admin order list, CSV and detail are Dodo only", async () => {
    const all = await orders.listOrders({ mode: "test" });
    expect(all.rows.some((r) => r.ref === mpOrder.ref)).toBe(false);
    expect(all.rows.length).toBeGreaterThan(0);
    expect(await orders.ordersCsv({ mode: "test" })).not.toContain(mpOrder.ref);
    await expect(orders.orderDetail(mpOrder.id)).rejects.toThrow(/doesn't exist/);
    await expect(orders.adminRefund(mpOrder.id, "x", ADMIN)).rejects.toThrow(/doesn't exist/);
  });
  test("metrics count Dodo orders only", async () => {
    const m = await orders.storeMetrics(30, "test");
    expect(m.sales).toBe(1);
    expect(m.pending).toBe(0);
  });
  test("the sweep never reconciles or expires a marketplace order with Dodo", async () => {
    await orders.storeSweep();
    expect(calls).toEqual([]);
    // this file's orders only: the test database is shared with the other round-1597 files in one run
    const left = await db.digitalProductOrder.count({ where: { provider: "razorpay", status: "pending_payment", email: `buyer-${tag}@example.com` } });
    expect(left).toBe(2);
  });
  test("confirmation page offers no Dodo receipt for a marketplace order", async () => {
    const b = await orders.buyerOrder(mpOrder.ref, KEY);
    expect(b?.receipt).toBe(false);
    await expect(orders.buyerReceipt(mpOrder.ref, KEY)).rejects.toThrow(/no receipt/);
    expect(calls).toEqual([]);
  });
});
