/**
 * R1540 (12-21): a 49 s draft got "couldn't watch your video" nine times in a row. NVIDIA's picture screening was down
 * (503 on every NIM vision model), the one Gemini model that answered sent a cut-off reply that parsed to nothing, and
 * llmText had already cached that reply for ten minutes, so every retry replayed it. These tests pin the fix: an
 * unusable answer is turned down inside the race (next model asked, never cached), a model stopped for a leader that
 * then fails gets its turn back, a screening outage benches the model hard, picture and text health are kept apart,
 * Groq is a fourth provider, a video with words falls back to the text models, and a total outage is logged once
 * with what every model did and told to the admins.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { env } from "@/lib/env";
import { isHardFailure, spread } from "@/lib/ai/llm-core";
import { GROQ_MAX_IMAGES, llmText, modelStats, resetModelStats } from "@/lib/ai/llm";
import { copyAnswer, jsonCheck } from "@/lib/ai/creative";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

type Env = { GEMINI_API_KEY: string; KIMI_API_KEY: string; NVIDIA_API_KEY: string; GROQ_API_KEY: string };
const e = env as unknown as Env;
// R1622: no second NIM model by default; these tests are about the line-up with one.
(env as unknown as Record<string, string>).NVIDIA_BACKUP_MODEL = "qwen/qwen4-35b-a3b";
(env as unknown as Record<string, string>).NVIDIA_VISION_BACKUP_MODEL = "qwen/qwen4-35b-a3b";
const saved = { ...e };
const realFetch = globalThis.fetch;
const realWarn = console.warn;
type Seen = { url: string; body: any; model: string; images: number };
let seen: Seen[] = [];
let warned: string[] = [];

/**
 * What one model answers: an HTTP error, a streamed reply (after a delay), or a dropped connection. `chunks` streams
 * pieces at set times instead (like a real stream, it does not stop when the call is cancelled); `hang` keeps it open
 * after the last piece until the call is cancelled.
 */
type Reply = { status?: number; body?: string; text?: string; finish?: string; delay?: number; throws?: boolean; chunks?: { at: number; text: string }[]; hang?: boolean };

const isNim = (u: string) => u.startsWith("https://integrate.api.nvidia.com/");
const isGroq = (u: string) => u.startsWith("https://api.groq.com/");
const modelOf = (u: string, body: any) => (u.includes("generativelanguage") ? decodeURIComponent(u.split("/models/")[1].split(":")[0]) : String(body.model));
const imagesOf = (u: string, body: any) =>
  u.includes("generativelanguage")
    ? (body.contents?.[0]?.parts ?? []).filter((p: any) => p.inline_data).length
    : (Array.isArray(body.messages?.[1]?.content) ? body.messages[1].content : []).filter((p: any) => p.type === "image_url").length;

