/**
 * R1434: Threads takes a first reply, like X. The limit (500) is the one switch every surface reads; the
 * publisher shares the reply steps with the inbox (TEXT container with reply_to_id, wait for FINISHED, publish);
 * a refusal reads as a plain reason and never touches the post itself.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as realRegistry from "../lib/social/registry";
import type { AccountContext, SocialPublisher } from "../lib/social/types";
import { ThreadsPublisher } from "../lib/social/threads";
import { FIRST_COMMENT_LIMIT, PLATFORMS, firstCommentLabel, supportsFirstComment } from "../lib/domain";
import { fieldsFor } from "../components/create/deck-logic";
import { checksFor, type Draft } from "../lib/client/checks";
import { copyLimitIssues } from "../lib/posts/limits";
import { firstCommentLine } from "../lib/client/first-comment";
import { diffDrafts } from "../lib/client/draft-sync-core";
import { platformCut, platformLength } from "../lib/domain";
import { bodyCount } from "../lib/client/checks";
import { bodyRoom, clipTo, propagateMain } from "../components/create/deck-logic";
import { fit } from "../lib/ai/adapt-core";
import { bulkTargets } from "../lib/posts/bulk";
import { formatGate } from "../components/create/format-gate";

const draft = (o: Partial<Draft> = {}): Draft => ({ enabled: true, title: "", caption: "hi", description: "", hashtags: "", firstComment: "", note: "", reviewed: false, ...o });
const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const acct = { platformUserId: "me1", accessToken: "tok", username: "@maker" } as AccountContext;

type Call = { path: string; body: string };
/** A scripted Threads: container c1 is IN_PROGRESS once, then FINISHED; publish answers reply id r1. */
function fakeThreads(over: Partial<Record<"container" | "status" | "publish", () => Response>> = {}) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input instanceof Request ? input.url : input));
    calls.push({ path: u.pathname, body: String(init?.body ?? "") });
    if (u.pathname === "/v1.0/me1/threads") return over.container?.() ?? json({ id: "c1" });
    if (u.pathname === "/v1.0/c1") return over.status?.() ?? json({ status: calls.filter((c) => c.path === "/v1.0/c1").length > 1 ? "FINISHED" : "IN_PROGRESS" });
    if (u.pathname === "/v1.0/me1/threads_publish") return over.publish?.() ?? json({ id: "r1" });
    return json({ error: "nope" }, 404);
  }) as typeof fetch;
  return calls;
}
const metaError = (code: number, status = 400) => () => json({ error: { message: `(#${code}) refused`, type: "OAuthException", code, fbtrace_id: "t" } }, status);

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("R1434 limit and words", () => {
  test("Threads joins the first comment platforms with 500", () => {
    expect(FIRST_COMMENT_LIMIT.threads).toBe(500);
    expect(supportsFirstComment("threads")).toBe(true);
    expect(PLATFORMS.filter((p) => supportsFirstComment(p)).sort()).toEqual(["instagram", "threads", "x", "youtube"]);
  });

  test("composer label and hint say First reply, as on X", () => {
    expect(fieldsFor("threads").firstComment).toEqual({ label: "First reply", limit: 500, hint: "Posted as a reply a few seconds after it goes live." });
    expect(fieldsFor("x").firstComment?.label).toBe("First reply");
    expect(fieldsFor("instagram").firstComment?.label).toBe("First comment");
    expect(firstCommentLabel("threads")).toBe("First reply");
  });

  test("editor check: 500 is fine, 501 is an error named First reply", () => {
    expect(checksFor("threads", draft({ firstComment: "a".repeat(500) }), null).some((c) => c.level === "error")).toBe(false);
    const over = checksFor("threads", draft({ firstComment: "a".repeat(501) }), null).find((c) => c.field === "firstComment");
    expect(over).toMatchObject({ level: "error", text: "First reply is 1 character over Threads's limit." });
  });

  test("server rule: over 500 is a limit issue, never cut", () => {
    expect(copyLimitIssues({ platform: "threads", caption: "hi", firstComment: "a".repeat(500) })).toEqual([]);
    const [issue] = copyLimitIssues({ platform: "threads", caption: "hi", firstComment: "a".repeat(512) });
    expect(issue).toEqual({ code: "platform_limit", platform: "threads", message: "The first reply on Threads is 12 characters over its 500 character limit." });
  });

  test("post sheet and publishing view line, and the draft conflict label", () => {
    expect(firstCommentLine({ platform: "threads", status: "published", firstCommentState: "posted" })?.text).toBe("First reply posted");
    expect(firstCommentLine({ platform: "threads", status: "queued", firstCommentState: "waiting" })?.text).toBe("First reply goes up right after it's live");
    expect(firstCommentLine({ platform: "threads", status: "published", firstCommentState: "failed", firstCommentError: "Comments are off." })?.text).toBe("First reply didn't go up: Comments are off.");
    const d = diffDrafts({ id: "d", updatedAt: 1, targets: { threads: { firstComment: "mine" }, instagram: { firstComment: "mine" } } } as never, { targets: [{ platform: "threads", firstComment: "theirs" }, { platform: "instagram", firstComment: "theirs" }] } as never);
    expect(d.map((x) => x.label).sort()).toEqual(["instagram first comment", "threads first reply"]);
  });

  test("docs/api.md and docs/mcp.md list Threads with its 500 limit and the emoji rule", () => {
    for (const f of ["../docs/api.md", "../docs/mcp.md"]) {
      const doc = readFileSync(new URL(f, import.meta.url), "utf8").replace(/\r\n/g, "\n");
      expect(doc).toMatch(/`firstComment` goes up[^]*Threads \(500, as a reply; an emoji counts as its UTF-8 bytes/);
    }
  });
});

describe("R1434 Threads publisher postComment", () => {
  test("a TEXT container replying to the post, waits for FINISHED, publishes, returns the reply id", async () => {
    const calls = fakeThreads();
    const r = await new ThreadsPublisher().postComment(acct, "post9", "Link in the reply");
    expect(r).toEqual({ id: "r1" });
    expect(calls.map((c) => c.path)).toEqual(["/v1.0/me1/threads", "/v1.0/c1", "/v1.0/c1", "/v1.0/me1/threads_publish"]);
    const body = new URLSearchParams(calls[0].body);
    expect(body.get("media_type")).toBe("TEXT");
    expect(body.get("reply_to_id")).toBe("post9");
    expect(body.get("text")).toBe("Link in the reply");
    expect(new URLSearchParams(calls[3].body).get("creation_id")).toBe("c1");
  });

  test("a first reply is never cut; the inbox reply still keeps its 500 cap", async () => {
    const long = "b".repeat(520);
    let calls = fakeThreads({ status: () => json({ status: "FINISHED" }) });
    await new ThreadsPublisher().postComment(acct, "post9", long);
    expect(new URLSearchParams(calls[0].body).get("text")).toBe(long);
    calls = fakeThreads({ status: () => json({ status: "FINISHED" }) });
    const reply = await new ThreadsPublisher().replyToComment(acct, "cm1", long);
    expect(new URLSearchParams(calls[0].body).get("text")).toHaveLength(500);
    expect(new URLSearchParams(calls[0].body).get("reply_to_id")).toBe("cm1");
    expect(reply).toMatchObject({ id: "r1", parentId: "cm1" });
  });

  test("an ERROR container is a rejection and nothing is published", async () => {
    const calls = fakeThreads({ status: () => json({ status: "ERROR", error_message: "Replies are limited" }) });
    await expect(new ThreadsPublisher().postComment(acct, "post9", "hi")).rejects.toMatchObject({ code: "MEDIA_REJECTED", technical: expect.stringContaining("threads first reply container ERROR: Replies are limited") });
    expect(calls.map((c) => c.path)).not.toContain("/v1.0/me1/threads_publish");
  });

  test("error statuses map to the shared codes (expired sign-in, permission missing, rate limit)", async () => {
    fakeThreads({ container: metaError(190) });
    await expect(new ThreadsPublisher().postComment(acct, "p", "hi")).rejects.toMatchObject({ code: "AUTH_EXPIRED", retryable: false });
    fakeThreads({ container: metaError(10) });
    await expect(new ThreadsPublisher().postComment(acct, "p", "hi")).rejects.toMatchObject({ code: "FORBIDDEN", retryable: false });
    fakeThreads({ status: () => json({ status: "FINISHED" }), publish: metaError(4) });
    await expect(new ThreadsPublisher().postComment(acct, "p", "hi")).rejects.toMatchObject({ code: "RATE_LIMITED", retryable: true, technical: expect.stringContaining("threads first reply publish") });
  });
});

/* ---------------- the job, against the test database ---------------- */

const g = globalThis as unknown as { __r1434?: SocialPublisher; __queueBackend?: unknown };
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({
  ...realRegistry,
  publisherForAccount: (p: Parameters<typeof realFor>[0], a: Parameters<typeof realFor>[1]) => g.__r1434 ?? realFor(p, a),
}));

