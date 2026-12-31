/**
 * R1628: a caption that already exists, in another language. The creator asked for "Tenglish only" and no screen could
 * do it. Covers the pure half, the plan "one language only", and /api/captions/rewrite against the test database.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { env } from "../lib/env";
import { emptyMulti, planMain, planNeedsPick, planVersions, planWith, parseMulti, wrongLanguage, defaultChoice } from "../lib/captions/multilingual-core";
import { alreadyIn, captionLanguage, itemsOf, keptFacts, placeRewrites, readRewrites, rewriteProblem, splitTail } from "../lib/captions/rewrite-core";
import { rowLanguage, rowPlanChoices, planId } from "../lib/client/batch-language";
import { rowVersions } from "../lib/client/bulk-captions";
import { rewriteSave, rewriteSheet, toChange } from "../lib/client/post-captions";
import { intoForm } from "../lib/client/rewrite-form";

const EN = "Our village festival went beautifully today and everyone came. You should come too!";
const TL = "Eeroju maa oorilo panduga chala baaga jarigindi, andaru vachharu. Meeru kuda randi!";
const TE = "ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది, అందరూ వచ్చారు. మీరు కూడా రండి!";

describe("one language only (the plan)", () => {
  test("writes just that language, whatever the video speaks", () => {
    expect(planVersions({ mode: "only", custom: "te-Latn" }, "te")).toEqual(["te-Latn"]);
    expect(planVersions({ mode: "only", custom: "en" }, "te")).toEqual(["en"]);
    expect(planVersions({ mode: "only" }, "te")).toEqual(["te"]);
    expect(planMain({ mode: "only", custom: "te-Latn" }, null)).toBe("te-Latn");
    expect(planMain({ mode: "bilingual" }, null, "te")).toBe("te");
  });
  test("never asks what the video speaks, and every place follows the one caption", () => {
    expect(planNeedsPick({ mode: "only", custom: "hi" }, null)).toBe(false);
    expect(planNeedsPick({ mode: "bilingual" }, null)).toBe(true);
    expect(defaultChoice("instagram", { mode: "only", custom: "te-Latn" }, [{ lang: "te-Latn", text: TL }, { lang: "en", text: EN }])).toBe("original");
  });
  test("is saved with the post and read back", () => {
    expect(parseMulti({ ...emptyMulti(), mode: "only", custom: "te-Latn" })).toMatchObject({ mode: "only", custom: "te-Latn" });
    expect(planWith("only", "")).toEqual({ mode: "only", custom: "en" });
    expect(planWith("original", "te")).toEqual({ mode: "original" });
  });
  test("sees a caption that is not in the language asked for, English included", () => {
    expect(wrongLanguage("te-Latn", EN)).toBe(true);
    expect(wrongLanguage("te-Latn", TL)).toBe(false);
    expect(wrongLanguage("en", TE)).toBe(true);
    expect(wrongLanguage("en", EN)).toBe(false);
    expect(wrongLanguage("te", "")).toBe(false);
  });
});

describe("the words", () => {
  test("closing hashtags are put aside and come back untouched", () => {
    expect(splitTail("Big day\n\n#one #two")).toEqual({ text: "Big day", tail: "\n\n#one #two" });
    expect(splitTail("No tags here")).toEqual({ text: "No tags here", tail: "" });
    expect(splitTail("#only #tags").tail).toBe("");
    const places = [{ id: "a", platform: "instagram" as const, text: "Big day\n\n#one #two" }];
    const items = itemsOf(places);
    expect(items[0]!.text).toBe("Big day");
    expect(placeRewrites(places, items, new Map([["1", { text: "Pedda roju", tags: "" }]]), false)).toEqual([{ id: "a", text: "Pedda roju\n\n#one #two" }]);
  });
  test("the same words on three places are written once, for the shortest one", () => {
    const items = itemsOf([
      { id: "ig", platform: "instagram", text: EN },
      { id: "x", platform: "x", text: EN },
      { id: "yt", platform: "youtube", text: "A longer description of the same day." },
    ]);
    expect(items.map((i) => i.ids)).toEqual([["ig", "x"], ["yt"]]);
    expect(items[0]!.room).toBeLessThanOrEqual(280);
  });
  test("numbers, links and handles must survive", () => {
    expect(keptFacts("Part 05 with @some.one at https://a.example/x, 1,500 people")).toEqual({ urls: ["https://a.example/x"], handles: ["@some.one"], numbers: ["5", "1,500"] });
    expect(keptFacts("Episode ౫").numbers).toEqual(["5"]);
    expect(rewriteProblem("te-Latn", "Our festival part 5 was great fun for everyone", "Maa panduga part 5 andariki chala baaga nachindi", 300)).toBeNull();
    expect(rewriteProblem("te-Latn", "Our festival part 5 was great fun for everyone", "Maa panduga andariki chala baaga nachindi", 300)).toMatchObject({ soft: true });
    expect(rewriteProblem("te-Latn", `${EN} @friend`, TL, 300)).toBe("the caption lost @friend");
  });
  test("English handed back as Tenglish, and Telugu script, are turned down", () => {
    expect(rewriteProblem("te-Latn", EN, EN, 300)).toBeTruthy();
    expect(rewriteProblem("te-Latn", EN, TE, 300)).toBeTruthy();
    expect(rewriteProblem("te", EN, TE, 300)).toBeNull();
    expect(rewriteProblem("en", TL, EN, 300)).toBeNull();
    expect(rewriteProblem("te-Latn", "Super fun!", "Super majaa!", 300)).toBeNull();
  });
  test("a caption already in the language is left alone", () => {
    expect(captionLanguage(TL)).toBe("te-Latn");
    expect(alreadyIn("te-Latn", TL)).toBe(true);
    expect(alreadyIn("te-Latn", EN)).toBe(false);
    expect(alreadyIn("en", EN)).toBe(true);
  });
  test("an answer in any of the shapes models use is read", () => {
    const items = itemsOf([{ id: "a", platform: "instagram", text: EN }, { id: "b", platform: "youtube", text: `${EN} Watch the full story.` }]);
    expect(readRewrites({ captions: [{ id: "[1]", caption: "one" }, { id: 2, caption: "two #x" }] }, items)).toEqual(new Map([["1", { text: "one", tags: "" }], ["2", { text: "two", tags: "#x" }]]));
    expect(readRewrites({ items: [{ caption: "one" }, { caption: "two" }] }, items).size).toBe(2);
    expect(readRewrites({ captions: [{ id: "9", caption: "?" }] }, items).size).toBe(0);
  });
});

describe("a batch row", () => {
  const det = { language: "te", confidence: 0.9, status: "ok" as const, mixed: [], script: "native" as const, words: 20, origin: "probe" as const };
  test("offers Tenglish only first for a Telugu video", () => {
    const only = rowPlanChoices("te").filter((c) => c.id.startsWith("only:"));
    expect(only[0]).toMatchObject({ id: "only:te-Latn", label: "Tenglish only", plan: { mode: "only", custom: "te-Latn" } });
    expect(planId(only[0]!.plan)).toBe("only:te-Latn");
    expect(new Set(rowPlanChoices("te").map((c) => c.id)).size).toBe(rowPlanChoices("te").length);
  });
  test("says when a language was not written, instead of showing English as Telugu", () => {
    const s = rowLanguage({ ...emptyMulti(), det, mode: "bilingual", versions: { en: { text: EN, tags: "", edited: false } } }, { mode: "bilingual" });
    expect(s).toMatchObject({ state: "ok", missing: ["te"] });
    expect(rowLanguage({ ...emptyMulti(), mode: "only", custom: "te-Latn", versions: { "te-Latn": { text: TL, tags: "", edited: false } } }, { mode: "bilingual" })).toMatchObject({ state: "ok", label: "Tenglish only", missing: [] });
  });
  test("Tenglish only: one version, and the places take it", async () => {
    const asked: { languages: string[] }[] = [];
    const post = async (_u: string, body: unknown) => {
      asked.push(body as { languages: string[] });
      return { versions: [{ lang: "te-Latn", text: TL, tags: "#panduga" }] } as never;
    };
    const out = await rowVersions({ pick: "te", plan: { mode: "only", custom: "te-Latn" }, story: EN, ml: { ...emptyMulti(), det }, places: ["instagram"], copy: { instagram: { title: "", caption: EN, hashtags: "" } } }, { post }, new AbortController().signal);
    expect(asked[0]!.languages).toEqual(["te-Latn"]);
    expect(out.copy.instagram!.caption).toContain("panduga");
    expect(out.ml).toMatchObject({ mode: "only", custom: "te-Latn" });
  });
});

/* ---------------- the route ---------------- */

