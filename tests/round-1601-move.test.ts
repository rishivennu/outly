/**
 * R1601: moving booked posts (Calendar drag and drop, a batch's board) through the one scheduling service: revalidated
 * inside the lock, one transaction with an audit row per post, the publishing queue updated, a race refused, and
 * undo that only restores posts still where they were moved to.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { addDays, atLocal, civilAt, civilKey } from "../lib/agent/dates-core";

const TZ = "Asia/Kolkata";
let db: typeof import("../lib/db").db;
let mv: typeof import("../lib/schedule/move-server");
let cal: typeof import("../lib/schedule/calendar-server");
let encrypt: typeof import("../lib/crypto").encrypt;
type Job = { name: string; data: unknown; opts?: { jobId?: string; delayMs?: number } };
const g = globalThis as unknown as { __queueBackend?: unknown };
let jobs: Job[] = [];
let previous: unknown;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  mv = await import("../lib/schedule/move-server");
  cal = await import("../lib/schedule/calendar-server");
  ({ encrypt } = await import("../lib/crypto"));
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
  const u = await db.user.create({ data: { name: "Mover", email: `r1601-m-${++n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: TZ } });
  const ig = (await db.socialAccount.create({ data: { userId: u.id, platform: "instagram", platformUserId: `ig-${u.id}`, username: "me_ig", accessToken: encrypt("tok"), status: "connected" } })).id;
  const media = await Promise.all(Array.from({ length: 4 }, (_, i) => db.media.create({ data: { userId: u.id, originalFilename: `m${i}.mp4`, storageKey: `r1601/${u.id}-${i}.mp4`, mimeType: "video/mp4", size: 1000, duration: 30, status: "ready" } })));
  return { u, ig, media };
}
const at = (days: number, h: number, min = 0) => atLocal(addDays(civilAt(new Date(), TZ), days), { h, min }, TZ);
async function booked(userId: string, when: Date, mediaId: string, accountId: string, title = "Reel") {
  return db.post.create({ data: { userId, mediaId, title, status: "scheduled", scheduledAt: when, targets: { create: [{ platform: "instagram", socialAccountId: accountId, platformStatus: "pending" }] } } });
}
const actor = (userId: string) => ({ userId, role: "owner", name: null, member: false });

describe("rescheduleMany", () => {
  test("a member limited to other accounts gets not_found, never the title or status of a post outside them", async () => {
    const { u, ig, media } = await creator();
    const sent = await booked(u.id, at(3, 9), media[0]!.id, ig, "Secret launch");
    await db.post.update({ where: { id: sent.id }, data: { status: "published" } });
    const err = await mv.rescheduleMany(u.id, [{ postId: sent.id, at: at(5, 9) }], { tz: TZ, scope: ["some-other-account"], actor: actor(u.id) }).catch((e: { status: number; code?: string; message: string }) => e);
    expect((err as { status: number }).status).toBe(404);
    expect((err as { message: string }).message).not.toContain("Secret launch");
  });
  test("moves posts together: rows, one audit row each, a fresh publishing job, an undo token", async () => {
    jobs = [];
    const { u, ig, media } = await creator();
    const a = await booked(u.id, at(3, 10), media[0]!.id, ig, "First");
    const b = await booked(u.id, at(4, 10), media[1]!.id, ig, "Second");
    const r = await mv.rescheduleMany(u.id, [{ postId: a.id, at: at(5, 18) }, { postId: b.id, at: at(6, 18) }], { tz: TZ, scope: null, actor: actor(u.id) });
    expect(r.moved.map((m) => m.postId).sort()).toEqual([a.id, b.id].sort());
    expect(r.token).toBeTruthy();
    const rows = await db.post.findMany({ where: { id: { in: [a.id, b.id] } } });
    expect(rows.find((p) => p.id === a.id)!.scheduledAt!.getTime()).toBe(at(5, 18).getTime());
    const audit = await db.auditLog.findMany({ where: { targetId: { in: [a.id, b.id] } } });
    expect(audit).toHaveLength(2);
    expect(audit.every((x) => x.action === "schedule.move" && x.targetType === "post")).toBe(true);
    expect(JSON.parse(audit.find((x) => x.targetId === a.id)!.before!)).toMatchObject({ scheduledAt: at(3, 10).toISOString() });
    expect(jobs.filter((j) => j.opts?.jobId?.startsWith(`sched-${a.id}-`))).toHaveLength(1);
    expect(jobs.filter((j) => j.opts?.jobId?.startsWith(`sched-${b.id}-`))).toHaveLength(1);
  });

  test("a time already there is unchanged; a past time is refused; the same post twice is refused", async () => {
    const { u, ig, media } = await creator();
    const a = await booked(u.id, at(3, 10), media[0]!.id, ig);
    const same = await mv.rescheduleMany(u.id, [{ postId: a.id, at: at(3, 10) }], { tz: TZ, scope: null, actor: actor(u.id) });
    expect(same).toMatchObject({ moved: [], unchanged: [a.id], token: null });
    await expect(mv.rescheduleMany(u.id, [{ postId: a.id, at: new Date(Date.now() - 60_000) }], { tz: TZ, scope: null, actor: actor(u.id) })).rejects.toMatchObject({ status: 400, code: "too_soon" });
    await expect(mv.rescheduleMany(u.id, [{ postId: a.id, at: at(5, 10) }, { postId: a.id, at: at(6, 10) }], { tz: TZ, scope: null, actor: actor(u.id) })).rejects.toMatchObject({ status: 400 });
  });

  test("concurrent change: an older updatedAt is 409 post_changed and nothing moves", async () => {
    const { u, ig, media } = await creator();
    const a = await booked(u.id, at(3, 10), media[0]!.id, ig);
    const b = await booked(u.id, at(4, 10), media[1]!.id, ig);
    await db.post.update({ where: { id: b.id }, data: { title: "Edited elsewhere" } });
    await expect(mv.rescheduleMany(u.id, [{ postId: a.id, at: at(7, 10) }, { postId: b.id, at: at(8, 10), expectedUpdatedAt: b.updatedAt }], { tz: TZ, scope: null, actor: actor(u.id) })).rejects.toMatchObject({ status: 409, code: "post_changed" });
    expect((await db.post.findUnique({ where: { id: a.id } }))!.scheduledAt!.getTime()).toBe(at(3, 10).getTime());
  });

  test("someone else's post is not found; a post going out stays where it is", async () => {
    const one = await creator();
    const two = await creator();
    const theirs = await booked(two.u.id, at(3, 10), two.media[0]!.id, two.ig);
    await expect(mv.rescheduleMany(one.u.id, [{ postId: theirs.id, at: at(5, 10) }], { tz: TZ, scope: null, actor: actor(one.u.id) })).rejects.toMatchObject({ status: 404 });
    const going = await booked(one.u.id, at(3, 10), one.media[0]!.id, one.ig);
    await db.post.update({ where: { id: going.id }, data: { status: "publishing" } });
    await expect(mv.rescheduleMany(one.u.id, [{ postId: going.id, at: at(5, 10) }], { tz: TZ, scope: null, actor: actor(one.u.id) })).rejects.toMatchObject({ status: 409, code: "already_sent" });
  });

  test("the posting limit and the gap are checked; a confirmed day goes through", async () => {
    const { u, ig, media } = await creator();
    await cal.saveSchedulePrefs(u.id, { limit: { perDay: 1 }, intervalMin: 120 });
    await booked(u.id, at(5, 10), media[0]!.id, ig, "Already there");
    const a = await booked(u.id, at(3, 10), media[1]!.id, ig);
    const day = civilKey(civilAt(at(5, 11), TZ));
    await expect(mv.rescheduleMany(u.id, [{ postId: a.id, at: at(5, 11) }], { tz: TZ, scope: null, actor: actor(u.id) })).rejects.toMatchObject({ status: 409, code: "calendar_conflict" });
    expect((await db.post.findUnique({ where: { id: a.id } }))!.scheduledAt!.getTime()).toBe(at(3, 10).getTime());
    const r = await mv.rescheduleMany(u.id, [{ postId: a.id, at: at(5, 11) }], { tz: TZ, scope: null, actor: actor(u.id), confirmedDays: [day] });
    expect(r.moved).toHaveLength(1);
    expect(r.conflicts.days.map((d) => d.day)).toEqual([day]);
  });
});

describe("undoMove", () => {
  test("restores only posts still at the moved-to time; skips one moved again and one going out; the token is spent", async () => {
    const { u, ig, media } = await creator();
    const a = await booked(u.id, at(3, 10), media[0]!.id, ig, "Back");
    const b = await booked(u.id, at(4, 10), media[1]!.id, ig, "Moved again");
    const c = await booked(u.id, at(5, 10), media[2]!.id, ig, "Going out");
    const r = await mv.rescheduleMany(u.id, [{ postId: a.id, at: at(9, 18) }, { postId: b.id, at: at(10, 18) }, { postId: c.id, at: at(11, 18) }], { tz: TZ, scope: null, actor: actor(u.id) });
    await mv.rescheduleMany(u.id, [{ postId: b.id, at: at(12, 18) }], { tz: TZ, scope: null, actor: actor(u.id) });
    await db.post.update({ where: { id: c.id }, data: { status: "publishing" } });
    const back = await mv.undoMove(u.id, r.token!, { tz: TZ, actor: actor(u.id) });
    expect(back.restored.map((m) => m.postId)).toEqual([a.id]);
    expect(back.skipped.map((s) => s.postId).sort()).toEqual([b.id, c.id].sort());
    expect(back.skipped.find((s) => s.postId === b.id)!.reason).toContain("moved again");
    const rows = new Map((await db.post.findMany({ where: { id: { in: [a.id, b.id, c.id] } } })).map((p) => [p.id, p]));
    expect(rows.get(a.id)!.scheduledAt!.getTime()).toBe(at(3, 10).getTime());
    expect(rows.get(b.id)!.scheduledAt!.getTime()).toBe(at(12, 18).getTime());
    expect(rows.get(c.id)!.status).toBe("publishing");
    expect((await db.auditLog.findMany({ where: { targetId: a.id, action: "schedule.undo" } })).length).toBe(1);
    await expect(mv.undoMove(u.id, r.token!, { tz: TZ, actor: actor(u.id) })).rejects.toMatchObject({ status: 410 });
  });

  test("an expired token is 410; another owner's token is not theirs", async () => {
    const { u, ig, media } = await creator();
    const a = await booked(u.id, at(3, 10), media[0]!.id, ig);
    const r = await mv.rescheduleMany(u.id, [{ postId: a.id, at: at(6, 10) }], { tz: TZ, scope: null, actor: actor(u.id) });
    const other = await creator();
    await expect(mv.undoMove(other.u.id, r.token!, { tz: TZ, actor: actor(other.u.id) })).rejects.toMatchObject({ status: 410 });
    await expect(mv.undoMove(u.id, r.token!, { tz: TZ, actor: actor(u.id), now: new Date(Date.now() + mv.UNDO_TTL_MS + 60_000) })).rejects.toMatchObject({ status: 410 });
  });
});
