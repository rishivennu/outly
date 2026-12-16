/** R1493: "Post to company page": what a creator pastes, the words LinkedIn gets, and the link that opens the Page composer. */
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PAGE_LINK_MAX, pageComposerUrl, pageRefProblem, pageShareText, pageTextOver, parsePageRef } from "../lib/social/linkedin-page";
import { parseUiPrefs, serializeUiPrefs } from "../lib/nav-config";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("R1493 the Page link a creator pastes", () => {
  test("the number, or any address from the Page's admin side, gives the number", () => {
    expect(parsePageRef("123456789")).toEqual({ ok: true, id: "123456789" });
    expect(parsePageRef("  https://www.linkedin.com/company/123456789/admin/dashboard/  ")).toEqual({ ok: true, id: "123456789" });
    expect(parsePageRef("linkedin.com/company/123456789")).toEqual({ ok: true, id: "123456789" });
    expect(parsePageRef("http://in.linkedin.com/company/123456789/?viewAsMember=true")).toEqual({ ok: true, id: "123456789" });
    expect(parsePageRef("https://www.linkedin.com/company/123456789/admin/page-posts/published/?share=true")).toEqual({ ok: true, id: "123456789" });
  });
  test("a vanity name is told apart, because the composer link needs the number", () => {
    expect(parsePageRef("https://www.linkedin.com/company/outlly/")).toEqual({ ok: false, reason: "name" });
    expect(pageRefProblem("name")).toContain("number");
  });
  test("anything else is refused, including look-alike hosts and scripts", () => {
    for (const bad of ["", "   ", "outlly", "12", "https://evil.com/company/123456789/", "https://evil.com/linkedin.com/company/123456789", "https://notlinkedin.com/company/123456789", "https://linkedin.com.evil.com/company/123456789", "javascript:alert(1)//linkedin.com/company/123456789", "https://www.linkedin.com/in/someone/", "9".repeat(21), `https://www.linkedin.com/company/123456789/${"a".repeat(400)}`]) {
      expect(parsePageRef(bad).ok).toBe(false);
    }
    expect(parsePageRef("").ok === false && (parsePageRef("") as { reason: string }).reason).toBe("empty");
  });
  test("every refusal has words a creator can act on", () => {
    for (const r of ["empty", "name", "other"] as const) expect(pageRefProblem(r).length).toBeGreaterThan(20);
  });
});

describe("R1493 the words LinkedIn gets", () => {
  test("caption then hashtags, a blank line between; the description when there is no caption", () => {
    expect(pageShareText({ caption: "  Hello world ", description: "d", hashtags: " #one #two " })).toBe("Hello world\n\n#one #two");
    expect(pageShareText({ caption: "", description: "From the description", hashtags: null })).toBe("From the description");
    expect(pageShareText({ caption: null, description: null, hashtags: "#only" })).toBe("#only");
    expect(pageShareText({ caption: "  ", description: null, hashtags: null })).toBe("");
    expect(pageShareText({ caption: "a\r\nb", hashtags: null })).toBe("a\nb");
  });
  test("it is the publisher's own composition, so the Page gets what the profile would have", () => {
    expect(read("lib/social/linkedin.ts")).toContain('const textOf = (ctx: PublishContext) => [ctx.content.caption || ctx.content.description, ctx.content.hashtags].filter(Boolean).join("\\n\\n");');
  });
  test("characters over LinkedIn's limit are counted by what a person sees", () => {
    expect(pageTextOver("a".repeat(3000))).toBe(0);
    expect(pageTextOver("a".repeat(3012))).toBe(12);
    expect(pageTextOver("😀".repeat(3000))).toBe(0);
  });
});

