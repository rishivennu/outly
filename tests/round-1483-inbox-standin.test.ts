/**
 * R1483: a disconnect and a new connect left older posts on the disconnected account row while the same account was
 * connected again as a new row, so the Inbox said "Reconnect" for each. Such a post is now read, answered and
 * moderated through the connected stand-in (same user and platform: the same platform user id, else the only
 * connected account with the same handle). Any platform; no data is moved.
 */
import { beforeAll, describe, expect, mock, test } from "bun:test";
import type { SocialAccount } from "@prisma/client";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let inboxMod: typeof import("../lib/inbox");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  inboxMod = await import("../lib/inbox");
}, 60_000);

let n = 0;
type P = "threads" | "instagram" | "youtube";
const account = (userId: string, platform: P, platformUserId: string, username: string, status = "connected") =>
  db.socialAccount.create({ data: { userId, platform, platformUserId, username, accessToken: encrypt(status === "connected" ? "tok" : ""), status } });

/** A published post on an account that was disconnected; `next` connects the same person again as a new row. */
async function reconnected(platform: P = "threads", next: { handle?: string; none?: boolean } = {}) {
  n++;
  const user = await db.user.create({ data: { name: "Re", email: `r1483-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const old = await account(user.id, platform, `mock-${platform}-old-${n}`, "@maya_r", "disconnected");
  const fresh = next.none ? null : await account(user.id, platform, `mock-${platform}-new-${n}`, next.handle ?? "@Maya_R");
  const post = await db.post.create({ data: { userId: user.id, status: "published", title: `Older post ${n}` } });
  const target = await db.postTarget.create({ data: { postId: post.id, platform, socialAccountId: old.id, platformStatus: "published", platformPostId: `r1483media-${n}`, practice: true, publishedAt: new Date() } });
  return { user, old, fresh, target };
}
const notConnected = (r: Awaited<ReturnType<typeof inboxMod.inbox>>, targetId: string) => r.errors.filter((e) => e.targetId === targetId && e.code === "NOT_CONNECTED");

describe("Inbox reads an older post through the account connected again", () => {
  for (const platform of ["threads", "instagram", "youtube"] as const)
    test(`${platform}: no Reconnect, comments carry the connected account`, async () => {
      const f = await reconnected(platform);
      const r = await inboxMod.inbox(f.user.id);
      expect(notConnected(r, f.target.id)).toEqual([]);
      const mine = r.comments.filter((c) => c.targetId === f.target.id);
      expect(mine.length).toBeGreaterThan(0);
      expect(new Set(mine.map((c) => c.accountId))).toEqual(new Set([f.fresh!.id]));
    });

  test("nothing connected again: the post still says Reconnect", async () => {
    const f = await reconnected("threads", { none: true });
    expect(notConnected(await inboxMod.inbox(f.user.id), f.target.id)).toHaveLength(1);
  });
  test("a different handle is a different account: still Reconnect", async () => {
    const f = await reconnected("threads", { handle: "@someone_else" });
    expect(notConnected(await inboxMod.inbox(f.user.id), f.target.id)).toHaveLength(1);
  });
  test("two connected accounts with that handle is a guess, so none is used", async () => {
    const f = await reconnected("threads");
    await account(f.user.id, "threads", `mock-threads-twin-${n}`, "maya_r");
    expect(notConnected(await inboxMod.inbox(f.user.id), f.target.id)).toHaveLength(1);
  });
  test("another person's account with the same handle never stands in", async () => {
    const f = await reconnected("threads", { none: true });
    const other = await db.user.create({ data: { name: "Ot", email: `r1483-other-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
    await account(other.id, "threads", `mock-threads-other-${n}`, "@maya_r");
    expect(notConnected(await inboxMod.inbox(f.user.id), f.target.id)).toHaveLength(1);
  });
  test("the same handle on another platform never stands in", async () => {
    const f = await reconnected("threads", { none: true });
    await account(f.user.id, "instagram", `mock-instagram-side-${n}`, "@maya_r");
    expect(notConnected(await inboxMod.inbox(f.user.id, "threads"), f.target.id)).toHaveLength(1);
  });
});

