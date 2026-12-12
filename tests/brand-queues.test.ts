/**
 * Brand queues: each workspace (a client or brand, R1373) can keep its own weekly queue. One without its own uses the
 * studio's, so nothing changes until a workspace is given times. The queue a request books into is the one its
 * signed-in workspace pick names (cookie, checked by lib/auth), for the preview (/api/queue/next) and the booking
 * (launch with queue: true) alike; an API key has no pick and stays on the studio's queue. Settings names the queue it
 * changes in the body and the server checks it; a save without one (an older app) only ever touches the studio's.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import { nextOpenSlot, type Slot } from "../lib/slots";
import { slotsUrl } from "../components/settings/QueueSlotsCard";

const jar = new Map<string, string>();
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  has: (k: string) => jar.has(k),
  set: (k: string | { name: string; value: string }, v?: string) => void (typeof k === "object" ? jar.set(k.name, k.value) : jar.set(k, v ?? "")),
  delete: (k: string | { name: string }) => jar.delete(typeof k === "object" ? k.name : k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const g = globalThis as unknown as { __queueBackend?: unknown };
let previousBackend: unknown;

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let auth: typeof import("../lib/auth");
let keys: typeof import("../lib/api-keys");
let slotsServer: typeof import("../lib/slots-server");
let slotsRoute: typeof import("../app/api/queue/slots/route");
let nextRoute: typeof import("../app/api/queue/next/route");
let launchRoute: typeof import("../app/api/posts/[id]/launch/route");
let v1QueueNext: typeof import("../app/api/v1/queue/next/route");
let v1Posts: typeof import("../app/api/v1/posts/route");
let WS_COOKIE = "";
let WSP_COOKIE = "";

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async () => {} };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  auth = await import("../lib/auth");
  keys = await import("../lib/api-keys");
  slotsServer = await import("../lib/slots-server");
  slotsRoute = await import("../app/api/queue/slots/route");
  nextRoute = await import("../app/api/queue/next/route");
  launchRoute = await import("../app/api/posts/[id]/launch/route");
  v1QueueNext = await import("../app/api/v1/queue/next/route");
  v1Posts = await import("../app/api/v1/posts/route");
  ({ WS_COOKIE } = await import("../lib/team/roles"));
  ({ WSP_COOKIE } = await import("../lib/workspaces-core"));
}, 60_000);
beforeEach(() => jar.clear());
afterAll(() => {
  g.__queueBackend = previousBackend;
  jar.clear();
});

const DAY = 864e5;
const WITH = JSON.stringify(["workspaces", "shared-library"]);
const T = 60_000;
let n = 0;
const tag = () => `${++n}-${Date.now()}`;
const toMinute = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const everyDay = (...times: string[]): Slot[] => [0, 1, 2, 3, 4, 5, 6].flatMap((day) => times.map((time) => ({ day, time })));
/**
 * Seven hourly times a day (49 slots, under the limit), starting about half an hour ahead in a zone `offset` minutes
 * from UTC, plus `shift` minutes, so none sits on the lead-time edge while a test runs.
 */
function hourly(shift = 0, now = new Date(), offset = 0) {
  const local = new Date(now.getTime() + offset * 60_000);
  const start = local.getUTCHours() * 60 + Math.round((local.getUTCMinutes() + 30) / 5) * 5 + shift;
  const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return everyDay(...Array.from({ length: 7 }, (_, i) => hhmm((((start + i * 60) % 1440) + 1440) % 1440)));
}
const putOk = async (body: unknown) => {
  const r = await put(body);
  expect(r.status).toBe(200);
  return r;
};

/** An owner on a paid plan with workspaces, and two brands of one account each. */
async function studio(opts: { perks?: string; timezone?: string } = {}) {
  const t = tag();
  const user = await db.user.create({ data: { name: `Q ${t}`, email: `brandq-${t}@test.dev`, passwordHash: "x", timezone: opts.timezone ?? "UTC" } });
  const plan = await db.plan.create({ data: { slug: `brandq-${t}`, name: "Studio", priceMinor: 100, state: "hidden", perks: opts.perks ?? WITH } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 400 * DAY) } });
  const acct = async (i: number) => db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `brandq-${t}-${i}`, username: `q${t}${i}`, accessToken: encrypt("tok"), status: "connected" } });
  const a = await acct(0);
  const b = await acct(1);
  const spaceA = await db.brandProfile.create({ data: { ownerId: user.id, scopeKey: "acme", name: "Acme", objective: "sales", accountIds: JSON.stringify([a.id]) } });
  const spaceB = await db.brandProfile.create({ data: { ownerId: user.id, scopeKey: "zeta", name: "Zeta", objective: "sales", accountIds: JSON.stringify([b.id]) } });
  return { user, a, b, spaceA, spaceB };
}
type Studio = Awaited<ReturnType<typeof studio>>;

