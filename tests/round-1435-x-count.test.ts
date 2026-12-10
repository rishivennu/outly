/**
 * R1435: X counts a post the way twitter-text v3 does. Every weighted length case in twitter-text's own
 * conformance file (conformance/validate.yml, read 12-09) is below with the number X's parser gives, so our
 * count can be checked against it: ours is X's number or higher, never lower. The rest holds the X count to
 * one rule across the editor, the server, the planner and the publisher, and holds the cut to whole things.
 */
import { describe, expect, test } from "bun:test";
import { PLATFORM_META, countNote, platformCut, platformLength } from "../lib/domain";
import { bodyCount, checksFor, type Draft } from "../lib/client/checks";
import { copyLimitIssues } from "../lib/posts/limits";
import { bulkTargets } from "../lib/posts/bulk";
import { bodyRoom, clipTo } from "../components/create/deck-logic";
import { formatGate } from "../components/create/format-gate";
import { clampTo } from "../lib/try";

const draft = (o: Partial<Draft> = {}): Draft => ({ enabled: true, title: "", caption: "hi", description: "", hashtags: "", firstComment: "", note: "", reviewed: false, ...o });

/** The cases X's live settings produce (emoji counted as one thing): text, X's weighted length, the case name. */
const V3_CASES: [string, number, string][] = [
  ["Hi http://test.co", 26, "Regular Tweet with url"],
  ["http://test.co", 23, "Just url"],
  ["285 chars" + "-xxxxxxxxxx".repeat(25) + "-", 285, "Long tweet, overflow at char index 280"],
  ["285 chars- http://www.twitter.com/jack " + "xxxxxxxxxx-".repeat(24), 299, "Long tweet with url in the middle, overflow at char index 284"],
  ["xxxxxxxxxx-".repeat(24) + " http://www.twitter.com/jack ", 289, "Long tweet with url at the end, overflow at char index 265"],
  ["https://www.twitter.com/aloha ".repeat(10), 240, "10 url string, no overflow"],
  ["故人西辞黄鹤楼，烟花三月下扬州。孤帆远影碧空尽，唯见长江天际流。朱雀桥边野草花，乌衣巷口夕阳斜。旧时王谢堂前燕，飞入寻常百姓家。朝辞白帝彩云间，千里江陵一日还。两岸猿声啼不住，轻舟已过万重山。泪湿罗巾梦不成，夜深前殿按歌声。红颜未老恩先断，斜倚薰笼坐到明。独在异乡为异客，每逢佳节倍思亲。遥知兄弟登高处，遍插茱萸少一人。", 320, "160 CJK char, overflow at char index 140"],
  ["😷".repeat(160), 320, "160 emoji char, overflow at char index 140"],
  ["the故人西辞黄鹤楼，烟花三月下扬州。孤帆远影碧空尽，唯见长江天际流。朱雀桥边野草花，乌衣巷口夕阳斜。旧时王谢堂前燕，飞入寻常百姓家。朝辞白帝彩云间，千里江陵一日还。两岸猿声啼不住，轻舟已过万重山。泪湿罗巾梦不成，夜深前殿按歌声。红颜未老恩先断，斜倚薰笼坐到明。独在异乡为异客，每逢佳节倍思亲。遥知兄弟登高处，遍插茱萸少一人。", 323, "3 latin char + 160 CJK char, overflow at char index 141"],
  ["282 chars" + "-xxxxxxxxxx".repeat(24) + "-xxxxxÁx", 281, "282 chars with a normalized character within valid range but outside 280"],
  ["H🐱☺👨\u200d👩\u200d👧\u200d👦", 7, "Count a mix of single byte single word, and double word unicode characters"],
  ["😷👾😡🔥💩", 10, "Count unicode emoji chars inside the basic multilingual plane"],
  ["🙋🏽👨\u200d🎤", 4, "Count unicode emoji chars outside the basic multilingual plane with skin tone modifiers"],
  ["This is a tweet with general punctuation characters: \u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u200b ‐ ‑ ‒ – — ― ‖  ‗ ‘ ’ ‚ ‛ “ ” „ ‟ ′ ″ ‴ ‵ ‶ ‷", 110, "Handle General Punctuation Characters with visible spaces(u2000-200A), no ZWJ/ZWNJ"],
  ["Long url with invalid domain labels and a short url: https://" + "somesuperlongurl".repeat(249) + ".com/foo https://" + "somesuperlongurl".repeat(249) + ".com/foo https://" + "somesuperlongurl".repeat(249) + ".com/foo https://validurl.com", 12079, "Handle long url with invalid domain labels and short url"],
  ["randomurl".repeat(7) + "s.com", 68, "Handle a 64 character domain without protocol"],
  ["あいうえおかきくけこ".repeat(12) + " http://" + "あいうえおかきくけこ".repeat(5) + "あいう.com", 358, "Do not allow > 140 CJK characters by virtue of CJK chars greater than 63 punycode encoded chars in the host"],
  ["あいうえおかきくけこ".repeat(12) + " http://" + "あいうえおかきくけこ".repeat(5) + "あい.com", 264, "Allow > 140 CJK characters by virtue of CJK chars less than 63 punycode encoded chars in the host"],
  ["👨\u200d👩\u200d👧\u200d👦".repeat(140), 280, "140 family emoji"],
  ["1⃣", 2, "Emoji with a leading character in the latin range is counted as 2"],
  ["Unicode 10.0 emoji: 🤪; 🧕; 🧕🏾; 🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}", 34, "Unicode 10.0 emoji"],
  ["Unicode 9.0 emoji: 🤠; 💃; 💃🏾", 29, "Unicode 9.0 emoji"],
  ["ABC\u202a\uffffABC\ufffe", 12, "Handle invalid characters"],
  ["\u2066\u202ahttp://foobar.پاکستان/\u202c\u2069", 31, "Tweet text containing directional characters should be considered valid"],
];

