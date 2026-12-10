/**
 * R1428: the Outlly MCP server (app/api/v1/mcp). The wire rules of the Model Context Protocol revision 2026-07-28 and
 * the older initialize handshake, the same API key, plan gate and limits as the rest of /api/v1, and every tool run
 * against the test database: the tools call the composer's own code, so a refusal reads exactly as in the app.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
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

const g = globalThis as unknown as { __queueBackend?: unknown };
mock.module("../lib/auth", () => ({
  ...realAuth,
  getCurrentUser: async () => {
    const { apiPrincipal } = await import("../lib/api-principal");
    return apiPrincipal() ?? null;
  },
}));

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let keys: typeof import("../lib/api-keys");
let mcp: typeof import("../app/api/v1/mcp/route");
let protocol: typeof import("../lib/mcp/protocol");
let restQueueNext: typeof import("../app/api/v1/queue/next/route");
let jobs: { name: string }[] = [];
let previousBackend: unknown;

beforeAll(async () => {
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async (name: string) => void jobs.push({ name }) };
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  keys = await import("../lib/api-keys");
  mcp = await import("../app/api/v1/mcp/route");
  protocol = await import("../lib/mcp/protocol");
  restQueueNext = await import("../app/api/v1/queue/next/route");
}, 60_000);
afterAll(() => {
  g.__queueBackend = previousBackend;
});

const DAY = 86_400_000;
const MODERN = "2026-07-28";
const LEGACY = "2025-11-25";
let n = 0;
const tag = () => `${Date.now()}-${++n}`;
const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

async function person(opts: { paid?: boolean; platforms?: string[] } = {}) {
  const t = tag();
  const user = await db.user.create({ data: { name: `P${t}`, email: `r1428-${t}@test.dev`, passwordHash: "x" } });
  if (opts.paid !== false) {
    const p = await db.plan.create({ data: { slug: `r1428-${t}`, name: "Creator", priceMinor: 100, state: "hidden" } });
    await db.subscription.create({ data: { userId: user.id, planId: p.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 60 * DAY) } });
  }
  const media = await db.media.create({ data: { userId: user.id, originalFilename: "a.mp4", storageKey: `r1428/${t}.mp4`, mimeType: "video/mp4", size: 1000, duration: 10, width: 1080, height: 1920, status: "ready" } });
  const accounts: Record<string, { id: string }> = {};
  for (const platform of opts.platforms ?? ["instagram"])
    accounts[platform] = await db.socialAccount.create({ data: { userId: user.id, platform, platformUserId: `mock-${platform}-${t}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
  return { user, media, accounts };
}

async function rawKey(userId: string, ownerId = userId) {
  const k = keys.newKey();
  const row = await db.apiKey.create({ data: { userId, ownerId, name: "test", prefix: k.prefix, hash: k.hash } });
  return { key: k.key, id: row.id };
}

type Body = { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
type Opts = { key?: string; auth?: string; version?: string | null; headers?: Record<string, string>; raw?: string; origin?: string };

/** One POST to the endpoint. A modern call gets its version and method headers and params._meta for free. */
function post(body: Body | null, opts: Opts = {}) {
  const version = opts.version === undefined ? MODERN : opts.version;
  const modern = version === MODERN;
  const sent: Body | null =
    body && modern && body.method !== "initialize"
      ? { ...body, params: { ...(body.params ?? {}), _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {} } } }
      : body;
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (opts.auth) headers.authorization = opts.auth;
  else if (opts.key) headers.authorization = `Bearer ${opts.key}`;
  if (version && body?.method !== "initialize") headers["mcp-protocol-version"] = version;
  if (modern && body?.method && body.method !== "initialize") {
    headers["mcp-method"] = body.method;
    if (body.method === "tools/call" && typeof body.params?.name === "string") headers["mcp-name"] = body.params.name as string;
  }
  if (opts.origin) headers.origin = opts.origin;
  return new NextRequest("https://www.outlly.test/api/v1/mcp", { method: "POST", body: opts.raw ?? (sent === null ? "" : JSON.stringify(sent)), headers: { ...headers, ...opts.headers } });
}

