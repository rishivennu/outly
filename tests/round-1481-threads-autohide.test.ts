/**
 * R1481: the Threads webhook route (verify, signature, notice, last delivery) and auto hide against a database and a
 * faked graph.threads.net: hide on a webhook reply, Check now, the sweep's rate limit, auto unhide (off, a dropped word,
 * one row), scope, and the rule surviving a reconnect.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const SECRET = "threads-secret-1481";
let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let settings: typeof import("../lib/settings");
let keys: typeof import("../lib/social/keys");
let hide: typeof import("../lib/threads/auto-hide");
let ingest: typeof import("../lib/threads/ingest");
let route: typeof import("../app/api/webhooks/threads/route");
let verifyToken: string;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  settings = await import("../lib/settings");
  keys = await import("../lib/social/keys");
  hide = await import("../lib/threads/auto-hide");
  ingest = await import("../lib/threads/ingest");
  route = await import("../app/api/webhooks/threads/route");
  verifyToken = (await import("../lib/messages/webhook")).webhookVerifyToken();
  await settings.saveConfig("platforms", { threads: { clientId: "th-id-1481", clientSecret: SECRET } });
}, 60_000);
afterAll(() => keys.__setKeys(undefined));

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
type Call = { url: string; method: string; body: Record<string, string> | null };
const TH = "https://graph.threads.net/v1.0";
/** posts: post id -> its conversation rows. Records every call; manage_reply answers success. */
function fakeThreads(posts: Record<string, { id: string; text?: string; username?: string; replied_to?: { id: string }; hide_status?: string }[]> = {}, opts: { goneOn?: string } = {}) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : null;
    const c = { url, method: (init.method ?? "GET").toUpperCase(), body };
    calls.push(c);
    const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (!url.startsWith(TH)) return j({ error: "unexpected" }, 500);
    const path = new URL(url).pathname.replace("/v1.0/", "");
    if (path.endsWith("/manage_reply")) return opts.goneOn && path.startsWith(opts.goneOn) ? j({ error: { code: 100, error_subcode: 33 } }, 400) : j({ success: true });
    if (path.endsWith("/threads")) return j({ data: Object.keys(posts).map((id) => ({ id })) });
    if (path.endsWith("/conversation")) return j({ data: posts[path.split("/")[0]] ?? [] });
    return j({ error: "unknown" }, 404);
  }) as typeof fetch;
  const managed = () => calls.filter((x) => x.url.endsWith("/manage_reply")).map((x) => `${x.url.split("/").slice(-2)[0]}:${x.body?.hide}`);
  return { calls, managed };
}

