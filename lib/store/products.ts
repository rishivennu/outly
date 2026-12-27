import "server-only";
import { randomBytes } from "node:crypto";
import { db } from "../db";
import { env } from "../env";
import { HttpError } from "../http";
import { getConfig } from "../settings";
import {
  SOLD,
  chargeMinor,
  onPromo,
  parseFaqs,
  parseList,
  parsePages,
  parseToc,
  publishProblems,
  slugify,
  standardFaqs,
  type AdminProductView,
  type FileView,
  type PreviewView,
  type ProductInputT,
  type ProductStatus,
  type PublicProductView,
  type StoreCurrency,
} from "./core";
import { buildPreview, cleanImage, inspectPdf } from "./pdf";
import { PRIVATE_BUCKET, PUBLIC_BUCKET, StorageDown, storeFiles } from "./storage";
import { StoreDodoError, ensureDodoProduct, storeDodo } from "./dodo";
import { previewOk } from "./rules";
import { SUPPORT_EMAIL } from "../support";

/**
 * R1594 Digital Products Store: products, their files and their public samples. Admin-only writes (the API routes
 * check the role); public reads only ever return published products, or a draft behind a signed preview link.
 */
export const appBase = () => env.APP_URL.replace(/\/+$/, "");
export const productUrl = (slug: string) => `${appBase()}/store/${slug}`;
const rnd = () => randomBytes(12).toString("hex");
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

type Row = NonNullable<Awaited<ReturnType<typeof loadRow>>>;
const loadRow = (id: string) =>
  db.digitalProduct.findUnique({ where: { id }, include: { versions: { orderBy: { version: "desc" } }, previews: { orderBy: { sort: "asc" } } } });

function fileView(v: Row["versions"][number], current: string | null): FileView {
  return { id: v.id, version: v.version, fileName: v.fileName, sizeBytes: v.sizeBytes, pageCount: v.pageCount, createdAt: v.createdAt.toISOString(), current: v.id === current };
}
const previewView = (p: Row["previews"][number]): PreviewView => ({ id: p.id, kind: p.kind === "image" ? "image" : "pdf", url: p.url, label: p.label, pages: parsePages(p.pages) });

function adminView(r: Row, sales = { count: 0, revenueMinor: 0 }): AdminProductView {
  const versions = r.versions.map((v) => fileView(v, r.currentVersionId));
  return {
    id: r.id,
    slug: r.slug,
    status: r.status as ProductStatus,
    title: r.title,
    subtitle: r.subtitle,
    summary: r.summary,
    description: r.description,
    headline: r.headline,
    currency: r.currency as StoreCurrency,
    priceMinor: r.priceMinor,
    promoPriceMinor: r.promoPriceMinor,
    benefits: parseList(r.benefits),
    outcomes: parseList(r.outcomes),
    audience: parseList(r.audience),
    problems: parseList(r.problems),
    toc: parseToc(r.toc),
    faqs: parseFaqs(r.faqs),
    terms: r.terms,
    seoTitle: r.seoTitle,
    seoDescription: r.seoDescription,
    coverUrl: r.coverUrl,
    previewPages: parsePages(r.previewPages),
    file: versions.find((v) => v.current) ?? null,
    versions,
    previews: r.previews.map(previewView),
    dodoError: r.dodoError,
    dodoSyncedAt: iso(r.dodoSyncedAt),
    url: productUrl(r.slug),
    publishedAt: iso(r.publishedAt),
    updatedAt: r.updatedAt.toISOString(),
    notReady: publishProblems(r),
    sales: sales.count,
    revenueMinor: sales.revenueMinor,
  };
}

async function salesByProduct(ids?: string[]) {
  const rows = await db.digitalProductOrder.groupBy({
    by: ["productId"],
    where: { status: { in: [...SOLD] }, provider: "dodo", mode: (await getConfig("store")).mode, ...(ids ? { productId: { in: ids } } : {}) },
    _count: { _all: true },
    _sum: { amountMinor: true },
  });
  return new Map(rows.map((r) => [r.productId, { count: r._count._all, revenueMinor: r._sum.amountMinor ?? 0 }]));
}

