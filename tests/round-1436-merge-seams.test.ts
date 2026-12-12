/**
 * R1436: where wave 2 (text posts R1425, the Bluesky/Telegram kill switch R1426/R1427) meets wave 1 (public API and
 * webhooks R1424, MCP R1428, CSV import R1422) and R1431 (server-side queue booking).
 * 2a: a text post (mediaId null, no media) made in the studio reads right through GET /api/v1/posts, MCP and a webhook,
 * books into the queue; MCP create_post makes one too (phase 2), CSV import never does.
 * 2b: every way a post is scheduled or sent refuses a switched-off platform with 403 PLATFORM_OFF, and the post is
 * left as it was.
 * Phase 3 (R1434 Threads first reply, R1435 X counting) next to wave 2: one counter for text posts everywhere, the
 * first reply on text posts, the TOO_LONG code next to PLATFORM_OFF.
 */
import { afterAll, beforeAll, describe, expect, mock, setDefaultTimeout, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { nextOpenSlot, type Slot } from "../lib/slots";
import { importCsv } from "../lib/posts/csv";
import { readFileSync } from "node:fs";
import * as realRegistry from "../lib/social/registry";
import type { SocialPublisher } from "../lib/social/types";
import { charactersOver, ERROR_CODES, FIRST_COMMENT_LIMIT, humanError, platformCut, platformLength, PLATFORMS } from "../lib/domain";
import { storeOptions, TOPIC_REJECTED } from "../lib/target-options";
import { YouTubePublisher } from "../lib/social/youtube";
import { copyLimitIssues, xWeightedLength } from "../lib/posts/limits";
import { checksFor, platformLength as checksLength, type Draft } from "../lib/client/checks";
import { formatGate, textCounts, textTargets } from "../components/create/format-gate";
import { fieldsFor } from "../components/create/deck-logic";
import { bulkTargets } from "../lib/posts/bulk";
import { fitText, textRooms } from "../lib/ai/adapt";
import { ThreadsPublisher } from "../lib/social/threads";
import { XPublisher } from "../lib/social/x";
import { targetErrorCopy } from "../components/shared/errorCopy";
import { recoveryActions } from "../lib/posts/recovery";
import { failureCopy } from "../lib/retention/publishing-push";
import xFixture from "./fixtures/x-count.json";

// The route tests take 2 to 3 s alone; three test files at once (the full suite) pushed several past bun's 5 s.
setDefaultTimeout(20_000);

const jar = new Map<string, string>();
mock.module("next/headers", () => ({
  cookies: () => ({ get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined), getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));

const g = globalThis as unknown as { __r1436User?: unknown; __queueBackend?: unknown; __r1436Pub?: SocialPublisher };
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({
  ...realRegistry,
  publisherForAccount: (p: Parameters<typeof realFor>[0], a: Parameters<typeof realFor>[1]) => g.__r1436Pub ?? realFor(p, a),
}));
mock.module("../lib/auth", () => ({
  ...realAuth,
  getCurrentUser: async () => {
    const { apiPrincipal } = await import("../lib/api-principal");
    return apiPrincipal() ?? g.__r1436User ?? null;
  },
}));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let apiKeys: typeof import("../lib/api-keys");
let settings: typeof import("../lib/settings");
let platformKeys: typeof import("../lib/social/keys");
let slotsServer: typeof import("../lib/slots-server");
let v1Posts: typeof import("../app/api/v1/posts/route");
let v1Post: typeof import("../app/api/v1/posts/[id]/route");
let appPosts: typeof import("../app/api/posts/route");
let appLaunch: typeof import("../app/api/posts/[id]/launch/route");
let mcp: typeof import("../app/api/v1/mcp/route");
let handlers: typeof import("../lib/queue/handlers");
const jobs: { name: string; data: Record<string, unknown> }[] = [];
let previousBackend: unknown;

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string, data: Record<string, unknown>) => void jobs.push({ name, data }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  apiKeys = await import("../lib/api-keys");
  settings = await import("../lib/settings");
  platformKeys = await import("../lib/social/keys");
  slotsServer = await import("../lib/slots-server");
  v1Posts = await import("../app/api/v1/posts/route");
  v1Post = await import("../app/api/v1/posts/[id]/route");
  appPosts = await import("../app/api/posts/route");
  appLaunch = await import("../app/api/posts/[id]/launch/route");
  mcp = await import("../app/api/v1/mcp/route");
  handlers = await import("../lib/queue/handlers");
  await switches(false);
}, 60_000);
afterAll(async () => {
  g.__queueBackend = previousBackend;
  delete g.__r1436User;
  delete g.__r1436Pub;
  globalThis.fetch = realFetch;
  await switches(false);
});

async function switches(on: boolean) {
  await settings.saveConfig("platforms", { bluesky: { on }, telegram: { on } } as never);
  platformKeys.__setKeys(await platformKeys.loadKeys());
}

const DAY = 86_400_000;
const realFetch = globalThis.fetch;
let n = 0;
const tag = () => `${Date.now()}-${++n}`;
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

async function person(platforms: string[]) {
  const t = tag();
  const user = await db.user.create({ data: { name: `M${t}`, email: `r1436-${t}@example.test`, passwordHash: "x", timezone: "UTC" } });
  const plan = await db.plan.create({ data: { slug: `r1436-${t}`, name: "Creator", priceMinor: 100, state: "hidden" } });
  await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 400 * DAY) } });
  const accounts: Record<string, { id: string }> = {};
  for (const platform of platforms)
    accounts[platform] = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${t}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
  return { user, accounts };
}
type Person = Awaited<ReturnType<typeof person>>;
const session = (u: { id: string; createdAt: Date; timezone: string }) => ({ ...u, role: "owner", joinedAt: u.createdAt, actor: null, scope: null }) as unknown as import("../lib/auth").SessionUser;
const media = (userId: string) =>
  db.media.create({ data: { userId, originalFilename: "a.mp4", storageKey: `r1436/${tag()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
async function videoDraft(p: Person, platforms: string[], extra: { status?: string; scheduledAt?: Date } = {}) {
  const m = await media(p.user.id);
  return db.post.create({
    data: { userId: p.user.id, mediaId: m.id, title: "seam", ...extra, targets: { create: platforms.map((platform) => ({ platform, socialAccountId: p.accounts[platform].id, caption: "hi", title: "t" })) } },
  });
}
async function apiKey(userId: string) {
  const k = apiKeys.newKey();
  await db.apiKey.create({ data: { userId, ownerId: userId, name: "test", prefix: k.prefix, hash: k.hash } });
  return k.key;
}
const call = (method: string, path: string, key: string, body?: unknown) =>
  new NextRequest(`https://www.outlly.test${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json", authorization: `Bearer ${key}` } });
const studio = (method: string, path: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" } });
const ctx = (id = "") => ({ params: { id } });

const everyDay = (...times: string[]): Slot[] => [0, 1, 2, 3, 4, 5, 6].flatMap((day) => times.map((time) => ({ day, time })));
/** Hourly slots half an hour off the clock, so no slot sits on the lead-time edge while a test runs. */
function hourlySlots(now = new Date()) {
  const minute = (Math.round((now.getUTCMinutes() + 30) / 5) * 5) % 60;
  return everyDay(...Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:${String(minute).padStart(2, "0")}`));
}
async function setSlots(userId: string, slots: Slot[]) {
  await db.queueSlot.deleteMany({ where: { userId } });
  for (const s of slots) await db.queueSlot.create({ data: { userId, day: s.day, minute: Number(s.time.slice(0, 2)) * 60 + Number(s.time.slice(3)) } });
}

const MODERN = "2026-07-28";
type ToolResult = { isError: boolean; structuredContent: Record<string, any> };
const rpc = (key: string, method: string, params: Record<string, unknown>, name?: string) =>
  mcp
    .POST(
      new NextRequest("https://www.outlly.test/api/v1/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}`, "mcp-protocol-version": MODERN, "mcp-method": method, ...(name ? { "mcp-name": name } : {}) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {} } } }),
      }),
      { params: {} } as never,
    )
    .then(async (r) => (await r.json()).result);
const tool = (key: string, name: string, args: Record<string, unknown>) => rpc(key, "tools/call", { name, arguments: args }, name) as Promise<ToolResult>;
async function platformEnum(key: string) {
  const { tools } = (await rpc(key, "tools/list", {})) as { tools: { name: string; inputSchema: any }[] };
  const create = tools.find((t) => t.name === "create_post")!;
  return { platforms: create.inputSchema.properties.targets.items.properties.platform.enum as string[], formats: create.inputSchema.properties.format.enum as string[], required: create.inputSchema.required as string[] };
}

/** A text post saved through the studio's own route, the way the text composer saves it. */
async function studioTextPost(p: Person) {
  g.__r1436User = session(p.user);
  const r = await appPosts.POST(studio("POST", "/api/posts", { format: "text", targets: [{ platform: "threads", caption: "Doors open at nine." }, { platform: "linkedin", caption: "Doors open at nine." }] }), ctx());
  expect(r.status).toBe(200);
  const id = ((await r.json()) as { post: { id: string } }).post.id;
  const row = await db.post.findUniqueOrThrow({ where: { id } });
  expect(row.mediaId).toBeNull();
  expect(row.format).toBe("text");
  return id;
}

