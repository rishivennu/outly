/**
 * R1563 (12-22): the Editor's timeline, as pure functions. Every change the screen makes to a project (add, move,
 * trim, split, delete, ripple delete, duplicate, paste, speed, the inspector's settings, transitions, keyframes,
 * tracks, markers, canvas) keeps the cuts on the frame grid, refuses a locked track and passes the check the server
 * runs on save. Undo and redo (200 steps, a drag is one step), the frame maths the preview and the export share
 * (source time, keyframes and eases, fades, fit and crop, every transition, colour), and the text layout (line breaks
 * from real font widths, two fonts and Telugu).
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";

import * as core from "../lib/editor/doc-core";
import * as fr from "../lib/editor/frame-core";
import * as hi from "../lib/editor/history-core";
import * as tx from "../lib/editor/text-core";
import * as tl from "../lib/editor/timeline-core";

const US = core.US;
type Doc = core.ProjectDoc;
type Clip = core.Clip;

/** A result that worked: its document passes the server's check and every cut is on the frame grid. */
function ok(r: tl.Result): Doc {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  const p = core.parseDoc(r.doc);
  if (!p.ok) throw new Error(`parseDoc: ${p.error}`);
  expect(p.ok).toBe(true);
  expect(offGrid(r.doc)).toEqual([]);
  return r.doc;
}
const ids = (r: tl.Result) => (r.ok ? r.ids : []);
const err = (r: tl.Result) => (r.ok ? "" : r.error);
/** The clips whose start or end is between two frames. */
function offGrid(doc: Doc): string[] {
  const fps = doc.canvas.fps;
  return tl.allClips(doc).filter((c) => tl.toFrame(c.start, fps) !== c.start || tl.toFrame(c.start + c.dur, fps) !== c.start + c.dur).map((c) => c.id);
}
const clip = (doc: Doc, id: string): Clip => {
  const f = tl.findClip(doc, id);
  if (!f) throw new Error(`no clip ${id}`);
  return f.clip;
};
const trackOf = (doc: Doc, id: string) => tl.findClip(doc, id)!.track.id;
const F = (n: number, fps = 30) => tl.frameUs(n, fps);
const video = (id: string, seconds: number): tl.FileRef => ({ id, kind: "video", duration: seconds });
const photo = (id: string): tl.FileRef => ({ id, kind: "image", duration: null });

/** Three 2 second videos back to back on v1: c1 [0, 2), c2 [2, 4), c3 [4, 6). */
function three(): Doc {
  let d = core.newDoc("9:16", 30);
  for (const m of ["m1", "m2", "m3"]) d = ok(tl.addFileClip(d, video(m, 2)));
  return d;
}
const lock = (d: Doc, id = "v1") => ok(tl.setTrack(d, id, { locked: true }));

describe("the frame grid", () => {
  test("frame n starts at round(n x 1,000,000 / fps), and comes back as n", () => {
    for (const fps of core.FPS) {
      for (const n of [0, 1, 2, 3, 29, 30, 31, 59, 60, 1799, 1800, 107_999, 324_000]) expect(tl.frameOf(tl.frameUs(n, fps), fps)).toBe(n);
    }
    expect(tl.frameUs(1, 30)).toBe(33_333);
    expect(tl.frameUs(2, 30)).toBe(66_667);
    expect(tl.frameUs(30, 30)).toBe(US);
    expect(tl.toFrame(40_000, 30)).toBe(33_333);
    expect(tl.toFrame(55_000, 30)).toBe(66_667);
  });

  test("the shortest clip is one frame, or two where one frame is under MIN_CLIP_US", () => {
    expect(tl.minEnd(0, 30)).toBe(1);
    expect(tl.minEnd(7, 24)).toBe(8);
    // At 60 fps frame 1 to 2 is 16,666 microseconds, one short of MIN_CLIP_US (16,667).
    expect(tl.frameUs(2, 60) - tl.frameUs(1, 60)).toBe(16_666);
    expect(tl.minEnd(0, 60)).toBe(1);
    expect(tl.minEnd(1, 60)).toBe(3);
  });
});

describe("adding clips", () => {
  test("a video lands on the video track at the nearest frame count, the next one after it", () => {
    let d = core.newDoc("9:16", 30);
    const r = tl.addFileClip(d, video("m1", 2.52));
    d = ok(r);
    expect(ids(r)).toEqual(["c1"]);
    // 2.52 s is 75.6 frames: 76 frames.
    expect(clip(d, "c1")).toEqual({ id: "c1", kind: "video", start: 0, dur: F(76), mediaId: "m1", in: 0, speed: 1, volume: 1 });
    expect(trackOf(d, "c1")).toBe("v1");
    d = ok(tl.addFileClip(d, video("m2", 1)));
    expect(clip(d, "c2").start).toBe(F(76));
    expect(clip(d, "c2").dur).toBe(F(106) - F(76));
  });

  test("a photo lasts 5 seconds and carries no sound; a video as sound goes on the audio track", () => {
    let d = ok(tl.addFileClip(core.newDoc(), photo("p1")));
    expect(clip(d, "c1")).toEqual({ id: "c1", kind: "image", start: 0, dur: core.PHOTO_US, mediaId: "p1" });
    d = ok(tl.addFileClip(d, video("m1", 3), { as: "audio" }));
    expect(clip(d, "c2").kind).toBe("audio");
    expect(trackOf(d, "c2")).toBe("a1");
    expect(clip(d, "c2").volume).toBe(1);
  });

  test("at the playhead: the same track when it is free there, else a new track above the pictures", () => {
    let d = three();
    d = ok(tl.addFileClip(d, photo("p1"), { at: 6 * US }));
    expect(trackOf(d, "c4")).toBe("v1");
    expect(clip(d, "c4").start).toBe(6 * US);
    const r = tl.addFileClip(d, photo("p2"), { at: US });
    d = ok(r);
    const made = trackOf(d, ids(r)[0]!);
    expect(made).not.toBe("v1");
    expect(d.tracks.map((t) => t.kind)).toEqual(["video", "video", "audio"]);
    expect(d.tracks[1]!.id).toBe(made);
    expect(clip(d, ids(r)[0]!).start).toBe(US);
  });

  test("text gets its own track above the pictures; empty words are refused", () => {
    let d = three();
    const r = tl.addTextClip(d, { text: "Hello", style: core.DEFAULT_TEXT }, { at: US });
    d = ok(r);
    expect(d.tracks.map((t) => t.kind)).toEqual(["video", "text", "audio"]);
    const c = clip(d, ids(r)[0]!);
    expect(c.kind).toBe("text");
    expect(c.dur).toBe(tl.TEXT_US);
    expect(c.start).toBe(US);
    expect(err(tl.addTextClip(d, { text: "   " }))).toBe("Type the words first.");
    // A second text at the same moment needs a second text track, above the first.
    const r2 = tl.addTextClip(d, { text: "Again" }, { at: US });
    d = ok(r2);
    expect(d.tracks.map((t) => t.kind)).toEqual(["video", "text", "text", "audio"]);
  });

  test("a colour clip, and a locked track is passed over", () => {
    let d = ok(tl.addColorClip(core.newDoc(), "#112233", { at: 0 }));
    expect(clip(d, "c1")).toEqual({ id: "c1", kind: "color", start: 0, dur: core.PHOTO_US, color: "#112233" });
    d = lock(d);
    const r = tl.addFileClip(d, photo("p1"), { at: 10 * US });
    d = ok(r);
    expect(trackOf(d, ids(r)[0]!)).not.toBe("v1");
    expect(d.tracks.find((t) => t.id === "v1")!.clips.length).toBe(1);
  });

  test("a full project says so", () => {
    let d = core.newDoc();
    while (d.tracks.length < core.MAX_TRACKS) d = ok(tl.addTrack(d, "video"));
    expect(err(tl.addTrack(d, "video"))).toContain(`at most ${core.MAX_TRACKS} tracks`);
    for (const t of d.tracks) d = ok(tl.setTrack(d, t.id, { locked: true }));
    expect(err(tl.addFileClip(d, photo("p1"), { at: 0 }))).toContain(`at most ${core.MAX_TRACKS} tracks`);
  });
});