const ctx = () => ({ params: {} });
const send = (body: Body | null, opts: Opts = {}) => mcp.POST(post(body, opts), ctx());
type Rpc = { jsonrpc: string; id?: unknown; result?: Record<string, unknown>; error?: { code: number; message: string; data?: unknown } };
const rpc = async (body: Body | null, opts: Opts = {}) => {
  const res = await send(body, opts);
  return { res, body: (await res.json()) as Rpc };
};
const req = (method: string, params?: Record<string, unknown>, id: unknown = 1): Body => ({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
const callTool = (name: string, args: Record<string, unknown>, opts: Opts, id: unknown = 1) => rpc(req("tools/call", { name, arguments: args }, id), opts);
/** A tool result's structuredContent, which every Outlly tool sends. */
const structured = (b: Rpc) => (b.result as { structuredContent: Record<string, unknown> }).structuredContent;

describe("MCP wire rules (no database)", () => {
  test("a body that isn't JSON is a parse error, an array and a non-object are invalid requests", () => {
    expect(protocol.parseMessage("{oops")).toMatchObject({ status: 400, body: { error: { code: -32700 } } });
    expect(protocol.parseMessage("[]")).toMatchObject({ body: { error: { code: -32600 } } });
    expect(protocol.parseMessage('{"jsonrpc":"1.0","id":1,"method":"ping"}')).toMatchObject({ body: { error: { code: -32600 } } });
    expect(protocol.parseMessage('{"jsonrpc":"2.0","id":null,"method":"ping"}')).toMatchObject({ body: { error: { code: -32600 } } });
    expect(protocol.parseMessage('{"jsonrpc":"2.0","method":"notifications/initialized"}')).toMatchObject({ kind: "notification" });
    expect(protocol.parseMessage('{"jsonrpc":"2.0","id":1,"result":{}}')).toMatchObject({ kind: "response" });
    expect(protocol.parseMessage('{"jsonrpc":"2.0","id":"a","method":"tools/list"}')).toMatchObject({ kind: "request", id: "a", method: "tools/list", params: {} });
  });

  test("the version is negotiated, headers have to match the body, and a foreign Origin is turned away", () => {
    expect(protocol.negotiate("2025-06-18")).toBe("2025-06-18");
    expect(protocol.negotiate("1999-01-01")).toBe(protocol.LEGACY_VERSIONS[0]);
    const headers = (h: Record<string, string>) => ({ get: (k: string) => h[k] ?? null });
    const body = { method: "tools/call", params: { name: "list_media", _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {} } } };
    const good = { "mcp-protocol-version": MODERN, "mcp-method": "tools/call", "mcp-name": "list_media" };
    expect(protocol.route(body, headers(good))).toMatchObject({ ok: true, era: "modern", version: MODERN });
    expect(protocol.route(body, headers({ ...good, "mcp-name": "list_posts" }))).toMatchObject({ ok: false, status: 400, error: { code: -32020 } });
    expect(protocol.route(body, headers({ ...good, "mcp-method": "tools/list" }))).toMatchObject({ error: { code: -32020 } });
    expect(protocol.route(body, headers({ "mcp-protocol-version": MODERN }))).toMatchObject({ error: { code: -32020 } });
    expect(protocol.route(body, headers({ "mcp-protocol-version": "2030-01-01" }))).toMatchObject({ error: { code: -32022, data: { requested: "2030-01-01" } } });
    expect(protocol.route({ method: "tools/list", params: {} }, headers({ "mcp-protocol-version": MODERN, "mcp-method": "tools/list" }))).toMatchObject({ error: { code: -32602 } });
    expect(protocol.route({ method: "tools/list", params: {} }, headers({ "mcp-protocol-version": LEGACY }))).toMatchObject({ ok: true, era: "legacy" });
    expect(protocol.decodeHeaderValue("=?base64?" + Buffer.from("héllo", "utf8").toString("base64") + "?=")).toBe("héllo");
    const site = ["https://www.outlly.com", "https://outlly.com"];
    expect(protocol.originAllowed(null, site, false)).toBe(true);
    expect(protocol.originAllowed("https://evil.example.com", site, true)).toBe(false);
    expect(protocol.originAllowed("https://www.outlly.com", site, false)).toBe(true);
    expect(protocol.originAllowed("http://www.outlly.com", site, false)).toBe(false);
    expect(protocol.originAllowed("null", site, true)).toBe(false);
    expect(protocol.originAllowed("http://localhost:3000", site, true)).toBe(true);
    expect(protocol.originAllowed("http://localhost:3000", site, false)).toBe(false);
    expect(protocol.originAllowed("http://127.0.0.1:8080", site, false)).toBe(false);
    expect(protocol.httpErrorCode(401)).toBe(-31401);
    expect(protocol.bearerChallenge('Bad "key" \\ é', true)).toBe('Bearer realm="outlly", error="invalid_token", error_description="Bad key"');
    expect(protocol.bearerChallenge("Send your API key.", false)).toBe('Bearer realm="outlly"');
    expect(protocol.peekId(JSON.stringify({ id: 9, pad: "x".repeat(70_000) }))).toBeUndefined();
    expect(protocol.peekId('{"id":9}')).toBe(9);
  });
});

describe("the endpoint", () => {
  test("GET and DELETE are 405 with Allow: POST", async () => {
    for (const res of [mcp.GET(), mcp.DELETE()]) {
      expect(res.status).toBe(405);
      expect(res.headers.get("Allow")).toBe("POST");
    }
  }, 20_000);

  test("no key, a made-up key and a revoked key are 401 with WWW-Authenticate and a JSON-RPC error", async () => {
    const { user } = await person();
    const { key, id } = await rawKey(user.id);
    const none = await rpc(req("tools/list"), { headers: { "x-forwarded-for": "198.51.100.11" } });
    expect(none.res.status).toBe(401);
    // RFC 6750 s3.1: no credentials sent, so no error code; the reason is still in the JSON-RPC error.
    expect(none.res.headers.get("WWW-Authenticate")).toBe('Bearer realm="outlly"');
    expect(none.body.error?.code).toBe(-31401);
    expect(none.body.error?.message).toContain("Authorization: Bearer");
    // The body of a request without a valid key is never read, so the answer can't name its id.
    expect(none.body.id).toBeUndefined();
    const bad = await rpc(req("tools/list"), { key: "outl_" + "A".repeat(43), headers: { "x-forwarded-for": "198.51.100.12" } });
    expect(bad.res.status).toBe(401);
    expect(bad.body.error?.message).toContain("isn't valid");
    expect(bad.res.headers.get("WWW-Authenticate")).toBe(`Bearer realm="outlly", error="invalid_token", error_description="${bad.body.error!.message}"`);
    await keys.revokeApiKey(user.id, id);
    expect((await send(req("tools/list"), { key, headers: { "x-forwarded-for": "198.51.100.13" } })).status).toBe(401);
  }, 20_000);

  test("a key on the free plan is refused with the API's own plan message", async () => {
    const { user } = await person({ paid: false });
    const { key } = await rawKey(user.id);
    const { res, body } = await rpc(req("tools/list"), { key });
    expect(res.status).toBe(402);
    expect(body.error?.code).toBe(-31402);
    expect(body.error?.message).toContain("aren't part of Free");
  }, 20_000);

  test("a notification is 202 with no body, and so is a reply sent to us", async () => {
    const { user } = await person();
    const { key } = await rawKey(user.id);
    for (const body of [{ jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 7, result: {} }] as Body[]) {
      const res = await send(body, { key });
      expect(res.status).toBe(202);
      expect(await res.text()).toBe("");
    }
  }, 20_000);

  test("a body that isn't JSON is -32700, an unknown method is -32601 and 404", async () => {
    const { user } = await person();
    const { key } = await rawKey(user.id);
    const broken = await rpc(null, { key, raw: "{not json" });
    expect(broken.res.status).toBe(400);
    expect(broken.body.error?.code).toBe(-32700);
    const unknown = await rpc(req("resources/list"), { key });
    expect(unknown.res.status).toBe(404);
    expect(unknown.body.error?.code).toBe(-32601);
    // ping was dropped in 2026-07-28 and lives on for a client that opened with initialize.
    expect((await rpc(req("ping"), { key })).body.error?.code).toBe(-32601);
    expect((await rpc(req("ping"), { key, version: LEGACY })).body.result).toEqual({});
  }, 20_000);

  test("a request from a web page on another site is 403", async () => {
    const { user } = await person();
    const { key } = await rawKey(user.id);
    const res = await send(req("tools/list"), { key, origin: "https://evil.example.com" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as Rpc).error?.code).toBe(-31403);
    expect((await send(req("tools/list"), { key, origin: "https://www.outlly.com" })).status).toBe(200);
  }, 20_000);

  test("initialize answers with the version asked for, the server's name and instructions", async () => {
    const { user } = await person();
    const { key } = await rawKey(user.id);
    const { res, body } = await rpc(req("initialize", { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: "test", version: "1" } }), { key, version: null });
    expect(res.status).toBe(200);
    expect(body.result).toMatchObject({ protocolVersion: LEGACY, capabilities: { tools: {} }, serverInfo: { name: "outlly" } });
    expect(body.result!.instructions).toContain("Outlly");
    const old = await rpc(req("initialize", { protocolVersion: "2024-11-05", capabilities: {} }), { key, version: null });
    expect(old.body.result!.protocolVersion).toBe(protocol.LEGACY_VERSIONS[0]);
  }, 20_000);

  test("server/discover names the versions, the tools capability and how long the answer may be kept", async () => {
    const { user } = await person();
    const { key } = await rawKey(user.id);
    const { body } = await rpc(req("server/discover"), { key });
    expect(body.result).toMatchObject({ resultType: "complete", supportedVersions: [MODERN], capabilities: { tools: {} }, cacheScope: "private" });
    expect(body.result!.ttlMs).toBeNumber();
    expect((body.result!._meta as Record<string, unknown>)["io.modelcontextprotocol/serverInfo"]).toMatchObject({ name: "outlly" });
  }, 20_000);

  test("tools/list: every tool in the same order, with plain words, a JSON Schema and its hints", async () => {
    const { user } = await person();
    const { key } = await rawKey(user.id);
    const { body } = await rpc(req("tools/list"), { key });
    const tools = body.result!.tools as { name: string; description: string; inputSchema: Record<string, unknown>; annotations: Record<string, unknown> }[];
    expect(tools.map((t) => t.name)).toEqual(["list_accounts", "list_media", "list_posts", "get_post", "create_post", "cancel_post", "start_upload", "finish_upload", "next_queue_slot"]);
    expect(body.result).toMatchObject({ resultType: "complete", cacheScope: "private" });
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(30);
      expect(t.description).not.toMatch(/[\u2013\u2014]/);
      expect(t.inputSchema.type).toBe("object");
      expect(t.inputSchema.$schema).toBeUndefined();
      expect(t.annotations.readOnlyHint).toBeBoolean();
    }
    const read = tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name);
    expect(read).toEqual(["list_accounts", "list_media", "list_posts", "get_post", "next_queue_slot"]);
    expect(tools.find((t) => t.name === "cancel_post")!.annotations.destructiveHint).toBe(true);
    const create = tools.find((t) => t.name === "create_post")!;
    expect(create.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });
    expect(((create.inputSchema.properties as Record<string, { enum?: string[] }>).send).enum).toEqual(["draft", "schedule", "queue"]);
    // Refinements don't reach the JSON Schema, so the description carries them.
    expect(create.description).toContain("scheduledAt and idempotencyKey are both required");
    expect(create.description).toContain("confirm the account, the time and the caption");
    for (const t of tools) expect(t.description.toLowerCase()).not.toMatch(/\bnow\b|straight away|right away|immediately/);
    // R1436 phase 2: a text post has no file, so mediaId is optional (savePost holds every other format to it).
    expect(create.inputSchema.required).not.toContain("mediaId");
    // A client on the older revision gets the same list without the cache fields.
    const legacy = await rpc(req("tools/list"), { key, version: LEGACY });
    expect((legacy.body.result!.tools as unknown[]).length).toBe(tools.length);
    expect(legacy.body.result!.resultType).toBeUndefined();
  }, 20_000);
});