const realFetch = globalThis.fetch;
const saved = { g: env.GEMINI_API_KEY, k: env.KIMI_API_KEY };
let answer: unknown = null;
let prompts: string[] = [];
function stub() {
  prompts = [];
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = "test-key";
  (env as { KIMI_API_KEY: string }).KIMI_API_KEY = "";
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.includes("generativelanguage")) return realFetch(url, init);
    prompts.push(typeof init?.body === "string" ? init.body : "");
    if (answer === null) return new Response("nope", { status: 500 });
    return new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] })}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = realFetch;
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = saved.g;
  (env as { KIMI_API_KEY: string }).KIMI_API_KEY = saved.k;
});
const g = globalThis as unknown as { __fmtUser?: unknown };
const jar = new Map<string, { value: string }>();
mock.module("next/headers", () => ({ cookies: () => ({ get: (k: string) => jar.get(k), getAll: () => [], has: (k: string) => jar.has(k), set: () => {}, delete: () => {} }), headers: () => new Headers() }));
const realGet = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__fmtUser !== undefined ? g.__fmtUser : realGet()) }));
let db: typeof import("../lib/db").db;
let route: typeof import("../app/api/captions/rewrite/route");
let story: typeof import("../components/create/story-meta");
beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  route = await import("../app/api/captions/rewrite/route");
  story = await import("../components/create/story-meta");
}, 60_000);
afterAll(() => {
  delete g.__fmtUser;
});
let n = 0;
async function who() {
  n++;
  const user = await db.user.create({ data: { name: "RW", email: `rw1628-${n}-${Date.now()}@test.dev`, passwordHash: "x", timezone: "Asia/Kolkata" } });
  g.__fmtUser = { ...user, role: "owner", joinedAt: user.createdAt, scope: null };
  return user;
}
const later = new Date(Date.now() + 48 * 3600e3);
async function postOf(userId: string, o: { ig?: string | null; yt?: string | null; story?: string | null; status?: string; igStatus?: string; meta?: string | null } = {}) {
  const media = await db.media.create({ data: { userId, originalFilename: "clip.mp4", storageKey: `rw/${userId}-${++n}.mp4`, mimeType: "video/mp4", size: 1000, duration: 20, status: "ready" } });
  return db.post.create({
    data: {
      userId, mediaId: media.id, title: "Festival", story: o.story === undefined ? EN : o.story, storyMeta: o.meta ?? null, status: o.status ?? "scheduled", scheduledAt: later,
      targets: { create: [{ platform: "instagram", caption: o.ig === undefined ? EN : o.ig, hashtags: "#festival", platformStatus: o.igStatus ?? "pending" }, { platform: "youtube", title: "Festival day", description: o.yt === undefined ? EN : o.yt }] },
    },
    include: { targets: true },
  });
}
const call = (body: object) => route.POST(new NextRequest("http://localhost/api/captions/rewrite", { method: "POST", body: JSON.stringify(body), headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" } }) as never, { params: {} } as never);
const counted = async (userId: string) => (await db.aiUsage.findMany({ where: { userId } })).reduce((a, r) => a + r.count, 0);
const tenglish = { captions: [{ id: "1", caption: TL }] };

describe("POST /api/captions/rewrite", () => {
  test("previews Tenglish for every place in one AI request, and saves nothing", async () => {
    const u = await who();
    const p = await postOf(u.id);
    stub();
    answer = tenglish;
    const r = await call({ action: "preview", postId: p.id, language: "te-Latn" });
    expect(r.status).toBe(200);
    const a = await r.json();
    expect(a.rows.map((x: { status: string; after: string }) => [x.status, x.after])).toEqual([["write", TL], ["write", TL]]);
    expect(await counted(u.id)).toBe(1);
    expect(prompts[0]).toContain("Tenglish");
    const now = await db.post.findUnique({ where: { id: p.id }, include: { targets: true } });
    expect(now!.targets.map((t) => t.caption ?? t.description)).toEqual([EN, EN]);
    expect(now!.updatedAt.getTime()).toBe(p.updatedAt.getTime());
  });

  test("apply writes only the caption, only where it still says what was shown; the date, title and tags stay", async () => {
    const u = await who();
    const p = await postOf(u.id, { meta: story!.serializeMeta(story!.startMeta(null, ""), EN) });
    const [ig, yt] = [p.targets.find((t) => t.platform === "instagram")!, p.targets.find((t) => t.platform === "youtube")!];
    await db.postTarget.update({ where: { id: yt.id }, data: { description: "Changed on my phone meanwhile." } });
    const r = await call({ action: "apply", postId: p.id, language: "te-Latn", items: [{ targetId: ig.id, before: EN, after: TL }, { targetId: yt.id, before: EN, after: TL }] });
    expect(await r.json()).toEqual({ applied: [ig.id], conflict: [yt.id] });
    const now = await db.post.findUnique({ where: { id: p.id }, include: { targets: true } });
    expect(now!.targets.find((t) => t.platform === "instagram")).toMatchObject({ caption: TL, hashtags: "#festival" });
    expect(now!.targets.find((t) => t.platform === "youtube")).toMatchObject({ description: "Changed on my phone meanwhile.", title: "Festival day" });
    expect(now!.scheduledAt!.getTime()).toBe(later.getTime());
    // The full editor opens on the same words, in the plan the creator asked for.
    expect(now!.story).toBe(TL);
    expect(story!.parseMeta(now!.storyMeta)!.ml).toMatchObject({ mode: "only", custom: "te-Latn" });
  });

  test("works on words typed in the form, and never on a place that went out", async () => {
    const u = await who();
    const p = await postOf(u.id, { igStatus: "published" });
    stub();
    answer = tenglish;
    const a = await (await call({ action: "preview", postId: p.id, language: "te-Latn", places: [{ platform: "youtube", text: `${EN} Typed now.` }] })).json();
    expect(a.rows).toHaveLength(1);
    expect(prompts[0]).toContain("Typed now.");
    const b = await (await call({ action: "preview", postId: p.id, language: "te-Latn" })).json();
    expect(b.rows.find((x: { platform: string }) => x.platform === "instagram").status).toBe("out");
    const ig = p.targets.find((t) => t.platform === "instagram")!;
    expect(await (await call({ action: "apply", postId: p.id, language: "te-Latn", items: [{ targetId: ig.id, before: EN, after: TL }] })).json()).toEqual({ applied: [], conflict: [ig.id] });
  });

  test("a caption that is the same words as the post's hook or title is still rewritten", async () => {
    const u = await who();
    const p = await postOf(u.id);
    await db.post.update({ where: { id: p.id }, data: { hook: EN, title: EN } });
    stub();
    answer = tenglish;
    const a = await (await call({ action: "preview", postId: p.id, language: "te-Latn", places: [{ platform: "instagram", text: EN }, { platform: "youtube", text: EN }] })).json();
    expect(a.status).toBe("ok");
    expect(a.rows.map((x: { status: string }) => x.status)).toEqual(["write", "write"]);
  });

  test("a writer that keeps answering in English is not saved and not charged", async () => {
    const u = await who();
    const p = await postOf(u.id);
    stub();
    answer = { captions: [{ id: "1", caption: EN }] };
    const r = await call({ action: "preview", postId: p.id, language: "te-Latn" });
    expect(r.status).toBe(503);
    expect((await r.json()).error).toContain("Try again");
    expect(await counted(u.id)).toBe(0);
  });

  test("already in Tenglish, nothing to write from, someone else's post, a bad language", async () => {
    const u = await who();
    const done = await postOf(u.id, { ig: TL, yt: TL });
    stub();
    answer = tenglish;
    expect((await (await call({ action: "preview", postId: done.id, language: "te-Latn" })).json()).rows.map((x: { status: string }) => x.status)).toEqual(["same", "same"]);
    const bare = await postOf(u.id, { ig: null, yt: "clip.mp4" });
    expect(await (await call({ action: "preview", postId: bare.id, language: "te-Latn" })).json()).toEqual({ status: "no_words" });
    expect(await counted(u.id)).toBe(0);
    expect((await call({ action: "preview", postId: done.id, language: "Tenglish please" })).status).toBe(400);
    await who();
    expect((await call({ action: "preview", postId: done.id, language: "te-Latn" })).status).toBe(404);
    expect((await call({ action: "apply", postId: done.id, language: "te-Latn", items: [{ targetId: done.targets[0]!.id, before: TL, after: EN }] })).status).toBe(404);
  });
});

describe("the screens", () => {
  const row = (platform: "instagram" | "youtube", status: "write" | "same" | "failed", after = TL) => ({ targetId: platform, platform, field: "caption" as const, before: EN, after, hashtagsBefore: "#a", status });
  test("Quick Edit: the form fills, a place that failed keeps its words and is named", () => {
    const rows = [{ platform: "instagram" as const, title: "", body: EN, hashtags: "#a" }, { platform: "youtube" as const, title: "T", body: EN, hashtags: "" }];
    const out = intoForm(rows, { status: "ok", language: "te-Latn", charged: true, rows: [row("instagram", "write"), row("youtube", "failed", EN)] });
    expect(out.rows.map((r) => r.body)).toEqual([TL, EN]);
    expect(out.say).toContain("YouTube");
    expect(intoForm(rows, { status: "ok", language: "te-Latn", charged: false, rows: [row("instagram", "same"), row("youtube", "same")] }).say).toBe("These captions are already in Tenglish.");
    expect(intoForm(rows, { status: "no_words" }).changed).toBe(0);
  });
  test("the calendar sheet: Apply sends only what changes, with what was there", () => {
    const s = rewriteSheet({ status: "ok", language: "te-Latn", charged: true, rows: [row("instagram", "write"), row("youtube", "same", EN)] });
    if (s.status !== "ok") throw new Error("shape");
    expect(toChange(s.rows)).toBe(1);
    expect(rewriteSave(s.rows)).toEqual([{ targetId: "instagram", before: EN, after: TL }]);
  });
});
