/*
 * R1357: what Search Console showed was missing once the site was crawlable (12-03: 71 impressions, 0 clicks, every
 * query a misspelling of the name).
 * 1. Brand data: the home page had a FAQ block and nothing saying "Outlly is a brand". Organization + WebSite now.
 * 2. Home title: the brand line said nothing a person searches for. The title tag now says what the product does.
 *    In waitlist mode the description no longer promises "Start free".
 * 3. Blog titles: stored SEO titles were cut mid-word at 70 and then got " · Outlly" on top (72 to 79 characters).
 * 4. The menu's first HTML linked to /workshops while the page was switched off and answered 404.
 * 5. IndexNow (Bing and friends): the key file was under /api/, which by the protocol only covers /api/ URLs.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fitTitle, pageTitle, TITLE_MAX, TITLE_SUFFIX } from "../lib/blog/seo-title";
import { SITE_LOGO, SITE_NAME, SITE_SUMMARY, SOCIAL_PROFILES, siteJsonLd } from "../lib/marketing/site-jsonld";
import { keyLocation } from "../lib/blog/indexnow";
import { GET as keyGET } from "../app/api/indexnow-key/route";
import { env } from "../lib/env";
import { hiddenAnchors, LANDING_DEFAULT } from "../lib/landing";

const read = (p: string) => readFileSync(p, "utf8");
const hadKey = env.INDEXNOW_KEY;
afterAll(() => {
  (env as { INDEXNOW_KEY: string }).INDEXNOW_KEY = hadKey;
});

describe("R1357 brand structured data", () => {
  const ld = siteJsonLd("https://www.outlly.com/");
  const [org, site] = ld["@graph"];

  test("Organization and WebSite, tied together, with absolute URLs and no trailing-slash doubles", () => {
    expect(ld["@context"]).toBe("https://schema.org");
    expect(ld["@graph"].map((n) => n["@type"])).toEqual(["Organization", "WebSite"]);
    expect(org).toMatchObject({ "@id": "https://www.outlly.com/#organization", name: "Outlly", url: "https://www.outlly.com/" });
    expect(site).toMatchObject({ "@id": "https://www.outlly.com/#website", name: SITE_NAME, url: "https://www.outlly.com/", publisher: { "@id": org["@id"] } });
    expect(JSON.stringify(ld)).not.toContain("com//");
    expect(JSON.stringify(ld)).not.toContain("localhost");
  });

  test("the logo is a real square file in public/", () => {
    const logo = (org as { logo: { url: string; width: number; height: number } }).logo;
    expect(logo).toEqual({ "@type": "ImageObject", url: `https://www.outlly.com${SITE_LOGO.path}`, width: 512, height: 512 } as never);
    const png = readFileSync(`public${SITE_LOGO.path}`);
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(SITE_LOGO.size); // IHDR width
    expect(png.readUInt32BE(20)).toBe(SITE_LOGO.size); // IHDR height
  });

  test("nothing we cannot stand behind: no ratings, no reviews, no app node, no invented profiles", () => {
    const text = JSON.stringify(ld);
    for (const bad of ["aggregateRating", "review", "ratingValue", "SoftwareApplication"]) expect(text).not.toContain(bad);
    // with no profiles there is no sameAs at all (R1360 pins the real list)
    expect(JSON.stringify(siteJsonLd("https://www.outlly.com", []))).not.toContain("sameAs");
    expect((org as { sameAs?: string[] }).sameAs).toEqual([...SOCIAL_PROFILES]);
    // profiles go out as sameAs, as given
    const withProfiles = siteJsonLd("https://www.outlly.com", ["https://www.instagram.com/example"]);
    expect((withProfiles["@graph"][0] as { sameAs?: string[] }).sameAs).toEqual(["https://www.instagram.com/example"]);
  });

  // R1367: the summary is the one definition of Outlly (lib/marketing/product.ts), word for word. It names who the
  // product is for and what it does; which platforms are open is said by /integrations and /llms.txt, from the live list.
  test("the summary is the one definition of Outlly and follows the writing rules", () => {
    expect(SITE_SUMMARY).toBe("Outlly is an AI-powered content growth platform that helps creators, businesses and agencies create, adapt, publish, manage and understand social media content across supported platforms.");
    expect(SITE_SUMMARY).not.toMatch(/[\u2013\u2014]/);
    expect(SITE_SUMMARY.length).toBeLessThanOrEqual(220);
  });

  // R1367: the two brand nodes moved from the home page to the marketing layout, so every public page carries them
  // (once: the home page must not write a second copy). They stay outside every admin switch.
  test("every public page emits it for every visitor, outside the FAQ switch", () => {
    const layout = read("app/(marketing)/layout.tsx");
    expect(layout).toContain("<JsonLd data={siteJsonLd(siteUrl())} />");
    expect(layout.indexOf("<JsonLd data={siteJsonLd(siteUrl())} />")).toBeLessThan(layout.indexOf("<LiquidNav"));
    const page = read("app/(marketing)/page.tsx");
    expect(page).not.toContain("siteJsonLd(");
    // the home page adds the product node, before the FAQ block and outside its switch
    expect(page).toContain("<JsonLd data={softwareAppJsonLd(siteUrl(), plans)} />");
    expect(page.indexOf("<JsonLd data={softwareAppJsonLd(siteUrl(), plans)} />")).toBeLessThan(page.indexOf('{on("faq") && <script type="application/ld+json"'));
  });
});

describe("R1357 home title and description", () => {
  const page = read("app/(marketing)/page.tsx");
  const title = /title: \{ absolute: "([^"]+)" \}/.exec(page)?.[1] ?? "";

  // R1367: the title carries the positioning now (the brief: "Outlly, The Content Growth Engine"); what each part of
  // the product does is in the titles of /features and its pages.
  test("the title tag starts with the name, says what the product is and fits a result", () => {
    expect(title).toBe("Outlly: The Content Growth Engine for Creators and Teams");
    expect(title.length).toBeLessThanOrEqual(60);
    expect(title.startsWith("Outlly: ")).toBe(true);
    for (const w of ["Content Growth Engine", "Creators", "Teams"]) expect(title).toContain(w);
  });

  test("the brand line is still the share title, and the h1 copy is untouched", () => {
    expect(page).toContain('title: "Your content deserves to be everywhere.",');
    expect(read("lib/marketing/content.ts")).toContain('h1: "Your content deserves to be everywhere.",');
    expect(read("components/marketing/Hero.tsx")).toContain('splitWords("Your content deserves")');
  });

  test("waitlist mode never promises Start free", () => {
    expect(page).toContain('const tail = !site ? "" : site.waitlist ? "Join the waitlist." : beta ? "Free during beta." : "Start free.";');
    expect(page).toContain("return { ...metadata, description: tail ? `${DESCRIPTION} ${tail}` : DESCRIPTION };"); // unreadable site state: no promise at all
    const base = /const DESCRIPTION =\s*"([^"]+)";/.exec(page)?.[1] ?? "";
    expect(base.length).toBeGreaterThan(80);
    for (const tail of ["Join the waitlist.", "Free during beta.", "Start free."]) expect(`${base} ${tail}`.length).toBeLessThanOrEqual(160);
  });
});

describe("R1357 blog titles", () => {
  // The four SEO titles stored on 12-03, exactly as the model stage cut them at 70.
  const STORED = [
    "Content Batching Workflow That Survives Platform Format Changes",
    "Why Your First-Comment Strategy Isn't Boosting Reach (And What to Do I",
    "Stop Promoting the Same Offer Everywhere: How to Tailor Monetization t",
    "How to Analyze Social Media Analytics: Stop Lying Monthly Dashboards",
  ];
  const rendered = (raw: string) => {
    const t = pageTitle(raw);
    return typeof t === "string" ? `${t}${TITLE_SUFFIX}` : t.absolute;
  };

  test("the limit is the audit's, and the suffix is the root layout's", () => {
    expect(TITLE_MAX).toBe(65);
    expect(read("app/layout.tsx")).toContain(`template: "%s${TITLE_SUFFIX}"`);
  });

  test("every live article now renders a whole title within the limit", () => {
    expect(STORED.map(rendered)).toEqual([
      "Content Batching Workflow That Survives Platform Format Changes",
      "Why Your First-Comment Strategy Isn't Boosting Reach · Outlly",
      "Stop Promoting the Same Offer Everywhere · Outlly",
      "How to Analyze Social Media Analytics · Outlly",
    ]);
    for (const t of STORED.map(rendered)) expect(t.length).toBeLessThanOrEqual(TITLE_MAX);
  });

  test("short titles pass through with the brand; whitespace is tidied", () => {
    expect(fitTitle("  Instagram reach   drop: what to check ")).toBe("Instagram reach drop: what to check");
    expect(pageTitle("Instagram Reach Drop: What to Check First")).toBe("Instagram Reach Drop: What to Check First");
    expect(fitTitle("")).toBe("");
  });

  test("a long title with no subtitle is cut at a word and never ends on a dangling word or punctuation", () => {
    const long = "The complete guide to scheduling every single Instagram Reel you make for the whole of next year";
    const out = fitTitle(long);
    expect(out.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(long.startsWith(out)).toBe(true);
    expect(long[out.length]).toBe(" "); // a word boundary
    expect(out).not.toMatch(/\s(?:a|an|and|for|of|the|to|with|your)$/i);
    expect(fitTitle("Scheduling Reels, Shorts and X posts from one upload, with captions, hooks, and hashtags too")).not.toMatch(/[,;:(\-]$/);
  });

  test("a question keeps its question mark; a too-short head is not used", () => {
    expect(fitTitle("Why did my Instagram reach drop overnight? Seven things to check before you panic")).toBe("Why did my Instagram reach drop overnight?");
    const out = fitTitle("Reels: everything a creator needs to know about scheduling them across three platforms");
    expect(out.startsWith("Reels: everything")).toBe(true); // "Reels" alone is under the minimum head
    expect(out.length).toBeLessThanOrEqual(TITLE_MAX);
  });

  test("the article page and the SEO stage both use it", () => {
    const page = read("app/(marketing)/blog/[slug]/page.tsx");
    expect(page).toContain('const title = fitTitle(p.seoTitle || p.title) || "Blog";');
    expect(page).toContain("title: pageTitle(title),");
    const stages = read("lib/blog/stages.ts");
    expect(stages).toContain("seoTitle: fitTitle(String(d?.seoTitle ?? o.workingTitle)) || o.workingTitle,");
    expect(stages).not.toContain(".slice(0, 70)");
  });
});

describe("R1357 the menu never links to a page that is switched off", () => {
  test("the layout reads the switches on the server and hands them to the nav", () => {
    const layout = read("app/(marketing)/layout.tsx");
    // A database hiccup falls back to the defaults' hidden list (the same switches a fresh install has), not to every link.
    expect(layout).toContain('const hide = await getConfig("landing").then(hiddenAnchors).catch(() => hiddenAnchors(null));');
    expect(layout).toContain("<LiquidNav hide={hide} />");
    // still no cookie read in the layout body: only generateViewport reads one
    expect(layout.slice(layout.indexOf("export default async function MarketingLayout"))).not.toContain("await cookies()");
  });

  test("workshops off puts its gate in the list the nav filters on", () => {
    const off = { ...LANDING_DEFAULT, pages: { ...LANDING_DEFAULT.pages, workshops: false } };
    expect(hiddenAnchors(off)).toContain("workshops");
    expect(hiddenAnchors(LANDING_DEFAULT)).toEqual([]);
    const nav = read("components/marketing/LiquidNav.tsx");
    expect(nav).toContain('href: "/workshops", routes: /^\\/workshops(\\/|$)/, icon: ico(Presentation), fx: "pop", gate: "workshops"');
    expect(nav).toContain("export function LiquidNav({ hide }: { hide?: readonly string[] } = {}) {");
  });

  test("the hook starts from the server's list, so the first HTML already leaves the link out", () => {
    const hook = read("components/marketing/useHiddenSections.ts");
    expect(hook).toContain("useState<Set<string>>(() => new Set(known ?? []))");
    expect(hook).toContain("const key = known ? known.join(\".\") : null;");
    expect(hook).toContain("}, [pathname, key]);");
    // R1358: the footer gets the same server-read list (it used to read only the cookie hint)
    expect(read("components/marketing/Footer.tsx")).toContain("useHiddenSections(pathname, hide)");
  });
});

describe("R1357 IndexNow key at the site root", () => {
  const set = (v: string) => {
    (env as { INDEXNOW_KEY: string }).INDEXNOW_KEY = v;
  };

  test("the key location is /<key>.txt, not under /api/", () => {
    expect(keyLocation("https://www.outlly.com", "abc12345def")).toBe("https://www.outlly.com/abc12345def.txt");
    const lib = read("lib/blog/indexnow.ts");
    expect(lib).toContain("keyLocation: keyLocation(base, key), urlList: list");
    expect(lib).not.toContain("`${base}/api/indexnow-key`");
  });

  test("next.config rewrites a root .txt to the key route", () => {
    const cfg = read("next.config.mjs");
    expect(cfg).toContain('{ source: "/:key([A-Za-z0-9-]{8,128}).txt", destination: "/api/indexnow-key?key=:key" },');
  });

  const at = (path: string) => keyGET(new Request(`https://www.outlly.com${path}`));

  test("the key file answers at /<key>.txt, the address the handler really sees", async () => {
    // R1357c: a rewritten route handler gets the URL the visitor asked for, so the ?key= of the rewrite never arrives.
    // The first live version read only ?key= and answered 404 for the real key file (found on the live site, then
    // reproduced on a local server: /<key>.txt 404, /other.txt?key=<key> 200).
    set("");
    expect(at("/abc12345def.txt").status).toBe(404);
    set("abc12345def");
    const ok = at("/abc12345def.txt");
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("abc12345def");
    expect(ok.headers.get("content-type")).toContain("text/plain");
    // the name in the path decides; a query on a .txt address changes nothing either way
    expect(at("/abc12345def.txt?key=somethingelse").status).toBe(200);
    expect(at("/security.txt").status).toBe(404);
    expect(at("/security.txt?key=abc12345def").status).toBe(404);
    expect(at("/abc12345de.txt").status).toBe(404);
    expect(at("/abc12345def.txt.txt").status).toBe(404);
    // only a file at the root counts as a key file
    expect(at("/files/abc12345def.txt").status).toBe(404);
    const route = read("app/api/indexnow-key/route.ts");
    expect(route).toContain("const file = url.pathname.match(/^\\/([^/]+)\\.txt$/);");
    expect(route).toContain('const asked = file ? file[1] : url.searchParams.get("key");');
  });

  test("the route answers only for the real key name", async () => {
    set("");
    expect(keyGET(new Request("https://www.outlly.com/api/indexnow-key?key=abc12345def")).status).toBe(404);
    set("abc12345def");
    const ok = keyGET(new Request("https://www.outlly.com/api/indexnow-key?key=abc12345def"));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("abc12345def");
    expect(ok.headers.get("content-type")).toContain("text/plain");
    expect(keyGET(new Request("https://www.outlly.com/api/indexnow-key?key=security")).status).toBe(404);
    expect(keyGET(new Request("https://www.outlly.com/api/indexnow-key?key=")).status).toBe(404);
    // R1358: the bare route gives nothing away. The key goes only to someone who already has it.
    const bare = keyGET(new Request("https://www.outlly.com/api/indexnow-key"));
    expect(bare.status).toBe(404);
    expect(await bare.text()).not.toContain("abc12345def");
  });

  test("the handler takes the request as a required argument", () => {
    // `next build` rejects a route whose first argument may be undefined ("Request | undefined"); plain tsc does not
    // see that rule, so the first R1357 deploy failed on it. Next always passes the request.
    const route = read("app/api/indexnow-key/route.ts");
    expect(route).toContain("export function GET(req: Request) {");
    expect(route).not.toContain("req?:");
  });
});