describe("R1493 the composer link", () => {
  const base = "https://www.linkedin.com/company/123456789/admin/page-posts/published/?share=true";
  test("short text rides in the link and reads back exactly (paragraphs, hashtags, accents, emoji, &)", () => {
    const text = "Line one\n\nLine two #ContentCreation café 🙂 & more\n\n#Tag2";
    const r = pageComposerUrl("123456789", text);
    expect(r.withText).toBe(true);
    expect(r.url.startsWith(`${base}&text=`)).toBe(true);
    expect(new URL(r.url).searchParams.get("text")).toBe(text);
    expect(new URL(r.url).searchParams.get("share")).toBe("true");
  });
  test("no text, too much text, or text that cannot be encoded opens the composer empty", () => {
    expect(pageComposerUrl("123456789", "")).toEqual({ url: base, withText: false });
    const long = pageComposerUrl("123456789", "😀".repeat(2000));
    expect(long).toEqual({ url: base, withText: false });
    expect(pageComposerUrl("123456789", "ok \uD83D broken")).toEqual({ url: base, withText: false });
  });
  test("a full-size post still fits: 3,000 characters of ordinary words ride in the link (checked: 4.3k arrives whole)", () => {
    const words = Array.from({ length: 1150 }, (_, i) => `w${i + 1}`).join(" ").slice(0, 3000);
    const r = pageComposerUrl("123456789", words);
    expect(r.withText).toBe(true);
    expect(r.url.length).toBeLessThanOrEqual(PAGE_LINK_MAX);
    expect(new URL(r.url).searchParams.get("text")).toBe(words);
    const heavy = pageComposerUrl("123456789", "word ".repeat(600));
    expect(heavy.withText).toBe(true);
  });
  test("the cap stays below what LinkedIn was seen to accept (13.5k)", () => {
    expect(PAGE_LINK_MAX).toBeLessThan(13500);
    expect(pageComposerUrl("123456789", "é ".repeat(1500)).withText).toBe(false);
  });
  test("the number is digits only, so nothing but a number reaches the path", () => {
    const r = parsePageRef("https://www.linkedin.com/company/123456789/");
    expect(r.ok && pageComposerUrl(r.id, "x").url.startsWith("https://www.linkedin.com/company/123456789/admin/")).toBe(true);
  });
});

describe("R1493 saved on the account", () => {
  test("liPage rides in uiPrefs, digits only, and survives the round trip", () => {
    expect(parseUiPrefs(serializeUiPrefs({ v: 1, liPage: "123456789" })).liPage).toBe("123456789");
    expect(parseUiPrefs(JSON.stringify({ v: 1, liPage: "12/../x" })).liPage).toBeUndefined();
    expect(parseUiPrefs(JSON.stringify({ v: 1, liPage: 123456789 })).liPage).toBeUndefined();
    expect(parseUiPrefs(JSON.stringify({ v: 1, nav: "dock", liPage: "123456789" }))).toEqual({ v: 1, nav: "dock", liPage: "123456789" });
  });
  test("the route saves and forgets the real person's Page, and only what parsePageRef accepts", () => {
    const r = read("app/api/me/linkedin-page/route.ts");
    expect(r).toContain("patchUiPrefs(realUserId(user), (p) => ({ ...p, liPage: ref.id }))");
    expect(r).toContain("patchUiPrefs(realUserId(user), ({ liPage: _l, ...rest }) => rest)");
    expect(r).toContain("if (!ref.ok) throw new HttpError(400, pageRefProblem(ref.reason)");
    expect(r).toContain("readUiPrefs(realUserId(user))");
  });
});

describe("R1493 against the database", () => {
  let db: typeof import("../lib/db").db;
  let prefs: typeof import("../lib/ui-prefs");
  beforeAll(async () => {
    db = (await import("../lib/db")).db;
    prefs = await import("../lib/ui-prefs");
  });
  test("saving the Page keeps the nav pick, forgetting it keeps the rest", async () => {
    const u = await db.user.create({ data: { name: "Page admin", email: `r1493p${Date.now().toString(36)}@test.dev`, passwordHash: "x" } });
    await prefs.patchUiPrefs(u.id, (p) => ({ ...p, nav: "dock", navTried: true }));
    const ref = parsePageRef("https://www.linkedin.com/company/987654321/admin/");
    if (!ref.ok) throw new Error("should parse");
    await prefs.patchUiPrefs(u.id, (p) => ({ ...p, liPage: ref.id }));
    expect(await prefs.readUiPrefs(u.id)).toEqual({ v: 1, nav: "dock", navTried: true, liPage: "987654321" });
    await prefs.patchUiPrefs(u.id, ({ liPage: _l, ...rest }) => rest);
    expect(await prefs.readUiPrefs(u.id)).toEqual({ v: 1, nav: "dock", navTried: true });
  });
});

describe("R1493 the screen", () => {
  test("Post Details offers the action for a post with LinkedIn words, and opens the panel as its own step", () => {
    const s = read("components/posts/PostSheet.tsx");
    expect(s).toContain('(t.platform === "linkedin" ? pageShareText(t) : "")');
    expect(s).toContain('key: "lipage", label: "Post to company page"');
    expect(s).toContain('{view === "lipage" && liText && (');
    expect(s).toContain("<LinkedInPagePanel text={liText}");
  });
  test("the button is a real link in a new tab (no popup blocker), copying the text as it opens", () => {
    const c = read("components/posts/LinkedInPagePanel.tsx");
    expect(c).toContain('target="_blank"');
    expect(c).toContain('rel="noopener noreferrer"');
    expect(c).toContain("void copyText(text)");
    expect(c).toContain("pageComposerUrl(pageId, text)");
    expect(c).toContain("Open the Page composer");
  });
  test("Accounts points to it while company-page posting is not switched on", () => {
    expect(read("components/settings/AccountsView.tsx")).toContain("choose Post to company page");
  });
});
