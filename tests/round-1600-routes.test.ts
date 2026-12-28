/**
 * R1600 routes: one added video is one AI request. The watch pays; the versions call that completes the pair right
 * after it rides on that charge (its ticket). A Regenerate, a Custom language change or a second use of the ticket is
 * a normal request. The language probe is never a caption video and never stands in the way of the watch.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { env } from "../lib/env";

const TE = "ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది, అందరూ వచ్చారు. మీరు కూడా రండి!";
const EN = "Our village festival went beautifully today and everyone came. You should come too!";
const HEARD = "ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది. అందరూ వచ్చారు. మీరు కూడా రండి.";

const realFetch = globalThis.fetch;
const saved = { g: env.GEMINI_API_KEY, k: env.KIMI_API_KEY };
let answer: string | null = null;
let asked = 0;
function gem(text: string) {
  const data = { candidates: [{ content: { parts: [{ text }] } }] };
  return new Response(`data: ${JSON.stringify(data)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
}
function stub() {
  asked = 0;
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = "test-key";
  (env as { KIMI_API_KEY: string }).KIMI_API_KEY = "";
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.includes("generativelanguage") && !u.includes("moonshot")) return realFetch(url, init);
    asked++;
    return answer === null || u.includes("moonshot") ? new Response("nope", { status: 500 }) : gem(answer);
  }) as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = realFetch;
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = saved.g;
  (env as { KIMI_API_KEY: string }).KIMI_API_KEY = saved.k;
});

const jar: Map<string, { value: string; opts: Record<string, unknown> }> = ((globalThis as { __testCookieJar?: Map<string, { value: string; opts: Record<string, unknown> }> }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));
const g = globalThis as unknown as { __fmtUser?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__fmtUser !== undefined ? g.__fmtUser : realGetCurrentUser()) }));

let db: typeof import("../lib/db").db;
let watchRoute: typeof import("../app/api/ai/video-caption/route");
let mlRoute: typeof import("../app/api/ai/captions/multilingual/route");
let langRoute: typeof import("../app/api/ai/language/route");
let prefsRoute: typeof import("../app/api/captions/prefs/route");

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  watchRoute = await import("../app/api/ai/video-caption/route");
  mlRoute = await import("../app/api/ai/captions/multilingual/route");
  langRoute = await import("../app/api/ai/language/route");
  prefsRoute = await import("../app/api/captions/prefs/route");
}, 60_000);
afterAll(() => {
  delete g.__fmtUser;
});

let n = 0;
async function who() {
  n++;
  const user = await db.user.create({ data: { name: "ML", email: `ml1600-${n}-${Date.now()}@test.dev`, passwordHash: "x" } });
  g.__fmtUser = { ...user, role: "owner", joinedAt: user.createdAt, scope: null };
  return user;
}
const hdr = (type = "application/json") => ({ origin: "http://localhost", host: "localhost", "content-type": type });
const post = (r: { POST: (...a: never[]) => Promise<Response> }, path: string, body: object) =>
  r.POST(new NextRequest(`http://localhost${path}`, { method: "POST", body: JSON.stringify(body), headers: hdr() }) as never, { params: {} } as never);
const watch = (body: object) => post(watchRoute, "/api/ai/video-caption", body);
const versions = (body: object) => post(mlRoute, "/api/ai/captions/multilingual", body);
const language = (body: object) => post(langRoute, "/api/ai/language", body);
/** Caption requests counted for this person (refunds don't take these back, so this is every charge). */
const charges = async (userId: string) => (await db.aiFeatureUsage.aggregate({ where: { userId, feature: "captions" }, _sum: { count: true } }))._sum.count ?? 0;
const frame = (c: string) => Buffer.alloc(300, c).toString("base64");
const pair = JSON.stringify({ versions: [{ lang: "en", caption: EN, hashtags: "#festival #villagelife" }] });

