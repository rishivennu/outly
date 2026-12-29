/** R1622: captions in Telugu, Tenglish and English come back again: good versions are kept, real Tenglish passes, the label stays out. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { env } from "../lib/env";
import { affordable } from "../lib/ai/llm-core";
import { resetModelStats } from "../lib/ai/llm";
import { factsBlock, factsOf, groundingProblem, numbersOf } from "../lib/ai/grounding-core";
import { copiesSpeech } from "../lib/ai/natural-voice";
import { cleanSample } from "../lib/ai/voice-core";
import { videoVerdict } from "../lib/ai/video-caption";
import { generateVersions, mergedProblem, spokenIn, TENGLISH_RULE, versionsPrompt } from "../lib/captions/multilingual";
import { combine, readsAsEnglish, sourceFor, versionProblem, strayTenglish } from "../lib/captions/multilingual-core";
import { clicheHits } from "../lib/ai/cliche-core";
import { aiSparesOnly } from "../lib/health/checks";
import { copyFor } from "../lib/captions/post-captions-core";

const HEARD = "ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది. రాత్రి పదకొండు గంటలకి అందరూ వచ్చారు. మీరు కూడా రండి.";
const TE = "మా ఊరి పండుగకి రాత్రి 11 గంటలకి ఊరంతా వచ్చేసింది, నిద్ర ఎవరికీ లేదు!";
const EN = "Our village festival got going at 11 at night and the whole village still showed up.";
const TL = "maa oori panduga ante anthe, 11 ayina evaru intiki vellaledu";
const FAKE_TL = "village festival started late at night and the whole village showed up anyway";

describe("Tenglish or English", () => {
  test.each([
    "januvari raatri shop start chesadu, street end lo bus stop",
    "raatri shop start chesi, udayam nalugu friends ki parcel vachindi",
    "friday madhyanam mugguru garden lo vanta tinnamu, uncle umbrella tho inside vachadu",
    "march 3rd morning 6 ki lechina ravi, 12 thousand kharchu ayyindi",
    TL,
  ])("real Tenglish passes: %s", (t) => {
    expect(readsAsEnglish(t)).toBe(false);
    expect(versionProblem("te-Latn", t)).toBeNull();
  });
  test.each([
    "october midnight team ran state competition. parcel notice popped up on phone. have you seen this kind of slip?",
    "Three of us cooked on a Friday and the uncle walked in with a wet umbrella",
    "my friend from Honolulu speaks Hindi, madam, and we ate a mango at the end",
    FAKE_TL,
    EN,
  ])("English is still turned down: %s", (t) => expect(versionProblem("te-Latn", t)).toContain("reads as English"));
});

describe("unlock", () => {
  test("a real door is not the cliche, a potential is", () => {
    expect(clicheHits("uncle unlocked the front door at 11")).toEqual([]);
    expect(clicheHits("Unlock your potential")).toContain("unlock");
  });
});

describe("the English version", () => {
  test("Tenglish handed in as English is turned down, real English is not", () => {
    expect(versionProblem("en", "friday raatri shop open chesi morning kalla parcel vachindi antey nammandi")).toContain("Tenglish");
    for (const t of [EN, FAKE_TL, "Balayya fans in Tamilnadu, Friday night festival, full village dance, zero sleep"]) expect([t, versionProblem("en", t)]).toEqual([t, null]);
  });
});

describe("Telugu numbers", () => {
  test("11 to 19 and 31 are read in any form the word takes", () => {
    expect(numbersOf("రాత్రి పదకొండికి వచ్చాడు", true)).toContain("11");
    expect(numbersOf("రాత్రి పదకుండు గంటలకి", true)).toContain("11");
    expect(numbersOf("పన్నెండింటికి మొదలైంది", true)).toContain("12");
    expect(numbersOf("పదిహేను మంది వచ్చారు", true)).toContain("15");
    expect(numbersOf("ముప్పై ఒకటి రాత్రి", true)).toContain("31");
    expect(numbersOf("raatri padakondu ki vachadu", true)).toContain("11");
    expect(numbersOf("ఉదయం ఐదు గంటలకి", true)).toContain("5");
  });
  test("everyday words are still not numbers", () => {
    expect(numbersOf("ఒక రోజు నేను వెళ్ళాను", true)).toEqual([]);
    expect(numbersOf("padam bagundi, pani ayyindi, what do you do", true)).toEqual([]);
  });
  test("23 with a thousands word after it is 23000, glued to the rupees or not", () => {
    for (const t of ["ఖర్చు 23 వేలు", "ఖర్చు 23 వేలరూపాయలు", "kharchu 23 velu", "खर्च 23 हजार"]) expect(numbersOf(t, true)).toContain("23000");
    expect(groundingProblem(["spent 23k at the festival in our village"], ["మా ఊరి పండుగకి 23 వేలరూపాయలు ఖర్చు అయింది festival village"])).toBeNull();
    expect(numbersOf("23 మంది వచ్చారు", true)).not.toContain("23000");
  });
  test("a right 11 is not an invented number, and a wrong one still is", () => {
    expect(groundingProblem([TE], [HEARD])).toBeNull();
    expect(groundingProblem([TE.replace("11", "9")], [HEARD])).toContain("invented number 9");
  });
  test("Indian speech with no number found is never told it has none", () => {
    expect(factsBlock(factsOf(["మా ఊరి పండుగ చాలా బాగా జరిగింది అందరూ వచ్చారు"]))).toContain("only ones really said");
    expect(factsBlock(factsOf(["our village festival went well and everyone came home happy"]))).toContain("It has no numbers");
  });
});

describe("what never goes in a caption", () => {
  const long = "మా ఊరిలో పండుగ మొదలు అయింది అందరూ పొద్దున్నే లేచి గుడి దగ్గర చేరారు పిల్లలు ఆడుకున్నారు పెద్దవాళ్ళు వంట చేశారు సాయంత్రం డాన్స్ పోటీ జరిగింది మా టీమ్ గెలిచింది రాత్రి అందరం కలిసి తిన్నాం";
  test("the transcript copied out is turned down; a short line or fresh words are fine", () => {
    expect(copiesSpeech(long, long)).toBe(true);
    expect(copiesSpeech("మా ఊరిలో పండుగ మొదలు అయింది అందరూ వచ్చారు", long)).toBe(false);
    expect(copiesSpeech(TE, HEARD)).toBe(false);
    expect(videoVerdict(long, undefined, undefined, "te")({ caption: long })).toEqual({ why: "the transcript copied out", soft: true });
  });
  test("no example sentence for a model to copy", () => {
    expect(TENGLISH_RULE).not.toContain("ninna raatri chala late");
  });
  test("the Hashtags label stays out of combined and single captions, and out of voice samples", () => {
    const story = `${TE}\n\nHashtags: #village #festival`;
    const vs = [{ lang: "te", text: TE, tags: "" }, { lang: "te-Latn", text: TL, tags: "#panduga" }];
    const s = sourceFor("instagram", "combined", vs, { text: story, lang: "te" });
    expect(s.combined?.text).toBe(combine([{ lang: "te", text: TE }, { lang: "te-Latn", text: TL }], "instagram").text);
    expect(s.combined?.text).not.toMatch(/hashtags/i);
    expect(s.combined?.tags).toContain("#village");
    const one = copyFor("instagram", [{ lang: "te", text: story }], null, "original");
    expect(one?.caption).toBe(TE);
    expect(one?.hashtags).toContain("#village");
    expect(cleanSample(`${TE}\nHashtags: #a #b`)).toBe(TE);
  });
});

test("the prompt names the language really spoken, not the first one asked for", () => {
  expect(spokenIn("en", HEARD)).toBe("te");
  expect(spokenIn("te-Latn", HEARD)).toBe("te-Latn");
  expect(spokenIn("en", "we went to the market today and it was fun")).toBe("en");
  expect(versionsPrompt({ languages: ["en", "te"], sources: { transcript: HEARD } }, ["en", "te"])).toContain("The video is in Telugu.");
});

test("a low OpenRouter balance: what it still pays for, when that is enough for a caption", () => {
  const said = "This request requires more credits. You requested up to 4096 tokens, but can only afford 1885.";
  expect(affordable(402, said)).toBe(1790);
  expect(affordable(402, said.replace("1885", "300"))).toBeNull();
  expect(affordable(429, said)).toBeNull();
});

describe("letters that slipped in from another script", () => {
  test("a word in two Indian scripts is turned down", () => {
    expect(versionProblem("te", "\u0c2e\u0c3e \u0c0a\u0c30\u0c3f \u0c1a\u0c46\u0c30\u0c41\u0c35\u0c41 \u0d15\u0d33\u0c4d\u0c33\u0c40 \u0c0e\u0c02\u0c24 \u0c05\u0c02\u0c26\u0c02\u0c17\u0c3e \u0c09\u0c02\u0c26\u0c4b!")).toContain("two scripts");
    expect(versionProblem("te", `${TE} \u0c30\u0c35\u0c3funus`)).toContain("two scripts");
    expect(versionProblem("te", `${TE} bus\u0c32\u0c4b`)).toBeNull();
    expect(versionProblem("te", TE)).toBeNull();
  });
  test("Telugu words in English letters inside the Telugu caption: English words are fine", () => {
    expect(strayTenglish("te", TE)).toBe(false);
    expect(strayTenglish("te", "\u0c2e\u0c3e \u0c0a\u0c30\u0c4d\u0c32\u0c4b traffic, budget, delivery and headphones \u0c32\u0c47\u0c35\u0c41 #vachesadu")).toBe(false);
    expect(strayTenglish("te", "\u0c2e\u0c3e \u0c0a\u0c30\u0c4d\u0c32\u0c4b bus Vachesindi \u0c05\u0c02\u0c1f")).toBe(true);
    for (const n of ["Tamilnadu", "Balayya", "Annamayya", "Chettinadu", "Vanta", "Anni"]) expect([n, strayTenglish("te", `${TE} ${n}`)]).toEqual([n, false]);
    expect(strayTenglish("te-Latn", TL)).toBe(false);
  });
});

describe("generateVersions keeps what came right", () => {
  const realFetch = globalThis.fetch;
  const e = env as unknown as Record<string, string>;
  const saved = { g: e.GEMINI_API_KEY, k: e.KIMI_API_KEY, n: e.NVIDIA_API_KEY, q: e.GROQ_API_KEY };
  let prompts: string[] = [];
  const answer = (next: (i: number) => [string, string][] | null) => {
    prompts = [];
    globalThis.fetch = (async (_u: string | URL, init?: RequestInit) => {
      prompts.push(JSON.parse(String(init?.body ?? "{}")).contents?.[0]?.parts?.at(-1)?.text ?? "");
      const a = next(prompts.length - 1);
      if (!a) return new Response("nope", { status: 500 });
      const text = JSON.stringify({ versions: a.map(([lang, caption]) => ({ lang, caption, hashtags: "#village" })) });
      return new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\n\n`, { status: 200 });
    }) as typeof fetch;
  };
  beforeEach(() => (resetModelStats(), Object.assign(e, { GEMINI_API_KEY: "k", KIMI_API_KEY: "", NVIDIA_API_KEY: "", GROQ_API_KEY: "" })));
  afterEach(() => ((globalThis.fetch = realFetch), Object.assign(e, { GEMINI_API_KEY: saved.g, KIMI_API_KEY: saved.k, NVIDIA_API_KEY: saved.n, GROQ_API_KEY: saved.q })));
  const ask = { languages: ["en", "te", "te-Latn"], sources: { transcript: HEARD } };

  test("the next model only has to get the missing one right", async () => {
    answer((i) => (i === 0 ? [["en", EN], ["te", TE], ["te-Latn", FAKE_TL]] : [["te-Latn", TL]]));
    const r = await generateVersions(ask, { timeoutMs: 4000 });
    expect(r?.versions.map((v) => v.text)).toEqual([EN, TE, TL]);
    expect(prompts).toHaveLength(2);
  });
  test("when every model misses, the second ask names only what is missing", async () => {
    const models = 3;
    answer((i) => (i < models ? [["en", EN], ["te", TE], ["te-Latn", FAKE_TL]] : [["te-Latn", TL]]));
    const r = await generateVersions(ask, { timeoutMs: 20_000 });
    expect(r?.versions.map((v) => v.text)).toEqual([EN, TE, TL]);
    expect(prompts.at(-1)).toContain('- "te-Latn"');
    expect(prompts.at(-1)).not.toContain('- "te": Telugu');
    expect(prompts.at(-1)).toContain(`[te] ${TE}`);
  });
  test("a Gemini stream that stops half way is asked for again, whole", async () => {
    const urls: string[] = [];
    const text = JSON.stringify({ versions: [["en", EN], ["te", TE], ["te-Latn", TL]].map(([lang, caption]) => ({ lang, caption, hashtags: "#village" })) });
    const part = (t: string, end = {}) => JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] }, ...end }] });
    globalThis.fetch = (async (u: string | URL) => (urls.push(String(u)), new Response(String(u).includes("stream") ? `data: ${part(text.slice(0, 50))}\n\n` : part(text, { finishReason: "STOP" }), { status: 200 }))) as typeof fetch;
    const r = await generateVersions(ask, { timeoutMs: 4000 });
    expect(r?.versions.map((v) => v.text)).toEqual([EN, TE, TL]);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain(":generateContent");
  });
  test("the health check: a spare text model out is fine, every picture model out is not", async () => {
    const up = { ewmaMs: 900, fails: 0, benchedUntil: 0, samples: 4 };
    const down = { ewmaMs: 900, fails: 3, benchedUntil: 0, samples: 0 };
    Object.assign(e, { NVIDIA_API_KEY: "nv", GROQ_API_KEY: "gq" });
    const text = { [`nvidia:${e.NVIDIA_MODEL}`]: up, "groq:g": up, "kimi:k": down };
    expect(aiSparesOnly(text, 0)).toBe(true);
    expect(aiSparesOnly({ ...text, "nvidia:v (vision)": down, "gemini:v (vision)": down }, 0)).toBe(false);
    expect(aiSparesOnly({ ...text, "nvidia:v (vision)": down, "gemini:v (vision)": up }, 0)).toBe(true);
    expect(aiSparesOnly({ ...text, [`nvidia:${e.NVIDIA_MODEL}`]: down, "gemini:f": up }, 0)).toBe(false);
  });
  test("a mostly English mixed caption with one Tenglish line is still mixed", () => {
    const long = "Our village festival got going at night and it was the best thing we have seen all year. The food was great and the music was so loud that you could hear it from the next town, and you will not want to leave.";
    expect(mergedProblem(`${long} Night 11 ki DJ start chesaru, full village dance floor meeda ne undi`, [{ lang: "en", text: EN }, { lang: "te-Latn", text: TL }])).toBeNull();
    expect(mergedProblem(long, [{ lang: "en", text: EN }, { lang: "te-Latn", text: TL }])).toContain("no Tenglish");
  });
  test("Gemini's light models lead Indian-language captions only when the switch is on", async () => {
    Object.assign(e, { NVIDIA_API_KEY: "nv", GROQ_API_KEY: "gq", INDIC_CAPTIONS_FIRST: "" });
    const first = async (languages: string[]) => {
      let url = "";
      globalThis.fetch = (async (u: string | URL) => ((url ||= String(u)), new Response("nope", { status: 500 }))) as typeof fetch;
      resetModelStats();
      await generateVersions({ languages, sources: { transcript: HEARD } }, { timeoutMs: 3000 });
      return url;
    };
    try {
      expect(await first(["te", "en"])).toContain("nvidia");
      e.INDIC_CAPTIONS_FIRST = "gemini";
      expect(await first(["te", "en"])).toContain("flash-lite");
      expect(await first(["te-Latn", "en"])).toContain("flash-lite");
      expect(await first(["en", "es"])).toContain("nvidia");
    } finally {
      e.INDIC_CAPTIONS_FIRST = "";
    }
  });
  test("still never half a set", async () => {
    answer(() => [["en", EN], ["te", TE]]);
    expect(await generateVersions(ask, { timeoutMs: 4000 })).toBeNull();
  });
});
