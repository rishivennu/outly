/**
 * R1607c: captions read like the creator, not a marketing template, in every language. The prompts carry one voice
 * rule, a template or copied speech-recognition junk is turned down softly, and a short natural caption is enough.
 * Made-up text; no network.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { brokenSpeech, NATURAL_VOICE, TAGS_RULE, templateHits, TRANSCRIPT_RULE } from "../lib/ai/natural-voice";
import { copyProblem, guardVerdict } from "../lib/ai/caption-guard-core";
import { DEFAULT_RULES, enginePrompt, mergeRules } from "../lib/ai/caption-engine";
import { verdictOf } from "../lib/ai/llm-core";

process.env.GROQ_API_KEY = "test";

let vc: typeof import("../lib/ai/video-caption");
let ml: typeof import("../lib/captions/multilingual");

beforeAll(async () => {
  vc = await import("../lib/ai/video-caption");
  ml = await import("../lib/captions/multilingual");
}, 60_000);

const src = (p: string) => readFileSync(p, "utf8");
const FORMULA = ["why it matters", "send it to a friend who", "120 to 300", "120 and 300"];

const NATURAL: Record<string, string> = {
  en: "We packed the whole street into one tiny kitchen 😂\nWho else cooks for twenty with two pans?",
  te: "ఆదివారం వీధి మొత్తం మా ఇంట్లోనే 😂 రెండు గిన్నెలతో ఇరవై మందికి వంట, మీ ఇంట్లో కూడా ఇలాగేనా?",
  "te-Latn": "Aadivaram veedhi mottham maa intlone 😂 rendu ginnelatho iravai mandiki vanta, mee intlo kuda ilaagena?",
  "hi-Latn": "Poori gali hamare chhote kitchen mein 😂 do bartan, bees log, tumhare ghar bhi aisa hota hai?",
  es: "Toda la calle en nuestra cocina diminuta 😂 ¿A quién más le pasa esto los domingos?",
};

describe("R1607c: one voice rule in every caption writer", () => {
  test("the rule says how a person sounds and lists the templates", () => {
    for (const t of ["casual", "1 to 3 short lines", "never turn it into a tip, a lesson or advice", "here's why", "send this to a friend who", "this is your sign", "Up to 2 emoji", "sentence case"]) expect(NATURAL_VOICE).toContain(t);
    expect(TAGS_RULE).toContain("English letters");
    expect(TAGS_RULE).toContain("at most one tag in its own script");
    expect(TRANSCRIPT_RULE).toContain("never copy");
  });

  test("the watch prompts carry the rule and no longer the formula", () => {
    const watch = vc.videoPrompt(4, "some words", 20, "te");
    const heard = vc.heardPrompt("some words", 20, "te");
    for (const p of [watch, heard]) {
      for (const f of FORMULA) expect(p).not.toContain(f);
      expect(p).toContain("40 to 220 characters");
      expect(p).toContain("in English letters even when the caption is in another script");
      expect(p).not.toContain("takeaway");
    }
    const file = src("lib/ai/video-caption.ts");
    expect(file).toContain("${NATURAL_VOICE}");
    expect(file).toContain("${TRANSCRIPT_RULE}");
    expect(file).toContain("${SPOKEN_REGISTER}");
    expect(file).not.toContain("the joke, the twist, the lesson");
    expect(file).not.toContain("the hook line, why it matters");
  });

  test("the versions prompt writes fresh, never translates, with English-letter tags", () => {
    const p = ml.versionsPrompt({ languages: ["te", "en"], sources: { transcript: "మాటలు" } }, ["te", "en"]);
    for (const f of FORMULA) expect(p).not.toContain(f);
    expect(p).toContain("about 40 to 220 characters");
    const file = src("lib/captions/multilingual.ts");
    expect(file).toContain("Never translate one version from another");
    expect(file).toContain("that includes the English one");
    expect(file).toContain("${TAGS_RULE}");
    expect(file).toContain("${NATURAL_VOICE}");
    expect(file).not.toContain("regional tags in that language's script");
    expect(file).not.toContain("the lesson or the feeling");
  });

  test("the platform writers carry it, and the playbook no longer teaches template asks", () => {
    const adapt = src("lib/ai/adapt.ts");
    expect(adapt).toContain("NATURAL_VOICE.split");
    expect(adapt).not.toContain("soft platform-native CTA");
    expect(src("lib/ai/photo-caption.ts")).toContain("${NATURAL_VOICE}");
    const all = enginePrompt(DEFAULT_RULES, ["instagram", "tiktok", "youtube", "linkedin"]);
    expect(all).not.toContain("send this to a friend who...\") or a save");
    expect(all).not.toContain("here's why\"");
    expect(all).not.toContain("Save this for when");
  });

  test("an old stored playbook is moved on to the new lines", () => {
    const old = {
      platforms: { instagram: { rules: ["Hook, then 1-2 sentences, then ONE call to action that asks for a DM share (\"send this to a friend who...\") or a save.", "Keep it real."] } },
      hooks: ["Provocation: \"Stop [doing X], here's why\" / \"You're doing [X] wrong\"", "Value: \"Save this for when [situation]\" / \"[N] things I wish I knew before [X]\"", "Mine."],
    };
    const r = mergeRules(old);
    expect(r.platforms.instagram.rules).toEqual([DEFAULT_RULES.platforms.instagram.rules[1], "Keep it real."]);
    expect(r.hooks).toEqual([DEFAULT_RULES.hooks[0], DEFAULT_RULES.hooks[2], "Mine."]);
    expect(r.hooks.join(" ")).not.toContain("here's why");
  });
});

describe("R1607c: the template guard", () => {
  test("catches the templates, straight and curly apostrophes, and their Telugu and Hindi forms", () => {
    expect(templateHits("Lost the bet, here's why.")).toContain("here's why");
    expect(templateHits("Lost the bet, here\u2019s how.")).toContain("here's why");
    expect(templateHits("Lost the bet, heres why.")).toContain("here's why");
    expect(templateHits("Why it matters: money.")).toContain("why it matters");
    expect(templateHits("Send this to a friend who plans trips")).toContain("send this to a friend");
    expect(templateHits("send it to someone who overthinks")).toContain("send this to a friend");
    expect(templateHits("Tag someone who does this")).toContain("tag someone");
    expect(templateHits("save it for later")).toContain("save this");
    expect(templateHits("Save this for your next trip")).toContain("save this");
    expect(templateHits("Pro tip: start early")).toContain("pro tip");
    expect(templateHits("This is your sign to call home")).toContain("this is your sign");
    expect(templateHits("The lesson? Plan less.")).toContain("the lesson");
    expect(templateHits("ఇది ఎందుకు ముఖ్యమో చూడండి")).toContain("why it matters (te)");
    expect(templateHits("పార్టీ ప్లాన్ చేసే స్నేహితుడికి పంపండి")).toContain("send this to a friend (te)");
    expect(templateHits("idi enduku mukhyamo telusa")).toContain("why it matters (te)");
    expect(templateHits("ye kyun zaroori hai")).toContain("why it matters (hi)");
    expect(templateHits("उस दोस्त को भेजें")).toContain("send this to a friend (hi)");
  });

  test("passes natural captions in every language", () => {
    for (const [lang, c] of Object.entries(NATURAL)) {
      expect([lang, templateHits(c)]).toEqual([lang, []]);
      expect([lang, brokenSpeech(c)]).toEqual([lang, false]);
      expect([lang, copyProblem([c], { ground: false })]).toEqual([lang, null]);
    }
    expect(templateHits("We tried to save this much money and failed")).toEqual([]);
  });

  test("a template is soft and kept; the creator's own phrase is theirs", () => {
    const v = verdictOf(guardVerdict(["Lost the bet, here\u2019s why.\nSend this to a friend who bets."], { ground: false }));
    expect(v).toEqual({ why: expect.stringContaining("reads like a template"), soft: true, keep: true });
    expect(copyProblem(["Pro tip from my nani: rest the dough."], { sources: ["pro tip from my nani, rest the dough"], ground: false })).toBeNull();
  });

  test("copied speech-recognition junk is turned down softly, even when it is in the transcript", () => {
    const junk = "ఖర్చు పెరుగుతుంది\nఅన్నీ ఒక్ ఒక్ క్క్ క్క్ గా మారుతాయి";
    expect(brokenSpeech(junk)).toBe(true);
    expect(brokenSpeech("అది క్క్ అయిపోయింది")).toBe(true);
    expect(brokenSpeech("मैं म म म नहीं")).toBe(true);
    const v = verdictOf(guardVerdict([junk], { sources: [junk], ground: false }));
    expect(v).toEqual({ why: "copies garbled speech", soft: true, keep: true });
    for (const ok of ["చాలా చాలా బాగుంది 😂", "ha ha ha, no no no", "bas bas, enough", "2 2 4 4", "Very very good", "చాలా చాలా చాలా బాగుంది", "అరె అరె అరె", "हाँ हाँ हाँ", "ఆ ఆ ఆ", "ఓ ఓ ఓ", "అరె అరె ఓ ఓ"]) expect([ok, brokenSpeech(ok)]).toEqual([ok, false]);
  });

  test("the watch turns a template down softly and a short natural caption passes the length check", () => {
    const valid = vc.videoVerdict(null, undefined, undefined, null);
    const t = verdictOf(valid({ caption: "We lost the bet, here's how.\nSave this for later.", hashtags: "" }));
    expect(t).toEqual({ why: expect.stringContaining("reads like a template"), soft: true, keep: true });
    expect(vc.videoAnswerProblem({ caption: "Two pans, twenty people 😂 Who else?" })).toBeNull();
    expect(verdictOf(valid({ caption: "Two pans, twenty people 😂 Who else?", hashtags: "" }))).toBeNull();
    expect(vc.tipOpener("Stop splitting the bill, here\u2019s why.")).toBe(true);
    expect(verdictOf(valid({ caption: "Stop splitting the bill, here\u2019s why.\nIt saves a headache.", hashtags: "" }))).toEqual({ why: "a tip that fits any video", soft: true, keep: false });
  });
});

describe("R1607c: a sure non-Latin language with nothing heard still lands in its script", () => {
  test("the hint says so only when nothing was heard", () => {
    expect(vc.languageHint("te")).toContain("Nothing said in it was heard");
    expect(vc.languageHint("te", "మాటలు")).not.toContain("Nothing said in it was heard");
    expect(vc.languageHint("te-Latn")).not.toContain("Nothing said in it was heard");
    expect(vc.languageHint("es")).not.toContain("Nothing said");
  });
  test("the ask-again names the script, and is empty for Latin or English", () => {
    expect(vc.scriptAgain("te")).toContain("in Telugu script");
    expect(vc.scriptAgain("hi")).toContain("in Hindi script");
    for (const c of ["en", "te-Latn", "es", "", null]) expect(vc.scriptAgain(c)).toBe("");
  });
});

describe("R1607c: a file from the library whose saved words are stale is heard again", () => {
  test("Create hears it once from its link, with its id, and never saves the server's own answer back over it", () => {
    const m = src("components/create/captions/Multilingual.tsx");
    expect(m).toContain("probeAudioAt(file.url, ctl.signal)");
    expect(m).toContain("&mediaId=${encodeURIComponent(file.mediaId)}");
    expect(m).toMatch(/if \(\(r\.stale \|\| \(!got && fresh\)\) && url && hearHeard\.current !== id\)/);
    expect(m).toContain("await hear({ url, mediaId: id });");
    expect(m).toContain(".finally(done);");
    expect(m).toContain("if (!ml.pick && ml.det === served.current) return;");
    expect(src("components/create/CreateWorkspace.tsx")).toContain("mediaUrl: media?.url || null,");
    expect(src("lib/client/captions.ts")).toContain("new mb.UrlSource(url)");
  });
});
