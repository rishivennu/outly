/**
 * R1607 against the test database: Tenglish as its own version, Combine as one AI-written mixed caption (charged once,
 * cached on the post, stacked only when the AI fails), and L5 (a hashtags-only change is written on apply).
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { env } from "../lib/env";

const TE = "ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది, అందరూ వచ్చారు. మీరు కూడా రండి!";
const EN = "Our village festival went beautifully today and everyone came. You should come too!";
const OWN = "Come to our village festival this Sunday, everyone is welcome and the food is on us.";

const realFetch = globalThis.fetch;
const saved = { g: env.GEMINI_API_KEY, k: env.KIMI_API_KEY };
let answer: string | null = null;
let asked = 0;
let prompts: string[] = [];
function gem(text: string) {
  const data = { candidates: [{ content: { parts: [{ text }] } }] };
  return new Response(`data: ${JSON.stringify(data)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
}
function stub() {
  asked = 0;
  prompts = [];
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = "test-key";
  (env as { KIMI_API_KEY: string }).KIMI_API_KEY = "";
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.includes("generativelanguage") && !u.includes("moonshot")) return realFetch(url, init);
    asked++;
    prompts.push(typeof init?.body === "string" ? init.body : "");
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
const g = globalThis as unknown as { __fmtUser?: unknown; __queueBackend?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__fmtUser !== undefined ? g.__fmtUser : realGetCurrentUser()) }));

let db: typeof import("../lib/db").db;
let route: typeof import("../app/api/captions/post/route");
let bulk: typeof import("../lib/posts/bulk-server");
let encrypt: typeof import("../lib/crypto").encrypt;
let pc: typeof import("../lib/captions/post-captions");
let batchStoryMeta: typeof import("../lib/client/batch-language").batchStoryMeta;
let ml: typeof import("../lib/captions/multilingual-core");
let previousBackend: unknown;

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  route = await import("../app/api/captions/post/route");
  bulk = await import("../lib/posts/bulk-server");
  ({ encrypt } = await import("../lib/crypto"));
  pc = await import("../lib/captions/post-captions");
  ({ batchStoryMeta } = await import("../lib/client/batch-language"));
  ml = await import("../lib/captions/multilingual-core");
  previousBackend = g.__queueBackend;
  g.__queueBackend = { add: async () => undefined };
}, 60_000);
afterAll(() => {
  delete g.__fmtUser;
  g.__queueBackend = previousBackend;
});

let n = 0;
async function who() {
  n++;
  const user = await db.user.create({ data: { name: "PC", email: `pc1607-${n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: "Asia/Kolkata" } });
  g.__fmtUser = { ...user, role: "owner", joinedAt: user.createdAt, scope: null };
  return user;
}
const later = new Date(Date.now() + 48 * 3600e3);
async function postOf(userId: string, o: { story?: string | null; ig?: string | null; yt?: string | null; tags?: string; storyMeta?: string | null; status?: string; filename?: string }) {
  const media = await db.media.create({ data: { userId, originalFilename: o.filename ?? "clip.mp4", storageKey: `pc/${userId}-${++n}.mp4`, mimeType: "video/mp4", size: 1000, duration: 20, status: "ready" } });
  return db.post.create({
    data: {
      userId,
      mediaId: media.id,
      story: o.story === undefined ? TE : o.story,
      storyMeta: o.storyMeta ?? null,
      status: o.status ?? "scheduled",
      scheduledAt: later,
      targets: {
        create: [
          { platform: "instagram", caption: o.ig ?? null, hashtags: o.tags ?? null },
          { platform: "youtube", title: "Festival day", description: o.yt ?? null },
        ],
      },
    },
    include: { targets: true },
  });
}
const call = (body: object) =>
  route.POST(new NextRequest("http://localhost/api/captions/post", { method: "POST", body: JSON.stringify(body), headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" } }) as never, { params: {} } as never);
const charges = async (userId: string, feature = "captions") => (await db.aiFeatureUsage.aggregate({ where: { userId, feature }, _sum: { count: true } }))._sum.count ?? 0;

const counted = async (userId: string) => (await db.aiUsage.findMany({ where: { userId } })).reduce((a, r) => a + r.count, 0);
const pair = JSON.stringify({ versions: [{ lang: "te", caption: TE, hashtags: "#పండుగ #village" }, { lang: "en", caption: EN, hashtags: "#festival #villagelife" }] });
const TL = "Ee roju maa oorilo panduga chala baga jarigindi, andaru vacharu. Meeru kuda randi!";
const MIXED = "Maa oori panduga chala baga jarigindi! Our village festival went beautifully today, everyone came.";
const tlPair = JSON.stringify({ versions: [{ lang: "te-Latn", caption: TL, hashtags: "#panduga" }, { lang: "en", caption: EN, hashtags: "#festival" }], merged: { caption: MIXED, hashtags: "#panduga #festival" } });

describe("R1607 Tenglish and Combine on a scheduled post", () => {
  test("typed Tenglish is its own language: Tenglish + English, the mixed caption in the same one request", async () => {
    const u = await who();
    const p = await postOf(u.id, { story: TL, ig: "", yt: "", storyMeta: JSON.stringify({ mode: "generate" }) });
    stub();
    answer = tlPair;
    const out = await (await call({ postId: p.id, plan: { mode: "bilingual" } })).json();
    expect(out.status).toBe("ok");
    expect(out.main).toBe("te-Latn");
    expect(out.languages).toEqual(["te-Latn", "en"]);
    expect(out.merged?.text).toBe(MIXED);
    expect(await charges(u.id)).toBe(1);
    const meta = JSON.parse((await db.post.findUniqueOrThrow({ where: { id: p.id } })).storyMeta!);
    expect(meta.ml.versions["te-Latn"].text).toBe(TL);
    expect(meta.ml.merged.text).toBe(MIXED);
    expect(meta.ml.ticket).toBeUndefined();
  }, 60_000);

  test("Telugu script + Tenglish coexist as two versions", async () => {
    const u = await who();
    const p = await postOf(u.id, { ig: "", yt: "" });
    stub();
    answer = JSON.stringify({ versions: [{ lang: "te", caption: TE, hashtags: "" }, { lang: "te-Latn", caption: TL, hashtags: "" }] });
    const out = await (await call({ postId: p.id, plan: { mode: "custom", custom: "te-Latn" } })).json();
    expect(out.languages).toEqual(["te", "te-Latn"]);
    expect(out.versions.map((v: { lang: string }) => v.lang).sort()).toEqual(["te", "te-Latn"]);
  }, 60_000);

  test("Combine on versions already kept: one request of its own; a failed one stays stacked and is given back", async () => {
    const u = await who();
    const p = await postOf(u.id, { ig: "", yt: "" });
    stub();
    answer = pair;
    await (await call({ postId: p.id })).json();
    expect(await charges(u.id)).toBe(1);
    answer = null;
    const bad = await (await call({ postId: p.id, merge: true })).json();
    expect(bad.mergeFailed).toBe(true);
    expect(await counted(u.id)).toBe(1);
    answer = JSON.stringify({ merged: { caption: "మా ఊరి పండుగ చాలా బాగా జరిగింది! Everyone in the village came out today.", hashtags: "#పండుగ" } });
    const good = await (await call({ postId: p.id, merge: true })).json();
    expect(good.merged?.text).toContain("Everyone in the village");
    expect(await counted(u.id)).toBe(2);
    const again = await (await call({ postId: p.id, merge: true })).json();
    expect(again.charged).toBe(false);
    expect(await counted(u.id)).toBe(2);
  }, 60_000);
});

describe("R1607 M1 a romanised row saved by R1602", () => {
  test("its bare \"te\" version reads as Tenglish, so the preview is not charged again", async () => {
    const u = await who();
    const old = { det: { language: "te", confidence: 0.9, status: "ok", mixed: [], script: "latin", words: 14, origin: "probe" }, pick: "", mode: "bilingual", custom: "", versions: { te: { text: TL, tags: "#panduga", edited: false }, en: { text: EN, tags: "#festival", edited: false } }, publish: { instagram: "te" }, combined: "" };
    const p = await postOf(u.id, { story: TL, ig: "", yt: "", storyMeta: batchStoryMeta(old as never, TL, "") });
    stub();
    answer = tlPair;
    const out = await (await call({ postId: p.id })).json();
    expect(out.languages).toEqual(["te-Latn", "en"]);
    expect(out.charged).toBe(false);
    expect(asked).toBe(0);
    expect(await counted(u.id)).toBe(0);
    const m = ml.parseMulti(old)!;
    expect(Object.keys(m.versions).sort()).toEqual(["en", "te-Latn"]);
    expect(m.publish.instagram).toBe("te-Latn");
    // HD1: Custom = Telugu on a Tenglish video keeps its Telugu-script version; Telugu script never moves to Tenglish.
    const teAsked = { ...old, mode: "custom", custom: "te", versions: { te: { text: TE, tags: "", edited: false } } };
    expect(Object.keys(ml.parseMulti(teAsked)!.versions)).toEqual(["te"]);
    expect(Object.keys(ml.parseMulti({ ...teAsked, mode: "bilingual", custom: "" })!.versions)).toEqual(["te"]);
    // A picked Telugu keeps its script version where it is.
    expect(Object.keys(ml.parseMulti({ ...old, pick: "te" })!.versions).sort()).toEqual(["en", "te"]);
  }, 60_000);
});

describe("R1607 L5", () => {
  test("a hashtags-only change is written on apply", async () => {
    const u = await who();
    const p = await postOf(u.id, { ig: "", yt: "", storyMeta: JSON.stringify({ mode: "generate" }) });
    stub();
    answer = pair;
    await (await call({ postId: p.id, apply: true })).json();
    const ig = await db.postTarget.findFirstOrThrow({ where: { postId: p.id, platform: "instagram" } });
    expect(ig.hashtags).toBeTruthy();
    await db.postTarget.update({ where: { id: ig.id }, data: { hashtags: "" } });
    const a = await (await call({ postId: p.id, apply: true })).json();
    const row = a.rows.find((x: { platform: string }) => x.platform === "instagram");
    expect(row.tagsChange).toBe(true);
    const ig2 = await db.postTarget.findFirstOrThrow({ where: { postId: p.id, platform: "instagram" } });
    expect(ig2.caption).toBe(ig.caption);
    expect(ig2.hashtags).toBe(ig.hashtags);
    expect(await charges(u.id)).toBe(1);
  }, 60_000);
});
