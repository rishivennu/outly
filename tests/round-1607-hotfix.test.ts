/**
 * R1607b: a live Telugu reel still came out English. The hotword prompt flipped Whisper into translating, a cached
 * translation was read as what was said, and the watch's hint and verdict disagreed. Made-up text; no network.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";

process.env.GROQ_API_KEY = "test";

let env: typeof import("../lib/env").env;
let transcribe: typeof import("../lib/ai/transcribe");
let core: typeof import("../lib/captions/multilingual-core");
let vc: typeof import("../lib/ai/video-caption");
let ml: typeof import("../lib/captions/multilingual");
let llmCore: typeof import("../lib/ai/llm-core");

const realFetch = globalThis.fetch;
const realWarn = console.warn;
let saved: { groq: string; gemini: string };

const TE = "ఆదివారం మా వీధిలో జాతర జరిగింది, సాయంత్రానికి మిఠాయిలు అన్నీ అయిపోయాయి";
const EN = "On Sunday the whole street came out for the fair and the sweets were gone by evening.";
const TL = "Aadivaram maa veedhilo jaatara jarigindi, sayantraniki sweets anni ayipoyayi ra, chala baga jarigindi";

beforeAll(async () => {
  ({ env } = await import("../lib/env"));
  saved = { groq: env.GROQ_API_KEY, gemini: env.GEMINI_API_KEY };
  (env as { GROQ_API_KEY: string }).GROQ_API_KEY = "test";
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = "";
  transcribe = await import("../lib/ai/transcribe");
  core = await import("../lib/captions/multilingual-core");
  vc = await import("../lib/ai/video-caption");
  ml = await import("../lib/captions/multilingual");
  llmCore = await import("../lib/ai/llm-core");
  console.warn = () => {};
}, 60_000);
afterEach(() => {
  globalThis.fetch = realFetch;
  transcribe.resetWhisperBench();
  transcribe.resetRunNames();
});
afterAll(() => {
  (env as { GROQ_API_KEY: string }).GROQ_API_KEY = saved.groq;
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = saved.gemini;
  console.warn = realWarn;
});

describe("A: the hotword prompt only for English-letter languages", () => {
  test("omitted for te, ta, hi and an unknown language; kept for en and es", () => {
    for (const l of ["te", "ta", "hi", "te-Latn", ""]) expect(transcribe.hotwordsFit(l)).toBe(false);
    for (const l of ["en", "es", "en-IN"]) expect(transcribe.hotwordsFit(l)).toBe(true);
  });
  test("turbo with language=te gets no prompt", async () => {
    const forms: { model: string; language: string | null; prompt: string | null }[] = [];
    globalThis.fetch = (async (_u: string | URL, init?: RequestInit) => {
      const f = init?.body as FormData;
      forms.push({ model: String(f.get("model")), language: (f.get("language") as string | null) ?? null, prompt: (f.get("prompt") as string | null) ?? null });
      return Response.json({ language: "Telugu", text: TE, segments: [{ start: 0, end: 30, avg_logprob: -0.15 }], words: TE.split(" ").map((word, i) => ({ word, start: i, end: i + 0.8 })) });
    }) as typeof fetch;
    await transcribe.transcribeWav(new ArrayBuffer(64), 0, 30, { lang: "te" });
    expect(forms).toHaveLength(1);
    expect(forms[0]!.language).toBe("te");
    expect(forms[0]!.prompt).toBeNull();
  });
});

describe("B: a cached translation is not what was said", () => {
  const det = (language: string, script: "native" | "latin" = "native", origin: "creator" | "probe" = "probe") => ({ language, confidence: 0.9, status: "ok" as const, mixed: [], script, words: 12, origin });
  test("heardFor drops English letters for Telugu, keeps the rest", () => {
    expect(core.heardFor("te", EN)).toBe("");
    expect(core.heardFor("te", TE)).toBe(TE);
    expect(core.heardFor("te-Latn", TL)).toBe(TL);
    expect(core.heardFor("en", EN)).toBe(EN);
    expect(core.heardFor("", EN)).toBe(EN);
  });
  test("a stale entry reads with no words and asks to be heard again, once", () => {
    const entry = (l: object) => ml.languageEntry(JSON.stringify({ language: l }));
    const stale = entry({ det: det("te", "native", "creator"), heard: EN, at: "x", corrected: true })!;
    expect(stale.heard).toBe("");
    expect(stale.stale).toBe(true);
    expect(stale.det.language).toBe("te");
    expect(entry({ det: det("te"), heard: TE, at: "x" })!.stale).toBeUndefined();
    expect(entry({ det: det("te", "latin"), heard: TL, at: "x" })).toMatchObject({ heard: TL });
    expect(entry({ det: det("en"), heard: EN, at: "x" })).toMatchObject({ heard: EN });
    const again = entry({ det: det("te"), heard: EN, at: "x", reheard: true })!;
    expect(again.heard).toBe("");
    expect(again.stale).toBeUndefined();
  });
  test("the writers never see the translation", () => {
    const p = ml.versionsPrompt({ languages: ["te", "en"], sources: { transcript: core.heardFor("te", EN), story: TE } } as never, ["en"]);
    expect(p).not.toContain(EN);
  });
});

describe("C + D: the watch asks for the script it checks, and never ships the wrong language", () => {
  test("Telugu with an English-letter transcript still asks for Telugu script", () => {
    expect(vc.languageHint("te", EN)).toContain("in Telugu script");
    expect(vc.languageHint("te", EN)).not.toContain("the script the transcript uses");
    expect(vc.languageHint("te-Latn", TL)).toContain("plain English letters");
    expect(vc.languageHint("es", "hola")).not.toContain("script");
    expect(vc.captionLanguageProblem(EN, "te")).not.toBeNull();
  });
  test("a wrong-language caption is turned down and never kept as the last resort", () => {
    const v = llmCore.verdictOf(vc.videoVerdict(TE, undefined, undefined, "te")({ caption: EN, hashtags: "" }));
    expect(v).toMatchObject({ soft: true, keep: false });
    expect(llmCore.verdictOf(vc.videoVerdict(TE, undefined, undefined, "te")({ caption: `${TE}. మీరూ వచ్చేయండి!`, hashtags: "" }))?.why ?? "").not.toContain("script");
  });
  test("a tip that fits any video is turned down hard", () => {
    expect(vc.tipOpener("Stop scattered party splitting, here's why.\nKeeping track helps.")).toBe(true);
    expect(vc.tipOpener("Stop guessing, heres how we fixed it")).toBe(true);
    expect(vc.tipOpener("The sweets ran out by six.\nStop by next Sunday, here's why it's worth it.")).toBe(false);
    const v = llmCore.verdictOf(vc.videoVerdict(null, undefined, undefined, null)({ caption: "Stop splitting the bill the hard way, here's why.\nIt saves everyone a headache.", hashtags: "" }));
    expect(v).toMatchObject({ soft: true, keep: false });
  });
});

describe("E: Tenglish from a Telugu main", () => {
  test("Telugu in English letters about this clip passes the Tenglish check", () => {
    expect(core.versionProblem("te-Latn", TL)).toBeNull();
    expect(core.versionProblem("te-Latn", EN)).not.toBeNull();
  });
});
