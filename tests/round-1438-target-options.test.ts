/**
 * R1438: per-destination platform options (YouTube visibility, made for kids, tell subscribers; Threads topic and
 * link card). The pure module, the requests both publishers send (unchanged when nothing is stored), and the save,
 * PATCH, duplicate and launch paths against the throwaway database.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import * as realRegistry from "../lib/social/registry";
import type { AccountContext, MediaContext, PublishContext, RemoteState, SocialPublisher } from "../lib/social/types";
import type { Platform } from "../lib/domain";
import { cleanTopic, compactOptions, mergeOptions, optionLabels, optionProblems, readOptions, storeOptions, topicProblem, viewOptions } from "../lib/target-options";
import { targetDraftSchema } from "../lib/validation";
import { YouTubePublisher } from "../lib/social/youtube";
import { ThreadsPublisher } from "../lib/social/threads";
import { holdOf, launchGate, targetPayload } from "../components/create/publish";
import { formatGate, leaveSaveRequest, textDraftBody, textTargets } from "../components/create/format-gate";
import { targetErrorCopy } from "../components/shared/errorCopy";
import { humanError } from "../lib/domain";
import { TOPIC_REJECTED } from "../lib/target-options";
import { readFileSync } from "node:fs";
import { checksFor, type Draft } from "../lib/client/checks";
import { diffDrafts } from "../lib/client/draft-sync-core";

/* ---------------- the pure module ---------------- */

