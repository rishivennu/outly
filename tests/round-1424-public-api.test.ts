/**
 * R1424: the public API (app/api/v1) and outgoing webhooks against the test database: API keys (hash only, constant
 * time verify, revoke), bearer-only auth, ownership and team-member reach, the paid-plan gate, validation and error
 * codes, Idempotency-Key, the signature header, the SSRF rules and the retry schedule.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";

const jar = new Map<string, string>();
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string) => void jar.set(k, v ?? ""),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const g = globalThis as unknown as { __r1424User?: unknown; __queueBackend?: unknown };
// The studio's signed-in person for route() (Settings routes). The API never asks for it: an API call runs as its key.
mock.module("../lib/auth", () => ({
  ...realAuth,
  getCurrentUser: async () => {
    const { apiPrincipal } = await import("../lib/api-principal");
    return apiPrincipal() ?? g.__r1424User ?? null;
  },
}));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let keys: typeof import("../lib/api-keys");
let hooks: typeof import("../lib/webhooks");
let core: typeof import("../lib/webhooks-core");
let net: typeof import("../lib/net/assert-public");
let handlers: typeof import("../lib/queue/handlers");
let v1Accounts: typeof import("../app/api/v1/accounts/route");
let v1Media: typeof import("../app/api/v1/media/route");
let v1Posts: typeof import("../app/api/v1/posts/route");
let v1Post: typeof import("../app/api/v1/posts/[id]/route");
let v1QueueNext: typeof import("../app/api/v1/queue/next/route");
let devKeys: typeof import("../app/api/developer/keys/route");
let devOverview: typeof import("../app/api/developer/route");
let devHooks: typeof import("../app/api/developer/webhooks/route");
let appPosts: typeof import("../app/api/posts/route");
let appLaunch: typeof import("../app/api/posts/[id]/launch/route");
let appCancel: typeof import("../app/api/posts/[id]/cancel/route");
let profiles: typeof import("../lib/profiles");
let principal: typeof import("../lib/api-principal");
let jobs: { name: string; data: Record<string, unknown>; opts?: { delayMs?: number } }[] = [];
let previousBackend: unknown;
let realLookup: (h: string) => Promise<{ address: string }[]>;
let realFetch: (url: string, init: RequestInit) => Promise<Response>;
const DNS: Record<string, string[]> = {
  "hooks.example.com": ["93.184.216.34"],
  "sneaky.example.com": ["10.0.0.5"],
  "meta.example.com": ["169.254.169.254"],
  "mixed.example.com": ["93.184.216.34", "10.0.0.7"],
  "mapped.example.com": ["::ffff:127.0.0.1"],
  "ula.example.com": ["fd00::1"],
  "v6.example.com": ["2606:4700:4700::1111"],
};

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: Record<string, unknown>, opts?: { delayMs?: number }) => void jobs.push({ name, data, opts }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  keys = await import("../lib/api-keys");
  hooks = await import("../lib/webhooks");
  core = await import("../lib/webhooks-core");
  net = await import("../lib/net/assert-public");
  handlers = await import("../lib/queue/handlers");
  v1Accounts = await import("../app/api/v1/accounts/route");
  v1Media = await import("../app/api/v1/media/route");
  v1Posts = await import("../app/api/v1/posts/route");
  v1Post = await import("../app/api/v1/posts/[id]/route");
  v1QueueNext = await import("../app/api/v1/queue/next/route");
  devKeys = await import("../app/api/developer/keys/route");
  devOverview = await import("../app/api/developer/route");
  devHooks = await import("../app/api/developer/webhooks/route");
  appPosts = await import("../app/api/posts/route");
  appLaunch = await import("../app/api/posts/[id]/launch/route");
  appCancel = await import("../app/api/posts/[id]/cancel/route");
  profiles = await import("../lib/profiles");
  principal = await import("../lib/api-principal");
  realLookup = net.resolver.lookup;
  net.resolver.lookup = async (h: string) => (DNS[h] ?? []).map((address) => ({ address }));
  realFetch = hooks.webhookHttp.fetch;
}, 60_000);
afterAll(() => {
  g.__queueBackend = previousBackend;
  delete g.__r1424User;
  net.resolver.lookup = realLookup;
  hooks.webhookHttp.fetch = realFetch;
});

const DAY = 86_400_000;
let n = 0;
const tag = () => `${Date.now()}-${++n}`;

async function person(opts: { paid?: boolean; platforms?: string[] } = {}) {
  const t = tag();
  const user = await db.user.create({ data: { name: `P${t}`, email: `r1424-${t}@test.dev`, passwordHash: "x" } });
  if (opts.paid !== false) {
    const p = await db.plan.create({ data: { slug: `r1424-${t}`, name: "Creator", priceMinor: 100, state: "hidden" } });
    await db.subscription.create({ data: { userId: user.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 60 * DAY) } });
  }
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1424/${t}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  const accounts: Record<string, { id: string }> = {};
  for (const platform of opts.platforms ?? ["instagram"])
    accounts[platform] = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${t}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
  return { user, media, accounts };
}

/** A key row made straight in the database, so the plan gate on the request itself can be tested. */
async function rawKey(userId: string, ownerId = userId) {
  const k = keys.newKey();
  await db.apiKey.create({ data: { userId, ownerId, name: "test", prefix: k.prefix, hash: k.hash } });
  return k.key;
}

