/**
 * R1427: Telegram channels through the creator's bot. The connect check (getMe, getChat, getChatMember), the token
 * kept out of every error, the 1024/4096 limits, 50 MB videos, album captions, never a second send after an
 * unclear answer, 429 retry_after, the 48-hour delete window and public/private post links. No network.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { telegramFailure, TelegramPublisher, tgCall } from "../lib/social/telegram";
import { parseChat, parseTelegramPostId, redactToken, telegramPostId, telegramPostUrl, telegramText, telegramTextIssue } from "../lib/social/telegram-text";
import { verifyTelegram } from "../lib/social/credentials";
import { PublisherError, type AccountContext, type MediaContext, type PublishContext } from "../lib/social/types";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const TOKEN = "123456789:TEST-fake-token-for-tests_0000000000";
const CHAT = "-1001234567890";

type Call = { url: string; method: string; tg: string; body: Record<string, unknown> };
/** R1506: Telegram's files go as a hand-written multipart form that streams; read it back as the FormData it is. */
async function formOf(init: RequestInit) {
  if (init.body instanceof FormData) return init.body;
  const type = (init.headers as Record<string, string> | undefined)?.["content-type"] ?? "";
  if (!(init.body instanceof ReadableStream) || !type.startsWith("multipart/form-data")) return null;
  return new Request("https://form.test/", { method: "POST", headers: { "content-type": type }, body: await new Response(init.body).arrayBuffer() }).formData();
}
function mockFetch(handler: (c: Call, i: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    let body: Record<string, unknown> = {};
    const form = await formOf(init);
    if (typeof init.body === "string") body = JSON.parse(init.body);
    else if (form)
      body = Object.fromEntries([...form.entries()].map(([k, v]) => [k, typeof v === "string" ? v : `<file ${(v as File).name} ${(v as File).size}>`]));
    const c: Call = { url, method: (init.method ?? "GET").toUpperCase(), tg: url.split("/").pop()!, body };
    calls.push(c);
    return handler(c, calls.length - 1);
  }) as typeof fetch;
  return calls;
}
const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });
const bad = (status: number, description: string, extra: Record<string, unknown> = {}) => new Response(JSON.stringify({ ok: false, error_code: status, description, ...extra }), { status });

const acct = (over: Partial<AccountContext> = {}) => ({ id: "acc1", platformUserId: CHAT, username: "@outllydemo", accessToken: TOKEN, ...over }) as AccountContext;
function media(over: Partial<MediaContext> = {}): MediaContext {
  const bytes = Buffer.from("file-bytes");
  return { id: "m1", mimeType: "image/jpeg", size: bytes.length, width: 1080, height: 1350, publicUrl: async () => "https://cdn.example.test/m1", open: async () => ({ stream: null as never, size: bytes.length }), readAll: async () => bytes, ...over };
}
function ctx(over: Partial<PublishContext> = {}): PublishContext {
  return { account: acct(), media: null, format: "text", items: [], content: { caption: "Shipping day", hashtags: "#build" }, attempt: 0, ...over };
}
const msg = (id: number, date = Math.floor(Date.now() / 1000), username?: string) => ({ message_id: id, date, chat: { id: Number(CHAT), type: "channel", ...(username ? { username } : {}) } });

