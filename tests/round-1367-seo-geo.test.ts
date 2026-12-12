/*
 * R1367: search and AI-search groundwork. One page list, one definition of the product, and every public page
 * with a share picture and the right structured data.
 *
 * What is held here:
 *  1. The page list (lib/marketing/page-registry.ts): unique paths and picture keys, the feature and audience rows
 *     read from the pages' own data, every path open in the middleware (signed out, and in waitlist mode), every
 *     share card's text short enough to fit.
 *  2. The sitemap is that list: every live page once, a date only where the page has one.
 *  3. /llms.txt and /llms-full.txt: the definition word for word, every page, the platforms sentence by status,
 *     and none of the words the copy rules out.
 *  4. Structured data: Organization and WebSite once, from the marketing layout; the product with an Offer per plan
 *     on sale and no rating; nothing invented when the plans cannot be read.
 *  5. pageMeta() and the share pictures: every indexable marketing page has a picture, the picture routes answer 404
 *     for anything that is not a listed page or a published article.
 *  6. The corrected answers: the three seeded FAQ answers (both shipped wordings), the guides, the blog writer's
 *     feature lines and brand facts (and a saved setting that still holds the old ones).
 *  7. The links: the footer's five groups point at listed pages, the home sections link to the full pages, an
 *     article may link to the listed product pages.
 *  8. Small fixes: the sign-in stylesheet in the CSP, the waitlist page out of search, plan lines without "unlimited".
 */
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Metadata } from "next";

const { db } = await import("../lib/db");
const { PUBLIC_PAGES, GROUP_LABEL, pageByOgKey, pageByPath, pagesFor, pagesIn } = await import("../lib/marketing/page-registry");
const { livePages, publicPaths } = await import("../lib/marketing/public-pages");
const { FEATURE_PAGES, SOLUTION_PAGES, FEATURES_HUB, productPagePath } = await import("../lib/marketing/product-pages");
const product = await import("../lib/marketing/product");
const { pageMeta, ogKey, ogImagePath, ogImage, blogOgImagePath, OG_SIZE } = await import("../lib/marketing/meta");
const { cardTitle, cardNote, cardFontSize } = await import("../lib/marketing/og-card");
const { siteJsonLd, softwareAppJsonLd, SOCIAL_PROFILES, SITE_SUMMARY } = await import("../lib/marketing/site-jsonld");
const { llmsText, llmsFullText } = await import("../lib/marketing/llms");
const { publicLimit, planLimits } = await import("../lib/marketing/plan-copy");
const { GUIDES, guideBySlug } = await import("../lib/marketing/guides");
const { PUBLISH_FAQ_A, INSTAGRAM_FAQ_A, X_FAQ_A, FAQS, HERO } = await import("../lib/marketing/content");
const { ensureFaq, OLD_CONNECT_ANSWERS } = await import("../lib/support/faq");
const { BLOG_DEFAULT, BLOG_FEATURES_DEFAULT, BLOG_BRAND_LINES_DEFAULT, upgradeBlogDefaults } = await import("../lib/blog/config");
const { STATIC_LINKS, pageLinks, allowedLinks } = await import("../lib/blog/job");
const { getConfig, saveConfig } = await import("../lib/settings");
const { buildCsp } = await import("../lib/csp");
const { siteUrl } = await import("../lib/site-url");
const sitemap = (await import("../app/sitemap")).default;
const llmsRoute = await import("../app/llms.txt/route");
const llmsFullRoute = await import("../app/llms-full.txt/route");
const ogRoute = await import("../app/og/[name]/route");
const ogBlogRoute = await import("../app/og/blog/[slug]/route");

const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const walk = (d: string): string[] => readdirSync(join(ROOT, d)).flatMap((n) => (statSync(join(ROOT, d, n)).isDirectory() ? walk(`${d}/${n}`) : [`${d}/${n}`]));
const BASE = "https://www.outlly.com";
const LONG_DASH = /[\u2013\u2014]/;
/** The sentence the brief fixes as the one definition of the product. */
const DEFINITION = "Outlly is an AI-powered content growth platform that helps creators, businesses and agencies create, adapt, publish, manage and understand social media content across supported platforms.";
const ALL7 = ["instagram", "youtube", "x", "tiktok", "threads", "facebook", "linkedin"] as never;
const CORE3 = ["instagram", "youtube", "x"] as never;

afterAll(async () => {
  await db.faqItem.deleteMany({ where: { question: { startsWith: "r1367 " } } });
  await db.setting.deleteMany({ where: { key: { in: ["blog", "migrate:faq-connect-1367"] } } });
});

