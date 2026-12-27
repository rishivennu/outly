/**
 * R1595 lane B: what counts as a real caption, per destination (lib/agent/captions/caption-state-core.ts), and the
 * empty reasons + preview sentence (lib/agent/outcome/empty-core.ts). Pure: no database.
 */
import { describe, expect, test } from "bun:test";
import { captionField, captionOk, captionState, editedHere, editedKey, keepSeriesTag, looksLikeFilename, seriesTagOf } from "../lib/agent/captions/caption-state-core";
import { analyticsAskOf } from "../lib/agent/services/analytics-core";
import { withSeriesTag } from "../lib/clipper/modes-core";
import { EMPTY_TEXT, emptyOf, missingCount, previewSummaryText } from "../lib/agent/outcome/empty-core";
import type { CaptionInput, Platform } from "../lib/agent/contract";

const t = (platform: Platform, caption: string | null, o: Partial<CaptionInput> = {}): CaptionInput => ({ platform, caption, description: null, title: null, ...o });
const st = (x: CaptionInput, ctx = {}) => captionState(x, ctx).state;

describe("R1595 caption state", () => {
  test("the field the publisher sends: YouTube reads description, the others caption", () => {
    expect(captionField("youtube")).toBe("description");
    for (const p of ["instagram", "threads", "tiktok", "x", "facebook", "linkedin", "bluesky", "telegram"] as Platform[]) expect(captionField(p), p).toBe("caption");
    expect(st(t("youtube", "A real caption here", { description: null }))).toBe("destination_missing");
    expect(st(t("youtube", null, { description: "Watch how we built the studio" }))).toBe("ok");
    expect(st(t("youtube", null, { title: "Studio tour" }))).toBe("missing_null");
    // Facebook publishes the description when the caption is empty.
    expect(st(t("facebook", "", { description: "Our new studio is open" }))).toBe("ok");
    expect(st(t("instagram", "", { description: "Only in description" }))).toBe("destination_missing");
  });

  test("missing: null, empty, whitespace", () => {
    expect(st(t("instagram", null))).toBe("missing_null");
    expect(st(t("instagram", ""))).toBe("empty");
    expect(st(t("instagram", "  \n\t "))).toBe("whitespace");
    expect(captionOk(t("instagram", ""), { userEdited: true })).toBe(false);
  });

  test("placeholders: a bare series tag, a file name, the title", () => {
    expect(st(t("instagram", "Part 1 of 10"))).toBe("placeholder_series");
    expect(st(t("instagram", "  part 3 OF 12 "))).toBe("placeholder_series");
    for (const f of ["IMG_2041.mp4", "VID-20241227-WA0003", "PXL_20261221_101500123", "Screen Recording 2026-12-21 at 10.15.30", "3f2b8c1e-9d4a-4f6b-8e2a-1c3d5e7f9a0b", "20261227_101530", "1703671234567", "clip.mov"])
      expect(st(t("instagram", f)), f).toBe("placeholder_filename");
    expect(st(t("instagram", "spring sale teaser"), { filename: "spring-sale-teaser.mp4" })).toBe("placeholder_filename");
    expect(looksLikeFilename("Our spring sale starts Friday", "spring-sale-teaser.mp4")).toBe(false);
    expect(st(t("instagram", "Studio Tour", { title: "studio tour" }))).toBe("placeholder_title");
    expect(st(t("instagram", "Studio tour"), { postTitle: "Studio tour" })).toBe("placeholder_title");
    expect(st(t("instagram", "Wait for the end"), { hook: "Wait for the end" })).toBe("placeholder_title");
  });

  test("truncated stubs, unfinished generation, and what the creator wrote", () => {
    expect(st(t("instagram", "a"))).toBe("truncated");
    expect(st(t("instagram", "..."))).toBe("truncated");
    expect(st(t("instagram", " - "))).toBe("truncated");
    expect(st(t("instagram", "🔥🔥"))).toBe("ok");
    expect(st(t("instagram", "Big news, see you Friday"), { genStatus: "running" })).toBe("generation_incomplete");
    expect(st(t("instagram", "Big news, see you Friday"), { genStatus: "done" })).toBe("ok");
    // A short caption the creator typed, or one equal to the title, is theirs: never replaced.
    expect(st(t("instagram", "Yes"), { userEdited: true })).toBe("ok");
    // A hand edit never makes a bare series tag or a file name a caption.
    expect(st(t("instagram", "Part 1 of 10"), { userEdited: true })).toBe("placeholder_series");
    expect(st(t("instagram", "IMG_2041.mp4"), { userEdited: true })).toBe("placeholder_filename");
    expect(st(t("instagram", ""), { userEdited: true })).toBe("empty");
    expect(st(t("instagram", "Part 1 of 10\n\nThe first lesson: light from the side."))).toBe("ok");
  });

  test("real short captions are captions, in any script (REVIEW2 S6)", () => {
    for (const c of ["Re", "ok.", "GM", "Yes!", "హాయ్", "నమస్తే", "你好", "好", "안녕", "ありがとう", "Привет", "مرحبا", "नमस्ते"]) expect(st(t("instagram", c)), c).toBe("ok");
  });

  test("a hand edit counts only on the destination that still holds those words (REVIEW2 S5)", () => {
    const texts = [editedKey("My own  words\nfor Instagram")];
    expect(editedHere(texts, { caption: "My own words for Instagram", description: null })).toBe(true);
    expect(editedHere(texts, { caption: null, description: "IMG_2041.mp4" })).toBe(false);
    expect(editedHere(undefined, { caption: "My own words for Instagram", description: null })).toBe(false);
    const long = "w".repeat(1990);
    expect(editedHere([long], { caption: `${long} and the rest past the clip`, description: null })).toBe(true);
  });

  test("info carries the field, length and series tag", () => {
    const i = captionState(t("youtube", null, { description: "Part 2 of 5\nHow we wired the lights" }));
    expect(i).toEqual({ state: "ok", field: "description", length: "Part 2 of 5\nHow we wired the lights".length, seriesTag: "Part 2 of 5" });
  });

  test("the series tag is kept on its own line, never twice", () => {
    expect(seriesTagOf("Part 3 of 10")).toBe("Part 3 of 10");
    expect(seriesTagOf("Nothing here")).toBeNull();
    // On top, where the clipper puts it, so the clipper's own "already tagged" check holds (REVIEW2 N3).
    expect(keepSeriesTag("Lights, camera, go", "Part 3 of 10")).toBe("Part 3 of 10\n\nLights, camera, go");
    expect(keepSeriesTag("Lights, camera, go\nPart 3 of 10", "Part 3 of 10")).toBe("Part 3 of 10\n\nLights, camera, go");
    expect(withSeriesTag(keepSeriesTag("Lights, camera, go", "Part 3 of 10"), 3, 10)).toBe("Part 3 of 10\n\nLights, camera, go");
    expect(keepSeriesTag("Lights, camera, go", null)).toBe("Lights, camera, go");
  });
});

