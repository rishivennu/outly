import { createSign } from "node:crypto";

/**
 * R1370: Google Search Console through a service account (no consent screen, no refresh token that expires).
 * The account's email is added as a user on the property; the key JSON lives in GSC_SERVICE_ACCOUNT_JSON.
 */
export const GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
/** R1535: only for re-submitting the sitemap. Google also needs the account to be a Full user on the property. */
export const GSC_WRITE_SCOPE = "https://www.googleapis.com/auth/webmasters";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GSC_CACHE_MS = 6 * 60 * 60_000;
const TIMEOUT_MS = 8_000;

export type ServiceAccount = { client_email: string; private_key: string };
export type GscConfig = { ok: true; account: ServiceAccount; site: string } | { ok: false; missing: string[]; problem?: string };

export function gscConfig(e: NodeJS.ProcessEnv = process.env): GscConfig {
  const raw = e.GSC_SERVICE_ACCOUNT_JSON?.trim() ?? "";
  const site = e.GSC_SITE_URL?.trim() ?? "";
  const missing = [!raw && "GSC_SERVICE_ACCOUNT_JSON", !site && "GSC_SITE_URL"].filter((x): x is string => !!x);
  if (missing.length) return { ok: false, missing };
  try {
    const j = JSON.parse(raw) as Partial<ServiceAccount>;
    if (!j.client_email || !j.private_key) return { ok: false, missing: [], problem: "GSC_SERVICE_ACCOUNT_JSON has no client_email or private_key. Paste the whole key file Google gave you." };
    return { ok: true, account: { client_email: j.client_email, private_key: j.private_key.replace(/\\n/g, "\n") }, site };
  } catch {
    return { ok: false, missing: [], problem: "GSC_SERVICE_ACCOUNT_JSON is not valid JSON. Paste the key file as one value, without changes." };
  }
}

const b64url = (v: string | Buffer) => Buffer.from(v).toString("base64url");

/** The signed assertion Google trades for an access token (RFC 7523 JWT bearer grant). */
export function buildJwt(account: ServiceAccount, nowSec = Math.floor(Date.now() / 1000), scope = GSC_SCOPE): string {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: account.client_email, scope, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600 }));
  const sig = createSign("RSA-SHA256").update(`${head}.${claims}`).sign(account.private_key);
  return `${head}.${claims}.${b64url(sig)}`;
}

export const tokenRequest = (jwt: string) => ({
  url: TOKEN_URL,
  init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }).toString() },
});

const ymd = (d: Date) => d.toISOString().slice(0, 10);
/** 28 full days ending yesterday (UTC). Search Console data runs two to three days behind, so the last days fill in later. */
export function range28(now = new Date()) {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  const start = new Date(end.getTime() - 27 * 86_400_000);
  return { startDate: ymd(start), endDate: ymd(end) };
}

export function queryRequest(site: string, token: string, dimension: "" | "query" | "page", now = new Date()) {
  const body = { ...range28(now), ...(dimension ? { dimensions: [dimension], rowLimit: 10 } : {}), dataState: "final" };
  return {
    url: `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`,
    init: { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) },
  };
}

export type GscRow = { key: string; clicks: number; impressions: number; ctr: number; position: number };
export type GscReport = { range: { startDate: string; endDate: string }; totals: Omit<GscRow, "key">; queries: GscRow[]; pages: GscRow[] };
export type GscCache = { fetchedAt: string; report?: GscReport; error?: string; errorAt?: string };

type ApiRow = { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number };
const row = (r: ApiRow): GscRow => ({ key: r.keys?.[0] ?? "", clicks: r.clicks ?? 0, impressions: r.impressions ?? 0, ctr: r.ctr ?? 0, position: r.position ?? 0 });

export class GscError extends Error {}