let n = 0;
async function fixture(username = "@maya") {
  n++;
  const user = await db.user.create({ data: { name: "Th", email: `r1481-th-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "threads", platformUserId: `th-real-${n}-${Date.now()}`, username, accessToken: encrypt("tok"), status: "connected" } });
  return { user, acct };
}
const sign = (raw: string, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
const post = (raw: string, sig: string | null) => route.POST(new NextRequest("http://localhost/api/webhooks/threads", { method: "POST", body: raw, headers: { "content-type": "application/json", ...(sig ? { "x-hub-signature-256": sig } : {}) } }));
const delivery = (ownerId: string, id: string, text: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ app_id: "1", topic: "moderate", target_id: ownerId, time: 1765600000, values: { field: "replies", value: { id, username: "fan_one", text, replied_to: { id: "P1" }, root_post: { id: "P1", owner_id: ownerId, username: "maya" }, timestamp: "2026-12-13T05:00:00+0000", ...extra } } });

describe("webhook route", () => {
  test("GET echoes the challenge only for our verify token", async () => {
    const get = (t: string, mode = "subscribe") => route.GET(new NextRequest(`http://localhost/api/webhooks/threads?hub.mode=${mode}&hub.verify_token=${encodeURIComponent(t)}&hub.challenge=abc123`));
    const ok = await get(verifyToken);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("abc123");
    expect((await get("wrong")).status).toBe(403);
    expect((await get(verifyToken, "unsubscribe")).status).toBe(403);
  });
  test("a bad signature is refused; bad JSON is a 400", async () => {
    const raw = delivery("x", "1", "hi");
    expect((await post(raw, null)).status).toBe(403);
    expect((await post(raw, sign(raw, "other"))).status).toBe(403);
    expect((await post("{nope", sign("{nope"))).status).toBe(400);
  });
  test("the dashboard Test delivery gets 200, notifies nobody and is recorded as unmatched", async () => {
    const before = await db.notice.count();
    const raw = JSON.stringify({ app_id: "123456", topic: "moderate", target_id: "78901", time: 1723226877, values: { field: "replies", value: { id: "8901234", username: "test_username", text: "Reply", replied_to: { id: "567890" }, root_post: { id: "123456", owner_id: "123456", username: "test_username_2" } } } });
    const res = await post(raw, sign(raw));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(await db.notice.count()).toBe(before);
    expect(await ingest.lastDelivery()).toMatchObject({ fields: ["replies"], replies: 1, matched: false });
  });
  test("a real reply notifies the owner once (retries too), opens the Inbox item, and is recorded as matched", async () => {
    const { user, acct } = await fixture();
    fakeThreads();
    const raw = delivery(acct.platformUserId, "R-notice", "love this");
    expect((await post(raw, sign(raw))).status).toBe(200);
    expect((await post(raw, sign(raw))).status).toBe(200);
    const notes = await db.notice.findMany({ where: { userId: user.id, kind: "new_comment" } });
    expect(notes).toHaveLength(1);
    expect(notes[0].key).toBe(`cm:${acct.id}:P1:R-notice`);
    expect(notes[0].href).toBe(`/inbox?comment=R-notice&target=${encodeURIComponent(`a:${acct.id}:P1`)}`);
    expect(await ingest.lastDelivery()).toMatchObject({ matched: true });
  });
  test("the username is the match when owner_id is missing; the owner's own reply is skipped", async () => {
    const { user, acct } = await fixture("@solo_r1481");
    fakeThreads();
    const own = await ingest.ingestThreadsReplies([{ ownerId: null, ownerUsername: "solo_r1481", replyId: "R-own", mediaId: "P1", parentId: null, text: "thanks", username: "Solo_R1481", sentAt: new Date() }]);
    expect(own.notified).toBe(0);
    const fan = await ingest.ingestThreadsReplies([{ ownerId: null, ownerUsername: "solo_r1481", replyId: "R-fan", mediaId: "P1", parentId: null, text: "hi", username: "fan", sentAt: new Date() }]);
    expect(fan.notified).toBe(1);
    expect(await db.notice.count({ where: { userId: user.id, key: `cm:${acct.id}:P1:R-fan` } })).toBe(1);
  });
  test("practice accounts are skipped", async () => {
    const user = await db.user.create({ data: { name: "P", email: `r1481-p-${Date.now()}@test.dev`, passwordHash: "x" } });
    await db.socialAccount.create({ data: { userId: user.id, platform: "threads", platformUserId: "mock-threads-r1481", username: "@p", accessToken: encrypt("t"), status: "connected" } });
    expect((await ingest.ingestThreadsReplies([{ ownerId: "mock-threads-r1481", ownerUsername: null, replyId: "R-p", mediaId: "P1", parentId: null, text: "x", username: "f", sentAt: new Date() }])).notified).toBe(0);
  });
});

