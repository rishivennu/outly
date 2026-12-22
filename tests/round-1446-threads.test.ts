/**
 * R1446: Threads threads. The post is part 1, its first reply part 2, and PostTarget.thread holds the parts after it
 * (up to 10 in all). Once the post is live each part goes up as a reply to the one before, through THREAD_PART jobs
 * that claim their row first, so a repeated job or the sweeper never posts a part twice. Behind the Release 3 switch
 * (Admin, Social platforms, New post types), off by default.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as realRegistry from "../lib/social/registry";
import * as realAuth from "../lib/auth";
import { NextRequest } from "next/server";
import type { SocialPublisher } from "../lib/social/types";
import { ThreadsPublisher } from "../lib/social/threads";
import {
  cleanThread, formatTakesThread, parseThread, storeThread, supportsThread, threadIssues, threadLine, threadRest, threadRoom, threadState, threadTexts, THREAD_PARTS_MAX, THREAD_PAUSED,
} from "../lib/thread-parts";
import { checksFor, type Draft } from "../lib/client/checks";
import { copyLimitIssues } from "../lib/posts/limits";
import { diffDrafts } from "../lib/client/draft-sync-core";
import { withEditState } from "../components/create/review-state";
import { targetPayload } from "../components/create/publish";
import { textTargets } from "../components/create/format-gate";
import { copyChanged } from "../lib/collab-core";
import { PLATFORMS, type Platform } from "../lib/domain";

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const draft = (o: Partial<Draft> = {}): Draft => ({ enabled: true, title: "", caption: "hi", description: "", hashtags: "", firstComment: "", note: "", reviewed: false, ...o });
const emoji = "\u{1F600}"; // 4 bytes as Threads counts

/* ---------------- pure rules ---------------- */

