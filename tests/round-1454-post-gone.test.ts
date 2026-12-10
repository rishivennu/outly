/**
 * R1454: a post its platform no longer has (deleted, archived or taken down there). Instagram answers it with a
 * plain HTTP 400 (Graph code 100, subcode 33), which read as MEDIA_REJECTED: "reply to the comments on my last post"
 * failed with that code every time, and the post stayed "published" in Outlly. Now the platform's own existence
 * check is asked after such a failure. A post it says is gone is flagged ("needs verification"), the reply step
 * moves to the newest post still up, and the creator is told in plain words. A read made in the background (the
 * agent's comment reads, the numbers sync) never records a delete: the creator's own check (Check now, Sync now)
 * does, by the library's two-misses rule. A fake model and a fake fetch: nothing reaches a platform.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { AgentSettingsView } from "../lib/agent/types";
import { CONFIRM_MS } from "../lib/posts/lifecycle";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
/** The fake agent model: every comment is a simple thank-you, every draft one short line. */
mock.module("../lib/agent/ai", () => ({
  agentModel: async (_o: string, system: string) => (system.startsWith("You sort messages") ? { category: "thanks", risk: "low", language: "en" } : { text: "Thank you so much!" }),
}));

const src = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let community: typeof import("../lib/agent/community");
let registry: typeof import("../lib/agent/registry");
let gonePost: typeof import("../lib/social/post-gone");
let rec: typeof import("../lib/posts/reconcile");
let insights: typeof import("../lib/insights/post");
let sync: typeof import("../lib/analytics/sync");
let keys: typeof import("../lib/social/keys");
let DEFAULT_SETTINGS: AgentSettingsView;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  community = await import("../lib/agent/community");
  registry = await import("../lib/agent/registry");
  gonePost = await import("../lib/social/post-gone");
  rec = await import("../lib/posts/reconcile");
  insights = await import("../lib/insights/post");
  sync = await import("../lib/analytics/sync");
  keys = await import("../lib/social/keys");
  ({ DEFAULT_SETTINGS } = await import("../lib/agent/settings-core"));
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  keys?.__setKeys(undefined);
});

/* ------------------------------------------------------------------ a fake Instagram */

type Comment = { id: string; text: string; username: string };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
/** What Instagram answers for a media id it no longer has: HTTP 400, Graph code 100, subcode 33. */
const goneBody = () => json({ error: { message: "Unsupported get request. Object with ID '1' does not exist, cannot be loaded due to missing permissions, or does not support this operation.", type: "IGApiException", code: 100, error_subcode: 33, fbtrace_id: "trace" } }, 400);
/** A refusal for a media that is still there (a media type the call does not support). */
const refusedBody = () => json({ error: { message: "(#100) The media does not support this operation.", type: "IGApiException", code: 100, fbtrace_id: "trace" } }, 400);
const limitedBody = () => json({ error: { message: "Application request limit reached", type: "OAuthException", code: 4, fbtrace_id: "trace" } }, 400);
const expiredBody = () => json({ error: { message: "Error validating access token", type: "OAuthException", code: 190, fbtrace_id: "trace" } }, 400);

/**
 * Media ids in `gone` are answered "does not exist" by every call; ids in `refused` refuse comments and insights but
 * still exist; `limited` and `expired` are a rate limit and a dead token. `me` is who the token answers for.
 */
function fakeGraph(o: { self: string; gone?: string[]; refused?: string[]; limited?: string[]; expired?: string[]; comments?: Record<string, Comment[]>; me?: "self" | "other" | "down" }) {
  const calls = { comments: [] as string[], insights: [] as string[], exists: [] as string[], me: 0, replies: 0, other: [] as string[] };
  const has = (list: string[] | undefined, id: string) => !!list?.includes(id);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const [id, edge] = url.pathname.split("/").filter((s) => s && !/^v\d/.test(s));
    const fields = url.searchParams.get("fields");
    if (id === "me" && fields === "id,user_id") {
      calls.me++;
      if (o.me === "down") return json({ error: { message: "Service temporarily unavailable", code: 2 } }, 503);
      return json(o.me === "other" ? { id: "someone-else", user_id: "someone-else-2" } : { id: o.self, user_id: o.self });
    }
    if (edge === "replies") return json({ id: `reply-${++calls.replies}` });
    if (edge === "comments" || edge === "insights") {
      calls[edge].push(id);
      if (has(o.gone, id)) return goneBody();
      if (has(o.refused, id)) return refusedBody();
      if (has(o.limited, id)) return limitedBody();
      if (has(o.expired, id)) return expiredBody();
      if (edge === "comments") return json({ data: (o.comments?.[id] ?? []).map((c) => ({ ...c, timestamp: new Date().toISOString(), like_count: 0 })) });
      return json({ data: [{ name: "views", total_value: { value: 100 } }, { name: "likes", total_value: { value: 10 } }] });
    }
    if (!edge && fields === "id") {
      calls.exists.push(id);
      return has(o.gone, id) ? goneBody() : json({ id });
    }
    calls.other.push(url.pathname);
    return json({});
  }) as unknown as typeof fetch;
  return calls;
}

/* ------------------------------------------------------------------ people and posts (the test database) */

const HOUR = 3600_000;
const DAY = 24 * HOUR;
let n = 0;