const call = (method: string, path: string, opts: { key?: string; auth?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {}) =>
  new NextRequest(`https://www.outlly.test${path}`, {
    method,
    body: opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
    headers: { "content-type": "application/json", ...(opts.auth ? { authorization: opts.auth } : opts.key ? { authorization: `Bearer ${opts.key}` } : {}), ...opts.headers },
  });
const studio = (method: string, path: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" } });
const ctx = (id = "") => ({ params: { id } });
const ownerSession = (u: { id: string; createdAt: Date }) => ({ ...u, role: "owner", joinedAt: u.createdAt, actor: null, scope: null });
const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

describe("API keys", () => {
  test("a key is outl_ + 43 base64url characters; only its SHA-256 and a short prefix are stored", async () => {
    const { user } = await person();
    const { key, apiKey } = await keys.createApiKey(user.id, user.id, "Zapier");
    expect(key).toMatch(/^outl_[A-Za-z0-9_-]{43}$/);
    expect(apiKey.prefix).toBe(key.slice(0, 11));
    const row = await db.apiKey.findUniqueOrThrow({ where: { id: apiKey.id } });
    expect(row.hash).toBe(keys.hashKey(key));
    expect(row.hash).not.toContain(key.slice(5));
    expect(JSON.stringify(apiKey)).not.toContain(row.hash);
  });

  test("verify: the right key, never a wrong, malformed or revoked one; revoke is only for its maker", async () => {
    const { user } = await person();
    const other = await person();
    const { key, apiKey } = await keys.createApiKey(user.id, user.id, "CI");
    expect((await keys.verifyApiKey(key))?.id).toBe(apiKey.id);
    expect(await keys.verifyApiKey(key.slice(0, -1) + (key.endsWith("A") ? "B" : "A"))).toBeNull();
    expect(await keys.verifyApiKey("outl_short")).toBeNull();
    expect(await keys.verifyApiKey(`x${key}`)).toBeNull();
    expect((await db.apiKey.findUniqueOrThrow({ where: { id: apiKey.id } })).lastUsedAt).not.toBeNull();
    await expect(keys.revokeApiKey(other.user.id, apiKey.id)).rejects.toMatchObject({ status: 404 });
    expect(await keys.verifyApiKey(key)).not.toBeNull();
    await keys.revokeApiKey(user.id, apiKey.id);
    expect(await keys.verifyApiKey(key)).toBeNull();
    expect(await keys.listApiKeys(user.id, user.id)).toEqual([]);
  });

  test("bearerKey reads Bearer only", () => {
    expect(keys.bearerKey("Bearer outl_abc")).toBe("outl_abc");
    expect(keys.bearerKey("bearer outl_abc")).toBeNull();
    expect(keys.bearerKey("Basic b3V0bF9hYmM6")).toBeNull();
    expect(keys.bearerKey(null)).toBeNull();
  });

  test("plan gate: Free has no API (making a key, and every call with an old key), paid plans do", async () => {
    expect(keys.apiBlock({ planSlug: "free", planName: "Free", source: "free" })).toMatch(/aren't part of Free/);
    expect(keys.apiBlock({ planSlug: "creator", planName: "Creator", source: "paid" })).toBeNull();
    expect(keys.apiBlock({ planSlug: "studio", planName: "Studio", source: "gift" })).toBeNull();
    const free = await person({ paid: false });
    await expect(keys.createApiKey(free.user.id, free.user.id, "x")).rejects.toMatchObject({ status: 402, code: "PLAN_LIMIT" });
    const res = await v1Accounts.GET(call("GET", "/api/v1/accounts", { key: await rawKey(free.user.id) }), ctx());
    expect(res.status).toBe(402);
    expect((await res.json()).error.code).toBe("plan_limit");
  });
});

describe("bearer-only auth", () => {
  test("a signed-in browser session is never enough; a bad or revoked key is 401 with a JSON code", async () => {
    const { user } = await person();
    g.__r1424User = ownerSession(user);
    jar.set("session", "whatever");
    try {
      const noKey = await v1Accounts.GET(call("GET", "/api/v1/accounts"), ctx());
      expect(noKey.status).toBe(401);
      expect(await noKey.json()).toEqual({ error: { code: "unauthorized", message: expect.stringContaining("Authorization: Bearer") } });
      expect((await v1Accounts.GET(call("GET", "/api/v1/accounts", { auth: "Basic abc" }), ctx())).status).toBe(401);
      expect((await v1Accounts.GET(call("GET", "/api/v1/accounts", { key: "outl_" + "A".repeat(43) }), ctx())).status).toBe(401);
    } finally {
      delete g.__r1424User;
      jar.clear();
    }
    const key = await rawKey(user.id);
    const ok = await v1Accounts.GET(call("GET", "/api/v1/accounts", { key }), ctx());
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const row = await db.apiKey.findFirstOrThrow({ where: { userId: user.id } });
    await keys.revokeApiKey(user.id, row.id);
    expect((await v1Accounts.GET(call("GET", "/api/v1/accounts", { key }), ctx())).status).toBe(401);
  });
});

describe("reads", () => {
  test("accounts and media list what the key's person has", async () => {
    const { user, media, accounts } = await person({ platforms: ["instagram", "youtube"] });
    const key = await rawKey(user.id);
    const a = await (await v1Accounts.GET(call("GET", "/api/v1/accounts", { key }), ctx())).json();
    expect(a.data.map((x: { id: string }) => x.id).sort()).toEqual([accounts.instagram.id, accounts.youtube.id].sort());
    expect(a.data[0]).not.toHaveProperty("accessToken");
    const m = await (await v1Media.GET(call("GET", "/api/v1/media?kind=video", { key }), ctx())).json();
    expect(m.data.map((x: { id: string }) => x.id)).toEqual([media.id]);
    expect(m.data[0]).not.toHaveProperty("storageKey");
  });

  test("another user's post is 404, for GET and DELETE alike", async () => {
    const a = await person();
    const b = await person();
    const post = await db.post.create({ data: { userId: b.user.id, mediaId: b.media.id, title: "B's", targets: { create: [{ platform: "instagram" }] } } });
    const key = await rawKey(a.user.id);
    const get = await v1Post.GET(call("GET", `/api/v1/posts/${post.id}`, { key }), ctx(post.id));
    expect(get.status).toBe(404);
    expect((await get.json()).error.code).toBe("not_found");
    expect((await v1Post.DELETE(call("DELETE", `/api/v1/posts/${post.id}`, { key }), ctx(post.id))).status).toBe(404);
    const list = await (await v1Posts.GET(call("GET", "/api/v1/posts", { key }), ctx())).json();
    expect(list.data).toEqual([]);
    // A cursor from someone else's posts can't be used to page.
    expect((await v1Posts.GET(call("GET", `/api/v1/posts?cursor=${post.id}`, { key }), ctx())).status).toBe(400);
  });

  test("list: status, from/to and cursor pages, newest first", async () => {
    const { user, media } = await person();
    const key = await rawKey(user.id);
    const mk = (title: string, extra: Record<string, unknown> = {}) => db.post.create({ data: { userId: user.id, mediaId: media.id, title, ...extra, targets: { create: [{ platform: "instagram" }] } } });
    const p1 = await mk("one", { createdAt: new Date(Date.now() - 3000) });
    const p2 = await mk("two", { createdAt: new Date(Date.now() - 2000), status: "scheduled", scheduledAt: new Date(Date.now() + 5 * DAY) });
    const p3 = await mk("three", { createdAt: new Date(Date.now() - 1000) });
    const page1 = await (await v1Posts.GET(call("GET", "/api/v1/posts?limit=2", { key }), ctx())).json();
    expect(page1.data.map((p: { id: string }) => p.id)).toEqual([p3.id, p2.id]);
    expect(page1.nextCursor).toBe(p2.id);
    const page2 = await (await v1Posts.GET(call("GET", `/api/v1/posts?limit=2&cursor=${page1.nextCursor}`, { key }), ctx())).json();
    expect(page2.data.map((p: { id: string }) => p.id)).toEqual([p1.id]);
    expect(page2.nextCursor).toBeNull();
    const sched = await (await v1Posts.GET(call("GET", "/api/v1/posts?status=scheduled", { key }), ctx())).json();
    expect(sched.data.map((p: { id: string }) => p.id)).toEqual([p2.id]);
    const ahead = await (await v1Posts.GET(call("GET", `/api/v1/posts?from=${encodeURIComponent(inHours(24))}`, { key }), ctx())).json();
    expect(ahead.data.map((p: { id: string }) => p.id)).toEqual([p2.id]);
    const before = await (await v1Posts.GET(call("GET", `/api/v1/posts?to=${encodeURIComponent(inHours(1))}`, { key }), ctx())).json();
    expect(before.data.map((p: { id: string }) => p.id)).toEqual([p3.id, p1.id]);
    const bad = await v1Posts.GET(call("GET", "/api/v1/posts?status=lost", { key }), ctx());
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe("validation");
  });
});

describe("team member keys", () => {
  async function team(role: "editor" | "manager") {
    const owner = await person({ platforms: ["instagram"] });
    const t = tag();
    const second = await db.socialAccount.create({ data: { userId: owner.user.id, platform: "youtube", platformUserId: `mock-youtube-${t}`, username: "yt", accessToken: encrypt("tok"), status: "connected" } });
    const member = await db.user.create({ data: { name: "M", email: `r1424m-${t}@test.dev`, passwordHash: "x" } });
    const seat = await db.teamMember.create({ data: { ownerId: owner.user.id, userId: member.id, email: member.email, role, status: "active", accountIds: JSON.stringify([owner.accounts.instagram.id]), tokenHash: `r1424-${t}`, acceptedAt: new Date() } });
    const key = await rawKey(member.id, owner.user.id);
    return { owner, member, seat, second, key };
  }

  test("a member's key reaches the owner's studio exactly as far as the seat does", async () => {
    const { owner, second, key, seat } = await team("manager");
    const mine = await db.post.create({ data: { userId: owner.user.id, mediaId: owner.media.id, title: "shared", targets: { create: [{ platform: "instagram", socialAccountId: owner.accounts.instagram.id }] } } });
    const theirs = await db.post.create({ data: { userId: owner.user.id, mediaId: owner.media.id, title: "not shared", targets: { create: [{ platform: "youtube", socialAccountId: second.id }] } } });
    const a = await (await v1Accounts.GET(call("GET", "/api/v1/accounts", { key }), ctx())).json();
    expect(a.data.map((x: { id: string }) => x.id)).toEqual([owner.accounts.instagram.id]);
    const list = await (await v1Posts.GET(call("GET", "/api/v1/posts", { key }), ctx())).json();
    expect(list.data.map((p: { id: string }) => p.id)).toEqual([mine.id]);
    expect((await v1Post.GET(call("GET", `/api/v1/posts/${theirs.id}`, { key }), ctx(theirs.id))).status).toBe(404);
    expect((await v1Post.GET(call("GET", `/api/v1/posts/${mine.id}`, { key }), ctx(mine.id))).status).toBe(200);
    // The seat ends: the key stops.
    await db.teamMember.delete({ where: { id: seat.id } });
    expect((await v1Accounts.GET(call("GET", "/api/v1/accounts", { key }), ctx())).status).toBe(401);
  });

  test("an editor's key makes drafts but can't schedule (the app's role rule)", async () => {
    const { owner, key } = await team("editor");
    const body = { mediaId: owner.media.id, targets: [{ platform: "instagram", caption: "hi" }] };
    const draft = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body }), ctx());
    expect(draft.status).toBe(201);
    const sched = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { ...body, scheduledAt: inHours(3) } }), ctx());
    expect(sched.status).toBe(403);
    expect((await sched.json()).error.code).toBe("role");
  });
});

