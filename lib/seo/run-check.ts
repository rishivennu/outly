import "server-only";
import { db } from "../db";
import { siteUrl } from "../site-url";
import { PUBLIC_PAGES, publicPaths } from "../marketing/public-pages";
import { checkPage, finishRun, normPath, type PageResult } from "./page-check";
import { writeSnapshot, type FileStatus, type Snapshot } from "./snapshot";

export const MAX_PAGES = 80;
export const MAX_POSTS = 40;
const TIMEOUT_MS = 6_000;
// Cloudflare closes a proxied request after 100 s, so the run stops taking new pages well before that.
export const BUDGET_MS = 70_000;
export const AI_FILES = ["/robots.txt", "/sitemap.xml", "/llms.txt", "/llms-full.txt"] as const;
const UA = "OutllySeoCheck/1.0 (+admin page check)";

/** The site's own origin when the admin works on a local copy, otherwise the public site. */
export function checkBase(reqUrl: string | undefined): string {
  try {
    const u = new URL(reqUrl ?? "");
    // Never in production: there the Host header decides req.url, and the check must only ever load the public site.
    if (process.env.NODE_ENV !== "production" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname)) return u.origin;
  } catch {
    /* no request: the public site */
  }
  return siteUrl();
}

/** Static public pages first (after the admin's page switches), then the newest published articles, at most MAX_PAGES. */
export async function pagesToCheck(): Promise<{ paths: string[]; capped: boolean }> {
  const statics = await publicPaths();
  const posts = await db.blogPost
    .findMany({ where: { status: "published" }, orderBy: { publishedAt: "desc" }, select: { slug: true }, take: MAX_POSTS })
    .catch(() => [] as { slug: string }[]);
  const all = [...new Set([...statics, ...posts.map((p) => `/blog/${p.slug}`)].map(normPath))];
  return { paths: all.slice(0, MAX_PAGES), capped: all.length > MAX_PAGES };
}

/** Pages a site means to keep out of search. Everything the public list names should be indexed. */
const expectIndex = (path: string) => PUBLIC_PAGES.some((p) => normPath(p.path) === path) || path.startsWith("/blog/");

async function get(url: string, fetcher: typeof fetch) {
  return fetcher(url, { headers: { "user-agent": UA, accept: "text/html,*/*" }, redirect: "follow", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
}

/** One page at a time, never in parallel: the database pool behind the site is small. */
export async function runCheck(base: string, fetcher: typeof fetch = fetch): Promise<Snapshot> {
  const started = Date.now();
  const { paths, capped } = await pagesToCheck();
  const results: PageResult[] = [];
  let stopped = false;
  for (const path of paths) {
    if (Date.now() - started > BUDGET_MS) {
      stopped = true;
      break;
    }
    try {
      const res = await get(base + path, fetcher);
      const html = (res.headers.get("content-type") ?? "").includes("html") ? await res.text() : "";
      results.push(checkPage(html, { path, status: res.status, finalUrl: res.url || undefined, base, expectIndex: expectIndex(path) }));
    } catch (e) {
      const slow = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      results.push({ ...checkPage("", { path, status: 0, base }), error: slow ? `No answer in ${TIMEOUT_MS / 1000} s` : "Could not connect" });
    }
  }
  const files: FileStatus[] = [];
  for (const path of AI_FILES) {
    try {
      const res = await get(base + path, fetcher);
      const body = await res.text();
      files.push({ path, status: res.status, bytes: new TextEncoder().encode(body).length, ...(path === "/sitemap.xml" ? { urls: (body.match(/<loc>/g) ?? []).length } : {}) });
    } catch {
      files.push({ path, status: 0, bytes: 0, error: "No answer" });
    }
  }
  const snap: Snapshot = {
    ranAt: new Date().toISOString(),
    base,
    ms: Date.now() - started,
    // The link lists only feed the links-in count; the stored row keeps the counts.
    pages: finishRun(results).map((r) => ({ ...r, links: [] })),
    files,
    capped,
    stopped,
  };
  await writeSnapshot(snap);
  return snap;
}
