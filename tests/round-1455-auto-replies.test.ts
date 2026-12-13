/**
 * R1455: keyword auto-replies (SuperProfile style). A comment with a word the creator picked gets a public reply under
 * it and a private message (Instagram's private reply, one per comment) with an optional link button. Paid plans, no
 * monthly count: the matching is plain text. Shipped behind an admin switch; while it is off only a super admin's
 * studio may use it. A fake Instagram (fetch) and a throwaway database: nothing reaches a platform.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import * as core from "../lib/auto-replies/core";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const IG_SECRET = "ig-app-secret-1455";

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let settings: typeof import("../lib/settings");
let keys: typeof import("../lib/social/keys");
let access: typeof import("../lib/auto-replies/access");
let store: typeof import("../lib/auto-replies/store");
let engine: typeof import("../lib/auto-replies/engine");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  settings = await import("../lib/settings");
  keys = await import("../lib/social/keys");
  access = await import("../lib/auto-replies/access");
  store = await import("../lib/auto-replies/store");
  engine = await import("../lib/auto-replies/engine");
  await setSwitch(true);
}, 60_000);
afterAll(async () => {
  // R1455b: the switch now also changes the plan cards (listPlans), so leave it off for the suites that run after.
  await setSwitch(false);
  await db.$disconnect();
});
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function setSwitch(on: boolean) {
  await settings.saveConfig("platforms", { instagram: { clientId: "ig-id-1455", clientSecret: IG_SECRET, autoReplies: on } });
  keys.__setKeys(undefined);
}

/* ------------------------------------------------------------------ fixtures */

let seq = 0;
async function studio(o: { paid?: boolean; superAdmin?: boolean; practice?: boolean } = {}) {
  seq++;
  const stamp = `${Date.now()}-${seq}`;
  const email = `r1455-${stamp}@test.dev`;
  const user = await db.user.create({ data: { name: "Rule R", email, passwordHash: "x", emailVerifiedAt: new Date(), emailVerifiedFor: email, timezone: "UTC" } });
  if (o.paid) {
    const p = await db.plan.create({ data: { slug: `r1455-${stamp}`, name: "Paid", priceMinor: 40900, state: "hidden" } });
    await db.subscription.create({ data: { userId: user.id, planId: p.id, status: "active", priceMinor: 40900, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * 864e5), autoRenew: false } });
  }
  if (o.superAdmin) await db.adminUser.create({ data: { login: email, name: "Super", role: "super", passwordHash: "x" } });
  const acct = await db.socialAccount.create({
    data: { userId: user.id, platform: "instagram", platformUserId: `${o.practice ? "mock-instagram" : "real-ig"}-${stamp}`, username: "@shop_r", accessToken: encrypt("tok"), status: "connected" },
  });
  return { user, acct, stamp };
}

const GUIDE = { postMode: "specific", mediaId: "M1", mediaTitle: "Guide reel", keywords: ["guide", "free link"], replies: ["Check your DMs"], dmText: "Here it is", buttonLabel: "Get it", buttonUrl: "https://example.com/guide" };
async function paidRule(body: Record<string, unknown> = {}) {
  const s = await studio({ paid: true });
  const rule = await store.createRule(s.user.id, { socialAccountId: s.acct.id, ...GUIDE, ...body });
  return { ...s, rule };
}

type Acct = { platformUserId: string };
const ev = (a: Acct, o: { id: string; media?: string; text: string; from?: string; fromId?: string; at?: Date; parent?: string }) => ({
  platform: "instagram" as const,
  accountPlatformId: a.platformUserId,
  commentId: o.id,
  mediaId: o.media ?? "M1",
  parentId: o.parent ?? null,
  text: o.text,
  fromId: o.fromId ?? `fan-${o.id}`,
  fromName: o.from ?? "@fan",
  sentAt: o.at ?? new Date(),
});

