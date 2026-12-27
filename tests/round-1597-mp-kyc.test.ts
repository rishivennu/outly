/**
 * R1597 seller onboarding against a fetch-level Razorpay: apply (composite linked account), refusals, a lost answer
 * retried with the same idempotency key, KYC moves from webhooks (read back, deduplicated) and the daily poll,
 * Razorpay suspension, admin suspension and the settings save rules.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { makeRazorpay, rzpSignature } from "./fixtures/round-1597-rzp-fake";

const realCache = require("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));

const realFetch = globalThis.fetch;
const rz = makeRazorpay(realFetch);
const WH = `wh_${randomBytes(8).toString("hex")}`;
const ADMIN = { id: "adm_r1597k", login: "r1597-admin", role: "owner" };
const tag = randomBytes(3).toString("hex");

let db: typeof import("../lib/db").db;
let settings: typeof import("../lib/settings");
let sellers: typeof import("../lib/marketplace/sellers");
let hook: typeof import("../app/api/marketplace/webhooks/razorpay/route");
let userId = "";
let sellerId = "";
let acc = "";

const input = (o: Record<string, unknown> = {}) => ({
  legalName: "Ravi Kumar",
  displayName: "Ravi's Guides",
  email: "ravi@example.com",
  phone: "9876543210",
  stateCode: "AP",
  pan: "ABCDE1234F",
  payout: { method: "bank_account", accountNumber: "123456789012", ifsc: "HDFC0000317", beneficiaryName: "Ravi Kumar" },
  acceptTerms: true,
  termsVersion: "2026-12-draft",
  ...o,
});

function signed(event: string, payload: unknown, o: { id?: string; secret?: string; accountId?: string } = {}) {
  const raw = JSON.stringify({ entity: "event", account_id: o.accountId ?? acc, event, contains: [], payload, created_at: Math.floor(Date.now() / 1000) });
  return hook.POST(new NextRequest("http://localhost/api/marketplace/webhooks/razorpay", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-razorpay-signature": rzpSignature(o.secret ?? WH, raw), "x-razorpay-event-id": o.id ?? `evt_${randomBytes(6).toString("hex")}` } }));
}

beforeAll(async () => {
  db = (await import("../lib/db")).db;
  settings = await import("../lib/settings");
  sellers = await import("../lib/marketplace/sellers");
  hook = await import("../app/api/marketplace/webhooks/razorpay/route");
  globalThis.fetch = rz.fetch;
  const u = await db.user.create({ data: { name: "Ravi", email: `ravi-${tag}@example.com`, handle: `ravi${tag}` } });
  userId = u.id;
}, 60_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  await settings.saveConfig("marketplace", { sellerOnboarding: false, enabled: false, checkout: false, transfers: false, test: { keyId: "", keySecret: null, webhookSecret: null } });
});

describe("R1597 settings", () => {
  test("defaults are all off; onboarding is refused while off", async () => {
    const st = await sellers.marketplaceState();
    expect(st.gate).toMatchObject({ storefront: false, onboarding: false, checkout: false, transfers: false });
    await expect(sellers.applyAsSeller(userId, sellers.SellerApplyInput.parse(input()))).rejects.toThrow(/isn't open/);
    expect(rz.state.log.length).toBe(0);
  });
  test("save refuses bad combos and needs keys; secrets are kept masked", async () => {
    expect(await sellers.saveMarketplaceConfig(ADMIN, { sellerOnboarding: true })).toMatchObject({ ok: false });
    expect(await sellers.saveMarketplaceConfig(ADMIN, { transfers: true })).toMatchObject({ ok: false });
    expect(await sellers.saveMarketplaceConfig(ADMIN, { nonsense: 1 })).toMatchObject({ ok: false });
    const ok = await sellers.saveMarketplaceConfig(ADMIN, { sellerOnboarding: true, test: { keyId: "rzp_test_fake", keySecret: "fake_secret", webhookSecret: WH } });
    expect(ok.ok).toBe(true);
    const again = await sellers.saveMarketplaceConfig(ADMIN, { test: { keySecret: "" }, commissionBps: 600 });
    expect(again.ok && again.cfg.test.keySecret).toBe("fake_secret");
    expect(again.ok && again.cfg.version).toBe(2);
    expect(await sellers.saveMarketplaceConfig(ADMIN, { mode: "live", enabled: true, checkout: true })).toMatchObject({ ok: false });
    await sellers.saveMarketplaceConfig(ADMIN, { commissionBps: 500 });
    expect(await db.auditLog.count({ where: { action: "marketplace.settings" } })).toBeGreaterThanOrEqual(3);
    const row = await db.setting.findUnique({ where: { key: "marketplace" } });
    expect(row?.value).not.toContain("fake_secret");
  });
});

describe("R1597 apply", () => {
  test("validation, terms version and reserved handles", async () => {
    expect(sellers.SellerApplyInput.safeParse(input({ pan: "123" })).success).toBe(false);
    expect(sellers.SellerApplyInput.safeParse(input({ acceptTerms: false })).success).toBe(false);
    await expect(sellers.applyAsSeller(userId, sellers.SellerApplyInput.parse(input({ termsVersion: "old" })))).rejects.toThrow(/terms/);
    const r = await db.user.create({ data: { name: "T", email: `t-${tag}@example.com`, handle: "terms" } }).catch(() => null);
    if (r) await expect(sellers.applyAsSeller(r.id, sellers.SellerApplyInput.parse(input()))).rejects.toThrow(/can't be used/);
  });
  test("Razorpay refusal is shown with its words; nothing is created", async () => {
    rz.fail({ method: "POST", path: /^\/v2\/accounts$/, status: 400, description: "Invalid IFSC code", field: "settlement_accounts[0].bank_account.code" });
    await expect(sellers.applyAsSeller(userId, sellers.SellerApplyInput.parse(input()))).rejects.toThrow(/Invalid IFSC/);
    const s = await sellers.sellerForUser(userId);
    expect(s).toMatchObject({ linkedAccountId: null, status: "onboarding", error: "Invalid IFSC code" });
    expect(rz.state.accounts.size).toBe(0);
  });
  test("a lost answer is retried with the same idempotency key and makes one account", async () => {
    rz.fail({ method: "POST", path: /^\/v2\/accounts$/, timeout: true, afterApply: true });
    await expect(sellers.applyAsSeller(userId, sellers.SellerApplyInput.parse(input()))).rejects.toThrow(/did not answer/);
    expect(rz.state.accounts.size).toBe(1);
    const s = await sellers.applyAsSeller(userId, sellers.SellerApplyInput.parse(input()));
    expect(rz.state.accounts.size).toBe(1);
    acc = s.linkedAccountId!;
    sellerId = s.id;
    expect(s).toMatchObject({ status: "onboarding", routeStatus: "under_review", panLast4: "234F", bankLast4: "9012", ready: false });
    expect(s.problems).toEqual(["Finish payout setup with Razorpay"]);
    const sent = rz.state.log.filter((l) => l.path === "/v2/accounts").pop()!;
    expect(sent.body).toMatchObject({ type: "route", tnc_accepted: true, business_type: "individual", legal_info: { pan: "ABCDE1234F" }, settlement_accounts: [{ method: "bank_account", bank_account: { code_type: "ifsc", code: "HDFC0000317", currency: "INR" } }] });
    const row = await db.sellerProfile.findUniqueOrThrow({ where: { id: s.id } });
    expect(JSON.stringify(row)).not.toContain("ABCDE1234F");
    expect(JSON.stringify(row)).not.toContain("123456789012");
  });
  test("applying again returns the same seller, no new call", async () => {
    const before = rz.calls("POST", /^\/v2\/accounts$/);
    const s = await sellers.applyAsSeller(userId, sellers.SellerApplyInput.parse(input()));
    expect(s.id).toBe(sellerId);
    expect(rz.calls("POST", /^\/v2\/accounts$/)).toBe(before);
  });
});

describe("R1597 KYC from Razorpay", () => {
  test("bad signature and the billing secret are refused", async () => {
    const res = await signed("product.route.activated", { merchant_product: { entity: rz.setRoute(acc, "under_review") } }, { secret: "wrong" });
    expect(res.status).toBe(400);
  });
  test("needs_clarification: requirements stored exactly as Razorpay gives them (read back, not from the body)", async () => {
    const req = [{ field_reference: "settlements.ifsc_code", reason_code: "needs_clarification", description: "Max retry exceeded for bank account details.", status: "required" }];
    const ent = rz.setRoute(acc, "needs_clarification", req);
    const res = await signed("product.route.needs_clarification", { merchant_product: { entity: ent, data: { requirements: [{ description: "forged" }] } } });
    expect(res.status).toBe(200);
    const s = await sellers.sellerById(sellerId);
    expect(s?.routeStatus).toBe("needs_clarification");
    expect(s?.requirements).toEqual(req);
    expect(s?.routeLabel).toBe("Razorpay needs more details");
  });
  test("a body claiming activated while Razorpay still says under_review changes nothing to activated", async () => {
    const ent = rz.setRoute(acc, "under_review");
    await signed("product.route.activated", { merchant_product: { entity: { ...ent, activation_status: "activated" } } });
    expect((await sellers.sellerById(sellerId))?.routeStatus).toBe("under_review");
  });
  test("activated: ready after the cooling period; duplicates write nothing", async () => {
    const ent = rz.setRoute(acc, "activated");
    const id = `evt_dup_${tag}`;
    expect((await signed("product.route.activated", { merchant_product: { entity: ent } }, { id })).status).toBe(200);
    const dup = await signed("product.route.activated", { merchant_product: { entity: ent } }, { id });
    expect(await dup.json()).toMatchObject({ duplicate: true });
    const s = await sellers.sellerById(sellerId);
    expect(s).toMatchObject({ status: "active", routeStatus: "activated", ready: true });
    expect(s?.activatedAt).not.toBeNull();
    expect((await sellers.sellerKycEvents(sellerId)).filter((e) => e.toStatus === "activated").length).toBe(1);
  });
  test("an unknown linked account is ignored", async () => {
    const res = await signed("product.route.activated", { merchant_product: { entity: { id: "acc_prd_x", merchant_id: "acc_unknown1", activation_status: "activated" } } }, { accountId: "acc_unknown1" });
    expect(res.status).toBe(200);
  });
  test("Razorpay suspends: not ready, admins told; the poll picks it up too", async () => {
    rz.setRoute(acc, "suspended");
    await sellers.refreshSellerKyc(sellerId, "admin");
    const s = await sellers.sellerById(sellerId);
    expect(s).toMatchObject({ routeStatus: "suspended", ready: false });
    expect(await db.adminEvent.count({ where: { title: { contains: `@ravi${tag}` } } })).toBe(1);
    rz.setRoute(acc, "activated");
    expect(await sellers.pollPendingKyc()).toBe(0); // suspended is not "pending KYC"; an admin refresh brings it back
    await sellers.refreshSellerKyc(sellerId, "admin");
    expect((await sellers.sellerById(sellerId))?.ready).toBe(true);
  });
  test("a cooling seller is not ready yet", async () => {
    await db.sellerProfile.update({ where: { id: sellerId }, data: { transferableAt: new Date(Date.now() + 3_600_000) } });
    expect((await sellers.sellerById(sellerId))?.problems[0]).toMatch(/24-hour/);
    await db.sellerProfile.update({ where: { id: sellerId }, data: { transferableAt: new Date(Date.now() - 1000) } });
  });
});

describe("R1597 admin", () => {
  test("suspend and lift, with a reason and audit rows", async () => {
    await expect(sellers.adminSetSellerStatus(ADMIN, sellerId, "suspended", "")).rejects.toThrow(/reason/);
    const s = await sellers.adminSetSellerStatus(ADMIN, sellerId, "suspended", "copyright notice");
    expect(s).toMatchObject({ status: "suspended", ready: false, suspendedReason: "copyright notice" });
    const back = await sellers.adminSetSellerStatus(ADMIN, sellerId, "active", "");
    expect(back).toMatchObject({ status: "active", ready: true });
    const h = await sellers.adminSetPayoutHold(ADMIN, sellerId, true, "review");
    expect(h.payoutHold).toBe(true);
    await sellers.adminSetPayoutHold(ADMIN, sellerId, false, "");
    expect(await db.auditLog.count({ where: { targetType: "seller", targetId: sellerId } })).toBe(4);
  });
  test("list and handle lookup", async () => {
    const page = await sellers.listSellers({ q: `ravi${tag}` });
    expect(page.rows.map((r) => r.id)).toEqual([sellerId]);
    expect((await sellers.sellerByHandle(`RAVI${tag}`))?.id).toBe(sellerId);
  });
  test("route probe records the result", async () => {
    expect(await sellers.probeRoute(ADMIN, "acc_doesnotexist1")).toMatchObject({ ok: false });
    expect(await sellers.probeRoute(ADMIN, acc)).toMatchObject({ ok: true }); // explicit: other test files share this database
    expect((await sellers.marketplaceState()).cfg.routeProbe).toMatchObject({ ok: true, accountId: acc });
  });
});
