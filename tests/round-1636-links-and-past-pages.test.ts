/*
 * R1636: the X guide gets the links its searches deserve, and a blog page number past the last one is a 404 instead of
 * an empty page that names itself as the main address.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GUIDES, guideBySlug } from "../lib/marketing/guides";
import { PRODUCT_PAGES } from "../lib/marketing/product-pages";

const product = (slug: string) => PRODUCT_PAGES.find((p) => p.slug === slug)!;
const linksTo = (slug: string) => GUIDES.filter((g) => g.related.includes(slug)).length + PRODUCT_PAGES.filter((p) => JSON.stringify(p).includes(`"/guides/${slug}"`)).length;

describe("R1636 the X guide", () => {
  test("is linked from the scheduler page, the week plan and the several-platforms guide", () => {
    expect(product("social-media-scheduler").related).toContain("/guides/schedule-x-posts");
    for (const s of ["plan-a-week-of-content", "post-to-instagram-youtube-x-at-once"]) expect(guideBySlug(s)!.related).toContain("schedule-x-posts");
    expect(linksTo("schedule-x-posts")).toBe(5); // it was 2
  });
  test("the three pages keep a full row of cards, and no guide lost its last links", () => {
    for (const g of GUIDES) expect([g.slug, g.related.length]).toEqual([g.slug, 3]);
    expect(product("social-media-scheduler").related).toHaveLength(4);
    for (const s of ["plan-a-week-of-content", "track-reels-shorts-analytics", "repurpose-one-video-for-every-platform"]) expect([s, linksTo(s) >= 4]).toEqual([s, true]);
  });
});

describe("R1636 blog page numbers", () => {
  const src = (f: string) => readFileSync(`app/(marketing)/blog/${f}`, "utf8");
  test("past the last page is a 404 in the head and in the page; page 1 of an empty blog and a search are not", () => {
    const t = src("page.tsx");
    expect(t).toContain("if (!q && page > 1 && page > (await postsOf(q, page)).pages) return { title: \"Page not found\", robots: { index: false } };");
    expect(t).toContain("if (!q && page > 1 && page > list.pages) notFound();");
  });
  test("a topic follows the same rule", () => {
    const t = src("category/[category]/page.tsx");
    expect(t).toContain("if (page > 1 && page > (await postsOf(cat.slug, page)).pages) return { title: \"Page not found\", robots: { index: false } };");
    expect(t).toContain("if (page > 1 && page > list.pages) notFound();");
  });
  test("the not-found page fits an article, a topic and a page number", () => expect(src("not-found.tsx")).toContain("This page is not here"));
});
