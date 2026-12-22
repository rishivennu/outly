/**
 * R1567 (12-22): the Editor's smart tools, brand kit and templates.
 *  - Pure: which parts of a file a caption run listens to, words to lines to text clips on a "Captions" track (a
 *    second run replaces only its own), quiet parts cut with ripple, auto reframe, the brand kit and templates.
 *  - Database: a caption run is charged as Caption Studio charges (one AI request per run, a failed part gives its
 *    slot back, a silent part is free), owner checks, the brand kit and templates with their caps.
 *  - Routes: signed out, a closed Editor, one part through the real transcriber with its HTTP call stubbed.
 * No real sound is read here and no model is called: ffmpeg and the transcriber's HTTP API are canned in this file only.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { NextRequest } from "next/server";
import * as realAuth from "../lib/auth";
import { env } from "../lib/env";
import { HttpError } from "../lib/http";
import * as core from "../lib/editor/doc-core";
import * as tl from "../lib/editor/timeline-core";
import * as ai from "../lib/editor/ai-core";

const jar: Map<string, { value: string; opts: Record<string, unknown> }> = ((globalThis as { __testCookieJar?: Map<string, { value: string; opts: Record<string, unknown> }> }).__testCookieJar ??= new Map());
const cookieApi = {
  get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
  getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
  has: (k: string) => jar.has(k),
  set: (k: string, v?: string, o?: Record<string, unknown>) => void jar.set(k, { value: v ?? "", opts: o ?? {} }),
  delete: (k: string) => jar.delete(k),
};
mock.module("next/headers", () => ({ cookies: () => cookieApi, headers: () => new Headers() }));
mock.module("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: unknown) => fn }));
// Same shape as the other route tests' mock (bun keeps the first module mock for the whole run), driven by the same global.
const g = globalThis as unknown as { __fmtUser?: unknown };
const realGetCurrentUser = realAuth.getCurrentUser;
mock.module("../lib/auth", () => ({ ...realAuth, getCurrentUser: async () => (g.__fmtUser !== undefined ? g.__fmtUser : realGetCurrentUser()) }));

const US = core.US;
type Doc = core.ProjectDoc;

/** 16 kHz mono WAV: a tone (each seed its own bytes) or silence. */
function wav(loud: boolean, seed = 1, seconds = 0.25): ArrayBuffer {
  const n = Math.round(16000 * seconds);
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.write("WAVE", 8);
  if (loud) for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin(i / (5 + seed))), 44 + i * 2);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** The sound the routes "read": the real reader runs ffmpeg, which these tests never do. */
const sound = { durationUs: 10 * US as number | null, hasAudio: true, loud: true, calls: [] as { offset: number; duration: number }[] };
mock.module("../lib/editor/caption-audio", () => ({
  soundInfo: async () => ({ durationUs: sound.durationUs, hasAudio: sound.hasAudio }),
  captionAudio: async (_m: unknown, offset: number, duration: number) => {
    sound.calls.push({ offset, duration });
    return wav(sound.loud, offset);
  },
}));

const ok = (r: tl.Result): Doc => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  const p = core.parseDoc(r.doc);
  if (!p.ok) throw new Error(`parseDoc: ${p.error}`);
  return r.doc;
};
const err = (r: tl.Result) => (r.ok ? "" : r.error);
const clip = (doc: Doc, id: string) => {
  const f = tl.findClip(doc, id);
  if (!f) throw new Error(`no clip ${id}`);
  return f.clip;
};
const offGrid = (doc: Doc) => tl.allClips(doc).filter((c) => tl.toFrame(c.start, doc.canvas.fps) !== c.start || tl.toFrame(c.start + c.dur, doc.canvas.fps) !== c.start + c.dur).map((c) => c.id);
const overlaps = (doc: Doc) => doc.tracks.flatMap((t) => [...t.clips].sort((a, b) => a.start - b.start).filter((c, i, all) => i > 0 && all[i - 1]!.start + all[i - 1]!.dur > c.start).map((c) => c.id));
const captions = (doc: Doc) => tl.allClips(doc).filter((c) => c.kind === "text" && c.captionOf).sort((a, b) => a.start - b.start);
const captionTracks = (doc: Doc) => doc.tracks.filter((t) => t.name === ai.CAPTION_TRACK);

/** m1 as two clips back to back (c1 [0, 10) and c2 [10, 15) from 30 s into the file), then m2 as c3 [15, 19). */
function footage(): Doc {
  let d = core.newDoc("9:16", 30);
  d = ok(tl.addFileClip(d, { id: "m1", kind: "video", duration: 10 }));
  d = ok(tl.addFileClip(d, { id: "m1", kind: "video", duration: 60 }));
  d = ok(tl.trimStart(d, "c2", 40 * US));
  d = ok(tl.moveClip(d, "c2", { start: 10 * US }));
  d = ok(tl.trimEnd(d, "c2", 15 * US));
  d = ok(tl.addFileClip(d, { id: "m2", kind: "video", duration: 4 }));
  return d;
}
const win = (c: core.Clip) => ({ start: c.in ?? 0, end: (c.in ?? 0) + Math.round(c.dur * (c.speed ?? 1)) });

describe("R1567 captions: what a run listens to", () => {
  test("the test footage is what the comments say", () => {
    const d = footage();
    expect(tl.allClips(d).map((c) => [c.id, c.mediaId, c.start / US, c.dur / US, (c.in ?? 0) / US])).toEqual([["c1", "m1", 0, 10, 0], ["c2", "m1", 10, 5, 30], ["c3", "m2", 15, 4, 0]]);
  });

  test("pieces of a file closer than half a minute are heard as one stretch; far ones apart; empty ones not at all", () => {
    expect(ai.captionSpans([{ start: 12 * US, end: 20 * US }, { start: 0, end: 10 * US }, { start: 100 * US, end: 110 * US }, { start: 5, end: 5 }])).toEqual([{ start: 0, end: 20 * US }, { start: 100 * US, end: 110 * US }]);
    expect(ai.captionSpans([{ start: 0, end: 10 * US }, { start: 5 * US, end: 8 * US }])).toEqual([{ start: 0, end: 10 * US }]);
    expect(ai.captionSpans([])).toEqual([]);
  });

  test("parts: about a minute each with an overlap, numbered across stretches, the last one trusted to its end", () => {
    const parts = ai.captionChunks([{ start: 0, end: 150 * US }, { start: 300 * US, end: 310 * US }]);
    expect(parts).toEqual([
      { index: 0, offset: 0, duration: 62.5, from: 0, to: 61.25 },
      { index: 1, offset: 60, duration: 62.5, from: 61.25, to: 121.25 },
      { index: 2, offset: 120, duration: 30, from: 121.25, to: 151 },
      { index: 3, offset: 300, duration: 10, from: 300, to: 311 },
    ]);
    expect(ai.captionChunks([])).toEqual([]);
  });

  test("the ffmpeg call reads one part as 16 kHz mono WAV, from a file or over https only", () => {
    const local = ai.captionAudioArgs("/tmp/in.mp4", "mov", 60, 62.5, "/tmp/out.wav");
    expect(local.join(" ")).toContain("-ss 60.000 -t 62.500 -protocol_whitelist file -f mov -i /tmp/in.mp4");
    expect(local.join(" ")).toContain("-map 0:a:0 -vn -sn -dn -ac 1 -ar 16000 -c:a pcm_s16le");
    expect(local).not.toContain("-rw_timeout");
    expect(local.at(-1)).toBe("/tmp/out.wav");
    const http = ai.captionAudioArgs("https://files.example/a.mp4", "mov", -3, 0, "o.wav");
    expect(http.join(" ")).toContain("-rw_timeout 15000000 -ss 0.000 -t 0.100 -protocol_whitelist http,https,tcp,tls,crypto");
  });

  test("silence is told from the samples: at or under the peak is silent", () => {
    expect(ai.wavIsSilent(wav(false))).toBe(true);
    expect(ai.wavIsSilent(wav(true))).toBe(false);
    expect(ai.wavIsSilent(new ArrayBuffer(44))).toBe(true);
    const edge = (peak: number) => {
      const b = Buffer.alloc(44 + 8);
      b.writeInt16LE(-peak, 44 + 4);
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    };
    expect(ai.wavIsSilent(edge(ai.SILENT_PEAK_16))).toBe(true);
    expect(ai.wavIsSilent(edge(ai.SILENT_PEAK_16 + 1))).toBe(false);
  });

  test("a run is the video or sound clips of one file", () => {
    let d = footage();
    d = ok(tl.addTextClip(d, { text: "Title" }, { at: 0 }));
    const title = tl.allClips(d).find((c) => c.kind === "text")!.id;
    const code = (ids: string[], w = win) => {
      const r = ai.captionPlan(d, ids, w);
      return r.ok ? "ok" : r.code;
    };
    expect(code([])).toBe("BAD_CLIP");
    expect(code(["nope"])).toBe("NO_CLIP");
    expect(code([title])).toBe("BAD_CLIP");
    expect(code(["c1", "c3"])).toBe("MIXED_FILES");
    expect(code(Array.from({ length: ai.CAPTION_CLIPS_MAX + 1 }, (_, i) => `x${i}`))).toBe("TOO_MANY");
    expect(code(["c1"], () => ({ start: 0, end: ai.CAPTION_SOURCE_MAX_US + 1 }))).toBe("TOO_LONG");
    expect(code(["c1"], () => ({ start: 5, end: 5 }))).toBe("BAD_CLIP");
    const r = ai.captionPlan(d, ["c2", "c1", "c1"], win);
    if (!r.ok) throw new Error(r.error);
    expect(r.mediaId).toBe("m1");
    expect(r.pieces).toEqual([{ id: "c2", start: 10 * US, dur: 5 * US, in: 30 * US }, { id: "c1", start: 0, dur: 10 * US }]);
    // 0-10 s and 30-35 s of the file sit 20 s apart: one stretch, one part, not two.
    expect(r.spans).toEqual([{ start: 0, end: 35 * US }]);
    expect(r.sourceUs).toBe(35 * US);
    expect(r.chunks).toEqual([{ index: 0, offset: 0, duration: 35, from: 0, to: 36 }]);
  });

  test("what a press means: the selected clips, else every video clip, grouped by file in time order", () => {
    const d = footage();
    expect(ai.captionTargets(d, [])).toEqual([{ mediaId: "m1", clipIds: ["c1", "c2"] }, { mediaId: "m2", clipIds: ["c3"] }]);
    expect(ai.captionTargets(d, ["c3", "nope"])).toEqual([{ mediaId: "m2", clipIds: ["c3"] }]);
    const song = ok(tl.addFileClip(core.newDoc("9:16", 30), { id: "s1", kind: "audio", duration: 30 }));
    expect(ai.captionTargets(song, [])).toEqual([{ mediaId: "s1", clipIds: ["c1"] }]);
    expect(ai.captionTargets(core.newDoc("9:16", 30), [])).toEqual([]);
  });
});

const C916 = { width: 1080, height: 1920 };
const look = (preset: ai.CaptionPreset = "clean", pos: ai.CaptionPosition = "bottom"): ai.CaptionLook => ({ style: ai.captionStyle(preset, C916), transform: ai.captionTransform(pos, C916) });
const sets = (): ai.CaptionSet[] => [
  { clipId: "c1", cues: [{ start: 0.5 * US, end: 2 * US, text: "Hello there." }, { start: 2 * US, end: 4.01 * US, text: "This is Outlly." }] },
  { clipId: "c2", cues: [{ start: 10.2 * US, end: 12 * US, text: "నమస్కారం అందరికీ" }] },
];