/* ------------------------------------------------------------------ a fake Instagram */

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const refused = () => json({ error: { message: "(#100) Invalid parameter", type: "IGApiException", code: 100, fbtrace_id: "t" } }, 400);
const limited = () => json({ error: { message: "Application request limit reached", type: "OAuthException", code: 4, fbtrace_id: "t" } }, 400);
const forbidden = () => json({ error: { message: "(#10) This message is sent outside of allowed window.", type: "IGApiException", code: 10, fbtrace_id: "t" } }, 403);

type Call = { path: string; method: string; body: string };
function fakeIG(o: { dm?: (msg: Record<string, unknown>, n: number) => Response; reply?: () => Response } = {}) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const body = init?.body == null ? "" : String(init.body);
    calls.push({ path: url.pathname, method: (init?.method ?? "GET").toUpperCase(), body });
    if (url.pathname.endsWith("/me/messages")) {
      const n = calls.filter((c) => c.path.endsWith("/me/messages")).length;
      return o.dm ? o.dm(JSON.parse(body).message, n) : json({ recipient_id: "r-1", message_id: `m-${n}` });
    }
    if (url.pathname.endsWith("/replies")) return o.reply ? o.reply() : json({ id: `reply-${calls.length}` });
    return json({ data: [] });
  }) as typeof fetch;
  return {
    calls,
    dms: () => calls.filter((c) => c.path.endsWith("/me/messages")).map((c) => JSON.parse(c.body)),
    replies: () => calls.filter((c) => c.path.endsWith("/replies")).map((c) => new URLSearchParams(c.body).get("message") ?? c.body),
  };
}

/* ------------------------------------------------------------------ the pure rules */

describe("matching a comment", () => {
  test("a keyword is a whole word in any case, never part of a longer word", () => {
    expect(core.keywordHit("Send the GUIDE pls", ["guide"])).toBe("guide");
    expect(core.keywordHit("guide!", ["guide"])).toBe("guide");
    expect(core.keywordHit("this was guided", ["guide"])).toBeNull();
    expect(core.keywordHit("misguide", ["guide"])).toBeNull();
    expect(core.keywordHit("AI tools please", ["ai"])).toBe("ai");
    expect(core.keywordHit("no pain no gain", ["ai"])).toBeNull();
    expect(core.keywordHit("", ["ai"])).toBeNull();
  });
  test("phrases match with any spacing; same-looking characters are folded", () => {
    expect(core.keywordHit("Free   Link please", ["free link"])).toBe("free link");
    expect(core.keywordHit("free linking", ["free link"])).toBeNull();
    expect(core.keywordHit("\uff27\uff35\uff29\uff24\uff25 now", ["guide"])).toBe("guide");
  });
  test("Hindi and Telugu words match whole, not inside a longer word", () => {
    expect(core.keywordHit("\u092e\u0941\u091d\u0947 \u0917\u093e\u0907\u0921 \u091a\u093e\u0939\u093f\u090f", ["\u0917\u093e\u0907\u0921"])).toBe("\u0917\u093e\u0907\u0921");
    expect(core.keywordHit("\u0c32\u0c3f\u0c02\u0c15\u0c4d \u0c2a\u0c02\u0c2a\u0c02\u0c21\u0c3f", ["\u0c32\u0c3f\u0c02\u0c15\u0c4d"])).toBe("\u0c32\u0c3f\u0c02\u0c15\u0c4d");
    expect(core.keywordHit("\u0c32\u0c3f\u0c02\u0c15\u0c4d\u0c32\u0c41", ["\u0c32\u0c3f\u0c02\u0c15\u0c4d"])).toBeNull();
  });
  test("keywords are cleaned: trimmed, no repeats ignoring case", () => {
    expect(core.cleanKeywords([" Guide ", "guide", "GUIDE", "", "free  link"])).toEqual(["Guide", "free link"]);
  });
  test("only one rule answers: this post, then next post, then any post; keywords before any comment; oldest first", () => {
    const at = (m: number) => new Date(Date.UTC(2026, 0, 1, 0, m));
    const any = { id: "any", postMode: "any", mediaId: null, keywords: ["guide"], createdAt: at(0) };
    const anyAll = { id: "any-all", postMode: "any", mediaId: null, keywords: [], createdAt: at(0) };
    const next = { id: "next", postMode: "next", mediaId: "M1", keywords: ["guide"], createdAt: at(1) };
    const nextOpen = { id: "next-open", postMode: "next", mediaId: null, keywords: [], createdAt: at(0) };
    const one = { id: "one", postMode: "specific", mediaId: "M1", keywords: ["guide"], createdAt: at(2) };
    const oneOld = { id: "one-old", postMode: "specific", mediaId: "M1", keywords: ["guide"], createdAt: at(1) };
    expect(core.pickRule([any, next, one, oneOld], "M1", "guide pls")?.rule.id).toBe("one-old");
    expect(core.pickRule([any, next], "M1", "guide pls")?.rule.id).toBe("next");
    expect(core.pickRule([anyAll, any], "M2", "guide pls")?.rule.id).toBe("any");
    expect(core.pickRule([anyAll, any], "M2", "hello")?.rule.id).toBe("any-all");
    expect(core.pickRule([nextOpen], "M1", "hello")).toBeNull();
    expect(core.pickRule([one], "M2", "guide")).toBeNull();
  });
  test("public replies are picked at random from the ones written", () => {
    expect(core.pickReply(["a", " ", "b"], () => 0.99)).toBe("b");
    expect(core.pickReply(["a", "b"], () => 0)).toBe("a");
    expect(core.pickReply(["", " "])).toBeNull();
  });
});

