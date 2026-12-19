/**
 * R1538: Dodo Payments refuses any charge under 0.50 USD, so a Rs 1 offer started a checkout Dodo turned away.
 * Rupee prices now stop at Rs 50 (and dirham prices at AED 2) wherever a discount lowers them, and checkout refuses
 * to start a real-gateway payment under that floor whatever set the price. Dodo is faked at the fetch level.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { MIN_CHARGE_MINOR, foundingPrice, minChargeMinor } from "../lib/founding-config";
import { bestOffer, offerPrice } from "../lib/campaign-core";
import { CURRENCIES } from "../lib/billing/money";

const realCache = require("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));

const BASE = "https://test.dodopayments.com";
const realFetch = globalThis.fetch;
const calls: string[] = [];
const products = new Map<string, any>();
function installFake() {
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    if (!url.startsWith(BASE)) return realFetch(input, init);
    const path = url.slice(BASE.length);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body) : {};
    calls.push(`${method} ${path.split("?")[0]}`);
    if (path === "/products" && method === "POST") {
      const id = `pdt_r1538n${products.size + 1}`;
      products.set(id, { product_id: id, is_recurring: false, ...body });
      return Response.json({ product_id: id });
    }
    if (path.startsWith("/products?")) return Response.json({ items: [] });
    const m = /^\/products\/([^/?]+)$/.exec(path);
    if (m) return products.has(m[1]) ? Response.json(products.get(m[1])) : Response.json({ message: "not found" }, { status: 404 });
    if (path === "/checkouts" && method === "POST") return Response.json({ session_id: `cks_r1538n${calls.length}`, checkout_url: `https://test.checkout.dodopayments.com/session/r1538n${calls.length}` });
    return Response.json({ message: `unexpected ${method} ${path}` }, { status: 404 });
  }) as typeof fetch;
}

let db: typeof import("../lib/db").db;
let svc: typeof import("../lib/billing/service");
let settings: typeof import("../lib/settings");
const DODO = () => ({ provider: "dodo", mode: "test", dodo: { apiKey: "dodo_test_r1538fake", webhookSecret: `whsec_${randomBytes(24).toString("base64")}` } });
const made: string[] = [];

beforeAll(async () => {
  db = (await import("../lib/db")).db;
  svc = await import("../lib/billing/service");
  settings = await import("../lib/settings");
  await (await import("../lib/billing/plans")).ensurePlans();
  installFake();
}, 60_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  await db.plan.updateMany({ where: { slug: { in: made } }, data: { state: "hidden" } });
  await settings.saveConfig("payments", { provider: "mock", mode: "test" });
});

let n = 0;
const mkUser = () => db.user.create({ data: { name: "R1538", email: `r1538-${++n}-${Date.now()}@test.dev`, passwordHash: "x" } });
async function mkPlan(priceMinor: number) {
  const slug = `r1538-${priceMinor}-${++n}-${Date.now()}`;
  made.push(slug);
  await db.plan.create({ data: { slug, name: `R1538 ${priceMinor}`, priceMinor, currency: "INR", interval: "month", state: "available" } });
  return slug;
}

describe("the floor per currency", () => {
  test("rupees stop at Rs 50 and dirhams at AED 2; one unit everywhere else", () => {
    expect(minChargeMinor("INR")).toBe(5000);
    expect(minChargeMinor("AED")).toBe(200);
    for (const c of CURRENCIES.filter((c) => c !== "INR" && c !== "AED")) expect(minChargeMinor(c)).toBe(MIN_CHARGE_MINOR);
    expect(minChargeMinor("XYZ")).toBe(MIN_CHARGE_MINOR);
    expect(MIN_CHARGE_MINOR).toBe(100);
  });
  test("a founding discount never takes a rupee price under Rs 50; other currencies keep their own floor", () => {
    expect(foundingPrice(9900, 90, "INR")).toBe(5000);
    expect(foundingPrice(4000, 30, "INR")).toBe(4000); // already under the floor: left as it is, checkout refuses it
    expect(foundingPrice(40900, 30, "INR")).toBe(28600);
    expect(foundingPrice(500, 90, "USD")).toBe(100);
    expect(foundingPrice(500, 90, "AED")).toBe(200);
  });
  test("the Rs 1 offer that Dodo refused now charges Rs 50", () => {
    // The 12-19 test: Rs 409 list, Rs 408 off.
    expect(offerPrice({ kind: "fixed", value: 40800, currency: "INR" }, 40900, "INR")).toBe(5000);
    expect(offerPrice({ kind: "pct", value: 90, currency: "INR" }, 40900, "INR")).toBe(5000); // Rs 40.90 -> Rs 50
    expect(bestOffer({ kind: "fixed", value: 40800, currency: "INR" }, 40900, 28600, "INR")).toBe(5000);
    // A price already at the floor has nothing to take off.
    expect(offerPrice({ kind: "pct", value: 50, currency: "INR" }, 5000, "INR")).toBeNull();
    expect(offerPrice({ kind: "pct", value: 90, currency: "USD" }, 500, "USD")).toBe(100);
  });
});

describe("checkout refuses an amount the gateway would turn away", () => {
  test("a Rs 40 plan on Dodo: 409 BELOW_MINIMUM, no payment row, nothing sent to Dodo", async () => {
    await settings.saveConfig("payments", DODO());
    const u = await mkUser();
    const slug = await mkPlan(4000);
    const before = calls.length;
    const e = await svc.startCheckout(u.id, slug, "INR").then(() => null, (x: any) => x);
    expect(e).toMatchObject({ status: 409, code: "BELOW_MINIMUM" });
    expect(e.message).toContain("₹50");
    expect(e.message).toContain("You were not charged");
    expect(await db.payment.count({ where: { userId: u.id } })).toBe(0);
    expect(calls.length).toBe(before);
  });
  test("exactly Rs 50 goes through to Dodo", async () => {
    await settings.saveConfig("payments", DODO());
    const u = await mkUser();
    const slug = await mkPlan(5000);
    const start = await svc.startCheckout(u.id, slug, "INR");
    expect(start.paymentId).toBeTruthy();
    expect((await db.payment.findUniqueOrThrow({ where: { id: start.paymentId } })).amountMinor).toBe(5000);
    expect(calls.at(-1)).toBe("POST /checkouts");
  });
  test("the mock gateway (dev and tests only) has no minimum", async () => {
    await settings.saveConfig("payments", { provider: "mock", mode: "test" });
    const u = await mkUser();
    const slug = await mkPlan(4000);
    expect((await svc.startCheckout(u.id, slug, "INR")).paymentId).toBeTruthy();
  });
  test("top-ups run the same check before their payment row", () => {
    const src = readFileSync("lib/billing/service.ts", "utf8").replace(/\r\n/g, "\n");
    const topup = src.slice(src.indexOf("export async function startTopUp"), src.indexOf("async function completeTopUp"));
    expect(topup.indexOf("chargeable(provider, price.priceMinor, price.currency)")).toBeGreaterThan(-1);
    expect(topup.indexOf("chargeable(provider, price.priceMinor")).toBeLessThan(topup.indexOf("db.payment.create"));
  });
});