/** The older settings, kept in the same file: identical text, but every emoji counted code point by code point. */
const V2_CASES: [string, number, string][] = [
  ["Hi http://test.co", 26, "Regular Tweet with url"],
  ["http://test.co", 23, "Just url"],
  ["285 chars" + "-xxxxxxxxxx".repeat(25) + "-", 285, "Long tweet, overflow at char index 280"],
  ["285 chars- http://www.twitter.com/jack " + "xxxxxxxxxx-".repeat(24), 299, "Long tweet with url in the middle, overflow at char index 284"],
  ["xxxxxxxxxx-".repeat(24) + " http://www.twitter.com/jack ", 289, "Long tweet with url at the end, overflow at char index 265"],
  ["https://www.twitter.com/aloha ".repeat(10), 240, "10 url string, no overflow"],
  ["故人西辞黄鹤楼，烟花三月下扬州。孤帆远影碧空尽，唯见长江天际流。朱雀桥边野草花，乌衣巷口夕阳斜。旧时王谢堂前燕，飞入寻常百姓家。朝辞白帝彩云间，千里江陵一日还。两岸猿声啼不住，轻舟已过万重山。泪湿罗巾梦不成，夜深前殿按歌声。红颜未老恩先断，斜倚薰笼坐到明。独在异乡为异客，每逢佳节倍思亲。遥知兄弟登高处，遍插茱萸少一人。", 320, "160 CJK char, overflow at char index 140"],
  ["😷".repeat(160), 320, "160 emoji char, overflow at char index 140"],
  ["the故人西辞黄鹤楼，烟花三月下扬州。孤帆远影碧空尽，唯见长江天际流。朱雀桥边野草花，乌衣巷口夕阳斜。旧时王谢堂前燕，飞入寻常百姓家。朝辞白帝彩云间，千里江陵一日还。两岸猿声啼不住，轻舟已过万重山。泪湿罗巾梦不成，夜深前殿按歌声。红颜未老恩先断，斜倚薰笼坐到明。独在异乡为异客，每逢佳节倍思亲。遥知兄弟登高处，遍插茱萸少一人。", 323, "3 latin char + 160 CJK char, overflow at char index 141"],
  ["ÁB", 2, "'Á' is normalized into 1 char"],
  ["Aשּׁ", 4, "שּׁ is normalized into 3 chars"],
  ["282 chars" + "-xxxxxxxxxx".repeat(24) + "-xxxxxÁx", 281, "282 chars with a normalized character within valid range but outside 280"],
  ["H🐱☺👨\u200d👩\u200d👧\u200d👦", 16, "Count a mix of single byte single word, and double word unicode characters"],
  ["😷👾😡🔥💩", 10, "Count unicode emoji chars inside the basic multilingual plane"],
  ["🙋🏽👨\u200d🎤", 9, "Count unicode emoji chars outside the basic multilingual plane with skin tone modifiers"],
  ["This is a tweet with general punctuation characters: \u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u200b\u200c\u200d ‐ ‑ ‒ – — ― ‖  ‗ ‘ ’ ‚ ‛ “ ” „ ‟ ′ ″ ‴ ‵ ‶ ‷", 112, "Handle General Punctuation Characters with visible spaces(u2000-200A)"],
  ["Long url with invalid domain labels and a short url: https://" + "somesuperlongurl".repeat(249) + ".com/foo https://" + "somesuperlongurl".repeat(249) + ".com/foo https://" + "somesuperlongurl".repeat(249) + ".com/foo https://validurl.com", 12079, "Handle long url with invalid domain labels and short url"],
  ["randomurl".repeat(7) + "s.com", 68, "Handle a 64 character domain without protocol"],
  ["あいうえおかきくけこ".repeat(12) + " http://" + "あいうえおかきくけこ".repeat(5) + "あいう.com", 358, "Do not allow > 140 CJK characters by virtue of CJK chars greater than 63 punycode encoded chars in the host"],
  ["あいうえおかきくけこ".repeat(12) + " http://" + "あいうえおかきくけこ".repeat(5) + "あい.com", 264, "Allow > 140 CJK characters by virtue of CJK chars less than 63 punycode encoded chars in the host"],
];

