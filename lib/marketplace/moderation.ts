/**
 * R1597 marketplace moderation and seller-owned products. A seller product is a Part 1 DigitalProduct with sellerId
 * set, an internal slug ("s-" + random) and its public slug on MarketplaceListing. It is on sale only while the
 * product is "published" AND the listing is "approved"; this file is the only writer of both for seller products.
 * Part 1 updateProduct/setStatus/syncDodo are never used here (they would reach Dodo). Takedowns never touch
 * entitlements: buyers keep what they bought.
 */
import "server-only";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { db } from "../db";
import { HttpError } from "../http";
import { getConfig } from "../settings";
import { ProductInput, SOLD, isSlug, parsePages, publishProblems, riskyClaims, slugify, type AdminProductView, type ProductInputT } from "../store/core";
import { addPreviewImage, getAdminProduct, rebuildPreviewPdf, removePreview, uploadCover, uploadFile, type Actor } from "../store/products";
import { sellerProblems, type SellerView } from "./core";

export const MODERATION = ["draft", "pending", "approved", "rejected", "taken_down"] as const;
export type Moderation = (typeof MODERATION)[number];
export const MODERATION_LABEL: Record<Moderation, string> = { draft: "Draft", pending: "In review", approved: "Approved", rejected: "Rejected", taken_down: "Taken down" };

// ---- roles (admin) ----

/** Who may do what in Admin > Marketplace. Pages are reachable by the "store" area (super, finance, marketing). */
export function mpPerms(role: string | null | undefined) {
  const r = role ?? "";
  return {
    view: ["super", "finance", "marketing"].includes(r),
    moderate: r === "super" || r === "marketing",
    money: r === "super" || r === "finance",
    sellers: r === "super",
    settings: r === "super",
  };
}
export type MpPerms = ReturnType<typeof mpPerms>;
export function needPerm(role: string | null | undefined, what: Exclude<keyof MpPerms, "view">) {
  if (!mpPerms(role)[what]) throw new HttpError(403, what === "moderate" ? "Only super and marketing admins can moderate the marketplace." : what === "money" ? "Only super and finance admins can move marketplace money." : "Only a super admin can change this.", "FORBIDDEN");
}

export type MpAuditTarget = "marketplace_listing" | "marketplace_report" | "marketplace_settings" | "marketplace_seller" | "marketplace_order";

export async function mpAudit(actor: Actor, action: string, targetType: MpAuditTarget, targetId: string | null, after?: unknown, before?: unknown) {
  await db.auditLog
    .create({
      data: {
        actor: actor.login,
        actorRole: actor.role,
        action,
        targetType,
        targetId,
        before: before === undefined ? null : JSON.stringify(before).slice(0, 8000),
        after: after === undefined ? null : JSON.stringify(after).slice(0, 8000),
      },
    })
    .catch((e) => console.warn("[marketplace] audit", (e as Error).message));
}

/** The seller acting on their own products, as the audit log names them. */
export const sellerActor = (s: Pick<SellerView, "userId" | "handle">): Actor => ({ id: s.userId, login: `seller:${s.handle}`, role: "seller" });

// ---- seller products ----

const internalSlug = () => `s-${randomBytes(10).toString("hex")}`;

/** Seller products are INR only (Razorpay Route) and priced inside the admin's marketplace bounds. */
export async function parseSellerProduct(raw: unknown): Promise<ProductInputT> {
  const base = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const p = ProductInput.parse({ ...base, currency: "INR" });
  const cfg = await getConfig("marketplace");
  const tooLow = p.priceMinor < cfg.minPriceMinor || (p.promoPriceMinor !== null && p.promoPriceMinor < cfg.minPriceMinor);
  if (tooLow || p.priceMinor > cfg.maxPriceMinor)
    throw new HttpError(400, `Set a price between ₹${cfg.minPriceMinor / 100} and ₹${cfg.maxPriceMinor / 100}.`, "PRICE_BOUNDS");
  return p;
}

