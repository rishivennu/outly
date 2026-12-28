/**
 * R1601: a batch with its own time per place (one post per place, sharing a split group) counted as one post for plan
 * limits everywhere (usage, spending, the check before booking, giving the slot back), and the batch suggestions that
 * no longer move anything by themselves.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { addDays, atLocal, civilAt, civilKey } from "../lib/agent/dates-core";

const TZ = "Asia/Kolkata";
let db: typeof import("../lib/db").db;
let bulk: typeof import("../lib/posts/bulk-server");
let ent: typeof import("../lib/billing/entitlements");
let del: typeof import("../lib/posts/delete");
let encrypt: typeof import("../lib/crypto").encrypt;
const g = globalThis as unknown as { __queueBackend?: unknown };
let previous: unknown;
const jobs: string[] = [];
let plan: { postLimit: number; postPeriod: string } | null = null;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  bulk = await import("../lib/posts/bulk-server");
  ent = await import("../lib/billing/entitlements");
  del = await import("../lib/posts/delete");
  ({ encrypt } = await import("../lib/crypto"));
  await (await import("../lib/billing/plans")).ensurePlans();
  const free = await db.plan.findUnique({ where: { slug: "free" } });
  plan = { postLimit: free!.postLimit, postPeriod: free!.postPeriod };
  await db.plan.update({ where: { slug: "free" }, data: { postLimit: 3, postPeriod: "month" } });
  previous = g.__queueBackend;
  g.__queueBackend = {
    add: async (_name: string, _data: unknown, opts?: { jobId?: string }) => void jobs.push(opts?.jobId ?? ""),
    waiting: async (_q: string, jobId: string) => jobs.includes(jobId),
  };
}, 60_000);
afterAll(async () => {
  g.__queueBackend = previous;
  if (plan) await db.plan.update({ where: { slug: "free" }, data: plan });
});

let n = 0;
async function creator() {
  const u = await db.user.create({ data: { name: "Split", email: `r1601-b-${++n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: TZ } });
  for (const p of ["instagram", "youtube"]) await db.socialAccount.create({ data: { userId: u.id, platform: p, platformUserId: `${p}-${u.id}`, username: `me_${p}`, accessToken: encrypt("tok"), status: "connected" } });
  const media = await Promise.all(Array.from({ length: 4 }, (_, i) => db.media.create({ data: { userId: u.id, originalFilename: `v${i}.mp4`, storageKey: `r1601/${u.id}-${i}.mp4`, mimeType: "video/mp4", size: 1000, duration: 30, width: 1080, height: 1920, status: "ready" } })));
  return { u, media };
}
const at = (days: number, h: number, min = 0) => atLocal(addDays(civilAt(new Date(), TZ), days), { h, min }, TZ);
const item = (mediaId: string, d: number, title: string, own?: Date) => ({
  mediaId,
  title,
  caption: `${title} caption`,
  scheduledAt: at(d, 10).toISOString(),
  ...(own ? { times: [{ platform: "instagram" as const, scheduledAt: at(d, 10).toISOString() }, { platform: "youtube" as const, scheduledAt: own.toISOString() }] } : {}),
});

describe("own time per place", () => {
  test("splits an item into one post per time, sharing a group; same-time items stay one post", async () => {
    const { u, media } = await creator();
    const r = await bulk.bookBatch(u.id, { platforms: ["instagram", "youtube"], items: [item(media[0]!.id, 3, "Split", at(3, 18)), item(media[1]!.id, 4, "Together")], schedule: { policy: "keep", timing: "separate" } });
    expect(r.failed).toEqual([]);
    const rows = await db.post.findMany({ where: { userId: u.id }, include: { targets: true }, orderBy: { scheduledAt: "asc" } });
    expect(rows).toHaveLength(3);
    const split = rows.filter((p) => p.splitGroup);
    expect(split).toHaveLength(2);
    expect(new Set(split.map((p) => p.splitGroup)).size).toBe(1);
    expect(split.map((p) => [p.targets.map((t) => t.platform), p.scheduledAt!.getTime()])).toEqual([
      [["instagram"], at(3, 10).getTime()],
      [["youtube"], at(3, 18).getTime()],
    ]);
    const together = rows.find((p) => !p.splitGroup)!;
    expect(together.targets.map((t) => t.platform).sort()).toEqual(["instagram", "youtube"]);
  });

  test("timing 'same' ignores per-place times", async () => {
    const { u, media } = await creator();
    await bulk.bookBatch(u.id, { platforms: ["instagram", "youtube"], items: [item(media[0]!.id, 3, "One", at(3, 18))], schedule: { policy: "keep" } });
    const rows = await db.post.findMany({ where: { userId: u.id }, include: { targets: true } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.splitGroup).toBeNull();
  });

  test("a split item is one post for the plan: usage, one slot spent, and the check before booking", async () => {
    const { u, media } = await creator();
    await bulk.bookBatch(u.id, { platforms: ["instagram", "youtube"], items: [item(media[0]!.id, 3, "A", at(3, 18)), item(media[1]!.id, 4, "B", at(4, 18))], schedule: { policy: "keep", timing: "separate" } });
    expect(await db.post.count({ where: { userId: u.id } })).toBe(4);
    const usage = await ent.postUsage(u.id);
    expect(usage.used).toBe(2);
    expect(await db.featureUse.count({ where: { userId: u.id, feature: "post" } })).toBe(2);
    // Limit 3: one more split item fits (it is one post), a second one does not.
    await bulk.bookBatch(u.id, { platforms: ["instagram", "youtube"], items: [item(media[2]!.id, 5, "C", at(5, 18))], schedule: { policy: "keep", timing: "separate" } });
    expect((await ent.postUsage(u.id)).used).toBe(3);
    await expect(bulk.bookBatch(u.id, { platforms: ["instagram", "youtube"], items: [item(media[3]!.id, 6, "D", at(6, 18))], schedule: { policy: "keep", timing: "separate" } })).rejects.toThrow(/used all 3 posts/);
  });

  test("deleting one part keeps the slot; deleting the last part gives it back", async () => {
    const { u, media } = await creator();
    await bulk.bookBatch(u.id, { platforms: ["instagram", "youtube"], items: [item(media[0]!.id, 3, "A", at(3, 18))], schedule: { policy: "keep", timing: "separate" } });
    const parts = await db.post.findMany({ where: { userId: u.id }, orderBy: { scheduledAt: "asc" } });
    expect(await del.releasePostSlot(u.id, parts[0]!.id)).toBe(0);
    await db.post.update({ where: { id: parts[0]!.id }, data: { status: "draft" } });
    await del.releasePostSlot(u.id, parts[1]!.id);
    expect(await db.featureUse.count({ where: { userId: u.id, feature: "post" } })).toBe(0);
    expect(ent.splitRef("g1")).toBe("split:g1");
    expect(await ent.postSlotRef(parts[1]!.id)).toBe(`split:${parts[1]!.splitGroup}`);
  });

  test("bookingUnits: separate times split a round, equal times do not", () => {
    const round = [{ platform: "instagram" as const, accountId: null }, { platform: "youtube" as const, accountId: null }];
    const body = { items: [item("m1", 3, "A", at(3, 18)), item("m2", 4, "B", at(4, 10))], schedule: { policy: "keep" as const, timing: "separate" as const } };
    let k = 0;
    const units = bulk.bookingUnits(body as never, [round as never], () => `g${++k}`);
    expect(units.map((x) => [x.index, x.round.map((r) => r.platform), x.group])).toEqual([
      [0, ["instagram"], "g1"],
      [0, ["youtube"], "g1"],
      [1, ["instagram", "youtube"], null],
    ]);
    expect(bulk.bookingUnits({ ...body, schedule: { policy: "keep" } } as never, [round as never]).length).toBe(2);
  });
});

describe("suggestions never move anything by themselves", () => {
  test("planBatch: `wanted` keeps the rhythm through a busy day, `asked` shows that day as a conflict", async () => {
    const { u, media } = await creator();
    const ig = (await db.socialAccount.findFirst({ where: { userId: u.id, platform: "instagram" } }))!.id;
    const start = addDays(civilAt(new Date(), TZ), 3);
    await db.post.create({ data: { userId: u.id, mediaId: media[0]!.id, title: "Busy", status: "scheduled", scheduledAt: atLocal(start, { h: 9, min: 0 }, TZ), targets: { create: [{ platform: "instagram", socialAccountId: ig, platformStatus: "pending" }] } } });
    const p = await bulk.planBatch(u.id, ["instagram"], 3, TZ, { freq: { perDay: 1 } as never, start, time: { h: 19, min: 0 } });
    expect(p.wanted.map((w) => (w ? civilKey(civilAt(new Date(w), TZ)) : null))).toEqual([0, 1, 2].map((d) => civilKey(addDays(start, d))));
    expect(p.asked.conflicts.days.map((d) => d.day)).toEqual([civilKey(start)]);
    expect(p.slots.map((s) => civilKey(civilAt(new Date(s), TZ)))).not.toContain(civilKey(start));
  });
});
