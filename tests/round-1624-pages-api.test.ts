/**
 * R1624 on the server: Calendar and Content take the page's own profiles (?account=id,id or all). The profile picked on
 * Home no longer narrows them, a member gets only their own accounts, and another studio's account finds nothing.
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
const g = globalThis as unknown as { __calUser?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__calUser !== undefined ? g.__calUser : realGetCurrentUser()) }));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let calRoute: typeof import("../app/api/calendar/route");
let postsRoute: typeof import("../app/api/posts/route");
const HOME = "ol_acct";

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  calRoute = await import("../app/api/calendar/route");
  postsRoute = await import("../app/api/posts/route");
}, 60_000);
afterAll(() => {
  delete g.__calUser;
  jar.delete(HOME);
});

let n = 0;
async function studio() {
  n++;
  const user = await db.user.create({ data: { name: "Pages", email: `r1624-p-${n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const acct = (platform: string, i: number) => db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `${platform}-p-${n}-${i}-${Date.now()}`, username: `me_${platform}_${i}`, accessToken: encrypt("tok"), status: "connected", createdAt: new Date(Date.UTC(2026, 0, i)) } });
  const ig1 = await acct("instagram", 1);
  const ig2 = await acct("instagram", 2);
  const yt = await acct("youtube", 3);
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "v.mp4", storageKey: `r1624p/${Date.now()}-${Math.random()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 20, width: 1080, height: 1920, status: "ready" } });
  const mk = (title: string, platform: string, socialAccountId: string | null, d: number) =>
    db.post.create({ data: { userId: user.id, mediaId: media.id, title, status: "scheduled", scheduledAt: new Date(Date.UTC(2030, 0, d, 10)), targets: { create: [{ platform, socialAccountId }] } } });
  await mk("On one", "instagram", ig1.id, 7);
  await mk("On two", "instagram", ig2.id, 8);
  await mk("On tube", "youtube", yt.id, 9);
  await mk("Untied", "instagram", null, 10);
  return { user, ig1, ig2, yt };
}
const as = (user: { createdAt: Date }, scope: string[] | null = null) => (g.__calUser = { ...user, role: scope ? "editor" : "owner", scope, joinedAt: user.createdAt, actor: null });
const get = (url: string) => new NextRequest(`http://localhost${url}`, { headers: { origin: "http://localhost", host: "localhost" } });
const titles = (b: { posts: { title: string }[] }) => b.posts.map((p) => p.title).sort();
const calendar = async (qs: string) => titles(await (await calRoute.GET(get(`/api/calendar?list=range&from=${new Date(Date.UTC(2030, 0, 6)).toISOString()}&to=${new Date(Date.UTC(2030, 0, 13)).toISOString()}${qs}`), { params: {} } as never)).json());
const content = async (qs: string) => titles(await (await postsRoute.GET(get(`/api/posts?library=1${qs}`), { params: {} } as never)).json());

describe("the page's own profiles", () => {
  test("several platforms at once; a post not tied yet comes with its platform's default account only", async () => {
    const { user, ig1, ig2, yt } = await studio();
    as(user);
    for (const read of [calendar, content]) {
      expect(await read(`&account=${ig2.id},${yt.id}`)).toEqual(["On tube", "On two"]);
      expect(await read(`&account=${ig1.id}`)).toEqual(["On one", "Untied"]);
      expect(await read("&account=all")).toEqual(["On one", "On tube", "On two", "Untied"]);
    }
  });

  test("the profile picked on Home narrows a read that names none, never the page's own pick or All", async () => {
    const { user, ig1, ig2, yt } = await studio();
    as(user);
    jar.set(HOME, { value: ig2.id, opts: {} });
    try {
      for (const read of [calendar, content]) {
        expect(await read("")).toEqual(["On two"]);
        expect(await read(`&account=${yt.id}`)).toEqual(["On tube"]);
        expect(await read(`&account=${ig1.id}`)).toEqual(["On one", "Untied"]);
        expect(await read("&account=all")).toEqual(["On one", "On tube", "On two", "Untied"]);
      }
    } finally {
      jar.delete(HOME);
    }
  });

  test("a member reads only their own accounts, whatever is asked; another studio's account finds nothing", async () => {
    const mine = await studio();
    const other = await studio();
    as(mine.user, [mine.ig2.id]);
    for (const read of [calendar, content]) {
      // Of the accounts this member has, ig2 is Instagram's default, so the untied post is theirs too, as under Home's pick.
      expect(await read(`&account=${mine.ig1.id},${mine.ig2.id}`)).toEqual(["On two", "Untied"]);
      expect(await read(`&account=${mine.ig1.id}`)).toEqual([]);
    }
    as(mine.user);
    for (const read of [calendar, content]) expect(await read(`&account=${other.ig1.id}`)).toEqual([]);
  });

  test("the calendar's counts follow the profiles", async () => {
    const { user, ig2 } = await studio();
    as(user);
    const upcoming = async (qs: string) => (await (await calRoute.GET(get(`/api/calendar?list=summary${qs}`), { params: {} } as never)).json()).summary.upcoming;
    expect(await upcoming("&account=all")).toBe(4);
    expect(await upcoming(`&account=${ig2.id}`)).toBe(1);
  });
});