export async function listAdminProducts(): Promise<AdminProductView[]> {
  const rows = await db.digitalProduct.findMany({ where: { sellerId: null }, orderBy: [{ updatedAt: "desc" }], include: { versions: { orderBy: { version: "desc" } }, previews: { orderBy: { sort: "asc" } } }, take: 200 });
  const sales = await salesByProduct();
  return rows.map((r) => adminView(r, sales.get(r.id)));
}

export async function getAdminProduct(id: string): Promise<AdminProductView> {
  const r = await loadRow(id);
  if (!r) throw new HttpError(404, "That product doesn't exist any more.", "NOT_FOUND");
  return adminView(r, (await salesByProduct([id])).get(id));
}

/** The slug itself when free, else slug-2, slug-3... A taken slug is never reused for another product. */
async function freeSlug(base: string, exceptId?: string): Promise<string> {
  const root = slugify(base).slice(0, 54);
  for (let i = 1; i <= 50; i++) {
    const s = i === 1 ? root : `${root}-${i}`;
    const hit = await db.digitalProduct.findUnique({ where: { slug: s }, select: { id: true } });
    // R1597: a seller handle owns /store/<handle>, so a product slug never takes it
    if ((!hit || hit.id === exceptId) && !(await db.sellerProfile.findUnique({ where: { handle: s }, select: { id: true } }))) return s;
  }
  return `${root}-${rnd().slice(0, 6)}`;
}

