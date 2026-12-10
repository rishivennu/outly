/**
 * R1425 slice D: every screen that shows a post shows a text post (no file) with its words, and still shows a video
 * and a carousel as before; the format words and the intelligence maths take "text"; onboarding counts a text post;
 * the public copy says text posts go to X, Threads, Facebook and LinkedIn.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PostRecord } from "../lib/intelligence/core";

const realNav = require("next/navigation");
const router = { push() {}, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} };
mock.module("next/navigation", () => ({ ...realNav, useRouter: () => router, usePathname: () => "/home", useSearchParams: () => new URLSearchParams() }));
const realUserCtx = require("../components/shell/UserContext");
mock.module("../components/shell/UserContext", () => ({ ...realUserCtx, useUser: () => ({ timezone: "UTC", id: "u1", name: "Tester" }) }));

const { TextTile, postText, tileLines } = await import("../components/shared/TextTile");
const { PostCard } = await import("../components/calendar/PostCard");
const { RecycleCard } = await import("../components/home/RecycleCard");
const { ApprovalsBoard } = await import("../components/approvals/ApprovalsBoard");
const { ReviewPage } = await import("../components/review/ReviewPage");
const { formatOf } = await import("../lib/pip/analytics-core");
const { formatNoun, formatPlural } = await import("../lib/intelligence/format-words");
const { formatPerformance, periodOf, whatIsWorking, whatNeedsAttention } = await import("../lib/intelligence/core");
const { applyAction } = await import("../lib/intelligence/planner-core");

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const LONG_DASH = /\u2014|\u2013/;
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

const WORDS = "Shipping day.\nThe new planner is live for everyone.\n\nTell me what you think.";
const target = (platform: string, caption: string | null) => ({ id: `t-${platform}`, platform, caption, title: null, description: null, hashtags: [], status: "draft", platformStatus: null, error: null, url: null });
const media = (kind: "video" | "image") => ({
  id: `m-${kind}`, filename: kind === "video" ? "clip.mp4" : "slide.jpg", mimeType: kind === "video" ? "video/mp4" : "image/jpeg", size: 1000, duration: kind === "video" ? 12 : null,
  width: 1080, height: 1920, status: "ready", createdAt: "2026-12-01T00:00:00.000Z", url: `/preview/${kind}`, thumbnailUrl: `/thumb/${kind}.jpg`, kind,
});
function post(format: "text" | "video" | "carousel") {
  return {
    id: `p-${format}`, title: format === "text" ? null : `My ${format}`, story: null, storyMeta: null, hook: null, status: "scheduled", lifecycle: "active",
    archivedAt: null, scheduledAt: "2026-12-10T09:00:00.000Z", publishedAt: null, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
    requireApproval: true, review: { id: "r1", status: "pending", expired: false, reviewerName: null, note: null, createdAt: "2026-12-01T00:00:00.000Z" }, approved: false,
    editedBy: null, editedAt: null, media: format === "text" ? null : media(format === "video" ? "video" : "image"), format,
    items: format === "carousel" ? [media("image"), media("image")] : [],
    targets: format === "text" ? [target("x", WORDS), target("linkedin", WORDS)] : [target("instagram", `Caption for the ${format}`)],
    accountIds: {}, slideCount: format === "carousel" ? 2 : 0,
  } as never;
}
const FORMATS = ["text", "video", "carousel"] as const;

describe("R1425 TextTile", () => {
  test("the first lines, at most six and 280 characters, blank lines dropped", () => {
    expect(tileLines(WORDS)).toBe("Shipping day.\nThe new planner is live for everyone.\nTell me what you think.");
    expect(tileLines(Array.from({ length: 9 }, (_, i) => `line ${i}`).join("\n")).split("\n").length).toBe(6);
    expect(tileLines("a".repeat(500)).length).toBe(280);
  });
  test("postText: the first place with words, then the creator's own words", () => {
    expect(postText({ targets: [{ caption: " " }, { caption: "Hello" }] })).toBe("Hello");
    expect(postText({ targets: [], story: "Story words" })).toBe("Story words");
    expect(postText({ title: "Only a title" })).toBe("Only a title");
    expect(postText({})).toBe("");
  });
  test("renders hidden from screen readers, with a fallback when there are no words", () => {
    const h = html(createElement(TextTile, { text: "" }));
    expect(h).toContain('aria-hidden="true"');
    expect(h).toContain("data-text-tile");
    expect(h).toContain("Text post");
  });
});

describe("R1425 surfaces render a text post, a video and a carousel", () => {
  test("calendar card: tile, row and chip", () => {
    for (const f of FORMATS)
      for (const variant of ["tile", "row", "chip"] as const) {
        const h = html(createElement(PostCard, { post: post(f), status: "scheduled", tz: "UTC", variant, onOpen: () => {} }));
        if (variant === "chip") continue;
        if (f === "text") {
          expect(h).toContain("data-text-tile");
          expect(h).toContain("Shipping day.");
          expect(h).not.toContain("/thumb/");
        } else {
          expect(h).not.toContain("data-text-tile");
          expect(h).toContain(f === "video" ? "/thumb/video.jpg" : "/thumb/image.jpg");
        }
      }
  });
  test("approvals board", () => {
    const h = html(createElement(ApprovalsBoard, { initial: FORMATS.map(post) }));
    expect((h.match(/data-text-tile/g) ?? []).length).toBe(1);
    expect(h).toContain("Shipping day.");
    expect(h).toContain("/thumb/video.jpg");
    expect(h).toContain("/thumb/image.jpg");
  });
  test("home: worth posting again", () => {
    const rows = [
      { id: "a", title: "A text post", thumb: null, words: WORDS, views: 10, publishedAt: "2026-10-01T00:00:00.000Z", platforms: ["x"] },
      { id: "b", title: "A video", thumb: "/thumb/video.jpg", views: 20, publishedAt: "2026-10-01T00:00:00.000Z", platforms: ["instagram"] },
    ];
    const h = html(createElement(RecycleCard, { posts: rows }));
    expect((h.match(/data-text-tile/g) ?? []).length).toBe(1);
    expect(h).toContain("Shipping day.");
    expect(h).toContain("/thumb/video.jpg");
  });
  test("the review page a client opens", () => {
    for (const f of FORMATS) {
      const p = post(f) as unknown as { title: string | null; hook: null; story: null; scheduledAt: string; media: unknown; format: string; targets: unknown[]; review: unknown };
      const data = { review: p.review, open: true, creatorName: "Asha", post: { title: p.title, hook: p.hook, story: p.story, scheduledAt: p.scheduledAt, media: p.media, format: p.format, targets: p.targets } } as never;
      const h = html(createElement(ReviewPage, { token: "tok", data }));
      if (f === "text") {
        expect(h).toContain("data-text-tile");
        expect(h).toContain("Text post");
        expect(h).not.toContain("<video");
      } else {
        expect(h).not.toContain("data-text-tile");
        expect(h).toContain(f === "video" ? "<video" : "/thumb/image.jpg");
      }
    }
  });
  test("every surface reads post.media without assuming it is there", () => {
    const files = [
      "components/approvals/ApprovalsBoard.tsx", "components/calendar/PostCard.tsx", "components/posts/PostSheet.tsx", "components/content/ContentLibrary.tsx",
      "components/content/ReelAnalytics.tsx", "app/(studio)/home/page.tsx", "components/review/ReviewPage.tsx", "lib/inbox.ts", "lib/pip/tools-analytics.ts", "lib/pip/tools-content.ts",
    ];
    // a read straight off post.media is only fine on a line that has already checked it with ?.
    const unsafe = (s: string) => s.split("\n").filter((l) => /\b(?:p|post|nv|data\.post)\.media\.(?:thumbnailUrl|url|kind|duration|originalFilename)/.test(l) && !/media\?\./.test(l));
    for (const f of files) expect([f, unsafe(read(f))]).toEqual([f, []]);
  });
});

describe("R1425 format words and maths", () => {
  test("labels", () => {
    expect(formatNoun("text")).toBe("text post");
    expect(formatPlural("text")).toBe("text posts");
    expect(formatNoun("video")).toBe("video");
    expect(formatPlural("story")).toBe("stories");
    expect(formatOf(null, null, "text")).toBe("Text");
    expect(formatOf("video/mp4", 20, "video")).not.toBe("Text");
  });
  test("the planner takes text as a format", () => {
    const rec = { id: "r", status: "open", title: "T", concept: "C", format: "video", platform: "x" } as never;
    const bad = applyAction(rec, "edit", { format: "poster" }, "u", []) as { message?: string };
    expect(bad.message).toBe("Pick a format: video, photo, carousel, Story or text.");
    expect("error" in (applyAction(rec, "edit", { format: "text" }, "u", []) as object)).toBe(false);
  });
  test("intelligence with text posts gives finite numbers and names the format", () => {
    const NOW = Date.parse("2026-12-09T12:00:00Z");
    const period = periodOf(NOW, 30);
    let n = 0;
    const rec = (format: string, views: number, daysAgo: number): PostRecord => ({ id: `r${++n}`, platform: "threads", format, publishedAt: new Date(NOW - daysAgo * 864e5).toISOString(), metrics: { views, likes: 5, comments: 1, shares: 1, saves: 0 } });
    const posts = [...[3, 4, 5, 6].map((d) => rec("text", 300, d)), ...[33, 34, 35, 36].map((d) => rec("text", 100, d)), ...[3, 4, 5].map((d) => rec("video", 200, d))];
    const groups = formatPerformance(posts, "awareness");
    expect(groups.some((g) => g.format === "text")).toBe(true);
    const nums = JSON.stringify(groups).match(/-?\d+(\.\d+)?(e-?\d+)?|NaN|Infinity|null/g) ?? [];
    expect(nums).not.toContain("NaN");
    expect(JSON.stringify(groups)).not.toMatch(/NaN|Infinity/);
    const signals = [...whatIsWorking(posts, "awareness", period), ...whatNeedsAttention(posts, "awareness", period)];
    expect(JSON.stringify(signals)).not.toMatch(/NaN|Infinity|undefined/);
    const words = JSON.stringify(signals);
    if (signals.length) expect(words).toMatch(/text post/);
  });
});

describe("R1425 onboarding", () => {
  let db: typeof import("../lib/db").db;
  let onboardingFor: typeof import("../lib/onboarding").onboardingFor;
  const made: string[] = [];
  beforeAll(async () => {
    ({ db } = await import("../lib/db"));
    ({ onboardingFor } = await import("../lib/onboarding"));
  }, 60_000);
  afterAll(async () => {
    await db.post.deleteMany({ where: { userId: { in: made } } });
    await db.user.deleteMany({ where: { id: { in: made } } });
  });
  test("a first post that is a text post completes the create step; nothing saved leaves it to do", async () => {
    const mk = async () => {
      const u = await db.user.create({ data: { name: "Text Tester", email: `r1425d-${made.length}-${Date.now()}@test.dev`, passwordHash: "x" } });
      made.push(u.id);
      return u;
    };
    const a = await mk();
    const stepOf = async (id: string) => (await onboardingFor({ id, actor: null } as never)).steps.find((s) => s.id === "create")!.status;
    expect(await stepOf(a.id)).toBe("todo");
    await db.post.create({ data: { userId: a.id, format: "text", status: "draft" } });
    expect(await stepOf(a.id)).toBe("done");
  });
});

describe("R1425 public copy", () => {
  const { PRODUCT_FEATURES, LIMITATIONS, featureById } = require("../lib/marketing/product");
  const { PRODUCT_PAGES } = require("../lib/marketing/product-pages");
  const { GUIDES } = require("../lib/marketing/guides");
  const { X_FAQ_A, GROWTH_BLOCKS } = require("../lib/marketing/content");
  const SENTENCE = "Text posts go to X, Threads, Facebook and LinkedIn.";
  const sources = ["lib/marketing/product.ts", "lib/marketing/product-pages.ts", "lib/marketing/guides.ts", "lib/marketing/content.ts", "app/(marketing)/pricing/page.tsx", "app/(marketing)/integrations/page.tsx", "docs/feature-inventory.md"];

  test("the new sentence is said, the old one is gone everywhere public", () => {
    expect(read("lib/marketing/product.ts")).toContain(SENTENCE);
    expect(read("lib/marketing/product-pages.ts")).toContain(SENTENCE);
    expect(LIMITATIONS.join(" ")).toContain(SENTENCE);
    const old = /no text-only posts|text-only updates|always carries one or the other|every post (carries|needs) a video or photos|carries a video or photos|A caption never goes out on its own/i;
    for (const f of sources) expect([f, old.test(read(f).replace(/X_FAQ_A_1374 = "[^"]*"/, ""))]).toEqual([f, false]);
    expect(X_FAQ_A).toContain("text alone");
    expect(GUIDES.find((g: { slug: string }) => g.slug === "schedule-x-posts").needs.join(" ")).toContain("280 characters");
  });
  test("Instagram and YouTube still need a photo or a video, and TikTok is not named as live", () => {
    // R1425 review: TikTok is named on public surfaces only as waiting.
    expect(read("lib/marketing/product.ts")).toContain("Instagram and YouTube need a photo or a video.");
    expect(LIMITATIONS.join(" ")).toContain("Instagram and YouTube need a photo or a video.");
    expect(read("lib/marketing/product.ts")).not.toContain("YouTube and TikTok need");
    // the feature and solution pages name TikTok only as waiting (R1368), so they say it for Instagram and YouTube
    expect(read("lib/marketing/product-pages.ts")).toContain("Instagram and YouTube need a photo or a video.");
  });
  test("the text-posts feature: live, X on paid plans only, on at least one page", () => {
    const f = featureById("text-posts");
    expect(f).toBeTruthy();
    expect(f.platforms).toBe("X, Threads, Facebook and LinkedIn");
    expect(f.plans).toMatch(/X on paid plans/);
    expect(f.plans).not.toMatch(/X on every plan/);
    expect(PRODUCT_PAGES.some((p: { features: string[] }) => p.features.includes("text-posts"))).toBe(true);
    for (const x of PRODUCT_FEATURES) expect([x.id, PRODUCT_PAGES.some((p: { features: string[] }) => p.features.includes(x.id))]).toEqual([x.id, true]);
    expect(f.limits.join(" ")).toMatch(/not a thread of several/);
    expect(JSON.stringify(f)).not.toMatch(/link card|link preview/i);
  });
  test("nothing is Coming soon about text posts any more", () => {
    expect(GROWTH_BLOCKS.flatMap((b: { bullets: { label: string; soon?: boolean }[] }) => b.bullets).find((x: { label: string }) => x.label === "Text posts").soon).toBeFalsy();
    expect(read("components/marketing/growth/Examples.tsx")).not.toContain("Coming soon");
  });
  test("no em or en dashes; pricing and integrations keep the digit rule and name no extra platform", () => {
    for (const f of [...sources, "components/marketing/growth/Examples.tsx", "docs/seo-geo-audit.md"]) expect([f, LONG_DASH.test(read(f))]).toEqual([f, false]);
    for (const f of ["app/(marketing)/pricing/page.tsx", "app/(marketing)/integrations/page.tsx", "app/(marketing)/about/page.tsx"]) {
      const src = read(f).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ").replace(/className=(\{`[^`]*`\}|"[^"]*")/g, " ").replace(/const CTA = "[^"]*";/, " ").replace(/<\/?h\d/g, "<h");
      for (const d of new Set(src.match(/\d+/g) ?? [])) expect([f, d, ["0", "1", "2", "18", "36", "256"].includes(d)]).toEqual([f, d, true]);
      expect(src).not.toMatch(/TikTok|Threads|LinkedIn/);
    }
  });
  test("the inventory lists text posts as built and no longer as not claimed", () => {
    const inv = read("docs/feature-inventory.md");
    expect(inv).toContain("| Text posts | live | X, Threads, Facebook and LinkedIn |");
    expect(inv).not.toContain("| Text-only X posts |");
  });
});
