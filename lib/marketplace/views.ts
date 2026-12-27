/**
 * R1597 marketplace reads for pages: a seller's storefront, a seller product page and the seller studio's product
 * list. Every public read is gated on marketplaceState().gate (never on raw flags) and a suspended, rejected or
 * closed seller has no public pages. The money views come from lane MA's sellers/orders/transfers modules.
 */
import "server-only";
import { z } from "zod";
import { db } from "../db";
import { HttpError } from "../http";
import { HANDLE_RE } from "../handle-rules";
import { chargeMinor, onPromo, parseFaqs, parseList, parsePages, parseToc, standardFaqs, type AdminProductView, type PreviewView, type PublicProductView, type StoreCurrency } from "../store/core";
import { appBase, getAdminProduct, supportEmailOf } from "../store/products";
import { getConfig, redact } from "../settings";
import { marketplaceState, sellerByHandle, sellerForUser } from "./sellers";
import { keysReady, type MarketplaceConfig, type MpGate, type SellerView } from "./core";
import { MODERATION_LABEL, ownProduct, submitProblems, type Moderation } from "./moderation";

/** Consumer Protection (E-Commerce) Rules: seller identity, region and a grievance contact. The login email never goes public. */
export type PublicSeller = { handle: string; displayName: string; legalName: string; stateCode: string; supportEmail: string; since: string };

export const sellerPath = (handle: string) => `/store/${handle}`;
export const listingPath = (handle: string, slug: string) => `/store/${handle}/${slug}`;

const CLOSED = new Set(["suspended", "rejected", "closed"]);
export const sellerIsPublic = (s: Pick<SellerView, "status"> | null | undefined): s is SellerView => !!s && !CLOSED.has(s.status);

async function publicSeller(s: SellerView): Promise<PublicSeller> {
  const row = await db.sellerProfile.findUnique({ where: { id: s.id }, select: { supportEmail: true } });
  return { handle: s.handle, displayName: s.displayName || s.handle, legalName: s.legalName, stateCode: s.stateCode, supportEmail: row?.supportEmail ?? "", since: s.createdAt };
}

export const SupportEmail = z.union([z.literal(""), z.string().trim().toLowerCase().email("Enter a valid email address.").max(200)]);

/** The seller's public grievance contact: "" or null clears it. */
export async function setSellerSupportEmail(sellerId: string, raw: unknown): Promise<string> {
  const v = SupportEmail.parse(raw ?? "");
  await db.sellerProfile.update({ where: { id: sellerId }, data: { supportEmail: v || null } });
  return v;
}

type Row = NonNullable<Awaited<ReturnType<typeof loadRow>>>;
const loadRow = (id: string) => db.digitalProduct.findUnique({ where: { id }, include: { versions: true, previews: { orderBy: { sort: "asc" } } } });

const previewView = (p: Row["previews"][number]): PreviewView => ({ id: p.id, kind: p.kind === "image" ? "image" : "pdf", url: p.url, label: p.label, pages: parsePages(p.pages) });

function publicView(r: Row, handle: string, slug: string, supportEmail: string): PublicProductView {
  const v = r.versions.find((x) => x.id === r.currentVersionId);
  const own = parseFaqs(r.faqs);
  const asked = new Set(own.map((f) => f.q.toLowerCase()));
  const std = standardFaqs({ supportEmail, pageCount: v?.pageCount ?? null });
  return {
    id: r.id,
    slug,
    title: r.title,
    subtitle: r.subtitle,
    headline: r.headline || r.title,
    summary: r.summary,
    paragraphs: r.description.split(/\r?\n\s*\r?\n/).map((x) => x.trim()).filter(Boolean),
    currency: r.currency as StoreCurrency,
    priceMinor: r.priceMinor,
    chargeMinor: chargeMinor(r),
    onPromo: onPromo(r),
    benefits: parseList(r.benefits),
    outcomes: parseList(r.outcomes),
    audience: parseList(r.audience),
    problems: parseList(r.problems),
    toc: parseToc(r.toc),
    faqs: [...std.filter((f) => !asked.has(f.q.toLowerCase())), ...own],
    terms: r.terms,
    coverUrl: r.coverUrl,
    pageCount: v?.pageCount ?? 0,
    sizeBytes: v?.sizeBytes ?? 0,
    previews: r.previews.map(previewView),
    seoTitle: r.seoTitle || r.title,
    seoDescription: r.seoDescription || r.summary,
    updatedAt: r.updatedAt.toISOString(),
    url: `${appBase()}${listingPath(handle, slug)}`,
  };
}