describe("R1436 2a: a studio text post through wave 1 and R1431", () => {
  test("GET /api/v1/posts and /posts/:id read it with format text, mediaId null and no items", async () => {
    const p = await person(["threads", "linkedin"]);
    const id = await studioTextPost(p);
    const key = await apiKey(p.user.id);
    const list = await v1Posts.GET(call("GET", "/api/v1/posts", key), ctx());
    expect(list.status).toBe(200);
    const row = ((await list.json()) as { data: any[] }).data.find((x) => x.id === id);
    expect(row).toMatchObject({ format: "text", mediaId: null, items: [], status: "draft" });
    expect(row.targets.map((t: { platform: string }) => t.platform)).toEqual(["threads", "linkedin"]);
    const one = await v1Post.GET(call("GET", `/api/v1/posts/${id}`, key), ctx(id));
    expect(one.status).toBe(200);
    expect((await one.json()).data).toMatchObject({ id, format: "text", mediaId: null, items: [] });
  });

  test("MCP get_post and list_posts read it the same way", async () => {
    const p = await person(["threads", "linkedin"]);
    const id = await studioTextPost(p);
    const key = await apiKey(p.user.id);
    const got = await tool(key, "get_post", { postId: id });
    expect(got.isError).toBe(false);
    expect(got.structuredContent.data).toMatchObject({ id, format: "text", mediaId: null, items: [] });
    const listed = await tool(key, "list_posts", {});
    expect(listed.isError).toBe(false);
    expect(listed.structuredContent.data.find((x: { id: string }) => x.id === id)).toMatchObject({ format: "text", mediaId: null });
  });

  test("the studio's queue booking (queue: true) books it, and the post.scheduled webhook carries it with mediaId null", async () => {
    const p = await person(["threads", "linkedin"]);
    await db.webhook.create({ data: { userId: p.user.id, url: "https://hooks.example.test/outlly", secret: "s", events: JSON.stringify(["post.scheduled"]) } });
    const slots = hourlySlots();
    await setSlots(p.user.id, slots);
    const first = nextOpenSlot(slots, "UTC", new Date(), [])!;
    const id = await studioTextPost(p);
    const r = await appLaunch.POST(studio("POST", `/api/posts/${id}/launch`, { mode: "schedule", confirmed: true, queue: true, scheduledAt: first.toISOString() }), ctx(id));
    expect(r.status).toBe(202);
    const body = (await r.json()) as { post: { status: string; scheduledAt: string }; queue: { at: string; moved: boolean } };
    expect(body.post.status).toBe("scheduled");
    expect(body.queue).toMatchObject({ at: first.toISOString(), moved: false });
    const hook = await db.webhook.findFirstOrThrow({ where: { userId: p.user.id } });
    const deliveries = await db.webhookDelivery.findMany({ where: { webhookId: hook.id } });
    expect(deliveries.length).toBe(1);
    const payload = JSON.parse(deliveries[0].payload);
    expect(payload.event).toBe("post.scheduled");
    expect(payload.data.post).toMatchObject({ id, format: "text", mediaId: null, items: [], status: "scheduled", scheduledAt: first.toISOString() });
  });

  test("PATCH /api/v1/posts/:id with schedule queue books a text draft", async () => {
    const p = await person(["threads", "linkedin"]);
    const slots = hourlySlots();
    await setSlots(p.user.id, slots);
    const id = await studioTextPost(p);
    const key = await apiKey(p.user.id);
    const r = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${id}`, key, { schedule: "queue" }), ctx(id));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.data).toMatchObject({ id, format: "text", mediaId: null, status: "scheduled" });
    expect(body.queue.at).toBe(body.data.scheduledAt);
  });

  test("MCP create_post makes a text post: the tool list offers format text with mediaId optional, and a draft and a queue booking save with mediaId null", async () => {
    const p = await person(["threads", "x"]);
    await setSlots(p.user.id, hourlySlots());
    const key = await apiKey(p.user.id);
    const { formats, required } = await platformEnum(key);
    // R1445 added "document" (a LinkedIn PDF; refused while its switch is off).
    expect(formats).toEqual(["video", "photo", "carousel", "story", "text", "document"]);
    expect(required).not.toContain("mediaId");
    const draft = await tool(key, "create_post", { format: "text", targets: [{ platform: "threads", caption: "Words only." }, { platform: "x", caption: "Words only." }] });
    expect(draft.isError).toBe(false);
    expect(draft.structuredContent.data).toMatchObject({ format: "text", mediaId: null, items: [], status: "draft" });
    const queued = await tool(key, "create_post", { format: "text", targets: [{ platform: "threads", caption: "Queued words." }], send: "queue", idempotencyKey: `k-${tag()}` });
    expect(queued.isError).toBe(false);
    expect(queued.structuredContent.data).toMatchObject({ format: "text", mediaId: null, status: "scheduled" });
    const rows = await db.post.findMany({ where: { userId: p.user.id } });
    expect(rows.map((r) => [r.format, r.mediaId])).toEqual([["text", null], ["text", null]]);
  });

  test("MCP create_post holds a text post to the same rules as the API: no file, a caption everywhere, nothing saved when refused", async () => {
    const p = await person(["threads"]);
    const key = await apiKey(p.user.id);
    const withFile = await tool(key, "create_post", { mediaId: (await media(p.user.id)).id, format: "text", targets: [{ platform: "threads", caption: "Words only." }] });
    expect(withFile.isError).toBe(true);
    expect(withFile.structuredContent.error.code).toBe("validation");
    const noWords = await tool(key, "create_post", { format: "text", targets: [{ platform: "threads" }] });
    expect(noWords.isError).toBe(true);
    expect(noWords.structuredContent.error.code).toBe("validation");
    const noFormat = await tool(key, "create_post", { targets: [{ platform: "threads", caption: "Words only." }] });
    expect(noFormat.isError).toBe(true);
    expect(noFormat.structuredContent.error.code).toBe("validation");
    expect(await db.post.count({ where: { userId: p.user.id } })).toBe(0);
  });

  test("CSV import needs a file on every row, so it never makes a text post", () => {
    const out = importCsv("file,caption,platforms\n,Words only.,threads\n", { tz: "UTC", now: Date.now(), connected: ["threads"], defaults: ["threads"], noX: null });
    expect(out.error).toBeNull();
    expect(out.rows[0].errors).toContain("No file name. Put the video's file name in the file column.");
  });
});

describe("R1436 2b: the kill switch on every way a post is scheduled or sent (switched off, owner not a super admin)", () => {
  const OFF = { status: 403, code: "platform_off" };

  test("v1 POST: draft, scheduledAt and schedule queue are refused, nothing is saved", async () => {
    const p = await person(["instagram", "bluesky"]);
    await setSlots(p.user.id, hourlySlots());
    const key = await apiKey(p.user.id);
    const m = await media(p.user.id);
    const base = { mediaId: m.id, targets: [{ platform: "instagram", caption: "hi" }, { platform: "bluesky", caption: "hi" }] };
    const before = jobs.length;
    for (const extra of [{}, { scheduledAt: new Date(Date.now() + 3 * 3600_000).toISOString() }, { schedule: "queue" }]) {
      const r = await v1Posts.POST(call("POST", "/api/v1/posts", key, { ...base, ...extra }), ctx());
      const body = await r.json();
      expect({ status: r.status, code: body.error.code }).toEqual(OFF);
      expect(body.error.message).toBe("Bluesky isn't open on Outlly yet.");
    }
    expect(await db.post.count({ where: { userId: p.user.id } })).toBe(0);
    expect(jobs.length).toBe(before);
  });

  test("v1 PATCH: schedule queue and scheduledAt are refused; a draft stays a draft, a booked post keeps its time and job", async () => {
    const p = await person(["instagram", "telegram"]);
    await setSlots(p.user.id, hourlySlots());
    const key = await apiKey(p.user.id);
    const draft = await videoDraft(p, ["instagram", "telegram"]);
    for (const body of [{ schedule: "queue" }, { scheduledAt: new Date(Date.now() + 5 * 3600_000).toISOString() }]) {
      const r = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${draft.id}`, key, body), ctx(draft.id));
      expect({ status: r.status, code: (await r.json()).error.code }).toEqual(OFF);
    }
    const still = await db.post.findUniqueOrThrow({ where: { id: draft.id } });
    expect({ status: still.status, scheduledAt: still.scheduledAt }).toEqual({ status: "draft", scheduledAt: null });
    const was = new Date(Date.now() + 7 * 3600_000);
    const booked = await videoDraft(p, ["instagram", "telegram"], { status: "scheduled", scheduledAt: was });
    const before = jobs.length;
    const r = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${booked.id}`, key, { schedule: "queue" }), ctx(booked.id));
    expect({ status: r.status, code: (await r.json()).error.code }).toEqual(OFF);
    const after = await db.post.findUniqueOrThrow({ where: { id: booked.id } });
    expect({ status: after.status, at: iso(after.scheduledAt) }).toEqual({ status: "scheduled", at: was.toISOString() });
    expect(jobs.length).toBe(before);
  });

  test("studio launch with queue: true is refused and the draft is untouched", async () => {
    const p = await person(["instagram", "bluesky"]);
    const slots = hourlySlots();
    await setSlots(p.user.id, slots);
    const draft = await videoDraft(p, ["instagram", "bluesky"]);
    g.__r1436User = session(p.user);
    const at = nextOpenSlot(slots, "UTC", new Date(), [])!;
    const r = await appLaunch.POST(studio("POST", `/api/posts/${draft.id}/launch`, { mode: "schedule", confirmed: true, queue: true, scheduledAt: at.toISOString() }), ctx(draft.id));
    expect(r.status).toBe(403);
    expect((await r.json()).code).toBe("PLATFORM_OFF");
    const still = await db.post.findUniqueOrThrow({ where: { id: draft.id } });
    expect({ status: still.status, scheduledAt: still.scheduledAt }).toEqual({ status: "draft", scheduledAt: null });
  });

  test("bookNextSlot itself refuses before it books, so nothing has to be put back", async () => {
    const p = await person(["instagram", "telegram"]);
    await setSlots(p.user.id, hourlySlots());
    const was = new Date(Date.now() + 9 * 3600_000);
    const booked = await videoDraft(p, ["instagram", "telegram"], { status: "scheduled", scheduledAt: was });
    const before = jobs.length;
    const e = await slotsServer.bookNextSlot(session(p.user), booked.id).then(() => null, (x) => x);
    expect(e).toMatchObject({ status: 403, code: "PLATFORM_OFF" });
    const after = await db.post.findUniqueOrThrow({ where: { id: booked.id } });
    expect({ status: after.status, at: iso(after.scheduledAt) }).toEqual({ status: "scheduled", at: was.toISOString() });
    expect(jobs.length).toBe(before);
  });

  test("MCP create_post: draft, schedule and queue are refused with platform_off, nothing is saved", async () => {
    const p = await person(["instagram", "bluesky"]);
    await setSlots(p.user.id, hourlySlots());
    const key = await apiKey(p.user.id);
    const m = await media(p.user.id);
    const base = { mediaId: m.id, targets: [{ platform: "instagram", caption: "hi" }, { platform: "bluesky", caption: "hi" }] };
    for (const extra of [{}, { send: "schedule", scheduledAt: new Date(Date.now() + 3 * 3600_000).toISOString(), idempotencyKey: `k-${tag()}` }, { send: "queue", idempotencyKey: `k-${tag()}` }]) {
      const r = await tool(key, "create_post", { ...base, ...extra });
      expect(r.isError).toBe(true);
      expect(r.structuredContent.error.code).toBe("platform_off");
    }
    expect(await db.post.count({ where: { userId: p.user.id } })).toBe(0);
  });

  test("MCP and v1 text posts to Bluesky or Telegram are refused with platform_off, nothing is saved", async () => {
    const p = await person(["threads", "bluesky", "telegram"]);
    const key = await apiKey(p.user.id);
    for (const platform of ["bluesky", "telegram"]) {
      const targets = [{ platform: "threads", caption: "hi" }, { platform, caption: "hi" }];
      const r = await tool(key, "create_post", { format: "text", targets });
      expect(r.isError).toBe(true);
      expect(r.structuredContent.error.code).toBe("platform_off");
      const v = await v1Posts.POST(call("POST", "/api/v1/posts", key, { format: "text", targets }), ctx());
      expect({ status: v.status, code: (await v.json()).error.code }).toEqual(OFF);
    }
    expect(await db.post.count({ where: { userId: p.user.id } })).toBe(0);
  });

  test("MCP tools/list leaves Bluesky and Telegram out of the platform list while they are off, and lists them when on", async () => {
    const p = await person(["instagram"]);
    const key = await apiKey(p.user.id);
    const off = (await platformEnum(key)).platforms;
    expect(off).not.toContain("bluesky");
    expect(off).not.toContain("telegram");
    expect(off).toContain("instagram");
    await switches(true);
    try {
      const on = (await platformEnum(key)).platforms;
      expect(on).toContain("bluesky");
      expect(on).toContain("telegram");
    } finally {
      await switches(false);
    }
  });

  test("CSV import names Bluesky and Telegram only to someone who has them connected", () => {
    const ctxFor = (connected: ("instagram" | "bluesky")[]) => ({ tz: "UTC", now: Date.now(), connected, defaults: ["instagram" as const], noX: null });
    const without = importCsv("file,platforms\na.mp4,myspace\n", ctxFor(["instagram"])).rows[0].errors.join(" ");
    expect(without).toContain('"myspace" isn\'t a place Outlly posts to.');
    expect(without).not.toContain("bluesky");
    expect(without).not.toContain("telegram");
    expect(importCsv("file,platforms\na.mp4,myspace\n", ctxFor(["instagram", "bluesky"])).rows[0].errors.join(" ")).toContain("bluesky");
  });

  test("the CSV booking path (/api/posts/bulk) is refused before any post is made", async () => {
    const p = await person(["instagram", "bluesky"]);
    const { POST } = await import("../app/api/posts/bulk/route");
    g.__r1436User = session(p.user);
    const m = await media(p.user.id);
    const r = await POST(studio("POST", "/api/posts/bulk", { platforms: ["instagram", "bluesky"], items: [{ mediaId: m.id, scheduledAt: new Date(Date.now() + 4 * 3600_000).toISOString() }] }), ctx());
    expect(r.status).toBe(403);
    expect((await r.json()).code).toBe("PLATFORM_OFF");
    expect(await db.post.count({ where: { userId: p.user.id } })).toBe(0);
  });
});

describe("R1436 phase 2 e: R1432 X numbers next to wave 2 text posts and the Bluesky/Telegram platforms", () => {
  const H = 3600_000;
  const realFetch = globalThis.fetch;
  let xCalls: string[] = [];
  async function xOn(on: boolean) {
    const xn = await import("../lib/insights/x-numbers");
    await db.setting.deleteMany({ where: { OR: [{ key: { in: ["x-numbers:pause", "x-numbers:call"] } }, { key: { startsWith: "x-numbers:used:" } }, { key: { startsWith: "x-numbers:refresh:" } }] } });
    await xn.saveXNumbersConfig({ enabled: on, monthlyReads: 10_000 });
  }
  async function published(p: Person, platform: string, extra: { format?: string; mediaId?: string | null; at?: Date; views?: number } = {}) {
    const t = tag();
    const post = await db.post.create({ data: { userId: p.user.id, format: extra.format ?? "text", mediaId: extra.mediaId ?? null, status: "published", title: null } });
    const target = await db.postTarget.create({
      data: { postId: post.id, platform, socialAccountId: p.accounts[platform].id, caption: `Words for ${platform}.`, platformStatus: "published", platformPostId: `${platform}-${t}`, platformUrl: `https://example.test/${platform}/${t}`, publishedAt: extra.at ?? new Date(Date.now() - 2 * H) },
    });
    if (extra.views !== undefined) await db.targetMetric.create({ data: { targetId: target.id, views: extra.views } });
    return { post, target };
  }

  test("an X text post (no media) is read by the X numbers sheet and the post sheet like a video post", async () => {
    await xOn(true);
    xCalls = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const u = new URL(String(input instanceof Request ? input.url : input));
      xCalls.push(u.pathname);
      const ids = (u.searchParams.get("ids") ?? "").split(",").filter(Boolean);
      return new Response(JSON.stringify({ data: ids.map((id) => ({ id, text: "t", public_metrics: { impression_count: 900, like_count: 12, reply_count: 3, retweet_count: 2, quote_count: 1, bookmark_count: 4 } })) }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      const p = await person(["x"]);
      const { post, target } = await published(p, "x");
      const insights = await import("../lib/insights/post");
      const row = await db.postTarget.findUniqueOrThrow({ where: { id: target.id }, include: { socialAccount: true } });
      const sheet = await insights.targetInsights(row, { refresh: true });
      expect(sheet.status).toBe("live");
      expect(sheet.metrics).toMatchObject({ views: 900, likes: 12, comments: 3, shares: 3, saves: 4 });
      expect(xCalls).toEqual(["/2/tweets"]);
      const opened = await insights.postInsights(p.user.id, post.id);
      expect(opened.targets.map((x) => x.platform)).toEqual(["x"]);
      expect(opened.targets[0].metrics.likes).toBe(12);
      expect(xCalls.length).toBe(1);
    } finally {
      globalThis.fetch = realFetch;
      await xOn(false);
    }
  }, 30_000);

  test("Bluesky and Telegram targets: the sheet answers without a platform call while they are off; best time, the weekly report and Home count them, no broken row", async () => {
    xCalls = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      xCalls.push(String(input instanceof Request ? input.url : input));
      return new Response("{}", { status: 500 });
    }) as typeof fetch;
    try {
      const p = await person(["bluesky", "telegram", "x"]);
      const sky = await published(p, "bluesky", { views: 40 });
      const tg = await published(p, "telegram", { views: 60 });
      await published(p, "x", { views: 5000 });
      const old = await published(p, "telegram", { at: new Date(Date.now() - 30 * 86_400_000), views: 300 });
      const insights = await import("../lib/insights/post");
      for (const t of [sky, tg]) {
        const opened = await insights.postInsights(p.user.id, t.post.id);
        expect(opened.targets).toHaveLength(1);
        expect(opened.targets[0].status).toBe("unavailable");
        // wave 2: Bluesky is read only while switched on; Telegram has no per-post numbers
        expect(opened.targets[0].message).toBe(t === sky ? "Bluesky is switched off on Outlly right now, so there are no live numbers." : "Outlly can't read per-post analytics from Telegram yet. Open the post on Telegram to see them.");
      }
      expect(xCalls).toEqual([]);
      const { getBestTimes } = await import("../lib/schedule/best-time-server");
      expect((await getBestTimes(p.user.id, ["bluesky", "telegram"], "UTC")).samples).toBe(3);
      const { weeklyStats } = await import("../lib/reports/weekly");
      const w = await weeklyStats(p.user.id);
      expect(w.published).toBe(2);
      expect(w.byPlatform.map((b) => b.platform).sort()).toEqual(["Bluesky", "Telegram"]);
      expect(w.views).toBe(100);
      const { homeRetention } = await import("../lib/retention/home");
      const home = await homeRetention({ id: p.user.id, postingGoal: 3, timezone: "UTC" });
      const recycled = home.recycle.find((r) => r.id === old.post.id)!;
      expect(recycled).toMatchObject({ views: 300, thumb: null, platforms: ["telegram"] });
      expect(recycled.words).toContain("Words for telegram.");
    } finally {
      globalThis.fetch = realFetch;
    }
  }, 30_000);
});

