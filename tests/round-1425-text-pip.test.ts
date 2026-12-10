// R1425: Pip must not treat a text post as "a format" to push or to flag.
// Text posts exist on four platforms only, so advice built from every account must leave them out.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as A from "../lib/pip/analytics-core";

const day = 86_400_000;
const like = (over: Partial<A.PostLike>): A.PostLike => ({
  title: "t",
  platform: "x",
  publishedAt: Date.UTC(2026, 10, 2, 9),
  views: 100,
  likes: 5,
  comments: 1,
  shares: 0,
  saves: 0,
  captionLen: 80,
  hashtagCount: 1,
  duration: 30,
  format: "Short video (60s or less)",
  ...over,
});

describe("R1425 Pip and text posts", () => {
  test("formatOf names a text post with the shared label", () => {
    expect(A.formatOf(null, null, "text")).toBe(A.TEXT_FORMAT);
    expect(A.formatOf("video/mp4", 20, "video")).not.toBe(A.TEXT_FORMAT);
  });

  test("a text post is not flagged as 'a different format from usual'", () => {
    const peers = [0, 1, 2, 3].map((i) => like({ publishedAt: Date.UTC(2026, 10, 2 + i, 9) }));
    const text = like({ format: A.TEXT_FORMAT, duration: null, publishedAt: Date.UTC(2026, 10, 8, 9) });
    const got = A.explainPost(text, [...peers, text], "UTC");
    expect(got.peers).toBe(4);
    expect(got.factors.some((f) => f.label === "Format")).toBe(false);
  });

  test("a video among other kinds of video still gets the format line", () => {
    const peers = [0, 1, 2, 3].map((i) => like({ publishedAt: Date.UTC(2026, 10, 2 + i, 9) }));
    const long = like({ format: "Long video (over 3 min)", duration: 400, publishedAt: Date.UTC(2026, 10, 8, 9) });
    const got = A.explainPost(long, [...peers, long], "UTC");
    expect(got.factors.find((f) => f.label === "Format")?.note).toBe("a different format from usual");
  });

  test("the plan line leaves the text segment out, even when text is on top", () => {
    const stat = (i: number, format: string, views: number, platform = "x") =>
      ({ key: `k${i}`, postId: `p${i}`, platform, accountId: null, title: "t", url: null, publishedAt: Date.UTC(2026, 10, 1) + i * day, format, orientation: null, duration: null, captionLen: 10, hashtags: [], views, likes: 0, comments: 0, shares: 0, saves: 0, hasMetrics: true }) as unknown as A.StatPost;
    const posts = [
      ...[0, 1, 2].map((i) => stat(i, A.TEXT_FORMAT, 400)),
      ...[3, 4, 5].map((i) => stat(i, "Short video (60s or less)", 100)),
      ...[6, 7, 8].map((i) => stat(i, "Image", 90)),
    ];
    const all = A.segment(A.relative(posts), (p) => p.format).filter((x) => x.enough);
    // Without the filter the advice would read "Make more text".
    expect(all[0].label).toBe(A.TEXT_FORMAT);
    const kept = all.filter((x) => x.label !== A.TEXT_FORMAT);
    expect(kept.map((x) => x.label)).toEqual(["Short video (60s or less)", "Image"]);
    const src = readFileSync(join(import.meta.dir, "../lib/pip/tools-analytics.ts"), "utf8");
    expect(src).toContain("A.segment(rows, (p) => p.format).filter((x) => x.enough && x.label !== A.TEXT_FORMAT)");
    expect(src).not.toContain("A.segment(rows, (p) => p.format).filter((x) => x.enough);");
  });
});