describe("R1595 empty reasons and the preview sentence", () => {
  const ready = { status: "resolved", accounts: [{ state: "ready" }], restricted: [] } as never;
  const held = { status: "resolved", accounts: [{ state: "restricted" }], restricted: [{}] } as never;

  test("each empty reason", () => {
    expect(emptyOf({ inspected: 3, queryFailed: true })).toBe("query_failed");
    expect(emptyOf({ inspected: 0, resolution: { status: "unresolved", accounts: [], restricted: [] } as never })).toBe("account_unresolved");
    expect(emptyOf({ inspected: 0, resolution: ready })).toBe("no_posts");
    expect(emptyOf({ inspected: 0, resolution: held })).toBe("access_restricted");
    const g = "generate_missing_captions" as const;
    expect(emptyOf({ objective: g, inspected: 4, counts: {} })).toBe("all_captioned");
    expect(emptyOf({ objective: g, inspected: 4, counts: { empty: 2, blocked: 2 } })).toBe("access_restricted");
    expect(emptyOf({ objective: g, inspected: 4, counts: { empty: 2, cannot_analyze: 2 } })).toBe("cannot_analyze");
    expect(emptyOf({ objective: g, inspected: 4, counts: { empty: 2, failed: 2 } })).toBe("generation_failed");
    expect(emptyOf({ objective: g, inspected: 4, counts: { empty: 2, changed: 2 } })).toBeNull();
    expect(emptyOf({ objective: "generate_hashtags", inspected: 2, counts: { failed: 1 } })).toBe("generation_failed");
    expect(emptyOf({ objective: "generate_hashtags", inspected: 2, counts: { cannot_analyze: 2 } })).toBe("cannot_analyze");
    expect(emptyOf({ objective: "generate_hashtags", inspected: 2, counts: { blocked: 2 } })).toBe("access_restricted");
    expect(missingCount({ empty: 1, placeholder_series: 2, ok: 5 } as never)).toBe(3);
    for (const v of Object.values(EMPTY_TEXT)) expect(v.length).toBeGreaterThan(10);
  });

  test("a blocked post is shown with its action, never as 'none needs this change'", () => {
    const s = previewSummaryText("Write captions", "Scheduled posts", { posts: 3, toChange: 0, blocked: 3, restrictedNames: ["@maya"] });
    expect(s).not.toContain("none of them needs");
    expect(s).toContain("3 posts are blocked");
    expect(s).toContain("(@maya)");
    expect(s).toContain("Review permissions");
    expect(previewSummaryText("Write captions", "Scheduled posts", { posts: 3, toChange: 0 })).toBe("I found 3 posts (Scheduled posts), and none of them needs this change.");
    expect(previewSummaryText("Write captions", "Scheduled posts", { posts: 0, toChange: 0 })).toContain("found none");
    const mixed = previewSummaryText("Move", "Tomorrow", { posts: 4, toChange: 2, blocked: 1, cannotAnalyze: 1, moves: true });
    expect(mixed).toContain("Move on 2 of them? Nothing changes until you approve.");
    expect(mixed).toContain("1 post is blocked");
    expect(mixed).toContain("original time");
    expect(mixed).toContain("1 post has nothing I can read");
    expect(previewSummaryText("Add hashtags", "Drafts", { posts: 2, toChange: 2 })).toBe("I found 2 posts (Drafts). Add hashtags on all of them? Nothing changes until you approve.");
  });
});

describe("R1595 what a performance question asks (REVIEW2 S2)", () => {
  test("underperforming is a ranking of the weakest, never a list of every post", () => {
    expect(analyticsAskOf("Which of my posts are underperforming?")).toEqual({ focus: "worst", limit: null, platforms: null, format: null });
    expect(analyticsAskOf("Explain why my videos are underperforming")).toMatchObject({ focus: "why", format: "video" });
    expect(analyticsAskOf("show my 5 worst instagram reels")).toEqual({ focus: "worst", limit: 5, platforms: ["instagram"], format: "video" });
    expect(analyticsAskOf("which posts flopped", { platforms: ["youtube"] }).platforms).toEqual(["youtube"]);
    expect(analyticsAskOf("how can I get more views on youtube")).toMatchObject({ focus: "more", platforms: ["youtube"] });
  });
});
