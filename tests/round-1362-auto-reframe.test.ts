/*
 * R1362: auto-reframe. The pure core (cuts, shots, face tracks, layouts, smoothing, notes, coverage) on synthetic
 * frame summaries; the pico port against the real cascade; and autoShots end to end on a generated no-face video
 * when a local ffmpeg is available. The real podcast check is in the round report (contact sheets), not here.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Aspect,
  type Face,
  type FrameSample,
  type Shot,
  type Track,
  GRID_H,
  GRID_W,
  FLASH_MIN_SEC,
  HIST_BINS,
  MIN_SHOT_SEC,
  SAMPLE_FPS,
  cropWindow,
  cutScore,
  faceTracks,
  findCuts,
  layoutFor,
  noteFor,
  planShots,
  sampleSize,
  scanFrame,
  shotsFromCuts,
  slideFor,
  smoothLayouts,
  summarize,
} from "../lib/clipper/auto-reframe-core";
import { clusterDetections, runCascade, unpackCascade } from "../lib/clipper/face/pico";

const W = 1920;
const H = 1080;

/** A frame summary whose picture is a flat grey `level` with an optional bright block (a "scene"). */
function frame(t: number, level: number, faces: Face[] | null = null, block = -1): FrameSample {
  const w = 64;
  const h = 36;
  const px = new Uint8Array(w * h).fill(level);
  if (block >= 0) for (let y = 0; y < h; y++) for (let x = block; x < Math.min(w, block + 16); x++) px[y * w + x] = 250;
  return { t, ...summarize(px, w, h), faces };
}

/** Sampled frames over `dur` seconds; `scene(t)` gives the grey level, `facesAt(t)` the detections on scanned frames. */
function clip(dur: number, scene: (t: number) => number, facesAt: (t: number) => Face[] = () => []): FrameSample[] {
  const out: FrameSample[] = [];
  for (let k = 0; k < dur * SAMPLE_FPS; k++) {
    const t = k / SAMPLE_FPS;
    out.push(frame(t, scene(t), k % 3 === 0 ? facesAt(t) : null));
  }
  return out;
}

const face = (x: number, y = 0.35, s = 0.28, q = 40): Face => ({ x, y, s, q });

function covers(shots: Shot[], dur: number) {
  expect(shots[0].from).toBe(0);
  expect(shots[shots.length - 1].to).toBeCloseTo(dur, 3);
  for (let i = 1; i < shots.length; i++) expect(shots[i].from).toBe(shots[i - 1].to);
  for (const s of shots) expect(s.to).toBeGreaterThan(s.from);
}

