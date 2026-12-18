/**
 * R1513: 50 people posting in the same minute must not start 50 uploads on a 512 MB server. Sends that carry a file go
 * two at a time per process (lib/queue/send-gate.ts), first come first served, none starts while the heap is high, and
 * a send waiting its turn is already "uploading" with its heartbeat running, so the stuck sweeps never send it twice.
 * Link uploads (Instagram, Threads, Facebook), words and practice runs never wait. Also: the BullMQ worker starts at
 * all (`bun run worker` died on `import "server-only"`) and listens on every platform's queue (Bluesky and Telegram had none).
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as realRegistry from "../lib/social/registry";
import type { Platform } from "../lib/domain";
import type { PublishContext, RemoteState, SocialPublisher } from "../lib/social/types";
import { __sendGate, DEFAULT_SEND_SLOTS, gateHeap, movesBytes, sendGateState, sendSlots, withSendSlot } from "../lib/queue/send-gate";

const root = join(import.meta.dir, "..");
const src = (p: string) => readFileSync(join(root, p), "utf8");
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(ok: () => boolean | Promise<boolean>, ms = 10_000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}
const HIGH = { heap: 300, limit: 320, rss: 480 };
const LOW = { heap: 120, limit: 320, rss: 300 };

afterEach(() => __sendGate.reset());

describe("the gate", () => {
  test("SEND_CONCURRENCY: a whole number up to 16 (0 = off), anything else is 2, with or without Redis", () => {
    expect(DEFAULT_SEND_SLOTS).toBe(2);
    expect(sendSlots({})).toBe(2);
    expect(sendSlots({ REDIS_URL: "redis://q" })).toBe(2);
    expect(sendSlots({ SEND_CONCURRENCY: "0" })).toBe(0);
    expect(sendSlots({ SEND_CONCURRENCY: " 3 " })).toBe(3);
    expect(sendSlots({ SEND_CONCURRENCY: "99" })).toBe(16);
    for (const bad of ["", "-1", "2.5", "two"]) expect(sendSlots({ SEND_CONCURRENCY: bad })).toBe(2);
  });

  test("only the steps that carry the file through this server are gated", () => {
    for (const p of ["youtube", "x", "linkedin", "tiktok"]) {
      expect(movesBytes(p, "upload", "video")).toBe(true);
      expect(movesBytes(p, "publish", "video")).toBe(false);
    }
    expect(movesBytes("linkedin", "upload", "document")).toBe(true);
    for (const p of ["instagram", "threads", "facebook"]) for (const f of ["video", "photo", "carousel", "story"]) {
      expect(movesBytes(p, "upload", f)).toBe(false);
      expect(movesBytes(p, "publish", f)).toBe(false);
    }
    expect(movesBytes("bluesky", "upload", "video")).toBe(true);
    expect(movesBytes("bluesky", "upload", "photo")).toBe(false);
    expect(movesBytes("bluesky", "publish", "photo")).toBe(true);
    expect(movesBytes("bluesky", "publish", "carousel")).toBe(true);
    expect(movesBytes("bluesky", "publish", "video")).toBe(false);
    expect(movesBytes("telegram", "upload", "video")).toBe(false);
    expect(movesBytes("telegram", "publish", "video")).toBe(true);
    expect(movesBytes("telegram", "publish", "photo")).toBe(true);
    for (const p of ["youtube", "x", "telegram", "bluesky", "facebook"]) for (const step of ["upload", "publish"] as const) expect(movesBytes(p, step, "text")).toBe(false);
    expect(movesBytes("youtube", "upload", null)).toBe(true); // no format = a video
    expect(movesBytes("mastodon", "upload", "video")).toBe(true); // unknown: the safe side
  });

  test("50 sends at once: never more than 2 running, started in the order they asked, all finish", async () => {
    __sendGate.use({ read: () => null });
    let running = 0;
    let peak = 0;
    const started: number[] = [];
    const all = Array.from({ length: 50 }, (_, i) =>
      withSendSlot(async () => {
        started.push(i);
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 1 + (i % 3)));
        running--;
        return i;
      }),
    );
    await tick();
    expect(sendGateState()).toMatchObject({ slots: 2, busy: 2, waiting: 48 });
    expect(await Promise.all(all)).toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(peak).toBe(2);
    expect(started).toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(sendGateState()).toMatchObject({ busy: 0, waiting: 0, served: 50, peak: 2, heapWaits: 0 });
  });

  test("a send that throws frees its slot, and the error reaches its caller", async () => {
    __sendGate.use({ read: () => null, slots: () => 1 });
    const a = withSendSlot(async () => {
      throw new Error("platform said no");
    });
    const b = withSendSlot(async () => "next one ran");
    await expect(a).rejects.toThrow("platform said no");
    expect(await b).toBe("next one ran");
    expect(sendGateState()).toMatchObject({ busy: 0, waiting: 0 });
  });

  test("SEND_CONCURRENCY from the environment; 0 lets every send go at once", async () => {
    const was = process.env.SEND_CONCURRENCY;
    try {
      __sendGate.use({ read: () => null });
      for (const [v, want] of [["3", 3], ["0", 10]] as const) {
        process.env.SEND_CONCURRENCY = v;
        let running = 0;
        let peak = 0;
        await Promise.all(Array.from({ length: 10 }, () => withSendSlot(async () => {
          running++;
          peak = Math.max(peak, running);
          await new Promise((r) => setTimeout(r, 5));
          running--;
        })));
        expect(peak).toBe(want);
      }
    } finally {
      if (was === undefined) delete process.env.SEND_CONCURRENCY;
      else process.env.SEND_CONCURRENCY = was;
    }
  });

  test("no new send starts while the heap is past SHED_AT; it starts once the heap comes down", async () => {
    const readings = [HIGH, HIGH, HIGH, LOW];
    const sleeps: number[] = [];
    __sendGate.use({ read: () => readings.shift() ?? LOW, sleep: async (ms) => void sleeps.push(ms), stepMs: 1000, maxWaitMs: 60_000 });
    let ran = false;
    await withSendSlot(async () => void (ran = true), "youtube upload");
    expect(ran).toBe(true);
    expect(sleeps).toEqual([1000, 1000, 1000]);
    expect(sendGateState().heapWaits).toBe(1);
  });

  test("a heap that never comes down holds a send for HEAP_WAIT_MAX_MS at most, then it goes", async () => {
    const sleeps: number[] = [];
    __sendGate.use({ read: () => HIGH, sleep: async (ms) => void sleeps.push(ms), stepMs: 1000, maxWaitMs: 5000 });
    expect(await withSendSlot(async () => "sent")).toBe("sent");
    expect(sleeps.length).toBe(5);
  });

  test("Bun's heap figure is not a ceiling, so the gate ignores it (the web server runs on Node, which is read)", () => {
    expect(process.versions.bun).toBeTruthy();
    expect(gateHeap()).toBeNull();
    expect(src("lib/queue/send-gate.ts")).toContain("process.versions.bun ? null : readHeap()");
  });
});

/* ---------------- the pipeline: real handlers, throwaway SQLite, a platform that holds every send ---------------- */

