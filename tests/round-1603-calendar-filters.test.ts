/**
 * R1603 spec 5 on the server: the account filter takes several profiles (a post on any of them), the accounts the
 * Calendar gets carry avatar and display name, and the quick bar's pick is remembered per workspace.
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
let prefsRoute: typeof import("../app/api/calendar/prefs/route");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  calRoute = await import("../app/api/calendar/route");
  prefsRoute = await import("../app/api/calendar/prefs/route");
}, 60_000);
afterAll(() => {
  delete g.__calUser;
});

let n = 0;
async function studio() {
  n++;
  const user = await db.user.create({ data: { name: "Cal", email: `r1603-f-${n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  const acct = (platform: string, i: number, extra: Record<string, unknown> = {}) =>
    db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `${platform}-${n}-${i}-${Date.now()}`, username: `me_${platform}_${i}`, accessToken: encrypt("tok"), status: "connected", ...extra } });
  const ig1 = await acct("instagram", 1, { displayName: "Studio One", avatar: "https://cdn.test.dev/a1.jpg" });
  const ig2 = await acct("instagram", 2);
  const ig3 = await acct("instagram", 3);
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "v.mp4", storageKey: `r1603f/${Date.now()}-${Math.random()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 20, width: 1080, height: 1920, status: "ready" } });
  const mk = (title: string, accountId: string, d: number) =>
    db.post.create({ data: { userId: user.id, mediaId: media.id, title, status: "scheduled", scheduledAt: new Date(Date.UTC(2030, 0, d, 10)), targets: { create: [{ platform: "instagram", socialAccountId: accountId }] } } });
  await mk("On one", ig1.id, 7);
  await mk("On two", ig2.id, 8);
  await mk("On three", ig3.id, 9);
  return { user, ig1, ig2, ig3 };
}
const as = (user: { id: string; createdAt: Date }) => (g.__calUser = { ...user, role: "owner", scope: null, joinedAt: user.createdAt, actor: null });
const req = (url: string, init: { method?: string; body?: string } = {}) => new NextRequest(`http://localhost${url}`, { ...init, headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" } });
const range = (qs: string) => calRoute.GET(req(`/api/calendar?list=range&from=${new Date(Date.UTC(2030, 0, 6)).toISOString()}&to=${new Date(Date.UTC(2030, 0, 13)).toISOString()}${qs}`), { params: {} } as never);
const titles = (b: { posts: { title: string }[] }) => b.posts.map((p) => p.title).sort();

describe("several profiles", () => {
  test("account=a,b shows posts on either, one id still works, platform alone shows all", async () => {
    const { user, ig1, ig2 } = await studio();
    as(user);
    expect(titles(await (await range(`&platform=instagram&account=${ig1.id},${ig2.id}`)).json())).toEqual(["On one", "On two"]);
    expect(titles(await (await range(`&account=${ig2.id}`)).json())).toEqual(["On two"]);
    expect(titles(await (await range("&platform=instagram")).json())).toEqual(["On one", "On three", "On two"]);
  });
  test("the accounts list carries avatar and display name, never tokens", async () => {
    const { user, ig1 } = await studio();
    as(user);
    const body = await (await range("")).json();
    const one = body.accounts.find((a: { id: string }) => a.id === ig1.id);
    expect(one).toMatchObject({ name: "me_instagram_1", displayName: "Studio One", avatar: "https://cdn.test.dev/a1.jpg", status: "connected" });
    expect(JSON.stringify(body.accounts)).not.toContain("tok");
  });
});

describe("remembered pick", () => {
  test("saved per workspace and read back; junk is refused", async () => {
    const { user, ig1 } = await studio();
    as(user);
    expect(await (await prefsRoute.GET(req("/api/calendar/prefs"), { params: {} } as never)).json()).toEqual({ pick: null });
    const put = await prefsRoute.PUT(req("/api/calendar/prefs", { method: "PUT", body: JSON.stringify({ platform: "instagram", accounts: [ig1.id, ig1.id] }) }), { params: {} } as never);
    expect(put.status).toBe(200);
    expect(await (await prefsRoute.GET(req("/api/calendar/prefs"), { params: {} } as never)).json()).toEqual({ pick: { platform: "instagram", accounts: [ig1.id] } });
    const bad = await prefsRoute.PUT(req("/api/calendar/prefs", { method: "PUT", body: JSON.stringify({ platform: "myspace", accounts: [] }) }), { params: {} } as never);
    expect(bad.status).toBe(400);
    const other = await studio();
    as(other.user);
    expect(await (await prefsRoute.GET(req("/api/calendar/prefs"), { params: {} } as never)).json()).toEqual({ pick: null });
  });
  test("R1624: profiles are kept without a platform, since the bar picks over any of them", async () => {
    const { user, ig1 } = await studio();
    as(user);
    await prefsRoute.PUT(req("/api/calendar/prefs", { method: "PUT", body: JSON.stringify({ platform: null, accounts: [ig1.id] }) }), { params: {} } as never);
    expect(await (await prefsRoute.GET(req("/api/calendar/prefs"), { params: {} } as never)).json()).toEqual({ pick: { platform: null, accounts: [ig1.id] } });
  });
});
