/**
 * R1370 Admin > SEO and AI search, the pure parts: the page parser, the JSON-LD validator, the content lists, the
 * Search Console JWT and request builders (fake key made here, no network), the AI referral query and the
 * AI visibility log helpers.
 */
import { describe, expect, test } from "bun:test";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { checkPage, finishRun, internalPath, wordCount } from "../lib/seo/page-check";
import { extractJsonLd, missingTypes, nodeTypes, schemaIssues } from "../lib/seo/schema-check";
import { contentFindings } from "../lib/seo/content-audit";
import { buildJwt, fetchReport, gscConfig, GSC_SCOPE, queryRequest, range28, tokenRequest, TOKEN_URL } from "../lib/seo/gsc";
import { AI_REFERRERS, parseReferrals, referralQuery } from "../lib/seo/ai-referrals";
import { latestGrid, mentionRate, RunBody, runsCsv, gridKey, type RunView } from "../lib/seo/visibility";

const BASE = "https://www.outlly.com";
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
const ld = (o: unknown) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;
const page = (o: { title?: string; desc?: string; canonical?: string; robots?: string; h1?: number; og?: boolean; body?: string; head?: string }) => `<!doctype html><html><head>
<meta charset="utf-8">${o.title !== undefined ? `<title>${o.title}</title>` : ""}
${o.desc !== undefined ? `<meta name="description" content="${o.desc}">` : ""}
${o.canonical ? `<link rel="canonical" href="${o.canonical}">` : ""}
${o.robots ? `<meta name="robots" content="${o.robots}">` : ""}
${o.og === false ? "" : `<meta property="og:image" content="${BASE}/og.png">`}
${o.head ?? ""}</head><body><nav><a href="/pricing">Pricing</a></nav><main>${"<h1>Heading</h1>".repeat(o.h1 ?? 1)}${o.body ?? `<p>${words(400)}</p>`}</main>
<script>var x = "${words(500)}";</script></body></html>`;

describe("page parser", () => {
  test("a good page has no problems and reads every field", () => {
    const html = page({ title: "Outlly &amp; friends | Outlly", desc: "Plan, adapt and publish short videos.", canonical: `${BASE}/features`, body: `<p>${words(320)}</p><h2>Does it post to X?</h2><a href="${BASE}/guides/a">a</a><a href="/compare/b?x=1#top">b</a><a href="https://example.org/">out</a><a href="mailto:a@b.c">m</a><a href="#faq">anchor</a>`, head: ld({ "@context": "https://schema.org", "@type": "WebPage", name: "Features" }) });
    const r = checkPage(html, { path: "/features", status: 200, base: BASE });
    expect(r.title).toBe("Outlly & friends | Outlly");
    expect(r.description).toBe("Plan, adapt and publish short videos.");
    expect(r.canonical).toBe(`${BASE}/features`);
    expect(r.h1).toBe(1);
    expect(r.ogImage).toBe(true);
    expect(r.jsonLdTypes).toEqual(["WebPage"]);
    expect(r.questionHeadings).toBe(1);
    expect(r.hasFaq).toBe(true);
    expect(r.links.sort()).toEqual(["/compare/b", "/guides/a", "/pricing"]);
    expect(r.linksOut).toBe(3);
    // Text in <script> and outside <main> is not counted.
    expect(r.words).toBeGreaterThanOrEqual(320);
    expect(r.words).toBeLessThan(340);
    expect(r.problems).toEqual([]);
  });

  test("flags missing and long fields, canonicals, h1 counts, og:image, thin text and noindex", () => {
    const bare = checkPage(page({ h1: 0, og: false, body: `<p>${words(50)}</p>` }), { path: "/x", status: 200, base: BASE });
    expect(bare.problems).toEqual(["No title", "No meta description", "No canonical", "No h1", "No og:image", "Thin page (50 words)"]);
    const long = checkPage(page({ title: "t".repeat(61), desc: "d".repeat(161), canonical: `${BASE}/other/`, h1: 2, robots: "noindex, follow" }), { path: "/x", status: 200, base: BASE });
    expect(long.problems).toEqual(["Title is 61 characters (over 60)", "Description is 161 characters (over 160)", "Canonical points elsewhere (/other)", "2 h1 headings", "noindex on a page that should be indexed"]);
    const offsite = checkPage(page({ title: "ok", desc: "ok", canonical: "https://example.org/x" }), { path: "/x", status: 200, base: BASE });
    expect(offsite.problems).toContain("Canonical points to another site (https://example.org/x)");
    // A page meant to stay out of search may say noindex; www and the apex count as the same site.
    const kept = checkPage(page({ title: "ok", desc: "ok", canonical: "https://outlly.com/x", robots: "noindex" }), { path: "/x", status: 200, base: BASE, expectIndex: false });
    expect(kept.problems).toEqual([]);
  });

  test("a failed or redirected page reports only that", () => {
    expect(checkPage("", { path: "/gone", status: 404, base: BASE }).problems).toEqual(["Answers 404"]);
    expect(checkPage("", { path: "/down", status: 0, base: BASE }).problems).toEqual(["Did not answer"]);
    const moved = checkPage(page({ title: "ok", desc: "ok", canonical: `${BASE}/new` }), { path: "/old", status: 200, finalUrl: `${BASE}/new`, base: BASE });
    expect(moved.problems[0]).toBe("Redirects to /new");
  });

  test("finishRun adds duplicates and counts links in from the other checked pages", () => {
    const mk = (path: string, title: string, links: string) => checkPage(page({ title, desc: "same", canonical: `${BASE}${path}`, body: `<p>${words(320)}</p>${links}` }), { path, status: 200, base: BASE });
    const [a, b, c] = finishRun([mk("/a", "One", '<a href="/b">b</a>'), mk("/b", "One", '<a href="/a">a</a><a href="/c">c</a>'), mk("/c", "Two", "")]);
    expect(a.problems).toEqual(["Duplicate title", "Duplicate description"]);
    expect(c.problems).toEqual(["Duplicate description"]);
    expect([a.linksIn, b.linksIn, c.linksIn]).toEqual([1, 1, 1]);
    expect(c.linksOut).toBe(1); // the nav link to /pricing
  });

  test("helpers", () => {
    expect(internalPath("/a/b/", BASE)).toBe("/a/b");
    expect(internalPath("https://outlly.com/", BASE)).toBe("/");
    expect(internalPath("javascript:void(0)", BASE)).toBeNull();
    expect(internalPath("https://evil.example/x", BASE)).toBeNull();
    expect(wordCount("It's a 3-step plan, done.")).toBe(5);
  });
});

