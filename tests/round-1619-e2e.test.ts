/**
 * R1619 end to end and before/after numbers, all local (fixtures and a stand-in platform, nothing real is published):
 *  1. A YouTube outage of N failed tries, driven through the real worker, retry policy and sweeper with virtual time:
 *     how many failed tries a post survives before (switch longRetry off) and after (on), and the history it leaves.
 *  2. A restart with 100 jobs waiting in the in-process queue: how many come back without (journal off) and with it.
 *  3. The minute sweep's "mark old notices read" UPDATE on 20,000 notices, without and with the new index.
 * Each prints one BENCH line for the round report.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import * as realRegistry from "../lib/social/registry";
import type { Platform } from "../lib/domain";
import type { PublishContext, RemoteState } from "../lib/social/types";
import { PublisherError } from "../lib/social/types";
import { __sendGate } from "../lib/queue/send-gate";

const MIN = 60_000;
const g = globalThis as unknown as { __r1619?: Partial<Record<Platform, Flaky>>; __queueBackend?: unknown; __inproc?: { pending: Set<string>; runner?: unknown } };

/** A platform that refuses the first `fails` uploads with a connection error, then works. */
class Flaky {
  uploads = 0;
  constructor(readonly platform: Platform, private fails: number) {}
  async connect() {
    return { url: "", state: "" };
  }
  async completeConnect(): Promise<never> {
    throw new Error("n/a");
  }
  async refreshToken() {
    return { accessToken: "fresh", expiresAt: new Date(Date.now() + 3600_000) };
  }
  validateMedia() {
    return [];
  }
  async upload(ctx: PublishContext) {
    if (this.uploads++ < this.fails) throw new PublisherError("NETWORK", "Connection problem", "socket hang up (stand-in outage)");
    return `ref-${ctx.targetId}`;
  }
  async publish(ctx: PublishContext): Promise<RemoteState> {
    return { state: "published", platformPostId: `live-${ctx.targetId}` };
  }
  async getStatus(ctx: PublishContext): Promise<RemoteState> {
    return { state: "published", platformPostId: `live-${ctx.targetId}` };
  }
  async delete() {}
}
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({
  ...realRegistry,
  publisherForAccount: (p: Platform, a: Parameters<typeof realFor>[1]) => g.__r1619?.[p] ?? realFor(p, a),
}));

type Job = { name: string; data: Record<string, unknown> };
let jobs: Job[] = [];
const fake = { add: async (name: string, data: Record<string, unknown>) => void jobs.push({ name, data }) };
let previous: unknown;
let db: typeof import("../lib/db").db;
let h: typeof import("../lib/queue/handlers");
let q: typeof import("../lib/queue");
let rel: typeof import("../lib/reliability");
let enc: (s: string) => string;
let n = 0;

beforeAll(async () => {
  previous = g.__queueBackend;
  g.__queueBackend = fake;
  ({ db } = await import("../lib/db"));
  h = await import("../lib/queue/handlers");
  q = await import("../lib/queue");
  rel = await import("../lib/reliability");
  enc = (await import("../lib/crypto")).encrypt;
  __sendGate.use({ read: () => null, slots: () => 2 });
}, 60_000);
afterAll(() => {
  g.__r1619 = undefined;
  g.__queueBackend = previous;
  rel.__reliabilityTest.set(null);
  __sendGate.reset();
});

