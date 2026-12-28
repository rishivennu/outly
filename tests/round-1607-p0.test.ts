/**
 * R1607 P0 (a live Telugu reel came out "Detected: English" with an English caption). Engine answers here have the shape
 * Groq gave for a Telugu reel (whisper-large-v3-turbo vs whisper-large-v3, verbose_json, temperature 0: language names
 * and logprobs); the words are made up, and nothing reaches the network.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";

process.env.GROQ_API_KEY = "test";

let env: typeof import("../lib/env").env;
let transcribe: typeof import("../lib/ai/transcribe");
let core: typeof import("../lib/captions/multilingual-core");
let vc: typeof import("../lib/ai/video-caption");

const realFetch = globalThis.fetch;
const realWarn = console.warn;
const realInfo = console.info;
let saved: { groq: string; gemini: string };

/** turbo, no language: named "Tamil" and wrote an English translation, avg_logprob about -0.75 per segment. */
const TURBO_TEXT = "On Sunday the whole street came out for the fair, and the sweet stalls were empty well before the evening lights.";
const TURBO = {
  language: "Tamil",
  text: TURBO_TEXT,
  segments: [
    { start: 0, end: 1.4, avg_logprob: -0.75 },
    { start: 1.4, end: 15.24, avg_logprob: -0.75 },
    { start: 27.6, end: 30, avg_logprob: -0.83 },
  ],
  words: TURBO_TEXT.split(" ").map((word, i) => ({ word, start: 0.4 + i, end: 0.9 + i })),
};
/** large-v3, no language: "Telugu", one segment at -0.11 (its words stop after a few seconds, so it only names it). */
const LARGE = { language: "Telugu", text: "ఆదివారం మా వీధిలో జాతర", segments: [{ start: 0, end: 30, avg_logprob: -0.11 }] };
/** turbo with language=te: Telugu script, the whole 30 s. */
const TE_TEXT = "ఆదివారం మా వీధిలో జాతర జరిగింది, సాయంత్రానికి మిఠాయిలు అన్నీ అయిపోయాయి, అందరూ సంతోషంగా ఇంటికి వెళ్ళారు";
const TURBO_TE = { language: "Telugu", text: TE_TEXT, segments: [{ start: 0, end: 30, avg_logprob: -0.18 }], words: TE_TEXT.split(" ").map((word, i) => ({ word, start: 0.2 + i * 2, end: 1.8 + i * 2 })) };

type Sent = { model: string; language: string | null };
let sent: Sent[] = [];
function stub(answer: (s: Sent) => unknown) {
  sent = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    if (!String(url).includes("api.groq.com")) throw new Error(`unexpected fetch ${url}`);
    const f = init?.body as FormData;
    const s = { model: String(f.get("model")), language: (f.get("language") as string | null) ?? null };
    sent.push(s);
    return Response.json(answer(s));
  }) as typeof fetch;
}

beforeAll(async () => {
  ({ env } = await import("../lib/env"));
  saved = { groq: env.GROQ_API_KEY, gemini: env.GEMINI_API_KEY };
  (env as { GROQ_API_KEY: string }).GROQ_API_KEY = "test";
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = "";
  transcribe = await import("../lib/ai/transcribe");
  core = await import("../lib/captions/multilingual-core");
  vc = await import("../lib/ai/video-caption");
  console.warn = () => {};
  console.info = () => {};
}, 60_000);
afterEach(() => {
  globalThis.fetch = realFetch;
  transcribe.resetWhisperBench();
});
afterAll(() => {
  (env as { GROQ_API_KEY: string }).GROQ_API_KEY = saved.groq;
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = saved.gemini;
  console.warn = realWarn;
  console.info = realInfo;
});

const wav = new ArrayBuffer(64);

