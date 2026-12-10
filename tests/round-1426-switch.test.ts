/**
 * R1426/R1427 B3: the Bluesky and Telegram switch is a real kill switch. While off (and the owner is not a super
 * admin) nothing books, publishes or syncs on those two; the other destinations of the same post go out; switched
 * back on, a failed destination is retried the normal way. The platform is a scripted fake, the queue is captured.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import * as realRegistry from "../lib/social/registry";
import type { PublishContext, RemoteState, SocialPublisher } from "../lib/social/types";
import type { Platform } from "../lib/domain";

const jar = new Map<string, string>();
mock.module("next/headers", () => ({
  cookies: () => ({ get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined), getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));

const calls: { platform: string; step: string; targetId?: string }[] = [];
function fakeFor(platform: Platform): SocialPublisher {
  return {
    platform,
    connect: async () => ({ url: "", state: "" }),
    completeConnect: async () => { throw new Error("n/a"); },
    refreshToken: async () => (calls.push({ platform, step: "refresh" }), { accessToken: "fresh", expiresAt: new Date(Date.now() + 3600_000) }),
    validateMedia: () => [],
    upload: async (ctx: PublishContext) => (calls.push({ platform, step: "upload", targetId: ctx.targetId }), `ref-${platform}`),
    publish: async (ctx: PublishContext): Promise<RemoteState> => (calls.push({ platform, step: "publish", targetId: ctx.targetId }), { state: "published", platformPostId: `live-${platform}-${ctx.targetId}` }),
    getStatus: async (): Promise<RemoteState> => ({ state: "published", platformPostId: "live" }),
    delete: async () => {},
  } as unknown as SocialPublisher;
}
const g = globalThis as unknown as { __r1426Fake?: boolean; __queueBackend?: unknown };
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({
  ...realRegistry,
  publisherForAccount: (p: Platform, a: { platformUserId: string }) => (g.__r1426Fake ? fakeFor(p) : realFor(p, a)),
}));

type Job = { name: string; data: any };
let jobs: Job[] = [];
g.__queueBackend = { add: async (name: string, data: unknown) => void jobs.push({ name, data }) };

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let settings: typeof import("../lib/settings");
let keys: typeof import("../lib/social/keys");
let services: typeof import("../lib/services");
let compose: typeof import("../lib/posts/compose");
let guard: typeof import("../lib/posts/guard-server");
let bulk: typeof import("../lib/posts/bulk-server");
let dup: typeof import("../lib/posts/duplicate");
let handlers: typeof import("../lib/queue/handlers");
let insights: typeof import("../lib/insights/post");
let reconcile: typeof import("../lib/posts/reconcile");
let sync: typeof import("../lib/analytics/sync");
let HttpError: typeof import("../lib/http").HttpError;
const realFetch = globalThis.fetch;
const fetched: string[] = [];

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  ({ HttpError } = await import("../lib/http"));
  settings = await import("../lib/settings");
  keys = await import("../lib/social/keys");
  services = await import("../lib/services");
  compose = await import("../lib/posts/compose");
  guard = await import("../lib/posts/guard-server");
  bulk = await import("../lib/posts/bulk-server");
  dup = await import("../lib/posts/duplicate");
  handlers = await import("../lib/queue/handlers");
  insights = await import("../lib/insights/post");
  reconcile = await import("../lib/posts/reconcile");
  sync = await import("../lib/analytics/sync");
}, 60_000);
beforeEach(() => {
  jobs = [];
  calls.length = 0;
  fetched.length = 0;
  g.__r1426Fake = true;
  // Any real Bluesky or Telegram call would land here: the switch must stop them before this.
  globalThis.fetch = (async (input: unknown) => (fetched.push(String(input)), new Response("{}", { status: 500 }))) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});
afterAll(async () => {
  g.__r1426Fake = false;
  delete g.__queueBackend;
  await switches(false, false);
});

async function switches(b: boolean, t: boolean) {
  await settings.saveConfig("platforms", { bluesky: { on: b }, telegram: { on: t } } as never);
  keys.__setKeys(await keys.loadKeys());
}

let n = 0;
const tag = () => `${Date.now()}-${++n}`;
/** A studio. `superAdmin`: an active super admin's console login is this studio's proven email. */
async function owner(opts: { superAdmin?: boolean } = {}) {
  const t = tag();
  const email = `r1426s-${t}@example.test`;
  const user = await db.user.create({ data: { name: `S${t}`, email, passwordHash: "x", ...(opts.superAdmin ? { emailVerifiedAt: new Date(), emailVerifiedFor: email } : {}) } });
  if (opts.superAdmin) await db.adminUser.create({ data: { login: email, name: "Root", role: "super", passwordHash: "x" } });
  return user;
}
const session = (u: { id: string; createdAt: Date }) => ({ ...u, role: "owner", joinedAt: u.createdAt, actor: null, scope: null }) as never;

