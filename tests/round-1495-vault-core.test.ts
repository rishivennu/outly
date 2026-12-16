/**
 * R1495 Content Vault, the rules with no database: what each platform's history maps to (never a guessed file, never
 * a cover offered as the original), the list query, destinations named one platform at a time, the fit checks,
 * the switcher (All / one account / one platform / several, Select all, Clear), what the sync bar says, and the phone
 * layout (bottom sheet, two columns, 44px targets).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isPlatform, type Platform } from "../lib/domain";
import {
  DUPLICATE_TEXT,
  IMPORT_RULES,
  adaptCopy,
  compatibility,
  fromFacebookPost,
  fromInstagram,
  fromThreads,
  fromTikTok,
  fromYoutube,
  republishDestinations,
  importable,
  isoSeconds,
  parseItemKey,
  parseVaultQuery,
  republishFormat,
  safeMediaUrl,
  safePermalink,
  sortItems,
  sourcesFor,
  syncMessage,
  VAULT_MAX_PICK,
  type SyncView,
  type VaultItem,
} from "../lib/vault/core";
import {
  dayOf,
  isPicked,
  listParams,
  metricBits,
  pickCount,
  pickFromParam,
  pickLabel,
  pickParam,
  placeholderWord,
  platformState,
  skipWord,
  stateWord,
  syncLine,
  toggleAccount,
  togglePlatform,
  type PickAccount,
} from "../lib/vault/view";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");
const CDN = "https://scontent-sin6-1.cdninstagram.com/v/t51/abc.jpg?oe=6800AAAA";

describe("platform history mapping", () => {
  test("Instagram: a reel without media_url is 'unavailable' with a reason; its cover is shown, never offered as the file", () => {
    const reel = fromInstagram({ id: "17901", media_type: "VIDEO", caption: "Night market", thumbnail_url: CDN, permalink: "https://www.instagram.com/reel/abc/", timestamp: "2026-11-01T10:00:00+0000", like_count: 12, comments_count: 0 });
    expect(reel).toMatchObject({ platformPostId: "17901", mediaType: "video", availability: "unavailable", thumbUrl: CDN, permalink: "https://www.instagram.com/reel/abc/" });
    expect(reel.availabilityReason).toContain("licensed music");
    expect(reel.metrics).toEqual({ likes: 12, comments: 0 });
    const withFile = fromInstagram({ id: "17902", media_type: "VIDEO", media_url: "https://video.cdninstagram.com/o1/v/x.mp4", thumbnail_url: CDN });
    expect([withFile.availability, withFile.availabilityReason]).toEqual(["available", null]);
    // A video's media_url is the file, never its cover.
    expect(fromInstagram({ id: "1", media_type: "VIDEO", media_url: "https://video.cdninstagram.com/x.mp4" }).thumbUrl).toBeNull();
    expect(fromInstagram({ id: "2", media_type: "CAROUSEL_ALBUM", media_url: CDN }).mediaType).toBe("carousel");
  });

  test("links and files only from the platform's own hosts, https, no credentials", () => {
    expect(safeMediaUrl("https://evil.example.com/a.mp4")).toBeNull();
    expect(safeMediaUrl("http://scontent.cdninstagram.com/a.jpg")).toBeNull();
    expect(safeMediaUrl("https://user:pw@scontent.cdninstagram.com/a.jpg")).toBeNull();
    expect(safeMediaUrl("https://cdninstagram.com.evil.io/a.jpg")).toBeNull();
    expect(safeMediaUrl("https://i.ytimg.com/vi/x/hq.jpg")).not.toBeNull();
    expect(safePermalink("instagram", "https://www.facebook.com/x")).toBeNull();
    expect(safePermalink("instagram", "javascript:alert(1)")).toBeNull();
    expect(fromInstagram({ id: "3", permalink: "https://evil.example/p/3" }).permalink).toBeNull();
  });

  test("YouTube and TikTok never offer a file: their APIs don't hand one over, and the card says so", () => {
    const yt = fromYoutube({ id: "dQw4w9WgXcQ", snippet: { title: "Launch", description: "Words", thumbnails: { high: { url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" } } }, contentDetails: { duration: "PT1M5S" }, statistics: { viewCount: "1200" } });
    expect(yt).toMatchObject({ availability: "unavailable", availabilityReason: IMPORT_RULES.youtube.note, durationSec: 65, metrics: { views: 1200 } });
    const tt = fromTikTok({ id: "73", cover_image_url: "https://p16-sign.tiktokcdn.com/c.jpg", share_url: "https://www.tiktok.com/@a/video/73", create_time: 1_760_000_000, duration: 14 });
    expect(tt).toMatchObject({ availability: "unavailable", durationSec: 14 });
    expect(tt.publishedAt?.getTime()).toBe(1_760_000_000_000);
    expect(isoSeconds("P1DT2H3M4S")).toBe(93_784);
    expect(isoSeconds("nonsense")).toBeNull();
  });

  test("Threads: a repost of someone else is not imported; a text post is words only", () => {
    expect(fromThreads({ id: "9", media_type: "TEXT_POST", text: "hello" })).toMatchObject({ mediaType: "text", availability: "available" });
    expect(fromThreads({ id: "10", media_type: "IMAGE" })).toMatchObject({ availability: "unavailable" });
  });

  test("Facebook: a video post is keyed by its video id (so the Reel list and the feed are one row); a shared link is skipped", () => {
    const v = fromFacebookPost({ id: "page_post", message: "Reel", attachments: { data: [{ media_type: "video", target: { id: "vid123" } }] } });
    expect(v).toMatchObject({ platformPostId: "vid123", mediaType: "video", availability: "unknown" });
    expect(fromFacebookPost({ id: "p2", attachments: { data: [{ type: "share" }] } })).toBeNull();
    expect(fromFacebookPost({ id: "p3", message: "Just words" })).toMatchObject({ mediaType: "text" });
  });

  test("which platforms are imported: X (billed reads), LinkedIn, Bluesky and Telegram say why not", () => {
    expect((["instagram", "threads", "facebook", "youtube", "tiktok"] as Platform[]).every(importable)).toBe(true);
    for (const p of ["x", "linkedin", "bluesky", "telegram"] as Platform[]) {
      expect(importable(p)).toBe(false);
      expect(IMPORT_RULES[p].note.length).toBeGreaterThan(20);
    }
  });
});

describe("list query, keys and order", () => {
  test("a malformed link falls back to the defaults, never an error", () => {
    const q = parseVaultQuery(new URLSearchParams("filter=bogus&sort=up&platform=myspace&from=yesterday&offset=-4&accounts=a!,b"), isPlatform);
    expect(q).toMatchObject({ filter: "all", sort: "newest", platform: null, from: null, offset: 0, accounts: ["b"] });
    expect(parseVaultQuery(new URLSearchParams("accounts=a!,,%20"), isPlatform).accounts).toBeNull();
    const ok = parseVaultQuery(new URLSearchParams("filter=external&sort=performance&platform=instagram&from=2026-11-01&to=2026-11-30&accounts=abc,abc,def&q=  reel  "), isPlatform);
    expect(ok).toMatchObject({ filter: "external", sort: "performance", platform: "instagram", q: "reel", accounts: ["abc", "def"] });
    expect(ok.to!.toISOString()).toBe("2026-11-30T23:59:59.999Z");
    expect(dayOf(ok.to)).toBe("2026-11-30");
    const many = Array.from({ length: 80 }, (_, i) => `a${i}`).join(",");
    expect(parseVaultQuery(new URLSearchParams(`accounts=${many}`), isPlatform).accounts).toHaveLength(VAULT_MAX_PICK);
  });

  test("drafts and scheduled read only the tables that can hold them", () => {
    expect(sourcesFor("scheduled")).toEqual(["outlly"]);
    expect(sourcesFor("draft")).toEqual(["outlly", "upload"]);
    expect(sourcesFor("external")).toEqual(["external"]);
    expect(sourcesFor("video")).toEqual(["outlly", "external", "upload"]);
  });

  test("item keys: p_, x_, m_ only", () => {
    expect(parseItemKey("p_abc123")).toEqual({ kind: "p", id: "abc123" });
    expect(parseItemKey("x_abc")).toEqual({ kind: "x", id: "abc" });
    for (const bad of ["q_abc", "p_", "p_a/b", "p_../x", ""]) expect(parseItemKey(bad)).toBeNull();
  });

  test("performance puts posts with no numbers last, never as zero views", () => {
    const it = (key: string, views: number | null, date: string) => ({ key, views, likes: null, date }) as unknown as VaultItem;
    expect(sortItems([it("a", null, "2026-12-01"), it("b", 0, "2026-11-01"), it("c", 50, "2026-10-01")], "performance").map((i) => i.key)).toEqual(["c", "b", "a"]);
    expect(sortItems([it("a", null, "2026-12-01"), it("b", 0, "2026-11-01")], "oldest").map((i) => i.key)).toEqual(["b", "a"]);
  });
});

describe("republish rules", () => {
  test("the same video to two Instagram accounts and a Page: one draft, each platform named once with its accounts", () => {
    const g = republishDestinations([
      { id: "ig1", platform: "instagram" as Platform },
      { id: "ig2", platform: "instagram" as Platform },
      { id: "fb", platform: "facebook" as Platform },
      { id: "ig1", platform: "instagram" as Platform },
    ]);
    expect(g).toEqual([
      { platform: "instagram", accountIds: ["ig1", "ig2"] },
      { platform: "facebook", accountIds: ["fb"] },
    ]);
  });

  test("unsupported format: a words-only post can't go to Instagram, YouTube or TikTok; it can go to X", () => {
    const src = { mediaType: "text" as const, files: 0, caption: "Just words", title: null, durationSec: null, width: null, height: null };
    for (const p of ["instagram", "youtube", "tiktok"] as Platform[]) expect(compatibility(p, src).level).toBe("error");
    expect(compatibility("x", src).level).not.toBe("error");
    expect(republishFormat("text", 0)).toBe("text");
    expect(republishFormat("carousel", 1)).toBe("photo");
    expect(republishFormat("carousel", 3)).toBe("carousel");
  });

  test("a video whose length isn't known yet says it will be checked; YouTube gets a title from the first line", () => {
    const c = compatibility("instagram", { mediaType: "video", files: 1, caption: "Hi", title: null, durationSec: null, width: null, height: null });
    expect(c.checks.some((x) => x.text.includes("checked once the file is in Outlly"))).toBe(true);
    expect(adaptCopy("youtube", { caption: "First line\nmore", title: null })).toEqual({ title: "First line", caption: "", description: "First line\nmore" });
    expect(adaptCopy("instagram", { caption: " Words ", title: "T" })).toMatchObject({ caption: "Words" });
  });

  test("duplicate warnings are plain words (they never block on their own)", () => {
    expect(Object.keys(DUPLICATE_TEXT).sort()).toEqual(["already_live", "republished_before", "source_account"]);
    for (const t of Object.values(DUPLICATE_TEXT)) expect(t).toMatch(/\.$/);
  });
});

const acct = (id: string, platform: Platform, over: Partial<PickAccount> = {}): PickAccount => ({ id, platform, username: id, displayName: null, state: "connected", mock: false, importable: importable(platform), note: IMPORT_RULES[platform].note, sync: null, ...over });
const ACCTS = [acct("ig1", "instagram", { displayName: "Studio" }), acct("ig2", "instagram"), acct("yt", "youtube"), acct("li", "linkedin")];

describe("account switcher", () => {
  test("All accounts, one account, one platform, several with a count", () => {
    expect(pickLabel(null, ACCTS)).toBe("All accounts");
    expect(pickLabel([], ACCTS)).toBe("All accounts");
    expect(pickLabel(["ig1"], ACCTS)).toBe("Studio");
    expect(pickLabel(["ig1", "ig2"], ACCTS)).toBe("All Instagram");
    expect(pickLabel(["ig1", "yt"], ACCTS)).toBe("2 accounts");
    expect(pickCount(null, ACCTS)).toBe("4 of 4 selected");
    expect(pickCount(["yt"], ACCTS)).toBe("1 of 4 selected");
  });

  test("ticking and unticking; every box ticked is All again; a platform row toggles its accounts", () => {
    let p = toggleAccount(null, "yt", ACCTS);
    expect(p).toEqual(["ig1", "ig2", "li"]);
    expect(isPicked(p, "yt")).toBe(false);
    p = toggleAccount(p, "yt", ACCTS);
    expect(p).toBeNull();
    expect(togglePlatform(null, "instagram", ACCTS)).toEqual(["yt", "li"]);
    expect(togglePlatform(["yt"], "instagram", ACCTS)).toEqual(["ig1", "ig2", "yt"]);
    expect(platformState(["ig1"], "instagram", ACCTS)).toBe("some");
    expect(platformState(null, "instagram", ACCTS)).toBe("all");
    expect(platformState(["yt"], "instagram", ACCTS)).toBe("none");
    // Clear, then tick one: just that one.
    expect(toggleAccount([], "ig2", ACCTS)).toEqual(["ig2"]);
  });

  test("the pick travels in the address; unknown ids from a link are dropped", () => {
    expect(pickParam(null)).toBeNull();
    expect(pickParam([])).toBeNull();
    expect(pickParam(["ig1", "yt"])).toBe("ig1,yt");
    expect(pickFromParam(["nope", "yt"], ACCTS)).toEqual(["yt"]);
    expect(pickFromParam(["nope"], ACCTS)).toBeNull();
    expect(pickFromParam(["ig1", "ig2", "yt", "li"], ACCTS)).toBeNull();
    // Switching accounts keeps the search, filter and sort.
    const s = { filter: "video" as const, sort: "oldest" as const, q: "reel", platform: null, from: "", to: "" };
    expect(listParams(s, ["ig1"]).toString()).toBe("filter=video&sort=oldest&q=reel&accounts=ig1");
    expect(listParams(s, null).toString()).toBe("filter=video&sort=oldest&q=reel");
    expect(listParams({ ...s, filter: "all", sort: "newest", q: "" }, null, 36).toString()).toBe("offset=36");
  });

  test("account states are words: Reconnect, Disconnected, Removed, Practice", () => {
    expect([stateWord({ state: "connected", mock: false }), stateWord({ state: "needs_reconnect", mock: false }), stateWord({ state: "disconnected", mock: false }), stateWord({ state: "removed", mock: false }), stateWord({ state: "connected", mock: true })]).toEqual([null, "Reconnect", "Disconnected", "Removed", "Practice"]);
  });
});

describe("cards and the sync bar say only what is known", () => {
  test("numbers the platform didn't share are left out, not shown as 0", () => {
    expect(metricBits({ views: null, likes: null, comments: null }, String)).toEqual([]);
    expect(metricBits({ views: 0, likes: 1, comments: null }, String)).toEqual(["0 views", "1 like"]);
    expect(placeholderWord({ mediaType: "video", source: "external", thumb: null })).toBe("No cover shared");
    expect(placeholderWord({ mediaType: "text", source: "outlly", thumb: null })).toBe("Words only");
  });

  const sv = (over: Partial<SyncView>): SyncView => ({ id: "s", accountId: "ig1", status: "idle", phase: "backfill", imported: 0, pages: 0, total: null, lastError: null, message: null, cooldownUntil: null, lastSuccessAt: null, backfillDone: false, ...over });
  const time = (iso: string) => iso.slice(11, 16);

  test("each import state in plain words: running, expired token, rate limit, done, not importable", () => {
    expect(syncLine(acct("ig1", "instagram", { sync: sv({ status: "running", imported: 120, total: 300 }) }), time)).toBe("Importing: 120 posts so far of about 300...");
    expect(syncLine(acct("ig1", "instagram", { sync: sv({ status: "failed", lastError: "AUTH_EXPIRED", message: syncMessage("AUTH_EXPIRED", "instagram") }) }), time)).toContain("Reconnect the account");
    expect(syncLine(acct("ig1", "instagram", { sync: sv({ status: "cooldown", lastError: "RATE_LIMITED", message: syncMessage("RATE_LIMITED", "instagram") }) }), time)).toContain("slow down");
    expect(syncLine(acct("ig1", "instagram", { sync: sv({ status: "done", lastSuccessAt: "2026-12-16T09:30:00.000Z" }) }), time)).toBe("Up to date. Last synced 09:30.");
    expect(syncLine(acct("li", "linkedin"), time)).toBe(IMPORT_RULES.linkedin.note);
    expect(syncLine(acct("ig2", "instagram", { state: "needs_reconnect" }), time)).toContain("Reconnect @ig2");
    expect(skipWord("COOLDOWN", acct("ig1", "instagram"), "2026-12-16T10:05:00.000Z", time)).toContain("after 10:05");
    expect(syncMessage("STALLED", "instagram")).toContain("picks up where it stopped");
    expect(syncMessage(null, "instagram")).toBeNull();
  });
});

describe("phone layout", () => {
  const sw = read("components/content/vault/AccountSwitcher.tsx");
  const main = read("components/content/vault/ContentVault.tsx");
  const det = read("components/content/vault/VaultDetail.tsx");
  const sheet = read("components/shared/Sheet.tsx");

  test("the switcher is a panel from 1024px and a bottom sheet below it, with a Done button", () => {
    expect(sw).toContain('SWITCHER_WIDE = "(min-width: 1024px)"');
    expect(sw).toContain('window.matchMedia(SWITCHER_WIDE).matches ? "panel" : "sheet"');
    expect(sw).toMatch(/<Sheet open=\{open === "sheet"\}/);
    expect(sw).toContain(">\n            Done\n");
    // The shared Sheet is pinned to the bottom on phones.
    expect(sheet).toContain("inset-x-0 bottom-0 rounded-t-[32px]");
    expect(sw).toContain("Select all");
    expect(sw).toContain("Clear");
  });

  test("two columns on a phone; the detail opens as the same bottom sheet; touch targets are 44px", () => {
    expect(main).toContain("grid grid-cols-2 gap-3 sm:grid-cols-3");
    expect(det).toContain("<Sheet open={!!itemKey}");
    for (const src of [sw, main, det]) {
      const buttons = src.match(/<button[^>]*className=\{cn\("[^"]*"/g) ?? [];
      for (const b of buttons) expect(b).toMatch(/min-h-11|h-11/);
    }
    expect(sw).toMatch(/const only = cn\("min-h-11/);
    expect(sw).toMatch(/const row = cn\("flex min-h-11/);
  });

  test("the cover is a real picture or a placeholder that says why: no skeleton, no other post's picture", () => {
    const parts = read("components/content/vault/parts.tsx");
    expect(parts).not.toMatch(/className="[^"]*skeleton/);
    expect(parts).toContain("placeholderWord(item)");
    expect(parts).toContain("onError={() => setBroken(src)}");
  });
});