describe("R1600 one video, one AI request", () => {
  test("the watch charges once and hands back a ticket; the automatic English follow-up with it is free", async () => {
    const u = await who();
    stub();
    answer = JSON.stringify({ seen: "A village festival.", caption: TE });
    const w = await watch({ frames: [frame("a")], transcript: HEARD, auto: true, postId: "p1" });
    expect(w.status).toBe(200);
    const { ticket, story } = await w.json();
    expect(story).toBe(TE);
    expect(typeof ticket).toBe("string");
    expect(await charges(u.id)).toBe(1);

    answer = pair;
    const r = await versions({ languages: ["te", "en"], transcript: HEARD, keep: [{ lang: "te", text: TE }], auto: true, postId: "p1", ticket });
    expect(r.status).toBe(200);
    const out = await r.json();
    expect(out.charged).toBe(false);
    expect(out.versions.map((v: { lang: string }) => v.lang)).toEqual(["en"]);
    expect(await charges(u.id)).toBe(1);

    // The same ticket again is a normal request.
    const again = await versions({ languages: ["te", "en"], transcript: HEARD, keep: [{ lang: "te", text: TE }], postId: "p1", ticket });
    expect((await again.json()).charged).toBe(true);
    expect(await charges(u.id)).toBe(2);
  });

  test("a ticket for another draft, or none, is charged", async () => {
    const u = await who();
    stub();
    answer = JSON.stringify({ caption: TE });
    const { ticket } = await (await watch({ frames: [frame("a")], transcript: HEARD, postId: "p1" })).json();
    answer = pair;
    expect((await (await versions({ languages: ["te", "en"], story: TE, keep: [{ lang: "te", text: TE }], postId: "p2", ticket })).json()).charged).toBe(true);
    expect((await (await versions({ languages: ["en"], story: TE })).json()).charged).toBe(true);
    expect(await charges(u.id)).toBe(3);
  });

  test("Regenerate of one version is a normal request, even with a ticket", async () => {
    const u = await who();
    stub();
    answer = JSON.stringify({ caption: TE });
    const { ticket } = await (await watch({ frames: [frame("a")], transcript: HEARD })).json();
    answer = JSON.stringify({ versions: [{ lang: "en", caption: "Everyone in our village came out for the festival today, and it went beautifully. Come next time!", hashtags: "#festival" }] });
    const r = await versions({ action: "regenerate", version: "en", languages: ["en"], transcript: HEARD, keep: [{ lang: "te", text: TE }], previous: EN, reason: null, ticket });
    expect(r.status).toBe(200);
    expect((await r.json()).charged).toBe(true);
    expect(await charges(u.id)).toBe(2);
  });

  test("nothing usable back: the request is given back, 503 when asked, a quiet skip when automatic", async () => {
    const u = await who();
    stub();
    answer = null;
    const r = await versions({ languages: ["te", "en"], transcript: HEARD });
    expect(r.status).toBe(503);
    expect((await r.json()).code).toBe("AI_BUSY");
    expect(await (await versions({ languages: ["te", "en"], transcript: HEARD, auto: true })).json()).toEqual({ skipped: "busy" });
    const day = await db.aiUsage.findMany({ where: { userId: u.id } });
    expect(day.reduce((a, r) => a + r.count, 0)).toBe(0);
  }, 60_000);

  test("bad requests are refused before any model is asked", async () => {
    await who();
    stub();
    answer = pair;
    expect((await versions({ languages: [] })).status).toBe(400);
    expect((await versions({ languages: ["<x>"], story: TE })).status).toBe(400);
    expect((await versions({ languages: ["te", "en", "hi", "ta"], story: TE })).status).toBe(400);
    expect((await versions({ action: "regenerate", languages: ["en"], story: TE })).status).toBe(400);
    const empty = await versions({ languages: ["en"] });
    expect(empty.status).toBe(400);
    expect((await empty.json()).code).toBe("EMPTY");
    expect(await (await versions({ languages: ["en"], auto: true })).json()).toEqual({ skipped: "empty" });
    expect(asked).toBe(0);
  });
});