async function account(userId: string, platform: Platform, extra: Record<string, unknown> = {}) {
  return db.socialAccount.create({ data: { userId, platform, platformUserId: `real-${platform}-${tag()}`, username: "u", accessToken: encrypt("tok"), status: "connected", ...extra } });
}
const SEVEN: Platform[] = ["instagram", "youtube", "tiktok", "threads", "facebook", "linkedin", "bluesky"];
async function videoPost(userId: string, platforms: Platform[], status = "draft") {
  const media = await db.media.create({ data: { userId, originalFilename: "a.mp4", storageKey: `k/${tag()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  const post = await db.post.create({ data: { userId, mediaId: media.id, status } });
  const targets = [];
  for (const platform of platforms) {
    const a = await account(userId, platform);
    targets.push(await db.postTarget.create({ data: { postId: post.id, platform, socialAccountId: a.id, caption: "hi" } }));
  }
  return { media, post, targets };
}
/** Runs every captured job, including the ones the jobs add, the way the worker would. */
async function drain() {
  for (let i = 0; i < 200 && jobs.length; i++) {
    const j = jobs.shift()!;
    await handlers.runJob(j.name as never, j.data);
  }
}
async function refusal(p: Promise<unknown>) {
  const e = await p.then(() => null, (x) => x);
  expect(e).toBeInstanceOf(HttpError);
  return e as InstanceType<typeof HttpError>;
}
const target = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });

describe("R1426 switch: booking is refused before anything is written", () => {
  test("save: a draft with a Bluesky or Telegram place is refused while off, nothing is created", async () => {
    await switches(false, false);
    const u = await owner();
    for (const platform of ["bluesky", "telegram"] as const) {
      const e = await refusal(compose.savePost(session(u), { format: "text", targets: [{ platform: "threads", caption: "hello" }, { platform, caption: "hello" }] }));
      expect(e.status).toBe(403);
      expect(e.code).toBe("PLATFORM_OFF");
      expect(e.extra).toEqual({ platform });
      expect(e.message).toBe(`${platform === "bluesky" ? "Bluesky" : "Telegram"} isn't open on Outlly yet.`);
    }
    expect(await db.post.count({ where: { userId: u.id } })).toBe(0);
    // Without them the same save goes through.
    const ok = await compose.savePost(session(u), { format: "text", targets: [{ platform: "threads", caption: "hello" }] });
    expect(ok.post.id).toBeTruthy();
  });

  test("save: switched on, or the owner is a super admin, the same draft saves", async () => {
    await switches(false, false);
    const boss = await owner({ superAdmin: true });
    const a = await compose.savePost(session(boss), { format: "text", targets: [{ platform: "bluesky", caption: "hello" }] });
    expect(a.post.id).toBeTruthy();
    await switches(true, false);
    const u = await owner();
    const b = await compose.savePost(session(u), { format: "text", targets: [{ platform: "bluesky", caption: "hello" }] });
    expect(b.post.id).toBeTruthy();
    await expect(compose.savePost(session(u), { format: "text", targets: [{ platform: "telegram", caption: "hello" }] })).rejects.toThrow("Telegram isn't open on Outlly yet.");
  });

  test("a super admin's login must be the owner's PROVEN email, and only an active super counts", async () => {
    await switches(false, false);
    const t = tag();
    const email = `r1426s-unproven-${t}@example.test`;
    const unproven = await db.user.create({ data: { name: "U", email, passwordHash: "x" } });
    await db.adminUser.create({ data: { login: email, name: "Root", role: "super", passwordHash: "x" } });
    expect(await keys.credentialPlatformUsable("bluesky", unproven.id)).toBe(false);
    const sEmail = `r1426s-support-${t}@example.test`;
    const support = await db.user.create({ data: { name: "S", email: sEmail, passwordHash: "x", emailVerifiedAt: new Date(), emailVerifiedFor: sEmail } });
    await db.adminUser.create({ data: { login: sEmail, name: "Help", role: "support", passwordHash: "x" } });
    expect(await keys.credentialPlatformUsable("bluesky", support.id)).toBe(false);
    expect(await keys.credentialPlatformUsable("bluesky", null)).toBe(false);
    expect(await keys.credentialPlatformUsable("instagram", null)).toBe(true);
  });

  test("schedule, send now, reschedule, duplicate and bulk refuse while off and leave the post as it was", async () => {
    await switches(false, false);
    const u = await owner();
    const f = await videoPost(u.id, ["threads", "telegram"]);
    const at = new Date(Date.now() + 3600_000);
    const was = JSON.stringify((await db.postTarget.findMany({ where: { postId: f.post.id }, orderBy: { id: "asc" } })).map((t) => [t.platformStatus, t.socialAccountId, t.updatedAt.getTime()]));
    const paths: [string, () => Promise<unknown>][] = [
      ["schedule", () => compose.schedulePost(session(u), f.post.id, { mode: "schedule", scheduledAt: at.toISOString(), confirmed: true }, "smooth")],
      ["send now", () => compose.schedulePost(session(u), f.post.id, { mode: "now", confirmed: true }, "smooth")],
      ["launch", () => services.launchPost(u.id, f.post.id, "now", null, "smooth")],
      ["reschedule", () => guard.assertPostSchedulable(u.id, f.post.id, at)],
      ["duplicate", () => dup.duplicatePost(u.id, f.post.id)],
    ];
    for (const [name, run] of paths) expect([name, (await refusal(run())).code]).toEqual([name, "PLATFORM_OFF"]);
    const after = await db.post.findUniqueOrThrow({ where: { id: f.post.id }, include: { targets: true } });
    expect(after.status).toBe("draft");
    expect(after.scheduledAt).toBeNull();
    expect(after.launchedAt).toBeNull();
    expect(JSON.stringify([...after.targets].sort((a, b) => (a.id < b.id ? -1 : 1)).map((t) => [t.platformStatus, t.socialAccountId, t.updatedAt.getTime()]))).toBe(was);
    expect(await db.post.count({ where: { userId: u.id } })).toBe(1);
    expect(jobs.length).toBe(0);

    const before = await db.post.count({ where: { userId: u.id } });
    const e = await refusal(bulk.bookBatch(u.id, { platforms: ["threads", "telegram"], items: [{ mediaId: f.media.id, scheduledAt: at.toISOString() }] }));
    expect(e.code).toBe("PLATFORM_OFF");
    expect(await db.post.count({ where: { userId: u.id } })).toBe(before);
  });

  test("switched on, the same post books", async () => {
    await switches(false, true);
    const u = await owner();
    const f = await videoPost(u.id, ["threads", "telegram"]);
    await compose.schedulePost(session(u), f.post.id, { mode: "schedule", scheduledAt: new Date(Date.now() + 3600_000).toISOString(), confirmed: true }, "smooth");
    expect((await db.post.findUniqueOrThrow({ where: { id: f.post.id } })).status).toBe("scheduled");
    const copy = await dup.duplicatePost(u.id, f.post.id);
    expect(copy.id).not.toBe(f.post.id);
  });
});

