/**
 * R1421: weekly posting slots (the queue). A studio keeps up to 50 weekday + local-time slots; Create's
 * "Next queue slot" books the earliest one at least five minutes ahead that no scheduled post already takes,
 * read in the owner's time zone so a 9:00 slot stays 9:00 across a DST change.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { MIN_OFFER_MS, offerable, REFRESH_BEFORE_MS } from "../components/shared/NextSlotButton";
import { focusAfterRemove, LOOKAHEAD_DAYS, MAX_SLOTS, nextOpenSlot, normaliseSlots, SLOT_LEAD_MS, slotLabel, timeLabel, type Slot } from "../lib/slots";

const at = (iso: string) => new Date(iso);
const iso = (d: Date | null) => d?.toISOString() ?? null;

describe("R1421 normaliseSlots", () => {
  test("sorts by day then time, writes times as HH:MM and folds repeats into one", () => {
    const r = normaliseSlots([{ day: 3, time: "18:30" }, { day: 1, time: "9:05" }, { day: 3, time: "08:00" }, { day: 1, time: "09:05" }]);
    expect(r).toEqual({ ok: true, slots: [{ day: 1, time: "09:05" }, { day: 3, time: "08:00" }, { day: 3, time: "18:30" }] });
  });
  test("only 5-minute steps, real times and days 0 to 6", () => {
    const off = normaliseSlots([{ day: 1, time: "09:07" }]);
    expect(off.ok).toBe(false);
    if (!off.ok) expect(off.error).toBe("Slots are on a 5-minute step. Pick a time like 9:05 AM instead of 9:07 AM.");
    for (const bad of [[{ day: 7, time: "09:00" }], [{ day: 1.5, time: "09:00" }], [{ day: 1, time: "24:00" }], [{ day: 1, time: "9am" }], [{ day: 1 }], [null], "x", null])
      expect(normaliseSlots(bad).ok).toBe(false);
    expect(normaliseSlots([])).toEqual({ ok: true, slots: [] });
  });
  test(`at most ${MAX_SLOTS}, counted after repeats fold`, () => {
    const many = Array.from({ length: MAX_SLOTS + 1 }, (_, i) => ({ day: i % 7, time: `${String(Math.floor(i / 7) + 6).padStart(2, "0")}:00` }));
    expect(normaliseSlots(many).ok).toBe(false);
    expect(normaliseSlots(many.slice(0, MAX_SLOTS)).ok).toBe(true);
    expect(normaliseSlots([...many.slice(0, MAX_SLOTS), many[0]]).ok).toBe(true);
  });
  test("labels read the way the date picker writes times", () => {
    expect(timeLabel("00:05")).toBe("12:05 AM");
    expect(timeLabel("18:30")).toBe("6:30 PM");
    expect(slotLabel({ day: 0, time: "12:00" })).toBe("Sunday 12:00 PM");
  });
});

describe("R1421 focusAfterRemove", () => {
  const list: Slot[] = [{ day: 0, time: "10:00" }, { day: 1, time: "09:00" }, { day: 1, time: "17:00" }, { day: 5, time: "08:00" }];
  test("moves to the next slot in the Monday-first list", () => {
    expect(focusAfterRemove(list, { day: 1, time: "09:00" })).toEqual({ day: 1, time: "17:00" });
    expect(focusAfterRemove(list, { day: 5, time: "08:00" })).toEqual({ day: 0, time: "10:00" });
  });
  test("falls back to the slot before when the last one goes", () => {
    expect(focusAfterRemove(list, { day: 0, time: "10:00" })).toEqual({ day: 5, time: "08:00" });
  });
  test("gives null when nothing would be left or the slot is unknown", () => {
    expect(focusAfterRemove([{ day: 2, time: "12:00" }], { day: 2, time: "12:00" })).toBeNull();
    expect(focusAfterRemove(list, { day: 3, time: "12:00" })).toBeNull();
  });
});

describe("R1421 nextOpenSlot", () => {
  const wed9: Slot[] = [{ day: 3, time: "09:00" }];

  test("no slots: null", () => {
    expect(nextOpenSlot([], "Asia/Kolkata", new Date())).toBeNull();
  });

  test("Asia/Kolkata: the local time, today when it is far enough ahead, else next week", () => {
    // Wed 9 Dec 2026, 08:30 IST = 03:00Z.
    expect(iso(nextOpenSlot(wed9, "Asia/Kolkata", at("2026-12-09T03:00:00Z")))).toBe("2026-12-09T03:30:00.000Z");
    // 08:56 IST: four minutes is inside the lead, so a week later.
    expect(iso(nextOpenSlot(wed9, "Asia/Kolkata", at("2026-12-09T03:26:00Z")))).toBe("2026-12-16T03:30:00.000Z");
    // Exactly the lead away still counts.
    expect(iso(nextOpenSlot(wed9, "Asia/Kolkata", new Date(at("2026-12-09T03:30:00Z").getTime() - SLOT_LEAD_MS)))).toBe("2026-12-09T03:30:00.000Z");
  });

  test("the day is the owner's day, not UTC's", () => {
    // Sat 12 Dec 20:00Z is already Sunday 01:30 in India.
    expect(iso(nextOpenSlot([{ day: 0, time: "09:00" }], "Asia/Kolkata", at("2026-12-12T20:00:00Z")))).toBe("2026-12-13T03:30:00.000Z");
    expect(iso(nextOpenSlot([{ day: 6, time: "23:00" }], "Asia/Kolkata", at("2026-12-12T20:00:00Z")))).toBe("2026-12-19T17:30:00.000Z");
  });

  test("a scheduled post within half a step takes the slot; the next one is used", () => {
    const slots: Slot[] = [{ day: 3, time: "09:00" }, { day: 3, time: "09:05" }, { day: 4, time: "09:00" }];
    const now = at("2026-12-09T03:00:00Z");
    expect(iso(nextOpenSlot(slots, "Asia/Kolkata", now, [at("2026-12-09T03:30:00Z")]))).toBe("2026-12-09T03:35:00.000Z");
    // 2 minutes off still takes 9:00; it doesn't reach 9:05.
    expect(iso(nextOpenSlot(slots, "Asia/Kolkata", now, ["2026-12-09T03:32:00.000Z"]))).toBe("2026-12-09T03:35:00.000Z");
    // 3 minutes off is nearer 9:05: 9:00 stays open.
    expect(iso(nextOpenSlot(slots, "Asia/Kolkata", now, [at("2026-12-09T03:33:00Z").getTime()]))).toBe("2026-12-09T03:30:00.000Z");
    expect(iso(nextOpenSlot(slots, "Asia/Kolkata", now, [at("2026-12-09T03:30:00Z"), at("2026-12-09T03:35:00Z")]))).toBe("2026-12-10T03:30:00.000Z");
    expect(iso(nextOpenSlot(slots, "Asia/Kolkata", now, ["not a date"]))).toBe("2026-12-09T03:30:00.000Z");
  });

  test("America/New_York, clocks forward (14 Mar 2027): 9:00 stays 9:00 local, the UTC hour moves", () => {
    const daily9: Slot[] = [{ day: 6, time: "09:00" }, { day: 0, time: "09:00" }, { day: 1, time: "09:00" }];
    const now = at("2027-03-12T17:00:00Z"); // Fri noon EST
    expect(iso(nextOpenSlot(daily9, "America/New_York", now))).toBe("2027-03-13T14:00:00.000Z"); // Sat, EST (UTC-5)
    expect(iso(nextOpenSlot(daily9, "America/New_York", now, [at("2027-03-13T14:00:00Z")]))).toBe("2027-03-14T13:00:00.000Z"); // Sun, EDT (UTC-4)
    expect(iso(nextOpenSlot(daily9, "America/New_York", now, [at("2027-03-13T14:00:00Z"), at("2027-03-14T13:00:00Z")]))).toBe("2027-03-15T13:00:00.000Z");
  });

  test("America/New_York: a time the clocks skip moves forward by the gap", () => {
    // 02:30 doesn't happen on 14 Mar 2027; it books 03:30 EDT.
    expect(iso(nextOpenSlot([{ day: 0, time: "02:30" }], "America/New_York", at("2027-03-12T17:00:00Z")))).toBe("2027-03-14T07:30:00.000Z");
  });

  test("America/New_York, clocks back (1 Nov 2026): a repeated time is its first one, the next day is on EST", () => {
    const now = at("2026-10-30T16:00:00Z");
    expect(iso(nextOpenSlot([{ day: 0, time: "01:30" }], "America/New_York", now))).toBe("2026-11-01T05:30:00.000Z"); // 01:30 EDT
    expect(iso(nextOpenSlot([{ day: 1, time: "09:00" }], "America/New_York", now))).toBe("2026-11-02T14:00:00.000Z"); // 09:00 EST
  });

  test(`looks ${LOOKAHEAD_DAYS / 7} weeks ahead, then gives up`, () => {
    const now = at("2026-12-09T03:00:00Z");
    const weeks = Array.from({ length: 9 }, (_, i) => new Date(at("2026-12-09T03:30:00Z").getTime() + i * 7 * 86_400_000));
    expect(iso(nextOpenSlot(wed9, "Asia/Kolkata", now, weeks.slice(0, 7)))).toBe(weeks[7].toISOString());
    expect(nextOpenSlot(wed9, "Asia/Kolkata", now, weeks.slice(0, 8))).toBeNull();
  });
});

describe("R1421 the button never offers a time launch would refuse", () => {
  test("a slot under a minute away, or past, is not offerable; one comfortably ahead is", () => {
    const now = Date.parse("2026-12-09T03:00:00Z");
    expect(offerable(new Date(now + MIN_OFFER_MS).toISOString(), now)).toBe(true);
    expect(offerable(new Date(now + MIN_OFFER_MS - 1).toISOString(), now)).toBe(false);
    expect(offerable(new Date(now - 60_000).toISOString(), now)).toBe(false);
    expect(offerable(null, now)).toBe(true);
    expect(REFRESH_BEFORE_MS).toBeGreaterThan(MIN_OFFER_MS);
  });
});

/* ---------------- the routes, against the test database ---------------- */