describe("POST /api/v1/posts", () => {
  test("validation: unknown fields, a missing target, bad JSON and a bad time are 400 with a code and the issues", async () => {
    const { user, media } = await person();
    const key = await rawKey(user.id);
    const r1 = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { mediaId: media.id, targets: [] } }), ctx());
    expect(r1.status).toBe(400);
    const j1 = await r1.json();
    expect(j1.error.code).toBe("validation");
    expect(j1.error.issues[0].path).toBe("targets");
    expect((await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { mediaId: media.id, targets: [{ platform: "instagram" }], status: "published" } }), ctx())).status).toBe(400);
    expect((await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { mediaId: media.id, targets: [{ platform: "myspace" }] } }), ctx())).status).toBe(400);
    expect((await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { mediaId: media.id, targets: [{ platform: "instagram" }], scheduledAt: "tomorrow" } }), ctx())).status).toBe(400);
    const bad = await v1Posts.POST(call("POST", "/api/v1/posts", { key, raw: "{nope" }), ctx());
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe("bad_json");
    // The composer's own rules: a time under a minute away, and another user's media.
    const soon = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { mediaId: media.id, targets: [{ platform: "instagram" }], scheduledAt: new Date(Date.now() + 5_000).toISOString() } }), ctx());
    expect(soon.status).toBe(400);
    expect((await soon.json()).error.draftId).toBeString();
    const other = await person();
    expect((await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { mediaId: other.media.id, targets: [{ platform: "instagram" }] } }), ctx())).status).toBe(404);
  });

  test("a draft, then a scheduled post through the composer's launch; DELETE unschedules it the app's way", async () => {
    const { user, media } = await person();
    const key = await rawKey(user.id);
    const d = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { mediaId: media.id, title: "Draft", targets: [{ platform: "instagram", caption: "hi" }] } }), ctx());
    expect(d.status).toBe(201);
    expect((await d.json()).data).toMatchObject({ status: "draft", title: "Draft", targets: [{ platform: "instagram", caption: "hi" }] });
    jobs = [];
    const at = inHours(5);
    const s = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { mediaId: media.id, targets: [{ platform: "instagram", caption: "later" }], scheduledAt: at } }), ctx());
    expect(s.status).toBe(201);
    const post = (await s.json()).data;
    expect(post).toMatchObject({ status: "scheduled", scheduledAt: at });
    expect(jobs.some((j) => j.name === "SCHEDULED_POST" && j.data.postId === post.id)).toBe(true);
    const del = await v1Post.DELETE(call("DELETE", `/api/v1/posts/${post.id}`, { key }), ctx(post.id));
    expect(del.status).toBe(200);
    expect(await del.json()).toMatchObject({ data: { id: post.id, status: "draft", scheduledAt: null }, unscheduled: true });
  });

  test("Idempotency-Key: a repeat gets the first answer back and makes no second post", async () => {
    const { user, media } = await person();
    const key = await rawKey(user.id);
    const body = { mediaId: media.id, targets: [{ platform: "instagram", caption: "once" }] };
    const headers = { "idempotency-key": "abc-123" };
    const r1 = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body, headers }), ctx());
    const r2 = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body, headers }), ctx());
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r2.headers.get("Idempotent-Replayed")).toBe("true");
    expect((await r2.json()).data.id).toBe((await r1.json()).data.id);
    expect(await db.post.count({ where: { userId: user.id } })).toBe(1);
    // A refused schedule keeps the draft; the retry with the same key saves into it.
    const h2 = { "idempotency-key": "retry-1" };
    const no = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { ...body, scheduledAt: new Date(Date.now() + 5_000).toISOString() }, headers: h2 }), ctx());
    expect(no.status).toBe(400);
    const draftId = (await no.json()).error.draftId;
    const yes = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { ...body, scheduledAt: inHours(4) }, headers: h2 }), ctx());
    expect(yes.status).toBe(201);
    expect((await yes.json()).data).toMatchObject({ id: draftId, status: "scheduled" });
    expect(await db.post.count({ where: { userId: user.id } })).toBe(2);
    expect((await v1Posts.POST(call("POST", "/api/v1/posts", { key, body, headers: { "idempotency-key": "has spaces" } }), ctx())).status).toBe(400);
  });

  test("per-key rate limit: 429 with Retry-After and the rate_limited code", async () => {
    const { user } = await person();
    const key = await rawKey(user.id);
    let last: Response | null = null;
    for (let i = 0; i < 21; i++) last = await v1Post.DELETE(call("DELETE", "/api/v1/posts/nope", { key }), ctx("nope"));
    expect(last!.status).toBe(429);
    expect(last!.headers.get("Retry-After")).toBeTruthy();
    expect((await last!.json()).error.code).toBe("rate_limited");
  });

  test("a JSON body over 256 KB is 413 too_large: unread when Content-Length says so, cut off at the cap when it lies, and only after the key", async () => {
    const { user, media } = await person();
    const key = await rawKey(user.id);
    const before = await db.post.count({ where: { userId: user.id } });
    const big = JSON.stringify({ mediaId: media.id, title: "x".repeat(300_000), targets: [{ platform: "instagram" }] });
    const declared = await v1Posts.POST(call("POST", "/api/v1/posts", { key, raw: "{}", headers: { "content-length": String(400_000) } }), ctx());
    expect(declared.status).toBe(413);
    expect((await declared.json()).error.code).toBe("too_large");
    const lying = await v1Posts.POST(call("POST", "/api/v1/posts", { key, raw: big, headers: { "content-length": "10" } }), ctx());
    expect(lying.status).toBe(413);
    const silent = new NextRequest("https://www.outlly.test/api/v1/posts", { method: "POST", body: new Blob([big]).stream(), headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, duplex: "half" } as never);
    expect((await v1Posts.POST(silent, ctx())).status).toBe(413);
    expect(await db.post.count({ where: { userId: user.id } })).toBe(before);
    // No key: the answer is 401, never 413, so the cap tells a stranger nothing and nothing is read for them.
    expect((await v1Posts.POST(call("POST", "/api/v1/posts", { raw: big }), ctx())).status).toBe(401);
    // Just under the cap still reaches validation (a 256 KB title is too long for a post, so 400, not 413).
    const under = JSON.stringify({ mediaId: media.id, title: "x".repeat(200_000), targets: [{ platform: "instagram" }] });
    expect((await v1Posts.POST(call("POST", "/api/v1/posts", { key, raw: under }), ctx())).status).toBe(400);
    const src = readFileSync("app/api/v1/posts/route.ts", "utf8");
    expect(src).toContain("await readApiBody(req)");
    expect(src).not.toContain("req.text()");
  });
});