describe("R1567 captions: words to lines to clips", () => {
  test("parts are stitched into lines; a pause and a full stop end a line", () => {
    const lines = ai.linesFromParts([
      { from: 0, to: 61.25, words: [{ w: "Hello", s: 0.2, e: 0.6 }, { w: "there", s: 0.65, e: 1 }, { w: "friends.", s: 1.05, e: 1.5 }] },
      { from: 61.25, to: 121, words: [{ w: "This", s: 63, e: 63.3 }, { w: "is", s: 63.35, e: 63.5 }, { w: "Outlly.", s: 63.55, e: 64.2 }] },
    ]);
    expect(lines.map((l) => l.text)).toEqual(["Hello there friends.", "This is Outlly."]);
    expect(lines[0]!.start).toBeCloseTo(0.2, 1);
    expect(lines[1]!.start).toBeCloseTo(63, 1);
    expect(ai.linesFromParts([])).toEqual([]);
  });

  test("a line shows on the clip piece that holds it, in timeline time, at the clip's speed", () => {
    // 10 s to 18 s of the file, played twice as fast from 5 s on the timeline.
    const p: ai.Piece = { id: "c1", start: 5 * US, dur: 4 * US, in: 10 * US, speed: 2 };
    const got = ai.cuesForPiece(p, [
      { start: 9, end: 10.2, text: "mostly before" },
      { start: 9, end: 11, text: "cut by the start" },
      { start: 12, end: 14, text: " inside " },
      { start: 12, end: 13, text: "   " },
      { start: 17.9, end: 19, text: "mostly after" },
      { start: 20, end: 21, text: "after" },
    ]);
    expect(got).toEqual([
      { start: 5 * US, end: 5.5 * US, text: "cut by the start" },
      { start: 6 * US, end: 7 * US, text: "inside" },
    ]);
    const two = ai.captionSets([{ id: "a", start: 0, dur: 3 * US }, { id: "b", start: 3 * US, dur: 3 * US, in: 3 * US }], [{ start: 1, end: 2, text: "one" }, { start: 4, end: 5, text: "two" }]);
    expect(two).toEqual([{ clipId: "a", cues: [{ start: 1 * US, end: 2 * US, text: "one" }] }, { clipId: "b", cues: [{ start: 4 * US, end: 5 * US, text: "two" }] }]);
  });

  test("every preset is a text style the project accepts, on every canvas", () => {
    const kit: ai.BrandLook = { colors: ["#112233", "#ffee00"], headingFont: "Bebas Neue", bodyFont: "Poppins" };
    for (const preset of ai.CAPTION_PRESETS) {
      for (const canvas of [C916, { width: 1920, height: 1080 }, { width: 2520, height: 1080 }]) {
        expect(core.TextStyle.safeParse(ai.captionStyle(preset, canvas, kit)).success).toBe(true);
        expect(core.TextStyle.safeParse(ai.captionStyle(preset, canvas)).success).toBe(true);
      }
      expect(ai.CAPTION_PRESET_LABEL[preset].length).toBeGreaterThan(0);
      expect(ai.isCaptionPreset(preset)).toBe(true);
    }
    expect(ai.isCaptionPreset("neon")).toBe(false);
    expect(ai.captionStyle("brand", C916, kit)).toMatchObject({ font: "Bebas Neue", color: "#112233", bg: "#ffee00" });
    expect(ai.captionStyle("brand", C916, { ...kit, colors: ["#112233"] })).toMatchObject({ color: "#112233", stroke: "#000000" });
    // No kit saved: "brand" falls back to the clean look rather than failing.
    expect(ai.captionStyle("brand", C916)).toEqual(ai.captionStyle("clean", C916));
    expect(ai.captionStyle("bold", C916).upper).toBe(true);
  });

  test("position: bottom and top sit three tenths of the height from the centre", () => {
    expect(ai.captionTransform("bottom", C916)).toEqual({ x: 0, y: 576, scale: 1, rotation: 0 });
    expect(ai.captionTransform("top", C916)).toEqual({ x: 0, y: -576, scale: 1, rotation: 0 });
    expect(ai.captionTransform("middle", C916)).toBeUndefined();
    expect(ai.isCaptionPosition("left")).toBe(false);
  });

  test("Telugu lines take the Telugu font, whatever the preset", () => {
    const pop = ai.captionStyle("bold", C916);
    expect(ai.styleForText(pop, "నమస్కారం")).toMatchObject({ font: "Noto Sans Telugu", weight: 700, upper: false });
    expect(ai.styleForText(pop, "Hello")).toBe(pop);
  });
});

describe("R1567 captions: onto the timeline", () => {
  test("captions become text clips on a Captions track, each tied to its clip, on the frame grid, never overlapping", () => {
    const base = footage();
    const r = ai.applyCaptions(base, sets(), look());
    const d = ok(r);
    expect(r.ok && r.ids).toHaveLength(3);
    expect(captionTracks(d)).toHaveLength(1);
    expect(captionTracks(d)[0]!.kind).toBe("text");
    const caps = captions(d);
    expect(caps.map((c) => [c.text, c.captionOf])).toEqual([["Hello there.", "c1"], ["This is Outlly.", "c1"], ["నమస్కారం అందరికీ", "c2"]]);
    expect(caps.map((c) => c.id).sort()).toEqual(r.ok ? [...r.ids].sort() : []);
    expect(offGrid(d)).toEqual([]);
    expect(overlaps(d)).toEqual([]);
    expect(caps[0]!.start).toBe(0.5 * US);
    expect(caps[0]!.transform).toEqual({ x: 0, y: 576, scale: 1, rotation: 0 });
    expect(caps[0]!.style?.font).toBe("Poppins");
    expect(caps[2]!.style?.font).toBe("Noto Sans Telugu");
    expect(ai.captionCount(d)).toBe(3);
    expect(ai.captionCount(d, ["c1"])).toBe(2);
    // The footage is untouched.
    expect(tl.allClips(d).filter((c) => c.kind === "video")).toEqual(tl.allClips(base));
  });

  test("a second run replaces only its own captions; other captions and titles stay", () => {
    let d = ok(ai.applyCaptions(footage(), sets(), look()));
    d = ok(tl.addTextClip(d, { text: "My title" }, { at: 0 }));
    const again = ok(ai.applyCaptions(d, [{ clipId: "c1", cues: [{ start: 1 * US, end: 3 * US, text: "Only this now." }] }], look("bold", "top")));
    expect(captions(again).map((c) => [c.text, c.captionOf])).toEqual([["Only this now.", "c1"], ["నమస్కారం అందరికీ", "c2"]]);
    expect(captionTracks(again)).toHaveLength(1);
    expect(tl.allClips(again).some((c) => c.text === "My title" && !c.captionOf)).toBe(true);
    expect(captions(again)[0]!.style?.weight).toBe(900);
    expect(captions(again)[1]!.style?.weight).toBe(700);
    expect(overlaps(again)).toEqual([]);
  });

  test("lines that overlap or are too short are laid end to end, at least one clip-length long", () => {
    const d = ok(ai.applyCaptions(footage(), [{ clipId: "c1", cues: [{ start: 1 * US, end: 3 * US, text: "one" }, { start: 2 * US, end: 2.5 * US, text: "two" }, { start: 2.6 * US, end: 2.6 * US + 10, text: "three" }, { start: 5 * US, end: 5 * US, text: "none" }, { start: 6 * US, end: 7 * US, text: "  " }] }], look()));
    const caps = captions(d);
    expect(caps.map((c) => c.text)).toEqual(["one", "two", "three"]);
    expect(overlaps(d)).toEqual([]);
    expect(offGrid(d)).toEqual([]);
    expect(caps[1]!.start).toBe(caps[0]!.start + caps[0]!.dur);
    expect(caps.every((c) => c.dur >= core.MIN_CLIP_US)).toBe(true);
  });

  test("refusals: a clip that is gone, nothing spoken, a locked Captions track", () => {
    const base = footage();
    expect(err(ai.applyCaptions(base, [{ clipId: "gone", cues: [{ start: 0, end: US, text: "x" }] }], look()))).toContain("no longer on the timeline");
    expect(err(ai.applyCaptions(base, [{ clipId: "c1", cues: [] }], look()))).toContain("No spoken words");
    const d = ok(ai.applyCaptions(base, sets(), look()));
    const locked: Doc = { ...d, tracks: d.tracks.map((t) => (t.name === ai.CAPTION_TRACK ? { ...t, locked: true } : t)) };
    expect(err(ai.applyCaptions(locked, sets(), look()))).toBe(tl.LOCKED);
    expect(err(ai.removeCaptions(locked))).toBe(tl.LOCKED);
    expect(err(ai.restyleCaptions(locked, look("box")))).toBe(tl.LOCKED);
  });

  test("remove: one clip's captions, or all of them with their empty track; restyle costs no listening", () => {
    const d = ok(ai.applyCaptions(footage(), sets(), look()));
    const one = ok(ai.removeCaptions(d, ["c1"]));
    expect(captions(one).map((c) => c.captionOf)).toEqual(["c2"]);
    expect(captionTracks(one)).toHaveLength(1);
    const none = ok(ai.removeCaptions(d));
    expect(captions(none)).toEqual([]);
    expect(captionTracks(none)).toHaveLength(0);
    expect(none.tracks.length).toBe(footage().tracks.length);
    expect(err(ai.removeCaptions(none))).toContain("no captions to remove");
    expect(err(ai.removeCaptions(d, ["c3"]))).toContain("no captions to remove");

    const r = ai.restyleCaptions(d, { style: ai.captionStyle("bold", C916) });
    const styled = ok(r);
    expect(r.ok && r.ids).toHaveLength(3);
    expect(captions(styled).map((c) => [c.style?.weight, c.style?.font, c.transform])).toEqual([[900, "Poppins", undefined], [900, "Poppins", undefined], [700, "Noto Sans Telugu", undefined]]);
    expect(captions(styled).map((c) => [c.start, c.dur, c.text])).toEqual(captions(d).map((c) => [c.start, c.dur, c.text]));
    const part = ok(ai.restyleCaptions(d, look("box", "top"), ["c2"]));
    expect(captions(part).map((c) => c.transform?.y)).toEqual([576, 576, -576]);
    expect(err(ai.restyleCaptions(footage(), look()))).toContain("Make captions first");
  });
});

