/*
 * R1374: the public pages say every platform Outlly publishes to. The owner confirmed on 2026-12-04 that Threads,
 * Facebook Pages and LinkedIn are approved and open to every account; TikTok is built and still waits on TikTok's
 * review, so it reads "rolling out".
 *
 * What is held here:
 *  1. The rule: CONFIRMED_EXTRA is Threads, Facebook and LinkedIn. With every platform's keys saved, six are
 *     Supported and TikTok is Rolling out, on /integrations, in the platforms sentence and in /llms.txt.
 *  2. The comparison rows: one for Threads, Facebook and LinkedIn on both row sets; the networks row is now about
 *     what Outlly does not reach (TikTok until its approval, Pinterest and the rest); the group counts add up.
 *  3. The words: the free plan is "any three platforms except X" everywhere it is described; nothing says Outlly
 *     publishes to TikTok; the inbox names only the platforms the inbox reads (lib/inbox-state.ts) and analytics
 *     only the platforms the sync reads (lib/analytics/sync.ts).
 *  4. Saved text: a FAQ row still holding the R1367 publishing answer, and the blog writer's R1367 lines, become
 *     today's once; an answer an admin wrote stays.
 * When TikTok's approval is confirmed: add it to CONFIRMED_EXTRA, drop TIKTOK_PENDING from the copy and update the
 * TikTok lines here.
 * R1469 (12-12): Meta's reviews are still open (Threads app unpublished, Page permissions at Standard access), so
 * Threads and Facebook moved to LIMITED_EXTRA ("Access may be limited"); LinkedIn stays confirmed. The rule lines
 * below follow tests/round-1469-platform-claims.test.ts.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type { Platform } from "../lib/domain";
import * as realRegistry from "../lib/social/registry";

const g = globalThis as unknown as { __r1374live?: Platform[] };
mock.module("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
const realLiveNow = realRegistry.liveNow;
mock.module("../lib/social/registry", () => ({ ...realRegistry, liveNow: async () => g.__r1374live ?? realLiveNow() }));

const { db } = await import("../lib/db");
const { PLATFORMS } = await import("../lib/domain");
const product = await import("../lib/marketing/product");
const { ROWS, CLIP_ROWS, ROW_GROUPS, CLIP_ROW_GROUPS } = await import("../lib/marketing/comparison");
const { COMPARE_PAGES, compareBySlug } = await import("../lib/marketing/compare");
const { GUIDES } = await import("../lib/marketing/guides");
const { FEATURE_PAGES, SOLUTION_PAGES } = await import("../lib/marketing/product-pages");
const content = await import("../lib/marketing/content");
const { llmsText, llmsFullText } = await import("../lib/marketing/llms");
const { ensureFaq, OLD_PLATFORM_ANSWERS } = await import("../lib/support/faq");
const { BLOG_FEATURES_DEFAULT, BLOG_BRAND_LINES_DEFAULT, upgradeBlogDefaults } = await import("../lib/blog/config");
const { COMMENT_PLATFORMS } = await import("../lib/inbox-state");
const { SYNCABLE } = await import("../lib/analytics/sync");

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const text = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const groupsOf = (html: string) =>
  [...html.matchAll(/data-group="([a-z-]+)"[\s\S]*?<\/ul>/g)].map((m) => ({ status: m[1], ids: [...m[0].matchAll(/<li id="([a-z]+)"/g)].map((x) => x[1]) }));
// R1426/R1427: Bluesky and Telegram ship switched off and are not part of the seven this round is about.
const ALL7 = PLATFORMS.filter((p) => p !== "bluesky" && p !== "telegram") as Platform[];
const SIX = ALL7.filter((p) => p !== "tiktok");
const LIMITED: Platform[] = ["threads", "facebook"];
const OPEN = SIX.filter((p) => !LIMITED.includes(p));
const NAME = Object.fromEntries(product.INTEGRATIONS.map((i) => [i.platform, i.name])) as Record<Platform, string>;
const and = (xs: string[]) => `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
const words = (slug: string) => {
  const p = compareBySlug(slug)!;
  return [p.title, p.description, p.lead, ...p.answer, ...p.pickThem, ...p.pickOutlly, ...p.faq.flatMap((f) => [f.q, f.a])].join(" ");
};
/** What a visitor or an AI reader is told: page data, the discovery files, the seeded answers and the page files. */
const PUBLIC_FILES = [
  "app/(marketing)/compare/page.tsx", "app/(marketing)/compare/[slug]/page.tsx", "app/(marketing)/integrations/page.tsx", "app/(marketing)/about/page.tsx",
  "app/(marketing)/features/page.tsx", "app/(marketing)/guides/page.tsx", "app/(marketing)/guides/[slug]/page.tsx", "app/(marketing)/pricing/page.tsx",
  "app/(marketing)/opengraph-image.tsx", "components/marketing/FinalCta.tsx", "components/marketing/Nav.tsx", "components/marketing/NavProduct.tsx",
  "components/marketing/Footer.tsx", "components/marketing/TrustLive.tsx", "components/marketing/Difference.tsx", "components/marketing/ProductPageView.tsx",
];
const publicCopy = () =>
  [
    JSON.stringify([COMPARE_PAGES.map((p) => words(p.slug)), GUIDES, FEATURE_PAGES, SOLUTION_PAGES, content.FEATURES, content.DIFFERENTIATION, content.PLATFORM_PITCH, content.FAQS, content.FINAL_CTA, content.PUBLISH_FAQ_A]),
    JSON.stringify([ROWS.map((r) => [r.feature, r.outly]), CLIP_ROWS.map((r) => [r.feature, r.outly]), BLOG_FEATURES_DEFAULT, BLOG_BRAND_LINES_DEFAULT, product.INTEGRATIONS]),
    llmsText("https://www.outlly.com/", { compare: true, clips: true, live: ALL7 }),
    ...PUBLIC_FILES.map(read),
  ].join("\n");