describe("the tools", () => {
  test("list_accounts, list_media and next_queue_slot answer with text and structured content", async () => {
    const { user, media, accounts } = await person();
    const { key } = await rawKey(user.id);
    const a = await callTool("list_accounts", {}, { key });
    expect(a.body.result).toMatchObject({ isError: false, resultType: "complete" });
    expect(structured(a.body).data).toMatchObject([{ id: accounts.instagram.id, platform: "instagram", username: "me" }]);
    // The text block is the same answer, serialized, as the spec asks.
    const text = (a.body.result!.content as { type: string; text: string }[])[0]!;
    expect(text.type).toBe("text");
    expect(JSON.parse(text.text)).toEqual(structured(a.body));
    const m = await callTool("list_media", { kind: "video" }, { key });
    expect((structured(m.body).data as { id: string }[]).map((f) => f.id)).toEqual([media.id]);
    expect((await callTool("list_media", { kind: "image" }, { key })).body.result!.structuredContent).toMatchObject({ data: [] });
    const slot = await callTool("next_queue_slot", {}, { key });
    expect(structured(slot.body).data).toMatchObject({ at: null, slots: 0, reason: "No queue times are set. Add them in Settings > Queue slots." });
    expect((structured(slot.body).data as { timezone: string }).timezone).toBeString();
    const bad = await callTool("next_queue_slot", { excludePostId: "not-a-post" }, { key });
    expect(bad.body.result!.isError).toBe(true);
    expect((bad.body.result!.content as { text: string }[])[0]!.text).toContain("excludePostId has to be a post id");
  }, 20_000);

  test("create_post saves a draft, list_posts and get_post read it back, cancel_post takes a booked post off", async () => {
    const { user, media } = await person();
    const { key } = await rawKey(user.id);
    const made = await callTool("create_post", { mediaId: media.id, title: "Hello", targets: [{ platform: "instagram", caption: "hi" }] }, { key });
    expect(made.body.result!.isError).toBe(false);
    const draft = structured(made.body).data as { id: string; status: string; targets: { platform: string; caption: string }[] };
    expect(draft).toMatchObject({ status: "draft", targets: [{ platform: "instagram", caption: "hi" }] });
    const list = await callTool("list_posts", { status: "draft" }, { key });
    expect((structured(list.body).data as { id: string }[]).map((p) => p.id)).toEqual([draft.id]);
    const one = await callTool("get_post", { postId: draft.id }, { key });
    expect(structured(one.body).data).toMatchObject({ id: draft.id, status: "draft" });

    const booked = await callTool("create_post", { mediaId: media.id, targets: [{ platform: "instagram", caption: "later" }], send: "schedule", scheduledAt: inHours(5), idempotencyKey: `r1428-${tag()}` }, { key });
    const post = structured(booked.body).data as { id: string; status: string; scheduledAt: string };
    expect(post.status).toBe("scheduled");
    expect(post.scheduledAt).toBeString();
    const off = await callTool("cancel_post", { postId: post.id }, { key });
    expect(structured(off.body)).toMatchObject({ data: { id: post.id, status: "draft" }, stopped: 0, unscheduled: true });
  }, 20_000);

  test('send "now" is a bad argument and makes no post; schedule without idempotencyKey says what to add', async () => {
    const { user, media } = await person();
    const { key } = await rawKey(user.id);
    const now = await callTool("create_post", { mediaId: media.id, targets: [{ platform: "instagram", caption: "go" }], send: "now" }, { key });
    expect(now.res.status).toBe(200);
    expect(now.body.result!.isError).toBe(true);
    expect((now.body.result!.structuredContent as { error: { code: string; issues: { path: string }[] } }).error).toMatchObject({ code: "validation", issues: [{ path: "send" }] });
    const nokey = await callTool("create_post", { mediaId: media.id, targets: [{ platform: "instagram", caption: "go" }], send: "schedule", scheduledAt: inHours(3) }, { key });
    expect(nokey.body.result!.isError).toBe(true);
    const msg = (nokey.body.result!.content as { text: string }[])[0]!.text;
    expect(msg).toContain("idempotencyKey");
    expect(msg).toContain("Add an idempotencyKey");
    expect(await db.post.count({ where: { userId: user.id } })).toBe(0);
    expect(jobs.filter((j) => j.name.includes("publish")).length).toBe(0);
  }, 20_000);

  test("the same idempotency key never makes a second post, and says the answer was replayed", async () => {
    const { user, media } = await person();
    const { key } = await rawKey(user.id);
    const args = { mediaId: media.id, title: "Once", targets: [{ platform: "instagram", caption: "once" }], idempotencyKey: `r1428-${tag()}` };
    const first = await callTool("create_post", args, { key });
    const again = await callTool("create_post", args, { key });
    const a = structured(first.body).data as { id: string };
    const b = structured(again.body).data as { id: string };
    expect(b.id).toBe(a.id);
    expect(structured(again.body).replayed).toBe(true);
    expect(await db.post.count({ where: { userId: user.id } })).toBe(1);
  }, 20_000);

  test("an unknown tool and arguments that don't fit are told apart: one is a protocol error, one a tool error", async () => {
    const { user, media } = await person();
    const { key } = await rawKey(user.id);
    const unknown = await callTool("delete_everything", {}, { key });
    expect(unknown.res.status).toBe(400);
    expect(unknown.body.error).toMatchObject({ code: -32602 });
    expect(unknown.body.error!.message).toContain("Unknown tool");
    const bad = await callTool("create_post", { mediaId: media.id, targets: [] }, { key });
    expect(bad.res.status).toBe(200);
    expect(bad.body.result).toMatchObject({ isError: true });
    expect((bad.body.result!.structuredContent as { error: { code: string } }).error.code).toBe("validation");
    const extra = await callTool("list_media", { kind: "video", nope: 1 }, { key });
    expect(extra.body.result!.isError).toBe(true);
    const missing = await callTool("create_post", { mediaId: media.id, targets: [{ platform: "instagram" }], send: "schedule" }, { key });
    expect((missing.body.result!.structuredContent as { error: { message: string } }).error.message).toContain("scheduledAt");
    // A post that isn't this person's reads as not found, exactly as the REST API answers.
    const stranger = await person();
    const theirs = await db.post.create({ data: { userId: stranger.user.id, mediaId: stranger.media.id, targets: { create: [{ platform: "instagram", socialAccountId: stranger.accounts.instagram.id }] } } });
    const foreign = await callTool("get_post", { postId: theirs.id }, { key });
    expect(foreign.body.result!.isError).toBe(true);
    expect((foreign.body.result!.structuredContent as { error: { code: string } }).error.code).toBe("not_found");
  }, 20_000);

  test("a platform rule refusal comes back as a tool error with the app's message and the draft it kept", async () => {
    const { user, media } = await person();
    const { key } = await rawKey(user.id);
    const soon = await callTool("create_post", { mediaId: media.id, targets: [{ platform: "instagram", caption: "rush" }], send: "schedule", scheduledAt: new Date(Date.now() + 5_000).toISOString(), idempotencyKey: `r1428-${tag()}` }, { key });
    expect(soon.res.status).toBe(200);
    expect(soon.body.result!.isError).toBe(true);
    const err = (soon.body.result!.structuredContent as { error: { message: string; draftId: string } }).error;
    expect(err.message.length).toBeGreaterThan(10);
    expect(err.draftId).toBeString();
    expect((soon.body.result!.content as { text: string }[])[0]!.text).toBe(err.message);
    expect((await db.post.findUniqueOrThrow({ where: { id: err.draftId } })).status).toBe("draft");
  }, 20_000);

  test("an editor's key makes drafts but can't schedule", async () => {
    const owner = await person({ platforms: ["instagram"] });
    const t = tag();
    const member = await db.user.create({ data: { name: "E", email: `r1428e-${t}@test.dev`, passwordHash: "x" } });
    await db.teamMember.create({ data: { ownerId: owner.user.id, userId: member.id, email: member.email, role: "editor", status: "active", accountIds: JSON.stringify([owner.accounts.instagram.id]), tokenHash: `r1428-${t}`, acceptedAt: new Date() } });
    const { key } = await rawKey(member.id, owner.user.id);
    const args = { mediaId: owner.media.id, targets: [{ platform: "instagram", caption: "hi" }] };
    const draft = await callTool("create_post", args, { key });
    expect(draft.body.result!.isError).toBe(false);
    const blocked = await callTool("create_post", { ...args, send: "schedule", scheduledAt: inHours(4), idempotencyKey: `r1428-${tag()}` }, { key });
    expect(blocked.body.result!.isError).toBe(true);
    const err = (blocked.body.result!.structuredContent as { error: { code: string; message: string } }).error;
    expect(err.code).toBe("role");
    expect(err.message).toContain("Editors can't publish");
  }, 20_000);

  test("a tool over its per minute limit answers with a tool error that says how long to wait", async () => {
    const { user } = await person();
    const { key } = await rawKey(user.id);
    let last: Rpc | undefined;
    for (let i = 0; i < 21; i++) last = (await callTool("cancel_post", { postId: "nope" }, { key })).body;
    expect(last!.result!.isError).toBe(true);
    const err = (last!.result!.structuredContent as { error: { code: string; retryAfter: number } }).error;
    expect(err.code).toBe("rate_limited");
    expect(err.retryAfter).toBeGreaterThan(0);
  }, 20_000);
});