describe("options module", () => {
  test("defaults, and nothing stored for defaults", () => {
    expect(readOptions("youtube", null)).toEqual({ visibility: "public", madeForKids: false, notifySubscribers: true });
    expect(readOptions("threads", undefined)).toEqual({ topicTag: null, linkAttachment: null });
    expect(storeOptions("youtube", { visibility: "public", madeForKids: false, notifySubscribers: true })).toBeNull();
    expect(storeOptions("youtube", {})).toBeNull();
    expect(storeOptions("threads", { topicTag: null, linkAttachment: "" })).toBeNull();
  });
  test("stored JSON is compact, in a fixed order, with no defaults", () => {
    expect(storeOptions("youtube", { notifySubscribers: false, visibility: "unlisted", madeForKids: false })).toBe('{"visibility":"unlisted","notifySubscribers":false}');
    expect(storeOptions("threads", { topicTag: "#design" })).toBe('{"topicTag":"design"}');
  });
  test("unknown keys and unknown platforms are dropped", () => {
    expect(storeOptions("youtube", { visibility: "private", categoryId: "10", evil: 1 })).toBe('{"visibility":"private"}');
    expect(storeOptions("instagram", { visibility: "private" })).toBeNull();
    expect(viewOptions("instagram", '{"visibility":"private"}')).toBeNull();
    expect(viewOptions("youtube", null)).toEqual({});
  });
  test("bad or old JSON never throws and gives the defaults (key by key)", () => {
    for (const raw of ["{", "[]", "42", '"x"', "null", '{"visibility":"secret"}', '{"madeForKids":"yes"}'])
      expect(readOptions("youtube", raw)).toEqual({ visibility: "public", madeForKids: false, notifySubscribers: true });
    expect(readOptions("youtube", '{"visibility":"secret","madeForKids":true}')).toEqual({ visibility: "public", madeForKids: true, notifySubscribers: true });
    expect(readOptions("threads", '{"topicTag":"a.b","linkAttachment":"http://x.test"}')).toEqual({ topicTag: null, linkAttachment: null });
  });
  test("Threads topic rules from the docs: 1 to 50 characters, no period, no ampersand, a typed # is stripped", () => {
    expect(cleanTopic("  ##design ")).toBe("design");
    expect(topicProblem("design")).toBeNull();
    expect(topicProblem("")).toBeNull();
    expect(topicProblem("web.dev")).toBe("A topic can't have a period in it.");
    expect(topicProblem("R&D")).toBe("A topic can't have an & in it.");
    expect(topicProblem("a".repeat(50))).toBeNull();
    expect(topicProblem("a".repeat(51))).toBe("Keep the topic to 50 characters.");
    // Spaces are allowed for topic_tag (only in-text tags end at a space); emoji count as one character.
    expect(topicProblem("product design")).toBeNull();
    expect(topicProblem("🎨".repeat(50))).toBeNull();
    expect(() => storeOptions("threads", { topicTag: "a.b" })).toThrow();
    expect(storeOptions("threads", { topicTag: "#" })).toBeNull();
  });
  test("link card: https only", () => {
    expect(storeOptions("threads", { linkAttachment: "https://example.test/a" })).toBe('{"linkAttachment":"https://example.test/a"}');
    expect(() => storeOptions("threads", { linkAttachment: "http://example.test" })).toThrow();
    expect(() => storeOptions("threads", { linkAttachment: "javascript:alert(1)" })).toThrow();
  });
  test("merge: keys not sent stay as stored; a key sent at its default clears it", () => {
    const stored = '{"visibility":"unlisted","madeForKids":true}';
    expect(mergeOptions("youtube", stored, { notifySubscribers: false })).toBe('{"visibility":"unlisted","madeForKids":true,"notifySubscribers":false}');
    expect(mergeOptions("youtube", stored, { visibility: "public" })).toBe('{"madeForKids":true}');
    expect(mergeOptions("youtube", stored, {})).toBe(stored);
    expect(mergeOptions("youtube", "{broken", { madeForKids: true })).toBe('{"madeForKids":true}');
  });
  test("labels for the post sheet, only non-defaults", () => {
    expect(optionLabels("youtube", null)).toEqual([]);
    expect(optionLabels("youtube", '{"visibility":"unlisted","madeForKids":true,"notifySubscribers":false}')).toEqual(["Unlisted", "Made for kids", "Subscribers not told"]);
    expect(optionLabels("threads", '{"topicTag":"design","linkAttachment":"https://www.example.test/x"}', "text")).toEqual(["Topic: design", "Link card: example.test"]);
    expect(optionLabels("threads", '{"topicTag":"design","linkAttachment":"https://www.example.test/x"}', "video")).toEqual(["Topic: design"]);
    expect(optionLabels("x", '{"topicTag":"design"}')).toEqual([]);
  });
  test("no em or en dashes in anything the creator reads", async () => {
    for (const f of ["../lib/target-options.ts", "../components/create/TargetOptions.tsx"]) expect(await Bun.file(new URL(f, import.meta.url)).text()).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("validation and the composer payload", () => {
  test("targetDraftSchema checks options per platform; an old client sending none is fine", () => {
    expect(targetDraftSchema.safeParse({ platform: "youtube", caption: "x" }).success).toBe(true);
    expect(targetDraftSchema.parse({ platform: "youtube" }).options).toBeUndefined();
    expect(targetDraftSchema.safeParse({ platform: "youtube", options: { visibility: "unlisted" } }).success).toBe(true);
    const bad = targetDraftSchema.safeParse({ platform: "youtube", options: { visibility: "secret" } });
    expect(bad.success).toBe(false);
    expect(bad.error!.issues[0].path).toEqual(["options", "visibility"]);
    expect(targetDraftSchema.safeParse({ platform: "threads", options: { topicTag: "a&b" } }).success).toBe(false);
    // Unknown platform options are ignored, not refused (dropped when stored).
    expect(targetDraftSchema.safeParse({ platform: "instagram", options: { anything: 1 } }).success).toBe(true);
  });
  const draft = (over: Partial<Draft> = {}): Draft => ({ enabled: true, title: "T", caption: "c", description: "d", hashtags: "", firstComment: "", note: "", reviewed: false, ...over });
  const drafts = (over: Partial<Record<Platform, Partial<Draft>>>) => Object.fromEntries((["instagram", "youtube", "x", "tiktok", "threads", "facebook", "linkedin", "bluesky", "telegram"] as Platform[]).map((p) => [p, draft({ enabled: p in over, ...over[p] })])) as Record<Platform, Draft>;
  test("a place whose options were never loaded sends none; a loaded one sends the full set", () => {
    const out = targetPayload(drafts({ youtube: {}, threads: { options: { topicTag: "#design" } }, instagram: { options: { x: 1 } } }));
    expect("options" in out.find((t) => t.platform === "youtube")!).toBe(false);
    expect(out.find((t) => t.platform === "threads")!.options).toEqual({ topicTag: "design", linkAttachment: null });
    expect("options" in out.find((t) => t.platform === "instagram")!).toBe(false);
    for (const t of out) if (t.options) expect(targetDraftSchema.safeParse(t).success).toBe(true);
  });
  test("a topic that can't be used blocks the place with a plain reason", () => {
    expect(checksFor("threads", draft({ options: { topicTag: "web.dev" } }), null).filter((c) => c.level === "error").map((c) => c.text)).toContain("Threads topic: A topic can't have a period in it.");
    expect(optionProblems("threads", { linkAttachment: "ftp://x" })).toEqual(["Threads link card: use a full link that starts with https://"]);
    expect(optionProblems("youtube", { visibility: "private" })).toEqual([]);
  });
  test("text posts: Threads carries its options, others never do", () => {
    const t = textTargets({ caption: "hi", hashtags: "", threads: { topicTag: "design" } }, ["threads", "x"]);
    expect(t[0]).toMatchObject({ platform: "threads", options: { topicTag: "design", linkAttachment: null } });
    expect("options" in t[1]).toBe(false);
    expect("options" in textTargets({ caption: "hi", hashtags: "" }, ["threads"])[0]).toBe(false);
  });
  test("a conflict shows a settings difference in words", () => {
    const d = diffDrafts({ targets: { youtube: { options: { visibility: "unlisted" } } } }, { id: "p", updatedAt: "2026-12-09T00:00:00.000Z", targets: [{ platform: "youtube" }] }, () => "YouTube");
    expect(d).toEqual([{ key: "youtube.options", label: "YouTube settings", platform: "youtube", mine: "Unlisted", theirs: "Usual settings" }]);
    expect(diffDrafts({ targets: { youtube: { options: {} } } }, { id: "p", updatedAt: "x", targets: [{ platform: "youtube" }] })).toEqual([]);
  });

  /* Review fixes: a topic that can't go blocks the send, never the autosave. */
  const BAD = "Threads topic: A topic can't have a period in it.";
  test("text composer: the gate blocks a bad topic with the field's reason, only when Threads is ticked", () => {
    const on = (ps: Platform[]) => ps.map((platform) => ({ platform, connected: true }));
    const g = formatGate("text", [], { caption: "hello", hashtags: "", threads: { topicTag: "web.dev" } }, on(["threads", "x"]));
    expect(g.ready).toBe(false);
    expect(g.errors).toContain(BAD);
    expect(formatGate("text", [], { caption: "hello", hashtags: "", threads: { topicTag: "web.dev" } }, on(["x"])).ready).toBe(true);
    expect(formatGate("text", [], { caption: "hello", hashtags: "", threads: { topicTag: "webdev" } }, on(["threads"])).ready).toBe(true);
  });
  test("text composer: autosave and the leave save leave a bad topic out and keep the words; the fixed topic goes next", () => {
    const bad = textDraftBody(null, "k1", { caption: "my words", hashtags: "#a", threads: { topicTag: "web.dev", linkAttachment: "https://example.com" } }, ["threads", "x"]);
    const th = bad.targets.find((t) => t.platform === "threads")!;
    expect("options" in th).toBe(false);
    expect(th.caption).toBe("my words");
    expect(bad.targets.find((t) => t.platform === "x")!.caption).toBe("my words\n\n#a");
    for (const t of bad.targets) expect(targetDraftSchema.safeParse(t).success).toBe(true);
    const leave = leaveSaveRequest({ postId: "p1", clientKey: "k1", copy: { caption: "my words", hashtags: "", threads: { topicTag: "web.dev" } }, to: ["threads"], dirty: true })!;
    const body = JSON.parse(leave.init.body as string);
    expect("options" in body.targets[0]).toBe(false);
    expect(body.targets[0].caption).toBe("my words");
    const fixed = textDraftBody("p1", "k1", { caption: "my words", hashtags: "", threads: { topicTag: "webdev" } }, ["threads"]);
    expect(fixed.targets[0]).toMatchObject({ caption: "my words", options: { topicTag: "webdev", linkAttachment: null } });
  });
  test("deck: a bad topic holds Threads on Launch, its check sits on the options field, and the save leaves it out", () => {
    const d = drafts({ threads: { reviewed: true, options: { topicTag: "web.dev" } }, x: { reviewed: true } });
    const accounts = { threads: { status: "connected" }, x: { status: "connected" } };
    expect(launchGate(d, accounts, null).pending).toEqual(["threads"]);
    expect(holdOf("threads", d, accounts, null)).toEqual({ reason: BAD, fix: "check" });
    expect(checksFor("threads", d.threads, null).find((c) => c.text === BAD)!.field).toBe("options");
    const out = targetPayload(d);
    const th = out.find((t) => t.platform === "threads")!;
    expect("options" in th).toBe(false);
    expect(th.caption).toBe("c");
    const ok = targetPayload(drafts({ threads: { options: { topicTag: "webdev" } } }));
    expect(ok[0].options).toEqual({ topicTag: "webdev", linkAttachment: null });
    // An explicit reset still goes out as the full default set.
    expect(targetPayload(drafts({ threads: { options: null } }))[0].options).toEqual({ topicTag: null, linkAttachment: null });
  });
  test("a refused post is not called a video, and a refused Threads post with a topic says so on its card", () => {
    for (const p of ["threads", "instagram", "youtube"] as Platform[]) expect(humanError(p, "MEDIA_REJECTED").title).not.toContain("video");
    expect(humanError("threads", "MEDIA_REJECTED").title).toBe("Threads didn't take this post.");
    expect(targetErrorCopy("threads", "MEDIA_REJECTED", { topicTag: "design" }).title).toBe(TOPIC_REJECTED);
    expect(targetErrorCopy("threads", "MEDIA_REJECTED", JSON.stringify({ topicTag: "design" })).title).toBe(TOPIC_REJECTED);
    expect(targetErrorCopy("threads", "MEDIA_REJECTED", {}).title).toBe("Threads didn't take this post.");
    expect(targetErrorCopy("threads", "NETWORK", { topicTag: "design" }).title).not.toBe(TOPIC_REJECTED);
    expect(targetErrorCopy("threads", "MEDIA_REJECTED", { topicTag: "design" }).kind).toBe("retry");
    expect(TOPIC_REJECTED).not.toMatch(/[\u2013\u2014]/);
  });
  test("the YouTube switches are the app's shared switch", () => {
    const src = readFileSync("components/create/TargetOptions.tsx", "utf8");
    expect(src).toContain('from "@/components/settings/notifications/parts"');
    expect(src).not.toContain("@radix-ui/react-switch");
    expect(src).not.toContain("before:-inset-2");
  });
});

/* ---------------- publishers, with a scripted fetch ---------------- */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
type Call = { url: string; method: string; body: unknown; raw: unknown };
function mockFetch(handler: (c: Call) => Response) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const url = String(input);
    const raw = init.body;
    const body = raw instanceof URLSearchParams ? Object.fromEntries(raw) : typeof raw === "string" ? JSON.parse(raw) : raw ? "<bytes>" : null;
    const c = { url, method: (init.method ?? "GET").toUpperCase(), body, raw };
    calls.push(c);
    return handler(c);
  }) as typeof fetch;
  return calls;
}
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });
const acct = { id: "acc1", platformUserId: "me1", username: "@me", accessToken: "tok" } as AccountContext;
const media = (mimeType = "video/mp4"): MediaContext => ({ id: "m1", mimeType, size: 3, duration: 10, width: 1080, height: 1920, altText: null, publicUrl: async () => "https://cdn.example.test/m1", open: async () => { throw new Error("n/a"); }, readAll: async () => Buffer.from("abc") }) as MediaContext;
const ytCtx = (options?: string | null): PublishContext => ({ account: acct, media: media(), format: "video", items: [media()], content: { title: "Launch", description: "About it", hashtags: "#Shorts" }, attempt: 0, ...(options !== undefined ? { options } : {}) });

