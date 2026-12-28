/** R1600: the spoken language of a video, from the transcription engine's tags and the script of every word. */
import { describe, expect, test } from "bun:test";
import { creatorDetection, detectionLabel, detectLanguage, mainLanguage, needsPick, parseDetection, scriptOfWord } from "../lib/captions/multilingual-core";

const heard = (text: string, language?: string) => detectLanguage([{ text, language, origin: "probe" }]);

describe("R1600 detection per language", () => {
  const cases: [string, string, string | undefined][] = [
    ["te", "ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది అందరూ వచ్చారు", "te"],
    ["hi", "आज हमने बाजार में बहुत मज़ा किया दोस्तों सब आए थे", "hi"],
    ["mr", "आज आम्ही बाजारात गेलो होतो खूप मजा आली सगळे आले", "mr"],
    ["ta", "இன்று நாங்கள் கடற்கரைக்கு சென்றோம் மிகவும் அழகாக இருந்தது", "ta"],
    ["ml", "ഇന്ന് ഞങ്ങൾ കടലിൽ പോയി വളരെ നല്ലതായിരുന്നു എല്ലാവരും വന്നു", "ml"],
    ["kn", "ಇಂದು ನಾವು ಮಾರುಕಟ್ಟೆಗೆ ಹೋಗಿದ್ದೆವು ತುಂಬಾ ಚೆನ್ನಾಗಿತ್ತು ಎಲ್ಲರೂ ಬಂದರು", "kn"],
    ["bn", "আজ আমরা বাজারে গিয়েছিলাম খুব ভালো লেগেছে সবাই এসেছিল", "bn"],
    ["en", "Today we went to the market and it was really fun for everyone", "en"],
    ["te", "ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది అందరూ వచ్చారు", undefined],
    ["en", "Today we went to the market and it was really fun for everyone", undefined],
  ];
  for (const [want, text, tag] of cases)
    test(`${want}${tag ? "" : " (no engine tag)"}`, () => {
      const d = heard(text, tag);
      expect(d.language).toBe(want);
      expect(d.status).toBe("ok");
      expect(d.script).toBe("native");
      expect(d.confidence).toBeGreaterThanOrEqual(0.6);
    });

  test("Devanagari alone can't tell Hindi from Marathi: the engine's tag decides", () => {
    const text = "आज आम्ही बाजारात गेलो होतो खूप मजा आली सगळे आले";
    expect(heard(text, "mr").language).toBe("mr");
    expect(heard(text, "hi").language).toBe("hi");
  });
});

describe("R1600 mixed, romanised, unsure, silent", () => {
  test("Telugu with English words: Telugu, with English heard in it", () => {
    const d = heard("ఈ రోజు మా shop opening చాలా బాగా జరిగింది friends అందరూ వచ్చారు", "te");
    expect(d.language).toBe("te");
    expect(d.mixed).toContain("en");
    expect(detectionLabel(d)).toBe("Telugu with English");
  });
  test("Hindi in English letters: Hindi, written in Latin", () => {
    const d = heard("aaj hum market gaye the bahut maza aaya sab log aaye", "hi");
    expect(d.language).toBe("hi");
    expect(d.script).toBe("latin");
    expect(detectionLabel(d)).toBe("Hindi (in English letters)");
  });
  test("no speech: nothing is guessed", () => {
    for (const t of ["", "   ", "uh"]) {
      const d = heard(t);
      expect(d.status).toBe("no_speech");
      expect(d.language).toBe("");
    }
    expect(needsPick(heard(""))).toBe(true);
  });
  test("three words: uncertain, the creator is asked", () => {
    const d = heard("okay let's go");
    expect(d.status).toBe("uncertain");
    expect(needsPick(d)).toBe(true);
    expect(needsPick(d, "en")).toBe(false);
  });
  test("several parts weigh by their words", () => {
    const d = detectLanguage([
      { text: "ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది అందరూ వచ్చారు", language: "te" },
      { text: "thank you", language: "en" },
    ]);
    expect(d.language).toBe("te");
  });
});

describe("R1600 picks and saved detections", () => {
  test("the creator's pick is certain and wins", () => {
    const d = creatorDetection("ta", heard("okay let's go"));
    expect(d).toMatchObject({ language: "ta", status: "ok", confidence: 1, origin: "creator" });
    expect(mainLanguage(heard("Today we went to the market and it was really fun"), "te")).toBe("te");
    expect(mainLanguage(null)).toBe("en");
    expect(mainLanguage(heard(""))).toBe("en");
  });
  test("a saved detection reads back; junk is null", () => {
    const d = heard("ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది", "te");
    expect(parseDetection(JSON.parse(JSON.stringify(d)))).toEqual(d);
    expect(parseDetection({ language: "not a code!" })).toBeNull();
    expect(parseDetection("te")).toBeNull();
    expect(parseDetection({ language: "te", status: "?", mixed: ["en", 3, "x y"] })).toMatchObject({ language: "te", status: "uncertain", mixed: ["en"] });
  });
  test("scripts of words", () => {
    expect(scriptOfWord("తెలుగు")).toBe("Telugu");
    expect(scriptOfWord("हिंदी")).toBe("Devanagari");
    expect(scriptOfWord("hello")).toBe("Latin");
    expect(scriptOfWord("123")).toBeNull();
  });
});