/** A creator with one Instagram account that is not a practice one: every read goes through fetch (faked per test). */
async function person() {
  n++;
  const stamp = `${n}-${Date.now()}`;
  const user = await db.user.create({ data: { name: "Gone R", email: `r1454-${stamp}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `real-ig-${stamp}`, username: "@maya", accessToken: encrypt("tok"), status: "connected" } });
  return { user, acct, stamp };
}
type Person = Awaited<ReturnType<typeof person>>;

/** A post published through Outlly on that account, `daysAgo` days back. */
async function publish(p: Person, tag: string, daysAgo: number) {
  const media = await db.media.create({ data: { userId: p.user.id, originalFilename: "a.mp4", storageKey: `r1454/${p.stamp}-${tag}.mp4`, mimeType: "video/mp4", size: 10, status: "ready" } });
  const post = await db.post.create({ data: { userId: p.user.id, mediaId: media.id, status: "published", title: `Reel ${tag}` } });
  const mediaId = `media-${p.stamp}-${tag}`;
  const target = await db.postTarget.create({
    data: { postId: post.id, platform: "instagram", socialAccountId: p.acct.id, platformStatus: "published", platformPostId: mediaId, platformUrl: `https://www.instagram.com/reel/${tag}${n}/`, practice: false, publishedAt: new Date(Date.now() - daysAgo * DAY) },
  });
  return { post, target, mediaId };
}
const commentsOn = (p: Person, tag: string): Comment[] => [
  { id: `c-thanks-${p.stamp}-${tag}`, text: "Thank you so much!", username: "ana" },
  { id: `c-question-${p.stamp}-${tag}`, text: "What mic are you using?", username: "bo" },
];
const row = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });
const loaded = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id }, include: { socialAccount: true } });
const untouched = async (id: string) => {
  const r = await row(id);
  expect([r.verifyState, r.missingSince, r.removeMode, r.lastSyncError]).toEqual([null, null, null, null]);
};

type Out = { postId: string | null; looked: number; drafted: number; sent: number; skippedGone: number; open?: number };
type Log = { type: string; summary: string; data?: Record<string, unknown> };

async function reply(ownerId: string) {
  const logs: Log[] = [];
  const ctx = {
    ownerId,
    actorId: ownerId,
    scope: null,
    tz: "UTC",
    now: new Date(),
    runId: "r1454",
    stepId: "",
    idemKey: "k",
    settings: { ...DEFAULT_SETTINGS },
    deps: {},
    log: async (type: string, summary: string, data?: Record<string, unknown>) => void logs.push({ type, summary, data }),
  };
  const tool = registry.getTool("reply_to_comments");
  if (!tool) throw new Error("missing tool reply_to_comments");
  const r = await tool.run(ctx, {});
  return { r, o: (r.output ?? {}) as Out, logs };
}

const GONE_LINE = "This post is no longer on Instagram, so its comments can't be read.";
const SUGGEST = "Nothing was sent: automation is set to suggest replies only, so send them from your inbox.";
const NONE_UP = "Your posts published through Outlly are no longer up on Instagram, so there are no comments to answer.";

/* ------------------------------------------------------------------ the reply step */