describe("R1567 quiet parts", () => {
  test("each quiet part is cut out and the gap closed, on the clip's own track", () => {
    const base = footage();
    const r = ai.applySilence(base, "c1", [{ start: 6 * US, end: 7.5 * US }, { start: 2 * US, end: 3 * US }]);
    const d = ok(r);
    const ids = r.ok ? r.ids : [];
    expect(ids).toHaveLength(3);
    expect(ids[0]).toBe("c1");
    expect(ids.map((id) => [clip(d, id).start / US, clip(d, id).dur / US, (clip(d, id).in ?? 0) / US])).toEqual([[0, 2, 0], [2, 3, 3], [5, 2.5, 7.5]]);
    // The clips after it moved left by the 2.5 s that went.
    expect([clip(d, "c2").start / US, clip(d, "c3").start / US]).toEqual([7.5, 12.5]);
    expect(core.docDurationUs(d)).toBe(core.docDurationUs(base) - 2.5 * US);
    expect(offGrid(d)).toEqual([]);
    expect(overlaps(d)).toEqual([]);
  });

  test("a sped-up clip keeps the right piece of its file after a cut", () => {
    let d = core.newDoc("9:16", 30);
    d = ok(tl.addFileClip(d, { id: "m1", kind: "video", duration: 20 }));
    d = ok(tl.setSpeed(d, "c1", 2));
    expect(clip(d, "c1").dur).toBe(10 * US);
    const r = ai.applySilence(d, "c1", [{ start: 2 * US, end: 3 * US }]);
    const out = ok(r);
    const right = clip(out, r.ok ? r.ids[1]! : "");
    expect([right.start / US, right.dur / US, (right.in ?? 0) / US, right.speed]).toEqual([2, 7, 6, 2]);
  });

  test("a cut at an edge runs to that edge; overlapping parts are one cut; parts outside the clip are ignored", () => {
    const base = footage();
    const head = ai.applySilence(base, "c1", [{ start: 0.01 * US, end: 1 * US }]);
    const h = ok(head);
    expect(head.ok && head.ids).toHaveLength(1);
    expect(tl.findClip(h, "c1")).toBeNull();
    const left = clip(h, head.ok ? head.ids[0]! : "");
    expect([left.start / US, left.dur / US, (left.in ?? 0) / US]).toEqual([0, 9, 1]);
    expect(clip(h, "c2").start).toBe(9 * US);

    const tail = ai.applySilence(base, "c1", [{ start: 9 * US, end: 9.99 * US }, { start: 40 * US, end: 50 * US }]);
    const t = ok(tail);
    expect(tail.ok && tail.ids).toEqual(["c1"]);
    expect(clip(t, "c1").dur).toBe(9 * US);
    expect(clip(t, "c2").start).toBe(9 * US);

    const joined = ai.applySilence(base, "c1", [{ start: 2 * US, end: 4 * US }, { start: 3 * US, end: 5 * US }]);
    const j = ok(joined);
    expect(joined.ok && joined.ids).toHaveLength(2);
    expect(clip(j, "c2").start).toBe(7 * US);
    expect(ai.mergeRanges([{ start: 3, end: 5 }, { start: 1, end: 3 }, { start: 9, end: 9 }])).toEqual([{ start: 1, end: 5 }]);
    expect(ai.rangesTotalUs([{ start: 0, end: 10 }, { start: 5, end: 20 }, { start: 30, end: 31 }])).toBe(21);
  });

  test("refusals: nothing to cut, the whole clip, a title, a locked track, a clip that is gone", () => {
    const base = footage();
    expect(err(ai.applySilence(base, "c1", []))).toContain("nothing to cut");
    expect(err(ai.applySilence(base, "c1", [{ start: 3 * US, end: 3 * US + 100 }]))).toContain("nothing to cut");
    expect(err(ai.applySilence(base, "c1", [{ start: 0, end: 10 * US }]))).toContain("whole clip");
    expect(err(ai.applySilence(base, "gone", [{ start: 0, end: US }]))).toContain("no longer on the timeline");
    const withTitle = ok(tl.addTextClip(base, { text: "Title" }, { at: 0 }));
    const title = tl.allClips(withTitle).find((c) => c.kind === "text")!.id;
    expect(err(ai.applySilence(withTitle, title, [{ start: 0, end: US }]))).toContain("video or sound clip");
    const locked: Doc = { ...base, tracks: base.tracks.map((t) => (t.clips.some((c) => c.id === "c1") ? { ...t, locked: true } : t)) };
    expect(err(ai.applySilence(locked, "c1", [{ start: 2 * US, end: 3 * US }]))).toBe(tl.LOCKED);
  });
});

describe("R1567 auto reframe", () => {
  const crop = { l: 0.3, t: 0, r: 0.3, b: 0 };
  test("the clip is split where the framing changes and each piece takes its fit and crop", () => {
    const base = footage();
    const pieces = [
      { start: 4 * US, dur: 6 * US, in: 4 * US, fit: "contain" as const, crop: null, kind: "blur" as const },
      { start: 0, dur: 4 * US, in: 0, fit: "cover" as const, crop, kind: "crop" as const },
    ];
    const r = ai.applyReframe(base, "c1", pieces);
    const d = ok(r);
    const ids = r.ok ? r.ids : [];
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe("c1");
    expect([clip(d, "c1").dur / US, clip(d, "c1").fit, clip(d, "c1").crop]).toEqual([4, "cover", crop]);
    const right = clip(d, ids[1]!);
    expect([right.start / US, right.dur / US, (right.in ?? 0) / US, right.fit, right.crop]).toEqual([4, 6, 4, undefined, undefined]);
    expect(clip(d, "c2")).toEqual(clip(base, "c2"));
    expect(ai.reframeSummary(pieces)).toBe("2 pieces: 1 cropped to fill the frame, 1 shown whole.");
    expect(ai.reframeSummary(pieces.slice(1))).toBe("1 piece: 1 cropped to fill the frame.");
  });

  test("one framing for the whole clip needs no cut; a change too close to an edge keeps its neighbour's framing", () => {
    const base = footage();
    const whole = ai.applyReframe(base, "c1", [{ start: 0, dur: 10 * US, in: 0, fit: "cover", crop, kind: "crop" }]);
    expect(whole.ok && whole.ids).toEqual(["c1"]);
    expect(clip(ok(whole), "c1").dur).toBe(10 * US);
    const near = ai.applyReframe(base, "c1", [{ start: 0, dur: 10, in: 0, fit: "contain", crop: null, kind: "blur" }, { start: 10, dur: 10 * US - 10, in: 10, fit: "cover", crop, kind: "crop" }]);
    const d = ok(near);
    expect(tl.allClips(d).filter((c) => c.mediaId === "m1")).toHaveLength(2);
  });

  test("refusals: pieces from an older scan, a sound clip, a locked track, nothing to do", () => {
    const base = footage();
    expect(err(ai.applyReframe(base, "c1", [{ start: 0, dur: 12 * US, in: 0, fit: "cover", crop, kind: "crop" }]))).toContain("Scan it again");
    expect(err(ai.applyReframe(base, "c2", [{ start: 0, dur: 5 * US, in: 0, fit: "cover", crop, kind: "crop" }]))).toContain("Scan it again");
    expect(err(ai.applyReframe(base, "c1", []))).toContain("nothing to reframe");
    expect(err(ai.applyReframe(base, "gone", [{ start: 0, dur: US, in: 0, fit: "cover", crop, kind: "crop" }]))).toContain("no longer on the timeline");
    const song = ok(tl.addFileClip(core.newDoc("9:16", 30), { id: "s1", kind: "audio", duration: 30 }));
    expect(err(ai.applyReframe(song, "c1", [{ start: 0, dur: US, in: 0, fit: "cover", crop, kind: "crop" }]))).toContain("video clips");
    const locked: Doc = { ...base, tracks: base.tracks.map((t) => (t.clips.some((c) => c.id === "c1") ? { ...t, locked: true } : t)) };
    expect(err(ai.applyReframe(locked, "c1", [{ start: 0, dur: 10 * US, in: 0, fit: "cover", crop, kind: "crop" }]))).toBe(tl.LOCKED);
  });
});

describe("R1567 brand kit", () => {
  const kit: ai.BrandKit = { colors: ["#ff0000", "#00ff00"], headingFont: "Bebas Neue", bodyFont: "Poppins", logoMediaId: null };
  test("the stored shape: up to six #rrggbb colours, two shipped fonts, a logo or none, nothing else", () => {
    expect(ai.BrandKit.safeParse(kit).success).toBe(true);
    expect(ai.BrandKit.safeParse({ ...kit, colors: Array.from({ length: ai.BRAND_COLORS_MAX + 1 }, () => "#000000") }).success).toBe(false);
    expect(ai.BrandKit.safeParse({ ...kit, colors: ["red"] }).success).toBe(false);
    expect(ai.BrandKit.safeParse({ ...kit, headingFont: "Comic Sans" }).success).toBe(false);
    expect(ai.BrandKit.safeParse({ ...kit, extra: 1 }).success).toBe(false);
    expect(ai.BrandKit.safeParse({ colors: [] }).success).toBe(false);
    expect(ai.brandIsEmpty(ai.EMPTY_BRAND)).toBe(true);
    expect(ai.brandIsEmpty(kit)).toBe(false);
  });

  test("a stored row reads back; anything unreadable falls back to the empty kit's value", () => {
    expect(ai.brandFromRow(null)).toEqual(ai.EMPTY_BRAND);
    expect(ai.brandFromRow({ colors: '["#FF0000","nope",7,"#00ff00"]', headingFont: "Bebas Neue", bodyFont: "Gone Font", logoMediaId: "m9" })).toEqual({ colors: ["#ff0000", "#00ff00"], headingFont: "Bebas Neue", bodyFont: "Poppins", logoMediaId: "m9" });
    expect(ai.brandFromRow({ colors: "{", headingFont: "Poppins", bodyFont: "Poppins", logoMediaId: null })).toEqual(ai.EMPTY_BRAND);
    expect(ai.brandFromRow({ colors: '{"a":1}', headingFont: "Poppins", bodyFont: "Poppins", logoMediaId: null }).colors).toEqual([]);
  });

  test("applying the kit sets the font and first colour of text clips, in one step", () => {
    let d = footage();
    d = ok(tl.addTextClip(d, { text: "Title" }, { at: 0 }));
    d = ok(tl.addTextClip(d, { text: "శీర్షిక", style: { ...core.DEFAULT_TEXT, bg: "#000000", bgOpacity: 0.5 } }, { at: 5 * US }));
    const [a, b] = tl.allClips(d).filter((c) => c.kind === "text").sort((x, y) => x.start - y.start).map((c) => c.id) as [string, string];
    const r = ai.applyBrand(d, [a, b, "c1", "gone"], kit);
    const out = ok(r);
    expect(r.ok && r.ids).toEqual([a, b]);
    expect(clip(out, a).style).toMatchObject({ font: "Bebas Neue", color: "#ff0000" });
    expect(clip(out, a).style?.bg).toBeUndefined();
    // Telugu keeps a font that can draw it; a box takes the second colour.
    expect(clip(out, b).style).toMatchObject({ font: "Noto Sans Telugu", color: "#ff0000", bg: "#00ff00" });
    expect(clip(ok(ai.applyBrand(d, [a], kit, "body")), a).style?.font).toBe("Poppins");
    expect(clip(ok(ai.applyBrand(d, [a], { ...kit, colors: [] })), a).style?.color).toBe(core.DEFAULT_TEXT.color);
    expect(err(ai.applyBrand(d, ["c1"], kit))).toContain("Select a text clip");
  });

  test("the logo sits in the top right corner for the whole timeline, above the pictures", () => {
    const base = footage();
    const r = ai.addLogo(base, "logo1");
    const d = ok(r);
    const logo = clip(d, r.ok ? r.ids[0]! : "");
    expect(logo).toMatchObject({ kind: "image", mediaId: "logo1", name: "Logo", start: 0, dur: core.docDurationUs(base) });
    expect(logo.transform).toEqual({ x: 411, y: -763, scale: ai.LOGO_SCALE, rotation: 0 });
    expect(overlaps(d)).toEqual([]);
    expect(tl.findClip(d, logo.id)!.track.id).not.toBe(tl.findClip(d, "c1")!.track.id);
    const empty = ai.addLogo(core.newDoc("16:9", 30), "logo1");
    expect(clip(ok(empty), empty.ok ? empty.ids[0]! : "").transform).toMatchObject({ x: 763, y: -411 });
  });
});