const jar: Map<string, { value: string; opts: Record<string, unknown> }> = ((globalThis as { __testCookieJar?: Map<string, { value: string; opts: Record<string, unknown> }> }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));
// Same shape as the 1131/1133 files' mock (bun keeps the first module mock for the whole run), driven by the same global.
const g = globalThis as unknown as { __fmtUser?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__fmtUser !== undefined ? g.__fmtUser : realGetCurrentUser()) }));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let slotsRoute: typeof import("../app/api/queue/slots/route");
let nextRoute: typeof import("../app/api/queue/next/route");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  slotsRoute = await import("../app/api/queue/slots/route");
  nextRoute = await import("../app/api/queue/next/route");
}, 60_000);
afterAll(() => {
  delete g.__fmtUser;
  jar.clear();
});

type Owner = Awaited<ReturnType<typeof owner>>;
let n = 0;
async function owner(timezone = "UTC") {
  n++;
  const user = await db.user.create({ data: { name: "QS", email: `qs${n}-${Date.now()}@test.dev`, passwordHash: "x", timezone } });
  const accts = [];
  for (let i = 0; i < 2; i++)
    accts.push(await db.socialAccount.create({ data: { userId: user.id, platform: "instagram", platformUserId: `qs-${n}-${i}`, username: `qs${n}${i}`, accessToken: encrypt("tok"), status: "connected" } }));
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `k/qs${n}.mp4`, mimeType: "video/mp4", size: 1000 } });
  return { user, accts, media };
}
/** Signed in as `o`'s owner, or as a member of `o`'s studio (the session user IS the owner, as in lib/auth). */
function as(o: Owner, role: "owner" | "editor" | "manager" = "owner", scope: string[] | null = null) {
  jar.clear();
  const actor = role === "owner" ? null : { id: `member-${n}`, name: "Member", email: "member@test.dev" };
  g.__fmtUser = { ...o.user, role, joinedAt: o.user.createdAt, actor, scope, baseScope: scope, ws: null };
}
// A signed-in request carries a session cookie, so the rate limit is per person (with a high per-IP ceiling), as in production.
const signedIn = { cookie: "studio_session=test" };
const headers = { ...signedIn, origin: "http://localhost", host: "localhost", "content-type": "application/json" };
const ctx = { params: {} } as never;
const getSlots = async () => {
  const r = await slotsRoute.GET(new NextRequest("http://localhost/api/queue/slots", { headers: signedIn }), ctx);
  return { status: r.status, body: await r.json() };
};
const putRaw = async (body: string) => {
  const r = await slotsRoute.PUT(new NextRequest("http://localhost/api/queue/slots", { method: "PUT", headers, body }), ctx);
  return { status: r.status, body: await r.json() };
};
const putSlots = (slots: unknown, base?: unknown) => putRaw(JSON.stringify(base === undefined ? { slots } : { base, slots }));
const next = async (exclude?: string) => {
  const r = await nextRoute.GET(new NextRequest(`http://localhost/api/queue/next${exclude ? `?exclude=${exclude}` : ""}`, { headers: signedIn }), ctx);
  return { status: r.status, body: await r.json() };
};
const booked = (o: Owner, when: string, status = "scheduled", account = o.accts[0].id, extra: { requireApproval?: boolean } = {}) =>
  db.post.create({ data: { userId: o.user.id, mediaId: o.media.id, status, scheduledAt: new Date(when), ...extra, targets: { create: [{ platform: "instagram", socialAccountId: account }] } } });