describe("frame summaries and cuts", () => {
  test("summarize gives block means and a histogram that sums to 1", () => {
    const f = frame(0, 100);
    expect(f.grid.length).toBe(GRID_W * GRID_H);
    expect(f.hist.length).toBe(HIST_BINS);
    expect([...f.grid].every((v) => v === 100)).toBe(true);
    expect([...f.hist].reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
  });

  test("a hard change scores 1 or more, sensor noise does not", () => {
    expect(cutScore(frame(0, 60), frame(0, 180))).toBeGreaterThanOrEqual(1);
    expect(cutScore(frame(0, 100), frame(0, 102))).toBeLessThan(0.5);
  });

  test("hard cuts are found at the first frame of the new shot", () => {
    const frames = clip(12, (t) => (t < 4 ? 40 : t < 8 ? 200 : 110));
    expect(findCuts(frames)).toEqual([4, 8]);
  });

  test("a slow pan (steady change every frame) is not a cut", () => {
    const frames: FrameSample[] = [];
    for (let k = 0; k < 60; k++) frames.push(frame(k / SAMPLE_FPS, 80, null, Math.min(48, k)));
    expect(findCuts(frames)).toEqual([]);
  });

  test("a fast sweep where every step is big is not a cut either", () => {
    const frames = clip(6, (t) => 40 + Math.round(t * SAMPLE_FPS) * 9);
    for (let i = 1; i < frames.length; i++) expect(cutScore(frames[i - 1], frames[i])).toBeGreaterThan(0);
    expect(findCuts(frames)).toEqual([]);
  });
});

describe("shots", () => {
  test("cuts become shots covering [0, duration)", () => {
    expect(shotsFromCuts([4, 8], 12)).toEqual([
      { from: 0, to: 4 },
      { from: 4, to: 8 },
      { from: 8, to: 12 },
    ]);
  });

  test("shots shorter than about a second join the previous shot, or the next one at the start", () => {
    expect(shotsFromCuts([0.5, 5, 5.6, 9], 12)).toEqual([
      { from: 0, to: 5.6 },
      { from: 5.6, to: 9 },
      { from: 9, to: 12 },
    ]);
    expect(shotsFromCuts([11.4], 12)).toEqual([{ from: 0, to: 12 }]);
    expect(MIN_SHOT_SEC).toBe(1);
  });

  test("no cuts, cuts outside the range and a tiny clip are one shot", () => {
    expect(shotsFromCuts([], 30)).toEqual([{ from: 0, to: 30 }]);
    expect(shotsFromCuts([-1, 0, 30, 31], 30)).toEqual([{ from: 0, to: 30 }]);
    expect(shotsFromCuts([0.3], 0.8)).toEqual([{ from: 0, to: 0.8 }]);
  });

  test("a short shot that `keep` accepts stays its own shot", () => {
    const keep = (s: { from: number; to: number }) => s.from === 5;
    expect(shotsFromCuts([5, 5.6, 9], 12, MIN_SHOT_SEC, keep)).toEqual([
      { from: 0, to: 5 },
      { from: 5, to: 5.6 },
      { from: 5.6, to: 9 },
      { from: 9, to: 12 },
    ]);
  });

  test("every frame of the first second after a likely cut is scanned, otherwise every third", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 9].map((k) => scanFrame(k, 6))).toEqual([true, true, true, true, true, true, true, false, true]);
    expect([40, 41, 44, 45].map((k) => scanFrame(k, 45))).toEqual([true, true, true, true]);
  });
});

describe("face tracks", () => {
  test("detections of the same face across frames form one track; a one-frame false positive is not steady", () => {
    const frames = [0, 1, 2, 3, 4, 5].map((k) => ({ faces: [face(0.4 + (k % 2) * 0.004), ...(k === 2 ? [face(0.85, 0.7, 0.2, 9)] : [])] }));
    const tracks = faceTracks(frames, W / H);
    expect(tracks[0].frames).toBe(6);
    expect(tracks[0].support).toBe(1);
    expect(tracks[0].x).toBeCloseTo(0.402, 3);
    const stray = tracks.find((t) => t.x > 0.8)!;
    expect(stray.frames).toBe(1);
    const l = layoutFor(tracks, W, H, "9:16");
    expect(l.kind).toBe("one");
  });

  test("one head that drifts during a long shot is one track, not two people", () => {
    const frames = Array.from({ length: 12 }, (_, k) => ({ faces: [face(0.33 + k * 0.012, 0.36, 0.26, k === 0 ? 80 : 30)] }));
    const tracks = faceTracks(frames, W / H);
    expect(tracks).toHaveLength(1);
    expect(tracks[0].frames).toBe(12);
    expect(layoutFor(tracks, W, H, "9:16").kind).toBe("one");
  });

  test("weak detections (score under the floor) and unscanned frames are ignored", () => {
    const frames = [{ faces: [face(0.5, 0.35, 0.28, 0.4)] }, { faces: null }, { faces: [face(0.5, 0.35, 0.28, 0.5)] }];
    expect(faceTracks(frames, W / H)).toEqual([]);
  });
});

const track = (x: number, support = 1, s = 0.28, y = 0.35): Track => ({ x, y, s, frames: Math.round(support * 10), support });

