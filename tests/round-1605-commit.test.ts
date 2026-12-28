/**
 * R1605: booking a batch onto days that already hold posts never moves or rewrites those posts, whether the creator
 * keeps the chosen dates after confirming the conflict or lets the planner find free days. A post on one account
 * leaves another account's same day open (per account room).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { addDays, atLocal, civilAt, civilKey } from "../lib/agent/dates-core";

const TZ = "Asia/Kolkata";
let db: typeof import("../lib/db").db;
let bulk: typeof import("../lib/posts/bulk-server");
let encrypt: typeof import("../lib/crypto").encrypt;
const g = globalThis as unknown as { __queueBackend?: unknown };
let previous: unknown;
const jobs: string[] = [];

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  bulk = await import("../lib/posts/bulk-server");
  ({ encrypt } = await import("../lib/crypto"));
  previous = g.__queueBackend;
  g.__queueBackend = { add: async (name: string) => void jobs.push(name), waiting: async () => true };
}, 60_000);
afterAll(() => {
  g.__queueBackend = previous;
});

let n = 0;
async function creator() {
  const u = await db.user.create({ data: { name: "Commit", email: `r1605c-${++n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: TZ } });
  const accounts: Record<string, string> = {};
  for (const p of ["instagram", "youtube"]) accounts[p] = (await db.socialAccount.create({ data: { userId: u.id, platform: p, platformUserId: `${p}-${u.id}`, username: `me_${p}`, accessToken: encrypt("tok"), status: "connected" } })).id;
  const media = await Promise.all(Array.from({ length: 3 }, (_, i) => db.media.create({ data: { userId: u.id, originalFilename: `v${i}.mp4`, storageKey: `r1605/${u.id}-${i}.mp4`, mimeType: "video/mp4", size: 1000, duration: 30, status: "ready" } })));
  return { u, accounts, media };
}
const at = (days: number, h: number, min = 0) => atLocal(addDays(civilAt(new Date(), TZ), days), { h, min }, TZ);
const dayOf = (d: Date | string) => civilKey(civilAt(new Date(d), TZ));
const snapshot = async (ids: string[]) => (await db.post.findMany({ where: { id: { in: ids } }, include: { targets: true }, orderBy: { id: "asc" } })).map((p) => ({ id: p.id, scheduledAt: p.scheduledAt?.toISOString(), status: p.status, updatedAt: p.updatedAt.toISOString(), targets: p.targets.map((t) => [t.socialAccountId, t.platformStatus]) }));
async function busy(userId: string, accountId: string, platform: string, when: Date) {
  return (await db.post.create({ data: { userId, title: "Booked", status: "scheduled", scheduledAt: when, targets: { create: [{ platform, socialAccountId: accountId, platformStatus: "pending" }] } } })).id;
}

describe("booking around existing posts", () => {
  test("keep after confirming: the batch goes on the busy day, existing posts stay exactly as they were", async () => {
    const { u, accounts, media } = await creator();
    const existing = [await busy(u.id, accounts.instagram!, "instagram", at(2, 8)), await busy(u.id, accounts.instagram!, "instagram", at(2, 12))];
    const before = await snapshot(existing);
    const day = dayOf(at(2, 8));
    const items = [{ mediaId: media[0]!.id, scheduledAt: at(2, 18).toISOString() }];
    const refused = await bulk.bookBatch(u.id, { platforms: ["instagram"], accountIds: [accounts.instagram!], items, schedule: { policy: "keep", frequency: { perDay: 1 } } }, { timezone: TZ }).then(() => null, (e) => e);
    expect(refused?.status).toBe(409);
    expect(await snapshot(existing)).toEqual(before);
    await bulk.bookBatch(u.id, { platforms: ["instagram"], accountIds: [accounts.instagram!], items, schedule: { policy: "keep", frequency: { perDay: 1 }, confirmedDays: [day] } }, { timezone: TZ });
    expect(await snapshot(existing)).toEqual(before);
    const fresh = await db.post.findMany({ where: { userId: u.id, id: { notIn: existing } } });
    expect(fresh.map((p) => dayOf(p.scheduledAt!))).toEqual([day]);
  });

  test("find: a planned time on a busy day is refused (nothing moves silently); the fresh plan skips it and books", async () => {
    const { u, accounts, media } = await creator();
    const existing = [await busy(u.id, accounts.instagram!, "instagram", at(2, 10))];
    const before = await snapshot(existing);
    const stale = [{ mediaId: media[0]!.id, scheduledAt: at(2, 18).toISOString() }];
    const err = await bulk.bookBatch(u.id, { platforms: ["instagram"], accountIds: [accounts.instagram!], items: stale, schedule: { policy: "find", frequency: { perDay: 1 } } }, { timezone: TZ }).then(() => null, (e) => e);
    expect(err?.status).toBe(409);
    expect(await db.post.count({ where: { userId: u.id } })).toBe(1);
    const plan = await bulk.planBatch(u.id, ["instagram"], 1, TZ, { freq: { perDay: 1 }, time: { h: 18, min: 0 }, start: addDays(civilAt(new Date(), TZ), 2), accountIds: [accounts.instagram!] });
    expect(plan.slots.map((s) => dayOf(s))).not.toContain(dayOf(at(2, 10)));
    await bulk.bookBatch(u.id, { platforms: ["instagram"], accountIds: [accounts.instagram!], items: plan.slots.map((s, i) => ({ mediaId: media[i]!.id, scheduledAt: s })), schedule: { policy: "find", frequency: { perDay: 1 } } }, { timezone: TZ });
    expect(await snapshot(existing)).toEqual(before);
    const fresh = await db.post.findMany({ where: { userId: u.id, id: { notIn: existing } } });
    expect(fresh.map((p) => dayOf(p.scheduledAt!))).toEqual(plan.slots.map((s) => dayOf(s)));
  });

  test("an Instagram post leaves YouTube's same day open: no conflict to confirm", async () => {
    const { u, accounts, media } = await creator();
    const existing = [await busy(u.id, accounts.instagram!, "instagram", at(2, 10))];
    const before = await snapshot(existing);
    await bulk.bookBatch(u.id, { platforms: ["youtube"], accountIds: [accounts.youtube!], items: [{ mediaId: media[0]!.id, scheduledAt: at(2, 18).toISOString() }], schedule: { policy: "keep", frequency: { perDay: 1 } } }, { timezone: TZ });
    expect(await snapshot(existing)).toEqual(before);
    const fresh = await db.post.findMany({ where: { userId: u.id, id: { notIn: existing } } });
    expect(fresh.map((p) => dayOf(p.scheduledAt!))).toEqual([dayOf(at(2, 10))]);
  });
});
