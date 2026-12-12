/**
 * R1471 publishing release check: scheduled post -> platform confirmation -> account expires -> reconnect ->
 * retry only the failed destination, with no duplicate post on either platform. Real throwaway database
 * (tests/preload.ts, TEST_DB), scripted fake providers, captured queue, and a fetch guard so nothing reaches a
 * real network. Real-provider canary steps live in docs/PUBLISH-RELEASE.md.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import * as realRegistry from "../lib/social/registry";
import { PublisherError, type RemoteState, type SocialPublisher } from "../lib/social/types";
import type { Platform } from "../lib/domain";

type Step<T> = T | Error | (() => T | Promise<T>);
class FakeProvider implements SocialPublisher {
  calls: string[] = [];
  uploads: Step<string>[] = [];
  publishes: Step<RemoteState>[] = [];
  statuses: Step<RemoteState>[] = [];
  existing: { platformPostId: string; url?: string } | null = null;
  /** What actually went live on this fake platform, so a duplicate shows up as a second entry. */
  live: string[] = [];
  constructor(readonly platform: Platform) {}
  private async take<T>(q: Step<T>[], name: string): Promise<T> {
    this.calls.push(name);
    const s = q.shift();
    if (s === undefined) throw new Error(`fake ${this.platform}: no scripted ${name}`);
    if (s instanceof Error) throw s;
    const v = typeof s === "function" ? await (s as () => T | Promise<T>)() : s;
    const r = v as RemoteState;
    if (r && typeof r === "object" && r.state === "published") this.live.push(r.platformPostId);
    return v;
  }
  async connect() { return { url: "", state: "" }; }
  async completeConnect(): Promise<never> { throw new Error("n/a"); }
  async refreshToken() { this.calls.push("refresh"); return { accessToken: "fresh", expiresAt: new Date(Date.now() + 3600_000) }; }
  validateMedia() { return []; }
  upload() { return this.take(this.uploads, "upload"); }
  publish() { return this.take(this.publishes, "publish"); }
  getStatus() { return this.take(this.statuses, "status"); }
  async delete() {}
  async findExisting() { this.calls.push("findExisting"); return this.existing; }
}

const g = globalThis as unknown as { __fakes?: Partial<Record<Platform, FakeProvider>>; __queueBackend?: unknown };
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({
  ...realRegistry,
  publisherForAccount: (p: Parameters<typeof realFor>[0], a: Parameters<typeof realFor>[1]) => g.__fakes?.[p as Platform] ?? realFor(p, a),
}));

type Job = { name: string; data: any; opts?: { delayMs?: number; jobId?: string } };
let jobs: Job[] = [];
g.__queueBackend = { add: async (name: string, data: unknown, opts?: Job["opts"]) => void jobs.push({ name, data, opts }) };

const realFetch = globalThis.fetch;
let network: string[] = [];

let db: typeof import("../lib/db").db;
let runJob: typeof import("../lib/queue/handlers").runJob;
let sweepDuePosts: typeof import("../lib/queue/handlers").sweepDuePosts;
let services: typeof import("../lib/services");
let saveConnectedAccount: typeof import("../lib/accounts").saveConnectedAccount;
let encrypt: typeof import("../lib/crypto").encrypt;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ runJob, sweepDuePosts } = await import("../lib/queue/handlers"));
  services = await import("../lib/services");
  ({ saveConnectedAccount } = await import("../lib/accounts"));
  ({ encrypt } = await import("../lib/crypto"));
}, 60_000);

afterAll(() => {
  g.__fakes = undefined;
  delete g.__queueBackend;
  globalThis.fetch = realFetch;
});

let x: FakeProvider;
let yt: FakeProvider;
beforeEach(() => {
  jobs = [];
  x = new FakeProvider("x");
  yt = new FakeProvider("youtube");
  g.__fakes = { x, youtube: yt };
  network = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    network.push(String(input instanceof Request ? input.url : input));
    return new Response("blocked by test", { status: 503 });
  }) as typeof fetch;
});

