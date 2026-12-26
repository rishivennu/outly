/**
 * R1590 the Clipper's setup rules (components/clipper/setup-core.ts), the same functions the four-step screen reads:
 *  - what the picked video can do: file type, size, length, and which modes fit it (AI listens up to 40 minutes,
 *    a split needs 10 s, subtitles and post captions need every word);
 *  - the summary after upload (size, quality, shape, length, the estimate of clips);
 *  - the brief's own split examples: 8 min in 10 parts is 48 s each, 10 min in 10 is 60 s, 15 min in 15 is 60 s;
 *  - choices become job settings: Raw Split is only cuts in the original frame, Split starts with nothing that removes
 *    content, branding and music need their words or track;
 *  - hand-set clips, and the steps and progress of a series run.
 */
import { describe, expect, test } from "bun:test";
import {
  choiceProblem,
  clockTenths,
  configOf,
  deviceProblem,
  estimateWords,
  evenLength,
  lengthWords,
  makingWords,
  modeProblem,
  parseClock,
  partsLine,
  pickProblem,
  planCuts,
  qualityWords,
  rangeAt,
  rangesProblem,
  seriesLabels,
  seriesProgress,
  seriesSteps,
  settingsFor,
  shapeWords,
  sizeWords,
} from "../components/clipper/setup-core";
import { DEFAULT_PREFS, DEFAULT_SPLIT, ENHANCEMENT_INFO, ENHANCEMENTS, prefsOf, type ClipPrefs } from "../lib/clipper/modes-core";

const prefs = (o: Record<string, unknown> = {}): ClipPrefs => prefsOf({ ...DEFAULT_PREFS, ...o });

describe("R1590 the picked video", () => {
  test("only a video, up to 1.5 GB and 2 hours, at least 10 seconds", () => {
    expect(pickProblem({ type: "image/png", size: 10, duration: 0 })).toMatch(/needs a video/);
    expect(pickProblem({ type: "video/mp4", size: 1.6 * 1024 ** 3, duration: 60 })).toMatch(/up to 1.5 GB/);
    expect(pickProblem({ type: "video/mp4", size: 1000, duration: 3 * 3600 })).toMatch(/up to 2 hours/);
    expect(pickProblem({ type: "video/mp4", size: 1000, duration: 5.6 })).toMatch(/5 seconds long. The Clipper needs at least 10/);
    expect(pickProblem({ type: "video/quicktime", size: 1000, duration: 600 })).toBeNull();
    // Some phones give no type for a video; the length check still runs.
    expect(pickProblem({ type: "", size: 1000, duration: 600 })).toBeNull();
  });

  test("which modes fit: AI listens up to 40 minutes, a split cuts any length, words need listening", () => {
    expect(modeProblem("ai", 50 * 60)).toMatch(/up to 40 minutes/);
    expect(modeProblem("ai", 20)).not.toBeNull();
    expect(modeProblem("ai", 600)).toBeNull();
    expect(modeProblem("split", 50 * 60)).toBeNull();
    expect(modeProblem("split", 8)).toMatch(/at least 10 seconds/);
    const raw = configOf(prefs({ raw: true }), "split");
    expect(modeProblem("split", 90 * 60, raw)).toBeNull();
    const withWords = configOf(prefs({ enhance: { split: { subtitles: true } } }), "split");
    expect(modeProblem("split", 90 * 60, withWords)).toMatch(/Turn those off to cut a longer video/);
    expect(modeProblem("manual", 90 * 60, configOf(prefs(), "manual"))).toMatch(/need every word/);
  });

  test("a browser that can't make video on the device can still do 9:16 without branding, music or pause cuts", () => {
    const split = configOf(prefs(), "split");
    expect(split.output).toBe("original");
    expect(deviceProblem(split, false)).toMatch(/original frame/);
    expect(deviceProblem(split, true)).toBeNull();
    expect(deviceProblem({ ...split, output: "9:16" }, false)).toBeNull();
    expect(deviceProblem({ ...split, output: "9:16", enhance: { ...split.enhance, silenceRemoval: true } }, false)).not.toBeNull();
    expect(deviceProblem(configOf(prefs(), "ai"), false)).toBeNull();
  });

  test("the summary after upload: size, quality, shape, length and the estimate", () => {
    expect(sizeWords(1.5 * 1024 ** 3)).toBe("1.5 GB");
    expect(sizeWords(250 * 1024 ** 2)).toBe("250 MB");
    expect(sizeWords(2.34 * 1024 ** 2)).toBe("2.3 MB");
    expect(sizeWords(500)).toBe("1 KB");
    expect(sizeWords(0)).toBe("");
    expect(qualityWords(3840, 2160)).toBe("4K");
    expect(qualityWords(1080, 1920)).toBe("1080p");
    expect(qualityWords(1280, 720)).toBe("720p");
    expect(qualityWords(640, 360)).toBe("360p");
    expect([shapeWords(1920, 1080), shapeWords(1080, 1920), shapeWords(1080, 1080), shapeWords(0, 0)]).toEqual(["Landscape", "Vertical", "Square", ""]);
    expect([lengthWords(48), lengthWords(72), lengthWords(600)]).toEqual(["48 s", "1 min 12 s", "10 min"]);
    expect(estimateWords("split", 480, { split: DEFAULT_SPLIT })).toBe("10 parts");
    expect(estimateWords("ai", 600)).toBe("Up to 5 clips");
    expect(estimateWords("ai", 30)).toBe("No clips: too short");
    expect(estimateWords("manual", 600)).toBe("You choose");
    expect(estimateWords("manual", 600, { ranges: 1 })).toBe("1 clip");
  });

  test("timeline times read and write to a tenth of a second", () => {
    expect([clockTenths(83.4), clockTenths(60), clockTenths(5.05), clockTenths(-2)]).toEqual(["1:23.4", "1:00", "0:05.1", "0:00"]);
    expect(parseClock("1:23.4")).toBe(83.4);
    expect(parseClock(" 83.4 ")).toBe(83.4);
    expect(parseClock("1:02:03")).toBe(3723);
    expect(parseClock("abc")).toBeNull();
    expect(parseClock("1:2:3:4")).toBeNull();
    expect(parseClock("")).toBeNull();
  });
});