describe("moving", () => {
  test("to a free time, to the nearest gap when the drop is on a clip, and never before 0", () => {
    let d = three();
    d = ok(tl.moveClip(d, "c3", { start: 7 * US + 10_000 }));
    expect(clip(d, "c3").start).toBe(7 * US);
    expect(clip(d, "c3").dur).toBe(2 * US);
    // Dropped on c2 [2, 4): the gap [4, 7) is the nearest that holds 2 s.
    d = ok(tl.moveClip(d, "c3", { start: 3 * US }));
    expect(clip(d, "c3").start).toBe(4 * US);
    d = ok(tl.moveClip(d, "c1", { start: -5 * US }));
    expect(clip(d, "c1").start).toBe(0);
  });

  test("to another track of its kind; a track of another kind refuses", () => {
    let d = ok(tl.addTrack(three(), "video"));
    const v2 = d.tracks[1]!.id;
    d = ok(tl.moveClip(d, "c2", { start: 0, trackId: v2 }));
    expect(trackOf(d, "c2")).toBe(v2);
    expect(clip(d, "c2").start).toBe(0);
    expect(d.tracks[0]!.clips.map((c) => c.id)).toEqual(["c1", "c3"]);
    expect(err(tl.moveClip(d, "c1", { start: 0, trackId: "a1" }))).toBe("An audio track can't hold a video clip.");
    expect(err(tl.moveClip(d, "nope", { start: 0 }))).toBe("That clip is no longer on the timeline.");
    expect(err(tl.moveClip(d, "c1", { start: 0, trackId: "gone" }))).toBe("That track is no longer in the project.");
  });

  test("several at once keep their distance, stop at 0 and refuse to land on a clip that stays", () => {
    let d = three();
    d = ok(tl.shiftClips(d, ["c2", "c3"], US));
    expect([clip(d, "c2").start, clip(d, "c3").start]).toEqual([3 * US, 5 * US]);
    d = ok(tl.shiftClips(d, ["c1", "c2", "c3"], -9 * US));
    expect([clip(d, "c1").start, clip(d, "c2").start, clip(d, "c3").start]).toEqual([0, 3 * US, 5 * US]);
    expect(err(tl.shiftClips(d, ["c3"], -US))).toBe("There is a clip in the way.");
  });
});

describe("trimming", () => {
  const src: tl.SourceUs = (id) => (id === "m1" ? 2 * US : id === "m2" ? 10 * US : null);

  test("the left edge: the end stays and the file starts later; never before the file's first frame", () => {
    let d = three();
    d = ok(tl.trimStart(d, "c2", 2 * US + 500_000));
    expect(clip(d, "c2")).toMatchObject({ start: 2_500_000, dur: 1_500_000, in: 500_000 });
    // Back out to the file's start, and no further (c1 ends at 2 s anyway).
    d = ok(tl.trimStart(d, "c2", 0));
    expect(clip(d, "c2")).toMatchObject({ start: 2 * US, dur: 2 * US, in: 0 });
    // With room on the left the file still can't start before its first frame.
    d = ok(tl.deleteClips(d, ["c1"]));
    d = ok(tl.trimStart(d, "c2", 0));
    expect(clip(d, "c2")).toMatchObject({ start: 2 * US, in: 0 });
    // At double speed the file moves twice as fast under the edge.
    d = ok(tl.setSpeed(d, "c3", 2));
    d = ok(tl.trimStart(d, "c3", 4 * US + 500_000));
    expect(clip(d, "c3")).toMatchObject({ start: 4_500_000, in: US, dur: 500_000 });
  });

  test("the left edge stops one clip-length short of the end", () => {
    const d = ok(tl.trimStart(three(), "c2", 9 * US));
    expect(clip(d, "c2").start).toBe(F(119));
    expect(clip(d, "c2").dur).toBe(4 * US - F(119));
  });

  test("the right edge: stops at the file's end, at the next clip and at one frame", () => {
    let d = three();
    d = ok(tl.trimEnd(d, "c1", US, src));
    expect(clip(d, "c1").dur).toBe(US);
    // m1 is 2 s long: the edge can't go past 2 s, whatever is asked.
    d = ok(tl.trimEnd(d, "c1", 9 * US, src));
    expect(clip(d, "c1").dur).toBe(2 * US);
    // m2 is 10 s long, but c3 starts at 4 s.
    d = ok(tl.trimEnd(d, "c2", 9 * US, src));
    expect(clip(d, "c2").dur).toBe(2 * US);
    d = ok(tl.trimEnd(d, "c3", 0, src));
    expect(clip(d, "c3").dur).toBe(F(121) - F(120));
    // A file of unknown length is not limited by it.
    d = ok(tl.trimEnd(d, "c3", 30 * US, src));
    expect(clip(d, "c3").dur).toBe(26 * US);
  });

  test("a photo stretches to any length", () => {
    let d = ok(tl.addFileClip(core.newDoc(), photo("p1")));
    d = ok(tl.trimEnd(d, "c1", 60 * US));
    expect(clip(d, "c1").dur).toBe(60 * US);
  });

  test("keyframes keep the motion that is left", () => {
    let d = ok(tl.addFileClip(core.newDoc(), photo("p1")));
    d = ok(tl.setKey(d, "c1", 0, { x: 0 }));
    d = ok(tl.setKey(d, "c1", 4 * US, { x: 400 }));
    d = ok(tl.trimStart(d, "c1", US));
    expect(clip(d, "c1").keys!.map((k) => [k.t, k.x])).toEqual([[0, 100], [3 * US, 400]]);
    d = ok(tl.trimEnd(d, "c1", 2 * US));
    expect(clip(d, "c1").keys!.map((k) => [k.t, k.x])).toEqual([[0, 100], [US, 200]]);
  });
});

describe("splitting", () => {
  test("one clip becomes two at the playhead: the file carries on, fades stay on the outer ends", () => {
    let d = three();
    d = ok(tl.updateClip(d, "c2", { fadeIn: 200_000, fadeOut: 300_000 }));
    d = ok(tl.setTransition(d, "c2", { kind: "dissolve", dur: 500_000 }));
    const r = tl.splitClip(d, "c2", 3 * US);
    d = ok(r);
    const right = ids(r)[0]!;
    expect(clip(d, "c2")).toMatchObject({ start: 2 * US, dur: US, in: 0, fadeIn: 200_000, transition: { kind: "dissolve", dur: 500_000 } });
    expect(clip(d, "c2").fadeOut).toBeUndefined();
    expect(clip(d, right)).toMatchObject({ start: 3 * US, dur: US, in: US, fadeOut: 300_000, mediaId: "m2" });
    expect(clip(d, right).fadeIn).toBeUndefined();
    expect(clip(d, right).transition).toBeUndefined();
    expect(tl.allClips(d).length).toBe(4);
  });

  test("at double speed the second half starts twice as far into the file", () => {
    let d = ok(tl.addFileClip(core.newDoc(), video("m1", 4)));
    d = ok(tl.setSpeed(d, "c1", 2));
    const r = tl.splitClip(d, "c1", US);
    d = ok(r);
    expect(clip(d, ids(r)[0]!)).toMatchObject({ start: US, dur: US, in: 2 * US, speed: 2 });
  });

  test("on an edge or outside the clip there is nothing to split", () => {
    const d = three();
    expect(err(tl.splitClip(d, "c2", 2 * US))).toBe("Move the playhead inside the clip to split it.");
    expect(err(tl.splitClip(d, "c2", 4 * US))).toBe("Move the playhead inside the clip to split it.");
    expect(err(tl.splitAt(d, 20 * US))).toBe("Nothing to split here. Move the playhead inside a clip.");
  });

  test("S with nothing picked cuts every clip under the playhead; with a pick, only that one", () => {
    let d = three();
    d = ok(tl.addTextClip(d, { text: "Title" }, { at: 0 }));
    d = ok(tl.addFileClip(d, video("m9", 6), { as: "audio", at: 0 }));
    const all = tl.splitAt(d, US);
    expect(ids(all).length).toBe(3);
    expect(tl.allClips(ok(all)).length).toBe(8);
    const one = tl.splitAt(d, US, ["c1"]);
    expect(ids(one).length).toBe(1);
    expect(tl.allClips(ok(one)).length).toBe(6);
    // Locked tracks are left alone; when only locked clips are under the playhead it says why.
    const some = tl.splitAt(lock(d), US);
    expect(ids(some).length).toBe(2);
    expect(err(tl.splitAt(lock(three()), US))).toBe(tl.LOCKED);
  });
});

describe("deleting, duplicating, pasting", () => {
  test("delete leaves the gap, ripple delete closes it", () => {
    const d = three();
    const plain = ok(tl.deleteClips(d, ["c2"]));
    expect(plain.tracks[0]!.clips.map((c) => [c.id, c.start])).toEqual([["c1", 0], ["c3", 4 * US]]);
    const ripple = ok(tl.deleteClips(d, ["c2"], { ripple: true }));
    expect(ripple.tracks[0]!.clips.map((c) => [c.id, c.start])).toEqual([["c1", 0], ["c3", 2 * US]]);
    const two = ok(tl.deleteClips(d, ["c1", "c2"], { ripple: true }));
    expect(two.tracks[0]!.clips.map((c) => [c.id, c.start])).toEqual([["c3", 0]]);
    expect(err(tl.deleteClips(d, ["zz"]))).toBe("That clip is no longer on the timeline.");
  });

  test("ripple only moves the clips on the same track", () => {
    let d = three();
    d = ok(tl.addTextClip(d, { text: "Title" }, { at: 4 * US }));
    d = ok(tl.deleteClips(d, ["c1"], { ripple: true }));
    expect(clip(d, "c2").start).toBe(0);
    expect(clip(d, "c4").start).toBe(4 * US);
  });

  test("a copy lands right after its clip, or in the first gap that holds it", () => {
    let d = three();
    const r = tl.duplicateClips(d, ["c3"]);
    d = ok(r);
    expect(clip(d, ids(r)[0]!)).toMatchObject({ start: 6 * US, dur: 2 * US, mediaId: "m3", kind: "video" });
    const r2 = tl.duplicateClips(d, ["c1"]);
    d = ok(r2);
    expect(clip(d, ids(r2)[0]!)).toMatchObject({ start: 8 * US, mediaId: "m1" });
    expect(new Set(tl.allClips(d).map((c) => c.id)).size).toBe(5);
  });

  test("paste puts the first clip at the playhead and the rest as far after it as they were", () => {
    let d = three();
    d = ok(tl.setTransition(d, "c2", { kind: "zoom", dur: 400_000 }));
    const copied = [clip(d, "c2"), clip(d, "c3")];
    const r = tl.pasteClips(d, copied, 10 * US, ["v1", "v1"]);
    d = ok(r);
    const [a, b] = ids(r);
    expect(clip(d, a!)).toMatchObject({ start: 10 * US, dur: 2 * US, mediaId: "m2" });
    expect(clip(d, b!)).toMatchObject({ start: 12 * US, dur: 2 * US, mediaId: "m3" });
    expect(trackOf(d, a!)).toBe("v1");
    // The copy does not bring a transition from a clip it no longer follows.
    expect(clip(d, a!).transition).toBeUndefined();
    // Pasted over clips, it goes to a new track instead of on top of them.
    const over = tl.pasteClips(d, [clip(d, "c1")], US, ["v1"]);
    const d2 = ok(over);
    expect(trackOf(d2, ids(over)[0]!)).not.toBe("v1");
    expect(err(tl.pasteClips(d, [], 0))).toBe("Nothing copied yet.");
  });
});

