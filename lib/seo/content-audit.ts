import { THIN_WORDS, type PageResult } from "./page-check";

/** R1370 Content tab: plain lists, each with the path and the reason. Pure. */
export type Finding = { path: string; reason: string };

export function contentFindings(o: {
  pages: PageResult[];
  posts: { slug: string; metaDescription: string }[];
  dated: { path: string; label: string; updated: string }[];
  oldest?: number;
}) {
  const ok = o.pages.filter((p) => p.status === 200);
  const byPath = new Map(ok.map((p) => [p.path, p]));
  const thin = ok.filter((p) => p.words < THIN_WORDS).map((p) => ({ path: p.path, reason: `${p.words} words (under ${THIN_WORDS})` }));
  const unlinked = ok
    .filter((p) => p.linksIn === 0 || p.linksOut === 0)
    .map((p) => ({ path: p.path, reason: p.linksIn === 0 && p.linksOut === 0 ? "No links in or out" : p.linksIn === 0 ? "No checked page links here" : "Links to no other page" }));
  const noFaq = ok.filter((p) => !p.hasFaq && p.path !== "/").map((p) => ({ path: p.path, reason: "No FAQ block and no question headings" }));
  const blog: Finding[] = [];
  for (const b of o.posts) {
    const path = `/blog/${b.slug}`;
    const page = byPath.get(path);
    const why = [!b.metaDescription.trim() && "no meta description", page ? !page.ogImage && "no cover image (og:image)" : "cover image not checked yet (not in the last run)"].filter(Boolean);
    if (why.length) blog.push({ path, reason: why.join(", ") });
  }
  const stale = [...o.dated].sort((a, b) => a.updated.localeCompare(b.updated)).slice(0, o.oldest ?? 10).map((d) => ({ path: d.path, reason: `${d.label}, last updated ${d.updated}` }));
  return { thin, unlinked, noFaq, blog, stale };
}
