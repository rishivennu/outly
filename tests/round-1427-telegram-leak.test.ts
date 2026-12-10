/**
 * R1427 review S5: the bot token rides in every Bot API URL, so every failure Telegram (or the line to it) can hand
 * back is walked here, for every call telegram.ts makes, and the token must be absent from the thrown error (message,
 * technical, cause chain), from anything logged, from the connect route's JSON answer and from the errorMessage the
 * queue stores on a failed post. No network: fetch is stubbed and echoes the request URL back in every way it can.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import * as realAdmin from "../lib/admin/auth";
import * as realRegistry from "../lib/social/registry";
import { tgCall, tgGetChat, tgGetChatMember, tgGetMe, TelegramPublisher } from "../lib/social/telegram";
import { redactToken, telegramPostId } from "../lib/social/telegram-text";
import type { AccountContext, MediaContext, PublishContext } from "../lib/social/types";

const jar = new Map<string, string>();
mock.module("next/headers", () => ({
  cookies: () => ({ get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined), getAll: () => [], has: (k: string) => jar.has(k), set: () => {}, delete: () => {} }),
  headers: () => new Headers(),
}));
const g = globalThis as unknown as { __tgLeakUser?: unknown; __tgLeakPublisher?: boolean; __queueBackend?: unknown };
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => g.__tgLeakUser ?? null }));
mock.module("../lib/admin/auth", () => ({ ...realAdmin, getAdmin: async () => null }));
const realFor = realRegistry.publisherForAccount;
mock.module("../lib/social/registry", () => ({
  ...realRegistry,
  publisherForAccount: (p: Parameters<typeof realFor>[0], a: Parameters<typeof realFor>[1]) => (g.__tgLeakPublisher && p === "telegram" ? new TelegramPublisher() : realFor(p, a)),
}));

type Job = { name: string; data: { targetId: string } };
let jobs: Job[] = [];

/** BotFather's shape: "<bot id>:<35 characters>". Fake, and recognisable in a failure message. */
const SECRET = "LEAKtest-fake-secret_not-a-real-one";
const TOKEN = `987654321:${SECRET}`;
const CHAT = "-1001234567890";
const TOKEN_SHAPE = /bot\d+:[A-Za-z0-9_-]{35}|\d{3,20}(?::|%3A)[A-Za-z0-9_-]{30,}/i;
function leaks(s: string) {
  return s.includes(TOKEN) || s.includes(SECRET) || s.includes(encodeURIComponent(TOKEN)) || s.includes(encodeURIComponent(encodeURIComponent(TOKEN))) || TOKEN_SHAPE.test(s);
}

