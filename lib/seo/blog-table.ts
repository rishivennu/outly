import type { GscRow, Inspection, SitemapInfo } from "./gsc";

/*
 * R1375: turns Search Console's page rows into one row per published article. Google reports each address it
 * showed (www or not, a trailing slash, a ?query), so rows for the same article are added up; the position is
 * the impression-weighted average, the way Search Console averages it. Pure, so the admin page and the tests
 * share it.
 */

export type BlogPostRef = { id: string; slug: string; title: string; publishedAt: Date | string | null };
export type ArticleRow = BlogPostRef & { url: string; clicks: number; impressions: number; ctr: number; position: number | null; inspection?: Inspection };
export type OtherRow = { path: string; clicks: number; impressions: number; ctr: number; position: number | null };
export type BlogTable = { articles: ArticleRow[]; other: OtherRow[]; totals: { clicks: number; impressions: number; ctr: number; position: number | null; inSearch: number; published: number; indexed: number; inspected: number } };

/** "/blog/<slug>" for an article address, "/blog" or "/blog/category/<c>" for the list pages, null for anything else. */
export function blogPath(url: string): string | null {
  let path: string;
  try {
    path = new URL(url, "https://www.outlly.com").pathname;
  } catch {
    return null;
  }
  path = path.replace(/\/+$/, "") || "/";
  return path === "/blog" || path.startsWith("/blog/") ? decodeURIComponent(path) : null;
}

type Sum = { clicks: number; impressions: number; posImp: number };
const add = (m: Map<string, Sum>, k: string, r: GscRow) => {
  const s = m.get(k) ?? { clicks: 0, impressions: 0, posImp: 0 };
  s.clicks += r.clicks;
  s.impressions += r.impressions;
  s.posImp += r.position * r.impressions;
  m.set(k, s);
};
const view = (s?: Sum) => ({
  clicks: s?.clicks ?? 0,
  impressions: s?.impressions ?? 0,
  ctr: s && s.impressions ? s.clicks / s.impressions : 0,
  position: s && s.impressions ? s.posImp / s.impressions : null,
});

/** `posts` are the published articles, newest first; `base` is the public origin the inspection used. */
export function blogTable(rows: GscRow[], posts: BlogPostRef[], inspected: Record<string, Inspection> = {}, base = "https://www.outlly.com"): BlogTable {
  const sums = new Map<string, Sum>();
  for (const r of rows) {
    const p = blogPath(r.key);
    if (p) add(sums, p, r);
  }
  const known = new Set(posts.map((p) => `/blog/${p.slug}`));
  const articles: ArticleRow[] = posts.map((p) => {
    const url = `${base}/blog/${p.slug}`;
    return { ...p, url, ...view(sums.get(`/blog/${p.slug}`)), inspection: inspected[url] };
  });
  // Most impressions first; articles Google has not shown keep their newest-first order after those.
  const order = new Map(posts.map((p, i) => [p.id, i]));
  articles.sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks || order.get(a.id)! - order.get(b.id)!);
  const other: OtherRow[] = [...sums]
    .filter(([p]) => !known.has(p))
    .map(([path, s]) => ({ path, ...view(s) }))
    .sort((a, b) => b.impressions - a.impressions || a.path.localeCompare(b.path));
  const all: Sum = { clicks: 0, impressions: 0, posImp: 0 };
  for (const a of articles) {
    const s = sums.get(`/blog/${a.slug}`);
    if (!s) continue;
    all.clicks += s.clicks;
    all.impressions += s.impressions;
    all.posImp += s.posImp;
  }
  // R1535: "in the index" and "shown in search" are different things; an indexed article can have no impressions yet.
  const answered = articles.filter((a) => a.inspection && !("error" in a.inspection));
  const indexed = answered.filter((a) => isIndexed(a.inspection)).length;
  return { articles, other, totals: { ...view(all.impressions || all.clicks ? all : undefined), inSearch: articles.filter((a) => a.impressions > 0).length, published: posts.length, indexed, inspected: answered.length } };
}

/** R1535: Google's PASS verdict, the only state that means the page can show in results. */
export const isIndexed = (i?: Inspection) => !!i && !("error" in i) && i.verdict === "PASS";

/**
 * R1535: Search Console's URL Inspection for one address, where "Request indexing" lives. Google offers no API for
 * that button outside job and livestream pages, so the admin presses it there.
 */
export const inspectLink = (site: string, url: string) => `https://search.google.com/search-console/inspect?resource_id=${encodeURIComponent(site)}&id=${encodeURIComponent(url)}`;

/** R1535: the site's main sitemap among the submitted ones (the root /sitemap.xml), else the most recently read. */
export function mainSitemap(list: SitemapInfo[] | undefined, base = "https://www.outlly.com"): SitemapInfo | null {
  if (!list?.length) return null;
  const root = list.find((s) => s.path.replace(/\/+$/, "") === `${base}/sitemap.xml`);
  return root ?? [...list].sort((a, b) => (b.lastDownloaded ?? "").localeCompare(a.lastDownloaded ?? ""))[0];
}

/** Pill tone for Google's verdict: indexed is good, a FAIL is bad, anything else (unknown, discovered) is waiting. */
export function inspectionTone(i?: Inspection): "ok" | "bad" | "warn" | "muted" {
  if (!i) return "muted";
  if ("error" in i) return "muted";
  return i.verdict === "PASS" ? "ok" : i.verdict === "FAIL" ? "bad" : "warn";
}