describe("JSON-LD validator", () => {
  test("reads arrays and @graph, keeps parse errors per block", () => {
    const html = ld([{ "@type": "Organization", name: "Outlly", url: BASE, logo: `${BASE}/l.png` }]) + ld({ "@graph": [{ "@type": "WebSite", name: "Outlly", url: BASE }] }) + '<script type="application/ld+json">{ not json</script>';
    const r = extractJsonLd(html);
    expect(nodeTypes(r.nodes).sort()).toEqual(["Organization", "WebSite"]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toStartWith("Block 3:");
    expect(schemaIssues(r.nodes)).toEqual([]);
  });

  test("flags missing required fields for the types we use", () => {
    const nodes = extractJsonLd(
      ld({ "@type": "Organization", name: "Outlly" }) +
        ld({ "@type": "SoftwareApplication", name: "Outlly", applicationCategory: "BusinessApplication" }) +
        ld({ "@type": "Article", headline: "H", datePublished: "2026-12-01", author: { "@type": "Organization", name: "Outlly" } }) +
        ld({ "@type": "BreadcrumbList", itemListElement: [] }) +
        ld({ "@type": "HowTo", name: "Do it" }) +
        ld({ "@type": "FAQPage", mainEntity: [{ "@type": "Question", name: "Q?", acceptedAnswer: { "@type": "Answer", text: "A." } }, { "@type": "Question", name: "", acceptedAnswer: { "@type": "Answer", text: "" } }] }),
    ).nodes;
    expect(schemaIssues(nodes)).toEqual([
      "Organization: missing url",
      "Organization: missing logo",
      "SoftwareApplication: missing operatingSystem",
      "SoftwareApplication: missing offers",
      "Article: missing image",
      "BreadcrumbList: missing itemListElement",
      "HowTo: missing step",
      "FAQPage: question 2 has no question text",
      "FAQPage: question 2 has no answer text",
    ]);
  });

  test("nested references are not held to the page's own rules, but ratings and reviews are flagged anywhere", () => {
    const nodes = extractJsonLd(ld({ "@type": "SoftwareApplication", name: "Outlly", applicationCategory: "x", operatingSystem: "Web", offers: { "@type": "Offer", price: "0" }, publisher: { "@type": "Organization", name: "Outlly" }, aggregateRating: { "@type": "AggregateRating", ratingValue: 5 } })).nodes;
    expect(schemaIssues(nodes)).toEqual(["SoftwareApplication: has aggregateRating (Outlly publishes no ratings or reviews)", "AggregateRating node found (Outlly publishes no ratings or reviews)"]);
    expect(schemaIssues(extractJsonLd(ld({ "@type": "Product", name: "x", review: [{ "@type": "Review" }] })).nodes)).toContain("Product: has review (Outlly publishes no ratings or reviews)");
  });

  test("expected types the page lacks; BlogPosting stands in for Article", () => {
    expect(missingTypes(["Organization", "FAQPage"], ["Organization"])).toEqual(["FAQPage"]);
    expect(missingTypes(["Article", "BreadcrumbList"], ["BlogPosting", "BreadcrumbList"])).toEqual([]);
  });
});

describe("content lists", () => {
  test("thin, unlinked, no questions, unfinished articles and the oldest dated pages", () => {
    const mk = (path: string, body: string) => checkPage(page({ title: path, desc: path, canonical: `${BASE}${path}`, body }), { path, status: 200, base: BASE });
    const pages = finishRun([mk("/", `<p>${words(400)}</p><a href="/a">a</a>`), mk("/a", `<p>${words(100)}</p><h2>Why?</h2>`), mk("/blog/p1", `<p>${words(400)}</p>`)]);
    const f = contentFindings({
      pages,
      posts: [{ slug: "p1", metaDescription: "" }, { slug: "p2", metaDescription: "ok" }],
      dated: [{ path: "/guides/new", label: "Guide", updated: "2026-12-03" }, { path: "/compare/old", label: "Comparison", updated: "2026-11-01" }],
    });
    // 100 words plus the h1 and the h2 inside <main>.
    expect(f.thin).toEqual([{ path: "/a", reason: "102 words (under 300)" }]);
    expect(f.unlinked.map((x) => x.path)).toEqual(["/", "/blog/p1"]);
    expect(f.noFaq.map((x) => x.path)).toEqual(["/blog/p1"]);
    expect(f.blog).toEqual([{ path: "/blog/p1", reason: "no meta description" }, { path: "/blog/p2", reason: "cover image not checked yet (not in the last run)" }]);
    expect(f.stale[0]).toEqual({ path: "/compare/old", reason: "Comparison, last updated 2026-11-01" });
  });
});

describe("Search Console", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const account = { client_email: "seo-reader@example-project.iam.gserviceaccount.com", private_key: pem };

  test("config: names missing, bad JSON and escaped newlines", () => {
    expect(gscConfig({})).toEqual({ ok: false, missing: ["GSC_SERVICE_ACCOUNT_JSON", "GSC_SITE_URL"] });
    expect(gscConfig({ GSC_SERVICE_ACCOUNT_JSON: "{", GSC_SITE_URL: "sc-domain:outlly.com" })).toMatchObject({ ok: false, missing: [] });
    const c = gscConfig({ GSC_SERVICE_ACCOUNT_JSON: JSON.stringify({ ...account, private_key: pem.replace(/\n/g, "\\n") }), GSC_SITE_URL: "sc-domain:outlly.com" });
    expect(c.ok).toBe(true);
    if (c.ok) expect(c.account.private_key).toBe(pem);
  });

  test("the JWT carries the read-only scope and verifies with the public key", () => {
    const jwt = buildJwt(account, 1_800_000_000);
    const [h, p, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(Buffer.from(p, "base64url").toString())).toEqual({ iss: account.client_email, scope: GSC_SCOPE, aud: TOKEN_URL, iat: 1_800_000_000, exp: 1_800_003_600 });
    expect(createVerify("RSA-SHA256").update(`${h}.${p}`).verify(publicKey, Buffer.from(s, "base64url"))).toBe(true);
  });

  test("token and query requests", () => {
    const t = tokenRequest("a.b.c");
    expect(t.url).toBe("https://oauth2.googleapis.com/token");
    expect(String(t.init.body)).toBe("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=a.b.c");
    const now = new Date(Date.UTC(2026, 11, 4, 10));
    expect(range28(now)).toEqual({ startDate: "2026-11-06", endDate: "2026-12-03" });
    const q = queryRequest("sc-domain:outlly.com", "tok", "query", now);
    expect(q.url).toBe("https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aoutlly.com/searchAnalytics/query");
    expect(q.init.headers.authorization).toBe("Bearer tok");
    expect(JSON.parse(q.init.body)).toEqual({ startDate: "2026-11-06", endDate: "2026-12-03", dimensions: ["query"], rowLimit: 10, dataState: "final" });
    expect(JSON.parse(queryRequest("x", "t", "", now).init.body).dimensions).toBeUndefined();
  });

  test("fetchReport with a fake fetch: totals, rows and plain errors", async () => {
    const cfg = { ok: true as const, account, site: "sc-domain:outlly.com" };
    const seen: string[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      seen.push(url);
      if (url === TOKEN_URL) return Response.json({ access_token: "tok" });
      const dims = JSON.parse(String(init.body)).dimensions?.[0];
      if (!dims) return Response.json({ rows: [{ clicks: 12, impressions: 400, ctr: 0.03, position: 8.2 }] });
      return Response.json({ rows: [{ keys: [dims === "query" ? "outlly" : `${BASE}/`], clicks: 5, impressions: 50, ctr: 0.1, position: 2 }] });
    }) as unknown as typeof fetch;
    const r = await fetchReport(cfg, fake, new Date(Date.UTC(2026, 11, 4)));
    expect(seen).toHaveLength(4);
    expect(r.totals).toEqual({ clicks: 12, impressions: 400, ctr: 0.03, position: 8.2 });
    expect(r.queries[0].key).toBe("outlly");
    expect(r.pages[0].key).toBe(`${BASE}/`);
    const deny = (async (url: string) => (url === TOKEN_URL ? Response.json({ access_token: "tok" }) : new Response("no", { status: 403 }))) as unknown as typeof fetch;
    await expect(fetchReport(cfg, deny)).rejects.toThrow("add the service account's email as a user");
  });
});