function fake(route: (s: Seen, nth: number) => Reply) {
  const count = new Map<string, number>();
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.includes("generativelanguage") && !isNim(u) && !isGroq(u) && !u.includes("openrouter") && !u.includes("moonshot")) return realFetch(url, init);
    const body = JSON.parse(String(init?.body ?? "{}"));
    const s: Seen = { url: u, body, model: modelOf(u, body), images: imagesOf(u, body) };
    seen.push(s);
    const nth = (count.get(s.model) ?? 0) + 1;
    count.set(s.model, nth);
    const r = route(s, nth);
    const signal = init?.signal;
    if (r.delay)
      await new Promise<void>((ok, no) => {
        const t = setTimeout(ok, r.delay);
        signal?.addEventListener("abort", () => (clearTimeout(t), no(new DOMException("aborted", "AbortError"))));
      });
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    if (r.throws) throw new TypeError("fetch failed");
    if (r.status && r.status !== 200) return new Response(r.body ?? "busy", { status: r.status });
    const gem = u.includes("generativelanguage");
    const event = (text: string) =>
      `data: ${JSON.stringify(
        gem
          ? { candidates: [{ content: { parts: [{ text }] }, ...(r.finish ? { finishReason: r.finish } : {}) }] }
          : { choices: [{ delta: { content: text }, ...(r.finish ? { finish_reason: r.finish } : {}) }] },
      )}\n\n`;
    if (r.chunks) {
      const pieces = r.chunks;
      const body = new ReadableStream<Uint8Array>({
        start(ctl) {
          const enc = new TextEncoder();
          const timers = pieces.map((p) => setTimeout(() => ctl.enqueue(enc.encode(event(p.text))), p.at));
          const last = Math.max(...pieces.map((p) => p.at));
          if (r.hang) signal?.addEventListener("abort", () => (timers.forEach(clearTimeout), ctl.error(new DOMException("aborted", "AbortError"))));
          else setTimeout(() => (ctl.enqueue(enc.encode("data: [DONE]\n\n")), ctl.close()), last + 1);
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    const ev = gem
      ? { candidates: [{ content: { parts: [{ text: r.text ?? "" }] }, ...(r.finish ? { finishReason: r.finish } : {}) }] }
      : { choices: [{ delta: { content: r.text ?? "" }, ...(r.finish ? { finish_reason: r.finish } : {}) }] };
    return new Response(`data: ${JSON.stringify(ev)}\n\ndata: [DONE]\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
}

const SAFETY = '{"status":503,"title":"Service Unavailable","detail":"content safety screening is temporarily unavailable"}';
const GOOD = JSON.stringify({ seen: "A screen recording of a scheduling app.", point: "One upload, every platform.", caption: "I used to post the same reel five times\n\nNow it goes everywhere from one upload\n\nStill copy-pasting captions?" });
const CUT = '{"seen": "A screen recording of a scheduling app.", "point": "One upload';
const frames = (n: number) => Array.from({ length: n }, (_, i) => ({ mime: "image/jpeg", data: Buffer.from(`frame-${i}`).toString("base64") }));

beforeEach(() => {
  seen = [];
  warned = [];
  resetModelStats();
  e.GEMINI_API_KEY = "g-test";
  e.KIMI_API_KEY = "";
  e.NVIDIA_API_KEY = "";
  e.GROQ_API_KEY = "";
  console.warn = (...a: unknown[]) => void warned.push(a.map(String).join(" "));
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
  Object.assign(e, saved);
  resetModelStats();
});

describe("R1540 the 12-21 outage, replayed", () => {
  test("NIM screening down + a cut-off Gemini reply: the next model writes the caption", async () => {
    const { generateVideoStory } = await import("@/lib/ai/video-caption");
    e.NVIDIA_API_KEY = "nv-test";
    fake((s) => (isNim(s.url) ? { status: 503, body: SAFETY } : s.model === "gm-cut" ? { text: CUT, finish: "MAX_TOKENS" } : { text: GOOD }));
    const out = await generateVideoStory(frames(4), null, { models: ["gm-cut", "gm-good"], cacheKey: "u-1540-a", timeoutMs: 8_000 });
    expect(out?.story).toStartWith("I used to post the same reel five times");
    expect(seen.map((s) => s.model)).toEqual([env.NVIDIA_VISION_MODEL, env.NVIDIA_VISION_BACKUP_MODEL, "gm-cut", "gm-good"]);
    expect(warned.some((w) => w.includes("[llm] gemini:gm-cut turned down: not JSON") && w.includes("finish MAX_TOKENS"))).toBe(true);
  });

  test("a turned-down reply is never cached: the next try asks the models again and gets the real caption", async () => {
    const { generateVideoStory } = await import("@/lib/ai/video-caption");
    let fixed = false;
    fake(() => (fixed ? { text: GOOD } : { text: JSON.stringify({ seen: "x", caption: "Ok" }) }));
    const opts = { models: ["gm-only"], cacheKey: "u-1540-b", timeoutMs: 5_000 };
    expect(await generateVideoStory(frames(2), null, opts)).toBeNull();
    expect(warned.some((w) => w.includes("turned down: caption only 2 chars"))).toBe(true);
    fixed = true;
    resetModelStats();
    const out = await generateVideoStory(frames(2), null, opts);
    expect(out?.story).toStartWith("I used to post the same reel five times");
    // and the good answer IS cached: a third ask costs nothing
    const before = seen.length;
    expect((await generateVideoStory(frames(2), null, opts))?.story).toBe(out!.story);
    expect(seen.length).toBe(before);
  });

  test("screening down and no model can look, but the video has words: the text models write it from them", async () => {
    const { generateVideoStory } = await import("@/lib/ai/video-caption");
    e.NVIDIA_API_KEY = "nv-test";
    fake((s) => (s.images ? (isNim(s.url) ? { status: 503, body: SAFETY } : { status: 503 }) : { text: GOOD }));
    const out = await generateVideoStory(frames(4), "I used to post the same reel five times. Now one upload.", { models: ["gm-v"], timeoutMs: 8_000 });
    expect(out?.story).toStartWith("I used to post the same reel five times");
    const last = seen.at(-1)!;
    expect(last.images).toBe(0);
    expect(JSON.stringify(last.body)).toContain("The frames of this video could not be looked at");
    // never a second look at frames nobody could see
    expect(seen.filter((s) => s.images && s.model === "gm-v")).toHaveLength(1);
  });

  test("no words and nothing can look: null, inside the route's minute", async () => {
    const { generateVideoStory } = await import("@/lib/ai/video-caption");
    fake(() => ({ status: 503 }));
    const t0 = Date.now();
    expect(await generateVideoStory(frames(1), null, { models: ["gm-x"], timeoutMs: 3_000 })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(10_000);
  });
});

describe("R1540 the model race", () => {
  test("a model stopped for a leader that then fails is asked again", async () => {
    // gm-a writes at 2.8 s (after the 2.5 s hedge started gm-b), so gm-b is stopped; gm-a's reply is no good.
    fake((s, nth) => (s.model === "gm-a" ? { text: "not json at all", delay: 2_800 } : nth === 1 ? { text: '{"ok":1}', delay: 1_500 } : { text: '{"ok":2}' }));
    const r = await llmText("s", "p-1540-held", { models: ["gm-a", "gm-b"], timeoutMs: 8_000, check: jsonCheck() });
    expect(r).toEqual({ text: '{"ok":2}', model: "gm-b" });
    expect(seen.map((s) => s.model)).toEqual(["gm-a", "gm-b", "gm-b"]);
  }, 12_000);

  test("a soft turn-down (fine text, wrong for this input) asks one more model, then stops, and benches nobody", async () => {
    fake(() => ({ text: '{"text":"x"}' }));
    const r = await llmText("s", "p-1540-soft", { models: ["gm-s1", "gm-s2", "gm-s3"], timeoutMs: 4_000, check: () => ({ why: "strayed from the post", soft: true }) });
    expect(r).toBeNull();
    expect(seen.map((s) => s.model)).toEqual(["gm-s1", "gm-s2"]);
    const stats = modelStats();
    expect(stats["gemini:gm-s1"]?.fails ?? 0).toBe(0);
    expect(stats["gemini:gm-s2"]?.fails ?? 0).toBe(0);
  });

  test("a turned-down leader: the caller hears the restart, and the next model's words stream from scratch", async () => {
    fake((s) => (s.model === "gm-r1" ? { text: '{"items":[{"platform":"x","caption":""}]}' } : { text: '{"items":[{"platform":"x","caption":"real words"}]}' }));
    const texts: string[] = [];
    let restarts = 0;
    const r = await llmText("s", "p-1540-restart", { models: ["gm-r1", "gm-r2"], timeoutMs: 4_000, check: jsonCheck(copyAnswer), onText: (t) => texts.push(t), onRestart: () => restarts++ });
    expect(r?.model).toBe("gm-r2");
    expect(restarts).toBe(1);
    expect(texts.at(-1)).toContain("real words");
  });

  test("a good answer that lands while a slow leader is still writing is not lost at the deadline", async () => {
    // gm-p1 starts writing at 2.8 s and never finishes; gm-p2 (started by the 2.5 s hedge) was already answering, so its
    // reply lands at 3.1 s as the spare. At the 4 s deadline the spare is the answer, and the caller starts over with it.
    const P2 = '{"items":[{"platform":"x","caption":"the spare words"}]}';
    fake((s) =>
      s.model === "gm-p1"
        ? { chunks: [{ at: 2_800, text: '{"items":[{"platform":"x","caption":"the slow' }], hang: true }
        : { chunks: [{ at: 600, text: P2 }] },
    );
    const texts: string[] = [];
    let restarts = 0;
    const r = await llmText("s", "p-1540-spare-deadline", { models: ["gm-p1", "gm-p2"], timeoutMs: 4_000, check: jsonCheck(copyAnswer), onText: (t) => texts.push(t), onRestart: () => restarts++ });
    expect(r).toEqual({ text: P2, model: "gm-p2" });
    expect(restarts).toBe(1);
    expect(texts.at(-1)).toBe(P2);
  }, 8_000);

  test("a leader turned down while a spare waits: the spare wins at once, and the caller hears the restart", async () => {
    const P2 = '{"items":[{"platform":"x","caption":"the spare words"}]}';
    fake((s) =>
      s.model === "gm-q1"
        ? { chunks: [{ at: 2_800, text: '{"items":[{"platform":"x",' }, { at: 3_300, text: '"caption":""}]}' }] }
        : { chunks: [{ at: 600, text: P2 }] },
    );
    const texts: string[] = [];
    let restarts = 0;
    const t0 = Date.now();
    const r = await llmText("s", "p-1540-spare-lost", { models: ["gm-q1", "gm-q2"], timeoutMs: 6_000, check: jsonCheck(copyAnswer), onText: (t) => texts.push(t), onRestart: () => restarts++ });
    expect(r).toEqual({ text: P2, model: "gm-q2" });
    expect(Date.now() - t0).toBeLessThan(5_000); // not the deadline
    expect(restarts).toBe(1);
    expect(texts.at(-1)).toBe(P2);
    expect(seen.map((s) => s.model)).toEqual(["gm-q1", "gm-q2"]); // nobody asked a third time
  }, 10_000);

  test("a remembered answer still has to pass the caller's check", async () => {
    fake(() => ({ text: '{"caption":""}' }));
    expect(await llmText("s", "p-1540-cache", { models: ["gm-c"], cacheKey: "u-1540-c", timeoutMs: 4_000 })).toEqual({ text: '{"caption":""}', model: "gm-c" });
    const n = seen.length;
    resetModelStats();
    expect(await llmText("s", "p-1540-cache", { models: ["gm-c"], cacheKey: "u-1540-c", timeoutMs: 4_000, check: jsonCheck((a) => (a.caption ? null : "no caption")) })).toBeNull();
    expect(seen.length).toBeGreaterThan(n); // asked the model again instead of replaying the cached reply
  });

  test("NIM's screening outage, a degraded function and an empty OpenRouter wallet bench the model for long", () => {
    expect(isHardFailure(503, SAFETY)).toBe(true);
    expect(isHardFailure(400, '{"detail":"Function id abc: DEGRADED function cannot be invoked"}')).toBe(true);
    expect(isHardFailure(402, "Insufficient credits")).toBe(true);
    // a plain busy 503 or a bad request stays a short blip
    expect(isHardFailure(503, "Service Unavailable")).toBe(false);
    expect(isHardFailure(400, "bad request")).toBe(false);
  });

  test("text NIM order: the main writer, then Qwen 4, then the fast hedge", async () => {
    e.NVIDIA_API_KEY = "nv-test";
    fake(() => ({ status: 500 }));
    expect(await llmText("s", "p-1540-order", { models: ["gm-o"], providers: ["nvidia"], timeoutMs: 4_000 })).toBeNull();
    expect(seen.map((s) => s.model)).toEqual([env.NVIDIA_MODEL, env.NVIDIA_BACKUP_MODEL, env.NVIDIA_FAST_MODEL]);
  });

  test("picture health and text health are kept apart: the vision bench never touches the same model's text calls", async () => {
    e.NVIDIA_API_KEY = "nv-test";
    fake((s) => (isNim(s.url) && s.images ? { status: 503, body: SAFETY } : isNim(s.url) && s.model === env.NVIDIA_BACKUP_MODEL ? { text: '{"t":1}' } : isNim(s.url) ? { status: 500 } : { status: 500 }));
    expect(await llmText("s", "p-1540-v", { models: ["gm-z"], timeoutMs: 4_000, images: frames(1) })).toBeNull();
    const stats = modelStats();
    const v = stats[`nvidia:${env.NVIDIA_VISION_BACKUP_MODEL} (vision)`];
    expect(v.benchedUntil).toBeGreaterThan(Date.now() + 5 * 60_000);
    expect(stats[`nvidia:${env.NVIDIA_BACKUP_MODEL}`]).toBeUndefined();
    const r = await llmText("s", "p-1540-t", { models: ["gm-z"], timeoutMs: 6_000 });
    expect(r).toEqual({ text: '{"t":1}', model: env.NVIDIA_BACKUP_MODEL });
  }, 12_000);

  test("nothing answers: one line with what every model did, and the admins hear it once per half hour", async () => {
    const { db } = await import("@/lib/db");
    // Earlier tests' outage alerts are fire-and-forget and can land late: count only this test's (it names gm-1).
    const mine = { kind: "ai_outage", body: { contains: "gemini:gm-1 429" } };
    fake((s) => (s.model === "gm-1" ? { status: 429, body: "rate limited" } : { throws: true }));
    expect(await llmText("s", "p-1540-none", { models: ["gm-1", "gm-2"], timeoutMs: 4_000, images: frames(1) })).toBeNull();
    const line = warned.find((w) => w.startsWith("[llm] no answer (vision,"));
    expect(line).toBeDefined();
    expect(line).toContain("gemini:gm-1 429");
    expect(line).toContain("gemini:gm-2 TypeError");
    expect(warned.some((w) => w.startsWith("[llm] gemini:gm-2 TypeError"))).toBe(true); // network errors leave a line too
    const events = async () => {
      for (let i = 0; i < 30; i++) {
        const n = await db.adminEvent.count({ where: mine });
        if (n) return n;
        await new Promise((ok) => setTimeout(ok, 100));
      }
      return 0;
    };
    expect(await events()).toBe(1);
    expect(await llmText("s", "p-1540-none-2", { models: ["gm-1", "gm-2"], timeoutMs: 4_000, images: frames(1) })).toBeNull();
    await new Promise((ok) => setTimeout(ok, 300));
    expect(await db.adminEvent.count({ where: mine })).toBe(1);
    const ev = await db.adminEvent.findFirst({ where: mine });
    expect(ev?.title).toBe("No AI model answered a vision request");
    expect(ev?.href).toBe("/admin/health");
  }, 15_000);
});

describe("R1540 Groq, the fourth provider", () => {
  test("vision goes to Groq's Qwen with at most three frames spread over the video, in the OpenAI shape", async () => {
    e.GEMINI_API_KEY = "";
    e.GROQ_API_KEY = "gq-test";
    let auth = "";
    const inner = (s: Seen) => (isGroq(s.url) ? { text: '{"seen":"ok"}' } : { status: 500 });
    fake(inner);
    const wrapped = globalThis.fetch;
    globalThis.fetch = (async (u: string | URL, init?: RequestInit) => {
      if (isGroq(String(u))) auth = String((init?.headers as Record<string, string>)?.authorization ?? "");
      return wrapped(u, init);
    }) as typeof fetch;
    const six = frames(6);
    const r = await llmText("s", "p-1540-groq-v", { timeoutMs: 4_000, images: six });
    expect(r).toEqual({ text: '{"seen":"ok"}', model: env.GROQ_VISION_MODEL });
    expect(auth).toBe("Bearer gq-test");
    const body = seen[0].body;
    expect(seen[0].url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(body.response_format).toEqual({ type: "json_object" });
    const parts = body.messages[1].content;
    expect(parts.filter((p: any) => p.type === "image_url").map((p: any) => p.image_url.url)).toEqual(spread(six, GROQ_MAX_IMAGES).map((f) => `data:image/jpeg;base64,${f.data}`));
    expect(parts.at(-1)).toEqual({ type: "text", text: "p-1540-groq-v" });
  });

  test("text goes to gpt-oss with low reasoning effort; Groq stands after Gemini's light models, before Kimi (credit)", async () => {
    e.GROQ_API_KEY = "gq-test";
    e.KIMI_API_KEY = "sk-or-v1-test";
    fake((s) => (isGroq(s.url) ? { text: '{"g":1}' } : { status: 500 }));
    const r = await llmText("s", "p-1540-groq-t", { models: ["gemini-3.5-flash-lite"], timeoutMs: 4_000 });
    expect(r).toEqual({ text: '{"g":1}', model: env.GROQ_TEXT_MODEL });
    expect(seen.map((s) => s.model)).toEqual(["gemini-3.5-flash-lite", env.GROQ_TEXT_MODEL]);
    expect(seen[1].body.reasoning_effort).toBe("low");
  });

  test("spread keeps the first and last frame and the order", () => {
    expect(spread([1, 2, 3, 4, 5, 6], 3)).toEqual([1, 4, 6]);
    expect(spread([1, 2], 3)).toEqual([1, 2]);
    expect(spread([1, 2, 3], 1)).toEqual([1]);
  });
});

describe("R1540 what counts as an answer", () => {
  test("jsonCheck: not JSON, not an object, or what valid refuses", () => {
    const c = jsonCheck((a) => (a.caption ? null : "no caption"));
    expect(c("nope")).toBe("not JSON");
    expect(c("42")).toBe("not a JSON object");
    expect(c('{"caption":""}')).toBe("no caption");
    expect(c('```json\n{"caption":"hi"}\n```')).toBeNull();
    expect(jsonCheck()('{"anything":1}')).toBeNull();
  });
  test("copyAnswer: some item has words; a bare array counts as items", () => {
    const c = jsonCheck(copyAnswer);
    expect(c('{"items":[{"platform":"instagram","caption":"","hashtags":""}]}')).toBe("no copy in it");
    expect(c('{"items":[]}')).toBe("no copy in it");
    expect(c('{"items":[{"platform":"youtube","title":"Day one"}]}')).toBeNull();
    expect(c('[{"platform":"x","caption":"hello there"}]')).toBeNull();
    expect(c('{"caption":"one bare item"}')).toBeNull();
  });
  test("videoAnswerProblem: no caption or a cut-off one is turned down; the old story shape still counts", async () => {
    const { videoAnswerProblem, CAPTION_MIN } = await import("@/lib/ai/video-caption");
    expect(videoAnswerProblem({ seen: "x" })).toBe("no caption");
    expect(videoAnswerProblem({ caption: "#tags #only" })).toBe("no caption");
    expect(videoAnswerProblem({ caption: "Ok" })).toBe("caption only 2 chars");
    expect(videoAnswerProblem({ story: "x".repeat(CAPTION_MIN) })).toBeNull();
  });
  test("a Pip edit has to bring back the words it was asked to change: hashtags alone are not a shorter YouTube title", async () => {
    const { askPlatformCopy } = await import("@/lib/ai/creative");
    fake((s) => (s.model === "gm-p1" ? { text: '{"hashtags":"#a #b","why":"tags"}' } : { text: '{"title":"Shorter title","description":"Short description.","hashtags":"#a","why":"cut it"}' }));
    const out = await askPlatformCopy("A day at the shop.", "youtube", "shorter", { title: "A much longer title than it needs to be", caption: "", description: "A long description.", hashtags: "" }, { models: ["gm-p1", "gm-p2"], timeoutMs: 4_000 });
    expect(out?.title).toBe("Shorter title");
    expect(warned.some((w) => w.includes("gemini:gm-p1 turned down: no title or description"))).toBe(true);
  });

  test("every caption writer passes its check into the race", () => {
    const creative = src("lib/ai/creative.ts");
    // R1541: copyAnswer now runs inside guardedCopy, with the cliche and grounding guard after it
    expect(creative).toContain("valid: guardedCopy");
    expect(creative).toContain("copyAnswer(a) ?? guardVerdict(");
    expect(creative).toContain('"no hooks"');
    expect(src("lib/ai/photo-caption.ts")).toContain('"no caption"');
    const adapt = src("lib/ai/adapt.ts");
    expect(adapt.match(/valid: guardedCopy/g)?.length).toBe(1);
    expect(adapt).toContain('{ why: "strayed from the post", soft: true }');
    // R1540 review: the streaming writers forget what they sent when another model starts over
    expect(creative.match(/onRestart: \(\) => \{/g)?.length).toBe(2);
    expect(adapt).toContain("sent.clear();\n          cored = false;");
    expect(src("lib/ai/video-caption.ts")).toContain("const bad = videoAnswerProblem(a);");
    expect(src("lib/ai/video-caption.ts")).toContain("const valid = videoVerdict(");
  });
});

describe("R1540 the route and the workspace", () => {
  test("a failed watch gives the allowance back, and the workspace retries a busy one once on its own", () => {
    const r = src("app/api/ai/video-caption/route.ts");
    expect(r).toContain("charged = await chargeAi(uid, \"ai\", now, undefined, \"captions\");");
    expect(r.indexOf("await refundAi(uid, charged, \"ai\", now);")).toBeLessThan(r.indexOf("[video-caption] no model watched the video:"));
    const w = src("components/create/CreateWorkspace.tsx");
    expect(w).toContain("const WATCH_RETRY_MS = 4000;");
    expect(w).toContain('.then((x) => (x.skipped === "busy" ? Promise.reject(BUSY) : x))');
    expect(w).toContain("if (ctrl.signal.aborted || !(e === BUSY || (e instanceof ApiError && e.status === 503))) throw e;");
  });
});