async function member(s: Studio, role: "editor" | "manager", accountIds: string[] | null) {
  const t = tag();
  const m = await db.user.create({ data: { name: `M ${t}`, email: `brandqm-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
  await db.teamMember.create({ data: { ownerId: s.user.id, userId: m.id, email: m.email, role, status: "active", tokenHash: `brandq-${t}`, accountIds: accountIds ? JSON.stringify(accountIds) : null } });
  return m;
}

/** Signs in for real (a signed session in the jar); `team` enters that owner's studio, `space` picks a workspace. */
async function signIn(u: { id: string }, opts: { team?: string; space?: string } = {}) {
  jar.clear();
  await auth.createSession(u.id, { silent: true });
  if (opts.team) cookieApi.set(WS_COOKIE, opts.team);
  if (opts.space) cookieApi.set(WSP_COOKIE, opts.space);
}
const pickSpace = (key: string | null) => (key ? cookieApi.set(WSP_COOKIE, key) : cookieApi.delete(WSP_COOKIE));

const H = { cookie: "studio_session=test", origin: "http://localhost", host: "localhost", "content-type": "application/json" };
const ctx = (id = "") => ({ params: { id } }) as never;
async function get(url = "/api/queue/slots") {
  const r = await slotsRoute.GET(new NextRequest(`http://localhost${url}`, { headers: H }), ctx());
  return { status: r.status, body: await r.json() };
}
async function put(body: unknown) {
  const r = await slotsRoute.PUT(new NextRequest("http://localhost/api/queue/slots", { method: "PUT", headers: H, body: JSON.stringify(body) }), ctx());
  return { status: r.status, body: await r.json() };
}
async function next() {
  const r = await nextRoute.GET(new NextRequest("http://localhost/api/queue/next", { headers: H }), ctx());
  return (await r.json()) as { at: string | null; slots: number; timezone: string };
}
async function setStudioSlots(userId: string, slots: Slot[]) {
  await db.queueSlot.deleteMany({ where: { userId } });
  for (const s of slots) await db.queueSlot.create({ data: { userId, day: s.day, minute: toMinute(s.time) } });
}
const studioRows = async (userId: string) => (await db.queueSlot.findMany({ where: { userId }, orderBy: [{ day: "asc" }, { minute: "asc" }] })).map((r) => ({ day: r.day, minute: r.minute }));
const ownRow = (spaceId: string) => db.setting.findUnique({ where: { key: `queue-slots:${spaceId}` } });

async function draft(s: Studio, account: { id: string }) {
  const m = await db.media.create({ data: { userId: s.user.id, originalFilename: "a.mp4", storageKey: `brandq/${tag()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  return db.post.create({ data: { userId: s.user.id, mediaId: m.id, title: "q", targets: { create: [{ platform: "instagram", socialAccountId: account.id, caption: "hi", title: "t" }] } } });
}
const launch = async (id: string) => {
  const r = await launchRoute.POST(new NextRequest(`http://localhost/api/posts/${id}/launch`, { method: "POST", headers: H, body: JSON.stringify({ mode: "schedule", queue: true, confirmed: true }) }), ctx(id));
  return { status: r.status, body: await r.json() };
};
const at = async (id: string) => (await db.post.findUniqueOrThrow({ where: { id } })).scheduledAt?.toISOString() ?? null;
const timeOf = (iso: string) => iso.slice(11, 16);

const MON9: Slot[] = [{ day: 1, time: "09:00" }];
const FRI18: Slot = { day: 5, time: "18:00" };

describe("Brand queues: the Settings card asks for one queue", () => {
  test("left out: the one the studio is in; empty: the studio's; a key: that workspace's", () => {
    expect(slotsUrl()).toBe("/api/queue/slots?scoped=1");
    expect(slotsUrl("")).toBe("/api/queue/slots?scoped=1&workspace=");
    expect(slotsUrl(null)).toBe("/api/queue/slots?scoped=1&workspace=");
    expect(slotsUrl("a b&c")).toBe("/api/queue/slots?scoped=1&workspace=a%20b%26c");
  });
});

describe("Brand queues: slots route", () => {
  test("no workspace anywhere: the old answer and the old save, byte for byte", async () => {
    const s = await studio({ timezone: "Asia/Kolkata" });
    await signIn(s.user);
    expect(await get()).toEqual({ status: 200, body: { slots: [], timezone: "Asia/Kolkata", canEdit: true } });
    const r = await put({ slots: MON9 });
    expect(r).toEqual({ status: 200, body: { slots: MON9, timezone: "Asia/Kolkata", canEdit: true } });
    expect(await studioRows(s.user.id)).toEqual([{ day: 1, minute: 540 }]);
  }, T);

  test("scoped: a workspace starts on the studio's times, and its first save gives it its own without touching the studio's", async () => {
    const s = await studio();
    await setStudioSlots(s.user.id, MON9);
    await signIn(s.user, { space: "acme" });
    const first = await get(slotsUrl());
    expect(first).toEqual({
      status: 200,
      body: { scoped: true, slots: MON9, timezone: "UTC", canEdit: true, workspace: "acme", inherited: true, active: "acme", workspaces: [{ key: "acme", name: "Acme" }, { key: "zeta", name: "Zeta" }] },
    });
    // The card sends what it showed as the base; while on the studio's times the list becomes the workspace's as sent.
    const saved = await put({ workspace: "acme", base: first.body.slots, slots: [...first.body.slots, FRI18] });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ workspace: "acme", inherited: false, slots: [...MON9, FRI18] });
    expect(await studioRows(s.user.id)).toEqual([{ day: 1, minute: 540 }]);
    expect((await get(slotsUrl(""))).body).toMatchObject({ workspace: null, inherited: false, slots: MON9 });
    expect((await get(slotsUrl("zeta"))).body).toMatchObject({ workspace: "zeta", inherited: true, slots: MON9 });
    // Its own list keeps its own changes: removing Monday there leaves the studio's Monday alone.
    const own = await put({ workspace: "acme", base: saved.body.slots, slots: [FRI18] });
    expect(own.body).toMatchObject({ inherited: false, slots: [FRI18] });
    expect(await studioRows(s.user.id)).toEqual([{ day: 1, minute: 540 }]);
  }, T);

  test("Use studio times: an empty own list removes the row, and the workspace is back on the studio's", async () => {
    const s = await studio();
    await setStudioSlots(s.user.id, MON9);
    await signIn(s.user);
    await put({ workspace: "acme", slots: [FRI18] });
    expect(await ownRow(s.spaceA.id)).not.toBeNull();
    const back = await put({ workspace: "acme", base: [FRI18], slots: [] });
    expect(back.body).toMatchObject({ workspace: "acme", inherited: true, slots: MON9 });
    expect(await ownRow(s.spaceA.id)).toBeNull();
  }, T);

  test("an older app (no workspace in the save) never changes a workspace's own queue, and sees it read only", async () => {
    const s = await studio();
    await setStudioSlots(s.user.id, MON9);
    await signIn(s.user);
    await put({ workspace: "acme", slots: [FRI18] });
    pickSpace("acme");
    // What the old screen shows is what booking uses here; it can't be changed from there.
    expect(await get()).toEqual({ status: 200, body: { slots: [FRI18], timezone: "UTC", canEdit: false } });
    const refused = await put({ slots: [] });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("QUEUE_SCOPE");
    expect(refused.body.error).toBe("Acme has its own queue. Update the app, or change it in Settings on the web.");
    expect(JSON.parse((await ownRow(s.spaceA.id))!.value).slots).toEqual([FRI18]);
    expect(await studioRows(s.user.id)).toEqual([{ day: 1, minute: 540 }]);
    // Inside a workspace still on the studio's times it is the old save of the studio's list, as before.
    pickSpace("zeta");
    expect(await get()).toEqual({ status: 200, body: { slots: MON9, timezone: "UTC", canEdit: true } });
    expect((await put({ slots: [{ day: 2, time: "10:00" }] })).status).toBe(200);
    expect(await studioRows(s.user.id)).toEqual([{ day: 2, minute: 600 }]);
  }, T);

  test("a save names its queue: the workspace cookie (a switch in another tab) never redirects it", async () => {
    const s = await studio();
    await signIn(s.user, { space: "zeta" });
    expect((await put({ workspace: "acme", slots: MON9 })).body).toMatchObject({ workspace: "acme", active: "zeta" });
    expect((await put({ workspace: null, slots: [FRI18] })).body).toMatchObject({ workspace: null, slots: [FRI18] });
    expect((await put({ workspace: "", slots: [FRI18] })).body.workspace).toBeNull();
    expect(await ownRow(s.spaceB.id)).toBeNull();
    expect(JSON.parse((await ownRow(s.spaceA.id))!.value).slots).toEqual(MON9);
  }, T);

  test("unknown, another studio's, or a plan without workspaces: the same 404, and nothing is written", async () => {
    const s = await studio();
    const other = await studio();
    await signIn(s.user);
    for (const key of ["nope", "missing-key"]) {
      const r = await get(slotsUrl(key));
      expect(r.status).toBe(404);
      expect(r.body).toMatchObject({ error: "We couldn't find that workspace.", code: "NO_WORKSPACE" });
      expect((await put({ workspace: key, slots: MON9 })).status).toBe(404);
    }
    // The other studio has an "acme" too: asking for "acme" here reaches this studio's, never theirs.
    await put({ workspace: "acme", slots: MON9 });
    expect(await ownRow(other.spaceA.id)).toBeNull();
    expect((await put({ workspace: "a b", slots: MON9 })).status).toBe(404);
    const lapsed = await studio({ perks: JSON.stringify(["weekly-digest"]) });
    await signIn(lapsed.user, { space: "acme" });
    expect((await get(slotsUrl("acme"))).status).toBe(404);
    expect((await put({ workspace: "acme", slots: MON9 })).status).toBe(404);
    expect(await ownRow(lapsed.spaceA.id)).toBeNull();
    // The cookie is ignored on that plan too, so the default is the studio's queue and no workspaces are offered.
    expect((await get(slotsUrl())).body).toMatchObject({ workspace: null, active: null, workspaces: [] });
    expect((await put({ workspace: "x".repeat(201), slots: [] })).status).toBe(400);
  }, T);

  test("members: a manager changes a workspace's queue, an editor only reads it, a limited one reaches only theirs", async () => {
    const s = await studio();
    const manager = await member(s, "manager", null);
    await signIn(manager, { team: s.user.id });
    expect((await put({ workspace: "acme", slots: MON9 })).body).toMatchObject({ canEdit: true, inherited: false });
    const editor = await member(s, "editor", null);
    await signIn(editor, { team: s.user.id, space: "acme" });
    expect((await get(slotsUrl())).body).toMatchObject({ canEdit: false, workspace: "acme", slots: MON9 });
    for (const body of [{ workspace: "acme", slots: [] }, { workspace: null, slots: [] }, { slots: [] }, { workspace: "nope", slots: [] }]) {
      const r = await put(body);
      expect(r.status).toBe(403);
      expect(r.body.code).toBe("ROLE");
    }
    expect(JSON.parse((await ownRow(s.spaceA.id))!.value).slots).toEqual(MON9);
    const limited = await member(s, "manager", [s.a.id]);
    await signIn(limited, { team: s.user.id });
    expect((await get(slotsUrl())).body.workspaces).toEqual([{ key: "acme", name: "Acme" }]);
    expect((await get(slotsUrl("zeta"))).status).toBe(404);
    expect((await put({ workspace: "zeta", slots: MON9 })).status).toBe(404);
    expect(await ownRow(s.spaceB.id)).toBeNull();
    expect((await put({ workspace: "acme", base: MON9, slots: [...MON9, FRI18] })).body.slots).toEqual([...MON9, FRI18]);
  }, T);

  test("two tabs on a workspace's own list merge like the studio's; saves at once all land", async () => {
    const s = await studio();
    await signIn(s.user);
    const loaded = (await put({ workspace: "acme", slots: [{ day: 1, time: "09:00" }, { day: 2, time: "09:00" }] })).body.slots;
    await put({ workspace: "acme", base: loaded, slots: [...loaded, { day: 3, time: "09:00" }] });
    const b = await put({ workspace: "acme", base: loaded, slots: [{ day: 2, time: "09:00" }, { day: 5, time: "18:00" }] });
    expect(b.body.slots).toEqual([{ day: 2, time: "09:00" }, { day: 3, time: "09:00" }, { day: 5, time: "18:00" }]);
    const base = b.body.slots as Slot[];
    const extra: Slot[] = [{ day: 0, time: "07:00" }, { day: 4, time: "07:00" }, { day: 6, time: "07:00" }];
    const all = await Promise.all(extra.map((x) => put({ workspace: "acme", base, slots: [...base, x] })));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
    const final = (await get(slotsUrl("acme"))).body.slots as Slot[];
    for (const x of extra) expect(final).toContainEqual(x);
    expect(final.length).toBe(6);
  }, T);

  test("a workspace removed and made again under the same key starts on the studio's times; a damaged row is ignored", async () => {
    const s = await studio();
    await setStudioSlots(s.user.id, MON9);
    await signIn(s.user);
    await put({ workspace: "acme", slots: [FRI18] });
    await db.brandProfile.delete({ where: { id: s.spaceA.id } });
    await db.brandProfile.create({ data: { ownerId: s.user.id, scopeKey: "acme", name: "Acme", objective: "sales", accountIds: JSON.stringify([s.a.id]) } });
    expect((await get(slotsUrl("acme"))).body).toMatchObject({ inherited: true, slots: MON9 });
  }, T);

  test("a damaged or empty row reads as the studio's times, and the first edit keeps the studio's times it was shown", async () => {
    for (const value of ["{not json", JSON.stringify({ v: 1, slots: [] }), ""]) {
      const s = await studio();
      await setStudioSlots(s.user.id, MON9);
      await signIn(s.user);
      await db.setting.create({ data: { key: `queue-slots:${s.spaceB.id}`, value } });
      const shown = (await get(slotsUrl("zeta"))).body;
      expect(shown).toMatchObject({ inherited: true, slots: MON9 });
      expect((await putOk({ workspace: "zeta", base: shown.slots, slots: [...shown.slots, FRI18] })).body).toMatchObject({ inherited: false, slots: [...MON9, FRI18] });
      expect(JSON.parse((await ownRow(s.spaceB.id))!.value).slots).toEqual([...MON9, FRI18]);
      expect(await studioRows(s.user.id)).toEqual([{ day: 1, minute: 540 }]);
    }
  }, T);

  test("Use studio times from a stale tab keeps a time another tab just added, and says it is not back on the studio's", async () => {
    const s = await studio();
    await setStudioSlots(s.user.id, MON9);
    await signIn(s.user);
    const loaded = (await putOk({ workspace: "acme", slots: [FRI18] })).body.slots;
    const TUE: Slot = { day: 2, time: "10:00" };
    await putOk({ workspace: "acme", base: loaded, slots: [...loaded, TUE] });
    const reset = await putOk({ workspace: "acme", base: loaded, slots: [] });
    expect(reset.body).toMatchObject({ inherited: false, slots: [TUE] });
    // A reset from the latest copy does go back.
    expect((await putOk({ workspace: "acme", base: reset.body.slots, slots: [] })).body).toMatchObject({ inherited: true, slots: MON9 });
  }, T);
});

describe("Brand queues: preview and booking use the same queue", () => {
  test("next slot and launch inside a workspace: its own times, in the owner's time zone; outside it, the studio's", async () => {
    const s = await studio({ timezone: "Asia/Kolkata" });
    const now = new Date();
    const own = hourly(0, now, 330);
    const shared = hourly(15, now, 330);
    await setStudioSlots(s.user.id, shared);
    await signIn(s.user);
    await putOk({ workspace: "acme", slots: own });
    pickSpace("acme");
    const preview = await next();
    expect(preview).toMatchObject({ slots: own.length, timezone: "Asia/Kolkata" });
    expect(own.map((x) => x.time)).toContain(new Date(preview.at!).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }));
    expect(preview.at).toBe(nextOpenSlot(own, "Asia/Kolkata", new Date())!.toISOString());
    const p = await draft(s, s.a);
    const booked = await launch(p.id);
    expect(booked.status).toBe(202);
    expect(booked.body.queue.at).toBe(preview.at);
    expect(await at(p.id)).toBe(preview.at);
    pickSpace("zeta");
    const studioTimes = shared.map((x) => x.time);
    const z = await next();
    expect(z.slots).toBe(shared.length);
    expect(studioTimes).toContain(new Date(z.at!).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }));
    pickSpace(null);
    expect((await next()).slots).toBe(shared.length);
  }, T);

  test("two workspaces with the same times each fill their own; the studio's view still sees both as taken", async () => {
    const s = await studio();
    const now = new Date();
    const times = hourly(0, now);
    await setStudioSlots(s.user.id, times);
    await signIn(s.user);
    await putOk({ workspace: "acme", slots: times });
    await putOk({ workspace: "zeta", slots: times });
    pickSpace("acme");
    const pa = await draft(s, s.a);
    const a = (await launch(pa.id)).body.queue.at as string;
    pickSpace("zeta");
    const pb = await draft(s, s.b);
    const b = (await launch(pb.id)).body.queue.at as string;
    // Different accounts, different calendars: the same slot is free in each workspace.
    expect(b).toBe(a);
    pickSpace(null);
    expect((await next()).at).toBe(nextOpenSlot(times, "UTC", new Date(), [a, b])!.toISOString());
    expect((await next()).at).not.toBe(a);
  }, T);

  test("bookings at the same moment inside one workspace all end on different times of its own queue", async () => {
    const s = await studio();
    const now = new Date();
    const own = hourly(0, now);
    await setStudioSlots(s.user.id, hourly(15, now));
    await signIn(s.user);
    await putOk({ workspace: "acme", slots: own });
    pickSpace("acme");
    const me = await auth.getCurrentUser();
    expect(me?.ws?.key).toBe("acme");
    const posts = [];
    for (let i = 0; i < 6; i++) posts.push(await draft(s, s.a));
    const answers = await Promise.allSettled(posts.map((p) => slotsServer.bookNextSlot(me!, p.id)));
    expect(answers.map((x) => x.status)).toEqual(Array(6).fill("fulfilled"));
    const got = await Promise.all(posts.map((p) => at(p.id)));
    expect(new Set(got).size).toBe(6);
    const ownTimes = new Set(own.map((x) => x.time));
    for (const t of got) expect(ownTimes.has(timeOf(t!))).toBe(true);
  }, T);

  test("Repeat's first time is previewed on the studio's queue, the one the sweep books repeats into", async () => {
    const s = await studio();
    const li = await db.socialAccount.create({ data: { userId: s.user.id, platform: "linkedin", platformUserId: `brandq-li-${tag()}`, username: "li", accessToken: encrypt("tok"), status: "connected" } });
    await db.brandProfile.update({ where: { id: s.spaceA.id }, data: { accountIds: JSON.stringify([s.a.id, li.id]) } });
    await setStudioSlots(s.user.id, everyDay("06:00"));
    await signIn(s.user);
    await putOk({ workspace: "acme", slots: everyDay("18:00") });
    const was = new Date(Date.now() - 5 * 7 * DAY);
    const m = await db.media.create({ data: { userId: s.user.id, originalFilename: "a.mp4", storageKey: `brandq/${tag()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
    const post = await db.post.create({ data: { userId: s.user.id, mediaId: m.id, title: "Launch", status: "published", publishedAt: was, launchedAt: was, targets: { create: [{ platform: "linkedin", socialAccountId: li.id, caption: "hi", title: "t", platformStatus: "published", publishedAt: was }] } } });
    pickSpace("acme");
    const me = (await auth.getCurrentUser())!;
    expect(me.ws?.key).toBe("acme");
    const { repeatOptions } = await import("../lib/recycle/rules");
    const o = await repeatOptions(me, post.id);
    expect(o.hasSlots).toBe(true);
    expect(timeOf(o.firstSlot!)).toBe("06:00");
  }, T);

  test("an API key (v1 and MCP) has no workspace pick: preview and booking both use the studio's queue", async () => {
    const s = await studio();
    const now = new Date();
    const shared = hourly(15, now);
    await setStudioSlots(s.user.id, shared);
    await signIn(s.user);
    await putOk({ workspace: "acme", slots: hourly(0, now) });
    const k = keys.newKey();
    await db.apiKey.create({ data: { userId: s.user.id, ownerId: s.user.id, name: "test", prefix: k.prefix, hash: k.hash } });
    jar.clear();
    const call = (method: string, path: string, body?: unknown) =>
      new NextRequest(`https://www.outlly.test${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json", authorization: `Bearer ${k.key}` } });
    const want = (await (await v1QueueNext.GET(call("GET", "/api/v1/queue/next"), ctx())).json()).data;
    expect(want.slots).toBe(shared.length);
    const m = await db.media.create({ data: { userId: s.user.id, originalFilename: "a.mp4", storageKey: `brandq/${tag()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
    const r = await v1Posts.POST(call("POST", "/api/v1/posts", { mediaId: m.id, targets: [{ platform: "instagram", caption: "hi" }], schedule: "queue" }), ctx());
    expect(r.status).toBe(201);
    expect((await r.json()).data.scheduledAt).toBe(want.at);
  }, T);
});
