/**
 * R1602 against the test database: captions for a post already made (POST /api/captions/post), the batch booking
 * keeping the languages, and the Agent's two-language writer. One AI request per post; the creator's own words,
 * the time, the file and the destinations never change by themselves.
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
  const user = await db.user.create({ data: { name: "PC", email: `pc1602-${n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: "Asia/Kolkata" } });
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

describe("R1602 captions for a scheduled post", () => {
  test("the preview is one AI request and keeps the versions; applying after it is free and changes only the words", async () => {
    const u = await who();
    const p = await postOf(u.id, { ig: "", yt: "", storyMeta: JSON.stringify({ mode: "generate" }) });
    stub();
    answer = pair;
    const r = await call({ postId: p.id });
    expect(r.status).toBe(200);
    const out = await r.json();
    expect(out.status).toBe("ok");
    expect(out.main).toBe("te");
    expect(out.languages).toEqual(["te", "en"]);
    expect(out.charged).toBe(true);
    expect(out.applied).toBe(0);
    expect(out.rows.every((x: { status: string }) => x.status === "write")).toBe(true);
    expect(await charges(u.id)).toBe(1);
    const kept = await db.post.findUniqueOrThrow({ where: { id: p.id } });
    expect(JSON.parse(kept.storyMeta!).ml.versions.en.text).toBe(EN);
    expect((await db.postTarget.findMany({ where: { postId: p.id } })).every((t) => !t.caption && !t.description)).toBe(true);

    const before = asked;
    const a = await (await call({ postId: p.id, apply: true })).json();
    expect(a.charged).toBe(false);
    expect(asked).toBe(before);
    expect(a.applied).toBe(2);
    expect(await charges(u.id)).toBe(1);
    const after = await db.post.findUniqueOrThrow({ where: { id: p.id }, include: { targets: true } });
    expect(after.scheduledAt?.getTime()).toBe(later.getTime());
    expect(after.mediaId).toBe(p.mediaId);
    expect(after.status).toBe("scheduled");
    expect(after.targets).toHaveLength(2);
    const ig = after.targets.find((t) => t.platform === "instagram")!;
    const yt = after.targets.find((t) => t.platform === "youtube")!;
    expect(ig.caption).toContain(TE);
    expect(ig.caption).toContain(EN);
    expect(ig.hashtags).toBeTruthy();
    expect(yt.description).toBeTruthy();
    expect(yt.title).toBe("Festival day");
  }, 60_000);

  test("nothing usable back: the request is given back and it says so", async () => {
    const u = await who();
    const p = await postOf(u.id, { ig: "" });
    stub();
    answer = null;
    const r = await call({ postId: p.id, apply: true });
    expect(r.status).toBe(503);
    expect((await r.json()).code).toBe("AI_BUSY");
    expect(await counted(u.id)).toBe(0);
    expect((await db.postTarget.findFirstOrThrow({ where: { postId: p.id, platform: "instagram" } })).caption).toBe("");
  }, 60_000);

  test("the creator's own words on an older post stay; replace writes over them", async () => {
    const u = await who();
    const p = await postOf(u.id, { ig: OWN, yt: OWN, tags: "#mine" });
    stub();
    answer = pair;
    const a = await (await call({ postId: p.id, apply: true })).json();
    expect(a.rows.map((x: { status: string }) => x.status)).toEqual(["kept", "kept"]);
    expect(a.applied).toBe(0);
    const ig = await db.postTarget.findFirstOrThrow({ where: { postId: p.id, platform: "instagram" } });
    expect(ig.caption).toBe(OWN);
    expect(ig.hashtags).toBe("#mine");

    const b = await (await call({ postId: p.id, apply: true, replace: true })).json();
    expect(b.applied).toBe(2);
    const ig2 = await db.postTarget.findFirstOrThrow({ where: { postId: p.id, platform: "instagram" } });
    expect(ig2.caption).toContain(EN);
    expect(ig2.caption).not.toContain(OWN);
  }, 60_000);

  test("a file name standing in for a caption is replaced; a post with nothing to read is not charged", async () => {
    const u = await who();
    const p = await postOf(u.id, { ig: "IMG_2031", filename: "IMG_2031.mp4" });
    stub();
    answer = pair;
    const a = await (await call({ postId: p.id, apply: true })).json();
    const row = a.rows.find((x: { platform: string }) => x.platform === "instagram");
    expect(row.status).toBe("applied");
    expect(row.after).not.toContain("IMG_2031");

    const empty = await postOf(u.id, { story: null, ig: "" });
    const before = await charges(u.id);
    expect(await (await call({ postId: empty.id })).json()).toEqual({ status: "no_source" });
    expect(await charges(u.id)).toBe(before);
  }, 60_000);

  test("another owner's post is not found; a post that went out is refused; bad requests are 400", async () => {
    const owner = await who();
    const p = await postOf(owner.id, { ig: "" });
    const gone = await postOf(owner.id, { ig: "", status: "published" });
    const r409 = await call({ postId: gone.id });
    expect(r409.status).toBe(409);
    expect((await r409.json()).code).toBe("POST_OUT");
    await who();
    stub();
    answer = pair;
    const r = await call({ postId: p.id, apply: true });
    expect(r.status).toBe(404);
    expect(asked).toBe(0);
    expect((await call({ postId: p.id, pick: "Klingon!" })).status).toBe(400);
    expect((await call({ postId: p.id, plan: { mode: "custom" } })).status).toBe(400);
  }, 60_000);

  test("an edit made since the preview wins over the apply", async () => {
    const u = await who();
    const p = await postOf(u.id, { ig: "", yt: "", storyMeta: JSON.stringify({ mode: "generate" }) });
    stub();
    answer = pair;
    await call({ postId: p.id });
    const ig = p.targets.find((t) => t.platform === "instagram")!;
    const realRead = db.post.findFirst.bind(db.post);
    // The destination changes between the read and the write.
    (db.post as { findFirst: unknown }).findFirst = async (...args: Parameters<typeof realRead>) => {
      const row = await realRead(...args);
      await db.postTarget.update({ where: { id: ig.id }, data: { caption: "Typed just now" } });
      (db.post as { findFirst: unknown }).findFirst = realRead;
      return row;
    };
    try {
      const a = await (await call({ postId: p.id, apply: true })).json();
      expect(a.rows.find((x: { platform: string }) => x.platform === "instagram").status).toBe("conflict");
    } finally {
      (db.post as { findFirst: unknown }).findFirst = realRead;
    }
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: ig.id } })).caption).toBe("Typed just now");
  }, 60_000);
});

describe("R1602 batch and Agent", () => {
  test("bookBatch keeps the versions on the post and the language on the file", async () => {
    const u = await who();
    await db.socialAccount.create({ data: { userId: u.id, platform: "instagram", platformUserId: `ig-${u.id}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
    const m = await db.media.create({ data: { userId: u.id, originalFilename: "b.mp4", storageKey: `pc/${u.id}-b.mp4`, mimeType: "video/mp4", size: 1000, duration: 20, status: "ready" } });
    const det = ml.detectLanguage([{ text: TE, origin: "text" }]);
    let meta = { ...ml.emptyMulti(), det };
    meta = ml.takeVersion(meta, "te", TE, "", false).meta;
    meta = ml.takeVersion(meta, "en", EN, "", false).meta;
    const r = await bulk.bookBatch(u.id, { platforms: ["instagram"], items: [{ mediaId: m.id, caption: `${TE}\n\n${EN}`, story: TE, storyMeta: batchStoryMeta(meta, TE, ""), scheduledAt: new Date(Date.now() + 5 * 3600e3).toISOString() }] });
    expect(r.failed).toEqual([]);
    const post = await db.post.findUniqueOrThrow({ where: { id: r.posts[0].id } });
    const saved = JSON.parse(post.storyMeta!);
    expect(saved.ml.versions.en.text).toBe(EN);
    expect(saved.ml.det.language).toBe("te");
    const { knownLanguage } = await import("../lib/captions/multilingual");
    expect((await knownLanguage(u.id, m.id))?.det.language).toBe("te");
  }, 60_000);

  test("the Agent's two-language writer is one agent request, Telugu first", async () => {
    const u = await who();
    stub();
    answer = pair;
    const w = await pc.writeVersionCaptions({ ownerId: u.id, now: new Date() }, { text: TE, said: null, seen: null, duration: 20, longForm: false, kinds: ["metadata"] }, ["instagram", "youtube"], ["en", "te"], null);
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    const ig = w.items.find((i) => i.platform === "instagram")!;
    expect(ig.caption.indexOf(TE)).toBeLessThan(ig.caption.indexOf(EN));
    expect(w.items.find((i) => i.platform === "youtube")!.description).toBeTruthy();
    expect(await charges(u.id, "agent")).toBe(1);
    expect(await charges(u.id, "captions")).toBe(0);
  }, 60_000);
});

describe("R1602 verifier fixes", () => {
  test("M1: the Agent's two-language writer is told the creator's rules and flags a banned word that still came back", async () => {
    const u = await who();
    await db.agentKnowledge.create({ data: { ownerId: u.id, kind: "avoid", title: "giveaway", body: "Never promise prizes." } });
    stub();
    answer = JSON.stringify({ versions: [{ lang: "te", caption: TE, hashtags: "" }, { lang: "en", caption: `${EN} Big giveaway inside!`, hashtags: "#festival" }] });
    const w = await pc.writeVersionCaptions({ ownerId: u.id, now: new Date() }, { text: TE, said: null, seen: null, duration: 20, longForm: false, kinds: ["metadata"], avoid: ["lottery"] }, ["instagram"], ["te", "en"], null);
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    expect(w.banned).toEqual([{ platform: "instagram", word: "giveaway" }]);
    const prompt = prompts.join("\n");
    expect(prompt).toContain("giveaway");
    expect(prompt).toContain("Never promise prizes.");
    expect(prompt).toContain("lottery");
  }, 60_000);

  test("M2: words edited by hand in the batch are booked as the creator's own, and a later caption run keeps them unless replace", async () => {
    const u = await who();
    await db.socialAccount.create({ data: { userId: u.id, platform: "instagram", platformUserId: `ig-${u.id}`, username: "me", accessToken: encrypt("tok"), status: "connected" } });
    const m = await db.media.create({ data: { userId: u.id, originalFilename: "h.mp4", storageKey: `pc/${u.id}-h.mp4`, mimeType: "video/mp4", size: 1000, duration: 20, status: "ready" } });
    let meta = { ...ml.emptyMulti(), det: ml.detectLanguage([{ text: TE, origin: "text" }]) };
    meta = ml.takeVersion(meta, "te", TE, "", false).meta;
    meta = ml.takeVersion(meta, "en", EN, "", false).meta;
    const r = await bulk.bookBatch(u.id, { platforms: ["instagram"], items: [{ mediaId: m.id, caption: OWN, story: TE, storyMeta: batchStoryMeta(meta, TE, "", true), scheduledAt: new Date(Date.now() + 5 * 3600e3).toISOString() }] });
    const id = r.posts[0].id;
    expect(JSON.parse((await db.post.findUniqueOrThrow({ where: { id } })).storyMeta!).mode).toBe("own");
    stub();
    answer = pair;
    const a = await (await call({ postId: id, apply: true })).json();
    expect(a.rows.map((x: { status: string }) => x.status)).toEqual(["kept"]);
    expect(a.charged).toBe(false);
    expect((await db.postTarget.findFirstOrThrow({ where: { postId: id } })).caption).toBe(OWN);
    const b = await (await call({ postId: id, apply: true, replace: true })).json();
    expect(b.applied).toBe(1);
    expect(JSON.parse(batchStoryMeta(meta, TE, "")).mode).toBe("generate");
  }, 60_000);

  test("L4: an edit that lands while the preview is written does not lose the paid versions", async () => {
    const u = await who();
    const p = await postOf(u.id, { ig: "", yt: "", storyMeta: JSON.stringify({ mode: "generate" }) });
    stub();
    answer = pair;
    const realRead = db.post.findFirst.bind(db.post);
    (db.post as { findFirst: unknown }).findFirst = async (...args: Parameters<typeof realRead>) => {
      const row = await realRead(...args);
      (db.post as { findFirst: unknown }).findFirst = realRead;
      await db.post.update({ where: { id: p.id }, data: { storyMeta: JSON.stringify({ mode: "generate", seen: "Seen meanwhile" }) } });
      return row;
    };
    try {
      const out = await (await call({ postId: p.id })).json();
      expect(out.charged).toBe(true);
    } finally {
      (db.post as { findFirst: unknown }).findFirst = realRead;
    }
    const kept = JSON.parse((await db.post.findUniqueOrThrow({ where: { id: p.id } })).storyMeta!);
    expect(kept.seen).toBe("Seen meanwhile");
    expect(kept.ml.versions.en.text).toBe(EN);
    const before = asked;
    const a = await (await call({ postId: p.id, apply: true })).json();
    expect(a.charged).toBe(false);
    expect(asked).toBe(before);
    expect(await charges(u.id)).toBe(1);
  }, 60_000);
});
