/*
 * R1375: Content Studio > SEO performance (/admin/blog/seo) was a placeholder that always said "Search Console is
 * not connected yet". It now reads the same service account as SEO and AI search:
 *  1. One Search Analytics call for pages under /blog (28 full days, final data), and a URL Inspection call for
 *     each of the newest published articles (capped, four at a time); one refused inspection keeps the rest.
 *  2. Rows for the same article (www or not, trailing slash, a query) are added up; position is weighted by
 *     impressions; every published article gets a row, with zeros when Google showed it nowhere.
 *  3. The answer is cached six hours under its own key, and fetched again when the published list changes.
 *  4. The page and its Refresh route are content-area admin; nothing on the page is estimated.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { blogPagesRequest, fetchBlogReport, inspectRequest, INSPECT_MAX, INSPECT_URL, TOKEN_URL } from "../lib/seo/gsc";
import { blogPath, blogTable, inspectionTone } from "../lib/seo/blog-table";

const { db } = await import("../lib/db");
const { gscBlogReport } = await import("../lib/seo/gsc-cache");

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const account = { client_email: "seo-reader@example-project.iam.gserviceaccount.com", private_key: pem };
const cfg = { ok: true as const, account, site: "sc-domain:example.com" };
const BASE = "https://www.example.com";
const now = new Date(Date.UTC(2026, 11, 4, 10));

function fakeGoogle(opts: { rows?: unknown[]; inspect?: (url: string) => Response } = {}) {
  const seen: { url: string; body: any }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const body = typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : String(init.body);
    seen.push({ url, body });
    if (url === TOKEN_URL) return Response.json({ access_token: "tok" });
    if (url === INSPECT_URL) return opts.inspect ? opts.inspect(body.inspectionUrl) : Response.json({ inspectionResult: { indexStatusResult: { verdict: "NEUTRAL", coverageState: "URL is unknown to Google" } } });
    return Response.json({ rows: opts.rows ?? [] });
  }) as unknown as typeof fetch;
  return { f, seen };
}

describe("R1375 requests", () => {
  test("one page query under /blog: 28 full days, final data, up to 1000 rows", () => {
    const q = blogPagesRequest("sc-domain:example.com", "tok", now);
    expect(q.url).toBe("https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query");
    expect(JSON.parse(q.init.body)).toEqual({
      startDate: "2026-11-06", endDate: "2026-12-03", dimensions: ["page"],
      dimensionFilterGroups: [{ filters: [{ dimension: "page", operator: "contains", expression: "/blog" }] }],
      rowLimit: 1000, dataState: "final",
    });
  });

  test("URL Inspection asks about one address on the property", () => {
    const r = inspectRequest("sc-domain:example.com", "tok", `${BASE}/blog/a`);
    expect(r.url).toBe("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect");
    expect(r.init.headers.authorization).toBe("Bearer tok");
    expect(JSON.parse(r.init.body)).toEqual({ inspectionUrl: `${BASE}/blog/a`, siteUrl: "sc-domain:example.com" });
  });
});

describe("R1375 fetchBlogReport", () => {
  test("token, one query, then one inspection per article up to the cap", async () => {
    const urls = Array.from({ length: INSPECT_MAX + 5 }, (_, i) => `${BASE}/blog/p${i}`);
    const { f, seen } = fakeGoogle({ rows: [{ keys: [`${BASE}/blog/p0`], clicks: 1, impressions: 10, ctr: 0.1, position: 4 }] });
    const r = await fetchBlogReport(cfg, urls, f, now);
    expect(seen.filter((s) => s.url === TOKEN_URL)).toHaveLength(1);
    expect(seen.filter((s) => s.url.endsWith("/searchAnalytics/query"))).toHaveLength(1);
    expect(seen.filter((s) => s.url === INSPECT_URL)).toHaveLength(INSPECT_MAX);
    expect(Object.keys(r.inspected)).toHaveLength(INSPECT_MAX);
    expect(r.inspected[`${BASE}/blog/p0`]).toEqual({ coverage: "URL is unknown to Google", verdict: "NEUTRAL", lastCrawl: null });
    expect(r.inspected[`${BASE}/blog/p${INSPECT_MAX}`]).toBeUndefined();
    expect(r.rows[0]).toEqual({ key: `${BASE}/blog/p0`, clicks: 1, impressions: 10, ctr: 0.1, position: 4 });
    expect(r.range).toEqual({ startDate: "2026-11-06", endDate: "2026-12-03" });
  });

  test("a refused inspection is kept as that article's error; the numbers and the other articles stay", async () => {
    const { f } = fakeGoogle({
      rows: [{ keys: [`${BASE}/blog/a`], clicks: 0, impressions: 3, ctr: 0, position: 9 }],
      inspect: (u) => (u.endsWith("/b") ? new Response("quota", { status: 429 }) : Response.json({ inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed", lastCrawlTime: "2026-12-01T08:00:00Z" } } })),
    });
    const r = await fetchBlogReport(cfg, [`${BASE}/blog/a`, `${BASE}/blog/b`], f, now);
    expect(r.rows).toHaveLength(1);
    expect(r.inspected[`${BASE}/blog/a`]).toEqual({ coverage: "Submitted and indexed", verdict: "PASS", lastCrawl: "2026-12-01T08:00:00Z" });
    expect(r.inspected[`${BASE}/blog/b`]).toEqual({ error: "Search Console's quota is used up for now. Try again in an hour." });
  });

  test("a refused query fails the report with the plain message", async () => {
    const deny = (async (url: string) => (url === TOKEN_URL ? Response.json({ access_token: "tok" }) : new Response("no", { status: 403 }))) as unknown as typeof fetch;
    await expect(fetchBlogReport(cfg, [`${BASE}/blog/a`], deny, now)).rejects.toThrow("add the service account's email as a user");
  });
});

describe("R1375 one row per article", () => {
  test("blogPath: www or not, trailing slash, query and hash; list pages; anything else is null", () => {
    expect(blogPath("https://www.outlly.com/blog/a-b/")).toBe("/blog/a-b");
    expect(blogPath("https://outlly.com/blog/a-b?utm=x#top")).toBe("/blog/a-b");
    expect(blogPath("https://www.outlly.com/blog")).toBe("/blog");
    expect(blogPath("https://www.outlly.com/blog/category/growth")).toBe("/blog/category/growth");
    expect(blogPath("https://www.outlly.com/blogs")).toBeNull();
    expect(blogPath("https://www.outlly.com/")).toBeNull();
  });

  test("addresses for one article add up; position is weighted by impressions; zeros for an article Google did not show", () => {
    const posts = [
      { id: "n", slug: "newest", title: "Newest", publishedAt: "2026-12-03T00:00:00Z" },
      { id: "m", slug: "middle", title: "Middle", publishedAt: "2026-12-02T00:00:00Z" },
      { id: "o", slug: "oldest", title: "Oldest", publishedAt: "2026-12-01T00:00:00Z" },
    ];
    const rows = [
      { key: "https://www.outlly.com/blog/oldest", clicks: 2, impressions: 30, ctr: 0, position: 4 },
      { key: "https://outlly.com/blog/oldest/", clicks: 1, impressions: 10, ctr: 0, position: 8 },
      { key: "https://www.outlly.com/blog/category/growth", clicks: 0, impressions: 5, ctr: 0, position: 20 },
      { key: "https://www.outlly.com/blog/taken-down", clicks: 0, impressions: 2, ctr: 0, position: 30 },
      { key: "https://www.outlly.com/pricing", clicks: 9, impressions: 90, ctr: 0, position: 3 },
    ];
    const ins = { "https://www.outlly.com/blog/newest": { coverage: "URL is unknown to Google", verdict: "NEUTRAL", lastCrawl: null } };
    const t = blogTable(rows, posts, ins, "https://www.outlly.com");
    expect(t.articles.map((a) => a.slug)).toEqual(["oldest", "newest", "middle"]);
    expect(t.articles[0]).toMatchObject({ clicks: 3, impressions: 40, ctr: 3 / 40, position: 5, url: "https://www.outlly.com/blog/oldest" });
    expect(t.articles[1]).toMatchObject({ clicks: 0, impressions: 0, ctr: 0, position: null, inspection: ins["https://www.outlly.com/blog/newest"] });
    expect(t.articles[2].inspection).toBeUndefined();
    expect(t.other.map((o) => o.path)).toEqual(["/blog/category/growth", "/blog/taken-down"]);
    // R1535: indexed / inspected count Google's answers; "newest" was inspected and is not indexed.
    expect(t.totals).toEqual({ clicks: 3, impressions: 40, ctr: 3 / 40, position: 5, inSearch: 1, published: 3, indexed: 0, inspected: 1 });
  });

  test("no rows at all: every article listed with zeros, no position, nothing invented", () => {
    const t = blogTable([], [{ id: "a", slug: "a", title: "A", publishedAt: null }]);
    expect(t.articles[0]).toMatchObject({ clicks: 0, impressions: 0, position: null });
    expect(t.totals).toEqual({ clicks: 0, impressions: 0, ctr: 0, position: null, inSearch: 0, published: 1, indexed: 0, inspected: 0 });
  });

  test("index status tone: indexed is good, FAIL is bad, waiting is amber, unchecked is muted", () => {
    expect(inspectionTone({ coverage: "Submitted and indexed", verdict: "PASS", lastCrawl: null })).toBe("ok");
    expect(inspectionTone({ coverage: "Excluded by 'noindex' tag", verdict: "FAIL", lastCrawl: null })).toBe("bad");
    expect(inspectionTone({ coverage: "URL is unknown to Google", verdict: "NEUTRAL", lastCrawl: null })).toBe("warn");
    expect(inspectionTone({ error: "x" })).toBe("muted");
    expect(inspectionTone(undefined)).toBe("muted");
  });
});

describe("R1375 cache", () => {
  const saved = { j: process.env.GSC_SERVICE_ACCOUNT_JSON, s: process.env.GSC_SITE_URL };
  afterAll(async () => {
    process.env.GSC_SERVICE_ACCOUNT_JSON = saved.j ?? "";
    process.env.GSC_SITE_URL = saved.s ?? "";
    await db.setting.deleteMany({ where: { key: "seo:gsc:blog" } });
  });

  test("not connected: says what is missing and calls nobody", async () => {
    process.env.GSC_SERVICE_ACCOUNT_JSON = "";
    process.env.GSC_SITE_URL = "";
    const { f, seen } = fakeGoogle();
    expect(await gscBlogReport([`${BASE}/blog/a`], { fetcher: f, now })).toEqual({ connected: false, missing: ["GSC_SERVICE_ACCOUNT_JSON", "GSC_SITE_URL"], problem: undefined });
    expect(seen).toHaveLength(0);
  });

  test("six hours from the cache, again when the article list changes, last good numbers kept next to an error", async () => {
    process.env.GSC_SERVICE_ACCOUNT_JSON = JSON.stringify(account);
    process.env.GSC_SITE_URL = "sc-domain:example.com";
    await db.setting.deleteMany({ where: { key: "seo:gsc:blog" } });
    const urls = [`${BASE}/blog/a`];
    const g = fakeGoogle({ rows: [{ keys: [`${BASE}/blog/a`], clicks: 1, impressions: 5, ctr: 0.2, position: 3 }] });
    const first = await gscBlogReport(urls, { fetcher: g.f, now });
    expect(first.connected && first.report?.rows).toHaveLength(1);
    const calls = g.seen.length;
    const later = new Date(now.getTime() + 5 * 3_600_000);
    const cached = await gscBlogReport(urls, { fetcher: g.f, now: later });
    expect(g.seen.length).toBe(calls);
    expect(cached.connected && cached.report?.rows[0].clicks).toBe(1);
    await gscBlogReport([...urls, `${BASE}/blog/b`], { fetcher: g.f, now: later });
    expect(g.seen.length).toBeGreaterThan(calls);
    const deny = (async (url: string) => (url === TOKEN_URL ? Response.json({ access_token: "tok" }) : new Response("no", { status: 500 }))) as unknown as typeof fetch;
    const bad = await gscBlogReport(urls, { fetcher: deny, now: later, force: true });
    expect(bad.connected && bad.error).toBe("Search Console answered 500. Try again later.");
    expect(bad.connected && bad.report?.rows.length).toBe(1);
  });
});

describe("R1375 page and route", () => {
  const page = read("app/admin/(panel)/blog/seo/page.tsx");
  const route = read("app/api/admin/blog/seo/route.ts");
  test("the page reads Search Console instead of always saying it is not connected", () => {
    expect(page).toContain('await requireAdmin("content")');
    expect(page).toContain("loadBlogSeo()");
    expect(page).not.toContain("Search Console is not connected yet. This page fills in once it is");
    expect(page).toContain('<GscRefreshButton endpoint="/api/admin/blog/seo" />');
    expect(page).not.toMatch(/[\u2013\u2014]/);
  });
  test("Refresh is a content-area admin route with a tight limit, and forces a fresh read", () => {
    expect(route).toContain('adminRoute("content"');
    expect(route).toContain("loadBlogSeo(true)");
    expect(route).toContain("[4, 60_000]");
  });
  test("the SEO tab's Refresh still posts to its own route by default", () => {
    expect(read("components/admin/seo/SeoActions.tsx")).toContain('endpoint = "/api/admin/seo/gsc"');
  });
});