describe("R1454 reply_to_comments when the newest post is no longer on Instagram", () => {
  test("the older post that is still up is used, the gone one is flagged, and asking again does not read it again", async () => {
    const p = await person();
    const old = await publish(p, "old", 3);
    const newest = await publish(p, "new", 1);
    const g = fakeGraph({ self: p.acct.platformUserId, gone: [newest.mediaId], comments: { [old.mediaId]: commentsOn(p, "old") } });

    const { r, o, logs } = await reply(p.user.id);
    expect(r.outcome).toBe("ok");
    expect(o.postId).toBe(old.post.id);
    expect([o.looked, o.drafted, o.sent, o.skippedGone]).toEqual([2, 2, 0, 1]);
    expect(r.message).toBe(`A newer post of yours is no longer up on Instagram. Looked at 2 comments on the newest post still up on Instagram: 2 replies drafted in your inbox. ${SUGGEST}`);
    expect(g.comments).toEqual([newest.mediaId, old.mediaId]);
    expect(g.exists).toEqual([newest.mediaId]);
    expect(g.me).toBe(1);
    expect(logs.find((l) => l.type === "post_gone")).toMatchObject({ summary: "1 post no longer up on Instagram.", data: { posts: 1, platforms: ["instagram"] } });

    // The miss only flags it: nothing is called deleted, the link stays.
    const flagged = await row(newest.target.id);
    expect(flagged.verifyState).toBe("needs_verification");
    expect(flagged.missingSince).not.toBeNull();
    expect(flagged.lastSyncError).toBe("NOT_FOUND");
    expect(flagged.removeMode).toBeNull();
    expect(flagged.platformUrl).toContain("instagram.com");
    await untouched(old.target.id);
    expect(JSON.stringify([r, logs])).not.toMatch(/MEDIA_REJECTED|What mic|"ana"|"bo"/);

    const again = await reply(p.user.id);
    expect([again.r.outcome, again.o.postId, again.o.looked, again.o.skippedGone, again.o.open]).toEqual(["ok", old.post.id, 0, 0, 2]);
    expect(again.r.message).toBe("No new comments on your newest post on Instagram. 2 earlier comments still wait for you in the inbox.");
    expect(again.logs.find((l) => l.type === "post_gone")).toBeUndefined();
    expect(g.comments.filter((id) => id === newest.mediaId)).toHaveLength(1);
    expect(g.exists).toHaveLength(1);
  });

  test("two newer posts gone: both are flagged and the third is used", async () => {
    const p = await person();
    const a = await publish(p, "a", 5);
    const b = await publish(p, "b", 2);
    const c = await publish(p, "c", 1);
    const g = fakeGraph({ self: p.acct.platformUserId, gone: [b.mediaId, c.mediaId], comments: { [a.mediaId]: commentsOn(p, "a") } });
    const { r, o, logs } = await reply(p.user.id);
    expect([r.outcome, o.postId, o.looked, o.skippedGone]).toEqual(["ok", a.post.id, 2, 2]);
    expect(r.message).toBe(`2 newer posts of yours are no longer up on Instagram. Looked at 2 comments on the newest post still up on Instagram: 2 replies drafted in your inbox. ${SUGGEST}`);
    expect(g.comments).toEqual([c.mediaId, b.mediaId, a.mediaId]);
    expect(logs.find((l) => l.type === "post_gone")).toMatchObject({ summary: "2 posts no longer up on Instagram.", data: { posts: 2, platforms: ["instagram"] } });
    for (const t of [b, c]) expect((await row(t.target.id)).verifyState).toBe("needs_verification");
    await untouched(a.target.id);
  });

  test("the only post is gone: a plain sentence, never a platform code, and never 'no post yet' on the next ask", async () => {
    const p = await person();
    const only = await publish(p, "only", 1);
    const g = fakeGraph({ self: p.acct.platformUserId, gone: [only.mediaId] });
    const { r, o } = await reply(p.user.id);
    expect(r.outcome).toBe("failed");
    expect(r.message).toBe(NONE_UP);
    expect([o.postId, o.skippedGone]).toEqual([only.post.id, 1]);
    expect(JSON.stringify(r)).not.toContain("MEDIA_REJECTED");
    expect(g.comments).toEqual([only.mediaId]);
    expect(await db.agentInboxItem.count({ where: { ownerId: p.user.id } })).toBe(0);

    // Asked again: the post is flagged, so it is not read again, and the answer is still the truth.
    const again = await reply(p.user.id);
    expect([again.r.outcome, again.r.message]).toEqual(["failed", NONE_UP]);
    expect([again.o.postId, again.o.skippedGone]).toEqual([null, 0]);
    expect(again.r.message).not.toContain("yet");
    expect(again.logs.find((l) => l.type === "post_gone")).toBeUndefined();
    expect([g.comments.length, g.exists.length, g.me]).toEqual([1, 1, 1]);
  });

  test("the only post was recorded as deleted there: the same sentence, and nothing is asked", async () => {
    const p = await person();
    const only = await publish(p, "wasdeleted", 1);
    await db.postTarget.update({ where: { id: only.target.id }, data: { removeMode: "deleted", removedVia: "platform", removedAt: new Date(), lastUrl: only.target.platformUrl, platformUrl: null } });
    const g = fakeGraph({ self: p.acct.platformUserId, gone: [only.mediaId] });
    const { r, o } = await reply(p.user.id);
    expect([r.outcome, r.message]).toEqual(["failed", NONE_UP]);
    expect([o.postId, o.skippedGone]).toEqual([null, 0]);
    expect([g.comments.length, g.exists.length, g.me]).toEqual([0, 0, 0]);
  });

  test("someone who has published nothing still hears that there is no post yet", async () => {
    const p = await person();
    const g = fakeGraph({ self: p.acct.platformUserId });
    const { r } = await reply(p.user.id);
    expect(r.outcome).toBe("failed");
    expect(r.message).toBe("There is no post published through Outlly on Instagram, YouTube, X or Threads yet, so there are no comments to answer.");
    expect(g.comments).toHaveLength(0);
    expect(await community.gonePostPlatforms(p.user.id, null)).toEqual([]);
  });

  test("at most three gone posts are tried in one ask; an older post is only promised when there is one", async () => {
    const p = await person();
    const posts = [await publish(p, "d1", 4), await publish(p, "d2", 3), await publish(p, "d3", 2), await publish(p, "d4", 1)];
    const g = fakeGraph({ self: p.acct.platformUserId, gone: posts.map((x) => x.mediaId) });
    const first = await reply(p.user.id);
    expect(first.r.outcome).toBe("failed");
    expect(first.r.message).toBe("3 of your recent posts are no longer up on Instagram. Ask again and the agent tries the posts before them.");
    expect(first.o.skippedGone).toBe(3);
    expect(g.comments).toEqual([posts[3].mediaId, posts[2].mediaId, posts[1].mediaId]);
    await untouched(posts[0].target.id);

    const second = await reply(p.user.id);
    expect([second.r.outcome, second.r.message]).toEqual(["failed", NONE_UP]);
    expect([second.o.postId, second.o.skippedGone]).toEqual([posts[0].post.id, 1]);
    expect(g.comments).toHaveLength(4);
    expect(g.comments[3]).toBe(posts[0].mediaId);

    // Nothing is left to try: the same sentence, and no post is read again.
    const third = await reply(p.user.id);
    expect([third.r.outcome, third.r.message]).toEqual(["failed", NONE_UP]);
    expect([third.o.postId, third.o.skippedGone]).toEqual([null, 0]);
    expect([g.comments.length, g.exists.length]).toEqual([4, 4]);
  });

  test("exactly three posts, all gone: no 'ask again', because there is nothing before them", async () => {
    const p = await person();
    const posts = [await publish(p, "e1", 3), await publish(p, "e2", 2), await publish(p, "e3", 1)];
    const g = fakeGraph({ self: p.acct.platformUserId, gone: posts.map((x) => x.mediaId) });
    const { r, o } = await reply(p.user.id);
    expect([r.outcome, r.message]).toEqual(["failed", NONE_UP]);
    expect(o.skippedGone).toBe(3);
    expect(r.message).not.toContain("Ask again");
    expect(g.comments).toEqual([posts[2].mediaId, posts[1].mediaId, posts[0].mediaId]);
  });

  test("the newest post is gone and the one before it can't be read right now: both are said", async () => {
    const p = await person();
    const old = await publish(p, "busy", 3);
    const newest = await publish(p, "away", 1);
    const g = fakeGraph({ self: p.acct.platformUserId, gone: [newest.mediaId], limited: [old.mediaId] });
    const { r } = await reply(p.user.id);
    expect(r.outcome).toBe("failed");
    expect(r.message).toBe("A newer post of yours is no longer up on Instagram. Instagram didn't return the comments (RATE_LIMITED).");
    expect(g.comments).toEqual([newest.mediaId, old.mediaId]);
    expect(g.exists).toEqual([newest.mediaId]);
    expect((await row(newest.target.id)).verifyState).toBe("needs_verification");
    await untouched(old.target.id);
  });

  test("one copy gone, another still up: the post is not skipped, and only the copy that was read is named as read", async () => {
    const p = await person();
    const post = await publish(p, "both", 1);
    const yt = await db.socialAccount.create({ data: { userId: p.user.id, platform: "youtube", platformUserId: `mock-youtube-${p.stamp}`, username: "@maya", accessToken: encrypt("tok"), status: "connected" } });
    await db.postTarget.create({ data: { postId: post.post.id, platform: "youtube", socialAccountId: yt.id, platformStatus: "published", platformPostId: `media-${p.stamp}-yt`, practice: true, publishedAt: new Date() } });
    fakeGraph({ self: p.acct.platformUserId, gone: [post.mediaId] });
    const { r, o } = await reply(p.user.id);
    expect([r.outcome, o.postId, o.skippedGone]).toEqual(["ok", post.post.id, 0]);
    expect(r.message).toMatch(/ on your newest post on YouTube[.:]/);
    expect(r.message.endsWith(` ${GONE_LINE}`)).toBe(true);
    expect(r.message).not.toMatch(/Instagram and YouTube|YouTube and Instagram|newer post|MEDIA_REJECTED/);
    expect((await row(post.target.id)).verifyState).toBe("needs_verification");
  });

  test("one copy gone and nothing new on the other copy: not a failure", async () => {
    const p = await person();
    const post = await publish(p, "twin", 1);
    const yt = await db.socialAccount.create({ data: { userId: p.user.id, platform: "youtube", platformUserId: `mock-youtube-${p.stamp}`, username: "@maya", accessToken: encrypt("tok"), status: "connected" } });
    const copy = await db.postTarget.create({ data: { postId: post.post.id, platform: "youtube", socialAccountId: yt.id, platformStatus: "published", platformPostId: `media-${p.stamp}-yt2`, practice: true, publishedAt: new Date() } });
    const g = fakeGraph({ self: p.acct.platformUserId, gone: [post.mediaId] });
    // The YouTube copy's comments are already in the inbox with a draft each, so this ask finds nothing new there.
    const seen = await community.readTargetComments(p.user.id, copy.id, null);
    if (!seen.ok) throw new Error("the practice read failed");
    expect(seen.comments.length).toBeGreaterThan(0);
    for (const c of seen.comments) await community.ingestItem(p.user.id, { accountId: seen.accountId, platform: "youtube", kind: "comment", itemId: c.id, threadRef: copy.id, runId: null, text: c.text, author: c.author || null });
    await db.agentInboxItem.updateMany({ where: { ownerId: p.user.id }, data: { status: "drafted" } });

    const { r, o } = await reply(p.user.id);
    expect([r.outcome, o.postId, o.looked, o.skippedGone, o.open]).toEqual(["ok", post.post.id, 0, 0, seen.comments.length]);
    expect(r.message).toMatch(/^No new comments on your newest post on YouTube\. \d+ earlier comments? still waits? for you in the inbox\. This post is no longer on Instagram, so its comments can't be read\.$/);
    expect(g.comments).toEqual([post.mediaId]);
    expect((await row(post.target.id)).verifyState).toBe("needs_verification");
  });
  test("one copy gone and the other copy can't be read: both are said", async () => {
    const p = await person();
    const post = await publish(p, "pair", 1);
    const yt = await db.socialAccount.create({ data: { userId: p.user.id, platform: "youtube", platformUserId: `real-yt-${p.stamp}`, username: "@maya", accessToken: encrypt(""), status: "disconnected" } });
    await db.postTarget.create({ data: { postId: post.post.id, platform: "youtube", socialAccountId: yt.id, platformStatus: "published", platformPostId: `media-${p.stamp}-yt3`, practice: false, publishedAt: new Date() } });
    const g = fakeGraph({ self: p.acct.platformUserId, gone: [post.mediaId] });
    const { r } = await reply(p.user.id);
    expect(r.outcome).toBe("failed");
    expect(r.message).toBe(`Reconnect YouTube to read its comments. ${GONE_LINE}`);
    expect(g.comments).toEqual([post.mediaId]);
    expect((await row(post.target.id)).verifyState).toBe("needs_verification");
  });
});

/* ------------------------------------------------------------------ what counts as gone */

describe("R1454 only the platform's own check makes a post gone", () => {
  test("a refused read on a post that still exists keeps its old words and records nothing", async () => {
    const p = await person();
    const post = await publish(p, "refused", 1);
    const g = fakeGraph({ self: p.acct.platformUserId, refused: [post.mediaId] });
    const { r } = await reply(p.user.id);
    expect(r.outcome).toBe("failed");
    expect(r.message).toBe("Instagram didn't return the comments (MEDIA_REJECTED).");
    expect(g.exists).toEqual([post.mediaId]);
    expect(g.me).toBe(0);
    await untouched(post.target.id);
  });

  test("a rate limit or an expired sign-in never asks whether the post exists", async () => {
    const p = await person();
    const slow = await publish(p, "slow", 2);
    const dead = await publish(p, "dead", 1);
    const g = fakeGraph({ self: p.acct.platformUserId, limited: [slow.mediaId], expired: [dead.mediaId] });
    const a = await community.readTargetComments(p.user.id, slow.target.id, null);
    expect(a).toMatchObject({ ok: false, outcome: "rate_limited", message: "Instagram didn't return the comments (RATE_LIMITED)." });
    const b = await community.readTargetComments(p.user.id, dead.target.id, null);
    expect(b).toMatchObject({ ok: false, outcome: "permission_required", message: "Instagram didn't return the comments (AUTH_EXPIRED)." });
    expect([(a as { gone?: boolean }).gone, (b as { gone?: boolean }).gone]).toEqual([undefined, undefined]);
    expect(g.exists).toHaveLength(0);
    expect(g.me).toBe(0);
    await untouched(slow.target.id);
    await untouched(dead.target.id);
  });

  test("a token that answers for another account, or an account check that fails, is not proof", async () => {
    for (const me of ["other", "down"] as const) {
      const p = await person();
      const post = await publish(p, me, 1);
      const g = fakeGraph({ self: p.acct.platformUserId, gone: [post.mediaId], me });
      const read = await community.readTargetComments(p.user.id, post.target.id, null);
      expect(read).toMatchObject({ ok: false, outcome: "failed", message: "Instagram didn't return the comments (MEDIA_REJECTED)." });
      expect((read as { gone?: boolean }).gone).toBeUndefined();
      expect([g.exists.length, g.me]).toEqual([1, 1]);
      await untouched(post.target.id);
    }
  });

  test("a practice post is never checked", async () => {
    const p = await person();
    const post = await publish(p, "practice", 1);
    await db.postTarget.update({ where: { id: post.target.id }, data: { practice: true } });
    const g = fakeGraph({ self: p.acct.platformUserId, gone: [post.mediaId] });
    const read = await community.readTargetComments(p.user.id, post.target.id, null);
    expect((read as { gone?: boolean }).gone).toBeUndefined();
    expect(g.exists).toHaveLength(0);
    await untouched(post.target.id);
  });

  test("the existence check after a failed read: only for the codes a missing post can hide behind, only where the platform has one", async () => {
    const p = await person();
    const post = await publish(p, "unit", 1);
    const g = fakeGraph({ self: p.acct.platformUserId, gone: [post.mediaId] });
    expect([...gonePost.MAYBE_GONE]).toEqual(["MEDIA_REJECTED", "UNKNOWN"]);
    for (const code of ["RATE_LIMITED", "AUTH_EXPIRED", "FORBIDDEN", "NETWORK", "PLATFORM_DOWN", "OUT_OF_CREDITS", "NOT_CONNECTED"]) expect(await gonePost.stateAfter("instagram", p.acct, post.mediaId, code)).toBe("unknown");
    expect(g.exists).toHaveLength(0);
    expect(await gonePost.stateAfter("instagram", p.acct, post.mediaId, "MEDIA_REJECTED")).toBe("gone");
    expect(await gonePost.stateAfter("instagram", p.acct, post.mediaId, "UNKNOWN")).toBe("gone");
    expect(await gonePost.stateAfter("instagram", p.acct, "media-still-up", "MEDIA_REJECTED")).toBe("up");
    expect(await gonePost.postState("instagram", p.acct, post.mediaId)).toBe("gone");
    expect(await gonePost.postState("instagram", p.acct, "media-still-up")).toBe("up");
    expect(g.exists).toEqual([post.mediaId, post.mediaId, "media-still-up", post.mediaId, "media-still-up"]);
    // No existence check on the platform (YouTube), or a practice account: "unknown", and nothing is asked.
    const yt = await db.socialAccount.create({ data: { userId: p.user.id, platform: "youtube", platformUserId: `real-yt-${p.stamp}`, username: "@maya", accessToken: encrypt("tok"), status: "connected" } });
    const practice = await db.socialAccount.create({ data: { userId: p.user.id, platform: "instagram", platformUserId: `mock-instagram-${p.stamp}`, username: "@maya2", accessToken: encrypt("tok"), status: "connected" } });
    expect(await gonePost.stateAfter("youtube", yt, post.mediaId, "MEDIA_REJECTED")).toBe("unknown");
    expect(await gonePost.postState("youtube", yt, post.mediaId)).toBe("unknown");
    expect(await gonePost.stateAfter("instagram", practice, post.mediaId, "MEDIA_REJECTED")).toBe("unknown");
    expect(g.exists).toHaveLength(5);
  });

  test("platformErrorRef gives the platform's error numbers and nothing else", () => {
    const body = (e: Record<string, unknown>) => `instagram comments: HTTP 400 Bad Request\n${JSON.stringify({ error: { message: "Object with ID '1790' does not exist", type: "IGApiException", ...e, fbtrace_id: "trace" } })}`;
    expect(gonePost.platformErrorRef(body({ code: 100, error_subcode: 33 }))).toBe("100/33");
    expect(gonePost.platformErrorRef(body({ code: 190 }))).toBe("190");
    expect(gonePost.platformErrorRef('x: HTTP 400\n{ "error": { "code" : 4, "error_subcode" : 2207051 } }')).toBe("4/2207051");
    expect(gonePost.platformErrorRef("instagram comments: HTTP 500 Internal Server Error\n<html>")).toBeNull();
    expect(gonePost.platformErrorRef("")).toBeNull();
    expect(gonePost.platformErrorRef(null)).toBeNull();
    expect(gonePost.platformErrorRef(undefined)).toBeNull();
  });
});

/* ------------------------------------------------------------------ flagged and recorded state */

describe("R1454 a post flagged as missing or recorded as gone", () => {
  test("deleted on the platform: not asked, not listed, never 'my last post'", async () => {
    const p = await person();
    const old = await publish(p, "kept", 3);
    const newest = await publish(p, "deleted", 1);
    await db.postTarget.update({ where: { id: newest.target.id }, data: { removeMode: "deleted", removedVia: "platform", removedAt: new Date(), lastUrl: newest.target.platformUrl, platformUrl: null } });
    const g = fakeGraph({ self: p.acct.platformUserId, gone: [newest.mediaId], comments: { [old.mediaId]: commentsOn(p, "kept") } });
    const read = await community.readTargetComments(p.user.id, newest.target.id, null);
    expect(read).toMatchObject({ ok: false, outcome: "failed", gone: true, message: GONE_LINE });
    expect(g.comments).toHaveLength(0);
    expect(await community.recentTargets(p.user.id, null)).toEqual([old.target.id]);
    const last = await community.lastPostTargets(p.user.id, null);
    expect(last.postId).toBe(old.post.id);
    expect(last.targets).toEqual([{ id: old.target.id, platform: "instagram" }]);
    expect(await community.gonePostPlatforms(p.user.id, null)).toEqual(["instagram"]);
    expect(await community.gonePostPlatforms(p.user.id, null, null, ["youtube"])).toEqual([]);
    // The caller's own skip list (posts it has just found gone) is honoured too.
    expect((await community.lastPostTargets(p.user.id, null, null, null, [old.post.id])).postId).toBeNull();
  });

  test("a comment read only ever flags the post; the creator's own check is what records the delete", async () => {
    keys.__setKeys({ instagram: { clientId: "c", clientSecret: "s" } } as never);
    const p = await person();
    const post = await publish(p, "flag", 1);
    const g = fakeGraph({ self: p.acct.platformUserId, gone: [post.mediaId] });
    const t0 = Date.now();
    expect(await community.readTargetComments(p.user.id, post.target.id, null, t0)).toMatchObject({ ok: false, gone: true, message: GONE_LINE });
    const first = await row(post.target.id);
    expect([first.verifyState, first.removeMode, first.lastSyncError]).toEqual(["needs_verification", null, "NOT_FOUND"]);
    expect(first.missingSince?.getTime()).toBe(t0);
    expect([g.comments.length, g.exists.length]).toEqual([1, 1]);

    // Well past CONFIRM_MS but inside the recheck window: answered from the flag, the platform is not asked.
    expect(community.GONE_RECHECK_MS).toBeGreaterThan(CONFIRM_MS);
    expect(await community.readTargetComments(p.user.id, post.target.id, null, t0 + CONFIRM_MS + 60_000)).toMatchObject({ ok: false, gone: true, message: GONE_LINE });
    expect(await community.readTargetComments(p.user.id, post.target.id, null, t0 + community.GONE_RECHECK_MS - 1000)).toMatchObject({ ok: false, gone: true });
    expect([g.comments.length, g.exists.length]).toEqual([1, 1]);

    // After it: asked again, still not there, and still only flagged.
    const t1 = t0 + community.GONE_RECHECK_MS + 1000;
    expect(await community.readTargetComments(p.user.id, post.target.id, null, t1)).toMatchObject({ ok: false, gone: true });
    expect([g.comments.length, g.exists.length]).toEqual([2, 2]);
    const second = await row(post.target.id);
    expect([second.verifyState, second.removeMode, second.lastSyncError]).toEqual(["needs_verification", null, "NOT_FOUND"]);
    expect(second.missingSince?.getTime()).toBe(t0);
    expect(second.metricsCheckedAt?.getTime()).toBe(t1);
    expect(second.platformUrl).toContain("instagram.com");
    expect(await db.postNote.count({ where: { postId: post.post.id, kind: "sync" } })).toBe(0);

    // Check now in the library: the creator's own check, and the second miss by the library's rules.
    const sum = await rec.reconcilePost(p.user.id, post.post.id, new Date(t1 + 1000));
    expect([sum.checked, sum.deleted]).toEqual([1, 1]);
    const done = await row(post.target.id);
    expect(done).toMatchObject({ removeMode: "deleted", removedVia: "platform", platformUrl: null, verifyState: null });
    expect(done.lastUrl).toContain("instagram.com");
    expect((await db.postNote.findFirst({ where: { postId: post.post.id, kind: "sync" } }))?.body).toContain("checked twice");
  });

  test("a comment read that works again clears the flag: the post is 'my last post' again", async () => {
    const p = await person();
    const old = await publish(p, "older", 3);
    const newest = await publish(p, "back", 1);
    fakeGraph({ self: p.acct.platformUserId, gone: [newest.mediaId] });
    const t0 = Date.now();
    expect(await community.readTargetComments(p.user.id, newest.target.id, null, t0)).toMatchObject({ ok: false, gone: true });
    expect((await community.lastPostTargets(p.user.id, null)).postId).toBe(old.post.id);
    expect(await community.gonePostPlatforms(p.user.id, null)).toEqual(["instagram"]);
    // The next read that is asked finds it (a post taken out of the archive, say).
    const g = fakeGraph({ self: p.acct.platformUserId, comments: { [newest.mediaId]: commentsOn(p, "back") } });
    const read = await community.readTargetComments(p.user.id, newest.target.id, null, t0 + community.GONE_RECHECK_MS + 1000);
    expect(read.ok).toBe(true);
    expect(g.comments).toEqual([newest.mediaId]);
    const r = await row(newest.target.id);
    expect([r.verifyState, r.missingSince, r.removeMode, r.lastSyncError]).toEqual([null, null, null, null]);
    expect((await community.lastPostTargets(p.user.id, null)).postId).toBe(newest.post.id);
    expect(await community.gonePostPlatforms(p.user.id, null)).toEqual([]);
  });

  test("a numbers read that works again clears the flag too", async () => {
    keys.__setKeys({ instagram: { clientId: "c", clientSecret: "s" } } as never);
    const p = await person();
    const old = await publish(p, "older2", 3);
    const newest = await publish(p, "back2", 1);
    fakeGraph({ self: p.acct.platformUserId, gone: [newest.mediaId] });
    const t0 = Date.now();
    expect(await community.readTargetComments(p.user.id, newest.target.id, null, t0)).toMatchObject({ ok: false, gone: true });
    expect((await community.lastPostTargets(p.user.id, null)).postId).toBe(old.post.id);
    fakeGraph({ self: p.acct.platformUserId });
    await sync.syncMetrics({ accountIds: [p.acct.id], now: new Date(t0 + sync.HOT_STALE_MS + 1000) });
    const r = await row(newest.target.id);
    expect([r.verifyState, r.missingSince, r.removeMode]).toEqual([null, null, null]);
    expect((await community.lastPostTargets(p.user.id, null)).postId).toBe(newest.post.id);
  });

  test("flagged, then there again but its numbers are refused: the sync asks whether it is there first and clears the flag", async () => {
    keys.__setKeys({ instagram: { clientId: "c", clientSecret: "s" } } as never);
    const p = await person();
    const post = await publish(p, "nonumbers", 1);
    fakeGraph({ self: p.acct.platformUserId, gone: [post.mediaId] });
    const t0 = Date.now();
    expect(await community.readTargetComments(p.user.id, post.target.id, null, t0)).toMatchObject({ ok: false, gone: true });
    expect((await row(post.target.id)).verifyState).toBe("needs_verification");
    expect((await community.lastPostTargets(p.user.id, null)).postId).toBeNull();

    const g = fakeGraph({ self: p.acct.platformUserId, refused: [post.mediaId] });
    const at = new Date(t0 + sync.HOT_STALE_MS + 1000);
    expect((await sync.syncMetrics({ accountIds: [p.acct.id], now: at })).targets).toBe(1);
    const r = await row(post.target.id);
    expect([r.verifyState, r.missingSince, r.removeMode, r.lastSyncError]).toEqual([null, null, null, "MEDIA_REJECTED"]);
    expect(r.lastVerifiedAt?.getTime()).toBe(at.getTime());
    // Asked once whether it is there, before the numbers, and not again after they were refused.
    expect(g.exists).toEqual([post.mediaId]);
    expect(g.insights.length).toBeGreaterThan(0);
    expect((await community.lastPostTargets(p.user.id, null)).postId).toBe(post.post.id);
  });

  test("flagged, then there again but its comments are refused: the comment read clears the flag", async () => {
    const p = await person();
    const post = await publish(p, "nocomments", 1);
    fakeGraph({ self: p.acct.platformUserId, gone: [post.mediaId] });
    const t0 = Date.now();
    expect(await community.readTargetComments(p.user.id, post.target.id, null, t0)).toMatchObject({ ok: false, gone: true });
    const g = fakeGraph({ self: p.acct.platformUserId, refused: [post.mediaId] });
    const read = await community.readTargetComments(p.user.id, post.target.id, null, t0 + community.GONE_RECHECK_MS + 1000);
    expect(read).toMatchObject({ ok: false, outcome: "failed", message: "Instagram didn't return the comments (MEDIA_REJECTED)." });
    expect((read as { gone?: boolean }).gone).toBeUndefined();
    expect([g.comments.length, g.exists.length]).toEqual([1, 1]);
    const r = await row(post.target.id);
    expect([r.verifyState, r.missingSince, r.removeMode, r.lastSyncError]).toEqual([null, null, null, null]);
    expect((await community.lastPostTargets(p.user.id, null)).postId).toBe(post.post.id);
  });
});

/* ------------------------------------------------------------------ the numbers */

describe("R1454 the numbers sync tells a gone post from a post with no insights", () => {
  test("targetInsights: GONE (worked out, so marked inferred) when the post is not there, MEDIA_REJECTED when it is", async () => {
    keys.__setKeys({ instagram: { clientId: "c", clientSecret: "s" } } as never);
    const p = await person();
    const gone = await publish(p, "gone", 1);
    const story = await publish(p, "story", 1);
    const g = fakeGraph({ self: p.acct.platformUserId, gone: [gone.mediaId], refused: [story.mediaId] });
    const a = await insights.targetInsights(await loaded(gone.target.id));
    expect(a).toMatchObject({ status: "error", code: "GONE", inferred: true, message: "Instagram no longer has this post. It may have been deleted there." });
    const b = await insights.targetInsights(await loaded(story.target.id));
    expect(b).toMatchObject({ status: "error", code: "MEDIA_REJECTED", message: "Instagram didn't return numbers for this post." });
    expect(b.inferred).toBeUndefined();
    expect(g.exists).toEqual([gone.mediaId, story.mediaId]);
    expect(g.me).toBe(1);
  });

  test("the sync only flags, however often it misses; the creator's check records the delete; the numbers and the link are kept", async () => {
    keys.__setKeys({ instagram: { clientId: "c", clientSecret: "s" } } as never);
    const p = await person();
    const post = await publish(p, "sync", 1);
    await db.targetMetric.create({ data: { targetId: post.target.id, views: 120, likes: 3, capturedAt: new Date(Date.now() - 2 * HOUR) } });
    const g = fakeGraph({ self: p.acct.platformUserId, gone: [post.mediaId] });
    const asked = () => g.insights.filter((id) => id === post.mediaId).length;
    const t0 = new Date();

    const first = await sync.syncMetrics({ accountIds: [p.acct.id], now: t0 });
    expect([first.targets, first.synced]).toEqual([1, 0]);
    const perRound = asked();
    expect(perRound).toBeGreaterThan(0);
    expect([g.exists.length, g.me]).toEqual([1, 1]);
    let r = await row(post.target.id);
    expect([r.verifyState, r.removeMode, r.lastSyncError]).toEqual(["needs_verification", null, "NOT_FOUND"]);
    expect(r.missingSince?.getTime()).toBe(t0.getTime());
    expect(r.platformUrl).toContain("instagram.com");

    // Its cadence has not come round: nothing is asked.
    expect((await sync.syncMetrics({ accountIds: [p.acct.id], now: new Date(t0.getTime() + 60_000) })).targets).toBe(0);

    // Three more rounds, each well past CONFIRM_MS after the first miss: still only flagged.
    expect(sync.HOT_STALE_MS).toBeGreaterThanOrEqual(CONFIRM_MS);
    let at = t0.getTime();
    for (let i = 0; i < 3; i++) {
      at += sync.HOT_STALE_MS + 1000;
      expect((await sync.syncMetrics({ accountIds: [p.acct.id], now: new Date(at) })).targets).toBe(1);
      r = await row(post.target.id);
      expect([r.verifyState, r.removeMode, r.lastSyncError]).toEqual(["needs_verification", null, "NOT_FOUND"]);
      expect(r.missingSince?.getTime()).toBe(t0.getTime());
      expect(r.metricsCheckedAt?.getTime()).toBe(at);
      expect(r.platformUrl).toContain("instagram.com");
    }
    // While it is flagged only the existence check is asked: its numbers are not asked for again.
    expect(asked()).toBe(perRound);
    expect([g.exists.length, g.me]).toEqual([4, 4]);
    expect(await db.postNote.count({ where: { postId: post.post.id, kind: "sync" } })).toBe(0);

    // The creator presses Check now: the second miss by the library's rules, so the delete is recorded.
    const sum = await rec.reconcilePost(p.user.id, post.post.id, new Date(at + 1000));
    expect([sum.checked, sum.deleted]).toEqual([1, 1]);
    r = await row(post.target.id);
    expect(r).toMatchObject({ removeMode: "deleted", removedVia: "platform", platformUrl: null, verifyState: null });
    expect(r.lastUrl).toContain("instagram.com");
    expect(await db.targetMetric.count({ where: { targetId: post.target.id } })).toBe(1);
    expect((await db.postNote.findFirst({ where: { postId: post.post.id, kind: "sync" } }))?.body).toContain("checked twice");

    const before = asked();
    expect((await sync.syncMetrics({ accountIds: [p.acct.id], now: new Date(at + 7 * HOUR) })).targets).toBe(0);
    expect(asked()).toBe(before);
    // And the agent leaves it out from now on.
    expect((await community.lastPostTargets(p.user.id, null)).postId).toBeNull();
    expect(await community.gonePostPlatforms(p.user.id, null)).toEqual(["instagram"]);
  });
});

/* ------------------------------------------------------------------ wiring */

describe("R1454 wiring", () => {
  test("both readers ask the same check, and a miss noticed in the background only flags", () => {
    const post = src("lib/insights/post.ts");
    expect(post).toContain('import { platformErrorRef, postState, stateAfter } from "../social/post-gone";');
    expect(post).toContain("const flagged = t.missingSince ? await postState(platform, acct, t.platformPostId) : null;");
    expect(post).toContain('if (flagged === "gone") return { ...gone, inferred: true };');
    expect(post).toContain('if ((flagged ?? (await stateAfter(platform, acct, t.platformPostId, pe.code))) === "gone") return { ...gone, inferred: true };');
    expect(post).toContain('...(flagged === "up" ? { seen: true } : {})');
    expect(src("lib/insights/post-core.ts")).toContain("inferred?: boolean;");
    expect(src("lib/insights/post-core.ts")).toContain("seen?: boolean;");
    const c = src("lib/agent/community.ts");
    expect(c).toContain('import { applyVerify, noteMissing } from "../posts/reconcile";');
    expect(c).toContain('const state = practice ? "unknown" : await stateAfter(platform, acct, t.platformPostId, pe.code);');
    expect(c).toContain('if (state === "up" && t.missingSince) await applyVerify(t, "live", new Date(now)).catch(() => {});');
    expect(c).toContain("await noteMissing(t, new Date(now)).catch(() => {});");
    expect(c).not.toContain('applyVerify(t, "missing"');
    expect(c).toContain('if (t.missingSince) await applyVerify(t, "live", new Date(now)).catch(() => {});');
    expect(c).toContain('const up = [{ removeMode: null }, { removeMode: { not: "deleted" } }];');
    expect(c).toContain("...(withDeleted ? {} : { AND: [{ OR: up }] })");
    expect(c).toContain("removedAt: null, missingSince: null");
    const s = src("lib/analytics/sync.ts");
    expect(s).toContain('if (ins.seen) await applyVerify(t, "live", now).catch(() => {});');
    expect(s).toContain('if (ins.code === "GONE" && ins.inferred) await noteMissing(t, now).catch(() => {});');
    expect(s).toContain('else if (ins.code === "GONE") await applyVerify(t, "missing", now).catch(() => {});');
    expect(src("lib/posts/reconcile.ts")).toContain('return applyVerify(t, t.missingSince ? { error: "NOT_FOUND" } : "missing", now);');
  });
  test("the reply step only promises an older post it has found", () => {
    const t = src("lib/agent/tools/community.ts");
    expect(t).toContain("olderLeft = next.targetIds.length > 0;");
    expect(t).toContain("if (!olderLeft || gonePosts.length >= GONE_POSTS_PER_ASK) break;");
    expect(t).toContain("const goneOnly = await gonePostPlatforms(ctx.ownerId, ctx.scope, perms, input.platforms ?? null);");
    expect(t).toContain("const failedRead = summary.problems.find((p) => !p.gone);");
    expect(t).toContain("const goneCopy = summary.problems.find((p) => p.gone);");
  });
  test("the log lines carry error numbers, never a response body or a token", () => {
    expect(src("lib/agent/community.ts")).toContain('console.warn("[agent] comments read failed", { targetId, platform, code: pe.code, ref: platformErrorRef(pe.technical) });');
    expect(src("lib/insights/post.ts")).toContain("console.warn(`[insights] ${platform} ${t.id}: ${pe.code}${ref ? ` (${ref})` : \"\"}`);");
  });
  test("the docs say what happens", () => {
    const limits = src("docs/agent/LIMITATIONS.md");
    expect(limits).toContain("R1454");
    expect(limits).toContain("background reads only flag");
    expect(src("docs/agent/TOOLS.md")).toContain("(R1454)");
  });
});
