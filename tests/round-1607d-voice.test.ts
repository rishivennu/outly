/**
 * R1607d: natural captions that are about THIS video. One concrete thing from it, its amounts said in Telugu or Hindi
 * words count as facts, no "this video feels real" filler, a Tenglish version that is its own caption, and refine
 * chips that keep the creator's voice. Made-up text; no network.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NATURAL_VOICE, templateHits, transliterated, TRANSCRIPT_RULE } from "../lib/ai/natural-voice";
import { factsOf, groundingProblem, numbersOf } from "../lib/ai/grounding-core";
import { CAPTION_ASK_LABEL, CAPTION_ASK_RULE, PIP_ASK_RULE, REFINE_ASKS } from "../lib/ai/pip-asks";
import { verdictOf } from "../lib/ai/llm-core";

process.env.GROQ_API_KEY = "test";

let ml: typeof import("../lib/captions/multilingual");
beforeAll(async () => {
  ml = await import("../lib/captions/multilingual");
}, 60_000);

const src = (p: string) => readFileSync(p, "utf8");

const TE = "ఆదివారం వంట ఎప్పుడూ ఇలాగే షాక్ ఇస్తుంది 😂";
const TL_COPY = "Aadivaram vanta eppudu ilage shock isthundi 😂 ammaki kuda ardham kaaledu";
const TL_FRESH = "Iravai mandi, rendu ginnelu, okka chinna kitchen 😅 prathi Sunday ide scene";

describe("R1607d: about this video, not any video", () => {
  test("the rule asks for one concrete thing, and the transcript's facts are to be used", () => {
    expect(NATURAL_VOICE).toContain("Name at least one concrete thing from THIS post");
    expect(NATURAL_VOICE).toContain("Never talk about \"this video\" itself");
    expect(TRANSCRIPT_RULE).toContain("Use its facts");
    expect(TRANSCRIPT_RULE).toContain("never copy a garbled bit");
    expect(TRANSCRIPT_RULE).not.toContain("use it to understand the story, never copy");
  });

  test("filler about the video itself is a template, in en, te, te-Latn and hi", () => {
    for (const s of ["This video feels so real", "the reel is so relatable", "ee video chusthe real ga anipisthundi", "ఈ వీడియో చూస్తే నవ్వు ఆగదు", "రియల్ గా అనిపిస్తుంది", "ye video dekh ke hasi aa gayi"]) expect([s, templateHits(s).includes("this video feels real")]).toEqual([s, true]);
    expect(templateHits("Watch till the end for the twist")).toEqual(["watch till the end"]);
    expect(templateHits("So relatable, right?")).toContain("relatable, right?");
    expect(templateHits("Who else can relate")).toContain("relatable, right?");
    for (const ok of ["Twenty people, two pans 😂", "Real talk: the dal was cold", "Ammaki video call chesanu"]) expect([ok, templateHits(ok)]).toEqual([ok, []]);
  });

  test("amounts said in Telugu or Hindi words are the video's numbers, so a caption may say them in digits", () => {
    const heard = "మూడు వేల ఐదు వందలు అయిపోయాయి, ఒక చిన్న plan అనుకున్నాం";
    expect(numbersOf(heard, true)).toContain("3500");
    expect(numbersOf("ఒక చిన్న plan", true)).toEqual([]);
    expect(groundingProblem(["₹3500 అయిపోయింది 😂"], [heard])).toBeNull();
    expect(groundingProblem(["₹9000 అయిపోయింది"], [heard])).toBe("invented number 9000");
    expect(factsOf(["moodu vela aidu vandalu ayipoyayi, chinna plan anukunnam"]).numbers).toContain("3500");
    expect(numbersOf("तीन हज़ार रुपये लगे", true)).toContain("3000");
    expect(numbersOf("what do you do", true)).toEqual([]);
  });
});

describe("R1607d: Tenglish is its own caption", () => {
  test("the same words in English letters are caught; a fresh one is not", () => {
    expect(transliterated(TE, TL_COPY)).toBe(true);
    expect(transliterated(TE, TL_FRESH)).toBe(false);
    expect(transliterated("ఓకే", "oke")).toBe(false);
  });

  test("the versions verdict turns a transliterated Tenglish down softly, against the kept Telugu caption", () => {
    const valid = ml.versionsVerdict([{ lang: "te-Latn", script: "latin" }], [], undefined, undefined, [{ lang: "te", text: TE }]);
    const v = verdictOf(valid({ versions: [{ lang: "te-Latn", caption: TL_COPY, hashtags: "#cooking" }] }));
    expect(v).toEqual({ why: "the te-Latn caption is the te one in English letters", soft: true, keep: true });
    expect(verdictOf(valid({ versions: [{ lang: "te-Latn", caption: TL_FRESH, hashtags: "#cooking" }] }))).toBeNull();
  });

  test("the prompts say so", () => {
    expect(ml.TENGLISH_RULE).toContain("never the Telugu one written out in English letters");
    expect(ml.TENGLISH_RULE).not.toContain("Ee video chusthe");
    expect(src("lib/ai/adapt-core.ts")).not.toContain("Ee video chusthe");
    const p = ml.versionsPrompt({ languages: ["te", "te-Latn"], sources: { transcript: "మాటలు" }, keep: [{ lang: "te", text: TE }] }, ["te-Latn"]);
    expect(p).toContain("never these lines translated or written out in another script");
    expect(p).not.toContain("the new versions say the same thing");
  });
});

describe("R1607d: refine chips keep the creator's voice", () => {
  test("hook, engaging, CTA and rephrase ask for natural lines, never the marketing formula; labels unchanged", () => {
    for (const r of [PIP_ASK_RULE.hook, PIP_ASK_RULE.cta, PIP_ASK_RULE.engaging, PIP_ASK_RULE.rephrase, CAPTION_ASK_RULE.cta]) {
      expect(r).not.toContain("stops the scroll");
      expect(r).not.toContain("one specific, easy action");
      expect(r).not.toContain("sharper opening hook");
    }
    expect(PIP_ASK_RULE.hook).toContain("the way the creator would say it");
    expect(PIP_ASK_RULE.cta).toContain("soft, natural ask");
    expect(CAPTION_ASK_RULE.cta).toContain("keep its label");
    expect(CAPTION_ASK_RULE.rephrase).toBe(PIP_ASK_RULE.rephrase);
    expect(REFINE_ASKS.map((a) => a.label)).toContain("Create a stronger hook");
    expect(REFINE_ASKS.map((a) => a.label)).toContain("Improve the CTA");
    expect(CAPTION_ASK_LABEL.hook).toBe("Create a stronger hook");
  });

  test("the editors that answer them carry the voice rule", () => {
    const adapt = src("lib/ai/adapt.ts");
    expect(adapt.match(/NATURAL_VOICE\.split/g)?.length).toBe(2);
    expect(src("lib/ai/creative.ts")).toContain("it stays the creator's voice:\\n${NATURAL_VOICE}");
  });
});

describe("R1607d: Regenerate caption is faster and measured", () => {
  test("the frames read for a video are kept for the next ask, and each watch logs where its time went", () => {
    const w = src("components/create/CreateWorkspace.tsx");
    expect(w).toContain("const kept = framesRead.current?.url === url ? framesRead.current : null;");
    expect(w).toContain("kept ?? (await readFrames(url, 4, ctrl.signal))");
    expect(w).toContain("framesRead.current = { url, frames, duration };");
    expect(w).toContain("console.info(`[watch] frames ");
    const r = src("app/api/ai/video-caption/route.ts");
    expect(r).toContain("console.info(`[video-caption] ");
    expect(r).toContain("transcript ${heard.length} chars");
  });
});