/** Every failure a Bot API call can meet. Each one puts the request URL (token and all) in what comes back. */
const tg = (status: number, description: string, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ ok: false, error_code: status, description, ...extra }), { status, headers: { "content-type": "application/json" } });
const FAILURES: Record<string, (url: string) => Response> = {
  "network error": (url) => {
    throw new TypeError(`fetch failed: ${url}`, { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${url}`), { cause: new Error(`socket ${url}`) }) });
  },
  "abort or timeout": (url) => {
    throw new DOMException(`The operation timed out: ${url}`, "TimeoutError");
  },
  "400": (url) => tg(400, `Bad Request: wrong file identifier ${url}`),
  "401": (url) => tg(401, `Unauthorized ${url}`),
  "403": (url) => tg(403, `Forbidden: bot was kicked from the channel chat ${url}`),
  "404": (url) => tg(404, `Not Found ${url}`),
  "429 with retry_after": (url) => tg(429, `Too Many Requests: retry after 7 ${url}`, { parameters: { retry_after: 7 } }),
  "500": (url) => tg(500, `Internal Server Error ${url}`),
  "502": (url) => tg(502, `Bad Gateway ${url}`),
  "bad JSON": (url) => new Response(`{"ok":false,"error_code":400,"description":"${url}`, { status: 200 }),
  "HTML error page": (url) => new Response(`<html><head><title>502 Bad Gateway</title></head><body><h1>502 Bad Gateway</h1><p>${url}</p></body></html>`, { status: 502, headers: { "content-type": "text/html" } }),
  "body echoing the URL, encoded": (url) => tg(400, `Bad Request: no such method ${encodeURIComponent(url)} (${encodeURI(url)})`),
  "body echoing the URL, double-encoded": (url) => tg(400, `Bad Request: no such method ${encodeURIComponent(encodeURIComponent(url))}`),
};

const realFetch = globalThis.fetch;
/** `fail` answers the Bot API method named `at` (every method when omitted); other methods succeed. */
function stub(fail: (url: string) => Response, at?: string, good: (method: string) => unknown = okResult) {
  const urls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input instanceof Request ? input.url : input);
    urls.push(url);
    const method = url.split("/").pop()!;
    if (!at || method === at) return fail(url);
    return new Response(JSON.stringify({ ok: true, result: good(method) }), { status: 200 });
  }) as typeof fetch;
  return urls;
}
function okResult(method: string) {
  if (method === "getMe") return { id: 987654321, is_bot: true, first_name: "Leak bot", username: "leak_test_bot" };
  if (method === "getChat") return { id: Number(CHAT), type: "channel", title: "Leak test", username: "leaktest" };
  if (method === "getChatMember") return { status: "administrator", can_post_messages: true };
  return true;
}

type Spy = { lines: string[]; restore: () => void };
function spyConsole(): Spy {
  const lines: string[] = [];
  const kept = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const k of Object.keys(kept) as (keyof typeof kept)[])
    console[k] = (...args: unknown[]) => void lines.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack ?? ""} ${errorText(a)}` : typeof a === "string" ? a : safeJson(a))).join(" "));
  return { lines, restore: () => Object.assign(console, kept) };
}
const safeJson = (v: unknown) => {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
};

/** Message, stack, technical, every own field, and the same for each cause down the chain. */
function errorText(e: unknown, depth = 0): string {
  if (depth > 8 || e == null) return "";
  if (typeof e !== "object") return String(e);
  const err = e as Error & Record<string, unknown>;
  const own = Object.getOwnPropertyNames(err).map((k) => `${k}=${typeof err[k] === "object" ? safeJson(err[k]) : String(err[k])}`);
  return [String(err), err.message, err.stack, ...own, errorText(err.cause, depth + 1)].join("\n");
}

async function thrown(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (e) {
    return e;
  }
  throw new Error("expected the call to fail");
}

const acct = { id: "acc-leak", platformUserId: CHAT, username: "@leaktest", accessToken: TOKEN } as AccountContext;
function media(mimeType: string, id: string): MediaContext {
  const bytes = Buffer.from("bytes");
  return { id, mimeType, size: bytes.length, width: 1080, height: 1350, duration: 5, publicUrl: async () => "https://cdn.example.test/x", open: async () => ({ stream: null as never, size: bytes.length }), readAll: async () => bytes };
}
function ctx(over: Partial<PublishContext>): PublishContext {
  return { account: acct, media: null, format: "text", items: [], content: { caption: "Shipping day", hashtags: "" }, attempt: 0, ...over };
}
const pub = new TelegramPublisher();
const now = Math.floor(Date.now() / 1000);

/** Every exported call telegram.ts has, and every publisher method that reaches Telegram. */
const CALLS: Record<string, () => Promise<unknown>> = {
  tgCall: () => tgCall(TOKEN, "getMe", {}),
  "tgCall (a send)": () => tgCall(TOKEN, "sendMessage", { chat_id: CHAT, text: "x" }, { sent: true }),
  getMe: () => tgGetMe(TOKEN),
  getChat: () => tgGetChat(TOKEN, "@leaktest"),
  getChatMember: () => tgGetChatMember(TOKEN, CHAT, 987654321),
  refreshToken: () => pub.refreshToken(acct),
  sendMessage: () => pub.publish(ctx({ format: "text" }), "tgtext:0123456789abcdef"),
  sendPhoto: () => pub.publish(ctx({ format: "photo", media: media("image/jpeg", "p1") }), "tgphoto:0123456789abcdef"),
  sendVideo: () => pub.publish(ctx({ format: "video", media: media("video/mp4", "v1") }), "tgvideo:0123456789abcdef"),
  sendMediaGroup: () => pub.publish(ctx({ format: "carousel", items: [media("image/jpeg", "a1"), media("video/mp4", "a2")] }), "tgalbum:0123456789abcdef"),
  deleteMessage: () => pub.delete(acct, telegramPostId([41], now)),
  deleteMessages: () => pub.delete(acct, telegramPostId([41, 42], now)),
};

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("R1427 S5: no Telegram error path carries the bot token", () => {
  test("the fake token has BotFather's shape, so the shape check is a real check", () => {
    expect(SECRET).toHaveLength(35);
    expect(leaks(`https://api.telegram.org/bot${TOKEN}/getMe`)).toBe(true);
    expect(leaks(encodeURIComponent(`https://api.telegram.org/bot${TOKEN}/getMe`))).toBe(true);
    expect(leaks("telegram getMe: HTTP 401 <token>")).toBe(false);
  });

  for (const [call, run] of Object.entries(CALLS))
    for (const [failure, answer] of Object.entries(FAILURES))
      test(`${call}: ${failure}`, async () => {
        const urls = stub(answer);
        const spy = spyConsole();
        let e: unknown;
        try {
          e = await thrown(run);
        } finally {
          spy.restore();
        }
        expect(urls.length).toBeGreaterThan(0);
        expect(urls.every((u) => u.includes(TOKEN))).toBe(true);
        const text = errorText(e);
        expect(text.length).toBeGreaterThan(0);
        expect(leaks(text)).toBe(false);
        expect(spy.lines.filter(leaks)).toEqual([]);
        // What the queue would store: handlers.ts failTarget/handleFailure keep technical ?? message.
        const { asPublisherError } = await import("../lib/social/types");
        const pe = asPublisherError(e);
        expect(leaks(pe.technical ?? pe.message)).toBe(false);
      });
});

