import "server-only";
import { readJson, writeJson } from "./snapshot";
import { fetchBlogReport, fetchReport, gscConfig, GscError, GSC_CACHE_MS, type GscBlogReport, type GscCache } from "./gsc";

const KEY = "seo:gsc";

/** The cached answer when it is under six hours old (or `force`), otherwise one fresh call, cached either way. */
export async function gscReport(force = false): Promise<{ connected: false; missing: string[]; problem?: string } | ({ connected: true } & GscCache)> {
  const cfg = gscConfig();
  if (!cfg.ok) return { connected: false, missing: cfg.missing, problem: cfg.problem };
  const hit = await readJson<GscCache>(KEY);
  if (!force && hit?.report && !hit.error && Date.now() - Date.parse(hit.fetchedAt) < GSC_CACHE_MS) return { connected: true, ...hit };
  // A failed call is not repeated on every page load; the Refresh button forces one.
  if (!force && hit?.error && hit.errorAt && Date.now() - Date.parse(hit.errorAt) < 15 * 60_000) return { connected: true, ...hit };
  const fetchedAt = new Date().toISOString();
  try {
    const report = await fetchReport(cfg);
    await writeJson(KEY, { fetchedAt, report } satisfies GscCache);
    return { connected: true, fetchedAt, report };
  } catch (e) {
    const error = e instanceof GscError ? e.message : "Search Console could not be read.";
    // Keep the last good numbers next to the error, so a bad hour does not blank the tab.
    const out: GscCache = { fetchedAt: hit?.fetchedAt ?? fetchedAt, report: hit?.report, error, errorAt: fetchedAt };
    await writeJson(KEY, out).catch(() => {});
    return { connected: true, ...out };
  }
}

/*
 * R1375: the Content Studio article report, cached under its own key on the same six-hour rule. The cache also
 * remembers which articles it inspected, so publishing or unpublishing an article fetches again on the next visit.
 */
const BLOG_KEY = "seo:gsc:blog";
export type GscBlogCache = { fetchedAt: string; urls: string[]; report?: GscBlogReport; error?: string; errorAt?: string };
export type GscBlogView = { connected: false; missing: string[]; problem?: string } | ({ connected: true } & GscBlogCache);

export async function gscBlogReport(urls: string[], opts: { force?: boolean; fetcher?: typeof fetch; now?: Date } = {}): Promise<GscBlogView> {
  const cfg = gscConfig();
  if (!cfg.ok) return { connected: false, missing: cfg.missing, problem: cfg.problem };
  const now = opts.now ?? new Date();
  const hit = await readJson<GscBlogCache>(BLOG_KEY);
  const same = !!hit && hit.urls?.join("\n") === urls.join("\n");
  if (!opts.force && same && hit!.report && !hit!.error && now.getTime() - Date.parse(hit!.fetchedAt) < GSC_CACHE_MS) return { connected: true, ...hit! };
  if (!opts.force && same && hit!.error && hit!.errorAt && now.getTime() - Date.parse(hit!.errorAt) < 15 * 60_000) return { connected: true, ...hit! };
  const fetchedAt = now.toISOString();
  try {
    const report = await fetchBlogReport(cfg, urls, opts.fetcher ?? fetch, now);
    const out: GscBlogCache = { fetchedAt, urls, report };
    await writeJson(BLOG_KEY, out);
    return { connected: true, ...out };
  } catch (e) {
    const error = e instanceof GscError ? e.message : "Search Console could not be read.";
    const out: GscBlogCache = { fetchedAt: hit?.fetchedAt ?? fetchedAt, urls, report: hit?.report, error, errorAt: fetchedAt };
    await writeJson(BLOG_KEY, out).catch(() => {});
    return { connected: true, ...out };
  }
}