describe("P0-1 language ID", () => {
  test("Whisper's names map to codes, with a duration-weighted logprob", () => {
    expect(transcribe.readIdentify(LARGE)).toEqual({ language: "te", logprob: -0.11 });
    const t = transcribe.readIdentify(TURBO);
    expect(t.language).toBe("ta");
    expect(t.logprob!).toBeLessThan(-0.5);
    expect(transcribe.readIdentify({ language: "english" }).language).toBe("en");
    expect(transcribe.meanLogprob(undefined)).toBeUndefined();
  });

  test("no language given: large-v3 names it, then turbo transcribes in it", async () => {
    stub((s) => (s.model === "whisper-large-v3" ? LARGE : s.language === "te" ? TURBO_TE : TURBO));
    const t = await transcribe.transcribeWav(wav, 0, 30, {});
    expect(sent).toEqual([
      { model: "whisper-large-v3", language: null },
      { model: "whisper-large-v3-turbo", language: "te" },
    ]);
    expect(t.language).toBe("te");
    expect(t.logprob).toBe(-0.11);
    const det = core.detectLanguage([{ text: t.cues.map((c) => c.text).join(" "), language: t.language, origin: "probe", logprob: t.logprob }]);
    expect(det.language).toBe("te");
    expect(det.status).toBe("ok");
  });

  test("a creator's language skips the naming call", async () => {
    stub(() => TURBO_TE);
    await transcribe.transcribeWav(wav, 0, 30, { lang: "te" });
    expect(sent).toEqual([{ model: "whisper-large-v3-turbo", language: "te" }]);
  });

  test("naming failed: turbo's own guess is used, and judged unsure", async () => {
    sent = [];
    globalThis.fetch = (async (_u: string | URL, init?: RequestInit) => {
      const f = init?.body as FormData;
      sent.push({ model: String(f.get("model")), language: (f.get("language") as string | null) ?? null });
      return f.get("model") === "whisper-large-v3" ? new Response("no", { status: 400 }) : Response.json(TURBO);
    }) as typeof fetch;
    const t = await transcribe.transcribeWav(wav, 0, 30, {});
    expect(sent.map((s) => s.model)).toEqual(["whisper-large-v3", "whisper-large-v3-turbo"]);
    expect(t.language).toBe("ta");
    const det = core.detectLanguage([{ text: TURBO_TEXT, language: t.language, origin: "probe", logprob: t.logprob }]);
    expect(det.status).toBe("uncertain");
    expect(det.confidence).toBeLessThanOrEqual(0.5);
  });

  test("a 429 on the naming call benches Groq, so the same audio is not sent again", async () => {
    stub(() => ({}));
    globalThis.fetch = (async (_u: string | URL, init?: RequestInit) => {
      const f = init?.body as FormData;
      sent.push({ model: String(f.get("model")), language: null });
      return new Response("slow down", { status: 429, headers: { "retry-after": "5" } });
    }) as typeof fetch;
    const err = await transcribe.transcribeWav(wav, 0, 30, {}).catch((e) => e);
    expect(err.status).toBe(429);
    expect(sent.map((s) => s.model)).toEqual(["whisper-large-v3"]);
    expect(transcribe.whisperBenched()).toBe(true);
  });

  test("an unsure name is reported but never forced on turbo", async () => {
    stub((s) => (s.model === "whisper-large-v3" ? { ...LARGE, segments: [{ start: 0, end: 30, avg_logprob: -0.9 }] } : TURBO));
    const t = await transcribe.transcribeWav(wav, 0, 30, {});
    expect(sent[1]).toEqual({ model: "whisper-large-v3-turbo", language: null });
    expect(t.language).toBe("te");
    expect(t.logprob).toBe(-0.9);
  });

  test("M3: a run names the language once; its later parts reuse it, and parts sent at once share one naming call", async () => {
    transcribe.resetRunNames();
    stub((s) => (s.model === "whisper-large-v3" ? LARGE : s.language === "te" ? TURBO_TE : TURBO));
    await Promise.all([transcribe.transcribeWav(wav, 0, 30, { runKey: "u|r|run-a" }), transcribe.transcribeWav(wav, 30, 30, { runKey: "u|r|run-a" })]);
    await transcribe.transcribeWav(wav, 60, 30, { runKey: "u|r|run-a" });
    expect(sent.filter((s) => s.model === "whisper-large-v3")).toHaveLength(1);
    expect(sent.filter((s) => s.model === "whisper-large-v3-turbo").map((s) => s.language)).toEqual(["te", "te", "te"]);
    expect(transcribe.runLanguage("u|r|run-a")).toBe("te");
    // Another run is named on its own.
    await transcribe.transcribeWav(wav, 0, 30, { runKey: "u|r|run-b" });
    expect(sent.filter((s) => s.model === "whisper-large-v3")).toHaveLength(2);
  });

  test("LD1: a part waiting on the run's naming call stops at its own cancel", async () => {
    transcribe.resetRunNames();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    sent = [];
    globalThis.fetch = (async (_u: string | URL, init?: RequestInit) => {
      const f = init?.body as FormData;
      sent.push({ model: String(f.get("model")), language: (f.get("language") as string | null) ?? null });
      if (f.get("model") === "whisper-large-v3") await gate;
      return Response.json(f.get("model") === "whisper-large-v3" ? LARGE : TURBO_TE);
    }) as typeof fetch;
    const first = transcribe.transcribeWav(wav, 0, 30, { runKey: "u|r|run-d" });
    await new Promise((r) => setTimeout(r, 5));
    const ctl = new AbortController();
    const second = transcribe.transcribeWav(wav, 30, 30, { runKey: "u|r|run-d", signal: ctl.signal }).catch((e) => e);
    await new Promise((r) => setTimeout(r, 5));
    ctl.abort();
    const err = await second;
    expect((err as Error).name).toBe("AbortError");
    release();
    await first;
    expect(sent.filter((s) => s.model === "whisper-large-v3")).toHaveLength(1);
  });

  test("M3: an unsure run is asked at most three times", async () => {
    transcribe.resetRunNames();
    stub((s) => (s.model === "whisper-large-v3" ? { ...LARGE, segments: [{ start: 0, end: 30, avg_logprob: -0.9 }] } : TURBO));
    for (let i = 0; i < 5; i++) await transcribe.transcribeWav(wav, i * 30, 30, { runKey: "u|r|run-c" });
    expect(sent.filter((s) => s.model === "whisper-large-v3")).toHaveLength(3);
    expect(transcribe.runLanguage("u|r|run-c")).toBe("");
  });

  test("engine label vs script: Tamil on English words is a translation, never sure", () => {
    const det = core.detectLanguage([{ text: TURBO_TEXT, language: "ta", origin: "probe" }]);
    expect(det.status).toBe("uncertain");
    expect(det.confidence).toBeLessThan(core.CONFIDENT);
  });

  test("a low logprob is never 'ok, confidence 1', even when the engine said English", () => {
    const det = core.detectLanguage([{ text: TURBO_TEXT, language: "en", origin: "probe", logprob: -0.78 }]);
    expect(det.status).toBe("uncertain");
    expect(det.confidence).toBeLessThanOrEqual(0.5);
  });

  test("real English and real Hinglish stay as they were", () => {
    const en = core.detectLanguage([{ text: "I tried three coffee shops in one day and this one won by a mile", language: "en", origin: "probe", logprob: -0.2 }]);
    expect(en).toMatchObject({ language: "en", status: "ok" });
    const hi = core.detectLanguage([{ text: "yaar ye wala cafe toh ekdum mast hai bhai dekho", language: "hi", origin: "probe" }]);
    expect(hi).toMatchObject({ language: "hi", script: "latin" });
    const tg = core.detectLanguage([{ text: "ee party ki manam andaram vellali ra chala bagundi", language: "te", origin: "probe" }]);
    expect(tg).toMatchObject({ language: "te", script: "latin", status: "ok" });
  });

  test("looksEnglish reads plain English only", () => {
    expect(core.looksEnglish(TURBO_TEXT)).toBe(true);
    expect(core.looksEnglish("ee party ki manam andaram vellali ra")).toBe(false);
  });
});

