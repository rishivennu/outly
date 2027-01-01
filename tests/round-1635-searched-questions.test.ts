/*
 * R1635: the three scheduling guides and the multi-platform page answer the questions people typed into Google to reach
 * them (Search Console, September 2025 to January 2027), in their words, as headings. The first one opens the guide.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GUIDES, guideBySlug, guideQuestions, guideWordCount } from "../lib/marketing/guides";
import { PRODUCT_PAGES } from "../lib/marketing/product-pages";

const ASKED: Record<string, string[]> = {
  "schedule-instagram-reels": ["Can you schedule Reels on Instagram?", "How do I schedule a Reel on Instagram?", "How to schedule Reels on Instagram from PC"],
  "schedule-youtube-shorts": ["Can you schedule YouTube Shorts?", "How many Shorts can I schedule on YouTube?"],
  "schedule-x-posts": ["Can you schedule posts on X (Twitter)?", "How do I schedule a post on X?", "How do I schedule a post on X on mobile?", "How to edit scheduled posts on X"],
};
const sentences = (s: string) => s.replaceAll("x.com", "xcom").split(/(?<=[.?!:])\s/);

describe("R1635 searched questions", () => {
  for (const [slug, asked] of Object.entries(ASKED))
    test(`${slug}: the questions are there, the first one leads, each once`, () => {
      const g = guideBySlug(slug)!;
      const qs = guideQuestions(g).map((f) => f.q);
      expect(qs.slice(0, asked.length)).toEqual(asked);
      expect(g.answer!.q).toBe(asked[0]);
      expect(new Set(qs.map((q) => q.toLowerCase())).size).toBe(qs.length);
      expect(g.updated).toBe("2027-01-01");
    });

  test("the leading answer says yes at once, and the whole answer fits in a short paragraph", () => {
    for (const slug of Object.keys(ASKED)) {
      const a = guideBySlug(slug)!.answer!.a;
      expect(sentences(a)[0]).toMatch(/^Yes[.,]/);
      expect(a.split(/\s+/).length).toBeLessThanOrEqual(70);
      expect(a).toContain("Outlly");
    }
  });

  test("the platform's own way is told truthfully: a public Instagram account can schedule in the app, Outlly needs a professional one", () => {
    const ig = guideBySlug("schedule-instagram-reels")!;
    expect(ig.answer!.a).toContain("any public account");
    expect(ig.answer!.a).toContain("posts to Business and Creator accounts");
    expect(ig.faq.find((f) => f.q.includes("personal Instagram account"))!.a).toMatch(/^In the Instagram app, yes, if the account is public\. Through Outlly .* no:/);
    const x = guideBySlug("schedule-x-posts")!;
    expect(x.answer!.a).toContain("on its paid plans");
    expect(JSON.stringify(x)).not.toContain("works on the web but"); // X's phone apps schedule since September and November 2026
    expect(guideBySlug("schedule-youtube-shorts")!.faq[0].a).toMatch(/^YouTube does not publish a number\./);
  });

  test("guides without a leading question are unchanged in shape; the word count reads every question", () => {
    const rest = GUIDES.filter((g) => !ASKED[g.slug]);
    expect(rest.length).toBe(7);
    for (const g of rest) expect(guideQuestions(g)).toEqual(g.faq);
    const g = guideBySlug("schedule-x-posts")!;
    expect(guideWordCount(g)).toBeGreaterThan(guideWordCount({ ...g, answer: undefined }));
  });

  test("the page shows the leading question as an h2 above the intro and lists every question in its structured data", () => {
    const page = readFileSync("app/(marketing)/guides/[slug]/page.tsx", "utf8");
    expect(page).toContain("<h2>{g.answer.q}</h2>");
    expect(page.indexOf("<h2>{g.answer.q}</h2>")).toBeLessThan(page.indexOf("{g.intro.map("));
    expect(page).toContain("mainEntity: guideQuestions(g).map(");
  });

  test("multi-platform page: how to submit a video to multiple sites, with the X plan named", () => {
    const p = PRODUCT_PAGES.find((x) => x.slug === "multi-platform-publishing")!;
    expect(p.faq.find((f) => f.q === "How do I submit my video to multiple sites?")!.a).toContain("X needs a paid plan");
    expect(p.faq.length).toBe(5);
  });
});