describe("R1436 phase 2 f: the plan gate covers the new paths", () => {
  test("a Free key is refused 402 plan_limit on PATCH /posts/:id, POST /media/uploads and the MCP endpoint, before any work", async () => {
    const user = await db.user.create({ data: { name: "Free", email: `r1436-free-${tag()}@example.test`, passwordHash: "x", timezone: "UTC" } });
    const key = await apiKey(user.id);
    const draft = await db.post.create({ data: { userId: user.id, format: "text", title: "free" } });
    const patch = await v1Post.PATCH(call("PATCH", `/api/v1/posts/${draft.id}`, key, { schedule: "queue" }), ctx(draft.id));
    expect({ status: patch.status, code: (await patch.json()).error.code }).toEqual({ status: 402, code: "plan_limit" });
    const uploads = await import("../app/api/v1/media/uploads/route");
    const up = await uploads.POST(call("POST", "/api/v1/media/uploads", key, { name: "a.mp4", type: "video/mp4", size: 20 * 1024 * 1024 }), ctx());
    expect({ status: up.status, code: (await up.json()).error.code }).toEqual({ status: 402, code: "plan_limit" });
    const res = await mcp.POST(
      new NextRequest("https://www.outlly.test/api/v1/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}`, "mcp-protocol-version": MODERN, "mcp-method": "tools/call", "mcp-name": "start_upload" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "start_upload", arguments: { name: "a.mp4", size: 1000, idempotencyKey: "free-1" }, _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {} } } }),
      }),
      { params: {} } as never,
    );
    expect(res.status).toBe(402);
    expect(await db.media.count({ where: { userId: user.id } })).toBe(0);
    expect((await db.post.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("draft");
  });
});

describe("R1436 phase 2 c: account webhooks for the credential platforms (switched on)", () => {
  test("connecting Telegram through the credentials form sends account.connected (new), and connecting it again after it needed reconnecting sends reconnected", async () => {
    const net = await import("../lib/net/assert-public");
    const pinned = await import("../lib/net/pinned-fetch");
    const realLookup = net.resolver.lookup;
    const realSend = pinned.pinnedTransport.send;
    const realFetch = globalThis.fetch;
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    pinned.pinnedTransport.send = pinned.fetchTransportForTests();
    net.resolver.lookup = async () => [{ address: "93.184.216.34" }];
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/getMe")) return json({ ok: true, result: { id: 123456789, is_bot: true, username: "outlly_test_bot" } });
      if (url.endsWith("/getChat")) return json({ ok: true, result: { id: -1001234567890, type: "channel", title: "Outlly demo", username: "outllydemo" } });
      if (url.endsWith("/getChatMember")) return json({ ok: true, result: { status: "administrator", can_post_messages: true } });
      return json({ ok: false, error_code: 404, description: "Not Found" }, 404);
    }) as typeof fetch;
    await switches(true);
    try {
      const p = await person([]);
      const hook = await db.webhook.create({ data: { userId: p.user.id, url: "https://hooks.example.test/outlly", secret: "s", events: JSON.stringify(["account.connected", "account.disconnected"]) } });
      g.__r1436User = session(p.user);
      const cred = await import("../app/api/accounts/[platform]/credentials/route");
      const connect = () => cred.POST(studio("POST", "/api/accounts/telegram/credentials", { botToken: "123456789:TEST-fake-token-for-tests_0000000000", chat: "@outllydemo" }), { params: Promise.resolve({ platform: "telegram" }) } as never);
      expect((await connect()).status).toBe(201);
      const acct = await db.socialAccount.findFirstOrThrow({ where: { userId: p.user.id, platform: "telegram" } });
      const events = async () => (await db.webhookDelivery.findMany({ where: { webhookId: hook.id }, orderBy: { createdAt: "asc" } })).map((d) => JSON.parse(d.payload));
      let got = await events();
      expect(got.map((e) => [e.event, e.data.cause, e.data.account.platform])).toEqual([["account.connected", "new", "telegram"]]);
      expect(JSON.stringify(got)).not.toContain("TEST-fake-token");
      await db.socialAccount.update({ where: { id: acct.id }, data: { status: "needs_reconnect" } });
      expect((await connect()).status).toBe(201);
      got = await events();
      expect(got.map((e) => [e.event, e.data.cause])).toEqual([["account.connected", "new"], ["account.connected", "reconnected"]]);
      expect((await connect()).status).toBe(201);
      expect((await events()).length).toBe(2);
    } finally {
      globalThis.fetch = realFetch;
      net.resolver.lookup = realLookup;
      pinned.pinnedTransport.send = realSend;
      await switches(false);
    }
  }, 30_000);
});

