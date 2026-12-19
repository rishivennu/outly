/**
 * R1535: founder's ask: "when I publish new blogs every day Google is not indexing my pages, and the blogs I keep
 * rejecting keep throwing an error to recheck everything ... and check whether there is a conversion rate from free
 * to paid". Review desk: Check again and Fix it for me clear the AI editor's verdicts; a reject never saves first.
 * SEO page: in Google's index (URL Inspection), not "shown in search"; publishing re-submits the sitemap to Google.
 * Overview and Analytics: a free-to-paid card.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { applyEdits, fixPrompt } from "../lib/blog/fix-edits";
import { isEditorialCheck, isFixableCheck, markEditorialStale, type QualityCheck } from "../lib/blog/types";
import { blogTable, inspectLink, isIndexed, mainSitemap } from "../lib/seo/blog-table";
import { sitemapSubmitRequest, sitemapsUrl, siteInfoUrl, canSubmitSitemap, fetchBlogReport, GSC_SCOPE, GSC_WRITE_SCOPE, TOKEN_URL, buildJwt } from "../lib/seo/gsc";
import { conversionCard, conversionLabel, freeToPaid, isRealPlanPayment, type ConversionPayment } from "../lib/admin/conversion-core";

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const desk = src("components/admin/blog/ReviewDesk.tsx");
const posts = src("lib/blog/posts.ts");
const route = src("app/api/admin/blog/posts/[id]/route.ts");
const stages = src("lib/blog/stages.ts");
const seoPage = src("app/admin/(panel)/blog/seo/page.tsx");
const analyticsPage = src("app/admin/(panel)/analytics/page.tsx");
const overviewPage = src("app/admin/(panel)/page.tsx");
const aurora = src("components/admin/aurora/Overview.tsx");
const analytics = src("lib/admin/analytics.ts");
const metrics = src("lib/admin/metrics.ts");

const BODY = `## Why reach drops

Posting at 9 PM gets 47% more reach than any other hour, according to every creator we know.

Check whether your last three posts used the same hook. Repeated hooks tire your audience.

## What to try this week

Change one thing at a time and measure saves, not likes.`;

describe("R1535 Fix it for me: only safe, exact edits are applied", () => {
  test("a unique passage is replaced and an invented figure removed", () => {
    const r = applyEdits(BODY, [{ find: "Posting at 9 PM gets 47% more reach than any other hour, according to every creator we know.", replace: "Posting when your audience is online is a likely cause worth checking first." }]);
    expect(r.applied).toBe(1);
    expect(r.skipped).toBe(0);
    expect(r.text).not.toContain("47%");
    expect(r.text).toContain("likely cause worth checking");
  });
  test("missing, short, repeated or no-op passages are skipped", () => {
    const twice = BODY + "\n\nRepeated hooks tire your audience.";
    const r = applyEdits(twice, [{ find: "not in the article at all", replace: "x" }, { find: "Check", replace: "Look" }, { find: "Repeated hooks tire your audience.", replace: "Same hooks bore people." }, { find: "Change one thing at a time", replace: "Change one thing at a time" }]);
    expect(r.applied).toBe(0);
    expect(r.skipped).toBe(4);
    expect(r.text).toBe(twice.trim());
  });
  test("an edit may not touch headings, add a link or add a figure", () => {
    const r = applyEdits(BODY, [
      { find: "## What to try this week", replace: "## Try this" },
      { find: "measure saves, not likes.", replace: "measure saves ([guide](https://example.com))." },
      { find: "Repeated hooks tire your audience.", replace: "Repeated hooks cut reach by 30%." },
    ]);
    expect(r.applied).toBe(0);
    expect(r.skipped).toBe(3);
  });
  test("a deleted passage leaves no gap of empty lines; em dashes become commas; junk input is ignored", () => {
    const r = applyEdits(BODY, [{ find: "Posting at 9 PM gets 47% more reach than any other hour, according to every creator we know.", replace: "" }, { find: "Repeated hooks tire your audience.", replace: "Repeated hooks \u2014 the same opener \u2014 tire people." }]);
    expect(r.applied).toBe(2);
    expect(r.text).not.toMatch(/\n{3,}/);
    expect(r.text).not.toContain("\u2014");
    expect(applyEdits(BODY, "nope").applied).toBe(0);
    expect(applyEdits(BODY, [null, 4, { find: 1 }]).skipped).toBe(3);
  });
  test("at most `max` edits are read", () => {
    const many = Array.from({ length: 30 }, () => ({ find: "zzzzzzzzzz", replace: "y" }));
    expect(applyEdits(BODY, many).skipped).toBe(20);
  });
  test("the prompt names the problems and forbids new numbers and links", () => {
    const p = fixPrompt({ title: "T", keyword: "reach drop", body: BODY, problems: [{ label: "Claims are supported or qualified", note: "The 47% figure has no source." }] });
    expect(p).toContain("Claims are supported or qualified: The 47% figure has no source.");
    expect(p).toContain("Never add numbers, studies, sources or links");
    expect(p).toContain('{"edits":[{"find":string,"replace":string}]}');
  });
});

describe("R1535 AI verdicts: stale after an edit, cleared by Check again", () => {
  const checks: QualityCheck[] = [
    { id: "supported", label: "Claims are supported or qualified", ok: false, critical: true, note: "n" },
    { id: "length", label: "Length", ok: true, critical: true, note: "" },
  ];
  test("only the editor's checks are marked stale", () => {
    const s = markEditorialStale(checks);
    expect(s[0].stale).toBe(true);
    expect(s[1].stale).toBeUndefined();
    expect(s[0].ok).toBe(false);
  });
  test("which checks Check again and Fix it for me can clear", () => {
    expect(["onePainPoint", "practical", "supported", "filler", "titleAccurate", "tieIn"].every(isEditorialCheck)).toBe(true);
    expect(isEditorialCheck("sources")).toBe(false);
    expect(isFixableCheck("supported") && isFixableCheck("stats") && isFixableCheck("keyword")).toBe(true);
    expect(isFixableCheck("overlap") || isFixableCheck("sources") || isFixableCheck("slug")).toBe(false);
  });
  test("edits mark kept verdicts stale; recheck runs the AI editor and never counts a missing read as a pass", () => {
    expect(posts).toContain("opts.textChanged ? markEditorialStale(kept) : kept");
    expect(posts).toMatch(/export async function recheckPost[\s\S]*?stageQuality\(await qualityInput\(cur\), \{ timeoutMs: 45_000 \}\)[\s\S]*?isEditorialCheck\(c\.id\)\)\) throw new JobError\([^)]*502\)/);
    expect(posts).toMatch(/audit\(admin, "blog\.recheck"/);
    expect(posts).toMatch(/audit\(admin, "blog\.fix"/);
    expect(posts).toContain("if (!r.applied) throw new JobError(");
    expect(stages).toContain("editorialAt = new Date().toISOString();");
    // a check the AI left out is not a pass
    expect(stages).toContain('ok: c?.ok === true, critical, note: !answered ? "The AI editor did not answer this one. Press Check again."');
    expect(posts).toContain("stageQuality(await qualityInput(cur), { timeoutMs: 45_000 })");
  });
  test("an overlap with an older draft says to reject one of the two", () => {
    expect(stages).toContain("That one is an older draft still waiting for review. Reject one of the two, or change this article's angle.");
    expect(posts).toContain("select: { title: true, primaryKeyword: true, status: true }");
  });
  test("route offers recheck and fix; the desk has both buttons and a reject never saves first", () => {
    expect(route).toContain('z.object({ action: z.literal("recheck") })');
    expect(route).toContain('z.object({ action: z.literal("fix") })');
    expect(route).toContain("if (e instanceof BlogLlmError) throw new HttpError(502");
    expect(desk).toContain('if (action !== "reject" && dirty && !(await save())) return;');
    expect(desk).toContain("Fix it for me");
    expect(desk).toContain('onClick={() => act("recheck")}');
    expect(desk).toContain('data-testid="review-blocked"');
    expect(desk).toContain("Read before your last edit");
    expect(desk).toContain('{!live && post.status !== "rejected" && blocking.length > 0 && (');
  });
});

describe("R1535 Google: index state, not impressions; sitemap re-submitted on publish", () => {
  const posts2 = [
    { id: "a", slug: "one", title: "One", publishedAt: "2026-12-01" },
    { id: "b", slug: "two", title: "Two", publishedAt: "2026-12-17" },
    { id: "c", slug: "three", title: "Three", publishedAt: "2026-12-18" },
  ];
  test("indexed counts PASS verdicts; an indexed article with no impressions is still indexed", () => {
    const t = blogTable([], posts2, {
      "https://www.outlly.com/blog/one": { coverage: "Submitted and indexed", verdict: "PASS", lastCrawl: null },
      "https://www.outlly.com/blog/two": { coverage: "URL is unknown to Google", verdict: "NEUTRAL", lastCrawl: null },
      "https://www.outlly.com/blog/three": { error: "quota" },
    });
    expect(t.totals.indexed).toBe(1);
    expect(t.totals.inspected).toBe(2);
    expect(t.totals.inSearch).toBe(0);
    expect(t.totals.published).toBe(3);
    expect(isIndexed({ coverage: "x", verdict: "PASS", lastCrawl: null })).toBe(true);
    expect(isIndexed({ error: "e" })).toBe(false);
    expect(isIndexed(undefined)).toBe(false);
  });
  test("the Request indexing link opens URL Inspection for that address", () => {
    expect(inspectLink("sc-domain:example.com", "https://www.example.com/blog/x")).toBe("https://search.google.com/search-console/inspect?resource_id=sc-domain%3Aexample.com&id=https%3A%2F%2Fwww.example.com%2Fblog%2Fx");
  });
  test("the main sitemap is the root one, else the most recently read", () => {
    const s = (path: string, lastDownloaded: string | null) => ({ path, lastSubmitted: null, lastDownloaded, errors: 0, warnings: 0, pending: false });
    expect(mainSitemap([s("https://www.example.com/blog.xml", "2026-12-18"), s("https://www.example.com/sitemap.xml", "2026-12-10")], "https://www.example.com")?.path).toBe("https://www.example.com/sitemap.xml");
    expect(mainSitemap([s("https://www.example.com/a.xml", "2026-12-01"), s("https://www.example.com/b.xml", "2026-12-15")], "https://www.example.com")?.path).toBe("https://www.example.com/b.xml");
    expect(mainSitemap([], "https://www.example.com")).toBeNull();
    expect(mainSitemap(undefined)).toBeNull();
  });
  test("submitting a sitemap is a PUT with the write scope; a 403 means the account is not Full", async () => {
    const r = sitemapSubmitRequest("sc-domain:example.com", "tok", "https://www.example.com/sitemap.xml");
    expect(r.url).toBe(`${sitemapsUrl("sc-domain:example.com")}/https%3A%2F%2Fwww.example.com%2Fsitemap.xml`);
    expect(r.init.method).toBe("PUT");
    expect(GSC_WRITE_SCOPE).not.toBe(GSC_SCOPE);
    const { submitOutcome } = await import("../lib/seo/sitemap-submit");
    expect(submitOutcome(204, "t")).toEqual({ at: "t", ok: true, status: 204 });
    expect(submitOutcome(403, "t").restricted).toBe(true);
    expect(submitOutcome(500, "t").ok).toBe(false);
    expect(submitOutcome(500, "t").restricted).toBeUndefined();
  });
  test("the token asks for the scope it was given", () => {
    const { generateKeyPairSync } = require("node:crypto");
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwt = buildJwt({ client_email: "svc@example.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) as string }, 1_700_000_000, GSC_WRITE_SCOPE);
    const claims = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());
    expect(claims.scope).toBe(GSC_WRITE_SCOPE);
  });
  test("the report carries the sitemap list and the account's permission; refusals there never hide the numbers", async () => {
    const { generateKeyPairSync } = require("node:crypto");
    const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
    const cfg = { ok: true as const, account: { client_email: "svc@example.iam.gserviceaccount.com", private_key: pem }, site: "sc-domain:example.com" };
    const google = (deny: boolean) =>
      (async (url: string) => {
        if (url === TOKEN_URL) return Response.json({ access_token: "tok" });
        if (url.includes("/searchAnalytics/")) return Response.json({ rows: [] });
        if (url.includes("urlInspection")) return Response.json({ inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed" } } });
        if (deny) return new Response("no", { status: 403 });
        if (url === sitemapsUrl(cfg.site)) return Response.json({ sitemap: [{ path: "https://www.example.com/sitemap.xml", lastDownloaded: "2026-12-16T21:29:00Z", errors: "0", warnings: "1", isPending: false }] });
        if (url === siteInfoUrl(cfg.site)) return Response.json({ siteUrl: cfg.site, permissionLevel: "siteRestrictedUser" });
        return new Response("?", { status: 404 });
      }) as unknown as typeof fetch;
    const ok = await fetchBlogReport(cfg, ["https://www.example.com/blog/a"], google(false));
    expect(ok.sitemaps).toEqual([{ path: "https://www.example.com/sitemap.xml", lastSubmitted: null, lastDownloaded: "2026-12-16T21:29:00Z", errors: 0, warnings: 1, pending: false }]);
    expect(ok.permission).toBe("siteRestrictedUser");
    const denied = await fetchBlogReport(cfg, ["https://www.example.com/blog/a"], google(true));
    expect(denied.sitemaps).toBeUndefined();
    expect(denied.permission).toBeUndefined();
    expect(denied.inspected["https://www.example.com/blog/a"]).toMatchObject({ verdict: "PASS" });
  });
  test("only an owner or a Full user can submit; the fresh permission wins over the last submit's answer", async () => {
    expect(canSubmitSitemap("siteOwner") && canSubmitSitemap("siteFullUser")).toBe(true);
    expect(canSubmitSitemap("siteRestrictedUser") || canSubmitSitemap("siteUnverifiedUser") || canSubmitSitemap(undefined)).toBe(false);
    const { submitRestricted } = await import("../lib/seo/blog-seo");
    const denied = { at: "t", ok: false, status: 403, restricted: true };
    expect(submitRestricted("siteRestrictedUser", null)).toBe(true);
    expect(submitRestricted("siteFullUser", denied)).toBe(false);
    expect(submitRestricted(undefined, denied)).toBe(true);
    expect(submitRestricted(undefined, null)).toBe(false);
  });
  test("publishing pings IndexNow and re-submits the sitemap; the SEO page shows index state and the ask", () => {
    expect(/void pingIndexNow\([^\n]*\n[^\n]*\n\s*void submitSitemap\(\)/.test(posts)).toBe(true);
    for (const id of ["seo-sitemap", "seo-submit-restricted", "seo-drafts", "seo-ask-google"]) expect(seoPage).toContain(`data-testid="${id}"`);
    expect(seoPage).toContain("In Google's index");
    expect(seoPage).toContain("Request indexing in Search Console");
  });
});

describe("R1535 free to paid", () => {
  const d = (s: string) => new Date(s + "T10:00:00Z");
  const users = [
    { id: "u1", email: "a@x.com", createdAt: d("2026-10-01") },
    { id: "u2", email: "b@x.com", createdAt: d("2026-10-05") },
    { id: "u3", email: "c@x.com", createdAt: d("2026-12-01") },
    { id: "u4", email: "d@x.com", createdAt: d("2026-12-10") },
    { id: "s1", email: "x.1@sample.test", createdAt: d("2026-12-02") },
  ];
  const pay = (userId: string, at: string, x: Partial<ConversionPayment> = {}): ConversionPayment => ({ userId, createdAt: d(at), status: "succeeded", purpose: "plan", amountMinor: 49900, sample: false, ...x });

  test("only real plan payments count", () => {
    expect(isRealPlanPayment(pay("u1", "2026-10-02"))).toBe(true);
    expect(isRealPlanPayment(pay("u1", "2026-10-02", { purpose: "renewal" }))).toBe(true);
    expect(isRealPlanPayment(pay("u1", "2026-10-02", { purpose: "topup" }))).toBe(false);
    expect(isRealPlanPayment(pay("u1", "2026-10-02", { status: "failed" }))).toBe(false);
    expect(isRealPlanPayment(pay("u1", "2026-10-02", { status: "refunded" }))).toBe(false);
    expect(isRealPlanPayment(pay("u1", "2026-10-02", { amountMinor: 0 }))).toBe(false);
    expect(isRealPlanPayment(pay("u1", "2026-10-02", { sample: true }))).toBe(false);
  });
  test("nobody paid: 0%, said as no payments yet", () => {
    const c = freeToPaid(users, [], "sample.test", { from: d("2026-11-20"), end: d("2026-12-19") });
    expect(c.allTime).toEqual({ users: 4, paid: 0, rate: 0 });
    expect(c.window).toEqual({ users: 2, paid: 0, rate: 0 });
    expect(c.payments).toBe(0);
    expect(c.medianDays).toBeNull();
    expect(conversionCard(c)).toMatchObject({ label: "Free to paid", value: "0%", sub: "No payments yet · 0 of 4 accounts paid" });
  });
  test("one person per conversion, sample and top-ups left out, window follows the sign-up date", () => {
    const c = freeToPaid(users, [pay("u1", "2026-10-04"), pay("u1", "2026-11-04", { purpose: "renewal" }), pay("u3", "2026-12-11"), pay("u2", "2026-10-06", { purpose: "topup" }), pay("s1", "2026-12-03"), pay("ghost", "2026-12-03")], "sample.test", { from: d("2026-11-20"), end: d("2026-12-19") });
    expect(c.allTime).toEqual({ users: 4, paid: 2, rate: 0.5 });
    expect(c.window).toEqual({ users: 2, paid: 1, rate: 0.5 });
    expect(c.payments).toBe(3);
    expect(c.medianDays).toBe(7);
    expect(conversionCard(c).sub).toBe("2 of 4 accounts paid · 50% of the last 30 days' sign-ups");
    expect(conversionCard(c).hint).toContain("within 7 days");
  });
  test("one account is singular", async () => {
    const { ofAccounts } = await import("../lib/admin/conversion-core");
    expect(ofAccounts(0, 1)).toBe("0 of 1 account");
    expect(ofAccounts(2, 8)).toBe("2 of 8 accounts");
  });
  test("labels", () => {
    expect(conversionLabel(null)).toBe("No sign-ups");
    expect(conversionLabel({ users: 0, paid: 0, rate: null })).toBe("No sign-ups");
    expect(conversionLabel({ users: 1000, paid: 3, rate: 0.003 })).toBe("<1%");
    expect(conversionLabel({ users: 100, paid: 4, rate: 0.04 })).toBe("4%");
    expect(conversionLabel({ users: 1000, paid: 45, rate: 0.045 })).toBe("4.5%");
    expect(conversionLabel({ users: 8, paid: 2, rate: 0.25 })).toBe("25%");
  });
  test("both Overviews and Analytics show it; Paying now leaves gifts and sample out", () => {
    expect(overviewPage).toContain("const conv = conversionCard(k.conversion);");
    expect(overviewPage).toContain("<Kpi i={at()} label={conv.label} value={conv.value} sub={conv.sub} hint={conv.hint} />");
    expect(aurora).toContain("conversionCard(k.conversion),");
    expect(analyticsPage).toContain("<ConversionKpi c={r.conversion} span={span} />");
    expect(analytics).toContain("conversion: freeToPaid(accountEmails, payments, SAMPLE_DOMAIN, { from, end })");
    expect(analytics).toContain('priceMinor: { gt: 0 }, sample: false, provider: { notIn: [...GIFT_PROVIDERS] } }, select: { userId: true }');
    expect(metrics).toContain("conversion: freeToPaid(users, planPays, SAMPLE_DOMAIN, { from: d30, end: now })");
  });
});