let integrations: { default: () => Promise<unknown> };
const FAQ_KEY = "migrate:faq-platforms-1374";
let hadKey = false;
beforeAll(async () => {
  if (!process.env.APP_URL) process.env.APP_URL = "http://localhost:3100";
  integrations = (await import("../app/(marketing)/integrations/page")) as unknown as typeof integrations;
  hadKey = !!(await db.setting.findUnique({ where: { key: FAQ_KEY } }));
}, 60_000);
afterAll(async () => {
  delete g.__r1374live;
  await db.faqItem.deleteMany({ where: { question: { startsWith: "r1374 " } } });
  if (!hadKey) await db.setting.deleteMany({ where: { key: FAQ_KEY } });
});

describe("R1374 the rule", () => {
  test("the list: LinkedIn is confirmed, Threads and Facebook are limited, TikTok is neither (R1469)", () => {
    expect([...product.CONFIRMED_EXTRA]).toEqual(["linkedin"]);
    expect([...product.LIMITED_EXTRA]).toEqual(["threads", "facebook"]);
    expect(product.CONFIRMED_EXTRA).not.toContain("tiktok");
  });

  test("with every platform's keys saved: four supported, two limited, TikTok rolling out, nothing closed", () => {
    for (const p of SIX) expect([p, product.integrationStatus(p, ALL7)]).toEqual([p, LIMITED.includes(p) ? "limited" : "supported"]);
    expect(product.integrationStatus("tiktok", ALL7)).toBe("rolling-out");
    expect(product.publicLive(ALL7)).toEqual(OPEN);
    // keys still decide: an extra without saved keys is not open, confirmed or not
    expect(product.integrationStatus("linkedin", ["instagram", "youtube", "x"])).toBe("not-open");
    expect(product.publicLive(["instagram", "youtube", "x", "linkedin"])).toEqual(["instagram", "youtube", "x", "linkedin"]);
  });

  test("the platforms sentence and /llms.txt name the four as supported, two as limited and TikTok as waiting", () => {
    const line = product.platformsLine(ALL7);
    expect(line).toBe(`Supported for publishing: ${and(OPEN.map((p) => NAME[p]))}. Publishing, but access may be limited while the platform reviews the Outlly app: Threads and Facebook. Waiting for approval (the connection is built; it opens once the platform approves the Outlly app): TikTok.`);
    expect(llmsText("https://www.outlly.com/", { live: ALL7 })).toContain(`- ${line}`);
    expect(llmsFullText("https://www.outlly.com/", { live: ALL7 } as never)).toContain(line);
  });

  test("/integrations: four under Supported, Threads and Facebook under Access may be limited, TikTok waiting", async () => {
    g.__r1374live = ALL7;
    const html = renderToStaticMarkup((await integrations.default()) as React.ReactElement);
    expect(groupsOf(html)).toEqual([
      { status: "supported", ids: OPEN },
      { status: "limited", ids: LIMITED },
      { status: "rolling-out", ids: ["tiktok"] },
    ]);
    const body = text(html);
    expect(body).toContain("Which platforms can Outlly publish to?");
    expect(body).toContain("Supported for publishing: Instagram, YouTube, X and LinkedIn.");
    expect(body).toContain("The free plan connects any three platforms except X. X is on paid plans.");
    const card = (id: string) => text(html.match(new RegExp(`<li id="${id}"[\\s\\S]*?</li>`))![0]);
    for (const id of ["threads", "facebook", "linkedin"]) expect(card(id)).toContain("Publishes");
    expect(card("tiktok")).not.toContain("Publishes");
    expect(card("linkedin")).toContain(product.LINKEDIN_PAGES_NOTE);
  });
});