describe("P0-2 the watch gets the speech and the language", () => {
  const ok = (language: string, origin: "probe" | "text" = "probe") => ({ language, confidence: 0.9, status: "ok" as const, mixed: [], script: "native" as const, words: 20, origin });
  test("speechOf: the pick, else a sure heard detection, never a guess from the caption's own text", () => {
    expect(core.speechOf(null, ok("te"), "  heard  words ")).toEqual({ heard: "heard words", language: "te" });
    expect(core.speechOf({ pick: "te-Latn", det: ok("te") }, null, "")).toEqual({ heard: "", language: "te-Latn" });
    expect(core.speechOf(null, { ...ok("te"), status: "uncertain" }, "x").language).toBe("");
    expect(core.speechOf({ det: ok("en", "text") }, null, "").language).toBe("");
    expect(core.speechOf(null, { ...ok("te"), script: "latin" }, "").language).toBe("te-Latn");
  });

  test("the prompt asks for Telugu script, or Tenglish in English letters, with or without a transcript", () => {
    const te = vc.videoPrompt(4, null, 82, "te");
    expect(te).toContain("write the caption in Telugu, in Telugu script");
    expect(vc.videoPrompt(4, TE_TEXT, 82, "te")).toContain(TE_TEXT);
    expect(vc.videoPrompt(4, TE_TEXT, 82, "te")).toContain("Never write it as an English caption");
    const tl = vc.videoPrompt(4, TE_TEXT, 82, "te-Latn");
    expect(tl).toContain("write the caption in Tenglish, Telugu words written in plain English letters");
    expect(vc.videoPrompt(4, null, 82, "en")).not.toContain("The speaker talks");
  });

  test("an English caption for Telugu is turned down: the next model is asked, and it is never used after all (R1607b)", () => {
    const valid = vc.videoVerdict(TE_TEXT, undefined, undefined, "te");
    const en = valid({ caption: "The street fair ran out of sweets by evening and nobody minded. Tag the friend who ate the most.", hashtags: "" });
    expect(en).toMatchObject({ soft: true });
    expect((en as { keep?: boolean }).keep).toBeFalsy();
    expect(String((en as { why: string }).why)).toContain("Telugu script");
    expect(vc.captionLanguageProblem("మా వీధి జాతరలో సాయంత్రానికి మిఠాయిలు అయిపోయాయి. ఒక్కొక్కరు 40 రూపాయలు ఇచ్చారు", "te")).toBeNull();
    expect(vc.captionLanguageProblem("Any caption at all in English", "en")).toBeNull();
  });
});

describe("P0-3 mismatch guard", () => {
  test("an English main caption is not the Telugu or Tenglish caption", () => {
    const en = "Planning a street fair on a small budget, here's how. A clear list keeps everyone on the same page.";
    expect(core.mainMismatch("te", en)).toBe(true);
    expect(core.mainMismatch("te-Latn", en)).toBe(true);
    expect(core.mainMismatch("te", "మా వీధి జాతరకి అందరూ వచ్చారు, మిఠాయిలు అన్నీ అయిపోయాయి")).toBe(false);
    expect(core.mainMismatch("te-Latn", "maa veedhi jaatara ki andaru vacharu ra, sweets anni ayipoyayi")).toBe(false);
    expect(core.mainMismatch("en", "మా వీధి జాతర")).toBe(false);
    expect(core.mainMismatch("te", "")).toBe(false);
  });
});

describe("P0-5 caption quality", () => {
  test("with a transcript the caption must tell this story, in sentence case", () => {
    const p = vc.videoPrompt(4, TE_TEXT, 82, "te");
    expect(p).toContain("the caption tells THIS video's story");
    expect(p).toContain("the names, the twist and the numbers or money said");
    expect(p).toContain("capital letters");
  });
});