describe("Settings routes", () => {
  test("the owner makes a key (shown once), the overview never carries it; members can't add webhooks", async () => {
    const { user } = await person();
    g.__r1424User = ownerSession(user);
    try {
      const r = await devKeys.POST(studio("POST", "/api/developer/keys", { name: "Make" }), ctx());
      expect(r.status).toBe(201);
      const { key } = await r.json();
      const o = await (await devOverview.GET(studio("GET", "/api/developer"), ctx())).json();
      expect(o).toMatchObject({ allowed: true, owner: true, webhooks: [] });
      expect(o.keys).toHaveLength(1);
      expect(JSON.stringify(o)).not.toContain(key);
      g.__r1424User = { ...ownerSession(user), role: "manager", actor: { id: "someone", name: "M", email: "m@test.dev" }, scope: [] };
      expect((await devHooks.POST(studio("POST", "/api/developer/webhooks", { url: "https://hooks.example.com/x", events: ["post.published"] }), ctx())).status).toBe(403);
    } finally {
      delete g.__r1424User;
    }
  });
});

describe("webhook signature", () => {
  test("t=<unix>,v1=<hex HMAC-SHA256 of 't.body'>, and verify refuses a changed body or an old time", () => {
    const body = '{"id":"evt_1"}';
    const sig = core.webhookSignature("whsec_test", 1797760204, body);
    expect(sig).toBe(`t=1797760204,v1=${createHmac("sha256", "whsec_test").update(`1797760204.${body}`).digest("hex")}`);
    expect(sig).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(core.verifyWebhookSignature("whsec_test", sig, body, 1797760204)).toBe(true);
    expect(core.verifyWebhookSignature("whsec_test", sig, body + " ", 1797760204)).toBe(false);
    expect(core.verifyWebhookSignature("other", sig, body, 1797760204)).toBe(false);
    expect(core.verifyWebhookSignature("whsec_test", sig, body, 1797760204 + 301)).toBe(false);
  });
});

describe("webhook URLs (SSRF)", () => {
  test("https only, no credentials, no private, loopback, link-local or metadata host", () => {
    expect(core.webhookUrlIssue("https://hooks.example.com/in")).toBeNull();
    expect(core.webhookUrlIssue("http://hooks.example.com/in")).toMatch(/https/);
    expect(core.webhookUrlIssue("https://user:pw@hooks.example.com/in")).toMatch(/password/);
    for (const u of ["https://localhost/x", "https://127.0.0.1/x", "https://10.1.2.3/x", "https://192.168.1.1/x", "https://169.254.169.254/latest", "https://[::1]/x", "https://metadata.google.internal/x", "https://intranet/x"])
      expect(core.webhookUrlIssue(u)).not.toBeNull();
    expect(core.webhookUrlIssue("not a url")).not.toBeNull();
  });

  test("a public name that resolves to a private or metadata address is refused when saving", async () => {
    const { user } = await person();
    await expect(hooks.createWebhook(user.id, { url: "https://sneaky.example.com/x", events: ["post.published"] })).rejects.toMatchObject({ status: 400, code: "INVALID_URL" });
    await expect(hooks.createWebhook(user.id, { url: "https://meta.example.com/x", events: ["post.published"] })).rejects.toMatchObject({ status: 400 });
    await expect(hooks.createWebhook(user.id, { url: "https://nowhere.example.com/x", events: ["post.published"] })).rejects.toMatchObject({ status: 400 });
    const ok = await hooks.createWebhook(user.id, { url: "https://hooks.example.com/x", events: ["post.published"] });
    expect(ok.secret).toMatch(/^whsec_/);
    const row = await db.webhook.findUniqueOrThrow({ where: { id: ok.webhook.id } });
    expect(row.secret).not.toContain(ok.secret);
  });
});