type Job = { name: string; data: any; opts?: { delayMs?: number; jobId?: string } };
let jobs: Job[] = [];
let previousBackend: unknown;
let db: typeof import("../lib/db").db;
let handlers: typeof import("../lib/queue/handlers");
let encrypt: typeof import("../lib/crypto").encrypt;

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: unknown, opts?: Job["opts"]) => void jobs.push({ name, data, opts }) };
  ({ db } = await import("../lib/db"));
  handlers = await import("../lib/queue/handlers");
  ({ encrypt } = await import("../lib/crypto"));
}, 60_000);
afterAll(() => {
  g.__r1434 = undefined;
  g.__queueBackend = previousBackend;
});
beforeEach(() => {
  jobs = [];
  g.__r1434 = new ThreadsPublisher();
});

let n = 0;
async function fixture(opts: { practice?: boolean; live?: boolean } = {}) {
  n++;
  const user = await db.user.create({ data: { name: "TR", email: `r1434-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1434/${n}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: "published", publishedAt: new Date() } });
  const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "threads", platformUserId: opts.practice ? `mock-threads-${n}` : "me1", username: "@maker", accessToken: encrypt("tok"), status: "connected" } });
  const target = await db.postTarget.create({
    data: {
      postId: post.id, platform: "threads", socialAccountId: acct.id, caption: "hi", firstComment: "  Link in the reply  ",
      ...(opts.live === false ? {} : { platformStatus: "published", platformPostId: "th-1", publishedAt: new Date() }),
    },
  });
  return { user, post, target };
}
const target = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });

describe("R1434 first reply job", () => {
  test("going live queues the first reply for Threads, a few seconds later", async () => {
    const f = await fixture({ live: false });
    expect(await handlers.setTarget(f.target.id, f.post.id, "published", { platformPostId: "th-1", publishedAt: new Date() })).toBe(true);
    const fc = jobs.find((j) => j.name === "FIRST_COMMENT");
    expect(fc).toEqual({ name: "FIRST_COMMENT", data: { targetId: f.target.id, platform: "threads" }, opts: { delayMs: 5000, jobId: `fc-${f.target.id}` } });
  });

  test("posts once as a reply to the live post and keeps its id; a second run sends nothing", async () => {
    const f = await fixture();
    const calls = fakeThreads();
    await handlers.firstComment({ targetId: f.target.id, platform: "threads" });
    expect(new URLSearchParams(calls[0].body).get("reply_to_id")).toBe("th-1");
    expect(new URLSearchParams(calls[0].body).get("text")).toBe("Link in the reply");
    expect((await target(f.target.id)).firstCommentId).toBe("r1");
    const before = calls.length;
    await handlers.firstComment({ targetId: f.target.id, platform: "threads" });
    expect(calls).toHaveLength(before);
  });

  test("a refused reply is kept on the target in plain words; the post and its status are untouched, nothing re-sent", async () => {
    const f = await fixture();
    const calls = fakeThreads({ container: metaError(10) });
    await handlers.firstComment({ targetId: f.target.id, platform: "threads" });
    const t = await target(f.target.id);
    expect(t.firstCommentId).toBeNull();
    expect(t.firstCommentError).toBe("Threads didn't allow the reply. Reconnect Threads so Outlly can reply, or check who can reply to this post.");
    expect(t).toMatchObject({ platformStatus: "published", platformPostId: "th-1", errorCode: null });
    expect((await db.post.findUniqueOrThrow({ where: { id: f.post.id } })).status).toBe("published");
    expect(jobs).toEqual([]);
    expect(calls.map((c) => c.path)).toEqual(["/v1.0/me1/threads"]);
  });

  test("an expired sign-in reads as reconnect, not a retry", async () => {
    const f = await fixture();
    fakeThreads({ container: metaError(190) });
    await handlers.firstComment({ targetId: f.target.id, platform: "threads" });
    expect((await target(f.target.id)).firstCommentError).toBe("The account needs reconnecting, so the reply didn't go up.");
    expect(jobs).toEqual([]);
  });

  test("a rate limit retries the reply job only, then gives up in plain words with the post still live", async () => {
    const f = await fixture();
    fakeThreads({ container: metaError(4) });
    await handlers.firstComment({ targetId: f.target.id, platform: "threads" });
    expect(jobs.map((j) => [j.name, j.data.attempt])).toEqual([["FIRST_COMMENT", 1]]);
    await handlers.firstComment({ targetId: f.target.id, platform: "threads", attempt: 3 });
    const t = await target(f.target.id);
    expect(t.firstCommentError).toBe("Threads asked us to slow down, so the reply didn't go up. You can add it on Threads.");
    expect(t.platformStatus).toBe("published");
    expect(jobs.every((j) => j.name === "FIRST_COMMENT")).toBe(true);
  });

  test("practice mode: a practice Threads account gets its first reply from the mock publisher", async () => {
    g.__r1434 = undefined;
    const f = await fixture({ practice: true });
    let fetched = false;
    globalThis.fetch = (async () => ((fetched = true), json({}))) as unknown as typeof fetch;
    await handlers.firstComment({ targetId: f.target.id, platform: "threads" });
    expect((await target(f.target.id)).firstCommentId).toBe("practice-first-th-1");
    expect(fetched).toBe(false);
  });

  test("plain words for the other platforms stay as they were", () => {
    expect(handlers.firstCommentFailure("instagram", "FORBIDDEN")).toBe("The platform didn't allow the comment (comments may be off for this post).");
    expect(handlers.firstCommentFailure("instagram", "AUTH_EXPIRED")).toBe("The account needs reconnecting, so the comment didn't go up.");
    expect(handlers.firstCommentFailure("youtube", "NETWORK")).toBe("The comment didn't go up. You can add it on the platform.");
    expect(handlers.firstCommentFailure("x", "FORBIDDEN")).toBe("The platform didn't allow the reply (replies may be off for this post).");
  });

  test("a rate limit that outlasts the retries has its own sentence on every platform", () => {
    expect(handlers.firstCommentFailure("instagram", "RATE_LIMITED")).toBe("Instagram asked us to slow down, so the comment didn't go up. You can add it on Instagram.");
    expect(handlers.firstCommentFailure("youtube", "RATE_LIMITED")).toBe("YouTube asked us to slow down, so the comment didn't go up. You can add it on YouTube.");
    expect(handlers.firstCommentFailure("x", "RATE_LIMITED")).toBe("X asked us to slow down, so the reply didn't go up. You can add it on X.");
    expect(handlers.firstCommentFailure("threads", "RATE_LIMITED")).toBe("Threads asked us to slow down, so the reply didn't go up. You can add it on Threads.");
  });
});

/* ---------------- counting the way Threads counts (emoji = UTF-8 bytes) ---------------- */

const E = "\u{1F600}"; // 4 UTF-8 bytes, 2 UTF-16 units
const errs = (p: "threads" | "x" | "instagram", d: Partial<Draft>, field: "body" | "firstComment") => checksFor(p, draft(d), null).filter((c) => c.level === "error" && c.field === field);

describe("R1434 Threads counting", () => {
  test("each emoji sequence counts its full UTF-8 bytes; plain text counts 1 per code point", () => {
    const enc = (s: string) => new TextEncoder().encode(s).length;
    for (const s of [E, "\u{1F1EE}\u{1F1F3}", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}", "1\uFE0F\u20E3", "\u{1F44B}\u{1F3FD}", "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}"])
      expect(platformLength("threads", s)).toBe(enc(s));
    expect(platformLength("threads", "\u{1F1EE}\u{1F1F3}")).toBe(8);
    expect(platformLength("threads", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}")).toBe(18);
    expect(platformLength("threads", "1\uFE0F\u20E3")).toBe(7);
    expect(platformLength("threads", "\u{1F44B}\u{1F3FD}")).toBe(8);
    expect(platformLength("threads", "hello\n")).toBe(6);
    expect(platformLength("threads", "caf\u00e9 \u0928\u092e")).toBe(7);
    expect(platformLength("threads", "\u{1D400}")).toBe(4); // R1436: an astral letter, not an emoji, counts its 4 bytes (the safe side)
  });

  test("other platforms keep .length for the same strings (R1435 gave X a count of its own)", () => {
    for (const p of ["instagram", "youtube", "tiktok", "facebook", "linkedin"]) {
      for (const s of [E.repeat(250), "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}", "plain"]) expect(platformLength(p, s)).toBe(s.length);
      expect(platformCut(p, "abcdef", 3)).toBe("abc");
    }
    expect(platformLength("x", "plain")).toBe(5);
    expect(platformLength("x", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}")).toBe(2); // R1435: one emoji, whatever its code points
    expect(platformCut("x", "abcdef", 3)).toBe("abc");
    expect(errs("instagram", { caption: E.repeat(250), firstComment: E.repeat(250) }, "body")).toEqual([]);
    expect(errs("x", { caption: E.repeat(140) }, "body")).toEqual([]);
  });

  test("editor: 500 ASCII and 125 emoji pass; 501 ASCII, 126 emoji and 250 emoji are refused", () => {
    for (const field of ["body", "firstComment"] as const) {
      const key = field === "body" ? "caption" : "firstComment";
      expect(errs("threads", { [key]: "a".repeat(500) }, field)).toEqual([]);
      expect(errs("threads", { [key]: E.repeat(125) }, field)).toEqual([]);
      expect(errs("threads", { [key]: "a".repeat(501) }, field)).toHaveLength(1);
      expect(errs("threads", { [key]: E.repeat(126) }, field)).toHaveLength(1);
      expect(errs("threads", { [key]: E.repeat(250) }, field)).toHaveLength(1);
    }
    expect(errs("threads", { firstComment: E.repeat(126) }, "firstComment")[0].text).toBe("First reply is 4 characters over Threads's limit. Threads counts an emoji as more than one.");
    expect(errs("threads", { caption: E.repeat(250) }, "body")[0].text).toBe("500 characters over Threads's limit. Threads counts an emoji as more than one.");
  });

  test("server: the same rule for the caption and the first reply", () => {
    expect(copyLimitIssues({ platform: "threads", caption: E.repeat(125), firstComment: E.repeat(125) })).toEqual([]);
    expect(copyLimitIssues({ platform: "threads", caption: "a".repeat(501) })).toHaveLength(1);
    const issues = copyLimitIssues({ platform: "threads", caption: E.repeat(250), firstComment: E.repeat(126) }).map((i) => i.message);
    expect(issues).toEqual([
      "The Threads caption is 500 characters over its 500 character limit. Threads counts an emoji as more than one.",
      "The first reply on Threads is 4 characters over its 500 character limit. Threads counts an emoji as more than one.",
    ]);
    expect(copyLimitIssues({ platform: "instagram", caption: E.repeat(250), firstComment: E.repeat(250) })).toEqual([]);
  });

  test("the composer counters show the helper's number", () => {
    const d = { caption: `Hi ${E}`, description: "", hashtags: "#a" };
    expect(bodyCount("threads", d)).toBe(platformLength("threads", `Hi ${E}\n\n#a`));
    expect(bodyCount("threads", d)).toBe(11);
    expect(bodyCount("instagram", d)).toBe(`Hi ${E}\n\n#a`.length);
    const deck = readFileSync(new URL("../components/create/PlatformDeck.tsx", import.meta.url), "utf8");
    expect(deck).toContain("const bodyLen = bodyCount(pl, d);");
    expect(deck).toContain("<Counter value={bodyLen} max={f.body.limit} />");
    expect(deck).toContain("<Counter value={platformLength(pl, d.firstComment)} max={f.firstComment.limit} />");
    expect(readFileSync(new URL("../components/create/CaptionCards.tsx", import.meta.url), "utf8")).toContain("const len = bodyCount(pl, d);");
  });

  test("fitting the main caption, AI copy and batch captions into Threads count emoji as bytes", () => {
    const words = `${E} `.repeat(200).trim(); // 200 emoji and 199 spaces: 599 units, 999 as Threads counts
    expect(bodyRoom("threads", { hashtags: `#a${E}` })).toBe(500 - 6 - 2);
    const clipped = clipTo(words, 500, "threads");
    expect(platformLength("threads", clipped)).toBeLessThanOrEqual(500);
    expect(clipped.endsWith(E)).toBe(true);
    expect(clipTo(words, 599)).toBe(words); // without a platform: today's unit count
    const ai = fit(words, 500, "threads");
    expect(platformLength("threads", ai)).toBeLessThanOrEqual(500);
    expect(ai.endsWith("\u2026")).toBe(true);
    const [th, ig] = bulkTargets({ caption: E.repeat(300) }, ["threads", "instagram"]);
    expect(platformLength("threads", th.caption!)).toBeLessThanOrEqual(500);
    expect(ig.caption).toBe(E.repeat(300));
    // R1436: every platform, Bluesky and Telegram (R1426/R1427) included, as the studio's drafts are.
    const drafts = Object.fromEntries(PLATFORMS.map((p) => [p, draft({ enabled: p === "threads", caption: "" })])) as never;
    const [patch] = propagateMain(drafts, E.repeat(200));
    expect(platformLength("threads", patch.patch.caption as string)).toBeLessThanOrEqual(500);
    expect(patch.trimmed).toBe(true);
  });

  test("photo and carousel gate: Threads refuses 250 emoji, Instagram takes them", () => {
    const slide = { status: "done" as const, mimeType: "image/jpeg", width: 1080, height: 1350, size: 1000 } as never;
    const gate = (caption: string) => formatGate("photo", [slide], { caption, hashtags: "" }, [{ platform: "threads", connected: true }, { platform: "instagram", connected: true }]);
    expect(gate(E.repeat(125)).errors).toEqual([]);
    expect(gate(E.repeat(250)).errors).toEqual(["The caption is 1000 characters with its hashtags, counting emoji the way Threads does. Threads takes up to 500."]);
    expect(formatGate("photo", [slide], { caption: E.repeat(250), hashtags: "" }, [{ platform: "instagram", connected: true }]).errors).toEqual([]);
  });

  test("the inbox cut keeps 500 as Threads counts them and never splits an emoji", async () => {
    const fam = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"; // 18
    const text = "a".repeat(490) + fam + "b"; // 490 + 18 + 1
    expect(platformCut("threads", text, 500)).toBe("a".repeat(490));
    expect(platformCut("threads", "a".repeat(497) + "\u{1F1EE}\u{1F1F3}", 500)).toBe("a".repeat(497));
    expect(platformCut("threads", E.repeat(130), 500)).toBe(E.repeat(125));
    const calls = fakeThreads({ status: () => json({ status: "FINISHED" }) });
    const reply = await new ThreadsPublisher().replyToComment(acct, "cm1", text);
    expect(new URLSearchParams(calls[0].body).get("text")).toBe("a".repeat(490));
    expect(reply.text).toBe(text);
  });
});