describe("AI referrals", () => {
  test("the query only carries the fixed domain list and a bounded range", () => {
    const q = referralQuery(30);
    expect(q).toContain("INTERVAL 30 DAY");
    expect(q).toContain("'chatgpt.com'");
    expect(q).toContain("'duckduckgo.com'");
    expect(referralQuery(1000)).toContain("INTERVAL 30 DAY");
    expect(AI_REFERRERS.find((g) => g.domains.includes("duckduckgo.com"))?.label).toBe("DuckDuckGo, all");
  });
  test("rows fold into products", () => {
    const r = parseReferrals([["chatgpt.com", 10, 4], ["chat.openai.com", "2", "1"], ["www.google.com", 30, 20]]);
    expect(r.ai[0]).toEqual({ label: "ChatGPT", views: 12, visitors: 5 });
    expect(r.ai.find((x) => x.label === "Claude")).toEqual({ label: "Claude", views: 0, visitors: 0 });
    expect(r.search[0]).toEqual({ label: "Google Search", views: 30, visitors: 20 });
  });
});

describe("AI visibility log", () => {
  const base = { question: "What is Outlly?", engine: "chatgpt", testedAt: "2026-12-04", mentioned: true, accuracy: "partly", features: ["Scheduling"], sources: ["https://www.outlly.com/"], missing: "", note: "" };
  test("the body is strict and accuracy follows mentioned", () => {
    expect(RunBody.safeParse(base).success).toBe(true);
    expect(RunBody.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(RunBody.safeParse({ ...base, engine: "bard" }).success).toBe(false);
    expect(RunBody.safeParse({ ...base, accuracy: "" }).success).toBe(false);
    expect(RunBody.safeParse({ ...base, mentioned: false }).success).toBe(false);
    expect(RunBody.safeParse({ ...base, mentioned: false, accuracy: "" }).success).toBe(true);
    expect(RunBody.safeParse({ ...base, sources: ["javascript:alert(1)"] }).success).toBe(false);
    expect(RunBody.safeParse({ ...base, testedAt: "04/12/2026" }).success).toBe(false);
  });
  const run = (o: Partial<RunView>): RunView => ({ id: "a", question: "Q", engine: "chatgpt", testedAt: "2026-11-01", mentioned: false, accuracy: "", features: [], sources: [], missing: "", note: "", recordedBy: "admin", ...o });
  test("latest per question and engine, monthly mention rate, CSV", () => {
    const runs = [run({ id: "a", testedAt: "2026-11-01" }), run({ id: "b", testedAt: "2026-12-02", mentioned: true, accuracy: "accurate" }), run({ id: "c", engine: "claude", testedAt: "2026-12-03" })];
    const g = latestGrid(runs);
    expect(g.get(gridKey("Q", "chatgpt"))?.id).toBe("b");
    expect(g.get(gridKey("Q", "claude"))?.id).toBe("c");
    expect(mentionRate(runs)).toEqual([{ month: "2026-11", runs: 1, mentioned: 0, pct: 0 }, { month: "2026-12", runs: 2, mentioned: 1, pct: 50 }]);
    const csv = runsCsv([run({ question: 'Say "hi", ok?', note: "=SUM(A1)" })]);
    expect(csv.split("\r\n")[0]).toBe("Date,Question,Engine,Mentioned,Accuracy,Features named,Sources cited,Missing or wrong,Note,Recorded by");
    expect(csv).toContain('"Say ""hi"", ok?"');
    expect(csv).toContain("'=SUM(A1)");
  });
});
