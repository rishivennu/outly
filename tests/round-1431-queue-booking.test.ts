/**
 * R1431: "queue it" on the server. bookNextSlot (lib/slots-server.ts) picks the next open queue slot and holds it, so
 * posts queued at the same moment (two tabs, a teammate, an API loop) never share a slot. Reached through the v1 API
 * ("schedule": "queue" on POST and PATCH /posts), the MCP tool create_post (send "queue") and the studio's launch
 * (queue: true when the time came from Next queue slot).
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { LOOKAHEAD_DAYS, nextOpenSlot, QUEUE_KEEP_MS, SLOT_LEAD_MS, slotOpenAt, type Slot } from "../lib/slots";
import { pickedFromQueue, queueMovedLine, slotWhen } from "../components/shared/NextSlotButton";

const jar = new Map<string, string>();
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string) => void jar.set(k, v ?? ""),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const g = globalThis as unknown as { __r1431User?: unknown; __queueBackend?: unknown };
mock.module("../lib/auth", () => ({
  ...realAuth,
  getCurrentUser: async () => {
    const { apiPrincipal } = await import("../lib/api-principal");
    return apiPrincipal() ?? g.__r1431User ?? null;
  },
}));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let keys: typeof import("../lib/api-keys");
let slotsServer: typeof import("../lib/slots-server");
let v1Posts: typeof import("../app/api/v1/posts/route");
let v1Post: typeof import("../app/api/v1/posts/[id]/route");
let v1QueueNext: typeof import("../app/api/v1/queue/next/route");
let appLaunch: typeof import("../app/api/posts/[id]/launch/route");
let mcp: typeof import("../app/api/v1/mcp/route");
const jobs: { name: string; data: Record<string, unknown>; opts?: { delayMs?: number; jobId?: string } }[] = [];
let previousBackend: unknown;
/** Runs before a job is recorded: throw to refuse the enqueue, or hold it to hang the launch. */
let addHook: ((data: Record<string, unknown>, opts?: { delayMs?: number; jobId?: string }) => Promise<void> | void) | null = null;

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = {
    add: async (name: string, data: Record<string, unknown>, opts?: { delayMs?: number; jobId?: string }) => {
      if (addHook) await addHook(data, opts);
      jobs.push({ name, data, opts });
    },
  };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  keys = await import("../lib/api-keys");
  slotsServer = await import("../lib/slots-server");
  v1Posts = await import("../app/api/v1/posts/route");
  v1Post = await import("../app/api/v1/posts/[id]/route");
  v1QueueNext = await import("../app/api/v1/queue/next/route");
  appLaunch = await import("../app/api/posts/[id]/launch/route");
  mcp = await import("../app/api/v1/mcp/route");
}, 60_000);
afterAll(() => {
  g.__queueBackend = previousBackend;
  delete g.__r1431User;
});

const DAY = 86_400_000;
const T = 30_000;
let n = 0;
const tag = () => `${Date.now()}-${++n}`;
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