const E = "\u{1F600}"; // 4 bytes: Threads counts it as 4
const CJK = "\u65e5"; // X counts it as 2
const fakeFetch = () => {
  const calls: { url: string; body: string }[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: String(init?.body ?? "") });
    const json = String(url).includes("/tweets") ? { data: { id: "tw1" } } : { id: "c1" };
    return new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return calls;
};
const pubCtx = (caption: string, hashtags = "") =>
  ({ account: { platformUserId: "me1", accessToken: "tok", username: "@maker" }, media: null, format: "text", content: { caption, hashtags } }) as never;

describe("R1436 phase 3 a: text posts on X and Threads are counted and cut the platform's way everywhere", () => {
  test("one X counter: the wave 2 name (xWeightedLength) and the studio checks give the R1435 count on every fixture case", () => {
    for (const c of xFixture.cases as { text: string }[]) {
      expect(xWeightedLength(c.text)).toBe(platformLength("x", c.text));
      expect(checksLength("x", c.text)).toBe(platformLength("x", c.text));
    }
    expect(checksLength("threads", E)).toBe(4);
    expect(checksLength("bluesky", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}")).toBe(1);
    expect(checksLength("linkedin", "a(b)")).toBe(6);
  });

  test("the text composer's counter and gate count X and Threads their own way", () => {
    const xs = CJK.repeat(141);
    const [x] = textCounts({ caption: xs, hashtags: "" }, ["x"]);
    expect(x).toMatchObject({ used: 282, limit: 280, left: -2 });
    const [th] = textCounts({ caption: E.repeat(126), hashtags: "" }, ["threads"]);
    expect(th).toMatchObject({ used: 504, limit: 500 });
    expect(textCounts({ caption: E.repeat(125), hashtags: "" }, ["threads"])[0].left).toBe(0);
    const gate = formatGate("text", [], { caption: xs, hashtags: "" }, [{ platform: "x", connected: true }]);
    expect(gate.ready).toBe(false);
    expect(gate.errors.join(" ")).toContain("X counts some letters as two and every link as 23.");
    expect(formatGate("text", [], { caption: E.repeat(125), hashtags: "" }, [{ platform: "threads", connected: true }]).ready).toBe(true);
    expect(formatGate("text", [], { caption: E.repeat(126), hashtags: "" }, [{ platform: "threads", connected: true }]).errors.join(" ")).toContain("Threads counts an emoji as more than one.");
  });

  test("the server guard (booking, send, v1, MCP) refuses an over-limit text post in the platform's count", () => {
    const x = copyLimitIssues({ platform: "x", caption: CJK.repeat(141) }, "text");
    expect(x.map((i) => i.message)).toEqual([`The X post is ${charactersOver(2)} its 280 character limit. X counts some letters as two and every link as 23.`]);
    expect(copyLimitIssues({ platform: "x", caption: CJK.repeat(140) }, "text")).toEqual([]);
    expect(copyLimitIssues({ platform: "threads", caption: E.repeat(126) }, "text")[0].message).toContain("Threads counts an emoji as more than one.");
    expect(copyLimitIssues({ platform: "threads", caption: E.repeat(125) }, "text")).toEqual([]);
  });

  test("v1 POST schedules no Threads text post over 500 as Threads counts it; the draft is kept unbooked", async () => {
    const p = await person(["threads"]);
    const key = await apiKey(p.user.id);
    const at = new Date(Date.now() + 3 * DAY).toISOString();
    const r = await v1Posts.POST(call("POST", "/api/v1/posts", key, { format: "text", scheduledAt: at, targets: [{ platform: "threads", caption: E.repeat(126) }] }), ctx());
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
    const err = JSON.stringify(await r.json());
    expect(err).toContain("Threads");
    const kept = await db.post.findMany({ where: { userId: p.user.id } });
    expect(kept.map((k) => [k.status, k.scheduledAt])).toEqual([["draft", null]]);
    expect(err).toContain(kept[0].id);
    const ok = await v1Posts.POST(call("POST", "/api/v1/posts", key, { format: "text", scheduledAt: at, targets: [{ platform: "threads", caption: E.repeat(125) }] }), ctx());
    expect(ok.status).toBeLessThan(300);
  });

  test("the publishers' text branch: Threads TEXT container and X text post never go over, cut between whole emoji", async () => {
    try {
      const calls = fakeFetch();
      await new ThreadsPublisher().upload(pubCtx(E.repeat(130)));
      const sent = new URLSearchParams(calls[0].body);
      expect(sent.get("media_type")).toBe("TEXT");
      expect(sent.get("text")).toBe(E.repeat(125));
      const xc = fakeFetch();
      const ref = await new XPublisher().upload(pubCtx(`${CJK.repeat(150)}`));
      expect(xc).toHaveLength(0);
      await new XPublisher().publish(pubCtx(CJK.repeat(150)), ref as string);
      const body = JSON.parse(xc[0].body);
      expect(body.text).toBe(CJK.repeat(140));
      expect("media" in body).toBe(false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("CSV, bulk and the AI text fit count the platform's way", () => {
    const csv = importCsv(`file,caption,platforms\na.mp4,${E.repeat(126)},threads\n`, { tz: "UTC", now: Date.now(), connected: ["threads"], defaults: ["threads"], noX: null });
    expect(csv.rows[0].errors.join(" ")).toContain("counts as 504 characters on Threads");
    const [t] = bulkTargets({ title: "t", caption: E.repeat(130), hashtags: "" }, ["threads"]);
    expect(platformLength("threads", t.caption!)).toBeLessThanOrEqual(500);
    const rooms = textRooms(["x", "threads"]);
    const fitted = fitText(`${CJK.repeat(100)} ${CJK.repeat(100)}\n${E.repeat(10)}`, rooms);
    expect(platformLength("x", fitted)).toBeLessThanOrEqual(280);
    expect(platformLength("threads", fitted)).toBeLessThanOrEqual(500);
    expect(readFileSync("lib/ai/creative.ts", "utf8")).toContain('platformCut("x", x, 280)');
    expect(readFileSync("lib/ai/adapt.ts", "utf8")).toContain("platformLength(r.platform, text)");
  });

  test("Bluesky and LinkedIn keep wave 2's count in the one counter; every place but X and Threads cuts as before", () => {
    expect(platformLength("bluesky", "a\u{1F468}\u200D\u{1F469}\u200D\u{1F467}b")).toBe(3);
    expect(platformLength("linkedin", "ab(cd)")).toBe(8);
    for (const p of ["bluesky", "linkedin", "instagram", "telegram"]) expect(platformCut(p, "abcdef", 3)).toBe("abc");
  });
});

describe("R1436 phase 3 b: the Threads first reply (R1434) on wave 2 text posts", () => {
  const draft = (o: Partial<Draft> = {}): Draft => ({ enabled: true, title: "", caption: "hi", description: "", hashtags: "", firstComment: "", note: "", reviewed: false, ...o });

  test("a text post saves the first reply for X and Threads only; Bluesky, Telegram, LinkedIn and Facebook show and keep none", () => {
    const out = textTargets({ caption: "Launch", hashtags: "", firstComment: " Link below " }, ["x", "threads", "bluesky", "telegram", "linkedin", "facebook"]);
    expect(Object.fromEntries(out.map((t) => [t.platform, t.firstComment]))).toEqual({ x: "Link below", threads: "Link below", bluesky: null, telegram: null, linkedin: null, facebook: null });
    expect(fieldsFor("threads").firstComment).toMatchObject({ label: "First reply", limit: 500 });
    expect(fieldsFor("bluesky").firstComment).toBeNull();
    expect(fieldsFor("telegram").firstComment).toBeNull();
    const ui = readFileSync("components/create/FormatComposer.tsx", "utf8");
    expect(ui).toContain("on.filter(firstCommentIsReply)");
    expect(ui).not.toContain('on.includes("x") && (');
  });

  test("the first reply limit is Threads' 500 as Threads counts it, in the editor and the guard", () => {
    expect(FIRST_COMMENT_LIMIT.threads).toBe(500);
    expect(checksFor("threads", draft({ firstComment: E.repeat(125) }), null).some((c) => c.field === "firstComment")).toBe(false);
    expect(checksFor("threads", draft({ firstComment: E.repeat(126) }), null).find((c) => c.field === "firstComment")?.text).toBe("First reply is 4 characters over Threads's limit. Threads counts an emoji as more than one.");
    expect(copyLimitIssues({ platform: "threads", caption: "hi", firstComment: E.repeat(126) }, "text").map((i) => i.message).join(" ")).toContain("first reply on Threads");
  });

  test("the studio saves a Threads text post with its first reply, and going live sends it as a reply", async () => {
    const p = await person(["threads"]);
    g.__r1436User = session(p.user);
    const r = await appPosts.POST(studio("POST", "/api/posts", { format: "text", targets: [{ platform: "threads", caption: "Doors open.", firstComment: "Tickets in the reply" }] }), ctx());
    expect(r.status).toBe(200);
    const id = ((await r.json()) as { post: { id: string } }).post.id;
    const t = await db.postTarget.findFirstOrThrow({ where: { postId: id } });
    expect(t.firstComment).toBe("Tickets in the reply");
    // Launch binds the account; here the target goes live directly, as the worker leaves it.
    await db.postTarget.update({ where: { id: t.id }, data: { socialAccountId: p.accounts.threads.id, platformStatus: "published", platformPostId: "th-9", publishedAt: new Date() } });
    await db.socialAccount.update({ where: { id: p.accounts.threads.id }, data: { platformUserId: `th-${tag()}` } });
    const sent: string[] = [];
    g.__r1436Pub = { postComment: async (_a: unknown, postId: string, text: string) => (sent.push(`${postId}:${text}`), { id: "r9" }) } as unknown as SocialPublisher;
    try {
      await handlers.firstComment({ targetId: t.id, platform: "threads" });
    } finally {
      delete g.__r1436Pub;
    }
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: t.id } })).firstCommentError).toBeNull();
    expect(sent).toEqual(["th-9:Tickets in the reply"]);
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: t.id } })).firstCommentId).toBe("r9");
  });

  test("send time: a destination failed as PLATFORM_OFF never gets a reply; an over-limit reply fails TOO_LONG with no call", async () => {
    const p = await person(["threads", "bluesky"]);
    const m = await media(p.user.id);
    const post = await db.post.create({ data: { userId: p.user.id, mediaId: m.id, status: "failed" } });
    const off = await db.postTarget.create({ data: { postId: post.id, platform: "bluesky", socialAccountId: p.accounts.bluesky.id, caption: "hi", firstComment: "reply", platformStatus: "failed", errorCode: "PLATFORM_OFF" } });
    const long = await db.postTarget.create({ data: { postId: post.id, platform: "threads", socialAccountId: p.accounts.threads.id, caption: "hi", firstComment: E.repeat(126), platformStatus: "published", platformPostId: "th-10", publishedAt: new Date() } });
    let calls = 0;
    g.__r1436Pub = { postComment: async () => (calls++, { id: "r" }) } as unknown as SocialPublisher;
    try {
      await handlers.firstComment({ targetId: off.id, platform: "bluesky" });
      await handlers.firstComment({ targetId: long.id, platform: "threads" });
    } finally {
      delete g.__r1436Pub;
    }
    expect(calls).toBe(0);
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: off.id } })).firstCommentError).toBeNull();
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: long.id } })).firstCommentError).toBe(handlers.firstCommentFailure("threads", "TOO_LONG"));
    const src = readFileSync("lib/queue/handlers.ts", "utf8");
    expect(src.indexOf('"PLATFORM_OFF", words')).toBeGreaterThan(-1);
    expect(src).toContain('t.platformStatus !== "published"');
  });
});

