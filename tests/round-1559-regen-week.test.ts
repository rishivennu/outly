/**
 * R1559 (live check on 12-21): Quick Edit's Regenerate on a video with no words wrote another post's caption (it sent
 * the file-name title, and the writer filled the gap from the creator's other posts); the Week view on a narrow
 * screen made every post a full-width picture a screen tall.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { regenSource, type QuickRow } from "../lib/posts/quick-edit";

const row = (platform: QuickRow["platform"], body = ""): QuickRow => ({ platform, title: "", body, hashtags: "" });
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("R1559 regenSource: what Regenerate writes from", () => {
  const video = { title: "Clip 17 day 17", story: null, hook: null, video: true };
  test("this place's own words come first", () => {
    expect(regenSource([row("instagram", "My words"), row("youtube", "Longer words over here")], "instagram", video)).toEqual({ from: "words", text: "My words" });
  });
  test("an empty place borrows the longest words another place has", () => {
    expect(regenSource([row("instagram"), row("youtube", "short"), row("facebook", "the longest one")], "instagram", video)).toEqual({ from: "words", text: "the longest one" });
  });
  test("then the story saved on the post, then its hook", () => {
    expect(regenSource([row("instagram"), row("youtube")], "instagram", { ...video, story: " A story " })).toEqual({ from: "words", text: "A story" });
    expect(regenSource([row("instagram")], "instagram", { ...video, hook: "A hook" })).toEqual({ from: "words", text: "A hook" });
  });
  test("a video with no words at all is watched, never written from its title", () => {
    expect(regenSource([row("instagram", "  "), row("youtube")], "youtube", video)).toEqual({ from: "video" });
  });
  test("a photo or text post with only a title still uses the title; nothing at all asks for words", () => {
    expect(regenSource([row("instagram")], "instagram", { ...video, video: false })).toEqual({ from: "words", text: "Clip 17 day 17" });
    expect(regenSource([row("instagram")], "instagram", { title: " ", video: false })).toBeNull();
  });
  test("the source is capped at 4000 characters", () => {
    const r = regenSource([row("instagram", "x".repeat(5000))], "instagram", video);
    expect(r && r.from === "words" ? r.text.length : 0).toBe(4000);
  });
});

describe("R1559 Quick Edit wiring", () => {
  const src = read("components/posts/QuickEdit.tsx");
  test("Regenerate picks its source with regenSource and watches a wordless video like a batch does", () => {
    expect(src).toContain("regenSource(rows, p, { title, story: post.story, hook: post.hook, video:");
    expect(src).toContain("writeVideoCopy(");
    expect(src).toContain("readFrames(`/api/media/${media.id}/preview`, 4, signal)");
    expect(src).not.toContain("title.trim() || post.hook");
  });
  test("a newer Regenerate or closing the panel stops the one in flight", () => {
    expect(src).toContain("useEffect(() => () => regenAbort.current?.abort(), []);");
    expect(src).toContain("if (ctrl.signal.aborted) return;");
  });
  test("an unreadable video asks for words instead of a raw error", () => {
    expect(src).toContain("e instanceof NoFramesError");
  });
});

describe("R1559 Week view on narrow screens", () => {
  const src = read("components/calendar/CalendarView.tsx").replace(/\r\n/g, "\n");
  test("under md each post is a compact row (with Reschedule); from md up the picture tile", () => {
    // R1603: the week grid is the Calendar layout's week.
    const at = src.indexOf('{lay.layout === "calendar" && view === "week" && (');
    expect(at).toBeGreaterThan(-1);
    const week = src.slice(at, src.indexOf('{lay.layout === "calendar" && view === "day" &&', at));
    expect(week).toContain('<div className="md:hidden">');
    expect(week).toContain('variant="row" onOpen={openPost} onMove={movePost}');
    expect(week).toContain('<div className="hidden md:block">');
    expect(week).toContain('variant="tile"');
  });
});