describe("R1374 the comparison rows", () => {
  const row = (rows: typeof ROWS, f: string) => rows.find((r) => r.feature === f);
  test("a row for Threads, Facebook and LinkedIn on both row sets, Partly for Outlly (R1469), in the Publishing group", () => {
    for (const rows of [ROWS, CLIP_ROWS]) {
      const r = row(rows, "Publishes to Threads, Facebook and LinkedIn")!;
      expect(r.outly.value).toBe("partial");
      expect(r.outly.note).toMatch(/access (may be limited|allows)/);
    }
    const at = ROWS.findIndex((r) => r.feature === "Publishes to Threads, Facebook and LinkedIn");
    expect(at).toBeLessThan(ROW_GROUPS[0].rows);
    expect(ROWS[at - 1].feature).toBe("Reels, Shorts and X in one plan");
    expect(CLIP_ROWS.findIndex((r) => r.feature === "Publishes to Threads, Facebook and LinkedIn")).toBeLessThan(CLIP_ROW_GROUPS.slice(0, 2).reduce((n, g2) => n + g2.rows, 0));
    expect(ROW_GROUPS.reduce((n, g2) => n + g2.rows, 0)).toBe(ROWS.length);
    expect(CLIP_ROW_GROUPS.reduce((n, g2) => n + g2.rows, 0)).toBe(CLIP_ROWS.length);
    expect([ROWS.length, CLIP_ROWS.length]).toEqual([15, 13]);
  });

  test("the networks row is what Outlly does not reach: TikTok until its approval, Pinterest and the rest", () => {
    expect(row(ROWS, "Networks beyond Reels, Shorts and X")).toBeUndefined();
    expect(row(ROWS, "All three in one plan")).toBeUndefined();
    const r = row(ROWS, "TikTok, Pinterest and more")!;
    expect(r.outly.value).toBe("no");
    expect(r.outly.note).toMatch(/TikTok/);
    expect(r.outly.note).toMatch(/approv/);
    for (const [id, c] of Object.entries(r.cells)) {
      expect([id, /Threads|Facebook|LinkedIn/.test(c.note ?? "")]).toEqual([id, false]); // those are on their own row now
      expect([id, (c.note ?? "").includes("TikTok")]).toEqual([id, true]);
    }
  });

  test("every scheduler page says Outlly does not publish to the networks it lists, and that TikTok switches on later", () => {
    for (const p of COMPARE_PAGES.filter((x) => x.id !== "opusclip")) {
      const all = words(p.slug);
      expect([p.id, all.includes("Outlly does not publish to them today; TikTok switches on once TikTok approves the Outlly app.")]).toEqual([p.id, true]);
      expect([p.id, /Threads, Facebook and LinkedIn/.test(all)]).toEqual([p.id, true]);
    }
  });
});

