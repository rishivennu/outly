/**
 * R1603: POST /api/schedule/move with dryRun (lead approval 1). Same checks and the same conflict shape as a real
 * move, but nothing is written: no post row, no audit row, no publishing job, no undo token.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { addDays, atLocal, civilAt, civilKey } from "../lib/agent/dates-core";

const TZ = "Asia/Kolkata";
let db: typeof import("../lib/db").db;
let mv: typeof import("../lib/schedule/move-server");
let cal: typeof import("../lib/schedule/calendar-server");
let encrypt: typeof import("../lib/crypto").encrypt;
let rescheduleSchema: typeof import("../lib/validation").rescheduleSchema;
type Job = { name: string; data: unknown; opts?: { jobId?: string; delayMs?: number } };
const g = globalThis as unknown as { __queueBackend?: unknown };
let jobs: Job[] = [];
let previous: unknown;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  mv = await import("../lib/schedule/move-server");
  cal = await import("../lib/schedule/calendar-server");
  ({ encrypt } = await import("../lib/crypto"));
  ({ rescheduleSchema } = await import("../lib/validation"));
  previous = g.__queueBackend;
  g.__queueBackend = {
    add: async (name: string, data: unknown, opts?: Job["opts"]) => void jobs.push({ name, data, opts }),
    waiting: async (_q: string, jobId: string) => jobs.some((j) => j.opts?.jobId === jobId),
  };
}, 60_000);
afterAll(() => {
  g.__queueBackend = previous;
});

let n = 0;
async function creator() {
  const u = await db.user.create({ data: { name: "Dry", email: `r1603-d-${++n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: TZ } });
  const ig = (await db.socialAccount.create({ data: { userId: u.id, platform: "instagram", platformUserId: `ig-${u.id}`, username: "me_instagram", accessToken: encrypt("tok"), status: "connected" } })).id;
  const media = await Promise.all(Array.from({ length: 3 }, (_, i) => db.media.create({ data: { userId: u.id, originalFilename: `m${i}.mp4`, storageKey: `r1603/${u.id}-${i}.mp4`, mimeType: "video/mp4", size: 1000, duration: 30, status: "ready" } })));
  return { u, ig, media };
}
const at = (days: number, h: number, min = 0) => atLocal(addDays(civilAt(new Date(), TZ), days), { h, min }, TZ);
const booked = (userId: string, when: Date, mediaId: string, accountId: string, title = "Reel") =>
  db.post.create({ data: { userId, mediaId, title, status: "scheduled", scheduledAt: when, targets: { create: [{ platform: "instagram", socialAccountId: accountId, platformStatus: "pending" }] } } });
const actor = (userId: string) => ({ userId, role: "owner", name: null, member: false });
const snapshot = async (userId: string, ids: string[]) => ({
  posts: (await db.post.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" }, select: { id: true, scheduledAt: true, updatedAt: true, status: true } })).map((p) => ({ ...p, scheduledAt: p.scheduledAt?.toISOString(), updatedAt: p.updatedAt.toISOString() })),
  audit: await db.auditLog.count({ where: { targetId: { in: ids } } }),
  undo: await db.setting.count({ where: { key: { contains: userId } } }),
});

describe("dry run", () => {
  test("the body takes dryRun, default off", () => {
    const base = { moves: [{ postId: "ckabcdefghijklmnopqrstuvw", scheduledAt: new Date().toISOString() }] };
    expect(rescheduleSchema.parse(base).dryRun).toBeUndefined();
    expect(rescheduleSchema.parse({ ...base, dryRun: true }).dryRun).toBe(true);
    expect(rescheduleSchema.safeParse({ ...base, dryRun: "yes" }).success).toBe(false);
  });

  test("answers the plan and leaves rows, audit, jobs and undo untouched", async () => {
    jobs = [];
    const { u, ig, media } = await creator();
    const a = await booked(u.id, at(3, 10), media[0]!.id, ig, "First");
    const b = await booked(u.id, at(4, 10), media[1]!.id, ig, "Second");
    const before = await snapshot(u.id, [a.id, b.id]);
    const r = await mv.rescheduleMany(u.id, [{ postId: a.id, at: at(5, 18) }, { postId: b.id, at: at(6, 18) }], { tz: TZ, scope: null, actor: actor(u.id), dryRun: true });
    expect(r.dryRun).toBe(true);
    expect(r.token).toBeNull();
    expect(r.unconfirmed).toEqual([]);
    expect(r.moved).toEqual([
      { postId: a.id, from: at(3, 10).toISOString(), to: at(5, 18).toISOString() },
      { postId: b.id, from: at(4, 10).toISOString(), to: at(6, 18).toISOString() },
    ]);
    expect(await snapshot(u.id, [a.id, b.id])).toEqual(before);
    expect(jobs).toEqual([]);
  });

  test("a limit conflict comes back as unconfirmed days instead of a 409, and still writes nothing", async () => {
    jobs = [];
    const { u, ig, media } = await creator();
    await cal.saveSchedulePrefs(u.id, { limit: { perDay: 1 } });
    const there = await booked(u.id, at(5, 10), media[0]!.id, ig, "Already there");
    const a = await booked(u.id, at(3, 10), media[1]!.id, ig);
    const day = civilKey(civilAt(at(5, 15), TZ));
    const before = await snapshot(u.id, [a.id, there.id]);
    const r = await mv.rescheduleMany(u.id, [{ postId: a.id, at: at(5, 15) }], { tz: TZ, scope: null, actor: actor(u.id), dryRun: true });
    expect(r.unconfirmed).toEqual([day]);
    expect(r.conflicts.days.map((d) => d.day)).toEqual([day]);
    const confirmed = await mv.rescheduleMany(u.id, [{ postId: a.id, at: at(5, 15) }], { tz: TZ, scope: null, actor: actor(u.id), dryRun: true, confirmedDays: [day] });
    expect(confirmed.unconfirmed).toEqual([]);
    expect(await snapshot(u.id, [a.id, there.id])).toEqual(before);
    expect(jobs).toEqual([]);
    await expect(mv.rescheduleMany(u.id, [{ postId: a.id, at: at(5, 15) }], { tz: TZ, scope: null, actor: actor(u.id) })).rejects.toMatchObject({ status: 409, code: "calendar_conflict" });
  });

  test("the same refusals as a real move: someone else's post, a past time, a scope outside it", async () => {
    const one = await creator();
    const two = await creator();
    const theirs = await booked(two.u.id, at(3, 10), two.media[0]!.id, two.ig);
    await expect(mv.rescheduleMany(one.u.id, [{ postId: theirs.id, at: at(5, 10) }], { tz: TZ, scope: null, actor: actor(one.u.id), dryRun: true })).rejects.toMatchObject({ status: 404 });
    const mine = await booked(one.u.id, at(3, 10), one.media[0]!.id, one.ig, "Secret launch");
    await expect(mv.rescheduleMany(one.u.id, [{ postId: mine.id, at: new Date(Date.now() - 60_000) }], { tz: TZ, scope: null, actor: actor(one.u.id), dryRun: true })).rejects.toMatchObject({ status: 400, code: "too_soon" });
    const err = await mv.rescheduleMany(one.u.id, [{ postId: mine.id, at: at(5, 10) }], { tz: TZ, scope: ["some-other-account"], actor: actor(one.u.id), dryRun: true }).catch((e: { status: number; message: string }) => e);
    expect((err as { status: number }).status).toBe(404);
    expect((err as { message: string }).message).not.toContain("Secret launch");
  });
});