const FAM = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}"; // family: 11 code points, counts 2
const LINK = "https://example.com/a-very-long-path-that-x-shortens"; // 52 characters, counts 23
const graphemes = (s: string) => [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s)].map((g) => g.segment);

describe("R1435 the rule, against twitter-text's own cases", () => {
  test("every weighted length case X publishes: ours is its number or higher, never lower", () => {
    const equal: string[] = [];
    const higher: string[] = [];
    for (const [text, want, desc] of V3_CASES) {
      const ours = platformLength("x", text);
      expect(ours).toBeGreaterThanOrEqual(want);
      (ours === want ? equal : higher).push(`${desc}: X ${want}, ours ${ours}`);
    }
    expect(V3_CASES).toHaveLength(24);
    expect(higher).toEqual([]);
    expect(equal).toHaveLength(24);
  });

  test("the older settings in the same file differ only where they count an emoji code point by code point", () => {
    const lower: string[] = [];
    let equal = 0;
    for (const [text, want, desc] of V2_CASES) {
      const ours = platformLength("x", text);
      if (ours === want) equal++;
      else if (ours < want) lower.push(desc);
      else throw new Error(`higher than the old settings: ${desc}`);
    }
    expect(equal).toBe(18);
    expect(lower).toEqual([
      "Count a mix of single byte single word, and double word unicode characters",
      "Count unicode emoji chars outside the basic multilingual plane with skin tone modifiers",
    ]);
  });

  test("the pieces of the rule, one at a time", () => {
    expect(platformLength("x", "hello")).toBe(5);
    expect(platformLength("x", "\u3053".repeat(10))).toBe(20); // Japanese: 2 each
    expect(platformLength("x", "\uC548\uB155\uD558\uC138\uC694")).toBe(10); // Hangul: 2 each
    expect(platformLength("x", "caf\u00e9")).toBe(4);
    expect(platformLength("x", "cafe\u0301")).toBe(4); // NFC first, so the accent joins the e
    expect(platformLength("x", "\u2014 \u2019 \u2032")).toBe(5); // the punctuation X counts as 1
    expect(platformLength("x", "\u{1F600}")).toBe(2);
    expect(platformLength("x", FAM)).toBe(2);
    expect(platformLength("x", "\u{1F64B}\u{1F3FD}")).toBe(2); // skin tone
    expect(platformLength("x", "\u{1F1FA}\u{1F1F8}")).toBe(2); // flag
    expect(platformLength("x", "1\u20E3")).toBe(2); // keycap
    expect(platformLength("x", LINK)).toBe(23);
    expect(platformLength("x", "http://t.co")).toBe(23); // never less than 23, short as it is
    expect(platformLength("x", "see example.com")).toBe(4 + 23); // a link without its protocol
    expect(platformLength("x", "www.example.com/path?q=1#top")).toBe(23);
    expect(platformLength("x", "example.com. Then more")).toBe(23 + ". Then more".length);
    expect(platformLength("x", "3.5 is not a link")).toBe(17);
    expect(platformLength("x", "me@example.com")).toBe(14); // an address is not a link
    expect(platformLength("x", "ends.")).toBe(5);
  });

  test("a mixed post adds up the way X does", () => {
    const text = `Shipping today ${"\u{1F680}"} ${FAM} ${LINK} \u3053\u3093\u3080`;
    expect(platformLength("x", text)).toBe(15 + 2 + 1 + 2 + 1 + 23 + 1 + 6);
    expect(bodyCount("x", draft({ caption: text, hashtags: "#ignored" }))).toBe(platformLength("x", text)); // X has no hashtags field
  });
});