class Held implements SocialPublisher {
  running = 0;
  peak = 0;
  started: string[] = [];
  tokens: string[] = [];
  private waiting: (() => void)[] = [];
  private open = false;
  constructor(readonly platform: Platform) {}
  async connect() {
    return { url: "", state: "" };
  }
  async completeConnect(): Promise<never> {
    throw new Error("n/a");
  }
  async refreshToken() {
    return { accessToken: "fresh-tok", expiresAt: new Date(Date.now() + 3600_000) };
  }
  validateMedia() {
    return [];
  }
  private async hold(tag: string) {
    this.started.push(tag);
    this.running++;
    this.peak = Math.max(this.peak, this.running);
    if (!this.open) await new Promise<void>((r) => this.waiting.push(r));
    this.running--;
  }
  release() {
    this.open = true;
    for (const r of this.waiting.splice(0)) r();
  }
  async upload(ctx: PublishContext) {
    this.tokens.push(ctx.account.accessToken);
    await this.hold(`up:${ctx.targetId}`);
    return `ref-${ctx.targetId}`;
  }
  async publish(ctx: PublishContext): Promise<RemoteState> {
    await this.hold(`pub:${ctx.targetId}`);
    return { state: "published", platformPostId: `live-${ctx.targetId}` };
  }
  async getStatus(ctx: PublishContext): Promise<RemoteState> {
    return { state: "published", platformPostId: `live-${ctx.targetId}` };
  }
  async delete() {}
}

