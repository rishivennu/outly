/** R1600: which versions are written, their verdicts, hashtags without repeats or bait, and the combined caption. */
import { describe, expect, test } from "bun:test";
import { DEFAULT_RULES } from "../lib/ai/caption-engine";
import { platformLength } from "../lib/domain";
import {
  captionRoom,
  cleanTags,
  combine,
  defaultChoice,
  fitTags,
  mergeTags,
  planVersions,
  skeleton,
  sourceFor,
  splitStory,
  tagKey,
  versionProblem,
} from "../lib/captions/multilingual-core";

const TE = "ఈ రోజు మా ఊరిలో పండుగ చాలా బాగా జరిగింది, అందరూ వచ్చారు. మీరు కూడా రండి!";
const EN = "Our village festival went beautifully today and everyone came. You should come too!";

describe("R1600 plan", () => {
  test("default (never chosen) is bilingual: Telugu + English; English alone for an English video", () => {
    expect(planVersions(null, "te")).toEqual(["te", "en"]);
    expect(planVersions(undefined, "en")).toEqual(["en"]);
  });
  test("the four modes", () => {
    expect(planVersions({ mode: "original" }, "te")).toEqual(["te"]);
    expect(planVersions({ mode: "english" }, "te")).toEqual(["te", "en"]);
    expect(planVersions({ mode: "bilingual" }, "hi")).toEqual(["hi", "en"]);
    expect(planVersions({ mode: "custom", custom: "ta" }, "te")).toEqual(["te", "ta"]);
    // English video + an extra language the creator asked for
    expect(planVersions({ mode: "custom", custom: "hi" }, "en")).toEqual(["en", "hi"]);
    expect(planVersions({ mode: "nope" as never }, "te")).toEqual(["te", "en"]);
  });
  test("each place's default: English when asked, Both where it fits, else the video's language", () => {
    const vs = [{ lang: "te", text: TE }, { lang: "en", text: EN }];
    expect(defaultChoice("instagram", { mode: "bilingual" }, vs)).toBe("combined");
    expect(defaultChoice("instagram", { mode: "english" }, vs)).toBe("english");
    expect(defaultChoice("instagram", { mode: "original" }, vs)).toBe("original");
    expect(defaultChoice("instagram", { mode: "bilingual" }, [vs[0]!])).toBe("original");
  });
});

describe("R1600 verdicts", () => {
  test("a version in the wrong script is turned down", () => {
    expect(versionProblem("te", TE)).toBeNull();
    expect(versionProblem("en", EN)).toBeNull();
    expect(versionProblem("te", EN)).toContain("Telugu");
    expect(versionProblem("en", TE)).toContain("English");
    expect(versionProblem("hi", TE)).toContain("Devanagari");
    expect(versionProblem("te", "")).toContain("no te");
    expect(versionProblem("en", "Too short")).toContain("only");
  });
  test("Telugu with English words mixed in is still Telugu; romanised originals need Latin", () => {
    expect(versionProblem("te", "ఈ రోజు మా shop opening చాలా బాగా జరిగింది అందరూ వచ్చారు")).toBeNull();
    expect(versionProblem("hi", "aaj hum market gaye the bahut maza aaya", "latin")).toBeNull();
    expect(versionProblem("hi", "आज हम बाजार गए थे बहुत मज़ा आया", "latin")).not.toBeNull();
  });
});

describe("R1600 hashtags", () => {
  test("case, accents and # repeats count once; bait and banned tags go", () => {
    expect(cleanTags("#Cafe #café #CAFE ##cafe")).toEqual(["#Cafe"]);
    expect(cleanTags("#viral #fyp #foryou #explore #trending #reels #streetfood")).toEqual(["#streetfood"]);
    expect(cleanTags("#streetfood #x", { bannedTags: ["streetfood"] })).toEqual([]);
    expect(tagKey("#ＴＥＬＵＧＵ")).toBe("telugu");
  });
  test("a romanised tag and the same tag in native script count once", () => {
    expect(skeleton("#telugu")).toBe(skeleton("#తెలుగు"));
    expect(skeleton("#hyderabad")).toBe(skeleton("#హైదరాబాద్"));
    expect(mergeTags(["#తెలుగు #పండుగ", "#telugu #festival #villagelife"])).toEqual(["#తెలుగు", "#పండుగ", "#festival", "#villagelife"]);
  });
  test("each platform's limits: YouTube at most 15, Threads one, X none in the tag field", () => {
    const many = Array.from({ length: 40 }, (_, i) => `#tag${i}`);
    expect(fitTags("youtube", many).length).toBeLessThanOrEqual(15);
    expect(fitTags("threads", many)).toHaveLength(1);
    expect(fitTags("x", many)).toEqual([]);
    expect(fitTags("instagram", many).length).toBeLessThanOrEqual(DEFAULT_RULES.platforms.instagram.tags[1]);
  });
  test("the watch's Hashtags line is split off", () => {
    expect(splitStory(`${TE}\nHashtags: #telugu #viral #festival`)).toEqual({ text: TE, tags: "#telugu #festival" });
    expect(splitStory(EN)).toEqual({ text: EN, tags: "" });
  });
});

describe("R1600 combine", () => {
  const vs = [
    { lang: "te", text: TE, tags: "#తెలుగు #పండుగ" },
    { lang: "en", text: EN, tags: "#telugu #festival" },
  ];
  test("original block, a blank line, English block, merged tags, under the limit", () => {
    const c = combine(vs, "instagram");
    expect(c.ok).toBe(true);
    expect(c.text).toBe(`${TE}\n\n${EN}`);
    expect(c.tags.split(" ")).toEqual(["#తెలుగు", "#పండుగ", "#festival"]);
    expect(platformLength("instagram", `${c.text}\n\n${c.tags}`)).toBeLessThanOrEqual(captionRoom("instagram"));
  });
  test("X can't take both long versions: it says so and falls back to one whole version", () => {
    const long = [
      { lang: "te", text: `${TE} ${TE} ${TE}` },
      { lang: "en", text: `${EN} ${EN}` },
    ];
    const c = combine(long, "x");
    expect(c.ok).toBe(false);
    expect(c.langs).toHaveLength(1);
    expect(c.why).toContain("280");
    expect(platformLength("x", c.text)).toBeLessThanOrEqual(280);
    expect(/[.!?।]$/.test(c.text)).toBe(true);
  });
  test("tags are dropped before a version is", () => {
    const tags = Array.from({ length: 20 }, (_, i) => `#topic${i}`).join(" ");
    const c = combine([{ lang: "te", text: TE, tags }, { lang: "en", text: EN }], "threads");
    expect(c.ok).toBe(true);
    expect(c.tags.split(" ").filter(Boolean).length).toBeLessThanOrEqual(1);
  });
  test("each place's source: English is written in English, Both needs no model", () => {
    const main = { text: TE, lang: "te" };
    expect(sourceFor("instagram", "english", vs, main)).toEqual({ text: EN, lang: "en", language: "en" });
    expect(sourceFor("instagram", "original", vs, main)).toEqual({ text: TE, lang: "te" });
    expect(sourceFor("instagram", "combined", vs, main).combined?.ok).toBe(true);
    expect(sourceFor("instagram", "english", [vs[0]!], main)).toEqual({ text: TE, lang: "te" });
  });
});