describe("YouTube publisher", () => {
  const upload = async (ctx: PublishContext) => {
    const calls = mockFetch((c) => (c.method === "POST" ? new Response("", { status: 200, headers: { location: "https://upload.example.test/s1" } }) : json({ id: "v1" })));
    expect(await new YouTubePublisher().upload(ctx)).toBe("v1");
    return calls[0];
  };
  test("nothing stored: the very same request as before R1438 (URL and body bytes)", async () => {
    const before = JSON.stringify({ snippet: { title: "Launch", description: "About it\n\n#Shorts", categoryId: "22" }, status: { privacyStatus: "public", selfDeclaredMadeForKids: false } });
    for (const o of [undefined, null, "{bad json", "{}"]) {
      const init = await upload(ytCtx(o));
      expect(init.url).toBe("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status");
      expect(init.raw).toBe(before);
    }
  });
  test("each option reaches the request", async () => {
    let init = await upload(ytCtx('{"visibility":"unlisted"}'));
    expect((init.body as { status: unknown }).status).toEqual({ privacyStatus: "unlisted", selfDeclaredMadeForKids: false });
    init = await upload(ytCtx('{"madeForKids":true}'));
    expect((init.body as { status: unknown }).status).toEqual({ privacyStatus: "public", selfDeclaredMadeForKids: true });
    init = await upload(ytCtx('{"notifySubscribers":false}'));
    expect(init.url).toBe("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status&notifySubscribers=false");
    expect((init.body as { snippet: { categoryId: string } }).snippet.categoryId).toBe("22");
  });
  const status = (ctx: PublishContext, privacyStatus: string) => {
    mockFetch(() => json({ items: [{ status: { uploadStatus: "processed", privacyStatus } }] }));
    return new YouTubePublisher().getStatus(ctx, "v1");
  };
  test("private or unlisted, when asked for, is published, not a failure", async () => {
    expect(await status(ytCtx('{"visibility":"private"}'), "private")).toEqual({ state: "published", platformPostId: "v1", url: "https://youtube.com/shorts/v1" });
    expect(await status(ytCtx('{"visibility":"unlisted"}'), "unlisted")).toEqual({ state: "published", platformPostId: "v1", url: "https://youtube.com/shorts/v1" });
  });
  test("private when public or unlisted was asked: still the unaudited-project failure", async () => {
    for (const o of [null, '{"visibility":"unlisted"}']) expect((await status(ytCtx(o), "private")) as RemoteState).toMatchObject({ state: "failed", code: "FORBIDDEN" });
  });
  test("showing a hidden video again puts back what was chosen", async () => {
    const calls = mockFetch((c) => (c.method === "GET" ? json({ items: [{ status: { privacyStatus: "private", embeddable: true } }] }) : json({})));
    await new YouTubePublisher().setVisibility(acct, "v1", true, "unlisted");
    expect(calls[1].body).toEqual({ id: "v1", status: { embeddable: true, privacyStatus: "unlisted" } });
    await new YouTubePublisher().setVisibility(acct, "v1", true);
    expect(calls[3].body).toEqual({ id: "v1", status: { embeddable: true, privacyStatus: "public" } });
  });
});

