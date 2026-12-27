/**
 * R1597 lane MB: seller products move draft -> in review -> approved, any change sends them back to review, admins
 * decide with role checks and an audit row, reports and appeals act on listings, a seller's handle is locked, and
 * the settings route refuses live checkout without transfers. Database only; any network call fails the test.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import * as realAdminAuth from "../lib/admin/auth";

const realCache = require("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));
mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
const g = globalThis as unknown as { __mbUser?: unknown; __mbAdmin?: unknown };
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => g.__mbUser ?? null }));
mock.module("../lib/admin/auth", () => ({ ...realAdminAuth, getAdmin: async () => g.__mbAdmin ?? null }));

const realFetch = globalThis.fetch;
const calls: string[] = [];
const tag = randomBytes(3).toString("hex");
const SUPER = { id: `adm_s${tag}`, login: `mb-super-${tag}`, role: "super" };
const FINANCE = { id: `adm_f${tag}`, login: `mb-finance-${tag}`, role: "finance" };
const MARKETING = { id: `adm_m${tag}`, login: `mb-mkt-${tag}`, role: "marketing" };

let db: typeof import("../lib/db").db;
let settings: typeof import("../lib/settings");
let sellers: typeof import("../lib/marketplace/sellers");
let mod: typeof import("../lib/marketplace/moderation");
type SV = NonNullable<Awaited<ReturnType<typeof import("../lib/marketplace/sellers").sellerById>>>;
let ready: SV;
let unready: SV;
let other: SV;
let userId = "";
let startVersion = 1;

const INPUT = { title: `Notes ${tag}`, priceMinor: 9900, summary: "A short guide to planning reels.", benefits: ["A weekly plan"], toc: [{ title: "Start", page: 1, items: [] }] };

async function makeSeller(status: string, routeStatus: string, uid: string) {
  const row = await db.sellerProfile.create({ data: { userId: uid, handle: `mb${randomBytes(4).toString("hex")}`, displayName: "Maker", email: `maker-${uid}@example.com`, status, routeStatus, linkedAccountId: routeStatus === "activated" ? `acc_${randomBytes(6).toString("hex")}` : null, transferableAt: routeStatus === "activated" ? new Date(Date.now() - 86_400_000) : null } });
  return (await sellers.sellerById(row.id))!;
}

async function complete(productId: string) {
  const v = await db.digitalProductVersion.create({ data: { productId, version: 1, fileKey: `p/${productId}/v1.pdf`, fileName: "g.pdf", sizeBytes: 1000, sha256: "0".repeat(64), pageCount: 3 } });
  await db.digitalProduct.update({ where: { id: productId }, data: { currentVersionId: v.id, coverUrl: "https://files.test/c.webp" } });
  return v.id;
}

const state = async (id: string) => ({ l: (await db.marketplaceListing.findUnique({ where: { productId: id } }))!, p: (await db.digitalProduct.findUnique({ where: { id } }))! });
const audits = (targetId: string) => db.auditLog.findMany({ where: { targetId }, orderBy: { createdAt: "asc" } });
const status = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
    return 0;
  } catch (e) {
    return (e as { status?: number }).status ?? -1;
  }
};

beforeAll(async () => {
  db = (await import("../lib/db")).db;
  settings = await import("../lib/settings");
  sellers = await import("../lib/marketplace/sellers");
  mod = await import("../lib/marketplace/moderation");
  startVersion = (await settings.getConfig("marketplace")).version;
  globalThis.fetch = (async (input: any) => {
    calls.push(String(input));
    return Response.json({ message: "network is off in this test" }, { status: 500 });
  }) as typeof fetch;
  const u = await db.user.create({ data: { name: "Maker", email: `mb-${tag}@example.com`, passwordHash: "x", timezone: "UTC", handle: `mbh${tag}` } });
  userId = u.id;
  ready = await makeSeller("active", "activated", `usr_r${tag}`);
  unready = await makeSeller("onboarding", "under_review", `usr_u${tag}`);
  other = await makeSeller("active", "activated", `usr_o${tag}`);
}, 60_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  delete g.__mbUser;
  delete g.__mbAdmin;
  await settings.saveConfig("marketplace", { enabled: false, sellerOnboarding: false, checkout: false, transfers: false, mode: "test", commissionBps: 500, minPriceMinor: 5_000, test: { keyId: "", keySecret: null, webhookSecret: null }, version: startVersion });
});

describe("R1597 seller product moderation", () => {
  test("draft -> review needs a ready seller and a complete product; approve puts it on sale", async () => {
    const blocked = await mod.createSellerProduct(unready, INPUT);
    await complete(blocked);
    const probs = await mod.submitProblems(unready, blocked);
    expect(probs.length).toBeGreaterThan(0);
    expect(await status(() => mod.submitForReview(unready, blocked))).toBe(400);
    expect((await state(blocked)).l.moderation).toBe("draft");

    const id = await mod.createSellerProduct(ready, INPUT);
    const s0 = await state(id);
    expect(s0.p.sellerId).toBe(ready.id);
    expect(s0.p.slug.startsWith("s-")).toBe(true);
    expect(s0.l.moderation).toBe("draft");
    expect(await status(() => mod.submitForReview(ready, id))).toBe(400);
    await complete(id);
    expect(await mod.submitProblems(ready, id)).toEqual([]);
    await mod.submitForReview(ready, id);
    expect((await state(id)).l.moderation).toBe("pending");
    expect(await status(() => mod.submitForReview(ready, id))).toBe(409);

    expect(await mod.decideListing(MARKETING, id, { decision: "approve" })).toBe("approved");
    const s1 = await state(id);
    expect(s1.l.moderation).toBe("approved");
    expect(s1.p.status).toBe("published");
    expect(s1.l.decidedBy).toBe(MARKETING.login);

    await mod.updateSellerProduct(ready, id, { ...INPUT, summary: "A changed summary for review." });
    const s2 = await state(id);
    expect(s2.l.moderation).toBe("pending");
    expect(s2.p.status).toBe("unpublished");

    const actions = (await audits(id)).map((a) => a.action);
    expect(actions).toEqual(["marketplace.product.create", "marketplace.listing.submit", "marketplace.listing.approve", "marketplace.product.update", "marketplace.listing.rereview"]);
    expect(actions.filter((a) => a === "marketplace.listing.approve").length).toBe(1);
  });

  test("roles: finance can't moderate; a reason is required; wrong states are refused", async () => {
    const id = await mod.createSellerProduct(ready, INPUT);
    await complete(id);
    await mod.submitForReview(ready, id);
    expect(await status(() => mod.decideListing(FINANCE, id, { decision: "approve" }))).toBe(403);
    expect(await status(() => mod.decideListing(SUPER, id, { decision: "reject", note: "" }))).toBe(400);
    expect(await status(() => mod.decideListing(SUPER, id, { decision: "restore", note: "nope" }))).toBe(409);
    expect(await mod.decideListing(SUPER, id, { decision: "reject", note: "Cover shows a third-party logo." })).toBe("rejected");
    expect((await state(id)).l.moderationNote).toContain("logo");
    await mod.submitForReview(ready, id);
    expect((await state(id)).l.moderation).toBe("pending");
  });

  test("another seller's product is 403, a missing one 404", async () => {
    const id = await mod.createSellerProduct(ready, INPUT);
    expect(await status(() => mod.ownProduct(other.id, id))).toBe(403);
    expect(await status(() => mod.updateSellerProduct(other, id, INPUT))).toBe(403);
    expect(await status(() => mod.ownProduct(ready.id, "nope"))).toBe(404);
  });

  test("price outside the admin bounds is refused", async () => {
    await settings.saveConfig("marketplace", { minPriceMinor: 20_000 });
    try {
      let code = "";
      await mod.createSellerProduct(ready, INPUT).catch((e) => (code = e.code));
      expect(code).toBe("PRICE_BOUNDS");
    } finally {
      await settings.saveConfig("marketplace", { minPriceMinor: 5_000 });
    }
  });

  test("takedown stops sales but keeps buyers' orders; a report and an appeal act on the listing", async () => {
    const id = await mod.createSellerProduct(ready, INPUT);
    const versionId = await complete(id);
    await mod.submitForReview(ready, id);
    await mod.decideListing(SUPER, id, { decision: "approve" });
    const rules = await import("../lib/store/rules");
    const order = await db.digitalProductOrder.create({ data: { ref: rules.newOrderRef(), productId: id, versionId, email: `buyer-${tag}@example.com`, currency: "INR", amountMinor: 9900, listPriceMinor: 9900, dodoProductId: "", mode: "test", status: "paid", accessHash: rules.tokenHash("k".repeat(43)), provider: "razorpay", sellerId: ready.id, paidAt: new Date() } });

    const reportId = await mod.createReport({ productId: id, kind: "copyright", email: `Owner-${tag}@Example.com`, details: "This copies chapter two of my book word for word." });
    expect((await db.marketplaceReport.findUnique({ where: { id: reportId } }))!.reporterEmail).toBe(`owner-${tag}@example.com`);
    expect((await state(id)).l.moderation).toBe("approved");
    expect(await status(() => mod.decideReport(FINANCE, reportId, { status: "actioned", apply: true }))).toBe(403);
    await mod.decideReport(MARKETING, reportId, { status: "actioned", apply: true, note: "Copied text confirmed." });
    const s = await state(id);
    expect(s.l.moderation).toBe("taken_down");
    expect(s.p.status).toBe("unpublished");
    expect(await status(() => mod.decideReport(MARKETING, reportId, { status: "dismissed" }))).toBe(409);
    expect(await status(() => mod.updateSellerProduct(ready, id, INPUT))).toBe(409);

    const kept = await db.digitalProductOrder.findUnique({ where: { id: order.id } });
    expect(kept?.status).toBe("paid");
    expect(await db.digitalProductVersion.findUnique({ where: { id: versionId } })).not.toBeNull();
    expect((await mod.strikesBySeller([ready.id])).get(ready.id)).toBeGreaterThanOrEqual(1);

    expect(await status(() => mod.createAppeal(ready, id, "too short"))).toBe(400);
    const appeal = await mod.createAppeal(ready, id, "I own the rights; here is the signed licence from the author.");
    expect(await status(() => mod.createAppeal(ready, id, "I own the rights; here is the signed licence again."))).toBe(409);
    await mod.decideReport(SUPER, appeal, { status: "actioned", apply: true });
    const back = await state(id);
    expect(back.l.moderation).toBe("approved");
    expect(back.p.status).toBe("published");

    const acts = (await audits(id)).map((a) => a.action);
    expect(acts).toContain("marketplace.listing.takedown");
    expect(acts).toContain("marketplace.listing.restore");
    expect((await audits(reportId)).map((a) => a.action)).toEqual(["marketplace.report.actioned"]);
  });

  test("mpPerms matches the role table", () => {
    const p = (r: string) => mod.mpPerms(r);
    expect(p("super")).toMatchObject({ view: true, moderate: true, money: true, sellers: true, settings: true });
    expect(p("finance")).toMatchObject({ view: true, moderate: false, money: true, sellers: false, settings: false });
    expect(p("marketing")).toMatchObject({ view: true, moderate: true, money: false, sellers: false, settings: false });
    expect(p("support")).toMatchObject({ view: false, moderate: false, money: false, settings: false });
  });
});

describe("R1597 routes", () => {
  const req = (url: string, method: string, body?: unknown) => new NextRequest(`http://localhost${url}`, { method, headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

  test("a seller's handle can't change while the seller profile exists", async () => {
    const route = await import("../app/api/settings/profile/route");
    const u = (await db.user.findUnique({ where: { id: userId } }))!;
    g.__mbUser = { ...u, role: "owner", scope: null, actor: null, joinedAt: u.createdAt };
    const free = await route.PATCH(req("/api/settings/profile", "PATCH", { handle: `mbx${tag}` }), { params: {} } as never);
    expect(free.status).toBe(200);
    await db.sellerProfile.create({ data: { userId, handle: `mbx${tag}`, status: "applied" } });
    const locked = await route.PATCH(req("/api/settings/profile", "PATCH", { handle: `mby${tag}` }), { params: {} } as never);
    expect(locked.status).toBe(409);
    expect((await locked.json()).code).toBe("HANDLE_LOCKED");
    const same = await route.PATCH(req("/api/settings/profile", "PATCH", { handle: `mbx${tag}` }), { params: {} } as never);
    expect(same.status).toBe(200);
    expect((await db.user.findUnique({ where: { id: userId } }))!.handle).toBe(`mbx${tag}`);
  });

  test("settings: live checkout without transfers is refused, finance can't save, GET redacts secrets", async () => {
    const route = await import("../app/api/admin/marketplace/settings/route");
    g.__mbAdmin = { ...SUPER, name: "Super" };
    const put = (b: unknown) => route.PUT(req("/api/admin/marketplace/settings", "PUT", b), { params: {} } as never);
    const r1 = await put({ test: { keyId: "rzp_test_mb", keySecret: "secret_mb_1234", webhookSecret: "whsec_mb_5678" } });
    expect(r1.status).toBe(200);
    const v1 = await r1.json();
    expect(v1.settings.test.keySecret).toEqual({ set: true, last4: "1234" });
    expect(JSON.stringify(v1)).not.toContain("secret_mb_1234");
    expect(v1.webhookUrl.endsWith("/api/marketplace/webhooks/razorpay")).toBe(true);

    const live = await put({ mode: "live", checkout: true, transfers: false });
    expect(live.status).toBe(400);
    expect((await live.json()).code).toBe("LIVE_NEEDS_TRANSFERS");
    const orphan = await put({ transfers: true, checkout: false });
    expect(orphan.status).toBe(400);
    expect((await settings.getConfig("marketplace")).mode).toBe("test");

    const before = await db.auditLog.count({ where: { action: "marketplace.settings" } });
    const ok = await put({ commissionBps: 750 });
    expect(ok.status).toBe(200);
    expect(await db.auditLog.count({ where: { action: "marketplace.settings" } })).toBe(before + 1);

    g.__mbAdmin = { ...FINANCE, name: "Finance" };
    const denied = await put({ commissionBps: 800 });
    expect(denied.status).toBe(403);
    const read = await route.GET(req("/api/admin/marketplace/settings", "GET"), { params: {} } as never);
    expect(read.status).toBe(200);
    expect((await read.json()).settings.commissionBps).toBe(750);
    expect(calls).toEqual([]);
  });
});