/* Review fixes: what the official TypeScript SDK client sends (1.x line and 2.x line), replayed step by step. */
const URL_MCP = "https://www.outlly.test/api/v1/mcp";
const b64 = (s: string) => `=?base64?${Buffer.from(s, "utf8").toString("base64")}?=`;
let ip = 0;
const freshIp = () => `203.0.113.${(++ip % 250) + 1}`;

function wire(body: unknown, headers: Record<string, string>, init: { url?: string; raw?: BodyInit; extra?: RequestInit } = {}) {
  return new NextRequest(init.url ?? URL_MCP, {
    method: "POST",
    body: init.raw ?? JSON.stringify(body),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    ...init.extra,
  } as RequestInit);
}
const hit = async (r: NextRequest) => {
  const res = await mcp.POST(r, ctx());
  const text = await res.text();
  return { res, text, body: (text ? JSON.parse(text) : null) as Rpc | null };
};
function plainJson(res: Response) {
  expect(res.headers.get("content-type")).toContain("application/json");
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("mcp-session-id")).toBeNull();
}
const meta26 = { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientInfo": { name: "sdk", version: "2.5.0" }, "io.modelcontextprotocol/clientCapabilities": {} };
const modernHeaders = (key: string, method: string, name?: string) => ({
  authorization: `Bearer ${key}`,
  "mcp-protocol-version": MODERN,
  "mcp-method": method,
  ...(name === undefined ? {} : { "mcp-name": name }),
});
const toolErr = (b: Rpc | null) => (b!.result!.structuredContent as { error: { code: string; message: string } & Record<string, unknown> }).error;

describe("replayed client transcripts", () => {
  test("modern era (SDK 2.x, versionNegotiation auto): server/discover, tools/list, tools/call with Mcp-Name plain and base64", async () => {
    const { user, accounts } = await person();
    const { key } = await rawKey(user.id);
    const probe = await hit(wire({ jsonrpc: "2.0", id: "probe-1", method: "server/discover", params: { _meta: meta26 } }, modernHeaders(key, "server/discover")));
    expect(probe.res.status).toBe(200);
    plainJson(probe.res);
    expect(probe.body).toMatchObject({ jsonrpc: "2.0", id: "probe-1", result: { resultType: "complete", supportedVersions: [MODERN] } });

    const list = await hit(wire({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta26 } }, modernHeaders(key, "tools/list")));
    expect(list.res.status).toBe(200);
    plainJson(list.res);
    expect((list.body!.result!.tools as unknown[]).length).toBe(9);

    for (const [id, name] of [[2, "list_accounts"], [3, b64("list_accounts")]] as const) {
      const call = await hit(wire({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "list_accounts", arguments: {}, _meta: meta26 } }, modernHeaders(key, "tools/call", name)));
      expect(call.res.status).toBe(200);
      plainJson(call.res);
      expect(call.body!.id).toBe(id);
      expect(structured(call.body!).data).toMatchObject([{ id: accounts.instagram.id }]);
    }
  }, 20_000);

  test("legacy era (SDK 1.x, and 2.x by default): initialize, notifications/initialized, GET 405, tools/list, tools/call", async () => {
    const { user, media } = await person();
    const { key } = await rawKey(user.id);
    const auth = { authorization: `Bearer ${key}` };
    const init = await hit(wire({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: "sdk", version: "1.32.2" } } }, auth));
    expect(init.res.status).toBe(200);
    plainJson(init.res);
    expect(init.body!.result).toMatchObject({ protocolVersion: LEGACY, capabilities: { tools: {} } });

    // From here the 1.x transport sends the negotiated version as a header, and no _meta.
    const v = { ...auth, "mcp-protocol-version": LEGACY };
    const note = await hit(wire({ jsonrpc: "2.0", method: "notifications/initialized" }, v));
    expect(note.res.status).toBe(202);
    expect(note.text).toBe("");
    expect(note.res.headers.get("mcp-session-id")).toBeNull();

    // After the 202 the SDK opens a GET stream with Accept: text/event-stream; 405 tells it there is none.
    const get = mcp.GET();
    expect(get.status).toBe(405);
    expect(get.headers.get("Allow")).toBe("POST");
    expect(get.headers.get("content-type")).toContain("application/json");

    const list = await hit(wire({ jsonrpc: "2.0", id: 1, method: "tools/list" }, v));
    expect(list.res.status).toBe(200);
    plainJson(list.res);
    expect(list.body!.result!.resultType).toBeUndefined();

    const call = await hit(wire({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_media", arguments: {} } }, v));
    expect(call.res.status).toBe(200);
    plainJson(call.res);
    expect((structured(call.body!).data as { id: string }[]).map((f) => f.id)).toEqual([media.id]);
  }, 20_000);

  test("a wrong key on either era is a 401 whose challenge names the problem and has no resource_metadata", async () => {
    const wrong = "outl_" + "B".repeat(43);
    for (const r of [
      wire({ jsonrpc: "2.0", id: "probe-1", method: "server/discover", params: { _meta: meta26 } }, { ...modernHeaders(wrong, "server/discover"), "x-forwarded-for": freshIp() }),
      wire({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: LEGACY, capabilities: {} } }, { authorization: `Bearer ${wrong}`, "x-forwarded-for": freshIp() }),
    ]) {
      const { res, body } = await hit(r);
      expect(res.status).toBe(401);
      plainJson(res);
      const challenge = res.headers.get("WWW-Authenticate")!;
      expect(challenge).toStartWith('Bearer realm="outlly", error="invalid_token", error_description="That API key');
      expect(challenge).not.toContain("resource_metadata");
      expect(body!.error!.code).toBe(-31401);
    }
  }, 20_000);
});

