/**
 * R1603 L3 (R1601 leftover): PATCH /api/posts/[id] on one part of a split item (Post.splitGroup) renames the item:
 * title and story reach its draft and scheduled parts, never a part that already went out, never another group, and
 * each part keeps its own place's caption.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";

const jar: Map<string, { value: string; opts: Record<string, unknown> }> = ((globalThis as { __testCookieJar?: Map<string, { value: string; opts: Record<string, unknown> }> }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));
const g = globalThis as unknown as { __splitUser?: unknown; __queueBackend?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__splitUser !== undefined ? g.__splitUser : realGetCurrentUser()) }));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let one: typeof import("../app/api/posts/[id]/route");
let previousBackend: unknown;

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async () => undefined, waiting: async () => true };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  one = await import("../app/api/posts/[id]/route");
}, 60_000);
afterAll(() => {
  delete g.__splitUser;
  g.__queueBackend = previousBackend;
});

let n = 0;
async function creator() {
  n++;
  const user = await db.user.create({ data: { name: "Split", email: `r1603-s-${n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1603s/${n}-${Date.now()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  const ig = await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `mock-ig-${n}-${Date.now()}`, username: "me_instagram", accessToken: encrypt("tok"), status: "connected" } });
  const yt = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `mock-yt-${n}-${Date.now()}`, username: "me_youtube", accessToken: encrypt("tok"), status: "connected" } });
  g.__splitUser = { ...user, role: "owner", joinedAt: user.createdAt, actor: null, scope: null };
  const part = (platform: string, accountId: string, extra: Record<string, unknown>) =>
    db.post.create({ data: { userId: user.id, mediaId: media.id, title: "Old name", story: "old story", ...extra, targets: { create: [{ platform, socialAccountId: accountId, caption: `${platform} words` }] } } });
  return { user, ig, yt, part };
}
const req = (path: string, body: unknown) =>
  new NextRequest(`http://localhost${path}`, { method: "PATCH", body: JSON.stringify(body), headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" } });
const inDays = (d: number) => new Date(Date.now() + d * 864e5);

describe("PATCH on a split part", () => {
  test("title and story reach the draft and scheduled parts only", async () => {
    const { user, ig, yt, part } = await creator();
    const a = await part("instagram", ig.id, { splitGroup: "grp_one", status: "draft" });
    const b = await part("youtube", yt.id, { splitGroup: "grp_one", status: "scheduled", scheduledAt: inDays(3) });
    const sent = await part("instagram", ig.id, { splitGroup: "grp_one", status: "published", publishedAt: inDays(-1) });
    const other = await part("instagram", ig.id, { splitGroup: "grp_two", status: "draft" });
    const lone = await part("instagram", ig.id, { status: "draft" });
    const r = await one.PATCH(req(`/api/posts/${a.id}`, { title: "New name", story: "new story" }), { params: { id: a.id } });
    expect(r.status).toBe(200);
    const rows = new Map((await db.post.findMany({ where: { userId: user.id } })).map((p) => [p.id, p]));
    expect([rows.get(a.id)!.title, rows.get(b.id)!.title]).toEqual(["New name", "New name"]);
    expect(rows.get(b.id)!.story).toBe("new story");
    expect(rows.get(sent.id)!.title).toBe("Old name");
    expect(rows.get(other.id)!.title).toBe("Old name");
    expect(rows.get(lone.id)!.title).toBe("Old name");
    const yCap = await db.postTarget.findFirstOrThrow({ where: { postId: b.id } });
    expect(yCap.caption).toBe("youtube words");
  });

  test("a caption-only edit leaves the other parts alone", async () => {
    const { user, ig, yt, part } = await creator();
    const a = await part("instagram", ig.id, { splitGroup: "grp_cap", status: "draft" });
    const b = await part("youtube", yt.id, { splitGroup: "grp_cap", status: "draft" });
    const before = (await db.post.findUniqueOrThrow({ where: { id: b.id } })).updatedAt.getTime();
    const r = await one.PATCH(req(`/api/posts/${a.id}`, { targets: [{ platform: "instagram", caption: "only here" }] }), { params: { id: a.id } });
    expect(r.status).toBe(200);
    const bRow = await db.post.findUniqueOrThrow({ where: { id: b.id } });
    expect(bRow.title).toBe("Old name");
    expect(bRow.updatedAt.getTime()).toBe(before);
    expect((await db.postTarget.findFirstOrThrow({ where: { postId: b.id } })).caption).toBe("youtube words");
    expect(await db.post.count({ where: { userId: user.id } })).toBe(2);
  });
});