const dataOf = (p: ProductInputT) => ({
  title: p.title,
  subtitle: p.subtitle,
  summary: p.summary,
  description: p.description,
  headline: p.headline,
  currency: "INR",
  priceMinor: p.priceMinor,
  promoPriceMinor: p.promoPriceMinor,
  benefits: JSON.stringify(p.benefits),
  outcomes: JSON.stringify(p.outcomes),
  audience: JSON.stringify(p.audience),
  problems: JSON.stringify(p.problems),
  toc: JSON.stringify(p.toc.map((t) => ({ title: t.title, page: t.page ?? null, items: t.items }))),
  faqs: JSON.stringify(p.faqs),
  terms: p.terms,
  seoTitle: p.seoTitle,
  seoDescription: p.seoDescription,
  previewPages: JSON.stringify([...new Set(p.previewPages)].sort((a, b) => a - b)),
});

async function freeListingSlug(sellerId: string, base: string, exceptProductId?: string): Promise<string> {
  const root = slugify(base).slice(0, 54) || "guide";
  for (let i = 1; i <= 50; i++) {
    const s = i === 1 ? root : `${root}-${i}`;
    if (!isSlug(s)) continue;
    const hit = await db.marketplaceListing.findUnique({ where: { sellerId_slug: { sellerId, slug: s } }, select: { productId: true } });
    if (!hit || hit.productId === exceptProductId) return s;
  }
  return `${root}-${randomBytes(3).toString("hex")}`;
}

/** 404 when it does not exist or is not a seller product, 403 when it is another seller's. */
export async function ownProduct(sellerId: string, productId: string) {
  const p = await db.digitalProduct.findUnique({ where: { id: productId.slice(0, 40) } });
  if (!p || !p.sellerId) throw new HttpError(404, "That product doesn't exist.", "NOT_FOUND");
  if (p.sellerId !== sellerId) throw new HttpError(403, "That product belongs to another seller.", "FORBIDDEN");
  const listing = await db.marketplaceListing.findUnique({ where: { productId: p.id } });
  if (!listing) throw new HttpError(404, "That product doesn't exist.", "NOT_FOUND");
  return { product: p, listing };
}

function sellerCanEdit(s: SellerView) {
  if (s.status === "suspended") throw new HttpError(403, "Your seller account is suspended, so products can't be changed.", "SELLER_SUSPENDED");
  if (s.status === "rejected" || s.status === "closed") throw new HttpError(403, "Your seller account is closed.", "SELLER_CLOSED");
}

export async function createSellerProduct(s: SellerView, raw: unknown): Promise<string> {
  sellerCanEdit(s);
  const p = await parseSellerProduct(raw);
  const slug = await freeListingSlug(s.id, p.slug || p.title);
  const by = sellerActor(s);
  const row = await db.$transaction(async (tx) => {
    const r = await tx.digitalProduct.create({ data: { ...dataOf(p), slug: internalSlug(), status: "draft", sellerId: s.id, createdBy: by.login } });
    await tx.marketplaceListing.create({ data: { productId: r.id, sellerId: s.id, slug, moderation: "draft" } });
    return r;
  });
  await mpAudit(by, "marketplace.product.create", "marketplace_listing", row.id, { slug, title: p.title, priceMinor: p.priceMinor });
  return row.id;
}

/** Any change to an approved product takes it off sale until it is reviewed again; pending stays pending. */
async function backToReview(productId: string, by: Actor, why: string) {
  const l = await db.marketplaceListing.findUnique({ where: { productId } });
  if (!l || (l.moderation !== "approved" && l.moderation !== "pending")) return;
  await db.$transaction([
    db.marketplaceListing.update({ where: { productId }, data: { moderation: "pending", submittedAt: new Date(), moderationNote: why } }),
    db.digitalProduct.update({ where: { id: productId }, data: { status: "unpublished" } }),
  ]);
  if (l.moderation === "approved") await mpAudit(by, "marketplace.listing.rereview", "marketplace_listing", productId, { moderation: "pending", why }, { moderation: l.moderation });
}