async function person(opts: { paid?: boolean; platforms?: string[]; timezone?: string; xPostLimit?: number } = {}) {
  const t = tag();
  const user = await db.user.create({ data: { name: `Q${t}`, email: `r1431-${t}@test.dev`, passwordHash: "x", timezone: opts.timezone ?? "UTC" } });
  if (opts.paid !== false) {
    const p = await db.plan.create({ data: { slug: `r1431-${t}`, name: "Creator", priceMinor: 100, state: "hidden", xPostLimit: opts.xPostLimit ?? 0 } });
    await db.subscription.create({ data: { userId: user.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 400 * DAY) } });
  }
  const accounts: Record<string, { id: string }> = {};
  for (const platform of opts.platforms ?? ["instagram"])
    accounts[platform] = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${t}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
  return { user, accounts };
}
const media = async (userId: string) =>
  db.media.create({ data: { userId, originalFilename: "a.mp4", storageKey: `r1431/${tag()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
/** A saved draft with one destination, ready to book. */
async function draft(owner: { user: { id: string }; accounts: Record<string, { id: string }> }, platform = "instagram") {
  const m = await media(owner.user.id);
  return db.post.create({ data: { userId: owner.user.id, mediaId: m.id, title: "q", targets: { create: [{ platform, socialAccountId: owner.accounts[platform].id, caption: "hi", title: "t" }] } } });
}
async function setSlots(userId: string, slots: Slot[]) {
  await db.queueSlot.deleteMany({ where: { userId } });
  for (const s of slots) await db.queueSlot.create({ data: { userId, day: s.day, minute: Number(s.time.slice(0, 2)) * 60 + Number(s.time.slice(3)) } });
}
const everyDay = (...times: string[]): Slot[] => [0, 1, 2, 3, 4, 5, 6].flatMap((day) => times.map((time) => ({ day, time })));
/** The first `count` open slots from `now`, each one taking the one before it. */
function firstOpen(slots: Slot[], tz: string, now: Date, count: number, taken: Date[] = []) {
  const out: Date[] = [];
  for (let i = 0; i < count; i++) {
    const at = nextOpenSlot(slots, tz, now, [...taken, ...out]);
    if (!at) break;
    out.push(at);
  }
  return out.map((d) => d.toISOString());
}
const scheduledAt = async (id: string) => iso((await db.post.findUniqueOrThrow({ where: { id } })).scheduledAt);
const ownerSession = (u: { id: string; createdAt: Date; timezone: string }) => ({ ...u, role: "owner", joinedAt: u.createdAt, actor: null, scope: null }) as unknown as import("../lib/auth").SessionUser;

async function rawKey(userId: string, ownerId = userId) {
  const k = keys.newKey();
  await db.apiKey.create({ data: { userId, ownerId, name: "test", prefix: k.prefix, hash: k.hash } });
  return k.key;
}
const call = (method: string, path: string, opts: { key?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
  new NextRequest(`https://www.outlly.test${path}`, {
    method,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    headers: { "content-type": "application/json", ...(opts.key ? { authorization: `Bearer ${opts.key}` } : {}), ...opts.headers },
  });
const studio = (method: string, path: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" } });
const ctx = (id = "") => ({ params: { id } });
const postBody = (mediaId: string, extra: Record<string, unknown> = {}) => ({ mediaId, targets: [{ platform: "instagram", caption: "hi" }], ...extra });
/** Hourly slots at a minute about half an hour off the clock, so no slot sits near the lead-time edge while a test runs. */
function hourlySlots(now = new Date()) {
  const minute = (Math.round((now.getUTCMinutes() + 30) / 5) * 5) % 60;
  return everyDay(...Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:${String(minute).padStart(2, "0")}`));
}
const schedJobs = (postId: string) => jobs.filter((j) => j.name === "SCHEDULED_POST" && j.data.postId === postId);

describe("R1431 slotOpenAt (the slot the studio showed)", () => {
  const slots: Slot[] = [{ day: 1, time: "10:00" }, { day: 1, time: "10:30" }];
  const now = new Date("2027-01-04T09:00:00Z"); // Monday
  test("a real, open slot far enough ahead is kept as is", () => {
    expect(slotOpenAt(slots, "UTC", now, new Date("2027-01-04T10:00:00Z"))).toBe(true);
    expect(slotOpenAt(slots, "UTC", now, new Date("2027-01-11T10:30:00Z"))).toBe(true);
  });
  test("taken, not a slot, too close, past the window or not a date: not kept", () => {
    expect(slotOpenAt(slots, "UTC", now, new Date("2027-01-04T10:00:00Z"), [new Date("2027-01-04T10:01:00Z")])).toBe(false);
    expect(slotOpenAt(slots, "UTC", now, new Date("2027-01-04T10:07:00Z"))).toBe(false);
    expect(slotOpenAt(slots, "UTC", new Date(Date.parse("2027-01-04T10:00:00Z") - QUEUE_KEEP_MS + 1), new Date("2027-01-04T10:00:00Z"))).toBe(false);
    expect(slotOpenAt(slots, "UTC", new Date(Date.parse("2027-01-04T10:00:00Z") - QUEUE_KEEP_MS), new Date("2027-01-04T10:00:00Z"))).toBe(true);
    expect(slotOpenAt(slots, "UTC", now, new Date(now.getTime() + (LOOKAHEAD_DAYS + 7) * DAY + 3600_000))).toBe(false);
    expect(slotOpenAt(slots, "UTC", now, new Date("nope"))).toBe(false);
  });
  test("the studio's flag is on only while the time is still the one the button gave", () => {
    const picked = Date.parse("2027-01-04T10:00:00Z");
    expect(pickedFromQueue(picked, new Date(picked))).toBe(true);
    expect(pickedFromQueue(picked, new Date(picked + 15 * 60_000))).toBe(false);
    expect(pickedFromQueue(null, new Date(picked))).toBe(false);
    expect(slotWhen("2027-01-04T10:00:00Z", "Asia/Kolkata")).toBe("Mon, Jan 4, 3:30 PM");
    expect(queueMovedLine({ at: "2027-01-04T10:30:00Z", timezone: "UTC", requested: "2027-01-04T10:00:00Z", moved: true })).toBe("That time was just taken. Queued for Mon, Jan 4, 10:30 AM instead.");
  });
});

describe("R1431 bookNextSlot", () => {
  test("20 bookings at the same moment end on 20 different slots: the first 20 open ones, none past, none inside the lead", async () => {
    const owner = await person();
    const start = new Date();
    const slots = hourlySlots(start);
    await setSlots(owner.user.id, slots);
    const posts: { id: string }[] = [];
    for (let i = 0; i < 20; i++) posts.push(await draft(owner));
    const me = ownerSession(owner.user);
    const answers = await Promise.allSettled(posts.map((p) => slotsServer.bookNextSlot(me, p.id)));
    expect(answers.map((a) => (a.status === "fulfilled" ? "ok" : String(a.reason)))).toEqual(Array(20).fill("ok"));
    const booked = answers.map((a) => (a as PromiseFulfilledResult<import("../lib/slots-server").QueueBooking>).value);
    const times = await Promise.all(posts.map((p) => scheduledAt(p.id)));
    expect(booked.map((b) => b.at)).toEqual(times as string[]);
    expect(new Set(times).size).toBe(20);
    expect([...times].sort()).toEqual(firstOpen(slots, "UTC", start, 20));
    for (const t of times as string[]) expect(Date.parse(t)).toBeGreaterThanOrEqual(start.getTime() + SLOT_LEAD_MS);
    const rows = await db.post.findMany({ where: { userId: owner.user.id, status: "scheduled" }, select: { id: true, scheduledAt: true } });
    expect(rows.length).toBe(20);
    // Each post's newest job is for the time it ended on (a moved post was booked again for its new time).
    for (const r of rows) expect(schedJobs(r.id).at(-1)?.opts?.jobId).toBe(`sched-${r.id}-${r.scheduledAt!.getTime()}`);
  }, 120_000);

  // SQLite ignores the isolation level (one writer at a time), so this proves the write-first transaction, not
  // Serializable itself. The Serializable guarantee is proven by a Postgres race, kept as the opt-in
  // tests/round-1431-queue-pg-race.test.ts.
  test("20 settles at once, as if from 20 servers (no in-process turn), all booked on the same slot: 20 different slots", async () => {
    const owner = await person();
    const now = new Date();
    const slots = hourlySlots(now);
    await setSlots(owner.user.id, slots);
    const want = firstOpen(slots, "UTC", now, 20);
    const posts: { id: string }[] = [];
    for (let i = 0; i < 20; i++) posts.push(await draft(owner));
    await db.post.updateMany({ where: { id: { in: posts.map((p) => p.id) } }, data: { status: "scheduled", scheduledAt: new Date(want[0]) } });
    const me = ownerSession(owner.user);
    const wheres = await Promise.all(posts.map((p) => slotsServer.takenWhere(me, now, p.id)));
    const answers = await Promise.allSettled(posts.map((p, i) => slotsServer.settleQueueSlot(owner.user.id, p.id, slots, "UTC", now, wheres[i], new Date(want[0]))));
    expect(answers.map((a) => (a.status === "fulfilled" ? "ok" : String(a.reason)))).toEqual(Array(20).fill("ok"));
    const settled = answers.map((a) => (a as PromiseFulfilledResult<{ at: Date | null; moved: boolean }>).value);
    expect(settled.filter((s) => !s.moved).length).toBe(1);
    const times = await Promise.all(posts.map((p) => scheduledAt(p.id)));
    expect(settled.map((s) => iso(s.at))).toEqual(times);
    expect([...times].sort()).toEqual(want);
  }, 120_000);

  test("lead time: a slot under five minutes away is skipped", async () => {
    const owner = await person();
    await setSlots(owner.user.id, [{ day: 1, time: "10:00" }, { day: 1, time: "10:30" }]);
    const p = await draft(owner);
    const now = new Date("2027-01-04T09:56:00Z"); // Monday, 4 minutes before 10:00
    const r = await slotsServer.bookNextSlot(ownerSession(owner.user), p.id, { now });
    expect(r).toEqual({ at: "2027-01-04T10:30:00.000Z", timezone: "UTC", requested: null, moved: false });
    expect(await scheduledAt(p.id)).toBe("2027-01-04T10:30:00.000Z");
  }, T);

  test("America/New_York across the March change: 9:00 stays 9:00 and a skipped 2:30 moves on by the gap", async () => {
    const owner = await person({ timezone: "America/New_York" });
    await setSlots(owner.user.id, everyDay("02:30", "09:00"));
    const now = new Date("2027-03-12T20:00:00Z"); // Fri 15:00 EST; the clocks go forward Sun 14 Mar at 2:00
    const got: string[] = [];
    for (let i = 0; i < 4; i++) got.push((await slotsServer.bookNextSlot(ownerSession(owner.user), (await draft(owner)).id, { now })).at);
    expect(got).toEqual(["2027-03-13T07:30:00.000Z", "2027-03-13T14:00:00.000Z", "2027-03-14T07:30:00.000Z", "2027-03-14T13:00:00.000Z"]);
  }, T);

  test("America/New_York across the November change: a repeated 1:30 is its first one, 9:00 moves to EST", async () => {
    const owner = await person({ timezone: "America/New_York" });
    await setSlots(owner.user.id, everyDay("01:30", "09:00"));
    const now = new Date("2027-11-05T20:00:00Z"); // Fri 16:00 EDT; the clocks go back Sun 7 Nov at 2:00
    const got: string[] = [];
    for (let i = 0; i < 4; i++) got.push((await slotsServer.bookNextSlot(ownerSession(owner.user), (await draft(owner)).id, { now })).at);
    expect(got).toEqual(["2027-11-06T05:30:00.000Z", "2027-11-06T13:00:00.000Z", "2027-11-07T05:30:00.000Z", "2027-11-07T14:00:00.000Z"]);
  }, T);

  test("Asia/Kolkata: the studio's own weekday and time, the next week once this one is taken", async () => {
    const owner = await person({ timezone: "Asia/Kolkata" });
    await setSlots(owner.user.id, [{ day: 2, time: "09:00" }]);
    const now = new Date("2027-06-14T20:00:00Z"); // Tue 15 Jun 01:30 in India, still Monday in UTC
    const a = await slotsServer.bookNextSlot(ownerSession(owner.user), (await draft(owner)).id, { now });
    const b = await slotsServer.bookNextSlot(ownerSession(owner.user), (await draft(owner)).id, { now });
    expect([a.at, b.at]).toEqual(["2027-06-15T03:30:00.000Z", "2027-06-22T03:30:00.000Z"]);
    expect(a.timezone).toBe("Asia/Kolkata");
  }, T);

  test("look-ahead used up: 409 with the queue's own reason, and the post is not booked", async () => {
    const owner = await person();
    await setSlots(owner.user.id, [{ day: 1, time: "10:00" }]);
    const now = new Date("2027-01-04T09:00:00Z");
    for (let i = 0; i < 8; i++) await slotsServer.bookNextSlot(ownerSession(owner.user), (await draft(owner)).id, { now });
    const last = await draft(owner);
    const e = await slotsServer.bookNextSlot(ownerSession(owner.user), last.id, { now }).catch((x) => x);
    expect(e.status).toBe(409);
    expect(e.code).toBe("QUEUE_FULL");
    expect(e.message).toBe(slotsServer.QUEUE_FULL_REASON);
    expect((await db.post.findUniqueOrThrow({ where: { id: last.id } })).status).toBe("draft");
  }, 60_000);

  test("excludePostId on a move: a booked post queued again keeps its own slot instead of skipping it", async () => {
    const owner = await person();
    await setSlots(owner.user.id, [{ day: 1, time: "10:00" }, { day: 1, time: "11:00" }]);
    const now = new Date("2027-01-04T09:00:00Z");
    const p = await draft(owner);
    expect((await slotsServer.bookNextSlot(ownerSession(owner.user), p.id, { now })).at).toBe("2027-01-04T10:00:00.000Z");
    expect((await slotsServer.bookNextSlot(ownerSession(owner.user), p.id, { now })).at).toBe("2027-01-04T10:00:00.000Z");
    expect(await db.post.count({ where: { userId: owner.user.id, status: "scheduled" } })).toBe(1);
  }, T);

  test("a post that isn't yours is a 404 before anything is read or booked", async () => {
    const owner = await person();
    const other = await person();
    await setSlots(owner.user.id, everyDay("10:00"));
    const theirs = await draft(other);
    const e = await slotsServer.bookNextSlot(ownerSession(owner.user), theirs.id).catch((x) => x);
    expect(e.status).toBe(404);
    expect((await db.post.findUniqueOrThrow({ where: { id: theirs.id } })).status).toBe("draft");
  }, T);
});

describe("R1431 v1 API", () => {
  test("5 API calls queueing at the same moment get 5 different slots, in order", async () => {
    const owner = await person();
    const key = await rawKey(owner.user.id);
    const start = new Date();
    const slots = hourlySlots(start);
    await setSlots(owner.user.id, slots);
    const files: { id: string }[] = [];
    for (let i = 0; i < 5; i++) files.push(await media(owner.user.id));
    const answers = await Promise.all(files.map((m, i) => v1Posts.POST(call("POST", "/api/v1/posts", { key, body: postBody(m.id, { schedule: "queue" }), headers: { "idempotency-key": `r1431-race-${i}-${tag()}` } }), ctx())));
    const bodies = await Promise.all(answers.map((r) => r.json()));
    expect(bodies.map((b, i) => (answers[i].status === 201 ? 201 : `${answers[i].status} ${JSON.stringify(b)}`))).toEqual(Array(5).fill(201));
    expect(bodies.map((b) => b.data.scheduledAt).sort()).toEqual(firstOpen(slots, "UTC", start, 5));
    expect(bodies.every((b) => b.queue.at === b.data.scheduledAt)).toBe(true);
  }, 60_000);

  test('POST "schedule": "queue" books the next open slot and says which', async () => {
    const owner = await person();
    const key = await rawKey(owner.user.id);
    await setSlots(owner.user.id, hourlySlots());
    const m = await media(owner.user.id);
    const want = (await (await v1QueueNext.GET(call("GET", "/api/v1/queue/next", { key }), ctx())).json()).data.at;
    const r = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: postBody(m.id, { schedule: "queue" }) }), ctx());
    expect(r.status).toBe(201);
    const b = await r.json();
    expect(b.data.status).toBe("scheduled");
    expect(b.data.scheduledAt).toBe(want);
    expect(b.queue).toEqual({ at: want, timezone: "UTC" });
    // Now it holds that slot: the queue moves on.
    expect((await (await v1QueueNext.GET(call("GET", "/api/v1/queue/next", { key }), ctx())).json()).data.at).not.toBe(want);
  }, T);

  test("old bodies are unchanged: a draft, and a fixed scheduledAt even on a taken slot, with no queue in the answer", async () => {
    const owner = await person();
    const key = await rawKey(owner.user.id);
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const [slot] = firstOpen(slots, "UTC", new Date(), 1);
    const d = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: postBody((await media(owner.user.id)).id) }), ctx());
    expect(d.status).toBe(201);
    const dj = await d.json();
    expect(dj.data.status).toBe("draft");
    expect(dj.queue).toBeUndefined();
    for (let i = 0; i < 2; i++) {
      const r = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: postBody((await media(owner.user.id)).id, { scheduledAt: slot }) }), ctx());
      expect(r.status).toBe(201);
      const b = await r.json();
      expect(b.data.scheduledAt).toBe(slot);
      expect(b.queue).toBeUndefined();
    }
  }, T);

  test("scheduledAt with queue, or a schedule that isn't queue, is a 400 with a plain sentence", async () => {
    const owner = await person();
    const key = await rawKey(owner.user.id);
    const m = await media(owner.user.id);
    const both = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: postBody(m.id, { schedule: "queue", scheduledAt: new Date(Date.now() + 3 * 3600_000).toISOString() }) }), ctx());
    expect(both.status).toBe(400);
    const b = await both.json();
    expect(b.error.code).toBe("validation");
    expect(b.error.message).toBe('schedule: Send scheduledAt or "schedule": "queue", not both.');
    const later = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: postBody(m.id, { schedule: "later" }) }), ctx());
    expect(later.status).toBe(400);
    expect((await later.json()).error.message).toBe('schedule: schedule can only be "queue".');
    expect(await db.post.count({ where: { userId: owner.user.id } })).toBe(0);
  }, T);

  test("no slots, or none open: 409 with the same reason GET /queue/next gives, and the draft's id", async () => {
    const owner = await person();
    const key = await rawKey(owner.user.id);
    const m = await media(owner.user.id);
    const none = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: postBody(m.id, { schedule: "queue" }) }), ctx());
    expect(none.status).toBe(409);
    const nb = await none.json();
    const nextNone = (await (await v1QueueNext.GET(call("GET", "/api/v1/queue/next", { key }), ctx())).json()).data;
    expect(nb.error).toMatchObject({ code: "no_queue_slots", message: nextNone.reason });
    expect(typeof nb.error.draftId).toBe("string");
    expect((await db.post.findUniqueOrThrow({ where: { id: nb.error.draftId } })).status).toBe("draft");

    // One slot a week: fill the 8 weeks with booked posts, then ask again.
    const slots: Slot[] = [{ day: new Date().getUTCDay(), time: hourlySlots()[0].time }];
    await setSlots(owner.user.id, slots);
    for (const at of firstOpen(slots, "UTC", new Date(), 20)) {
      const p = await draft(owner);
      await db.post.update({ where: { id: p.id }, data: { status: "scheduled", scheduledAt: new Date(at) } });
    }
    const full = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: postBody(m.id, { schedule: "queue" }) }), ctx());
    expect(full.status).toBe(409);
    const nextFull = (await (await v1QueueNext.GET(call("GET", "/api/v1/queue/next", { key }), ctx())).json()).data;
    expect(nextFull.at).toBeNull();
    expect((await full.json()).error).toMatchObject({ code: "queue_full", message: nextFull.reason });
  }, 60_000);

  test("Idempotency-Key: a replay returns the first booking and books no second slot", async () => {
    const owner = await person();
    const key = await rawKey(owner.user.id);
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const [first, second] = firstOpen(slots, "UTC", new Date(), 2);
    const body = postBody((await media(owner.user.id)).id, { schedule: "queue" });
    const headers = { "idempotency-key": `r1431-idem-${tag()}` };
    const a = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body, headers }), ctx());
    const b = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body, headers }), ctx());
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.headers.get("idempotent-replayed")).toBe("true");
    const [ja, jb] = [await a.json(), await b.json()];
    expect(jb).toEqual(ja);
    expect(ja.data.scheduledAt).toBe(first);
    expect(await db.post.count({ where: { userId: owner.user.id } })).toBe(1);
    expect((await (await v1QueueNext.GET(call("GET", "/api/v1/queue/next", { key }), ctx())).json()).data.at).toBe(second);
    // PATCH replays the same way, and the same key with another body is refused.
    const ph = { "idempotency-key": `r1431-idem-p-${tag()}` };
    const fixed = new Date(Date.parse(second) + 20 * 60_000).toISOString();
    const p1 = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${ja.data.id}`, { key, body: { scheduledAt: fixed }, headers: ph }), ctx(ja.data.id));
    const p2 = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${ja.data.id}`, { key, body: { scheduledAt: fixed }, headers: ph }), ctx(ja.data.id));
    expect([p1.status, p2.status]).toEqual([200, 200]);
    expect(p2.headers.get("idempotent-replayed")).toBe("true");
    const other = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${ja.data.id}`, { key, body: { schedule: "queue" }, headers: ph }), ctx(ja.data.id));
    expect(other.status).toBe(422);
  }, T);

  test("PATCH: a fixed time into the queue (its own time left out), and back to a fixed time", async () => {
    const owner = await person();
    const key = await rawKey(owner.user.id);
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const [s1, s2] = firstOpen(slots, "UTC", new Date(), 2);
    const fixed = new Date(Date.parse(s1) + 20 * 60_000).toISOString(); // between two slots
    const made = await (await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: postBody((await media(owner.user.id)).id, { scheduledAt: fixed }) }), ctx())).json();
    const id = made.data.id;
    expect(made.data.scheduledAt).toBe(fixed);
    // Someone else holds the first slot.
    const holder = await draft(owner);
    await db.post.update({ where: { id: holder.id }, data: { status: "scheduled", scheduledAt: new Date(s1) } });
    const q = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${id}`, { key, body: { schedule: "queue" } }), ctx(id));
    expect(q.status).toBe(200);
    const qb = await q.json();
    expect(qb.data.scheduledAt).toBe(s2);
    expect(qb.queue).toEqual({ at: s2, timezone: "UTC" });
    expect(schedJobs(id).at(-1)?.opts?.jobId).toBe(`sched-${id}-${Date.parse(s2)}`);
    // Queued again: its own slot is not counted as taken, so it stays.
    expect((await (await v1Post.PATCH(call("PATCH", `/api/v1/posts/${id}`, { key, body: { schedule: "queue" } }), ctx(id))).json()).data.scheduledAt).toBe(s2);
    const back = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${id}`, { key, body: { scheduledAt: fixed } }), ctx(id));
    expect(back.status).toBe(200);
    const bb = await back.json();
    expect(bb.data.scheduledAt).toBe(fixed);
    expect(bb.queue).toBeUndefined();
    const empty = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${id}`, { key, body: {} }), ctx(id));
    expect(empty.status).toBe(400);
    expect((await empty.json()).error.message).toBe('scheduledAt: Send scheduledAt, or "schedule": "queue" for the next open queue slot, or targets with options.');
    expect((await v1Post.PATCH(call("PATCH", `/api/v1/posts/${id}`, { key, body: { schedule: "queue", title: "x" } }), ctx(id))).status).toBe(400);
  }, T);

  test("plan gate: a Free studio's key gets 402 and nothing is booked", async () => {
    const owner = await person({ paid: false });
    await setSlots(owner.user.id, hourlySlots());
    const key = await rawKey(owner.user.id);
    const m = await media(owner.user.id);
    const r = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: postBody(m.id, { schedule: "queue" }) }), ctx());
    expect(r.status).toBe(402);
    expect((await r.json()).error.code).toBe("plan_limit");
    const p = await draft(owner);
    expect((await v1Post.PATCH(call("PATCH", `/api/v1/posts/${p.id}`, { key, body: { schedule: "queue" } }), ctx(p.id))).status).toBe(402);
    expect(await db.post.count({ where: { userId: owner.user.id, status: "scheduled" } })).toBe(0);
  }, T);

  test("member scope: a manager queues only to the accounts given; an editor can't queue", async () => {
    const owner = await person({ platforms: ["instagram", "youtube"] });
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const t = tag();
    const member = await db.user.create({ data: { name: "M", email: `r1431m-${t}@test.dev`, passwordHash: "x" } });
    const seat = await db.teamMember.create({ data: { ownerId: owner.user.id, userId: member.id, email: member.email, role: "manager", status: "active", accountIds: JSON.stringify([owner.accounts.instagram.id]), tokenHash: `r1431-${t}`, acceptedAt: new Date() } });
    const key = await rawKey(member.id, owner.user.id);
    const ok = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: postBody((await media(owner.user.id)).id, { schedule: "queue" }) }), ctx());
    expect(ok.status).toBe(201);
    expect((await ok.json()).data.scheduledAt).toBe(firstOpen(slots, "UTC", new Date(), 1)[0]);
    const notGiven = await v1Posts.POST(
      call("POST", "/api/v1/posts", { key, body: { mediaId: (await media(owner.user.id)).id, targets: [{ platform: "youtube", accountId: owner.accounts.youtube.id, title: "x" }], schedule: "queue" } }),
      ctx(),
    );
    expect(notGiven.status).toBeGreaterThanOrEqual(400);
    expect(notGiven.status).toBeLessThan(500);
    const theirs = await draft(owner, "youtube");
    const move = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${theirs.id}`, { key, body: { schedule: "queue" } }), ctx(theirs.id));
    expect(move.status).toBe(404);
    expect(await db.post.count({ where: { userId: owner.user.id, status: "scheduled", targets: { some: { platform: "youtube" } } } })).toBe(0);
    await db.teamMember.update({ where: { id: seat.id }, data: { role: "editor" } });
    const ed = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: postBody((await media(owner.user.id)).id, { schedule: "queue" }) }), ctx());
    expect(ed.status).toBe(403);
    expect((await ed.json()).error.code).toBe("role");
    const mine = await draft(owner);
    expect((await v1Post.PATCH(call("PATCH", `/api/v1/posts/${mine.id}`, { key, body: { schedule: "queue" } }), ctx(mine.id))).status).toBe(403);
  }, T);
});