describe("R1374 the words", () => {
  test("nothing public says the free plan is only Reels and Shorts, that Outlly connects to none, or that it publishes to TikTok", () => {
    const all = publicCopy();
    for (const bad of [
      /free plan (covers|is for|for) (the )?Reels and Shorts/i,
      /connects to none of them/,
      /Outlly (publishes|posts|connects) to TikTok/i,
      /\b(three|3) (places|destinations)\b/i,
      /All three in one plan|Networks beyond Reels, Shorts and X/,
      /Seven places|all seven/i,
    ]) expect([String(bad), bad.test(all)]).toEqual([String(bad), false]);
    // ("unlimited" is left out: competitors' own notes quote it)
    for (const bad of [/[\u2013\u2014]/, /\bguaranteed\b/i, /\bDMs?\b/]) {
      const copy = publicCopy().split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
      expect([String(bad), bad.test(copy)]).toEqual([String(bad), false]);
    }
  });

  test("the free plan is any three platforms except X wherever the plan is described", () => {
    expect(content.PUBLISH_FAQ_A).toContain("Instagram Reels, YouTube Shorts, X and LinkedIn are supported today.");
    expect(content.PUBLISH_FAQ_A).toContain(product.ACCESS_LIMITED_LINE);
    expect(content.PUBLISH_FAQ_A).toContain(product.TIKTOK_PENDING.replace(/\.$/, ""));
    expect(read("lib/marketing/llms.ts")).toContain('"- The free plan connects any three platforms except X. X is on paid plans, with a monthly limit on X posts.",');
    expect(ROWS.find((r) => r.feature === "Free plan")!.outly.note).toContain("any three platforms except X");
    expect(CLIP_ROWS.find((r) => r.feature === "Free plan")!.outly.note).toContain("any three platforms except X");
    for (const p of COMPARE_PAGES) expect([p.id, /free plan (covers|connects|publishes to) any three platforms except X/.test(words(p.slug))]).toEqual([p.id, true]);
    expect(read("app/(marketing)/pricing/page.tsx")).toContain("planLimits(p, clips)");
  });

  test("the inbox names the platforms the inbox reads; analytics name the platforms the sync reads", () => {
    const comments = product.INTEGRATIONS.filter((i) => i.comments).map((i) => i.platform);
    expect([...comments].sort()).toEqual([...COMMENT_PLATFORMS].sort());
    const src = read("lib/marketing/product.ts");
    expect(src).toContain(`const COMMENT_NAMES = "${and(COMMENT_PLATFORMS.map((p) => NAME[p]))}";`);
    const numbers = SYNCABLE.filter((p) => p !== "tiktok");
    expect([...numbers].sort()).toEqual(["facebook", "instagram", "threads", "youtube"]);
    expect(src).toContain('const NUMBER_NAMES = "Instagram, YouTube, Facebook and Threads";');
    const llms = llmsText("https://www.outlly.com/", { live: ALL7 });
    expect(llms).toContain("comments on your own Instagram, YouTube, X and Threads posts");
    expect(llms).toContain("Facebook and LinkedIn comments, and messages on other platforms, are not included.");
    const inbox = GUIDES.find((x) => x.slug === "reply-to-comments-one-inbox")!;
    expect(inbox.faq.map((f) => f.q)).toContain("What about Facebook and LinkedIn comments?");
  });

  test("the pages that list destinations name all six, and TikTok only as waiting", () => {
    expect(content.FEATURES[0].title).toBe("One upload, every place you post"); // R1469: no count while two are limited
    expect(content.FINAL_CTA.title).toBe("One video. Every channel. One afternoon back.");
    expect(read("components/marketing/Footer.tsx")).not.toMatch(/Threads|TikTok|Facebook/); // the refreshed footer links /integrations instead of listing destinations
    expect(read("components/marketing/NavProduct.tsx")).not.toMatch(/\b(six|Six|6) (platforms|places|destinations)\b|Threads, Facebook/); // R1469: no fixed list or count in the menu
    const integ = read("app/(marketing)/integrations/page.tsx");
    expect(integ).toContain("const DESCRIPTION = `Outlly publishes to ${PUBLISH_NAMES} through each platform's official API.");
    expect(product.PUBLISH_NAMES).toBe(and(OPEN.map((p) => NAME[p])));
    for (const p of ["threads", "facebook", "linkedin"]) {
      const pitch = content.PLATFORM_PITCH.find((x) => x.id === p)!;
      expect([p, /Access depends on approval/.test(JSON.stringify(pitch))]).toEqual([p, false]);
      expect([p, /Access may be limited/.test(pitch.needs)]).toEqual([p, LIMITED.includes(p as Platform)]);
    }
    expect(JSON.stringify(content.PLATFORM_PITCH.find((x) => x.id === "tiktok"))).toMatch(/approv/i);
    expect(JSON.stringify(BLOG_FEATURES_DEFAULT)).not.toMatch(/TikTok/);
    expect(JSON.stringify(BLOG_FEATURES_DEFAULT)).not.toMatch(/Threads, Facebook and LinkedIn|\bsix platforms\b/); // R1469: no fixed list while two are limited
    expect(JSON.stringify(BLOG_FEATURES_DEFAULT)).toMatch(/supported platform/);
    expect(BLOG_BRAND_LINES_DEFAULT[1]).toContain(product.TIKTOK_PENDING);
  });
});