describe("layout per shot", () => {
  test("one face: a crop centred on it and clamped to the picture", () => {
    const { cw } = cropWindow(W, H, "9:16");
    expect(cw).toBeCloseTo(0.3164, 3);
    const l = layoutFor([track(0.4)], W, H, "9:16").layout;
    expect(l.kind).toBe("crop");
    if (l.kind === "crop") {
      expect(l.x * (1 - cw) + cw / 2).toBeCloseTo(0.4, 3);
      expect(l.y).toBe(0.5);
    }
    expect(layoutFor([track(0.02)], W, H, "9:16").layout).toEqual({ kind: "crop", x: 0, y: 0.5 });
    expect(layoutFor([track(0.99)], W, H, "9:16").layout).toEqual({ kind: "crop", x: 1, y: 0.5 });
  });

  test("a clearly dominant face wins over a weak or small second one", () => {
    expect(layoutFor([track(0.3), track(0.75, 0.32)], W, H, "9:16").kind).toBe("one");
    expect(layoutFor([track(0.3), track(0.75, 1, 0.1)], W, H, "9:16").kind).toBe("one");
  });

  test("two faces far apart: split for 9:16 (a left of b), the whole picture for 1:1", () => {
    expect(layoutFor([track(0.7), track(0.28, 0.6)], W, H, "9:16")).toEqual({ layout: { kind: "split", a: 0.28, b: 0.7 }, kind: "split", faces: 2 });
    expect(layoutFor([track(0.7), track(0.28, 0.6)], W, H, "1:1")).toMatchObject({ layout: { kind: "blur" }, kind: "wide" });
  });

  test("two faces that fit one crop: a crop centred between them", () => {
    const r = layoutFor([track(0.42, 1, 0.12), track(0.55, 0.9, 0.12)], W, H, "9:16");
    expect(r.kind).toBe("two");
    const { cw } = cropWindow(W, H, "9:16");
    if (r.layout.kind === "crop") expect(r.layout.x * (1 - cw) + cw / 2).toBeCloseTo(0.485, 2);
    else throw new Error("expected a crop");
  });

  test("no steady face: blur so nothing is cut off", () => {
    expect(layoutFor([], W, H, "9:16")).toEqual({ layout: { kind: "blur" }, kind: "none", faces: 0 });
    expect(layoutFor([{ ...track(0.5), frames: 1, support: 0.1 }], W, H, "1:1").layout).toEqual({ kind: "blur" });
  });

  test("a source taller than the target slides on y and keeps headroom above the face", () => {
    const { cw, ch } = cropWindow(1080, 1920, "16:9");
    expect(cw).toBe(1);
    expect(ch).toBeCloseTo(0.3164, 3);
    const l = layoutFor([track(0.5, 1, 0.1, 0.3)], 1080, 1920, "16:9").layout;
    if (l.kind !== "crop") throw new Error("expected a crop");
    expect(l.x).toBe(0.5);
    const top = l.y * (1 - ch);
    expect((0.3 - top) / ch).toBeCloseTo(0.4, 2);
  });

  test("slideFor clamps and handles a window as wide as the picture", () => {
    expect(slideFor(0.5, 1)).toBe(0.5);
    expect(slideFor(0, 0.3)).toBe(0);
    expect(slideFor(1, 0.3)).toBe(1);
  });
});

describe("smoothing and notes", () => {
  test("a crop that moves only a little reuses the previous one; a real move is kept", () => {
    const out = smoothLayouts(
      [
        { kind: "crop", x: 0.4, y: 0.5 },
        { kind: "crop", x: 0.42, y: 0.5 },
        { kind: "crop", x: 0.8, y: 0.5 },
        { kind: "blur" },
        { kind: "split", a: 0.3, b: 0.7 },
        { kind: "split", a: 0.31, b: 0.69 },
      ],
      W,
      H,
      "9:16",
    );
    expect(out[1]).toEqual({ kind: "crop", x: 0.4, y: 0.5 });
    expect(out[2]).toEqual({ kind: "crop", x: 0.8, y: 0.5 });
    expect(out[5]).toEqual({ kind: "split", a: 0.3, b: 0.7 });
  });

  test("notes are one plain sentence and never claim to know who is talking", () => {
    const notes = [
      noteFor(["one", "one", "one", "one"]),
      noteFor(["split", "split", "split"]),
      noteFor(["none"]),
      noteFor(["one", "split", "none"]),
      noteFor(["wide"]),
      noteFor(["two"]),
    ];
    expect(notes[0]).toBe("Followed one face across 4 shots.");
    expect(notes[1]).toBe("Two speakers: split screen for 3 shots.");
    expect(notes[2]).toBe("No faces found: kept the whole picture over a blurred background.");
    expect(notes[3]).toBe("Followed one face in 1 shot, used a split screen in 1 shot and kept the whole picture over a blurred background in 1 shot with no steady face to follow.");
    for (const n of notes) {
      expect(n).toMatch(/^[A-Z][^.]*\.$/);
      expect(n).not.toMatch(/speaking|talking|active|—/i);
    }
  });
});