describe("R1435 where we knowingly count higher", () => {
  test("a word, a dot and a word with no space counts as a link when the ending is one we do not know", () => {
    expect(platformLength("x", "ends.Then")).toBe(23); // 9 characters, so 14 higher than X
    expect(platformLength("x", "ends.Then".toLowerCase())).toBe(23);
  });

  test("a long address with a host X refuses is counted letter by letter, like X", () => {
    const bad = `http://${"a".repeat(64)}.com`;
    expect(platformLength("x", bad)).toBe(bad.length);
  });

  test("two regional letters that are not a country are counted letter by letter", () => {
    expect(platformLength("x", "\u{1F1E6}\u{1F1E6}")).toBe(4); // X: 4 as well, since it has no such flag
  });
});

describe("R1435 the limit, everywhere it is read", () => {
  const over = (caption: string) => checksFor("x", draft({ caption }), null).filter((c) => c.level === "error");

  test("200 Japanese characters are refused, and the message says why the number is higher", () => {
    const text = "\u3053".repeat(200);
    expect(platformLength("x", text)).toBe(400);
    expect(over(text).map((c) => c.text)).toEqual(["120 characters over X's limit. X counts some letters as two and every link as 23."]);
    expect(copyLimitIssues({ platform: "x", caption: text }).map((i) => i.message)).toEqual([
      "The X caption is 120 characters over its 280 character limit. X counts some letters as two and every link as 23.",
    ]);
  });

  test("250 letters and a 60 character link are accepted", () => {
    const text = `${"a".repeat(250)} https://example.com/${"b".repeat(39)}`;
    expect(text.length).toBe(310);
    expect(platformLength("x", text)).toBe(274);
    expect(over(text)).toEqual([]);
    expect(copyLimitIssues({ platform: "x", caption: text })).toEqual([]);
  });

  test("40 family emoji are accepted, 141 are not", () => {
    expect(platformLength("x", FAM.repeat(40))).toBe(80);
    expect(over(FAM.repeat(40))).toEqual([]);
    expect(over(FAM.repeat(141))).toHaveLength(1);
  });

  test("the first reply is held to 280 the same way", () => {
    const fc = "\u3053".repeat(150);
    const errs = checksFor("x", draft({ firstComment: fc }), null).filter((c) => c.field === "firstComment");
    expect(errs.map((c) => c.text)).toEqual(["First reply is 20 characters over X's limit. X counts some letters as two and every link as 23."]);
    expect(copyLimitIssues({ platform: "x", caption: "hi", firstComment: fc }).map((i) => i.message)).toEqual([
      "The first reply on X is 20 characters over its 280 character limit. X counts some letters as two and every link as 23.",
    ]);
  });

  test("the planner folds hashtags into the X post only when they fit as X counts them", () => {
    const [plain] = bulkTargets({ caption: "a".repeat(250), hashtags: "#one #two" }, ["x"]);
    expect(plain.caption).toBe(`${"a".repeat(250)} #one #two`);
    const [tight] = bulkTargets({ caption: "\u3053".repeat(136), hashtags: "#one #two" }, ["x"]);
    expect(tight.caption).toBe("\u3053".repeat(136)); // 272 as X counts it, so the 10 the hashtags add would push it over
    const [cut] = bulkTargets({ caption: "\u3053".repeat(200), hashtags: "" }, ["x"]);
    expect(platformLength("x", cut.caption!)).toBeLessThanOrEqual(280);
    expect(cut.caption!.endsWith("\u2026")).toBe(true);
  });

  test("the photo and carousel gate counts X the same way", () => {
    const slide = { status: "done" as const, mimeType: "image/jpeg", width: 1080, height: 1350, size: 1000 } as never;
    const gate = (caption: string) => formatGate("photo", [slide], { caption, hashtags: "" }, [{ platform: "x", connected: true }]);
    expect(gate("\u3053".repeat(140)).errors).toEqual([]);
    expect(gate("\u3053".repeat(200)).errors).toEqual([
      "The caption is 400 characters with its hashtags. X counts some letters as two and every link as 23. X takes up to 280.",
    ]);
  });

  test("the composer's room and its cut read the X count", () => {
    expect(bodyRoom("x", { hashtags: "#ignored" })).toBe(280);
    expect(platformLength("x", clipTo("\u3053".repeat(200), 280, "x"))).toBeLessThanOrEqual(280);
    expect(clipTo("short", 280, "x")).toBe("short");
  });

  test("the note is one sentence, only where the count is not what the creator typed", () => {
    expect(countNote("x", "\u3053".repeat(200))).toBe(" X counts some letters as two and every link as 23.");
    expect(countNote("x", `hi ${LINK}`)).toBe(" X counts some letters as two and every link as 23.");
    expect(countNote("x", "plain words")).toBe("");
    expect(countNote("instagram", "\u3053\u{1F600}")).toBe("");
    expect(countNote("threads", "\u{1F600}")).toBe(" Threads counts an emoji as more than one.");
    expect(countNote("x", "\u3053").includes("-")).toBe(false);
  });
});

