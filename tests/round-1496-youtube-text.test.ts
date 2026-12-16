/**
 * R1496: YouTube refuses "<" and ">" in a title or description (400 invalidDescription / invalidTitle), so a quote
 * mark pasted from Markdown stopped a Short. The publisher now sends them as ‹ ›, the title is never blank or cut
 * through an emoji, and the composer says what will change without blocking.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { hasAngleBrackets, YT_TITLE_MAX, youtubeDescription, youtubeSafe, youtubeTitle } from "../lib/social/youtube-text";
import { YouTubePublisher } from "../lib/social/youtube";
import type { AccountContext, MediaContext, PublishContext } from "../lib/social/types";
import { blocking, checksFor, type Draft } from "../lib/client/checks";

const QUOTED = "> Disclaimer: based on public interviews, for learning only.\n#startup #casestudy";

describe("youtube-text", () => {
  test("< and > become the lookalike angle quotes; nothing else changes", () => {
    expect(youtubeSafe("a < b > c <<>>")).toBe("a \u2039 b \u203A c \u2039\u2039\u203A\u203A");
    const other = "Just \u20B913,000 \u0C24\u0C46\u0C32\u0C41\u0C17\u0C41 \u{1F680}\nline two & \"quotes\" \u00AB\u00BB";
    expect(youtubeSafe(other)).toBe(other);
    expect(hasAngleBrackets(youtubeSafe(QUOTED))).toBe(false);
    expect(hasAngleBrackets(null)).toBe(false);
    expect(hasAngleBrackets("1 > 0")).toBe(true);
  });
  test("description: description then hashtags, swapped, same length", () => {
    expect(youtubeDescription(QUOTED, "#Shorts")).toBe(youtubeSafe(QUOTED) + "\n\n#Shorts");
    expect(youtubeDescription(null, "#Shorts")).toBe("#Shorts");
    expect(youtubeDescription("About it", "")).toBe("About it");
    expect(youtubeDescription(undefined, null)).toBe("");
    expect(youtubeDescription(QUOTED, null).length).toBe(QUOTED.length);
  });
  test("title: never blank, trimmed, swapped, at most 100", () => {
    for (const t of [null, undefined, "", "   \n "]) expect(youtubeTitle(t)).toBe("Untitled");
    expect(youtubeTitle("  Launch  ")).toBe("Launch");
    expect(youtubeTitle("A <B> test")).toBe("A \u2039B\u203A test");
    expect(youtubeTitle("x".repeat(140))).toBe("x".repeat(YT_TITLE_MAX));
  });
  test("title: a cut at 100 never splits an emoji in half", () => {
    const t = youtubeTitle("x".repeat(99) + "\u{1F680}tail");
    expect(t).toBe("x".repeat(99));
    expect(t).not.toMatch(/[\uD800-\uDFFF]/);
    const whole = youtubeTitle("x".repeat(98) + "\u{1F680}tail");
    expect(whole).toBe("x".repeat(98) + "\u{1F680}");
  });
});

/* ---------------- the publisher, with a scripted fetch ---------------- */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
function upload(content: PublishContext["content"]) {
  const calls: { url: string; raw: unknown }[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    calls.push({ url: String(input), raw: init.body });
    return (init.method ?? "GET").toUpperCase() === "POST"
      ? new Response("", { status: 200, headers: { location: "https://upload.example.test/s1" } })
      : new Response(JSON.stringify({ id: "v1" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const media = { id: "m1", mimeType: "video/mp4", size: 3, duration: 10, width: 1080, height: 1920, altText: null, publicUrl: async () => "https://cdn.example.test/m1", open: async () => { throw new Error("n/a"); }, readAll: async () => Buffer.from("abc") } as MediaContext;
  const ctx = { account: { id: "acc1", platformUserId: "me1", username: "@me", accessToken: "tok" } as AccountContext, media, format: "video", items: [media], content, attempt: 0 } as PublishContext;
  return new YouTubePublisher().upload(ctx).then((id) => ({ id, init: calls[0] }));
}

describe("YouTube publisher", () => {
  test("a description that starts with a > quote goes out with no < or >", async () => {
    const { id, init } = await upload({ title: "Just \u20B913,000 and a <small> room", description: QUOTED, hashtags: "" });
    expect(id).toBe("v1");
    expect(init.url).toStartWith("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable");
    const raw = String(init.raw);
    expect(raw).not.toMatch(/[<>]/);
    const body = JSON.parse(raw) as { snippet: { title: string; description: string } };
    expect(body.snippet.description.startsWith("\u203A Disclaimer:")).toBe(true);
    expect(body.snippet.description).toContain("#startup #casestudy");
    expect(body.snippet.title).toBe("Just \u20B913,000 and a \u2039small\u203A room");
  });
  test("a blank title is sent as Untitled, not refused", async () => {
    const { init } = await upload({ title: "  ", description: "About it", hashtags: "#Shorts" });
    expect((JSON.parse(String(init.raw)) as { snippet: { title: string; description: string } }).snippet).toMatchObject({ title: "Untitled", description: "About it\n\n#Shorts" });
  });
  test("clean text is sent exactly as before", async () => {
    const { init } = await upload({ title: "Launch", description: "About it", hashtags: "#Shorts" });
    expect(String(init.raw)).toBe(JSON.stringify({ snippet: { title: "Launch", description: "About it\n\n#Shorts", categoryId: "22" }, status: { privacyStatus: "public", selfDeclaredMadeForKids: false } }));
  });
});

/* ---------------- the composer says what will change, and never blocks for it ---------------- */

const draft = (over: Partial<Draft> = {}): Draft => ({ enabled: true, title: "Launch", caption: "", description: "About it", hashtags: "#Shorts", firstComment: "", note: "", reviewed: true, ...over });
const vertical = { duration: 30, width: 1080, height: 1920 };

describe("composer checks", () => {
  test("a > in the description is a warning on the body, not an error", () => {
    const c = checksFor("youtube", draft({ description: QUOTED }), vertical);
    expect(c).toContainEqual({ level: "warning", text: "YouTube doesn't take < or > in a description, so Outlly sends them as \u2039 \u203A.", field: "body" });
    expect(blocking(c)).toBe(false);
  });
  test("one in the hashtags field counts too, since it goes into the description", () => {
    const c = checksFor("youtube", draft({ hashtags: "#a > #b" }), vertical);
    expect(c.some((x) => x.level === "warning" && x.field === "body" && x.text.includes("description"))).toBe(true);
  });
  test("a < in the title is a warning on the title", () => {
    const c = checksFor("youtube", draft({ title: "Top 5 <2026>" }), vertical);
    expect(c).toContainEqual({ level: "warning", text: "YouTube doesn't take < or > in a title, so Outlly sends them as \u2039 \u203A.", field: "title" });
    expect(blocking(c)).toBe(false);
  });
  test("other platforms take them, so no warning there; clean YouTube text still looks good", () => {
    for (const p of ["instagram", "x", "threads", "facebook", "linkedin"] as const) {
      expect(checksFor(p, draft({ caption: QUOTED, description: QUOTED, title: "A <b>" }), vertical).some((x) => x.text.includes("< or >"))).toBe(false);
    }
    expect(checksFor("youtube", draft(), vertical)).toEqual([{ level: "ok", text: "Short looks good" }]);
  });
});