describe("planShots", () => {
  const scenes = (t: number) => (t < 5 ? 50 : t < 10 ? 190 : 120);

  test("one face per shot: crops follow it, shots cover the clip with no gaps", () => {
    const frames = clip(15, scenes, (t) => [face(t < 5 ? 0.3 : t < 10 ? 0.7 : 0.31)]);
    const r = planShots({ duration: 15, width: W, height: H, aspect: "9:16", frames });
    covers(r.shots, 15);
    expect(r.cuts).toBe(2);
    expect(r.facesSeen).toBe(1);
    expect(r.shots.map((s) => s.layout.kind)).toEqual(["crop", "crop", "crop"]);
    // The third shot is within a few percent of the first, not of its neighbour, so it keeps its own x.
    expect(r.note).toBe("Followed one face across 3 shots.");
  });

  test("neighbouring shots with nearly the same crop merge into one", () => {
    const frames = clip(10, (t) => (t < 5 ? 50 : 190), (t) => [face(t < 5 ? 0.4 : 0.41)]);
    const r = planShots({ duration: 10, width: W, height: H, aspect: "9:16", frames });
    expect(r.shots).toHaveLength(1);
    covers(r.shots, 10);
    expect(r.cuts).toBe(1);
    expect(r.note).toBe("Followed one face across 1 shot.");
  });

  // Like `clip`, but scenes come as [until, level, face x | null] and every frame within a second of a scene change is
  // scanned, as autoShots does.
  function cutClip(dur: number, scenes: [number, number, number | null][]): FrameSample[] {
    const at = (t: number) => scenes.find(([until]) => t < until - 1e-9) ?? scenes[scenes.length - 1];
    const out: FrameSample[] = [];
    let denseUntil = SAMPLE_FPS;
    for (let k = 0; k < dur * SAMPLE_FPS; k++) {
      const t = k / SAMPLE_FPS;
      const [, level, x] = at(t);
      if (k > 0 && at((k - 1) / SAMPLE_FPS) !== at(t)) denseUntil = k + SAMPLE_FPS;
      out.push(frame(t, level, scanFrame(k, denseUntil) ? (x === null ? [] : [face(x)]) : null));
    }
    return out;
  }

  test("a flash shot of another person with a face keeps its own crop", () => {
    const frames = cutClip(10, [
      [5, 50, 0.65],
      [5 + 4 / SAMPLE_FPS, 190, 0.3],
      [10, 50, 0.65],
    ]);
    const r = planShots({ duration: 10, width: W, height: H, aspect: "9:16", frames });
    expect(r.cuts).toBe(2);
    expect(r.shots.map((s) => [s.from, s.to])).toEqual([
      [0, 5],
      [5, 5.667],
      [5.667, 10],
    ]);
    expect(r.shots[1].layout).toEqual(layoutFor([track(0.3)], W, H, "9:16").layout);
    expect(r.shots[0].layout).toEqual(r.shots[2].layout);
    expect(r.note).toBe("Followed one face across 3 shots.");
  });

  test("a flash shot with no face, or shorter than the floor, joins its neighbour", () => {
    const noFace = planShots({ duration: 10, width: W, height: H, aspect: "9:16", frames: cutClip(10, [[5, 50, 0.65], [5 + 4 / SAMPLE_FPS, 190, null], [10, 50, 0.65]]) });
    expect(noFace.cuts).toBe(1);
    expect(noFace.shots).toHaveLength(1);
    expect(noFace.note).toBe("Followed one face across 1 shot.");
    expect(2 / SAMPLE_FPS).toBeLessThan(FLASH_MIN_SEC);
    const tiny = planShots({ duration: 10, width: W, height: H, aspect: "9:16", frames: cutClip(10, [[5, 50, 0.65], [5 + 2 / SAMPLE_FPS, 190, 0.3], [10, 50, 0.65]]) });
    expect(tiny.cuts).toBe(1);
    expect(tiny.shots).toHaveLength(1);
  });

  test("the note counts the shots returned, after merging", () => {
    // Three camera shots of the same framing and one without a face: two returned shots.
    const frames = cutClip(20, [
      [5, 50, 0.4],
      [10, 190, 0.41],
      [15, 120, 0.4],
      [20, 230, null],
    ]);
    const r = planShots({ duration: 20, width: W, height: H, aspect: "9:16", frames });
    expect(r.shots.map((s) => s.layout.kind)).toEqual(["crop", "blur"]);
    expect(r.note).toBe("Followed one face in 1 shot and kept the whole picture over a blurred background in 1 shot with no steady face to follow.");
  });

  test("two speakers far apart: split in 9:16, the whole picture in 1:1", () => {
    const frames = clip(8, () => 90, () => [face(0.27), face(0.68, 0.38, 0.26, 20)]);
    const s916 = planShots({ duration: 8, width: W, height: H, aspect: "9:16", frames });
    expect(s916.shots).toEqual([{ from: 0, to: 8, layout: { kind: "split", a: 0.27, b: 0.68 } }]);
    expect(s916.facesSeen).toBe(2);
    expect(s916.note).toBe("Two speakers: split screen for 1 shot.");
    const s11 = planShots({ duration: 8, width: W, height: H, aspect: "1:1", frames });
    expect(s11.shots[0].layout).toEqual({ kind: "blur" });
  });

  test("no faces (slides, screen recordings): blur", () => {
    const r = planShots({ duration: 20, width: W, height: H, aspect: "9:16", frames: clip(20, scenes) });
    expect(r.shots.every((s) => s.layout.kind === "blur")).toBe(true);
    expect(r.shots).toHaveLength(1);
    expect(r.facesSeen).toBe(0);
    expect(r.note).toBe("No faces found: kept the whole picture over a blurred background.");
  });

  test("a shot whose face was missed borrows the framing of a shot from the same camera set-up", () => {
    // Set-up A (level 50) at 0-5 and 10-15 with a face found only the first time; set-up B (190) in between.
    const frames = clip(15, (t) => (t < 5 || t >= 10 ? 50 : 190), (t) => (t < 5 ? [face(0.3)] : t < 10 ? [face(0.7)] : []));
    const r = planShots({ duration: 15, width: W, height: H, aspect: "9:16", frames });
    expect(r.shots.map((s) => s.layout.kind)).toEqual(["crop", "crop", "crop"]);
    expect(r.shots[2].layout).toEqual(r.shots[0].layout);
    covers(r.shots, 15);
  });

  test("target shape equals the source: one full-frame shot, no analysis", () => {
    expect(planShots({ duration: 30, width: W, height: H, aspect: "16:9", frames: [] })).toEqual({
      shots: [{ from: 0, to: 30, layout: { kind: "crop", x: 0.5, y: 0.5 } }],
      facesSeen: 0,
      cuts: 0,
      note: "The video already has this shape, so the whole picture is used.",
    });
    expect(planShots({ duration: 9, width: 1080, height: 1920, aspect: "9:16", frames: [] }).shots).toHaveLength(1);
  });

  test("every aspect from a landscape source covers the clip", () => {
    const frames = clip(12, scenes, (t) => (t < 5 ? [face(0.3)] : []));
    for (const aspect of ["9:16", "1:1", "16:9"] as Aspect[]) covers(planShots({ duration: 12, width: W, height: H, aspect, frames }).shots, 12);
    const tall = clip(12, scenes, () => [face(0.5, 0.25, 0.1)]);
    for (const aspect of ["9:16", "1:1", "16:9"] as Aspect[]) covers(planShots({ duration: 12, width: 1080, height: 1920, aspect, frames: tall }).shots, 12);
  });

  test("sample size keeps the long side at 320 and even dimensions", () => {
    expect(sampleSize(1920, 1080)).toEqual({ w: 320, h: 180 });
    expect(sampleSize(1080, 1920)).toEqual({ w: 180, h: 320 });
    expect(sampleSize(1280, 1024)).toEqual({ w: 320, h: 256 });
  });
});

