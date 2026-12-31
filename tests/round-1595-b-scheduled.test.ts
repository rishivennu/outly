/**
 * R1595 lane B: scheduled retrieval by destination (lib/agent/services/scheduled.ts) against the test database.
 * A post whose YouTube copy went out still has its Instagram copy scheduled; paging never caps silently; another
 * creator's posts never show; targets on accounts outside the resolved ones are counted, never listed.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";

mock.module("next/headers", () => ({ cookies: () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }), headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));

let db: typeof import("../lib/db").db;
let svc: typeof import("../lib/agent/services/scheduled");
let encrypt: (s: string) => string;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  svc = await import("../lib/agent/services/scheduled");
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
});

const HOUR = 3_600_000;
const NOW = new Date(Date.UTC(2031, 0, 10, 12));
const at = (h: number) => new Date(NOW.getTime() + h * HOUR);
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function creator() {
  const t = tag();
  const user = await db.user.create({ data: { name: `S${t}`, email: `r1595b-s-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const account = (platform: string, username: string | null) => db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${t}`, username, accessToken: encrypt("tok"), status: "connected" } });
  return { user, ig: await account("instagram", "maya"), yt: await account("youtube", "mayatube"), t };
}
type C = Awaited<ReturnType<typeof creator>>;
let seq = 0;
async function post(c: C, when: Date, targets: { platform: "instagram" | "youtube"; status: string; account?: string | null; caption?: string }[], o: { status?: string; format?: string } = {}) {
  const n = ++seq;
  const p = await db.post.create({ data: { userId: c.user.id, status: o.status ?? "scheduled", scheduledAt: when, title: `Post ${n}`, format: o.format ?? "video" } });
  for (const x of targets) {
    const account = x.account === undefined ? (x.platform === "instagram" ? c.ig.id : c.yt.id) : x.account;
    await db.postTarget.create({ data: { postId: p.id, platform: x.platform, socialAccountId: account, caption: x.caption ?? "", description: x.caption ?? "", platformStatus: x.status } });
  }
  return p;
}
const q = (c: C, o: Partial<import("../lib/agent/contract").ScheduledQuery> = {}) => ({ ownerId: c.user.id, scope: null, accountIds: [c.ig.id, c.yt.id], ...o });

describe("R1595 scheduled destinations", () => {
  test("by destination, not by the post rollup: a half-published post still shows its waiting copy", async () => {
    const c = await creator();
    const half = await post(c, at(2), [{ platform: "youtube", status: "published" }, { platform: "instagram", status: "pending", caption: "Out on Friday, all week" }], { status: "publishing" });
    const queued = await post(c, at(3), [{ platform: "instagram", status: "queued" }]);
    await post(c, at(4), [{ platform: "instagram", status: "pending" }], { status: "draft" });
    await post(c, at(-2), [{ platform: "instagram", status: "pending" }]);
    await post(c, at(5), [{ platform: "instagram", status: "failed" }], { status: "failed" });
    const page = await svc.scheduledTargets(q(c), { now: NOW });
    expect(page.rows.map((r) => [r.postId, r.platform, r.status])).toEqual([
      [half.id, "instagram", "pending"],
      [queued.id, "instagram", "queued"],
    ]);
    expect(page.total).toBe(2);
    expect(page.nextCursor).toBeNull();
    expect(page.rows[0]).toMatchObject({ handle: "@maya", contentType: "reel", caption: { state: "ok", field: "caption" } });
    expect(page.rows[1].caption.state).toBe("empty");
    const yt = await svc.scheduledTargets(q(c, { platforms: ["youtube"] }), { now: NOW });
    expect(yt.rows).toHaveLength(0);
  }, 60_000);

  test("more than a page: soonest first, every row once across pages, total counts them all", async () => {
    const c = await creator();
    for (let i = 0; i < 35; i++) await post(c, at(1 + (i % 7)), [{ platform: "instagram", status: "pending" }]);
    const first = await svc.scheduledTargets(q(c), { now: NOW });
    expect(first.rows).toHaveLength(svc.PAGE_SIZE);
    expect(first.total).toBe(35);
    expect(first.nextCursor).not.toBeNull();
    const second = await svc.scheduledTargets(q(c, { cursor: first.nextCursor }), { now: NOW });
    expect(second.rows).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
    const all = [...first.rows, ...second.rows];
    expect(new Set(all.map((r) => r.targetId)).size).toBe(35);
    const times = all.map((r) => r.scheduledAt);
    expect([...times].sort()).toEqual(times);
    const every = await svc.allScheduledTargets(q(c), { now: NOW });
    expect(every.rows).toHaveLength(35);
    expect(every.truncated).toBe(false);
    expect(svc.decodeCursor("not a cursor")).toBeNull();
    // REVIEW2 N6: a time no Date can hold is junk, read as the first page, never a 500.
    const junk = Buffer.from(JSON.stringify([1e20, "x"])).toString("base64url");
    expect(svc.decodeCursor(junk)).toBeNull();
    expect((await svc.scheduledTargets(q(c, { cursor: junk }), { now: NOW })).rows).toHaveLength(svc.PAGE_SIZE);
  }, 60_000);

  test("a range, another creator, accounts not resolved, and destinations with no account", async () => {
    const c = await creator();
    const other = await creator();
    await post(other, at(2), [{ platform: "instagram", status: "pending" }]);
    const mine = await post(c, at(2), [{ platform: "instagram", status: "pending" }]);
    await post(c, at(30), [{ platform: "instagram", status: "pending" }]);
    await post(c, at(3), [{ platform: "youtube", status: "pending" }]);
    await post(c, at(3), [{ platform: "youtube", status: "pending" }]);
    await post(c, at(4), [{ platform: "instagram", status: "pending", account: null }]);
    const page = await svc.scheduledTargets(q(c, { accountIds: [c.ig.id], to: at(24) }), { now: NOW });
    expect(page.rows.map((r) => r.postId)).toEqual([mine.id]);
    expect(page.restricted).toEqual([{ accountId: c.yt.id, handle: "@mayatube", platform: "youtube", count: 2 }]);
    expect(page.unlinked).toBe(1);
    // A member limited to Instagram never hears about the YouTube account.
    const member = await svc.scheduledTargets(q(c, { scope: [c.ig.id], accountIds: [c.ig.id], to: at(24) }), { now: NOW });
    expect(member.restricted).toEqual([]);
    expect(member.rows.map((r) => r.postId)).toEqual([mine.id]);
    const none = await svc.scheduledTargets(q(c, { accountIds: [] }), { now: NOW });
    expect(none.rows).toEqual([]);
    expect(none.total).toBe(0);
  }, 60_000);
});