describe("the one definition", () => {
  test("is the brief's sentence, and the tagline is The Content Growth Engine", () => {
    expect(product.ENTITY_DEFINITION).toBe(DEFINITION);
    expect(product.TAGLINE).toBe("The Content Growth Engine");
    expect(SITE_SUMMARY).toBe(DEFINITION);
    expect(product.VALUE_PROP.startsWith("Create, adapt, publish and understand your content across platforms, all from one place.")).toBe(true);
    expect(product.SHORT_DESCRIPTION.length).toBeLessThanOrEqual(160);
  });
  test("the home page: brand first in a title of 60 characters or fewer, a description of 160 or fewer, the tagline over the headline", () => {
    const home = read("app/(marketing)/page.tsx");
    const title = home.match(/absolute: "([^"]+)"/)?.[1] ?? "";
    expect(title.startsWith("Outlly: The Content Growth Engine")).toBe(true);
    expect(title.length).toBeLessThanOrEqual(60);
    const description = home.match(/const DESCRIPTION =\s*"([^"]+)"/)?.[1] ?? "";
    expect(description.length).toBeGreaterThanOrEqual(110);
    expect(description.length).toBeLessThanOrEqual(160);
    expect(HERO.eyebrow).toBe(product.TAGLINE);
    expect(FAQS[0].q).toBe(product.PRODUCT_QA[0].q);
  });
  test("a page with no title of its own falls back to the same words (root layout)", () => {
    const root = read("app/layout.tsx");
    expect(root).toContain('title: { default: `Outlly: ${TAGLINE}`, template: "%s \u00b7 Outlly" },');
    expect(root).toContain("description: SHORT_DESCRIPTION,");
    expect(root).not.toContain("track every destination");
  });
  test("the product copy keeps to the rules: no long dashes, no 'unlimited', no rating or testimonial", () => {
    const copy = JSON.stringify([product.PRODUCT_FEATURES, product.LIMITATIONS, product.PRODUCT_QA, product.AUDIENCES, product.PILLARS, product.WORKFLOW, product.INTEGRATIONS]);
    expect(LONG_DASH.test(copy)).toBe(false);
    expect(copy).not.toMatch(/unlimited/i);
    expect(copy).not.toMatch(/#1|testimonial|rated \d|\d(\.\d)? stars/i);
  });
});