const EVERY_DAY: Slot[] = [0, 1, 2, 3, 4, 5, 6].flatMap((day) => [{ day, time: "06:00" }, { day, time: "18:00" }]);

describe("R1421 slots route", () => {
  test("starts empty; a save comes back normalised and is what the next read returns", async () => {
    const o = await owner("Asia/Kolkata");
    as(o);
    expect(await getSlots()).toEqual({ status: 200, body: { slots: [], timezone: "Asia/Kolkata", canEdit: true } });
    const put = await putSlots([{ day: 5, time: "18:00" }, { day: 1, time: "9:00" }, { day: 1, time: "09:00" }]);
    expect(put.status).toBe(200);
    expect(put.body.slots).toEqual([{ day: 1, time: "09:00" }, { day: 5, time: "18:00" }]);
    expect((await getSlots()).body.slots).toEqual(put.body.slots);
    expect(await db.queueSlot.findMany({ where: { userId: o.user.id }, select: { day: true, minute: true }, orderBy: { day: "asc" } })).toEqual([{ day: 1, minute: 540 }, { day: 5, minute: 1080 }]);
    // A save replaces the list; an empty list clears it.
    expect((await putSlots([{ day: 2, time: "07:15" }])).body.slots).toEqual([{ day: 2, time: "07:15" }]);
    expect((await putSlots([])).body.slots).toEqual([]);
    expect(await db.queueSlot.count({ where: { userId: o.user.id } })).toBe(0);
  });

  test("a bad list is a 400 that says why, and nothing changes", async () => {
    const o = await owner();
    as(o);
    await putSlots([{ day: 1, time: "09:00" }]);
    const r = await putSlots([{ day: 1, time: "09:03" }]);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("VALIDATION");
    expect(r.body.error).toContain("5-minute step");
    expect((await putSlots("nope")).status).toBe(400);
    expect((await getSlots()).body.slots).toEqual([{ day: 1, time: "09:00" }]);
  });

  test("each studio sees and changes only its own slots", async () => {
    const a = await owner();
    const b = await owner();
    as(a);
    await putSlots([{ day: 1, time: "09:00" }]);
    as(b);
    expect((await getSlots()).body.slots).toEqual([]);
    await putSlots([{ day: 2, time: "10:00" }]);
    as(a);
    expect((await getSlots()).body.slots).toEqual([{ day: 1, time: "09:00" }]);
  });

  test("members: a manager changes them, an editor only reads them", async () => {
    const o = await owner();
    as(o, "manager");
    expect((await putSlots([{ day: 4, time: "12:00" }])).status).toBe(200);
    as(o, "editor");
    expect(await getSlots()).toEqual({ status: 200, body: { slots: [{ day: 4, time: "12:00" }], timezone: "UTC", canEdit: false } });
    const r = await putSlots([]);
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("Editors can't change queue slots. Ask the owner or a manager.");
    expect(await db.queueSlot.count({ where: { userId: o.user.id } })).toBe(1);
  });

  test("two tabs: a save from a stale copy keeps what the other tab added, and drops only what it removed", async () => {
    const o = await owner();
    as(o);
    const loaded = (await putSlots([{ day: 1, time: "09:00" }, { day: 2, time: "09:00" }])).body.slots;
    // Tab A adds Wednesday.
    const a = await putSlots([...loaded, { day: 3, time: "09:00" }], loaded);
    expect(a.body.slots).toEqual([{ day: 1, time: "09:00" }, { day: 2, time: "09:00" }, { day: 3, time: "09:00" }]);
    // Tab B still holds the first list: it removes Monday and adds Friday.
    const b = await putSlots([{ day: 2, time: "09:00" }, { day: 5, time: "18:00" }], loaded);
    expect(b.status).toBe(200);
    expect(b.body.slots).toEqual([{ day: 2, time: "09:00" }, { day: 3, time: "09:00" }, { day: 5, time: "18:00" }]);
    expect((await getSlots()).body.slots).toEqual(b.body.slots);
    // A slot the other tab already removed stays removed when a stale copy keeps it unchanged.
    const c = await putSlots([{ day: 2, time: "09:00" }, { day: 3, time: "09:00" }, { day: 5, time: "18:00" }, { day: 6, time: "10:00" }], [{ day: 1, time: "09:00" }, { day: 2, time: "09:00" }, { day: 3, time: "09:00" }, { day: 5, time: "18:00" }]);
    expect(c.body.slots).toEqual([{ day: 2, time: "09:00" }, { day: 3, time: "09:00" }, { day: 5, time: "18:00" }, { day: 6, time: "10:00" }]);
    // Without a base (an older client) the list still replaces what is stored.
    expect((await putSlots([{ day: 0, time: "07:00" }])).body.slots).toEqual([{ day: 0, time: "07:00" }]);
  });

  test("a merge that would pass the limit is refused and changes nothing", async () => {
    const o = await owner();
    as(o);
    const fill = Array.from({ length: MAX_SLOTS }, (_, i) => ({ day: i % 7, time: `${String(Math.floor(i / 7) + 6).padStart(2, "0")}:00` }));
    await putSlots(fill);
    const r = await putSlots([{ day: 0, time: "23:55" }], []);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe(`You can keep up to ${MAX_SLOTS} slots. Remove some first.`);
    expect(await db.queueSlot.count({ where: { userId: o.user.id } })).toBe(MAX_SLOTS);
  });

  test("a body that isn't JSON, or isn't a list, is a 400 with a plain message", async () => {
    const o = await owner();
    as(o);
    await putSlots([{ day: 1, time: "09:00" }]);
    const broken = await putRaw("{slots: [");
    expect(broken.status).toBe(400);
    expect(broken.body.error).toBe("That request couldn't be read. Refresh the page and try again.");
    for (const body of ["null", "[]", JSON.stringify({ slots: "x" }), JSON.stringify({ slots: [], base: 3 })]) {
      const r = await putRaw(body);
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(/^Send the slots/);
    }
    expect((await getSlots()).body.slots).toEqual([{ day: 1, time: "09:00" }]);
  });

  test("a write from another site is refused", async () => {
    const o = await owner();
    as(o);
    const r = await slotsRoute.PUT(new NextRequest("http://localhost/api/queue/slots", { method: "PUT", headers: { ...headers, origin: "https://elsewhere.example" }, body: JSON.stringify({ slots: [] }) }), ctx);
    expect(r.status).toBe(403);
  });
});

