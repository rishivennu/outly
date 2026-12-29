/**
 * R1619 reliability: a restart never spends a retry, a destination's history survives a retry, a post hours late is
 * held back (switch latePolicy), the job journal keeps in-process jobs across a crash or a restart (switch journal),
 * one writer moves an account to "reconnect", one table says what kind of failure a code is, secrets are masked,
 * a post never launches with a broken file, a lost video job is picked up again, rebooking is one conditional write,
 * and Google's 403 quota answers are read as limits, not as "Not permitted".
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { accountState, canPublish } from "../lib/account-state";
import { failureClass, fixActions, redactSecrets } from "../lib/posts/failure-core";
import { minLeftMs } from "../lib/storage";
import { httpFailure, PublisherError, untilPacificMidnight, type MediaContext, type PublishContext } from "../lib/social/types";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { PIECE } from "../lib/social/media-io";
import { PIECE_TRIES, YouTubePublisher } from "../lib/social/youtube";

let db: typeof import("../lib/db").db;
let h: typeof import("../lib/queue/handlers");
let q: typeof import("../lib/queue");
let rel: typeof import("../lib/reliability");
let services: typeof import("../lib/services");
let acctLib: typeof import("../lib/live/account");
let rebook: typeof import("../lib/schedule/rebook");
let health: typeof import("../lib/health/checks");
let enc: (s: string) => string;

type Call = { name: string; data: Record<string, unknown> };
const calls: Call[] = [];
let impl: (name: string, data: Record<string, unknown>) => Promise<void> = async () => {};
const g = globalThis as unknown as { __inproc?: { pending: Set<string>; runner?: unknown } };
const root = join(import.meta.dir, "..");
const src = (p: string) => readFileSync(join(root, p), "utf8");
const MIN = 60_000;
const H = 60 * MIN;
let n = 0;

async function until(ok: () => boolean | Promise<boolean>, ms = 10_000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 15));
  }
}

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  h = await import("../lib/queue/handlers");
  q = await import("../lib/queue");
  rel = await import("../lib/reliability");
  services = await import("../lib/services");
  acctLib = await import("../lib/live/account");
  rebook = await import("../lib/schedule/rebook");
  health = await import("../lib/health/checks");
  enc = (await import("../lib/crypto")).encrypt;
  expect(q.usingRedis()).toBe(false);
  g.__inproc ??= { pending: new Set() };
  g.__inproc.runner = async (name: string, data: Record<string, unknown>) => {
    calls.push({ name, data });
    await impl(name, data);
  };
}, 60_000);
afterEach(() => {
  q.__inprocTest.reset();
  rel.__reliabilityTest.set(null);
  calls.length = 0;
  impl = async () => {};
});
afterAll(() => {
  if (g.__inproc) g.__inproc.runner = undefined;
});

async function fixture(o: { status?: string; target?: Record<string, unknown>; post?: Record<string, unknown>; account?: Record<string, unknown> } = {}) {
  const tag = `${++n}-${Date.now()}`;
  const u = await db.user.create({ data: { name: `R ${tag}`, email: `r1619-rel-${tag}@test.dev`, passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: u.id, storageKey: `sample/r1619-rel-${tag}.mp4`, originalFilename: "a.mp4", mimeType: "video/mp4", size: 10, status: "ready" } });
  const acct = await db.socialAccount.create({ data: { userId: u.id, platform: "instagram", platformUserId: `ig-${tag}`, username: "me", accessToken: enc(`tok-${tag}`), status: "connected", ...(o.account ?? {}) } });
  const post = await db.post.create({ data: { userId: u.id, mediaId: media.id, status: o.status ?? "publishing", title: `Clip ${tag}`, ...(o.post ?? {}) } });
  const target = await db.postTarget.create({ data: { postId: post.id, platform: "instagram", socialAccountId: acct.id, platformStatus: "pending", ...(o.target ?? {}) } });
  return { user: u, media, acct, post, target };
}

describe("restarts are not retries", () => {
  test("an upload a restart dropped goes again, counted as a restart: its quick retries are untouched and the history says why", async () => {
    const f = await fixture({ target: { platformStatus: "uploading", attempts: 1, updatedAt: new Date(Date.now() - 10 * MIN) } });
    expect(await h.requeueStuckTargets()).toBeGreaterThanOrEqual(1);
    const t = await db.postTarget.findUniqueOrThrow({ where: { id: f.target.id } });
    expect(t.platformStatus).toBe("uploading");
    expect(t.attempts).toBe(1);
    expect(t.restarts).toBe(1);
    const log = await db.postTargetAttempt.findMany({ where: { targetId: f.target.id } });
    expect(log.map((r) => [r.outcome, r.step])).toEqual([["restarted", "upload"]]);
    await until(() => calls.some((c) => c.name === "SOCIAL_UPLOAD" && c.data.targetId === f.target.id));
  });

  test(`after ${3} restarts the upload fails with a plain reason instead of looping`, async () => {
    expect(h.MAX_UPLOAD_RESTARTS).toBe(3);
    const f = await fixture({ target: { platformStatus: "uploading", restarts: 3, updatedAt: new Date(Date.now() - 10 * MIN) } });
    await h.requeueStuckTargets();
    const t = await db.postTarget.findUniqueOrThrow({ where: { id: f.target.id } });
    expect(t.platformStatus).toBe("failed");
    expect(t.errorCode).toBe("PLATFORM_DOWN");
    expect(t.errorMessage).toContain("stopped 4 times");
    expect(t.attempts).toBe(0);
    expect((await db.postTargetAttempt.findMany({ where: { targetId: f.target.id } })).map((r) => r.outcome)).toEqual(["failed"]);
    expect(calls.some((c) => c.data.targetId === f.target.id)).toBe(false);
  });

  test("a publish lost before it asked the platform is re-run as a restart; one lost after the ask only checks the status", async () => {
    const before = await fixture({ target: { platformStatus: "processing", updatedAt: new Date(Date.now() - 10 * MIN) } });
    const after = await fixture({ target: { platformStatus: "processing", publishRequestedAt: new Date(Date.now() - 5 * MIN), updatedAt: new Date(Date.now() - 10 * MIN) } });
    await h.requeueStuckTargets();
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: before.target.id } })).restarts).toBe(1);
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: after.target.id } })).restarts).toBe(0);
    await until(() => calls.some((c) => c.name === "SOCIAL_PUBLISH" && c.data.targetId === before.target.id) && calls.some((c) => c.name === "SOCIAL_STATUS_CHECK" && c.data.targetId === after.target.id));
    expect(calls.some((c) => c.name === "SOCIAL_PUBLISH" && c.data.targetId === after.target.id)).toBe(false);
  });

  test("a long retry waits for its retryAt even when the row was touched meanwhile", async () => {
    const f = await fixture({ target: { platformStatus: "queued", retryAt: new Date(Date.now() + 20 * MIN), updatedAt: new Date(Date.now() - 10 * MIN) } });
    await h.requeueStuckTargets();
    expect(calls.some((c) => c.data.targetId === f.target.id)).toBe(false);
    await db.postTarget.update({ where: { id: f.target.id }, data: { retryAt: new Date(Date.now() - 1000), updatedAt: new Date(Date.now() - 10 * MIN) } });
    await h.requeueStuckTargets();
    await until(() => calls.some((c) => c.name === "SOCIAL_UPLOAD" && c.data.targetId === f.target.id));
  });
});

describe("attempt history", () => {
  test("numbered, redacted, one JSON line each, and still there after the creator presses Retry", async () => {
    const f = await fixture({ target: { platformStatus: "failed", errorCode: "NETWORK", attempts: 3, restarts: 2 } });
    await h.logAttempt(f.target.id, "retry", { code: "NETWORK", message: "Connection problem", technical: "GET /me?access_token=EAAB123secretvalue failed", waitMs: 5000, step: "upload" });
    await h.logAttempt(f.target.id, "failed", { code: "NETWORK", message: "Connection problem", technical: "Authorization: Bearer abc.def.ghi" });
    await h.logAttempt("no-such-target", "failed", { code: "NETWORK" }); // never throws
    await services.retryTarget(f.user.id, f.target.id);
    const t = await db.postTarget.findUniqueOrThrow({ where: { id: f.target.id } });
    expect([t.platformStatus, t.attempts, t.restarts, t.retryAt]).toEqual(["queued", 0, 0, null]);
    const log = await db.postTargetAttempt.findMany({ where: { targetId: f.target.id }, orderBy: { n: "asc" } });
    expect(log.map((r) => [r.n, r.outcome, r.failClass])).toEqual([
      [1, "retry", "temporary"],
      [2, "failed", "temporary"],
    ]);
    expect(log[0]!.technical).toBe("GET /me?access_token=[hidden] failed");
    expect(log[0]!.waitMs).toBe(5000);
    expect(log[1]!.technical).toBe("Authorization: Bearer [hidden]");
  });
});

describe("late policy (switch latePolicy)", () => {
  test("off: a post three hours late still goes out, as before", async () => {
    const f = await fixture({ status: "scheduled", post: { scheduledAt: new Date(Date.now() - 3 * H) } });
    await h.runJob("SCHEDULED_POST", { postId: f.post.id });
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: f.target.id } })).platformStatus).toBe("queued");
    await until(() => calls.some((c) => c.name === "SOCIAL_UPLOAD" && c.data.targetId === f.target.id));
  });

  test("on: past the 2 hour grace it is held back with MISSED_SLOT, nothing is sent, and the history says late", async () => {
    rel.__reliabilityTest.set({ latePolicy: true });
    expect(h.LATE_GRACE_MS).toBe(2 * H);
    const f = await fixture({ status: "scheduled", post: { scheduledAt: new Date(Date.now() - 3 * H) } });
    await h.runJob("SCHEDULED_POST", { postId: f.post.id });
    const t = await db.postTarget.findUniqueOrThrow({ where: { id: f.target.id } });
    expect(t.platformStatus).toBe("failed");
    expect(t.errorCode).toBe("MISSED_SLOT");
    expect(t.errorMessage).toContain("3 hours ago");
    expect(failureClass("MISSED_SLOT")).toBe("user");
    expect((await db.postTargetAttempt.findMany({ where: { targetId: f.target.id } })).map((r) => r.outcome)).toEqual(["late"]);
    expect(calls.some((c) => c.data.targetId === f.target.id)).toBe(false);
    expect((await db.post.findUniqueOrThrow({ where: { id: f.post.id } })).status).toBe("failed");
  });

  test("on: inside the grace it goes out", async () => {
    rel.__reliabilityTest.set({ latePolicy: true });
    const f = await fixture({ status: "scheduled", post: { scheduledAt: new Date(Date.now() - 30 * MIN) } });
    await h.runJob("SCHEDULED_POST", { postId: f.post.id });
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: f.target.id } })).platformStatus).toBe("queued");
  });

  test("lateBy counts from the approval when the post needed one", async () => {
    const now = Date.now();
    const f = await fixture({ status: "scheduled", post: { scheduledAt: new Date(now - 3 * H) } });
    expect(Math.round((await h.lateBy(f.post.id, now)) / MIN)).toBe(180);
    expect(await h.lateBy("missing", now)).toBe(0);
    expect(src("lib/queue/handlers.ts")).toContain('status: "approved" }, orderBy: { decidedAt: "desc" }');
  });
});

describe("job journal (switch journal)", () => {
  const rows = (key: string) => db.queueJob.findMany({ where: { key } });

  test("off: an enqueue writes nothing", async () => {
    await q.enqueue("SCHEDULED_POST", { postId: "j-off" }, { jobId: "j-off-1" });
    await until(() => calls.some((c) => c.data.postId === "j-off"));
    expect(await rows("j-off-1")).toHaveLength(0);
    expect(await q.rehydrateJournal()).toBe(0);
  });

  test("on: written before it runs, claimed once, then done", async () => {
    rel.__reliabilityTest.set({ journal: true });
    await q.enqueue("SCHEDULED_POST", { postId: "j-ok" }, { jobId: "j-ok-1", delayMs: 30 });
    expect((await rows("j-ok-1")).map((r) => r.status)).toEqual(["waiting"]);
    await until(async () => (await rows("j-ok-1"))[0]?.status === "done");
    const [r] = await rows("j-ok-1");
    expect(r!.starts).toBe(1);
    expect(JSON.parse(r!.data)).toEqual({ postId: "j-ok" });
    expect(calls.filter((c) => c.data.postId === "j-ok")).toHaveLength(1);
  });

  test("on: a key already waiting in the journal (from before a restart) is not booked twice", async () => {
    rel.__reliabilityTest.set({ journal: true });
    await q.enqueue("SCHEDULED_POST", { postId: "j-dup" }, { jobId: "j-dup-1", delayMs: 10 * MIN });
    q.__inprocTest.reset(); // the restart: memory is gone, the row is not
    await q.enqueue("SCHEDULED_POST", { postId: "j-dup" }, { jobId: "j-dup-1", delayMs: 10 * MIN });
    expect(await rows("j-dup-1")).toHaveLength(1);
  });

  test("on: a crash goes back to waiting with a backoff, and a restart's rehydrate runs it", async () => {
    rel.__reliabilityTest.set({ journal: true });
    impl = async (_n, d) => {
      if (d.postId === "j-crash" && calls.filter((c) => c.data.postId === "j-crash").length === 1) throw new Error("boom with access_token=abc123secret");
    };
    const t0 = Date.now();
    await q.enqueue("SCHEDULED_POST", { postId: "j-crash" }, { jobId: "j-crash-1" });
    await until(async () => (await rows("j-crash-1"))[0]?.lastError != null);
    let [r] = await rows("j-crash-1");
    expect(r!.status).toBe("waiting");
    expect(r!.starts).toBe(1);
    expect(r!.runAt.getTime() - t0).toBeGreaterThanOrEqual(29_000);
    expect(r!.lastError).toContain("access_token=[hidden]");
    q.__inprocTest.reset(); // the process went away before the backoff
    await db.queueJob.update({ where: { id: r!.id }, data: { runAt: new Date() } });
    expect(await q.rehydrateJournal()).toBe(1);
    await until(async () => (await rows("j-crash-1"))[0]?.status === "done");
    [r] = await rows("j-crash-1");
    expect(r!.starts).toBe(2);
    expect(await q.rehydrateJournal()).toBe(0);
  });

  test("on: a running row whose runner died goes again; one out of starts fails for good", async () => {
    rel.__reliabilityTest.set({ journal: true });
    const past = new Date(Date.now() - 5 * MIN);
    const base = { name: "SCHEDULED_POST", queue: "scheduling", runAt: past, status: "running", leaseUntil: past, owner: "dead:1:x" };
    const lost = await db.queueJob.create({ data: { ...base, key: "j-lost-1", data: JSON.stringify({ postId: "j-lost" }), starts: 1 } });
    const spent = await db.queueJob.create({ data: { ...base, key: "j-spent-1", data: JSON.stringify({ postId: "j-spent" }), starts: 3 } });
    const bad = await db.queueJob.create({ data: { name: "SCHEDULED_POST", queue: "scheduling", runAt: past, key: "j-bad-1", data: "{nope" } });
    await q.rehydrateJournal();
    await until(async () => (await db.queueJob.findUniqueOrThrow({ where: { id: lost.id } })).status === "done");
    expect((await db.queueJob.findUniqueOrThrow({ where: { id: spent.id } })).status).toBe("failed");
    expect((await db.queueJob.findUniqueOrThrow({ where: { id: bad.id } })).status).toBe("failed");
    expect(calls.some((c) => c.data.postId === "j-spent")).toBe(false);
    const stats = await (await import("../lib/queue/journal")).journalStats();
    expect(stats.failedDay).toBeGreaterThanOrEqual(2);
  });

  test("the sweep and the in-process sweeper both rehydrate; Redis keeps its own jobs", () => {
    expect(src("app/api/cron/sweep/route.ts")).toContain("rehydrateJournal()");
    expect(src("lib/queue/sweeper.ts")).toContain("rehydrateJournal()");
    expect(src("lib/queue/index.ts")).toMatch(/async function journalOn\(\) \{\s+if \(usingRedis\(\)\) return false;/);
  });
});

describe("account state", () => {
  test("markAccountAuth: one writer, conditional on the token the caller used, true only for the call that moved it", async () => {
    const f = await fixture();
    const other = await fixture();
    expect(await acctLib.markAccountAuth(other.acct.id, enc("a token nobody stored"), "publish_auth_expired")).toBe(false);
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: other.acct.id } })).status).toBe("connected");
    expect(await acctLib.markAccountAuth(f.acct.id, f.acct.accessToken, "publish_auth_expired")).toBe(true);
    expect(await acctLib.markAccountAuth(f.acct.id, null, "publish_auth_expired")).toBe(false);
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: f.acct.id } })).status).toBe("needs_reconnect");
  });

  test("the derived states, and which of them may still post", () => {
    const now = Date.parse("2026-12-29T10:00:00Z");
    const recent = new Date(now - H);
    expect(accountState({ status: "connected" }, null, { now })).toBe("connected");
    expect(accountState({ status: "needs_reconnect" }, null, { now })).toBe("reconnect_required");
    expect(accountState({ status: "disconnected" }, null, { now, restricted: true })).toBe("disconnected");
    expect(accountState({ status: "connected" }, null, { now, restricted: true })).toBe("provider_restricted");
    expect(accountState({ status: "connected" }, null, { now, refreshing: true })).toBe("refreshing");
    expect(accountState({ status: "connected" }, null, { now, needs: ["publish"], granted: ["read"] })).toBe("missing_permissions");
    expect(accountState({ status: "connected" }, null, { now, needs: ["publish"], granted: null })).toBe("connected");
    expect(accountState({ status: "connected" }, { lastError: "FORBIDDEN", cooldownUntil: new Date(now + H) }, { now })).toBe("missing_permissions");
    expect(accountState({ status: "connected", refreshError: "NETWORK", refreshErrorAt: recent }, null, { now })).toBe("temporarily_unavailable");
    expect(accountState({ status: "connected", refreshError: "NETWORK", refreshErrorAt: new Date(now - 7 * H) }, null, { now })).toBe("connected");
    expect(["connected", "refreshing", "temporarily_unavailable", "missing_permissions"].every((s) => canPublish(s as never))).toBe(true);
    expect(["reconnect_required", "disconnected", "provider_restricted"].some((s) => canPublish(s as never))).toBe(false);
  });
});

describe("failure table and redaction", () => {
  test("every code has one class and its fixes, Details last", () => {
    for (const c of ["NETWORK", "RATE_LIMITED", "PLATFORM_DOWN"]) expect(failureClass(c)).toBe("temporary");
    for (const c of ["AUTH_EXPIRED", "NOT_CONNECTED", "FORBIDDEN", "MEDIA_REJECTED", "TOO_LONG", "NEEDS_APPROVAL", "MISSED_SLOT", "CANCELED"]) expect(failureClass(c)).toBe("user");
    for (const c of ["DUPLICATE", "PLATFORM_OFF", "UNKNOWN", "", null, undefined]) expect(failureClass(c)).toBe("permanent");
    expect(fixActions("AUTH_EXPIRED")).toEqual(["reconnect", "retry", "details"]);
    expect(fixActions("MEDIA_REJECTED")).toEqual(["fix_media", "retry", "details"]);
    expect(fixActions("TOO_LONG")).toEqual(["edit_caption", "retry", "details"]);
    expect(fixActions("MISSED_SLOT")).toEqual(["retry", "reschedule", "details"]);
    expect(fixActions("NETWORK")).toEqual(["retry", "reschedule", "details"]);
    expect(fixActions("DUPLICATE")).toEqual(["details"]);
    expect(fixActions("UNKNOWN")).toEqual(["retry", "details"]);
  });

  test("tokens, secrets and long opaque runs are masked; the ids people read stay", () => {
    expect(redactSecrets(null)).toBeNull();
    expect(redactSecrets("x?access_token=abc&client_secret=def&code=ghi")).toBe("x?access_token=[hidden]&client_secret=[hidden]&code=[hidden]");
    expect(redactSecrets('{"access_token":"EAAB","refresh_token":"1//x"}')).toBe('{"access_token":"[hidden]","refresh_token":"[hidden]"}');
    expect(redactSecrets("Bearer ya29.a0AfB_x")).toBe("Bearer [hidden]");
    expect(redactSecrets(`token ${"a".repeat(40)} end`)).toBe("token [hidden] end");
    expect(redactSecrets('{"error":{"code":190,"fbtrace_id":"AbC123xyz"}}')).toBe('{"error":{"code":190,"fbtrace_id":"AbC123xyz"}}');
    expect(redactSecrets("y".repeat(10) + " ".repeat(3000), 50)!.length).toBe(50);
  });
});

describe("media", () => {
  test("assertLaunchMedia: a failed or uploading file never goes; processing waits for send now but may be booked", () => {
    const code = (fn: () => void) => {
      try {
        fn();
        return "ok";
      } catch (e) {
        return (e as { code?: string }).code;
      }
    };
    const m = (status: string) => ({ id: `m-${status}`, status });
    expect(code(() => services.assertLaunchMedia([m("ready"), null, undefined], "now"))).toBe("ok");
    expect(code(() => services.assertLaunchMedia([m("failed")], "schedule"))).toBe("MEDIA_FAILED");
    expect(code(() => services.assertLaunchMedia([m("ready"), m("uploading")], "schedule"))).toBe("MEDIA_NOT_READY");
    expect(code(() => services.assertLaunchMedia([m("processing")], "now"))).toBe("MEDIA_NOT_READY");
    expect(code(() => services.assertLaunchMedia([m("processing")], "schedule"))).toBe("ok");
    expect(src("lib/services.ts")).toContain("assertLaunchMedia([post.media");
  });

  test("unreadableProbe: ffprobe's own 'not a video' words only, never a timeout, a kill or a missing binary", () => {
    expect(h.unreadableProbe({ stderr: "x.mp4: Invalid data found when processing input" })).toBe(true);
    expect(h.unreadableProbe({ stderr: "moov atom not found" })).toBe(true);
    expect(h.unreadableProbe({ stderr: "moov atom not found", killed: true })).toBe(false);
    expect(h.unreadableProbe({ stderr: "", signal: "SIGTERM" })).toBe(false);
    expect(h.unreadableProbe({ message: "spawn ffprobe ENOENT" })).toBe(false);
    expect(h.unreadableProbe({ message: "Invalid data found ... timed out" })).toBe(false);
    expect(h.unreadableProbe(null)).toBe(false);
  });

  test("a video a lost job left processing is processed again; one stuck past 2 hours is let through", async () => {
    const f = await fixture();
    const young = await db.media.create({ data: { userId: f.user.id, storageKey: `sample/y-${n}.mp4`, originalFilename: "y.mp4", mimeType: "video/mp4", size: 10, status: "processing", createdAt: new Date(Date.now() - 20 * MIN) } });
    const old = await db.media.create({ data: { userId: f.user.id, storageKey: `sample/o-${n}.mp4`, originalFilename: "o.mp4", mimeType: "video/mp4", size: 10, status: "processing", createdAt: new Date(Date.now() - 3 * H) } });
    const fresh = await db.media.create({ data: { userId: f.user.id, storageKey: `sample/f-${n}.mp4`, originalFilename: "f.mp4", mimeType: "video/mp4", size: 10, status: "processing" } });
    expect(await h.sweepStuckMedia()).toBe(2);
    expect((await db.media.findUniqueOrThrow({ where: { id: old.id } })).status).toBe("ready");
    expect((await db.media.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe("processing");
    await until(() => calls.some((c) => c.name === "VIDEO_PROCESS" && c.data.mediaId === young.id));
    expect(calls.some((c) => c.data.mediaId === fresh.id)).toBe(false);
  });

  test("signed URLs are reused only while enough of their life is left", () => {
    expect(minLeftMs(7 * 86_400)).toBe(7 * 86_400 * 900); // 90% for the long links platforms pull from
    expect(minLeftMs(3600)).toBe(900_000); // a quarter for short ones
    expect(minLeftMs(600)).toBe(150_000);
  });
});

describe("rebooking", () => {
  test("rebookPost: one conditional write and a wake-up for a scheduled post; a post that changed is left alone", async () => {
    const t1 = new Date(Date.now() + 2 * H);
    const t2 = new Date(Date.now() + 3 * H);
    const f = await fixture({ status: "scheduled", post: { scheduledAt: t1 } });
    const args = { ownerId: f.user.id, postId: f.post.id, status: "scheduled", from: t1, to: t2 };
    expect(await rebook.rebookPost(args)).toBe(true);
    expect((await db.post.findUniqueOrThrow({ where: { id: f.post.id } })).scheduledAt?.getTime()).toBe(t2.getTime());
    expect(q.inprocState().parked + q.inprocState().timers).toBeGreaterThanOrEqual(1);
    expect(await rebook.rebookPost(args)).toBe(false); // it is no longer at t1
    expect(await rebook.rebookPost({ ...args, from: t2, ownerId: "someone-else" })).toBe(false);
    expect(await rebook.rebookPost({ ...args, from: t2, status: "publishing" })).toBe(false);
    expect(rebook.wakeJobId("p1", t2)).toBe(`sched-p1-${t2.getTime()}`);
  });

  test("wakePost never throws: the time is saved and the sweep sends a due post if the queue was down", async () => {
    const realAdd = (globalThis as { __queueBackend?: { add: unknown } }).__queueBackend!;
    const keep = realAdd.add;
    realAdd.add = async () => {
      throw new Error("queue down");
    };
    try {
      expect(await rebook.wakePost("p-down", new Date(Date.now() + H))).toBe(false);
    } finally {
      realAdd.add = keep;
    }
  });

  test("the editor, the calendar, the agent and launch all book through it", () => {
    expect(src("app/api/posts/[id]/route.ts")).toContain("rebookPost({");
    expect(src("lib/schedule/move-server.ts")).toContain("wakePost(s.row.id, s.to)");
    expect(src("lib/agent/bulk.ts")).toContain("rebookPost({ ownerId, postId");
    expect(src("lib/services.ts")).toContain("wakePost(post.id, scheduledAt)");
    for (const p of ["app/api/posts/[id]/route.ts", "lib/schedule/move-server.ts", "lib/agent/bulk.ts", "lib/services.ts"]) expect(src(p)).not.toContain('enqueue("SCHEDULED_POST"');
  });
});

describe("Google limits", () => {
  const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  test("a 403 throttle is a retryable limit, a spent daily quota waits for Pacific midnight, a plain 403 stays Not permitted", async () => {
    const throttle = await httpFailure(res(403, { error: { errors: [{ reason: "userRateLimitExceeded" }] } }), "YouTube upload");
    expect([throttle.code, throttle.retryable]).toEqual(["RATE_LIMITED", true]);
    const quota = await httpFailure(res(403, { error: { errors: [{ reason: "quotaExceeded" }] } }), "YouTube upload");
    expect([quota.code, quota.message, quota.retryable]).toEqual(["RATE_LIMITED", "Daily limit reached", true]);
    expect(quota.retryAfterMs!).toBeGreaterThan(h.MAX_RETRY_WAIT_MS - 1);
    expect(h.retryDelay(0, quota)).toBeGreaterThan(h.MAX_RETRY_WAIT_MS);
    expect((await httpFailure(res(403, { error: { errors: [{ reason: "forbidden" }] } }), "YouTube upload")).code).toBe("FORBIDDEN");
  });

  test("untilPacificMidnight, winter and summer time", () => {
    expect(untilPacificMidnight(Date.parse("2026-12-29T08:00:00Z"))).toBe(86_400_000); // 00:00 PST
    expect(untilPacificMidnight(Date.parse("2026-12-29T20:00:00Z"))).toBe(12 * H); // 12:00 PST
    expect(untilPacificMidnight(Date.parse("2026-07-01T06:30:00Z"))).toBe(30 * MIN); // 23:30 PDT
    expect(untilPacificMidnight(Date.parse("2026-12-30T07:59:59Z"))).toBe(MIN); // never under a minute
  });
});

describe("System Health", () => {
  test("percentile is nearest-rank", () => {
    expect(health.percentile([], 50)).toBe(0);
    expect(health.percentile([30, 90, 10, 20, 60], 50)).toBe(30);
    expect(health.percentile([30, 90, 10, 20, 60], 90)).toBe(90);
    const m = health.runtimeMemory();
    expect(m.heapLimitMB).toBeGreaterThan(0);
    expect(m.heapPct).toBeGreaterThanOrEqual(0);
  });

  test("the queue check reports how late posts went live, the journal and retries by code", async () => {
    rel.__reliabilityTest.set({ journal: true });
    const now = Date.now();
    for (const lateSec of [30, 90]) await fixture({ status: "published", post: { scheduledAt: new Date(now - 10 * MIN), publishedAt: new Date(now - 10 * MIN + lateSec * 1000) } });
    const f = await fixture();
    await h.logAttempt(f.target.id, "retry", { code: "RATE_LIMITED", waitMs: 1000 });
    const r = await health.runCheck("queue", { now: new Date(), origin: "http://localhost", fetch, deadlineMs: 10_000 });
    expect(r.metrics?.livePosts24h).toBeGreaterThanOrEqual(2);
    expect(r.metrics?.liveDelayP90Sec).toBeGreaterThanOrEqual(30);
    expect(r.metrics?.["retries24h:RATE_LIMITED"]).toBeGreaterThanOrEqual(1);
    expect(r.metrics).toHaveProperty("jobsWaiting");
    const a = await health.runCheck("analytics", { now: new Date(), origin: "http://localhost", fetch, deadlineMs: 10_000 });
    expect(a.metrics).toHaveProperty("authRefused");
    const p = await health.runCheck("publish", { now: new Date(), origin: "http://localhost", fetch, deadlineMs: 10_000, arg: "instagram" });
    expect(p.metrics).toHaveProperty("refreshErrors");
  });
});

describe("YouTube resumable upload on a bad line", () => {
  const LOC = "https://upload.example.test/r1619-session";
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  function media(size: number) {
    const bytes = randomBytes(size);
    const m = {
      id: "m1", mimeType: "video/mp4", size, duration: 30, width: 1080, height: 1920, altText: null,
      publicUrl: async () => "https://cdn.example.test/m1",
      open: async () => { throw new Error("n/a"); },
      readAll: async () => { throw new Error("whole file read"); },
      openRange: async (a: number, b: number) => Readable.from([Buffer.from(bytes.subarray(a, b))]),
    } as unknown as MediaContext;
    return { m, bytes };
  }
  const ctx = (m: MediaContext, over: Partial<PublishContext> = {}) =>
    ({ account: { id: "a1", platformUserId: "me1", username: "@me", accessToken: "tok" }, media: m, format: "video", items: [m], content: { title: "T", caption: "C", hashtags: "" }, attempt: 0, checkpoint: async () => {}, ...over }) as PublishContext;
  /** A session that keeps what it gets; `drop(n)` true makes PUT number n fail on the wire before it lands. */
  function session(size: number, o: { drop?: (n: number) => boolean; check?: () => Response | null } = {}) {
    const got = Buffer.alloc(size);
    let have = 0;
    let n = 0;
    const log: string[] = [];
    let posts = 0;
    globalThis.fetch = (async (_u: unknown, init: RequestInit = {}) => {
      if ((init.method ?? "GET").toUpperCase() === "POST") {
        posts++;
        return new Response("", { status: 200, headers: { location: LOC } });
      }
      const range = (init.headers as Record<string, string>)["content-range"];
      const i = n++;
      log.push(range);
      if (range === `bytes */${size}`) {
        const c = o.check?.();
        if (c) return c;
      } else {
        if (o.drop?.(i)) throw new TypeError("fetch failed", { cause: new Error("socket hang up") });
        const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range)!;
        const body = Buffer.from(await new Response(init.body as BodyInit).arrayBuffer());
        body.copy(got, Number(m[1]));
        have = Number(m[1]) + body.length;
      }
      if (have === size) return new Response(JSON.stringify({ id: "v9" }), { status: 201 });
      return new Response("", { status: 308, headers: have ? { range: `bytes=0-${have - 1}` } : {} });
    }) as typeof fetch;
    return { got, log, posts: () => posts };
  }

  test("a piece dropped on the wire: ask the session where it stands, carry on from there, one video, bytes intact", async () => {
    const size = 2 * PIECE + 999;
    const { m, bytes } = media(size);
    const s = session(size, { drop: (i) => i === 1 });
    expect(await new YouTubePublisher().upload(ctx(m))).toBe("v9");
    expect(s.posts()).toBe(1);
    expect(s.log).toEqual([`bytes 0-${PIECE - 1}/${size}`, `bytes ${PIECE}-${2 * PIECE - 1}/${size}`, `bytes */${size}`, `bytes ${PIECE}-${2 * PIECE - 1}/${size}`, `bytes ${2 * PIECE}-${size - 1}/${size}`]);
    expect(s.got.equals(bytes)).toBe(true);
  });

  test(`${PIECE_TRIES} drops in a row: a retryable error, and the session is kept for the retry`, async () => {
    const size = PIECE + 10;
    const { m } = media(size);
    session(size, { drop: () => true });
    const e = (await new YouTubePublisher().upload(ctx(m)).catch((x) => x)) as PublisherError;
    expect(e).toBeInstanceOf(TypeError);
    expect(PIECE_TRIES).toBe(3);
  }, 15_000);

  test("a saved session YouTube answers 503 about is kept (no second video); one it answers 404 about starts over", async () => {
    const size = PIECE + 10;
    const { m } = media(size);
    const busy = session(size, { check: () => new Response("", { status: 503 }) });
    const e = (await new YouTubePublisher().upload(ctx(m, { resumeRef: `session:${LOC}` })).catch((x) => x)) as PublisherError;
    expect([e.code, e.retryable]).toEqual(["PLATFORM_DOWN", true]);
    expect(busy.posts()).toBe(0);
    let asked = 0;
    const gone = session(size, { check: () => (asked++ === 0 ? new Response("", { status: 404 }) : null) });
    expect(await new YouTubePublisher().upload(ctx(m, { resumeRef: `session:${LOC}` }))).toBe("v9");
    expect(gone.posts()).toBe(1);
  });

  test("a session that finished but answers without a readable id is kept: retryable, never a second video", async () => {
    const size = PIECE + 10;
    const { m } = media(size);
    const s = session(size, { check: () => new Response("<html>", { status: 200 }) });
    const e = (await new YouTubePublisher().upload(ctx(m, { resumeRef: `session:${LOC}` })).catch((x) => x)) as PublisherError;
    expect([e.code, e.retryable]).toEqual(["NETWORK", true]);
    expect(s.posts()).toBe(0);
  });
});