describe("the page list", () => {
  const paths = PUBLIC_PAGES.map((p) => p.path);
  test("every path is listed once, starts with a slash and has no trailing slash", () => {
    expect(new Set(paths).size).toBe(paths.length);
    for (const p of paths) expect(p === "/" || /^\/[a-z0-9/-]+[a-z0-9]$/.test(p)).toBe(true);
    expect(paths[0]).toBe("/");
    for (const must of ["/features", "/pricing", "/integrations", "/about", "/guides", "/compare", "/blog", "/help", "/privacy", "/terms"]) expect(paths).toContain(must);
  });
  test("the feature and audience rows are the pages' own data", () => {
    expect(pagesIn("feature").map((p) => p.path)).toEqual(FEATURE_PAGES.map(productPagePath));
    expect(pagesIn("solution").map((p) => p.path)).toEqual(SOLUTION_PAGES.map(productPagePath));
    expect(FEATURE_PAGES).toHaveLength(8);
    expect(SOLUTION_PAGES).toHaveLength(3);
    expect(pageByPath(FEATURES_HUB.path)?.group).toBe("core");
    for (const p of [...FEATURE_PAGES, ...SOLUTION_PAGES]) {
      const row = pageByPath(productPagePath(p))!;
      expect(row.note).toBe(p.description);
      expect(row.updated).toBe(p.updated);
      expect(row.schema.includes("HowTo")).toBe(!!p.steps);
    }
    expect(pageByPath("/features/")?.path).toBe("/features"); // a trailing slash finds the same row
  });
  test("every row names Organization and WebSite, has a note without long dashes, and a real day when it has a date", () => {
    for (const p of PUBLIC_PAGES) {
      expect(p.schema).toContain("Organization");
      expect(p.schema).toContain("WebSite");
      expect(p.note.length).toBeGreaterThanOrEqual(15);
      expect(LONG_DASH.test(p.label + p.note + (p.card ?? ""))).toBe(false);
      if (p.updated) {
        expect(p.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(Number.isFinite(Date.parse(p.updated))).toBe(true);
      }
      expect(p.priority).toBeGreaterThan(0);
      expect(p.priority).toBeLessThanOrEqual(1);
      expect(GROUP_LABEL[p.group]).toBeTruthy();
    }
    // pages that change with live data carry no date: a date that is not true is worse than none
    for (const live of ["/pricing", "/integrations", "/status", "/help", "/blog"]) expect(pageByPath(live)?.updated).toBeUndefined();
  });
  test("every path is open in the middleware, signed out and in waitlist mode", () => {
    const mw = read("middleware.ts");
    const list = (name: string) => JSON.parse(mw.match(new RegExp(`const ${name} = (\\[[^\\]]*\\]);`))![1]) as string[];
    const open = (exact: string[], prefix: string[]) => (p: string) => exact.includes(p) || prefix.some((x) => p.startsWith(x));
    const signedOut = open(list("OPEN"), list("OPEN_PREFIX"));
    const waitlist = open(list("WAITLIST_OPEN"), list("WAITLIST_PREFIX"));
    for (const p of paths) {
      expect(signedOut(p)).toBe(true);
      expect(waitlist(p)).toBe(true);
    }
    // /pricing and /features are pages now, not redirects to a section of the home page
    expect(mw).toContain('const SECTION_ALIASES: Record<string, string> = { "/faq": "/#faq" };');
  });
  test("the comparison pages leave the list when the admin switches them off", () => {
    const off = pagesFor({ pages: { versus: false } } as never).map((p) => p.path);
    expect(off.some((p) => p.startsWith("/compare"))).toBe(false);
    expect(off).toContain("/features");
    expect(pagesFor(null).length).toBe(PUBLIC_PAGES.length);
  });
  test("share pictures: one key per page, and the card's words fit", () => {
    const keys = PUBLIC_PAGES.map((p) => ogKey(p.path));
    expect(new Set(keys).size).toBe(keys.length);
    for (const p of PUBLIC_PAGES) {
      const key = ogKey(p.path);
      expect(key).toMatch(/^[a-z0-9-]{1,90}$/);
      expect(pageByOgKey(key)).toBe(p);
      expect(cardTitle(p).length).toBeLessThanOrEqual(64); // set at 62px or larger
      expect(cardFontSize(cardTitle(p))).toBeGreaterThanOrEqual(62);
      expect(cardNote(p.note).length).toBeLessThanOrEqual(121);
    }
    expect(ogKey("/")).toBe("home");
    expect(ogKey("/features/ai-shorts-clipper")).toBe("features-ai-shorts-clipper");
    expect(ogKey("/pricing?ref=a#top")).toBe("pricing");
  });
});

describe("the sitemap is the page list", () => {
  test("every live page once, with a date only where the page has one; blog and workshops come from their tables", async () => {
    const src = read("app/sitemap.ts");
    expect(src).toContain("return (await livePages())");
    expect(src).not.toContain("lastModified: now, changeFrequency: \"monthly\""); // no static page is stamped with the time of the request any more
    const base = siteUrl();
    const sm = await sitemap();
    const urls = sm.map((u) => u.url);
    expect(new Set(urls).size).toBe(urls.length);
    const live = await livePages();
    expect(await publicPaths()).toEqual(live.map((p) => p.path));
    for (const p of live) {
      const row = sm.find((u) => u.url === `${base}${p.path}`);
      expect(row).toBeTruthy();
      if (p.path === "/blog") continue; // dated by the newest article
      expect(row!.changeFrequency).toBe(p.changefreq);
      expect(row!.priority).toBe(p.priority);
      if (p.updated) expect(new Date(row!.lastModified as Date).toISOString().slice(0, 10)).toBe(p.updated);
      else expect(row!.lastModified).toBeUndefined();
    }
    expect(urls).toContain(`${base}/features/ai-shorts-clipper`);
    expect(urls).toContain(`${base}/for/creators`);
    expect(urls.some((u) => /\/(home|login|signup|admin|api)(\/|$)/.test(u.slice(base.length)))).toBe(false);
  });
});

describe("/llms.txt and /llms-full.txt", () => {
  const short = llmsText(`${BASE}/`, { compare: true, clips: true, live: ALL7 });
  test("the short file opens with the definition and links every listed page", () => {
    expect(short.startsWith(`# Outlly\n\n> ${DEFINITION}\n`)).toBe(true);
    expect(short).toContain("Outlly is positioned as the Content Growth Engine.");
    for (const p of PUBLIC_PAGES) expect(short).toContain(`](${BASE}${p.path === "/" ? "/" : p.path})`);
    expect(short).toContain(`${BASE}/llms-full.txt`);
    expect(short).toContain("It is not Outly or Outllyr");
  });
  test("platforms by status: the supported ones are named as supported, the rest never are", () => {
    expect(product.platformsLine(CORE3).startsWith("Supported for publishing: Instagram, YouTube and X.")).toBe(true);
    const seven = product.platformsLine(ALL7);
    // R1469: LinkedIn is confirmed; Threads and Facebook are limited while Meta reviews; TikTok still waits on TikTok.
    expect(seven.startsWith("Supported for publishing: Instagram, YouTube, X and LinkedIn.")).toBe(true);
    expect(seven).toMatch(/TikTok/);
    expect(seven.split(".")[0]).not.toMatch(/TikTok/);
    expect(product.integrationStatus("tiktok" as never, ALL7)).toBe("rolling-out");
    expect(product.integrationStatus("tiktok" as never, CORE3)).toBe("not-open");
    expect(product.integrationStatus("tiktok" as never, ALL7, ["tiktok"] as never)).toBe("supported");
    expect(product.integrationStatus("x" as never, [])).toBe("supported");
    expect(product.CONFIRMED_EXTRA).toEqual(["linkedin"]);
  });
  test("the home page, the help assistant and the trust count call a platform live by the same rule as the pages", () => {
    // Saved app keys alone do not make a platform live in public: only the supported ones count.
    expect(product.publicLive(ALL7 as never)).toEqual(["instagram", "youtube", "x", "linkedin"] as never); // R1469
    expect(product.publicLive(ALL7 as never, ["tiktok"] as never)).toContain("tiktok");
    expect(product.publicLive([] as never)).toEqual([]);
    // The refreshed Platforms section takes the saved keys from the page and applies the same public rule; it nests the ticker.
    const platforms = read("components/marketing/Platforms.tsx");
    expect(platforms).toContain("const live = publicLive(configured);");
    expect(platforms).toContain("<LogoTicker configured={configured} />");
    const ticker = read("components/marketing/LogoTicker.tsx");
    expect(ticker).toContain("const keyed = configured ?? await liveNow();");
    expect(ticker).toContain("const live = publicLive(keyed);");
    expect(ticker).toContain("platformAvailability(p, keyed).label");
    const home = read("app/(marketing)/page.tsx");
    expect(home).toContain("const live = publicLive(keyed);");
    expect(home).toContain("<Platforms configured={keyed} />");
    expect(home).toContain("<Hero showHow={on(\"how\")} beta={beta} live={live} />");
    expect(read("lib/support/knowledge.ts")).toContain("const live = publicLive(keyed);");
    expect(read("lib/marketing/trust-stats.ts")).toContain("platforms: publicLive(live).length");
  });
  test("switching a public page off in the admin refreshes the sitemap at once", () => {
    const route = read("app/api/admin/landing/route.ts");
    expect(route).toContain('if (b.pages) {');
    expect(route).toContain('revalidatePath("/sitemap.xml");');
  });
  test("with the comparison pages off they are not linked", () => {
    const off = llmsText(BASE, { compare: false });
    expect(off).not.toContain("/compare");
    expect(off).toContain(`${BASE}/features`);
  });
  test("the routes answer as plain text from the live plan rows, and neither file says 'unlimited' or uses a long dash", async () => {
    for (const route of [llmsRoute, llmsFullRoute]) {
      const res = await route.GET();
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("public, max-age=300");
      const body = await res.text();
      expect(body).toContain(DEFINITION);
      expect(body).not.toMatch(/unlimited/i);
      expect(LONG_DASH.test(body)).toBe(false);
    }
  });
  test("the full file carries every feature, every question, what Outlly does not do, and the plans as passed in", async () => {
    const rows = await (await import("../lib/billing/plans")).copyPlans();
    const full = llmsFullText(BASE, { compare: true, clips: true, live: CORE3, plans: rows as never, generated: "2026-12-04" });
    expect(full.startsWith("# Outlly: full product reference")).toBe(true);
    for (const h of ["## What Outlly is", "## Facts that are easy to get wrong", "## Who it is for", "## What it does", "## Platforms", "## Plans and prices", "## What Outlly does not do", "## Questions and answers", "## How-to guides", "## All public pages", "## Contact"]) expect(full).toContain(h);
    for (const f of product.PRODUCT_FEATURES) expect(full).toContain(f.name);
    for (const qa of product.PRODUCT_QA) expect(full).toContain(`### ${qa.q}`);
    for (const p of rows.filter((r) => r.state === "available")) expect(full).toContain(`- ${p.name} (`);
    expect(full).toContain("2026-12-04");
    expect(full).not.toMatch(/unlimited/i);
  });
  test("a plan line never says 'unlimited' in public", () => {
    expect(publicLimit("unlimited posts")).toBe("no set limit on posts");
    expect(publicLimit("45 posts a month")).toBe("45 posts a month");
    expect(read("lib/marketing/llms.ts")).toContain(".map(publicLimit)");
    expect(read("app/(marketing)/pricing/page.tsx")).toContain("publicLimit");
    expect(typeof planLimits).toBe("function");
  });
});

describe("structured data", () => {
  test("Organization and WebSite come once, from the marketing layout", () => {
    const layout = read("app/(marketing)/layout.tsx");
    expect(layout).toContain("<JsonLd data={siteJsonLd(siteUrl())} />");
    const callers = walk("app/(marketing)").filter((f) => /\.tsx$/.test(f) && /siteJsonLd\(/.test(read(f)));
    expect(callers).toEqual(["app/(marketing)/layout.tsx"]);
    const ld = siteJsonLd(`${BASE}/`);
    const [org, site] = ld["@graph"];
    expect(ld["@graph"]).toHaveLength(2);
    expect(org).toMatchObject({ "@type": "Organization", "@id": `${BASE}/#organization`, name: "Outlly", slogan: "The Content Growth Engine", url: `${BASE}/`, description: DEFINITION });
    expect((org as { sameAs?: string[] }).sameAs).toEqual([...SOCIAL_PROFILES]);
    expect(site).toMatchObject({ "@type": "WebSite", "@id": `${BASE}/#website`, publisher: { "@id": `${BASE}/#organization` } });
    expect(siteJsonLd(BASE, [])["@graph"][0]).not.toHaveProperty("sameAs");
  });
  test("the product: an Offer for each plan on sale, the price as the row has it, nothing for a hidden plan", () => {
    const app = softwareAppJsonLd(BASE, [
      { name: "Free", state: "available", priceMinor: 0, currency: "INR", interval: "month" },
      { name: "Starter", state: "available", priceMinor: 39900, currency: "INR", interval: "month" },
      { name: "Yearly", state: "available", priceMinor: 399000, currency: "INR", interval: "year" },
      { name: "Soon", state: "coming-soon", priceMinor: 99900, currency: "INR" },
      { name: "Hidden", state: "hidden", priceMinor: 500, currency: "INR" },
    ]);
    expect(app).toMatchObject({ "@type": "SoftwareApplication", "@id": `${BASE}/#software`, name: "Outlly", description: DEFINITION, applicationCategory: "BusinessApplication", operatingSystem: "Web", publisher: { "@id": `${BASE}/#organization` } });
    const offers = (app as unknown as { offers: { name: string; price: string; priceCurrency: string; category: string; url: string; priceSpecification?: { billingDuration: string } }[] }).offers;
    expect(offers.map((o) => [o.name, o.price, o.priceCurrency, o.category])).toEqual([
      ["Free plan", "0", "INR", "free"],
      ["Starter plan", "399.00", "INR", "subscription"],
      ["Yearly plan", "3990.00", "INR", "subscription"],
    ]);
    expect(offers[0]).not.toHaveProperty("priceSpecification");
    expect(offers[1].priceSpecification?.billingDuration).toBe("P1M");
    expect(offers[2].priceSpecification?.billingDuration).toBe("P1Y");
    for (const o of offers) expect(o.url).toBe(`${BASE}/pricing`);
    expect(app.featureList).toEqual(product.PRODUCT_FEATURES.map((f) => f.name));
  });
  test("no rating, no review, and no offers at all when the plans cannot be read", () => {
    const none = softwareAppJsonLd(BASE);
    expect(none).not.toHaveProperty("offers");
    const text = JSON.stringify([none, softwareAppJsonLd(BASE, [{ name: "Free", state: "available", priceMinor: 0, currency: "INR" }]), siteJsonLd(BASE)]);
    expect(text).not.toMatch(/aggregateRating|"review"|ratingValue|reviewCount/);
  });
  test("an article names its picture and a publisher with a logo", () => {
    const blog = read("lib/blog/public.ts");
    expect(blog).toContain("image: [`${base}/og/blog/${p.slug}.png`],");
    expect(blog).toContain("publisher: PUBLISHER(base),");
    expect(blog).toContain('"@id": `${base}/#organization`');
  });
});

describe("page metadata and share pictures", () => {
  test("pageMeta always writes the canonical, the Open Graph block with a 1200x630 picture and a large card", () => {
    const m = pageMeta({ title: "AI Shorts Clipper", description: "d".repeat(120), path: "/features/ai-shorts-clipper" }) as Metadata & { openGraph: Record<string, unknown>; twitter: Record<string, unknown> };
    expect(m.title).toBe("AI Shorts Clipper");
    expect(m.alternates).toEqual({ canonical: "/features/ai-shorts-clipper" });
    expect(m.openGraph).toMatchObject({ type: "website", siteName: "Outlly", url: "/features/ai-shorts-clipper", title: "AI Shorts Clipper \u00b7 Outlly" });
    expect(m.openGraph.images).toEqual([{ url: "/og/features-ai-shorts-clipper.png", width: 1200, height: 630, alt: "AI Shorts Clipper \u00b7 Outlly" }]);
    expect(m.twitter).toMatchObject({ card: "summary_large_image", images: ["/og/features-ai-shorts-clipper.png"] });
    expect(m.robots).toEqual({ index: true, follow: true });
  });
  test("its options: an exact title, a page kept out of search, an article with its date, a picture of its own", () => {
    const abs = pageMeta({ title: "Outlly pricing: plans for creators", description: "x", path: "/pricing", absoluteTitle: true }) as Metadata & { openGraph: Record<string, unknown> };
    expect(abs.title).toEqual({ absolute: "Outlly pricing: plans for creators" });
    expect(abs.openGraph.title).toBe("Outlly pricing: plans for creators"); // the brand is already in it
    expect(pageMeta({ title: "T", description: "x", path: "/t", index: false }).robots).toEqual({ index: false, follow: true });
    const art = pageMeta({ title: "T", description: "x", path: "/guides/t", type: "article", modified: "2026-12-04", section: "Guides" }) as Metadata & { openGraph: Record<string, unknown> };
    expect(art.openGraph).toMatchObject({ type: "article", modifiedTime: "2026-12-04T00:00:00.000Z", section: "Guides" });
    const own = pageMeta({ title: "T", description: "x", path: "/t", image: "/covers/t.jpg" }) as Metadata & { openGraph: { images: { url: string }[] } };
    expect(own.openGraph.images[0].url).toBe("/covers/t.jpg");
    expect(ogImage("/")).toEqual({ url: "/og/home.png", width: 1200, height: 630 });
    expect(ogImagePath("/compare/outlly-vs-buffer")).toBe("/og/compare-outlly-vs-buffer.png");
    expect(blogOgImagePath("a-post")).toBe("/og/blog/a-post.png");
    expect(OG_SIZE).toEqual({ width: 1200, height: 630 });
  });
  test("every marketing page that can be indexed has a share picture", () => {
    const pages = walk("app/(marketing)").filter((f) => f.endsWith("/page.tsx"));
    expect(pages.length).toBeGreaterThanOrEqual(30);
    const without = pages.filter((f) => !/pageMeta\(|ogImage\(|blogOgImagePath\(/.test(read(f)));
    // the home page has its own drawn picture (opengraph-image.tsx); the rest are pages kept out of search
    expect(without.sort()).toEqual([
      "app/(marketing)/account-deleted/page.tsx",
      "app/(marketing)/page.tsx",
      "app/(marketing)/partners/offer/[token]/page.tsx",
      "app/(marketing)/partners/portal/[token]/page.tsx",
      "app/(marketing)/unsubscribe/page.tsx",
      "app/(marketing)/verify-invoice/page.tsx",
      "app/(marketing)/waitlist/page.tsx",
    ]);
    for (const f of without.filter((f) => f !== "app/(marketing)/page.tsx")) expect(read(f)).toMatch(/robots: \{ index: false/);
    expect(statSync(join(ROOT, "app/(marketing)/opengraph-image.tsx")).isFile()).toBe(true);
    expect(read("app/(marketing)/waitlist/page.tsx")).toContain("robots: { index: false, follow: true }");
  });
  test("/og/<key>.png exists for exactly the listed pages; any other name is a 404", async () => {
    expect(ogRoute.dynamic).toBe("force-static");
    expect(ogRoute.dynamicParams).toBe(false);
    expect(ogRoute.generateStaticParams().map((p) => p.name).sort()).toEqual(PUBLIC_PAGES.map((p) => `${ogKey(p.path)}.png`).sort());
    for (const name of ["nope.png", "home", "home.jpg", "..%2Fhome.png", "HOME.png", `${"a".repeat(91)}.png`]) {
      const res = await ogRoute.GET(new Request(`http://localhost/og/${name}`), { params: Promise.resolve({ name }) });
      expect(res.status).toBe(404);
    }
  });
  test("/og/blog/<slug>.png: only a published article gets a picture", async () => {
    expect(ogBlogRoute.dynamic).toBe("force-dynamic");
    for (const slug of ["r1367-no-such-article.png", "no-extension", "Bad_Name.png", `${"a".repeat(121)}.png`]) {
      const res = await ogBlogRoute.GET(new Request(`http://localhost/og/blog/${slug}`), { params: Promise.resolve({ slug }) });
      expect(res.status).toBe(404);
    }
  });
});

describe("corrected answers", () => {
  test("the three seeded answers no longer ask the visitor for a developer app or a Facebook Page", () => {
    expect(PUBLISH_FAQ_A).not.toMatch(/developer app has to exist/);
    expect(INSTAGRAM_FAQ_A).not.toMatch(/linked to a Facebook Page/);
    expect(INSTAGRAM_FAQ_A).toMatch(/Business or Creator/);
    expect(X_FAQ_A).not.toMatch(/developer app you connect|tiered/);
    expect(X_FAQ_A).toMatch(/paid/i);
    for (const a of [PUBLISH_FAQ_A, INSTAGRAM_FAQ_A, X_FAQ_A]) expect(LONG_DASH.test(a)).toBe(false);
  });
  test("saved FAQ rows holding either shipped wording are corrected once; an answer an admin wrote is left alone", async () => {
    await db.setting.deleteMany({ where: { key: "migrate:faq-connect-1367" } });
    await db.faqItem.deleteMany({ where: { question: { startsWith: "r1367 " } } });
    const olds = OLD_CONNECT_ANSWERS.flatMap((f) => f.old.map((old) => ({ old, answer: f.answer })));
    expect(olds).toHaveLength(6); // two answers shipped in two wordings, two in one
    for (const [i, o] of olds.entries()) await db.faqItem.create({ data: { category: "Publishing", question: `r1367 old ${i}`, answer: o.old } });
    await db.faqItem.create({ data: { category: "Publishing", question: "r1367 admin", answer: "An answer the admin wrote about a developer app." } });
    await ensureFaq();
    for (const [i, o] of olds.entries()) expect((await db.faqItem.findFirst({ where: { question: `r1367 old ${i}` } }))?.answer).toBe(o.answer);
    expect((await db.faqItem.findFirst({ where: { question: "r1367 admin" } }))?.answer).toBe("An answer the admin wrote about a developer app.");
    // once only: an admin who pastes the old text back on purpose keeps it
    await db.faqItem.create({ data: { category: "Publishing", question: "r1367 again", answer: olds[0].old } });
    await ensureFaq();
    expect((await db.faqItem.findFirst({ where: { question: "r1367 again" } }))?.answer).toBe(olds[0].old);
  });
  test("the guides: Instagram's own login, X through Outlly on paid plans, analytics for Reels and Shorts only", () => {
    const all = JSON.stringify(GUIDES);
    expect(LONG_DASH.test(all)).toBe(false);
    expect(all).not.toMatch(/linked to a Facebook Page|API tier|developer app/i);
    const ig = guideBySlug("connect-instagram-business-account")!;
    expect(ig.faq.map((f) => f.q)).toContain("Do I need a Facebook Page?");
    expect(JSON.stringify(ig)).not.toContain("Why does it need Facebook?");
    const x = JSON.stringify(guideBySlug("schedule-x-posts")!);
    expect(x).toMatch(/paid plan/i);
    expect(x).toMatch(/140 seconds/);
    expect(JSON.stringify(guideBySlug("track-reels-shorts-analytics")!)).toMatch(/published through Outlly/);
    for (const g of GUIDES) {
      expect(g.description.length).toBeGreaterThanOrEqual(110);
      expect(g.description.length).toBeLessThanOrEqual(160);
    }
  });
});

describe("the blog writer", () => {
  const OLD_REFS = [
    { id: "scheduler", name: "Cross-platform scheduler", helpsWith: "posting the same piece to Instagram, YouTube, X, TikTok, Facebook, Threads and LinkedIn from one place", href: "/#features" },
    { id: "analytics", name: "Unified analytics", helpsWith: "seeing what performed across every platform in one view", href: "/#features" },
  ];
  const OLD_LINES = ["Outlly is a creator tool for planning, captioning, scheduling and measuring posts across social platforms.", "Outlly is made by a small team in India and used by creators worldwide."];
  test("its feature lines name only what works today and link to listed pages; its first brand fact is the definition", () => {
    const text = JSON.stringify(BLOG_FEATURES_DEFAULT);
    expect(text).not.toMatch(/TikTok|every platform/); // R1374: Threads, Facebook and LinkedIn are open
    for (const f of BLOG_FEATURES_DEFAULT) expect(pageByPath(f.href)?.group).toBe("feature");
    expect(BLOG_DEFAULT.featureRefs).toBe(BLOG_FEATURES_DEFAULT);
    expect(BLOG_BRAND_LINES_DEFAULT[0]).toBe(DEFINITION);
    expect(BLOG_DEFAULT.brandLines).toEqual(BLOG_BRAND_LINES_DEFAULT);
    expect(BLOG_BRAND_LINES_DEFAULT.join(" ")).not.toMatch(/worldwide|used by/);
  });
  test("a saved setting that still holds the old lines reads as today's; a line an admin wrote stays", async () => {
    const mine = { id: "scheduler", name: "My scheduler", helpsWith: "something I wrote", href: "/#features" };
    const up = upgradeBlogDefaults({ featureRefs: [...OLD_REFS, mine], brandLines: [...OLD_LINES] });
    expect(up.featureRefs![0]).toEqual(BLOG_FEATURES_DEFAULT.find((f) => f.id === "scheduler")!);
    expect(up.featureRefs![1]).toEqual(BLOG_FEATURES_DEFAULT.find((f) => f.id === "analytics")!);
    expect(up.featureRefs![2]).toEqual(mine);
    expect(up.brandLines).toEqual(BLOG_BRAND_LINES_DEFAULT);
    const mixed = upgradeBlogDefaults({ featureRefs: [], brandLines: [OLD_LINES[1], "We answer every email."] });
    expect(mixed.brandLines).toEqual(["Outlly is made by a small team in India.", "We answer every email."]);
    expect(upgradeBlogDefaults({})).toEqual({ featureRefs: [], brandLines: [] });
    // through the settings store: what the generator and the admin form read
    await saveConfig("blog", { ...BLOG_DEFAULT, featureRefs: [...OLD_REFS], brandLines: [...OLD_LINES] } as never);
    const cfg = await getConfig("blog");
    expect(JSON.stringify(cfg.featureRefs)).not.toMatch(/TikTok|every platform/);
    expect(cfg.brandLines[0]).toBe(DEFINITION);
    await db.setting.deleteMany({ where: { key: "blog" } });
  });
  test("an article may link to the listed product pages and guides, and never to a page that is switched off", async () => {
    const links = await pageLinks();
    const hrefs = links.map((l) => l.href);
    for (const must of ["/features", "/pricing", "/integrations", "/about", "/compare", "/guides", "/features/ai-shorts-clipper", "/for/creators", "/guides/schedule-instagram-reels"]) expect(hrefs).toContain(must);
    expect(hrefs.some((h) => h.startsWith("/compare/"))).toBe(false);
    expect(hrefs.some((h) => STATIC_LINKS.some((s) => s.href === h))).toBe(false); // nothing listed twice
    const live = new Set((await livePages()).map((p) => p.path));
    for (const h of hrefs) expect(live.has(h)).toBe(true);
    for (const l of links) expect(l.label.length).toBeGreaterThan(3);
    const all = (await allowedLinks()).map((l) => l.href);
    for (const s of STATIC_LINKS) expect(all).toContain(s.href);
    for (const h of hrefs) expect(all).toContain(h);
    const card = read("components/blog/BlogCtaCard.tsx");
    expect(card).toContain('<Link href="/features"');
    expect(card).not.toContain("every platform");
  });
});

describe("links between the pages", () => {
  const footer = read("components/marketing/Footer.tsx");
  // The sticker footer lists each link as ["/path", "Label"] inside its column.
  const cols = footer.split("const COLUMNS")[1].split("] as const;")[0];
  const linkHrefs = (s: string) => [...s.matchAll(/\["(\/[^"]*)", "/g)].map((m) => m[1]);
  const hrefs = linkHrefs(cols);
  test("the footer's page links are all listed pages, and Solutions is the audience pages", () => {
    const listed = new Set(PUBLIC_PAGES.map((p) => p.path));
    for (const h of hrefs.filter((h) => !h.startsWith("/#"))) expect(listed.has(h)).toBe(true);
    expect(hrefs.length).toBeGreaterThan(10);
    const solutions = cols.split('title: "Solutions"')[1].split("\n")[0];
    expect(linkHrefs(solutions).sort()).toEqual(SOLUTION_PAGES.map(productPagePath).sort());
    for (const p of ["/features", "/pricing", "/integrations", "/about", "/guides", "/blog"]) expect(hrefs).toContain(p);
    expect(footer).toContain("Create, adapt, publish and understand your content across platforms, all from one place.");
    expect(footer).not.toContain("See exactly what happened to each one");
  });
  test("each home section links to the page that holds the full version", () => {
    expect(read("components/marketing/Features.tsx")).toContain('<Link href="/features" className="');
    expect(read("components/marketing/Pricing.tsx")).toContain('<Link href="/pricing"');
    expect(read("components/marketing/Platforms.tsx")).toContain('<Link href="/integrations" className="bx-link');
  });
  test("pricing.outlly.com lands on the pricing page", () => {
    expect(read("lib/hosts.ts")).toContain('"pricing.outlly.com": { landing: "/pricing", keep: ["/pricing"] }');
  });
});

describe("small fixes", () => {
  test("the CSP lets Google's sign-in script load its stylesheet", () => {
    for (const dev of [true, false]) expect(buildCsp("n0nce", dev)).toContain("style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style");
  });
});
