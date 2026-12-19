import "server-only";
import { db } from "@/lib/db";
import { siteUrl } from "@/lib/site-url";
import { gscBlogReport, type GscBlogView } from "./gsc-cache";
import { gscConfig } from "./gsc";
import { blogTable, mainSitemap, type BlogPostRef, type BlogTable } from "./blog-table";
import { lastSitemapSubmit, type SubmitState } from "./sitemap-submit";
import { canSubmitSitemap, type SitemapInfo } from "./gsc";

/**
 * R1375: what Content Studio > SEO performance shows. Published articles from the DB, numbers from Search Console.
 * R1535: plus the property (for the Search Console links), the sitemap's last read and the last automatic submit.
 */
export type BlogSeoView = { gsc: GscBlogView; table: BlogTable | null; site: string | null; account: string | null; sitemap: SitemapInfo | null; submit: SubmitState | null; drafts: number; restricted: boolean };

/** R1535: the account cannot submit the sitemap. The property's permission (fresh on Refresh) wins over the last submit's answer. */
export const submitRestricted = (permission: string | undefined, submit: SubmitState | null) => (permission ? !canSubmitSitemap(permission) : !!submit?.restricted);

export async function loadBlogSeo(force = false): Promise<BlogSeoView> {
  const [posts, drafts]: [BlogPostRef[], number] = await Promise.all([
    db.blogPost.findMany({ where: { status: "published" }, orderBy: { publishedAt: "desc" }, take: 300, select: { id: true, slug: true, title: true, publishedAt: true } }),
    db.blogPost.count({ where: { status: { in: ["pending", "approved"] } } }),
  ]);
  const base = siteUrl();
  const cfg = gscConfig();
  const [gsc, submit] = await Promise.all([gscBlogReport(posts.map((p) => `${base}/blog/${p.slug}`), { force, background: !force }), lastSitemapSubmit().catch(() => null)]);
  const extra = { site: cfg.ok ? cfg.site : null, account: cfg.ok ? cfg.account.client_email : null, submit, drafts };
  if (!gsc.connected || !gsc.report) return { gsc, table: null, sitemap: null, restricted: !!submit?.restricted, ...extra };
  return { gsc, table: blogTable(gsc.report.rows, posts, gsc.report.inspected, base), sitemap: mainSitemap(gsc.report.sitemaps, base), restricted: submitRestricted(gsc.report.permission, submit), ...extra };
}
