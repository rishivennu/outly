/**
 * R1478 publishing pipeline: a post stuck "publishing" is recovered (relaunched once, or settled), a scheduled run
 * with nothing to send settles, a queue hiccup after the launch claim is not a 500, a retried launch with the same
 * Idempotency-Key replays its success, the tracker feed keeps stuck posts, and the idempotency sweep is throttled.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";

const jar = new Map<string, string>();
mock.module("next/headers", () => ({
  cookies: () => ({ get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined), getAll: () => [], has: (k: string) => jar.has(k), set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));
const g = globalThis as unknown as { __r1478User?: unknown; __queueBackend?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__r1478User !== undefined ? g.__r1478User : realGetCurrentUser()) }));

type Job = { name: string; data: any; opts?: { delayMs?: number; jobId?: string } };
let jobs: Job[] = [];
let failAdd: ((name: string, n: number) => boolean) | null = null;
let adds = 0;
let previousBackend: unknown;

let db: typeof import("../lib/db").db;
let h: typeof import("../lib/queue/handlers");
let encrypt: typeof import("../lib/crypto").encrypt;
let launch: typeof import("../app/api/posts/[id]/launch/route");
let sending: typeof import("../app/api/posts/sending/route");
let idem: typeof import("../lib/idempotency");

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = {
    add: async (name: string, data: unknown, opts?: Job["opts"]) => {
      adds++;
      if (failAdd?.(name, adds)) throw new Error("queue is down");
      jobs.push({ name, data, opts });
    },
  };
  ({ db } = await import("../lib/db"));
  h = await import("../lib/queue/handlers");
  ({ encrypt } = await import("../lib/crypto"));
  launch = await import("../app/api/posts/[id]/launch/route");
  sending = await import("../app/api/posts/sending/route");
  idem = await import("../lib/idempotency");
}, 60_000);
afterAll(() => {
  delete g.__r1478User;
  g.__queueBackend = previousBackend;
});

let n = 0;
async function creator(platforms: ("instagram" | "x" | "youtube")[] = ["instagram"]) {
  n++;
  const user = await db.user.create({ data: { name: "R1478", email: `r1478-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1478/${n}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  const accounts: Record<string, { id: string }> = {};
  for (const platform of platforms)
    accounts[platform] = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${n}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
  return { user, media, accounts };
}
async function stuckPost(targets: { platform: string; platformStatus: string }[], extra: Record<string, unknown> = {}) {
  const { user, media, accounts } = await creator(["instagram", "x", "youtube"]);
  const post = await db.post.create({
    data: { userId: user.id, mediaId: media.id, title: "Stuck", status: "publishing", ...extra, targets: { create: targets.map((t) => ({ ...t, socialAccountId: accounts[t.platform].id, caption: "hi" })) } },
    include: { targets: true },
  });
  return { user, post };
}
const postRow = (id: string) => db.post.findUniqueOrThrow({ where: { id }, include: { targets: true } });
const LATER = () => Date.now() + 20 * 60_000; // the sweep "runs" 20 minutes from now
const PAST = () => new Date(Date.now() - 60 * 60_000);
const req = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json", ...headers } });
const ctx = (id: string) => ({ params: { id } });
const signIn = (user: { id: string; createdAt: Date }) => (g.__r1478User = { ...user, role: "owner", joinedAt: user.createdAt, actor: null, scope: null });

describe("a post stuck publishing is recovered by the sweeper", () => {
  test("pending destinations of a past-due post go back to the scheduler once, then out through scheduledPost", async () => {
    const { post } = await stuckPost([{ platform: "instagram", platformStatus: "pending" }, { platform: "x", platformStatus: "published" }], { scheduledAt: PAST() });
    await h.recoverStuckPosts(LATER());
    const after = await postRow(post.id);
    expect(after.status).toBe("scheduled");
    expect(after.targets.find((t) => t.platform === "x")!.platformStatus).toBe("published");
    expect((await db.setting.findUnique({ where: { key: `relaunch:${post.id}` } }))?.value).toBe(post.scheduledAt!.toISOString());

    jobs = [];
    await h.sweepDuePosts();
    expect(jobs.some((j) => j.name === "SCHEDULED_POST" && j.data.postId === post.id)).toBe(true);
    await h.runJob("SCHEDULED_POST", { postId: post.id });
    const sent = await postRow(post.id);
    expect(sent.status).toBe("publishing");
    expect(sent.targets.find((t) => t.platform === "instagram")!.platformStatus).toBe("queued");
    // Only the pending destination is sent again; the live one is never queued.
    const live = sent.targets.find((t) => t.platform === "x")!;
    expect(jobs.filter((j) => j.name === "SOCIAL_UPLOAD").map((j) => j.data.targetId)).toEqual([sent.targets.find((t) => t.platform === "instagram")!.id]);
    expect(live.platformStatus).toBe("published");
  });

  test("the same booked time dying a second time fails the pending destinations instead of looping", async () => {
    const { post } = await stuckPost([{ platform: "instagram", platformStatus: "pending" }], { scheduledAt: PAST() });
    await h.recoverStuckPosts(LATER());
    expect((await postRow(post.id)).status).toBe("scheduled");
    await db.post.update({ where: { id: post.id }, data: { status: "publishing" } }); // the relaunch died after its claim
    await h.recoverStuckPosts(LATER());
    const after = await postRow(post.id);
    expect(after.status).toBe("failed");
    expect(after.targets[0].platformStatus).toBe("failed");
    expect(after.targets[0].errorCode).toBe("UNKNOWN");
    expect(after.targets[0].errorMessage).toContain("Nothing went out");
  });

  test("a send-now that died before queueing fails its pending destinations; a live one stays live (partial)", async () => {
    const { post } = await stuckPost([{ platform: "instagram", platformStatus: "pending" }, { platform: "x", platformStatus: "published" }], { scheduledAt: null });
    await h.recoverStuckPosts(LATER());
    const after = await postRow(post.id);
    expect(after.status).toBe("partial");
    expect(after.targets.find((t) => t.platform === "x")!.platformStatus).toBe("published");
    expect(after.targets.find((t) => t.platform === "instagram")!.platformStatus).toBe("failed");
  });

  test("nothing pending: the post is settled from its destinations", async () => {
    const a = await stuckPost([{ platform: "instagram", platformStatus: "published" }]);
    const b = await stuckPost([{ platform: "instagram", platformStatus: "failed" }]);
    await h.recoverStuckPosts(LATER());
    expect((await postRow(a.post.id)).status).toBe("published");
    expect((await postRow(b.post.id)).status).toBe("failed");
  });

  test("a post with a destination still in flight, or one that moved recently, is left alone", async () => {
    const busy = await stuckPost([{ platform: "instagram", platformStatus: "pending" }, { platform: "x", platformStatus: "uploading" }], { scheduledAt: PAST() });
    const fresh = await stuckPost([{ platform: "instagram", platformStatus: "pending" }], { scheduledAt: PAST() });
    await h.recoverStuckPosts(Date.now());
    expect((await postRow(fresh.post.id)).status).toBe("publishing"); // claimed under STUCK_POST_MS ago: still its run's
    await h.recoverStuckPosts(LATER());
    expect((await postRow(busy.post.id)).status).toBe("publishing");
    expect((await postRow(busy.post.id)).targets.find((t) => t.platform === "instagram")!.platformStatus).toBe("pending");
  });

  test("two sweepers at once act once", async () => {
    const { post } = await stuckPost([{ platform: "instagram", platformStatus: "pending" }], { scheduledAt: PAST() });
    const at = LATER();
    await Promise.all([h.recoverStuckPosts(at), h.recoverStuckPosts(at)]);
    const after = await postRow(post.id);
    // Had both acted, the second would have seen the relaunch mark and failed the destination.
    expect(after.status).toBe("scheduled");
    expect(after.targets[0].platformStatus).toBe("pending");
  });

  test("review fix: one post that throws is logged, the other stuck posts are still recovered, the sweep goes on", async () => {
    const bad = await stuckPost([{ platform: "instagram", platformStatus: "pending" }], { scheduledAt: PAST() });
    const good = await stuckPost([{ platform: "instagram", platformStatus: "published" }]);
    const setting = db.setting as unknown as { upsert: (...a: unknown[]) => Promise<unknown> };
    const realUpsert = setting.upsert;
    setting.upsert = async (...a: unknown[]) => {
      if ((a[0] as { where: { key: string } }).where.key === `relaunch:${bad.post.id}`) throw new Error("db hiccup (test)");
      return realUpsert.apply(db.setting, a);
    };
    const quiet = console.error;
    const logged: unknown[][] = [];
    console.error = (...a: unknown[]) => void logged.push(a);
    try {
      await h.recoverStuckPosts(LATER());
      expect((await postRow(good.post.id)).status).toBe("published");
      expect(logged.some((l) => String(l[0]).includes(`stuck post ${bad.post.id}`))).toBe(true);
      // Even a failure of the whole step leaves requeueStuckTargets answering.
      const findMany = db.post.findMany;
      (db.post as unknown as { findMany: unknown }).findMany = async () => {
        throw new Error("db down (test)");
      };
      try {
        expect(typeof (await h.requeueStuckTargets(120_000, LATER()))).toBe("number");
      } finally {
        (db.post as unknown as { findMany: unknown }).findMany = findMany;
      }
      expect(logged.some((l) => l[0] === "[sweep] stuck posts")).toBe(true);
    } finally {
      setting.upsert = realUpsert;
      console.error = quiet;
    }
  });

  test("requeueStuckTargets runs the post step too, and still returns only its own requeue count", async () => {
    const { post } = await stuckPost([{ platform: "instagram", platformStatus: "failed" }]);
    const r = await h.requeueStuckTargets(120_000, LATER());
    expect(typeof r).toBe("number");
    expect((await postRow(post.id)).status).toBe("failed");
  });
});

describe("scheduledPost with nothing left to send", () => {
  test("settles the post instead of leaving it publishing", async () => {
    const { post } = await stuckPost([{ platform: "instagram", platformStatus: "failed" }], { status: "scheduled", scheduledAt: PAST() });
    await db.postTarget.updateMany({ where: { postId: post.id }, data: { errorCode: "CANCELED" } });
    await h.runJob("SCHEDULED_POST", { postId: post.id });
    expect((await postRow(post.id)).status).toBe("failed");
  });
});

describe("launch", () => {
  test("a queue failure after the claim still answers 202; the destinations are queued for the sweeper", async () => {
    const { user, media, accounts } = await creator(["instagram", "x"]);
    signIn(user);
    const p = await db.post.create({ data: { userId: user.id, mediaId: media.id, title: "Go", targets: { create: [{ platform: "instagram", caption: "hi", socialAccountId: accounts.instagram.id }, { platform: "x", caption: "hi", socialAccountId: accounts.x.id }] } } });
    const start = adds;
    failAdd = (name, i) => name === "SOCIAL_UPLOAD" && i === start + 2;
    try {
      const r = await launch.POST(req("POST", `/api/posts/${p.id}/launch`, { mode: "now", confirmed: true }), ctx(p.id));
      expect(r.status).toBe(202);
    } finally {
      failAdd = null;
    }
    const after = await postRow(p.id);
    expect(after.status).toBe("publishing");
    expect(after.targets.every((t) => t.platformStatus === "queued")).toBe(true);
  });

  test("the same Idempotency-Key sent again replays the success instead of 'already on its way'", async () => {
    const { user, media, accounts } = await creator(["instagram"]);
    signIn(user);
    const p = await db.post.create({ data: { userId: user.id, mediaId: media.id, title: "Go", targets: { create: [{ platform: "instagram", caption: "hi", socialAccountId: accounts.instagram.id }] } } });
    const key = { "idempotency-key": crypto.randomUUID() };
    const first = await launch.POST(req("POST", `/api/posts/${p.id}/launch`, { mode: "now", confirmed: true }, key), ctx(p.id));
    expect(first.status).toBe(202);
    const again = await launch.POST(req("POST", `/api/posts/${p.id}/launch`, { mode: "now", confirmed: true }, key), ctx(p.id));
    expect(again.status).toBe(202);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    const fresh = await launch.POST(req("POST", `/api/posts/${p.id}/launch`, { mode: "now", confirmed: true }, { "idempotency-key": crypto.randomUUID() }), ctx(p.id));
    expect(fresh.status).toBe(409);
  });

  test("the posting screen sends a key per launch, kept for a resend of the same launch and dropped once answered", () => {
    const cw = readFileSync("components/create/CreateWorkspace.tsx", "utf8");
    expect(cw).toContain("keyForPayload(launchKey.current, JSON.stringify([id, body, story, hook, drafts]), newIdempotencyKey)");
    // review fix: leaving editing (publishing, scheduled) drops the key, so a later Stop + relaunch can't replay
    expect(cw).toContain('if (phase !== "edit") launchKey.current = null;');
    expect(cw).toContain('headers: { "idempotency-key": idem.key }');
    const after = cw.slice(cw.indexOf("launchKey.current = keyForPayload"));
    expect(after.indexOf("launchKey.current = null;")).toBeGreaterThan(0);
    expect(after.indexOf("launchKey.current = null;")).toBeLessThan(after.indexOf("} catch (e) {"));
  });
});

describe("the tracker feed keeps stuck posts", () => {
  test("a post publishing for over 6 hours comes back under `stuck`, flagged, and not in `posts`", async () => {
    const { user, post } = await stuckPost([{ platform: "instagram", platformStatus: "processing" }]);
    const moving = await db.post.create({ data: { userId: user.id, title: "Moving", status: "publishing", targets: { create: [{ platform: "x", platformStatus: "uploading" }] } } });
    await db.post.update({ where: { id: post.id }, data: { updatedAt: new Date(Date.now() - 7 * 3600_000) } });
    signIn(user);
    const r = await sending.GET(req("GET", "/api/posts/sending"), ctx(""));
    expect(r.status).toBe(200);
    const body = (await r.json()) as { posts: { id: string; stuck: boolean }[]; stuck: { id: string; stuck: boolean }[] };
    expect(body.posts.map((p) => p.id)).toEqual([moving.id]);
    expect(body.posts[0].stuck).toBe(false);
    expect(body.stuck.map((p) => p.id)).toEqual([post.id]);
    expect(body.stuck[0].stuck).toBe(true);
    const one = (await (await sending.GET(req("GET", `/api/posts/sending?id=${post.id}`), ctx(""))).json()) as typeof body;
    expect(one.posts[0].stuck).toBe(true);
    expect(one.stuck).toEqual([]);
  });

  test("another studio's stuck post never shows", async () => {
    const a = await stuckPost([{ platform: "instagram", platformStatus: "processing" }]);
    await db.post.update({ where: { id: a.post.id }, data: { updatedAt: new Date(Date.now() - 7 * 3600_000) } });
    const { user } = await creator();
    signIn(user);
    const body = (await (await sending.GET(req("GET", "/api/posts/sending"), ctx(""))).json()) as { posts: unknown[]; stuck: unknown[] };
    expect(body.stuck).toEqual([]);
  });

  test("Home's tracker says it calmly, with a way to the post and a Check again", () => {
    const sn = readFileSync("components/home/SendingNow.tsx", "utf8");
    expect(sn).toContain("This is taking longer than usual.");
    expect(sn).toContain("Check again");
    expect(sn).toContain("href={`/create?post=${p.id}`}");
    expect(sn).toContain("setStuck(r.stuck ?? [])");
    // the fast poll only follows posts that are moving
    expect(sn).toContain("const busy = (rows ?? []).some(");
  });
});

describe("idempotency store", () => {
  const keyed = (k: string) => new NextRequest("http://localhost/x", { method: "POST", headers: { "idempotency-key": k } });
  const ok = (c: { n: number }) => async () => {
    c.n++;
    return Response.json({ n: c.n }, { status: 201 });
  };
  test("an expired answer the sweep hasn't reached yet is not replayed", async () => {
    const c = { n: 0 };
    const k = crypto.randomUUID();
    await idem.idempotent(keyed(k), "r1478-u1", "launch", ok(c));
    await db.setting.update({ where: { key: `idem:r1478-u1:launch:${k}` }, data: { updatedAt: new Date(Date.now() - idem.IDEMPOTENCY_TTL_MS - 60_000) } });
    // The sweep ran on the first call this minute, so this one skips it; the expired row is still not an answer.
    const r = await idem.idempotent(keyed(k), "r1478-u1", "launch", ok(c));
    expect(r.headers.get("Idempotent-Replayed")).toBeNull();
    expect(c.n).toBe(2);
    const again = await idem.idempotent(keyed(k), "r1478-u1", "launch", ok(c));
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(c.n).toBe(2);
  });
  test("the sweep runs at most once a minute, not on every call", () => {
    const s = readFileSync("lib/idempotency.ts", "utf8");
    expect(s).toContain("if (now - lastSweep < SWEEP_EVERY_MS) return;");
    expect(s).toContain("const SWEEP_EVERY_MS = 60_000;");
  });
});

describe("the studio keeps its frame when a page throws", () => {
  test("app/(studio)/error.tsx offers Try again and Go home, and reports the error", () => {
    const s = readFileSync("app/(studio)/error.tsx", "utf8");
    expect(s.startsWith('"use client";')).toBe(true);
    expect(s).toContain("onClick={reset}");
    expect(s).toContain('<Link href="/home">Go home</Link>');
    expect(s).toContain("reportError(error)");
    expect(s).not.toContain("\u2014");
  });
});
