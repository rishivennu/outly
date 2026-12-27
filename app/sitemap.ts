import type { MetadataRoute } from "next";
import { db } from "@/lib/db";
import { categorySlug } from "@/lib/blog/public";
import { pageOn } from "@/lib/landing";
import { getConfig } from "@/lib/settings";
import { livePages } from "@/lib/marketing/public-pages";
import { siteUrl } from "@/lib/site-url";
import { sitemapListings } from "@/lib/marketplace/views";

// R1355: siteUrl(), so a build without APP_URL still writes https://www.outlly.com, never localhost.
const BASE = siteUrl();

export const revalidate = 300;

/** Published articles only; a DB hiccup still leaves the static pages in the sitemap. */
async function blogEntries(): Promise<MetadataRoute.Sitemap> {
  try {
    const posts = await db.blogPost.findMany({ where: { status: "published" }, orderBy: { publishedAt: "desc" }, select: { slug: true, category: true, updatedAt: true } });
    const latest = posts.reduce<Date | undefined>((m, p) => (!m || p.updatedAt > m ? p.updatedAt : m), undefined);
    const cats = new Map<string, Date>();
    for (const p of posts) {
      const slug = categorySlug(p.category);
      if (!slug) continue;
      const cur = cats.get(slug);
      if (!cur || p.updatedAt > cur) cats.set(slug, p.updatedAt);
    }
    return [
      { url: `${BASE}/blog`, lastModified: latest ?? new Date(), changeFrequency: "weekly", priority: 0.7 },
      ...[...cats].map(([slug, at]) => ({ url: `${BASE}/blog/category/${slug}`, lastModified: at, changeFrequency: "weekly" as const, priority: 0.5 })),
      ...posts.map((p) => ({ url: `${BASE}/blog/${p.slug}`, lastModified: p.updatedAt, changeFrequency: "monthly" as const, priority: 0.6 })),
    ];
  } catch (e) {
    console.warn("[sitemap] blog entries skipped:", e instanceof Error ? e.message : e);
    return [{ url: `${BASE}/blog`, lastModified: new Date(), changeFrequency: "weekly", priority: 0.7 }];
  }
}

/** Published and completed workshops (completed ones keep their replay page). */
async function workshopEntries(now: Date): Promise<MetadataRoute.Sitemap> {
  try {
    if (!pageOn(await getConfig("landing"), "workshops")) return []; // R1310: page switched off in the admin, nothing to index
    const rows = await db.workshop.findMany({ where: { status: { in: ["published", "completed"] } }, select: { slug: true, updatedAt: true } });
    return [
      { url: `${BASE}/workshops`, lastModified: now, changeFrequency: "weekly", priority: 0.7 },
      ...rows.map((w) => ({ url: `${BASE}/workshops/${w.slug}`, lastModified: w.updatedAt, changeFrequency: "weekly" as const, priority: 0.6 })),
    ];
  } catch (e) {
    console.warn("[sitemap] workshop entries skipped:", e instanceof Error ? e.message : e);
    return [];
  }
}

/**
 * R1367: the static pages come from the one page list (lib/marketing/page-registry.ts), after the admin's page
 * switches, so the sitemap, /llms.txt and the admin's page check can never name different pages. lastModified is
 * the day the page's own text changed; a page with no such date carries none, because stamping every page with
 * "now" (as this file did) tells a crawler nothing and teaches it to ignore the field.
 * /blog is listed by blogEntries() with the newest article's date.
 */
async function staticEntries(): Promise<MetadataRoute.Sitemap> {
  return (await livePages())
    .filter((p) => p.path !== "/blog")
    .map((p) => ({
      url: `${BASE}${p.path}`,
      ...(p.updated ? { lastModified: new Date(p.updated) } : {}),
      changeFrequency: p.changefreq,
      priority: p.priority,
    }));
}

/** R1594 the store and its products on sale, only while the store is on in live mode (a test store stays unlisted). */
async function storeEntries(): Promise<MetadataRoute.Sitemap> {
  try {
    const cfg = await getConfig("store");
    if (!cfg.enabled || cfg.mode !== "live") return [];
    const rows = await db.digitalProduct.findMany({ where: { status: "published", currentVersionId: { not: null }, sellerId: null }, select: { slug: true, updatedAt: true } }); // R1597: Outlly products only
    if (!rows.length) return [];
    const latest = rows.reduce((m, r) => (r.updatedAt > m ? r.updatedAt : m), rows[0].updatedAt);
    return [
      { url: `${BASE}/store`, lastModified: latest, changeFrequency: "weekly", priority: 0.6 },
      ...rows.map((r) => ({ url: `${BASE}/store/${r.slug}`, lastModified: r.updatedAt, changeFrequency: "weekly" as const, priority: 0.6 })),
    ];
  } catch (e) {
    console.warn("[sitemap] store entries skipped:", e instanceof Error ? e.message : e);
    return [];
  }
}

/** R1597 sellers' approved listings, only while marketplace storefronts are on (sitemapListings checks the flags). */
async function listingEntries(): Promise<MetadataRoute.Sitemap> {
  try {
    return (await sitemapListings()).map((l) => ({ url: l.url, lastModified: l.updatedAt, changeFrequency: "weekly" as const, priority: 0.5 }));
  } catch (e) {
    console.warn("[sitemap] listing entries skipped:", e instanceof Error ? e.message : e);
    return [];
  }
}

/** Public pages only. Everything behind the login is noindex by virtue of the redirect. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return [...(await staticEntries()), ...(await blogEntries()), ...(await workshopEntries(new Date())), ...(await storeEntries()), ...(await listingEntries())];
}