function plain(status: number, where: "token" | "query"): string {
  if (where === "token") return status === 400 || status === 401 ? "Google refused the service account key. Create a new key for the account and update GSC_SERVICE_ACCOUNT_JSON." : `Google's sign-in service answered ${status}. Try again later.`;
  if (status === 403) return "The service account has no access to this property. In Search Console, open Settings, Users and permissions, and add the service account's email as a user.";
  if (status === 404) return "Search Console has no property by that name. GSC_SITE_URL must match the property exactly, for example sc-domain:outlly.com or https://www.outlly.com/.";
  if (status === 429) return "Search Console's quota is used up for now. Try again in an hour.";
  return `Search Console answered ${status}. Try again later.`;
}

async function call(url: string, init: RequestInit, fetcher: typeof fetch, where: "token" | "query") {
  let r: Response;
  try {
    r = await fetcher(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new GscError(where === "token" ? "Couldn't reach Google's sign-in service from the server." : "Search Console did not answer in time. Try again later.");
  }
  if (!r.ok) throw new GscError(plain(r.status, where));
  return (await r.json().catch(() => ({}))) as Record<string, unknown>;
}

/** A short-lived access token for the service account (one call to Google's token endpoint). */
export async function accessToken(cfg: Extract<GscConfig, { ok: true }>, fetcher: typeof fetch = fetch, now = new Date(), scope = GSC_SCOPE): Promise<string> {
  let jwt: string;
  try {
    jwt = buildJwt(cfg.account, Math.floor(now.getTime() / 1000), scope);
  } catch {
    throw new GscError("The private key in GSC_SERVICE_ACCOUNT_JSON could not be read.");
  }
  const t = tokenRequest(jwt);
  const tok = await call(t.url, t.init, fetcher, "token");
  const token = typeof tok.access_token === "string" ? tok.access_token : "";
  if (!token) throw new GscError("Google sent no access token.");
  return token;
}

export async function fetchReport(cfg: Extract<GscConfig, { ok: true }>, fetcher: typeof fetch = fetch, now = new Date()): Promise<GscReport> {
  const token = await accessToken(cfg, fetcher, now);
  const ask = async (d: "" | "query" | "page") => {
    const q = queryRequest(cfg.site, token, d, now);
    return ((await call(q.url, q.init, fetcher, "query")).rows as ApiRow[] | undefined) ?? [];
  };
  const totals = (await ask(""))[0] ?? {};
  const queries = await ask("query");
  const pages = await ask("page");
  const { key: _k, ...t0 } = row(totals);
  return { range: range28(now), totals: t0, queries: queries.map(row), pages: pages.map(row) };
}

/*
 * R1375: Content Studio > SEO performance. One Search Analytics call for every page under /blog (the article
 * rows), and a URL Inspection call for each of the newest published articles, so an article with no impressions
 * still says why (for example "URL is unknown to Google"). Inspection has a daily quota per property (2,000), so
 * the list is capped and the answer is cached like the site report.
 */
export const BLOG_ROW_LIMIT = 1000;
export const INSPECT_MAX = 30;
export const INSPECT_URL = "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect";

export function blogPagesRequest(site: string, token: string, now = new Date()) {
  const body = { ...range28(now), dimensions: ["page"], dimensionFilterGroups: [{ filters: [{ dimension: "page", operator: "contains", expression: "/blog" }] }], rowLimit: BLOG_ROW_LIMIT, dataState: "final" };
  return {
    url: `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`,
    init: { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) },
  };
}

export function inspectRequest(site: string, token: string, url: string) {
  return {
    url: INSPECT_URL,
    init: { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ inspectionUrl: url, siteUrl: site }) },
  };
}

/** Google's own words for one URL: coverage ("Submitted and indexed", "URL is unknown to Google"), verdict and last crawl. */
export type Inspection = { coverage: string; verdict: string; lastCrawl: string | null } | { error: string };
/** R1535: what Search Console says about a submitted sitemap: when Google last read it, and its error count. */
export type SitemapInfo = { path: string; lastSubmitted: string | null; lastDownloaded: string | null; errors: number; warnings: number; pending: boolean };
/** R1535: `permission` is the service account's level on the property (siteOwner, siteFullUser, siteRestrictedUser, ...). */
export type GscBlogReport = { range: { startDate: string; endDate: string }; rows: GscRow[]; inspected: Record<string, Inspection>; sitemaps?: SitemapInfo[]; permission?: string };