describe("R1374 saved text", () => {
  test("a FAQ row with the R1367 publishing answer gets today's once; an admin's answer stays", async () => {
    await db.setting.deleteMany({ where: { key: FAQ_KEY } });
    await db.faqItem.deleteMany({ where: { question: { startsWith: "r1374 " } } });
    expect(OLD_PLATFORM_ANSWERS).toEqual([{ old: content.PUBLISH_FAQ_A_1367, answer: content.PUBLISH_FAQ_A }]);
    expect(content.PUBLISH_FAQ_A_1367).toContain("Instagram Reels, YouTube Shorts and X are supported today.");
    // ensureFaq only migrates a table that already has rows
    await db.faqItem.create({ data: { category: "Publishing", question: "r1374 old", answer: content.PUBLISH_FAQ_A_1367 } });
    await db.faqItem.create({ data: { category: "Publishing", question: "r1374 admin", answer: "Our own words about Instagram, YouTube and X." } });
    await ensureFaq();
    expect((await db.faqItem.findFirst({ where: { question: "r1374 old" } }))?.answer).toBe(content.PUBLISH_FAQ_A);
    expect((await db.faqItem.findFirst({ where: { question: "r1374 admin" } }))?.answer).toBe("Our own words about Instagram, YouTube and X.");
    await db.faqItem.create({ data: { category: "Publishing", question: "r1374 again", answer: content.PUBLISH_FAQ_A_1367 } });
    await ensureFaq();
    expect((await db.faqItem.findFirst({ where: { question: "r1374 again" } }))?.answer).toBe(content.PUBLISH_FAQ_A_1367);
    expect(read("lib/support/faq.ts")).toMatch(/await fixConnectAnswers\(\);\n\s+await fixPlatformAnswers\(\);/);
  });

  test("the blog writer's R1367 lines become today's; a line an admin wrote stays", () => {
    const old = [
      { id: "scheduler", name: "Scheduler", helpsWith: "posting the same video to Instagram Reels, YouTube Shorts and X from one place, now or at a set time", href: "/features/social-media-scheduler" },
      { id: "analytics", name: "Analytics", helpsWith: "seeing how each Reel and Short published through Outlly performed", href: "/features/social-media-analytics" },
    ];
    const mine = { id: "captions", name: "My captions", helpsWith: "something I wrote", href: "/features/ai-caption-generator" };
    const up = upgradeBlogDefaults({ featureRefs: [...old, mine], brandLines: [BLOG_BRAND_LINES_DEFAULT[0], "Outlly publishes to Instagram Reels and YouTube Shorts on every plan, and to X on paid plans.", "We answer every email."] });
    expect(up.featureRefs).toEqual([BLOG_FEATURES_DEFAULT.find((f) => f.id === "scheduler")!, BLOG_FEATURES_DEFAULT.find((f) => f.id === "analytics")!, mine]);
    expect(up.brandLines).toEqual([BLOG_BRAND_LINES_DEFAULT[0], BLOG_BRAND_LINES_DEFAULT[1], "We answer every email."]);
  });
});

describe("R1374 the home platforms strip", () => {
  test("the home strip separates Meta access from TikTok approval", () => {
    const src = read("components/marketing/Platforms.tsx");
    expect(src).toContain("LIMITED_EXTRA.some");
    expect(src).toContain('!live.includes("tiktok")');
    expect(src).not.toContain("switch on once approved");
  });
});