/** Pass 3: the body is cut at 2000 characters. Redacting first means a token sitting across the cut leaves nothing. */
describe("R1427 S5: a token across the 2000-character cut", () => {
  const cutLeak = (s: string) => leaks(s) || s.includes(`987654321:${SECRET[0]}`) || s.includes(SECRET.slice(0, 12));
  test("redactToken drops a secret cut short anywhere from 12 characters up", () => {
    for (let n = 12; n < SECRET.length; n++) expect(redactToken(`echo /bot987654321:${SECRET.slice(0, n)}`, TOKEN)).toBe("echo /bot987654321:<token>");
    expect(redactToken(`echo /bot${TOKEN}`, TOKEN)).toBe("echo /bot<token>");
    // Shorter than 12: too little to be the secret, and ordinary text must not be cut on a guess.
    expect(redactToken(`x ${SECRET.slice(0, 11)}`, TOKEN)).toBe(`x ${SECRET.slice(0, 11)}`);
  });
  for (const [call, run] of Object.entries(CALLS))
    test(`${call}: the token starts anywhere from 1960 to 1999 of the body`, async () => {
      for (let start = 1960; start <= 1999; start++) {
        stub(() => new Response(`${"x".repeat(start - 4)}/bot${TOKEN}/sendMessage failed`, { status: 502, headers: { "content-type": "text/plain" } }));
        const spy = spyConsole();
        let e: unknown;
        try {
          e = await thrown(run);
        } finally {
          spy.restore();
        }
        const text = errorText(e);
        expect(cutLeak(text)).toBe(false);
        expect(spy.lines.filter(cutLeak)).toEqual([]);
        const { asPublisherError } = await import("../lib/social/types");
        const pe = asPublisherError(e);
        expect(cutLeak(pe.technical ?? pe.message)).toBe(false);
      }
    });
});