export async function updateSellerProduct(s: SellerView, productId: string, raw: unknown): Promise<void> {
  sellerCanEdit(s);
  const { product: before, listing } = await ownProduct(s.id, productId);
  if (before.status === "archived") throw new HttpError(409, "Archived products can't be edited.", "ARCHIVED");
  if (listing.moderation === "taken_down") throw new HttpError(409, "This product was taken down. Send an appeal instead of editing it.", "TAKEN_DOWN");
  const p = await parseSellerProduct(raw);
  let slug = listing.slug;
  if (p.slug && p.slug !== listing.slug) {
    const sold = await db.digitalProductOrder.count({ where: { productId: before.id, status: { in: [...SOLD] } } });
    if (sold) throw new HttpError(409, "This product has sales, so its link can't change.", "SLUG_LOCKED");
    slug = await freeListingSlug(s.id, p.slug, before.id);
  }
  const by = sellerActor(s);
  await db.$transaction([
    db.digitalProduct.update({ where: { id: before.id }, data: dataOf(p) }),
    db.marketplaceListing.update({ where: { productId: before.id }, data: { slug } }),
  ]);
  await mpAudit(by, "marketplace.product.update", "marketplace_listing", before.id, { slug, priceMinor: p.priceMinor, promoPriceMinor: p.promoPriceMinor }, { slug: listing.slug, priceMinor: before.priceMinor, promoPriceMinor: before.promoPriceMinor });
  await backToReview(before.id, by, "Changed by the seller after approval.");
  if (before.currentVersionId && JSON.stringify(parsePages(before.previewPages)) !== JSON.stringify(parsePages(dataOf(p).previewPages))) await rebuildPreviewPdf(before.id).catch(() => {});
}

export type SellerFileKind = "file" | "cover" | "image";

/** Uploads reuse Part 1's checks (PDF structure and scripts, image re-encode); a new file sends it back to review. */
export async function sellerUpload(s: SellerView, productId: string, kind: SellerFileKind, f: { bytes: Uint8Array; name: string; type: string; label?: string }): Promise<void> {
  sellerCanEdit(s);
  const { product, listing } = await ownProduct(s.id, productId);
  if (product.status === "archived" || listing.moderation === "taken_down") throw new HttpError(409, "This product can't take new files.", "LOCKED");
  const by = sellerActor(s);
  if (kind === "file") await uploadFile(product.id, f.bytes, f.name, by);
  else if (kind === "cover") await uploadCover(product.id, f.bytes, f.type, by);
  else await addPreviewImage(product.id, f.bytes, f.type, f.label ?? "", by);
  await backToReview(product.id, by, kind === "file" ? "New PDF uploaded." : "New image uploaded.");
}

export async function sellerRemovePreview(s: SellerView, productId: string, previewId: string): Promise<void> {
  sellerCanEdit(s);
  const { product } = await ownProduct(s.id, productId);
  await removePreview(product.id, previewId.slice(0, 40), sellerActor(s));
}

/** What stops this product from being sent for review: Part 1's checks, the price bounds and the seller's payout setup. */
export async function submitProblems(s: SellerView, productId: string): Promise<string[]> {
  const { product } = await ownProduct(s.id, productId);
  const cfg = await getConfig("marketplace");
  const out = [...publishProblems(product)];
  if (product.currency !== "INR") out.push("Marketplace prices are in INR.");
  if (product.priceMinor < cfg.minPriceMinor || product.priceMinor > cfg.maxPriceMinor) out.push("Fix the price.");
  out.push(...sellerProblems(s));
  return [...new Set(out)];
}

export async function submitForReview(s: SellerView, productId: string): Promise<void> {
  sellerCanEdit(s);
  const { product, listing } = await ownProduct(s.id, productId);
  if (product.status === "archived") throw new HttpError(409, "Archived products can't be sent for review.", "ARCHIVED");
  if (listing.moderation !== "draft" && listing.moderation !== "rejected") throw new HttpError(409, listing.moderation === "taken_down" ? "This product was taken down. Send an appeal instead." : "This product is already in review or approved.", "WRONG_STATE");
  const problems = await submitProblems(s, productId);
  if (problems.length) throw new HttpError(400, `Before sending it for review: ${problems.join(" ")}`, "NOT_READY", { problems });
  const flagged = riskyClaims([product.title, product.subtitle, product.headline, product.summary, product.description, product.benefits, product.outcomes]);
  await db.marketplaceListing.update({ where: { productId: product.id }, data: { moderation: "pending", submittedAt: new Date(), moderationNote: flagged.length ? "Claims to check: " + flagged.map((t) => t.slice(0, 80)).join(" | ") : "" } });
  await mpAudit(sellerActor(s), "marketplace.listing.submit", "marketplace_listing", product.id, { moderation: "pending", flagged: flagged.length }, { moderation: listing.moderation });
}