describe("R1435 the editor and the server agree", () => {
  test("600 random posts: the same number and the same verdict on both sides", () => {
    const pieces = ["a", "\u3053", "\u{1F600}", FAM, "\u{1F1FA}\u{1F1F8}", " ", LINK, "example.com", "ends.Then", "caf\u00e9", "\u2014", "1\u20E3"];
    let rnd = 97;
    const next = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648);
    for (let i = 0; i < 600; i++) {
      let text = "";
      for (let k = next() % 40; k > 0; k--) text += pieces[next() % pieces.length];
      const editor = bodyCount("x", draft({ caption: text }));
      const server = copyLimitIssues({ platform: "x", caption: text });
      expect(editor).toBe(platformLength("x", text));
      expect(server.length > 0).toBe(editor > 280);
      expect(checksFor("x", draft({ caption: text || "hi" }), null).some((c) => c.level === "error" && c.field === "body")).toBe(editor > 280);
    }
  });
});

describe("R1435 the cut", () => {
  const PIECES = ["hello", "\u{1F600}", LINK, FAM, "\u{1F1FA}\u{1F1F8}", "example.com", "\u3053\u3093", "bye"];
  const TEXT = PIECES.join(" ");

  test("never over 280 as X counts it, however the post is built", () => {
    const text = `${"\u3053".repeat(100)} ${LINK} ${FAM.repeat(30)} ${"z".repeat(200)}`;
    for (const limit of [0, 1, 2, 3, 23, 24, 100, 279, 280]) {
      const cut = platformCut("x", text, limit);
      expect(platformLength("x", cut)).toBeLessThanOrEqual(limit);
      expect(text.normalize().startsWith(cut)).toBe(true);
    }
  });

  test("never inside a link and never inside an emoji, at every limit", () => {
    const atomic = PIECES.filter((p) => p !== "hello" && p !== "bye" && p !== "\u3053\u3093");
    for (let limit = 0; limit <= 120; limit++) {
      const cut = platformCut("x", TEXT, limit);
      expect(platformLength("x", cut)).toBeLessThanOrEqual(limit);
      for (const piece of atomic) {
        const at = TEXT.indexOf(piece);
        expect(cut.length <= at || cut.length >= at + piece.length).toBe(true);
      }
      expect(graphemes(TEXT).join("")).toBe(TEXT);
      expect(graphemes(cut).every((g) => TEXT.includes(g))).toBe(true);
    }
  });

  test("a 280 cut of a long post is a whole post X will take", () => {
    const text = `${FAM.repeat(200)}${LINK}`;
    const cut = platformCut("x", text, 280);
    expect(platformLength("x", cut)).toBe(280);
    expect(cut).toBe(FAM.repeat(140));
  });
});

describe("R1435 no other platform moved, and long posts stay quick", () => {
  test("every other platform counts and cuts exactly as before", () => {
    const samples = ["plain words", `${FAM}\u3053`, `hi ${LINK}`, "cafe\u0301"];
    for (const p of ["instagram", "youtube", "tiktok", "facebook", "linkedin"] as const)
      for (const s of samples) {
        expect(platformLength(p, s)).toBe(s.length);
        expect(platformCut(p, s, 5)).toBe(s.slice(0, 5));
      }
    for (const s of samples) expect(platformLength("threads", s)).toBe([...s].reduce((n, c) => n + (/[\p{Extended_Pictographic}\u200D]/u.test(c) ? new TextEncoder().encode(c).length : 1), 0));
  });

  test("100 KB of text is counted in one pass", () => {
    const big = `${"word ".repeat(12000)}${`${LINK} `.repeat(400)}${"\u{1F600}".repeat(4000)}${"a-".repeat(10000)}`;
    expect(big.length).toBeGreaterThan(100_000);
    const started = Date.now();
    expect(platformLength("x", big)).toBeGreaterThan(0);
    expect(platformCut("x", big, 280)).toHaveLength(280);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  test("X's limit is still the one in PLATFORM_META", () => {
    expect(PLATFORM_META.x.captionLimit).toBe(280);
  });
});