/** Listed = approved listing on a published product with a file. */
async function listedProducts(sellerId: string) {
  const listings = await db.marketplaceListing.findMany({ where: { sellerId, moderation: "approved" }, orderBy: { decidedAt: "desc" }, take: 100 });
  if (!listings.length) return [];
  const rows = await db.digitalProduct.findMany({ where: { id: { in: listings.map((l) => l.productId) }, sellerId, status: "published", currentVersionId: { not: null } }, include: { versions: true, previews: { orderBy: { sort: "asc" } } } });
  const R = new Map(rows.map((r) => [r.id, r]));
  return listings.flatMap((l) => (R.has(l.productId) ? [{ listing: l, row: R.get(l.productId)! }] : []));
}

/** The "why can't I buy" line a product page shows instead of the buy form. */
function notOnSale(gate: MpGate, s: SellerView): string {
  if (!gate.checkout) return "Coming soon";
  if (!s.ready) return "Not on sale yet";
  return "";
}

export type Storefront = { seller: PublicSeller; products: PublicProductView[]; gate: MpGate; mode: "test" | "live" };

/** /store/<handle>: null (404) unless storefronts are on, the seller is in good standing and has a listed product. */
export async function storefront(handle: string): Promise<Storefront | null> {
  if (!HANDLE_RE.test(handle) || handle.length > 30) return null;
  const st = await marketplaceState();
  if (!st.gate.storefront) return null;
  const s = await sellerByHandle(handle);
  if (!sellerIsPublic(s)) return null;
  const items = await listedProducts(s.id);
  if (!items.length) return null;
  const support = supportEmailOf(await getConfig("store").catch(() => null));
  return { seller: await publicSeller(s), products: items.map((i) => publicView(i.row, s.handle, i.listing.slug, support)), gate: st.gate, mode: st.cfg.mode };
}

export type SellerProductPage = { seller: PublicSeller; product: PublicProductView; buyable: boolean; reason: string; mode: "test" | "live"; gate: MpGate };