describe("webhook delivery", () => {
  type Got = { url: string; headers: Record<string, string>; body: string; redirect?: string };
  function receiver(statuses: number[]) {
    const got: Got[] = [];
    hooks.webhookHttp.fetch = async (url, init) => {
      got.push({ url, headers: init.headers as Record<string, string>, body: String(init.body), redirect: init.redirect });
      return new Response("ok", { status: statuses.shift() ?? 200 });
    };
    return got;
  }
  const due = (id: string) => db.webhookDelivery.update({ where: { id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });

  test("retry schedule: 1 m, 5 m, 30 m, 2 h, 6 h, then give up", () => {
    const now = 1_000_000;
    expect([1, 2, 3, 4, 5].map((a) => core.nextRetryAt(a, now)!.getTime() - now)).toEqual([60_000, 300_000, 1_800_000, 7_200_000, 21_600_000]);
    expect(core.nextRetryAt(6, now)).toBeNull();
  });

  test("a post that settles live: one signed delivery; failures retry on the schedule, then give up and count", async () => {
    const { user, media } = await person();
    const { webhook, secret } = await hooks.createWebhook(user.id, { url: "https://hooks.example.com/in", events: ["post.published", "post.failed"] });
    const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, title: "Live", status: "publishing", targets: { create: [{ platform: "instagram", platformStatus: "processing" }, { platform: "youtube", platformStatus: "processing" }] } }, include: { targets: true } });
    jobs = [];
    const got = receiver([500, 500, 500, 500, 500, 500]);
    await handlers.setTarget(post.targets[0].id, post.id, "published", { platformUrl: "https://instagram.com/p/1" });
    // YouTube is still on its way: nothing yet.
    expect(await db.webhookDelivery.count({ where: { webhookId: webhook.id } })).toBe(0);
    await handlers.setTarget(post.targets[1].id, post.id, "published", { platformUrl: "https://youtube.com/shorts/1" });
    const d = await db.webhookDelivery.findFirstOrThrow({ where: { webhookId: webhook.id } });
    expect(d).toMatchObject({ event: "post.published", status: "pending", attempt: 0 });
    const queued = jobs.find((j) => j.name === "WEBHOOK_DELIVER");
    expect(queued?.data).toEqual({ deliveryId: d.id });
    const payload = JSON.parse(d.payload);
    expect(payload).toMatchObject({ id: expect.stringMatching(/^evt_/), event: "post.published", data: { post: { id: post.id, status: "published" } } });
    expect(payload.data.post.targets.map((t: { status: string; url: string }) => [t.status, t.url]).sort()).toEqual([["published", "https://instagram.com/p/1"], ["published", "https://youtube.com/shorts/1"]]);
    expect(payload.data).not.toHaveProperty("target");
    expect(Object.keys(payload).sort()).toEqual(["createdAt", "data", "event", "id"]);

    jobs = [];
    await hooks.deliverWebhook(d.id);
    expect(got).toHaveLength(1);
    expect(got[0].redirect).toBe("manual");
    expect(got[0].headers["x-outlly-event"]).toBe("post.published");
    expect(core.verifyWebhookSignature(secret, got[0].headers["x-outlly-signature"], got[0].body)).toBe(true);
    let after = await db.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } });
    expect(after).toMatchObject({ status: "pending", attempt: 1, statusCode: 500 });
    expect(after.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(55_000);
    expect(after.nextAttemptAt!.getTime() - Date.now()).toBeLessThanOrEqual(60_000);
    expect(jobs[0]).toMatchObject({ name: "WEBHOOK_DELIVER", data: { deliveryId: d.id } });
    // Not due yet: a second caller does nothing.
    await hooks.deliverWebhook(d.id);
    expect(got).toHaveLength(1);
    for (let i = 2; i <= 6; i++) {
      await due(d.id);
      await hooks.sweepWebhooks();
    }
    after = await db.webhookDelivery.findUniqueOrThrow({ where: { id: d.id } });
    expect(after).toMatchObject({ status: "failed", attempt: 6, nextAttemptAt: null });
    expect(got).toHaveLength(6);
    expect((await db.webhook.findUniqueOrThrow({ where: { id: webhook.id } })).failures).toBe(1);
  });

  test("post.failed comes once, when the post settles: not while another destination is running, never twice", async () => {
    const { user, media } = await person();
    const { webhook } = await hooks.createWebhook(user.id, { url: "https://hooks.example.com/in", events: ["post.published", "post.failed"] });
    const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, title: "x", status: "publishing", targets: { create: [{ platform: "instagram", platformStatus: "processing" }, { platform: "youtube", platformStatus: "processing" }] } }, include: { targets: true } });
    await handlers.setTarget(post.targets[0].id, post.id, "failed", { errorCode: "UPLOAD_FAILED", errorMessage: "No" });
    expect(await db.webhookDelivery.count({ where: { webhookId: webhook.id } })).toBe(0);
    await handlers.setTarget(post.targets[1].id, post.id, "published", { platformUrl: "https://youtube.com/shorts/2" });
    const rows = await db.webhookDelivery.findMany({ where: { webhookId: webhook.id } });
    expect(rows.map((r) => r.event)).toEqual(["post.failed"]);
    const payload = JSON.parse(rows[0].payload);
    expect(payload.data.post.status).toBe("partial");
    expect(payload.data.post.targets.find((t: { platform: string }) => t.platform === "instagram")).toMatchObject({ status: "failed", errorCode: "UPLOAD_FAILED" });
    // A repeated sync adds nothing; two jobs settling the same outcome at once (same post state read) add one, not two.
    await handlers.syncPost(post.id);
    expect(await db.webhookDelivery.count({ where: { webhookId: webhook.id } })).toBe(1);
    const read = new Date(Date.now() - 5000);
    await Promise.all([hooks.emitPostSettled(post.id, read), hooks.emitPostSettled(post.id, read)]);
    expect(await db.webhookDelivery.count({ where: { webhookId: webhook.id } })).toBe(2);
    // Retried from the app and failed again: a new outcome, a new event.
    await db.postTarget.update({ where: { id: post.targets[0].id }, data: { platformStatus: "queued", errorCode: null } });
    await handlers.syncPost(post.id);
    await handlers.setTarget(post.targets[0].id, post.id, "failed", { errorCode: "UPLOAD_FAILED", errorMessage: "No again" });
    expect(await db.webhookDelivery.count({ where: { webhookId: webhook.id, event: "post.failed" } })).toBe(3);
  });

  test("a Stop is not a failure: a post only stopped sends nothing; stopped plus live is post.published", async () => {
    const { user, media } = await person();
    const { webhook } = await hooks.createWebhook(user.id, { url: "https://hooks.example.com/in", events: ["post.published", "post.failed"] });
    const mk = () => db.post.create({ data: { userId: user.id, mediaId: media.id, title: "x", status: "publishing", targets: { create: [{ platform: "instagram", platformStatus: "processing" }, { platform: "youtube", platformStatus: "processing" }] } }, include: { targets: true } });
    const a = await mk();
    for (const t of a.targets) await handlers.setTarget(t.id, a.id, "failed", { errorCode: "CANCELED", errorMessage: "Stopped" });
    expect(await db.webhookDelivery.count({ where: { webhookId: webhook.id } })).toBe(0);
    const b = await mk();
    await handlers.setTarget(b.targets[0].id, b.id, "failed", { errorCode: "CANCELED", errorMessage: "Stopped" });
    await handlers.setTarget(b.targets[1].id, b.id, "published", {});
    expect((await db.webhookDelivery.findMany({ where: { webhookId: webhook.id } })).map((r) => r.event)).toEqual(["post.published"]);
  });

  test("a downgrade to Free stops webhooks: nothing new is queued, a queued delivery fails without a request and isn't counted", async () => {
    const { user, media } = await person();
    const { webhook } = await hooks.createWebhook(user.id, { url: "https://hooks.example.com/in", events: ["post.published", "post.failed"] });
    const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, title: "x", status: "publishing", targets: { create: [{ platform: "instagram", platformStatus: "publishing" }] } }, include: { targets: true } });
    await hooks.emitPostEvent("post.published", post.id);
    const queued = await db.webhookDelivery.findFirstOrThrow({ where: { webhookId: webhook.id } });
    await db.subscription.deleteMany({ where: { userId: user.id } });
    const got = receiver([200]);
    await hooks.deliverWebhook(queued.id);
    expect(got).toHaveLength(0);
    expect(await db.webhookDelivery.findUniqueOrThrow({ where: { id: queued.id } })).toMatchObject({ status: "failed", error: "Your plan has no webhooks.", nextAttemptAt: null });
    expect((await db.webhook.findUniqueOrThrow({ where: { id: webhook.id } })).failures).toBe(0);
    await handlers.setTarget(post.targets[0].id, post.id, "failed", { errorCode: "UPLOAD_FAILED", errorMessage: "No" });
    expect(await db.webhookDelivery.count({ where: { webhookId: webhook.id } })).toBe(1);
    await expect(hooks.sendTestEvent(user.id, webhook.id)).rejects.toMatchObject({ status: 402 });
    expect(got).toHaveLength(0);
  });

  test("the sweep sends five at a time and takes no new batch once its budget is used", async () => {
    const { user } = await person();
    const { webhook } = await hooks.createWebhook(user.id, { url: "https://hooks.example.com/in", events: ["post.published"] });
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push((await db.webhookDelivery.create({ data: { webhookId: webhook.id, eventId: `evt_sweep_${tag()}`, event: "post.published", payload: "{}", nextAttemptAt: new Date(Date.now() - 1000) } })).id);
    const mine = { id: { in: ids } };
    // Only this test's rows are due, so every batch is a full one.
    await db.webhookDelivery.updateMany({ where: { status: "pending", id: { notIn: ids } }, data: { status: "failed", nextAttemptAt: null } });
    const spent = await hooks.sweepWebhooks(new Date(), { budgetMs: 0 });
    expect(spent.sent).toBe(0);
    expect(await db.webhookDelivery.count({ where: { ...mine, status: "pending" } })).toBe(7);
    // A gate, not a timer: every send waits until the fifth of its batch (or the last of all seven) arrives, so the
    // overlap seen does not depend on how fast the machine is.
    let open = 0;
    let most = 0;
    let seen = 0;
    const waiters: (() => void)[] = [];
    hooks.webhookHttp.fetch = async () => {
      most = Math.max(most, ++open);
      seen++;
      if (open >= 5 || seen >= 7) {
        // 150 ms: a sixth send in the same batch would still arrive and be counted.
        await new Promise((r) => setTimeout(r, 150));
        waiters.splice(0).forEach((w) => w());
      } else await Promise.race([new Promise<void>((r) => waiters.push(r)), new Promise((r) => setTimeout(r, 4000))]);
      open--;
      return new Response("ok", { status: 200 });
    };
    await hooks.sweepWebhooks(new Date(), { limit: 100 });
    expect(most).toBe(5);
    expect(await db.webhookDelivery.count({ where: { ...mine, status: "delivered" } })).toBe(7);
  }, 20_000);

  test("a success resets the count; WEBHOOK_MAX_FAILURES given-up deliveries in a row turn the webhook off", async () => {
    const { user, media } = await person();
    const { webhook } = await hooks.createWebhook(user.id, { url: "https://hooks.example.com/in", events: ["post.failed"] });
    const post = await db.post.create({ data: { userId: user.id, mediaId: media.id, title: "x", targets: { create: [{ platform: "instagram", platformStatus: "publishing" }] } }, include: { targets: true } });
    await db.webhook.update({ where: { id: webhook.id }, data: { failures: 3 } });
    receiver([200]);
    await hooks.emitPostEvent("post.failed", post.id);
    await hooks.sweepWebhooks();
    expect((await db.webhook.findUniqueOrThrow({ where: { id: webhook.id } })).failures).toBe(0);
    await db.webhook.update({ where: { id: webhook.id }, data: { failures: core.WEBHOOK_MAX_FAILURES - 1 } });
    await hooks.emitPostEvent("post.failed", post.id);
    const d = await db.webhookDelivery.findFirstOrThrow({ where: { webhookId: webhook.id, status: "pending" } });
    await db.webhookDelivery.update({ where: { id: d.id }, data: { attempt: 5 } });
    receiver([503]);
    await hooks.deliverWebhook(d.id);
    const w = await db.webhook.findUniqueOrThrow({ where: { id: webhook.id } });
    expect(w).toMatchObject({ active: false, failures: core.WEBHOOK_MAX_FAILURES });
    expect(w.disabledAt).not.toBeNull();
    // Off: no new deliveries.
    await hooks.emitPostEvent("post.failed", post.id);
    expect(await db.webhookDelivery.count({ where: { webhookId: webhook.id } })).toBe(2);
    // Turning it back on clears the count.
    expect(await hooks.setWebhookActive(user.id, webhook.id, true)).toMatchObject({ active: true, failures: 0, disabledAt: null });
  });

  test("a timeout or a redirect is a failed try; a URL that now resolves privately is refused before any request", async () => {
    const { user } = await person();
    const { webhook } = await hooks.createWebhook(user.id, { url: "https://hooks.example.com/in", events: ["post.published"] });
    receiver([302]);
    expect(await hooks.sendTestEvent(user.id, webhook.id)).toMatchObject({ event: "test", status: "failed", statusCode: 302 });
    hooks.webhookHttp.fetch = async () => {
      throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    };
    expect(await hooks.sendTestEvent(user.id, webhook.id)).toMatchObject({ status: "failed", error: "No answer within 10 seconds." });
    const got = receiver([200]);
    DNS["hooks.example.com"] = ["192.168.0.9"];
    try {
      expect((await hooks.sendTestEvent(user.id, webhook.id)).status).toBe("failed");
      expect(got).toHaveLength(0);
    } finally {
      DNS["hooks.example.com"] = ["93.184.216.34"];
    }
    // Test events never count toward turning the webhook off.
    expect((await db.webhook.findUniqueOrThrow({ where: { id: webhook.id } })).failures).toBe(0);
    receiver([204]);
    expect(await hooks.sendTestEvent(user.id, webhook.id)).toMatchObject({ status: "delivered", statusCode: 204 });
    expect((await hooks.listDeliveries(user.id, webhook.id)).length).toBe(4);
    const stranger = await person();
    await expect(hooks.listDeliveries(stranger.user.id, webhook.id)).rejects.toMatchObject({ status: 404 });
  });

  test("scheduling emits post.scheduled; emit never throws", async () => {
    const { user, media } = await person();
    const { webhook } = await hooks.createWebhook(user.id, { url: "https://hooks.example.com/in", events: ["post.scheduled"] });
    const key = await rawKey(user.id);
    const s = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { mediaId: media.id, targets: [{ platform: "instagram", caption: "c" }], scheduledAt: inHours(6) } }), ctx());
    expect(s.status).toBe(201);
    const d = await db.webhookDelivery.findFirstOrThrow({ where: { webhookId: webhook.id } });
    expect(JSON.parse(d.payload)).toMatchObject({ event: "post.scheduled", data: { post: { id: (await s.json()).data.id, status: "scheduled" } } });
    await expect(hooks.emitPostEvent("post.published", "no-such-post")).resolves.toBeUndefined();
  });
});