describe("R1436 phase 3 c: TOO_LONG next to PLATFORM_OFF", () => {
  test("every place that names an error code has words for both", () => {
    for (const p of PLATFORMS) {
      expect(humanError(p, "TOO_LONG").title).not.toBe("Something got in the way.");
      expect(targetErrorCopy(p, "PLATFORM_OFF").title).toContain("switched off");
      expect(failureCopy(p, "TOO_LONG").body).toContain("limit");
      expect(failureCopy(p, "PLATFORM_OFF").body).toContain("switched off");
    }
    expect(recoveryActions({ platform: "x", status: "failed", errorCode: "TOO_LONG" }).map((a) => a.label)).toEqual(["Edit and retry"]);
    expect(readFileSync("lib/retention/notices.ts", "utf8")).toContain('code === "TOO_LONG"');
    const api = readFileSync("docs/api.md", "utf8");
    expect(api).toContain("`PLATFORM_OFF`");
    expect(api).toContain("`TOO_LONG`");
    for (const c of ["PLATFORM_OFF", "TOO_LONG"]) expect(ERROR_CODES as readonly string[]).toContain(c);
  });

  test("lib/x-emoji.ts and lib/x-tld.ts are taken from R1435 unchanged, and the old counter is not imported", () => {
    for (const f of ["lib/x-emoji.ts", "lib/x-tld.ts"]) expect(readFileSync(f, "utf8").length).toBeGreaterThan(1000);
    for (const f of ["lib/client/checks.ts", "lib/posts/limits.ts", "lib/domain.ts"]) expect(readFileSync(f, "utf8")).not.toContain("posts/x-count");
  });
});