describe("R1446 thread rules", () => {
  test("only Threads takes a thread, and not as a Story", () => {
    expect(PLATFORMS.filter(supportsThread)).toEqual(["threads"]);
    expect(formatTakesThread("text")).toBe(true);
    expect(formatTakesThread("video")).toBe(true);
    expect(formatTakesThread("story")).toBe(false);
  });

  test("10 parts in all: the post, then 9 replies, one of them the first reply when there is one", () => {
    expect(THREAD_PARTS_MAX).toBe(10);
    expect(threadRoom("")).toBe(9);
    expect(threadRoom("  ")).toBe(9);
    expect(threadRoom("first")).toBe(8);
  });

  test("clean: strings only, trimmed, NFC, empty ones dropped, capped", () => {
    expect(cleanThread([" a ", "", 3, null, "b", "  "])).toEqual(["a", "b"]);
    expect(cleanThread("nope")).toEqual([]);
    expect(cleanThread(["Cafe\u0301"])).toEqual(["Caf\u00e9"]);
    expect(cleanThread(Array.from({ length: 12 }, (_, i) => `p${i}`))).toHaveLength(9);
    expect(storeThread(Array.from({ length: 12 }, (_, i) => `p${i}`), "first")).toBe(JSON.stringify(Array.from({ length: 8 }, (_, i) => `p${i}`)));
    expect(storeThread(["", " "])).toBeNull();
    expect(parseThread(null)).toEqual([]);
    expect(parseThread("{bad")).toEqual([]);
    expect(parseThread('["x","",1]')).toEqual(["x"]);
    expect(threadRest(["a", " "])).toEqual(["a"]);
    expect(threadRest('["a"]')).toEqual(["a"]);
  });

  test("the replies sent: the first reply leads; a lone first reply is no thread", () => {
    expect(threadTexts({ thread: '["b","c"]', firstComment: " a " })).toEqual(["a", "b", "c"]);
    expect(threadTexts({ thread: '["b"]', firstComment: "" })).toEqual(["b"]);
    expect(threadTexts({ thread: null, firstComment: "a" })).toEqual([]);
  });

  test("each part is held to 500 as Threads counts (an emoji is its bytes), numbered as the creator sees it", () => {
    const ok = "a".repeat(500);
    const over = "a".repeat(497) + emoji; // 501
    expect(threadIssues("threads", [ok, over], 3)).toEqual([{ index: 1, message: expect.stringMatching(/^Part 4 of the thread is 1 character over Threads' 500 character limit\./) }]);
    expect(threadIssues("threads", [over])[0].message).toStartWith("Part 2 of the thread");
  });

  test("a first reply typed after a full thread: the part too many is named, and never sent", () => {
    const nine = Array.from({ length: 9 }, (_, i) => `p${i + 1}`);
    expect(threadIssues("threads", nine, 2)).toEqual([]);
    expect(threadIssues("threads", nine, 3)).toEqual([{ index: 8, message: "A thread takes up to 10 parts, the post and the first reply included. Take out part 11." }]);
    expect(threadIssues("threads", [...nine, "p10"], 2)).toEqual([{ index: 9, message: "A thread takes up to 10 parts with the post. Take out part 11." }]);
    expect(threadIssues("threads", [...nine, "p10"], 3)[0].message).toEndWith("Take out part 11 and the ones after it.");
    expect(threadTexts({ thread: JSON.stringify(nine), firstComment: "fc" })).toEqual(["fc", ...nine.slice(0, 8)]);
  });

  test("the line on the post: waiting, part way, stopped, all live", () => {
    const t = { thread: '["b","c"]', firstComment: "a" };
    expect(threadState({ ...t, status: "scheduled" })).toEqual({ total: 4, live: 0, failed: null, waiting: false });
    expect(threadLine(threadState({ ...t, status: "scheduled" }))).toEqual({ text: "Thread of 4", tone: "wait" });
    expect(threadLine(threadState({ ...t, status: "published", threadLive: 1 }))).toEqual({ text: "Thread, 2 of 4 live", tone: "wait" });
    expect(threadState({ ...t, status: "published", threadLive: 1 })?.waiting).toBe(true);
    expect(threadLine(threadState({ ...t, status: "published", threadLive: 2, threadError: "Try the rest again in a minute." }))).toEqual({ text: "Part 4 didn't go up. The first 3 parts are live. Try the rest again in a minute.", tone: "bad" });
    expect(threadLine(threadState({ ...t, status: "published", threadLive: 3 }))).toEqual({ text: "Thread of 4, all live", tone: "ok" });
    expect(threadLine(threadState({ thread: ["x"], status: "published", threadLive: 0, threadError: "No." }))?.text).toBe("Part 2 didn't go up. The first 1 part is live. No.");
    expect(threadState({ thread: null, firstComment: "a", status: "published" })).toBeNull();
  });

  test("switched off in Outlly: the line says the rest waits, not that a part failed", () => {
    const s = threadState({ thread: '["b"]', firstComment: "a", status: "published", threadLive: 0, threadError: THREAD_PAUSED });
    expect(threadLine(s)).toEqual({ text: `The rest of the thread is waiting. ${THREAD_PAUSED}`, tone: "wait", paused: true });
    expect(THREAD_PAUSED).not.toMatch(/didn't|failed/);
  });
});

/* ---------------- the editor and the server checks ---------------- */

describe("R1446 editor", () => {
  test("a part over 500 blocks the deck under the thread field; other places ignore a thread", () => {
    const long = "a".repeat(501);
    expect(checksFor("threads", draft({ firstComment: "a", thread: ["ok", long] }), null)).toContainEqual({ level: "error", text: expect.stringContaining("Part 4 of the thread"), field: "thread" });
    expect(checksFor("x", draft({ thread: [long] }), null).some((c) => c.field === "thread")).toBe(false);
  });

  test("the server holds the stored thread to the same limit", () => {
    expect(copyLimitIssues({ platform: "threads", caption: "hi", thread: JSON.stringify(["a".repeat(501)]) }, "text")[0].message).toContain("Part 2 of the thread");
    expect(copyLimitIssues({ platform: "x", caption: "hi", thread: JSON.stringify(["a".repeat(501)]) }, "text")).toEqual([]);
  });

  test("the save sends a thread for Threads only, and only once it was loaded", () => {
    const drafts = Object.fromEntries(PLATFORMS.map((p) => [p, draft({ enabled: false })])) as Record<Platform, Draft>;
    drafts.threads = draft({ thread: [" one ", ""] });
    drafts.x = draft({ thread: ["no"] });
    const out = targetPayload(drafts);
    expect(out.find((t) => t.platform === "threads")).toMatchObject({ thread: ["one"] });
    expect("thread" in out.find((t) => t.platform === "x")!).toBe(false);
    drafts.threads = draft();
    expect("thread" in targetPayload(drafts).find((t) => t.platform === "threads")!).toBe(false);
    expect(textTargets({ caption: "hi", hashtags: "", thread: ["b"] }, ["threads", "x"])).toEqual([
      { platform: "threads", caption: "hi", hashtags: null, firstComment: null, thread: ["b"] },
      { platform: "x", caption: "hi", hashtags: null, firstComment: null },
    ]);
  });

  test("changing a part is an edit; the conflict dialog shows the thread", () => {
    const d = draft({ reviewed: true, thread: ["a"] });
    expect(withEditState(d, { thread: ["a", "b"] })).toMatchObject({ reopened: true, reviewed: false });
    expect(withEditState(d, { thread: ["a"] })).toEqual({ thread: ["a"] });
    expect(diffDrafts({ targets: { threads: { thread: ["a", "b"] } } }, { id: "p", targets: [{ platform: "threads", thread: ["a"] }] } as never)).toContainEqual(expect.objectContaining({ key: "threads.thread", mine: "a\n\nb", theirs: "a" }));
    const before = { targets: [{ platform: "threads", thread: '["a"]' }] };
    expect(copyChanged(before, { targets: [{ platform: "threads", thread: '["a","b"]' }] })).toBe(true);
    expect(copyChanged(before, { targets: [{ platform: "threads", thread: undefined }] })).toBe(false);
  });
});

/* ---------------- against the test database ---------------- */

const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const g = globalThis as unknown as { __r1446?: SocialPublisher; __queueBackend?: unknown; __r1446User?: unknown };
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({
  ...realRegistry,
  publisherForAccount: (p: Parameters<typeof realFor>[0], a: Parameters<typeof realFor>[1]) => g.__r1446 ?? realFor(p, a),
}));
// Saves read the active profile from cookies and the PATCH route reads the session: both outside a request here.
mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__r1446User !== undefined ? g.__r1446User : realGetCurrentUser()) }));

