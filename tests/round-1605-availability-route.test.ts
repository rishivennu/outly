/**
 * R1605 GET /api/schedule/availability against the test database with a real signed session: only the signed-in
 * owner's posts on the accounts asked for (another owner's account id is ignored), counted per account and per day
 * in the creator's zone, a bounded window (span capped, truncated flag) and never a cached answer.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import { addDays, atLocal, civilAt, civilKey } from "../lib/agent/dates-core";
import type { AvailabilityJson } from "../lib/schedule/availability-core";

const jar = new Map<string, string>();
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  has: (k: string) => jar.has(k),
  set: (k: string | { name: string; value: string }, v?: string) => void (typeof k === "object" ? jar.set(k.name, k.value) : jar.set(k, v ?? "")),
  delete: (k: string | { name: string }) => jar.delete(typeof k === "object" ? k.name : k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const TZ = "Asia/Kolkata";
let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let auth: typeof import("../lib/auth");
let avRoute: typeof import("../app/api/schedule/availability/route");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  auth = await import("../lib/auth");
  avRoute = await import("../app/api/schedule/availability/route");
}, 60_000);
beforeEach(() => jar.clear());
afterAll(() => jar.clear());

const H = { cookie: "studio_session=test", origin: "http://localhost", host: "localhost" };
const ctx = () => ({ params: {} }) as never;
let n = 0;
async function creator() {
  const u = await db.user.create({ data: { name: "Av", email: `r1605-${++n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: TZ } });
  const accounts: Record<string, string> = {};
  for (const p of ["instagram", "youtube", "facebook"]) accounts[p] = (await db.socialAccount.create({ data: { userId: u.id, platform: p, platformUserId: `${p}-${u.id}`, username: `me_${p}`, accessToken: encrypt("tok"), status: "connected" } })).id;
  return { u, accounts };
}
const at = (days: number, h: number, min = 0) => atLocal(addDays(civilAt(new Date(), TZ), days), { h, min }, TZ);
const dayOf = (d: Date) => civilKey(civilAt(d, TZ));
async function booked(userId: string, when: Date, accountId: string, platform: string, title = "Already booked") {
  return db.post.create({ data: { userId, title, status: "scheduled", scheduledAt: when, targets: { create: [{ platform, socialAccountId: accountId, platformStatus: "pending" }] } } });
}
async function get(u: { id: string }, query: string) {
  jar.clear();
  await auth.createSession(u.id, { silent: true });
  const r = await avRoute.GET(new NextRequest(`http://localhost/api/schedule/availability?${query}`, { headers: H }), ctx());
  return { status: r.status, cache: r.headers.get("cache-control"), body: (await r.json()) as AvailabilityJson };
}

describe("GET /api/schedule/availability", () => {
  test("per account: Instagram busy twice, YouTube free; only the selected accounts; another owner's account is ignored", async () => {
    const { u, accounts } = await creator();
    const other = await creator();
    await booked(u.id, at(2, 8), accounts.instagram!, "instagram", "Morning reel");
    await booked(u.id, at(2, 12), accounts.instagram!, "instagram", "Noon reel");
    await booked(u.id, at(2, 9), accounts.facebook!, "facebook", "Not selected");
    await booked(other.u.id, at(2, 10), other.accounts.youtube!, "youtube", "Someone else");
    const r = await get(u, `accountIds=${accounts.instagram},${accounts.youtube},${other.accounts.youtube}&perDay=2`);
    expect(r.status).toBe(200);
    expect(r.cache).toContain("no-store");
    expect(r.body.accounts.map((a) => a.id).sort()).toEqual([accounts.instagram!, accounts.youtube!].sort());
    const ig = r.body.accounts.find((a) => a.id === accounts.instagram)!;
    expect(ig).toMatchObject({ upcoming: 2, busyDays: 1 });
    expect(ig.next?.title).toBe("Morning reel");
    expect(r.body.accounts.find((a) => a.id === accounts.youtube)!).toMatchObject({ upcoming: 0, busyDays: 0, next: null });
    const titles = r.body.items.map((i) => i.title);
    expect(titles).toEqual(expect.arrayContaining(["Morning reel", "Noon reel"]));
    expect(titles).not.toContain("Not selected");
    expect(titles).not.toContain("Someone else");
    const d = r.body.days.find((x) => x.key === dayOf(at(2, 8)))!;
    expect(d.accounts[accounts.instagram!]).toMatchObject({ posts: 2, room: false });
    expect(d.accounts[accounts.youtube!]).toMatchObject({ posts: 0, room: true });
    expect(d.state).toBe("partial");
  });

  test("days are the creator's zone: 23:30 and 00:30 IST fall on different days", async () => {
    const { u, accounts } = await creator();
    await booked(u.id, at(3, 23, 30), accounts.instagram!, "instagram", "Late");
    await booked(u.id, at(4, 0, 30), accounts.instagram!, "instagram", "Early");
    const r = await get(u, `accountIds=${accounts.instagram}`);
    expect(r.body.tz).toBe(TZ);
    const late = r.body.days.find((x) => x.key === dayOf(at(3, 12)))!;
    const early = r.body.days.find((x) => x.key === dayOf(at(4, 12)))!;
    expect(late.posts).toBe(1);
    expect(early.posts).toBe(1);
    expect(r.body.items.find((i) => i.id === late.items[0])!.title).toBe("Late");
  });

  test("the window is bounded and find returns dates with room on the selected accounts", async () => {
    const { u, accounts } = await creator();
    await booked(u.id, at(1, 10), accounts.instagram!, "instagram");
    const r = await get(u, `accountIds=${accounts.instagram}&span=500&find=3`);
    expect(r.body.span).toBe(62);
    expect(r.body.days).toHaveLength(62);
    expect(r.body.truncated).toBe(false);
    expect(r.body.found!.dates).toHaveLength(3);
    expect(r.body.found!.dates.map((x) => x.day)).not.toContain(dayOf(at(1, 10)));
  });

  test("a bad or far first day never reaches the window: not a date reads from today, a far one is capped at a year", async () => {
    const { u, accounts } = await creator();
    const today = dayOf(new Date());
    expect((await get(u, `accountIds=${accounts.instagram}&from=2026-13-45`)).body.from).toBe(today);
    const far = await get(u, `accountIds=${accounts.instagram}&from=2099-01-01`);
    expect(far.status).toBe(200);
    expect(far.body.from).toBe(civilKey(addDays(civilAt(new Date(), TZ), 365)));
  });

  test("platforms pick the owner's account; nobody signed in gets 401", async () => {
    const { u, accounts } = await creator();
    const r = await get(u, "platforms=youtube");
    expect(r.body.accounts.map((a) => a.id)).toEqual([accounts.youtube!]);
    jar.clear();
    const anon = await avRoute.GET(new NextRequest("http://localhost/api/schedule/availability?platforms=youtube", { headers: H }), ctx());
    expect(anon.status).toBe(401);
  });
});
