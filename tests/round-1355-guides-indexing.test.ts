/*
 * R1355: Search Console fixes and the how-to guides.
 * 1. robots.txt said "Host: http://localhost:3040" live: the Render build has no APP_URL, and the file was built once
 *    with the fallback. robots.ts now answers per request from siteUrl(), which never says localhost in production.
 * 2. /partners, /blog and /blog/* answered 307 to /waitlist ("Page with redirect", 5 URLs; "Discovered, currently not
 *    indexed", 3 categories): the marketing lists in the middleware did not know them. They are open now, as is /guides.
 * 3. /guides and /guides/<slug>: ten "how to ..." pages (the searches people type), listed in the sitemap and the footer.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { middleware, noIndex } from "../middleware";
import robots from "../app/robots";
import { GUIDES, GUIDE_SLUGS, guideBySlug, guideUpdated, guideWordCount } from "../lib/marketing/guides";
import { LOCAL_URL, PRODUCTION_URL, siteUrl } from "../lib/site-url";

const read = (p: string) => readFileSync(p, "utf8");
const realFetch = globalThis.fetch;
const realNow = Date.now;
const hadAppUrl = process.env.APP_URL;
const hadNodeEnv = process.env.NODE_ENV;
let waitlist = true;
let skew = 0;

async function hit(path: string, on: boolean) {
  waitlist = on;
  skew += 60_000;
  Date.now = () => realNow() + skew;
  const res = await middleware(new NextRequest(new URL(path, "http://localhost:3100")));
  return { status: res.status, location: res.headers.get("location"), robots: res.headers.get("x-robots-tag") };
}

beforeAll(() => {
  if (!process.env.APP_URL) process.env.APP_URL = "http://localhost:3100";
  globalThis.fetch = (async (u: string | URL | Request) => {
    if (String(u instanceof Request ? u.url : u).includes("/api/maintenance")) return new Response(JSON.stringify({ maintenance: false, waitlist, hide: [] }), { headers: { "content-type": "application/json" } });
    return realFetch(u as Request);
  }) as typeof fetch;
});
afterAll(async () => {
  await hit("/", false);
  Date.now = realNow;
  globalThis.fetch = realFetch;
  if (hadAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = hadAppUrl;
  process.env.NODE_ENV = hadNodeEnv;
});

describe("R1355 site URL: never localhost in production", () => {
  test("APP_URL wins, trailing slash dropped; without it production means the real site and anything else localhost", () => {
    const saved = process.env.APP_URL;
    try {
      process.env.APP_URL = "https://staging.example.com/";
      expect(siteUrl()).toBe("https://staging.example.com");
      delete process.env.APP_URL;
      process.env.NODE_ENV = "production";
      expect(siteUrl()).toBe(PRODUCTION_URL);
      expect(PRODUCTION_URL).toBe("https://www.outlly.com");
      process.env.NODE_ENV = "test";
      expect(siteUrl()).toBe(LOCAL_URL);
      process.env.APP_URL = "   ";
      expect(siteUrl()).toBe(LOCAL_URL);
    } finally {
      process.env.APP_URL = saved;
      process.env.NODE_ENV = hadNodeEnv;
    }
  });

  test("robots.txt is answered per request, from siteUrl(), with the sitemap and host on the same origin", async () => {
    const src = read("app/robots.ts");
    expect(src).toContain('export const dynamic = "force-dynamic";');
    expect(src).toContain("const base = siteUrl();");
    expect(src.replace(/^\s*\/\/.*$/gm, "")).not.toContain("localhost"); // code, not the comment that records the bug
    const r = await robots();
    expect(r.host).toBe(process.env.APP_URL);
    expect(r.sitemap).toBe(`${process.env.APP_URL}/sitemap.xml`);
    expect([r.rules].flat()[0].disallow).toEqual(["/api/"]);
  });

  test("the sitemap, the root layout's metadataBase and the env default all read siteUrl(); no file keeps its own localhost fallback", () => {
    expect(read("app/sitemap.ts")).toContain("const BASE = siteUrl();");
    expect(read("app/layout.tsx")).toContain("metadataBase: new URL(siteUrl())");
    expect(read("lib/env.ts")).toContain("APP_URL: z.string().url().default(siteUrl())");
    for (const f of ["app/sitemap.ts", "app/layout.tsx", "lib/env.ts", "app/robots.ts"]) expect(read(f)).not.toContain('?? "http://localhost:3040"');
  });

  test("the Docker build receives APP_URL as a public ARG before `next build`, and an empty value counts as unset", () => {
    const d = read("Dockerfile");
    expect(d).toContain("ARG APP_URL\n");
    expect(d).toContain("ENV APP_URL=${APP_URL}");
    expect(d.indexOf("ARG APP_URL")).toBeLessThan(d.indexOf("bunx next build"));
    expect(read("lib/env-clean.ts")).toContain('if (process.env.APP_URL === "") delete process.env.APP_URL;');
    expect(read("render.yaml")).toMatch(/- key: APP_URL\s+value: https:\/\/www\.outlly\.com/);
  });
});

describe("R1355 middleware: the marketing pages Google reported as redirects are open", () => {
  test("waitlist on: /partners, /blog, /blog/*, /guides and /guides/* answer 200 without a noindex header", async () => {
    for (const p of ["/partners", "/blog", "/blog/some-article", "/blog/category/growth", "/guides", "/guides/schedule-instagram-reels"]) {
      const r = await hit(p, true);
      expect([p, r.status]).toEqual([p, 200]);
      expect(r.location).toBeNull();
      expect(r.robots).toBeNull();
      expect(noIndex(p)).toBe(false);
    }
  });

  test("waitlist off they are open too, and the studio still needs a session", async () => {
    for (const p of ["/partners", "/blog", "/guides", "/guides/schedule-x-posts"]) expect((await hit(p, false)).status).toBe(200);
    expect((await hit("/home", true)).status).toBe(307);
    expect((await hit("/home", false)).status).toBe(307);
  });

  test("the lists name them (literals, since Next reads the middleware statically)", () => {
    const mw = read("middleware.ts");
    const list = (name: string) => mw.split(`const ${name} = [`)[1].split("];")[0];
    for (const l of ["OPEN", "WAITLIST_OPEN"]) for (const p of ['"/partners"', '"/blog"', '"/guides"']) expect(list(l)).toContain(p);
    for (const l of ["OPEN_PREFIX", "WAITLIST_PREFIX"]) for (const p of ['"/blog/"', '"/guides/"']) expect(list(l)).toContain(p);
    expect(list("MAINTENANCE_OPEN")).not.toContain('"/guides"'); // maintenance still closes the marketing site
  });
});

describe("R1355 guides: the writing rules", () => {
  test("ten guides, unique slugs, every related slug exists and never points at itself", () => {
    expect(GUIDES.length).toBe(10);
    expect(new Set(GUIDE_SLUGS).size).toBe(GUIDES.length);
    for (const g of GUIDES) {
      expect(g.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(g.related.length).toBeGreaterThanOrEqual(2);
      for (const r of g.related) {
        expect(r).not.toBe(g.slug);
        expect(guideBySlug(r)).toBeDefined();
      }
    }
    expect(guideBySlug("nope")).toBeUndefined();
  });

  test("every title is a 'How to' search of 56 characters or fewer; descriptions 50-160; 150+ words; 4-8 steps; 2-4 questions", () => {
    for (const g of GUIDES) {
      expect(g.title).toMatch(/^How to /);
      expect(g.title.length).toBeLessThanOrEqual(56);
      expect(g.description.length).toBeGreaterThanOrEqual(50);
      expect(g.description.length).toBeLessThanOrEqual(160);
      expect(g.searches.length).toBeGreaterThanOrEqual(3);
      expect(guideWordCount(g)).toBeGreaterThanOrEqual(150);
      expect(g.steps.length).toBeGreaterThanOrEqual(4);
      expect(g.steps.length).toBeLessThanOrEqual(8);
      expect(g.faq.length).toBeGreaterThanOrEqual(2);
      expect(g.faq.length).toBeLessThanOrEqual(4);
      expect(g.intro.length).toBeGreaterThanOrEqual(1);
      expect(g.needs.length).toBeGreaterThanOrEqual(2);
      expect(g.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(guideUpdated(GUIDES[0])).toBe("4 December 2026");
  });

  test("claims match the product: Business or Creator for Instagram, comments in the inbox, direct messages promised for Instagram only", () => {
    const ig = guideBySlug("schedule-instagram-reels")!;
    expect(ig.needs.join(" ")).toContain("Business or Creator");
    const inbox = guideBySlug("reply-to-comments-one-inbox")!;
    const text = [inbox.title, ...inbox.intro, ...inbox.steps.map((s) => s.text), ...inbox.faq.map((f) => f.a)].join(" ");
    expect(text).toMatch(/comments/i);
    expect(text).not.toMatch(/reply to (your )?DMs|direct messages (are|get) answered/i);
    // R1367: Meta approved Instagram messaging, so the guide says so, for Instagram only.
    expect(inbox.faq.find((f) => f.q === "Does the Inbox include direct messages?")!.a).toMatch(/^For Instagram, yes\..*Messages on the other platforms stay in each platform's app\.$/); // R1374: six platforms
    // Verified against the code (verifier findings, R1355): the page is "Connected accounts" under Workspace, not under
    // Settings (components/shell/nav-items.ts:28); X connects through Outlly's own OAuth app (lib/social/keys.ts:15), the
    // user never enters developer keys; YouTube visibility is fixed to public (components/create/deck-logic.ts:26); the free
    // plan's AI captions are a monthly allowance (lib/billing/plans.ts FREE_FEATURES), so no guide calls them weekly.
    const all = JSON.stringify(GUIDES);
    expect(all).not.toMatch(/Settings, (then )?Connected accounts/);
    expect(all).not.toMatch(/enter the keys|your X developer app|free tier/i);
    expect(all).not.toMatch(/weekly (number|allowance) of AI captions/i);
    expect(all).not.toMatch(/set the visibility/i);
    expect(guideBySlug("schedule-youtube-shorts")!.steps.map((s) => s.text).join(" ")).toContain("published as public");
    expect(guideBySlug("schedule-x-posts")!.steps[0].text).toContain("whichever account is signed in on X in this browser");
  });
});

describe("R1355 guides: pages, sitemap and footer", () => {
  const index = read("app/(marketing)/guides/page.tsx");
  const detail = read("app/(marketing)/guides/[slug]/page.tsx");

  test("the index page: title, canonical, keywords from the searches, structured data, a waitlist-aware call to action and no cookies or database", () => {
    expect(index).toContain('alternates: { canonical: "/guides" }');
    const desc = index.match(/^\s*description: "([^"]+)",/m)![1];
    expect(desc.length).toBeGreaterThanOrEqual(50);
    expect(desc.length).toBeLessThanOrEqual(160); // audit.py flagged 178 on the first deploy
    expect(index).toContain("keywords: GUIDES.flatMap((g) => g.searches.slice(0, 2))");
    expect(index).toContain('"@type": "CollectionPage"');
    expect(index).toContain("<SignupCta className=");
    expect(index).toContain("<PageHead title={TITLE} lead={LEAD} />");
    for (const bad of ["cookies()", "headers()", "@/lib/db", 'dynamic = "force-dynamic"']) expect(index).not.toContain(bad);
  });

  test("the guide page: static params for every slug, 404 for the rest, metadata from the guide, HowTo + FAQPage + BreadcrumbList, steps numbered with anchors", () => {
    expect(detail).toContain("export const dynamicParams = false;");
    expect(detail).toContain("return GUIDE_SLUGS.map((slug) => ({ slug }));");
    expect(detail).toContain("if (!g) notFound();");
    expect(detail).toContain('if (!g) return { title: "Guide not found", robots: { index: false } };');
    expect(detail).toContain("alternates: { canonical: `/guides/${g.slug}` }");
    expect(detail).toContain("keywords: g.searches");
    for (const t of ['"@type": "HowTo"', '"@type": "FAQPage"', '"@type": "BreadcrumbList"', '"@type": "HowToStep"']) expect(detail).toContain(t);
    expect(detail).toContain("id={`step-${i + 1}`}");
    expect(detail).toContain("<PageHead title={g.title} updated={guideUpdated(g)} lead={g.description} />");
    expect(detail).toContain("<SignupCta className=");
    for (const bad of ["cookies()", "headers()", "@/lib/db"]) expect(detail).not.toContain(bad);
  });

  test("sitemap lists /guides weekly at 0.7 and every guide monthly at 0.6; footer's Support group links Guides; home keywords carry the how-to searches", () => {
    // R1367: the sitemap's static pages come from the one page list, so the guide rows are pinned there.
    const sm = read("app/sitemap.ts");
    expect(sm).toContain("(await livePages())");
    expect(sm).toContain("...(p.updated ? { lastModified: new Date(p.updated) } : {}),");
    const reg = read("lib/marketing/page-registry.ts");
    expect(reg).toContain('{ path: "/guides", label: "How-to guides", group: "guide"');
    expect(reg).toContain('updated: GUIDES.map((g) => g.updated).sort().at(-1), changefreq: "weekly", priority: 0.7 }');
    expect(reg).toContain('...GUIDES.map((g) => ({ path: `/guides/${g.slug}`, label: g.title, group: "guide" as const');
    expect(reg).toContain('updated: g.updated, changefreq: "monthly" as const, priority: 0.6 }))');
    const footer = read("components/marketing/Footer.tsx");
    // The refreshed footer renamed the Support group to Resources.
    expect(footer.split("\n").find((l) => l.includes('title: "Resources"'))).toContain('["/guides", "Guides"]');
    const home = read("app/(marketing)/page.tsx");
    for (const k of ['"how to schedule instagram reels"', '"how to schedule youtube shorts"', '"how to plan a week of content"']) expect(home).toContain(k);
  });
});