describe("pico port", () => {
  const bytes = new Uint8Array(readFileSync(join(import.meta.dir, "..", "lib", "clipper", "face", "facefinder")));

  test("the vendored cascade parses and has its licence next to it", () => {
    expect(bytes.byteLength).toBe(239632);
    expect(typeof unpackCascade(bytes)).toBe("function");
    expect(readFileSync(join(import.meta.dir, "..", "lib", "clipper", "face", "LICENSE"), "utf8")).toContain("MIT License");
  });

  test("garbage is refused", () => {
    expect(() => unpackCascade(new Uint8Array(64))).toThrow();
  });

  test("a flat frame has no faces; clustering merges overlapping boxes", () => {
    const classify = unpackCascade(bytes);
    const px = new Uint8Array(320 * 180).fill(128);
    expect(runCascade({ pixels: px, nrows: 180, ncols: 320, ldim: 320 }, classify, { shiftfactor: 0.1, minsize: 20, maxsize: 180, scalefactor: 1.1 })).toEqual([]);
    const merged = clusterDetections(
      [
        [50, 50, 20, 2],
        [51, 50, 20, 3],
        [120, 200, 30, 1],
      ],
      0.2,
    );
    expect(merged).toHaveLength(2);
    expect(merged[0][3]).toBe(5);
  });
});