const dataOf = (p: ProductInputT) => ({
  title: p.title,
  subtitle: p.subtitle,
  summary: p.summary,
  description: p.description,
  headline: p.headline,
  currency: p.currency,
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

/** The admin who acted (lib/admin/auth AdminSession), as the audit log records them. */
export type Actor = { id: string; login: string; role: string };

export async function audit(actor: Actor, action: string, targetType: "digital_product" | "digital_order" | "store_settings", targetId: string | null, after?: unknown, before?: unknown, email?: string | null) {
  await db.auditLog
    .create({
      data: {
        actor: actor.login,
        actorRole: actor.role,
        action,
        targetType,
        targetId,
        email: email ?? null,
        before: before === undefined ? null : JSON.stringify(before).slice(0, 8000),
        after: after === undefined ? null : JSON.stringify(after).slice(0, 8000),
      },
    })
    .catch((e) => console.warn("[store] audit", (e as Error).message));
}

export async function createProduct(p: ProductInputT, by: Actor): Promise<AdminProductView> {
  const slug = await freeSlug(p.slug || p.title);
  const r = await db.digitalProduct.create({ data: { ...dataOf(p), slug, status: "draft", createdBy: by.login } });
  await audit(by, "store.product.create", "digital_product", r.id, { slug, title: p.title });
  return getAdminProduct(r.id);
}

export async function updateProduct(id: string, p: ProductInputT, by: Actor): Promise<AdminProductView> {
  const before = await db.digitalProduct.findUnique({ where: { id } });
  if (!before) throw new HttpError(404, "That product doesn't exist any more.", "NOT_FOUND");
  if (before.status === "archived") throw new HttpError(409, "Archived products can't be edited. Duplicate it instead.", "ARCHIVED");
  let slug = before.slug;
  if (p.slug && p.slug !== before.slug) {
    // A sold product keeps its address: links in buyers' emails and social posts point at it.
    const sold = await db.digitalProductOrder.count({ where: { productId: id, status: { in: [...SOLD] } } });
    if (sold) throw new HttpError(409, "This product has sales, so its link can't change. Duplicate it for a new link.", "SLUG_LOCKED");
    slug = await freeSlug(p.slug, id);
  }
  const r = await db.digitalProduct.update({ where: { id }, data: { ...dataOf(p), slug } });
  await audit(by, "store.product.update", "digital_product", id, { slug, priceMinor: p.priceMinor, promoPriceMinor: p.promoPriceMinor, currency: p.currency }, { slug: before.slug, priceMinor: before.priceMinor, promoPriceMinor: before.promoPriceMinor, currency: before.currency });
  // On sale and the price changed: get the Dodo product for the new price now, so the next buyer isn't kept waiting.
  if (r.status === "published" && (chargeMinor(r) !== chargeMinor(before) || r.currency !== before.currency)) await syncDodo(id).catch(() => {});
  if (r.status === "published" && JSON.stringify(parsePages(r.previewPages)) !== JSON.stringify(parsePages(before.previewPages))) await rebuildPreviewPdf(id).catch(() => {});
  return getAdminProduct(id);
}

// ------------------------------------------------------------------ files

/** One PDF check at a time per server: a parsed book can take a lot of memory on the small instance. */
let pdfLock: Promise<unknown> = Promise.resolve();
export function oneAtATime<T>(job: () => Promise<T>): Promise<T> {
  const run = pdfLock.then(job, job);
  pdfLock = run.catch(() => {});
  return run;
}

export async function uploadFile(id: string, bytes: Uint8Array, fileName: string, by: Actor): Promise<AdminProductView> {
  const p = await db.digitalProduct.findUnique({ where: { id }, select: { id: true, status: true, previewPages: true } });
  if (!p) throw new HttpError(404, "That product doesn't exist any more.", "NOT_FOUND");
  if (p.status === "archived") throw new HttpError(409, "Archived products can't take a new file.", "ARCHIVED");
  const check = await oneAtATime(() => inspectPdf(bytes));
  if (!check.ok) throw new HttpError(400, check.reason, "BAD_FILE");
  const files = storeFiles();
  if (!files.configured()) throw new HttpError(503, "File storage isn't configured (SUPABASE_URL and SUPABASE_SECRET_KEY).", "NO_STORAGE");
  await files.ensureBuckets();
  const key = `p/${id}/${rnd()}.pdf`;
  await files.put(PRIVATE_BUCKET, key, bytes, "application/pdf");
  const name = (fileName || "product.pdf").replace(/[^\w .()-]+/g, "").replace(/\s+/g, " ").trim().slice(0, 100) || "product.pdf";
  const v = await db.$transaction(async (tx) => {
    const last = await tx.digitalProductVersion.findFirst({ where: { productId: id }, orderBy: { version: "desc" }, select: { version: true } });
    const row = await tx.digitalProductVersion.create({
      data: { productId: id, version: (last?.version ?? 0) + 1, fileKey: key, fileName: name.toLowerCase().endsWith(".pdf") ? name : `${name}.pdf`, sizeBytes: check.sizeBytes, sha256: check.sha256, pageCount: check.pageCount, checks: JSON.stringify({ ok: true, pages: check.pageCount, title: check.title, activeContent: [] }), uploadedBy: by.login },
    });
    await tx.digitalProduct.update({ where: { id }, data: { currentVersionId: row.id } });
    return row;
  });
  await audit(by, "store.product.file", "digital_product", id, { version: v.version, sizeBytes: v.sizeBytes, pageCount: v.pageCount, sha256: v.sha256 });
  // Earlier buyers keep the version they paid for; the public sample follows the new file.
  if (parsePages(p.previewPages).length) await rebuildPreviewPdf(id).catch((e) => console.warn("[store] preview rebuild", (e as Error).message));
  return getAdminProduct(id);
}

/** The bytes of a version, from the private bucket. */
export async function versionBytes(versionId: string): Promise<Uint8Array> {
  const v = await db.digitalProductVersion.findUnique({ where: { id: versionId } });
  if (!v) throw new HttpError(404, "That file version is gone.", "NOT_FOUND");
  const bytes = await storeFiles().get(PRIVATE_BUCKET, v.fileKey);
  if (!bytes) throw new HttpError(404, "The stored PDF is missing. Upload the file again.", "FILE_MISSING");
  return bytes;
}

export async function uploadCover(id: string, bytes: Uint8Array, type: string, by: Actor): Promise<AdminProductView> {
  const p = await db.digitalProduct.findUnique({ where: { id }, select: { coverKey: true } });
  if (!p) throw new HttpError(404, "That product doesn't exist any more.", "NOT_FOUND");
  const img = await cleanImage(bytes, type, "cover");
  if (!img.ok) throw new HttpError(400, img.reason, "BAD_IMAGE");
  const files = storeFiles();
  await files.ensureBuckets();
  const key = `c/${id}/${rnd()}.webp`;
  await files.put(PUBLIC_BUCKET, key, img.bytes, img.contentType);
  await db.digitalProduct.update({ where: { id }, data: { coverKey: key, coverUrl: files.publicUrl(PUBLIC_BUCKET, key) } });
  if (p.coverKey) {
    // A duplicated product may share the old cover: only drop it when nothing else points at it.
    const shared = await db.digitalProduct.count({ where: { coverKey: p.coverKey } });
    if (!shared) await files.remove(PUBLIC_BUCKET, [p.coverKey]).catch(() => {});
  }
  await audit(by, "store.product.cover", "digital_product", id);
  return getAdminProduct(id);
}

/** The public sample PDF from the chosen pages of the current file. Rebuilt whenever the file or the pages change. */
export async function rebuildPreviewPdf(id: string): Promise<void> {
  const p = await db.digitalProduct.findUnique({ where: { id }, include: { previews: { where: { kind: "pdf" } } } });
  if (!p?.currentVersionId) throw new HttpError(400, "Upload the PDF first.", "NO_FILE");
  const pages = parsePages(p.previewPages);
  const files = storeFiles();
  const old = p.previews.map((x) => x.key);
  if (!pages.length) {
    await db.digitalProductPreview.deleteMany({ where: { productId: id, kind: "pdf" } });
    if (old.length) await files.remove(PUBLIC_BUCKET, old).catch(() => {});
    return;
  }
  const paid = await versionBytes(p.currentVersionId);
  const out = await oneAtATime(() => buildPreview(paid, pages, { title: p.title, url: productUrl(p.slug).replace(/^https?:\/\//, "") }));
  await files.ensureBuckets();
  const key = `pv/${id}/${rnd()}.pdf`;
  await files.put(PUBLIC_BUCKET, key, out.bytes, "application/pdf");
  await db.$transaction([
    db.digitalProductPreview.deleteMany({ where: { productId: id, kind: "pdf" } }),
    db.digitalProductPreview.create({ data: { productId: id, kind: "pdf", url: files.publicUrl(PUBLIC_BUCKET, key), key, label: `Free sample (${out.pages.length} ${out.pages.length === 1 ? "page" : "pages"})`, pages: JSON.stringify(out.pages), sort: 0 } }),
  ]);
  if (old.length) await files.remove(PUBLIC_BUCKET, old).catch(() => {});
}

export async function addPreviewImage(id: string, bytes: Uint8Array, type: string, label: string, by: Actor): Promise<AdminProductView> {
  const count = await db.digitalProductPreview.count({ where: { productId: id, kind: "image" } });
  if (count >= 8) throw new HttpError(400, "Up to 8 sample pictures. Remove one first.", "TOO_MANY");
  const img = await cleanImage(bytes, type, "preview");
  if (!img.ok) throw new HttpError(400, img.reason, "BAD_IMAGE");
  const files = storeFiles();
  await files.ensureBuckets();
  const key = `pv/${id}/${rnd()}.webp`;
  await files.put(PUBLIC_BUCKET, key, img.bytes, img.contentType);
  await db.digitalProductPreview.create({ data: { productId: id, kind: "image", url: files.publicUrl(PUBLIC_BUCKET, key), key, label: label.trim().slice(0, 80), sort: count + 1 } });
  await audit(by, "store.product.preview_image", "digital_product", id);
  return getAdminProduct(id);
}

export async function removePreview(id: string, previewId: string, by: Actor): Promise<AdminProductView> {
  const pv = await db.digitalProductPreview.findFirst({ where: { id: previewId, productId: id } });
  if (pv) {
    await db.digitalProductPreview.delete({ where: { id: pv.id } });
    if (pv.kind === "pdf") await db.digitalProduct.update({ where: { id }, data: { previewPages: "[]" } });
    await storeFiles().remove(PUBLIC_BUCKET, [pv.key]).catch(() => {});
    await audit(by, "store.product.preview_remove", "digital_product", id);
  }
  return getAdminProduct(id);
}

// ------------------------------------------------------------------ lifecycle

/** Creates or finds the Dodo one-time product for the current price in the current store mode, and remembers it. */
export async function syncDodo(id: string): Promise<{ dodoProductId: string; mode: string }> {
  const p = await db.digitalProduct.findUnique({ where: { id } });
  if (!p) throw new HttpError(404, "That product doesn't exist any more.", "NOT_FOUND");
  const c = await storeDodo();
  if (!c.apiKey) throw new HttpError(400, c.mode === "live" ? "Live mode needs the live Dodo API key (Admin > Payments)." : "Add the Dodo test API key in Store settings first.", "NO_DODO");
  try {
    const r = await ensureDodoProduct(c, p, p.currency, chargeMinor(p));
    await db.digitalProduct.update({ where: { id }, data: { dodoProducts: JSON.stringify(r.map), dodoSyncedAt: new Date(), dodoError: "" } });
    return { dodoProductId: r.productId, mode: c.mode };
  } catch (e) {
    const msg = e instanceof StoreDodoError ? e.message : "Dodo Payments could not be reached.";
    await db.digitalProduct.update({ where: { id }, data: { dodoError: msg.slice(0, 300) } }).catch(() => {});
    throw new HttpError(502, `Dodo Payments: ${msg}`, "DODO");
  }
}

export async function setStatus(id: string, to: "published" | "unpublished" | "archived", by: Actor): Promise<AdminProductView> {
  const p = await db.digitalProduct.findUnique({ where: { id } });
  if (!p) throw new HttpError(404, "That product doesn't exist any more.", "NOT_FOUND");
  if (p.sellerId) throw new HttpError(409, "Seller products go on sale through marketplace moderation.", "SELLER_PRODUCT"); // R1597
  if (p.status === "archived" && to !== "archived") throw new HttpError(409, "Archived products stay archived. Duplicate it to sell it again.", "ARCHIVED");
  if (to === "published") {
    const problems = publishProblems(p);
    if (problems.length) throw new HttpError(400, `Before publishing: ${problems.join(" ")}`, "NOT_READY");
    await syncDodo(id);
    if (parsePages(p.previewPages).length) await rebuildPreviewPdf(id).catch(() => {});
  }
  await db.digitalProduct.update({ where: { id }, data: { status: to, ...(to === "published" && !p.publishedAt ? { publishedAt: new Date() } : {}), ...(to === "archived" ? { archivedAt: new Date() } : {}) } });
  await audit(by, `store.product.${to}`, "digital_product", id, { status: to }, { status: p.status });
  return getAdminProduct(id);
}

/** A draft copy: same words, price, cover and file (as its own version 1), a new link. */
export async function duplicateProduct(id: string, by: Actor): Promise<AdminProductView> {
  const p = await db.digitalProduct.findUnique({ where: { id }, include: { versions: true } });
  if (!p) throw new HttpError(404, "That product doesn't exist any more.", "NOT_FOUND");
  const slug = await freeSlug(`${p.slug}-copy`);
  const cur = p.versions.find((v) => v.id === p.currentVersionId);
  const copy = await db.$transaction(async (tx) => {
    const row = await tx.digitalProduct.create({
      data: {
        slug, status: "draft", title: `${p.title} (copy)`.slice(0, 120), subtitle: p.subtitle, summary: p.summary, description: p.description, headline: p.headline, currency: p.currency,
        priceMinor: p.priceMinor, promoPriceMinor: p.promoPriceMinor, benefits: p.benefits, outcomes: p.outcomes, audience: p.audience, problems: p.problems, toc: p.toc, faqs: p.faqs, terms: p.terms,
        seoTitle: p.seoTitle, seoDescription: p.seoDescription, coverUrl: p.coverUrl, coverKey: p.coverKey, previewPages: "[]", createdBy: by.login,
      },
    });
    if (cur) {
      const v = await tx.digitalProductVersion.create({ data: { productId: row.id, version: 1, fileKey: cur.fileKey, fileName: cur.fileName, sizeBytes: cur.sizeBytes, sha256: cur.sha256, pageCount: cur.pageCount, checks: cur.checks, uploadedBy: by.login } });
      await tx.digitalProduct.update({ where: { id: row.id }, data: { currentVersionId: v.id } });
    }
    return row;
  });
  await audit(by, "store.product.duplicate", "digital_product", copy.id, { from: id });
  return getAdminProduct(copy.id);
}

// ------------------------------------------------------------------ public reads

function publicView(r: Row, supportEmail: string): PublicProductView {
  const v = r.versions.find((x) => x.id === r.currentVersionId);
  const own = parseFaqs(r.faqs);
  const std = standardFaqs({ supportEmail, pageCount: v?.pageCount ?? null });
  const asked = new Set(own.map((f) => f.q.toLowerCase()));
  return {
    id: r.id,
    slug: r.slug,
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
    url: productUrl(r.slug),
  };
}

export const supportEmailOf = (cfg: { supportEmail?: string } | null | undefined) => (cfg?.supportEmail || "").trim() || SUPPORT_EMAIL;

/**
 * A product page: published products while the store is on. A draft, a hidden product or the whole store while it
 * is off open only with a signed admin preview link (`preview` is true then, and buying works in test mode only).
 */
export async function publicProduct(slug: string, previewTok?: string | null): Promise<{ product: PublicProductView; preview: boolean; buyable: boolean; mode: "test" | "live" } | null> {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const cfg = await getConfig("store");
  const r = await db.digitalProduct.findUnique({ where: { slug }, include: { versions: true, previews: { orderBy: { sort: "asc" } } } });
  if (!r || r.status === "archived" || r.sellerId) return null; // R1597: seller products live at /store/<handle>/<slug>
  const preview = !!previewTok && previewOk(env.AUTH_SECRET, r.id, previewTok);
  const open = cfg.enabled && r.status === "published";
  if (!open && !preview) return null;
  const buyable = !!r.currentVersionId && (open || (preview && cfg.mode === "test"));
  return { product: publicView(r as Row, supportEmailOf(cfg)), preview: preview && !open, buyable, mode: cfg.mode };
}

export async function listPublicProducts(): Promise<PublicProductView[]> {
  const cfg = await getConfig("store");
  if (!cfg.enabled) return [];
  const rows = await db.digitalProduct.findMany({ where: { status: "published", currentVersionId: { not: null }, sellerId: null }, orderBy: { publishedAt: "desc" }, include: { versions: true, previews: { orderBy: { sort: "asc" } } }, take: 100 });
  return rows.map((r) => publicView(r as Row, supportEmailOf(cfg)));
}

/** Page views and checkouts per product per IST day, for the conversion rate. */
export async function bumpStat(productId: string, field: "views" | "checkouts", day: string) {
  await db.digitalProductStat
    .upsert({ where: { productId_day: { productId, day } }, create: { productId, day, [field]: 1 }, update: { [field]: { increment: 1 } } })
    .catch(() => {});
}

export { StorageDown };