describe("idempotency through MCP", () => {
  test("the same key with other arguments is refused 422, and a retry after a refused schedule fills the same draft", async () => {
    const { user, media } = await person();
    const { key } = await rawKey(user.id);
    const k = `r1428-${tag()}`;
    const base = { mediaId: media.id, targets: [{ platform: "instagram", caption: "first" }], idempotencyKey: k };
    expect((await callTool("create_post", base, { key })).body.result!.isError).toBe(false);
    const changed = await callTool("create_post", { ...base, targets: [{ platform: "instagram", caption: "second" }] }, { key });
    expect(changed.body.result!.isError).toBe(true);
    expect(toolErr(changed.body)).toMatchObject({ code: "idempotency_key_reused" });
    expect(toolErr(changed.body).message).toContain("already used");
    expect(await db.post.count({ where: { userId: user.id } })).toBe(1);

    const k2 = `r1428-${tag()}`;
    const args = { mediaId: media.id, targets: [{ platform: "instagram", caption: "retry" }], send: "schedule", idempotencyKey: k2 };
    const refused = await callTool("create_post", { ...args, scheduledAt: new Date(Date.now() + 5_000).toISOString() }, { key });
    expect(refused.body.result!.isError).toBe(true);
    const draftId = toolErr(refused.body).draftId as string;
    expect(draftId).toBeString();
    const retried = await callTool("create_post", { ...args, scheduledAt: inHours(6) }, { key });
    expect(retried.body.result!.isError).toBe(false);
    expect(structured(retried.body).data).toMatchObject({ id: draftId, status: "scheduled" });
    expect(await db.post.count({ where: { userId: user.id } })).toBe(2);
  }, 20_000);
});

