import "server-only";
import { readJson, writeJson } from "./snapshot";
import { fetchBlogReport, fetchReport, gscConfig, GscError, GSC_CACHE_MS, type GscBlogReport, type GscCache } from "./gsc";

const KEY = "seo:gsc";

/**
 * R1378: an expired report still answers at once when the caller allows it (`background`): Search Console is asked
 * behind the page (a dozen article inspections take up to 15 s, which used to be the whole wait for the tab) and the
 * next visit shows the new numbers. One refresh at a time per report; a failure is recorded as before.
 */
const refreshing = new Map<string, Promise<unknown>>();
function refreshLater(key: string, run: () => Promise<unknown>) {
  if (refreshing.has(key)) return;
  refreshing.set(
    key,
    run()
      .catch(() => {})
      .finally(() => refreshing.delete(key)),
  );
}

/** The cached answer when it is under six hours old (or `force`), otherwise one fresh call, cached either way. */
export async function gscReport(force = false, background = false): Promise<{ connected: false; missing: string[]; problem?: string } | ({ connected: true } & GscCache)> {
  const cfg = gscConfig();
  if (!cfg.ok) return { connected: false, missing: cfg.missing, problem: cfg.problem };
  const hit = await readJson<GscCache>(KEY);
  if (!force && hit?.report && !hit.error && Date.now() - Date.parse(hit.fetchedAt) < GSC_CACHE_MS) return { connected: true, ...hit };
  // A failed call is not repeated on every page load; the Refresh button forces one.
  if (!force && hit?.error && hit.errorAt && Date.now() - Date.parse(hit.errorAt) < 15 * 60_000) return { connected: true, ...hit };
  if (!force && background && hit?.report) {
    refreshLater(KEY, () => gscReport(true));
    return { connected: true, ...hit };
  }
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

export async function gscBlogReport(urls: string[], opts: { force?: boolean; fetcher?: typeof fetch; now?: Date; background?: boolean } = {}): Promise<GscBlogView> {
  const cfg = gscConfig();
  if (!cfg.ok) return { connected: false, missing: cfg.missing, problem: cfg.problem };
  const now = opts.now ?? new Date();
  const hit = await readJson<GscBlogCache>(BLOG_KEY);
  const same = !!hit && hit.urls?.join("\n") === urls.join("\n");
  if (!opts.force && same && hit!.report && !hit!.error && now.getTime() - Date.parse(hit!.fetchedAt) < GSC_CACHE_MS) return { connected: true, ...hit! };
  if (!opts.force && same && hit!.error && hit!.errorAt && now.getTime() - Date.parse(hit!.errorAt) < 15 * 60_000) return { connected: true, ...hit! };
  // Also when the list of articles changed: the kept numbers show now, the new article joins on the next visit.
  if (!opts.force && opts.background && hit?.report) {
    refreshLater(BLOG_KEY, () => gscBlogReport(urls, { force: true, fetcher: opts.fetcher }));
    return { connected: true, ...hit };
  }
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
