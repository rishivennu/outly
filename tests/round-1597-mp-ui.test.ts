/**
 * R1597 lane MB: public seller pages stay 404 until storefronts are on and the listing is approved, Part 1's
 * confirmation data never offers a Dodo receipt for a Razorpay order, payout and dispute words are the agreed
 * ones, and every marketplace page is guarded and kept out of search. Database only; network off.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const realCache = require("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));

const realFetch = globalThis.fetch;
const tag = randomBytes(3).toString("hex");
const KEY = "q".repeat(43);
const SUPER = { id: `adm_u${tag}`, login: `mb-ui-${tag}`, role: "super" };

let db: typeof import("../lib/db").db;
let settings: typeof import("../lib/settings");
let views: typeof import("../lib/marketplace/views");
let seller = { id: "", handle: "" };
let productId = "";
let slug = "";
let order = { ref: "" };

const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const read = (p: string) => readFileSync(p, "utf8");

beforeAll(async () => {
  db = (await import("../lib/db")).db;
  settings = await import("../lib/settings");
  views = await import("../lib/marketplace/views");
  const sellers = await import("../lib/marketplace/sellers");
  const mod = await import("../lib/marketplace/moderation");
  globalThis.fetch = (async () => Response.json({ message: "network is off in this test" }, { status: 500 })) as typeof fetch;
  await settings.saveConfig("marketplace", { enabled: false, sellerOnboarding: false, checkout: false, transfers: false, mode: "test" });
  const row = await db.sellerProfile.create({ data: { userId: `usr_ui${tag}`, handle: `mbui${tag}`, displayName: "Shop", email: `shop-${tag}@example.com`, stateCode: "AP", status: "active", routeStatus: "activated", linkedAccountId: `acc_ui${tag}`, transferableAt: new Date(Date.now() - 86_400_000) } });
  const sv = (await sellers.sellerById(row.id))!;
  seller = { id: row.id, handle: row.handle };
  productId = await mod.createSellerProduct(sv, { title: `Planner ${tag}`, slug: `planner-${tag}`, priceMinor: 9900, summary: "A planner for reels.", benefits: ["A plan"], toc: [{ title: "Start", page: 1, items: [] }] });
  const v = await db.digitalProductVersion.create({ data: { productId, version: 1, fileKey: `p/${productId}/v1.pdf`, fileName: "g.pdf", sizeBytes: 1000, sha256: "0".repeat(64), pageCount: 3 } });
  await db.digitalProduct.update({ where: { id: productId }, data: { currentVersionId: v.id, coverUrl: "https://files.test/c.webp" } });
  slug = (await db.marketplaceListing.findUnique({ where: { productId } }))!.slug;
  await mod.submitForReview(sv, productId);
  const rules = await import("../lib/store/rules");
  const o = await db.digitalProductOrder.create({ data: { ref: rules.newOrderRef(), productId, versionId: v.id, email: `buyer-${tag}@example.com`, currency: "INR", amountMinor: 9900, listPriceMinor: 9900, dodoProductId: "", mode: "test", status: "paid", accessHash: rules.tokenHash(KEY), provider: "razorpay", sellerId: row.id, rzpOrderId: `order_${tag}`, paymentId: `pay_${tag}`, paidAt: new Date() } });
  order = { ref: o.ref };
  globalThis.__mbMod = { mod, sv };
}, 60_000);

declare global {
  var __mbMod: { mod: typeof import("../lib/marketplace/moderation"); sv: NonNullable<Awaited<ReturnType<typeof import("../lib/marketplace/sellers").sellerById>>> } | undefined;
}

afterAll(async () => {
  globalThis.fetch = realFetch;
  await settings.saveConfig("marketplace", { enabled: false, sellerOnboarding: false, checkout: false, transfers: false, mode: "test" });
});

describe("R1597 public seller pages", () => {
  test("404 while storefronts are off, while in review, and for a suspended seller", async () => {
    expect(await views.storefront(seller.handle)).toBeNull();
    expect(await views.sellerProductPage(seller.handle, slug)).toBeNull();
    await settings.saveConfig("marketplace", { enabled: true });
    expect(await views.sellerProductPage(seller.handle, slug)).toBeNull();
    expect(await views.storefront(seller.handle)).toBeNull();

    await globalThis.__mbMod!.mod.decideListing(SUPER, productId, { decision: "approve" });
    const page = await views.sellerProductPage(seller.handle, slug);
    expect(page).not.toBeNull();
    expect(page!.buyable).toBe(false);
    expect(page!.reason.length).toBeGreaterThan(0);
    expect(page!.seller).toMatchObject({ handle: seller.handle, stateCode: "AP" });
    const shop = await views.storefront(seller.handle);
    expect(shop!.products.map((p) => p.title)).toEqual([`Planner ${tag}`]);
    expect((await views.sitemapListings()).map((x) => x.url).some((u) => u.endsWith(views.listingPath(seller.handle, slug)))).toBe(true);

    await db.sellerProfile.update({ where: { id: seller.id }, data: { status: "suspended" } });
    expect(await views.storefront(seller.handle)).toBeNull();
    expect(await views.sellerProductPage(seller.handle, slug)).toBeNull();
    await db.sellerProfile.update({ where: { id: seller.id }, data: { status: "active" } });
    await settings.saveConfig("marketplace", { enabled: false });
    expect(await views.sitemapListings()).toEqual([]);
  });

  test("the public seller shows the chosen complaints email only, never the login email", async () => {
    await settings.saveConfig("marketplace", { enabled: true });
    try {
      const shop = await views.storefront(seller.handle);
      expect(shop).not.toBeNull();
      expect(shop!.seller.supportEmail).toBe("");
      expect(JSON.stringify(shop)).not.toContain(`shop-${tag}@example.com`);
      expect(await views.setSellerSupportEmail(seller.id, ` Help-${tag}@Example.com `)).toBe(`help-${tag}@example.com`);
      const page = await views.sellerProductPage(seller.handle, slug);
      expect(page!.seller).toMatchObject({ supportEmail: `help-${tag}@example.com`, legalName: "", stateCode: "AP" });
      expect(JSON.stringify(page)).not.toContain(`shop-${tag}@example.com`);
      let code = "";
      await views.setSellerSupportEmail(seller.id, "not-an-email").catch((e) => (code = e.name));
      expect(code).toBe("ZodError");
      expect(await views.setSellerSupportEmail(seller.id, "")).toBe("");
      expect((await db.sellerProfile.findUnique({ where: { id: seller.id } }))!.supportEmail).toBeNull();
    } finally {
      await settings.saveConfig("marketplace", { enabled: false });
    }
  });

  test("sellOpen shows the studio only to sellers or while sign-up or storefronts are on", () => {
    const gate = { storefront: false, onboarding: false, checkout: false, transfers: false, problems: [] };
    expect(views.sellOpen({ seller: null, gate })).toBe(false);
    expect(views.sellOpen({ seller: null, gate: { ...gate, onboarding: true } })).toBe(true);
    expect(views.sellOpen({ seller: {} as never, gate })).toBe(true);
  });
});

describe("R1597 buyer confirmation for a Razorpay order", () => {
  test("paid state and label from Part 1, no Dodo receipt", async () => {
    const { buyerOrder } = await import("../lib/store/orders");
    const { ORDER_STATUS_LABEL } = await import("../lib/store/core");
    const b = await buyerOrder(order.ref, KEY);
    expect(b).not.toBeNull();
    expect(b!.state).toBe("paid");
    expect(b!.statusLabel).toBe(ORDER_STATUS_LABEL.paid);
    expect(b!.receipt).toBe(false);
    expect(b!.mode).toBe("test");
  });
});

describe("R1597 words", () => {
  test("disputes page shows DisputeView.label; closed reads as lost", async () => {
    const core = await import("../lib/marketplace/core");
    expect(core.disputeLabel("closed")).toBe("Closed (treated as lost)");
    const page = read("app/admin/(panel)/marketplace/disputes/page.tsx");
    expect(page).toContain("{d.label}");
    expect(page).not.toContain("{d.status}");
  });

  test("order tables show the share after a seller-borne fee, with the fee on its own line", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { SplitShare } = await import("../components/marketplace/bits");
    const html = (split: Parameters<typeof SplitShare>[0]["split"]) => renderToStaticMarkup(SplitShare({ split }));
    expect(html({ sellerNetMinor: 9000, payoutMinor: 8764, sellerFeeMinor: 236 })).toBe('₹87.64<span class="block text-[12px] font-normal text-muted-foreground">after Razorpay fee ₹2.36</span>');
    expect(html({ sellerNetMinor: 9000, payoutMinor: null, sellerFeeMinor: null })).toBe("₹90");
    expect(html(null)).toBe("–");
    for (const f of ["app/(studio)/sell/orders/page.tsx", "app/admin/(panel)/marketplace/orders/page.tsx"]) {
      expect([f, read(f).includes("<SplitShare split={o.split} />")]).toEqual([f, true]);
      expect([f, read(f).includes("split.sellerNetMinor")]).toEqual([f, false]);
    }
  });

  test("payout labels come from core.payoutLabel and never say paid out before Razorpay settles", async () => {
    const core = await import("../lib/marketplace/core");
    expect(core.payoutLabel(null).text.toLowerCase()).not.toContain("paid");
    const src = [...walk("app/(studio)/sell"), ...walk("components/marketplace")].map(read).join("\n");
    expect(src).not.toMatch(/["'>]Paid out/);
    expect(read("app/(studio)/sell/earnings/page.tsx")).toContain('["Paid to your bank", e.paidToBankMinor, "Razorpay reports these as settled"]');
    expect(read("components/marketplace/PayoutBadge.tsx")).toContain("payoutLabel");
  });
});

describe("R1597 pager", () => {
  test("renders one link, never a link inside a button", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { Pager } = await import("../components/marketplace/Pager");
    const html = renderToStaticMarkup(Pager({ base: "/sell/orders", nextCursor: "c1", params: { status: "paid" } })!);
    expect(html).not.toContain("<button");
    expect(html.match(/<a /g)?.length).toBe(1);
    expect(html).toContain('href="/sell/orders?status=paid&amp;cursor=c1"');
    expect(html).toMatch(/<a class="[^"]*\bh-11\b/);
    expect(Pager({ base: "/x", nextCursor: null })).toBeNull();
  });
});

describe("R1597 page guards", () => {
  const admin = walk("app/admin/(panel)/marketplace").filter((f) => f.endsWith("page.tsx"));
  const studio = walk("app/(studio)/sell").filter((f) => f.endsWith("page.tsx"));

  test("every admin marketplace page needs the store area and is noindex", () => {
    expect(admin.length).toBe(11);
    for (const f of admin) {
      const s = read(f);
      expect([f, s.includes('requireAdmin("store")')]).toEqual([f, true]);
      expect([f, /index: false/.test(s)]).toEqual([f, true]);
    }
  });

  test("every studio sell page resolves the seller on the server first", () => {
    expect(studio.length).toBe(7);
    for (const f of studio) expect([f, /sellPage\(|studioSeller\(/.test(read(f))]).toEqual([f, true]);
  });

  test("client components import only types from server modules", () => {
    const client = walk("components/marketplace").filter((f) => read(f).startsWith('"use client"'));
    expect(client.length).toBeGreaterThanOrEqual(8);
    for (const f of client) {
      for (const line of read(f).split("\n").filter((l) => /^import .* from "@\/lib\/(marketplace|db|settings|store\/(orders|products|admin))/.test(l))) expect([f, line.startsWith("import type")]).toEqual([f, true]);
    }
  });
});