describe("R1426 switch: the publish worker", () => {
  test("a seven-platform post with one Bluesky place while off: Bluesky fails with words and no call, the six others go out", async () => {
    await switches(true, false);
    const u = await owner();
    const f = await videoPost(u.id, SEVEN);
    await services.launchPost(u.id, f.post.id, "now", null, "smooth");
    // An admin switches Bluesky off after the creator pressed send.
    await switches(false, false);
    await drain();
    const rows = await db.postTarget.findMany({ where: { postId: f.post.id } });
    const sky = rows.find((r) => r.platform === "bluesky")!;
    expect(sky.platformStatus).toBe("failed");
    // Pass 3: its own code, so every screen can say "switched off" (not "something got in the way") and offer no Reconnect.
    expect(sky.errorCode).toBe("PLATFORM_OFF");
    expect(sky.errorMessage).toBe("Bluesky is switched off on Outlly right now, so this post was not sent there. Nothing else in the post is affected.");
    expect(sky.attempts).toBe(0);
    expect(calls.filter((c) => c.platform === "bluesky")).toEqual([]);
    expect(fetched).toEqual([]);
    for (const r of rows.filter((r) => r.platform !== "bluesky")) expect(r.platformStatus).toBe("published");
    expect((await db.post.findUniqueOrThrow({ where: { id: f.post.id } })).status).toBe("partial");
    // Not retryable: nothing waits in the queue for it, and the account was not touched.
    expect(jobs.length).toBe(0);
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: sky.socialAccountId! } })).status).toBe("connected");
    // B: the context a publisher gets carries the destination's id (Bluesky's record key is seeded from it).
    for (const c of calls) expect(rows.find((r) => r.platform === c.platform)!.id).toBe(c.targetId!);
  });

  test("retry while off is refused; switched back on, the creator's Retry sends it", async () => {
    await switches(true, true);
    const u = await owner();
    const f = await videoPost(u.id, ["threads", "telegram"]);
    await services.launchPost(u.id, f.post.id, "now", null, "smooth");
    await switches(false, false);
    await drain();
    const tg = f.targets.find((t) => t.platform === "telegram")!;
    expect((await target(tg.id)).platformStatus).toBe("failed");
    expect((await refusal(services.retryTarget(u.id, tg.id))).code).toBe("PLATFORM_OFF");
    expect((await target(tg.id)).platformStatus).toBe("failed");
    await switches(false, true);
    await services.retryTarget(u.id, tg.id);
    await drain();
    const back = await target(tg.id);
    expect(back.platformStatus).toBe("published");
    expect(back.errorMessage).toBeNull();
    expect(calls.filter((c) => c.platform === "telegram").map((c) => c.step)).toEqual(["upload", "publish"]);
    expect((await db.post.findUniqueOrThrow({ where: { id: f.post.id } })).status).toBe("published");
  });

  test("a scheduled post that comes due while off: the switched-off place fails, the rest go out", async () => {
    await switches(true, false);
    const u = await owner();
    const f = await videoPost(u.id, ["facebook", "bluesky"]);
    await services.launchPost(u.id, f.post.id, "schedule", new Date(Date.now() + 120_000), "smooth");
    await db.post.update({ where: { id: f.post.id }, data: { scheduledAt: new Date(Date.now() - 1000) } });
    await switches(false, false);
    jobs = [{ name: "SCHEDULED_POST", data: { postId: f.post.id } }];
    await drain();
    const rows = await db.postTarget.findMany({ where: { postId: f.post.id } });
    expect(rows.find((r) => r.platform === "bluesky")!.platformStatus).toBe("failed");
    expect(rows.find((r) => r.platform === "facebook")!.platformStatus).toBe("published");
  });

  test("once a publish was asked, switching off says to check the profile, never 'not sent'", async () => {
    await switches(true, false);
    const u = await owner();
    const f = await videoPost(u.id, ["bluesky"], "publishing");
    await db.postTarget.update({ where: { id: f.targets[0].id }, data: { platformStatus: "processing", uploadRef: "ref", publishRequestedAt: new Date() } });
    await switches(false, false);
    await handlers.runJob("SOCIAL_STATUS_CHECK", { targetId: f.targets[0].id, platform: "bluesky", simulate: "smooth", poll: 0 });
    const t = await target(f.targets[0].id);
    expect(t.platformStatus).toBe("failed");
    expect(t.errorMessage).toBe("Bluesky didn't confirm the post. Check your profile before you send it again.");
    // It may be out, so it is not PLATFORM_OFF ("not sent").
    expect(t.errorCode).toBe("UNKNOWN");
    expect(calls).toEqual([]);
  });

  test("a super admin's own post publishes while off", async () => {
    await switches(false, false);
    const boss = await owner({ superAdmin: true });
    const f = await videoPost(boss.id, ["threads", "bluesky"]);
    await services.launchPost(boss.id, f.post.id, "now", null, "smooth");
    await drain();
    for (const t of f.targets) expect((await target(t.id)).platformStatus).toBe("published");
    expect(calls.filter((c) => c.platform === "bluesky").map((c) => c.step)).toEqual(["upload", "publish"]);
  });
});

