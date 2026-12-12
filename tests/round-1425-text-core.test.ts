/**
 * R1425 slice A: text posts (words only, no file) in the data model and every server rule, against the test database:
 * the format matrix, the save schema, X's weighted count, the text limits at booking and at Send now, the same-media
 * check skipped, attention, duplicate, library search, storage with no media, postView for the web and the app,
 * the public API, and the Post model's one change.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { formatIssues, formatsFor, platformsFor, supportsFormat, TEXT_PLATFORMS, isTextFormat, POST_FORMATS, SLIDE_FORMATS } from "../lib/formats";
import { savePostSchema } from "../lib/validation";
import { copyLimitIssues, textLimit, xWeightedLength } from "../lib/posts/limits";
import { scheduleConflicts, sameTextClashes } from "../lib/posts/conflicts";
import { attentionFor } from "../lib/posts/attention";
import { checksFor } from "../lib/client/checks";
import { PLATFORMS, type Platform } from "../lib/domain";

const jar = new Map<string, string>();
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string) => void jar.set(k, v ?? ""),
  delete: (k: string) => jar.delete(k),
};
// The request's headers, switched per test: the Outlly app sends x-outlly-client (lib/native-client.ts).
let reqHeaders = new Headers();
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => reqHeaders }));
const g = globalThis as unknown as { __queueBackend?: unknown };
mock.module("../lib/auth", () => ({
  ...realAuth,
  getCurrentUser: async () => {
    const { apiPrincipal } = await import("../lib/api-principal");
    return apiPrincipal() ?? null;
  },
}));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let compose: typeof import("../lib/posts/compose");
let guard: typeof import("../lib/posts/guard-server");
let services: typeof import("../lib/services");
let dup: typeof import("../lib/posts/duplicate");
let library: typeof import("../lib/posts/library");
let manager: typeof import("../lib/storage/manager");
let lifecycle: typeof import("../lib/storage/lifecycle");
let keys: typeof import("../lib/api-keys");
let v1Posts: typeof import("../app/api/v1/posts/route");
let jobs: { name: string; data: Record<string, unknown> }[] = [];
let previousBackend: unknown;

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: Record<string, unknown>) => void jobs.push({ name, data }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  compose = await import("../lib/posts/compose");
  guard = await import("../lib/posts/guard-server");
  services = await import("../lib/services");
  dup = await import("../lib/posts/duplicate");
  library = await import("../lib/posts/library");
  manager = await import("../lib/storage/manager");
  lifecycle = await import("../lib/storage/lifecycle");
  keys = await import("../lib/api-keys");
  v1Posts = await import("../app/api/v1/posts/route");
}, 60_000);
afterAll(() => {
  g.__queueBackend = previousBackend;
  reqHeaders = new Headers();
});

const DAY = 86_400_000;
const FOUR: Platform[] = ["x", "threads", "facebook", "linkedin"];
let n = 0;
const tag = () => `${Date.now()}-${++n}`;
const inHours = (h: number) => new Date(Date.now() + h * 3600_000);

async function person(opts: { paid?: boolean; xPostLimit?: number } = {}) {
  const t = tag();
  const user = await db.user.create({ data: { name: `T${t}`, email: `r1425-${t}@example.test`, passwordHash: "x" } });
  if (opts.paid !== false) {
    const p = await db.plan.create({ data: { slug: `r1425-${t}`, name: "Creator", priceMinor: 100, state: "hidden", xPostLimit: opts.xPostLimit ?? 0 } });
    await db.subscription.create({ data: { userId: user.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 60 * DAY) } });
  }
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1425/${t}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  const accounts: Record<string, { id: string }> = {};
  for (const platform of [...FOUR, "instagram"])
    accounts[platform] = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${t}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
  const session = { ...user, role: "owner", joinedAt: user.createdAt, actor: null, scope: null } as unknown as Parameters<typeof compose.savePost>[0];
  return { user, media, accounts, session };
}

const textBody = (targets: { platform: Platform; caption: string; hashtags?: string }[], extra: object = {}) => ({ format: "text", title: targets[0]?.caption.split("\n")[0].slice(0, 80), targets, ...extra });
const over = (k: number) => "a".repeat(k);

describe("formats", () => {
  test("text is a post format with its own places, not a slide format", () => {
    expect(POST_FORMATS).toContain("text");
    expect(SLIDE_FORMATS as readonly string[]).not.toContain("text");
    expect(TEXT_PLATFORMS).toEqual(["x", "threads", "facebook", "linkedin", "bluesky", "telegram"]);
    expect(isTextFormat("text")).toBe(true);
    expect(isTextFormat("video")).toBe(false);
    for (const p of PLATFORMS) expect(supportsFormat(p, "text")).toBe(TEXT_PLATFORMS.includes(p));
    expect(platformsFor("text", PLATFORMS)).toEqual(PLATFORMS.filter((p) => TEXT_PLATFORMS.includes(p)));
  });

  test("formatsFor: no files is a text post; files keep their formats", () => {
    expect(formatsFor([])).toEqual(["text"]);
    expect(formatsFor([{ mimeType: "video/mp4" }])).toEqual(["video", "story"]);
    expect(formatsFor([{ mimeType: "image/jpeg" }])).toEqual(["photo", "story"]);
  });

  test("formatIssues: none for the four, a clear no for the rest, and no files on a text post", () => {
    for (const p of FOUR) expect(formatIssues(p, "text", [])).toEqual([]);
    expect(formatIssues("instagram", "text", [])).toEqual([{ level: "error", message: "Instagram needs a photo or a video. Text posts go to X, Threads, Facebook and LinkedIn." }]);
    expect(formatIssues("youtube", "text", [])[0].message).toBe("YouTube needs a photo or a video. Text posts go to X, Threads, Facebook and LinkedIn.");
    expect(formatIssues("tiktok", "text", [])[0].message).toBe("TikTok needs a photo or a video. Text posts go to X, Threads, Facebook and LinkedIn.");
    expect(formatIssues("x", "text", [{ mimeType: "image/jpeg", size: 10 }])[0]).toMatchObject({ level: "error", message: "A text post has no files. Make it a photo or video post to add one." });
  });
});

describe("save schema", () => {
  const A = "ckxxxxxxxxxxxxxxxxxxxxxxa";
  const ok = (x: object) => savePostSchema.safeParse(x).success;
  test("text: words to at least one place, no file, no slides", () => {
    expect(ok(textBody([{ platform: "x", caption: "Doors open at nine." }]))).toBe(true);
    expect(ok({ ...textBody([{ platform: "x", caption: "Hi" }]), mediaId: null })).toBe(true);
    expect(ok({ ...textBody([{ platform: "x", caption: "Hi" }]), mediaId: A })).toBe(false);
    expect(ok({ ...textBody([{ platform: "x", caption: "Hi" }]), items: [{ mediaId: A }] })).toBe(false);
    expect(ok(textBody([{ platform: "x", caption: "   " }]))).toBe(false);
    expect(ok(textBody([{ platform: "x", caption: "Hi" }, { platform: "threads", caption: "" }]))).toBe(false);
    expect(ok({ format: "text", targets: [] })).toBe(false);
    const r = savePostSchema.safeParse(textBody([{ platform: "x", caption: " " }]));
    expect(r.success ? "" : r.error.issues[0].message).toBe("Write something for the post.");
  });
  test("every other format keeps needing its file", () => {
    expect(ok({ targets: [{ platform: "x", caption: "c" }] })).toBe(false);
    expect(ok({ format: "video", targets: [{ platform: "x", caption: "c" }] })).toBe(false);
    expect(ok({ mediaId: A, format: "video", targets: [{ platform: "x", caption: "c" }] })).toBe(true);
    expect(ok({ format: "photo", items: [{ mediaId: A }], targets: [] })).toBe(false);
  });
});

describe("X weighted count (docs.x.com/fundamentals/counting-characters)", () => {
  test("X's own examples", () => {
    expect(xWeightedLength("Hello, world! 👋")).toBe(16);
    for (const e of ["👾", "🙋🏽", "👨‍🎤", "👨‍👩‍👧‍👦"]) expect(xWeightedLength(e)).toBe(2);
    expect(xWeightedLength("https://example.com")).toBe(23);
    expect(xWeightedLength("https://example.com/very/long/path")).toBe(23);
    expect(xWeightedLength("caf\u00e9")).toBe(4);
    expect(xWeightedLength("cafe\u0301")).toBe(4);
    expect(xWeightedLength("日".repeat(140))).toBe(280);
    expect(xWeightedLength("#launch")).toBe(7);
  });
  test("a link is 23 however long; punctuation after it still counts; plain text is its length", () => {
    expect(xWeightedLength(`Read https://example.com/${"x".repeat(200)} now`)).toBe(4 + 1 + 23 + 4);
    expect(xWeightedLength("See https://example.com.")).toBe(4 + 23 + 1);
    expect(xWeightedLength("example.com")).toBe(23);
    expect(xWeightedLength("e.g. this")).toBe(9);
    expect(xWeightedLength(over(280))).toBe(280);
  });
});

describe("limits for text", () => {
  test("per place: X 280 weighted, Threads 500, LinkedIn 3000, Facebook 5000, with the exact message", () => {
    expect(FOUR.map(textLimit)).toEqual([280, 500, 5000, 3000]);
    expect(copyLimitIssues({ platform: "x", caption: over(280) }, "text")).toEqual([]);
    expect(copyLimitIssues({ platform: "x", caption: over(281) }, "text")[0].message).toBe("The X post is 1 character over its 280 character limit.");
    expect(copyLimitIssues({ platform: "x", caption: `${over(256)} https://example.com/a/long/path/that/is/not/counted` }, "text")).toEqual([]);
    expect(copyLimitIssues({ platform: "x", caption: "日".repeat(141) }, "text")[0].message).toBe("The X post is 2 characters over its 280 character limit. X counts some letters as two and every link as 23.");
    expect(copyLimitIssues({ platform: "threads", caption: over(499), hashtags: "#a" }, "text")[0].message).toBe("The Threads post is 3 characters over its 500 character limit.");
    expect(copyLimitIssues({ platform: "linkedin", caption: over(3001) }, "text")[0].message).toBe("The LinkedIn post is 1 character over its 3000 character limit.");
    expect(copyLimitIssues({ platform: "facebook", caption: over(5001) }, "text")[0].message).toBe("The Facebook post is 1 character over its 5000 character limit.");
    expect(copyLimitIssues({ platform: "x", caption: " " }, "text")[0].message).toBe("The X post has no words yet. Write something for it.");
  });
  test("the composer's X check counts the same way", () => {
    const d = { enabled: true, title: "", caption: `${over(250)} https://example.com/${"p".repeat(80)}`, description: "", hashtags: "", firstComment: "", note: "", reviewed: false };
    expect(checksFor("x", d, null).some((c) => c.level === "error")).toBe(false);
    expect(checksFor("x", { ...d, caption: over(281) }, null).find((c) => c.level === "error")?.text).toBe("1 character over X's limit.");
  });
});

describe("conflicts and attention", () => {
  test("no media: nothing to double-book", () => {
    const at = new Date();
    expect(scheduleConflicts({ postId: "p1", mediaId: null, at, want: [{ accountId: "a", platform: "x" }], booked: [{ postId: "p2", title: null, mediaId: null, accountId: "a", platform: "x", scheduledAt: at }] })).toEqual([]);
  });
  test("same words on the same account is flagged per place; other accounts and other words are not", () => {
    const want = [{ accountId: "a", platform: "x", text: "Hello  there" }, { accountId: "b", platform: "threads", text: "Hello there" }];
    expect(sameTextClashes("p1", want, [{ postId: "p2", accountId: "a", text: "Hello there " }])).toEqual(["x"]);
    expect(sameTextClashes("p1", want, [{ postId: "p1", accountId: "a", text: "Hello there" }, { postId: "p3", accountId: "a", text: "Other" }])).toEqual([]);
  });
  test("a text post never needs a file", () => {
    const base = { status: "scheduled", scheduledAt: null, requireApproval: false, approved: false, targets: [] };
    expect(attentionFor({ ...base, format: "text", media: null, slideCount: 0 }, null).map((r) => r.code)).toEqual(["no_destinations"]);
    expect(attentionFor({ ...base, format: "photo", media: null, slideCount: 0 }, null).map((r) => r.code)).toContain("media_missing");
    expect(attentionFor({ ...base, format: "video", media: { status: "failed" } }, null).map((r) => r.code)).toContain("media_failed");
  });
});

describe("save and schedule through the composer's own code", () => {
  for (const platform of FOUR) {
    test(`${platform}: a text draft saves with no media and books a time`, async () => {
      const { user, session } = await person({ xPostLimit: 5 });
      const { post } = await compose.savePost(session, textBody([{ platform, caption: `Doors open at nine on ${platform}.` }]));
      expect(post).toMatchObject({ format: "text", media: null, items: [], status: "draft" });
      const row = await db.post.findUniqueOrThrow({ where: { id: post.id }, include: { items: true } });
      expect(row.mediaId).toBeNull();
      expect(row.items).toEqual([]);
      jobs = [];
      const at = inHours(3);
      const done = await compose.schedulePost(session, post.id, { mode: "schedule", scheduledAt: at.toISOString(), confirmed: true }, "smooth");
      expect(done.post).toMatchObject({ status: "scheduled", format: "text", media: null });
      expect(jobs.some((j) => j.name === "SCHEDULED_POST" && j.data.postId === post.id)).toBe(true);
      if (platform === "x") expect(await db.featureUse.count({ where: { userId: user.id, feature: "x-post" } })).toBe(1);
    });
  }

  test("Send now of a text post queues the upload like any post", async () => {
    const { session } = await person();
    const { post } = await compose.savePost(session, textBody([{ platform: "threads", caption: "Now." }]));
    jobs = [];
    await compose.schedulePost(session, post.id, { mode: "now", confirmed: true }, "smooth");
    expect(jobs.filter((j) => j.name === "SOCIAL_UPLOAD")).toHaveLength(1);
  });

  test("refused: Instagram, a file on a text post, and a video without one", async () => {
    const { session, media } = await person();
    await expect(compose.savePost(session, textBody([{ platform: "instagram", caption: "Hi" }]))).rejects.toMatchObject({ status: 400, code: "FORMAT_UNSUPPORTED", message: "Instagram needs a photo or a video. Text posts go to X, Threads, Facebook and LinkedIn." });
    await expect(compose.savePost(session, { ...textBody([{ platform: "x", caption: "Hi" }]), mediaId: media.id })).rejects.toThrow();
    await expect(compose.savePost(session, { targets: [{ platform: "x", caption: "Hi" }] })).rejects.toThrow();
    const { post: video } = await compose.savePost(session, { mediaId: media.id, targets: [{ platform: "x", caption: "Hi" }] });
    expect(video).toMatchObject({ format: "video", media: { id: media.id } });
  });

  test("a saved text post keeps no file when saved again without a format, and refuses one added", async () => {
    const { session, media } = await person();
    const { post } = await compose.savePost(session, textBody([{ platform: "x", caption: "First" }]));
    await expect(compose.savePost(session, { postId: post.id, mediaId: media.id, targets: [{ platform: "x", caption: "Second" }] })).rejects.toMatchObject({ status: 400, message: "A text post has no files. Make it a photo or video post to add one." });
    const again = await compose.savePost(session, { ...textBody([{ platform: "x", caption: "Second" }]), postId: post.id });
    expect(again.post.targets[0].caption).toBe("Second");
  });

  test("a plan without X (Free's rule, xPostLimit -1): a text post to X is refused, to Threads it is a normal post", async () => {
    const { session } = await person({ xPostLimit: -1 });
    const { post: x } = await compose.savePost(session, textBody([{ platform: "x", caption: "Hi X" }]));
    await expect(compose.schedulePost(session, x.id, { mode: "schedule", scheduledAt: inHours(2).toISOString(), confirmed: true }, "smooth")).rejects.toMatchObject({ status: 402 });
    const { post: th } = await compose.savePost(session, textBody([{ platform: "threads", caption: "Hi Threads" }]));
    expect((await compose.schedulePost(session, th.id, { mode: "schedule", scheduledAt: inHours(2).toISOString(), confirmed: true }, "smooth")).post.status).toBe("scheduled");
  });
});

describe("booking and Send now hold text to each limit", () => {
  // Facebook's 5000 is also the save's own cap on a caption, so its hashtags take it over (they are part of the text).
  const cases: [Platform, string, string, string?][] = [
    ["x", over(281), "The X post is 1 character over its 280 character limit."],
    ["threads", over(501), "The Threads post is 1 character over its 500 character limit."],
    ["linkedin", over(3001), "The LinkedIn post is 1 character over its 3000 character limit."],
    ["facebook", over(4995), "The Facebook post is 2 characters over its 5000 character limit.", "#abcd"],
  ];
  for (const [platform, caption, message, hashtags] of cases) {
    test(`${platform}: checkPostSchedule and assertPostSendable`, async () => {
      const { user, session } = await person();
      // The save itself takes up to 5000 (an autosave never fails mid-typing); the limit bites at booking and sending.
      const { post } = await compose.savePost(session, textBody([{ platform, caption, hashtags }]));
      const r = await guard.checkPostSchedule(user.id, post.id, inHours(2));
      expect(r.issues).toContainEqual({ code: "platform_limit", message, platform });
      await expect(guard.assertPostSendable(user.id, post.id)).rejects.toMatchObject({ status: 422, code: "platform_limit", message });
      await expect(compose.schedulePost(session, post.id, { mode: "now", confirmed: true }, "smooth")).rejects.toMatchObject({ status: 422, message });
    });
  }

  test("two text posts at the same time: no double-booking, a same-words warning", async () => {
    const { user, session } = await person();
    const at = inHours(4);
    const a = await compose.savePost(session, textBody([{ platform: "threads", caption: "Same words" }]));
    await compose.schedulePost(session, a.post.id, { mode: "schedule", scheduledAt: at.toISOString(), confirmed: true }, "smooth");
    const b = await compose.savePost(session, textBody([{ platform: "threads", caption: "Same words" }]));
    const r = await guard.checkPostSchedule(user.id, b.post.id, at);
    expect(r.issues).toEqual([]);
    expect(r.conflicts).toEqual([]);
    expect(r.warnings).toEqual([{ code: "same_text", platform: "threads", message: "Another post with the same words goes to this account within 24 hours of that time." }]);
    await guard.assertPostSchedulable(user.id, b.post.id, at);
    const c = await compose.savePost(session, textBody([{ platform: "threads", caption: "Other words" }]));
    expect((await guard.checkPostSchedule(user.id, c.post.id, at)).warnings).toEqual([]);
  });
});

describe("duplicate, library, storage", () => {
  test("duplicate keeps the format and no media", async () => {
    const { user, session } = await person();
    const { post } = await compose.savePost(session, textBody([{ platform: "linkedin", caption: "Copy me" }]));
    const copy = await dup.duplicatePost(user.id, post.id);
    expect(copy).toMatchObject({ format: "text", media: null, targets: [{ platform: "linkedin", caption: "Copy me" }] });
    expect((await db.post.findUniqueOrThrow({ where: { id: copy.id } })).mediaId).toBeNull();
  });

  test("library search finds a text post by its words", async () => {
    const { user, session } = await person();
    const word = `zebra${tag().replace(/\D/g, "")}`;
    const { post } = await compose.savePost(session, { ...textBody([{ platform: "facebook", caption: `A note about ${word} crossings` }]), title: "Note" });
    const page = await library.libraryPage({ id: user.id, scope: null } as never, null, undefined, {}, null, word);
    expect(page.posts.map((p) => p.id)).toEqual([post.id]);
    expect(page.posts[0].media).toBeNull();
  });

  test("storage: a text draft holds no file and deletes cleanly", async () => {
    const { user, session } = await person();
    const { post } = await compose.savePost(session, textBody([{ platform: "x", caption: "Gone soon" }]));
    const files = await manager.storageFiles(user.id);
    expect(files.drafts.map((d) => d.id)).not.toContain(post.id);
    const out = await lifecycle.deleteDraftWithMedia(user, post.id);
    expect(out).toMatchObject({ freedBytes: 0, media: { deleted: 0, kept: 0 } });
    expect(await db.post.findUnique({ where: { id: post.id } })).toBeNull();
  });
});

describe("postView", () => {
  test("the web gets media null; the Outlly app gets a stand-in so released builds don't crash", async () => {
    const { user, session } = await person();
    const { post } = await compose.savePost(session, textBody([{ platform: "threads", caption: "Big news from the studio today, more soon" }]));
    const row = await services.ownedPost(user.id, post.id);
    reqHeaders = new Headers();
    expect((await services.postView(row)).media).toBeNull();
    reqHeaders = new Headers({ "x-outlly-client": "android/3.16.2+36" });
    try {
      expect((await services.postView(row)).media).toEqual({ id: "", filename: "Big news from the studio today,", mimeType: "", size: 0, duration: 0, width: null, height: null, status: "ready", createdAt: row.createdAt.toISOString(), url: "", thumbnailUrl: null, kind: "none", pages: null });
    } finally {
      reqHeaders = new Headers();
    }
    expect(services.appTextMedia({ title: null, createdAt: new Date(0), targets: [{ caption: "  " }] }).filename).toBe("Text post");
  });
});

describe("public API: POST /api/v1/posts", () => {
  const call = (key: string, body: unknown, headers: Record<string, string> = {}) =>
    new NextRequest("https://www.outlly.test/api/v1/posts", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...headers } });
  const ctx = { params: { id: "" } };
  const keyFor = async (userId: string) => {
    const k = keys.newKey();
    await db.apiKey.create({ data: { userId, ownerId: userId, name: "test", prefix: k.prefix, hash: k.hash } });
    return k.key;
  };

  test("creates a text post (mediaId null), replays an idempotent retry, refuses Instagram", async () => {
    const { user } = await person();
    const key = await keyFor(user.id);
    const body = { format: "text", targets: [{ platform: "threads", caption: "Doors open at nine." }, { platform: "linkedin", caption: "Doors open at nine." }], scheduledAt: inHours(6).toISOString() };
    const headers = { "idempotency-key": `r1425-${tag()}` };
    const r1 = await v1Posts.POST(call(key, body, headers), ctx);
    expect(r1.status).toBe(201);
    const d1 = (await r1.json()).data;
    expect(d1).toMatchObject({ format: "text", mediaId: null, items: [], status: "scheduled" });
    const r2 = await v1Posts.POST(call(key, body, headers), ctx);
    expect(r2.status).toBe(201);
    expect(r2.headers.get("Idempotent-Replayed")).toBe("true");
    expect((await r2.json()).data.id).toBe(d1.id);
    expect(await db.post.count({ where: { userId: user.id } })).toBe(1);
    const ig = await v1Posts.POST(call(key, { format: "text", targets: [{ platform: "instagram", caption: "Hi" }] }), ctx);
    expect(ig.status).toBe(400);
    expect((await ig.json()).error).toMatchObject({ code: "format_unsupported", message: "Instagram needs a photo or a video. Text posts go to X, Threads, Facebook and LinkedIn." });
    const noWords = await v1Posts.POST(call(key, { format: "text", targets: [{ platform: "x" }] }), ctx);
    expect(noWords.status).toBe(400);
    expect(await db.post.count({ where: { userId: user.id } })).toBe(1);
  });
});

describe("schema", () => {
  const post = (file: string) => {
    const s = readFileSync(join(import.meta.dir, "..", "prisma", file), "utf8").replace(/\r\n/g, "\n");
    const i = s.indexOf("model Post {");
    return s.slice(i, s.indexOf("\n}", i));
  };
  const fields = (block: string) =>
    block.split("\n").slice(1).map((l) => l.replace(/\/\/.*$/, "").trim()).filter((l) => l && !l.startsWith("@@") && !l.startsWith("///")).map((l) => l.split(/\s+/).slice(0, 2).join(" "));
  test("the only change R1425 makes to Post: mediaId and its relation may be null (both schema files)", () => {
    for (const f of ["schema.prisma", "schema.template.prisma"]) {
      const b = post(f);
      expect(fields(b)).toContain("mediaId String?");
      expect(fields(b)).toContain("media Media?");
      expect(b).toContain("media   Media?       @relation(fields: [mediaId], references: [id], onDelete: Cascade)");
      expect(fields(b).filter((x) => x.endsWith("?") && /^(userId|status|format|requireApproval|createdAt|updatedAt|id) /.test(x))).toEqual([]);
    }
    expect(fields(post("schema.prisma"))).toEqual(fields(post("schema.template.prisma")));
  });
});