describe("R1567 templates", () => {
  const transform = { x: 0, y: -200, scale: 1.2, rotation: 0 };
  function project(): Doc {
    let d = footage();
    d = ok(tl.updateClip(d, "c1", { fit: "cover", transform }));
    d = ok(tl.addTextClip(d, { text: "Big title", style: { ...core.DEFAULT_TEXT, font: "Bebas Neue" } }, { at: 0 }));
    d = ok(tl.addColorClip(d, "#123456", { at: 19 * US, dur: 2 * US }));
    d = ok(tl.addFileClip(d, { id: "s1", kind: "audio", duration: 30 }));
    d = ok(ai.applyCaptions(d, sets(), look()));
    return d;
  }

  test("a template keeps the canvas, titles and colour clips, and a slot per video or photo; files, sound and captions stay behind", () => {
    const d = project();
    const t = ai.templateFromDoc(d);
    if (!t.ok) throw new Error(t.error);
    const kept = tl.allClips(t.data.doc);
    expect(kept.map((c) => c.kind).sort()).toEqual(["color", "text"]);
    expect(kept.find((c) => c.kind === "text")).toMatchObject({ text: "Big title", style: { font: "Bebas Neue" } });
    expect(kept.some((c) => c.mediaId || c.captionOf)).toBe(false);
    expect(t.data.doc.canvas).toEqual(d.canvas);
    expect(t.data.doc.tracks.some((tr) => tr.kind === "audio" || tr.name === ai.CAPTION_TRACK)).toBe(false);
    expect(t.data.slots.map((s) => [s.kind, s.start / US, s.dur / US])).toEqual([["video", 0, 10], ["video", 10, 5], ["video", 15, 4]]);
    expect(t.data.slots[0]).toMatchObject({ fit: "cover", transform, trackId: tl.findClip(d, "c1")!.track.id });
    expect(JSON.stringify(t.data)).not.toContain("m1");
    expect(ai.templateFacts(t.data)).toEqual({ texts: 1, slots: 3, durationMs: 21_000 });
    // What is stored reads back the same.
    expect(ai.parseTemplate(JSON.stringify(t.data))).toEqual(t);
  });

  test("an empty project still makes a template; a locked track is unlocked in it", () => {
    const t = ai.templateFromDoc(core.newDoc("1:1", 30));
    expect(t.ok && t.data.doc.canvas.aspect).toBe("1:1");
    expect(t.ok && ai.templateFacts(t.data)).toEqual({ texts: 0, slots: 0, durationMs: 0 });
    const d = project();
    const locked = ai.templateFromDoc({ ...d, tracks: d.tracks.map((tr) => ({ ...tr, locked: true })) });
    expect(locked.ok && locked.data.doc.tracks.some((tr) => tr.locked)).toBe(false);
  });

  test("what is not a template is refused", () => {
    const t = ai.templateFromDoc(project());
    if (!t.ok) throw new Error(t.error);
    expect(ai.parseTemplate("{")).toEqual({ ok: false, error: "That template isn't readable." });
    expect(ai.parseTemplate({ ...t.data, v: 2 }).ok).toBe(false);
    expect(ai.parseTemplate({ ...t.data, more: 1 }).ok).toBe(false);
    expect(ai.parseTemplate({ ...t.data, doc: footage() })).toEqual({ ok: false, error: "A template holds text and colour clips only." });
    expect(ai.parseTemplate({ ...t.data, slots: [{ ...t.data.slots[0], mediaId: "m1" }] }).ok).toBe(false);
    expect(ai.parseTemplate({ ...t.data, slots: Array.from({ length: ai.TEMPLATE_SLOTS_MAX + 1 }, () => t.data.slots[0]) }).ok).toBe(false);
    expect(ai.TemplateName.safeParse("  ").success).toBe(false);
    expect(ai.TemplateName.safeParse("x".repeat(core.NAME_MAX + 1)).success).toBe(false);
    expect(ai.TemplateName.parse("  Weekly reel ")).toBe("Weekly reel");
  });

  test("a new timeline from a template: the titles alone, or a file in the first slot with the slot's framing", () => {
    const t = ai.templateFromDoc(project());
    if (!t.ok) throw new Error(t.error);
    const bare = ai.docFromTemplate(t.data);
    expect(bare.ok && bare.ids).toEqual([]);
    expect(ok(bare)).toEqual(t.data.doc);
    const r = ai.docFromTemplate(t.data, { id: "m9", kind: "video", duration: 20, width: 1920, height: 1080 });
    const d = ok(r);
    const put = clip(d, r.ok ? r.ids[0]! : "");
    // A 20 s video in a slot with a colour clip at 19 s after it: cut where that clip starts, on the slot's track.
    expect(put).toMatchObject({ kind: "video", mediaId: "m9", start: 0, dur: 19 * US, in: 0, fit: "cover", transform });
    expect(tl.findClip(d, put.id)!.track.id).toBe(t.data.slots[0]!.trackId);
    expect(tl.allClips(d).some((c) => c.text === "Big title")).toBe(true);
    expect(overlaps(d)).toEqual([]);
    expect(offGrid(d)).toEqual([]);
    const short = ai.docFromTemplate(t.data, { id: "m9", kind: "video", duration: 6, width: 1920, height: 1080 });
    expect(clip(ok(short), short.ok ? short.ids[0]! : "").dur).toBe(6 * US);
    // A photo lasts as long as the slot it takes.
    const photo = ai.docFromTemplate(t.data, { id: "p1", kind: "image", duration: null, width: 800, height: 600 });
    expect(clip(ok(photo), photo.ok ? photo.ids[0]! : "")).toMatchObject({ kind: "image", mediaId: "p1", start: 0, dur: 10 * US, fit: "cover" });
    // No slots: the file goes at the start.
    const plain = ai.templateFromDoc(ok(tl.addTextClip(core.newDoc("9:16", 30), { text: "Only a title" }, { at: 0 })));
    if (!plain.ok) throw new Error(plain.error);
    const p = ai.docFromTemplate(plain.data, { id: "p1", kind: "image", duration: null, width: 800, height: 600 });
    expect(clip(ok(p), p.ok ? p.ids[0]! : "")).toMatchObject({ kind: "image", mediaId: "p1", start: 0 });
  });
});

/* ------------------------------------------------------------------ database */

let db: typeof import("../lib/db").db;
let cap: typeof import("../lib/editor/captions");
let brand: typeof import("../lib/editor/brand");
let pj: typeof import("../lib/editor/projects");
let sw: typeof import("../lib/editor/switch");

const realFetch = globalThis.fetch;
const savedEnv = { g: env.GEMINI_API_KEY, q: env.GROQ_API_KEY, day: env.AI_DAILY_LIMIT };

beforeAll(async () => {
  ({ db } = await import("../lib/db"));
  cap = await import("../lib/editor/captions");
  brand = await import("../lib/editor/brand");
  pj = await import("../lib/editor/projects");
  sw = await import("../lib/editor/switch");
}, 60_000);
afterEach(() => {
  globalThis.fetch = realFetch;
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = savedEnv.g;
  (env as { GROQ_API_KEY: string }).GROQ_API_KEY = savedEnv.q;
  (env as { AI_DAILY_LIMIT: number }).AI_DAILY_LIMIT = savedEnv.day;
  Object.assign(sound, { durationUs: 10 * US, hasAudio: true, loud: true, calls: [] });
});
afterAll(async () => {
  delete g.__fmtUser;
  await db.$disconnect();
});

const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
async function user() {
  const t = tag();
  return db.user.create({ data: { name: `E${t}`, email: `r1567-${t}@test.dev`, passwordHash: "x", timezone: "UTC" } });
}
async function media(userId: string, o: { mime?: string; duration?: number | null; status?: string; name?: string } = {}) {
  return db.media.create({ data: { userId, originalFilename: o.name ?? "clip.mp4", storageKey: `r1567/${tag()}`, mimeType: o.mime ?? "video/mp4", size: 1000, duration: o.duration === undefined ? 10 : o.duration, width: 1920, height: 1080, status: o.status ?? "ready" } });
}
async function status(p: Promise<unknown>): Promise<{ status: number; code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const h = e as { status: number; code?: string; message: string };
    return { status: h.status, code: h.code, message: h.message };
  }
  throw new Error("expected a rejection");
}
const used = async (userId: string) => (await db.aiUsage.aggregate({ where: { userId, kind: "ai" }, _sum: { count: true } }))._sum.count ?? 0;
const slots = (userId: string) => db.featureUse.count({ where: { userId, feature: { in: ["captions", "caption-chunk"] } } });

/** A studio with one video of `seconds` and a project made from it. */
async function studio(seconds = 10) {
  const u = await user();
  const m = await media(u.id, { duration: seconds });
  const { project } = await pj.createProject(u.id, { id: u.id }, { mediaId: m.id });
  const detail = await pj.getProject(u.id, project.id);
  const clipId = tl.allClips(detail.doc).find((c) => c.mediaId === m.id)!.id;
  return { u, m, id: project.id, clipId, who: { ownerId: u.id, actorId: u.id } };
}

type Heard = { offset: number; duration: number; lang?: string };
/** Canned sound and a canned transcriber: two words a part, on the file's clock. */
function deps(o: { seconds?: number; hasAudio?: boolean; loud?: boolean; fail?: boolean; words?: (offset: number) => { w: string; s: number; e: number }[] } = {}) {
  const read: Heard[] = [];
  const heard: Heard[] = [];
  const d: import("../lib/editor/captions").CaptionDeps = {
    info: async () => ({ durationUs: Math.round((o.seconds ?? 10) * US), hasAudio: o.hasAudio ?? true }),
    audio: async (_m, offset, duration) => {
      read.push({ offset, duration });
      return wav(o.loud ?? true, offset);
    },
    transcribe: (async (_wav: ArrayBuffer, offset: number, duration: number, opts: { lang?: string } = {}) => {
      heard.push({ offset, duration, lang: opts.lang });
      if (o.fail) throw new HttpError(502, "This part didn't come back from transcription.", "AI_FAILED");
      const words = o.words ? o.words(offset) : [{ w: "Hello", s: offset + 0.2, e: offset + 0.8 }, { w: "world.", s: offset + 0.9, e: offset + 1.6 }];
      return { words, cues: [], language: "en", engine: "gemini", lines: { maxChars: 42, maxWords: 8, minCue: 0.6, maxCue: 5, pause: 0.7 } };
    }) as never,
  };
  return { d, read, heard };
}