describe("one person can't reach another's data", () => {
  test("get_post, cancel_post, create_post with their media or account, and a cursor from their post all refuse with no data", async () => {
    const me = await person();
    const them = await person();
    const { key } = await rawKey(me.user.id);
    const theirs = await db.post.create({
      data: { userId: them.user.id, mediaId: them.media.id, status: "scheduled", scheduledAt: new Date(Date.now() + 9 * 3600_000), targets: { create: [{ platform: "instagram", socialAccountId: them.accounts.instagram.id, caption: "secret caption" }] } },
    });
    for (const [name, args] of [
      ["get_post", { postId: theirs.id }],
      ["cancel_post", { postId: theirs.id }],
      ["create_post", { mediaId: them.media.id, targets: [{ platform: "instagram", caption: "x" }] }],
      ["create_post", { mediaId: me.media.id, targets: [{ platform: "instagram", accountId: them.accounts.instagram.id, caption: "x" }] }],
      ["list_posts", { cursor: theirs.id }],
    ] as const) {
      const r = await callTool(name, args, { key });
      expect(r.body.result!.isError).toBe(true);
      expect(JSON.stringify(r.body)).not.toContain("secret caption");
      expect(structured(r.body).data).toBeUndefined();
    }
    const still = await db.post.findUniqueOrThrow({ where: { id: theirs.id } });
    expect(still.status).toBe("scheduled");
    expect(await db.post.count({ where: { userId: me.user.id } })).toBe(0);
    expect(await db.post.count({ where: { userId: them.user.id } })).toBe(1);
  }, 20_000);
});

