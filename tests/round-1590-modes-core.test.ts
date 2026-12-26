/**
 * R1590 the Clipper's modes (lib/clipper/modes-core, pure and client-safe):
 *  - Sequential Split: 8 min in 10 parts is about 48 s each, 10 min in 10 and 15 min in 15 are 60 s; the parts cover
 *    the whole video end to end, in order, with nothing skipped or repeated, and smart points move to a nearby
 *    sentence end (and key frame) without breaking that;
 *  - the AI switches: Split starts with everything off, Raw Split runs no AI at all, a score only exists in AI mode;
 *  - a part is copied as it is (remux) only when nothing changes the picture and both cuts sit on key frames;
 *  - re-encodes keep the source's detail up to the device's checked size, never under 1080;
 *  - names, the series line, the main button's label and the saved preferences.
 */
import { describe, expect, test } from "bun:test";
import {
  addCut,
  aiWork,
  DEFAULT_PREFS,
  defaultEnhancements,
  effectiveEnhancements,
  ENHANCEMENTS,
  estimateClips,
  evenCuts,
  generateLabel,
  keepQualityP,
  mergeRanges,
  moveCut,
  moveRange,
  needsTranscript,
  PART_MAX_SEC,
  PART_MIN_SEC,
  partCountFor,
  partName,
  partsFromCuts,
  perPartSec,
  prefsOf,
  rangeProblem,
  removeCut,
  renderPath,
  smartCuts,
  splitOf,
  splitProblem,
  splitRange,
  withSeriesTag,
  type ModeConfig,
} from "../lib/clipper/modes-core";

const split = (parts: number) => splitOf({ by: "parts", parts });

