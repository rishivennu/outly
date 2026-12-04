/*
 * R1368: the public feature pages (/features/<slug>), the solution pages (/for/<slug>) and the /features hub.
 * One distinct search per page, written from lib/marketing/product.ts. These tests pin the writing rules (titles,
 * descriptions, the direct answer under the h1, body length, questions, links) and the truth rules (only Instagram,
 * YouTube and X as destinations, no plan names, prices or plan numbers, none of the claims the product cannot back).
 * The page files are read as text for the structural checks, as the guides test does.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { COMPARE_PAGES } from "../lib/marketing/compare";
import { GUIDES } from "../lib/marketing/guides";
import { pageMeta } from "../lib/marketing/meta";
import { PILLARS, PRODUCT_FEATURES, PRODUCT_QA, featureById } from "../lib/marketing/product";
import {
  FEATURES_HUB,
  FEATURE_PAGES,
  PRODUCT_PAGES,
  SITE_PAGES,
  SOLUTION_PAGES,
  featurePage,
  productPagePath,
  productPageWords,
  productPagesUpdated,
  solutionPage,
  type ProductPage,
} from "../lib/marketing/product-pages";

const read = (p: string) => readFileSync(p, "utf8");
const FILES = {
  view: "components/marketing/ProductPageView.tsx",
  feature: "app/(marketing)/features/[slug]/page.tsx",
  solution: "app/(marketing)/for/[slug]/page.tsx",
  hub: "app/(marketing)/features/page.tsx",
  data: "lib/marketing/product-pages.ts",
};
const PROCESS = ["ai-shorts-clipper", "social-media-scheduler", "multi-platform-publishing", "ai-caption-generator"];

/** Every sentence a visitor reads on the page, plus its metadata. */
const texts = (p: ProductPage) => [
  p.title,
  p.h1,
  p.name,
  p.description,
  p.answer,
  ...p.intro,
  ...p.sections.flatMap((s) => [s.heading, ...(s.paragraphs ?? []), ...(s.points ?? []).flatMap((x) => [x.title, x.text])]),
  ...(p.steps ?? []).flatMap((s) => [s.name, s.text]),
  p.plans,
  ...p.goodToKnow,
  ...p.faq.flatMap((f) => [f.q, f.a]),
];
const allCopy = [...PRODUCT_PAGES.flatMap(texts), FEATURES_HUB.title, FEATURES_HUB.h1, FEATURES_HUB.description, FEATURES_HUB.lead, ...Object.values(SITE_PAGES).flatMap((s) => [s.title, s.description])];
const KNOWN_PATHS = new Set([
  ...PRODUCT_PAGES.map(productPagePath),
  ...GUIDES.map((g) => `/guides/${g.slug}`),
  ...COMPARE_PAGES.map((c) => `/compare/${c.slug}`),
  ...Object.keys(SITE_PAGES),
]);
const linksOf = (p: ProductPage) => [...p.related, ...p.sections.flatMap((s) => (s.points ?? []).flatMap((x) => (x.href ? [x.href] : [])))];