describe("R1421 next slot route", () => {
  test("no slots: null, so the button links to settings", async () => {
    const o = await owner("Asia/Kolkata");
    as(o);
    expect(await next()).toEqual({ status: 200, body: { at: null, slots: 0, timezone: "Asia/Kolkata" } });
  });

  test("the earliest open slot; a scheduled post takes its slot, and the post being booked doesn't", async () => {
    const o = await owner("America/New_York");
    as(o);
    await putSlots(EVERY_DAY);
    const first = (await next()).body;
    expect(first.slots).toBe(EVERY_DAY.length);
    expect(first.at).toBe(iso(nextOpenSlot(EVERY_DAY, "America/New_York", new Date())));
    const post = await booked(o, first.at);
    const second = (await next()).body.at;
    expect(+new Date(second)).toBeGreaterThan(+new Date(first.at));
    expect(second).toBe(iso(nextOpenSlot(EVERY_DAY, "America/New_York", new Date(), [first.at])));
    expect((await next(post.id)).body.at).toBe(first.at);
  });

  test("a post going out, or waiting for approval, at a slot's time takes it", async () => {
    for (const hold of [
      { status: "publishing" },
      { status: "draft", requireApproval: true },
      { status: "draft", review: "pending" },
    ] as const) {
      const o = await owner();
      as(o);
      await putSlots(EVERY_DAY);
      const first = (await next()).body.at;
      const p = await booked(o, first, hold.status, o.accts[0].id, "requireApproval" in hold ? { requireApproval: true } : {});
      if ("review" in hold) await db.reviewRequest.create({ data: { postId: p.id, tokenHash: `qs-${p.id}`, expiresAt: new Date(Date.now() + 86_400_000) } });
      expect((await next()).body.at).toBe(iso(nextOpenSlot(EVERY_DAY, "UTC", new Date(), [first])));
    }
  });

  test("a draft whose review link has expired or was answered doesn't hold the time", async () => {
    const o = await owner();
    as(o);
    await putSlots(EVERY_DAY);
    const first = (await next()).body.at;
    const p = await booked(o, first, "draft");
    await db.reviewRequest.create({ data: { postId: p.id, tokenHash: `qs-x-${p.id}`, expiresAt: new Date(Date.now() - 1000) } });
    await db.reviewRequest.create({ data: { postId: p.id, tokenHash: `qs-y-${p.id}`, status: "changes_requested", expiresAt: new Date(Date.now() + 86_400_000) } });
    expect((await next()).body.at).toBe(first);
  });

  test("an exclude that isn't a post id is ignored", async () => {
    const o = await owner();
    as(o);
    await putSlots(EVERY_DAY);
    const first = (await next()).body.at;
    await booked(o, first);
    const r = await next(encodeURIComponent("x' OR 1=1"));
    expect(r.status).toBe(200);
    expect(r.body.at).not.toBe(first);
  });

  test("drafts, archived posts and other studios' posts don't take slots", async () => {
    const o = await owner();
    const other = await owner();
    as(o);
    await putSlots(EVERY_DAY);
    const first = (await next()).body.at;
    await booked(o, first, "draft");
    const archived = await booked(o, first);
    await db.post.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });
    await booked(other, first);
    expect((await next()).body.at).toBe(first);
  });

  test("a member limited to some accounts: posts outside them stay out of sight, as on the calendar", async () => {
    const o = await owner();
    as(o);
    await putSlots(EVERY_DAY);
    const first = (await next()).body.at;
    await booked(o, first, "scheduled", o.accts[1].id);
    as(o, "manager", [o.accts[0].id]);
    expect((await next()).body.at).toBe(first);
    as(o);
    expect((await next()).body.at).not.toBe(first);
  });
});