describe("R1426 switch: reads skip the account quietly", () => {
  async function livePost(userId: string, platform: Platform) {
    const f = await videoPost(userId, [platform], "published");
    await db.postTarget.update({ where: { id: f.targets[0].id }, data: { platformStatus: "published", platformPostId: "at://did:plc:x/app.bsky.feed.post/abc", publishedAt: new Date() } });
    return f;
  }

  test("insights, reconcile and the background sync ask nothing and write no error", async () => {
    await switches(false, false);
    const u = await owner();
    const f = await livePost(u.id, "bluesky");
    const row = await db.postTarget.findUniqueOrThrow({ where: { id: f.targets[0].id }, include: { socialAccount: true } });
    const ins = await insights.targetInsights(row);
    expect(ins.status).toBe("unavailable");
    expect(ins.code).toBeUndefined();
    const r = await reconcile.reconcilePost(u.id, f.post.id);
    expect(r.errors).toBe(0);
    expect(r.results.map((x) => x.outcome)).toEqual(["unsupported"]);
    const rep = await sync.syncMetrics({ accountIds: [row.socialAccountId!], force: true });
    expect(rep.accounts).toBe(0);
    const after = await target(f.targets[0].id);
    expect(after.lastSyncError).toBeNull();
    expect(after.verifyState).toBeNull();
    expect(fetched).toEqual([]);
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: row.socialAccountId! } })).status).toBe("connected");
  });

  test("insights: switched on, the platform is asked again", async () => {
    await switches(true, false);
    const u = await owner();
    const f = await livePost(u.id, "bluesky");
    const row = await db.postTarget.findUniqueOrThrow({ where: { id: f.targets[0].id }, include: { socialAccount: true } });
    const ins = await insights.targetInsights(row);
    expect(ins.message ?? "").not.toContain("switched off");
    expect(fetched.length).toBeGreaterThan(0);
  });

  test("token refresh: off leaves the account alone, on refreshes it", async () => {
    await switches(false, false);
    const u = await owner();
    const a = await account(u.id, "bluesky", { refreshToken: encrypt("r"), tokenExpiresAt: new Date(Date.now() + 60_000) });
    await handlers.runJob("TOKEN_REFRESH", { accountId: a.id });
    expect(calls).toEqual([]);
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("connected");
    await switches(true, false);
    await handlers.runJob("TOKEN_REFRESH", { accountId: a.id });
    expect(calls.map((c) => c.step)).toEqual(["refresh"]);
  });
});