describe("connectedStandIn", () => {
  test("connected is itself; the same platform user id wins over a handle; scope is kept; nothing for no account", async () => {
    const f = await reconnected("threads");
    expect((await inboxMod.connectedStandIn(f.fresh, "threads"))!.id).toBe(f.fresh!.id);
    expect(await inboxMod.connectedStandIn(null, "threads")).toBeNull();
    const twin = await account(f.user.id, "threads", `mock-threads-same-${n}`, "@another_name");
    const sameId = { ...f.old, platformUserId: twin.platformUserId } as SocialAccount;
    expect((await inboxMod.connectedStandIn(sameId, "threads"))!.id).toBe(twin.id);
    expect((await inboxMod.connectedStandIn(f.old, "threads"))!.id).toBe(f.fresh!.id);
    expect(await inboxMod.connectedStandIn(f.old, "threads", [f.old.id])).toBeNull();
    expect((await inboxMod.connectedStandIn(f.old, "threads", [f.old.id, f.fresh!.id]))!.id).toBe(f.fresh!.id);
    const memo = new Map<string, SocialAccount | null>();
    await inboxMod.connectedStandIn(f.old, "threads", null, memo);
    expect(memo.get(f.old.id)!.id).toBe(f.fresh!.id);
  });
  test("an account that needs reconnecting is stood in for the same way", async () => {
    const f = await reconnected("instagram");
    await db.socialAccount.update({ where: { id: f.old.id }, data: { status: "needs_reconnect" } });
    expect(notConnected(await inboxMod.inbox(f.user.id), f.target.id)).toEqual([]);
  });
});

describe("writes need the same platform user id; a handle match is for reading only", () => {
  test("a handle-only stand-in: the comments show, but a reply, hide or delete still asks to reconnect", async () => {
    const f = await reconnected("threads");
    const c = (await inboxMod.inbox(f.user.id)).comments.find((x) => x.targetId === f.target.id)!;
    expect(c.accountId).toBe(f.fresh!.id);
    const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e?.code ?? "other");
    expect(await code(inboxMod.replyToComment(f.user.id, f.target.id, c.id, "Thanks!"))).toBe("NOT_CONNECTED");
    for (const action of ["hide", "unhide", "delete"] as const) expect(await code(inboxMod.moderateComment(f.user.id, f.target.id, c.id, action))).toBe("NOT_CONNECTED");
  });
  test("the write rule: the same platform user id stands in, a handle alone does not, and scope still holds", async () => {
    const f = await reconnected("threads");
    expect(await inboxMod.connectedStandIn(f.old, "threads", null, undefined, true)).toBeNull();
    expect((await inboxMod.connectedStandIn(f.old, "threads", null, undefined, false))!.id).toBe(f.fresh!.id);
    // Two rows can't share a platform user id (unique per user and platform), so the old row is read with the new id.
    const sameId = { ...f.old, platformUserId: f.fresh!.platformUserId } as SocialAccount;
    expect((await inboxMod.connectedStandIn(sameId, "threads", null, undefined, true))!.id).toBe(f.fresh!.id);
    expect(await inboxMod.connectedStandIn(sameId, "threads", [f.old.id], undefined, true)).toBeNull();
    expect((await inboxMod.connectedStandIn(f.fresh, "threads", null, undefined, true))!.id).toBe(f.fresh!.id);
  });
  test("with nothing connected again, replying still asks to reconnect", async () => {
    const f = await reconnected("threads", { none: true });
    const err = await inboxMod.replyToComment(f.user.id, f.target.id, "c1", "Hi").then(() => null, (e: { code?: string }) => e);
    expect(err?.code).toBe("NOT_CONNECTED");
  });
});