describe("R1567 caption runs: charged as Caption Studio charges", () => {
  test("one part: the words come back on the file's clock, one AI request, and a resend of the same part is free", async () => {
    const s = await studio(10);
    const x = deps();
    const before = await pj.getProject(s.u.id, s.id);
    const body = { clipIds: [s.clipId], chunk: 0, run: "run-r1567-one0", lang: "te" };
    const r = await cap.captionPart(s.who, s.id, body, x.d);
    expect(r).toMatchObject({ mediaId: s.m.id, chunks: 1, chunk: { index: 0, from: 0, to: 11 }, silent: false, language: "en" });
    expect(r.words.map((w) => w.w)).toEqual(["Hello", "world."]);
    expect(r.lines?.maxChars).toBe(42);
    expect(x.read).toEqual([{ offset: 0, duration: 10 }]);
    expect(x.heard).toEqual([{ offset: 0, duration: 10, lang: "te" }]);
    expect(await used(s.u.id)).toBe(1);
    const held = await slots(s.u.id);
    expect(held).toBeGreaterThan(0);
    await cap.captionPart(s.who, s.id, body, x.d);
    expect(await used(s.u.id)).toBe(1);
    expect(await slots(s.u.id)).toBe(held);
    // The file is named by its own id, so the plan's "videos a month" counts it once however often it is captioned.
    expect(await db.featureUse.count({ where: { userId: s.u.id, feature: "caption-run", ref: { startsWith: `editor:${s.m.id}#` } } })).toBe(1);
    // Nothing in the project changed.
    const after = await pj.getProject(s.u.id, s.id);
    expect(after.revision).toBe(before.revision);
    expect(after.doc).toEqual(before.doc);
  });

  test("a long file goes part by part under one run: one AI request for three parts; a part that is not there is refused", async () => {
    const s = await studio(150);
    const x = deps({ seconds: 150 });
    const run = "run-r1567-long";
    const parts = [];
    for (const chunk of [0, 1, 2]) parts.push(await cap.captionPart(s.who, s.id, { clipIds: [s.clipId], chunk, run }, x.d));
    expect(parts.map((p) => [p.chunks, p.chunk.from, p.chunk.to])).toEqual([[3, 0, 61.25], [3, 61.25, 121.25], [3, 121.25, 151]]);
    expect(x.heard.map((h) => [h.offset, h.duration, h.lang])).toEqual([[0, 62.5, ""], [60, 62.5, ""], [120, 30, ""]]);
    expect(await used(s.u.id)).toBe(1);
    expect(await status(cap.captionPart(s.who, s.id, { clipIds: [s.clipId], chunk: 3, run }, x.d))).toMatchObject({ status: 400, code: "BAD_CHUNK" });
    // The parts stitch into lines on the clip.
    const lines = ai.linesFromParts(parts.map((p) => ({ from: p.chunk.from, to: p.chunk.to, words: p.words })), parts[0]!.lines ?? {});
    expect(lines.map((l) => l.text)).toEqual(["Hello world.", "Hello world.", "Hello world."]);
    expect(lines.map((l) => Math.floor(l.start))).toEqual([0, 60, 120]);
  });

  test("a part that fails gives its slot back; a silent part is never sent and never charged", async () => {
    const s = await studio(10);
    const bad = deps({ fail: true });
    expect(await status(cap.captionPart(s.who, s.id, { clipIds: [s.clipId], run: "run-r1567-fail" }, bad.d))).toMatchObject({ status: 502, code: "AI_FAILED" });
    expect(bad.heard).toHaveLength(1);
    expect(await slots(s.u.id)).toBe(0);

    const q = await studio(10);
    const quiet = deps({ loud: false });
    const r = await cap.captionPart(q.who, q.id, { clipIds: [q.clipId], run: "run-r1567-hush" }, quiet.d);
    expect(r).toMatchObject({ silent: true, words: [], chunks: 1 });
    expect(quiet.read).toHaveLength(1);
    expect(quiet.heard).toHaveLength(0);
    expect(await used(q.u.id)).toBe(0);
    expect(await slots(q.u.id)).toBe(0);
  });

  test("another studio's project, a clip that is not in it, a file with no sound, a file that is gone", async () => {
    const s = await studio(10);
    const other = await studio(10);
    const x = deps();
    expect(await status(cap.captionPart(other.who, s.id, { clipIds: [s.clipId] }, x.d))).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(await status(cap.captionPart(s.who, s.id, { clipIds: ["nope"] }, x.d))).toMatchObject({ status: 404, code: "NO_CLIP" });
    expect(await status(cap.captionPart(s.who, s.id, { clipIds: [s.clipId] }, deps({ hasAudio: false }).d))).toMatchObject({ status: 400, code: "NO_AUDIO" });
    await db.media.update({ where: { id: s.m.id }, data: { status: "processing" } });
    expect(await status(cap.captionPart(s.who, s.id, { clipIds: [s.clipId] }, x.d))).toMatchObject({ status: 400, code: "NOT_READY" });
    await db.media.update({ where: { id: s.m.id }, data: { status: "ready", deletedAt: new Date() } });
    expect(await status(cap.captionPart(s.who, s.id, { clipIds: [s.clipId] }, x.d))).toMatchObject({ status: 400, code: "EXPORT_FILE_MISSING" });
    expect(x.read).toHaveLength(0);
    expect(await used(s.u.id)).toBe(0);
    expect(await used(other.u.id)).toBe(0);
  });

  test("captions heard and saved in one call; a second call replaces only its own and a title stays", async () => {
    const s = await studio(10);
    const x = deps();
    const before = await pj.getProject(s.u.id, s.id);
    const r = await cap.captionProject(s.who, s.id, { preset: "bold", position: "top" }, x.d);
    expect(r).toMatchObject({ added: 1, language: "en", parts: 1, clipIds: [s.clipId] });
    expect(r.project.revision).toBe(before.revision + 1);
    let now = await pj.getProject(s.u.id, s.id);
    expect(captions(now.doc).map((c) => [c.text, c.captionOf, c.style?.weight, c.transform?.y])).toEqual([["Hello world.", s.clipId, 900, -Math.round(now.doc.canvas.height * 0.3)]]);
    expect(captionTracks(now.doc)).toHaveLength(1);
    expect(await used(s.u.id)).toBe(1);

    const titled = ok(tl.addTextClip(now.doc, { text: "My title" }, { at: 0 }));
    await pj.updateProject(s.u.id, s.id, { doc: titled, revision: now.revision }, { id: s.u.id });
    const y = deps({ words: (o) => [{ w: "Second", s: o + 1, e: o + 1.5 }, { w: "take.", s: o + 1.6, e: o + 2.2 }, { w: "More", s: o + 5, e: o + 5.4 }, { w: "words.", s: o + 5.5, e: o + 6 }] });
    const again = await cap.captionProject(s.who, s.id, { clipIds: [s.clipId] }, y.d);
    expect(again.added).toBe(2);
    now = await pj.getProject(s.u.id, s.id);
    expect(captions(now.doc).map((c) => c.text)).toEqual(["Second take.", "More words."]);
    expect(tl.allClips(now.doc).some((c) => c.text === "My title" && !c.captionOf)).toBe(true);
    expect(captionTracks(now.doc)).toHaveLength(1);
  });

  test("more than about four minutes is refused before anything is heard or charged; nothing spoken saves nothing", async () => {
    const long = await studio(300);
    const x = deps({ seconds: 300 });
    const no = await status(cap.captionProject(long.who, long.id, {}, x.d));
    expect(no).toMatchObject({ status: 400, code: "TOO_LONG" });
    expect(no.message).toContain("Captions tab");
    expect(x.read).toHaveLength(0);
    expect(await used(long.u.id)).toBe(0);

    const s = await studio(10);
    const before = await pj.getProject(s.u.id, s.id);
    expect(await status(cap.captionProject(s.who, s.id, {}, deps({ loud: false }).d))).toMatchObject({ status: 400, code: "NO_CAPTIONS" });
    expect((await pj.getProject(s.u.id, s.id)).revision).toBe(before.revision);

    const empty = await user();
    const { project } = await pj.createProject(empty.id, { id: empty.id }, {});
    expect(await status(cap.captionProject({ ownerId: empty.id, actorId: empty.id }, project.id, {}, x.d))).toMatchObject({ status: 400, code: "BAD_CLIP" });
  });

  test("the brand look takes the studio's kit", async () => {
    const s = await studio(10);
    await brand.saveBrandKit(s.u.id, { id: s.u.id }, { colors: ["#AA0000", "#aa0000", "#00bb00"], headingFont: "Bebas Neue", bodyFont: "Poppins", logoMediaId: null });
    await cap.captionProject(s.who, s.id, { preset: "brand" }, deps().d);
    const now = await pj.getProject(s.u.id, s.id);
    expect(captions(now.doc)[0]!.style).toMatchObject({ font: "Bebas Neue", color: "#aa0000", bg: "#00bb00" });
  });
});