describe("speed", () => {
  test("faster is shorter, slower is longer and pushes what follows", () => {
    let d = three();
    d = ok(tl.setSpeed(d, "c1", 2));
    expect(clip(d, "c1")).toMatchObject({ start: 0, dur: US, speed: 2 });
    expect(clip(d, "c2").start).toBe(2 * US);
    d = ok(tl.setSpeed(d, "c1", 0.5));
    expect(clip(d, "c1")).toMatchObject({ dur: 4 * US, speed: 0.5 });
    expect([clip(d, "c2").start, clip(d, "c3").start]).toEqual([4 * US, 6 * US]);
    d = ok(tl.setSpeed(d, "c1", 99));
    expect(clip(d, "c1").speed).toBe(tl.SPEED_MAX);
  });

  test("keyframes stretch with the clip; a photo has no speed", () => {
    let d = ok(tl.addFileClip(core.newDoc(), video("m1", 4)));
    d = ok(tl.setKey(d, "c1", 2 * US, { scale: 2 }));
    d = ok(tl.setSpeed(d, "c1", 2));
    expect(clip(d, "c1").keys![0]!.t).toBe(US);
    const p = ok(tl.addFileClip(core.newDoc(), photo("p1")));
    expect(err(tl.setSpeed(p, "c1", 2))).toBe("Only videos and sounds have a speed.");
    expect(err(tl.setSpeed(d, "c1", NaN))).toBe("Type a speed between 0.1 and 16.");
  });
});

describe("the inspector's settings", () => {
  test("a setting at its resting value is not stored", () => {
    let d = three();
    d = ok(tl.updateClip(d, "c1", { transform: { x: 40, y: -20, scale: 1.5, rotation: 10, flipH: true }, opacity: 0.5, fit: "cover", crop: { l: 0.1, t: 0, r: 0.1, b: 0 }, adjust: { brightness: 0.2, contrast: 1, saturation: 1.4, hue: 0 }, volume: 0.6, name: "Intro", enhance: true }));
    expect(clip(d, "c1")).toMatchObject({ transform: { x: 40, y: -20, scale: 1.5, rotation: 10, flipH: true }, opacity: 0.5, fit: "cover", crop: { l: 0.1, t: 0, r: 0.1, b: 0 }, adjust: { brightness: 0.2, saturation: 1.4 }, volume: 0.6, name: "Intro", enhance: true });
    d = ok(tl.updateClip(d, "c1", { transform: { ...core.IDENTITY }, opacity: 1, fit: "contain", crop: { l: 0, t: 0, r: 0, b: 0 }, adjust: { contrast: 1 }, name: "  ", enhance: false }));
    const c = clip(d, "c1");
    for (const k of ["transform", "opacity", "fit", "crop", "adjust", "name", "enhance"] as const) expect(c[k]).toBeUndefined();
    expect(c.volume).toBe(0.6);
  });

  test("fades shrink to fit the clip, and 0 takes one off", () => {
    let d = three();
    d = ok(tl.updateClip(d, "c1", { fadeIn: 3 * US, fadeOut: US }));
    const c = clip(d, "c1");
    expect(c.fadeIn! + c.fadeOut!).toBeLessThanOrEqual(c.dur);
    expect(c.fadeIn).toBe(1_500_000);
    expect(c.fadeOut).toBe(500_000);
    d = ok(tl.updateClip(d, "c1", { fadeIn: 0 }));
    expect(clip(d, "c1").fadeIn).toBeUndefined();
  });

  test("what a clip can't carry is refused with the server's sentence", () => {
    let d = ok(tl.addFileClip(core.newDoc(), photo("p1")));
    d = ok(tl.addTextClip(d, { text: "Hi" }, { at: 0 }));
    d = ok(tl.addFileClip(d, video("m1", 2), { as: "audio", at: 0 }));
    expect(err(tl.updateClip(d, "c1", { volume: 0.5 }))).toBe("An image clip has no sound.");
    expect(err(tl.updateClip(d, "c2", { crop: { l: 0.1, t: 0, r: 0, b: 0 } }))).toBe("Only videos and photos can be cropped.");
    expect(err(tl.updateClip(d, "c3", { opacity: 0.5 }))).toBe("An audio clip has no picture to frame.");
    expect(err(tl.updateClip(d, "c1", { style: core.DEFAULT_TEXT }))).toBe("Only text clips have a text style.");
    expect(err(tl.updateClip(d, "c2", { text: " " }))).toBe("A text clip needs its words.");
    d = ok(tl.updateClip(d, "c2", { text: "New words", style: { ...core.DEFAULT_TEXT, font: "Bebas Neue", weight: 400 } }));
    expect(clip(d, "c2")).toMatchObject({ text: "New words", style: { font: "Bebas Neue" } });
  });
});

describe("transitions", () => {
  test("only between two clips that touch on one track", () => {
    let d = three();
    expect(tl.transitionRoom(d, "c1")).toBe(0);
    expect(err(tl.setTransition(d, "c1", { kind: "dissolve", dur: 500_000 }))).toContain("needs a clip right before this one");
    expect(tl.transitionRoom(d, "c2")).toBe(2 * US);
    d = ok(tl.setTransition(d, "c2", { kind: "slideleft", dur: 500_000 }));
    expect(clip(d, "c2").transition).toEqual({ kind: "slideleft", dur: 500_000 });
    // A gap of one second: no transition can go here.
    const gap = ok(tl.moveClip(ok(tl.deleteClips(three(), ["c3"])), "c2", { start: 3 * US }));
    expect(tl.transitionRoom(gap, "c2")).toBe(0);
    expect(err(tl.setTransition(gap, "c2", { kind: "dissolve", dur: 500_000 }))).toContain("Move the two clips together first.");
  });

  test("no longer than either clip or two seconds, and null takes it off", () => {
    let d = three();
    d = ok(tl.trimEnd(d, "c1", 500_000));
    d = ok(tl.moveClip(d, "c1", { start: 1_500_000 }));
    expect(tl.transitionRoom(d, "c2")).toBe(500_000);
    d = ok(tl.setTransition(d, "c2", { kind: "zoom", dur: 2 * US }));
    expect(clip(d, "c2").transition).toEqual({ kind: "zoom", dur: 500_000 });
    d = ok(tl.setTransition(d, "c2", null));
    expect(clip(d, "c2").transition).toBeUndefined();
    const long = ok(tl.trimEnd(ok(tl.trimEnd(ok(tl.addFileClip(ok(tl.addFileClip(core.newDoc(), photo("p1"))), photo("p2"))), "c2", 20 * US)), "c1", 5 * US));
    expect(tl.transitionRoom(long, "c2")).toBe(core.TRANSITION_MAX_US);
  });

  test("a change that parts the two clips drops the transition instead of breaking the project", () => {
    let d = three();
    d = ok(tl.setTransition(d, "c2", { kind: "dissolve", dur: US }));
    d = ok(tl.setTransition(d, "c3", { kind: "fadeblack", dur: US }));
    const moved = ok(tl.moveClip(d, "c3", { start: 8 * US }));
    expect(clip(moved, "c3").transition).toBeUndefined();
    expect(clip(moved, "c2").transition).toBeDefined();
    const gone = ok(tl.deleteClips(d, ["c1"]));
    expect(clip(gone, "c2").transition).toBeUndefined();
    // Ripple delete brings c3 against c1, so its transition stays.
    const closed = ok(tl.deleteClips(d, ["c2"], { ripple: true }));
    expect(clip(closed, "c3").transition).toEqual({ kind: "fadeblack", dur: US });
    // Trimming the clip before it shortens the transition to fit.
    const short = ok(tl.trimStart(d, "c1", 1_700_000));
    expect(clip(short, "c2").transition).toEqual({ kind: "dissolve", dur: 300_000 });
  });

  test("sound has fades, not transitions", () => {
    let d = ok(tl.addFileClip(core.newDoc(), video("m1", 2), { as: "audio" }));
    d = ok(tl.addFileClip(d, video("m2", 2), { as: "audio" }));
    expect(tl.transitionRoom(d, "c2")).toBe(0);
    expect(err(tl.setTransition(d, "c2", { kind: "dissolve", dur: US }))).toBe("Transitions are for pictures. Use fades on a sound.");
  });
});