describe("team roles on every tool", () => {
  async function member(role: "editor" | "manager", owner: Awaited<ReturnType<typeof person>>, shared: string[]) {
    const t = tag();
    const m = await db.user.create({ data: { name: role, email: `r1428${role}-${t}@test.dev`, passwordHash: "x" } });
    await db.teamMember.create({ data: { ownerId: owner.user.id, userId: m.id, email: m.email, role, status: "active", accountIds: JSON.stringify(shared), tokenHash: `r1428-${t}`, acceptedAt: new Date() } });
    return (await rawKey(m.id, owner.user.id)).key;
  }

  test("an Editor reads, drafts and cancels but can't schedule; a Manager can do all of it", async () => {
    for (const role of ["editor", "manager"] as const) {
      const owner = await person();
      const key = await member(role, owner, [owner.accounts.instagram.id]);
      for (const name of ["list_accounts", "list_media", "list_posts", "next_queue_slot"]) expect((await callTool(name, {}, { key })).body.result!.isError).toBe(false);
      const draft = await callTool("create_post", { mediaId: owner.media.id, targets: [{ platform: "instagram", caption: role }] }, { key });
      expect(draft.body.result!.isError).toBe(false);
      const id = (structured(draft.body).data as { id: string }).id;
      expect((await callTool("get_post", { postId: id }, { key })).body.result!.isError).toBe(false);
      const sched = await callTool("create_post", { mediaId: owner.media.id, targets: [{ platform: "instagram", caption: "b" }], send: "schedule", scheduledAt: inHours(7), idempotencyKey: `r1428-${tag()}` }, { key });
      expect(sched.body.result!.isError).toBe(role === "editor");
      if (role === "editor") expect(toolErr(sched.body).code).toBe("role");
      else expect(structured(sched.body).data).toMatchObject({ status: "scheduled" });
      // An Editor can't book, so the owner books one for the Editor to take off.
      const booked =
        role === "editor"
          ? await callTool("create_post", { mediaId: owner.media.id, targets: [{ platform: "instagram", caption: "o" }], send: "schedule", scheduledAt: inHours(7), idempotencyKey: `r1428-${tag()}` }, { key: (await rawKey(owner.user.id)).key })
          : sched;
      const off = await callTool("cancel_post", { postId: (structured(booked.body).data as { id: string }).id }, { key });
      expect(structured(off.body)).toMatchObject({ data: { status: "draft" }, unscheduled: true });
    }
  }, 20_000);

  test("a member's key reaches only the accounts shared with that member", async () => {
    const owner = await person({ platforms: ["instagram", "youtube"] });
    const key = await member("manager", owner, [owner.accounts.instagram.id]);
    const accts = await callTool("list_accounts", {}, { key });
    expect((structured(accts.body).data as { id: string }[]).map((a) => a.id)).toEqual([owner.accounts.instagram.id]);
    const other = await callTool("create_post", { mediaId: owner.media.id, targets: [{ platform: "youtube", accountId: owner.accounts.youtube.id, title: "t" }] }, { key });
    expect(other.body.result!.isError).toBe(true);
    const ownersPost = await db.post.create({ data: { userId: owner.user.id, mediaId: owner.media.id, targets: { create: [{ platform: "youtube", socialAccountId: owner.accounts.youtube.id, caption: "only youtube" }] } } });
    const seen = await callTool("list_posts", {}, { key });
    expect((structured(seen.body).data as { id: string }[]).map((p) => p.id)).not.toContain(ownersPost.id);
  }, 20_000);
});

