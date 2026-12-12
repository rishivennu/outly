/*
 * R1469 (marketing copy): the comparison pages, guides, feature and audience pages, the blog writer's defaults, the
 * help-centre FAQ and the footer, nav and stickers follow the same rule as lib/marketing/product.ts:
 *  1. Nothing counts six platforms or calls Threads, Facebook or LinkedIn company Pages open to every account.
 *  2. Where the full list of destinations is given, Threads and Facebook carry ACCESS_LIMITED_LINE, and the places
 *     that matter for brands (agencies, small businesses, comparisons) carry LINKEDIN_PAGES_NOTE.
 *  3. Saved text moves on only when it is exactly the R1374 default; anything an admin wrote stays.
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
const { ACCESS_LIMITED_LINE, LINKEDIN_PAGES_NOTE } = product;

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

  test("nothing counts six platforms or calls Threads, Facebook or company Pages open to everyone", () => {
    const words = all();
    for (const bad of [
      /\bsix (social )?(platforms|destinations|places)\b/i,
      /Six platforms/,
      /X, Threads, Facebook (Pages )?and LinkedIn (are|is) (the )?supported/,
      /Threads, Facebook (Pages )?and LinkedIn today/,
      /company Pages? (are|is) (now )?supported/i,
      /"Publishes to"/,
    ]) expect([String(bad), bad.test(words)]).toEqual([String(bad), false]);
  });

  test("each comparison page's paragraph about Outlly carries the access line", () => {
    for (const p of COMPARE_PAGES) expect([p.slug, p.answer.some((a) => a.includes(ACCESS_LIMITED_LINE))]).toEqual([p.slug, true]);
    for (const p of COMPARE_PAGES.filter((x) => x.id !== "opusclip")) expect([p.slug, p.answer.some((a) => a.includes(LINKEDIN_PAGES_NOTE))]).toEqual([p.slug, true]);
  });

  test("the live-platforms answers name the supported four, the limited two and TikTok waiting", () => {
    const live = GUIDES.find((g) => g.slug === "post-to-instagram-youtube-x-at-once")!;
    const a = live.faq.find((f) => f.q === "Which platforms are live?")!.a;
    expect(a.startsWith(`${product.CORE_DESTINATIONS} today. ${ACCESS_LIMITED_LINE} ${LINKEDIN_PAGES_NOTE}`)).toBe(true);
    expect(a).toMatch(/TikTok is built and switches on once TikTok approves/);
    expect(live.title).toBe("How to post one video to several platforms at once");
    expect(live.updated).toBe("2026-12-12");

    const pub = productPageByPath("/features/multi-platform-publishing")!;
    expect(pub.title).toBe("Post one video to several social platforms at once");
    expect(pub.answer).toContain(`${product.CORE_DESTINATIONS} at the same time`);
    expect(pub.answer).toContain(ACCESS_LIMITED_LINE);
    expect(pub.intro[0]).toContain(`${product.PUBLISH_NAMES} are the supported destinations today. ${ACCESS_LIMITED_LINE}`);
    expect(pub.goodToKnow).toEqual(expect.arrayContaining([ACCESS_LIMITED_LINE, LINKEDIN_PAGES_NOTE]));
    for (const path of ["/for/creators", "/for/agencies", "/for/small-business"]) {
      const page = productPageByPath(path)!;
      expect([path, JSON.stringify(page).includes(ACCESS_LIMITED_LINE)]).toEqual([path, true]);
    }
  });

  test("footer, nav and stickers use neutral destination words", () => {
    // The refreshed footer drops the destinations strip: it links /integrations directly and makes no availability claims.
    const footer = read("components/marketing/Footer.tsx");
    expect(footer).toContain('["/integrations", "Integrations"]');
    expect(footer).not.toContain('aria-label="Supported destinations"');
    expect(footer).not.toMatch(/PlatformGlyph|ACCESS_LIMITED_LINE|TIKTOK_PENDING|LINKEDIN_PAGES_NOTE|Reels|Shorts|\bsupported\b/i);
    // The access disclosure moved to the landing Platforms section, next to the destinations it qualifies.
    const platforms = read("components/marketing/Platforms.tsx");
    // Each note shows only while it is true: Meta access while Threads or Facebook is not public, TikTok until it is live.
    expect(platforms).toMatch(/\{LIMITED_EXTRA\.some\(\(p\) => !live\.includes\(p\)\)[^}]*&& `\$\{ACCESS_LIMITED_LINE\} `\}/);
    expect(platforms).toContain('{!live.includes("tiktok") && TIKTOK_PENDING}');
    expect(platforms).toMatch(/\{live\.includes\("linkedin"\) && <>[^<]*\{LINKEDIN_PAGES_NOTE\}<\/>\}/);
    expect(platforms).toContain("publicLive(configured)");
    expect(read("components/marketing/NavProduct.tsx")).toContain('desc: "The destinations Outlly supports"');
    expect(read("components/marketing/Difference.tsx")).toContain('label: "Multi-platform"');
  });

  test("the blog writer's defaults carry the notes, and only the exact R1374 lines move on", () => {
    expect(JSON.stringify(BLOG_FEATURES_DEFAULT)).not.toMatch(/Threads, Facebook and LinkedIn|TikTok/);
    expect(BLOG_BRAND_LINES_DEFAULT[1]).toContain(ACCESS_LIMITED_LINE);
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
    expect(content.PUBLISH_FAQ_A).not.toBe(content.PUBLISH_FAQ_A_1374);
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