describe("R1436 phase 3 f: the feature inventory says what R1434 and R1435 do", () => {
  test("one row for the first comment / first reply and one for the counting, and no row names the old counter", () => {
    const inv = readFileSync("docs/feature-inventory.md", "utf8");
    const rows = (start: string) => inv.split("\n").filter((l) => l.startsWith(start));
    expect(rows("| First comment / first reply |")).toHaveLength(1);
    expect(rows("| First comment / first reply |")[0]).toContain("Threads up to 500 characters");
    expect(rows("| Character counts as each platform counts |")).toHaveLength(1);
    expect(inv).not.toContain("lib/posts/x-count.ts");
    expect(Object.keys(FIRST_COMMENT_LIMIT).sort()).toEqual(["instagram", "threads", "x", "youtube"]);
  });
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const BOLD = "\u{1D400}"; // MATHEMATICAL BOLD CAPITAL A: no emoji, 4 UTF-8 bytes

describe("R1436 phase 4 a: per-destination options (R1438) on the public API, MCP and the document", () => {
  test("POST /api/v1/posts stores options; answers show only what differs from the defaults, {} when none, null where a platform has none", async () => {
    const p = await person(["youtube", "threads", "instagram"]);
    const key = await apiKey(p.user.id);
    const m = await media(p.user.id);
    const r = await v1Posts.POST(
      call("POST", "/api/v1/posts", key, {
        mediaId: m.id,
        targets: [
          { platform: "youtube", title: "t", caption: "hi", options: { visibility: "unlisted", madeForKids: false } },
          { platform: "threads", caption: "hi", options: { topicTag: "#design" } },
          { platform: "instagram", caption: "hi" },
        ],
      }),
      ctx(),
    );
    expect(r.status).toBeLessThan(300);
    const data = (await r.json()).data;
    const byPlatform = Object.fromEntries(data.targets.map((t: { platform: string; options: unknown }) => [t.platform, t.options]));
    expect(byPlatform).toEqual({ youtube: { visibility: "unlisted" }, threads: { topicTag: "design" }, instagram: null });
    const rows = await db.postTarget.findMany({ where: { postId: data.id } });
    expect(Object.fromEntries(rows.map((t) => [t.platform, t.options]))).toEqual({ youtube: storeOptions("youtube", { visibility: "unlisted" }), threads: storeOptions("threads", { topicTag: "design" }), instagram: null });
    const one = await v1Post.GET(call("GET", `/api/v1/posts/${data.id}`, key), ctx(data.id));
    expect((await one.json()).data.targets.find((t: { platform: string }) => t.platform === "youtube").options).toEqual({ visibility: "unlisted" });
  });

  test("options for a platform that has none, or a bad option, are a plain 400 and nothing is saved", async () => {
    const p = await person(["instagram", "threads"]);
    const key = await apiKey(p.user.id);
    const m = await media(p.user.id);
    const none = await v1Posts.POST(call("POST", "/api/v1/posts", key, { mediaId: m.id, targets: [{ platform: "instagram", caption: "hi", options: { visibility: "private" } }] }), ctx());
    expect(none.status).toBe(400);
    expect(JSON.stringify(await none.json())).toContain("Instagram takes no options. Only YouTube and Threads do.");
    const bad = await v1Posts.POST(call("POST", "/api/v1/posts", key, { mediaId: m.id, targets: [{ platform: "threads", caption: "hi", options: { topicTag: "a.b" } }] }), ctx());
    expect(bad.status).toBe(400);
    expect(await db.post.count({ where: { userId: p.user.id } })).toBe(0);
  });

  test("PATCH merges sent options, a call without options keeps them, null goes back to the defaults; a platform the post lacks is refused", async () => {
    const p = await person(["youtube", "instagram"]);
    const key = await apiKey(p.user.id);
    const m = await media(p.user.id);
    const made = await v1Posts.POST(call("POST", "/api/v1/posts", key, { mediaId: m.id, targets: [{ platform: "youtube", title: "t", caption: "hi", options: { visibility: "private" } }, { platform: "instagram", caption: "hi" }] }), ctx());
    const id = (await made.json()).data.id as string;
    const yt = () => db.postTarget.findFirstOrThrow({ where: { postId: id, platform: "youtube" } }).then((t) => t.options);
    const patch = (body: unknown) => v1Post.PATCH(call("PATCH", `/api/v1/posts/${id}`, key, body), ctx(id));

    const merged = await patch({ targets: [{ platform: "youtube", options: { notifySubscribers: false } }] });
    expect(merged.status).toBe(200);
    expect((await merged.json()).data.targets.find((t: { platform: string }) => t.platform === "youtube").options).toEqual({ visibility: "private", notifySubscribers: false });
    expect((await patch({ targets: [{ platform: "youtube" }] })).status).toBe(200);
    expect(await yt()).toBe(storeOptions("youtube", { visibility: "private", notifySubscribers: false }));
    const reset = await patch({ targets: [{ platform: "youtube", options: null }] });
    expect(reset.status).toBeLessThan(500);
    expect(await yt()).toBeNull();
    const missing = await patch({ targets: [{ platform: "threads", options: { topicTag: "x" } }] });
    expect(missing.status).toBe(400);
    const none = await patch({ targets: [{ platform: "instagram", options: { madeForKids: true } }] });
    expect(none.status).toBe(400);
    expect((await db.postTarget.findFirstOrThrow({ where: { postId: id, platform: "instagram" } })).options).toBeNull();
  });

  test("the studio's own save without options keeps what the API stored", async () => {
    const p = await person(["threads"]);
    const key = await apiKey(p.user.id);
    const made = await tool(key, "create_post", { format: "text", targets: [{ platform: "threads", caption: "Words.", options: { topicTag: "design", linkAttachment: "https://example.com/a" } }] });
    expect(made.isError).toBe(false);
    expect(made.structuredContent.data.targets[0].options).toEqual({ topicTag: "design", linkAttachment: "https://example.com/a" });
    const id = made.structuredContent.data.id as string;
    g.__r1436User = session(p.user);
    const { PATCH } = await import("../app/api/posts/[id]/route");
    const r = await PATCH(studio("PATCH", `/api/posts/${id}`, { targets: [{ platform: "threads", caption: "New words." }] }), ctx(id));
    expect(r.status).toBeLessThan(500);
    expect((await db.postTarget.findFirstOrThrow({ where: { postId: id } })).options).toBe(storeOptions("threads", { topicTag: "design", linkAttachment: "https://example.com/a" }));
  });

  test("MCP create_post refuses options for a platform without any, and its schema documents them", async () => {
    const p = await person(["linkedin"]);
    const key = await apiKey(p.user.id);
    const r = await tool(key, "create_post", { format: "text", targets: [{ platform: "linkedin", caption: "Words.", options: { topicTag: "x" } }] });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).toContain("LinkedIn takes no options. Only YouTube and Threads do.");
    expect(await db.post.count({ where: { userId: p.user.id } })).toBe(0);
    const { tools } = (await rpc(key, "tools/list", {})) as { tools: { name: string; inputSchema: any }[] };
    expect(tools.find((t) => t.name === "create_post")!.inputSchema.properties.targets.items.properties.options.description).toContain("topicTag");
  });

  test("the document and both guides describe options", async () => {
    const doc = (await import("../lib/openapi")).openApiDocument("https://outlly.test") as any;
    expect(doc.components.schemas.Target.properties.options.type).toEqual(["object", "null"]);
    expect(Object.keys(doc.paths["/posts/{id}"].patch.requestBody.content["application/json"].schema.properties)).toContain("targets");
    for (const f of ["docs/api.md", "docs/mcp.md"]) expect(readFileSync(f, "utf8")).toContain("`options`");
  });
});

describe("R1436 phase 4 b: a Threads text post with a topic, a link card and a first reply", () => {
  const withOptions = (caption: string, o: Record<string, unknown>) => ({ ...(pubCtx(caption) as object), options: storeOptions("threads", o) }) as never;

  test("the topic and the link card go on the post's own container; the first reply carries neither", async () => {
    const calls: { url: string; body: string }[] = [];
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body ?? "") });
      return json(String(url).includes("fields=status") ? { status: "FINISHED", id: "c1" } : { id: "c1" });
    }) as typeof fetch;
    try {
      const pub = new ThreadsPublisher();
      await pub.upload(withOptions("Doors open.", { topicTag: "design", linkAttachment: "https://example.com/a" }));
      await pub.postComment({ platformUserId: "me1", accessToken: "tok" } as never, "th-1", "Tickets in the reply");
    } finally {
      globalThis.fetch = realFetch;
    }
    const post = new URLSearchParams(calls[0]!.body);
    expect(post.get("media_type")).toBe("TEXT");
    expect(post.get("topic_tag")).toBe("design");
    expect(post.get("link_attachment")).toBe("https://example.com/a");
    const reply = calls.map((c) => new URLSearchParams(c.body)).find((b) => b.get("reply_to_id") === "th-1")!;
    expect(reply.get("text")).toBe("Tickets in the reply");
    expect(reply.has("topic_tag")).toBe(false);
    expect(reply.has("link_attachment")).toBe(false);
  });

  test("a refused topic fails the post with the topic sentence, and no first reply is attempted", async () => {
    globalThis.fetch = (async () => json({ error: { message: "Invalid parameter", type: "OAuthException", code: 100 } }, 400)) as typeof fetch;
    let err: { code?: string; technical?: string } = {};
    try {
      await new ThreadsPublisher().upload(withOptions("Doors open.", { topicTag: "design" }));
    } catch (e) {
      err = e as typeof err;
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(err.code).toBe("MEDIA_REJECTED");
    expect(err.technical).toStartWith('Threads didn\'t take this post with the topic "design". Try another topic, or none.');
    const stored = storeOptions("threads", { topicTag: "design" });
    expect(targetErrorCopy("threads", "MEDIA_REJECTED", stored).title).toBe(TOPIC_REJECTED);
    expect(targetErrorCopy("threads", "MEDIA_REJECTED", null).title).not.toBe(TOPIC_REJECTED);

    const p = await person(["threads"]);
    const post = await db.post.create({ data: { userId: p.user.id, format: "text", status: "failed" } });
    const t = await db.postTarget.create({ data: { postId: post.id, platform: "threads", socialAccountId: p.accounts.threads.id, caption: "Doors open.", firstComment: "Tickets", options: stored, platformStatus: "failed", errorCode: "MEDIA_REJECTED" } });
    let replies = 0;
    g.__r1436Pub = { postComment: async () => (replies++, { id: "r" }) } as unknown as SocialPublisher;
    try {
      await handlers.firstComment({ targetId: t.id, platform: "threads" });
    } finally {
      delete g.__r1436Pub;
    }
    expect(replies).toBe(0);
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: t.id } })).firstCommentId).toBeNull();
  });
});

