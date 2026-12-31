/**
 * R1630. A follower milestone made at 5:33 was held for the creator's quiet hours until 9:00, on purpose. The Watchdog
 * counted its age from the moment it was made and said "Notification engine has failed" all morning, while every other
 * notice went out. Only what is due counts as waiting; a notice that keeps failing is still seen.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/lib/db";
import { runCheck, type CheckCtx } from "@/lib/health/checks";
import { drainEvents } from "@/lib/notify-engine";

const MIN = 60_000;
const NOW = new Date("2026-12-31T03:08:00Z");
const at = (min: number) => new Date(NOW.getTime() + min * MIN);
const check = (now = NOW) => runCheck("notify", { now, deadlineMs: 5000 } as unknown as CheckCtx);

let userId = "";
let n = 0;
const clean = async () => {
  await db.notifyDeadLetter.deleteMany();
  await db.notifyDelivery.deleteMany();
  await db.notifyEvent.deleteMany();
};
const notice = (more: { createdAt: Date; nextAt: Date; attempts?: number; status?: string }) =>
  db.notifyEvent.create({ data: { userId, kind: "follower_milestone", source: "milestones", idemKey: `r1630:${++n}`, payload: "{}", ...more } });

beforeEach(async () => {
  await clean();
  if (!userId) userId = (await db.user.create({ data: { email: `r1630-${Date.now()}@example.com`, name: "R1630" } })).id;
});
afterAll(async () => {
  await clean();
  if (userId) await db.user.delete({ where: { id: userId } });
});

describe("R1630 a notice held for quiet hours", () => {
  test("held since 5:33 until 9:00: nothing is wrong", async () => {
    await notice({ createdAt: at(-185), nextAt: at(22) });
    const r = await check();
    expect(r.level).toBe("ok");
    expect(r.metrics).toMatchObject({ oldestPendingMin: 0, onLastTry: 0 });
  });
  test("the minute it is due it is not three hours late", async () => {
    await notice({ createdAt: at(-207), nextAt: at(-1) });
    const r = await check();
    expect(r.level).toBe("ok");
    expect(r.metrics).toMatchObject({ oldestPendingMin: 1 });
  });
  test("a held notice never hides one that is late", async () => {
    await notice({ createdAt: at(-185), nextAt: at(22) });
    await notice({ createdAt: at(-45), nextAt: at(-45) });
    const r = await check();
    expect(r.level).toBe("critical");
    expect(r.detail).toContain("45 min late");
  });
});

describe("R1630 real trouble is still seen", () => {
  test("the sweep stopped: a warning after 10 minutes, critical after 30", async () => {
    await notice({ createdAt: at(-12), nextAt: at(-12) });
    expect((await check()).level).toBe("warning");
    expect((await check(at(18))).level).toBe("critical");
  });
  test("a notice on its last try is a warning though its next try is still ahead; five are critical", async () => {
    await notice({ createdAt: at(-7), nextAt: at(29), attempts: 3 });
    const one = await check();
    expect(one.level).toBe("warning");
    expect(one.detail).toContain("1 on their last try");
    for (let i = 0; i < 4; i++) await notice({ createdAt: at(-7), nextAt: at(29), attempts: 3 });
    expect((await check()).level).toBe("critical");
  });
  test("sent and given-up notices are not waiting, and the sweep leaves a held one alone", async () => {
    await notice({ createdAt: at(-300), nextAt: at(-300), status: "done" });
    await notice({ createdAt: at(-300), nextAt: at(-300), status: "dead", attempts: 4 });
    await notice({ createdAt: at(-185), nextAt: at(22) });
    expect((await check()).level).toBe("ok");
    expect((await drainEvents(NOW)).picked).toBe(0);
  });
});
