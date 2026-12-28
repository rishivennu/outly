/**
 * R1604 (Render OOM 12-27): the in-process queue no longer holds every sweep open for a post booked days ahead, and a
 * sweep leaves nothing behind on a job that is still waiting. Far-out jobs are parked without a timer, settle() waits
 * only for jobs due inside its budget, stops waiting for a job that has run too long, and the park clock arms parked
 * jobs as they come within reach.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { __inprocTest, enqueue, inprocLimits, inprocState, scheduledJobState, settle, usingRedis } from "../lib/queue";

type Call = { name: string; data: unknown; at: number };
const g = globalThis as unknown as { __inproc?: { pending: Set<string>; runner?: unknown } };
const calls: Call[] = [];
let impl: (name: string, data: unknown) => Promise<void> = async () => {};
const keep = { ...inprocLimits };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DAY = 86_400_000;

beforeAll(() => {
  expect(usingRedis()).toBe(false);
  g.__inproc ??= { pending: new Set() };
  g.__inproc.runner = async (name: string, data: unknown) => {
    calls.push({ name, data, at: Date.now() });
    await impl(name, data);
  };
});
afterEach(() => {
  __inprocTest.reset();
  Object.assign(inprocLimits, keep);
  calls.length = 0;
  impl = async () => {};
});
afterAll(() => {
  if (g.__inproc) g.__inproc.runner = undefined;
});

describe("settle() and jobs booked for later", () => {
  test("a post booked a week ahead is parked: no timer, settle answers at once, the booking still reads as waiting", async () => {
    await enqueue("SCHEDULED_POST", { postId: "p-week" }, { delayMs: 7 * DAY, jobId: "sched-p-week-1" });
    expect(inprocState()).toEqual({ timers: 0, running: 0, parked: 1 });
    const t = Date.now();
    expect(await settle(5_000)).toBe(0);
    expect(Date.now() - t).toBeLessThan(500);
    expect(await scheduledJobState("p-week", "sched-p-week-1")).toBe(true);
    expect(calls).toEqual([]);
  });

  test("the same job id twice is one parked job", async () => {
    await enqueue("SCHEDULED_POST", { postId: "p-dup" }, { delayMs: DAY, jobId: "sched-p-dup" });
    await enqueue("SCHEDULED_POST", { postId: "p-dup" }, { delayMs: DAY, jobId: "sched-p-dup" });
    expect(inprocState()?.parked).toBe(1);
  });

  test("a delay past setTimeout's 24.8-day ceiling waits instead of firing at once", async () => {
    await enqueue("SCHEDULED_POST", { postId: "p-far" }, { delayMs: 40 * DAY, jobId: "sched-p-far" });
    await sleep(50);
    expect(calls).toEqual([]);
    expect(inprocState()?.parked).toBe(1);
  });

  test("a job with a timer that falls after the budget is not waited for", async () => {
    await enqueue("SCHEDULED_POST", { postId: "p-3min" }, { delayMs: 3 * 60_000, jobId: "sched-p-3min" });
    expect(inprocState()).toEqual({ timers: 1, running: 0, parked: 0 });
    const t = Date.now();
    expect(await settle(1_000)).toBe(0);
    expect(Date.now() - t).toBeLessThan(300);
  });

  test("a job due inside the budget, and the job it queues next, both run before settle returns", async () => {
    impl = async (name) => {
      if (name === "SCHEDULED_POST") await enqueue("SOCIAL_STATUS_CHECK", { targetId: "t1", platform: "youtube", poll: 1 } as never, { delayMs: 80 });
      await sleep(30);
    };
    await enqueue("SCHEDULED_POST", { postId: "p-now" }, { delayMs: 50, jobId: "sched-p-now" });
    const t = Date.now();
    expect(await settle(3_000)).toBe(0);
    expect(calls.map((c) => c.name)).toEqual(["SCHEDULED_POST", "SOCIAL_STATUS_CHECK"]);
    expect(Date.now() - t).toBeLessThan(1_000);
    expect(inprocState()).toEqual({ timers: 0, running: 0, parked: 0 });
  });

  test("a job that never finishes holds settle only until settleStaleRunMs, then settle goes (once warned)", async () => {
    inprocLimits.settleStaleRunMs = 200;
    inprocLimits.settlePollMs = 40;
    impl = () => new Promise<void>(() => {});
    const warn = console.warn;
    const warned: string[] = [];
    console.warn = (...a: unknown[]) => void warned.push(a.join(" "));
    try {
      await enqueue("VIDEO_PROCESS", { mediaId: "m-stuck" });
      const t = Date.now();
      expect(await settle(5_000)).toBe(0);
      const took = Date.now() - t;
      expect(took).toBeGreaterThanOrEqual(150);
      expect(took).toBeLessThan(1_000);
      expect(await settle(5_000)).toBe(0);
      expect(warned.filter((w) => w.includes("no longer waits")).length).toBe(1);
      expect(inprocState()?.running).toBe(1);
    } finally {
      console.warn = warn;
    }
  });

  test("when the budget runs out, settle says how many it was still waiting for", async () => {
    impl = () => sleep(400);
    await enqueue("SCHEDULED_POST", { postId: "p-slow" }, { delayMs: 0, jobId: "sched-p-slow" });
    expect(await settle(100)).toBe(1);
    expect(await settle(2_000)).toBe(0);
  });
});

describe("the park clock", () => {
  test("a parked job gets its timer once it comes within reach, and runs on time", async () => {
    inprocLimits.timerMaxDelayMs = 150;
    inprocLimits.parkTickMs = 40;
    const t = Date.now();
    await enqueue("SCHEDULED_POST", { postId: "p-soon" }, { delayMs: 400, jobId: "sched-p-soon" });
    expect(inprocState()?.parked).toBe(1);
    await sleep(320);
    expect(inprocState()).toEqual({ timers: 1, running: 0, parked: 0 });
    await sleep(250);
    expect(calls.length).toBe(1);
    expect(calls[0].at - t).toBeGreaterThanOrEqual(390);
    expect(await scheduledJobState("p-soon", "sched-p-soon")).toBe(false);
  });

  test("settle arms parked jobs that fall inside its budget and waits for them", async () => {
    inprocLimits.timerMaxDelayMs = 100;
    inprocLimits.parkTickMs = 60_000;
    await enqueue("SCHEDULED_POST", { postId: "p-mid" }, { delayMs: 300, jobId: "sched-p-mid" });
    expect(inprocState()?.parked).toBe(1);
    await sleep(220);
    expect(await settle(2_000)).toBe(0);
    expect(calls.map((c) => (c.data as { postId: string }).postId)).toEqual(["p-mid"]);
  });
});

describe("memory", () => {
  test("300 sweeps, each in its own 256 KB request context, with a parked job and a stuck one: the heap stays flat", async () => {
    inprocLimits.settleStaleRunMs = 1;
    impl = () => new Promise<void>(() => {});
    await enqueue("SCHEDULED_POST", { postId: "p-mem" }, { delayMs: 7 * DAY, jobId: "sched-p-mem" });
    await enqueue("VIDEO_PROCESS", { mediaId: "m-stuck" });
    await sleep(20);
    const als = new AsyncLocalStorage<{ big: number[] }>();
    const warn = console.warn;
    console.warn = () => {};
    try {
      Bun.gc(true);
      const before = process.memoryUsage().heapUsed;
      for (let i = 0; i < 300; i++) await als.run({ big: new Array(32_768).fill(i) }, () => settle(5));
      Bun.gc(true);
      await sleep(20);
      Bun.gc(true);
      const grew = (process.memoryUsage().heapUsed - before) / 1_048_576;
      // Node kept every one of these contexts under the old settle (+200 MB for 200 sweeps of 1 MB, measured on Node 22-style
      // and 26 contexts); Bun does not, so here this guards growth in general, and the waiter list must be empty afterwards.
      expect(grew).toBeLessThan(15);
      expect((g.__inproc as { waiters?: Set<unknown> }).waiters?.size ?? 0).toBe(0);
    } finally {
      console.warn = warn;
    }
  });

  test("the source: no allSettled over every job, and the sweep reports the queue", () => {
    const src = readFileSync("lib/queue/index.ts", "utf8");
    expect(src).not.toContain("Promise.allSettled([...live])");
    expect(src).toContain("timerMaxDelayMs");
    const route = readFileSync("app/api/cron/sweep/route.ts", "utf8");
    expect(route).toContain("queue: inprocState()");
  });
});
