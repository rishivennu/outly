/**
 * Pass 3: an Outlly app that predates Bluesky and Telegram saves only the destinations it knows. Its save of an
 * existing post keeps those targets as stored (row, words, account); the web, the v1 API and a newer app still
 * send the whole list. Studio saves go through the real route, so the x-outlly-client header is what decides.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import * as realRegistry from "../lib/social/registry";
import type { PublishContext, RemoteState, SocialPublisher } from "../lib/social/types";
import type { Platform } from "../lib/domain";

const jar: Map<string, { value: string; opts: Record<string, unknown> }> = ((globalThis as { __testCookieJar?: Map<string, { value: string; opts: Record<string, unknown> }> }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const g = globalThis as unknown as { __nkUser?: unknown; __nkFake?: boolean; __queueBackend?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__nkUser !== undefined ? g.__nkUser : realGetCurrentUser()) }));

const calls: { platform: string; step: string }[] = [];
const contexts: PublishContext[] = [];
const fake = (platform: Platform) =>
  ({
    platform,
    connect: async () => ({ url: "", state: "" }),
    completeConnect: async () => { throw new Error("n/a"); },
    refreshToken: async () => ({ accessToken: "fresh", expiresAt: new Date(Date.now() + 3600_000) }),
    validateMedia: () => [],
    upload: async (ctx: PublishContext) => (contexts.push(ctx), calls.push({ platform, step: "upload" }), `ref-${platform}-${ctx.targetId}`),
    publish: async (ctx: PublishContext): Promise<RemoteState> => (calls.push({ platform, step: "publish" }), { state: "published", platformPostId: `live-${platform}-${ctx.targetId}` }),
    getStatus: async (): Promise<RemoteState> => ({ state: "published", platformPostId: "live" }),
    delete: async () => {},
  }) as unknown as SocialPublisher;
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({
  ...realRegistry,
  publisherForAccount: (p: Platform, a: { platformUserId: string }) => (g.__nkFake ? fake(p) : realFor(p, a)),
}));

let jobs: { name: string; data: any }[] = [];
let previousBackend: unknown;
let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let settings: typeof import("../lib/settings");
let keys: typeof import("../lib/social/keys");
let services: typeof import("../lib/services");
let compose: typeof import("../lib/posts/compose");
let handlers: typeof import("../lib/queue/handlers");
let domain: typeof import("../lib/domain");
let postsRoute: typeof import("../app/api/posts/route");

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: unknown) => void jobs.push({ name, data }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  settings = await import("../lib/settings");
  keys = await import("../lib/social/keys");
  services = await import("../lib/services");
  compose = await import("../lib/posts/compose");
  handlers = await import("../lib/queue/handlers");
  domain = await import("../lib/domain");
  postsRoute = await import("../app/api/posts/route");
}, 60_000);
beforeEach(async () => {
  jobs = [];
  calls.length = 0;
  contexts.length = 0;
  g.__nkFake = true;
  await switches(true, true);
});
afterAll(async () => {
  await switches(false, false);
  delete g.__nkUser;
  g.__nkFake = false;
  g.__queueBackend = previousBackend;
});

async function switches(b: boolean, t: boolean) {
  await settings.saveConfig("platforms", { bluesky: { on: b }, telegram: { on: t } } as never);
  keys.__setKeys(await keys.loadKeys());
}

let n = 0;
const tag = () => `${Date.now()}-${++n}`;
const OLD_APP = "android/3.16.2+36";

/** A creator with a video draft on Instagram, Bluesky and Telegram, each pinned to its own account. */
async function draft() {
  const t = tag();
  const user = await db.user.create({ data: { name: `N${t}`, email: `r1426n-${t}@example.test`, passwordHash: "x" } });
  g.__nkUser = { ...user, role: "owner", joinedAt: user.createdAt, actor: null, scope: null };
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `k/${t}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, title: "Launch day" } });
  for (const platform of ["instagram", "bluesky", "telegram"] as const) {
    const a = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `real-${platform}-${t}`, username: "u", accessToken: encrypt("tok"), status: "connected" } });
    await db.postTarget.create({ data: { postId: post.id, platform, socialAccountId: a.id, caption: `${platform} words`, hashtags: platform === "bluesky" ? "#sky" : null } });
  }
  return { user, media, post: await db.post.findUniqueOrThrow({ where: { id: post.id } }) };
}

const save = (body: object, client?: string) =>
  postsRoute.POST(
    new NextRequest("http://localhost/api/posts", { method: "POST", body: JSON.stringify(body), headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json", ...(client ? { "x-outlly-client": client } : {}) } }),
    { params: {} } as never,
  );
const igOnly = (d: Awaited<ReturnType<typeof draft>>, caption = "new words", extra: object = {}) => ({ postId: d.post.id, mediaId: d.media.id, title: "Launch day", targets: [{ platform: "instagram", caption }], ...extra });
const rows = (postId: string) => db.postTarget.findMany({ where: { postId }, orderBy: { platform: "asc" } });
const credentialRows = async (postId: string) => (await rows(postId)).filter((r) => r.platform === "bluesky" || r.platform === "telegram");

describe("Pass 3: an older app's save keeps Bluesky and Telegram", () => {
  test("the version constant is null today, so every app version counts as older", () => {
    expect(domain.CREDENTIAL_PLATFORMS_APP_VERSION).toBeNull();
    expect(domain.appSendsCredentialPlatforms("99.0.0")).toBe(false);
    expect(domain.appSendsCredentialPlatforms("3.17.0", "3.17.0")).toBe(true);
    expect(domain.appSendsCredentialPlatforms("3.17.1", "3.17.0")).toBe(true);
    expect(domain.appSendsCredentialPlatforms("3.16.9", "3.17.0")).toBe(false);
    expect(domain.appSendsCredentialPlatforms("10.0.0", "9.9.9")).toBe(true);
  });

  test("old app save keeps both targets byte for byte, and updates what it sent", async () => {
    const d = await draft();
    const before = await credentialRows(d.post.id);
    const res = await save(igOnly(d), OLD_APP);
    expect(res.status).toBe(200);
    expect(await credentialRows(d.post.id)).toEqual(before);
    expect((await rows(d.post.id)).find((r) => r.platform === "instagram")!.caption).toBe("new words");
    // The answer carries the kept targets too; the app reads platforms it knows and skips the rest.
    const body = (await res.json()) as { post: { targets: { platform: string }[] } };
    expect(body.post.targets.map((t) => t.platform).sort()).toEqual(["bluesky", "instagram", "telegram"]);
  });

  test("web save without them removes them", async () => {
    const d = await draft();
    expect((await save(igOnly(d))).status).toBe(200);
    expect((await rows(d.post.id)).map((r) => r.platform)).toEqual(["instagram"]);
  });

  test("v1 API save (no options: the request is the whole list) removes them", async () => {
    const d = await draft();
    await compose.savePost(g.__nkUser as never, igOnly(d));
    expect((await rows(d.post.id)).map((r) => r.platform)).toEqual(["instagram"]);
    // The v1 route passes no third argument to savePost.
    const src = await Bun.file(new URL("../app/api/v1/posts/route.ts", import.meta.url)).text();
    expect(src).toContain("savePost(user, { ...draft, clientKey })");
  });

  test("a new post from the app has only what it sent", async () => {
    const d = await draft();
    const res = await save({ mediaId: d.media.id, title: "Fresh", targets: [{ platform: "instagram", caption: "hi" }] }, OLD_APP);
    expect(res.status).toBe(200);
    const id = ((await res.json()) as { post: { id: string } }).post.id;
    expect((await rows(id)).map((r) => r.platform)).toEqual(["instagram"]);
  });

  test("an app at or past the constant's version replaces the list normally", async () => {
    const d = await draft();
    await compose.savePost(g.__nkUser as never, igOnly(d), { native: { version: "3.17.0" }, credentialSince: "3.17.0" });
    expect((await rows(d.post.id)).map((r) => r.platform)).toEqual(["instagram"]);
    const e = await draft();
    await compose.savePost(g.__nkUser as never, igOnly(e), { native: { version: "3.16.2" }, credentialSince: "3.17.0" });
    expect((await rows(e.post.id)).map((r) => r.platform)).toEqual(["bluesky", "instagram", "telegram"]);
  });

  test("kept targets alone cause no draft_conflict and no edit", async () => {
    const d = await draft();
    const base = new Date(d.post.updatedAt.getTime() - 60_000).toISOString();
    const res = await save(igOnly(d, "instagram words", { baseUpdatedAt: base }), OLD_APP);
    expect(res.status).toBe(200);
    // The same words as stored: not an edit (recordEdit stamps editedAt).
    expect((await db.post.findUniqueOrThrow({ where: { id: d.post.id } })).editedAt).toBeNull();
    // A real difference on a target it sent is still a conflict.
    const clash = await save(igOnly(d, "other words", { baseUpdatedAt: new Date((await db.post.findUniqueOrThrow({ where: { id: d.post.id } })).updatedAt.getTime() - 60_000).toISOString() }), OLD_APP);
    expect(clash.status).toBe(409);
    expect(((await clash.json()) as { code?: string }).code).toBe("draft_conflict");
  });

  test("switched off: the app's save of words works and keeps them", async () => {
    const d = await draft();
    const before = await credentialRows(d.post.id);
    await switches(false, false);
    const res = await save(igOnly(d), OLD_APP);
    expect(res.status).toBe(200);
    expect(await credentialRows(d.post.id)).toEqual(before);
    // The web, sending them, is still refused while off.
    const web = await save({ ...igOnly(d), targets: [{ platform: "instagram", caption: "x" }, { platform: "bluesky", caption: "x" }] });
    expect(web.status).toBe(403);
  });

  test("launched after an old app save, the kept targets go out on their pinned accounts", async () => {
    const d = await draft();
    const before = await credentialRows(d.post.id);
    expect((await save(igOnly(d), OLD_APP)).status).toBe(200);
    await services.launchPost(d.user.id, d.post.id, "now", null, "smooth");
    for (let i = 0; i < 200 && jobs.length; i++) {
      const j = jobs.shift()!;
      await handlers.runJob(j.name as never, j.data);
    }
    const after = await rows(d.post.id);
    for (const r of after) expect(r.platformStatus).toBe("published");
    for (const b of before) expect(after.find((r) => r.platform === b.platform)!.socialAccountId).toBe(b.socialAccountId);
    expect(calls.filter((c) => c.step === "publish").map((c) => c.platform).sort()).toEqual(["bluesky", "instagram", "telegram"]);
  });

  test("the worker hands the Bluesky publisher heldElsewhere: true only for a uri another Bluesky target holds", async () => {
    const d = await draft();
    // Another post of the same studio (Pass 4: only the studio's own targets count).
    const other = await db.post.create({ data: { userId: d.user.id, mediaId: d.media.id } });
    const acc = (await rows(d.post.id)).filter((r) => r.platform !== "instagram");
    const uri = `at://did:plc:held/app.bsky.feed.post/${tag()}`;
    await db.postTarget.create({ data: { postId: other.id, platform: "bluesky", socialAccountId: acc.find((r) => r.platform === "bluesky")!.socialAccountId, platformPostId: uri } });
    // The same id on another platform's target is not a Bluesky record.
    const tg = `at://did:plc:tg/app.bsky.feed.post/${tag()}`;
    await db.postTarget.create({ data: { postId: other.id, platform: "telegram", socialAccountId: acc.find((r) => r.platform === "telegram")!.socialAccountId, platformPostId: tg } });
    await services.launchPost(d.user.id, d.post.id, "now", null, "smooth");
    for (let i = 0; i < 200 && jobs.length; i++) {
      const j = jobs.shift()!;
      await handlers.runJob(j.name as never, j.data);
    }
    const own = (await rows(d.post.id)).find((r) => r.platform === "bluesky")!;
    const ctx = contexts.find((c) => c.targetId === own.id)!;
    expect(typeof ctx.heldElsewhere).toBe("function");
    expect(await ctx.heldElsewhere!(uri)).toBe(true);
    expect(await ctx.heldElsewhere!(tg)).toBe(false);
    expect(await ctx.heldElsewhere!("at://did:plc:nobody/app.bsky.feed.post/none")).toBe(false);
    // Its own record is never "elsewhere".
    expect(own.platformPostId).toBeTruthy();
    expect(await ctx.heldElsewhere!(own.platformPostId!)).toBe(false);
  });

  test("heldElsewhere counts only this studio's targets, never another studio's with the same id", async () => {
    const mine = await draft();
    const theirs = await draft();
    const sameStudio = await db.post.create({ data: { userId: mine.user.id, mediaId: mine.media.id } });
    const shared = `at://did:plc:shared/app.bsky.feed.post/${tag()}`;
    await db.postTarget.updateMany({ where: { postId: theirs.post.id, platform: "bluesky" }, data: { platformPostId: shared } });
    const mineSky = (await rows(mine.post.id)).find((r) => r.platform === "bluesky")!;
    g.__nkUser = { ...mine.user, role: "owner", joinedAt: mine.user.createdAt, actor: null, scope: null };
    await services.launchPost(mine.user.id, mine.post.id, "now", null, "smooth");
    for (let i = 0; i < 200 && jobs.length; i++) {
      const j = jobs.shift()!;
      await handlers.runJob(j.name as never, j.data);
    }
    const ctx = contexts.find((c) => c.targetId === mineSky.id)!;
    expect(await ctx.heldElsewhere!(shared)).toBe(false);
    const ownShared = `at://did:plc:shared/app.bsky.feed.post/${tag()}`;
    await db.postTarget.create({ data: { postId: sameStudio.id, platform: "bluesky", socialAccountId: mineSky.socialAccountId, platformPostId: ownShared } });
    expect(await ctx.heldElsewhere!(ownShared)).toBe(true);
    await db.postTarget.updateMany({ where: { postId: theirs.post.id, platform: "bluesky" }, data: { platformPostId: ownShared } });
    expect(await ctx.heldElsewhere!(ownShared)).toBe(true);
  });
});