describe("review fixes (R1424 cycle 2)", () => {
  test("SSRF table: number tricks, mapped and private IPv6, a name that resolves privately, mixed answers and odd ports are refused", async () => {
    const refused = [
      "https://0x7f000001/x",
      "https://2130706433/x",
      "https://0177.0.0.1/x",
      "https://127.1/x",
      "https://[::ffff:7f00:1]/x",
      "https://[::ffff:127.0.0.1]/x",
      "https://[fd00::1]/x",
      "https://[fe80::1]/x",
      "https://100.64.0.1/x",
      "https://meta.example.com/latest/meta-data",
      "https://mixed.example.com/x",
      "https://mapped.example.com/x",
      "https://ula.example.com/x",
      "https://nowhere.example.com/x",
      "https://hooks.example.com:22/x",
      "https://hooks.example.com:8080/x",
      "https://hooks.example.com:6379/x",
    ];
    for (const u of refused) await expect(hooks.assertWebhookUrl(u)).rejects.toMatchObject({ status: 400, code: "INVALID_URL" });
    expect(core.webhookUrlIssue("https://hooks.example.com:8080/x")).toMatch(/443/);
    for (const u of ["https://hooks.example.com/x", "https://hooks.example.com:443/x", "https://hooks.example.com:8443/x", "https://v6.example.com/x"]) await expect(hooks.assertWebhookUrl(u)).resolves.toBeUndefined();
  });

  test("Idempotency-Key on POST /api/v1/posts: one post, replays are no-store, another body with the same key is 422", async () => {
    const { user, media } = await person();
    const key = await rawKey(user.id);
    const body = { mediaId: media.id, targets: [{ platform: "instagram", caption: "once" }] };
    const headers = { "idempotency-key": "same-key-1" };
    const r1 = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body, headers }), ctx());
    expect(r1.status).toBe(201);
    const id = (await r1.json()).data.id;
    const r2 = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body, headers }), ctx());
    expect(r2.status).toBe(201);
    expect(r2.headers.get("Idempotent-Replayed")).toBe("true");
    expect(r2.headers.get("cache-control")).toBe("no-store");
    expect((await r2.json()).data.id).toBe(id);
    const other = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { ...body, targets: [{ platform: "instagram", caption: "something else" }] }, headers }), ctx());
    expect(other.status).toBe(422);
    expect((await other.json()).error).toMatchObject({ code: "idempotency_key_reused", message: expect.stringContaining("different request") });
    // The first answer is still there for a true retry.
    expect((await (await v1Posts.POST(call("POST", "/api/v1/posts", { key, body, headers }), ctx())).json()).data.id).toBe(id);
    expect(await db.post.count({ where: { userId: user.id } })).toBe(1);
  });

  test("member keys through the real routes: role and scope as in the app; a foreign studio is no reach, never all", async () => {
    const owner = await person({ platforms: ["instagram"] });
    const t = tag();
    const second = await db.socialAccount.create({ data: { userId: owner.user.id, platform: "youtube", platformUserId: `mock-youtube-${t}`, username: "yt", accessToken: encrypt("tok"), status: "connected" } });
    const member = await db.user.create({ data: { name: "E", email: `r1424e-${t}@test.dev`, passwordHash: "x" } });
    await db.teamMember.create({ data: { ownerId: owner.user.id, userId: member.id, email: member.email, role: "editor", status: "active", accountIds: JSON.stringify([owner.accounts.instagram.id]), tokenHash: `r1424e-${t}`, acceptedAt: new Date() } });
    const key = await rawKey(member.id, owner.user.id);
    const booked = await db.post.create({ data: { userId: owner.user.id, mediaId: owner.media.id, title: "booked", status: "scheduled", scheduledAt: new Date(Date.now() + 5 * DAY), targets: { create: [{ platform: "instagram", socialAccountId: owner.accounts.instagram.id }] } } });
    const hidden = await db.post.create({ data: { userId: owner.user.id, mediaId: owner.media.id, title: "hidden", status: "scheduled", scheduledAt: new Date(Date.now() + 5 * DAY), targets: { create: [{ platform: "youtube", socialAccountId: second.id }] } } });
    const body = { mediaId: owner.media.id, targets: [{ platform: "instagram", caption: "hi" }] };
    const sched = await v1Posts.POST(call("POST", "/api/v1/posts", { key, body: { ...body, scheduledAt: inHours(3) } }), ctx());
    expect(sched.status).toBe(403);
    expect((await sched.json()).error.code).toBe("role");
    expect((await v1Post.DELETE(call("DELETE", `/api/v1/posts/${hidden.id}`, { key }), ctx(hidden.id))).status).toBe(404);
    expect((await db.post.findUniqueOrThrow({ where: { id: hidden.id } })).status).toBe("scheduled");
    // Unscheduling is open to editors in the app, so it is here.
    const off = await v1Post.DELETE(call("DELETE", `/api/v1/posts/${booked.id}`, { key }), ctx(booked.id));
    expect(off.status).toBe(200);
    expect((await off.json()).data.status).toBe("draft");
    const as = await realAuth.apiKeyUser(member.id, owner.user.id);
    expect(as).not.toBeNull();
    expect(await principal.runAsApiPrincipal(as!, () => profiles.requestScope(owner.user.id))).toEqual([owner.accounts.instagram.id]);
    expect(await principal.runAsApiPrincipal(as!, () => profiles.requestScope("someone-else"))).toEqual([]);
    const solo = await realAuth.apiKeyUser(owner.user.id, owner.user.id);
    expect(await principal.runAsApiPrincipal(solo!, () => profiles.requestScope("someone-else"))).toEqual([]);
  });

  test("an address over the bad-key limit is answered 429 before any key lookup, even with a good key", async () => {
    const { user } = await person();
    const key = await rawKey(user.id);
    const from = { "x-forwarded-for": `203.0.113.${(n % 200) + 1}` };
    for (let i = 0; i < 30; i++) expect((await v1Accounts.GET(call("GET", "/api/v1/accounts", { key: "outl_" + "B".repeat(43), headers: from }), ctx())).status).toBe(401);
    const blocked = await v1Accounts.GET(call("GET", "/api/v1/accounts", { key, headers: from }), ctx());
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("60");
    expect((await v1Accounts.GET(call("GET", "/api/v1/accounts", { key, headers: { "x-forwarded-for": "198.51.100.77" } }), ctx())).status).toBe(200);
  });

  test("revoked keys older than 90 days are removed on the housekeeping sweep; live and recent ones stay", async () => {
    const { user } = await person();
    const live = await keys.createApiKey(user.id, user.id, "live");
    const recent = await keys.createApiKey(user.id, user.id, "recent");
    const old = await keys.createApiKey(user.id, user.id, "old");
    await keys.revokeApiKey(user.id, recent.apiKey.id);
    await db.apiKey.update({ where: { id: old.apiKey.id }, data: { revokedAt: new Date(Date.now() - 91 * DAY) } });
    expect((await hooks.sweepWebhooks(new Date(), { budgetMs: 0 })).keys).toBe(0);
    expect(await db.apiKey.count({ where: { userId: user.id } })).toBe(3);
    expect((await hooks.sweepWebhooks(new Date(), { budgetMs: 0, prune: true })).keys).toBeGreaterThanOrEqual(1);
    expect((await db.apiKey.findMany({ where: { userId: user.id } })).map((k) => k.id).sort()).toEqual([live.apiKey.id, recent.apiKey.id].sort());
  });
});