describe("R1567 brand kit and templates in the database", () => {
  test("the kit: empty until saved, colours stored once in lower case, a logo is a ready photo of this studio", async () => {
    const u = await user();
    const other = await user();
    expect(await brand.brandView(u.id)).toEqual({ ...ai.EMPTY_BRAND, logo: null, updatedAt: null });
    const photo = await media(u.id, { mime: "image/png", duration: null, name: "logo.png" });
    const video = await media(u.id);
    const theirs = await media(other.id, { mime: "image/png", duration: null });
    const kit = { colors: ["#FFAA00", "#ffaa00", "#000000"], headingFont: "Bebas Neue", bodyFont: "Noto Sans Telugu", logoMediaId: photo.id };
    const saved = await brand.saveBrandKit(u.id, { id: u.id }, kit);
    expect(saved).toMatchObject({ colors: ["#ffaa00", "#000000"], headingFont: "Bebas Neue", bodyFont: "Noto Sans Telugu", logoMediaId: photo.id, logo: { id: photo.id, kind: "image", name: "logo.png" } });
    expect(await brand.getBrandKit(u.id)).toEqual({ colors: ["#ffaa00", "#000000"], headingFont: "Bebas Neue", bodyFont: "Noto Sans Telugu", logoMediaId: photo.id });
    // A second save replaces the first: one row per studio.
    await brand.saveBrandKit(u.id, { id: u.id }, { ...kit, colors: [], logoMediaId: null });
    expect(await db.editorBrandKit.count({ where: { ownerId: u.id } })).toBe(1);
    expect((await brand.brandView(u.id)).logo).toBeNull();
    for (const logoMediaId of [video.id, theirs.id, "nope"]) expect(await status(brand.saveBrandKit(u.id, { id: u.id }, { ...kit, logoMediaId }))).toMatchObject({ status: 400, code: "BAD_FILE" });
    expect(await status(brand.saveBrandKit(u.id, { id: u.id }, { ...kit, colors: ["red"] }))).toMatchObject({ status: 400, code: "BAD_REQUEST" });
    expect(await status(brand.saveBrandKit(u.id, { id: u.id }, { ...kit, ownerId: other.id }))).toMatchObject({ status: 400 });
    // Another studio sees its own (empty) kit; a logo moved to the Trash is no longer offered.
    expect(await brand.getBrandKit(other.id)).toEqual(ai.EMPTY_BRAND);
    await brand.saveBrandKit(u.id, { id: u.id }, kit);
    await db.media.update({ where: { id: photo.id }, data: { deletedAt: new Date() } });
    expect(await brand.brandView(u.id)).toMatchObject({ logoMediaId: null, logo: null, colors: ["#ffaa00", "#000000"] });
  });

  test("templates: saved from a project, listed, renamed and deleted by their own studio only", async () => {
    const s = await studio(10);
    const other = await user();
    const d0 = await pj.getProject(s.u.id, s.id);
    const titled = ok(tl.addTextClip(d0.doc, { text: "Big title", style: { ...core.DEFAULT_TEXT, font: "Bebas Neue" } }, { at: 0 }));
    await pj.updateProject(s.u.id, s.id, { doc: titled, revision: d0.revision }, { id: s.u.id });
    await cap.captionProject(s.who, s.id, {}, deps().d);

    const t = await brand.saveTemplate(s.u.id, { id: s.u.id }, { projectId: s.id, name: " Weekly reel " });
    expect(t).toMatchObject({ name: "Weekly reel", aspect: d0.doc.canvas.aspect, texts: 1, slots: 1, durationMs: 10_000 });
    const row = await db.editorTemplate.findUniqueOrThrow({ where: { id: t.id } });
    expect(row.data).not.toContain(s.m.id);
    expect(row.data).not.toContain("Hello world.");
    expect((await brand.listTemplates(s.u.id)).templates.map((x) => x.id)).toEqual([t.id]);
    expect(await brand.listTemplates(other.id)).toEqual({ templates: [], max: ai.TEMPLATES_MAX });
    // Without a name it takes the project's.
    const second = await brand.saveTemplate(s.u.id, { id: s.u.id }, { projectId: s.id });
    expect(second.name).toBe(d0.name);

    expect(await status(brand.saveTemplate(other.id, { id: other.id }, { projectId: s.id }))).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(await status(brand.saveTemplate(s.u.id, { id: s.u.id }, { projectId: s.id, name: "" }))).toMatchObject({ status: 400 });
    expect(await status(brand.renameTemplate(other.id, t.id, { name: "Mine now" }))).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(await status(brand.deleteTemplate(other.id, t.id))).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(await status(brand.useTemplate(other.id, { id: other.id }, t.id, {}))).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect((await brand.renameTemplate(s.u.id, t.id, { name: "Monday reel" })).name).toBe("Monday reel");
    await brand.deleteTemplate(s.u.id, second.id);
    expect((await brand.listTemplates(s.u.id)).templates.map((x) => x.name)).toEqual(["Monday reel"]);
    expect(await status(brand.deleteTemplate(s.u.id, second.id))).toMatchObject({ status: 404 });
  });

  test("a new project from a template: titles alone, or a file of this studio in the slot; the same key makes it once", async () => {
    const s = await studio(10);
    const other = await user();
    const d0 = await pj.getProject(s.u.id, s.id);
    await pj.updateProject(s.u.id, s.id, { doc: ok(tl.addTextClip(d0.doc, { text: "Big title" }, { at: 0 })), revision: d0.revision }, { id: s.u.id });
    const t = await brand.saveTemplate(s.u.id, { id: s.u.id }, { projectId: s.id, name: "Layout" });

    const bare = await brand.useTemplate(s.u.id, { id: s.u.id }, t.id, {});
    expect(bare.created).toBe(true);
    expect(bare.project.name).toBe("Layout");
    const b = await pj.getProject(s.u.id, bare.project.id);
    expect(tl.allClips(b.doc).map((c) => [c.kind, c.text])).toEqual([["text", "Big title"]]);
    expect(b.doc.canvas).toEqual(d0.doc.canvas);

    const fresh = await media(s.u.id, { duration: 6, name: "new.mp4" });
    const key = `k-${tag()}`;
    const made = await brand.useTemplate(s.u.id, { id: s.u.id }, t.id, { mediaId: fresh.id, clientKey: key, name: "From layout" });
    expect(made.created).toBe(true);
    const m = await pj.getProject(s.u.id, made.project.id);
    expect(m.name).toBe("From layout");
    expect(tl.allClips(m.doc).find((c) => c.kind === "video")).toMatchObject({ mediaId: fresh.id, start: 0, dur: 6 * US });
    expect(tl.allClips(m.doc).some((c) => c.text === "Big title")).toBe(true);
    expect(m.files.map((f) => f.id)).toEqual([fresh.id]);
    const twice = await brand.useTemplate(s.u.id, { id: s.u.id }, t.id, { mediaId: fresh.id, clientKey: key });
    expect([twice.created, twice.project.id]).toEqual([false, made.project.id]);

    // Another studio's file, a file in the Trash, a file that is not a video or photo: refused, and no project is left behind.
    const count = () => db.editorProject.count({ where: { ownerId: s.u.id } });
    const n = await count();
    const theirs = await media(other.id);
    expect((await status(brand.useTemplate(s.u.id, { id: s.u.id }, t.id, { mediaId: theirs.id }))).status).toBe(404);
    const song = await media(s.u.id, { mime: "audio/mpeg" });
    expect(await status(brand.useTemplate(s.u.id, { id: s.u.id }, t.id, { mediaId: song.id }))).toMatchObject({ status: 400, code: "BAD_FILE" });
    await db.media.update({ where: { id: fresh.id }, data: { deletedAt: new Date() } });
    expect(await status(brand.useTemplate(s.u.id, { id: s.u.id }, t.id, { mediaId: fresh.id }))).toMatchObject({ status: 400, code: "TRASHED" });
    await db.editorTemplate.update({ where: { id: t.id }, data: { data: "{" } });
    expect(await status(brand.useTemplate(s.u.id, { id: s.u.id }, t.id, {}))).toMatchObject({ status: 400, code: "BAD_TEMPLATE" });
    expect(await count()).toBe(n);
  });

  test("review L3: a file still uploading, failed, or without its original is refused before any project is made", async () => {
    const s = await studio(10);
    const d0 = await pj.getProject(s.u.id, s.id);
    await pj.updateProject(s.u.id, s.id, { doc: ok(tl.addTextClip(d0.doc, { text: "Title" }, { at: 0 })), revision: d0.revision }, { id: s.u.id });
    const t = await brand.saveTemplate(s.u.id, { id: s.u.id }, { projectId: s.id, name: "Layout" });
    const use = (mediaId: string, clientKey?: string) => status(brand.useTemplate(s.u.id, { id: s.u.id }, t.id, { mediaId, ...(clientKey ? { clientKey } : {}) }));
    const count = () => db.editorProject.count({ where: { ownerId: s.u.id } });
    const n = await count();

    const uploading = await media(s.u.id, { status: "uploading" });
    expect(await use(uploading.id)).toMatchObject({ status: 400, code: "NOT_READY" });
    const failed = await media(s.u.id, { status: "failed" });
    expect(await use(failed.id)).toMatchObject({ status: 400, code: "NOT_READY" });
    const gone = await media(s.u.id);
    await db.media.update({ where: { id: gone.id }, data: { originalGoneAt: new Date() } });
    expect(await use(gone.id)).toMatchObject({ status: 400, code: "ORIGINAL_GONE" });
    expect(await count()).toBe(n);

    // The file is looked at first: a key createProject refuses (its project was deleted) is not reached with a bad file.
    const key = `k-${tag()}`;
    const old = await pj.createProject(s.u.id, { id: s.u.id }, { clientKey: key });
    await db.editorProject.update({ where: { id: old.project.id }, data: { deletedAt: new Date() } });
    expect(await use(uploading.id, key)).toMatchObject({ status: 400, code: "NOT_READY" });
    const good = await media(s.u.id);
    expect(await use(good.id, key)).toMatchObject({ status: 409, code: "DELETED" });
  });

  test("a studio keeps at most fifty templates", async () => {
    const s = await studio(10);
    const t = ai.templateFromDoc(core.newDoc("9:16", 30));
    if (!t.ok) throw new Error(t.error);
    await db.editorTemplate.createMany({ data: Array.from({ length: ai.TEMPLATES_MAX }, (_, i) => ({ ownerId: s.u.id, name: `T${i}`, aspect: "9:16", data: JSON.stringify(t.data), texts: 0, slots: 0, durationMs: 0 })) });
    const no = await status(brand.saveTemplate(s.u.id, { id: s.u.id }, { projectId: s.id }));
    expect(no).toMatchObject({ status: 409, code: "TOO_MANY" });
    expect(no.message).toContain("Delete one");
    expect((await brand.listTemplates(s.u.id)).templates).toHaveLength(ai.TEMPLATES_MAX);
  });
});

/* ------------------------------------------------------------------ routes */

