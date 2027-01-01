/*
 * R1469 (marketing copy): the comparison pages, guides, feature and audience pages, the blog writer's defaults, the
 * help-centre FAQ and the footer, nav and stickers follow the same rule as lib/marketing/product.ts:
 *  1. Nothing counts six platforms or calls Threads, Facebook or LinkedIn company Pages open to every account.
 *  2. Where the full list of destinations is given, Threads and Facebook carry ACCESS_LIMITED_LINE, and the places
 *     that matter for brands (agencies, small businesses, comparisons) carry LINKEDIN_PAGES_NOTE.
 *  3. Saved text moves on only when it is exactly the R1374 default; anything an admin wrote stays.
 * R1599: Meta approved the Page permissions (12-27) and the Threads app was published (12-28), so ACCESS_LIMITED_LINE
 * is gone and the full lists name Threads and Facebook as supported; the LinkedIn company Pages note stays.
 */
import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";

mock.module("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));

const { db } = await import("../lib/db");
const product = await import("../lib/marketing/product");
const content = await import("../lib/marketing/content");
const { COMPARE_PAGES } = await import("../lib/marketing/compare");
const { GUIDES } = await import("../lib/marketing/guides");
const { PRODUCT_PAGES, productPageByPath } = await import("../lib/marketing/product-pages");
const { ensureFaq, OLD_PLATFORM_ANSWERS_1469 } = await import("../lib/support/faq");
const { BLOG_FEATURES_DEFAULT, BLOG_BRAND_LINES_DEFAULT, upgradeBlogDefaults } = await import("../lib/blog/config");

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const { LINKEDIN_PAGES_NOTE } = product;
const OLD_ACCESS_LINE = "Threads and Facebook Pages publish too, but access may be limited while Meta reviews the Outlly app.";

const R1374_SCHEDULER = { id: "scheduler", name: "Scheduler", helpsWith: "posting the same video to Instagram, YouTube, X, Threads, Facebook and LinkedIn from one place, now or at a set time", href: "/features/social-media-scheduler" };
const R1374_LINE = "Outlly publishes to Instagram, YouTube, Threads, Facebook and LinkedIn on every plan (the free plan connects any three at a time), and to X on paid plans. TikTok is built and switches on once TikTok approves the Outlly app.";

describe("R1469 marketing copy", () => {
  const all = () =>
    [
      JSON.stringify([COMPARE_PAGES, GUIDES, PRODUCT_PAGES, BLOG_FEATURES_DEFAULT, BLOG_BRAND_LINES_DEFAULT]),
      read("components/marketing/Footer.tsx"),
      read("components/marketing/NavProduct.tsx"),
      read("components/marketing/Difference.tsx"),
    ].join("\n");

  test("nothing counts six platforms or calls company Pages open to everyone", () => {
    const words = all();
    for (const bad of [
      /\bsix (social )?(platforms|destinations|places)\b/i,
      /Six platforms/,
      /company Pages? (are|is) (now )?supported/i,
      /"Publishes to"/,
    ]) expect([String(bad), bad.test(words)]).toEqual([String(bad), false]);
  });

  test("each comparison page's paragraph about Outlly carries the LinkedIn Pages note, and no Meta access line (R1599)", () => {
    for (const p of COMPARE_PAGES) expect([p.slug, JSON.stringify(p).includes(OLD_ACCESS_LINE)]).toEqual([p.slug, false]);
    for (const p of COMPARE_PAGES.filter((x) => x.id !== "opusclip")) expect([p.slug, p.answer.some((a) => a.includes(LINKEDIN_PAGES_NOTE))]).toEqual([p.slug, true]);
  });

  test("the live-platforms answers name the supported six and TikTok waiting (R1599)", () => {
    const live = GUIDES.find((g) => g.slug === "post-to-instagram-youtube-x-at-once")!;
    const a = live.faq.find((f) => f.q === "Which platforms are live?")!.a;
    expect(a.startsWith(`${product.CORE_DESTINATIONS} today. ${LINKEDIN_PAGES_NOTE}`)).toBe(true);
    expect(a).toMatch(/TikTok is built and switches on once TikTok approves/);
    expect(live.title).toBe("How to post one video to several platforms at once");
    expect(live.updated).toBe("2027-01-01"); // R1636: links to the X guide

    const pub = productPageByPath("/features/multi-platform-publishing")!;
    expect(pub.title).toBe("Post one video to several social platforms at once");
    expect(pub.answer).toContain(`${product.CORE_DESTINATIONS} at the same time`);
    expect(pub.answer).not.toContain(OLD_ACCESS_LINE);
    expect(pub.intro[0]).toContain(`${product.PUBLISH_NAMES} are the supported destinations today. TikTok is built`);
    expect(pub.goodToKnow).toEqual(expect.arrayContaining([LINKEDIN_PAGES_NOTE]));
    for (const path of ["/for/creators", "/for/agencies", "/for/small-business"]) {
      const page = productPageByPath(path)!;
      expect([path, JSON.stringify(page).includes(OLD_ACCESS_LINE)]).toEqual([path, false]);
    }
  });

  test("footer, nav and stickers use neutral destination words", () => {
    const footer = read("components/marketing/Footer.tsx");
    expect(footer).toContain('aria-label="Supported destinations"');
    expect(footer).not.toContain("ACCESS_LIMITED_LINE");
    expect(read("components/marketing/NavProduct.tsx")).toContain('desc: "The destinations Outlly supports"');
    expect(read("components/marketing/Difference.tsx")).toContain('label: "Multi-platform"');
  });

  test("the blog writer's defaults carry the notes, and only the exact R1374 lines move on", () => {
    expect(JSON.stringify(BLOG_FEATURES_DEFAULT)).not.toMatch(/Threads, Facebook and LinkedIn|TikTok/);
    expect(BLOG_BRAND_LINES_DEFAULT[1]).not.toContain(OLD_ACCESS_LINE);
    expect(BLOG_BRAND_LINES_DEFAULT[1]).toContain(`Outlly publishes to ${product.PUBLISH_NAMES}.`);
    expect(BLOG_BRAND_LINES_DEFAULT[1]).toContain(LINKEDIN_PAGES_NOTE);
    expect(BLOG_BRAND_LINES_DEFAULT[1]).toContain(product.TIKTOK_PENDING);
    const mine = { ...R1374_SCHEDULER, helpsWith: R1374_SCHEDULER.helpsWith + "!" };
    const up = upgradeBlogDefaults({ featureRefs: [R1374_SCHEDULER, mine], brandLines: [BLOG_BRAND_LINES_DEFAULT[0], R1374_LINE, R1374_LINE + " "] });
    expect(up.featureRefs).toEqual([BLOG_FEATURES_DEFAULT.find((f) => f.id === "scheduler")!, mine]);
    expect(up.brandLines).toEqual([BLOG_BRAND_LINES_DEFAULT[0], BLOG_BRAND_LINES_DEFAULT[1], R1374_LINE + " "]);
  });

  test("a FAQ row with the R1374 publishing answer gets today's once; an admin's answer stays", async () => {
    const KEY = "migrate:faq-platforms-1469";
    await db.setting.deleteMany({ where: { key: KEY } });
    await db.faqItem.deleteMany({ where: { question: { startsWith: "r1469c " } } });
    expect(OLD_PLATFORM_ANSWERS_1469).toEqual([{ old: content.PUBLISH_FAQ_A_1374, answer: content.PUBLISH_FAQ_A }]);
    // R1599: today's answer is word for word the R1374 one again, so this move is a no-op now; the R1469 rows move in R1599.
    expect(content.PUBLISH_FAQ_A).toBe(content.PUBLISH_FAQ_A_1374);
    await db.faqItem.create({ data: { category: "Publishing", question: "r1469c old", answer: content.PUBLISH_FAQ_A_1374 } });
    await db.faqItem.create({ data: { category: "Publishing", question: "r1469c admin", answer: `${content.PUBLISH_FAQ_A_1374} Ours.` } });
    await ensureFaq();
    expect((await db.faqItem.findFirst({ where: { question: "r1469c old" } }))?.answer).toBe(content.PUBLISH_FAQ_A);
    expect((await db.faqItem.findFirst({ where: { question: "r1469c admin" } }))?.answer).toBe(`${content.PUBLISH_FAQ_A_1374} Ours.`);
    await db.faqItem.create({ data: { category: "Publishing", question: "r1469c again", answer: content.PUBLISH_FAQ_A_1374 } });
    await ensureFaq();
    expect((await db.faqItem.findFirst({ where: { question: "r1469c again" } }))?.answer).toBe(content.PUBLISH_FAQ_A_1374);
    await db.faqItem.deleteMany({ where: { question: { startsWith: "r1469c " } } });
  });
});