describe("the app's posts routes after the move to lib/posts/compose.ts (golden)", () => {
  test("POST /api/posts, /launch and /cancel answer with the same statuses and codes", async () => {
    const { user, media } = await person();
    const stranger = await person();
    const theirs = await db.post.create({ data: { userId: stranger.user.id, mediaId: stranger.media.id, title: "x", targets: { create: [{ platform: "instagram" }] } } });
    g.__r1424User = ownerSession(user);
    try {
      const body = { mediaId: media.id, title: "Mine", targets: [{ platform: "instagram", caption: "hi" }], clientKey: `gold-${tag()}` };
      const r1 = await appPosts.POST(studio("POST", "/api/posts", body), ctx());
      expect(r1.status).toBe(200);
      const j1 = await r1.json();
      expect(j1.deduped).toBeUndefined();
      const id = j1.post.id;
      const r2 = await appPosts.POST(studio("POST", "/api/posts", body), ctx());
      expect(r2.status).toBe(200);
      expect(await r2.json()).toMatchObject({ deduped: true, post: { id } });
      const stale = await appPosts.POST(studio("POST", "/api/posts", { mediaId: media.id, postId: id, title: "Other words", targets: [{ platform: "instagram", caption: "changed" }], baseUpdatedAt: new Date(Date.now() - 60_000).toISOString() }), ctx());
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ code: "draft_conflict", server: expect.any(Object) });
      const photo = await db.media.create({ data: { userId: user.id, originalFilename: "p.jpg", storageKey: `r1424/${tag()}.jpg`, mimeType: "image/jpeg", size: 1000, width: 1080, height: 1080, status: "ready" } });
      const fmt = await appPosts.POST(studio("POST", "/api/posts", { mediaId: photo.id, title: "P", format: "photo", items: [{ mediaId: photo.id }], targets: [{ platform: "youtube" }] }), ctx());
      expect(fmt.status).toBe(400);
      expect((await fmt.json()).code).toBe("FORMAT_UNSUPPORTED");
      expect((await appPosts.POST(studio("POST", "/api/posts", { ...body, clientKey: undefined, mediaId: stranger.media.id }), ctx())).status).toBe(404);

      const unconfirmed = await appLaunch.POST(studio("POST", `/api/posts/${id}/launch`, { mode: "schedule", scheduledAt: inHours(5) }), ctx(id));
      expect(unconfirmed.status).toBe(400);
      expect((await unconfirmed.json()).code).toBe("VALIDATION");
      expect((await appLaunch.POST(studio("POST", `/api/posts/${theirs.id}/launch`, { mode: "schedule", scheduledAt: inHours(5), confirmed: true }), ctx(theirs.id))).status).toBe(404);
      const launched = await appLaunch.POST(studio("POST", `/api/posts/${id}/launch`, { mode: "schedule", scheduledAt: inHours(5), confirmed: true }), ctx(id));
      expect(launched.status).toBe(202);
      expect((await launched.json()).post).toMatchObject({ id, status: "scheduled" });

      expect((await appCancel.POST(studio("POST", `/api/posts/${theirs.id}/cancel`), ctx(theirs.id))).status).toBe(404);
      const canceled = await appCancel.POST(studio("POST", `/api/posts/${id}/cancel`), ctx(id));
      expect(canceled.status).toBe(200);
      expect(await canceled.json()).toMatchObject({ post: { id, status: "draft" }, stopped: 0, unscheduled: true });
    } finally {
      delete g.__r1424User;
    }
  });
});

