/**
 * R1560 (12-21): Nemotron 3 Ultra was DEGRADED at NVIDIA, so every caption fell to Lightning, which made up facts the
 * story never had. Groq's gpt-oss-120b (faster, kept to the story) stood seventh in line and never wrote. These tests
 * pin the new order: for writing Groq stands right behind the main writer, pictures and fast calls keep the old order,
 * and Groq's busy-minute 429 (which mentions billing) is a blip, not ten minutes on the bench.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { env } from "@/lib/env";
import { BENCH_MS, freshStat, isHardFailure, keyOf, rank, recordFail, type ModelId } from "@/lib/ai/llm-core";
import { llmText, modelStats, resetModelStats } from "@/lib/ai/llm";

type Env = { GEMINI_API_KEY: string; KIMI_API_KEY: string; NVIDIA_API_KEY: string; GROQ_API_KEY: string };
const e = env as unknown as Env;
// R1622: no second NIM model by default; these tests are about the line-up with one.
(env as unknown as Record<string, string>).NVIDIA_BACKUP_MODEL = "qwen/qwen4-35b-a3b";
(env as unknown as Record<string, string>).NVIDIA_VISION_BACKUP_MODEL = "qwen/qwen4-35b-a3b";
const saved = { ...e };
const realFetch = globalThis.fetch;
const realWarn = console.warn;
let seen: string[] = [];

const DEGRADED = `{"status":400,"title":"Bad Request","detail":"Function id 'x': DEGRADED function cannot be invoked"}`;
const TPM =
  '{"error":{"message":"Rate limit reached for model `openai/gpt-oss-120b` in organization `org_x` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Used 5539, Requested 3327. Please try again in 6.495s. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing","type":"tokens","code":"rate_limit_exceeded"}}';
const RPD = TPM.replace("tokens per minute (TPM): Limit 8000, Used 5539, Requested 3327", "requests per day (RPD): Limit 100, Used 100, Requested 1").replace("6.495s", "14m24s");
const OK = '{"caption":"ok"}';
const isGroq = (u: string) => u.startsWith("https://api.groq.com/");

/** Every provider answers at once: an HTTP error, or one streamed piece of text. */
function fake(route: (model: string, url: string) => { status?: number; body?: string; text?: string }) {
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!["generativelanguage", "integrate.api.nvidia.com", "api.groq.com", "openrouter", "moonshot"].some((h) => u.includes(h))) return realFetch(url, init);
    const body = JSON.parse(String(init?.body ?? "{}"));
    const gem = u.includes("generativelanguage");
    const model = gem ? decodeURIComponent(u.split("/models/")[1].split(":")[0]) : String(body.model);
    seen.push(model);
    const r = route(model, u);
    if (r.status && r.status !== 200) return new Response(r.body ?? "busy", { status: r.status });
    const ev = gem ? { candidates: [{ content: { parts: [{ text: r.text ?? "" }] } }] } : { choices: [{ delta: { content: r.text ?? "" } }] };
    return new Response(`data: ${JSON.stringify(ev)}\n\ndata: [DONE]\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
}

beforeEach(() => {
  seen = [];
  resetModelStats();
  e.GEMINI_API_KEY = "g-test";
  e.KIMI_API_KEY = "sk-or-v1-test";
  e.NVIDIA_API_KEY = "nv-test";
  e.GROQ_API_KEY = "gq-test";
  console.warn = () => {};
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
  Object.assign(e, saved);
  resetModelStats();
});

describe("R1560 Groq writes before Lightning", () => {
  test("the 12-21 outage: Ultra DEGRADED, Groq writes next; Qwen 4 and Lightning are never asked", async () => {
    fake((m) => (m === env.NVIDIA_MODEL ? { status: 400, body: DEGRADED } : { text: OK }));
    const r = await llmText("s", "p-1560-a", { timeoutMs: 4_000 });
    expect(r).toEqual({ text: OK, model: env.GROQ_TEXT_MODEL });
    expect(seen).toEqual([env.NVIDIA_MODEL, env.GROQ_TEXT_MODEL]);
  });

  test("the main writer still goes first when it works", async () => {
    fake(() => ({ text: OK }));
    const r = await llmText("s", "p-1560-b", { timeoutMs: 4_000 });
    expect(r?.model).toBe(env.NVIDIA_MODEL);
    expect(seen).toEqual([env.NVIDIA_MODEL]);
  });

  test("once the main writer is benched, Groq is asked first", async () => {
    fake((m) => (m === env.NVIDIA_MODEL ? { status: 400, body: DEGRADED } : { text: OK }));
    await llmText("s", "p-1560-c1", { timeoutMs: 4_000 });
    seen = [];
    const r = await llmText("s", "p-1560-c2", { timeoutMs: 4_000 });
    expect(r?.model).toBe(env.GROQ_TEXT_MODEL);
    expect(seen).toEqual([env.GROQ_TEXT_MODEL]);
  });

  test("when Groq fails the call goes on in the old order: Qwen 4, then Lightning", async () => {
    fake((m) => (m === env.NVIDIA_FAST_MODEL ? { text: OK } : { status: 500 }));
    const r = await llmText("s", "p-1560-d", { timeoutMs: 4_000 });
    expect(r?.model).toBe(env.NVIDIA_FAST_MODEL);
    expect(seen).toEqual([env.NVIDIA_MODEL, env.GROQ_TEXT_MODEL, env.NVIDIA_BACKUP_MODEL, env.NVIDIA_FAST_MODEL]);
  });

  test("a busy minute at Groq (429 TPM) is a blip: the next call asks Groq again", async () => {
    fake((m, u) => (m === env.NVIDIA_MODEL ? { status: 400, body: DEGRADED } : isGroq(u) ? { status: 429, body: TPM } : { text: OK }));
    const r = await llmText("s", "p-1560-e1", { timeoutMs: 4_000 });
    expect(r?.model).toBe(env.NVIDIA_BACKUP_MODEL);
    expect(modelStats()[`groq:${env.GROQ_TEXT_MODEL}`].benchedUntil).toBe(0);
    seen = [];
    await llmText("s", "p-1560-e2", { timeoutMs: 4_000 });
    expect(seen[0]).toBe(env.GROQ_TEXT_MODEL);
  });

  test("Groq's daily cap (429 RPD) benches it: the next call skips it", async () => {
    fake((m, u) => (m === env.NVIDIA_MODEL ? { status: 400, body: DEGRADED } : isGroq(u) ? { status: 429, body: RPD } : { text: OK }));
    await llmText("s", "p-1560-f1", { timeoutMs: 4_000 });
    expect(modelStats()[`groq:${env.GROQ_TEXT_MODEL}`].benchedUntil).toBeGreaterThan(Date.now());
    seen = [];
    const r = await llmText("s", "p-1560-f2", { timeoutMs: 4_000 });
    expect(r?.model).toBe(env.NVIDIA_BACKUP_MODEL);
    expect(seen).toEqual([env.NVIDIA_BACKUP_MODEL]);
  });

  test("pictures keep Groq behind Gemini's light model", async () => {
    fake((m) => (m === "gemini-flash-lite-latest" ? { text: '{"seen":"ok"}' } : { status: 500 }));
    const r = await llmText("s", "p-1560-g", { timeoutMs: 4_000, images: [{ mime: "image/jpeg", data: "AA==" }], models: ["gemini-flash-lite-latest"] });
    expect(r?.model).toBe("gemini-flash-lite-latest");
    expect(seen).toEqual([env.NVIDIA_VISION_MODEL, env.NVIDIA_VISION_BACKUP_MODEL, "gemini-flash-lite-latest"]);
  });

  test("fast calls keep the speed order: Groq does not jump ahead of Gemini's light models", async () => {
    fake((m) => (m === "gemini-flash-lite-latest" ? { text: OK } : { status: 500 }));
    const r = await llmText("s", "p-1560-h", { timeoutMs: 4_000, fast: true, models: ["gemini-flash-lite-latest", "gemini-3.5-flash-lite"] });
    expect(r?.model).toBe("gemini-flash-lite-latest");
    expect(seen).toEqual([env.NVIDIA_FAST_MODEL, "gemini-flash-lite-latest"]);
  });

  test("the blog writer (NVIDIA and Kimi only) never reaches Groq", async () => {
    fake((m) => (m === env.NVIDIA_FAST_MODEL ? { text: OK } : { status: 500 }));
    await llmText("s", "p-1560-i", { timeoutMs: 4_000, providers: ["nvidia", "kimi"] });
    expect(seen).not.toContain(env.GROQ_TEXT_MODEL);
  });
});

describe("R1560 router core", () => {
  test("Groq's per-minute 429 is not hard; its daily cap and real credit trouble still are", () => {
    expect(isHardFailure(429, TPM)).toBe(false);
    expect(isHardFailure(429, TPM.replace("tokens per minute (TPM)", "requests per minute (RPM)"))).toBe(false);
    expect(isHardFailure(429, RPD)).toBe(true);
    expect(isHardFailure(429, "account suspended due to insufficient balance")).toBe(true);
    expect(isHardFailure(429, "Too many requests, slow down")).toBe(false);
  });

  test("rank: a prefer test keeps the listed order of every model it picks; benched ones drop to the end", () => {
    const ultra: ModelId = { provider: "nvidia", model: "nvidia/nemotron-3-ultra-550b-a55b" };
    const groq: ModelId = { provider: "groq", model: "openai/gpt-oss-120b" };
    const fast: ModelId = { provider: "nvidia", model: "nvidia/nemotron-3.5-lightning-30b-a3b" };
    const lite: ModelId = { provider: "gemini", model: "gemini-flash-lite-latest" };
    const lead = (m: ModelId) => m.provider !== "gemini";
    expect(rank([ultra, groq, fast, lite], new Map(), 0, lead)).toEqual([ultra, groq, fast, lite]);
    const stats = new Map([[keyOf(ultra), recordFail(freshStat(ultra), 0, true)]]);
    expect(rank([ultra, groq, fast, lite], stats, 1_000, lead)).toEqual([groq, fast, lite, ultra]);
    expect(rank([ultra, groq, fast, lite], stats, BENCH_MS + 1, lead)).toEqual([ultra, groq, fast, lite]);
    // the old provider form still works
    expect(rank([lite, groq, ultra], new Map(), 0, "nvidia")).toEqual([ultra, lite, groq]);
  });
});