export async function archiveSellerProduct(s: SellerView, productId: string): Promise<void> {
  // No sellerCanEdit: a suspended or closed seller may still take a product off sale, never put one on.
  const { product } = await ownProduct(s.id, productId);
  if (product.status === "archived") return;
  await db.digitalProduct.update({ where: { id: product.id }, data: { status: "archived", archivedAt: new Date() } });
  await mpAudit(sellerActor(s), "marketplace.product.archive", "marketplace_listing", product.id, { status: "archived" }, { status: product.status });
}

// ---- admin decisions ----

export const Decision = z.object({
  decision: z.enum(["approve", "reject", "takedown", "restore"]),
  note: z.string().trim().max(1000).default(""),
});

const FROM: Record<z.infer<typeof Decision>["decision"], Moderation[]> = {
  approve: ["pending"],
  reject: ["pending", "approved"],
  takedown: ["pending", "approved", "rejected"],
  restore: ["taken_down"],
};

export async function decideListing(actor: Actor, productId: string, raw: unknown): Promise<Moderation> {
  needPerm(actor.role, "moderate");
  const { decision, note } = Decision.parse(raw);
  const l = await db.marketplaceListing.findUnique({ where: { productId: productId.slice(0, 40) } });
  const p = l && (await db.digitalProduct.findUnique({ where: { id: l.productId } }));
  if (!l || !p) throw new HttpError(404, "That listing doesn't exist.", "NOT_FOUND");
  if (!FROM[decision].includes(l.moderation as Moderation)) throw new HttpError(409, `A ${MODERATION_LABEL[l.moderation as Moderation] ?? l.moderation} listing can't be ${decision === "approve" ? "approved" : decision === "reject" ? "rejected" : decision === "takedown" ? "taken down" : "restored"}.`, "WRONG_STATE");
  if (decision !== "approve" && note.length < 3) throw new HttpError(400, "Write the reason. The seller sees it.", "NOTE_REQUIRED");
  const onSale = decision === "approve" || decision === "restore";
  if (onSale) {
    if (p.status === "archived") throw new HttpError(409, "The seller archived this product.", "ARCHIVED");
    const problems = publishProblems(p);
    if (problems.length) throw new HttpError(400, `It isn't complete: ${problems.join(" ")}`, "NOT_READY");
  }
  const to: Moderation = onSale ? "approved" : decision === "reject" ? "rejected" : "taken_down";
  const now = new Date();
  await db.$transaction([
    db.marketplaceListing.update({ where: { productId: l.productId }, data: { moderation: to, moderationNote: note, decidedAt: now, decidedBy: actor.login } }),
    db.digitalProduct.update({
      where: { id: p.id },
      data: p.status === "archived" ? {} : onSale ? { status: "published", ...(p.publishedAt ? {} : { publishedAt: now }) } : { status: "unpublished" },
    }),
  ]);
  await mpAudit(actor, `marketplace.listing.${decision}`, "marketplace_listing", l.productId, { moderation: to, note }, { moderation: l.moderation });
  return to;
}

export type QueueRow = {
  productId: string;
  title: string;
  sellerId: string;
  handle: string;
  slug: string;
  moderation: Moderation;
  note: string;
  priceMinor: number;
  submittedAt: string | null;
  decidedAt: string | null;
  decidedBy: string;
  openReports: number;
};