describe("R1590 split points", () => {
  test("the brief's examples: 8 min / 10 = 48 s, 10 min / 10 = 60 s, 15 min / 15 = 60 s; by length works too", () => {
    expect(evenLength(480, { ...DEFAULT_SPLIT, parts: 10 })).toBe(48);
    expect(evenLength(600, { ...DEFAULT_SPLIT, parts: 10 })).toBe(60);
    expect(evenLength(900, { ...DEFAULT_SPLIT, parts: 15 })).toBe(60);
    expect(evenLength(600, { ...DEFAULT_SPLIT, by: "duration", targetSec: 60 })).toBe(60);
    expect(estimateWords("split", 900, { split: { ...DEFAULT_SPLIT, by: "duration", targetSec: 60 } })).toBe("15 parts");
  });

  test("even cuts cover the whole video in order; smart cuts stay near them", () => {
    const even = planCuts(480, { ...DEFAULT_SPLIT, parts: 10, smart: false }, null);
    expect(even).toEqual([48, 96, 144, 192, 240, 288, 336, 384, 432]);
    // A scene change 2 s after the first even point: the smart cut may move there, never far.
    const smart = planCuts(480, { ...DEFAULT_SPLIT, parts: 10, smart: true }, { keyframes: [0, 12, 24, 36, 50, 60, 72, 84, 98, 110], levels: null, hz: 10 });
    expect(smart).toHaveLength(9);
    for (let i = 0; i < smart.length; i++) {
      expect(smart[i]!).toBeGreaterThan(i ? smart[i - 1]! : 0);
      expect(Math.abs(smart[i]! - even[i]!)).toBeLessThanOrEqual(48 * 0.15 + 0.01);
    }
    expect(smart[smart.length - 1]!).toBeLessThan(480);
    expect(planCuts(480, { ...DEFAULT_SPLIT, parts: 1 }, null).length).toBeLessThanOrEqual(1);
  });

  test("the parts line says how long each part is", () => {
    expect(partsLine([])).toBe("No parts");
    expect(partsLine([{ start: 0, end: 48 }, { start: 48, end: 96 }])).toBe("2 parts, about 48 s each");
    expect(partsLine([{ start: 0, end: 44 }, { start: 44, end: 96 }, { start: 96, end: 144 }])).toBe("3 parts, 44 s to 52 s");
  });
});