describe("keyframes", () => {
  test("a new keyframe holds what the clip shows at that moment, plus the change", () => {
    let d = three();
    d = ok(tl.updateClip(d, "c1", { transform: { x: 10, y: 20, scale: 1, rotation: 0 }, opacity: 0.8 }));
    d = ok(tl.setKey(d, "c1", 0));
    expect(clip(d, "c1").keys).toEqual([{ t: 0, x: 10, y: 20, scale: 1, rotation: 0, opacity: 0.8 }]);
    d = ok(tl.setKey(d, "c1", US + 5_000, { x: 110, ease: "inout" }));
    expect(clip(d, "c1").keys![1]).toEqual({ t: US, x: 110, y: 20, scale: 1, rotation: 0, opacity: 0.8, ease: "inout" });
    // Half way, eased in and out, x is half way.
    expect(fr.keyedAt(clip(d, "c1"), 500_000).x).toBeCloseTo(60, 6);
    // A second set on the same frame changes that keyframe instead of adding one.
    d = ok(tl.setKey(d, "c1", US - 9_000, { scale: 2, ease: null }));
    expect(clip(d, "c1").keys!.length).toBe(2);
    expect(clip(d, "c1").keys![1]).toEqual({ t: US, x: 110, y: 20, scale: 2, rotation: 0, opacity: 0.8 });
  });

  test("finding, moving and deleting", () => {
    let d = three();
    d = ok(tl.setKey(d, "c1", 0, { x: 0 }));
    d = ok(tl.setKey(d, "c1", US, { x: 100 }));
    d = ok(tl.setKey(d, "c1", 2 * US, { x: 200 }));
    const c = clip(d, "c1");
    expect(tl.keyIndexAt(c, US + 16_000, 30)).toBe(1);
    expect(tl.keyIndexAt(c, US + 17_000, 30)).toBe(-1);
    expect(tl.keyIndexAt(c, 2 * US, 30)).toBe(2);
    d = ok(tl.moveKey(d, "c1", 1, 1_500_000));
    expect(clip(d, "c1").keys!.map((k) => k.t)).toEqual([0, 1_500_000, 2 * US]);
    expect(err(tl.moveKey(d, "c1", 1, 2 * US))).toBe("There is already a keyframe there.");
    expect(err(tl.moveKey(d, "c1", 7, 0))).toBe("That keyframe is no longer there.");
    d = ok(tl.deleteKey(d, "c1", 1));
    expect(clip(d, "c1").keys!.map((k) => k.x)).toEqual([0, 200]);
    d = ok(tl.deleteKey(d, "c1"));
    expect(clip(d, "c1").keys).toBeUndefined();
  });

  test("at most KEYS_MAX, and not on a sound", () => {
    let d = three();
    for (let i = 0; i < core.KEYS_MAX; i++) d = ok(tl.setKey(d, "c1", F(i * 2), { x: i }));
    expect(clip(d, "c1").keys!.length).toBe(core.KEYS_MAX);
    expect(err(tl.setKey(d, "c1", F(1), { x: 1 }))).toContain(`at most ${core.KEYS_MAX} keyframes`);
    const a = ok(tl.addFileClip(core.newDoc(), video("m1", 2), { as: "audio" }));
    expect(err(tl.setKey(a, "c1", 0))).toContain("Keyframes move a picture.");
  });
});

describe("tracks", () => {
  test("new tracks: pictures stack up, text above them, sound at the end", () => {
    let d = core.newDoc();
    const t = tl.addTrack(d, "text", { name: "  Titles " });
    d = ok(t);
    d = ok(tl.addTrack(d, "video"));
    d = ok(tl.addTrack(d, "audio"));
    expect(d.tracks.map((x) => x.kind)).toEqual(["video", "video", "text", "audio", "audio"]);
    expect(tl.findTrack(d, ids(t)[0]!)!.name).toBe("Titles");
    expect(new Set(d.tracks.map((x) => x.id)).size).toBe(5);
    expect(d.tracks.map((x) => tl.trackLabel(d, x))).toEqual(["Video 1", "Video 2", "Titles", "Audio 1", "Audio 2"]);
  });

  test("mute, hide, lock, level and name work on a locked track too", () => {
    let d = lock(three());
    d = ok(tl.setTrack(d, "v1", { muted: true, hidden: true, volume: 0.5, name: "Main" }));
    expect(tl.findTrack(d, "v1")).toMatchObject({ muted: true, hidden: true, locked: true, volume: 0.5, name: "Main" });
    d = ok(tl.setTrack(d, "v1", { muted: false, hidden: false, locked: false, volume: 1, name: "" }));
    const t = tl.findTrack(d, "v1")!;
    for (const k of ["muted", "hidden", "locked", "volume", "name"] as const) expect(t[k]).toBeUndefined();
    d = ok(tl.renameTrack(d, "a1", "Music"));
    expect(tl.trackLabel(d, tl.findTrack(d, "a1")!)).toBe("Music");
    expect(err(tl.setTrack(d, "gone", { muted: true }))).toBe("That track is no longer in the project.");
  });

  test("reorder and delete; the last track stays and a locked one refuses", () => {
    let d = ok(tl.addTrack(three(), "video"));
    const v2 = d.tracks[1]!.id;
    d = ok(tl.moveTrack(d, v2, 0));
    expect(d.tracks.map((t) => t.id)).toEqual([v2, "v1", "a1"]);
    d = ok(tl.moveTrack(d, v2, 99));
    expect(d.tracks.map((t) => t.id)).toEqual(["v1", "a1", v2]);
    expect(err(tl.removeTrack(lock(d), "v1"))).toBe("That track is locked. Unlock it to delete it.");
    d = ok(tl.removeTrack(d, "v1"));
    expect(tl.allClips(d).length).toBe(0);
    d = ok(tl.removeTrack(d, "a1"));
    expect(err(tl.removeTrack(d, v2))).toContain("keeps at least one track");
  });
});

describe("markers", () => {
  test("M puts one on the frame under the playhead, M again takes it away", () => {
    let d = three();
    d = ok(tl.toggleMarker(d, 3 * US + 4_000));
    d = ok(tl.toggleMarker(d, US));
    expect(d.markers).toEqual([US, 3 * US]);
    d = ok(tl.toggleMarker(d, 3 * US - 10_000));
    expect(d.markers).toEqual([US]);
    d = ok(tl.toggleMarker(d, US));
    expect(d.markers).toBeUndefined();
  });

  test("at most MARKERS_MAX, in time order", () => {
    let d = core.newDoc();
    for (let i = 0; i < core.MARKERS_MAX; i++) d = ok(tl.toggleMarker(d, F(i * 3)));
    expect(d.markers!.length).toBe(core.MARKERS_MAX);
    expect(err(tl.toggleMarker(d, 99 * US))).toContain(`at most ${core.MARKERS_MAX} markers`);
    expect(core.parseDoc({ ...core.newDoc(), markers: [2, 1] })).toEqual({ ok: false, error: "Markers go in time order, one per moment." });
    expect(core.parseDoc({ ...core.newDoc(), markers: [1, 1] }).ok).toBe(false);
    expect(core.parseDoc({ ...core.newDoc(), markers: [1, 2] }).ok).toBe(true);
    expect(core.parseDoc(core.newDoc()).ok).toBe(true);
  });
});

describe("the whole project", () => {
  test("an older project (clips at exact file lengths) moves onto the frame grid once", () => {
    const old = core.docFromMedia({ id: "m1", kind: "video", duration: 2.517, width: 1080, height: 1920 });
    old.tracks[0]!.clips.push({ id: "c2", kind: "video", start: 2_517_000, dur: 1_234_567, in: 0, speed: 1, volume: 1, mediaId: "m2" });
    expect(core.parseDoc(old).ok).toBe(true);
    expect(offGrid(old)).toEqual(["c1", "c2"]);
    const d = tl.snapDoc(old);
    expect(core.parseDoc(d).ok).toBe(true);
    expect(offGrid(d)).toEqual([]);
    // 2.517 s is 75.51 frames: 76. The two clips touched before and still do.
    expect(clip(d, "c1").dur).toBe(F(76));
    expect(clip(d, "c2").start).toBe(F(76));
    expect(tl.snapDoc(d)).toBe(d);
    const fresh = three();
    expect(tl.snapDoc(fresh)).toBe(fresh);
  });

  test("another frame rate re-cuts on its grid; another shape keeps each clip's place as a share of the canvas", () => {
    let d = three();
    d = ok(tl.trimEnd(d, "c3", 4 * US + F(7)));
    d = ok(tl.updateClip(d, "c1", { transform: { x: 270, y: -480, scale: 1, rotation: 0 } }));
    d = ok(tl.setKey(d, "c1", US, { x: 540, y: 960 }));
    d = ok(tl.toggleMarker(d, F(7)));
    const r = tl.setCanvas(d, "16:9", 24);
    const w = ok(r);
    expect(w.canvas).toMatchObject({ aspect: "16:9", width: 1920, height: 1080, fps: 24 });
    expect(clip(w, "c1").transform).toMatchObject({ x: 480, y: -270 });
    expect(clip(w, "c1").keys![0]).toMatchObject({ x: 960, y: 540 });
    // 7 frames at 30 fps is 5.6 frames at 24: 6.
    expect(clip(w, "c3").dur).toBe(F(6, 24));
    expect(w.markers).toEqual([F(6, 24)]);
    expect(ok(tl.setCanvas(d, "9:16", 30))).toBe(d);
  });
});