describe("R1427 connect check: getMe, getChat, getChatMember", () => {
  const me = { id: 123456789, is_bot: true, first_name: "Outlly bot", username: "outlly_demo_bot" };
  const channel = { id: Number(CHAT), type: "channel", title: "Outlly Demo", username: "outllydemo" };
  function telegram(over: { me?: Response; chat?: Response; member?: Response }) {
    return mockFetch((c) => {
      if (c.tg === "getMe") return over.me ?? ok(me);
      if (c.tg === "getChat") return over.chat ?? ok(channel);
      if (c.tg === "getChatMember") return over.member ?? ok({ status: "administrator", can_post_messages: true, user: me });
      throw new Error(`unexpected ${c.tg}`);
    });
  }

  test("an admin bot that can post: the account is the channel, keyed by its numeric id", async () => {
    const calls = telegram({});
    const r = await verifyTelegram({ botToken: ` ${TOKEN} `, chat: "https://t.me/outllydemo" });
    expect(calls.map((c) => c.tg)).toEqual(["getMe", "getChat", "getChatMember"]);
    expect(calls[1].body).toEqual({ chat_id: "@outllydemo" });
    expect(calls[2].body).toEqual({ chat_id: Number(CHAT), user_id: 123456789 });
    expect(r).toEqual({
      ok: true,
      profile: {
        platformUserId: CHAT,
        username: "@outllydemo",
        displayName: "Outlly Demo",
        accessToken: TOKEN,
        metadata: { botId: "123456789", botUsername: "outlly_demo_bot", chatType: "channel", chatUsername: "outllydemo" },
      },
    });
  });

  test("the channel's creator passes too; a private channel is named by its title", async () => {
    telegram({ chat: ok({ id: Number(CHAT), type: "channel", title: "Secret" }), member: ok({ status: "creator" }) });
    expect(await verifyTelegram({ botToken: TOKEN, chat: CHAT })).toMatchObject({ ok: true, profile: { username: "Secret", displayName: "Secret", metadata: { chatUsername: null } } });
  });

  test.each([
    ["a bad token", { me: bad(401, "Unauthorized") }, "BAD_CREDENTIALS"],
    ["an unknown channel", { chat: bad(400, "Bad Request: chat not found") }, "CHAT_NOT_FOUND"],
    ["a group, not a channel", { chat: ok({ id: -100555, type: "supergroup", title: "G" }) }, "NOT_A_CHANNEL"],
    ["a bot that isn't admin", { member: ok({ status: "member" }) }, "NOT_ADMIN"],
    ["a bot that was removed", { member: ok({ status: "left" }) }, "NOT_ADMIN"],
    ["an admin without Post messages", { member: ok({ status: "administrator", can_post_messages: false }) }, "NOT_ADMIN"],
    ["a bot kicked out", { chat: bad(403, "Forbidden: bot was kicked from the channel chat") }, "NOT_ADMIN"],
    ["Telegram down", { me: bad(502, "Bad Gateway") }, "PLATFORM_DOWN"],
  ] as const)("%s is refused with its code", async (_name, over, code) => {
    telegram(over);
    const r = await verifyTelegram({ botToken: TOKEN, chat: "@outllydemo" });
    expect(r).toMatchObject({ ok: false, code });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  test("a token or channel that can't be right is refused before any call", async () => {
    const calls = telegram({});
    expect(await verifyTelegram({ botToken: "not-a-token", chat: "@outllydemo" })).toMatchObject({ ok: false, code: "BAD_CREDENTIALS" });
    expect(await verifyTelegram({ botToken: TOKEN, chat: "a b c" })).toMatchObject({ ok: false, code: "CHAT_NOT_FOUND" });
    expect(calls.length).toBe(0);
  });

  test("what people type for a channel", () => {
    expect(parseChat("@outllydemo")).toBe("@outllydemo");
    expect(parseChat("outllydemo")).toBe("@outllydemo");
    expect(parseChat("t.me/outllydemo")).toBe("@outllydemo");
    expect(parseChat("https://t.me/outllydemo/")).toBe("@outllydemo");
    expect(parseChat(CHAT)).toBe(CHAT);
    expect(parseChat("https://evil.example.test/x")).toBeNull();
  });
});

describe("R1427 the token never leaks", () => {
  test("redactToken takes out the token and anything token-shaped", () => {
    expect(redactToken(`https://api.telegram.org/bot${TOKEN}/sendMessage`)).toBe("https://api.telegram.org/bot<token>/sendMessage");
    expect(redactToken("x 987654:abcdefghijklmnopqrstuvwxyz0123456789 y")).toBe("x <token> y");
    expect(redactToken("plain words", TOKEN)).toBe("plain words");
  });

  test("R1427 S5: an echo with the colon encoded once or twice is redacted, with or without the token in hand", () => {
    const secret = TOKEN.slice(TOKEN.indexOf(":") + 1);
    const id = TOKEN.slice(0, TOKEN.indexOf(":"));
    for (const echo of [`bot${id}%3A${secret}/getMe`, `bot${id}%253A${secret}/getMe`, `bot${id}%3a${secret}/getMe`]) {
      expect(redactToken(echo, TOKEN)).not.toContain(secret);
      expect(redactToken(echo)).not.toContain(secret);
    }
    expect(redactToken(`no colon at all: ${secret}`, TOKEN)).toBe("no colon at all: <token>");
  });

  test("R1427 S5: ordinary text survives redaction", () => {
    for (const s of ["at 10:30 today", "see https://api.example.test:8443/path?a=1", "localhost:3000/accounts", "Bad Request: chat not found", "ratio 16:9 or 4:5"])
      expect(redactToken(s, TOKEN)).toBe(s);
    // Token-shaped text is taken out even when it isn't this token; that is the safe side.
    expect(redactToken("ratio 12345:abcdefghijklmnopqrstuvwxyz0123")).toBe("ratio <token>");
    // A token too short to be real never cuts its "secret" out of other words.
    expect(redactToken("the short one is here", "12:short")).toBe("the short one is here");
  });

  test("an error that echoes the token keeps it out of message and technical", async () => {
    mockFetch(() => bad(400, `Bad Request: something about bot${TOKEN}`));
    const e = (await tgCall(TOKEN, "sendMessage", { chat_id: CHAT, text: "x" }).catch((x) => x)) as PublisherError;
    expect(e).toBeInstanceOf(PublisherError);
    expect(`${e.message} ${e.technical}`).not.toContain(TOKEN);
    expect(e.technical).toContain("<token>");
  });

  test("a dropped connection whose error names the URL keeps the token out", async () => {
    globalThis.fetch = (async (u: string) => {
      throw new TypeError(`fetch failed: connect ECONNRESET ${u}`);
    }) as unknown as typeof fetch;
    const e = (await tgCall(TOKEN, "getMe", {}).catch((x) => x)) as PublisherError;
    expect(e.code).toBe("NETWORK");
    expect(e.technical).not.toContain(TOKEN);
    const s = (await tgCall(TOKEN, "sendMessage", {}, { sent: true }).catch((x) => x)) as PublisherError;
    expect(s).toMatchObject({ code: "UNKNOWN", retryable: false });
    expect(s.technical).not.toContain(TOKEN);
  });
});

describe("R1427 limits", () => {
  test("4096 for a text post, 1024 under a photo or video, never cut", () => {
    expect(telegramTextIssue("a".repeat(4096), "text")).toBeNull();
    expect(telegramTextIssue("a".repeat(4097), "text")).toMatch(/4096/);
    expect(telegramTextIssue("", "text")).toMatch(/empty/);
    expect(telegramTextIssue("a".repeat(1024), "media")).toBeNull();
    expect(telegramTextIssue("a".repeat(1025), "media")).toMatch(/1024/);
    expect(telegramText({ caption: "Hi", hashtags: "#a" })).toBe("Hi\n\n#a");
  });

  test("a long caption on a photo is refused at upload, before anything is sent", async () => {
    const calls = mockFetch(() => ok(true));
    const p = new TelegramPublisher();
    await expect(p.upload(ctx({ format: "photo", media: media(), content: { caption: "a".repeat(1025) } }))).rejects.toMatchObject({ code: "MEDIA_REJECTED", retryable: false });
    await expect(p.upload(ctx({ content: { caption: "a".repeat(4097) } }))).rejects.toMatchObject({ code: "MEDIA_REJECTED" });
    expect(calls.length).toBe(0);
  });

  test("a 51 MB video and an 11 MB photo are refused; 50 MB goes", async () => {
    const p = new TelegramPublisher();
    const mb = 1024 * 1024;
    expect(p.validateMedia({ mimeType: "video/mp4", size: 51 * mb }).some((i) => i.level === "error")).toBe(true);
    expect(p.validateMedia({ mimeType: "video/mp4", size: 50 * mb })).toEqual([]);
    expect(p.validateMedia({ mimeType: "image/jpeg", size: 11 * mb }).some((i) => i.level === "error")).toBe(true);
    expect(p.validateMedia({ mimeType: "image/jpeg", size: 1, width: 9000, height: 2000 }).some((i) => i.level === "error")).toBe(true);
    expect(p.validateMedia({ mimeType: "image/jpeg", size: 1, width: 4200, height: 200 }).some((i) => i.level === "error")).toBe(true);
    await expect(p.upload(ctx({ format: "video", media: media({ mimeType: "video/mp4", size: 51 * mb }) }))).rejects.toMatchObject({ code: "MEDIA_REJECTED" });
  });

  test("eleven album items are refused", async () => {
    const items = Array.from({ length: 11 }, (_, i) => media({ id: `p${i}` }));
    await expect(new TelegramPublisher().upload(ctx({ format: "carousel", media: items[0], items }))).rejects.toMatchObject({ code: "MEDIA_REJECTED" });
  });
});

describe("R1427 publish", () => {
  test("text: sendMessage once, plain text, link to the public post", async () => {
    const p = new TelegramPublisher();
    const none = mockFetch(() => {
      throw new Error("no call expected");
    });
    const ref = await p.upload(ctx());
    expect(none.length).toBe(0);
    expect(ref).toMatch(/^tgtext:[0-9a-f]{16}$/);
    const date = 1_765_270_000;
    const calls = mockFetch(() => ok(msg(42, date, "outllydemo")));
    const r = await p.publish(ctx(), ref);
    expect(calls.map((c) => c.tg)).toEqual(["sendMessage"]);
    expect(calls[0].body).toEqual({ chat_id: CHAT, text: "Shipping day\n\n#build" });
    expect(r).toEqual({ state: "published", platformPostId: `42@${date}`, url: "https://t.me/outllydemo/42" });
  });

  test("a photo goes as one multipart sendPhoto with its caption", async () => {
    const p = new TelegramPublisher();
    const c = ctx({ format: "photo", media: media() });
    const ref = await p.upload(c);
    const calls = mockFetch(() => ok(msg(7)));
    await p.publish(c, ref);
    expect(calls[0].tg).toBe("sendPhoto");
    expect(calls[0].body).toMatchObject({ chat_id: CHAT, caption: "Shipping day\n\n#build", photo: "<file m1.jpg 10>" });
  });

  test("a video goes with supports_streaming and its size", async () => {
    const p = new TelegramPublisher();
    const v = media({ id: "v1", mimeType: "video/mp4", width: 1080, height: 1920, duration: 12.4 });
    const c = ctx({ format: "video", media: v, items: [v] });
    const ref = await p.upload(c);
    const calls = mockFetch(() => ok(msg(8)));
    await p.publish(c, ref);
    expect(calls[0].tg).toBe("sendVideo");
    expect(calls[0].body).toMatchObject({ video: "<file v1.mp4 10>", supports_streaming: "true", width: "1080", height: "1920", duration: "12" });
  });

  test("an album: one sendMediaGroup, caption on the first item only, every message id kept", async () => {
    const p = new TelegramPublisher();
    const items = [media({ id: "a" }), media({ id: "b", mimeType: "video/mp4" }), media({ id: "c", mimeType: "image/png" })];
    const c = ctx({ format: "carousel", media: items[0], items });
    const ref = await p.upload(c);
    expect(ref).toMatch(/^tgalbum:/);
    const date = 1_765_270_000;
    const calls = mockFetch(() => ok([msg(10, date), msg(11, date), msg(12, date)]));
    const r = await p.publish(c, ref);
    expect(calls.map((x) => x.tg)).toEqual(["sendMediaGroup"]);
    const sentMedia = JSON.parse(calls[0].body.media as string) as Record<string, unknown>[];
    expect(sentMedia.map((m) => [m.type, m.media, m.caption])).toEqual([
      ["photo", "attach://f0", "Shipping day\n\n#build"],
      ["video", "attach://f1", undefined],
      ["photo", "attach://f2", undefined],
    ]);
    expect(calls[0].body.f1).toBe("<file f1.mp4 10>");
    expect(r).toMatchObject({ state: "published", platformPostId: `10,11,12@${date}`, url: "https://t.me/c/1234567890/10" });
  });

  test("one carousel item goes as a single photo", async () => {
    const one = [media()];
    expect(await new TelegramPublisher().upload(ctx({ format: "carousel", media: one[0], items: one }))).toMatch(/^tgphoto:/);
  });

  test("a 5xx after the send is never sent again", async () => {
    const p = new TelegramPublisher();
    const ref = await p.upload(ctx());
    const calls = mockFetch(() => bad(502, "Bad Gateway"));
    await expect(p.publish(ctx(), ref)).rejects.toMatchObject({ code: "UNKNOWN", retryable: false, message: "Telegram didn't confirm the post. Check your channel before you send it again." });
    // The queue's next run (publishUnconfirmed) and any status check never call Telegram.
    expect(await p.publish(ctx({ publishUnconfirmed: true, publishRequestedAt: new Date() }), ref)).toMatchObject({ state: "failed", code: "UNKNOWN" });
    expect(await p.getStatus()).toMatchObject({ state: "failed", code: "UNKNOWN" });
    expect(calls.length).toBe(1);
  });

  test("a 429 is a definite no: retryable, waiting retry_after", async () => {
    const p = new TelegramPublisher();
    const ref = await p.upload(ctx());
    mockFetch(() => bad(429, "Too Many Requests: retry after 17", { parameters: { retry_after: 17 } }));
    const e = (await p.publish(ctx(), ref).catch((x) => x)) as PublisherError;
    expect(e).toMatchObject({ code: "RATE_LIMITED", retryable: true, retryAfterMs: 17_000 });
  });

  test("401 and lost admin rights ask for a reconnect; chat not found is not connected", () => {
    expect(telegramFailure(401, { ok: false, error_code: 401, description: "Unauthorized" }, "", "sendMessage", TOKEN, true)).toMatchObject({ code: "AUTH_EXPIRED", retryable: false });
    expect(telegramFailure(403, { ok: false, error_code: 403, description: "Forbidden: bot is not a member of the channel chat" }, "", "sendMessage", TOKEN, true)).toMatchObject({ code: "AUTH_EXPIRED" });
    expect(telegramFailure(400, { ok: false, error_code: 400, description: "Bad Request: not enough rights to send text messages to the chat" }, "", "sendMessage", TOKEN, true)).toMatchObject({ code: "AUTH_EXPIRED" });
    expect(telegramFailure(400, { ok: false, error_code: 400, description: "Bad Request: chat not found" }, "", "sendMessage", TOKEN, true)).toMatchObject({ code: "NOT_CONNECTED" });
    expect(telegramFailure(400, { ok: false, error_code: 400, description: "Bad Request: file is too big" }, "", "sendVideo", TOKEN, true)).toMatchObject({ code: "MEDIA_REJECTED", retryable: false });
    expect(telegramFailure(502, null, "", "getMe", TOKEN, false)).toMatchObject({ code: "PLATFORM_DOWN", retryable: true });
  });
});

describe("R1427 delete and links", () => {
  test("delete inside 48 hours: deleteMessage, or deleteMessages for an album", async () => {
    const now = Math.floor(Date.now() / 1000);
    const calls = mockFetch(() => ok(true));
    const p = new TelegramPublisher();
    await p.delete(acct(), `42@${now - 3600}`);
    await p.delete(acct(), `10,11,12@${now - 3600}`);
    expect(calls.map((c) => [c.tg, c.body])).toEqual([
      ["deleteMessage", { chat_id: CHAT, message_id: 42 }],
      ["deleteMessages", { chat_id: CHAT, message_ids: [10, 11, 12] }],
    ]);
  });

  test("after 48 hours it is refused without a call", async () => {
    const calls = mockFetch(() => ok(true));
    const old = Math.floor(Date.now() / 1000) - 48 * 3600 - 1;
    await expect(new TelegramPublisher().delete(acct(), `42@${old}`)).rejects.toMatchObject({ code: "FORBIDDEN", retryable: false });
    expect(calls.length).toBe(0);
  });

  test("a message that is already gone counts as deleted", async () => {
    mockFetch(() => bad(400, "Bad Request: message to delete not found"));
    await new TelegramPublisher().delete(acct(), `42@${Math.floor(Date.now() / 1000)}`);
  });

  test("links: public by username, private by the id with -100 taken off", () => {
    expect(telegramPostUrl("outllydemo", CHAT, 5)).toBe("https://t.me/outllydemo/5");
    expect(telegramPostUrl("@outllydemo", CHAT, 5)).toBe("https://t.me/outllydemo/5");
    expect(telegramPostUrl(null, "-1001234567890", 5)).toBe("https://t.me/c/1234567890/5");
    expect(telegramPostUrl(null, "-1002000000001", 9)).toBe("https://t.me/c/2000000001/9");
    expect(telegramPostUrl(null, "12345", 9)).toBeUndefined();
  });

  test("post ids round-trip", () => {
    expect(parseTelegramPostId(telegramPostId([1, 2], 99))).toEqual({ messageIds: [1, 2], sentAt: 99 });
    expect(parseTelegramPostId("7")).toEqual({ messageIds: [7], sentAt: null });
    expect(parseTelegramPostId("x")).toBeNull();
  });
});