export const siteInfoUrl = (site: string) => `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}`;
export const sitemapsUrl = (site: string) => `${siteInfoUrl(site)}/sitemaps`;
/** Only an owner or a Full user may submit a sitemap; a Restricted user gets 403. */
export const canSubmitSitemap = (permission?: string) => permission === "siteOwner" || permission === "siteFullUser";
/** PUT re-submits a sitemap (the Submit button in Search Console). */
export const sitemapSubmitRequest = (site: string, token: string, feed: string) => ({ url: `${sitemapsUrl(site)}/${encodeURIComponent(feed)}`, init: { method: "PUT", headers: { authorization: `Bearer ${token}` } } });

type ApiSitemap = { path?: string; lastSubmitted?: string; lastDownloaded?: string; errors?: string | number; warnings?: string | number; isPending?: boolean };
export const sitemapInfo = (s: ApiSitemap): SitemapInfo => ({ path: s.path ?? "", lastSubmitted: s.lastSubmitted ?? null, lastDownloaded: s.lastDownloaded ?? null, errors: Number(s.errors ?? 0) || 0, warnings: Number(s.warnings ?? 0) || 0, pending: s.isPending === true });

type ApiInspect = { inspectionResult?: { indexStatusResult?: { coverageState?: string; verdict?: string; lastCrawlTime?: string } } };

/** `urls` are absolute article addresses, newest first; only the first INSPECT_MAX are inspected, four at a time. */
export async function fetchBlogReport(cfg: Extract<GscConfig, { ok: true }>, urls: string[], fetcher: typeof fetch = fetch, now = new Date()): Promise<GscBlogReport> {
  const token = await accessToken(cfg, fetcher, now);
  const q = blogPagesRequest(cfg.site, token, now);
  const rows = (((await call(q.url, q.init, fetcher, "query")).rows as ApiRow[] | undefined) ?? []).map(row);
  const inspected: Record<string, Inspection> = {};
  const list = urls.slice(0, INSPECT_MAX);
  for (let i = 0; i < list.length; i += 4) {
    await Promise.all(list.slice(i, i + 4).map(async (u) => {
      try {
        const r = inspectRequest(cfg.site, token, u);
        const j = (await call(r.url, r.init, fetcher, "query")) as ApiInspect;
        const x = j.inspectionResult?.indexStatusResult ?? {};
        inspected[u] = { coverage: x.coverageState ?? "No answer from Google", verdict: x.verdict ?? "VERDICT_UNSPECIFIED", lastCrawl: x.lastCrawlTime ?? null };
      } catch (e) {
        // One refused inspection (quota, a moved page) must not hide the numbers for every article.
        inspected[u] = { error: e instanceof GscError ? e.message : "Search Console could not inspect this page." };
      }
    }));
  }
  // R1535: the sitemap's last read by Google, best effort: a refused list never hides the article numbers.
  let sitemaps: SitemapInfo[] | undefined;
  try {
    sitemaps = (((await call(sitemapsUrl(cfg.site), { headers: { authorization: `Bearer ${token}` } }, fetcher, "query")).sitemap as ApiSitemap[] | undefined) ?? []).map(sitemapInfo);
  } catch {
    sitemaps = undefined;
  }
  let permission: string | undefined;
  try {
    permission = String((await call(siteInfoUrl(cfg.site), { headers: { authorization: `Bearer ${token}` } }, fetcher, "query")).permissionLevel ?? "") || undefined;
  } catch {
    permission = undefined;
  }
  return { range: range28(now), rows, inspected, ...(sitemaps ? { sitemaps } : {}), ...(permission ? { permission } : {}) };
}