describe("snapping", () => {
  test("targets: 0, every clip edge but the dragged ones, markers, the playhead", () => {
    let d = three();
    d = ok(tl.toggleMarker(d, 5 * US));
    expect(tl.snapTargets(d)).toEqual([0, 2 * US, 4 * US, 5 * US, 6 * US]);
    expect(tl.snapTargets(d, { skip: new Set(["c3"]), playhead: 1_250_000 })).toEqual([0, 1_250_000, 2 * US, 4 * US, 5 * US]);
  });

  test("an edge sticks to the nearest target within reach, a clip by whichever edge is nearer", () => {
    const targets = [0, 2 * US, 4 * US];
    expect(tl.snapTime(2 * US + 90_000, targets, 100_000)).toEqual({ t: 2 * US, hit: 2 * US });
    expect(tl.snapTime(2 * US + 110_000, targets, 100_000)).toEqual({ t: 2 * US + 110_000, hit: null });
    expect(tl.snapTime(3 * US, [2 * US, 4 * US], 2 * US).hit).toBe(2 * US);
    // A 1.5 s clip dropped at 2.45 s: its end (3.95 s) is 0.05 s from 4 s, its start 0.45 s from 2 s.
    expect(tl.snapSpan(2_450_000, 1_500_000, targets, 100_000)).toEqual({ t: 2_500_000, hit: 4 * US });
    expect(tl.snapSpan(2_050_000, 1_500_000, targets, 100_000)).toEqual({ t: 2 * US, hit: 2 * US });
    expect(tl.snapSpan(2_700_000, 500_000, targets, 100_000)).toEqual({ t: 2_700_000, hit: null });
  });
});

describe("a locked track", () => {
  test("refuses every change to its clips, and says how to go on", () => {
    let d = three();
    d = ok(tl.addTrack(d, "video"));
    const v2 = d.tracks[1]!.id;
    d = ok(tl.setTransition(d, "c2", { kind: "dissolve", dur: 500_000 }));
    d = ok(tl.setKey(d, "c1", 0, { x: 5 }));
    const copied = [clip(d, "c1")];
    const L = lock(d);
    const refused: [string, tl.Result][] = [
      ["move", tl.moveClip(L, "c1", { start: 9 * US })],
      ["move away", tl.moveClip(L, "c1", { start: 0, trackId: v2 })],
      ["shift", tl.shiftClips(L, ["c3"], US)],
      ["trim start", tl.trimStart(L, "c2", 2_500_000)],
      ["trim end", tl.trimEnd(L, "c2", 3 * US)],
      ["split", tl.splitClip(L, "c2", 3 * US)],
      ["split at", tl.splitAt(L, 3 * US)],
      ["delete", tl.deleteClips(L, ["c1"])],
      ["ripple delete", tl.deleteClips(L, ["c1"], { ripple: true })],
      ["duplicate", tl.duplicateClips(L, ["c1"])],
      ["speed", tl.setSpeed(L, "c1", 2)],
      ["update", tl.updateClip(L, "c1", { opacity: 0.5 })],
      ["transition", tl.setTransition(L, "c2", null)],
      ["set key", tl.setKey(L, "c1", US, { x: 9 })],
      ["move key", tl.moveKey(L, "c1", 0, US)],
      ["delete key", tl.deleteKey(L, "c1", 0)],
    ];
    for (const [name, r] of refused) expect([name, err(r)]).toEqual([name, tl.LOCKED]);
    // Moving onto it from another track is refused as well; a paste lands on another track.
    const u = ok(tl.moveClip(d, "c3", { start: 0, trackId: v2 }));
    expect(err(tl.moveClip(lock(u), "c3", { start: 9 * US, trackId: "v1" }))).toBe(tl.LOCKED);
    const p = tl.pasteClips(L, copied, 20 * US, ["v1"]);
    expect(trackOf(ok(p), ids(p)[0]!)).toBe(v2);
    expect(JSON.stringify(L.tracks[0])).toBe(JSON.stringify(lock(d).tracks[0]));
  });
});

describe("undo and redo", () => {
  const docs = (n: number) => {
    const out: Doc[] = [core.newDoc()];
    for (let i = 0; i < n; i++) out.push(ok(tl.addColorClip(out[i]!, "#000000")));
    return out;
  };

  test("a step back and a step forward, with the name of the change", () => {
    const [a, b, c] = docs(2) as [Doc, Doc, Doc];
    let h = hi.startHistory(a);
    expect([hi.canUndo(h), hi.canRedo(h), hi.undoLabel(h), hi.redoLabel(h)]).toEqual([false, false, null, null]);
    h = hi.commit(h, b, "Add clip");
    h = hi.commit(h, c, "Split");
    expect(hi.undoLabel(h)).toBe("Split");
    h = hi.undo(h);
    expect(h.doc).toBe(b);
    expect([hi.undoLabel(h), hi.redoLabel(h)]).toEqual(["Add clip", "Split"]);
    h = hi.undo(h);
    expect(h.doc).toBe(a);
    expect(hi.undo(h)).toBe(h);
    h = hi.redo(hi.redo(h));
    expect(h.doc).toBe(c);
    expect(hi.redo(h)).toBe(h);
    // A new change after an undo drops what was undone.
    h = hi.commit(hi.undo(h), a, "Delete");
    expect(hi.canRedo(h)).toBe(false);
    expect(h.past.map((s) => s.label)).toEqual(["Add clip", "Delete"]);
    // The same document is not a step.
    expect(hi.commit(h, h.doc, "Nothing")).toBe(h);
  });

  test("the last 200 steps are kept", () => {
    const all = docs(hi.HISTORY_MAX + 25);
    let h = hi.startHistory(all[0]!);
    for (let i = 1; i < all.length; i++) h = hi.commit(h, all[i]!, `Step ${i}`);
    expect(h.past.length).toBe(hi.HISTORY_MAX);
    expect(h.past[0]!.doc).toBe(all[25]!);
    for (let i = 0; i < hi.HISTORY_MAX + 5; i++) h = hi.undo(h);
    expect(h.doc).toBe(all[25]!);
    expect(hi.canUndo(h)).toBe(false);
    expect(h.future.length).toBe(hi.HISTORY_MAX);
  });

  test("a drag is one step: commits with one merge name within a second join", () => {
    const d = docs(6);
    let h = hi.commit(hi.startHistory(d[0]!), d[1]!, "Add clip", { at: 0 });
    h = hi.commit(h, d[2]!, "Opacity", { merge: "opacity:c1", at: 1000 });
    h = hi.commit(h, d[3]!, "Opacity", { merge: "opacity:c1", at: 1400 });
    h = hi.commit(h, d[4]!, "Opacity", { merge: "opacity:c1", at: 2300 });
    expect(h.past.length).toBe(2);
    expect(hi.undo(h).doc).toBe(d[1]!);
    // Another name, a pause longer than MERGE_MS, or a seal (pointer up) starts a new step.
    const other = hi.commit(h, d[5]!, "Scale", { merge: "scale:c1", at: 2400 });
    expect(other.past.length).toBe(3);
    const late = hi.commit(h, d[5]!, "Opacity", { merge: "opacity:c1", at: 2300 + hi.MERGE_MS + 1 });
    expect(late.past.length).toBe(3);
    const sealed = hi.commit(hi.seal(h), d[5]!, "Opacity", { merge: "opacity:c1", at: 2350 });
    expect(sealed.past.length).toBe(3);
    expect(hi.undo(sealed).doc).toBe(d[4]!);
    // An undo closes the run too.
    const after = hi.commit(hi.redo(hi.undo(h)), d[5]!, "Opacity", { merge: "opacity:c1", at: 2350 });
    expect(after.past.length).toBe(3);
  });

  test("replace swaps the document without a step, or starts over", () => {
    const [a, b, c] = docs(2) as [Doc, Doc, Doc];
    const h = hi.commit(hi.startHistory(a), b, "Add clip");
    const r = hi.replace(h, c);
    expect([r.doc, r.past.length]).toEqual([c, 1]);
    expect(hi.undo(r).doc).toBe(a);
    expect(hi.replace(h, c, { clear: true })).toEqual(hi.startHistory(c));
  });
});

