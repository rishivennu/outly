/**
 * R1423: comment moderation in the inbox. Hide, unhide and delete on the platform (lib/inbox-moderate.ts), the
 * owner-checked route (POST /api/inbox/moderate), the stored state merged into the inbox, and the UI helpers.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import type { AccountContext } from "../lib/social/types";

const jar: Map<string, { value: string; opts: Record<string, unknown> }> = ((globalThis as { __testCookieJar?: Map<string, { value: string; opts: Record<string, unknown> }> }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (n: string) => jar.has(n),
  set: (n: string | { name: string; value: string }, v?: string, o?: Record<string, unknown>) => {
    if (typeof n === "object") {
      const { name, value, ...rest } = n as { name: string; value: string };
      jar.set(name, { value, opts: rest });
    } else jar.set(n, { value: v ?? "", opts: o ?? {} });
  },
  delete: (n: string | { name: string }) => jar.delete(typeof n === "object" ? n.name : n),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const src = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8").replace(/\r\n/g, "\n");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Call = { url: string; method: string; body: Record<string, unknown> | string | null; headers: Record<string, string> };
function mockFetch(handler: (c: Call, i: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    let body: Call["body"] = null;
    if (init.body instanceof URLSearchParams) body = Object.fromEntries(init.body);
    else if (typeof init.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    } else if (init.body) body = "<bytes>";
    const c: Call = { url, method: (init.method ?? "GET").toUpperCase(), body, headers: (init.headers ?? {}) as Record<string, string> };
    calls.push(c);
    return handler(c, calls.length - 1);
  }) as typeof fetch;
  return calls;
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const empty = (status = 204) => new Response(null, { status });

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let state: typeof import("../lib/inbox-state");
let inboxMod: typeof import("../lib/inbox");
let mod: typeof import("../lib/inbox-moderate");
let types: typeof import("../lib/social/types");
let yt: typeof import("../lib/social/youtube");
let createSession: typeof import("../lib/auth").createSession;
let memberBlock: typeof import("../lib/team/roles").memberBlock;
let view: typeof import("../components/inbox/InboxView");
let POST: typeof import("../app/api/inbox/moderate/route").POST;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  state = await import("../lib/inbox-state");
  inboxMod = await import("../lib/inbox");
  mod = await import("../lib/inbox-moderate");
  types = await import("../lib/social/types");
  yt = await import("../lib/social/youtube");
  ({ createSession } = await import("../lib/auth"));
  ({ memberBlock } = await import("../lib/team/roles"));
  view = await import("../components/inbox/InboxView");
  ({ POST } = await import("../app/api/inbox/moderate/route"));
}, 60_000);

beforeEach(() => jar.clear());
afterAll(() => jar.clear());

let n = 0;
type P = "instagram" | "threads" | "youtube" | "x";
async function fixture(platform: P = "instagram", real = false) {
  n++;
  const user = await db.user.create({ data: { name: "Mod", email: `r1423-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1423/${n}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: "published", title: "Shot in Goa" } });
  const acct = await db.socialAccount.create({
    data: { userId: user.id, platform, platformUserId: real ? `${platform}-real-${n}` : `mock-${platform}-r1423-${n}`, username: "@maya", accessToken: encrypt("tok"), status: "connected" },
  });
  const target = await db.postTarget.create({ data: { postId: post.id, platform, socialAccountId: acct.id, platformStatus: "published", platformPostId: `r1423media-${n}`, practice: !real, publishedAt: new Date() } });
  return { user, acct, target };
}

const H = { "content-type": "application/json", origin: "http://localhost", host: "localhost" };
const post = (body: unknown) => POST(new NextRequest("http://localhost/api/inbox/moderate", { method: "POST", body: JSON.stringify(body), headers: H }), { params: {} } as never);
const acct = (accessToken = "tok") => ({ id: "acc1", platformUserId: "me1", username: "@me", accessToken }) as AccountContext;
const failure = async (res: Response, what = "x") => types.httpFailure(res, what);

describe("what each platform offers", () => {
  test("Instagram, YouTube and Facebook hide and delete any comment; Threads hides top-level replies only; X offers nothing", () => {
    expect(mod.moderationFor("instagram", false)).toEqual({ canHide: true, canDelete: true });
    expect(mod.moderationFor("instagram", true)).toEqual({ canHide: true, canDelete: true });
    expect(mod.moderationFor("youtube", true)).toEqual({ canHide: true, canDelete: true });
    expect(mod.moderationFor("threads", false)).toEqual({ canHide: true, canDelete: false });
    expect(mod.moderationFor("threads", true)).toEqual({ canHide: false, canDelete: false });
    expect(mod.moderationFor("x", false)).toEqual({ canHide: false, canDelete: false });
    // R1462: a Page hides and deletes comments on its own posts (only reached while Facebook comments are open).
    expect(mod.moderationFor("facebook", false)).toEqual({ canHide: true, canDelete: true });
    expect(mod.canModerate("threads", "delete")).toBe(false);
    expect(mod.canModerate("x", "hide")).toBe(false);
    expect(mod.MOD_ACTIONS).toEqual(["hide", "unhide", "delete"]);
  });
  test("the reason given when an action is not on offer is plain", () => {
    expect(mod.moderationUnavailable("threads", "delete")).toBe("Threads's API doesn't let Outlly delete other people's comments. You can hide it instead.");
    expect(mod.moderationUnavailable("x", "hide")).toMatch(/doesn't let Outlly hide comments\. Open it on X/);
  });
  test("the schema takes a post or account target, a platform comment id and one of the three actions", () => {
    const t = "c" + "a".repeat(24);
    expect(mod.inboxModerateSchema.safeParse({ targetId: t, commentId: "178.9_x-1", action: "hide" }).success).toBe(true);
    expect(mod.inboxModerateSchema.safeParse({ targetId: `a:${t}:vid_1`, commentId: "Ugx1", action: "delete" }).success).toBe(true);
    expect(mod.inboxModerateSchema.safeParse({ targetId: t, commentId: "a/b", action: "hide" }).success).toBe(false);
    expect(mod.inboxModerateSchema.safeParse({ targetId: t, commentId: "c1", action: "like" }).success).toBe(false);
    expect(mod.inboxModerateSchema.safeParse({ targetId: "nope", commentId: "c1", action: "hide" }).success).toBe(false);
  });
});

describe("moderateOnPlatform request shapes", () => {
  test("Instagram hide and unhide post hide=true|false with the token to graph.instagram.com/<comment>", async () => {
    const calls = mockFetch(() => json({ success: true }));
    await mod.moderateOnPlatform("instagram", acct(), "17890", "hide");
    await mod.moderateOnPlatform("instagram", acct(), "17890", "unhide");
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["POST", "https://graph.instagram.com/v21.0/17890"],
      ["POST", "https://graph.instagram.com/v21.0/17890"],
    ]);
    expect(calls[0].body).toEqual({ hide: "true", access_token: "tok" });
    expect(calls[1].body).toEqual({ hide: "false", access_token: "tok" });
  });
  test("Instagram delete is a DELETE on the comment with the token in the query", async () => {
    const calls = mockFetch(() => json({ success: true }));
    await mod.moderateOnPlatform("instagram", acct("t k"), "17890", "delete");
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("DELETE");
    expect(calls[0].url).toBe("https://graph.instagram.com/v21.0/17890?access_token=t%20k");
    expect(calls[0].body).toBeNull();
  });
  test("Threads hide and unhide go to /<reply>/manage_reply", async () => {
    const calls = mockFetch(() => json({ success: true }));
    await mod.moderateOnPlatform("threads", acct(), "1801", "hide");
    await mod.moderateOnPlatform("threads", acct(), "1801", "unhide");
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["POST", "https://graph.threads.net/v1.0/1801/manage_reply", { hide: "true", access_token: "tok" }],
      ["POST", "https://graph.threads.net/v1.0/1801/manage_reply", { hide: "false", access_token: "tok" }],
    ]);
  });
  test("YouTube uses comments.setModerationStatus: hide = heldForReview, unhide = published, delete = rejected", async () => {
    const calls = mockFetch(() => empty());
    for (const a of mod.MOD_ACTIONS) await mod.moderateOnPlatform("youtube", acct("yt"), "Ugx.1", a);
    const statuses = calls.map((c) => new URL(c.url).searchParams.get("moderationStatus"));
    expect(statuses).toEqual(["heldForReview", "published", "rejected"]);
    for (const c of calls) {
      expect(c.method).toBe("POST");
      expect(c.url.startsWith("https://www.googleapis.com/youtube/v3/comments/setModerationStatus?")).toBe(true);
      expect(new URL(c.url).searchParams.get("id")).toBe("Ugx.1");
      expect(c.headers.authorization).toBe("Bearer yt");
      expect(c.body).toBeNull();
    }
  });
  test("an action that isn't offered never reaches the network", async () => {
    const calls = mockFetch(() => json({ success: true }));
    await expect(mod.moderateOnPlatform("threads", acct(), "1", "delete")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(mod.moderateOnPlatform("x", acct(), "1", "hide")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(calls).toHaveLength(0);
  });
  test("a 200 with success:false is a refusal, not a done", async () => {
    mockFetch(() => json({ success: false }));
    await expect(mod.moderateOnPlatform("instagram", acct(), "1", "hide")).rejects.toMatchObject({ code: "UNKNOWN" });
  });
});

describe("platform errors in plain words", () => {
  const meta = (code: number, sub?: number) => json({ error: { message: "x", type: "OAuthException", code, ...(sub ? { error_subcode: sub } : {}), fbtrace_id: "t" } }, 400);
  const run = async (platform: P, res: Response, action: "hide" | "unhide" | "delete" = "hide") => {
    mockFetch(() => res);
    try {
      await mod.moderateOnPlatform(platform, acct(), "c1", action);
    } catch (e) {
      return mod.moderationFailure(e as InstanceType<typeof types.PublisherError>, platform, action);
    }
    throw new Error("expected a failure");
  };
  test("an expired token says reconnect", async () => {
    const a = await run("instagram", meta(190));
    expect([a.status, a.code]).toEqual([409, "NOT_CONNECTED"]);
    expect(a.message).toBe("Instagram signed Outlly out. Reconnect the account, then try again.");
    const b = await run("youtube", json({ error: { code: 401 } }, 401));
    expect(b.code).toBe("NOT_CONNECTED");
  });
  test("a missing permission says which platform and to allow every permission", async () => {
    const a = await run("instagram", meta(10));
    expect([a.status, a.code]).toEqual([403, "FORBIDDEN"]);
    expect(a.message).toMatch(/Instagram isn't letting Outlly hide this comment\. Reconnect Instagram and allow every permission/);
    const b = await run("youtube", json({ error: { code: 403, errors: [{ reason: "insufficientPermissions" }] } }, 403), "delete");
    expect(b.code).toBe("FORBIDDEN");
    expect(b.message).toMatch(/letting Outlly delete this comment/);
  });
  test("a comment that is already gone says so (404, or Meta code 100 subcode 33)", async () => {
    for (const r of [await run("youtube", json({ error: { code: 404 } }, 404)), await run("instagram", meta(100, 33), "delete"), await run("threads", meta(100, 33))]) {
      expect([r.status, r.code]).toEqual([404, "GONE"]);
      expect(r.message).toMatch(/no longer on (YouTube|Instagram|Threads)/);
    }
  });
  test("HTTP 402 means the platform app ran out of API credit, worded like R1407", async () => {
    const r = await run("threads", json({ title: "CreditsDepleted" }, 402));
    expect([r.status, r.code]).toEqual([503, "OUT_OF_CREDITS"]);
    expect(r.message).toBe("Threads paused Outlly: the Threads app behind your connection ran out of API credit. Nothing changed; try again later.");
    const x = mod.moderationFailure(await failure(json({}, 402)), "x", "hide");
    expect(x.message).toMatch(/^X paused Outlly: the X app behind your connection ran out of API credit/);
  });
  test("a rate limit carries the wait", async () => {
    const r = await run("youtube", json({}, 429, { "retry-after": "30" }));
    expect([r.status, r.code]).toEqual([429, "RATE_LIMITED"]);
    expect(r.message).toBe("YouTube asked us to slow down. Try again in 30 seconds.");
    expect(r.extra).toMatchObject({ retryAfter: 30 });
    const m = await run("instagram", meta(4));
    expect(m.code).toBe("RATE_LIMITED");
  });
  test("no answer in time may have gone through, so it never says nothing changed", async () => {
    globalThis.fetch = (async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    }) as unknown as typeof fetch;
    for (const action of ["delete", "hide"] as const) {
      const e = await mod.moderateOnPlatform("instagram", acct(), "c1", action).catch((x) => x);
      expect(e.code).toBe("NETWORK");
      const r = mod.moderationFailure(e, "instagram", action);
      expect([r.status, r.code]).toEqual([504, "UNCONFIRMED"]);
      expect(r.message).toBe("Instagram didn't answer in time, so we can't tell if it worked. It may have gone through: check the comment on Instagram, then refresh the inbox.");
      expect(r.message).not.toMatch(/Nothing changed/);
    }
  });
  test("a platform fault and anything else say nothing changed", async () => {
    const down = await run("instagram", json({}, 503));
    expect([down.status, down.code]).toEqual([502, "PLATFORM_DOWN"]);
    expect(down.message).toMatch(/Nothing changed/);
    const odd = await run("instagram", json({ success: false }));
    expect([odd.status, odd.code]).toEqual([502, "PLATFORM_ERROR"]);
  });
});

describe("setModeration / loadModeration", () => {
  test("hide, unhide and delete round-trip, and dealing with a comment marks it seen", async () => {
    const f = await fixture();
    expect(await state.setModeration(f.user.id, f.acct.id, "m1", "hide")).toEqual({ hidden: true, deleted: false });
    await state.setModeration(f.user.id, f.acct.id, "m2", "delete");
    let m = await state.loadModeration(f.user.id);
    expect(m.marks.get(state.stateKey(f.acct.id, "m1"))).toEqual({ hidden: true, deleted: false });
    expect(m.marks.get(state.stateKey(f.acct.id, "m2"))).toEqual({ hidden: false, deleted: true });
    expect(m.hiddenOn.has(f.acct.id)).toBe(true);
    const row = await db.inboxItemState.findFirst({ where: { userId: f.user.id, itemId: "m1" } });
    expect(row?.readAt).not.toBeNull();
    expect(await state.setModeration(f.user.id, f.acct.id, "m1", "unhide")).toEqual({ hidden: false, deleted: false });
    m = await state.loadModeration(f.user.id);
    expect(m.marks.has(state.stateKey(f.acct.id, "m1"))).toBe(false);
    expect(m.hiddenOn.has(f.acct.id)).toBe(false);
  });
  test("another user's marks never show", async () => {
    const a = await fixture();
    const b = await fixture();
    await state.setModeration(a.user.id, a.acct.id, "only-a", "hide");
    expect((await state.loadModeration(b.user.id)).marks.size).toBe(0);
  });
});

describe("the inbox shows the state", () => {
  test("hidden comments are marked, deleted ones drop out, and each carries what it can do", async () => {
    const f = await fixture();
    const first = await inboxMod.inbox(f.user.id);
    expect(first.comments.length).toBeGreaterThan(1);
    const [a, b] = first.comments;
    expect(a.hidden).toBe(false);
    expect([a.canHide, a.canDelete]).toEqual([true, true]);
    await state.setModeration(f.user.id, f.acct.id, a.id, "hide");
    await state.setModeration(f.user.id, f.acct.id, b.id, "delete");
    const again = await inboxMod.inbox(f.user.id);
    expect(again.comments.find((c) => c.id === a.id)?.hidden).toBe(true);
    expect(again.comments.some((c) => c.id === b.id)).toBe(false);
  });
  test("applyModeration also marks and drops replies", () => {
    const c = (id: string, replies: unknown[] = []) => ({ id, accountId: "A", hidden: false, replies }) as never;
    const marks = new Map([
      [state.stateKey("A", "r1"), { hidden: true, deleted: false }],
      [state.stateKey("A", "r2"), { hidden: false, deleted: true }],
    ]);
    const out = inboxMod.applyModeration([c("t", [c("r1"), c("r2"), c("r3")])], marks) as unknown as { replies: { id: string; hidden: boolean }[] }[];
    expect(out[0].replies.map((r) => [r.id, r.hidden])).toEqual([
      ["r1", true],
      ["r3", false],
    ]);
  });
  test("YouTube reads held comments too once something was hidden, folded so nothing shows twice, one call per channel", async () => {
    const yc = (id: string, status?: string) => ({ id, snippet: { textOriginal: id, authorDisplayName: "Ana", publishedAt: "2026-12-01T00:00:00Z", ...(status ? { moderationStatus: status } : {}) } });
    const calls = mockFetch((c) => {
      const held = new URL(c.url).searchParams.get("moderationStatus") === "heldForReview";
      return held
        ? json({
            items: [
              { snippet: { videoId: "vid1", topLevelComment: yc("h1", "heldForReview") } },
              { snippet: { videoId: "vid1", topLevelComment: yc("p1", "published") }, replies: { comments: [yc("hr", "heldForReview")] } },
              { snippet: { videoId: "vid2", topLevelComment: yc("other", "heldForReview") } },
            ],
          })
        : json({ items: [{ snippet: { topLevelComment: yc("p1", "published") } }] });
    });
    const pub = new yt.YouTubePublisher();
    const chan = { ...acct("yt"), platformUserId: "UC-fold" } as AccountContext;
    const plain = await pub.listComments({ platformPostId: "vid1" }, chan);
    expect(plain.map((c) => c.id)).toEqual(["p1"]);
    expect(calls).toHaveLength(1);
    const all = await pub.listComments({ platformPostId: "vid1", held: true }, chan);
    expect(all.map((c) => [c.id, !!c.hidden])).toEqual([
      ["p1", false],
      ["h1", true],
    ]);
    expect(all[0].replies?.map((r) => [r.id, !!r.hidden])).toEqual([["hr", true]]);
    const heldCalls = () => calls.filter((c) => new URL(c.url).searchParams.get("moderationStatus") === "heldForReview");
    expect(heldCalls()).toHaveLength(1);
    expect(new URL(heldCalls()[0].url).searchParams.get("allThreadsRelatedToChannelId")).toBe("UC-fold");
    expect(heldCalls()[0].headers.authorization).toBe("Bearer yt");
    // Another video and another load inside the window share that one read.
    await pub.listComments({ platformPostId: "vid2", held: true }, chan);
    await pub.listComments({ platformPostId: "vid1", held: true }, chan);
    expect(heldCalls()).toHaveLength(1);
    yt.forgetHeld("UC-fold");
    await pub.listComments({ platformPostId: "vid1", held: true }, chan);
    expect(heldCalls()).toHaveLength(2);
    const later = Date.now() + yt.HELD_CACHE_MS + 1;
    await yt.youtubeHeld("yt", "UC-fold", later);
    expect(heldCalls()).toHaveLength(3);
  });
  test("a refused held read never breaks the list, and isn't asked again on every load", async () => {
    const calls = mockFetch(() => json({ error: { code: 403 } }, 403));
    expect(await yt.youtubeHeld("tok", "UC-refused")).toEqual([]);
    expect(await yt.youtubeHeld("tok", "UC-refused")).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(yt.heldBack("rejected")).toEqual({ hidden: true });
    expect(yt.heldBack("published")).toEqual({});
    expect(yt.heldBack(undefined)).toEqual({});
  });
});

describe("POST /api/inbox/moderate", () => {
  test("signed out is 401", async () => {
    expect((await post({ targetId: "c" + "a".repeat(24), commentId: "c1", action: "hide" })).status).toBe(401);
  });

  test("a practice account rehearses: nothing is sent, the state is stored and no reply is used", async () => {
    const f = await fixture();
    await createSession(f.user.id);
    const calls = mockFetch(() => json({ success: true }));
    const res = await post({ targetId: f.target.id, commentId: "pc1", action: "hide" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ commentId: "pc1", accountId: f.acct.id, practice: true, hidden: true, deleted: false, stateSaved: true });
    expect(calls.filter((c) => !c.url.startsWith("http://localhost"))).toHaveLength(0);
    expect((await state.loadModeration(f.user.id)).marks.get(state.stateKey(f.acct.id, "pc1"))).toEqual({ hidden: true, deleted: false });
    expect(await db.featureUse.count({ where: { userId: f.user.id, feature: "reply" } })).toBe(0);
  });

  test("a real Instagram account hides on the platform and records it", async () => {
    const f = await fixture("instagram", true);
    await createSession(f.user.id);
    const calls = mockFetch(() => json({ success: true }));
    const res = await post({ targetId: f.target.id, commentId: "17890", action: "hide" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ practice: false, hidden: true, deleted: false });
    const ig = calls.filter((c) => c.url.startsWith("https://graph.instagram.com"));
    expect(ig).toHaveLength(1);
    expect(ig[0].body).toEqual({ hide: "true", access_token: "tok" });
    const del = await post({ targetId: f.target.id, commentId: "17890", action: "delete" });
    expect(await del.json()).toMatchObject({ deleted: true });
    expect(calls.some((c) => c.method === "DELETE" && c.url.startsWith("https://graph.instagram.com/v21.0/17890?"))).toBe(true);
    expect(await db.featureUse.count({ where: { userId: f.user.id, feature: "reply" } })).toBe(0);
  });

  test("an account-level target (own posts) works the same way on YouTube", async () => {
    const f = await fixture("youtube", true);
    await createSession(f.user.id);
    const calls = mockFetch(() => empty());
    const res = await post({ targetId: `a:${f.acct.id}:vid_1`, commentId: "Ugx1", action: "delete" });
    expect(res.status).toBe(200);
    const yc = calls.filter((c) => c.url.includes("setModerationStatus"));
    expect(yc).toHaveLength(1);
    expect(new URL(yc[0].url).searchParams.get("moderationStatus")).toBe("rejected");
  });

  test("the platform did it but the label won't save: one retry, then 200 with stateSaved:false, never silent", async () => {
    const f = await fixture("instagram", true);
    await createSession(f.user.id);
    mockFetch(() => json({ success: true }));
    const once = spyOn(state, "setModeration").mockImplementationOnce(async () => {
      throw new Error("db down");
    });
    const retried = await post({ targetId: f.target.id, commentId: "17895", action: "hide" });
    expect(await retried.json()).toMatchObject({ hidden: true, stateSaved: true });
    expect(once).toHaveBeenCalledTimes(2);
    expect((await state.loadModeration(f.user.id)).marks.get(state.stateKey(f.acct.id, "17895"))).toEqual({ hidden: true, deleted: false });
    once.mockRestore();
    const down = spyOn(state, "setModeration").mockImplementation(async () => {
      throw new Error("db down");
    });
    const res = await post({ targetId: f.target.id, commentId: "17896", action: "delete" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ commentId: "17896", hidden: false, deleted: true, stateSaved: false });
    expect(down).toHaveBeenCalledTimes(2);
    down.mockRestore();
  });

  test("hidden and deleted survive a reload of the inbox", async () => {
    const f = await fixture();
    await createSession(f.user.id);
    const [a, b] = (await inboxMod.inbox(f.user.id)).comments;
    expect((await post({ targetId: a.targetId, commentId: a.id, action: "hide" })).status).toBe(200);
    expect((await post({ targetId: b.targetId, commentId: b.id, action: "delete" })).status).toBe(200);
    inboxMod.forgetComments(f.acct.id, a.targetId);
    const reloaded = await inboxMod.inbox(f.user.id);
    expect(reloaded.comments.find((c) => c.id === a.id)?.hidden).toBe(true);
    expect(reloaded.comments.some((c) => c.id === b.id)).toBe(false);
    expect((await post({ targetId: a.targetId, commentId: a.id, action: "unhide" })).status).toBe(200);
    expect((await inboxMod.inbox(f.user.id)).comments.find((c) => c.id === a.id)?.hidden).toBe(false);
  });

  test("a platform refusal comes back in plain words and stores nothing", async () => {
    const f = await fixture("instagram", true);
    await createSession(f.user.id);
    mockFetch(() => json({ error: { message: "x", type: "OAuthException", code: 190, fbtrace_id: "t" } }, 400));
    const res = await post({ targetId: f.target.id, commentId: "17891", action: "hide" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "NOT_CONNECTED", error: "Instagram signed Outlly out. Reconnect the account, then try again." });
    expect((await state.loadModeration(f.user.id)).marks.size).toBe(0);
  });

  test("what a platform's API can't do is refused before any call", async () => {
    const th = await fixture("threads", true);
    await createSession(th.user.id);
    const calls = mockFetch(() => json({ success: true }));
    const r = await post({ targetId: th.target.id, commentId: "1801", action: "delete" });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: "FORBIDDEN", error: expect.stringMatching(/doesn't let Outlly delete other people's comments/) });
    jar.clear();
    const x = await fixture("x", true);
    await createSession(x.user.id);
    const rx = await post({ targetId: x.target.id, commentId: "190001", action: "hide" });
    expect(rx.status).toBe(409);
    expect(calls).toHaveLength(0);
  });

  test("another user's post or account is refused like a missing one", async () => {
    const me = await fixture("instagram", true);
    const other = await fixture("instagram", true);
    await createSession(me.user.id);
    const calls = mockFetch(() => json({ success: true }));
    expect((await post({ targetId: other.target.id, commentId: "c1", action: "hide" })).status).toBe(404);
    expect((await post({ targetId: `a:${other.acct.id}:m1`, commentId: "c1", action: "delete" })).status).toBe(404);
    expect(calls).toHaveLength(0);
    expect((await state.loadModeration(other.user.id)).marks.size).toBe(0);
  });

  test("moderateComment against the DB: a foreign post, a foreign account and an out-of-scope member get 404 and no call", async () => {
    const me = await fixture("instagram", true);
    const other = await fixture("youtube", true);
    const calls = mockFetch(() => json({ success: true }));
    await expect(inboxMod.moderateComment(me.user.id, other.target.id, "c1", "hide")).rejects.toMatchObject({ status: 404 });
    await expect(inboxMod.moderateComment(me.user.id, `a:${other.acct.id}:vid`, "c1", "delete")).rejects.toMatchObject({ status: 404 });
    await expect(inboxMod.moderateComment(me.user.id, me.target.id, "c1", "hide", [other.acct.id])).rejects.toMatchObject({ status: 404 });
    await expect(inboxMod.moderateComment(me.user.id, `a:${me.acct.id}:m1`, "c1", "hide", [other.acct.id])).rejects.toMatchObject({ status: 404 });
    expect(calls).toHaveLength(0);
    const ok = await inboxMod.moderateComment(me.user.id, me.target.id, "c1", "hide", [me.acct.id]);
    expect(ok).toEqual({ accountId: me.acct.id, platform: "instagram", practice: false });
    expect(calls).toHaveLength(1);
  });

  test("a member limited to other accounts gets the same 404; a disconnected account says reconnect", async () => {
    const f = await fixture("instagram", true);
    await expect(inboxMod.moderateComment(f.user.id, f.target.id, "c1", "hide", ["someone-else"])).rejects.toMatchObject({ status: 404 });
    await db.socialAccount.update({ where: { id: f.acct.id }, data: { status: "needs_reconnect" } });
    await expect(inboxMod.moderateComment(f.user.id, f.target.id, "c1", "hide")).rejects.toMatchObject({ status: 409, code: "NOT_CONNECTED" });
  });

  test("a bad body is 400", async () => {
    const f = await fixture();
    await createSession(f.user.id);
    expect((await post({ targetId: f.target.id, commentId: "c1", action: "like" })).status).toBe(400);
  });

  test("editors are refused by the shared role rules, managers are not; the route is rate limited", () => {
    expect(memberBlock("editor", "POST", "/api/inbox/moderate")).toBe("Editors can't hide or delete comments. Ask the owner or a manager.");
    expect(memberBlock("manager", "POST", "/api/inbox/moderate")).toBeNull();
    const route = src("app/api/inbox/moderate/route.ts");
    expect(route).toContain("{ limit: [60, 60_000] }");
    expect(route).not.toMatch(/reserveReply|recordUse/);
  });
});

describe("UI", () => {
  const c = (targetId: string, id: string, replies: unknown[] = []) => ({ targetId, id, hidden: false, replies }) as never as import("../lib/inbox").InboxComment;
  test("moderated hides or drops a comment or one reply; restored puts it back where it was", () => {
    const list = [c("t", "1"), c("t", "2", [c("t", "r1"), c("t", "r2")]), c("t", "3")];
    expect(view.moderated(list, "t-1", null, "hide")[0].hidden).toBe(true);
    expect(view.moderated(view.moderated(list, "t-1", null, "hide"), "t-1", null, "unhide")[0].hidden).toBe(false);
    const gone = view.moderated(list, "t-2", null, "delete");
    expect(gone.map((x) => x.id)).toEqual(["1", "3"]);
    expect(view.restored(gone, list[1], 1).map((x) => x.id)).toEqual(["1", "2", "3"]);
    const rep = view.moderated(list, "t-2", "r1", "delete");
    expect((rep[1].replies as { id: string }[]).map((r) => r.id)).toEqual(["r2"]);
    expect(view.restored(rep, list[1], 1)[1]).toBe(list[1]);
    const hid = view.moderated(list, "t-2", "r2", "hide");
    expect((hid[1].replies as { hidden: boolean }[]).map((r) => r.hidden)).toEqual([false, true]);
  });
  test("the inbox wires Hide, Unhide and a confirmed Delete, with a Hidden label and screen-reader words", () => {
    const ui = src("components/inbox/InboxView.tsx");
    expect(ui).toContain('"/api/inbox/moderate"');
    expect(ui).toContain("This can't be undone.");
    expect(ui).toContain("<Tag>Hidden</Tag>");
    expect(ui).toMatch(/aria-haspopup="dialog"/);
    expect(ui).toContain("restored(d.comments, before, index)");
    expect(ui).toContain("inFlight.current.has(busyKey)");
    // QA: `disabled` on the focused button dropped keyboard focus to <body>; aria-disabled keeps it.
    const buttons = ui.slice(ui.indexOf("function ModerationButtons("));
    expect(buttons).toContain("aria-disabled={busy || undefined}");
    expect(buttons).not.toMatch(/[^-]disabled=\{busy\}/);
    expect(ui).toContain("couldn't save the label. It may show again after a refresh.");
    // QA: the dialog has no trigger, so closing it left focus on <body>. The Delete button gets it back.
    expect(ui).toContain("deleteFrom.current = document.activeElement");
    expect(ui).toMatch(/requestAnimationFrame\(\(\) => from\?\.isConnected && from\.focus\(\)\)/);
    expect(ui).toContain('id="comment-actions" tabIndex={-1}');
    // Re-QA, phone: the dialog's Escape also closed the open comment, and a delete sent focus to <body>.
    // The guard reads what was open when the key went down (capture phase), not state the dialog has already cleared.
    expect(ui).toContain("!preview.open && !layerAtKey.current) {");
    expect(ui).toContain("layerOpen.current = !!askDelete || !!preview.open;");
    expect(ui).toContain('if (e.key === "Escape") layerAtKey.current = layerOpen.current;');
    expect(ui).toContain('window.addEventListener("keydown", mark, true);');
    expect(ui).not.toContain("!preview.open && !askDelete) {");
    expect(ui).toContain("setOpenKey(next && isWide() ? keyOf(next) : null);");
    // The view's last comment deleted: no row is left, so the active view button takes focus, never <body>.
    expect(ui).toContain(`const ACTIVE_VIEW = 'section[aria-label="Comments"] [aria-label="Which to show"] button[aria-pressed="true"]';`);
    expect(ui).toContain("(next ? rows.current.get(keyOf(next)) : document.querySelector<HTMLElement>(ACTIVE_VIEW))?.focus()");
    expect(src("components/inbox/InboxList.tsx")).toContain("muted?: boolean;");
  });
});