describe("abuse", () => {
  const big = () => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { pad: "x".repeat(300_000) } });

  test("a body over 256 KB is 413: by Content-Length before reading, and by counting when the length is missing or false", async () => {
    const { user } = await person();
    const { key } = await rawKey(user.id);
    const declared = await hit(wire(null, { "content-length": "300100", "x-forwarded-for": freshIp() }, { raw: big() }));
    expect(declared.res.status).toBe(413);
    expect(declared.body!.error!.code).toBe(-31413);
    expect(declared.body!.id).toBeUndefined();
    const lying = await hit(wire(null, { authorization: `Bearer ${key}`, "content-length": "20" }, { raw: big() }));
    expect(lying.res.status).toBe(413);
    let pulls = 0;
    const endless = () =>
      new ReadableStream<Uint8Array>({ pull: (c) => void (++pulls > 100 ? c.close() : c.enqueue(new Uint8Array(16 * 1024).fill(32))) }, { highWaterMark: 0 });
    const streamed = await hit(wire(null, { authorization: `Bearer ${key}` }, { raw: endless(), extra: { duplex: "half" } as RequestInit }));
    expect(streamed.res.status).toBe(413);
    expect(streamed.body!.error!.code).toBe(-31413);
    // 256 KB is 16 chunks of 16 KB: the reader stops at the first chunk past it, not at the end of the stream.
    expect(pulls).toBeGreaterThanOrEqual(17);
    expect(pulls).toBeLessThanOrEqual(18);
    pulls = 0;
    const anon = await hit(wire(null, { "x-forwarded-for": freshIp() }, { raw: endless(), extra: { duplex: "half" } as RequestInit }));
    expect(anon.res.status).toBe(401);
    expect(anon.body!.id).toBeUndefined();
    expect(pulls).toBe(0);
  }, 20_000);

  test("Origin null and Origin evil.test with Host evil.test are 403", async () => {
    const { user } = await person();
    const { key } = await rawKey(user.id);
    const body = { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta26 } };
    for (const [origin, url] of [["null", URL_MCP], ["https://evil.test", "https://evil.test/api/v1/mcp"]]) {
      const { res, body: b } = await hit(wire(body, { ...modernHeaders(key, "tools/list"), origin, host: "evil.test" }, { url }));
      expect(res.status).toBe(403);
      expect(b!.error!.code).toBe(-31403);
    }
    const apex = await hit(wire(body, { ...modernHeaders(key, "tools/list"), origin: "https://outlly.com" }));
    expect(apex.res.status).toBe(200);
  }, 20_000);

  test("__proto__ and deep nesting in arguments are refused without harm, a key in the query is ignored", async () => {
    const { user, media } = await person();
    const { key } = await rawKey(user.id);
    const proto = await hit(
      wire(null, modernHeaders(key, "tools/call", "list_media"), {
        raw: `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_media","arguments":{"__proto__":{"polluted":true}},"_meta":${JSON.stringify(meta26)}}}`,
      }),
    );
    expect(proto.res.status).toBe(200);
    expect(proto.body!.result!.isError).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const deep = "[".repeat(20_000) + "]".repeat(20_000);
    const nested = await hit(
      wire(null, modernHeaders(key, "tools/call", "create_post"), {
        raw: `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_post","arguments":{"mediaId":"${media.id}","targets":${deep}},"_meta":${JSON.stringify(meta26)}}}`,
      }),
    );
    expect(nested.res.status).toBeLessThan(500);
    expect(nested.body!.error ?? nested.body!.result!.isError).toBeTruthy();
    expect(await db.post.count({ where: { userId: user.id } })).toBe(0);

    for (const q of ["key", "api_key", "access_token"]) {
      const r = await hit(wire({ jsonrpc: "2.0", id: 3, method: "tools/list" }, { "mcp-protocol-version": LEGACY, "x-forwarded-for": freshIp() }, { url: `${URL_MCP}?${q}=${key}` }));
      expect(r.res.status).toBe(401);
    }
  }, 20_000);

  test("tools/call with no Mcp-Name, or a base64 Mcp-Name that is another tool, is a header mismatch", async () => {
    const { user } = await person();
    const { key } = await rawKey(user.id);
    const call = { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "list_accounts", arguments: {}, _meta: meta26 } };
    for (const name of [undefined, b64("list_media")]) {
      const { res, body } = await hit(wire(call, modernHeaders(key, "tools/call", name)));
      expect(res.status).toBe(400);
      expect(body!.error!.code).toBe(-32020);
      expect(body!.id).toBe(4);
    }
  }, 20_000);
});

describe("next_queue_slot and GET /api/v1/queue/next", () => {
  const rest = async (key: string, exclude?: string) => {
    const r = await restQueueNext.GET(new NextRequest(`https://www.outlly.test/api/v1/queue/next${exclude ? `?exclude=${exclude}` : ""}`, { headers: { authorization: `Bearer ${key}` } }), ctx());
    expect(r.status).toBe(200);
    return (await r.json()) as { data: { at: string | null } };
  };
  const tool = async (key: string, args: Record<string, unknown>) => {
    const r = await callTool("next_queue_slot", args, { key });
    expect(r.body.result!.isError).toBe(false);
    return structured(r.body);
  };

  test("the tool answers exactly what the REST route answers: no slots, a free slot, and a post left out", async () => {
    const { user, media } = await person();
    const { key } = await rawKey(user.id);
    const none = await rest(key);
    expect(none.data.at).toBeNull();
    expect(await tool(key, {})).toEqual(none);

    for (let day = 0; day < 7; day++) await db.queueSlot.create({ data: { userId: user.id, day, minute: 600 } });
    const free = await rest(key);
    expect(free.data.at).toBeString();
    expect(await tool(key, {})).toEqual(free);

    const booked = await db.post.create({ data: { userId: user.id, mediaId: media.id, status: "scheduled", scheduledAt: new Date(free.data.at!) } });
    const after = await rest(key);
    expect(after.data.at).not.toBe(free.data.at);
    expect(await tool(key, {})).toEqual(after);
    const moving = await rest(key, booked.id);
    expect(moving.data.at).toBe(free.data.at);
    expect(await tool(key, { excludePostId: booked.id })).toEqual(moving);
  }, 20_000);
});