async function drain(max = 40) {
  for (let i = 0; i < max && jobs.length; i++) {
    const j = jobs.shift()!;
    await runJob(j.name as any, j.data);
  }
  expect(jobs).toEqual([]);
}

let n = 0;
async function scheduledFixture() {
  n++;
  const user = await db.user.create({ data: { name: "R1471", email: `r1471-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1471/${n}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: "draft" } });
  const mk = async (platform: Platform) => {
    const acct = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `canary-${platform}-${n}`, username: `canary_${platform}`, accessToken: encrypt("tok"), refreshToken: encrypt("ref"), status: "connected" } });
    return db.postTarget.create({ data: { postId: post.id, platform, socialAccountId: acct.id, caption: "release check" } });
  };
  const xT = await mk("x");
  const ytT = await mk("youtube");
  await services.launchPost(user.id, post.id, "schedule", new Date(Date.now() + 3600_000), "smooth");
  expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).status).toBe("scheduled");
  expect(jobs.map((j) => j.name)).toEqual(["SCHEDULED_POST"]);
  // The hour passes: move the booking into the past instead of waiting for it.
  await db.post.update({ where: { id: post.id }, data: { scheduledAt: new Date(Date.now() - 1000) } });
  return { user, post, xT, ytT };
}
const target = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });
const postRow = (id: string) => db.post.findUniqueOrThrow({ where: { id } });
const reconnect = (userId: string, platform: Platform, platformUserId: string) =>
  saveConnectedAccount(userId, platform, { platformUserId, username: `canary_${platform}`, accessToken: "new-token", refreshToken: "new-refresh", expiresAt: new Date(Date.now() + 3600_000) });

/** Scheduled run: YouTube confirms after processing, X refuses the token at publish. */
async function runUntilPartial() {
  const f = await scheduledFixture();
  yt.uploads.push("yt-upload-1");
  yt.publishes.push({ state: "processing", ref: "yt-proc-1" });
  yt.statuses.push({ state: "processing", ref: "yt-proc-1" }, { state: "published", platformPostId: "yt-live-1", url: "https://youtube.com/shorts/yt-live-1" });
  x.uploads.push("x-media-1");
  x.publishes.push(new PublisherError("AUTH_EXPIRED", "expired", "HTTP 401 token revoked", false));
  await drain();
  return f;
}

describe("R1471 scheduled -> confirmed -> reconnect -> retry the failed destination only", () => {
  test("full flow: one live post per platform, nothing re-sent to the destination that is already live", async () => {
    const f = await runUntilPartial();

    // Platform confirmation: YouTube only went live after its status check said so.
    expect(yt.calls).toEqual(["upload", "publish", "status", "status"]);
    const ytRow = await target(f.ytT.id);
    expect(ytRow).toMatchObject({ platformStatus: "published", platformPostId: "yt-live-1", platformUrl: "https://youtube.com/shorts/yt-live-1", practice: false });
    const xRow = await target(f.xT.id);
    expect(xRow).toMatchObject({ platformStatus: "failed", errorCode: "AUTH_EXPIRED", platformPostId: null, platformUrl: null, uploadRef: "x-media-1" });
    expect(xRow.publishRequestedAt).not.toBeNull();
    expect((await postRow(f.post.id)).status).toBe("partial");
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: f.xT.socialAccountId! } })).status).toBe("needs_reconnect");

    // Before reconnecting, retry is refused and queues nothing.
    await expect(services.retryTarget(f.user.id, f.xT.id)).rejects.toThrow(/Reconnect/);
    expect(jobs).toEqual([]);

    // Reconnect the same X account: same row, connected again, fresh token.
    const acct = await reconnect(f.user.id, "x", `canary-x-${n}`);
    expect(acct.id).toBe(f.xT.socialAccountId);
    expect(acct.status).toBe("connected");

    // Retry the failed destination: only X is queued; the live YouTube one is refused.
    await expect(services.retryTarget(f.user.id, f.ytT.id)).rejects.toThrow(/Nothing to retry/);
    await services.retryTarget(f.user.id, f.xT.id);
    expect(jobs.map((j) => j.data.targetId)).toEqual([f.xT.id]);
    expect((await target(f.xT.id)).uploadRef).toBe("x-media-1"); // kept: no second upload

    x.calls = [];
    yt.calls = [];
    x.publishes.push({ state: "published", platformPostId: "x-live-1", url: "https://x.com/canary_x/status/x-live-1" });
    await drain();

    // We had asked X to publish before the 401, so the retry looks first, then publishes once, never re-uploads.
    expect(x.calls).toEqual(["findExisting", "publish"]);
    expect(yt.calls).toEqual([]);
    expect(await target(f.xT.id)).toMatchObject({ platformStatus: "published", platformPostId: "x-live-1", errorCode: null });
    expect(await target(f.ytT.id)).toMatchObject({ platformStatus: "published", platformPostId: "yt-live-1" });
    expect((await postRow(f.post.id)).status).toBe("published");
    expect(x.live).toEqual(["x-live-1"]);
    expect(yt.live).toEqual(["yt-live-1"]);

    // Every way of firing it again is a no-op: retry, Send again, the schedule's own job, the sweeper, stale jobs.
    await expect(services.retryTarget(f.user.id, f.xT.id)).rejects.toThrow(/Nothing to retry/);
    await expect(services.launchPost(f.user.id, f.post.id, "now", null, "smooth")).rejects.toThrow();
    await runJob("SCHEDULED_POST", { postId: f.post.id });
    await sweepDuePosts(Date.now() + 86_400_000);
    expect(jobs.filter((j) => j.data.postId === f.post.id || [f.xT.id, f.ytT.id].includes(j.data.targetId))).toEqual([]);
    jobs = [];
    for (const t of [f.xT, f.ytT]) {
      await runJob("SOCIAL_UPLOAD", { targetId: t.id, platform: t.platform as Platform, simulate: "smooth" } as any);
      await runJob("SOCIAL_PUBLISH", { targetId: t.id, platform: t.platform as Platform, simulate: "smooth" } as any);
    }
    await drain();
    expect(x.calls).toEqual(["findExisting", "publish"]);
    expect(yt.calls).toEqual([]);
    expect(x.live).toEqual(["x-live-1"]);
    expect(yt.live).toEqual(["yt-live-1"]);
    expect(network).toEqual([]);
  });

  test("the 401 hid a post that did go live: after reconnect the retry records it instead of posting twice", async () => {
    const f = await runUntilPartial();
    await reconnect(f.user.id, "x", `canary-x-${n}`);
    x.calls = [];
    x.existing = { platformPostId: "x-already-1", url: "https://x.com/canary_x/status/x-already-1" };
    await services.retryTarget(f.user.id, f.xT.id);
    await drain();
    expect(x.calls).toEqual(["findExisting"]);
    expect(await target(f.xT.id)).toMatchObject({ platformStatus: "published", platformPostId: "x-already-1" });
    expect((await postRow(f.post.id)).status).toBe("published");
    expect(network).toEqual([]);
  });

  test("the scheduled job firing twice (and the sweeper) still sends each destination once", async () => {
    const f = await scheduledFixture();
    jobs = [];
    x.uploads.push("x-m");
    x.publishes.push({ state: "published", platformPostId: "x-1" });
    yt.uploads.push("yt-m");
    yt.publishes.push({ state: "published", platformPostId: "yt-1" });
    await Promise.all([runJob("SCHEDULED_POST", { postId: f.post.id }), runJob("SCHEDULED_POST", { postId: f.post.id }), sweepDuePosts()]);
    // The sweeper can only queue another SCHEDULED_POST, which finds the post already claimed.
    await drain();
    expect(x.calls.filter((c) => c === "upload")).toHaveLength(1);
    expect(yt.calls.filter((c) => c === "upload")).toHaveLength(1);
    expect(x.live).toEqual(["x-1"]);
    expect(yt.live).toEqual(["yt-1"]);
    expect((await postRow(f.post.id)).status).toBe("published");
  });

  // R1471 fix: retryTarget used to read "failed" then write "queued" unconditionally with no jobId, so two Retry
  // requests that landed together both queued an upload. Production runs the in-process queue (no REDIS_URL), where
  // both jobs run at once, and advance() lets processing -> processing, so both published: two real posts.
  test("two Retry presses at the same moment queue the failed destination once", async () => {
    const f = await runUntilPartial();
    await reconnect(f.user.id, "x", `canary-x-${n}`);
    const r = await Promise.allSettled([services.retryTarget(f.user.id, f.xT.id), services.retryTarget(f.user.id, f.xT.id)]);
    expect(r.map((s) => s.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(String((r.find((s) => s.status === "rejected") as PromiseRejectedResult).reason)).toMatch(/Nothing to retry/);
    const uploads = jobs.filter((j) => j.name === "SOCIAL_UPLOAD" && j.data.targetId === f.xT.id);
    expect(uploads).toHaveLength(1);
    expect(uploads[0].opts?.jobId).toMatch(new RegExp(`^retry-${f.xT.id}-\\d+$`));
  });

  test("two Retry presses at the same moment never post twice on a concurrent worker", async () => {
    const f = await runUntilPartial();
    await reconnect(f.user.id, "x", `canary-x-${n}`);
    await Promise.allSettled([services.retryTarget(f.user.id, f.xT.id), services.retryTarget(f.user.id, f.xT.id)]);
    let k = 0;
    const slowPublish = async (): Promise<RemoteState> => {
      await new Promise((r) => setTimeout(r, 50));
      return { state: "published", platformPostId: `x-live-${++k}` };
    };
    x.publishes.push(slowPublish, slowPublish);
    // Like the in-process queue: every job that is ready runs at once.
    for (let round = 0; round < 6 && jobs.length; round++) {
      const batch = jobs;
      jobs = [];
      await Promise.all(batch.map((j) => runJob(j.name as any, j.data)));
    }
    expect(x.live).toHaveLength(1);
    expect(await target(f.xT.id)).toMatchObject({ platformStatus: "published", platformPostId: x.live[0] });
    expect((await postRow(f.post.id)).status).toBe("published");
    expect(network).toEqual([]);
  });

  test("a retry whose enqueue fails puts the destination back as it was, and Retry works again", async () => {
    const f = await runUntilPartial();
    await reconnect(f.user.id, "x", `canary-x-${n}`);
    const before = await target(f.xT.id);
    const backend = g.__queueBackend as { add: (...a: unknown[]) => Promise<void> };
    const add = backend.add;
    backend.add = async () => { throw new Error("queue down"); };
    try {
      await expect(services.retryTarget(f.user.id, f.xT.id)).rejects.toThrow(/queue down/);
    } finally {
      backend.add = add;
    }
    const after = await target(f.xT.id);
    expect(after).toMatchObject({
      platformStatus: "failed",
      errorCode: before.errorCode,
      errorMessage: before.errorMessage,
      attempts: before.attempts,
      uploadRef: before.uploadRef,
      socialAccountId: before.socialAccountId,
      publishRequestedAt: before.publishRequestedAt,
    });
    expect((await postRow(f.post.id)).status).toBe("partial");
    expect(jobs).toEqual([]);

    await services.retryTarget(f.user.id, f.xT.id);
    x.calls = [];
    x.publishes.push({ state: "published", platformPostId: "x-after-outage" });
    await drain();
    expect(x.calls).toEqual(["findExisting", "publish"]);
    expect(x.live).toEqual(["x-after-outage"]);
    expect((await postRow(f.post.id)).status).toBe("published");
  });
});