describe("R1436 phase 4 c: YouTube Private or Unlisted by choice is not gone or failed", () => {
  const ytCtx = (o: Record<string, unknown>) => ({ account: { accessToken: "tok" }, options: storeOptions("youtube", o) }) as never;
  const status = async (privacyStatus: string, o: Record<string, unknown>) => {
    globalThis.fetch = (async () => json({ items: [{ status: { uploadStatus: "processed", privacyStatus } }] })) as typeof fetch;
    try {
      return await new YouTubePublisher().getStatus(ytCtx(o), "vid1");
    } finally {
      globalThis.fetch = realFetch;
    }
  };

  test("the status check: chosen Private or Unlisted is published; Private nobody asked for is still FORBIDDEN", async () => {
    expect(await status("private", { visibility: "private" })).toMatchObject({ state: "published", platformPostId: "vid1" });
    expect(await status("unlisted", { visibility: "unlisted" })).toMatchObject({ state: "published", platformPostId: "vid1" });
    expect(await status("private", {})).toMatchObject({ state: "failed", code: "FORBIDDEN" });
  });

  test("the sync (reconcile, insights) sees a private video as live; nothing in insights, X numbers or lifecycle reads its privacy", async () => {
    const p = await person(["youtube"]);
    const m = await media(p.user.id);
    const post = await db.post.create({ data: { userId: p.user.id, mediaId: m.id, status: "published", publishedAt: new Date() } });
    const t = await db.postTarget.create({ data: { postId: post.id, platform: "youtube", socialAccountId: p.accounts.youtube.id, caption: "hi", title: "t", options: storeOptions("youtube", { visibility: "private" }), platformStatus: "published", platformPostId: `vid-${tag()}`, publishedAt: new Date(), platformUrl: "https://youtube.com/shorts/x" } });
    globalThis.fetch = (async (url: string | URL) =>
      String(url).includes("/youtube/v3/videos") ? json({ items: [{ statistics: { viewCount: "5", likeCount: "1", commentCount: "0" }, snippet: { publishedAt: new Date().toISOString() }, status: { privacyStatus: "private" } }] }) : json({ rows: [] })) as typeof fetch;
    let outcome: string;
    try {
      const { verifyTarget } = await import("../lib/posts/reconcile");
      outcome = (await verifyTarget(await db.postTarget.findUniqueOrThrow({ where: { id: t.id }, include: { socialAccount: true } }))).outcome;
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(outcome).toBe("live");
    const row = await db.postTarget.findUniqueOrThrow({ where: { id: t.id } });
    expect({ removeMode: row.removeMode, verifyState: row.verifyState }).toEqual({ removeMode: null, verifyState: null });
    for (const f of ["lib/insights/post.ts", "lib/insights/x-numbers.ts", "lib/posts/lifecycle.ts", "lib/posts/reconcile.ts"]) expect({ f, privacy: /privacyStatus|visibility/.test(readFileSync(f, "utf8")) }).toEqual({ f, privacy: false });
  });
});

describe("R1436 phase 4 review2: Threads counts a letter above U+FFFF as its 4 bytes, emoji or not", () => {
  const draft = (o: Partial<Draft> = {}): Draft => ({ enabled: true, title: "", caption: "hi", description: "", hashtags: "", firstComment: "", note: "", reviewed: false, ...o });

  test("math bold and the last code point count 4; plain, accented and CJK letters 1; emoji 4", () => {
    expect(platformLength("threads", BOLD.repeat(10))).toBe(40);
    expect(platformLength("threads", `a${BOLD}`)).toBe(5);
    expect(platformLength("threads", "\u{10FFFF}")).toBe(4);
    expect(platformLength("threads", `é${CJK}`)).toBe(2);
    expect(platformLength("threads", E)).toBe(4);
  });

  test("a cut at the limit never goes inside one and never goes over", () => {
    expect(platformCut("threads", BOLD.repeat(130), 500)).toBe(BOLD.repeat(125));
    expect(platformCut("threads", `ab${BOLD.repeat(125)}`, 500)).toBe(`ab${BOLD.repeat(124)}`);
    for (const lim of [497, 498, 499, 500]) {
      const out = platformCut("threads", `a${BOLD.repeat(200)}`, lim);
      expect(platformLength("threads", out)).toBeLessThanOrEqual(lim);
      expect(out.length % 2).toBe(1); // "a" plus whole surrogate pairs
    }
  });

  test("the editor and the guard count it the same way and say why", () => {
    expect(checksFor("threads", draft({ caption: BOLD.repeat(125) }), null).some((c) => c.field === "body")).toBe(false);
    const over = checksFor("threads", draft({ caption: BOLD.repeat(126) }), null).find((c) => c.field === "body")?.text ?? "";
    expect(over).toContain("4 characters over");
    expect(over).toContain("rare letters and symbols");
    expect(copyLimitIssues({ platform: "threads", caption: BOLD.repeat(126) }, "text").length).toBeGreaterThan(0);
  });
});

/*
 * Phase 5: wave 2 and R1431-R1438 rebased on R1410 (Outlly Agent) and R1440. The agent was built when Outlly had seven
 * platforms and only media posts; these are the places the two meet.
 */
describe("R1436 phase 5", () => {
  type AgentCtx = import("../lib/agent/types").ToolCtx;
  const agentCtx = async (ownerId: string, over: Partial<AgentCtx> = {}): Promise<AgentCtx> => {
    const { DEFAULT_PERMISSIONS } = await import("../lib/agent/types");
    return {
      ownerId,
      actorId: ownerId,
      scope: null,
      tz: "UTC",
      now: new Date(),
      runId: "",
      stepId: `step${tag().replace(/-/g, "")}`,
      idemKey: "k",
      settings: { enabled: true, replyMode: "approval", permissions: { ...DEFAULT_PERMISSIONS }, hours: null, maxActionsDay: 50, maxRepliesDay: 50, stoppedAt: null, stopReason: null },
      deps: {},
      log: async () => {},
      ...over,
    };
  };
  const agentTool = async (name: string) => {
    const t = (await import("../lib/agent/registry")).getTool(name as never);
    if (!t) throw new Error(`missing tool ${name}`);
    return t;
  };
  async function textPost(p: Person, options?: Record<string, unknown>) {
    const { savePost } = await import("../lib/posts/compose");
    const out = await savePost(session(p.user), { format: "text", targets: [{ platform: "threads", caption: "Doors open at nine.", accountId: p.accounts.threads.id, ...(options ? { options } : {}) }] });
    return out.post.id as string;
  }

  test("a: Bluesky and Telegram are in every agent platform table and the agent does nothing there; text posts are an agent limit, not a product one", async () => {
    const { PLATFORM_CAPS } = await import("../lib/agent/capabilities-core");
    const { replyLimit } = await import("../lib/agent/policy-core");
    const { platformName } = await import("../components/agent/agent-core");
    for (const p of PLATFORMS) expect([p, !!PLATFORM_CAPS[p]]).toEqual([p, true]);
    for (const p of ["bluesky", "telegram"] as const) {
      for (const [cap, s] of Object.entries(PLATFORM_CAPS[p])) expect([p, cap, s.level]).toEqual([p, cap, "no"]);
      expect(PLATFORM_CAPS[p].publish_video.note).toContain("New post");
    }
    expect(platformName("bluesky")).toBe("Bluesky");
    expect(platformName("telegram")).toBe("Telegram");
    expect(replyLimit("bluesky", "comment")).toBe(300);
    expect(replyLimit("telegram", "comment")).toBe(1000);
    for (const p of PLATFORMS) expect(PLATFORM_CAPS[p].publish_text.level).toBe("no");
    expect(PLATFORM_CAPS.threads.publish_text.note).toBe("The agent prepares posts from a photo or a video. Write a text post in New post.");
    const claims = [JSON.stringify(PLATFORM_CAPS), readFileSync("docs/agent/LIMITATIONS.md", "utf8")].join(" ");
    expect(claims).not.toMatch(/Text-only posts are not supported|Outlly posts need a photo or a video/);
    // The planner is never offered them, so the agent never drafts there.
    const draft = await agentTool("create_post_draft");
    expect(draft.input.safeParse({ mediaId: "m1", platforms: ["bluesky"] }).success).toBe(false);
    expect(draft.input.safeParse({ mediaId: "m1", platforms: ["threads"] }).success).toBe(true);
    const { plannerTools, toolsDoc } = await import("../lib/agent/registry");
    expect(toolsDoc(plannerTools())).toContain("platforms: instagram|youtube|x|tiktok|threads|facebook|linkedin[]");
  });

  test("b: a text post (no file) goes through the agent's approval, edit and status without crashing", async () => {
    const p = await person(["threads"]);
    const postId = await textPost(p);
    const c = await agentCtx(p.user.id);
    const publish = await agentTool("publish_approved_post");
    const asked = await publish.run(c, { postId });
    expect(asked.outcome).toBe("needs_approval");
    const payload = asked.approval!.payload as import("../lib/agent/tools/publishing-core").PostActionPayload;
    expect(payload).toMatchObject({ postId, format: "text", mediaIds: [] });
    const edited = await publish.edit!(c, { postId }, asked.approval as never, { targets: [{ platform: "threads", caption: "Doors open at ten." }] });
    expect(edited.outcome).toBe("needs_approval");
    const post = await db.post.findUniqueOrThrow({ where: { id: postId }, include: { targets: true } });
    expect([post.mediaId, post.format, post.targets[0].caption]).toEqual([null, "text", "Doors open at ten."]);
    const status = await (await agentTool("get_post_status")).run(c, { postId });
    expect(typeof status.message).toBe("string");
  });

  test("c: the agent's edit and booking keep a destination's options; its own drafts leave them out", async () => {
    const p = await person(["threads", "instagram"]);
    const postId = await textPost(p, { topicTag: "design" });
    const stored = storeOptions("threads", { topicTag: "design" });
    expect((await db.postTarget.findFirstOrThrow({ where: { postId } })).options).toBe(stored);
    const c = await agentCtx(p.user.id);
    const schedule = await agentTool("schedule_post");
    const when = new Date(Date.now() + 3 * 3600_000).toISOString();
    const asked = await schedule.run(c, { postId, when });
    expect(asked.outcome).toBe("needs_approval");
    const again = await schedule.edit!(c, { postId, when }, asked.approval as never, { targets: [{ platform: "threads", caption: "Doors open at ten." }] });
    expect(again.outcome).toBe("needs_approval");
    expect((await db.postTarget.findFirstOrThrow({ where: { postId } })).options).toBe(stored);
    const ok = await schedule.run({ ...c, approved: { approvalId: `ap${tag()}`.replace(/-/g, ""), version: 1, payload: again.approval!.payload } }, { postId, when });
    expect(ok.outcome).toBe("ok");
    const booked = await db.post.findUniqueOrThrow({ where: { id: postId }, include: { targets: true } });
    expect([booked.status, booked.targets[0].options]).toEqual(["scheduled", stored]);

    const m = await media(p.user.id);
    const made = await (await agentTool("create_post_draft")).run(await agentCtx(p.user.id, { deps: { captions: { core: "Hi", items: [{ platform: "threads", caption: "Hi there" }, { platform: "instagram", caption: "Hi there" }] } } }), { mediaId: m.id, platforms: ["threads", "instagram"] });
    expect(made.outcome).toBe("ok");
    const rows = await db.postTarget.findMany({ where: { postId: (made.output as { postId: string }).postId } });
    expect(rows.map((t) => t.options)).toEqual([null, null]);
  });

  test("d: one name per platform and each side's claims once; Free has no X, no API and no agent", async () => {
    const { appTitle } = await import("../lib/app-mode");
    expect(appTitle("/agent").title).toBe("Agent");
    expect(appTitle("/accounts/bluesky").title).toBe("Bluesky");
    expect(appTitle("/accounts/telegram").title).toBe("Telegram");
    const product = await import("../lib/marketing/product");
    const ids = product.PRODUCT_FEATURES.map((f: { id: string }) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("text-posts");
    expect(new Set(product.LIMITATIONS).size).toBe(product.LIMITATIONS.length);
    expect(product.LIMITATIONS.join(" ")).toContain("Text posts go to X, Threads, Facebook and LinkedIn.");
    const plans = [
      { name: "Creator", state: "available", perks: ["agent"] as never, priceMinor: 100, agentRuns: 30 },
      { name: "Starter", state: "available", perks: ["agent"] as never, priceMinor: 100, agentRuns: 0 },
    ];
    expect(product.plansWithPerk(plans, "agent" as never)).toBe("Creator");
    const { entitlements } = await import("../lib/billing/entitlements");
    const t = tag();
    const free = await db.user.create({ data: { name: `F${t}`, email: `r1436-free-${t}@example.test`, passwordHash: "x", timezone: "UTC" } });
    const e = await entitlements(free.id);
    expect([e.agentRuns, e.agentReplies]).toEqual([0, 0]);
    expect(apiKeys.apiBlock({ planSlug: "free", planName: "Free", source: "free" })).toBeTruthy();
    // The plan rows on sale come from the preset; its Free has no X and no perk (so no API and no agent).
    const { PRICING_2026_11_R2 } = await import("../lib/billing/pricing-preset");
    const freePlan = PRICING_2026_11_R2.find((x) => x.slug === "free")!.data as { xPostLimit: number; perks: string[]; agentRuns?: number };
    expect([freePlan.xPostLimit, freePlan.perks, freePlan.agentRuns ?? 0]).toEqual([-1, [], 0]);
    const { agentAccess } = await import("../lib/agent/access");
    expect((await agentAccess(free.id, "owner")).code).toBe("not_on_plan");
  });

  test("e: a switched-off Bluesky or Telegram is not offered in the agent; the agent's switch leaves composers, the API and MCP alone", async () => {
    const p = await person(["instagram", "bluesky", "telegram"]);
    const { accountCapabilities } = await import("../lib/agent/capabilities");
    const { getAgentSettings } = await import("../lib/agent/settings");
    const s = await getAgentSettings(p.user.id);
    expect((await accountCapabilities(p.user.id, null, s, new Date())).map((a) => a.platform)).toEqual(["instagram"]);
    await switches(true);
    try {
      const on = await accountCapabilities(p.user.id, null, s, new Date());
      expect(on.map((a) => a.platform)).toEqual(["instagram", "bluesky", "telegram"]);
      for (const a of on.filter((x) => x.platform !== "instagram")) for (const cell of Object.values(a.caps)) expect(cell.state).toBe("unavailable");
    } finally {
      await switches(false);
    }

    const { saveAgentConfig } = await import("../lib/agent/config");
    const { agentAccess } = await import("../lib/agent/access");
    const q = await person(["threads"]);
    const key = await apiKey(q.user.id);
    await saveAgentConfig({ enabled: false });
    try {
      expect((await agentAccess(q.user.id, "owner")).code).toBe("admin_off");
      g.__r1436User = session(q.user);
      const r = await appPosts.POST(studio("POST", "/api/posts", { format: "text", targets: [{ platform: "threads", caption: "Still here." }] }), ctx());
      expect(r.status).toBe(200);
      const api = await v1Posts.POST(call("POST", "/api/v1/posts", key, { format: "text", targets: [{ platform: "threads", caption: "Still here too." }] }), ctx());
      expect(api.status).toBeLessThan(300);
      const viaMcp = await tool(key, "create_post", { format: "text", targets: [{ platform: "threads", caption: "And here." }] });
      expect(viaMcp.isError).toBe(false);
      expect((await platformEnum(key)).platforms).toContain("threads");
    } finally {
      await saveAgentConfig({});
      delete g.__r1436User;
    }
  });

  test("f: the feature inventory keeps every row from both sides, each once", () => {
    const inv = readFileSync("docs/feature-inventory.md", "utf8");
    const base = ["| A version for each platform |", "| Public REST API |", "| Webhooks |", "| MCP server |"];
    const ours = ["| Text posts | live |", "| First comment / first reply |", "| Character counts as each platform counts |", "| Platform settings per destination |", "| X post numbers |"];
    for (const row of [...base, ...ours]) expect([row, inv.split(row).length - 1]).toEqual([row, 1]);
  });
});