describe("R1434 round 3", () => {
  test("the extra sentence names what the platform counts, and only where its count differs (R1435 added X's)", () => {
    const xErr = errs("x", { caption: "a".repeat(279) + E }, "body");
    expect(xErr).toHaveLength(1);
    expect(xErr[0].text).toBe("1 character over X's limit. X counts some letters as two and every link as 23.");
    expect(errs("x", { firstComment: "a".repeat(279) + E }, "firstComment")[0].text).toBe("First reply is 1 character over X's limit. X counts some letters as two and every link as 23.");
    expect(errs("x", { caption: "a".repeat(281) }, "body")[0].text).toBe("1 character over X's limit."); // plain letters: nothing to explain
    expect(copyLimitIssues({ platform: "x", caption: "a".repeat(279) + E }).map((i) => i.message)).toEqual([
      "The X caption is 1 character over its 280 character limit. X counts some letters as two and every link as 23.",
    ]);
    expect(copyLimitIssues({ platform: "instagram", caption: "a".repeat(2199) + E }).map((i) => i.message)).toEqual(["The Instagram caption is 1 character over its 2200 character limit."]);
    expect(errs("threads", { caption: "a".repeat(497) + E }, "body")[0].text).toBe("1 character over Threads's limit. Threads counts an emoji as more than one.");
    expect(copyLimitIssues({ platform: "threads", caption: "a".repeat(497) + E })[0].message).toContain("Threads counts an emoji as more than one.");
  });

  test("without Intl.Segmenter the cut goes by code points, never ends mid sequence and never passes the limit", () => {
    const seg = Intl.Segmenter;
    (Intl as { Segmenter?: unknown }).Segmenter = undefined;
    try {
      const fam = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
      const cases: [string, number][] = [
        ["a".repeat(495) + fam, 500],
        ["a".repeat(496) + "\u{1F1EE}\u{1F1F3}", 500],
        ["a".repeat(493) + "1\uFE0F\u20E3", 500],
        [E.repeat(130), 500],
        ["a".repeat(600), 500],
      ];
      for (const [text, lim] of cases) {
        const out = platformCut("threads", text, lim);
        expect(platformLength("threads", out)).toBeLessThanOrEqual(lim);
        expect(text.startsWith(out)).toBe(true);
        expect(/[\u200D\uFE00-\uFE0F]$/.test(out)).toBe(false);
        const ri = (out.match(/[\u{1F1E6}-\u{1F1FF}]+$/u)?.[0] ?? "");
        expect([...ri].length % 2).toBe(0);
      }
      expect(platformCut("threads", "a".repeat(495) + fam, 500)).toBe("a".repeat(495) + "\u{1F468}");
      expect(platformCut("threads", "a".repeat(496) + "\u{1F1EE}\u{1F1F3}", 500)).toBe("a".repeat(496));
      expect(platformCut("threads", E.repeat(130), 500)).toBe(E.repeat(125));
      expect(platformCut("x", "abcdef", 3)).toBe("abc");
    } finally {
      (Intl as { Segmenter?: unknown }).Segmenter = seg;
    }
  });
});