const g = globalThis as unknown as { __r1513?: Partial<Record<Platform, Held>>; __queueBackend?: unknown };
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({
  ...realRegistry,
  publisherForAccount: (p: Platform, a: Parameters<typeof realFor>[1]) => g.__r1513?.[p] ?? realFor(p, a),
}));

type Job = { name: string; data: { targetId: string } };
let jobs: Job[] = [];
let previousBackend: unknown;
let db: typeof import("../lib/db").db;
let h: typeof import("../lib/queue/handlers");
let encrypt: typeof import("../lib/crypto").encrypt;

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: Job["data"]) => void jobs.push({ name, data }) };
  ({ db } = await import("../lib/db"));
  h = await import("../lib/queue/handlers");
  ({ encrypt } = await import("../lib/crypto"));
  const settings = await import("../lib/settings");
  await settings.saveConfig("platforms", { telegram: { on: true } } as never);
}, 60_000);
afterAll(() => {
  g.__r1513 = undefined;
  g.__queueBackend = previousBackend;
});

let n = 0;
/** `count` posts, one destination each on `platform`, every one "queued" as scheduledPost leaves them. */
async function booked(platform: Platform, count: number, opts: { practice?: boolean; format?: string; mime?: string; uploadRef?: string } = {}) {
  n++;
  const user = await db.user.create({ data: { name: "R1513", email: `r1513-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1513/${n}.mp4`, mimeType: opts.mime ?? "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  const acct = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `${opts.practice ? "mock" : "real"}-${platform}-${n}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, title: `R1513 ${i}`, status: "publishing", format: opts.format ?? "video" } });
    const t = await db.postTarget.create({ data: { postId: post.id, platform, socialAccountId: acct.id, caption: "hi", platformStatus: "queued", uploadRef: opts.uploadRef ?? null } });
    ids.push(t.id);
  }
  return ids;
}
const statuses = async (ids: string[]) => (await db.postTarget.findMany({ where: { id: { in: ids } }, select: { platformStatus: true } })).map((t) => t.platformStatus);

describe("socialUpload and socialPublish wait for a slot", () => {
  test("20 YouTube sends due in the same minute: 2 move bytes, 18 wait as 'uploading', the sweeps leave them alone, all finish", async () => {
    __sendGate.use({ read: () => null, slots: () => 2 });
    const yt = new Held("youtube");
    g.__r1513 = { youtube: yt };
    jobs = [];
    const ids = await booked("youtube", 20);
    const runs = ids.map((id) => h.runJob("SOCIAL_UPLOAD", { targetId: id, platform: "youtube", simulate: "realistic" }));
    await until(() => sendGateState().waiting === 18 && yt.running === 2);
    await until(async () => (await statuses(ids)).every((s) => s === "uploading"));
    expect(yt.started.length).toBe(2);

    // Past the 2-minute "queued" window and inside the 3-minute stuck-upload one: nothing of ours is sent again.
    // (The live heartbeat is what keeps a long wait inside that window: see the source check below.)
    const before = jobs.length;
    await h.requeueStuckTargets(h.QUEUED_STALE_MS, Date.now() + h.QUEUED_STALE_MS + 30_000);
    expect(jobs.slice(before).filter((j) => ids.includes(j.data.targetId))).toEqual([]);

    yt.release();
    await Promise.all(runs);
    expect(yt.peak).toBe(2);
    // Each one went exactly once (the order is the order they reached the gate after their own database reads; FIFO is the unit test above).
    expect([...yt.started].sort()).toEqual(ids.map((id) => `up:${id}`).sort());
    const done = await db.postTarget.findMany({ where: { id: { in: ids } }, select: { id: true, uploadRef: true } });
    expect(done.every((t) => t.uploadRef === `ref-${t.id}`)).toBe(true);
    expect(jobs.filter((j) => j.name === "SOCIAL_PUBLISH" && ids.includes(j.data.targetId)).length).toBe(20);
    expect(sendGateState()).toMatchObject({ busy: 0, waiting: 0, peak: 2 });
  });

  test("Stop pressed while a send waits: it never uploads and never publishes", async () => {
    __sendGate.use({ read: () => null, slots: () => 1 });
    const yt = new Held("youtube");
    g.__r1513 = { youtube: yt };
    jobs = [];
    const [first, second] = await booked("youtube", 2);
    const a = h.runJob("SOCIAL_UPLOAD", { targetId: first, platform: "youtube" });
    await until(() => yt.running === 1);
    const b = h.runJob("SOCIAL_UPLOAD", { targetId: second, platform: "youtube" });
    await until(() => sendGateState().waiting === 1);
    await db.postTarget.update({ where: { id: second }, data: { platformStatus: "failed", errorCode: "CANCELED" } });
    yt.release();
    await Promise.all([a, b]);
    expect(yt.started).toEqual([`up:${first}`]);
    expect(jobs.filter((j) => j.name === "SOCIAL_PUBLISH").map((j) => j.data.targetId)).toEqual([first]);
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: second } })).platformStatus).toBe("failed");
  });

  test("with every slot taken, an Instagram send (a link) and a practice run still go at once", async () => {
    __sendGate.use({ read: () => null, slots: () => 1 });
    const yt = new Held("youtube");
    const ig = new Held("instagram");
    ig.release();
    g.__r1513 = { youtube: yt, instagram: ig };
    const [busy] = await booked("youtube", 1);
    const hog = h.runJob("SOCIAL_UPLOAD", { targetId: busy, platform: "youtube" });
    await until(() => yt.running === 1);
    const [link] = await booked("instagram", 1);
    await h.runJob("SOCIAL_UPLOAD", { targetId: link, platform: "instagram" });
    expect(ig.started).toEqual([`up:${link}`]);
    const practiceYt = new Held("youtube");
    practiceYt.release();
    g.__r1513 = { youtube: practiceYt, instagram: ig };
    const [practice] = await booked("youtube", 1, { practice: true });
    await h.runJob("SOCIAL_UPLOAD", { targetId: practice, platform: "youtube" });
    expect(practiceYt.started).toEqual([`up:${practice}`]);
    expect(sendGateState()).toMatchObject({ busy: 1, waiting: 0 });
    yt.release();
    await hog;
  });

  test("a Telegram photo (its file goes with the post) waits for a slot, and is not marked asked while it waits", async () => {
    __sendGate.use({ read: () => null, slots: () => 1 });
    const yt = new Held("youtube");
    const tg = new Held("telegram");
    g.__r1513 = { youtube: yt, telegram: tg };
    const [busy] = await booked("youtube", 1);
    const hog = h.runJob("SOCIAL_UPLOAD", { targetId: busy, platform: "youtube" });
    await until(() => yt.running === 1);
    const [photo] = await booked("telegram", 1, { format: "photo", mime: "image/jpeg", uploadRef: "photo:r1513" });
    const send = h.runJob("SOCIAL_PUBLISH", { targetId: photo, platform: "telegram" });
    await until(() => sendGateState().waiting === 1);
    const waiting = await db.postTarget.findUniqueOrThrow({ where: { id: photo } });
    expect(waiting.platformStatus).toBe("uploading"); // nothing went out yet, so Stop still works and delete says so
    expect(waiting.publishRequestedAt).toBeNull(); // a restart now sends it again instead of calling it unconfirmed
    expect(tg.started).toEqual([]);
    yt.release();
    tg.release();
    await Promise.all([hog, send]);
    expect(tg.started).toEqual([`pub:${photo}`]);
    const live = await db.postTarget.findUniqueOrThrow({ where: { id: photo } });
    expect(live.platformStatus).toBe("published");
    expect(live.publishRequestedAt).not.toBeNull();
  });

  test("a token that ran out while the send waited is refreshed inside the slot, so the upload never gets a 401", async () => {
    __sendGate.use({ read: () => null, slots: () => 1 });
    const yt = new Held("youtube");
    g.__r1513 = { youtube: yt };
    const [first, second] = await booked("youtube", 2);
    const acctId = (await db.postTarget.findUniqueOrThrow({ where: { id: second } })).socialAccountId!;
    await db.socialAccount.update({ where: { id: acctId }, data: { tokenExpiresAt: new Date(Date.now() + 20 * 60_000), refreshToken: encrypt("r") } });
    const a = h.runJob("SOCIAL_UPLOAD", { targetId: first, platform: "youtube" });
    await until(() => yt.running === 1);
    const b = h.runJob("SOCIAL_UPLOAD", { targetId: second, platform: "youtube" });
    await until(() => sendGateState().waiting === 1);
    // Twenty minutes pass in the queue: the token loaded before the wait now has one minute left.
    await db.socialAccount.update({ where: { id: acctId }, data: { tokenExpiresAt: new Date(Date.now() + 60_000) } });
    yt.release();
    await Promise.all([a, b]);
    expect(yt.tokens).toEqual(["tok", "fresh-tok"]);
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: acctId } })).status).toBe("connected");
  });

  test("a duplicate upload job that waited behind the first finds the file already handed over and sends nothing", async () => {
    __sendGate.use({ read: () => null, slots: () => 1 });
    const yt = new Held("youtube");
    g.__r1513 = { youtube: yt };
    const [id] = await booked("youtube", 1);
    const a = h.runJob("SOCIAL_UPLOAD", { targetId: id, platform: "youtube" });
    await until(() => yt.running === 1);
    const b = h.runJob("SOCIAL_UPLOAD", { targetId: id, platform: "youtube" });
    await until(() => sendGateState().waiting === 1);
    yt.release();
    await Promise.all([a, b]);
    expect(yt.started).toEqual([`up:${id}`]);
  });

  test("two publish jobs for one Telegram photo: only the one that claims the ask sends it", async () => {
    __sendGate.use({ read: () => null, slots: () => 2 });
    const tg = new Held("telegram");
    g.__r1513 = { telegram: tg };
    const [photo] = await booked("telegram", 1, { format: "photo", mime: "image/jpeg", uploadRef: "photo:r1513-dup" });
    const runs = [h.runJob("SOCIAL_PUBLISH", { targetId: photo, platform: "telegram" }), h.runJob("SOCIAL_PUBLISH", { targetId: photo, platform: "telegram" })];
    await until(() => tg.running === 1);
    await new Promise((r) => setTimeout(r, 300)); // the second job has had its chance to reach the platform too
    tg.release();
    await Promise.all(runs);
    expect(tg.started).toEqual([`pub:${photo}`]);
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: photo } })).platformStatus).toBe("published");
  });

  test("a late duplicate never moves a photo that was already asked for back to 'uploading'", async () => {
    __sendGate.use({ read: () => null, slots: () => 1 });
    const yt = new Held("youtube");
    const tg = new Held("telegram");
    g.__r1513 = { youtube: yt, telegram: tg };
    const [busy] = await booked("youtube", 1);
    const hog = h.runJob("SOCIAL_UPLOAD", { targetId: busy, platform: "youtube" });
    await until(() => yt.running === 1);
    const [photo] = await booked("telegram", 1, { format: "photo", mime: "image/jpeg", uploadRef: "photo:r1513-late" });
    // Another job asked Telegram meanwhile (the row this one loaded said "never asked").
    const asked = new Date();
    const origFind = db.postTarget.findUnique.bind(db.postTarget);
    let first = true;
    (db.postTarget as { findUnique: unknown }).findUnique = (async (args: Parameters<typeof origFind>[0]) => {
      const row = await origFind(args);
      if (first && args.where.id === photo && row && "socialAccount" in row) {
        first = false;
        await db.postTarget.update({ where: { id: photo }, data: { platformStatus: "processing", publishRequestedAt: asked } });
      }
      return row;
    }) as never;
    try {
      await h.runJob("SOCIAL_PUBLISH", { targetId: photo, platform: "telegram" });
    } finally {
      (db.postTarget as { findUnique: unknown }).findUnique = origFind;
    }
    const row = await db.postTarget.findUniqueOrThrow({ where: { id: photo } });
    expect(row.platformStatus).toBe("processing");
    expect(tg.started).toEqual([]);
    expect(sendGateState().waiting).toBe(0);
    yt.release();
    await hog;
  });

  test("a copy of a publish job that starts after the first one asked leaves it alone; the first one's own retry still asks", async () => {
    __sendGate.use({ read: () => null, slots: () => 2 });
    const tg = new Held("telegram");
    tg.release();
    g.__r1513 = { telegram: tg };
    const [photo] = await booked("telegram", 1, { format: "photo", mime: "image/jpeg", uploadRef: "photo:r1513-copy" });
    // The first job claimed the ask and its send is in flight (or its status checks are running).
    await db.postTarget.update({ where: { id: photo }, data: { platformStatus: "processing", publishRequestedAt: new Date() } });
    await h.runJob("SOCIAL_PUBLISH", { targetId: photo, platform: "telegram" });
    expect(tg.started).toEqual([]);
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: photo } })).platformStatus).toBe("processing");
    // The first job's send failed and it retries itself: that one reconciles and asks again.
    await h.runJob("SOCIAL_PUBLISH", { targetId: photo, platform: "telegram", reask: true });
    expect(tg.started).toEqual([`pub:${photo}`]);
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: photo } })).platformStatus).toBe("published");
  });

  test("only the publish job's own failure retries with reask", () => {
    const s = src("lib/queue/handlers.ts");
    expect(s.match(/reask: true/g)?.length).toBe(1);
    expect(s).toContain('handleFailure("SOCIAL_PUBLISH", owner ? { ...data, reask: true } : data');
    // A copy that failed before it claimed never retries as the owner, and leaves a row another job asked alone.
    expect(s).toContain("let owner = !!data.reask || !!t.publishRequestedAt;");
    expect(s).toContain("if (now?.publishRequestedAt) return;");
    expect(s).toContain('if (t.publishRequestedAt && t.platformStatus === "processing" && !data.reask) return;');
  });

  test("the heartbeat starts before the wait, and the publish is marked asked only inside its slot", () => {
    const s = src("lib/queue/handlers.ts");
    const up = s.slice(s.indexOf("async function socialUpload("), s.indexOf("function textIssues("));
    expect(up.indexOf('beatWhile(t.id, "uploading")')).toBeGreaterThan(0);
    expect(up.indexOf('beatWhile(t.id, "uploading")')).toBeLessThan(up.indexOf("withSendSlot("));
    expect(up).toContain('now?.platformStatus !== "uploading"'); // a Stop (failed) or a duplicate that already handed it over
    const pub = s.slice(s.indexOf("async function socialPublish("), s.indexOf("async function reconciled("));
    const go = pub.slice(pub.indexOf("const go = async (waited: boolean) => {"), pub.indexOf("if (!gated(t, \"publish\""));
    // Waiting: the row beats as it waits; asked (publishRequestedAt) and the platform call happen only inside go(), in the slot.
    expect(pub.indexOf("beatWhile(t.id, waitAs)")).toBeGreaterThan(0);
    expect(pub.indexOf("beatWhile(t.id, waitAs)")).toBeLessThan(pub.indexOf("withSendSlot("));
    expect(pub.slice(pub.indexOf("withSendSlot(")).indexOf("await go(true)")).toBeGreaterThan(0);
    expect(go).toContain("publishRequestedAt: null }, data: { publishRequestedAt: asked }");
    expect(go.indexOf("reconciled(t, ctx, publisher)")).toBeLessThan(go.indexOf("publisher.publish(ctx, uploadRef)"));
    expect(go.indexOf("if (waited) await freshen(ctx, t.socialAccountId)")).toBeLessThan(go.indexOf("publisher.publish(ctx, uploadRef)"));
    expect(up).toContain("await freshen(ctx, t.socialAccountId);\n      return send();");
    expect(h.UPLOAD_HEARTBEAT_MS * 4).toBeLessThanOrEqual(h.STUCK_UPLOAD_MS);
  });
});

