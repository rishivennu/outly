import { describe, expect, test } from "bun:test";
import { encodeSize, keepSpans, keptLength, lineThroughCuts, silencesOf, throughCuts, SILENCE_PAD_SEC } from "../lib/clipper/modes-core";
import { BRAND_ID, MUSIC_ID, clipInstructions, planDoc } from "../lib/clipper/device-plan-core";
import { ProjectDoc } from "../lib/editor/doc-core";
import { sourceProblem } from "../lib/clipper/settings-core";

const pillar = { mode: "pillarbox" as const, x: 0.5, y: 0.5 };

describe("R1590 silence removal maths", () => {
  // 10 levels a second: speech, then 2 s of quiet at 3..5 s, speech, a short 0.4 s breath at 7.0..7.4, speech.
  const hz = 10;
  const levels = Array.from({ length: 100 }, (_, i) => (i >= 30 && i < 50) || (i >= 70 && i < 74) ? 0.001 : 0.3);

  test("only long pauses are cut, with quiet left on each side", () => {
    const s = silencesOf(levels, hz);
    expect(s).toEqual([{ from: 3 + SILENCE_PAD_SEC, to: 5 - SILENCE_PAD_SEC }]);
    expect(silencesOf(new Array(50).fill(0), hz)).toEqual([]);
  });

  test("keepSpans covers the clip around the cuts, in clip time", () => {
    const s = silencesOf(levels, hz);
    expect(keepSpans(1, 9, s)).toEqual([{ from: 0, to: 2.2 }, { from: 3.8, to: 8 }]);
    expect(keptLength(keepSpans(1, 9, s))).toBeCloseTo(6.4, 5);
    // No pause inside: the whole clip.
    expect(keepSpans(6, 9, s)).toEqual([{ from: 0, to: 3 }]);
    // All pause: kept whole rather than vanish.
    expect(keepSpans(3.3, 4.6, s)).toEqual([{ from: 0, to: 1.3 }]);
  });

  test("moments and lines move through the cuts", () => {
    const k = [{ from: 0, to: 2 }, { from: 3, to: 5 }];
    expect(throughCuts(k, 1)).toBe(1);
    expect(throughCuts(k, 2.5)).toBeNull();
    expect(throughCuts(k, 4)).toBe(3);
    expect(lineThroughCuts(k, 1.5, 3.5)).toEqual({ start: 1.5, end: 2.5 });
    expect(lineThroughCuts(k, 2.2, 2.8)).toBeNull();
  });

  test("a re-encode keeps the source's size unless it's over the device's", () => {
    expect(encodeSize({ width: 1920, height: 1080 }, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(encodeSize({ width: 3840, height: 2160 }, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(encodeSize({ width: 1081, height: 1921 }, 1080)).toEqual({ width: 1080, height: 1920 });
  });
});

describe("R1590 device plan: cut pauses, branding, music", () => {
  const source = { width: 1920, height: 1080, duration: 120, hasAudio: true };
  const clip = { start: 10, end: 40, aspect: "16:9" as const, reframe: pillar };

  test("each kept stretch becomes its own picture clip end to end, words follow, music repeats and fades", () => {
    const cues = [{ start: 11, end: 13, text: "first" }, { start: 21, end: 22, text: "gone" }, { start: 28, end: 33, text: "across" }];
    const made = clipInstructions({ clip, source, cues, style: "clean", pos: "bottom", keep: [{ from: 0, to: 10 }, { from: 20, to: 30 }], brand: true, music: { duration: 8, volume: 0.2 } });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.plan.captions.map((c) => [c.text, c.start, c.end])).toEqual([["first", 1, 3], ["across", 10, 13]]);
    const doc = planDoc(made.plan, [{ top: 900, height: 80 }, { top: 900, height: 80 }], { top: 60, height: 50 });
    expect(ProjectDoc.safeParse(doc).success).toBe(true);
    const picture = doc.tracks.find((t) => t.clips.some((c) => c.id === "picture"))!;
    expect(picture.clips.map((c) => [c.id, c.start, c.dur, c.in])).toEqual([["picture", 0, 10e6, 10e6], ["picture-1", 10e6, 10e6, 30e6]]);
    const brand = doc.tracks.find((t) => t.id === "brand")!;
    expect(brand.clips[0]).toMatchObject({ mediaId: BRAND_ID, start: 0, dur: 20e6 });
    const music = doc.tracks.find((t) => t.id === "music")!;
    expect(music.kind).toBe("audio");
    expect(music.clips.map((c) => [c.start, c.dur])).toEqual([[0, 8e6], [8e6, 8e6], [16e6, 4e6]]);
    expect(music.clips.every((c) => c.mediaId === MUSIC_ID && c.volume === 0.2)).toBe(true);
    expect(music.clips[2]!.fadeOut).toBe(1e6);
  });

  test("stretches out of order, or past the clip, are refused", () => {
    expect(clipInstructions({ clip, source, cues: null, style: "clean", pos: "bottom", keep: [{ from: 5, to: 10 }, { from: 2, to: 4 }] }).ok).toBe(false);
    expect(clipInstructions({ clip, source, cues: null, style: "clean", pos: "bottom", keep: [{ from: 0, to: 45 }] }).ok).toBe(false);
  });

  test("without the extras the plan is as before", () => {
    const made = clipInstructions({ clip, source, cues: null, style: "clean", pos: "bottom" });
    expect(made.ok && (made.plan.keep === undefined && made.plan.brand === undefined && made.plan.music === undefined)).toBe(true);
    if (!made.ok) return;
    const doc = planDoc(made.plan, []);
    expect(doc.tracks.map((t) => t.id)).toEqual(["v0"]);
  });
});

describe("R1590 source length by mode", () => {
  test("a 30 s video is too short for AI moments but fine to split", () => {
    expect(sourceProblem({ duration: 30 })).toMatch(/already a short/);
    expect(sourceProblem({ duration: 30 }, "split")).toBeNull();
    expect(sourceProblem({ duration: 6 }, "manual")).toMatch(/too short to split/);
  });
});