describe("Threads publisher", () => {
  const thCtx = (format: PublishContext["format"], options?: string | null, items?: MediaContext[]): PublishContext => ({
    account: acct,
    media: format === "text" ? null : (items ?? [media()])[0],
    format,
    items: format === "text" ? [] : items ?? [media()],
    content: { caption: "Shipping day", hashtags: "#build" },
    attempt: 0,
    checkpoint: async () => {},
    ...(options !== undefined ? { options } : {}),
  });
  const T = "https://graph.threads.net/v1.0/me1/threads";
  test("nothing stored: the same container bodies as before, for every post type", async () => {
    let calls = mockFetch(() => json({ id: "c1" }));
    await new ThreadsPublisher().upload(thCtx("text"));
    expect(calls[0].body).toEqual({ media_type: "TEXT", text: "Shipping day\n\n#build", access_token: "tok" });
    expect(String(calls[0].raw)).toBe("media_type=TEXT&text=Shipping+day%0A%0A%23build&access_token=tok");
    calls = mockFetch(() => json({ id: "c1" }));
    await new ThreadsPublisher().upload(thCtx("video", null));
    expect(calls[0].body).toEqual({ media_type: "VIDEO", video_url: "https://cdn.example.test/m1", text: "Shipping day\n\n#build", access_token: "tok" });
    calls = mockFetch(() => json({ id: "c1" }));
    await new ThreadsPublisher().upload(thCtx("photo", "{}", [media("image/jpeg")]));
    expect(calls[0].body).toEqual({ media_type: "IMAGE", image_url: "https://cdn.example.test/m1", text: "Shipping day\n\n#build", access_token: "tok" });
  });
  test("the topic goes on text, photo and video containers; the link card only on text", async () => {
    const o = '{"topicTag":"design","linkAttachment":"https://example.test/a"}';
    let calls = mockFetch(() => json({ id: "c1" }));
    await new ThreadsPublisher().upload(thCtx("text", o));
    expect(calls[0].body).toEqual({ media_type: "TEXT", text: "Shipping day\n\n#build", topic_tag: "design", link_attachment: "https://example.test/a", access_token: "tok" });
    for (const [f, m] of [["video", "video/mp4"], ["photo", "image/jpeg"]] as const) {
      calls = mockFetch(() => json({ id: "c1" }));
      await new ThreadsPublisher().upload(thCtx(f, o, [media(m)]));
      expect(calls[0].body).toMatchObject({ topic_tag: "design" });
      expect(calls[0].body).not.toHaveProperty("link_attachment");
    }
  });
  test("carousel: the topic is on the parent only, never on a slide", async () => {
    const o = '{"topicTag":"design"}';
    const ctx = thCtx("carousel", o, [media("image/jpeg"), media("image/jpeg")]);
    let n = 0;
    let calls = mockFetch(() => json({ id: `k${++n}` }));
    const ref = await new ThreadsPublisher().upload(ctx);
    expect(calls.map((c) => c.body)).toEqual([0, 1].map(() => ({ media_type: "IMAGE", image_url: "https://cdn.example.test/m1", is_carousel_item: "true", access_token: "tok" })));
    calls = mockFetch((c) => (c.method === "GET" ? json({ status: "FINISHED" }) : json({ id: "parent" })));
    expect(await new ThreadsPublisher().getStatus(ctx, ref)).toEqual({ state: "processing", ref: "parent" });
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ media_type: "CAROUSEL", children: "k1,k2", text: "Shipping day\n\n#build", topic_tag: "design", access_token: "tok" });
  });
  test("a reply never carries the topic", async () => {
    const calls = mockFetch((c) => (c.url.includes("fields=status") ? json({ status: "FINISHED" }) : json({ id: "r1" })));
    await new ThreadsPublisher().replyToComment(acct, "c9", "thanks");
    for (const c of calls.filter((x) => x.method === "POST")) expect(c.body).not.toHaveProperty("topic_tag");
  });
  test("a refused container with a topic fails in plain words naming the topic, and is not resent without it", async () => {
    const calls = mockFetch(() => json({ error: { message: "Invalid parameter", type: "OAuthException", code: 100, fbtrace_id: "x" } }, 400));
    const e = await new ThreadsPublisher().upload(thCtx("text", '{"topicTag":"design"}')).catch((x) => x);
    expect(e.code).toBe("MEDIA_REJECTED");
    expect(e.technical).toStartWith('Threads didn\'t take this post with the topic "design". Try another topic, or none.');
    expect(calls.length).toBe(1);
  });
  test("a refusal without a topic is unchanged", async () => {
    mockFetch(() => json({ error: { message: "Invalid parameter", type: "OAuthException", code: 100, fbtrace_id: "x" } }, 400));
    const e = await new ThreadsPublisher().upload(thCtx("text")).catch((x) => x);
    expect(e.technical).toStartWith("threads create text container: HTTP 400");
  });
});