describe("what a rule may hold", () => {
  const base = core.RuleFields.parse({ socialAccountId: "a1", ...GUIDE });
  test("a whole rule is checked in the creator's words", () => {
    expect(core.ruleProblem(core.cleanRule(base))).toBeNull();
    expect(core.ruleProblem({ ...base, mediaId: null })).toContain("Pick the post");
    expect(core.ruleProblem({ ...base, dmText: "", replies: [], buttonLabel: "", buttonUrl: "" })).toContain("something to send");
    expect(core.ruleProblem({ ...base, buttonUrl: "" })).toContain("both a label and a link");
    expect(core.ruleProblem({ ...base, dmText: "" })).toContain("goes with the message");
    expect(core.ruleProblem({ ...base, buttonUrl: "http://example.com" })).toContain("https://");
    expect(core.ruleProblem({ ...base, buttonUrl: "https://user:pw@example.com" })).toContain("https://");
    expect(core.ruleProblem({ ...base, dmText: "x".repeat(641) })).toContain("640");
    expect(core.ruleProblem({ ...base, dmText: "x".repeat(900), buttonLabel: "", buttonUrl: "" })).toBeNull();
  });
  test("limits on keywords, replies and lengths", () => {
    const parse = (b: Record<string, unknown>) => core.RuleFields.safeParse({ socialAccountId: "a1", ...GUIDE, ...b }).success;
    expect(parse({ keywords: Array.from({ length: 20 }, (_, i) => `k${i}`) })).toBe(true);
    expect(parse({ keywords: Array.from({ length: 21 }, (_, i) => `k${i}`) })).toBe(false);
    expect(parse({ keywords: ["x".repeat(41)] })).toBe(false);
    expect(parse({ replies: ["a", "b", "c", "d"] })).toBe(false);
    expect(parse({ replies: ["x".repeat(141)] })).toBe(false);
    expect(parse({ dmText: "x".repeat(1001), buttonLabel: "", buttonUrl: "" })).toBe(false);
    expect(parse({ buttonLabel: "x".repeat(21) })).toBe(false);
    expect(parse({ postMode: "every" })).toBe(false);
  });
  test("only a specific-post rule keeps the post it was given", () => {
    expect(core.cleanRule({ ...base, postMode: "any" }).mediaId).toBeNull();
    expect(core.cleanRule({ ...base, postMode: "next" }).mediaTitle).toBeNull();
  });
  test("tries back off 1, 5, 15, 60 minutes, then stop, and never past the 7-day window", () => {
    const now = new Date(Date.UTC(2026, 0, 1));
    expect(core.nextTry(1, now, now)!.getTime() - now.getTime()).toBe(60_000);
    expect(core.nextTry(4, now, now)!.getTime() - now.getTime()).toBe(3600_000);
    expect(core.nextTry(5, now, now)).toBeNull();
    expect(core.nextTry(1, now, new Date(now.getTime() - core.PRIVATE_REPLY_MS + 30_000))).toBeNull();
    expect(core.nextTry(1, now, now, 120_000)!.getTime() - now.getTime()).toBe(120_000);
  });
  test("the message is a button template with a button, plain text without; the fallback puts the link under it", () => {
    expect(core.dmMessage("hi", null)).toEqual({ text: "hi" });
    expect(core.dmMessage("hi", { label: "Go", url: "https://x.io/a" })).toEqual({ attachment: { type: "template", payload: { template_type: "button", text: "hi", buttons: [{ type: "web_url", url: "https://x.io/a", title: "Go" }] } } });
    expect(core.dmFallbackText("hi", "https://x.io/a")).toBe("hi\n\nhttps://x.io/a");
  });
  test("link previews and bots are not taps", () => {
    expect(core.isBotAgent("facebookexternalhit/1.1")).toBe(true);
    expect(core.isBotAgent(null)).toBe(true);
    expect(core.isBotAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Instagram 350.0")).toBe(false);
  });
});

/* ------------------------------------------------------------------ who may use it */

describe("access: paid plans, behind the admin switch", () => {
  test("switch off: nobody but a super admin's studio, on any plan", async () => {
    const paid = await studio({ paid: true });
    const boss = await studio({ superAdmin: true });
    await setSwitch(false);
    try {
      expect(await access.autoRepliesAccess(paid.user.id)).toMatchObject({ allowed: false, lock: "switch", paid: true });
      expect(await access.autoRepliesAccess(boss.user.id)).toMatchObject({ allowed: true, preview: true, paid: false });
      await expect(store.createRule(paid.user.id, { socialAccountId: paid.acct.id, ...GUIDE })).rejects.toMatchObject({ status: 403, code: "AUTO_REPLIES_OFF" });
      expect((await store.createRule(boss.user.id, { socialAccountId: boss.acct.id, ...GUIDE })).active).toBe(true);
    } finally {
      await setSwitch(true);
    }
  });
  test("switch on: every paid plan, not Free (Free is offered an upgrade)", async () => {
    const free = await studio();
    const paid = await studio({ paid: true });
    expect(await access.autoRepliesAccess(free.user.id)).toMatchObject({ allowed: false, lock: "plan" });
    expect(await access.autoRepliesAccess(paid.user.id)).toMatchObject({ allowed: true, lock: null, preview: false });
    await expect(store.createRule(free.user.id, { socialAccountId: free.acct.id, ...GUIDE })).rejects.toMatchObject({ status: 402, code: "PLAN_LIMIT" });
  });
  test("a practice account or another studio's account cannot hold a rule", async () => {
    const p = await studio({ paid: true, practice: true });
    await expect(store.createRule(p.user.id, { socialAccountId: p.acct.id, ...GUIDE })).rejects.toMatchObject({ status: 400 });
    const other = await studio({ paid: true });
    await expect(store.createRule(p.user.id, { socialAccountId: other.acct.id, ...GUIDE })).rejects.toMatchObject({ status: 404 });
  });
  test("editors read auto-replies but cannot change them; managers can", async () => {
    const { memberBlock } = await import("../lib/team/roles");
    expect(memberBlock("editor", "POST", "/api/auto-replies")).toContain("Editors can't change auto-replies");
    expect(memberBlock("editor", "PATCH", "/api/auto-replies/abc")).toContain("Editors");
    expect(memberBlock("editor", "GET", "/api/auto-replies")).toBeNull();
    expect(memberBlock("manager", "DELETE", "/api/auto-replies/abc")).toBeNull();
  });
  test("switching a rule off always works; on again, it answers only comments from then on", async () => {
    const { user, rule } = await paidRule();
    await setSwitch(false);
    try {
      expect((await store.updateRule(user.id, rule.id, { active: false })).active).toBe(false);
      await expect(store.updateRule(user.id, rule.id, { active: true })).rejects.toMatchObject({ status: 403 });
    } finally {
      await setSwitch(true);
    }
    const since = async () => (await db.commentRule.findUnique({ where: { id: rule.id } }))!.activeSince.getTime();
    const before = await since();
    await Bun.sleep(5);
    await store.updateRule(user.id, rule.id, { active: true });
    const woke = await since();
    expect(woke).toBeGreaterThan(before);
    // Other words: from now on too. Only a new public reply: no change.
    await Bun.sleep(5);
    await store.updateRule(user.id, rule.id, { replies: ["Sent!"] });
    expect(await since()).toBe(woke);
    await store.updateRule(user.id, rule.id, { keywords: ["price"] });
    expect(await since()).toBeGreaterThan(woke);
  });
});

/* ------------------------------------------------------------------ matching webhook comments */

describe("queueing comments", () => {
  test("a matching comment is queued once, whatever the webhook repeats", async () => {
    const { acct, rule } = await paidRule();
    const e = ev(acct, { id: `c-${acct.id}`, text: "send the GUIDE pls" });
    const first = await engine.enqueueComments([e]);
    expect(first).toHaveLength(1);
    expect(await engine.enqueueComments([e])).toEqual([]);
    const hit = await db.ruleHit.findUnique({ where: { id: first[0] } });
    expect(hit).toMatchObject({ ruleId: rule.id, status: "pending", commentId: e.commentId, fromName: "@fan" });
  });
  test("skipped: no keyword, other posts, our own comments, thread replies, old comments, before the rule was on", async () => {
    const { acct } = await paidRule();
    const now = Date.now();
    const out = await engine.enqueueComments([
      ev(acct, { id: `a-${acct.id}`, text: "a guided tour" }),
      ev(acct, { id: `b-${acct.id}`, text: "guide", media: "OTHER" }),
      ev(acct, { id: `c-${acct.id}`, text: "guide", from: "@shop_r", fromId: "someone" }),
      ev(acct, { id: `d-${acct.id}`, text: "guide", fromId: acct.platformUserId }),
      ev(acct, { id: `e-${acct.id}`, text: "guide", parent: "c-parent" }),
      ev(acct, { id: `f-${acct.id}`, text: "guide", at: new Date(now - 8 * 864e5) }),
      ev(acct, { id: `g-${acct.id}`, text: "guide", at: new Date(now - 5 * 60_000) }),
    ]);
    expect(out).toEqual([]);
  });
  test("an any-comment rule on any post answers everything; switched-off rules and Free studios nothing", async () => {
    const { acct, user, rule } = await paidRule({ postMode: "any", keywords: [] });
    expect(await engine.enqueueComments([ev(acct, { id: `x-${acct.id}`, text: "nice", media: "ANY" })])).toHaveLength(1);
    await store.updateRule(user.id, rule.id, { active: false });
    expect(await engine.enqueueComments([ev(acct, { id: `y-${acct.id}`, text: "nice", media: "ANY" })])).toEqual([]);
    const free = await studio();
    await db.commentRule.create({ data: { userId: free.user.id, socialAccountId: free.acct.id, name: "", postMode: "any", keywords: "[]", replies: '["hi"]', dmText: "", activeSince: new Date(0), pollAt: new Date() } });
    expect(await engine.enqueueComments([ev(free.acct, { id: `z-${free.acct.id}`, text: "nice" })])).toEqual([]);
  });
  test("a next-post rule finds its post: the first one published after it was made", async () => {
    const { acct, rule } = await paidRule({ postMode: "next", mediaId: null });
    const made = (await db.commentRule.findUnique({ where: { id: rule.id } }))!.activeSince.getTime();
    globalThis.fetch = (async () =>
      json({ data: [
        { id: "OLD", caption: "old", timestamp: new Date(made - 864e5).toISOString() },
        { id: "NEW2", caption: "later", timestamp: new Date(made + 7200_000).toISOString() },
        { id: "NEW1", caption: "Launch day\nmore", permalink: "https://www.instagram.com/p/x/", timestamp: new Date(made + 3600_000).toISOString() },
      ] })) as unknown as typeof fetch;
    const out = await engine.enqueueComments([ev(acct, { id: `n-${acct.id}`, text: "guide", media: "NEW1" })]);
    expect(out).toHaveLength(1);
    expect(await db.commentRule.findUnique({ where: { id: rule.id } })).toMatchObject({ mediaId: "NEW1", mediaTitle: "Launch day" });
  });
});

/* ------------------------------------------------------------------ sending */

async function queued(body: Record<string, unknown> = {}) {
  const s = await paidRule(body);
  const [id] = await engine.enqueueComments([ev(s.acct, { id: `s-${s.acct.id}-${seq}`, text: "guide please" })]);
  return { ...s, id };
}

describe("sending one answer", () => {
  test("the message goes first with a button that counts taps, then the public reply", async () => {
    const { id } = await queued();
    const ig = fakeIG();
    expect(await engine.sendHit(id)).toBe("sent");
    const [dm] = ig.dms();
    expect(dm.recipient.comment_id).toContain("s-");
    const btn = dm.message.attachment.payload.buttons[0];
    expect(btn.title).toBe("Get it");
    expect(btn.url.endsWith(`/api/go/${id}`)).toBe(true);
    expect(ig.replies()).toEqual(["Check your DMs"]);
    expect(await db.ruleHit.findUnique({ where: { id } })).toMatchObject({ status: "sent", dmStatus: "sent", replyStatus: "sent", attempts: 1 });
    expect(await engine.sendHit(id)).toBe("busy");
    expect(ig.dms()).toHaveLength(1);
  });
  test("a refused button is sent once more as text with the link under it", async () => {
    const { id } = await queued();
    const ig = fakeIG({ dm: (m, n) => (n === 1 && m.attachment ? refused() : json({ message_id: "m" })) });
    expect(await engine.sendHit(id)).toBe("sent");
    expect(ig.dms()).toHaveLength(2);
    expect(ig.dms()[1].message.text).toBe(`Here it is\n\n${engine.trackedLink(id)}`);
  });
  test("a message Instagram does not allow is not retried, and the public reply is left out", async () => {
    const { id } = await queued();
    const ig = fakeIG({ dm: () => forbidden() });
    expect(await engine.sendHit(id)).toBe("failed");
    expect(ig.replies()).toEqual([]);
    const h = await db.ruleHit.findUnique({ where: { id } });
    expect(h).toMatchObject({ dmStatus: "failed", replyStatus: "skipped" });
    expect(h!.error).toContain("did not allow");
  });
  test("slow down: tried again a minute later, nothing marked sent", async () => {
    const { id } = await queued();
    fakeIG({ dm: () => limited() });
    const now = new Date();
    expect(await engine.sendHit(id, now)).toBe("pending");
    const h = (await db.ruleHit.findUnique({ where: { id } }))!;
    expect(h.dmStatus).toBe("");
    expect(h.nextAttemptAt.getTime() - now.getTime()).toBeGreaterThanOrEqual(60_000);
    const ig = fakeIG();
    expect((await engine.processHits(new Date(now.getTime() + 61_000), { ids: [id] })).sent).toBe(1);
    expect(ig.dms()).toHaveLength(1);
  });
  test("a lost answer, then a refusal: the first message most likely arrived, so it is unknown and the public reply goes", async () => {
    const { id } = await queued();
    const now = new Date();
    fakeIG({ dm: () => json({ error: { message: "Service unavailable" } }, 503) });
    expect(await engine.sendHit(id, now)).toBe("pending");
    expect((await db.ruleHit.findUnique({ where: { id } }))!.dmStatus).toBe("maybe");
    const ig = fakeIG({ dm: () => refused() });
    expect(await engine.sendHit(id, new Date(now.getTime() + 61_000))).toBe("sent");
    expect(ig.replies()).toEqual(["Check your DMs"]);
    expect(await db.ruleHit.findUnique({ where: { id } })).toMatchObject({ dmStatus: "unknown", replyStatus: "sent", error: null });
  });
  test("a public reply only, with no message", async () => {
    const { id } = await queued({ dmText: "", buttonLabel: "", buttonUrl: "" });
    const ig = fakeIG();
    expect(await engine.sendHit(id)).toBe("sent");
    expect(ig.dms()).toEqual([]);
    expect(await db.ruleHit.findUnique({ where: { id } })).toMatchObject({ dmStatus: "off", replyStatus: "sent" });
  });
  test("never twice: a send cut off half way leaves that part unknown and sends only the rest", async () => {
    const { id } = await queued();
    await db.ruleHit.update({ where: { id }, data: { status: "sending", dmStatus: "trying" } });
    const ig = fakeIG();
    const later = new Date(Date.now() + core.STUCK_MS + 60_000);
    const { commentId } = (await db.ruleHit.findUnique({ where: { id } }))!;
    const r = await engine.processHits(later);
    expect(r.recovered).toBeGreaterThanOrEqual(1);
    // The sweep also sends what other tests left waiting, so only this comment's calls are counted.
    expect(ig.dms().filter((d) => d.recipient.comment_id === commentId)).toEqual([]);
    expect(ig.calls.filter((c) => c.path.endsWith(`/${commentId}/replies`))).toHaveLength(1);
    expect(await db.ruleHit.findUnique({ where: { id } })).toMatchObject({ status: "sent", dmStatus: "unknown", replyStatus: "sent" });
  });
  test("past Instagram's hourly limit the message waits; a rule switched off in between sends nothing", async () => {
    const { id, rule, acct, user } = await queued();
    const now = new Date();
    await db.ruleHit.createMany({ data: Array.from({ length: core.DM_PER_HOUR }, (_, i) => ({ ruleId: rule.id, socialAccountId: acct.id, commentId: `cap-${acct.id}-${i}`, mediaId: "M1", fromName: "@x", status: "sent", dmStatus: "sent", sentAt: now, commentAt: now, nextAttemptAt: now })) });
    const ig = fakeIG();
    expect(await engine.sendHit(id, now)).toBe("pending");
    expect(ig.dms()).toEqual([]);
    expect((await db.ruleHit.findUnique({ where: { id } }))!.error).toContain("last hour");
    await store.updateRule(user.id, rule.id, { active: false });
    await db.ruleHit.update({ where: { id }, data: { nextAttemptAt: now } });
    expect(await engine.sendHit(id, now)).toBe("skipped");
    expect(ig.calls).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ routes */

describe("routes", () => {
  test("the webhook queues a matching comment and answers it once Meta has its reply", async () => {
    const { acct } = await queued();
    const ig = fakeIG();
    const { POST } = await import("../app/api/webhooks/meta/route");
    const raw = JSON.stringify({ object: "instagram", entry: [{ id: acct.platformUserId, time: Date.now(), changes: [{ field: "comments", value: { id: `wh-${acct.id}`, text: "free link please", from: { id: "fan-wh", username: "fan_wh" }, media: { id: "M1" } } }] }] });
    const res = await POST(new NextRequest("http://localhost/api/webhooks/meta", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", IG_SECRET).update(raw).digest("hex")}` } }));
    expect(res.status).toBe(200);
    let hit = null as Awaited<ReturnType<typeof db.ruleHit.findFirst>>;
    for (let i = 0; i < 60 && hit?.status !== "sent"; i++) {
      await Bun.sleep(50);
      hit = await db.ruleHit.findFirst({ where: { commentId: `wh-${acct.id}` } });
    }
    expect(hit).toMatchObject({ status: "sent", fromName: "@fan_wh" });
    expect(ig.dms().some((d) => d.recipient.comment_id === `wh-${acct.id}`)).toBe(true);
  });
  test("the button link counts a person's tap, not a link preview, and sends them on", async () => {
    const { id } = await queued();
    const { GET } = await import("../app/api/go/[id]/route");
    const go = (ua: string, hit = id) => GET(new NextRequest(`http://localhost/api/go/${hit}`, { headers: { "user-agent": ua } }), { params: Promise.resolve({ id: hit }) });
    const r = await go("Mozilla/5.0 (iPhone) Instagram 350.0");
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("https://example.com/guide");
    await go("facebookexternalhit/1.1");
    await go("Mozilla/5.0 (iPhone) Instagram 350.0");
    expect((await db.ruleHit.findUnique({ where: { id } }))!.clicks).toBe(1);
    await db.ruleHit.update({ where: { id }, data: { clickedAt: new Date(Date.now() - 2 * 3600_000) } });
    await go("Mozilla/5.0 (iPhone) Instagram 350.0");
    expect((await db.ruleHit.findUnique({ where: { id } }))!.clicks).toBe(2);
    const unknown = await go("Mozilla/5.0", "unknownhit00000000");
    expect(unknown.status).toBe(302);
    expect(new URL(unknown.headers.get("location")!).pathname).toBe("/");
  });
  test("the studio view lists rules with what they sent", async () => {
    const { id, user, rule } = await queued();
    fakeIG();
    await engine.sendHit(id);
    const home = await store.autoRepliesHome(user.id);
    const r = home.rules.find((x) => x.id === rule.id)!;
    expect(r.stats).toMatchObject({ matched: 1, sent: 1, dms: 1, replies: 1, failed: 0 });
    expect(home.hits[0]).toMatchObject({ id, status: "sent" });
    expect(home.access.allowed).toBe(true);
  });
});

describe("source checks", () => {
  test("keyword replies never touch the agent's monthly reply count or the AI", () => {
    for (const f of ["lib/auto-replies/engine.ts", "lib/auto-replies/store.ts", "lib/auto-replies/core.ts"]) {
      const s = src(f);
      expect(s).not.toMatch(/agentReplies|agentModel|countUsage|lib\/agent\//);
    }
  });
  test("the webhook and the minute sweep run it, and a problem there never fails the webhook", () => {
    const hook = src("app/api/webhooks/meta/route.ts");
    expect(hook).toMatch(/await soon\(async \(\) => \{\n\s+const queued = await enqueueComments\(comments\);/);
    const sweep = src("app/api/cron/sweep/route.ts");
    expect(sweep).toContain('const autoReplies = shed ? null : await import("@/lib/auto-replies/engine").then((m) => m.sweepAutoReplies(now)).catch(');
    expect(sweep).toContain("subs, health, autoReplies, autoHide, rollup"); // R1481: Threads auto hide sits beside it
  });
  test("the click link is public and https only", () => {
    const s = src("app/api/go/[id]/route.ts");
    expect(s).toContain("isHttpsUrl(hit.rule.buttonUrl)");
    expect(s).not.toContain("getCurrentUser");
  });
});