describe("auto hide", () => {
  test("off by default: a webhook reply with the word is not hidden", async () => {
    const { acct } = await fixture();
    const th = fakeThreads();
    const raw = delivery(acct.platformUserId, "R-off", "total scam");
    await post(raw, sign(raw));
    expect(th.managed()).toEqual([]);
    expect(await hide.loadRule(acct.id)).toMatchObject({ on: false, words: [], hidden: [] });
  });
  test("on: a matching webhook reply is hidden and remembered; nested and non matching ones are not", async () => {
    const { user, acct } = await fixture();
    await hide.saveRule(user.id, { accountId: acct.id, on: true, words: ["scam", " Scam ", "dm me"] });
    expect((await hide.loadRule(acct.id)).words).toEqual(["scam", "dm me"]);
    const th = fakeThreads();
    for (const [id, text, extra] of [["R-hit", "this is a SCAM"], ["R-miss", "scammer?"], ["R-nest", "scam", { replied_to: { id: "R-hit" } }]] as const) {
      const raw = delivery(acct.platformUserId, id, text, (extra ?? {}) as Record<string, unknown>);
      expect((await post(raw, sign(raw))).status).toBe(200);
    }
    expect(th.managed()).toEqual(["R-hit:true"]);
    const rule = await hide.loadRule(acct.id);
    expect(rule.hidden.map((h) => [h.id, h.word, h.mediaId])).toEqual([["R-hit", "scam", "P1"]]);
    const state = await db.inboxItemState.findFirst({ where: { accountId: acct.id, itemId: "R-hit" } });
    expect(state?.hiddenAt).not.toBeNull();
  });
  test("Check now reads the newest posts, hides matches, leaves own, nested and already hidden replies alone", async () => {
    const { user, acct } = await fixture();
    await hide.saveRule(user.id, { accountId: acct.id, on: true, words: ["spam"] });
    const th = fakeThreads({
      P1: [
        { id: "a", text: "spam spam", username: "x", replied_to: { id: "P1" } },
        { id: "b", text: "spam", username: "maya", replied_to: { id: "P1" } },
        { id: "c", text: "spam", username: "y", replied_to: { id: "a" } },
        { id: "d", text: "spam", username: "z", replied_to: { id: "P1" }, hide_status: "HIDDEN" },
      ],
      P2: [{ id: "e", text: "nice", username: "q", replied_to: { id: "P2" } }, { id: "f", text: "SPAM link", username: "q", replied_to: { id: "P2" } }],
    });
    const r = await hide.checkNow(user.id, acct.id);
    expect(r).toMatchObject({ hidden: 2, checked: 4 });
    expect(th.managed()).toEqual(["a:true", "f:true"]);
    expect(r.rule.hidden.map((h) => h.id)).toEqual(["f", "a"]);
    expect(r.rule.checkedAt).not.toBeNull();
    // A second check does not hide the same replies again.
    const again = fakeThreads({ P1: [{ id: "a", text: "spam", username: "x", replied_to: { id: "P1" } }] });
    expect((await hide.checkNow(user.id, acct.id)).hidden).toBe(0);
    expect(again.managed()).toEqual([]);
  });
  test("Check now needs the rule on with a word", async () => {
    const { user, acct } = await fixture();
    await expect(hide.checkNow(user.id, acct.id)).rejects.toMatchObject({ status: 409 });
  });
  test("removing a word shows only that word's replies again; off shows the rest; the creator's own hides are never touched", async () => {
    const { user, acct } = await fixture();
    await hide.saveRule(user.id, { accountId: acct.id, on: true, words: ["scam", "spam"] });
    fakeThreads({ P1: [{ id: "s1", text: "scam", username: "x", replied_to: { id: "P1" } }, { id: "s2", text: "spam", username: "x", replied_to: { id: "P1" } }, { id: "hand", text: "rude", username: "x", replied_to: { id: "P1" }, hide_status: "HIDDEN" }] });
    await hide.checkNow(user.id, acct.id);
    let th = fakeThreads();
    const dropped = await hide.saveRule(user.id, { accountId: acct.id, words: ["spam"] });
    expect(dropped).toMatchObject({ shown: 1, failed: 0 });
    expect(th.managed()).toEqual(["s1:false"]);
    expect(dropped.rule).toMatchObject({ on: true, words: ["spam"] });
    expect(dropped.rule.hidden.map((h) => h.id)).toEqual(["s2"]);
    th = fakeThreads();
    const off = await hide.saveRule(user.id, { accountId: acct.id, on: false });
    expect(off.shown).toBe(1);
    expect(th.managed()).toEqual(["s2:false"]);
    expect(off.rule).toMatchObject({ on: false, words: ["spam"], hidden: [] });
    expect((await db.inboxItemState.findFirst({ where: { accountId: acct.id, itemId: "s2" } }))?.hiddenAt).toBeNull();
  });
  test("a PATCH with only `on` keeps the words (parsePatch, no filled defaults)", async () => {
    const { user, acct } = await fixture();
    await hide.saveRule(user.id, { accountId: acct.id, on: true, words: ["a", "b"] });
    expect((await hide.saveRule(user.id, { accountId: acct.id, on: true })).rule.words).toEqual(["a", "b"]);
  });
  test("one row's Unhide shows that reply and takes it off the list; a reply gone from Threads leaves too", async () => {
    const { user, acct } = await fixture();
    await hide.saveRule(user.id, { accountId: acct.id, on: true, words: ["x"] });
    fakeThreads({ P1: [{ id: "u1", text: "x", username: "f", replied_to: { id: "P1" } }, { id: "u2", text: "x", username: "f", replied_to: { id: "P1" } }] });
    await hide.checkNow(user.id, acct.id);
    const th = fakeThreads({}, { goneOn: "u2" });
    expect((await hide.unhideOne(user.id, acct.id, "u1")).rule.hidden.map((h) => h.id)).toEqual(["u2"]);
    expect((await hide.unhideOne(user.id, acct.id, "u2")).rule.hidden).toEqual([]);
    expect(th.managed()).toEqual(["u1:false", "u2:false"]);
    await expect(hide.unhideOne(user.id, acct.id, "u1")).rejects.toMatchObject({ status: 404 });
  });
  test("a member scoped to other accounts, or another workspace, gets 404", async () => {
    const { user, acct } = await fixture();
    const other = await fixture();
    await expect(hide.saveRule(user.id, { accountId: acct.id, on: true }, ["c-not-this-one"])).rejects.toMatchObject({ status: 404 });
    await expect(hide.saveRule(other.user.id, { accountId: acct.id, on: true })).rejects.toMatchObject({ status: 404 });
    expect(await hide.listRules(user.id, ["c-not-this-one"])).toEqual([]);
    expect((await hide.listRules(user.id)).map((r) => r.accountId)).toEqual([acct.id]);
  });
  test("the sweep reads a due account once, then waits 3 minutes", async () => {
    const { user, acct } = await fixture();
    await hide.saveRule(user.id, { accountId: acct.id, on: true, words: ["zz"] });
    await db.setting.deleteMany({ where: { key: { startsWith: hide.RULE_PREFIX }, NOT: { key: hide.ruleKey(acct.id) } } });
    const th = fakeThreads({ P9: [{ id: "z1", text: "zz", username: "f", replied_to: { id: "P9" } }] });
    const first = await hide.sweepAutoHide(new Date());
    expect(first).toMatchObject({ accounts: 1, hidden: 1 });
    const reads = th.calls.length;
    expect((await hide.sweepAutoHide(new Date())).accounts).toBe(0);
    expect(th.calls.length).toBe(reads);
    expect((await hide.sweepAutoHide(new Date(Date.now() + 3 * 60_000 + 1000))).accounts).toBe(1);
  });
  test("the rule lives outside the account row, so a reconnect keeps it", async () => {
    const { user, acct } = await fixture();
    await hide.saveRule(user.id, { accountId: acct.id, on: true, words: ["keep"] });
    const { saveConnectedAccount } = await import("../lib/accounts");
    const again = await saveConnectedAccount(user.id, "threads", { platformUserId: acct.platformUserId, username: "@maya", accessToken: "new-token", expiresAt: new Date(Date.now() + 3600_000) });
    expect(again.id).toBe(acct.id);
    expect(await hide.loadRule(acct.id)).toMatchObject({ on: true, words: ["keep"] });
  });
  test("replies landing together are all remembered, and a save in between is kept (one change at a time)", async () => {
    const { user, acct } = await fixture();
    await hide.saveRule(user.id, { accountId: acct.id, on: true, words: ["scam"] });
    const th = fakeThreads();
    const ids = Array.from({ length: 8 }, (_, i) => `R-burst-${i}`);
    const res = await Promise.all([
      ...ids.map((id) => {
        const raw = delivery(acct.platformUserId, id, "scam here");
        return post(raw, sign(raw)).then((r) => r.status);
      }),
      hide.saveRule(user.id, { accountId: acct.id, words: ["scam", "spam"] }).then(() => 200),
    ]);
    expect(res.every((s) => s === 200)).toBe(true);
    expect(th.managed().length).toBe(8);
    const rule = await hide.loadRule(acct.id);
    expect(rule.hidden.map((h) => h.id).sort()).toEqual([...ids].sort());
    expect(rule).toMatchObject({ on: true, words: ["scam", "spam"] });
  });
});