async function queuedYoutube() {
  n++;
  const user = await db.user.create({ data: { name: "R1619 e2e", email: `r1619-e2e-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1619/${n}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  const acct = await db.socialAccount.create({ data: { userId: user.id, platform: "youtube", platformUserId: `real-youtube-${n}`, username: "me", accessToken: enc("tok"), status: "connected" } });
  const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, title: `E2E ${n}`, status: "publishing", format: "video" } });
  return db.postTarget.create({ data: { postId: post.id, platform: "youtube", socialAccountId: acct.id, caption: "hi", platformStatus: "queued" } });
}

/**
 * Runs the queue to the end: every job at once, and when nothing is queued, the sweeper with the clock moved on
 * 15 minutes (a parked retry waits for the sweep). The stand-in queue runs a delayed job at once, so the time a
 * post really waits is read from its attempt history (the wait written down with every retry), not from this clock.
 */
async function drive(targetId: string) {
  let clock = Date.now();
  for (let step = 0; step < 400; step++) {
    const j = jobs.shift();
    if (j) {
      await h.runJob(j.name as never, j.data as never);
      continue;
    }
    const t = await db.postTarget.findUniqueOrThrow({ where: { id: targetId } });
    if (t.platformStatus === "published" || t.platformStatus === "failed") return;
    clock += 15 * MIN;
    await h.requeueStuckTargets(h.QUEUED_STALE_MS, clock);
  }
  throw new Error("did not settle");
}

async function outage(fails: number, longRetry: boolean) {
  rel.__reliabilityTest.set({ longRetry });
  jobs = [];
  const yt = new Flaky("youtube", fails);
  g.__r1619 = { youtube: yt };
  const t = await queuedYoutube();
  jobs.push({ name: "SOCIAL_UPLOAD", data: { targetId: t.id, platform: "youtube", simulate: "realistic" } });
  await drive(t.id);
  const end = await db.postTarget.findUniqueOrThrow({ where: { id: t.id } });
  const log = await db.postTargetAttempt.findMany({ where: { targetId: t.id }, orderBy: { n: "asc" }, select: { outcome: true, code: true, waitMs: true } });
  const minutes = Math.round(log.reduce((sum, r) => sum + (r.waitMs ?? 0), 0) / MIN);
  return { status: end.platformStatus, code: end.errorCode, retryAt: end.retryAt, uploads: yt.uploads, minutes, log: log.map((r) => r.outcome) };
}

describe("1. a YouTube outage, end to end", () => {
  test("before: 5 quick retries (about 8 minutes); after: 3 more spaced 10, 30 and 60 minutes, each written down", async () => {
    const rows: string[] = [];
    for (const fails of [5, 6, 8, 9]) {
      const off = await outage(fails, false);
      const on = await outage(fails, true);
      rows.push(`${fails} failed tries: before ${off.status} (${off.uploads} tries, ~${off.minutes} min of waits), after ${on.status} (${on.uploads} tries, ~${on.minutes} min of waits)`);
      expect(off.status).toBe(fails <= 5 ? "published" : "failed");
      expect(on.status).toBe(fails <= 8 ? "published" : "failed");
      expect(on.retryAt).toBeNull();
      // Every failed try is in the history: quick ones as retry, long ones as retry_scheduled, then the outcome.
      const tries = Math.min(fails, on.status === "published" ? fails : 8);
      expect(on.log.filter((o) => o === "retry" || o === "retry_scheduled")).toHaveLength(tries);
      expect(on.log.filter((o) => o === "retry_scheduled")).toHaveLength(Math.max(0, Math.min(fails, 8) - 5));
      expect(on.log.at(-1)).toBe(on.status === "published" ? "published" : "failed");
      if (off.status === "failed") expect(off.code).toBe("NETWORK");
    }
    console.log(`BENCH outage | ${rows.join(" | ")}`);
  }, 60_000);
});

describe("2. a restart with 100 jobs waiting", () => {
  test("journal off: none come back; on: all 100 come back and run once", async () => {
    const runs: string[] = [];
    g.__inproc ??= { pending: new Set() };
    const keepRunner = g.__inproc.runner;
    g.__inproc.runner = async (_name: string, d: { postId: string }) => void runs.push(d.postId);
    const result: Record<string, number> = {};
    try {
      for (const on of [false, true]) {
        rel.__reliabilityTest.set({ journal: on });
        g.__queueBackend = undefined; // the real in-process queue
        runs.length = 0;
        const tag = on ? "on" : "off";
        for (let i = 0; i < 100; i++) await q.enqueue("SCHEDULED_POST", { postId: `bench-${tag}-${i}` }, { delayMs: 20 * MIN + i * 1000, jobId: `bench-${tag}-${i}` });
        q.__inprocTest.reset(); // the restart: every timer and parked job in memory is gone
        // The server was down past their time: the rows are due now (the test's stand-in for 20 minutes going by).
        // Spread over three seconds: SQLite takes one writer at a time, and 100 claims in one instant time out on a busy machine.
        const due = Date.now();
        for (let i = 0; i < 100; i++) await db.queueJob.updateMany({ where: { key: `bench-${tag}-${i}`, status: "waiting" }, data: { runAt: new Date(due + i * 30) } });
        const t0 = performance.now();
        const back = await q.rehydrateJournal(); // the first sweep after the restart
        result[`${tag}Ms`] = Math.round(performance.now() - t0);
        await new Promise((r) => setTimeout(r, 50));
        const end = Date.now() + 40_000;
        let swept = Date.now();
        while (back > 0 && runs.length < 100 && Date.now() < end) {
          await new Promise((r) => setTimeout(r, 50));
          if (Date.now() - swept < 3000) continue;
          swept = Date.now();
          await q.rehydrateJournal(); // the next sweep: hands back any job whose claim could not be written
        }
        result[tag] = new Set(runs.filter((p) => p.startsWith(`bench-${tag}-`))).size;
        expect(runs.length).toBe(result[tag]); // each ran once
        q.__inprocTest.reset();
      }
    } finally {
      g.__inproc.runner = keepRunner;
      g.__queueBackend = fake;
      rel.__reliabilityTest.set(null);
    }
    expect(result.off).toBe(0);
    expect(result.on).toBe(100);
    console.log(`BENCH restart | jobs back after a restart: before ${result.off}/100, after ${result.on}/100 (rehydrate ${result.onMs} ms)`);
  }, 120_000);
});

describe("3. the minute sweep's notice UPDATE", () => {
  test("20,000 notices: the new (kind, readAt, createdAt) index turns a full scan into an index search", async () => {
    const user = await db.user.create({ data: { name: "R1619 notices", email: `r1619-notice-${Date.now()}@test.dev`, passwordHash: "x" } });
    const old = new Date(Date.now() - 3 * 3600_000);
    for (let b = 0; b < 20; b++) {
      await db.notice.createMany({ data: Array.from({ length: 1000 }, (_, i) => ({ userId: user.id, kind: i % 50 === 0 ? "remind" : "post_published", tone: "info", title: "t", body: "b", key: `bench-${b}-${i}-${Date.now()}`, readAt: i % 3 === 0 ? null : old, createdAt: old })) });
    }
    const idx = (await db.$queryRawUnsafe<{ name: string }[]>(`SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='Notice' AND sql LIKE '%kind%readAt%createdAt%'`))[0]?.name;
    expect(idx).toBeTruthy();
    const sql = `UPDATE "Notice" SET "readAt" = ? WHERE "kind" = 'remind' AND "readAt" IS NULL AND "createdAt" < ?`;
    // EXPLAIN never steps the statement, so a pooled connection can answer from the schema it read before the DROP,
    // and the client keeps prepared statements by their text. One real read on the same connection first makes it
    // notice the change, and the tag makes the statement new.
    const plan = async (tag: string) =>
      db.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(`SELECT "id" FROM "Notice" LIMIT 1`);
        return (await tx.$queryRawUnsafe<{ detail: string }[]>(`EXPLAIN QUERY PLAN /* ${tag} */ ${sql}`, Date.now(), Date.now())).map((r) => r.detail).join("; ");
      });
    const time = async () => {
      const t0 = performance.now();
      // SET readAt = readAt: the same search and the same rows each round, so 50 rounds measure 50 equal sweeps.
      for (let i = 0; i < 50; i++) await db.$executeRawUnsafe(`UPDATE "Notice" SET "readAt" = "readAt" WHERE "kind" = 'remind' AND "readAt" IS NULL AND "createdAt" < ?`, new Date());
      return (performance.now() - t0) / 50;
    };
    const create = (await db.$queryRawUnsafe<{ sql: string }[]>(`SELECT sql FROM sqlite_master WHERE name = ?`, idx))[0]!.sql;
    const withPlan = await plan("with");
    const withMs = await time();
    await db.$executeRawUnsafe(`DROP INDEX "${idx}"`);
    const withoutPlan = await plan("without");
    const withoutMs = await time();
    await db.$executeRawUnsafe(create);
    expect(withPlan).toContain("USING INDEX");
    expect(withoutPlan).not.toContain(idx!);
    console.log(`BENCH notice | before: ${withoutPlan} ${withoutMs.toFixed(2)} ms | after: ${withPlan} ${withMs.toFixed(2)} ms (SQLite, 20k rows)`);
  }, 60_000);
});