describe("R1600 the saved default", () => {
  const get = () => prefsRoute.GET(new NextRequest("http://localhost/api/captions/prefs", { headers: hdr() }) as never, { params: {} } as never);
  const put = (body: object) => prefsRoute.PUT(new NextRequest("http://localhost/api/captions/prefs", { method: "PUT", body: JSON.stringify(body), headers: hdr() }) as never, { params: {} } as never);
  test("bilingual until saved; only the fields sent change; Custom needs its language", async () => {
    await who();
    expect(await (await get()).json()).toEqual({ plan: { mode: "bilingual" }, saved: false });
    expect((await put({ mode: "custom" })).status).toBe(400);
    expect(await (await put({ mode: "custom", custom: "hi" })).json()).toEqual({ plan: { mode: "custom", custom: "hi" }, saved: true });
    expect(await (await put({ custom: "ta" })).json()).toEqual({ plan: { mode: "custom", custom: "ta" }, saved: true });
    expect(await (await put({ mode: "english" })).json()).toEqual({ plan: { mode: "english" }, saved: true });
    expect(await (await get()).json()).toEqual({ plan: { mode: "english" }, saved: true });
    expect((await put({})).status).toBe(400);
    expect((await put({ mode: "loud" })).status).toBe(400);
  });
});

describe("R1600 the video's language", () => {
  const det = { language: "te", confidence: 0.9, status: "ok", mixed: ["en"], script: "native", words: 40, origin: "probe" };
  test("a heard language is saved on the file; the creator's pick wins and is never replaced by a guess", async () => {
    const u = await who();
    const other = await who();
    const media = await db.media.create({ data: { userId: u.id, originalFilename: "IMG_2031.mp4", storageKey: `k/ml1600-${Date.now()}.mp4`, mimeType: "video/mp4", size: 1000, duration: 30, status: "ready", analysis: JSON.stringify({ story: "kept" }) } });
    expect((await language({ mediaId: media.id })).status).toBe(404);
    g.__fmtUser = { ...u, role: "owner", joinedAt: u.createdAt, scope: null };
    expect(await (await language({ mediaId: media.id })).json()).toEqual({ detection: null, heard: "" });
    expect((await (await language({ mediaId: media.id, detection: det, heard: HEARD })).json()).detection.language).toBe("te");
    const picked = await (await language({ mediaId: media.id, pick: "hi" })).json();
    expect(picked.detection).toMatchObject({ language: "hi", origin: "creator" });
    await language({ mediaId: media.id, detection: det });
    expect((await (await language({ mediaId: media.id })).json()).detection.language).toBe("hi");
    const row = await db.media.findUnique({ where: { id: media.id } });
    expect(JSON.parse(row!.analysis!).story).toBe("kept");
  });
  test("a probe that can't run is a quiet skip, never a caption video or an AI request", async () => {
    const u = await who();
    const wav = new Uint8Array(2000);
    const r = await langRoute.POST(new NextRequest("http://localhost/api/ai/language?auto=1&duration=20", { method: "POST", body: wav, headers: hdr("audio/wav") }) as never, { params: {} } as never);
    expect(r.status).toBe(200);
    const out = await r.json();
    expect(typeof out.skipped).toBe("string");
    expect(await charges(u.id)).toBe(0);
    expect(await db.aiUsage.count({ where: { userId: u.id } })).toBe(0);
    const tiny = await langRoute.POST(new NextRequest("http://localhost/api/ai/language", { method: "POST", body: new Uint8Array(10), headers: hdr("audio/wav") }) as never, { params: {} } as never);
    expect(tiny.status).toBe(400);
    expect((await language({ mediaId: "" })).status).toBe(400);
  }, 60_000);
});