// Browser check 12-09 (no DOM in these tests, so the wiring is pinned in the source; the lead's QA run drives it).
describe("Settings card", () => {
  const card = readFileSync("components/settings/ApiCard.tsx", "utf8");

  test("a webhook can be paused from its row, and turned back on", () => {
    expect(card).toContain('onClick={() => void setActive(w, false)}');
    expect(card).toContain('onClick={() => void setActive(w, true)}');
    expect(card).toContain('json: { active } });');
    expect(card).toContain('toast(active ? "Webhook turned on" : "Webhook paused", "ok");');
  });

  test("focus never drops to the page when a confirm step, a row or a secret goes away", () => {
    expect(card).toContain("useEffect(() => box.current?.focus(), []);");
    expect(card.match(/refocus\(home\)/g)?.length).toBe(2);
    expect(card).toContain('refocus([`[data-focus="revoke-${k.id}"]`, ...home]);');
    expect(card).toContain('refocus([`[data-focus="remove-${w.id}"]`, ...home]);');
    expect(card).toContain('refocus([`[data-focus="cancel-${k.id}"]`]);');
    expect(card).toContain('refocus([`[data-focus="cancel-${w.id}"]`]);');
    for (const t of ["key-name", "keys-h", "hook-url", "hooks-h"]) expect(card).toContain(`data-focus="${t}"`);
  });

  test("the key takes the full width on a phone instead of a narrow column", () => {
    expect(card).toContain('<code className="w-full min-w-0 break-all rounded-xl sm:w-auto sm:flex-1');
  });

  test("the MCP help sits after webhooks, only where Create key is shown (not Free); the docs point to it", () => {
    expect(card).toContain('import { McpHelp } from "@/components/settings/McpHelp";');
    expect(card).toMatch(/\{data\.allowed && \(\s*<div className="min-w-0">\s*<McpHelp \/>/);
    expect(card.indexOf("<McpHelp />")).toBeGreaterThan(card.indexOf("<WebhooksSection hooks="));
    expect(card).toContain("{allowed && (\n        <form onSubmit={create}");
    const docs = readFileSync("docs/api.md", "utf8");
    expect(docs).toContain("AI assistants can use Outlly over MCP: see [mcp.md](mcp.md).");
    expect(docs).toContain("`GET /queue/next`");
  });

  test("a failed delivery doesn't repeat its HTTP code", () => {
    expect(card).toContain("{d.statusCode !== null && !d.error && ");
  });
});

// Cycle 3: the REST twin of the MCP tool next_queue_slot.
describe("GET /api/v1/queue/next", () => {
  const everyDayAt = async (userId: string, minute: number) => {
    for (let day = 0; day < 7; day++) await db.queueSlot.create({ data: { userId, day, minute } });
  };
  const next = (key?: string, query = "") => v1QueueNext.GET(call("GET", `/api/v1/queue/next${query}`, { key }), ctx());

  test("answers the next open slot in the studio's time zone, like the MCP tool", async () => {
    const { user } = await person();
    await everyDayAt(user.id, 9 * 60);
    const r = await next(await rawKey(user.id));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const { data } = await r.json();
    const { nextSlotFor } = await import("../lib/slots-server");
    const { reason, ...same } = data;
    expect(same).toEqual(await nextSlotFor({ id: user.id, timezone: user.timezone } as Parameters<typeof nextSlotFor>[0], new Date()));
    expect(reason).toBeNull();
    expect(data.slots).toBe(7);
    expect(new Date(data.at).getTime()).toBeGreaterThan(Date.now());
    expect(new Date(data.at).getTime() - Date.now()).toBeLessThanOrEqual(DAY);
  });

  test("?exclude= leaves the post being booked out of the taken times, as the studio route does", async () => {
    const { user, media } = await person();
    await everyDayAt(user.id, 9 * 60);
    const key = await rawKey(user.id);
    const first = (await (await next(key)).json()).data.at;
    const booked = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: "scheduled", scheduledAt: new Date(first), targets: { create: [{ platform: "instagram" }] } } });
    const moved = (await (await next(key)).json()).data.at;
    expect(new Date(moved).getTime()).toBeGreaterThan(new Date(first).getTime());
    expect((await (await next(key, `?exclude=${booked.id}`)).json()).data.at).toBe(first);
    expect((await next(key, "?exclude=not-a-post")).status).toBe(200);
  });

  test("no slots set: at is null, with a plain reason", async () => {
    const { user } = await person();
    const { data } = await (await next(await rawKey(user.id))).json();
    expect(data).toMatchObject({ at: null, slots: 0, reason: "No queue times are set. Add them in Settings > Queue slots." });
    expect(data.timezone).toBeString();
  });

  test("Free is refused with 402, and a bad or missing key with 401", async () => {
    const free = await person({ paid: false });
    const r = await next(await rawKey(free.user.id));
    expect(r.status).toBe(402);
    expect((await r.json()).error.code).toBe("plan_limit");
    const bad = await next("outl_" + "x".repeat(40));
    expect(bad.status).toBe(401);
    expect((await bad.json()).error.code).toBe("unauthorized");
    expect((await next()).status).toBe(401);
  });

  test("a member's key reads the owner's queue, and stops with the seat", async () => {
    const owner = await person();
    await everyDayAt(owner.user.id, 18 * 60);
    const t = tag();
    const member = await db.user.create({ data: { name: "M", email: `r1424q-${t}@test.dev`, passwordHash: "x" } });
    const seat = await db.teamMember.create({ data: { ownerId: owner.user.id, userId: member.id, email: member.email, role: "editor", status: "active", accountIds: JSON.stringify([owner.accounts.instagram.id]), tokenHash: `r1424q-${t}`, acceptedAt: new Date() } });
    const key = await rawKey(member.id, owner.user.id);
    const r = await next(key);
    expect(r.status).toBe(200);
    expect((await r.json()).data.slots).toBe(7);
    await db.teamMember.delete({ where: { id: seat.id } });
    expect((await next(key)).status).toBe(401);
  });

  test("REST and the MCP tool draw on one allowance: v1:<keyId>:queue.next, 60 a minute", async () => {
    const { user } = await person();
    const key = await rawKey(user.id);
    const row = (await keys.verifyApiKey(key))!;
    const { callTool } = await import("../lib/mcp/tools");
    const me = (await realAuth.apiKeyUser(user.id, user.id))!;
    const mcpCtx = { user: me, keyId: row.id, req: call("POST", "/api/v1/mcp", { key }) };
    for (let i = 0; i < 30; i++) expect((await callTool("next_queue_slot", {}, mcpCtx)).isError).toBe(false);
    for (let i = 0; i < 30; i++) expect((await next(key)).status).toBe(200);
    const over = await next(key);
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).toBeTruthy();
    const refused = await callTool("next_queue_slot", {}, mcpCtx);
    expect(refused.isError).toBe(true);
    expect((refused.structuredContent as { error: { code: string } }).error.code).toBe("rate_limited");
  });
});