/* ---------------- save, PATCH, duplicate, launch: the test database ---------------- */

const jar = new Map<string, string>();
mock.module("next/headers", () => ({ cookies: () => ({ get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k) } : undefined), getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
const g = globalThis as unknown as { __r1438User?: unknown; __r1438Fake?: boolean; __queueBackend?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__r1438User !== undefined ? g.__r1438User : realGetCurrentUser()) }));
const contexts: PublishContext[] = [];
const fake = (platform: Platform) =>
  ({
    platform,
    connect: async () => ({ url: "", state: "" }),
    completeConnect: async () => { throw new Error("n/a"); },
    refreshToken: async () => ({ accessToken: "fresh", expiresAt: new Date(Date.now() + 3600_000) }),
    validateMedia: () => [],
    upload: async (ctx: PublishContext) => (contexts.push(ctx), `ref-${ctx.targetId}`),
    publish: async (ctx: PublishContext): Promise<RemoteState> => ({ state: "published", platformPostId: `live-${ctx.targetId}` }),
    getStatus: async (): Promise<RemoteState> => ({ state: "published", platformPostId: "live" }),
    delete: async () => {},
  }) as unknown as SocialPublisher;
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({ ...realRegistry, publisherForAccount: (p: Platform, a: { platformUserId: string }) => (g.__r1438Fake ? fake(p) : realFor(p, a)) }));