export async function moderationQueue(f: { moderation?: string; take?: number } = {}): Promise<QueueRow[]> {
  const mod = (MODERATION as readonly string[]).includes(f.moderation ?? "") ? f.moderation : "pending";
  const rows = await db.marketplaceListing.findMany({ where: { moderation: mod }, orderBy: [{ submittedAt: "asc" }, { updatedAt: "desc" }], take: Math.min(200, f.take ?? 100) });
  if (!rows.length) return [];
  const ids = rows.map((r) => r.productId);
  const [products, sellers, reports] = await Promise.all([
    db.digitalProduct.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, priceMinor: true } }),
    db.sellerProfile.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.sellerId))] } }, select: { id: true, handle: true } }),
    db.marketplaceReport.groupBy({ by: ["productId"], where: { productId: { in: ids }, status: "open" }, _count: { _all: true } }),
  ]);
  const P = new Map(products.map((p) => [p.id, p]));
  const S = new Map(sellers.map((s) => [s.id, s.handle]));
  const R = new Map(reports.map((r) => [r.productId, r._count._all]));
  return rows.map((r) => ({
    productId: r.productId,
    title: P.get(r.productId)?.title ?? "(deleted)",
    sellerId: r.sellerId,
    handle: S.get(r.sellerId) ?? "",
    slug: r.slug,
    moderation: r.moderation as Moderation,
    note: r.moderationNote,
    priceMinor: P.get(r.productId)?.priceMinor ?? 0,
    submittedAt: r.submittedAt?.toISOString() ?? null,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    decidedBy: r.decidedBy,
    openReports: R.get(r.productId) ?? 0,
  }));
}

/** The product as the moderator reviews it (the Part 1 admin view, any status). */
export async function reviewProduct(productId: string): Promise<{ product: AdminProductView; listing: QueueRow } | null> {
  const l = await db.marketplaceListing.findUnique({ where: { productId: productId.slice(0, 40) } });
  if (!l) return null;
  const product = await getAdminProduct(l.productId).catch(() => null);
  if (!product) return null;
  const row = (await moderationQueue({ moderation: l.moderation, take: 200 })).find((r) => r.productId === l.productId);
  return row ? { product, listing: row } : null;
}

// ---- reports ----

export const REPORT_KINDS = ["abuse", "copyright", "appeal"] as const;
export const ReportInput = z.object({
  productId: z.string().trim().min(1).max(40),
  kind: z.enum(["abuse", "copyright"]),
  email: z.string().trim().toLowerCase().email("Enter your email so we can reply.").max(200),
  details: z.string().trim().min(20, "Tell us what is wrong in a few sentences.").max(4000),
  evidenceUrl: z.union([z.literal(""), z.string().trim().max(500).url("Use a full link starting with https://")]).default(""),
});

/** A public report on a listed seller product. Nothing changes until an admin acts on it. */
export async function createReport(raw: unknown): Promise<string> {
  const r = ReportInput.parse(raw);
  const l = await db.marketplaceListing.findUnique({ where: { productId: r.productId } });
  if (!l) throw new HttpError(404, "That product doesn't exist.", "NOT_FOUND");
  const open = await db.marketplaceReport.count({ where: { productId: l.productId, reporterEmail: r.email, status: "open" } });
  if (open >= 3) throw new HttpError(429, "We already have your reports on this product and will reply by email.", "DUPLICATE");
  const row = await db.marketplaceReport.create({ data: { productId: l.productId, sellerId: l.sellerId, kind: r.kind, reporterEmail: r.email, details: r.details, evidenceUrl: r.evidenceUrl } });
  return row.id;
}

/** A seller asks for a taken-down or rejected product to be looked at again. */
export async function createAppeal(s: SellerView, productId: string, details: string): Promise<string> {
  const { listing } = await ownProduct(s.id, productId);
  if (listing.moderation !== "taken_down" && listing.moderation !== "rejected") throw new HttpError(409, "Only a rejected or taken-down product can be appealed.", "WRONG_STATE");
  const text = details.trim();
  if (text.length < 20 || text.length > 4000) throw new HttpError(400, "Explain in 20 to 4000 characters why it should go back on sale.", "VALIDATION");
  const open = await db.marketplaceReport.count({ where: { productId: listing.productId, kind: "appeal", status: "open" } });
  if (open) throw new HttpError(409, "Your appeal is already with us.", "DUPLICATE");
  const row = await db.marketplaceReport.create({ data: { productId: listing.productId, sellerId: s.id, kind: "appeal", reporterEmail: s.email, details: text } });
  await mpAudit(sellerActor(s), "marketplace.appeal", "marketplace_report", row.id, { productId: listing.productId });
  return row.id;
}

