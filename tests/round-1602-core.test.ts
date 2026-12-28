/** R1602: the pure rules behind multilingual captions everywhere: each place's words, the creator's own words, the ask. */
import { describe, expect, test } from "bun:test";
import { copiesFor, copyFor, creatorWords, languagesIn, storedVersions } from "../lib/captions/post-captions-core";
import { emptyMulti } from "../lib/captions/multilingual-core";
import { parseTurn } from "../lib/agent/intent-core";
import { EMPTY } from "../lib/agent/intent-core";
import { mergeEntities } from "../lib/agent/task-core";
import { clipPrefill } from "../lib/clipper/publish-core";
import { bulkScheduleSchema } from "../lib/validation";
import { parseMeta } from "../components/create/story-meta";
import { batchStoryMeta } from "../lib/client/batch-language";

const TE = "ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది, అందరూ వచ్చారు. మీరు కూడా రండి!";
const EN = "Our village festival went beautifully today and everyone came. You should come too!";
const versions = [
  { lang: "te", text: TE, tags: "#తెలుగు #పండుగ" },
  { lang: "en", text: EN, tags: "#festival #village" },
];
const o = { now: new Date("2026-12-28T04:30:00Z"), tz: "Asia/Kolkata" } as never;

describe("R1602 each place's words from the versions", () => {
  test("bilingual: both versions in one caption where they fit, the tags merged", () => {
    const ig = copyFor("instagram", versions, { mode: "bilingual" })!;
    expect(ig.choice).toBe("combined");
    expect(ig.caption).toContain(TE);
    expect(ig.caption).toContain(EN);
    expect(ig.caption.indexOf(TE)).toBeLessThan(ig.caption.indexOf(EN));
    expect(ig.hashtags).toContain("#festival");
    expect(ig.langs).toEqual(["te", "en"]);
  });
  test("English only publishes the English version; original publishes the video's language", () => {
    expect(copyFor("instagram", versions, { mode: "english" })).toMatchObject({ choice: "english", caption: EN, langs: ["en"] });
    expect(copyFor("instagram", versions, { mode: "original" })).toMatchObject({ choice: "original", caption: TE, langs: ["te"] });
  });
  test("a saved choice per place wins over the plan's default", () => {
    const out = copiesFor(["instagram", "facebook"], versions, { mode: "bilingual" }, { facebook: "english" });
    expect(out.find((c) => c.platform === "facebook")).toMatchObject({ choice: "english", caption: EN });
    expect(out.find((c) => c.platform === "instagram")?.choice).toBe("combined");
  });
  test("X keeps tags inside its words and never goes over its limit", () => {
    const long = [{ lang: "te", text: `${TE} `.repeat(4).trim() }, { lang: "en", text: `${EN} `.repeat(3).trim(), tags: "#a" }];
    const x = copyFor("x", long, { mode: "bilingual" })!;
    expect(x.hashtags).toBe("");
    expect(x.caption.length).toBeLessThanOrEqual(280);
  });
  test("no words, no copy", () => {
    expect(copyFor("instagram", [{ lang: "te", text: " " }], { mode: "bilingual" })).toBeNull();
  });
  test("storedVersions: the versions a post holds, or null when one is missing (so it must write)", () => {
    const ml = { ...emptyMulti(), versions: { te: { text: TE, tags: "", edited: false }, en: { text: EN, tags: "#x", edited: true } } };
    expect(storedVersions(ml, ["te", "en"])?.map((v) => v.lang)).toEqual(["te", "en"]);
    expect(storedVersions(ml, ["te", "hi"])).toBeNull();
    expect(storedVersions(null, ["te"])).toBeNull();
  });
});

describe("R1602 the creator's own words are kept", () => {
  test("hand edited, older drafts with no caption state, and Write my own are the creator's", () => {
    expect(creatorWords({ realWords: true, editedHere: true, hasMeta: true, ownMode: false })).toBe(true);
    expect(creatorWords({ realWords: true, editedHere: false, hasMeta: false, ownMode: false })).toBe(true);
    expect(creatorWords({ realWords: true, editedHere: false, hasMeta: true, ownMode: true })).toBe(true);
  });
  test("Outlly's untouched caption, or no real words, can be switched", () => {
    expect(creatorWords({ realWords: true, editedHere: false, hasMeta: true, ownMode: false })).toBe(false);
    expect(creatorWords({ realWords: false, editedHere: true, hasMeta: false, ownMode: true })).toBe(false);
  });
});