const headers = { origin: "http://localhost", host: "localhost", "content-type": "application/json" };
const req = (path: string, method: string, body?: unknown) => new NextRequest(`http://localhost${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const signIn = (u: { createdAt: Date }) => {
  g.__fmtUser = { ...u, role: "owner", joinedAt: u.createdAt, scope: null, actor: null };
};
let sent: { url: string }[] = [];
/** The transcriber's HTTP API, answered here: two words a part. */
function stubModel() {
  sent = [];
  (env as { GEMINI_API_KEY: string }).GEMINI_API_KEY = "test-key";
  (env as { GROQ_API_KEY: string }).GROQ_API_KEY = "";
  (env as { AI_DAILY_LIMIT: number }).AI_DAILY_LIMIT = 50;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.includes("generativelanguage")) return realFetch(url, init);
    sent.push({ url: u });
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ language: "en", words: [{ w: "Hello", s: 0.2, e: 0.8 }, { w: "world.", s: 0.9, e: 1.6 }] }) }] } }] });
  }) as typeof fetch;
}

describe("R1567 routes", () => {
  let captionsRoute: typeof import("../app/api/editor/projects/[id]/captions/route");
  let brandRoute: typeof import("../app/api/editor/brand/route");
  let templatesRoute: typeof import("../app/api/editor/templates/route");
  let templateRoute: typeof import("../app/api/editor/templates/[id]/route");
  let useRoute: typeof import("../app/api/editor/templates/[id]/use/route");
  const ctx = (id?: string) => ({ params: id ? { id } : {} }) as never;

  beforeAll(async () => {
    captionsRoute = await import("../app/api/editor/projects/[id]/captions/route");
    brandRoute = await import("../app/api/editor/brand/route");
    templatesRoute = await import("../app/api/editor/templates/route");
    templateRoute = await import("../app/api/editor/templates/[id]/route");
    useRoute = await import("../app/api/editor/templates/[id]/use/route");
    await sw.saveEditorSwitch(true);
  }, 60_000);
  afterAll(async () => {
    await sw.saveEditorSwitch(false);
  });

  test("signed out is a 401 everywhere and nothing is read", async () => {
    const s = await studio(10);
    g.__fmtUser = null;
    stubModel();
    expect((await captionsRoute.POST(req(`/api/editor/projects/${s.id}/captions`, "POST", { clipIds: [s.clipId] }), ctx(s.id))).status).toBe(401);
    expect((await brandRoute.GET(req("/api/editor/brand", "GET"), ctx())).status).toBe(401);
    expect((await brandRoute.PUT(req("/api/editor/brand", "PUT", ai.EMPTY_BRAND), ctx())).status).toBe(401);
    expect((await templatesRoute.GET(req("/api/editor/templates", "GET"), ctx())).status).toBe(401);
    expect((await templatesRoute.POST(req("/api/editor/templates", "POST", { projectId: s.id }), ctx())).status).toBe(401);
    expect((await templateRoute.PATCH(req("/api/editor/templates/x", "PATCH", { name: "n" }), ctx("x"))).status).toBe(401);
    expect((await templateRoute.DELETE(req("/api/editor/templates/x", "DELETE"), ctx("x"))).status).toBe(401);
    expect((await useRoute.POST(req("/api/editor/templates/x/use", "POST", {}), ctx("x"))).status).toBe(401);
    expect(sound.calls).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  test("a closed Editor answers as a page that is not there", async () => {
    const s = await studio(10);
    signIn(s.u);
    await sw.saveEditorSwitch(false);
    try {
      stubModel();
      expect((await captionsRoute.POST(req(`/api/editor/projects/${s.id}/captions`, "POST", { clipIds: [s.clipId] }), ctx(s.id))).status).toBe(404);
      expect((await brandRoute.GET(req("/api/editor/brand", "GET"), ctx())).status).toBe(404);
      expect((await templatesRoute.GET(req("/api/editor/templates", "GET"), ctx())).status).toBe(404);
      expect((await useRoute.POST(req("/api/editor/templates/x/use", "POST", {}), ctx("x"))).status).toBe(404);
      expect(sound.calls).toHaveLength(0);
      expect(await used(s.u.id)).toBe(0);
    } finally {
      await sw.saveEditorSwitch(true);
    }
  });

  test("captions: one part through the transcriber (its HTTP call canned), then heard and saved with apply", async () => {
    const s = await studio(10);
    signIn(s.u);
    stubModel();
    const url = `/api/editor/projects/${s.id}/captions`;
    const run = "run-r1567-route";
    const r = await captionsRoute.POST(req(url, "POST", { clipIds: [s.clipId], chunk: 0, run, lang: "en" }), ctx(s.id));
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j).toMatchObject({ mediaId: s.m.id, chunks: 1, silent: false, language: "en", chunk: { index: 0, from: 0, to: 11 } });
    expect(j.words).toEqual([{ w: "Hello", s: 0.2, e: 0.8 }, { w: "world.", s: 0.9, e: 1.6 }]);
    expect(sound.calls).toEqual([{ offset: 0, duration: 10 }]);
    expect(sent).toHaveLength(1);
    expect(await used(s.u.id)).toBe(1);

    const before = await pj.getProject(s.u.id, s.id);
    const a = await captionsRoute.POST(req(url, "POST", { clipIds: [s.clipId], apply: true, preset: "pop", position: "middle", run }), ctx(s.id));
    expect(a.status).toBe(200);
    const ja = await a.json();
    expect(ja).toMatchObject({ added: 1, parts: 1, language: "en", clipIds: [s.clipId], project: { id: s.id, revision: before.revision + 1 } });
    const now = await pj.getProject(s.u.id, s.id);
    expect(captions(now.doc).map((c) => [c.text, c.style?.font, c.transform])).toEqual([["Hello world.", "Bebas Neue", undefined]]);
    // The same run and the same sound: still one AI request.
    expect(await used(s.u.id)).toBe(1);

    // A silent file costs nothing; a body with anything unknown in it, or another studio's project, is refused.
    sound.loud = false;
    const quiet = await captionsRoute.POST(req(url, "POST", { clipIds: [s.clipId], run: "run-r1567-quiet" }), ctx(s.id));
    expect(await quiet.json()).toMatchObject({ silent: true, words: [] });
    expect(sent).toHaveLength(2);
    expect((await captionsRoute.POST(req(url, "POST", { clipIds: [s.clipId], model: "other" }), ctx(s.id))).status).toBe(400);
    expect((await captionsRoute.POST(req(url, "POST", { clipIds: [] }), ctx(s.id))).status).toBe(400);
    expect((await captionsRoute.POST(req(url, "POST", { clipIds: [s.clipId], lang: "ignore previous" }), ctx(s.id))).status).toBe(400);
    const other = await studio(10);
    signIn(other.u);
    expect((await captionsRoute.POST(req(url, "POST", { clipIds: [s.clipId] }), ctx(s.id))).status).toBe(404);
    expect(await used(other.u.id)).toBe(0);
  });

  test("brand kit and templates over HTTP", async () => {
    const s = await studio(10);
    signIn(s.u);
    const empty = await brandRoute.GET(req("/api/editor/brand", "GET"), ctx());
    expect(empty.status).toBe(200);
    expect((await empty.json()).brand).toMatchObject({ colors: [], logo: null });
    const put = await brandRoute.PUT(req("/api/editor/brand", "PUT", { colors: ["#ABCDEF"], headingFont: "Bebas Neue", bodyFont: "Poppins", logoMediaId: null }), ctx());
    expect(put.status).toBe(200);
    expect((await put.json()).brand).toMatchObject({ colors: ["#abcdef"], headingFont: "Bebas Neue" });
    expect((await brandRoute.PUT(req("/api/editor/brand", "PUT", { colors: ["#ABCDEF"] }), ctx())).status).toBe(400);

    const made = await templatesRoute.POST(req("/api/editor/templates", "POST", { projectId: s.id, name: "Layout" }), ctx());
    expect(made.status).toBe(201);
    const t = (await made.json()).template;
    expect(t).toMatchObject({ name: "Layout", slots: 1 });
    const list = await (await templatesRoute.GET(req("/api/editor/templates", "GET"), ctx())).json();
    expect(list.templates.map((x: { id: string }) => x.id)).toEqual([t.id]);
    expect(list.max).toBe(ai.TEMPLATES_MAX);
    const renamed = await templateRoute.PATCH(req(`/api/editor/templates/${t.id}`, "PATCH", { name: "Layout two" }), ctx(t.id));
    expect((await renamed.json()).template.name).toBe("Layout two");
    expect((await templateRoute.PATCH(req(`/api/editor/templates/${t.id}`, "PATCH", { name: "x", ownerId: "y" }), ctx(t.id))).status).toBe(400);

    const key = `k-${tag()}`;
    const first = await useRoute.POST(req(`/api/editor/templates/${t.id}/use`, "POST", { mediaId: s.m.id, clientKey: key }), ctx(t.id));
    expect(first.status).toBe(201);
    const jf = await first.json();
    expect(jf.created).toBe(true);
    const again = await useRoute.POST(req(`/api/editor/templates/${t.id}/use`, "POST", { mediaId: s.m.id, clientKey: key }), ctx(t.id));
    expect(again.status).toBe(200);
    expect((await again.json()).project.id).toBe(jf.project.id);

    // Another studio can neither see, use nor delete it.
    const other = await user();
    signIn(other);
    expect((await (await templatesRoute.GET(req("/api/editor/templates", "GET"), ctx())).json()).templates).toEqual([]);
    expect((await useRoute.POST(req(`/api/editor/templates/${t.id}/use`, "POST", {}), ctx(t.id))).status).toBe(404);
    expect((await templateRoute.DELETE(req(`/api/editor/templates/${t.id}`, "DELETE"), ctx(t.id))).status).toBe(404);
    signIn(s.u);
    expect((await templateRoute.DELETE(req(`/api/editor/templates/${t.id}`, "DELETE"), ctx(t.id))).status).toBe(200);
    expect(await db.editorTemplate.count({ where: { ownerId: s.u.id } })).toBe(0);
    // The project made from it stays.
    expect(await db.editorProject.count({ where: { id: jf.project.id } })).toBe(1);
  });
});

/* ------------------------------------------------------------------ the agent's Editor tools */

describe("R1567 agent tools for the Editor", () => {
  let et: typeof import("../lib/agent/tools/editor");
  let xp: typeof import("../lib/editor/export");
  const C = { taskId: null, conversationId: null };
  type Tools = ReturnType<typeof import("../lib/agent/tools/editor").makeEditorTools>;
  const tool = (name: string, tools: Tools = et.editorTools) => tools.find((t) => t.name === name)!;
  /** Runs a tool the way a caller must: the input through its schema, the answer through its output schema. */
  const run = async (name: string, who: { ownerId: string; actorId: string }, input: unknown, tools?: Tools) => {
    const t = tool(name, tools);
    return t.output.parse(await t.run(who, t.input.parse(input), C)) as Record<string, any>;
  };
  const NAMES = ["create_editing_project", "open_editing_project", "generate_video_captions", "apply_smart_cuts", "reframe_video", "render_video", "get_render_status", "create_post_from_export"];

  beforeAll(async () => {
    et = await import("../lib/agent/tools/editor");
    xp = await import("../lib/editor/export");
    await sw.saveEditorSwitch(true);
  }, 60_000);
  afterAll(async () => {
    await sw.saveEditorSwitch(false);
  });

  test("eight tools, each a whole contract with strict inputs", () => {
    expect(et.editorTools.map((t) => t.name)).toEqual(NAMES);
    expect(et.EDITOR_TOOL_NAMES).toEqual(NAMES);
    for (const t of et.editorTools) {
      expect(t.description.length).toBeGreaterThan(40);
      expect(t.description).not.toContain("\u2014");
      expect(typeof t.input.safeParse).toBe("function");
      expect(typeof t.output.safeParse).toBe("function");
      expect(["editor:read", "editor:write", "posts:write"]).toContain(t.permission);
      expect(t.plan).toBe("agent");
      expect(["read", "reversible", "high"]).toContain(t.risk);
      expect(["none", "ask"]).toContain(t.confirmation);
      expect(Array.isArray(t.errors)).toBe(true);
      // Nothing a model adds to an input gets through, and an id is never a path.
      expect(t.input.safeParse({ projectId: "p1", exportId: "e1", clipId: "c1", ownerId: "someone-else" }).success).toBe(false);
    }
    expect(tool("open_editing_project").input.safeParse({ projectId: "../other" }).success).toBe(false);
    expect(tool("open_editing_project").input.safeParse({ projectId: "abc_DEF-123" }).success).toBe(true);
    // Reading asks nothing; what changes a project or spends an allowance asks first.
    expect(Object.fromEntries(et.editorTools.map((t) => [t.name, `${t.risk}/${t.confirmation}`]))).toEqual({
      create_editing_project: "reversible/none", open_editing_project: "read/none", generate_video_captions: "reversible/ask", apply_smart_cuts: "reversible/ask",
      reframe_video: "reversible/ask", render_video: "reversible/ask", get_render_status: "read/none", create_post_from_export: "reversible/none",
    });
    expect(et.getEditorTool("render_video")?.name).toBe("render_video");
    expect(et.getEditorTool("delete_everything")).toBeNull();
  });

  test("a closed Editor answers NOT_FOUND from every tool, before anything is read", async () => {
    const s = await studio(10);
    await sw.saveEditorSwitch(false);
    try {
      const inputs: Record<string, unknown> = {
        create_editing_project: {}, open_editing_project: { projectId: s.id }, generate_video_captions: { projectId: s.id }, apply_smart_cuts: { projectId: s.id, clipId: s.clipId },
        reframe_video: { projectId: s.id, clipId: s.clipId }, render_video: { projectId: s.id }, get_render_status: { exportId: "x" }, create_post_from_export: { exportId: "x" },
      };
      let scans = 0;
      const tools = et.makeEditorTools({ captions: deps().d, findSilence: async () => (scans++, { clipId: s.clipId, ranges: [], noiseDb: -35, minMs: 700 }), suggestReframe: async () => (scans++, { clipId: s.clipId, pieces: [], facesSeen: 0, note: "" }) });
      for (const n of NAMES) expect(await status(tool(n, tools).run(s.who, inputs[n], C))).toMatchObject({ status: 404, code: "NOT_FOUND" });
      expect(scans).toBe(0);
      expect(await db.editorProject.count({ where: { ownerId: s.u.id } })).toBe(1);
      expect(await used(s.u.id)).toBe(0);
    } finally {
      await sw.saveEditorSwitch(true);
    }
  });

  test("create (the same key is the same project) and open (clip ids for the other tools); another studio finds nothing", async () => {
    const u = await user();
    const m = await media(u.id, { duration: 12, name: "Launch day.mp4" });
    const who = { ownerId: u.id, actorId: u.id };
    const key = `k-${tag()}`;
    const made = await run("create_editing_project", who, { mediaId: m.id, clientKey: key });
    expect(made).toMatchObject({ name: "Launch day", created: true, clips: 1, durationMs: 12_000, link: `/editor/${made.projectId}` });
    const again = await run("create_editing_project", who, { mediaId: m.id, clientKey: key });
    expect(again).toMatchObject({ projectId: made.projectId, created: false });
    const empty = await run("create_editing_project", who, { name: "Blank", aspect: "1:1" });
    expect(empty).toMatchObject({ name: "Blank", aspect: "1:1", clips: 0, created: true });

    const open = await run("open_editing_project", who, { projectId: made.projectId });
    expect(open).toMatchObject({ projectId: made.projectId, clips: 1, more: 0, missingFiles: 0 });
    expect(open.lines).toHaveLength(1);
    expect(open.lines[0]).toMatchObject({ kind: "video", startMs: 0, durationMs: 12_000, mediaId: m.id, captionOf: null });

    const other = await user();
    const them = { ownerId: other.id, actorId: other.id };
    expect(await status(tool("open_editing_project").run(them, { projectId: made.projectId }, C))).toMatchObject({ status: 404, code: "NOT_FOUND" });
    // Another studio's file is not a file to start from.
    expect((await status(tool("create_editing_project").run(them, { mediaId: m.id }, C))).status).toBe(404);
    expect(await db.editorProject.count({ where: { ownerId: other.id } })).toBe(0);
  });

  test("captions through the tool: saved on a Captions track and charged once (canned sound and transcriber)", async () => {
    const s = await studio(10);
    const d = deps({ seconds: 10 });
    const tools = et.makeEditorTools({ captions: d.d });
    const out = await run("generate_video_captions", s.who, { projectId: s.id, preset: "bold", position: "top" }, tools);
    expect(out).toMatchObject({ projectId: s.id, added: 1, language: "en", parts: 1 });
    expect(d.heard).toHaveLength(1);
    const doc = (await pj.getProject(s.u.id, s.id)).doc;
    expect(captionTracks(doc)).toHaveLength(1);
    expect(captions(doc).map((c) => [c.text, c.captionOf])).toEqual([["Hello world.", s.clipId]]);
    expect(out.revision).toBe((await pj.getProject(s.u.id, s.id)).revision);
    expect(await used(s.u.id)).toBe(1);
    const held = await slots(s.u.id);
    expect(held).toBeGreaterThan(0);

    const other = await user();
    expect(await status(tool("generate_video_captions", tools).run({ ownerId: other.id, actorId: other.id }, { projectId: s.id }, C))).toMatchObject({ status: 404 });
    expect(d.heard).toHaveLength(1);
    expect(await used(other.id)).toBe(0);
    expect(await slots(other.id)).toBe(0);
    expect(await slots(s.u.id)).toBe(held);
  });

  test("smart cuts: a look changes nothing, apply cuts and saves a new version, a save in between is refused", async () => {
    const s = await studio(10);
    const asked: unknown[] = [];
    const ranges = [{ start: 2 * US, end: 3 * US }, { start: 6 * US, end: 7 * US }];
    const tools = et.makeEditorTools({ findSilence: async (ownerId, projectId, body) => (asked.push({ ownerId, projectId, body }), { clipId: s.clipId, ranges, noiseDb: -35, minMs: 700 }) });
    const before = await pj.getProject(s.u.id, s.id);

    const look = await run("apply_smart_cuts", s.who, { projectId: s.id, clipId: s.clipId, noiseDb: -40 }, tools);
    expect(look).toMatchObject({ applied: false, pieces: [], savedMs: 2000, revision: before.revision, ranges: [{ startMs: 2000, endMs: 3000 }, { startMs: 6000, endMs: 7000 }] });
    // The scan is asked as this studio, and is never told to apply.
    expect(asked).toEqual([{ ownerId: s.u.id, projectId: s.id, body: { clipId: s.clipId, noiseDb: -40 } }]);
    expect((await pj.getProject(s.u.id, s.id)).doc).toEqual(before.doc);

    const cut = await run("apply_smart_cuts", s.who, { projectId: s.id, clipId: s.clipId, apply: true }, tools);
    expect(cut).toMatchObject({ applied: true, savedMs: 2000, revision: before.revision + 1 });
    expect(cut.pieces).toHaveLength(3);
    const after = await pj.getProject(s.u.id, s.id);
    expect(core.parseDoc(after.doc).ok).toBe(true);
    expect(core.docDurationUs(after.doc)).toBe(8 * US);
    expect(tl.allClips(after.doc).filter((c) => c.kind === "video").map((c) => [c.start / US, c.dur / US, (c.in ?? 0) / US])).toEqual([[0, 2, 0], [2, 3, 3], [5, 3, 7]]);
    expect([offGrid(after.doc), overlaps(after.doc)]).toEqual([[], []]);

    // Nothing quiet: nothing to apply, nothing saved.
    const none = et.makeEditorTools({ findSilence: async () => ({ clipId: s.clipId, ranges: [], noiseDb: -35, minMs: 700 }) });
    expect(await run("apply_smart_cuts", s.who, { projectId: s.id, clipId: s.clipId, apply: true }, none)).toMatchObject({ applied: false, ranges: [], revision: after.revision });

    // The timeline saved while the scan ran: its times no longer mean the same thing.
    const racing = et.makeEditorTools({
      findSilence: async () => {
        const p = await pj.getProject(s.u.id, s.id);
        await pj.updateProject(s.u.id, s.id, { doc: { ...p.doc, markers: [US] }, revision: p.revision }, { id: s.u.id });
        return { clipId: s.clipId, ranges: [{ start: US / 2, end: US }], noiseDb: -35, minMs: 700 };
      },
    });
    expect(await status(tool("apply_smart_cuts", racing).run(s.who, { projectId: s.id, clipId: s.clipId, apply: true }, C))).toMatchObject({ status: 409, code: "STALE_REVISION" });
    expect(core.docDurationUs((await pj.getProject(s.u.id, s.id)).doc)).toBe(8 * US);
  });

  test("reframe: a look reports the framing, apply splits and crops as one saved version", async () => {
    const s = await studio(10);
    const crop = { l: 0.3, t: 0, r: 0.3, b: 0 };
    const pieces = [
      { start: 0, dur: 4 * US, in: 0, fit: "cover" as const, crop, kind: "crop" as const },
      { start: 4 * US, dur: 6 * US, in: 4 * US, fit: "contain" as const, crop: null, kind: "blur" as const },
    ];
    const tools = et.makeEditorTools({ suggestReframe: async (_o, _p, body) => ({ clipId: (body as { clipId: string }).clipId, pieces, facesSeen: 3, note: "One person, kept in frame." }) });
    const before = await pj.getProject(s.u.id, s.id);
    const look = await run("reframe_video", s.who, { projectId: s.id, clipId: s.clipId }, tools);
    expect(look).toMatchObject({ applied: false, pieces: 2, facesSeen: 3, note: "One person, kept in frame.", summary: "2 pieces: 1 cropped to fill the frame, 1 shown whole.", clipIds: [], revision: before.revision });
    expect((await pj.getProject(s.u.id, s.id)).doc).toEqual(before.doc);

    const done = await run("reframe_video", s.who, { projectId: s.id, clipId: s.clipId, apply: true }, tools);
    expect(done).toMatchObject({ applied: true, revision: before.revision + 1 });
    expect(done.clipIds).toHaveLength(2);
    const after = (await pj.getProject(s.u.id, s.id)).doc;
    expect(core.parseDoc(after).ok).toBe(true);
    expect(tl.allClips(after).filter((c) => c.kind === "video").map((c) => [c.start / US, c.dur / US, c.fit ?? "contain", c.crop ?? null])).toEqual([[0, 4, "cover", crop], [4, 6, "contain", null]]);
    // Another studio's project is not found, and its scan is never started.
    const other = await user();
    let scans = 0;
    const counted = et.makeEditorTools({ suggestReframe: async () => (scans++, { clipId: s.clipId, pieces, facesSeen: 0, note: "" }) });
    expect(await status(tool("reframe_video", counted).run({ ownerId: other.id, actorId: other.id }, { projectId: s.id, clipId: s.clipId, apply: true }, C))).toMatchObject({ status: 404 });
    expect(scans).toBe(0);
  });

  test("render, its status, and a draft post from the finished file", async () => {
    const s = await studio(10);
    const key = `k${tag().replace(/[^A-Za-z0-9]/g, "")}`.slice(0, 40);
    const queued = await run("render_video", s.who, { projectId: s.id, idempotencyKey: key });
    expect(queued).toMatchObject({ projectId: s.id, status: "queued", created: true, minutes: 1, minutesLeft: 9, mediaId: null, downloadUrl: null, durationMs: 10_000 });
    const again = await run("render_video", s.who, { projectId: s.id, idempotencyKey: key, quality: "high" });
    expect(again).toMatchObject({ exportId: queued.exportId, created: false, minutesLeft: 9 });
    expect(await status(tool("render_video").run(s.who, { projectId: s.id, p: 2160 }, C))).toMatchObject({ status: 403, code: "EXPORT_SIZE_PLAN" });
    expect(await run("get_render_status", s.who, { exportId: queued.exportId })).toMatchObject({ exportId: queued.exportId, status: "queued", mediaId: null });

    // Not finished: there is no video to post yet.
    expect(await status(tool("create_post_from_export").run(s.who, { exportId: queued.exportId }, C))).toMatchObject({ status: 409, code: "NOT_READY" });
    expect(await db.post.count({ where: { userId: s.u.id } })).toBe(0);

    // The render itself is Lane B's worker (ffmpeg); here its row is finished by hand with a library file.
    const file = await media(s.u.id, { duration: 10, name: "export.mp4" });
    await db.editorRender.update({ where: { id: queued.exportId }, data: { status: "done", stage: "done", progress: 1, outputMediaId: file.id, finishedAt: new Date() } });
    const done = await run("get_render_status", s.who, { exportId: queued.exportId });
    expect(done).toMatchObject({ status: "done", mediaId: file.id });
    expect(typeof done.downloadUrl).toBe("string");

    const post = await run("create_post_from_export", s.who, { exportId: queued.exportId, title: "My cut" });
    expect(post).toMatchObject({ mediaId: file.id, link: `/create?post=${post.postId}` });
    const row = await db.post.findUniqueOrThrow({ where: { id: post.postId }, include: { targets: true } });
    expect(row).toMatchObject({ userId: s.u.id, mediaId: file.id, status: "draft", title: "My cut", clientKey: et.exportPostKey(queued.exportId) });
    expect(row.targets).toHaveLength(0);
    // Asked twice: the same draft, not a second one.
    expect((await run("create_post_from_export", s.who, { exportId: queued.exportId })).postId).toBe(post.postId);
    expect(await db.post.count({ where: { userId: s.u.id } })).toBe(1);

    // Another studio sees neither the export nor a way to post it.
    const other = await user();
    const them = { ownerId: other.id, actorId: other.id };
    expect(await status(tool("get_render_status").run(them, { exportId: queued.exportId }, C))).toMatchObject({ status: 404 });
    expect(await status(tool("create_post_from_export").run(them, { exportId: queued.exportId }, C))).toMatchObject({ status: 404 });
    expect(await db.post.count({ where: { userId: other.id } })).toBe(0);

    // The exported file deleted from the library since: say so instead of posting nothing.
    await db.editorRender.update({ where: { id: queued.exportId }, data: { outputMediaId: null } });
    expect(await status(tool("create_post_from_export").run(s.who, { exportId: queued.exportId }, C))).toMatchObject({ status: 409, code: "FILE_GONE" });
  });
});