/** /store/<handle>/<slug>: the same gates as the storefront, then the listing must be approved and published. */
export async function sellerProductPage(handle: string, slug: string): Promise<SellerProductPage | null> {
  if (!HANDLE_RE.test(handle) || handle.length > 30 || !/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const st = await marketplaceState();
  if (!st.gate.storefront) return null;
  const s = await sellerByHandle(handle);
  if (!sellerIsPublic(s)) return null;
  const l = await db.marketplaceListing.findUnique({ where: { sellerId_slug: { sellerId: s.id, slug } } });
  if (!l || l.moderation !== "approved") return null;
  const r = await loadRow(l.productId);
  if (!r || r.sellerId !== s.id || r.status !== "published" || !r.currentVersionId) return null;
  const support = supportEmailOf(await getConfig("store").catch(() => null));
  const reason = notOnSale(st.gate, s);
  return { seller: await publicSeller(s), product: publicView(r, s.handle, l.slug, support), buyable: !reason, reason, mode: st.cfg.mode, gate: st.gate };
}

/** Approved seller listings for the sitemap (only while storefronts are on). */
export async function sitemapListings(): Promise<{ url: string; updatedAt: Date }[]> {
  const st = await marketplaceState().catch(() => null);
  if (!st?.gate.storefront) return [];
  const listings = await db.marketplaceListing.findMany({ where: { moderation: "approved" }, take: 1000 });
  if (!listings.length) return [];
  const [rows, sellers] = await Promise.all([
    db.digitalProduct.findMany({ where: { id: { in: listings.map((l) => l.productId) }, status: "published" }, select: { id: true, updatedAt: true } }),
    db.sellerProfile.findMany({ where: { id: { in: [...new Set(listings.map((l) => l.sellerId))] }, status: { notIn: [...CLOSED] } }, select: { id: true, handle: true } }),
  ]);
  const R = new Map(rows.map((r) => [r.id, r.updatedAt]));
  const S = new Map(sellers.map((s) => [s.id, s.handle]));
  return listings.flatMap((l) => (R.has(l.productId) && S.has(l.sellerId) ? [{ url: `${appBase()}${listingPath(S.get(l.sellerId)!, l.slug)}`, updatedAt: R.get(l.productId)! }] : []));
}

// ---- seller studio ----

export type ListingView = { slug: string; moderation: Moderation; moderationLabel: string; note: string; submittedAt: string | null; decidedAt: string | null };
export type SellerProductView = AdminProductView & { listing: ListingView; publicUrl: string; submitProblems: string[]; onSale: boolean };
export type SellerProductRow = { id: string; title: string; status: string; priceMinor: number; coverUrl: string; listing: ListingView; publicUrl: string; updatedAt: string };

const listingView = (l: { slug: string; moderation: string; moderationNote: string; submittedAt: Date | null; decidedAt: Date | null }): ListingView => ({
  slug: l.slug,
  moderation: l.moderation as Moderation,
  moderationLabel: MODERATION_LABEL[l.moderation as Moderation] ?? l.moderation,
  note: l.moderationNote,
  submittedAt: l.submittedAt?.toISOString() ?? null,
  decidedAt: l.decidedAt?.toISOString() ?? null,
});

export async function sellerProducts(s: SellerView): Promise<SellerProductRow[]> {
  const listings = await db.marketplaceListing.findMany({ where: { sellerId: s.id }, orderBy: { updatedAt: "desc" }, take: 200 });
  const rows = await db.digitalProduct.findMany({ where: { id: { in: listings.map((l) => l.productId) }, sellerId: s.id }, select: { id: true, title: true, status: true, priceMinor: true, coverUrl: true, updatedAt: true } });
  const R = new Map(rows.map((r) => [r.id, r]));
  return listings.flatMap((l) => {
    const r = R.get(l.productId);
    return r ? [{ id: r.id, title: r.title, status: r.status, priceMinor: r.priceMinor, coverUrl: r.coverUrl, listing: listingView(l), publicUrl: `${appBase()}${listingPath(s.handle, l.slug)}`, updatedAt: r.updatedAt.toISOString() }] : [];
  });
}

/** One of the seller's own products for the editor (403 for another seller's, 404 for anything else). */
export async function sellerProduct(s: SellerView, productId: string): Promise<SellerProductView> {
  const { product, listing } = await ownProduct(s.id, productId);
  const view = await getAdminProduct(product.id);
  const gate = (await marketplaceState()).gate;
  const onSale = listing.moderation === "approved" && product.status === "published" && gate.checkout && s.ready;
  return { ...view, slug: listing.slug, url: `${appBase()}${listingPath(s.handle, listing.slug)}`, sales: 0, revenueMinor: 0, dodoError: "", listing: listingView(listing), publicUrl: `${appBase()}${listingPath(s.handle, listing.slug)}`, submitProblems: await submitProblems(s, product.id), onSale };
}

/** The signed-in owner's seller profile. Teammates never sell for a studio (the money goes to the owner). */
export type SellTerms = { termsVersion: string; minPriceMinor: number; maxPriceMinor: number; commissionBps: number; minCommissionMinor: number; holdDays: number; feeBearer: "platform" | "seller"; mode: "test" | "live" };
export type StudioSeller = { seller: SellerView | null; gate: MpGate } & SellTerms;

export async function studioSeller(user: { id: string; actor?: unknown | null }): Promise<StudioSeller> {
  if (user.actor) throw new HttpError(403, "Only the studio owner can sell on Outlly.", "NOT_OWNER");
  const [st, seller] = await Promise.all([marketplaceState(), sellerForUser(user.id)]);
  const c = st.cfg;
  return { seller, gate: st.gate, termsVersion: c.termsVersion, minPriceMinor: c.minPriceMinor, maxPriceMinor: c.maxPriceMinor, commissionBps: c.commissionBps, minCommissionMinor: c.minCommissionMinor, holdDays: c.holdDays, feeBearer: c.feeBearer, mode: c.mode };
}

/** A studio sell page exists once onboarding or storefronts are on, or for someone who already has a seller profile. */
export const sellOpen = (s: Pick<StudioSeller, "seller" | "gate">) => !!s.seller || s.gate.onboarding || s.gate.storefront;

/** For /api/sell/*: the seller, or 404 when this person has not applied. Flags off and no seller = 404 too. */
export async function requireSeller(user: { id: string; actor?: unknown | null }): Promise<SellerView> {
  const { seller } = await studioSeller(user);
  if (!seller) throw new HttpError(404, "You haven't applied to sell yet.", "NOT_SELLER");
  return seller;
}

type Secret = { set: boolean; last4: string };
export type MpSettingsView = {
  settings: Omit<MarketplaceConfig, "test" | "live"> & { test: { keyId: string; keySecret: Secret; webhookSecret: Secret }; live: { webhookSecret: Secret } };
  gate: MpGate;
  keys: { ready: boolean; webhook: boolean; keyId: string };
  webhookUrl: string;
};

/** The admin settings screen and its API share this shape; secrets stay redacted. */
export async function mpSettingsView(): Promise<MpSettingsView> {
  const st = await marketplaceState();
  return {
    settings: redact("marketplace", st.cfg),
    gate: st.gate,
    keys: { ready: keysReady(st.keys), webhook: !!st.keys.webhookSecret, keyId: st.keys.keyId ? `…${st.keys.keyId.slice(-4)}` : "" },
    webhookUrl: `${appBase()}/api/marketplace/webhooks/razorpay`,
  };
}