type Call = { method: string; path: string; body: string };
/** A scripted Threads: every reply container is FINISHED at once; publish answers r1, r2, ... in order. */
function fakeThreads(over: { publish?: (n: number) => Response | null; replies?: (id: string) => Response } = {}) {
  const calls: Call[] = [];
  let made = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input instanceof Request ? input.url : input));
    calls.push({ method: init?.method ?? "GET", path: u.pathname, body: String(init?.body ?? "") });
    if (u.pathname === "/v1.0/me1/threads") return json({ id: `c${made + 1}` });
    if (/^\/v1\.0\/c\d+$/.test(u.pathname)) return json({ status: "FINISHED" });
    if (u.pathname === "/v1.0/me1/threads_publish") {
      made++;
      return over.publish?.(made) ?? json({ id: `r${made}` });
    }
    const m = u.pathname.match(/^\/v1\.0\/([^/]+)\/replies$/);
    if (m) return over.replies?.(m[1]) ?? json({ data: [] });
    return json({ error: "nope" }, 404);
  }) as typeof fetch;
  return calls;
}
const replyTo = (calls: Call[]) => calls.filter((c) => c.path === "/v1.0/me1/threads").map((c) => new URLSearchParams(c.body).get("reply_to_id"));
const sentText = (calls: Call[]) => calls.filter((c) => c.path === "/v1.0/me1/threads").map((c) => new URLSearchParams(c.body).get("text"));
const metaError = (code: number, status = 400) => json({ error: { message: `(#${code}) refused`, type: "OAuthException", code, fbtrace_id: "t" } }, status);

