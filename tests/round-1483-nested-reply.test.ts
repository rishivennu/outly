/**
 * R1483: on Threads the creator answers any reply under a comment, not only the top-level comment. The server sends a
 * reply only to an id that is in that post's own conversation (and under the given root), read from Threads, so a
 * caller can never aim a reply at another media id. Instagram and Facebook keep answering the top-level comment.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxComment } from "../lib/inbox";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const src = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8").replace(/\r\n/g, "\n");
let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let inboxMod: typeof import("../lib/inbox");
let view: typeof import("../components/inbox/InboxView");
let validation: typeof import("../lib/validation");
let keys: typeof import("../lib/social/keys");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  inboxMod = await import("../lib/inbox");
  view = await import("../components/inbox/InboxView");
  validation = await import("../lib/validation");
  keys = await import("../lib/social/keys");
  await (await import("../lib/settings")).saveConfig("platforms", { threads: { clientId: "th-id-1483", clientSecret: "th-secret-1483" } });
}, 60_000);

const realFetch = globalThis.fetch;
beforeEach(() => keys.loadKeys());
afterEach(() => {
  globalThis.fetch = realFetch;
  keys.__setKeys(undefined);
});

// Post P, top-level "Hello" (T1) from a fan, the owner's answer (O1) under it, the fan's reply (N1) to the owner's answer.
// A second top-level comment T2 has its own reply N2.
const POST = "p1483";
const CONVERSATION = [
  { id: "T1", text: "Hello", username: "a_fan", replied_to: { id: POST } },
  { id: "O1", text: "Thanks!", username: "maya_r", replied_to: { id: "T1" } },
  { id: "N1", text: "You're welcome", username: "a_fan", replied_to: { id: "O1" } },
  { id: "T2", text: "Nice", username: "b_fan", replied_to: { id: POST } },
  { id: "N2", text: "Agreed", username: "c_fan", replied_to: { id: "T2" } },
];
/** A faked graph.threads.net: the conversation of POST, and the create, status and publish calls of a reply. */
function fakeThreads() {
  const sent: string[] = [];
  const asked: string[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const u = new URL(String(input instanceof Request ? input.url : input));
    const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const path = u.pathname.replace("/v1.0/", "");
    if (path.endsWith("/conversation")) {
      asked.push(path.split("/")[0]);
      return j({ data: path.startsWith(`${POST}/`) ? CONVERSATION : [] });
    }
    if (path.endsWith("/threads") && (init.method ?? "GET").toUpperCase() === "POST") {
      sent.push(new URLSearchParams(String(init.body)).get("reply_to_id") ?? "");
      return j({ id: "container1" });
    }
    if (path === "container1") return j({ status: "FINISHED" });
    if (path.endsWith("/threads_publish")) return j({ id: "sent1" });
    return j({ error: "unexpected" }, 404);
  }) as typeof fetch;
  return { sent, asked };
}