let db: typeof import("../lib/db").db;
let encrypt: typeof import("../lib/crypto").encrypt;
let settings: typeof import("../lib/settings");
let envMod: typeof import("../lib/env");
let credRoute: typeof import("../app/api/accounts/[platform]/credentials/route");
let runJob: typeof import("../lib/queue/handlers").runJob;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  ({ encrypt } = await import("../lib/crypto"));
  settings = await import("../lib/settings");
  envMod = await import("../lib/env");
  credRoute = await import("../app/api/accounts/[platform]/credentials/route");
  ({ runJob } = await import("../lib/queue/handlers"));
  (envMod.env as { MOCK_SOCIAL_PUBLISHING: boolean }).MOCK_SOCIAL_PUBLISHING = false;
  await settings.saveConfig("platforms", { bluesky: { on: false }, telegram: { on: true } } as never);
  await realRegistry.loadKeys();
}, 60_000);
afterAll(async () => {
  await settings.saveConfig("platforms", { bluesky: { on: false }, telegram: { on: false } } as never);
  await realRegistry.loadKeys();
  delete g.__tgLeakUser;
  delete g.__tgLeakPublisher;
  delete g.__queueBackend;
});

let n = 0;
const tag = () => `${Date.now()}-${++n}`;
async function owner() {
  const t = tag();
  const user = await db.user.create({ data: { name: `L${t}`, email: `r1427leak-${t}@example.test`, passwordHash: "x" } });
  g.__tgLeakUser = { ...user, role: "owner", joinedAt: user.createdAt, actor: null, scope: null };
  return user;
}
const connect = (body: unknown) =>
  credRoute.POST(
    new NextRequest("http://localhost/api/accounts/telegram/credentials", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json", "x-forwarded-for": `10.27.${Math.floor(++n / 250)}.${n % 250}` },
    }),
    { params: Promise.resolve({ platform: "telegram" }) } as never,
  );

describe("R1427 S5: the connect route answers and logs without the token", () => {
  for (const at of ["getMe", "getChat", "getChatMember"])
    for (const [failure, answer] of Object.entries(FAILURES))
      test(`${at}: ${failure}`, async () => {
        const user = await owner();
        const urls = stub(answer, at);
        const spy = spyConsole();
        let res: Response;
        try {
          res = await connect({ botToken: TOKEN, chat: "@leaktest" });
        } finally {
          spy.restore();
        }
        expect(urls.some((u) => u.endsWith(`/${at}`))).toBe(true);
        expect(res.status).toBeGreaterThanOrEqual(400);
        const body = await res.text();
        expect(leaks(body)).toBe(false);
        expect(spy.lines.filter(leaks)).toEqual([]);
        expect(await db.socialAccount.count({ where: { userId: user.id } })).toBe(0);
      });
});

describe("R1427 S5: a failed send stores no token in PostTarget.errorMessage", () => {
  beforeAll(() => {
    g.__tgLeakPublisher = true;
    g.__queueBackend = { add: async (name: string, data: Job["data"]) => void jobs.push({ name, data }) };
  });

  for (const [failure, answer] of Object.entries(FAILURES))
    test(`sendMessage: ${failure}`, async () => {
      jobs = [];
      const user = await owner();
      const a = await db.socialAccount.create({ data: { userId: user.id, platform: "telegram", platformUserId: CHAT, username: "@leaktest", accessToken: encrypt(TOKEN), status: "connected" } });
      const post = await db.post.create({ data: { userId: user.id, mediaId: null, format: "text", status: "publishing" } });
      const t = await db.postTarget.create({ data: { postId: post.id, platform: "telegram", socialAccountId: a.id, caption: "Shipping day", platformStatus: "queued" } });
      const urls = stub(answer, "sendMessage");
      const spy = spyConsole();
      try {
        await runJob("SOCIAL_UPLOAD", { targetId: t.id, platform: "telegram" });
        for (let i = 0; i < 3 && jobs.length; i++) {
          const j = jobs.shift()!;
          if (j.data.targetId === t.id && j.name === "SOCIAL_PUBLISH") await runJob("SOCIAL_PUBLISH", { targetId: t.id, platform: "telegram" });
        }
      } finally {
        spy.restore();
      }
      expect(urls.some((u) => u.endsWith("/sendMessage"))).toBe(true);
      const row = await db.postTarget.findUniqueOrThrow({ where: { id: t.id } });
      // The failure stored is Telegram's own answer, not some earlier refusal.
      expect(row.errorMessage ?? "").toContain("telegram sendMessage");
      expect(leaks(row.errorMessage ?? "")).toBe(false);
      expect(spy.lines.filter(leaks)).toEqual([]);
    });
});