describe("the frame maths", () => {
  const sizes: fr.MediaLookup = (id) => (id === "wide" ? { width: 1920, height: 1080 } : null);
  /** One clip on v1 of a 1080 x 1920, 30 fps canvas. */
  const one = (c: Partial<Clip>): Doc => {
    const d = core.newDoc("9:16", 30);
    d.tracks[0]!.clips.push({ id: "c1", kind: "video", start: 0, dur: 2 * US, in: 0, speed: 1, volume: 1, mediaId: "wide", ...c } as Clip);
    const p = core.parseDoc(d);
    if (!p.ok) throw new Error(p.error);
    return d;
  };

  test("source time is in + local time x speed, for the picture and the sound", () => {
    const d = one({ start: 2 * US, in: US, speed: 2 });
    const [l] = fr.frameAt(d, 3 * US, sizes);
    expect(l).toMatchObject({ clipId: "c1", trackId: "v1", kind: "video", mediaId: "wide", localUs: US, srcUs: 3 * US, ghost: false, dim: 1, opacity: 1 });
    expect(fr.soundAt(d, 3 * US)).toEqual([{ clipId: "c1", trackId: "v1", mediaId: "wide", srcUs: 3 * US, speed: 2, gain: 1, enhance: false }]);
    // A clip shows from its start up to, not on, its end.
    expect(fr.frameAt(d, 2 * US - 1, sizes)).toEqual([]);
    expect(fr.frameAt(d, 2 * US, sizes).length).toBe(1);
    expect(fr.frameAt(d, 4 * US - 1, sizes).length).toBe(1);
    expect(fr.frameAt(d, 4 * US, sizes)).toEqual([]);
  });

  test("crop first, then fit, then scale about the centre, then position", () => {
    expect(fr.fitSize({ width: 1920, height: 1080 }, undefined, undefined, 1080, 1920)).toEqual({ w: 1080, h: 607.5 });
    expect(fr.fitSize({ width: 1920, height: 1080 }, undefined, "cover", 1080, 1920).h).toBe(1920);
    expect(fr.fitSize({ width: 1920, height: 1080 }, undefined, "cover", 1080, 1920).w).toBeCloseTo(3413.333, 2);
    expect(fr.fitSize({ width: 1920, height: 1080 }, undefined, "fill", 1080, 1920)).toEqual({ w: 1080, h: 1920 });
    // A quarter off each side leaves 960 x 1080, which fits 1080 wide.
    expect(fr.fitSize({ width: 1920, height: 1080 }, { l: 0.25, t: 0, r: 0.25, b: 0 }, "contain", 1080, 1920)).toEqual({ w: 1080, h: 1215 });
    // A file of unknown size is taken as the canvas's own shape.
    expect(fr.fitSize(null, undefined, "contain", 1080, 1920)).toEqual({ w: 1080, h: 1920 });
    const d = one({ transform: { x: 100, y: -200, scale: 2, rotation: 30, flipH: true }, crop: { l: 0.25, t: 0, r: 0.25, b: 0 } });
    expect(fr.frameAt(d, 0, sizes)[0]).toMatchObject({ cx: 640, cy: 760, w: 2160, h: 2430, rotation: 30, flipH: true, flipV: false, crop: { l: 0.25, t: 0, r: 0.25, b: 0 } });
  });

  test("keyframes: straight lines or the ease named on the later key; the ends hold; missing fields are the clip's own", () => {
    const k = (ease?: core.Ease) => ({ transform: { x: 30, y: 7, scale: 1, rotation: 0 }, opacity: 0.9, keys: [{ t: 500_000, x: 0 }, { t: 1_500_000, x: 100, scale: 3, ...(ease ? { ease } : {}) }] });
    const at = (ease: core.Ease | undefined, t: number) => fr.keyedAt(k(ease), t);
    expect(at(undefined, 750_000)).toEqual({ x: 25, y: 7, scale: 1.5, rotation: 0, opacity: 0.9 });
    expect(at("linear", 750_000).x).toBeCloseTo(25, 9);
    expect(at("in", 750_000).x).toBeCloseTo(6.25, 9);
    expect(at("out", 750_000).x).toBeCloseTo(43.75, 9);
    expect(at("inout", 750_000).x).toBeCloseTo(12.5, 9);
    expect(at("inout", 1_250_000).x).toBeCloseTo(87.5, 9);
    expect(at("in", 0)).toEqual({ x: 0, y: 7, scale: 1, rotation: 0, opacity: 0.9 });
    expect(at("in", 1_900_000)).toEqual({ x: 100, y: 7, scale: 3, rotation: 0, opacity: 0.9 });
    expect(fr.keyedAt({ transform: { x: 30, y: 7, scale: 1, rotation: 0 } }, 123)).toEqual({ x: 30, y: 7, scale: 1, rotation: 0, opacity: 1 });
    expect([fr.ease("in", -1), fr.ease("out", 2), fr.ease("inout", 0.5), fr.ease(undefined, 0.3)]).toEqual([0, 1, 0.5, 0.3]);
    const d = one(k("out"));
    expect(fr.frameAt(d, 750_000, sizes)[0]).toMatchObject({ cx: 540 + 43.75, cy: 967, opacity: 0.9 });
  });

  test("fades multiply the picture's opacity and the sound's level; nothing is drawn at 0", () => {
    const c = { dur: 2 * US, fadeIn: US, fadeOut: 500_000 };
    expect([fr.fadeAt(c, 0), fr.fadeAt(c, 500_000), fr.fadeAt(c, US), fr.fadeAt(c, 1_750_000), fr.fadeAt(c, 2 * US)]).toEqual([0, 0.5, 1, 0.5, 0]);
    expect(fr.fadeAt({ dur: US }, 0)).toBe(1);
    const d = one({ ...c, opacity: 0.8, volume: 0.5 });
    expect(fr.frameAt(d, 0, sizes)).toEqual([]);
    expect(fr.frameAt(d, 500_000, sizes)[0]!.opacity).toBeCloseTo(0.4, 9);
    expect(fr.soundAt(d, 500_000)[0]!.gain).toBeCloseTo(0.25, 9);
    expect(fr.soundAt(d, 0)[0]!.gain).toBe(0);
  });

  test("tracks paint bottom first; a hidden track paints nothing but still sounds; a muted one is silent", () => {
    let d = three();
    d = ok(tl.addFileClip(d, photo("p1"), { at: 0 }));
    d = ok(tl.addTextClip(d, { text: "Top", style: { ...core.DEFAULT_TEXT, animIn: "none", animOut: "none" } }, { at: 0 }));
    d = ok(tl.addFileClip(d, video("song", 9), { as: "audio", at: 0 }));
    expect(fr.frameAt(d, US).map((l) => l.kind)).toEqual(["video", "image", "text"]);
    expect(fr.soundAt(d, US).map((s) => s.mediaId)).toEqual(["m1", "song"]);
    const hidden = ok(tl.setTrack(d, "v1", { hidden: true }));
    expect(fr.frameAt(hidden, US).map((l) => l.kind)).toEqual(["image", "text"]);
    expect(fr.soundAt(hidden, US).length).toBe(2);
    const muted = ok(tl.setTrack(ok(tl.setTrack(d, "v1", { muted: true })), "a1", { volume: 0.5 }));
    expect(fr.frameAt(muted, US).length).toBe(3);
    expect(fr.soundAt(muted, US)).toMatchObject([{ mediaId: "song", gain: 0.5 }]);
    const colour = ok(tl.addColorClip(core.newDoc(), "#ff0000"));
    expect(fr.frameAt(colour, 0)[0]).toMatchObject({ kind: "color", color: "#ff0000", w: 1080, h: 1920, cx: 540, cy: 960, srcUs: null });
  });

  test("every transition, a quarter of the way in", () => {
    const base = three();
    const at = 2 * US + 250_000;
    const run = (kind: core.TransitionKind, t = at) => fr.frameAt(ok(tl.setTransition(base, "c2", { kind, dur: US })), t);
    const e = 0.25 * 0.25 * (3 - 2 * 0.25);
    expect(e).toBe(0.15625);

    const dis = run("dissolve");
    expect(dis.map((l) => [l.clipId, l.ghost])).toEqual([["c1", true], ["c2", false]]);
    expect(dis[0]).toMatchObject({ opacity: 1, cx: 540, cy: 960 });
    expect(dis[1]!.opacity).toBe(0.25);
    // The clip going out is held on its last frame; the one coming in plays from its start.
    expect(dis[0]!.srcUs).toBe(Math.round(2 * US - US / 30));
    expect(dis[1]!.srcUs).toBe(250_000);

    const fb = run("fadeblack");
    expect(fb.map((l) => [l.clipId, l.dim, l.opacity])).toEqual([["c1", 0.5, 1]]);
    expect(run("fadeblack", 2 * US + 750_000).map((l) => [l.clipId, l.dim, l.opacity])).toEqual([["c2", 0.5, 1]]);

    const xs = (ls: fr.Layer[]) => ls.map((l) => [l.clipId, l.cx, l.cy]);
    expect(xs(run("slideleft"))).toEqual([["c1", 540 - e * 1080, 960], ["c2", 540 + (1 - e) * 1080, 960]]);
    expect(xs(run("slideright"))).toEqual([["c1", 540 + e * 1080, 960], ["c2", 540 - (1 - e) * 1080, 960]]);
    expect(xs(run("slideup"))).toEqual([["c1", 540, 960 - e * 1920], ["c2", 540, 960 + (1 - e) * 1920]]);
    expect(xs(run("slidedown"))).toEqual([["c1", 540, 960 + e * 1920], ["c2", 540, 960 - (1 - e) * 1920]]);
    expect(run("slideleft")[1]!.cx).toBe(1451.25);

    const zoom = run("zoom");
    expect(zoom[1]).toMatchObject({ clipId: "c2", opacity: 0.25, w: 1080 * (0.6 + 0.4 * e), h: 1920 * (0.6 + 0.4 * e) });
    expect(zoom[0]).toMatchObject({ clipId: "c1", w: 1080, h: 1920 });

    // Once it is over only the new clip is left, and before it only the old one.
    expect(run("dissolve", 3 * US).map((l) => [l.clipId, l.opacity, l.ghost])).toEqual([["c2", 1, false]]);
    expect(run("dissolve", 2 * US - 1).map((l) => l.clipId)).toEqual(["c1"]);
    // A clip that faded out has nothing left to hold.
    const faded = ok(tl.setTransition(ok(tl.updateClip(base, "c1", { fadeOut: 500_000 })), "c2", { kind: "slideleft", dur: US }));
    expect(fr.frameAt(faded, at).map((l) => l.clipId)).toEqual(["c2"]);
    // The sound does not cross: only the new clip is heard.
    expect(fr.soundAt(ok(tl.setTransition(base, "c2", { kind: "dissolve", dur: US })), at).map((s) => s.clipId)).toEqual(["c2"]);
  });

  test("colour: the numbers both renderers read", () => {
    expect(fr.filterOf(undefined)).toBeNull();
    expect(fr.filterOf({ contrast: 1, saturation: 1, brightness: 0 })).toBeNull();
    const f = fr.filterOf({ brightness: 0.2, contrast: 1.1, saturation: 0, hue: 90, blur: 4, warmth: 0.5, vignette: 0.5 });
    expect(f).toEqual({ brightness: 1.2, contrast: 1.1, saturate: 0, hue: 90, blur: 4, warmth: 0.5, vignette: 0.5 });
    expect(fr.cssFilter(f, 1, 0.5)).toBe("brightness(1.2) contrast(1.1) saturate(0) hue-rotate(90deg) blur(2px)");
    expect(fr.cssFilter(null, 0.5, 1)).toBe("brightness(0.5)");
    expect(fr.cssFilter(null, 1, 1)).toBe("none");
    expect(fr.cssFilter(fr.filterOf({ warmth: 1 }), 1, 1)).toBe("none");
    expect(fr.warmthRgb(1)).toEqual([1, 0.92, 0.72]);
    expect(fr.warmthRgb(-0.5)).toEqual([0.86, 0.96, 1]);
    expect(fr.warmthRgb(0)).toEqual([1, 1, 1]);
    expect(fr.vignetteAt(1, 1)).toBe(0.85);
    expect(fr.vignetteAt(1, 0.45)).toBe(0);
    expect(fr.vignetteAt(0.5, 0.725)).toBeCloseTo(0.2125, 9);
    const d = one({ adjust: { saturation: 0 } });
    expect(fr.frameAt(d, 0, sizes)[0]!.filter).toMatchObject({ saturate: 0, brightness: 1 });
  });

  test("text is a block of its own size, and comes on and goes off its own way", () => {
    const style = (animIn: core.TextAnim, animOut: core.TextAnim = "none"): core.TextStyle => ({ ...core.DEFAULT_TEXT, animIn, animOut });
    const mk = (s: core.TextStyle) => ok(tl.addTextClip(core.newDoc(), { text: "Hello there", style: s, dur: 2 * US }, { at: 0 }));
    const L = tx.layoutText("Hello there", style("none"), 1080);
    const still = fr.frameAt(mk(style("none")), 0)[0]!;
    expect(still).toMatchObject({ kind: "text", text: "Hello there", w: L.width, h: L.height, cx: 540, cy: 960, opacity: 1, filter: null, srcUs: null });
    // Half way through the 0.4 s: p = 0.5, e = 1 - 0.5^3 = 0.875.
    const half = core.ANIM_US / 2;
    expect(fr.frameAt(mk(style("fade")), half)[0]).toMatchObject({ opacity: 0.5, cx: 540, cy: 960, w: L.width });
    const rise = fr.frameAt(mk(style("rise")), half)[0]!;
    expect([rise.opacity, rise.cx]).toEqual([0.5, 540]);
    expect(rise.cy).toBeCloseTo(960 + 0.125 * 0.6 * 72, 9);
    const pop = fr.frameAt(mk(style("pop")), half)[0]!;
    expect(pop.w).toBeCloseTo(L.width * 0.95, 9);
    const slide = fr.frameAt(mk(style("slide")), half)[0]!;
    expect(slide.cx).toBeCloseTo(540 - 0.125 * 0.25 * 1080, 9);
    // The way out is the way in, backwards; in between it rests.
    const out = fr.frameAt(mk(style("none", "rise")), 2 * US - half)[0]!;
    expect(out.opacity).toBe(0.5);
    expect(out.cy).toBeCloseTo(960 + 0.125 * 0.6 * 72, 9);
    expect(fr.frameAt(mk(style("pop", "slide")), US)[0]).toMatchObject({ opacity: 1, cx: 540, cy: 960, w: L.width });
    expect(fr.frameAt(mk(style("fade")), 0)).toEqual([]);
  });

  test("where a layer's corners are, and whether a click is on it", () => {
    const l = { cx: 100, cy: 100, w: 200, h: 100, rotation: 90 };
    const c = fr.layerCorners(l).map(([x, y]) => [Math.round(x) + 0, Math.round(y) + 0]);
    expect(c).toEqual([[150, 0], [150, 200], [50, 200], [50, 0]]);
    expect(fr.layerHit(l, 100, 190)).toBe(true);
    expect(fr.layerHit(l, 190, 100)).toBe(false);
    expect(fr.layerHit({ ...l, rotation: 0 }, 190, 100)).toBe(true);
    expect(fr.layerHit({ ...l, rotation: 0 }, 100, 190)).toBe(false);
  });
});

