/**
 * R1426/R1427 stage 2: the Bluesky and Telegram switch (ships off), the connect form route, what Accounts and
 * onboarding offer while a platform is off or on, and the copy and format rules both platforms add. No network:
 * every Bluesky and Telegram call is a stubbed fetch.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import * as realAdmin from "../lib/admin/auth";

const jar = new Map<string, string>();
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string) => void jar.set(k, v ?? ""),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));

const g = globalThis as unknown as { __r1426User?: unknown; __r1426Admin?: unknown };
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => g.__r1426User ?? null }));
mock.module("../lib/admin/auth", () => ({ ...realAdmin, getAdmin: async () => g.__r1426Admin ?? null }));

let db: typeof import("../lib/db").db;
let decrypt: typeof import("../lib/crypto").decrypt;
let settings: typeof import("../lib/settings");
let registry: typeof import("../lib/social/registry");
let net: typeof import("../lib/net/assert-public");
let bsky: typeof import("../lib/social/bluesky");
let credRoute: typeof import("../app/api/accounts/[platform]/credentials/route");
let connectRoute: typeof import("../app/api/accounts/[platform]/connect/route");
let accountsRoute: typeof import("../app/api/accounts/route");
let adminPlatforms: typeof import("../app/api/admin/platforms/route");
let envMod: typeof import("../lib/env");
let realLookup: (h: string) => Promise<{ address: string }[]>;
let pinned: typeof import("../lib/net/pinned-fetch");
const realFetch = globalThis.fetch;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ decrypt } = await import("../lib/crypto"));
  settings = await import("../lib/settings");
  registry = await import("../lib/social/registry");
  net = await import("../lib/net/assert-public");
  bsky = await import("../lib/social/bluesky");
  credRoute = await import("../app/api/accounts/[platform]/credentials/route");
  connectRoute = await import("../app/api/accounts/[platform]/connect/route");
  accountsRoute = await import("../app/api/accounts/route");
  adminPlatforms = await import("../app/api/admin/platforms/route");
  envMod = await import("../lib/env");
  realLookup = net.resolver.lookup;
  pinned = await import("../lib/net/pinned-fetch");
  pinned.pinnedTransport.send = pinned.fetchTransportForTests();
  net.resolver.lookup = async () => [{ address: "93.184.216.34" }];
}, 60_000);
afterEach(() => {
  globalThis.fetch = realFetch;
  delete g.__r1426User;
  delete g.__r1426Admin;
  (envMod.env as { MOCK_SOCIAL_PUBLISHING: boolean }).MOCK_SOCIAL_PUBLISHING = false;
});
afterAll(async () => {
  net.resolver.lookup = realLookup;
  await switches(false, false);
});

let n = 0;
const tag = () => `${Date.now()}-${++n}`;
let ip = 0;
const post = (path: string, body: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json", "x-forwarded-for": `10.9.${Math.floor(++ip / 250)}.${ip % 250}` },
  });
const req = (method: string, path: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json", "x-forwarded-for": `10.8.${Math.floor(++ip / 250)}.${ip % 250}` } });
const params = (platform: string) => ({ params: Promise.resolve({ platform }) });

async function person(role = "owner") {
  const t = tag();
  const user = await db.user.create({ data: { name: `P${t}`, email: `r1426c-${t}@test.dev`, passwordHash: "x" } });
  g.__r1426User = { ...user, role, joinedAt: user.createdAt, actor: null, scope: null };
  return user;
}
async function switches(b: boolean, t: boolean) {
  await settings.saveConfig("platforms", { bluesky: { on: b }, telegram: { on: t } } as never);
  await registry.loadKeys();
}
const superAdmin = () => void (g.__r1426Admin = { id: "a1", name: "Root", login: "root", role: "super" });

const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const PDS = "https://pds.example.test";
const APP_PASSWORD = "abcd-efgh-ijkl-mnop";
const TOKEN = "123456789:TEST-fake-token-for-tests_0000000000";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (exp: number) => `${b64({ alg: "ES256K" })}.${b64({ exp, sub: DID })}.sig`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function blueskyOk(fail?: { status: number; error: string }) {
  const urls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("createSession")) {
      if (fail) return json({ error: fail.error, message: fail.error }, fail.status);
      const now = Math.floor(Date.now() / 1000);
      return json({
        did: DID,
        handle: "me.bsky.social",
        accessJwt: jwt(now + 7200),
        refreshJwt: jwt(now + 60 * 86400),
        didDoc: { id: DID, service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: PDS }] },
      });
    }
    if (url.includes("getProfile")) return json({ displayName: "Me" });
    return json({ error: "NotFound" }, 404);
  }) as typeof fetch;
  return urls;
}
function telegramOk(over: { chatType?: string; status?: string; getMe?: Response } = {}) {
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url.endsWith("/getMe")) return over.getMe ?? json({ ok: true, result: { id: 123456789, is_bot: true, username: "outlly_test_bot" } });
    if (url.endsWith("/getChat")) return json({ ok: true, result: { id: -1001234567890, type: over.chatType ?? "channel", title: "Outlly demo", username: "outllydemo" } });
    if (url.endsWith("/getChatMember")) return json({ ok: true, result: { status: over.status ?? "administrator", can_post_messages: true } });
    return json({ ok: false, error_code: 404, description: "Not Found" }, 404);
  }) as typeof fetch;
}

describe("the switch", () => {
  test("ships off: not live, not connectable by a creator, a super admin can still connect", async () => {
    await switches(false, false);
    expect(registry.livePlatforms()).not.toContain("bluesky");
    expect(registry.livePlatforms()).not.toContain("telegram");
    expect(registry.formConnectAllowed("bluesky", false)).toBe(false);
    expect(registry.formConnectAllowed("bluesky", true)).toBe(true);
    await switches(true, false);
    expect(registry.livePlatforms()).toContain("bluesky");
    expect(registry.livePlatforms()).not.toContain("telegram");
    expect(registry.formConnectAllowed("bluesky", false)).toBe(true);
    expect(registry.formConnectAllowed("telegram", false)).toBe(false);
  });

  test("rehearsal mode does not open a switched-off platform", async () => {
    await switches(false, false);
    (envMod.env as { MOCK_SOCIAL_PUBLISHING: boolean }).MOCK_SOCIAL_PUBLISHING = true;
    expect(registry.formConnectAllowed("telegram", false)).toBe(false);
  });

  test("only exactly true counts as on", async () => {
    await settings.saveConfig("platforms", { bluesky: { on: "yes" } } as never).catch(() => null);
    await registry.loadKeys();
    expect(registry.formConnectAllowed("bluesky", false)).toBe(false);
  });

  test("admin route: PUT {platform, on} flips it, GET and PUT report switches, a bad body is 400, no admin is 401", async () => {
    await switches(false, false);
    expect((await adminPlatforms.PUT(req("PUT", "/api/admin/platforms", { platform: "telegram", on: true }), { params: Promise.resolve({}) } as never)).status).toBe(401);
    superAdmin();
    const on = await adminPlatforms.PUT(req("PUT", "/api/admin/platforms", { platform: "telegram", on: true }), { params: Promise.resolve({}) } as never);
    expect(on.status).toBe(200);
    expect((await on.json()).switches).toEqual({ bluesky: false, telegram: true });
    expect(registry.formConnectAllowed("telegram", false)).toBe(true);
    const got = await adminPlatforms.GET(req("GET", "/api/admin/platforms"), { params: Promise.resolve({}) } as never);
    const body = await got.json();
    expect(body.switches).toEqual({ bluesky: false, telegram: true });
    expect(body.live).toContain("telegram");
    const off = await adminPlatforms.PUT(req("PUT", "/api/admin/platforms", { platform: "telegram", on: false }), { params: Promise.resolve({}) } as never);
    expect((await off.json()).switches.telegram).toBe(false);
    expect((await adminPlatforms.PUT(req("PUT", "/api/admin/platforms", { platform: "telegram", on: "yes" }), { params: Promise.resolve({}) } as never)).status).toBe(400);
    expect((await adminPlatforms.PUT(req("PUT", "/api/admin/platforms", { platform: "bluesky", on: true, clientId: "x" }), { params: Promise.resolve({}) } as never)).status).toBe(400);
  });
});

describe("POST /api/accounts/{platform}/credentials", () => {
  const connect = (platform: string, body: unknown) => credRoute.POST(post(`/api/accounts/${platform}/credentials`, body), params(platform) as never);

  test("switched off: 404 for a creator, a super admin can connect", async () => {
    await switches(false, false);
    await person();
    const off = await connect("bluesky", { identifier: "me.bsky.social", appPassword: APP_PASSWORD });
    expect(off.status).toBe(404);
    superAdmin();
    blueskyOk();
    expect((await connect("bluesky", { identifier: "me.bsky.social", appPassword: APP_PASSWORD })).status).toBe(201);
  });

  test("a platform that signs in with OAuth has no form (404); a teammate can't connect (403)", async () => {
    await switches(true, true);
    await person();
    expect((await connect("instagram", {})).status).toBe(404);
    await person("editor");
    expect((await connect("telegram", { botToken: TOKEN, chat: "@outllydemo" })).status).toBe(403);
  });

  test("Bluesky: 201, the account is stored with no app password anywhere in the response, the row or the logs", async () => {
    await switches(true, false);
    const user = await person();
    const urls = blueskyOk();
    const logs: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
    let res: Response;
    try {
      res = await connect("bluesky", { identifier: "Me.bsky.social", appPassword: APP_PASSWORD });
    } finally {
      console.warn = warn;
    }
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain(APP_PASSWORD);
    expect(text).not.toContain("refreshJwt");
    const { account } = JSON.parse(text);
    expect(account).toMatchObject({ platform: "bluesky", username: "@me.bsky.social" });
    const row = await db.socialAccount.findFirstOrThrow({ where: { userId: user.id, platform: "bluesky" } });
    expect(row.platformUserId).toBe(DID);
    expect(JSON.stringify(row)).not.toContain(APP_PASSWORD);
    expect(logs.join("\n")).not.toContain(APP_PASSWORD);
    expect(urls.some((u) => u.includes("com.atproto.server.createSession"))).toBe(true);
  });

  test("Bluesky refusals carry the code, status and plain message from verifyBluesky", async () => {
    await switches(true, false);
    await person();
    const cases: [{ status: number; error: string }, string, number][] = [
      [{ status: 401, error: "AuthenticationRequired" }, "BAD_CREDENTIALS", 400],
      [{ status: 401, error: "AuthFactorTokenRequired" }, "TWO_FACTOR_REQUIRED", 400],
      [{ status: 400, error: "AccountTakedown" }, "SUSPENDED", 403],
      [{ status: 429, error: "RateLimitExceeded" }, "RATE_LIMITED", 429],
      [{ status: 503, error: "Unavailable" }, "PLATFORM_DOWN", 502],
    ];
    const warn = console.warn;
    console.warn = () => {};
    try {
      for (const [fail, code, status] of cases) {
        blueskyOk(fail);
        const res = await connect("bluesky", { identifier: "me.bsky.social", appPassword: APP_PASSWORD });
        const body = await res.json();
        expect([fail.error, res.status, body.code]).toEqual([fail.error, status, code]);
        expect(JSON.stringify(body)).not.toContain(APP_PASSWORD);
        expect(body.error).not.toMatch(/[\u2013\u2014]/);
      }
      const bad = await connect("bluesky", { identifier: "me.bsky.social", appPassword: APP_PASSWORD, service: "http://pds.example.test" });
      expect((await bad.json()).code).toBe("SERVER_NOT_ALLOWED");
    } finally {
      console.warn = warn;
    }
  });

  test("missing fields: 400 BAD_CREDENTIALS that says what to enter", async () => {
    await switches(true, true);
    await person();
    const b = await (await connect("bluesky", { identifier: "me.bsky.social" })).json();
    expect(b).toMatchObject({ code: "BAD_CREDENTIALS", error: "Enter your Bluesky handle and an app password, then try again." });
    const t = await (await connect("telegram", { botToken: TOKEN })).json();
    expect(t).toMatchObject({ code: "BAD_CREDENTIALS", error: "Paste the bot token from BotFather and your channel's @username or link, then try again." });
  });

  test("Telegram: 201, the bot token is stored encrypted and never returned", async () => {
    await switches(false, true);
    const user = await person();
    telegramOk();
    const res = await connect("telegram", { botToken: TOKEN, chat: "https://t.me/outllydemo" });
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain(TOKEN);
    expect(JSON.parse(text).account).toMatchObject({ platform: "telegram", username: "@outllydemo" });
    const row = await db.socialAccount.findFirstOrThrow({ where: { userId: user.id, platform: "telegram" } });
    expect(row.platformUserId).toBe("-1001234567890");
    expect(row.accessToken).not.toContain(TOKEN);
    expect(decrypt(row.accessToken)).toBe(TOKEN);
  });

  test("Telegram refusals: a group is NOT_A_CHANNEL, a member bot is NOT_ADMIN, a dead token is BAD_CREDENTIALS", async () => {
    await switches(false, true);
    await person();
    const warn = console.warn;
    const logs: string[] = [];
    console.warn = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
    try {
      telegramOk({ chatType: "supergroup" });
      expect((await (await connect("telegram", { botToken: TOKEN, chat: "@outllydemo" })).json()).code).toBe("NOT_A_CHANNEL");
      telegramOk({ status: "member" });
      expect((await (await connect("telegram", { botToken: TOKEN, chat: "@outllydemo" })).json()).code).toBe("NOT_ADMIN");
      telegramOk({ getMe: json({ ok: false, error_code: 401, description: "Unauthorized" }, 401) });
      const dead = await connect("telegram", { botToken: TOKEN, chat: "@outllydemo" });
      expect(dead.status).toBe(400);
      expect((await dead.json()).code).toBe("BAD_CREDENTIALS");
    } finally {
      console.warn = warn;
    }
    expect(logs.join("\n")).not.toContain(TOKEN);
  });

  test("rehearsal mode: a practice account, no call to the platform", async () => {
    await switches(true, true);
    const user = await person();
    (envMod.env as { MOCK_SOCIAL_PUBLISHING: boolean }).MOCK_SOCIAL_PUBLISHING = true;
    let called = 0;
    globalThis.fetch = (async () => {
      called++;
      return json({}, 500);
    }) as unknown as typeof fetch;
    expect((await connect("telegram", { botToken: TOKEN, chat: "@outllydemo" })).status).toBe(201);
    expect(called).toBe(0);
    expect(await db.socialAccount.count({ where: { userId: user.id, platform: "telegram" } })).toBe(1);
  });
});

describe("what Accounts, connect and onboarding offer", () => {
  const getAccounts = async () => (await accountsRoute.GET(req("GET", "/api/accounts"), { params: Promise.resolve({}) } as never)).json();

  test("accounts GET: form false while off, true when on or for a super admin; the old platforms keep their setup shape", async () => {
    await switches(false, false);
    await person();
    let a = await getAccounts();
    expect(a.setup.bluesky).toEqual({ oauth: false, token: false, form: false, practice: expect.any(Boolean) });
    expect(a.live).not.toContain("bluesky");
    expect(Object.keys(a.setup.instagram).sort()).toEqual(["oauth", "practice", "token"]);
    superAdmin();
    a = await getAccounts();
    expect(a.setup.telegram.form).toBe(true);
    delete g.__r1426Admin;
    await switches(true, true);
    a = await getAccounts();
    expect(a.setup.bluesky.form).toBe(true);
    expect(a.live).toEqual(expect.arrayContaining(["bluesky", "telegram"]));
  });

  test("brand plans: the account cap counts Bluesky and Telegram only once they are on", async () => {
    const user = await person();
    const t = tag();
    const plan = await db.plan.create({ data: { slug: `r1426c-${t}`, name: "Agency", priceMinor: 100, state: "hidden", brandLimit: 2 } });
    await db.subscription.create({ data: { userId: user.id, planId: plan.id, status: "active", priceMinor: 100, currency: "INR", interval: "month", provider: "mock", currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000) } });
    await switches(false, false);
    const off = (await getAccounts()).accountLimit;
    await switches(true, true);
    const on = (await getAccounts()).accountLimit;
    expect(on - off).toBe(4);
  });

  test("connect: off sends the person back with reason=not_configured, on opens the Accounts form", async () => {
    await switches(false, false);
    await person();
    const off = await connectRoute.GET(req("GET", "/api/accounts/bluesky/connect"), params("bluesky"));
    const back = new URL(off.headers.get("location")!);
    expect(back.searchParams.get("reason")).toBe("not_configured");
    expect(back.searchParams.get("connect_error")).toBe("bluesky");
    await switches(true, false);
    const on = await connectRoute.GET(req("GET", "/api/accounts/bluesky/connect"), params("bluesky"));
    const to = new URL(on.headers.get("location")!);
    expect(to.pathname).toBe("/accounts");
    expect(to.searchParams.get("connect")).toBe("bluesky");
  });
});

describe("copy and format rules", () => {
  test("text posts go to both; Bluesky counts graphemes against 300; Telegram captions stop at 1024, text posts at 4096", async () => {
    const { TEXT_PLATFORMS } = await import("../lib/formats");
    const { copyLimitIssues, platformLength } = await import("../lib/posts/limits");
    const { mediaCaptionLimit } = await import("../lib/client/checks");
    expect(TEXT_PLATFORMS).toEqual(["x", "threads", "facebook", "linkedin", "bluesky", "telegram"]);
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    expect(platformLength("bluesky", family)).toBe(1);
    expect(copyLimitIssues({ platform: "bluesky", caption: "a".repeat(300) }, "text")).toEqual([]);
    expect(copyLimitIssues({ platform: "bluesky", caption: "a".repeat(301) }, "text")).toHaveLength(1);
    expect(mediaCaptionLimit("telegram")).toBe(1024);
    expect(copyLimitIssues({ platform: "telegram", caption: "a".repeat(1025) }, "photo")).toHaveLength(1);
    expect(copyLimitIssues({ platform: "telegram", caption: "a".repeat(1025) }, "text")).toEqual([]);
    expect(copyLimitIssues({ platform: "telegram", caption: "a".repeat(4097) }, "text")).toHaveLength(1);
    for (const i of copyLimitIssues({ platform: "bluesky", caption: "a".repeat(301) }, "text")) expect(i.message).not.toMatch(/[\u2013\u2014]/);
  });

  test("profile links: Bluesky by DID, Telegram only for a public @channel", async () => {
    const { accountUrl } = await import("../lib/profile-card-core");
    expect(accountUrl("bluesky", "@me.bsky.social", DID)).toBe(`https://bsky.app/profile/${DID}`);
    expect(accountUrl("telegram", "@outllydemo", "-1001")).toBe("https://t.me/outllydemo");
    expect(accountUrl("telegram", "Private room", "-1001")).toBeNull();
  });
});