export type ReportRow = { id: string; productId: string; title: string; sellerId: string; handle: string; kind: string; status: string; reporterEmail: string; details: string; evidenceUrl: string; decidedBy: string; decidedAt: string | null; createdAt: string; moderation: string };

export async function listReports(f: { status?: string; take?: number } = {}): Promise<ReportRow[]> {
  const status = ["open", "actioned", "dismissed"].includes(f.status ?? "") ? f.status : "open";
  const rows = await db.marketplaceReport.findMany({ where: { status }, orderBy: { createdAt: status === "open" ? "asc" : "desc" }, take: Math.min(200, f.take ?? 100) });
  const pids = [...new Set(rows.map((r) => r.productId))];
  const [products, sellers, listings] = await Promise.all([
    db.digitalProduct.findMany({ where: { id: { in: pids } }, select: { id: true, title: true } }),
    db.sellerProfile.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.sellerId))] } }, select: { id: true, handle: true } }),
    db.marketplaceListing.findMany({ where: { productId: { in: pids } }, select: { productId: true, moderation: true } }),
  ]);
  const P = new Map(products.map((p) => [p.id, p.title]));
  const S = new Map(sellers.map((s) => [s.id, s.handle]));
  const L = new Map(listings.map((l) => [l.productId, l.moderation]));
  return rows.map((r) => ({ id: r.id, productId: r.productId, title: P.get(r.productId) ?? "", sellerId: r.sellerId, handle: S.get(r.sellerId) ?? "", kind: r.kind, status: r.status, reporterEmail: r.reporterEmail, details: r.details, evidenceUrl: r.evidenceUrl, decidedBy: r.decidedBy, decidedAt: r.decidedAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString(), moderation: L.get(r.productId) ?? "" }));
}

export const ReportDecision = z.object({
  status: z.enum(["actioned", "dismissed"]),
  /** actioned abuse/copyright: take the product down; actioned appeal: put it back on sale */
  apply: z.boolean().default(false),
  note: z.string().trim().max(1000).default(""),
});

export async function decideReport(actor: Actor, reportId: string, raw: unknown): Promise<void> {
  needPerm(actor.role, "moderate");
  const d = ReportDecision.parse(raw);
  const r = await db.marketplaceReport.findUnique({ where: { id: reportId.slice(0, 40) } });
  if (!r) throw new HttpError(404, "That report doesn't exist.", "NOT_FOUND");
  if (r.status !== "open") throw new HttpError(409, "That report was already decided.", "WRONG_STATE");
  if (d.status === "actioned" && d.apply) {
    const l = await db.marketplaceListing.findUnique({ where: { productId: r.productId } });
    if (r.kind === "appeal") {
      if (l?.moderation === "taken_down") await decideListing(actor, r.productId, { decision: "restore", note: d.note || "Appeal accepted." });
      else if (l?.moderation === "rejected") await db.marketplaceListing.update({ where: { productId: r.productId }, data: { moderation: "draft", moderationNote: d.note || "Appeal accepted: fix and send it again." } });
    } else if (l && l.moderation !== "taken_down") {
      await decideListing(actor, r.productId, { decision: "takedown", note: d.note || `Reported (${r.kind}).` });
    }
  }
  await db.marketplaceReport.update({ where: { id: r.id }, data: { status: d.status, decidedBy: actor.login, decidedAt: new Date() } });
  await mpAudit(actor, `marketplace.report.${d.status}`, "marketplace_report", r.id, { status: d.status, apply: d.apply, kind: r.kind, productId: r.productId, note: d.note }, { status: r.status });
}

/** Actioned copyright reports per seller: the repeat-infringer signal on the sellers page. */
export async function strikesBySeller(sellerIds: string[]): Promise<Map<string, number>> {
  if (!sellerIds.length) return new Map();
  const rows = await db.marketplaceReport.groupBy({ by: ["sellerId"], where: { sellerId: { in: sellerIds }, kind: "copyright", status: "actioned" }, _count: { _all: true } });
  return new Map(rows.map((r) => [r.sellerId, r._count._all]));
}