type Job = { name: string; data: any; opts?: { delayMs?: number; jobId?: string } };
let jobs: Job[] = [];
let previousBackend: unknown;
let db: typeof import("../lib/db").db;
let handlers: typeof import("../lib/queue/handlers");
let chain: typeof import("../lib/posts/thread-chain");
let release: typeof import("../lib/release3");
let compose: typeof import("../lib/posts/compose");
let services: typeof import("../lib/services");
let dup: typeof import("../lib/posts/duplicate");
let idRoute: typeof import("../app/api/posts/[id]/route");
let encrypt: typeof import("../lib/crypto").encrypt;

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: unknown, opts?: Job["opts"]) => void jobs.push({ name, data, opts }) };
  ({ db } = await import("../lib/db"));
  handlers = await import("../lib/queue/handlers");
  chain = await import("../lib/posts/thread-chain");
  release = await import("../lib/release3");
  compose = await import("../lib/posts/compose");
  services = await import("../lib/services");
  dup = await import("../lib/posts/duplicate");
  idRoute = await import("../app/api/posts/[id]/route");
  ({ encrypt } = await import("../lib/crypto"));
}, 60_000);
afterAll(async () => {
  g.__r1446 = undefined;
  g.__r1446User = undefined;
  g.__queueBackend = previousBackend;
  await release.saveRelease3({});
});
beforeEach(async () => {
  jobs = [];
  g.__r1446 = new ThreadsPublisher();
  await release.saveRelease3({ threadChains: true });
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

let n = 0;
async function person() {
  n++;
  const user = await db.user.create({ data: { name: "TT", email: `r1446-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "threads", platformUserId: "me1", username: "@maker", accessToken: encrypt("tok"), status: "connected" } });
  return { user, acct };
}
async function fixture(o: { live?: boolean; firstComment?: string | null; thread?: string[] } = {}) {
  const { user, acct } = await person();
  const post = await db.post.create({ data: { userId: user.id, format: "text", status: o.live === false ? "publishing" : "published", publishedAt: new Date() } });
  const target = await db.postTarget.create({
    data: {
      postId: post.id, platform: "threads", socialAccountId: acct.id, caption: "Part one",
      firstComment: o.firstComment === undefined ? "Part two" : o.firstComment,
      thread: JSON.stringify(o.thread ?? ["Part three", "Part four"]),
      ...(o.live === false ? { platformStatus: "publishing" } : { platformStatus: "published", platformPostId: "th-1", publishedAt: new Date() }),
    },
  });
  return { user, post, target };
}
const target = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });
const parts = (targetId: string) => db.postTargetPart.findMany({ where: { targetId }, orderBy: { position: "asc" } });
/** Run every THREAD_PART job queued so far, in order, until none is left (the gap between parts is skipped). */
async function drain(limit = 20) {
  for (let i = 0; i < limit; i++) {
    const j = jobs.find((x) => x.name === "THREAD_PART");
    if (!j) return;
    jobs.splice(jobs.indexOf(j), 1);
    await chain.threadPart(j.data);
  }
}

describe("R1446 the switch", () => {
  test("off by default, saved, and read back at once", async () => {
    await release.saveRelease3({});
    expect(await release.release3()).toEqual({ threadChains: false, linkedinPdf: false, recycling: false });
    expect(await release.featureOn("threadChains")).toBe(false);
    await release.saveRelease3({ threadChains: true });
    expect(await release.featureOn("threadChains")).toBe(true);
    expect(() => release.Release3Config.parse({ threadChains: "yes" })).toThrow();
  });
});

describe("R1446 going live", () => {
  test("the thread takes over the first reply: parts written down, part 1 queued, no FIRST_COMMENT", async () => {
    const f = await fixture({ live: false });
    expect(await handlers.setTarget(f.target.id, f.post.id, "published", { platformPostId: "th-1", publishedAt: new Date() })).toBe(true);
    expect(jobs.filter((j) => j.name === "FIRST_COMMENT")).toEqual([]);
    expect(jobs.find((j) => j.name === "THREAD_PART")).toEqual({ name: "THREAD_PART", data: { targetId: f.target.id, platform: "threads", position: 1 }, opts: { delayMs: chain.PART_GAP_MS, jobId: `tp-${f.target.id}-1` } });
    expect((await parts(f.target.id)).map((p) => [p.position, p.text, p.platformStatus])).toEqual([[1, "Part two", "pending"], [2, "Part three", "pending"], [3, "Part four", "pending"]]);
  });

  test("each part replies to the one before; the first reply's id is kept as before; all live", async () => {
    const f = await fixture();
    await chain.startThread(await target(f.target.id));
    const calls = fakeThreads();
    await drain();
    expect(replyTo(calls)).toEqual(["th-1", "r1", "r2"]);
    expect(sentText(calls)).toEqual(["Part two", "Part three", "Part four"]);
    const t = await target(f.target.id);
    expect(t).toMatchObject({ threadLive: 3, threadError: null, firstCommentId: "r1", firstCommentError: null, platformStatus: "published" });
    expect((await parts(f.target.id)).map((p) => [p.platformStatus, p.platformPostId, p.attempts])).toEqual([["published", "r1", 1], ["published", "r2", 1], ["published", "r3", 1]]);
    const view = services.targetView(t);
    expect(view.thread).toEqual(["Part three", "Part four"]);
    expect(threadLine(threadState(view))).toEqual({ text: "Thread of 4, all live", tone: "ok" });
  });

  test("a repeated job sends nothing twice", async () => {
    const f = await fixture();
    await chain.startThread(await target(f.target.id));
    const calls = fakeThreads();
    await drain();
    const before = calls.length;
    for (const position of [1, 2, 3]) await chain.threadPart({ targetId: f.target.id, platform: "threads", position });
    expect(calls).toHaveLength(before);
  });

  test("without a first reply the thread starts at the first part after the post", async () => {
    const f = await fixture({ firstComment: null, thread: ["Only more"] });
    expect(await chain.startThread(await target(f.target.id))).toBe(true);
    const calls = fakeThreads();
    await drain();
    expect(sentText(calls)).toEqual(["Only more"]);
    expect((await target(f.target.id)).firstCommentId).toBeNull();
  });

  test("a part claimed by another job a moment ago is left to it", async () => {
    const f = await fixture();
    await chain.startThread(await target(f.target.id));
    await db.postTargetPart.updateMany({ where: { targetId: f.target.id, position: 1 }, data: { platformStatus: "publishing", publishRequestedAt: new Date() } });
    const calls = fakeThreads();
    await chain.threadPart({ targetId: f.target.id, platform: "threads", position: 1 });
    expect(calls).toEqual([]);
  });
});

describe("R1446 when a part fails", () => {
  test("part 4 refused: parts before it stay live, the rest wait, the line says why; Try the rest again finishes it", async () => {
    const f = await fixture();
    await chain.startThread(await target(f.target.id));
    let calls = fakeThreads({ publish: (k) => (k === 3 ? metaError(10) : null) });
    await drain();
    expect(replyTo(calls)).toEqual(["th-1", "r1", "r2"]);
    let t = await target(f.target.id);
    expect(t.threadLive).toBe(2);
    expect(t.threadError).toBe(chain.threadPartFailure("FORBIDDEN"));
    expect(threadLine(threadState(services.targetView(t)))?.text).toBe(`Part 4 didn't go up. The first 3 parts are live. ${chain.threadPartFailure("FORBIDDEN")}`);
    expect((await parts(f.target.id)).map((p) => p.platformStatus)).toEqual(["published", "published", "failed"]);
    // A stale job for the failed part does not send it again on its own.
    await chain.threadPart({ targetId: f.target.id, platform: "threads", position: 3 });
    expect(replyTo(calls)).toHaveLength(3);

    expect(await chain.retryThread(f.target.id)).toBe(true);
    expect((await target(f.target.id)).threadError).toBeNull();
    calls = fakeThreads();
    await drain();
    expect(replyTo(calls)).toEqual(["r2"]);
    t = await target(f.target.id);
    expect(t).toMatchObject({ threadLive: 3, threadError: null });
  });

  test("a rate limit retries the part with a growing delay, then stops in plain words", async () => {
    const f = await fixture({ firstComment: null, thread: ["one"] });
    await chain.startThread(await target(f.target.id));
    jobs = [];
    fakeThreads({ publish: () => metaError(4, 429) });
    await chain.threadPart({ targetId: f.target.id, platform: "threads", position: 1 });
    expect(jobs.map((j) => [j.name, j.data.attempt, j.opts?.delayMs])).toEqual([["THREAD_PART", 1, 15_000]]);
    await chain.threadPart({ targetId: f.target.id, platform: "threads", position: 1, attempt: chain.PART_TRIES - 1 });
    expect((await target(f.target.id)).threadError).toBe(chain.threadPartFailure("RATE_LIMITED"));
  });

  test("an answer that was lost: the reply is found on Threads and kept, never sent twice", async () => {
    const f = await fixture({ firstComment: null, thread: ["Lost one"] });
    await chain.startThread(await target(f.target.id));
    await db.postTargetPart.updateMany({ where: { targetId: f.target.id }, data: { platformStatus: "publishing", publishRequestedAt: new Date(Date.now() - 10 * 60_000), updatedAt: new Date(Date.now() - 10 * 60_000) } });
    const calls = fakeThreads({ replies: (id) => json({ data: id === "th-1" ? [{ id: "someone", text: "Lost one", username: "other" }, { id: "found-1", text: "Lost one", username: "maker" }] : [] }) });
    await chain.threadPart({ targetId: f.target.id, platform: "threads", position: 1 });
    expect(calls.some((c) => c.path === "/v1.0/me1/threads")).toBe(false);
    expect((await parts(f.target.id))[0]).toMatchObject({ platformStatus: "published", platformPostId: "found-1" });
  });

  test("the sweeper sends a part a lost job left waiting, only once the part before it is live", async () => {
    const f = await fixture();
    await chain.startThread(await target(f.target.id));
    jobs = [];
    const old = new Date(Date.now() - 10 * 60_000);
    await db.postTargetPart.updateMany({ where: { targetId: f.target.id }, data: { updatedAt: old } });
    expect(await chain.sweepThreadParts()).toBeGreaterThanOrEqual(1);
    expect(jobs.filter((j) => j.data.targetId === f.target.id).map((j) => j.data.position)).toEqual([1]);
    // Part 1 failed for good: nothing after it is swept.
    jobs = [];
    await db.postTargetPart.updateMany({ where: { targetId: f.target.id, position: 1 }, data: { platformStatus: "failed", errorCode: "FORBIDDEN", updatedAt: old } });
    await db.postTargetPart.updateMany({ where: { targetId: f.target.id, position: { gt: 1 } }, data: { updatedAt: old } });
    await chain.sweepThreadParts();
    expect(jobs.filter((j) => j.data.targetId === f.target.id)).toEqual([]);
  });

  test("a thread that stopped is not looked at by the sweeper, so its waiting parts never crowd out a lost one", async () => {
    const dead = await fixture();
    await chain.startThread(await target(dead.target.id));
    const old = new Date(Date.now() - 10 * 60_000);
    await db.postTargetPart.updateMany({ where: { targetId: dead.target.id }, data: { updatedAt: old } });
    await db.postTarget.update({ where: { id: dead.target.id }, data: { threadError: chain.threadPartFailure("FORBIDDEN") } });
    jobs = [];
    await chain.sweepThreadParts();
    expect(jobs.filter((j) => j.data.targetId === dead.target.id)).toEqual([]);
    const src2 = src("lib/posts/thread-chain.ts");
    expect(src2).toContain("threadError: null } },");
    expect(src2).toContain("take: 200,");
  });

  test("a lookup that failed is tried again later; the part is never sent blind", async () => {
    const f = await fixture({ firstComment: null, thread: ["Maybe sent"] });
    await chain.startThread(await target(f.target.id));
    const old = new Date(Date.now() - 10 * 60_000);
    await db.postTargetPart.updateMany({ where: { targetId: f.target.id }, data: { platformStatus: "publishing", publishRequestedAt: old, updatedAt: old } });
    jobs = [];
    let calls = fakeThreads({ replies: () => json({ error: { message: "down" } }, 503) });
    await chain.threadPart({ targetId: f.target.id, platform: "threads", position: 1 });
    expect(calls.some((c) => c.path === "/v1.0/me1/threads")).toBe(false);
    expect(jobs.map((j) => [j.name, j.data.attempt])).toEqual([["THREAD_PART", 1]]);
    expect(jobs[0].opts?.jobId).toMatch(new RegExp(`^tp-${f.target.id}-1-1-\\d+$`));
    expect((await parts(f.target.id))[0].platformStatus).toBe("publishing");
    // The lookup answers next time: not there, so now it is sent, once.
    calls = fakeThreads();
    await chain.threadPart(jobs[0].data);
    expect(sentText(calls)).toEqual(["Maybe sent"]);
    expect((await parts(f.target.id))[0]).toMatchObject({ platformStatus: "published", platformPostId: "r1" });
  });
});

describe("R1446 switched off", () => {
  test("off at go-live: the first reply goes on its own, the rest wait with a plain line; turned on, Try the rest again carries on under it", async () => {
    await release.saveRelease3({ threadChains: false });
    const f = await fixture({ live: false });
    await handlers.setTarget(f.target.id, f.post.id, "published", { platformPostId: "th-1", publishedAt: new Date() });
    expect(jobs.map((j) => j.name)).toContain("FIRST_COMMENT");
    expect(jobs.map((j) => j.name)).not.toContain("THREAD_PART");
    expect((await target(f.target.id)).threadError).toBe(chain.threadPartFailure("SWITCHED_OFF"));
    expect(await parts(f.target.id)).toEqual([]);
    // The first reply went up through its own job.
    let calls = fakeThreads();
    await handlers.firstComment({ targetId: f.target.id, platform: "threads" });
    expect((await target(f.target.id)).firstCommentId).toBe("r1");
    expect(await chain.retryThread(f.target.id)).toBe(false); // still off

    await release.saveRelease3({ threadChains: true });
    jobs = [];
    expect(await chain.retryThread(f.target.id)).toBe(true);
    expect((await parts(f.target.id)).map((p) => [p.position, p.platformStatus, p.platformPostId])).toEqual([[1, "published", "r1"], [2, "pending", null], [3, "pending", null]]);
    calls = fakeThreads({ publish: (k) => json({ id: `s${k}` }) });
    await drain();
    expect(replyTo(calls)).toEqual(["r1", "s1"]);
    expect(sentText(calls)).toEqual(["Part three", "Part four"]);
    expect((await target(f.target.id)).threadLive).toBe(3);
  });

  test("a part already queued when the switch goes off stops in plain words", async () => {
    const f = await fixture();
    await chain.startThread(await target(f.target.id));
    await release.saveRelease3({ threadChains: false });
    const calls = fakeThreads();
    await drain();
    expect(calls).toEqual([]);
    expect((await target(f.target.id)).threadError).toBe(chain.threadPartFailure("SWITCHED_OFF"));
  });

  test("turned back on before the first reply answered: Try the rest again waits, so the first reply never goes twice", async () => {
    await release.saveRelease3({ threadChains: false });
    const f = await fixture({ live: false });
    await handlers.setTarget(f.target.id, f.post.id, "published", { platformPostId: "th-1", publishedAt: new Date() });
    expect((await target(f.target.id)).threadError).toBe(THREAD_PAUSED);
    await release.saveRelease3({ threadChains: true });
    jobs = [];
    expect(await chain.retryThread(f.target.id)).toBe("wait");
    expect(await parts(f.target.id)).toEqual([]);
    expect(jobs).toEqual([]);
    const calls = fakeThreads();
    await handlers.firstComment({ targetId: f.target.id, platform: "threads" });
    expect(await chain.retryThread(f.target.id)).toBe(true);
    await drain();
    expect(sentText(calls)).toEqual(["Part two", "Part three", "Part four"]);
    expect(replyTo(calls)).toEqual(["th-1", "r1", "r2"]);
    // R1492: one retry per live Threads account; a wait on any of them still answers 409 WAIT when nothing else went.
    expect(src("app/api/posts/[id]/thread/retry/route.ts")).toContain('if (results.includes("wait")) throw new HttpError(409');
  });
});

describe("R1446 save", () => {
  const body = (thread: unknown, extra: object = {}) => ({ format: "text", title: "T", targets: [{ platform: "threads", caption: "Part one", firstComment: "Part two", thread }], ...extra });
  const session = (user: { id: string; createdAt: Date }) => ({ ...user, role: "owner", joinedAt: user.createdAt, actor: null, scope: null }) as unknown as Parameters<typeof compose.savePost>[0];

  test("a thread is stored for Threads, shown back as a list, cleared with an empty one, and copied by Duplicate", async () => {
    const { user } = await person();
    const { post } = await compose.savePost(session(user), body([" Part three ", "", "Part four"]));
    expect(post.targets[0].thread).toEqual(["Part three", "Part four"]);
    const row = await db.postTarget.findFirstOrThrow({ where: { postId: post.id } });
    expect(row.thread).toBe('["Part three","Part four"]');
    const copy = await dup.duplicatePost(user.id, post.id);
    expect((await db.postTarget.findFirstOrThrow({ where: { postId: copy.id } })).thread).toBe(row.thread);
    // Left out: kept. Empty: cleared.
    await compose.savePost(session(user), { ...body(undefined), postId: post.id });
    expect((await db.postTarget.findFirstOrThrow({ where: { postId: post.id } })).thread).toBe(row.thread);
    await compose.savePost(session(user), { ...body([]), postId: post.id });
    expect((await db.postTarget.findFirstOrThrow({ where: { postId: post.id } })).thread).toBeNull();
  });

  test("while threads are paused a sent thread is left out, the stored one stays", async () => {
    const { user } = await person();
    const { post } = await compose.savePost(session(user), body(["Kept"]));
    await release.saveRelease3({ threadChains: false });
    await compose.savePost(session(user), { ...body(["Changed"]), postId: post.id });
    expect((await db.postTarget.findFirstOrThrow({ where: { postId: post.id } })).thread).toBe('["Kept"]');
  });

  test("PATCH stores the thread as the column, keeps it when left out, ignores it while paused, clears it with an empty one", async () => {
    const { user } = await person();
    const s = session(user);
    g.__r1446User = s;
    try {
      const { post } = await compose.savePost(s, body(["One"]));
      const patch = (b: unknown) => idRoute.PATCH(new NextRequest(`http://localhost/api/posts/${post.id}`, { method: "PATCH", body: JSON.stringify(b), headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" } }), { params: { id: post.id } } as never);
      const stored = async () => (await db.postTarget.findFirstOrThrow({ where: { postId: post.id } })).thread;
      const res = await patch({ targets: [{ platform: "threads", thread: [" Two ", "", "Three"] }] });
      expect(res.status).toBe(200);
      expect((await res.json()).post.targets[0].thread).toEqual(["Two", "Three"]);
      expect(await stored()).toBe('["Two","Three"]');
      expect((await patch({ targets: [{ platform: "threads", caption: "Part one, edited" }] })).status).toBe(200);
      expect(await stored()).toBe('["Two","Three"]');
      await release.saveRelease3({ threadChains: false });
      expect((await patch({ targets: [{ platform: "threads", thread: ["Changed"] }] })).status).toBe(200);
      expect(await stored()).toBe('["Two","Three"]');
      await release.saveRelease3({ threadChains: true });
      expect((await patch({ targets: [{ platform: "threads", thread: [] }] })).status).toBe(200);
      expect(await stored()).toBeNull();
    } finally {
      g.__r1446User = undefined;
    }
  });

  test("more than 9 parts or a part over 1000 is refused by the schema", async () => {
    const { user } = await person();
    await expect(compose.savePost(session(user), body(Array.from({ length: 10 }, () => "x")))).rejects.toThrow();
    await expect(compose.savePost(session(user), body(["a".repeat(1001)]))).rejects.toThrow();
  });
});

/* ---------------- wiring, read from the source ---------------- */

describe("R1446 wiring", () => {
  test("queue, sweepers and the publisher", () => {
    expect(src("lib/queue/jobs.ts")).toContain('THREAD_PART: { targetId: string; platform: Platform; position: number; attempt?: number };');
    expect(src("lib/queue/handlers.ts")).toContain('case "THREAD_PART":');
    expect(src("lib/queue/handlers.ts")).toContain("if (!threaded && status === \"published\" && t.firstComment?.trim()");
    expect(src("lib/queue/sweeper.ts")).toContain("m.sweepThreadParts()");
    expect(src("app/api/cron/sweep/route.ts")).toContain("m.sweepThreadParts(now.getTime())");
    expect(src("lib/social/types.ts")).toContain("findReply?(account: AccountContext, replyToId: string, text: string): Promise<string | null>;");
  });

  test("the editor shows the thread only with the switch on, on Threads; the admin card holds the switch", () => {
    const deck = src("components/create/PlatformDeck.tsx");
    expect(deck).toContain("{threadChains && supportsThread(pl) && (");
    expect(src("components/create/FormatComposer.tsx")).toContain('{threadChains && on.includes("threads") && <div className="mt-3"><ThreadParts');
    // R1464 added the auto-replies gate to the same provider.
    expect(src("app/(studio)/layout.tsx")).toContain("<FeaturesProvider value={{ threadChains: !!r3?.threadChains, linkedinPdf: !!r3?.linkedinPdf, recycling: !!r3?.recycling, autoReplies, editor: editorTab, live: liveTab }}>"); // R1479 added the Live tab gate, R1562 the Editor's
    expect(src("app/admin/(panel)/platforms/page.tsx")).toContain("<Release3Card initial={r3} />");
    const parts = src("components/create/ThreadParts.tsx");
    expect(parts).not.toMatch(/<button/);
    for (const a of ["Move part ${n} up", "Move part ${n} down", "Remove part ${n}"]) expect(parts).toContain(`aria-label={\`${a}\`}`);
    expect(parts).toContain("Add a post to the thread");
    expect(src("app/api/posts/[id]/thread/retry/route.ts")).toContain('featureOn("threadChains")');
  });

  test("lists say how the thread went and offer Try the rest again; the inbox leaves our own parts out", () => {
    expect(src("components/posts/PostSheet.tsx")).toContain("Try the rest again");
    expect(src("components/posts/PostSheet.tsx")).toContain("/thread/retry");
    expect(src("components/create/PublishingView.tsx")).toContain("!!threadState(t)?.waiting");
    // R1446 review: every part we sent, the first one too (without a first reply part 1 is not the first reply).
    expect(src("lib/inbox.ts")).toContain("position: { gte: 1 }, platformPostId: { not: null }");
    expect(src("components/posts/PostSheet.tsx")).toContain('tl?.tone === "bad" || tl?.paused');
  });

  test("the public API and MCP take a thread and show it", () => {
    expect(src("lib/api-v1-schemas.ts")).toContain("thread: z.array(z.string().max(1000)).max(9).optional()");
    expect(src("lib/mcp/tools.ts")).toContain("thread: z.array(z.string().max(1000)).max(9).optional()");
    expect(src("lib/api-v1-core.ts")).toContain("thread: parseThread(t.thread),");
    expect(src("lib/openapi.ts")).toContain("Threads only: the replies after the first reply");
  });
});