describe("R1602 the Agent reads 'Telugu and English captions'", () => {
  test("the user's sentence is a caption request on scheduled reels, one version per language", () => {
    const t = parseTurn("Generate Telugu and English captions for all my scheduled reels.", o);
    expect(t.kind).toBe("request");
    if (t.kind !== "request") return;
    expect(t.action).toBe("generate_captions");
    expect(t.entities.statuses).toEqual(["scheduled"]);
    expect(t.entities.languages).toEqual(["te", "en"]);
    expect(t.entities.rewrite).toBeUndefined();
  });
  test("other wordings: bilingual, a list, and a mixed caption that stays one language", () => {
    expect(languagesIn("write bilingual captions")).toEqual(["video", "en"]);
    expect(languagesIn("captions in hindi, english")).toEqual(["hi", "en"]);
    expect(languagesIn("english & tamil captions")).toEqual(["en", "ta"]);
    expect(languagesIn("telugu mixed with english")).toBeNull();
    expect(languagesIn("tenglish captions")).toBeNull();
    expect(languagesIn("write captions in Telugu")).toBeNull();
    expect(languagesIn("#telugu and #english")).toBeNull();
  });
  test("asks without a pair read as before", () => {
    const t = parseTurn("write captions for my scheduled reels in Telugu", o);
    expect(t.kind === "request" && t.entities.language).toBe("te");
    expect(t.kind === "request" && t.entities.languages).toBeFalsy();
  });
  test("a single language after a pair replaces it; a new pair replaces the old", () => {
    const base = { ...EMPTY, action: "generate_captions" as const, languages: ["te", "en"] };
    expect(mergeEntities(base, { language: "hi" }).languages).toBeNull();
    expect(mergeEntities(base, { language: "te-en", languages: ["hi", "en"] }).languages).toEqual(["hi", "en"]);
    expect(mergeEntities(base, { platforms: ["instagram"] }).languages).toEqual(["te", "en"]);
  });
});

describe("R1602 Clipper and Batch carry the language", () => {
  const clip = { id: "c1", title: "IMG_2031", hook: null, caption: null, hashtags: null };
  const det = { language: "te", confidence: 0.9, status: "ok" as const, mixed: [], script: "native" as const, words: 12, origin: "clip" as const };
  test("the clip prefill carries the clip's language when known, and never the file name", () => {
    const p = clipPrefill(clip, ["instagram"], { det, heard: "x".repeat(3000) });
    expect(p.story).toBe("");
    expect(p.language?.det.language).toBe("te");
    expect(p.language?.heard.length).toBe(2000);
    expect(clipPrefill(clip, []).language).toBeUndefined();
  });
  test("a batch item takes its storyMeta (older clients send none)", () => {
    const item = { mediaId: "ckq1x2y3z0000abcd1234efgh", scheduledAt: new Date(Date.now() + 3600e3).toISOString() };
    const ml = { ...emptyMulti(), det, versions: { te: { text: TE, tags: "", edited: false }, en: { text: EN, tags: "", edited: false } }, publish: { instagram: "combined" } };
    const storyMeta = batchStoryMeta(ml, TE, "a festival");
    expect(bulkScheduleSchema.safeParse({ platforms: ["instagram"], items: [{ ...item, storyMeta }] }).success).toBe(true);
    expect(bulkScheduleSchema.safeParse({ platforms: ["instagram"], items: [item] }).success).toBe(true);
    expect(bulkScheduleSchema.safeParse({ platforms: ["instagram"], items: [{ ...item, storyMeta: "x".repeat(20_001) }] }).success).toBe(false);
    const back = parseMeta(storyMeta)!;
    expect(back.mode).toBe("generate");
    expect(back.ml?.det?.language).toBe("te");
    expect(back.ml?.publish.instagram).toBe("combined");
    expect(Object.keys(back.ml?.versions ?? {})).toEqual(["te", "en"]);
  });
});
