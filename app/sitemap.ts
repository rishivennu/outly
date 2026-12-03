import type { MetadataRoute } from "next";
import { db } from "@/lib/db";
import { categorySlug } from "@/lib/blog/public";
import { pageOn } from "@/lib/landing";
import { getConfig } from "@/lib/settings";
import { GUIDES } from "@/lib/marketing/guides";
import { COMPARE_PAGES, compareUpdated } from "@/lib/marketing/compare";
import { siteUrl } from "@/lib/site-url";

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

/** R1358: the /compare pages, unless the admin switched them off (they 404 then). Static text, so a database hiccup still lists them. */
async function compareEntries(): Promise<MetadataRoute.Sitemap> {
  const on = await getConfig("landing").then((cfg) => pageOn(cfg, "versus")).catch(() => true);
  if (!on) return [];
  const at = new Date(compareUpdated());
  return [
    { url: `${BASE}/compare`, lastModified: at, changeFrequency: "monthly", priority: 0.7 },
    ...COMPARE_PAGES.map((p) => ({ url: `${BASE}/compare/${p.slug}`, lastModified: at, changeFrequency: "monthly" as const, priority: 0.6 })),
  ];
}

/** Public pages only. Everything behind the login is noindex by virtue of the redirect. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();
  return [
    { url: `${BASE}/`, lastModified: now, changeFrequency: "weekly", priority: 1 },
    { url: `${BASE}/privacy`, lastModified: now, changeFrequency: "yearly", priority: 0.3 },
    { url: `${BASE}/terms`, lastModified: now, changeFrequency: "yearly", priority: 0.3 },
    { url: `${BASE}/help`, lastModified: now, changeFrequency: "weekly", priority: 0.6 },
    { url: `${BASE}/contact`, lastModified: now, changeFrequency: "monthly", priority: 0.5 },
    { url: `${BASE}/partners`, lastModified: now, changeFrequency: "monthly", priority: 0.7 },
    { url: `${BASE}/security`, lastModified: now, changeFrequency: "monthly", priority: 0.4 },
    { url: `${BASE}/delete-account`, lastModified: now, changeFrequency: "yearly", priority: 0.3 },
    { url: `${BASE}/status`, lastModified: now, changeFrequency: "daily", priority: 0.3 },
    { url: `${BASE}/changelog`, lastModified: now, changeFrequency: "weekly", priority: 0.4 },
    // R1355: the how-to guides are static text, so they are always listed; the guide's own "updated" date is its lastModified.
    { url: `${BASE}/guides`, lastModified: now, changeFrequency: "weekly", priority: 0.7 },
    ...GUIDES.map((g) => ({ url: `${BASE}/guides/${g.slug}`, lastModified: new Date(g.updated), changeFrequency: "monthly" as const, priority: 0.6 })),
    ...(await compareEntries()),
    ...(await blogEntries()),
    ...(await workshopEntries(now)),
  ];
}