describe("text layout", () => {
  const SENTENCE = "The quick brown fox jumps over the lazy dog and keeps on running";
  const TELUGU = "\u0c28\u0c2e\u0c38\u0c4d\u0c15\u0c3e\u0c30\u0c02 \u0c24\u0c46\u0c32\u0c41\u0c17\u0c41 \u0c2d\u0c3e\u0c37 \u0c1a\u0c3e\u0c32\u0c3e \u0c05\u0c02\u0c26\u0c2e\u0c48\u0c28 \u0c2d\u0c3e\u0c37 \u0c07\u0c26\u0c3f \u0c12\u0c15 \u0c2a\u0c30\u0c40\u0c15\u0c4d\u0c37 \u0c35\u0c3e\u0c15\u0c4d\u0c2f\u0c02";
  const poppins: core.TextStyle = { ...core.DEFAULT_TEXT, font: "Poppins", weight: 700, size: 72 };
  const bebas: core.TextStyle = { ...core.DEFAULT_TEXT, font: "Bebas Neue", weight: 400, size: 72 };
  const telugu: core.TextStyle = { ...core.DEFAULT_TEXT, font: "Noto Sans Telugu", weight: 700, size: 72 };

  /** Greedy and tight: every line fits, and the next word would not have. */
  function checkBreaks(text: string, style: core.TextStyle, W = 1080) {
    const L = tx.layoutText(text, style, W);
    const max = Math.max(style.size, (style.maxW ?? 0.86) * W);
    const shown = tx.shownText(text, !!style.upper);
    expect(L.lines.map((l) => l.text).join(" ")).toBe(shown);
    for (let i = 0; i < L.lines.length; i++) {
      const line = L.lines[i]!;
      expect(line.width).toBeLessThanOrEqual(max);
      expect(line.width).toBeCloseTo(tx.measure(line.text, style), 6);
      const next = L.lines[i + 1];
      if (next) expect(tx.measure(`${line.text} ${next.text.split(" ")[0]}`, style)).toBeGreaterThan(max);
    }
    expect(L.textW).toBe(Math.max(...L.lines.map((l) => l.width)));
    expect(L.width).toBe(Math.ceil(L.textW + 2 * L.padX));
    expect(L.height).toBe(Math.ceil(L.lines.length * L.lineH + 2 * L.padY));
    return L;
  }

  test("the widths table matches the font files it was read from", async () => {
    const fontkit = (await import("@pdf-lib/fontkit")).default as unknown as { create(b: Uint8Array): { unitsPerEm: number; ascent: number; descent: number; glyphForCodePoint(cp: number): { id: number; advanceWidth: number } } };
    const { readFileSync } = await import("node:fs");
    for (const f of tx.FONT_FILES) {
      const path = new URL(`../${f.dir}/${f.file}`, import.meta.url);
      expect([f.file, existsSync(path)]).toEqual([f.file, true]);
      const m = tx.fontMetric(f.file)!;
      const font = fontkit.create(readFileSync(path));
      expect([f.file, m.upem, m.ascent, m.descent]).toEqual([f.file, font.unitsPerEm, Math.round(font.ascent), Math.round(font.descent)]);
      const probe = f.family === "Noto Sans Telugu" ? "\u0c05\u0c15\u0c24\u0c32\u0c3e 09" : "AaMmWi.,!? 09&@";
      for (const ch of probe) {
        const cp = ch.codePointAt(0)!;
        const g = font.glyphForCodePoint(cp);
        expect([f.file, ch, tx.hasGlyph(f.file, cp)]).toEqual([f.file, ch, g.id !== 0]);
        if (g.id !== 0) expect(tx.measure(ch, { font: f.family, weight: f.weight, size: m.upem })).toBeCloseTo(Math.round(g.advanceWidth), 6);
      }
    }
    expect(core.FONTS.every((family) => tx.FONT_FILES.some((f) => f.family === family))).toBe(true);
  });

  test("the nearest weight a family ships is drawn; a tie goes to the heavier", () => {
    expect(tx.fontWeights("Poppins")).toEqual([400, 500, 700, 900]);
    expect(tx.fontFile("Poppins", 600).file).toBe("Poppins-Bold.ttf");
    expect(tx.fontFile("Poppins", 800).file).toBe("Poppins-Black.ttf");
    expect(tx.fontFile("Poppins", 400).file).toBe("Poppins-Regular.ttf");
    expect(tx.fontFile("Bebas Neue", 900).file).toBe("BebasNeue-Regular.ttf");
    expect(tx.fontFile("Noto Sans Telugu", 400).file).toBe("NotoSansTelugu-Bold.ttf");
  });

  test("Poppins: lines break at words, greedily, inside 86% of the canvas", () => {
    const L = checkBreaks(SENTENCE, poppins);
    expect(L.lines.map((l) => l.text)).toEqual(["The quick brown fox", "jumps over the lazy dog", "and keeps on running"]);
    expect(L.files).toEqual(["Poppins-Bold.ttf"]);
    // Bigger words, more lines; a narrower box, more lines.
    expect(checkBreaks(SENTENCE, { ...poppins, size: 120 }).lines.length).toBeGreaterThan(L.lines.length);
    expect(checkBreaks(SENTENCE, { ...poppins, maxW: 0.5 }).lines.length).toBeGreaterThan(L.lines.length);
    expect(checkBreaks("Short", poppins).lines.length).toBe(1);
  });

  test("Bebas Neue: narrower letters, so the same words take fewer lines", () => {
    const L = checkBreaks(SENTENCE, bebas);
    expect(L.lines.map((l) => l.text)).toEqual(["The quick brown fox jumps over the", "lazy dog and keeps on running"]);
    expect(L.files).toEqual(["BebasNeue-Regular.ttf"]);
    expect(tx.measure(SENTENCE, bebas)).toBeLessThan(tx.measure(SENTENCE, poppins));
    const up = checkBreaks(SENTENCE, { ...bebas, upper: true });
    expect(up.lines[0]!.text).toBe(up.lines[0]!.text.toUpperCase());
  });

  test("Telugu: breaks at words, and a long word only between whole syllables", () => {
    const L = checkBreaks(TELUGU, telugu);
    expect(L.lines.length).toBeGreaterThan(1);
    expect(L.files).toEqual(["NotoSansTelugu-Bold.ttf"]);
    // ka + virama + ssa + i is one syllable; "telugu" is three.
    expect(tx.clusters("\u0c15\u0c4d\u0c37\u0c3f")).toEqual(["\u0c15\u0c4d\u0c37\u0c3f"]);
    expect(tx.clusters("\u0c24\u0c46\u0c32\u0c41\u0c17\u0c41")).toEqual(["\u0c24\u0c46", "\u0c32\u0c41", "\u0c17\u0c41"]);
    const word = "\u0c2a\u0c30\u0c40\u0c15\u0c4d\u0c37".repeat(12);
    const cut = tx.layoutText(word, telugu, 1080);
    expect(cut.lines.length).toBeGreaterThan(1);
    expect(cut.lines.map((l) => l.text).join("")).toBe(word);
    for (const l of cut.lines) {
      expect(l.width).toBeLessThanOrEqual(0.86 * 1080);
      expect(/^[\u0c3e-\u0c56]/.test(l.text)).toBe(false);
      expect(l.text.endsWith("\u0c4d")).toBe(false);
    }
    // Telugu typed in Poppins is drawn with the Telugu font, in its own run.
    const mixed = tx.layoutText("Hello \u0c24\u0c46\u0c32\u0c41\u0c17\u0c41", poppins, 1080);
    expect(mixed.files).toEqual(["Poppins-Bold.ttf", "NotoSansTelugu-Bold.ttf"]);
    expect(mixed.lines[0]!.runs.map((r) => r.family)).toEqual(["Poppins", "Noto Sans Telugu"]);
    expect(tx.textSvg("Hello \u0c24\u0c46\u0c32\u0c41\u0c17\u0c41", poppins, 1080).svg).toContain('<tspan font-family="Noto Sans Telugu" font-weight="700">');
  });

  test("a new line is a new line, a long word is cut between characters, spacing adds up", () => {
    const L = tx.layoutText("One\n\nTwo", poppins, 1080);
    expect(L.lines.map((l) => l.text)).toEqual(["One", "", "Two"]);
    expect(L.lineH).toBeCloseTo(72 * 1.15, 9);
    const long = tx.layoutText("Supercalifragilisticexpialidocious", { ...poppins, size: 200 }, 1080);
    expect(long.lines.length).toBeGreaterThan(1);
    expect(long.lines.map((l) => l.text).join("")).toBe("Supercalifragilisticexpialidocious");
    for (const l of long.lines) expect(l.width).toBeLessThanOrEqual(0.86 * 1080);
    expect(tx.measure("Hello world", poppins)).toBeCloseTo(tx.measure("Hello", poppins) + tx.measure(" ", poppins) + tx.measure("world", poppins), 6);
    expect(tx.measure("ABC", { ...poppins, size: 100, letter: 0.1 }) - tx.measure("ABC", { ...poppins, size: 100 })).toBeCloseTo(20, 6);
    expect(tx.shownText("h\u00e9llo\tthere\r\nx", true)).toBe("H\u00c9LLO THERE\nX");
  });

  test("the block leaves room for the shadow, the stroke and the box", () => {
    // Shadow: blur 0.05 x 72 x 3 + drop 0.05 x 72 = 14.4, plus 2: 17 pixels on every side.
    const plain = tx.layoutText("Hi", poppins, 1080);
    expect([plain.fx, plain.padX, plain.padY]).toEqual([17, 17, 17]);
    const boxed = tx.layoutText("Hi", { ...poppins, bg: "#000000" }, 1080);
    expect([boxed.fx, boxed.padX, boxed.padY]).toEqual([17, 17 + 23, 17 + 12]);
    const bare = tx.layoutText("Hi", { ...poppins, shadow: false, strokeW: 0 }, 1080);
    expect(bare.fx).toBe(2);
    expect(tx.layoutText("Hi", { ...poppins, shadow: false, strokeW: 10 }, 1080).fx).toBe(12);
  });

  test("one SVG for both renderers: sized in canvas pixels, drawn at the asked scale", () => {
    const style: core.TextStyle = { ...poppins, bg: "#101010", bgOpacity: 0.5, stroke: "#ff0000", strokeW: 4, italic: true, letter: 0.05, align: "left" };
    const L = tx.layoutText('Tom & "Jerry" <3', style, 1080);
    const s = tx.textSvg('Tom & "Jerry" <3', style, 1080, 0.5, { fontCss: "@font-face{font-family:\"Poppins\";}" });
    expect([s.width, s.height]).toEqual([L.width, L.height]);
    expect([s.pxWidth, s.pxHeight]).toEqual([Math.round(L.width / 2), Math.round(L.height / 2)]);
    expect(s.svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" width="${s.pxWidth}" height="${s.pxHeight}" viewBox="0 0 ${L.width} ${L.height}">`)).toBe(true);
    expect(s.svg).toContain("Tom &amp; &quot;Jerry&quot; &lt;3");
    expect(s.svg).toContain('<style>@font-face{font-family:"Poppins";}</style>');
    expect(s.svg).toContain('font-family="Poppins" font-weight="700" font-size="72" letter-spacing="3.6"');
    expect(s.svg).toContain('fill="#101010" fill-opacity="0.5"');
    expect(s.svg).toContain('fill="none" stroke="#ff0000" stroke-width="8"');
    expect(s.svg).toContain("skewX(-12)");
    expect(s.svg).toContain('text-anchor="start"');
    expect(s.svg).toContain("feGaussianBlur");
    const plain = tx.textSvg("Hi", { ...poppins, shadow: false, strokeW: 0 }, 1080);
    expect(plain.svg).not.toContain("<defs>");
    expect(plain.svg).not.toContain("stroke=");
    expect(plain.svg).toContain('text-anchor="middle"');
    expect(tx.fontFaceCss(["Poppins-Bold.ttf", "Unknown.ttf"], () => "data:font/ttf;base64,AAAA")).toBe('@font-face{font-family:"Poppins";font-weight:700;font-style:normal;src:url("data:font/ttf;base64,AAAA") format("truetype");}');
  });
});

describe("the project document", () => {
  test("only the fonts that ship can be picked", () => {
    expect([...core.FONTS]).toEqual(["Poppins", "Bebas Neue", "Noto Sans Telugu"]);
    const d = ok(tl.addTextClip(core.newDoc(), { text: "Hi", style: core.DEFAULT_TEXT }));
    const bad = JSON.parse(JSON.stringify(d)) as Doc;
    (tl.allClips(bad)[0]!.style as { font: string }).font = "Inter";
    expect(core.parseDoc(bad)).toEqual({ ok: false, error: "Pick a font Outlly ships." });
    expect(err(tl.updateClip(d, "c1", { style: { ...core.DEFAULT_TEXT, font: "Inter" as core.FontName } }))).toBe("Pick a font Outlly ships.");
  });
});
