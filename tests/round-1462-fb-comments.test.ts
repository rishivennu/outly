/**
 * R1462: Facebook Page comments in the inbox, behind an admin switch (off by default, Meta must approve
 * pages_read_user_content and pages_manage_engagement first). While off only a super admin's own studio reads them.
 * Covers the scopes, the switch and the super-admin path, the Graph request shapes, the inbox, replies, moderation,
 * the notice gate, the admin save and the admin card.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import type { AccountContext } from "../lib/social/types";

type Jar = Map<string, { value: string; opts: Record<string, unknown> }>;
const g = globalThis as unknown as { __r1462Admin?: unknown; __testCookieJar?: Jar; __cfg?: Map<string, unknown> };
// Run-wide mock: falls through to the real getAdmin unless this file's flag is set (cleared in afterAll).
const realAdminAuth = await import("../lib/admin/auth");
const realGetAdmin = realAdminAuth.getAdmin;
mock.module("../lib/admin/auth", () => ({ ...realAdminAuth, getAdmin: async () => (g.__r1462Admin !== undefined ? g.__r1462Admin : realGetAdmin()) }));
const jar: Jar = (g.__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const src = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8").replace(/\r\n/g, "\n");
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
type Call = { url: string; method: string; body: Record<string, string> | null };
function mockFetch(handler: (c: Call) => Response) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : typeof init.body === "string" ? Object.fromEntries(new URLSearchParams(init.body)) : null;
    const c = { url, method: (init.method ?? "GET").toUpperCase(), body };
    calls.push(c);
    return handler(c);
  }) as typeof fetch;
  return calls;
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const GRAPH = "https://graph.facebook.com/v21.0";

let keys: typeof import("../lib/social/keys");
let fb: typeof import("../lib/social/facebook");
let mod: typeof import("../lib/inbox-moderate");
let inboxMod: typeof import("../lib/inbox");
let events: typeof import("../lib/notify-events");
let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;

beforeAll(async () => {
  keys = await import("../lib/social/keys");
  fb = await import("../lib/social/facebook");
  mod = await import("../lib/inbox-moderate");
  inboxMod = await import("../lib/inbox");
  events = await import("../lib/notify-events");
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
}, 60_000);
beforeEach(() => jar.clear());
afterAll(() => {
  g.__r1462Admin = undefined;
  keys.__setKeys(undefined);
  jar.clear();
});

const on = (comments?: boolean) => keys.__setKeys({ facebook: { clientId: "fb-1462", clientSecret: "s", ...(comments === undefined ? {} : { comments }) } } as never);
const scopeOf = (url: string) => (new URL(url).searchParams.get("scope") ?? "").split(",");
const acct = (accessToken = "tok") => ({ id: "acc1", platformUserId: "page1", username: "Maya's Page", accessToken }) as AccountContext;

let n = 0;
async function fixture(opts: { real?: boolean; superAdmin?: boolean } = {}) {
  n++;
  const email = `r1462-${n}-${Date.now()}@test.dev`;
  const user = await db.user.create({ data: { name: "Fb", email, passwordHash: "x", ...(opts.superAdmin ? { emailVerifiedAt: new Date(), emailVerifiedFor: email } : {}) } });
  if (opts.superAdmin) await db.adminUser.create({ data: { login: email, name: "R1462 super", role: "super", passwordHash: `x-${n}` } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1462/${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: "published", title: "Shot in Goa" } });
  const account = await db.socialAccount.create({
    data: { userId: user.id, platform: "facebook", platformUserId: opts.real ? `fbpage-real-${n}` : `mock-facebook-r1462-${n}`, username: "Maya's Page", accessToken: encrypt("tok"), status: "connected" },
  });
  const target = await db.postTarget.create({ data: { postId: post.id, platform: "facebook", socialAccountId: account.id, platformStatus: "published", platformPostId: `r1462vid-${n}`, practice: !opts.real, publishedAt: new Date() } });
  return { user, acct: account, target };
}
const COMMENT_PLATFORMS_SRC = src("lib/inbox-state.ts");
const fbComment = (id: string, extra: Record<string, unknown> = {}) => ({ id, message: `hi ${id}`, from: { id: "p1", name: "Priya" }, created_time: "2026-12-01T10:00:00+0000", like_count: 2, ...extra });

describe("scopes and the switch", () => {
  test("the comment pair is asked only when the switch or the caller says so", () => {
    expect(fb.FB_COMMENT_SCOPES).toBe("pages_read_user_content,pages_manage_engagement");
    expect(fb.facebookScopes(true)).toBe(fb.FACEBOOK_SCOPES);
    expect(fb.facebookScopes(false)).not.toContain("pages_messaging");
    expect(fb.facebookScopes(true, true).split(",")).toEqual([...fb.FACEBOOK_SCOPES.split(","), "pages_read_user_content", "pages_manage_engagement"]);
    expect(fb.facebookScopes(false, true)).toMatch(/pages_manage_posts,pages_read_user_content,pages_manage_engagement$/); // R1481: publish_video and read_insights left the base
  });
  test("unset and false are off; true is on", () => {
    on();
    expect(keys.fbCommentsOn()).toBe(false);
    on(false);
    expect(keys.fbCommentsOn()).toBe(false);
    on(true);
    expect(keys.fbCommentsOn()).toBe(true);
  });
  test("connect asks every creator while on, and only a caller passing comments while off", async () => {
    on(true);
    expect(scopeOf((await new fb.FacebookPublisher().connect("https://x.test/cb")).url)).toContain("pages_read_user_content");
    on(false);
    const off = scopeOf((await new fb.FacebookPublisher().connect("https://x.test/cb")).url);
    expect(off).not.toContain("pages_read_user_content");
    expect(off).not.toContain("pages_manage_engagement");
    const asked = scopeOf((await new fb.FacebookPublisher().connect("https://x.test/cb", { comments: true })).url);
    expect(asked.filter((s) => s === "pages_manage_engagement")).toHaveLength(1);
  });
  test("fbCommentsUsable: on for everyone, off for all but a proven super admin's own studio", async () => {
    on(false);
    const plain = await fixture();
    const boss = await fixture({ superAdmin: true });
    expect(await keys.fbCommentsUsable(plain.user.id)).toBe(false);
    expect(await keys.fbCommentsUsable(boss.user.id)).toBe(true);
    expect(await keys.fbCommentsUsable(null)).toBe(false);
    on(true);
    expect(await keys.fbCommentsUsable(plain.user.id)).toBe(true);
    expect(await keys.fbCommentsUsable(null)).toBe(true);
  });
});

describe("Graph request shapes", () => {
  test("facebookComments asks for top-level comments newest first, follows the cursor and keeps replies", async () => {
    const calls = mockFetch((c) =>
      new URL(c.url).searchParams.get("after")
        ? json({ data: [fbComment("c3")] })
        : json({ data: [fbComment("c1", { comments: { data: [fbComment("r1")] } }), fbComment("c2", { from: undefined, is_hidden: true })], paging: { next: "x", cursors: { after: "CUR" } } }),
    );
    const out = await fb.facebookComments("vid 1", "t k");
    expect(calls).toHaveLength(2);
    const u = new URL(calls[0].url);
    expect(u.origin + u.pathname).toBe(`${GRAPH}/vid%201/comments`);
    expect(Object.fromEntries(["filter", "order", "limit", "access_token"].map((k) => [k, u.searchParams.get(k)]))).toEqual({ filter: "toplevel", order: "reverse_chronological", limit: "50", access_token: "t k" });
    expect(u.searchParams.get("fields")).toBe(fb.FB_COMMENT_FIELDS);
    expect(new URL(calls[1].url).searchParams.get("after")).toBe("CUR");
    expect(out.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
    expect(out[0].replies?.map((r) => [r.id, r.parentId])).toEqual([["r1", "c1"]]);
    expect(out[0]).toMatchObject({ text: "hi c1", authorName: "Priya", likeCount: 2, parentId: null });
    expect(out[1]).toMatchObject({ authorName: "Someone on Facebook", hidden: true });
  });
  test("a refused read is a PublisherError, never an empty list", async () => {
    mockFetch(() => json({ error: { message: "x", type: "OAuthException", code: 10 } }, 403));
    // Graph answers a missing permission as an OAuthException, which Outlly reads as "sign in again".
    await expect(fb.facebookComments("v", "t")).rejects.toMatchObject({ code: "AUTH_EXPIRED" });
  });
  test("the publisher lists and answers: POST /{comment}/comments with the message and the Page token", async () => {
    const calls = mockFetch((c) => (c.method === "POST" ? json({ id: "rep9" }) : json({ data: [fbComment("c1")] })));
    const p = new fb.FacebookPublisher();
    expect((await p.listComments!({ platformPostId: "v1" }, acct())).map((c) => c.id)).toEqual(["c1"]);
    const r = await p.replyToComment!(acct("pt"), "c1", "Thank you!");
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe(`${GRAPH}/c1/comments`);
    expect(post.body).toEqual({ message: "Thank you!", access_token: "pt" });
    expect(r).toMatchObject({ id: "rep9", text: "Thank you!", authorName: "Maya's Page", parentId: "c1" });
  });
  test("an answer to a reply goes under its top-level comment; a lookup that fails keeps the id it was given", async () => {
    const calls = mockFetch((c) => (c.method === "POST" ? json({ id: "rep2" }) : c.url.includes("/r1?") ? json({ id: "r1", parent: { id: "c1" } }) : json({ error: { code: 100 } }, 400)));
    const p = new fb.FacebookPublisher();
    expect(await p.replyToComment!(acct(), "r1", "Yes!")).toMatchObject({ id: "rep2", parentId: "c1" });
    expect(calls.find((c) => c.method === "POST")!.url).toBe(`${GRAPH}/c1/comments`);
    expect(new URL(calls[0].url).searchParams.get("fields")).toBe("parent{id}");
    expect(await fb.facebookTopComment("c9", "tok")).toBe("c9");
  });
  test("moderation: hide and unhide post is_hidden, delete is a DELETE with the token in the query", async () => {
    expect(mod.moderationFor("facebook", false)).toEqual({ canHide: true, canDelete: true });
    expect(mod.moderationFor("facebook", true)).toEqual({ canHide: true, canDelete: true });
    const calls = mockFetch(() => json({ success: true }));
    await mod.moderateOnPlatform("facebook", acct(), "c1", "hide");
    await mod.moderateOnPlatform("facebook", acct(), "c1", "unhide");
    await mod.moderateOnPlatform("facebook", acct("t k"), "c1", "delete");
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["POST", `${GRAPH}/c1`, { is_hidden: "true", access_token: "tok" }],
      ["POST", `${GRAPH}/c1`, { is_hidden: "false", access_token: "tok" }],
      ["DELETE", `${GRAPH}/c1?access_token=t%20k`, null],
    ]);
  });
});

describe("the inbox", () => {
  const graph = (c: Call) => {
    if (c.url.includes("/published_posts")) return json({ data: [] });
    if (c.url.includes("/comments")) return json({ data: [fbComment("fc1"), fbComment("fc2")] });
    return json({});
  };
  test("switch off: a real Page's comments are not read, not a chip and not an error", async () => {
    on(false);
    const f = await fixture({ real: true });
    const calls = mockFetch(graph);
    const out = await inboxMod.inbox(f.user.id);
    expect(out.comments.filter((c) => c.platform === "facebook")).toEqual([]);
    expect(out.platforms).toEqual([]);
    expect(out.errors).toEqual([]);
    expect(calls.filter((c) => c.url.startsWith("https://graph.facebook.com"))).toEqual([]);
  });
  test("switch on: the Page's comments show, can be answered and moderated, and Facebook is a chip", async () => {
    on(true);
    const f = await fixture({ real: true });
    mockFetch(graph);
    const out = await inboxMod.inbox(f.user.id);
    const mine = out.comments.filter((c) => c.platform === "facebook");
    expect(mine.map((c) => c.id).sort()).toEqual(["fc1", "fc2"]);
    expect(mine[0]).toMatchObject({ canReply: true, canHide: true, canDelete: true, practice: false, targetId: f.target.id });
    expect(out.platforms).toContain("facebook");
  });
  test("a super admin's own studio reads them while the switch is off", async () => {
    on(false);
    const f = await fixture({ real: true, superAdmin: true });
    mockFetch(graph);
    expect((await inboxMod.inbox(f.user.id)).comments.filter((c) => c.platform === "facebook")).toHaveLength(2);
  });
  test("comments on Page posts made outside Outlly come in too, minus the ones Outlly tracks (by id or attachment)", async () => {
    on(true);
    const f = await fixture({ real: true });
    await db.postTarget.update({ where: { id: f.target.id }, data: { platformStatus: "failed" } });
    const calls = mockFetch((c) => {
      if (c.url.includes("/published_posts"))
        return json({
          data: [
            { id: "page_1", message: "Sunset in Goa\nmore", permalink_url: "https://www.facebook.com/p/1", full_picture: "https://scontent.test/1.jpg", comments: { summary: { total_count: 1 } } },
            { id: "page_quiet", comments: { summary: { total_count: 0 } } },
          ],
        });
      return json({ data: [fbComment("oc1")] });
    });
    const out = await inboxMod.inbox(f.user.id);
    const own = out.comments.filter((c) => c.platform === "facebook");
    expect(own.map((c) => [c.id, c.postTitle, c.targetId])).toEqual([["oc1", "Sunset in Goa", `a:${f.acct.id}:page_1`]]);
    expect(own[0].media).toMatchObject({ kind: "image", thumbnailUrl: "https://scontent.test/1.jpg" });
    expect(calls.some((c) => c.url.includes("/page_quiet/comments"))).toBe(false);
    const posts = new URL(calls.find((c) => c.url.includes("/published_posts"))!.url);
    expect(posts.pathname).toBe(`/v21.0/${f.acct.platformUserId}/published_posts`);
    expect(posts.searchParams.get("fields")).toContain("attachments{target{id}}");
  });
  test("a comment already shown under its Outlly post is not shown again under a Page post with another id", async () => {
    on(true);
    const f = await fixture({ real: true });
    mockFetch((c) => {
      if (c.url.includes("/published_posts")) return json({ data: [{ id: `${f.acct.platformUserId}_998`, message: "Reel", comments: { summary: { total_count: 2 } } }] });
      if (c.url.includes(`/${f.target.platformPostId}/comments`)) return json({ data: [fbComment("same1")] });
      return json({ data: [fbComment("same1"), fbComment("only2")] });
    });
    const out = await inboxMod.inbox(f.user.id);
    const ids = out.comments.filter((c) => c.platform === "facebook").map((c) => [c.id, c.targetId]);
    expect(ids).toContainEqual(["same1", f.target.id]);
    expect(ids).toContainEqual(["only2", `a:${f.acct.id}:${f.acct.platformUserId}_998`]);
    expect(ids.filter(([id]) => id === "same1")).toHaveLength(1);
  });
  test("a Page post tracked as {page}_{post}, or as a video inside a subattachment, is skipped", async () => {
    const lc = await import("../lib/live/comments");
    const calls = mockFetch((c) =>
      c.url.includes("/published_posts")
        ? json({ data: [
            { id: "pg_111", comments: { summary: { total_count: 3 } } },
            { id: "pg_222", attachments: { data: [{ subattachments: { data: [{ target: { id: "vid7" } }] } }] }, comments: { summary: { total_count: 3 } } },
            { id: "pg_333", comments: { summary: { total_count: 3 } } },
          ] })
        : json({ data: [fbComment("k")] }),
    );
    const threads = await lc.facebookThreads(acct(), new Set(["111", "vid7"]));
    expect(threads.map((t) => t.mediaId)).toEqual(["pg_333"]);
    expect(calls.filter((c) => c.url.includes("/comments?")).length).toBe(1);
  });
  test("one post Graph refuses does not hide the others; a refused token still surfaces", async () => {
    const lc = await import("../lib/live/comments");
    const list = { data: [{ id: "p_1", comments: { summary: { total_count: 1 } } }, { id: "p_2", comments: { summary: { total_count: 1 } } }] };
    mockFetch((c) => (c.url.includes("/published_posts") ? json(list) : c.url.includes("/p_1/") ? json({ error: { message: "gone", code: 100 } }, 400) : json({ data: [fbComment("ok")] })));
    expect((await lc.facebookThreads(acct(), new Set())).map((t) => t.mediaId)).toEqual(["p_2"]);
    mockFetch((c) => (c.url.includes("/published_posts") ? json(list) : c.url.includes("/p_1/") ? json({ error: { message: "x", type: "OAuthException", code: 190 } }, 400) : json({ data: [fbComment("ok")] })));
    await expect(lc.facebookThreads(acct(), new Set())).rejects.toMatchObject({ code: "AUTH_EXPIRED" });
    mockFetch((c) => (c.url.includes("/published_posts") ? json(list) : json({ error: { message: "down", code: 2 } }, 500)));
    await expect(lc.facebookThreads(acct(), new Set())).rejects.toBeDefined();
  });
  test("a missing permission is reported with a reconnect hint, never as an empty thread", async () => {
    on(true);
    const f = await fixture({ real: true });
    mockFetch((c) => (c.url.includes("/published_posts") ? json({ data: [] }) : json({ error: { message: "x", type: "OAuthException", code: 10 } }, 403)));
    const out = await inboxMod.inbox(f.user.id);
    expect(out.errors).toHaveLength(1);
    expect(out.errors[0]).toMatchObject({ platform: "facebook", code: "AUTH_EXPIRED", hint: inboxMod.FB_COMMENTS_HINT });
  });
  test("switching off again stops a cached read from showing (the gate comes before the cache)", async () => {
    on(true);
    const f = await fixture({ real: true });
    mockFetch(graph);
    expect((await inboxMod.inbox(f.user.id)).comments.filter((c) => c.platform === "facebook").length).toBeGreaterThan(0);
    on(false);
    const calls = mockFetch(graph);
    expect((await inboxMod.inbox(f.user.id)).comments.filter((c) => c.platform === "facebook")).toEqual([]);
    expect(calls.filter((c) => c.url.startsWith("https://graph.facebook.com"))).toEqual([]);
  });
  test("the agent's comment tools still leave Facebook out", () => {
    expect((COMMENT_PLATFORMS_SRC.match(/COMMENT_PLATFORMS = \[([^\]]*)\]/)?.[1] ?? "")).not.toContain("facebook");
  });
  test("a practice Page always rehearses with sample comments", async () => {
    on(false);
    const f = await fixture();
    const out = await inboxMod.inbox(f.user.id);
    expect(out.comments.filter((c) => c.platform === "facebook").length).toBeGreaterThan(0);
    expect(inboxMod.fbReadable("facebook", true, false)).toBe(true);
    expect(inboxMod.fbReadable("facebook", false, false)).toBe(false);
    expect(inboxMod.fbReadable("instagram", false, false)).toBe(true);
  });
  test("switch off: answering, hiding or deleting on a real Page is refused before any call", async () => {
    on(false);
    const f = await fixture({ real: true });
    const calls = mockFetch(() => json({ id: "x", success: true }));
    const words = { status: 409, message: "Facebook comments aren't open in Outlly yet. Answer this one on Facebook." };
    await expect(inboxMod.replyToComment(f.user.id, f.target.id, "c1", "hi")).rejects.toMatchObject(words);
    await expect(inboxMod.replyToComment(f.user.id, `a:${f.acct.id}:page_1`, "c1", "hi")).rejects.toMatchObject(words);
    await expect(inboxMod.moderateComment(f.user.id, f.target.id, "c1", "hide")).rejects.toMatchObject(words);
    expect(calls).toEqual([]);
  });
  test("switch on: a reply and a hide reach Graph", async () => {
    on(true);
    const f = await fixture({ real: true });
    const calls = mockFetch(() => json({ id: "rep1", success: true }));
    expect(await inboxMod.replyToComment(f.user.id, f.target.id, "c1", "Thanks")).toMatchObject({ id: "rep1", practice: false, accountId: f.acct.id });
    expect(await inboxMod.moderateComment(f.user.id, f.target.id, "c1", "hide")).toMatchObject({ platform: "facebook", practice: false });
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual([`${GRAPH}/c1/comments`, `${GRAPH}/c1`]);
  });
});

describe("notices", () => {
  const ev = (f: { acct: { id: string } }, commentId: string) => ({ accountId: f.acct.id, platform: "facebook", commentId, replyTo: commentId, mediaId: "m1", targetId: `a:${f.acct.id}:m1`, postTitle: "Goa", from: "Priya", text: "Love it" });
  test("off: no notice (the inbox couldn't open it); on: one notice that opens the comment", async () => {
    on(false);
    const a = await fixture({ real: true });
    await events.noticeNewComment(a.user.id, ev(a, "fbn1"));
    expect(await db.notice.count({ where: { userId: a.user.id } })).toBe(0);
    on(true);
    const b = await fixture({ real: true });
    await events.noticeNewComment(b.user.id, ev(b, "fbn2"));
    const row = await db.notice.findFirstOrThrow({ where: { userId: b.user.id, kind: "new_comment" } });
    expect(row.href).toBe(`/inbox?comment=fbn2&target=${encodeURIComponent(`a:${b.acct.id}:m1`)}`);
  });
});

describe("wiring and copy", () => {
  test("the connect route asks a super admin for the comment scopes while the switch is off", () => {
    const route = src("app/api/accounts/[platform]/connect/route.ts");
    expect(route).toContain('const comments = params.platform === "facebook" && !fbCommentsOn() && (await getAdmin())?.role === "super";');
    expect(route).toContain("...(comments ? { comments: true } : {})");
  });
  test("the admin card has the switch, off by default, saves it for Facebook only, and the scopes line follows it", () => {
    const form = src("components/admin/PlatformKeysForm.tsx");
    expect(form).toContain("useState(saved.comments === true)");
    expect(form).toContain('<Switch on={comments} onChange={setComments} label="Show Page comments in the inbox" describedBy="facebook-comments-hint" />');
    expect(form).toContain("...(fb ? { comments } : {})");
    expect(form).toContain("`${baseScopes}, pages_read_user_content, pages_manage_engagement`");
  });
  test("new copy has no dashes", () => {
    const words = [inboxMod.FB_COMMENTS_HINT, "Facebook comments aren't open in Outlly yet. Answer this one on Facebook."];
    const form = src("components/admin/PlatformKeysForm.tsx");
    const card = form.slice(form.indexOf("Show Page comments in the inbox") - 400, form.indexOf("reconnect Facebook once.") + 30);
    for (const w of [...words, card]) expect(w).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("admin save", () => {
  let readConfig: typeof import("../lib/settings").readConfig;
  let PUT: typeof import("../app/api/admin/platforms/route").PUT;
  let before: { value: string } | null = null;
  const start = new Date();
  const put = async (body: Record<string, unknown>) => {
    const res = await PUT(
      new NextRequest("http://localhost/api/admin/platforms", { method: "PUT", headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" }, body: JSON.stringify(body) }),
      { params: Promise.resolve({}) } as never,
    );
    expect(res.status).toBe(200);
    return (await readConfig("platforms")) as Record<string, { comments?: boolean }>;
  };
  beforeAll(async () => {
    g.__r1462Admin = { id: "adm-r1462", name: "R1462 admin", login: "r1462", role: "super" };
    readConfig = (await import("../lib/settings")).readConfig;
    PUT = (await import("../app/api/admin/platforms/route")).PUT;
    before = await db.setting.findUnique({ where: { key: "platforms" } });
  });
  afterAll(async () => {
    if (before) await db.setting.update({ where: { key: "platforms" }, data: { value: before.value } });
    else await db.setting.deleteMany({ where: { key: "platforms" } });
    g.__cfg?.delete("platforms");
    const ev = await db.adminEvent.findMany({ where: { href: "/admin/platforms", title: { contains: "R1462 admin" }, createdAt: { gte: start } } });
    expect(ev.some((e) => /Page comments on/.test(e.body ?? ""))).toBe(true);
    await db.adminEvent.deleteMany({ where: { id: { in: ev.map((e) => e.id) } } });
  });
  test("saving Facebook stores the switch and the live snapshot follows", async () => {
    expect((await put({ platform: "facebook", clientId: "fb-r1462", clientSecret: "sec", comments: true })).facebook.comments).toBe(true);
    expect(keys.fbCommentsOn()).toBe(true);
  });
  test("an Instagram save never stores comments; a Facebook save without it keeps it; false turns it off", async () => {
    expect((await put({ platform: "instagram", clientId: "ig-r1462", comments: true })).instagram.comments).toBeUndefined();
    expect((await put({ platform: "facebook", clientId: "fb-r1462" })).facebook.comments).toBe(true);
    expect((await put({ platform: "facebook", clientId: "fb-r1462", comments: false })).facebook.comments).toBe(false);
    expect(keys.fbCommentsOn()).toBe(false);
  });
});
