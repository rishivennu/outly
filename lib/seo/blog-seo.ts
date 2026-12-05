import "server-only";
import { db } from "@/lib/db";
import { siteUrl } from "@/lib/site-url";
import { gscBlogReport, type GscBlogView } from "./gsc-cache";
import { blogTable, type BlogPostRef, type BlogTable } from "./blog-table";

/** R1375: what Content Studio > SEO performance shows. Published articles from the DB, numbers from Search Console. */
export async function loadBlogSeo(force = false): Promise<{ gsc: GscBlogView; table: BlogTable | null }> {
  const posts: BlogPostRef[] = await db.blogPost.findMany({ where: { status: "published" }, orderBy: { publishedAt: "desc" }, take: 300, select: { id: true, slug: true, title: true, publishedAt: true } });
  const base = siteUrl();
  const gsc = await gscBlogReport(posts.map((p) => `${base}/blog/${p.slug}`), { force, background: !force });
  if (!gsc.connected || !gsc.report) return { gsc, table: null };
  return { gsc, table: blogTable(gsc.report.rows, posts, gsc.report.inspected, base) };
}