// TEST_FFMPEG_DIR (a local .env.test, never pushed) points at a portable ffmpeg folder on a machine that has no ffmpeg on PATH.
const FFMPEG = process.env.FFMPEG_PATH || (process.env.TEST_FFMPEG_DIR ? `${process.env.TEST_FFMPEG_DIR}/ffmpeg.exe` : "");

describe.skipIf(!existsSync(FFMPEG))("autoShots with a real ffmpeg", () => {
  test("a generated screen-like video with a cut and no faces yields blur; bad input throws", async () => {
    const { autoShots } = await import("../lib/clipper/auto-reframe");
    const dir = join(tmpdir(), "r1362");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "noface.mp4");
    const made = spawnSync(FFMPEG, [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=6",
      "-f", "lavfi", "-i", "color=c=0xf0f0f0:size=640x360:rate=25:duration=6",
      "-filter_complex", "[1]drawbox=x=40:y=40:w=400:h=60:color=0x222222:t=fill,drawbox=x=40:y=140:w=520:h=24:color=0x666666:t=fill[s];[0][s]concat=n=2:v=1[v]",
      "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", file,
    ]);
    expect(made.status).toBe(0);
    const r = await autoShots({ ffmpeg: FFMPEG, input: file, start: 1, end: 11, width: 640, height: 360, aspect: "9:16" });
    expect(r.shots).toEqual([{ from: 0, to: 10, layout: { kind: "blur" } }]);
    expect(r.cuts).toBe(1);
    expect(r.facesSeen).toBe(0);
    expect(r.note).toBe("No faces found: kept the whole picture over a blurred background.");

    const same = await autoShots({ ffmpeg: FFMPEG, input: file, start: 0, end: 5, width: 640, height: 360, aspect: "16:9" });
    expect(same.shots).toEqual([{ from: 0, to: 5, layout: { kind: "crop", x: 0.5, y: 0.5 } }]);

    await expect(autoShots({ ffmpeg: FFMPEG, input: join(dir, "missing.mp4"), start: 0, end: 5, width: 640, height: 360, aspect: "9:16" })).rejects.toThrow(/ffmpeg/);
    await expect(autoShots({ ffmpeg: FFMPEG, input: file, start: 30, end: 35, width: 640, height: 360, aspect: "9:16" })).rejects.toThrow(/no frames/);
    const ac = new AbortController();
    ac.abort();
    await expect(autoShots({ ffmpeg: FFMPEG, input: file, start: 0, end: 10, width: 640, height: 360, aspect: "9:16", signal: ac.signal })).rejects.toThrow(/stopped/);
    await expect(autoShots({ ffmpeg: FFMPEG, input: file, start: 5, end: 5, width: 640, height: 360, aspect: "9:16" })).rejects.toThrow();
  }, 60_000);
});