describe("R1368 page list and lookups", () => {
  test("exactly the eight feature pages and three solution pages from the brief, with URL-safe unique slugs", () => {
    expect(FEATURE_PAGES.map((p) => p.slug)).toEqual([
      "ai-content-creation",
      "ai-caption-generator",
      "social-media-scheduler",
      "multi-platform-publishing",
      "ai-shorts-clipper",
      "social-media-analytics",
      "content-intelligence",
      "social-media-management",
    ]);
    expect(SOLUTION_PAGES.map((p) => p.slug)).toEqual(["creators", "agencies", "small-business"]);
    expect(PRODUCT_PAGES.length).toBe(11);
    for (const p of PRODUCT_PAGES) expect(p.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(new Set(PRODUCT_PAGES.map(productPagePath)).size).toBe(11);
    expect(FEATURE_PAGES.every((p) => p.kind === "feature") && SOLUTION_PAGES.every((p) => p.kind === "solution")).toBe(true);
  });

  test("paths, lookups and the newest updated date", () => {
    expect(productPagePath(FEATURE_PAGES[0])).toBe("/features/ai-content-creation");
    expect(productPagePath(SOLUTION_PAGES[1])).toBe("/for/agencies");
    expect(featurePage("ai-shorts-clipper")?.name).toBe("AI Shorts Clipper");
    expect(featurePage("creators")).toBeUndefined();
    expect(solutionPage("small-business")?.kind).toBe("solution");
    expect(solutionPage("ai-shorts-clipper")).toBeUndefined();
    for (const p of PRODUCT_PAGES) expect(p.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(productPagesUpdated()).toBe([...PRODUCT_PAGES.map((p) => p.updated)].sort().at(-1)!);
  });

  test("the hub's seven parts point at real feature pages", () => {
    for (const pillar of PILLARS) expect(KNOWN_PATHS.has(pillar.path)).toBe(true);
    for (const p of FEATURE_PAGES) expect(PILLARS.some((x) => x.id === p.pillar)).toBe(true);
  });
});

describe("R1368 titles, descriptions, headings and the direct answer", () => {
  const all = [...PRODUCT_PAGES.map((p) => ({ title: p.title, description: p.description, h1: p.h1 })), FEATURES_HUB];

  test("title at most 56 characters, description 110 to 160, all unique; one h1 each, all different", () => {
    for (const p of all) {
      expect([p.title, p.title.length <= 56]).toEqual([p.title, true]);
      expect([p.description, p.description.length >= 110 && p.description.length <= 160]).toEqual([p.description, true]);
    }
    for (const k of ["title", "description", "h1"] as const) expect(new Set(all.map((p) => p[k])).size).toBe(all.length);
  });

  test("the block under the h1 is a direct answer of two or three sentences", () => {
    for (const p of PRODUCT_PAGES) {
      const sentences = p.answer.split(/(?<=[.?!])\s+(?=[A-Z])/);
      expect([p.slug, sentences.length >= 2 && sentences.length <= 3]).toEqual([p.slug, true]);
      expect(p.answer.endsWith(".")).toBe(true);
    }
  });

  test("metadata comes from pageMeta with the page's own canonical; titles that name Outlly are not branded twice", () => {
    for (const p of PRODUCT_PAGES) {
      const m = pageMeta({ title: p.title, description: p.description, path: productPagePath(p), absoluteTitle: /outlly/i.test(p.title) });
      expect(m.alternates?.canonical).toBe(productPagePath(p));
      expect(String(m.openGraph?.title)).not.toMatch(/Outlly.*Outlly/);
    }
    for (const f of [FILES.feature, FILES.solution]) expect(read(f)).toContain("absoluteTitle: /outlly/i.test(p.title)");
  });
});

describe("R1368 body, questions and links", () => {
  test("at least 450 words on a feature page and 350 on a solution page", () => {
    for (const p of PRODUCT_PAGES) expect([p.slug, productPageWords(p) >= (p.kind === "feature" ? 450 : 350)]).toEqual([p.slug, true]);
  });

  test("no paragraph, point or limit is repeated between pages", () => {
    const seen = new Map<string, string>();
    for (const p of PRODUCT_PAGES) {
      const own = [p.answer, ...p.intro, ...p.sections.flatMap((s) => [...(s.paragraphs ?? []), ...(s.points ?? []).map((x) => x.text)]), ...p.goodToKnow, ...p.faq.map((f) => f.a)];
      for (const t of new Set(own)) {
        expect([t, seen.get(t)]).toEqual([t, undefined]);
        seen.set(t, p.slug);
      }
    }
  });

  test("3 to 5 questions a page, none asked twice on the site (product pages, home FAQ, guides)", () => {
    for (const p of PRODUCT_PAGES) expect([p.slug, p.faq.length >= 3 && p.faq.length <= 5]).toEqual([p.slug, true]);
    const mine = PRODUCT_PAGES.flatMap((p) => p.faq.map((f) => f.q.toLowerCase()));
    expect(new Set(mine).size).toBe(mine.length);
    const elsewhere = new Set([...PRODUCT_QA.map((f) => f.q), ...GUIDES.flatMap((g) => g.faq.map((f) => f.q))].map((q) => q.toLowerCase()));
    for (const q of mine) expect([q, elsewhere.has(q)]).toEqual([q, false]);
    for (const p of PRODUCT_PAGES) for (const f of p.faq) expect(f.q.endsWith("?") && f.a.length > 60).toBe(true);
  });

  test("How it works: 3 to 6 steps on the process pages only", () => {
    for (const p of PRODUCT_PAGES) {
      if (PROCESS.includes(p.slug)) expect([p.slug, (p.steps?.length ?? 0) >= 3 && (p.steps?.length ?? 0) <= 6]).toEqual([p.slug, true]);
      else expect([p.slug, p.steps]).toEqual([p.slug, undefined]);
    }
  });

  test("every link goes to a page that exists, and each page links to at least three other pages", () => {
    for (const p of PRODUCT_PAGES) {
      for (const href of linksOf(p)) expect([p.slug, href, KNOWN_PATHS.has(href)]).toEqual([p.slug, href, true]);
      const others = new Set(linksOf(p).filter((h) => h !== productPagePath(p)));
      expect([p.slug, others.size >= 3]).toEqual([p.slug, true]);
      expect(new Set(p.related).size).toBe(p.related.length);
    }
  });

  test("the management page links every stage of the journey, Create to Improve", () => {
    const journey = featurePage("social-media-management")!.sections.find((s) => s.heading.startsWith("The journey"))!;
    expect(journey.points!.map((x) => x.title)).toEqual(["Create", "Analyse", "Adapt", "Review", "Approve", "Publish", "Measure", "Improve"]);
    expect(journey.points!.every((x) => x.href && KNOWN_PATHS.has(x.href))).toBe(true);
  });

  test("every feature a page names exists, and together the pages cover every feature in product.ts", () => {
    for (const p of PRODUCT_PAGES) for (const id of p.features) expect([p.slug, id, !!featureById(id)]).toEqual([p.slug, id, true]);
    const covered = new Set(PRODUCT_PAGES.flatMap((p) => p.features));
    for (const f of PRODUCT_FEATURES) expect([f.id, covered.has(f.id)]).toEqual([f.id, true]);
  });
});

describe("R1368 truth rules in the copy", () => {
  const copy = allCopy.join("\n");
  const fileText = [FILES.view, FILES.feature, FILES.solution, FILES.hub].map(read).join("\n");

  test("no forbidden claim or word", () => {
    const forbidden = [
      /\bbest\b/i, /cheapest/i, /#1/, /unlimited/i, /\bDMs?\b/, /direct message/i, /AI video editor/i, /trained on your voice/i,
      // "multiple workspaces" and "shared media library" left this list in R1373, when both were built.
      /watches your whole video/i, /Play Store|Google Play/i, /\bratings?\b/i,
      /testimonial/i, /certifi/i, /everywhere/i, /all platforms/i, /guaranteed/i, /(?<!not )predicts? virality/i,
    ];
    for (const r of forbidden) {
      expect([String(r), r.test(copy)]).toEqual([String(r), false]);
      expect([String(r), r.test(fileText)]).toEqual([String(r), false]);
    }
  });

  test("no em or en dashes and no emoji", () => {
    for (const t of [copy, fileText]) {
      expect(t).not.toMatch(/[\u2013\u2014]/);
      expect(t).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });

  test("no prices: no digit next to a currency sign or code", () => {
    for (const t of [copy, fileText]) {
      expect(t).not.toMatch(/[₹$€£]\s?\d/);
      expect(t).not.toMatch(/\b(INR|USD|EUR|GBP|Rs\.?)\s?\d/);
      expect(t).not.toMatch(/\d\s?(INR|USD|EUR|GBP)\b/);
    }
  });

  test("no plan names other than the free plan and paid plans, and no plan limits as numbers", () => {
    const noStudioFeature = copy.replace(/Caption Studio/g, "");
    expect(noStudioFeature).not.toMatch(/\b(Starter|Studio|Agency|Pro|Business plan)\b/);
    expect(copy).not.toMatch(/Creator plan/i);
    expect(copy).not.toMatch(/\b\d[\d,]*\s+(seats?|X posts|AI requests|clip minutes|caption videos|replies|posts (a|per) (week|month)|days of (history|analytics)|minutes of (source )?video)\b/i);
  });

  // R1374: Threads, Facebook and LinkedIn joined Instagram, YouTube and X (owner, 12-04). TikTok is named only as
  // waiting for TikTok's approval.
  test("only the open destinations are named, TikTok only as waiting, and every page names at least one", () => {
    for (const t of [copy, fileText]) expect(t).not.toMatch(/Pinterest|Snapchat|Bluesky|Mastodon/);
    const waiting = /TikTok is built and switches on once TikTok approves the Outlly app|with TikTok waiting on TikTok's approval/g;
    expect(copy.replace(waiting, "")).not.toMatch(/TikTok/);
    expect(fileText).not.toMatch(/TikTok/);
    for (const p of PRODUCT_PAGES) expect([p.slug, /Instagram|YouTube|\bX\b/.test(texts(p).join(" "))]).toEqual([p.slug, true]);
  });

  test("X is described as paid plans only, never as free", () => {
    expect(copy.replaceAll("any three platforms except X", "any three platforms")).not.toMatch(/free plan[^.]*\bX\b(?![^.]*paid)/i);
    for (const slug of ["multi-platform-publishing", "social-media-scheduler", "ai-caption-generator"]) expect(texts(featurePage(slug)!).join(" ")).toMatch(/X is on paid plans|X is not on the free plan/);
  });
});

describe("R1368 page files", () => {
  test("the detail pages are static: generateStaticParams, dynamicParams false, pageMeta, no database", () => {
    for (const f of [FILES.feature, FILES.solution]) {
      const s = read(f);
      expect(s).toContain("export const dynamicParams = false;");
      expect(s).toContain("export function generateStaticParams()");
      expect(s).toContain("pageMeta({");
      expect(s).toContain("<ProductPageView page={p} />");
      expect(s).toContain("notFound()");
    }
    expect(read(FILES.feature)).toContain("FEATURE_PAGES.map((p) => ({ slug: p.slug }))");
    expect(read(FILES.solution)).toContain("SOLUTION_PAGES.map((p) => ({ slug: p.slug }))");
    for (const f of Object.values(FILES)) {
      const s = read(f);
      expect([f, /from "@\/lib\/(db|prisma)|@prisma\/client|force-dynamic|cookies\(\)|headers\(\)/.test(s)]).toEqual([f, false]);
      expect(s.startsWith('"use client"')).toBe(false);
      expect(s).not.toContain("\r\n");
    }
  });

  test("the data file imports only from ./product", () => {
    const imports = read(FILES.data).match(/^import .* from "(.*)";$/gm) ?? [];
    expect(imports.length).toBe(1);
    expect(imports[0]).toContain('from "./product"');
  });

  test("the view: one h1 (PageHead), sections in heading order, real links and all four kinds of structured data", () => {
    const v = read(FILES.view);
    expect(v.match(/<PageHead /g)?.length).toBe(1);
    expect(v).not.toContain("<h1");
    expect(v).toContain("lead={page.answer}");
    const order = ["<PageHead", "<h2>{s.heading}</h2>", "<h3>", "<h2>How it works</h2>", "<h2>Plans</h2>", "<h2>Good to know</h2>", "<h2>Questions people ask</h2>", "Try it in Outlly", "Related pages"];
    const at = order.map((o) => v.indexOf(o));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(v).toContain('import Link from "next/link"');
    expect(v).toContain("<Link href={x.href}");
    expect(v).toContain("<Link href={r.href}");
    for (const fn of ["webPageJsonLd(", "breadcrumbJsonLd(", "faqJsonLd(page.faq)", "howToJsonLd("]) expect(v).toContain(fn);
    expect(v).toContain("{page.steps && <JsonLd data={howToJsonLd(");
    expect(v).toContain("<SignupCta");
  });

  test("the hub: definition, the seven parts, every feature by part (so every PRODUCT_FEATURES name), the limitations", () => {
    const h = read(FILES.hub);
    expect(h).toContain("lead={ENTITY_DEFINITION}");
    expect(h).toContain("PILLARS.map((p) =>");
    expect(h).toContain("PILLARS.map((pillar) =>");
    expect(h).toContain("featuresOf(pillar.id).map((f) =>");
    for (const cell of ["{f.name}", "{f.summary}", "{f.plans}", "{f.platforms}"]) expect(h).toContain(cell);
    expect(h).toContain("LIMITATIONS.map((l) =>");
    expect(h).toContain("SOLUTION_PAGES.map((p) =>");
    expect(h).toContain("pageMeta({ title: FEATURES_HUB.title");
    expect(h.match(/<PageHead /g)?.length).toBe(1);
    // featuresOf over every pillar lists every feature exactly once
    const listed = PILLARS.flatMap((p) => PRODUCT_FEATURES.filter((f) => f.pillar === p.id).map((f) => f.name));
    expect(listed.sort()).toEqual(PRODUCT_FEATURES.map((f) => f.name).sort());
  });
});
