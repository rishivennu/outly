/*
 * R1599: Meta approved the Facebook Page permissions (12-27) and the Threads app was published (12-28), so Threads and
 * Facebook are Supported everywhere and no public copy says their access "may be limited". Facebook Page comments are
 * still not approved, and personal Facebook profiles still cannot be published to.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type { Platform } from "../lib/domain";
import * as realRegistry from "../lib/social/registry";

const g = globalThis as unknown as { __r1599live?: Platform[] };
mock.module("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
const realLiveNow = realRegistry.liveNow;
mock.module("../lib/social/registry", () => ({ ...realRegistry, liveNow: async () => g.__r1599live ?? realLiveNow() }));

const { PLATFORMS } = await import("../lib/domain");
const product = await import("../lib/marketing/product");
const content = await import("../lib/marketing/content");
const { ROWS, CLIP_ROWS } = await import("../lib/marketing/comparison");
const { COMPARE_PAGES } = await import("../lib/marketing/compare");
const { GUIDES } = await import("../lib/marketing/guides");
const { PRODUCT_PAGES, SITE_PAGES } = await import("../lib/marketing/product-pages");
const { llmsFullText, llmsText } = await import("../lib/marketing/llms");
const blog = await import("../lib/blog/config");

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const text = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const groupsOf = (html: string) =>
  [...html.matchAll(/data-group="([a-z-]+)"[\s\S]*?<\/ul>/g)].map((m) => ({ status: m[1], ids: [...m[0].matchAll(/<li id="([a-z]+)"/g)].map((x) => x[1]) }));
const ALL7 = PLATFORMS.filter((p) => p !== "bluesky" && p !== "telegram") as Platform[];
const META = ["threads", "facebook"] as const;
const REVIEW_WORDS = /access may be limited|while Meta reviews|Meta's review|where access allows/i;

let integrations: { default: () => Promise<unknown> };
beforeAll(async () => {
  if (!process.env.APP_URL) process.env.APP_URL = "http://localhost:3100";
  integrations = (await import("../app/(marketing)/integrations/page")) as unknown as typeof integrations;
}, 60_000);
afterAll(() => {
  delete g.__r1599live;
});
const render = async (live: Platform[]) => {
  g.__r1599live = live;
  return renderToStaticMarkup((await integrations.default()) as React.ReactElement);
};

describe("R1599 the registry", () => {
  test("Threads and Facebook are confirmed; nothing is limited; TikTok is neither", () => {
    expect([...product.CONFIRMED_EXTRA]).toEqual(["linkedin", "threads", "facebook"]);
    expect([...product.LIMITED_EXTRA]).toEqual([]);
    expect(product.CONFIRMED_EXTRA).not.toContain("tiktok");
  });

  test("with every key saved, Threads and Facebook are Supported", () => {
    for (const p of META) {
      expect([p, product.integrationStatus(p, ALL7)]).toEqual([p, "supported"]);
      expect(product.platformAvailability(p, ALL7)).toEqual({ status: "supported", label: "Supported", note: product.INTEGRATION_STATUS_NOTE.supported });
    }
    expect(product.publicLive(ALL7)).toEqual(["instagram", "youtube", "x", "threads", "facebook", "linkedin"]);
    expect(product.integrationStatus("tiktok", ALL7)).toBe("rolling-out");
  });

  test("PLATFORM_NOTE keeps only TikTok", () => {
    expect(Object.keys(product.PLATFORM_NOTE)).toEqual(["tiktok"]);
  });

  test("the fixed lists name all six in INTEGRATIONS order", () => {
    expect(product.CORE_DESTINATIONS).toBe("Instagram Reels, YouTube Shorts, X, Threads, Facebook Pages and LinkedIn");
    expect(product.PUBLISH_NAMES).toBe("Instagram, YouTube, X, Threads, Facebook and LinkedIn");
    const names = product.INTEGRATIONS.filter((i) => product.publicLive(ALL7).includes(i.platform)).map((i) => i.name);
    expect(names.join(", ").replace(/, (?=[^,]*$)/, " and ")).toBe(product.PUBLISH_NAMES);
    expect(product.PLATFORMS_SENTENCE).toBe(`Outlly publishes to ${product.CORE_DESTINATIONS}. ${product.TIKTOK_PENDING}`);
    expect(product.platformsLine(ALL7)).toBe(
      "Supported for publishing: Instagram, YouTube, X, Threads, Facebook and LinkedIn. Waiting for approval (the connection is built; it opens once the platform approves the Outlly app): TikTok.",
    );
    expect("ACCESS_LIMITED_LINE" in product).toBe(false);
  });
});

describe("R1599 /integrations", () => {
  test("every key saved: six Supported, TikTok waiting, no limited group or FAQ", async () => {
    const html = await render(ALL7);
    expect(groupsOf(html)).toEqual([
      { status: "supported", ids: ["instagram", "youtube", "x", "threads", "facebook", "linkedin"] },
      { status: "rolling-out", ids: ["tiktok"] },
    ]);
    const body = text(html);
    expect(body).not.toMatch(REVIEW_WORDS);
    expect(body).not.toContain("Why may access");
    expect(body).toContain("Personal profiles cannot be published to.");
  });
});

describe("R1599 the words", () => {
  const surfaces = () => ({
    llmsText: llmsText("https://www.outlly.com/", { live: ALL7 }),
    llmsFullText: llmsFullText("https://www.outlly.com/", { live: ALL7 } as never),
    PLATFORMS_SENTENCE: product.PLATFORMS_SENTENCE,
    PRODUCT_QA: JSON.stringify(product.PRODUCT_QA),
    PRODUCT_FEATURES: JSON.stringify([product.PRODUCT_FEATURES, product.LIMITATIONS, product.PILLARS, product.INTEGRATIONS]),
    content: JSON.stringify([content.FEATURES, content.PLATFORM_PITCH, content.PUBLISH_FAQ_A, content.FAQS]),
    comparison: JSON.stringify([ROWS, CLIP_ROWS]),
    compare: JSON.stringify(COMPARE_PAGES),
    guides: JSON.stringify(GUIDES),
    productPages: JSON.stringify([PRODUCT_PAGES, SITE_PAGES]),
    blog: JSON.stringify([blog.BLOG_FEATURES_DEFAULT, blog.BLOG_BRAND_LINES_DEFAULT]),
  });

  test("no public surface says Threads or Facebook access is limited or under Meta's review", () => {
    for (const [name, s] of Object.entries(surfaces())) expect([name, REVIEW_WORDS.test(s)]).toEqual([name, false]);
  });

  test("the components no longer carry the access line", () => {
    for (const f of ["components/marketing/Platforms.tsx", "components/marketing/Footer.tsx", "components/marketing/FactsLive.tsx"]) {
      expect([f, /ACCESS_LIMITED_LINE|access may be limited/i.test(read(f))]).toEqual([f, false]);
    }
  });

  test("hand-written lists name Threads and Facebook; LinkedIn company Pages stay partial", () => {
    expect(product.featureById("publishing")!.plans).toContain("Instagram, YouTube, Threads, Facebook and LinkedIn on every plan");
    expect(product.PRODUCT_QA.find((q) => q.q === "Is there a free plan?")!.a).toContain("(Instagram, YouTube, Threads, Facebook and LinkedIn)");
    expect(content.PUBLISH_FAQ_A).toContain(`${product.CORE_DESTINATIONS} are supported today.`);
    for (const rows of [ROWS, CLIP_ROWS]) {
      const r = rows.find((x) => x.feature === "Publishes to Threads, Facebook and LinkedIn")!;
      expect(r.outly.value).toBe("partial");
    }
    expect(ROWS.find((x) => x.feature === "Publishes to Threads, Facebook and LinkedIn")!.outly.note).toContain("company Pages need LinkedIn's separate approval");
    expect(blog.BLOG_BRAND_LINES_DEFAULT[1]).toContain(`Outlly publishes to ${product.PUBLISH_NAMES}.`);
    expect(blog.BLOG_BRAND_LINES_DEFAULT[1]).toContain(product.LINKEDIN_PAGES_NOTE);
  });

  test("Facebook Page comments are still not claimed", () => {
    expect(product.INTEGRATIONS.find((i) => i.platform === "facebook")!.comments).toBe(false);
    expect(product.featureById("inbox")!.limits).toContain("Comments on Facebook and LinkedIn posts stay in those apps for now.");
    const all = Object.values(surfaces()).join("\n");
    expect(all).not.toMatch(/comments (from|on) [^.]*Facebook[^.]* (arrive|come|land) in/i);
    expect(all).not.toMatch(/Instagram, YouTube, X, Threads(,| and) Facebook[^.]*inbox/i);
  });

  test("personal Facebook profiles are still excluded", () => {
    expect(product.INTEGRATIONS.find((i) => i.platform === "facebook")!.needs).toContain("Personal profiles cannot be published to.");
    expect(product.featureById("publishing")!.limits).toContain("Facebook posts go to a Page you manage; personal Facebook profiles cannot be published to.");
    expect(product.CORE_DESTINATIONS).toContain("Facebook Pages");
  });
});

describe("R1599 saved copies move on", () => {
  test("an untouched R1469 blog brand line becomes today's; an edited one stays", () => {
    const old1469 = "Outlly publishes to Instagram, YouTube, X and LinkedIn. X is on paid plans, and the free plan connects any three platforms other than X at a time. Threads and Facebook Pages publish too, but access may be limited while Meta reviews the Outlly app. Posting as a LinkedIn company Page needs LinkedIn's separate approval and is offered only where it is switched on. TikTok is built and switches on once TikTok approves the Outlly app.";
    const up = blog.upgradeBlogDefaults({ featureRefs: [], brandLines: ["Ours.", old1469, `${old1469} Edited.`] });
    expect(up.brandLines).toEqual(["Ours.", blog.BLOG_BRAND_LINES_DEFAULT[1], `${old1469} Edited.`]);
  });

  test("the R1469 help-centre answer is kept for the one-time move to today's", () => {
    expect(content.PUBLISH_FAQ_A_1469).toContain("access may be limited while Meta reviews the Outlly app");
    expect(content.PUBLISH_FAQ_A).not.toBe(content.PUBLISH_FAQ_A_1469);
    const faq = read("lib/support/faq.ts");
    expect(faq).toContain("[{ old: PUBLISH_FAQ_A_1469, answer: PUBLISH_FAQ_A }]");
    expect(faq).toMatch(/await fixPlatformAnswers1469\(\);\n\s*await fixPlatformAnswers1599\(\);/);
  });

  test("a FAQ row with the R1469 publishing answer gets today's once; an admin's answer stays", async () => {
    const { db } = await import("../lib/db");
    const { ensureFaq, OLD_PLATFORM_ANSWERS_1599 } = await import("../lib/support/faq");
    const KEY = "migrate:faq-platforms-1599";
    await db.setting.deleteMany({ where: { key: KEY } });
    await db.faqItem.deleteMany({ where: { question: { startsWith: "r1599c " } } });
    expect(OLD_PLATFORM_ANSWERS_1599).toEqual([{ old: content.PUBLISH_FAQ_A_1469, answer: content.PUBLISH_FAQ_A }]);
    await db.faqItem.create({ data: { category: "Publishing", question: "r1599c old", answer: content.PUBLISH_FAQ_A_1469 } });
    await db.faqItem.create({ data: { category: "Publishing", question: "r1599c admin", answer: `${content.PUBLISH_FAQ_A_1469} Ours.` } });
    await ensureFaq();
    expect((await db.faqItem.findFirst({ where: { question: "r1599c old" } }))?.answer).toBe(content.PUBLISH_FAQ_A);
    expect((await db.faqItem.findFirst({ where: { question: "r1599c admin" } }))?.answer).toBe(`${content.PUBLISH_FAQ_A_1469} Ours.`);
    await db.faqItem.create({ data: { category: "Publishing", question: "r1599c again", answer: content.PUBLISH_FAQ_A_1469 } });
    await ensureFaq();
    expect((await db.faqItem.findFirst({ where: { question: "r1599c again" } }))?.answer).toBe(content.PUBLISH_FAQ_A_1469);
    await db.faqItem.deleteMany({ where: { question: { startsWith: "r1599c " } } });
  }, 60_000);
});
