/**
 * R1373: what the public pages say once workspaces and the shared media library exist, and the company facts the
 * owner's questions settled (the founding year and the city; no founder name, no street address).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { PERK_LABEL } from "../lib/billing/plan-rules";
import { PRODUCT_FEATURES, PRODUCT_QA, featureById } from "../lib/marketing/product";
import { PRODUCT_PAGES } from "../lib/marketing/product-pages";
import { COMPANY, siteJsonLd, softwareAppJsonLd } from "../lib/marketing/site-jsonld";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const page = (slug: string) => PRODUCT_PAGES.find((p) => p.slug === slug)!;
const textOf = (v: unknown) => JSON.stringify(v);

describe("R1373 the product list names both features", () => {
  test("each is a gated feature tied to its perk, with limits a visitor is told", () => {
    const ws = featureById("workspaces")!;
    const lib = featureById("shared-library")!;
    expect(ws).toMatchObject({ name: "Workspaces", pillar: "workflow", status: "gated", perk: "workspaces" });
    expect(lib).toMatchObject({ name: PERK_LABEL["shared-library"], pillar: "workflow", status: "gated", perk: "shared-library" });
    expect(ws.summary).toContain("one client or brand with its connected accounts");
    expect(ws.limits.join(" ")).toContain("billing, the connected accounts and the team stay with the owner");
    expect(ws.limits.join(" ")).toContain("no white-label");
    expect(lib.summary).toContain("who uploaded it");
    expect(lib.limits.length).toBeGreaterThan(0);
    // The code a claim rests on is named, and it exists.
    for (const f of [ws, lib, featureById("media-library")!]) for (const path of f.source.split(", ")) expect([f.id, path, existsSync(path)]).toEqual([f.id, path, true]);
  });

  test("the media library row describes the page, and says who opens it", () => {
    const m = featureById("media-library")!;
    expect(m.status).toBe("live");
    expect(m.summary).toContain("Search it by file name");
    expect(m.limits.join(" ")).toContain("The library opens for the account owner on every plan.");
    expect(m.source).toContain("lib/media/library.ts");
  });

  test("the product schema lists them, since it lists every feature", () => {
    const names = softwareAppJsonLd("https://www.outlly.com").featureList;
    expect(names).toContain("Workspaces");
    expect(names).toContain("Shared media library");
    expect(names).toEqual(PRODUCT_FEATURES.map((f) => f.name));
  });
});

describe("R1373 the feature pages", () => {
  test("the management page and the agencies page cover both features", () => {
    for (const slug of ["social-media-management", "agencies"]) {
      const p = page(slug);
      expect([slug, p.features.includes("workspaces"), p.features.includes("shared-library")]).toEqual([slug, true, true]);
    }
    const m = page("social-media-management");
    expect(m.sections.map((s) => s.heading)).toContain("Workspaces for each client or brand");
    expect(m.faq.map((f) => f.q)).toContain("Can I keep each client's accounts apart?");
    expect(page("agencies").sections[0]!.points!.map((x) => x.title)).toContain("Keep each client apart");
  });

  test("no page still says brands are not workspaces, and none promises a separate account or white-label", () => {
    const all = textOf(PRODUCT_PAGES);
    expect(all).not.toContain("not separate workspaces");
    expect(all).not.toContain("rather than separate workspaces");
    expect(all).toContain("It is not a separate account with its own billing");
    expect(textOf(page("agencies"))).toContain("there is no white-label branding");
    // Which plan has them is the pricing page's to say, from the live plan rows.
    for (const slug of ["social-media-management", "agencies"]) expect(page(slug).plans).toMatch(/[Ww]orkspaces and the shared media library are on the plans that (include|list) them/);
  });

  test("the copy keeps to the writing rules", () => {
    const copy = textOf([featureById("workspaces"), featureById("shared-library"), featureById("media-library"), page("social-media-management"), page("agencies")]);
    for (const bad of [/[\u2013\u2014]/, /unlimited/i, /\bbest\b/i, /everywhere/i, /guaranteed/i, /\bDMs?\b/, /\p{Extended_Pictographic}/u]) expect([String(bad), bad.test(copy)]).toEqual([String(bad), false]);
  });

  test("the agencies answer in the product Q&A mentions switching into one client", () => {
    expect(PRODUCT_QA.find((x) => x.q === "Is Outlly suitable for agencies?")!.a).toContain("Plans with workspaces let the team switch into one client at a time.");
  });
});

describe("R1373 the owner's answers", () => {
  // Which platforms are called supported is not this round's to pin: the owner answered that on 12-04 and it is
  // kept in CONFIRMED_EXTRA (lib/marketing/product.ts) with its own tests.
  test("the Organization carries the founding year and the city, and nothing personal", () => {
    expect(COMPANY).toEqual({ founded: "2026", city: "Vizianagaram", region: "Andhra Pradesh", country: "India", countryCode: "IN" });
    const org = siteJsonLd("https://www.outlly.com")["@graph"][0] as Record<string, unknown>;
    expect(org.foundingDate).toBe("2026");
    expect(org.address).toEqual({ "@type": "PostalAddress", addressLocality: "Vizianagaram", addressRegion: "Andhra Pradesh", addressCountry: "IN" });
    for (const k of ["founder", "founders", "legalName", "telephone", "email", "employee"]) expect([k, k in org]).toEqual([k, false]);
    expect(textOf(org)).not.toMatch(/streetAddress|postalCode/);
  });

  test("the About page says the same, from the same constant", () => {
    const about = read("app/(marketing)/about/page.tsx");
    expect(about).toContain('import { COMPANY } from "@/lib/marketing/site-jsonld";');
    expect(about).toContain("Outlly was founded in {COMPANY.founded} and is based in {COMPANY.city}, {COMPANY.region}, {COMPANY.country}.");
    expect(about).not.toMatch(/founded by|Enclave|535003/i);
  });

  test("the docs record that both features are built", () => {
    const inventory = read("docs/feature-inventory.md");
    expect(inventory).toContain("| Workspaces | gated (`workspaces`) |");
    expect(inventory).toContain("| Shared media library | gated (`shared-library`) |");
    expect(inventory).not.toContain("no code implements either");
    expect(read("docs/seo-geo-audit.md")).toContain("Both shipped in R1373");
  });
});
