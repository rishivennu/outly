/** R1600: a file name is never a caption. A failed watch leaves the caption empty with "Caption needed", and publishing a file name is blocked. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { captionOrEmpty, looksLikeFilename } from "../lib/captions/multilingual-core";
import { clipPrefill } from "../lib/clipper/publish-core";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("R1600 looksLikeFilename", () => {
  test("camera names, names with an extension and joined edit names are file names", () => {
    for (const t of ["IMG_2031", "VID_20241228_101500", "reel final v2.mp4", "my_reel_final", "clip_03_edit", "PXL_20250101_123456789", "holiday.MOV"]) {
      expect(looksLikeFilename(t)).toBe(true);
    }
  });
  test("the upload's own name, with or without its extension or separators", () => {
    expect(looksLikeFilename("Sunday market", "sunday-market.mp4")).toBe(true);
    expect(looksLikeFilename("sunday_market.mp4", "sunday-market.mp4")).toBe(true);
  });
  test("real captions are not", () => {
    for (const t of ["Sunday at the village market, mangoes everywhere.", "పండుగ రోజు మా ఊరిలో", "Day 12: shipping the store", "Version 2 of my morning routine", "", "IMG_2031\nand then the real words"]) {
      expect(looksLikeFilename(t, "IMG_9999.mov")).toBe(false);
    }
  });
  test("captionOrEmpty keeps words and drops a file name", () => {
    expect(captionOrEmpty("IMG_2031.mov")).toBe("");
    expect(captionOrEmpty("A quiet morning", "x.mp4")).toBe("A quiet morning");
    expect(captionOrEmpty(null)).toBe("");
  });
});

describe("R1600 where a file name could slip in", () => {
  const clip = { id: "c1", hook: null, caption: null, hashtags: null };
  test("a clip with no caption and a file-name title opens with an empty caption", () => {
    expect(clipPrefill({ ...clip, title: "IMG_2031" }, ["tiktok"]).story).toBe("");
    expect(clipPrefill({ ...clip, title: "How we priced the store" }, ["tiktok"]).story).toBe("How we priced the store");
  });
  test("readiness blocks a caption, description or title that is only the file name", () => {
    const s = src("lib/posts/readiness-server.ts");
    expect(s).toContain('code: "caption_needed"');
    expect(s).toContain("looksLikeFilename(w, post.media?.originalFilename)");
  });
  test("the watch's answer goes through captionOrEmpty and a failed watch says Caption needed", () => {
    expect(src("components/create/CreateWorkspace.tsx")).toContain("captionOrEmpty(r.story");
    expect(src("components/create/StoryComposer.tsx")).toContain('data-testid="caption-needed"');
  });
});