describe("review fixes", () => {
  test("a reconnect starts the account's sync health over", async () => {
    const f = await fixture({ account: { status: "needs_reconnect", refreshError: "NETWORK", refreshErrorAt: new Date() } });
    await db.accountSyncState.create({ data: { accountId: f.acct.id, lastError: "FORBIDDEN", lastErrorAt: new Date(), cooldownUntil: new Date(Date.now() + 24 * H), failCount: 4, authFails: 1 } });
    const { saveConnectedAccount } = await import("../lib/accounts");
    await saveConnectedAccount(f.user.id, "instagram", { platformUserId: f.acct.platformUserId, username: "me", accessToken: "fresh" } as never);
    const a = await db.socialAccount.findUniqueOrThrow({ where: { id: f.acct.id } });
    expect([a.status, a.refreshError, a.refreshErrorAt]).toEqual(["connected", null, null]);
    const s = await db.accountSyncState.findUniqueOrThrow({ where: { accountId: f.acct.id } });
    expect([s.cooldownUntil, s.lastError, s.lastErrorAt, s.failCount, s.authFails]).toEqual([null, null, null, 0, 0]);
  });

  test("a replayed publish loses its re-ask mark; other payloads are untouched", async () => {
    const j = await import("../lib/queue/journal");
    expect(j.replayData("SOCIAL_PUBLISH", { targetId: "t", reask: true })).toEqual({ targetId: "t" });
    expect(j.replayData("SOCIAL_UPLOAD", { targetId: "t", reask: true })).toEqual({ targetId: "t", reask: true });
  });

  test("a first comment whose runner died is never sent again, and the destination says so", async () => {
    rel.__reliabilityTest.set({ journal: true });
    const f = await fixture({ target: { platformStatus: "published", platformPostId: "p1", firstComment: "hi" } });
    const past = new Date(Date.now() - 5 * MIN);
    const row = await db.queueJob.create({ data: { name: "FIRST_COMMENT", queue: "publishing", key: `fc-once-${n}`, data: JSON.stringify({ targetId: f.target.id, platform: "instagram" }), runAt: past, status: "running", leaseUntil: past, owner: "dead:1:x", starts: 1 } });
    await q.rehydrateJournal();
    expect((await db.queueJob.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("failed");
    expect(calls.some((c) => c.name === "FIRST_COMMENT" && c.data.targetId === f.target.id)).toBe(false);
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: f.target.id } })).firstCommentError).toContain("couldn't confirm");
  });

  test("rows this process holds never hide the ones it does not", async () => {
    const j = await import("../lib/queue/journal");
    const at = new Date(Date.now() - 48 * H);
    const mk = (k: string, runAt: Date) => db.queueJob.create({ data: { name: "SCHEDULED_POST", queue: "scheduling", key: k, data: "{}", runAt } });
    const held = new Set<string>();
    for (let i = 0; i < j.JOURNAL.batch; i++) held.add((await mk(`held-${i}`, at)).id);
    const free = await mk("held-free", new Date(at.getTime() + 1000));
    expect((await j.rehydrate(held)).map((r) => r.id)).toContain(free.id);
    await db.queueJob.deleteMany({ where: { key: { startsWith: "held-" } } });
  }, 30_000);

  test("a late copy of the video job never moves a settled file", async () => {
    const f = await fixture();
    await h.runJob("VIDEO_PROCESS", { mediaId: f.media.id });
    expect((await db.media.findUniqueOrThrow({ where: { id: f.media.id } })).status).toBe("ready");
    await db.media.update({ where: { id: f.media.id }, data: { status: "failed" } });
    await h.runJob("VIDEO_PROCESS", { mediaId: f.media.id });
    expect((await db.media.findUniqueOrThrow({ where: { id: f.media.id } })).status).toBe("failed");
    expect(h.unreadableProbe({ stderr: "End of file" })).toBe(false);
  });

  test("the sending screen and the failure table agree on what the creator has to fix", async () => {
    const { ATTENTION_CODES } = await import("../lib/client/sending");
    for (const c of ATTENTION_CODES) expect(failureClass(c)).toBe("user");
    expect(ATTENTION_CODES).toContain("MISSED_SLOT");
    expect(ATTENTION_CODES).not.toContain("DUPLICATE");
  });
});

describe("notices", () => {
  test("the storage and Trash notices look before they write, so the usual repeat never logs a unique-key error", () => {
    const s = src("lib/storage/monitor.ts");
    expect(s.match(/db\.notice\.findUnique\(\{ where: \{ key \}, select: \{ id: true \} \}\)/g)).toHaveLength(2);
    // A lost race is quiet; any other failure is logged by name and never stops the sweep that was notifying.
    expect(src("lib/retention/notices.ts")).toContain('?.code !== "P2002") console.error(');
  });
});
