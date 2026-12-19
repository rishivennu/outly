import "server-only";
import { siteUrl } from "@/lib/site-url";
import { readJson, writeJson } from "./snapshot";
import { accessToken, gscConfig, GscError, GSC_WRITE_SCOPE, sitemapSubmitRequest } from "./gsc";

/*
 * R1535: IndexNow (lib/blog/indexnow.ts) tells Bing and Yandex about a new article; Google does not take part. Google
 * reads the sitemap every few days on its own, so an article published right after a read waits days to be found.
 * Re-submitting the sitemap through the Search Console API (the Submit button) asks Google to read it again soon.
 * Google allows that only for a Full user, so the answer is kept for Content Studio > SEO performance to show.
 */
export const SUBMIT_KEY = "seo:gsc:sitemap-submit";
const QUIET_MS = 10 * 60_000;

export type SubmitState = { at: string; ok: boolean; status: number; restricted?: boolean; error?: string };

export const submitOutcome = (status: number, at: string): SubmitState =>
  status >= 200 && status < 300
    ? { at, ok: true, status }
    : status === 403
      ? { at, ok: false, status, restricted: true, error: "Search Console lets only Full users submit a sitemap." }
      : { at, ok: false, status, error: `Search Console answered ${status}.` };

export const lastSitemapSubmit = () => readJson<SubmitState>(SUBMIT_KEY);

/** Best effort and quiet: never throws, at most one submit every ten minutes, nothing when Search Console is not set up. */
export async function submitSitemap(fetcher: typeof fetch = fetch, now = new Date()): Promise<SubmitState | null> {
  const cfg = gscConfig();
  if (!cfg.ok) return null;
  const last = await readJson<SubmitState>(SUBMIT_KEY).catch(() => null);
  if (last?.ok && now.getTime() - Date.parse(last.at) < QUIET_MS) return last;
  const at = now.toISOString();
  let state: SubmitState;
  try {
    const token = await accessToken(cfg, fetcher, now, GSC_WRITE_SCOPE);
    const r = sitemapSubmitRequest(cfg.site, token, `${siteUrl()}/sitemap.xml`);
    const res = await fetcher(r.url, { ...r.init, cache: "no-store", signal: AbortSignal.timeout(8_000) });
    state = submitOutcome(res.status, at);
  } catch (e) {
    state = { at, ok: false, status: 0, error: e instanceof GscError ? e.message : "Search Console did not answer in time." };
  }
  await writeJson(SUBMIT_KEY, state).catch(() => {});
  return state;
}