describe("the sweep and the worker", () => {
  test("the sweep's answer carries the gate right after the heap, inside the cron log's first 160 characters", () => {
    const s = src("app/api/cron/sweep/route.ts");
    expect(s).toContain('import { sendGateState } from "@/lib/queue/send-gate";');
    expect(s).toContain("NextResponse.json({ mem: mem ? { ...mem, after: after?.heap ?? null } : null, sends, shed,");
    const line = JSON.stringify({ mem: { heap: 999, limit: 320, rss: 999, after: 999 }, sends: { slots: 16, busy: 16, waiting: 999, served: 99999, peak: 16, heapWaits: 999 }, shed: false });
    expect(line.length).toBeLessThanOrEqual(160);
  });

  test("every queue queueFor names has a worker: Bluesky and Telegram included", async () => {
    const { PLATFORMS } = await import("../lib/domain");
    const { QUEUE_NAMES, queueFor } = await import("../lib/queue/jobs");
    for (const p of PLATFORMS) expect(QUEUE_NAMES).toContain(queueFor("SOCIAL_UPLOAD", { targetId: "t", platform: p }));
    for (const name of ["VIDEO_PROCESS", "CLIP_RENDER", "TOKEN_REFRESH", "WEBHOOK_DELIVER"] as const) expect(QUEUE_NAMES).toContain(queueFor(name, {} as never));
    expect(QUEUE_NAMES).toContain("social-bluesky");
    expect(QUEUE_NAMES).toContain("social-telegram");
  });

  test("`bun run worker` resolves server code the way Next does, so `import \"server-only\"` no longer stops it", () => {
    const pkg = JSON.parse(src("package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts.worker).toBe("bun --conditions=react-server workers/index.ts");
    expect(src("render.yaml")).toContain("dockerCommand: bun --conditions=react-server workers/index.ts");
  });

  test("the worker's job code loads under those conditions (and not without them)", () => {
    const load = (flags: string[]) =>
      Bun.spawnSync([process.execPath, ...flags, "-e", "await import('./lib/queue/handlers.ts'); console.log('LOADED')"], { cwd: root, env: process.env, stdout: "pipe", stderr: "pipe" });
    const ok = load(["--conditions=react-server"]);
    expect(ok.stdout.toString() + ok.stderr.toString()).toContain("LOADED");
    const bare = load([]);
    expect(bare.stdout.toString()).not.toContain("LOADED");
    expect(bare.stderr.toString()).toContain("cannot be imported from a Client Component");
  }, 60_000);
});