let n = 0;
async function fixture() {
  n++;
  const user = await db.user.create({ data: { name: "Nr", email: `r1483-nested-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "threads", platformUserId: `th-real-1483-${n}-${Date.now()}`, username: "@maya_r", accessToken: encrypt("tok"), status: "connected" } });
  const post = await db.post.create({ data: { userId: user.id, status: "published", title: "Scheduled" } });
  const target = await db.postTarget.create({ data: { postId: post.id, platform: "threads", socialAccountId: acct.id, platformStatus: "published", platformPostId: POST, practice: false, publishedAt: new Date() } });
  return { user, acct, target };
}
const refused = (p: Promise<unknown>) => p.then(() => null, (e: { status?: number; message?: string }) => e);

describe("the server only answers a reply in that post's own conversation", () => {
  test("a reply under the comment, with the comment as its root: sent to that reply, nested under it", async () => {
    const f = await fixture();
    const t = fakeThreads();
    const r = await inboxMod.replyToComment(f.user.id, f.target.id, "N1", "Glad you liked it", null, "T1");
    expect(t.asked).toEqual([POST]);
    expect(t.sent).toEqual(["N1"]);
    expect(r).toMatchObject({ id: "sent1", parentId: "N1", accountId: f.acct.id });
  });
  test("the top-level comment, with no root, as before (now checked too)", async () => {
    const f = await fixture();
    const t = fakeThreads();
    await inboxMod.replyToComment(f.user.id, f.target.id, "T1", "Hi!");
    expect(t.sent).toEqual(["T1"]);
  });
  test("any other id, another post's id or the post itself is refused, and nothing is sent", async () => {
    const f = await fixture();
    const t = fakeThreads();
    for (const id of ["someone-elses-media", POST, "X9"]) {
      const e = await refused(inboxMod.replyToComment(f.user.id, f.target.id, id, "spam"));
      expect(e?.status).toBe(404);
    }
    expect(t.sent).toEqual([]);
  });
  test("a reply under another comment than the root given is refused; a root that is a reply is refused", async () => {
    const f = await fixture();
    const t = fakeThreads();
    expect((await refused(inboxMod.replyToComment(f.user.id, f.target.id, "N2", "x", null, "T1")))?.status).toBe(404);
    expect((await refused(inboxMod.replyToComment(f.user.id, f.target.id, "N1", "x", null, "O1")))?.status).toBe(404);
    expect(t.sent).toEqual([]);
  });
  test("a post on the account outside Outlly (a:<account>:<media>) is checked against that media's conversation", async () => {
    const f = await fixture();
    const t = fakeThreads();
    const own = inboxMod.accountTargetId(f.acct.id, POST);
    expect((await inboxMod.replyToComment(f.user.id, own, "N1", "ok", null, "T1")).parentId).toBe("N1");
    expect((await refused(inboxMod.replyToComment(f.user.id, inboxMod.accountTargetId(f.acct.id, "other-media"), "N1", "x", null, "T1")))?.status).toBe(404);
    expect(t.asked).toEqual([POST, "other-media"]);
    expect(t.sent).toEqual(["N1"]);
  });
  test("the reply route passes the root through and marks the top-level comment read", () => {
    const route = src("app/api/inbox/reply/route.ts");
    expect(route).toContain("body.text, user.scope, body.rootId ?? null, body.accountId ?? null)");
    expect(route).toContain("itemId: body.rootId ?? body.commentId");
    const ok = { targetId: "c" + "a".repeat(24), commentId: "N1", text: "hi" };
    expect(validation.inboxReplySchema.parse({ ...ok, rootId: "T1" }).rootId).toBe("T1");
    expect(validation.inboxReplySchema.parse(ok).rootId).toBeUndefined();
    expect(validation.inboxReplySchema.safeParse({ ...ok, rootId: "" }).success).toBe(false);
  });
});

describe("a conversation that can't be checked is a 502 to try again, never a false 404", () => {
  /** conversation: "fail" answers 500, "timeout" throws like AbortSignal.timeout, "endless" always has another page. */
  function threadsThat(conversation: "fail" | "timeout" | "endless") {
    const sent: string[] = [];
    let pages = 0;
    globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const u = new URL(String(input instanceof Request ? input.url : input));
      const j = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (u.pathname.endsWith("/conversation")) {
        pages++;
        if (conversation === "fail") return j({ error: { message: "secret platform words", code: 1 } }, 500);
        if (conversation === "timeout") throw new DOMException("The operation timed out.", "TimeoutError");
        return j({ data: [{ id: `R${pages}`, username: "x", replied_to: { id: POST } }], paging: { next: "https://next", cursors: { after: `cur${pages}` } } });
      }
      if ((init.method ?? "GET").toUpperCase() === "POST") sent.push(u.pathname);
      return j({ error: "unexpected" }, 404);
    }) as typeof fetch;
    return { sent, pages: () => pages };
  }
  for (const mode of ["fail", "timeout"] as const)
    test(`the read ${mode === "fail" ? "fails" : "times out"}: 502 in plain words, nothing sent`, async () => {
      const f = await fixture();
      const t = threadsThat(mode);
      const e = await refused(inboxMod.replyToComment(f.user.id, f.target.id, "N1", "x", null, "T1"));
      expect(e).toMatchObject({ status: 502, message: inboxMod.CONVERSATION_UNCHECKED });
      expect(e?.message).not.toContain("secret");
      expect(t.sent).toEqual([]);
    });
  test("not found in a conversation cut at the page cap: 502, not 404", async () => {
    const f = await fixture();
    const t = threadsThat("endless");
    const e = await refused(inboxMod.replyToComment(f.user.id, f.target.id, "N1", "x", null, "T1"));
    expect(e).toMatchObject({ status: 502, message: inboxMod.CONVERSATION_UNCHECKED });
    expect(t.pages()).toBe(10);
    expect(t.sent).toEqual([]);
  });
  test("each page is read with a 12 s timeout, up to 10 pages of 50 (500 replies)", async () => {
    const th = src("lib/social/threads.ts");
    expect(th).toMatch(/threadsConversationRead[\s\S]*AbortSignal\.timeout\(12_000\)/);
    expect(th).toContain("limit=50");
    const { COMMENT_PAGES } = await import("../lib/social/paging");
    expect(COMMENT_PAGES.threads).toEqual({ maxPages: 10, maxItems: 500 });
  });
});

describe("Instagram, YouTube and Facebook replies skip the check (a deliberate bypass)", () => {
  for (const platform of ["instagram", "youtube", "facebook"] as const)
    test(`${platform}: sent as before, with no conversation read`, async () => {
      keys.__setKeys({ [platform]: { clientId: `${platform}-1483`, clientSecret: "s", ...(platform === "facebook" ? { comments: true } : {}) } } as never);
      const user = await db.user.create({ data: { name: "Bp", email: `r1483-bypass-${platform}-${Date.now()}@test.dev`, passwordHash: "x" } });
      const acct = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `${platform}-real-1483-${Date.now()}`, username: "maya_r", accessToken: encrypt("tok"), status: "connected" } });
      const post = await db.post.create({ data: { userId: user.id, status: "published", title: "Bypass" } });
      const target = await db.postTarget.create({ data: { postId: post.id, platform, socialAccountId: acct.id, platformStatus: "published", platformPostId: `m-${platform}`, practice: false, publishedAt: new Date() } });
      const cls = platform === "instagram" ? (await import("../lib/social/instagram")).InstagramPublisher : platform === "youtube" ? (await import("../lib/social/youtube")).YouTubePublisher : (await import("../lib/social/facebook")).FacebookPublisher;
      const list = spyOn(cls.prototype, "listComments");
      const send = spyOn(cls.prototype, "replyToComment").mockResolvedValue({ id: "sent", text: "hi", authorName: "maya_r", createdAt: new Date().toISOString(), parentId: "c1" });
      const calls: string[] = [];
      globalThis.fetch = (async (input: unknown) => {
        calls.push(String(input instanceof Request ? input.url : input));
        return new Response("{}", { status: 500 });
      }) as typeof fetch;
      try {
        const r = await inboxMod.replyToComment(user.id, target.id, "c1", "hi", null, "c0");
        expect(r).toMatchObject({ id: "sent", accountId: acct.id });
        expect(send).toHaveBeenCalledTimes(1);
        expect(list).not.toHaveBeenCalled();
        expect(calls.filter((u) => /conversation|comments/.test(u))).toEqual([]);
      } finally {
        list.mockRestore();
        send.mockRestore();
      }
    });
});

describe("the reply box", () => {
  const c = (o: Partial<InboxComment> = {}) => ({ id: "T1", authorName: "@a_fan", targetId: "t1", platform: "threads", canReply: true, owner: ["@maya_r"], replies: [], ...o }) as unknown as InboxComment;
  const r = (authorName: string, id = "N1") => ({ id, authorName, parentId: "O1" }) as unknown as InboxComment;
  test("a reply by someone else on Threads gets Reply; the owner's own, Instagram and Facebook do not", () => {
    const mine = new Set<string>();
    expect(view.canAnswerReply(c(), r("@a_fan"), mine)).toBe(true);
    expect(view.canAnswerReply(c(), r("@Maya_R"), mine)).toBe(false);
    expect(view.canAnswerReply(c({ platform: "instagram" }), r("@a_fan"), mine)).toBe(false);
    expect(view.canAnswerReply(c({ platform: "facebook" }), r("A Fan"), mine)).toBe(false);
    expect(view.canAnswerReply(c({ canReply: false }), r("@a_fan"), mine)).toBe(false);
  });
  test("it sends the chosen reply with the comment as root, or the comment itself after Cancel", () => {
    expect(view.replyBody(c(), r("@a_fan"), "hi")).toEqual({ targetId: "t1", commentId: "N1", rootId: "T1", text: "hi" });
    expect(view.replyBody(c(), null, "hi")).toEqual({ targetId: "t1", commentId: "T1", text: "hi" });
  });
  test("the pane: a 44px Reply with a label, Replying to with a 44px cancel, and the box names who it answers", () => {
    const v = src("components/inbox/InboxView.tsx");
    expect(v).toContain("aria-label={`Reply to ${r.authorName}'s reply`} className={actBtn}");
    expect(v).toContain("Replying to <span className=\"font-medium\">{to.authorName}</span>");
    expect(v).toContain("aria-label={`Cancel, reply to ${comment.authorName}'s comment instead`} className=\"grid h-11 w-11");
    expect(v).toContain("aria-label={`Reply to ${(to ?? comment).authorName}`}");
    expect(v).toContain("json: { ...replyBody(comment, to, text.trim()), accountId: comment.accountId }");
  });
});