describe("sequential split", () => {
  test("the user's examples: 8 min / 10, 10 min / 10, 15 min / 15", () => {
    expect(partCountFor(480, split(10))).toBe(10);
    expect(perPartSec(480, 10)).toBe(48);
    expect(partCountFor(600, split(10))).toBe(10);
    expect(perPartSec(600, 10)).toBe(60);
    expect(partCountFor(900, split(15))).toBe(15);
    expect(perPartSec(900, 15)).toBe(60);
    expect(partCountFor(600, splitOf({ by: "duration", targetSec: 60 }))).toBe(10);
    expect(partCountFor(470, splitOf({ by: "duration", targetSec: 60 }))).toBe(8);
  });

  test("even parts cover the whole video, in order, with nothing skipped or repeated", () => {
    const parts = partsFromCuts(480, evenCuts(480, 10));
    expect(parts.length).toBe(10);
    expect(parts[0]).toEqual({ seq: 1, start: 0, end: 48 });
    expect(parts[9]).toEqual({ seq: 10, start: 432, end: 480 });
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.start).toBe(parts[i - 1]!.end);
    expect(parts.map((p) => p.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(splitProblem(parts, 480)).toBeNull();
  });

  test("splitProblem names a gap, an overlap, a late start, a short end and a too-short part", () => {
    const ok = partsFromCuts(120, [40, 80]);
    expect(splitProblem(ok, 120)).toBeNull();
    expect(splitProblem([ok[0]!, { ...ok[1]!, start: 41 }, ok[2]!], 120)).toMatch(/doesn't start where part 1 ends/);
    expect(splitProblem([ok[0]!, { ...ok[1]!, start: 39 }, ok[2]!], 120)).toMatch(/doesn't start where/);
    expect(splitProblem([{ ...ok[0]!, start: 2 }, ok[1]!, ok[2]!], 120)).toMatch(/start at the beginning/);
    expect(splitProblem([ok[0]!, ok[1]!, { ...ok[2]!, end: 110 }], 120)).toMatch(/run to the end/);
    expect(splitProblem(partsFromCuts(120, [3, 80]), 120)).toMatch(/shorter than/);
    expect(splitProblem([ok[2]!, ok[1]!, ok[0]!], 120)).not.toBeNull();
  });

  test("a part never runs over the longest allowed, a short video never makes sub-minimum parts", () => {
    expect(partCountFor(3600, split(2))).toBe(Math.ceil(3600 / PART_MAX_SEC));
    expect(partCountFor(30, split(10))).toBe(Math.floor(30 / PART_MIN_SEC));
    expect(partCountFor(0, split(10))).toBe(0);
  });

  test("smart points move to the best nearby sentence end, then onto a key frame", () => {
    const even = evenCuts(480, 10);
    // A clear sentence end 2 s after the first even point, a weak one closer, one too far away to count.
    const boundaries = [
      { at: 47.5, score: 0.2 },
      { at: 50, score: 1 },
      { at: 70, score: 1 },
    ];
    const cuts = smartCuts(480, 10, { boundaries });
    expect(cuts[0]).toBe(50);
    expect(cuts.slice(1)).toEqual(even.slice(1));
    expect(smartCuts(480, 10, { boundaries, keyframes: [49.6, 96.3] }).slice(0, 2)).toEqual([49.6, 96.3]);
    // Off: the even points, untouched.
    expect(smartCuts(480, 10, { boundaries, keyframes: [49.6], smart: false })).toEqual(even);
  });

  test("smart points never cross, never leave a part under the minimum, and still cover everything", () => {
    const dense = Array.from({ length: 400 }, (_, i) => ({ at: i * 0.3, score: (i * 37) % 10 / 10 }));
    for (const parts of [2, 7, 12, 18, 20]) {
      const cuts = smartCuts(90, parts, { boundaries: dense, keyframes: dense.map((b) => b.at + 0.1) });
      expect(splitProblem(partsFromCuts(90, cuts), 90)).toBeNull();
      // 90 s holds 18 parts of 5 s at most: asking for 20 gives 18.
      expect(cuts.length + 1).toBe(Math.min(parts, 18));
    }
  });

  test("hand edits to split points stay in order with room for the shortest part", () => {
    const cuts = [40, 80];
    expect(moveCut(cuts, 0, 100, 120)).toEqual([80 - PART_MIN_SEC, 80]);
    expect(moveCut(cuts, 1, 0, 120)).toEqual([40, 40 + PART_MIN_SEC]);
    expect(moveCut(cuts, 0, 30, 120)).toEqual([30, 80]);
    expect(addCut(cuts, 60, 120)).toEqual([40, 60, 80]);
    expect(addCut(cuts, 42, 120)).toEqual(cuts);
    expect(removeCut(cuts, 0, 120)).toEqual([80]);
    expect(removeCut([300, 700], 0, 1000)).toEqual([300, 700]);
  });
});

describe("enhancement switches", () => {
  test("Split starts with nothing on; AI with its analysis; each key is a boolean", () => {
    const s = defaultEnhancements("split");
    expect(ENHANCEMENTS.every((k) => s[k] === false)).toBe(true);
    const ai = defaultEnhancements("ai");
    expect(ai.viralScore && ai.hookDetection && ai.subtitles).toBe(true);
    expect(ai.silenceRemoval).toBe(false);
    expect(defaultEnhancements("manual").viralScore).toBe(false);
  });

  test("effective switches: score and hook only in AI mode, animated needs subtitles, Raw Split is all off", () => {
    const all = Object.fromEntries(ENHANCEMENTS.map((k) => [k, true])) as ReturnType<typeof defaultEnhancements>;
    const sp = effectiveEnhancements("split", all);
    expect(sp.viralScore || sp.hookDetection).toBe(false);
    expect(sp.subtitles && sp.branding).toBe(true);
    const raw = effectiveEnhancements("split", all, true);
    expect(ENHANCEMENTS.some((k) => raw[k])).toBe(false);
    expect(effectiveEnhancements("ai", { ...all, subtitles: false }).animatedCaptions).toBe(false);
  });

  test("no AI call when nothing needs one: Raw Split and a plain split skip transcription", () => {
    const cfg = (o: Partial<ModeConfig>): ModeConfig => ({ mode: "split", enhance: defaultEnhancements("split"), raw: false, output: "original", ...o });
    expect(needsTranscript(cfg({}))).toBe(false);
    expect(aiWork(cfg({}))).toEqual([]);
    expect(aiWork(cfg({ raw: true, enhance: { ...defaultEnhancements("split"), subtitles: true, hashtags: true } }))).toEqual([]);
    expect(needsTranscript(cfg({ enhance: { ...defaultEnhancements("split"), subtitles: true } }))).toBe(true);
    expect(aiWork(cfg({ enhance: { ...defaultEnhancements("split"), hashtags: true } }))).toEqual(["transcription", "hashtags"]);
    expect(needsTranscript({ mode: "ai", enhance: defaultEnhancements("ai"), raw: false, output: "9:16" })).toBe(true);
    expect(aiWork({ mode: "ai", enhance: defaultEnhancements("ai"), raw: false, output: "9:16" })).toContain("moment detection");
  });
});

describe("render path and quality", () => {
  const plain: ModeConfig = { mode: "split", enhance: defaultEnhancements("split"), raw: true, output: "original" };
  const kf = [0, 2, 4, 48, 96, 100];

  test("a plain part on key frames is copied; anything else is re-encoded, with the reason", () => {
    expect(renderPath({ start: 0, end: 48 }, plain, { duration: 120, keyframes: kf, copyable: true }).path).toBe("remux");
    expect(renderPath({ start: 96, end: 120 }, plain, { duration: 120, keyframes: kf, copyable: true }).path).toBe("remux");
    expect(renderPath({ start: 48.01, end: 96 }, plain, { duration: 120, keyframes: kf, copyable: true }).path).toBe("remux");
    expect(renderPath({ start: 47, end: 96 }, plain, { duration: 120, keyframes: kf, copyable: true }).reason).toMatch(/start/);
    expect(renderPath({ start: 48, end: 90 }, plain, { duration: 120, keyframes: kf, copyable: true }).reason).toMatch(/end/);
    expect(renderPath({ start: 0, end: 48 }, plain, { duration: 120, keyframes: null, copyable: true }).path).toBe("encode");
    expect(renderPath({ start: 0, end: 48 }, plain, { duration: 120, keyframes: kf, copyable: false }).path).toBe("encode");
    expect(renderPath({ start: 0, end: 48 }, { ...plain, output: "9:16" }, { duration: 120, keyframes: kf, copyable: true }).path).toBe("encode");
    const subs = { ...plain, raw: false, enhance: { ...plain.enhance, subtitles: true } };
    expect(renderPath({ start: 0, end: 48 }, subs, { duration: 120, keyframes: kf, copyable: true }).path).toBe("encode");
  });

  test("re-encodes keep the source's detail up to the device's checked size, never under 1080", () => {
    expect(keepQualityP({ width: 1920, height: 1080 }, "original", 2160)).toBe(1080);
    expect(keepQualityP({ width: 3840, height: 2160 }, "original", 2160)).toBe(2160);
    expect(keepQualityP({ width: 3840, height: 2160 }, "original", 1440)).toBe(1440);
    expect(keepQualityP({ width: 2560, height: 1440 }, "original", 2160)).toBe(1440);
    // 9:16 out of a 4K landscape keeps a 1215 px wide crop: 1440 holds it.
    expect(keepQualityP({ width: 3840, height: 2160 }, "9:16", 2160)).toBe(1440);
    expect(keepQualityP({ width: 1920, height: 1080 }, "9:16", 2160)).toBe(1080);
    expect(keepQualityP({ width: 2160, height: 3840 }, "9:16", 2160)).toBe(2160);
    expect(keepQualityP({ width: 640, height: 360 }, "original", 2160)).toBe(1080);
    expect(keepQualityP({ width: 3840, height: 2160 }, "original", 720)).toBe(720);
  });
});

describe("manual ranges", () => {
  const list = [
    { id: "a", start: 0, end: 20 },
    { id: "b", start: 30, end: 50 },
    { id: "c", start: 60, end: 90 },
  ];
  test("check, merge, reorder and split", () => {
    expect(rangeProblem({ start: 10, end: 12 }, 100)).toMatch(/at least/);
    expect(rangeProblem({ start: 20, end: 10 }, 100)).toMatch(/start before/);
    expect(rangeProblem({ start: 90, end: 120 }, 100)).toMatch(/past the end/);
    expect(rangeProblem({ start: 0, end: 30 }, 100)).toBeNull();
    expect(mergeRanges(list, "a", "b")).toEqual([{ id: "a", start: 0, end: 50 }, list[2]]);
    expect(moveRange(list, 2, 0).map((r) => r.id)).toEqual(["c", "a", "b"]);
    expect(splitRange(list, "c", 75, "d")).toEqual([list[0], list[1], { id: "c", start: 60, end: 75 }, { id: "d", start: 75, end: 90 }]);
    expect(splitRange(list, "c", 62, "d")).toEqual(list);
  });
});

describe("names, labels and preferences", () => {
  test("part names, the series line and the main button", () => {
    expect(partName(1, 10)).toBe("Part 01");
    expect(partName(10, 10)).toBe("Part 10");
    expect(partName(7, 120)).toBe("Part 007");
    expect(withSeriesTag("", 1, 10)).toBe("Part 1 of 10");
    expect(withSeriesTag("My caption", 2, 10)).toBe("Part 2 of 10\n\nMy caption");
    expect(withSeriesTag(withSeriesTag("My caption", 2, 10), 2, 10)).toBe("Part 2 of 10\n\nMy caption");
    expect(generateLabel("split", 10)).toBe("Generate 10 Parts");
    expect(generateLabel("split", 10, true)).toBe("Split into 10 Parts");
    expect(generateLabel("ai", 0)).toBe("Generate AI Clips");
    expect(generateLabel("manual", 3)).toBe("Export 3 Selected Clips");
    expect(generateLabel("manual", 0)).toBe("Export Selected Clips");
    expect(estimateClips("split", 600, { split: split(10) })).toBe(10);
    expect(estimateClips("ai", 600, { target: 5 })).toBe(5);
  });

  test("preferences: junk falls back, each mode keeps its own switches", () => {
    expect(prefsOf(undefined)).toEqual(DEFAULT_PREFS);
    expect(prefsOf("x")).toEqual(DEFAULT_PREFS);
    const p = prefsOf({
      mode: "split",
      raw: true,
      enhance: { split: { subtitles: true, nope: true }, ai: { silenceRemoval: true } },
      split: { by: "duration", targetSec: 9999, parts: -3, smart: false },
      output: { split: "9:16", ai: "4:3" },
      brandText: "  @rishi   outlly  ",
      music: { mediaId: "../etc", volume: 9 },
    });
    expect(p.mode).toBe("split");
    expect(p.raw).toBe(true);
    expect(p.enhance.split.subtitles).toBe(true);
    expect(p.enhance.split.silenceRemoval).toBe(false);
    expect(p.enhance.ai.silenceRemoval).toBe(true);
    expect("nope" in p.enhance.split).toBe(false);
    expect(p.split).toEqual({ by: "duration", parts: 2, targetSec: PART_MAX_SEC, smart: false });
    expect(p.output).toEqual({ ai: "9:16", split: "9:16", manual: "9:16" });
    expect(p.brandText).toBe("@rishi outlly");
    expect(p.music).toEqual({ mediaId: null, name: null, volume: 0.6 });
  });
});