describe("R1431 MCP create_post send queue", () => {
  const MODERN = "2026-07-28";
  type ToolResult = { isError: boolean; structuredContent: Record<string, any> };
  const tool = (key: string, args: Record<string, unknown>) =>
    mcp
      .POST(
        new NextRequest("https://www.outlly.test/api/v1/mcp", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}`, "mcp-protocol-version": MODERN, "mcp-method": "tools/call", "mcp-name": "create_post" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_post", arguments: args, _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {} } } }),
        }),
        { params: {} } as never,
      )
      .then(async (r) => (await r.json()).result as ToolResult);

  test("books the next open slot, needs an idempotencyKey, refuses scheduledAt with it, and a retry books nothing new", async () => {
    const owner = await person();
    const key = await rawKey(owner.user.id);
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const [first] = firstOpen(slots, "UTC", new Date(), 1);
    const base = postBody((await media(owner.user.id)).id, { send: "queue" });
    const noKey = await tool(key, base);
    expect(noKey.isError).toBe(true);
    expect(noKey.structuredContent.error.message).toBe('idempotencyKey: Add an idempotencyKey (any new string of up to 64 letters, digits, - or _) when send is "queue", so a retry never books the post twice.');
    const withAt = await tool(key, { ...base, idempotencyKey: `k-${tag()}`, scheduledAt: first });
    expect(withAt.isError).toBe(true);
    expect(withAt.structuredContent.error.code).toBe("validation");
    const args = { ...base, idempotencyKey: `k-${tag()}` };
    const a = await tool(key, args);
    expect(a.isError).toBe(false);
    expect(a.structuredContent.data.scheduledAt).toBe(first);
    expect(a.structuredContent.queue).toEqual({ at: first, timezone: "UTC" });
    expect(a.structuredContent.replayed).toBe(false);
    const b = await tool(key, args);
    expect(b.structuredContent.replayed).toBe(true);
    expect(b.structuredContent.data.id).toBe(a.structuredContent.data.id);
    expect(await db.post.count({ where: { userId: owner.user.id, status: "scheduled" } })).toBe(1);
  }, T);
});

describe("R1431 studio launch with queue: true", () => {
  async function studioOwner(paid = true) {
    const owner = await person({ paid });
    g.__r1431User = ownerSession(owner.user);
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    return { owner, slots };
  }
  const launch = (id: string, body: Record<string, unknown>) => appLaunch.POST(studio("POST", `/api/posts/${id}/launch`, { mode: "schedule", confirmed: true, ...body }), ctx(id));

  test("the slot the button showed is booked as shown while it is still open", async () => {
    const { owner, slots } = await studioOwner();
    const [shown] = firstOpen(slots, "UTC", new Date(), 1);
    const r = await launch((await draft(owner)).id, { scheduledAt: shown, queue: true });
    expect(r.status).toBe(202);
    const b = await r.json();
    expect(b.queue).toEqual({ at: shown, timezone: "UTC", requested: shown, moved: false });
    expect(b.post.scheduledAt).toBe(shown);
  }, T);

  test("taken in between: it lands on the next open slot and says so", async () => {
    const { owner, slots } = await studioOwner();
    const [shown, next] = firstOpen(slots, "UTC", new Date(), 2);
    const tab2 = await draft(owner);
    await db.post.update({ where: { id: tab2.id }, data: { status: "scheduled", scheduledAt: new Date(shown) } });
    const r = await launch((await draft(owner)).id, { scheduledAt: shown, queue: true });
    expect(r.status).toBe(202);
    const b = await r.json();
    expect(b.queue).toEqual({ at: next, timezone: "UTC", requested: shown, moved: true });
    expect(b.post.scheduledAt).toBe(next);
    expect(queueMovedLine(b.queue)).toBe(`That time was just taken. Queued for ${slotWhen(next, "UTC")} instead.`);
  }, T);

  test("two tabs press Schedule on the same shown slot at once: one keeps it, the other moves and is told", async () => {
    const { owner, slots } = await studioOwner();
    const [shown, next] = firstOpen(slots, "UTC", new Date(), 2);
    const [a, b] = await Promise.all([draft(owner), draft(owner)]);
    const res = await Promise.all([launch(a.id, { scheduledAt: shown, queue: true }), launch(b.id, { scheduledAt: shown, queue: true })]);
    expect(res.map((r) => r.status)).toEqual([202, 202]);
    const q = (await Promise.all(res.map((r) => r.json()))).map((x) => x.queue);
    expect(q.map((x) => x.at).sort()).toEqual([shown, next]);
    expect(q.filter((x) => x.moved).length).toBe(1);
  }, T);

  test("a time that isn't a slot is not trusted as one: the next open slot is booked", async () => {
    const { owner, slots } = await studioOwner();
    const [s1] = firstOpen(slots, "UTC", new Date(), 1);
    const odd = new Date(Date.parse(s1) + 10 * 60_000).toISOString();
    const r = await launch((await draft(owner)).id, { scheduledAt: odd, queue: true });
    expect((await r.json()).queue).toMatchObject({ at: s1, moved: true });
  }, T);

  test("without the flag (an older app) the time is booked exactly as sent, taken or not", async () => {
    const { owner, slots } = await studioOwner();
    const [shown] = firstOpen(slots, "UTC", new Date(), 1);
    const other = await draft(owner);
    await db.post.update({ where: { id: other.id }, data: { status: "scheduled", scheduledAt: new Date(shown) } });
    const r = await launch((await draft(owner)).id, { scheduledAt: shown });
    expect(r.status).toBe(202);
    const b = await r.json();
    expect(b.queue).toBeUndefined();
    expect(b.post.scheduledAt).toBe(shown);
  }, T);

  test("Free plan: the studio's queue works as before (no API needed)", async () => {
    const { owner, slots } = await studioOwner(false);
    const [shown] = firstOpen(slots, "UTC", new Date(), 1);
    const r = await launch((await draft(owner)).id, { scheduledAt: shown, queue: true });
    expect(r.status).toBe(202);
    expect((await r.json()).queue.at).toBe(shown);
  }, T);

  test("both composers send the flag only for a time from Next queue slot, and show where it landed", () => {
    for (const f of ["components/create/CreateWorkspace.tsx", "components/create/FormatComposer.tsx"]) {
      const src = readFileSync(f, "utf8");
      expect(src).toContain("pickedFromQueue(queuePick, when)");
      expect(src).toContain("...(queue ? { queue: true } : {})");
      expect(src).toContain('if (r.queue?.moved) toast(queueMovedLine(r.queue), "info");');
    }
    expect(readFileSync("components/create/FormatComposer.tsx", "utf8")).toContain("<NextSlotButton onPick={pickQueue}");
    expect(readFileSync("components/create/CreateWorkspace.tsx", "utf8")).toContain("onQueuePick={pickQueue}");
    expect(readFileSync("components/create/LaunchPanel.tsx", "utf8")).toContain("<NextSlotButton onPick={p.onQueuePick ?? p.onWhen}");
  });
});

describe("R1431 review fixes", () => {
  const conflict = () => Object.assign(new Error("write conflict (test)"), { code: "P2034" });
  type Tx = typeof db.$transaction;
  /** Runs `before` ahead of every Serializable transaction (only the settle uses one) while it is set. */
  async function aroundSettle<R>(before: () => Promise<void> | void, body: () => Promise<R>, after?: () => void): Promise<R> {
    const real = db.$transaction.bind(db) as Tx;
    (db as unknown as { $transaction: unknown }).$transaction = (async (arg: unknown, opts?: { isolationLevel?: string }) => {
      const settle = typeof arg === "function" && opts?.isolationLevel === "Serializable";
      if (settle) await before();
      const out = await (real as (a: unknown, o?: unknown) => Promise<unknown>)(arg, opts);
      if (settle) after?.();
      return out;
    }) as unknown as Tx;
    try {
      return await body();
    } finally {
      (db as unknown as { $transaction: unknown }).$transaction = real;
    }
  }
  /**
   * Refuses the launch of `id` at any time not in `allowed`, at the launch's own write. R1619: a queue that can't take
   * the wake-up no longer fails a booking (the sweep sends the post), so the refusal has to come from the launch itself.
   */
  function refuseLaunch(id: string, allowed: string[], error: () => Error) {
    const post = db.post as unknown as { updateMany: (a: { where?: { id?: unknown }; data?: { status?: string; scheduledAt?: unknown } }) => Promise<unknown> };
    const real = post.updateMany;
    post.updateMany = (a) => {
      const at = a.data?.scheduledAt;
      if (a.where?.id === id && a.data?.status === "scheduled" && at instanceof Date && !allowed.some((t) => Date.parse(t) === at.getTime())) return Promise.reject(error());
      return real.call(db.post, a);
    };
    return () => void (post.updateMany = real);
  }
  const services = () => import("../lib/services");
  /** A post booked at a time picked by hand, through the app's own launch. */
  async function bookedAt(owner: Awaited<ReturnType<typeof person>>, at: string, platform = "instagram") {
    const p = await draft(owner, platform);
    await (await services()).launchPost(owner.user.id, p.id, "schedule", new Date(at), "realistic");
    return p;
  }
  const uses = (userId: string) =>
    db.featureUse.findMany({ where: { userId }, select: { feature: true, period: true, ref: true }, orderBy: [{ feature: "asc" }, { ref: "asc" }] });
  const state = async (id: string) => {
    const p = await db.post.findUniqueOrThrow({ where: { id } });
    return { status: p.status, scheduledAt: iso(p.scheduledAt), jobs: schedJobs(id).map((j) => j.opts?.jobId) };
  };

  test("the settle never gets through: a draft stays a draft, a booked post keeps its time, 503 queue_busy", async () => {
    const owner = await person({ platforms: ["instagram", "x"], xPostLimit: 50 });
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const fixed = new Date(Date.parse(firstOpen(slots, "UTC", new Date(), 3)[2]) + 20 * 60_000).toISOString();
    const booked = await bookedAt(owner, fixed, "x");
    const fresh = await draft(owner);
    const before = { booked: await state(booked.id), fresh: await state(fresh.id), uses: await uses(owner.user.id) };
    expect(before.uses.map((u) => u.feature)).toContain("x-post");
    let calls = 0;
    const me = ownerSession(owner.user);
    const errs = await aroundSettle(
      () => {
        calls++;
        throw conflict();
      },
      async () => [await slotsServer.bookNextSlot(me, fresh.id).catch((e) => e), await slotsServer.bookNextSlot(me, booked.id).catch((e) => e)],
    );
    for (const e of errs) expect({ status: e.status, code: e.code, message: e.message }).toEqual({ status: 503, code: "QUEUE_BUSY", message: slotsServer.QUEUE_BUSY_REASON });
    expect(calls).toBe(2 * (9 + 7)); // the first budget, then the longer one (6 retries), for each booking
    expect(await state(fresh.id)).toEqual({ ...before.fresh, jobs: [expect.stringContaining(`sched-${fresh.id}-`)] });
    expect((await state(fresh.id)).status).toBe("draft");
    const after = await state(booked.id);
    expect({ status: after.status, scheduledAt: after.scheduledAt }).toEqual({ status: "scheduled", scheduledAt: fixed });
    expect(after.jobs.at(-1)).toBe(`sched-${booked.id}-${Date.parse(fixed)}`);
    expect(await uses(owner.user.id)).toEqual(before.uses);
  }, 120_000);

  test("API: 503 queue_busy releases the Idempotency-Key, and the same key books once the queue is free", async () => {
    const owner = await person();
    const key = await rawKey(owner.user.id);
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const p = await draft(owner);
    const req = () => call("PATCH", `/api/v1/posts/${p.id}`, { key, body: { schedule: "queue" }, headers: { "idempotency-key": "r1431-busy-1" } });
    const busy = await aroundSettle(() => {
      throw conflict();
    }, () => v1Post.PATCH(req(), ctx(p.id)));
    expect(busy.status).toBe(503);
    expect((await busy.json()).error).toEqual({ code: "queue_busy", message: slotsServer.QUEUE_BUSY_REASON });
    expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("draft");
    const ok = await v1Post.PATCH(req(), ctx(p.id));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Idempotent-Replayed")).toBeNull();
    expect((await ok.json()).data.scheduledAt).toBe(firstOpen(slots, "UTC", new Date(), 1)[0]);
  }, 120_000);

  test("a settle that fails through its first budget gets through on the longer one", async () => {
    const owner = await person();
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const p = await draft(owner);
    let calls = 0;
    const r = await aroundSettle(
      () => {
        if (++calls <= 9) throw conflict();
      },
      () => slotsServer.bookNextSlot(ownerSession(owner.user), p.id),
    );
    expect(calls).toBe(10);
    expect(r.at).toBe(firstOpen(slots, "UTC", new Date(), 1)[0]);
    expect(await state(p.id)).toMatchObject({ status: "scheduled", scheduledAt: r.at });
  }, 60_000);

  test("a booking that hangs gives up the studio's turn after the ceiling; it is not run twice and still lands on its own slot", async () => {
    const owner = await person();
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const [s1, s2] = firstOpen(slots, "UTC", new Date(), 2);
    const a = await draft(owner);
    const b = await draft(owner);
    const me = ownerSession(owner.user);
    const ceiling = slotsServer.queueLimits.turnCeilingMs;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let aDone = false;
    let entered!: () => void;
    const inLaunch = new Promise<void>((r) => (entered = r));
    addHook = (data) => (data.postId === a.id ? (entered(), held) : undefined);
    slotsServer.queueLimits.turnCeilingMs = 300;
    try {
      const first = slotsServer.bookNextSlot(me, a.id).finally(() => (aDone = true));
      await inLaunch; // a has booked s1 and hangs on its job
      const started = Date.now();
      const second = await slotsServer.bookNextSlot(me, b.id);
      expect(aDone).toBe(false);
      expect(Date.now() - started).toBeLessThan(20_000);
      expect(second.at).toBe(s2);
      release();
      const firstAnswer = await first;
      expect(firstAnswer.at).toBe(s1);
    } finally {
      addHook = null;
      slotsServer.queueLimits.turnCeilingMs = ceiling;
      release();
    }
    expect(schedJobs(a.id).map((j) => j.opts?.jobId)).toEqual([`sched-${a.id}-${Date.parse(s1)}`]);
    expect(schedJobs(b.id).map((j) => j.opts?.jobId)).toEqual([`sched-${b.id}-${Date.parse(s2)}`]);
    expect([await scheduledAt(a.id), await scheduledAt(b.id)]).toEqual([s1, s2]);
  }, 60_000);

  test("a booked post the queue can't take is refused before it is touched: same time, job, status and allowance", async () => {
    const owner = await person({ platforms: ["instagram", "x"], xPostLimit: 50 });
    const key = await rawKey(owner.user.id);
    const slots: Slot[] = [{ day: 3, time: "10:00" }];
    await setSlots(owner.user.id, slots);
    for (const at of firstOpen(slots, "UTC", new Date(), 20)) {
      const holder = await draft(owner);
      await db.post.update({ where: { id: holder.id }, data: { status: "scheduled", scheduledAt: new Date(at) } });
    }
    const fixed = new Date(Date.now() + 3 * DAY + 7 * 60_000).toISOString();
    const p = await bookedAt(owner, fixed, "x");
    const before = { post: await state(p.id), uses: await uses(owner.user.id) };
    expect(before.uses.map((u) => u.feature)).toContain("x-post");
    const full = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${p.id}`, { key, body: { schedule: "queue" } }), ctx(p.id));
    expect(full.status).toBe(409);
    expect((await full.json()).error).toMatchObject({ code: "queue_full", message: slotsServer.QUEUE_FULL_REASON });
    await setSlots(owner.user.id, []);
    const none = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${p.id}`, { key, body: { schedule: "queue" } }), ctx(p.id));
    expect(none.status).toBe(409);
    expect((await none.json()).error).toMatchObject({ code: "no_queue_slots", message: slotsServer.NO_SLOTS_REASON });
    expect(await state(p.id)).toEqual(before.post);
    expect(before.post).toMatchObject({ status: "scheduled", scheduledAt: fixed });
    expect(await uses(owner.user.id)).toEqual(before.uses);
  }, T);

  test("refused after a move: a booked post goes back to its earlier time; with that time gone it is a draft and the error says so", async () => {
    const { HttpError: HttpErr } = await import("../lib/http");
    const owner = await person({ platforms: ["instagram", "x"], xPostLimit: 50 });
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const [s1] = firstOpen(slots, "UTC", new Date(), 1);
    const fixed = new Date(Date.parse(s1) + 3 * 3_600_000 + 20 * 60_000).toISOString();
    const me = ownerSession(owner.user);
    // Another post lands on the slot just before this one settles, so it moves, and the move's launch is refused.
    const run = async (id: string) => {
      let clashed = false;
      const allow = refuseLaunch(id, [s1, fixed], () => new HttpErr(409, "That time can't be booked (test)."));
      try {
        return await aroundSettle(async () => {
          if (clashed) return;
          clashed = true;
          const other = await draft(owner);
          await db.post.update({ where: { id: other.id }, data: { status: "scheduled", scheduledAt: new Date(s1) } });
        }, () => slotsServer.bookNextSlot(me, id).catch((e) => e));
      } finally {
        allow();
      }
    };
    const p = await bookedAt(owner, fixed, "x");
    const before = await uses(owner.user.id);
    expect(before.map((u) => u.feature)).toContain("x-post");
    const e1 = await run(p.id);
    expect({ status: e1.status, message: e1.message }).toEqual({ status: 409, message: "That time can't be booked (test)." });
    const back = await state(p.id);
    expect({ status: back.status, scheduledAt: back.scheduledAt }).toEqual({ status: "scheduled", scheduledAt: fixed });
    expect(back.jobs.at(-1)).toBe(`sched-${p.id}-${Date.parse(fixed)}`);
    expect(await uses(owner.user.id)).toEqual(before);

    // The earlier time is now too close to book again.
    await db.post.update({ where: { id: p.id }, data: { scheduledAt: new Date(Date.now() + 30_000) } });
    await db.post.deleteMany({ where: { userId: owner.user.id, id: { not: p.id }, scheduledAt: new Date(s1) } });
    const e2 = await run(p.id);
    expect({ status: e2.status, message: e2.message }).toEqual({ status: 409, message: "That time can't be booked (test). It is a draft now." });
    expect(await state(p.id)).toMatchObject({ status: "draft", scheduledAt: null });
    expect((await uses(owner.user.id)).filter((u) => u.feature === "x-post")).toEqual([]);
  }, 60_000);

  test("the settle's answer comes from the row: a time it wrote itself is a move, one changed by someone else is left", async () => {
    const owner = await person();
    const now = new Date();
    const slots = hourlySlots(now);
    await setSlots(owner.user.id, slots);
    const [s1, s2] = firstOpen(slots, "UTC", now, 2);
    const p = await draft(owner);
    await db.post.update({ where: { id: p.id }, data: { status: "scheduled", scheduledAt: new Date(s2) } });
    const where = await slotsServer.takenWhere(ownerSession(owner.user), now, p.id);
    expect(await slotsServer.settleQueueSlot(owner.user.id, p.id, slots, "UTC", now, where, new Date(s1), { wrote: [Date.parse(s2)] })).toEqual({ at: new Date(s2), moved: true });
    expect(await slotsServer.settleQueueSlot(owner.user.id, p.id, slots, "UTC", now, where, new Date(s1))).toEqual({ at: new Date(s2), moved: false });
    expect(await slotsServer.settleQueueSlot(owner.user.id, p.id, slots, "UTC", now, where, new Date(s2))).toEqual({ at: new Date(s2), moved: false });
  }, T);

  test("PATCH reads no more than 256 KB: 413 and the post untouched", async () => {
    const owner = await person();
    const key = await rawKey(owner.user.id);
    await setSlots(owner.user.id, hourlySlots());
    const p = await draft(owner);
    const big = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${p.id}`, { key, body: { schedule: "queue", pad: "x".repeat(300 * 1024) } }), ctx(p.id));
    expect(big.status).toBe(413);
    expect((await big.json()).error.code).toBe("too_large");
    expect(await state(p.id)).toEqual({ status: "draft", scheduledAt: null, jobs: [] });
    expect(readFileSync("app/api/v1/posts/[id]/route.ts", "utf8")).toContain("const raw = await readApiBody(req);");
  }, T);

  test("round 2: one deadline for the settles: attempts stop at it, the post is put back, the key is released", async () => {
    const owner = await person();
    const key = await rawKey(owner.user.id);
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const fixed = new Date(Date.parse(firstOpen(slots, "UTC", new Date(), 3)[2]) + 20 * 60_000).toISOString();
    const p = await bookedAt(owner, fixed);
    const req = () => call("PATCH", `/api/v1/posts/${p.id}`, { key, body: { schedule: "queue" }, headers: { "idempotency-key": "r1431-deadline-1" } });
    const keep = slotsServer.queueLimits.settleDeadlineMs;
    slotsServer.queueLimits.settleDeadlineMs = 1_000;
    let calls = 0;
    const started = Date.now();
    let busy: Response;
    try {
      busy = await aroundSettle(async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 150));
        throw conflict();
      }, () => v1Post.PATCH(req(), ctx(p.id)));
    } finally {
      slotsServer.queueLimits.settleDeadlineMs = keep;
    }
    expect(busy.status).toBe(503);
    expect((await busy.json()).error).toEqual({ code: "queue_busy", message: slotsServer.QUEUE_BUSY_REASON });
    expect(calls).toBeGreaterThan(1);
    expect(calls).toBeLessThan(9); // stopped by the deadline, before even the first budget ran out
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await state(p.id)).toMatchObject({ status: "scheduled", scheduledAt: fixed });
    expect(schedJobs(p.id).at(-1)?.opts?.jobId).toBe(`sched-${p.id}-${Date.parse(fixed)}`);
    const ok = await v1Post.PATCH(req(), ctx(p.id));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Idempotent-Replayed")).toBeNull();
    expect((await ok.json()).data.scheduledAt).toBe(firstOpen(slots, "UTC", new Date(), 1)[0]);
  }, 60_000);

  test("round 2: putBack says draft only when it is one: the unschedule fails, so the answer is busy, no draft sentence", async () => {
    const { HttpError: HttpErr } = await import("../lib/http");
    const owner = await person();
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const [s1] = firstOpen(slots, "UTC", new Date(), 1);
    const p = await bookedAt(owner, new Date(Date.parse(s1) + 3 * 3_600_000 + 20 * 60_000).toISOString());
    // The earlier time is too close to book again, so putBack has to unschedule, and that fails.
    await db.post.update({ where: { id: p.id }, data: { scheduledAt: new Date(Date.now() + 30_000) } });
    const allow = refuseLaunch(p.id, [s1], () => new HttpErr(409, "That time can't be booked (test)."));
    const post = db.post as unknown as { updateMany: (a: { data?: { status?: string; scheduledAt?: unknown } }) => Promise<unknown> };
    const realUpdateMany = post.updateMany;
    let refused = 0;
    post.updateMany = (a) => {
      if (a.data?.status === "draft" && a.data.scheduledAt === null) {
        refused++;
        return Promise.reject(new Error("unschedule failed (test)"));
      }
      return realUpdateMany.call(db.post, a);
    };
    let clashed = false;
    let e: { status?: number; code?: string; message?: string };
    try {
      e = await aroundSettle(async () => {
        if (clashed) return;
        clashed = true;
        const other = await draft(owner);
        await db.post.update({ where: { id: other.id }, data: { status: "scheduled", scheduledAt: new Date(s1) } });
      }, () => slotsServer.bookNextSlot(ownerSession(owner.user), p.id).catch((x) => x));
    } finally {
      post.updateMany = realUpdateMany;
      allow();
    }
    expect(refused).toBe(1);
    expect({ status: e.status, code: e.code, message: e.message }).toEqual({ status: 503, code: "QUEUE_BUSY", message: slotsServer.QUEUE_BUSY_REASON });
    expect(e.message).not.toContain("draft");
    expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("scheduled");
  }, 60_000);

  test("round 2: three bookings queued behind a hung one are let through one ceiling apart, not all together", async () => {
    const owner = await person();
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const want = firstOpen(slots, "UTC", new Date(), 4);
    const posts = [await draft(owner), await draft(owner), await draft(owner), await draft(owner)];
    const ids = posts.map((p) => p.id);
    const me = ownerSession(owner.user);
    const keep = slotsServer.queueLimits.turnCeilingMs;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const entered: number[] = [];
    addHook = (data) => {
      if (!ids.includes(String(data.postId))) return;
      entered.push(Date.now());
      return held;
    };
    slotsServer.queueLimits.turnCeilingMs = 400;
    let answers: { at: string }[];
    try {
      const runs = ids.map((id) => slotsServer.bookNextSlot(me, id));
      while (entered.length < 4) await new Promise((r) => setTimeout(r, 25));
      release();
      answers = await Promise.all(runs);
    } finally {
      addHook = null;
      slotsServer.queueLimits.turnCeilingMs = keep;
      release();
    }
    for (let i = 1; i < 4; i++) expect(entered[i] - entered[i - 1]).toBeGreaterThanOrEqual(300);
    expect(answers.map((a) => a.at).sort()).toEqual(want);
  }, 60_000);

  test("round 2: a retry after the settle's own commit landed still reports the move, and the new time gets its job", async () => {
    const owner = await person();
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const [s1, s2] = firstOpen(slots, "UTC", new Date(), 2);
    const p = await draft(owner);
    let n = 0;
    let lost = false;
    const r = await aroundSettle(
      async () => {
        if (n++) return;
        const other = await draft(owner);
        await db.post.update({ where: { id: other.id }, data: { status: "scheduled", scheduledAt: new Date(s1) } });
      },
      () => slotsServer.bookNextSlot(ownerSession(owner.user), p.id),
      () => {
        if (lost) return;
        lost = true;
        throw conflict(); // the commit landed, its answer did not
      },
    );
    expect(n).toBe(2);
    expect(r.at).toBe(s2);
    expect(await scheduledAt(p.id)).toBe(s2);
    expect(schedJobs(p.id).map((j) => j.opts?.jobId)).toEqual([`sched-${p.id}-${Date.parse(s1)}`, `sched-${p.id}-${Date.parse(s2)}`]);
  }, T);

  test("round 2: a time changed by hand between booking and settle is left alone: no move, no new job", async () => {
    const owner = await person();
    const slots = hourlySlots();
    await setSlots(owner.user.id, slots);
    const [s1] = firstOpen(slots, "UTC", new Date(), 1);
    const byHand = new Date(Date.parse(s1) + 2 * 3_600_000 + 10 * 60_000);
    const holder = await draft(owner);
    await db.post.update({ where: { id: holder.id }, data: { status: "scheduled", scheduledAt: byHand } });
    const p = await draft(owner);
    let n = 0;
    const r = await aroundSettle(async () => {
      if (n++) return;
      await db.post.update({ where: { id: p.id }, data: { scheduledAt: byHand } });
    }, () => slotsServer.bookNextSlot(ownerSession(owner.user), p.id));
    expect(r).toMatchObject({ at: byHand.toISOString(), moved: false });
    expect(await scheduledAt(p.id)).toBe(byHand.toISOString());
    expect(schedJobs(p.id).map((j) => j.opts?.jobId)).toEqual([`sched-${p.id}-${Date.parse(s1)}`]);
  }, T);
});
