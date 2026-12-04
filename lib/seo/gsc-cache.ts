import "server-only";
import { readJson, writeJson } from "./snapshot";
import { fetchReport, gscConfig, GscError, GSC_CACHE_MS, type GscCache } from "./gsc";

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