describe("R1590 choices to settings", () => {
  test("Sequential Split starts with nothing that removes content; Raw Split is only cuts in the original frame", () => {
    const removing = ENHANCEMENTS.filter((k) => ENHANCEMENT_INFO[k].removes);
    expect(removing).toContain("silenceRemoval");
    const split = configOf(prefs(), "split");
    for (const k of removing) expect(split.enhance[k]).toBe(false);
    const all = Object.fromEntries(ENHANCEMENTS.map((k) => [k, true]));
    const raw = configOf(prefs({ raw: true, output: { split: "9:16" }, enhance: { split: all } }), "split");
    expect(raw.raw).toBe(true);
    expect(raw.output).toBe("original");
    expect(ENHANCEMENTS.some((k) => raw.enhance[k])).toBe(false);
    // Raw only means something for a split.
    expect(configOf(prefs({ raw: true }), "ai").raw).toBe(false);
  });

  test("the job settings: AI keeps everything it had; switches shape subtitles, branding and music", () => {
    const ai = settingsFor(prefs(), "ai");
    expect(ai.mode).toBe("ai");
    expect(ai.subtitle).toEqual({ style: "pop", pos: "bottom", burn: true });
    expect(ai.brandText).toBe("");
    expect(ai.music).toBeNull();
    const plain = settingsFor(prefs({ enhance: { split: { subtitles: true } } }), "split");
    expect(plain.subtitle).toEqual({ style: "clean", pos: "bottom", burn: true });
    const branded = settingsFor(prefs({ brandText: "@me", music: { mediaId: "media_12345678", name: "Song", volume: 0.2 }, enhance: { manual: { subtitles: true, branding: true, music: true } } }), "manual");
    expect(branded.brandText).toBe("@me");
    expect(branded.music).toEqual({ mediaId: "media_12345678", volume: 0.2 });
    // Branding off: the saved handle is not sent.
    expect(settingsFor(prefs({ brandText: "@me" }), "manual").brandText).toBe("");
  });

  test("branding needs its words and music needs a track", () => {
    expect(choiceProblem(prefs(), "ai")).toBeNull();
    expect(choiceProblem(prefs({ enhance: { manual: { branding: true } } }), "manual")).toMatch(/Type the name or handle/);
    expect(choiceProblem(prefs({ enhance: { manual: { music: true } } }), "manual")).toMatch(/Pick a track/);
    expect(choiceProblem(prefs({ raw: true, enhance: { split: { music: true } } }), "split")).toBeNull();
  });
});

describe("R1590 hand-set clips and the run", () => {
  test("a new clip starts at the playhead inside the video; the chosen clips are checked by their place", () => {
    expect(rangeAt(100, 10)).toEqual({ start: 10, end: 40 });
    expect(rangeAt(100, 98)).toEqual({ start: 95, end: 100 });
    expect(rangesProblem([], new Set(), 100)).toBe("Add a clip on the timeline first.");
    const ranges = [{ id: "a", start: 0, end: 20 }, { id: "b", start: 30, end: 31 }];
    expect(rangesProblem(ranges, new Set(), 100)).toBe("Pick at least one clip to export.");
    expect(rangesProblem(ranges, new Set(["a"]), 100)).toBeNull();
    expect(rangesProblem(ranges, new Set(["a", "b"]), 100)).toMatch(/^Clip 2: /);
  });

  test("the steps, one bar from upload to the last part, and the headline", () => {
    expect(seriesLabels(false, "split")).toEqual(["Upload", "Read", "Split", "Make parts"]);
    expect(seriesLabels(true, "manual")).toEqual(["Upload", "Listen", "Set clips", "Make clips"]);
    expect(seriesSteps("upload")).toEqual(["active", "next", "next", "next"]);
    expect(seriesSteps("split")).toEqual(["done", "done", "active", "next"]);
    expect(seriesSteps("parts", true)).toEqual(["done", "done", "done", "stopped"]);
    expect(seriesProgress("upload", 0.5, true)).toBeCloseTo(0.15);
    expect(seriesProgress("transcribe", 1, true)).toBeCloseTo(0.55);
    expect(seriesProgress("parts", 0, false)).toBeCloseTo(0.35);
    expect(seriesProgress("parts", 1, true)).toBeCloseTo(1);
    let last = -1;
    for (const [stage, p] of [["upload", 0], ["upload", 1], ["read", 0.5], ["split", 0], ["parts", 0.2], ["parts", 1]] as const) {
      const v = seriesProgress(stage, p, false);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
    expect(makingWords("split", { done: 2, total: 10, name: "Part 03" })).toBe("Making Part 03 of 10");
    expect(makingWords("manual", { done: 0, total: 3 })).toBe("Making clip 1 of 3");
    expect(makingWords("split", { done: 10, total: 10 })).toBe("All 10 parts are made");
    expect(makingWords("split", { done: 0, total: 0 })).toBe("Making the parts");
  });
});