let jobs: { name: string; data: unknown }[] = [];
let previousBackend: unknown;
let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let services: typeof import("../lib/services");
let compose: typeof import("../lib/posts/compose");
let handlers: typeof import("../lib/queue/handlers");
let dup: typeof import("../lib/posts/duplicate");
let idRoute: typeof import("../app/api/posts/[id]/route");

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: unknown) => void jobs.push({ name, data }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  services = await import("../lib/services");
  compose = await import("../lib/posts/compose");
  handlers = await import("../lib/queue/handlers");
  dup = await import("../lib/posts/duplicate");
  idRoute = await import("../app/api/posts/[id]/route");
  g.__r1438Fake = true;
}, 60_000);
afterAll(() => {
  delete g.__r1438User;
  g.__r1438Fake = false;
  g.__queueBackend = previousBackend;
});

let n = 0;
async function creator() {
  const t = `${Date.now()}-${++n}`;
  const user = await db.user.create({ data: { name: `O${t}`, email: `r1438-${t}@example.test`, passwordHash: "x" } });
  const session = { ...user, role: "owner", joinedAt: user.createdAt, actor: null, scope: null };
  g.__r1438User = session;
  const m = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `k/${t}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  for (const platform of ["youtube", "threads"] as const)
    await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `real-${platform}-${t}`, username: "u", accessToken: encrypt("tok"), status: "connected" } });
  return { user, session, media: m };
}
const body = (mediaId: string, targets: object[], postId?: string) => ({ ...(postId ? { postId } : {}), mediaId, title: "Launch", targets });
const rowOf = (postId: string, platform: string) => db.postTarget.findFirstOrThrow({ where: { postId, platform } });
const patch = (id: string, b: unknown) =>
  idRoute.PATCH(new NextRequest(`http://localhost/api/posts/${id}`, { method: "PATCH", body: JSON.stringify(b), headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" } }), { params: { id } } as never);

describe("save, PATCH, duplicate and launch", () => {
  test("the composer's save stores compact options; the view shows them", async () => {
    const c = await creator();
    const r = await compose.savePost(c.session as never, body(c.media.id, [
      { platform: "youtube", title: "Launch", description: "d", options: { visibility: "unlisted", madeForKids: false, notifySubscribers: true } },
      { platform: "threads", caption: "hi", options: { topicTag: "#design", linkAttachment: null } },
    ]));
    expect((await rowOf(r.post.id, "youtube")).options).toBe('{"visibility":"unlisted"}');
    expect((await rowOf(r.post.id, "threads")).options).toBe('{"topicTag":"design"}');
    expect(r.post.targets.find((t) => t.platform === "youtube")!.options).toEqual({ visibility: "unlisted" });
  });
  test("an old client (the Android app) sending no options keeps the ones set on the web", async () => {
    const c = await creator();
    const r = await compose.savePost(c.session as never, body(c.media.id, [{ platform: "youtube", title: "Launch", options: { madeForKids: true } }]));
    await compose.savePost(c.session as never, body(c.media.id, [{ platform: "youtube", title: "New title" }], r.post.id), { native: { version: "3.16.2" } });
    const row = await rowOf(r.post.id, "youtube");
    expect(row.title).toBe("New title");
    expect(row.options).toBe('{"madeForKids":true}');
    // A new post from an old client has none.
    const fresh = await compose.savePost(c.session as never, body(c.media.id, [{ platform: "youtube", title: "Fresh" }]));
    expect((await rowOf(fresh.post.id, "youtube")).options).toBeNull();
  });
  test("a bad option is refused with a 400-style error, nothing written", async () => {
    const c = await creator();
    await expect(compose.savePost(c.session as never, body(c.media.id, [{ platform: "threads", caption: "hi", options: { topicTag: "web.dev" } }]))).rejects.toThrow();
  });
  test("PATCH without options leaves them alone; PATCH with some merges; null resets", async () => {
    const c = await creator();
    const r = await compose.savePost(c.session as never, body(c.media.id, [{ platform: "youtube", title: "Launch", options: { visibility: "private", madeForKids: true } }]));
    let res = await patch(r.post.id, { targets: [{ platform: "youtube", title: "Edited" }] });
    expect(res.status).toBe(200);
    expect(await rowOf(r.post.id, "youtube")).toMatchObject({ title: "Edited", options: '{"visibility":"private","madeForKids":true}' });
    res = await patch(r.post.id, { title: "Only the post title" });
    expect((await rowOf(r.post.id, "youtube")).options).toBe('{"visibility":"private","madeForKids":true}');
    res = await patch(r.post.id, { targets: [{ platform: "youtube", options: { notifySubscribers: false } }] });
    expect((await rowOf(r.post.id, "youtube")).options).toBe('{"visibility":"private","madeForKids":true,"notifySubscribers":false}');
    // The composer sends the full set, so undoing a choice clears it.
    res = await patch(r.post.id, { targets: [{ platform: "youtube", options: { visibility: "public", madeForKids: true, notifySubscribers: true } }] });
    expect((await rowOf(r.post.id, "youtube")).options).toBe('{"madeForKids":true}');
    res = await patch(r.post.id, { targets: [{ platform: "youtube", options: null }] });
    expect((await rowOf(r.post.id, "youtube")).options).toBeNull();
    res = await patch(r.post.id, { targets: [{ platform: "youtube", options: { visibility: "secret" } }] });
    expect(res.status).toBe(400);
  });
  test("an options change alone counts as an edit", async () => {
    const c = await creator();
    const r = await compose.savePost(c.session as never, body(c.media.id, [{ platform: "youtube", title: "Launch" }]));
    await db.post.update({ where: { id: r.post.id }, data: { editedAt: null } });
    await patch(r.post.id, { targets: [{ platform: "youtube", options: { visibility: "public" } }] });
    expect((await db.post.findUniqueOrThrow({ where: { id: r.post.id } })).editedAt).toBeNull();
    await patch(r.post.id, { targets: [{ platform: "youtube", options: { visibility: "unlisted" } }] });
    expect((await db.post.findUniqueOrThrow({ where: { id: r.post.id } })).editedAt).not.toBeNull();
  });
  test("duplicate copies the options", async () => {
    const c = await creator();
    const r = await compose.savePost(c.session as never, body(c.media.id, [{ platform: "threads", caption: "hi", options: { topicTag: "design" } }]));
    const copy = await dup.duplicatePost(c.user.id, r.post.id);
    expect((await rowOf(copy.id, "threads")).options).toBe('{"topicTag":"design"}');
  });
  test("launch hands the stored options to the publisher", async () => {
    const c = await creator();
    const r = await compose.savePost(c.session as never, body(c.media.id, [{ platform: "youtube", title: "Launch", options: { visibility: "unlisted" } }, { platform: "threads", caption: "hi" }]));
    jobs = [];
    contexts.length = 0;
    await services.launchPost(c.user.id, r.post.id, "now", null, "smooth");
    for (let i = 0; i < 200 && jobs.length; i++) {
      const j = jobs.shift()!;
      await handlers.runJob(j.name as never, j.data as never);
    }
    const yt = await rowOf(r.post.id, "youtube");
    expect(contexts.find((x) => x.targetId === yt.id)?.options).toBe('{"visibility":"unlisted"}');
    expect(contexts.find((x) => x.targetId !== yt.id)?.options).toBeNull();
  });
});
