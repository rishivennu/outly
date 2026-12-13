/**
 * R1483: a Threads reply answered from Outlly read "Replied" right after sending, but "needs a reply" again after a
 * reload. The account's own names came only from media.account, and a text post has no media, so the owner's reply
 * in the conversation was not recognised. Every comment now carries its account's own names (owner).
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import type { InboxComment } from "../lib/inbox";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

let view: typeof import("../components/inbox/InboxView");
let inboxMod: typeof import("../lib/inbox");
let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
beforeAll(async () => {
  view = await import("../components/inbox/InboxView");
  inboxMod = await import("../lib/inbox");
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
}, 60_000);

const comment = (o: Partial<InboxComment> = {}): InboxComment =>
  ({ id: "c1", text: "Hello", authorName: "@a_fan", createdAt: "2026-01-01T00:00:00Z", targetId: "t1", postId: "p1", platform: "threads", postTitle: "Words only", postUrl: null, media: null, accountId: "acc1", canReply: true, read: null, archived: false, hidden: false, canHide: true, canDelete: false, replies: [], ...o }) as InboxComment;
const reply = (authorName: string) => ({ id: `r-${authorName}`, text: "Thanks!", authorName, createdAt: "2026-01-01T00:05:00Z", parentId: "c1" });

describe("a reply by the account owner answers the comment, with no media", () => {
  test("Threads text post: the owner's reply in the conversation counts after a reload", () => {
    const c = comment({ owner: ["@maya_r"], replies: [reply("@maya_r")] as InboxComment[] });
    const mine = view.ownNames([c]);
    expect(view.hasOwnReply(c, mine)).toBe(true);
    expect(view.commentsWaiting([c])).toBe(0);
  });
  test("handles match without the @ and in any case; another person's reply does not count", () => {
    expect(view.hasOwnReply(comment({ owner: ["maya_r"], replies: [reply("@Maya_R")] as InboxComment[] }), new Set())).toBe(true);
    const other = comment({ owner: ["@maya_r"], replies: [reply("@someone")] as InboxComment[] });
    expect(view.hasOwnReply(other, view.ownNames([other]))).toBe(false);
    expect(view.commentsWaiting([other])).toBe(1);
  });
  test("no owner and no media: still waiting, as before (nothing to compare with)", () => {
    expect(view.commentsWaiting([comment({ replies: [reply("@maya_r")] as InboxComment[] })])).toBe(1);
  });
  test("the owner's own top-level comment needs no reply", () => {
    expect(view.commentsWaiting([comment({ authorName: "@maya_r", owner: ["@maya_r"] })])).toBe(0);
  });
  test("Instagram and Facebook use the same rule (a Page replies under its name)", () => {
    expect(view.commentsWaiting([comment({ platform: "instagram", owner: ["@maya_r"], replies: [reply("@maya_r")] as InboxComment[] })])).toBe(0);
    expect(view.commentsWaiting([comment({ platform: "facebook", authorName: "A Fan", owner: ["Maya Bakes"], replies: [reply("Maya Bakes")] as InboxComment[] })])).toBe(0);
  });
});

describe("an author id decides over a name (YouTube channel, Facebook from.id)", () => {
  const page = (o: Partial<InboxComment> = {}) => comment({ platform: "facebook", authorName: "A Fan", authorId: "fan-1", owner: ["Maya Bakes"], ownerId: "page-1", ...o });
  test("a stranger with the Page's own name but another id is NOT the owner", () => {
    const c = page({ replies: [{ ...reply("Maya Bakes"), authorId: "stranger-9" }] as InboxComment[] });
    expect(view.hasOwnReply(c, view.ownNames([c]))).toBe(false);
    expect(view.commentsWaiting([c])).toBe(1);
    expect(view.commentsWaiting([page({ authorName: "Maya Bakes", authorId: "stranger-9" })])).toBe(1);
  });
  test("the same id is the owner, whatever the name says", () => {
    const c = page({ replies: [{ ...reply("Renamed Page"), authorId: "page-1" }] as InboxComment[] });
    expect(view.hasOwnReply(c, view.ownNames([c]))).toBe(true);
    expect(view.commentsWaiting([page({ authorName: "Old name", authorId: "page-1" })])).toBe(0);
  });
  test("YouTube: the channel id decides; no author id falls back to the name", () => {
    const yt = (r: Partial<InboxComment>) => comment({ platform: "youtube", authorName: "A Fan", authorId: "UCfan", owner: ["Maya Bakes"], ownerId: "UCmaya", replies: [{ ...reply("Maya Bakes"), ...r }] as InboxComment[] });
    expect(view.commentsWaiting([yt({ authorId: "UCother" })])).toBe(1);
    expect(view.commentsWaiting([yt({ authorId: "UCmaya" })])).toBe(0);
    expect(view.commentsWaiting([yt({})])).toBe(0);
  });
  test("the parsers keep the author id", async () => {
    const fb = await import("../lib/social/facebook");
    expect(fb.fbComment({ id: "c", from: { id: "fan-1", name: "A Fan" } }).authorId).toBe("fan-1");
    expect(fb.fbComment({ id: "c" }).authorId).toBeUndefined();
  });
});

describe("ownerNames and the server", () => {
  test("the handle everywhere; the display name only where the platform prints names", () => {
    expect(inboxMod.ownerNames({ platform: "threads", username: "@maya_r", displayName: "Maya" })).toEqual(["@maya_r"]);
    expect(inboxMod.ownerNames({ platform: "youtube", username: "@mayabakes", displayName: "Maya Bakes" })).toEqual(["@mayabakes", "Maya Bakes"]);
    expect(inboxMod.ownerNames({ platform: "facebook", username: "Maya Bakes", displayName: "Maya Bakes" })).toEqual(["Maya Bakes"]);
    expect(inboxMod.ownerNames({ platform: "instagram", username: " ", displayName: null })).toEqual([]);
  });
  test("every comment and reply from inbox() carries its account's names, also on a text post", async () => {
    const user = await db.user.create({ data: { name: "Ow", email: `r1483-owner-${Date.now()}@test.dev`, passwordHash: "x" } });
    const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "threads", platformUserId: `mock-threads-owner-${Date.now()}`, username: "@maya_r", accessToken: encrypt("tok"), status: "connected" } });
    const post = await db.post.create({ data: { userId: user.id, status: "published", title: "Words only" } });
    const target = await db.postTarget.create({ data: { postId: post.id, platform: "threads", socialAccountId: acct.id, platformStatus: "published", platformPostId: `r1483owner-${Date.now()}`, practice: true, publishedAt: new Date() } });
    const mine = (await inboxMod.inbox(user.id)).comments.filter((c) => c.targetId === target.id);
    expect(mine.length).toBeGreaterThan(0);
    for (const c of mine) {
      expect(c.media).toBeNull();
      expect(c.owner).toEqual(["@maya_r"]);
      expect(c.ownerId).toBe(acct.platformUserId);
      for (const r of (c.replies ?? []) as InboxComment[]) expect(r.owner).toEqual(["@maya_r"]);
    }
  });
});
