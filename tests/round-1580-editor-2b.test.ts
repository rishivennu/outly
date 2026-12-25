/**
 * R1580 (Phase 2b of the Editor brief): the rest of the phone tools. Freeze frame, Replace, Overlay, Duration, Reduce
 * noise, text font, size and colour tools, caption tools, Reset, Cancel and Apply in a tool's panel, a timeline that
 * can keep the playhead in the middle, the line between the picture and the timeline that can be dragged, the
 * camera in the library, and the project's settings, copy and facts in its menu.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import * as core from "../lib/editor/doc-core";
import * as hist from "../lib/editor/history-core";
import * as tl from "../lib/editor/timeline-core";
import * as fg from "../lib/client/frame-grab";
import * as vc from "../components/editor/view-core";

const US = core.US;
type Doc = core.ProjectDoc;
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

function ok(r: tl.Result): Doc {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  const p = core.parseDoc(r.doc);
  if (!p.ok) throw new Error(`parseDoc: ${p.error}`);
  return r.doc;
}
const err = (r: tl.Result) => (r.ok ? "" : r.error);
const ids = (r: tl.Result) => (r.ok ? r.ids : []);
const clip = (d: Doc, id: string) => tl.findClip(d, id)!.clip;
const trackOf = (d: Doc, id: string) => tl.findClip(d, id)!.track;
const video = (id: string, seconds: number): tl.FileRef => ({ id, kind: "video", duration: seconds });
const photo = (id: string): tl.FileRef => ({ id, kind: "image", duration: null });
const onTrack = (d: Doc, trackId: string) => [...tl.findTrack(d, trackId)!.clips].sort((a, b) => a.start - b.start);

describe("R1580 Cancel goes back to the timeline as the tool found it", () => {
  const d0 = core.newDoc("9:16", 30);
  const d1 = ok(tl.addFileClip(d0, video("a", 4)));
  const d2 = ok(tl.addFileClip(d1, video("b", 4)));
  const d3 = ok(tl.addFileClip(d2, video("c", 4)));
  const h = hist.commit(hist.commit(hist.commit(hist.startHistory(d0), d1, "Add"), d2, "Add"), d3, "Add");

  test("the steps since are dropped, not kept for Redo", () => {
    const r = hist.rewind(h, d1);
    expect(r.doc).toBe(d1);
    expect(r.past.map((s) => s.doc)).toEqual([d0]);
    expect(r.future).toEqual([]);
    expect(hist.canRedo(r)).toBe(false);
  });
  test("nothing changed: the same history, with a merging drag sealed", () => {
    const open = hist.commit(h, ok(tl.updateClip(d3, tl.allClips(d3)[0]!.id, { volume: 0.5 })), "Volume", { merge: "vol", at: 1 });
    expect(open.open).not.toBeNull();
    const r = hist.rewind(open, open.doc);
    expect(r.doc).toBe(open.doc);
    expect(r.open).toBeNull();
    expect(r.past).toHaveLength(open.past.length);
  });
  test("a document no longer among the steps comes back as a step of its own, so Undo still reaches what was there", () => {
    const r = hist.rewind(h, d0 === h.past[0]!.doc ? core.newDoc("1:1", 30) : d0, "Cancel");
    expect(r.past).toHaveLength(h.past.length + 1);
    expect(hist.undoLabel(r)).toBe("Cancel");
    expect(hist.undo(r).doc).toBe(d3);
  });
});

describe("R1580 freeze frame", () => {
  const base = () => {
    let d = ok(tl.addFileClip(core.newDoc("9:16", 30), video("m1", 10)));
    const id = tl.allClips(d)[0]!.id;
    const after = tl.addFileClip(d, video("m2", 2), { at: 10 * US, trackId: trackOf(d, id).id });
    d = ok(after);
    const later = ids(after)[0]!;
    const t = tl.addTextClip(d, { text: "Title" }, { at: 5 * US });
    d = ok(t);
    d = ok(tl.updateClip(d, id, { fit: "fill", adjust: { brightness: 0.2 }, transform: { ...core.IDENTITY, scale: 1.2 }, opacity: 0.8 }));
    return { d, id, later, text: ids(t)[0]! };
  };

  test("cut at the moment, the still held for 3 seconds framed as the video, the rest of its track moved right", () => {
    const { d, id, later, text } = base();
    const r = tl.freezeFrame(d, id, 4 * US, "still1");
    const out = ok(r);
    const still = clip(out, ids(r)[0]!);
    expect(still.kind).toBe("image");
    expect(still.mediaId).toBe("still1");
    expect([still.start, still.dur]).toEqual([4 * US, tl.FREEZE_US]);
    expect(trackOf(out, still.id).id).toBe(trackOf(d, id).id);
    expect(still.fit).toBe("fill");
    expect(still.adjust?.brightness).toBe(0.2);
    expect(still.transform?.scale).toBe(1.2);
    expect(still.opacity).toBe(0.8);
    const row = onTrack(out, trackOf(d, id).id);
    expect(row.map((c) => [c.kind, c.start, c.dur])).toEqual([
      ["video", 0, 4 * US],
      ["image", 4 * US, 3 * US],
      ["video", 7 * US, 6 * US],
      ["video", 13 * US, 2 * US],
    ]);
    // The second half plays on from the frozen moment; the clip after it keeps its own id; other tracks stay.
    expect(row[2]!.in).toBe(4 * US);
    expect(clip(out, later).start).toBe(13 * US);
    expect(clip(out, text).start).toBe(clip(d, text).start);
    expect(core.docDurationUs(out)).toBe(core.docDurationUs(d) + 3 * US);
  });

  test("at a clip's very start the still comes first and takes the clip's way in", () => {
    const { d, id } = base();
    const cut = tl.splitClip(d, id, 4 * US);
    const second = ids(cut).find((x) => x !== id)!;
    const withIn = ok(tl.setTransition(ok(cut), second, { kind: "dissolve", dur: US / 2 }));
    const r = tl.freezeFrame(withIn, second, 4 * US, "still1", 2 * US);
    const out = ok(r);
    const still = clip(out, ids(r)[0]!);
    expect([still.start, still.dur]).toEqual([4 * US, 2 * US]);
    expect(still.transition).toEqual({ kind: "dissolve", dur: US / 2 });
    expect(clip(out, second).start).toBe(6 * US);
    expect(clip(out, second).transition).toBeUndefined();
  });

  test("a photo, a missing clip and a locked track are refused", () => {
    const { d, id } = base();
    const p = tl.addFileClip(d, photo("p1"), { at: 30 * US });
    expect(err(tl.freezeFrame(ok(p), ids(p)[0]!, 31 * US, "s"))).toBe("Only a video can be frozen.");
    expect(err(tl.freezeFrame(d, "nope", 0, "s"))).not.toBe("");
    const locked = ok(tl.setTrack(d, trackOf(d, id).id, { locked: true }));
    expect(err(tl.freezeFrame(locked, id, 2 * US, "s"))).toBe(tl.LOCKED);
  });

  test("the frame is read at most 1920 px on its longest side and a little short of the file's end", () => {
    expect(fg.frameSize(3840, 2160)).toEqual({ w: 1920, h: 1080 });
    expect(fg.frameSize(1080, 1920)).toEqual({ w: 1080, h: 1920 });
    expect(fg.frameSize(640, 360)).toEqual({ w: 640, h: 360 });
    expect(fg.frameTime(4, 10)).toBe(4);
    expect(fg.frameTime(10, 10)).toBeCloseTo(9.95, 6);
    expect(fg.frameTime(-1, 10)).toBe(0);
    expect(fg.frameTime(3, null)).toBe(3);
  });
});

describe("R1580 replace", () => {
  const base = () => {
    let d = ok(tl.addFileClip(core.newDoc("9:16", 30), video("m1", 10)));
    const id = tl.allClips(d)[0]!.id;
    d = ok(tl.trimStart(d, id, 2 * US));
    d = ok(tl.updateClip(d, id, { volume: 0.5, fadeIn: US / 2, fit: "fill", enhance: true }));
    return { d, id };
  };

  test("a longer video: same place and length, same settings, the new file from the same moment", () => {
    const { d, id } = base();
    const before = clip(d, id);
    const out = ok(tl.replaceMedia(d, id, video("m9", 30)));
    const c = clip(out, id);
    expect(c.mediaId).toBe("m9");
    expect([c.start, c.dur, c.in, c.volume, c.fadeIn, c.fit, c.enhance]).toEqual([before.start, before.dur, before.in, 0.5, US / 2, "fill", true]);
  });

  test("a shorter video: the clip ends with the file", () => {
    const { d, id } = base();
    const c = clip(ok(tl.replaceMedia(d, id, video("m9", 5))), id);
    expect(c.in).toBe(2 * US);
    expect(c.dur).toBe(3 * US);
  });

  test("a photo: it becomes a photo, with no speed or sound", () => {
    const { d, id } = base();
    const c = clip(ok(tl.replaceMedia(d, id, photo("p1"))), id);
    expect(c.kind).toBe("image");
    expect([c.in, c.speed, c.volume, c.enhance]).toEqual([undefined, undefined, undefined, undefined]);
    expect(c.fit).toBe("fill");
  });

  test("the same file, a sound and a text are refused", () => {
    const { d, id } = base();
    expect(err(tl.replaceMedia(d, id, video("m1", 10)))).toBe("That is the file this clip already shows.");
    expect(err(tl.replaceMedia(d, id, { id: "a1", kind: "audio", duration: 3 }))).toBe("Pick a video or a photo.");
    const t = tl.addTextClip(d, { text: "Hi" }, { at: 0 });
    expect(err(tl.replaceMedia(ok(t), ids(t)[0]!, photo("p1")))).toBe("Only a video or a photo can be replaced.");
  });
});

describe("R1580 overlay", () => {
  test("over the picture on a new track named Overlay, smaller than the frame, at the playhead", () => {
    const d = ok(tl.addFileClip(core.newDoc("9:16", 30), video("m1", 10)));
    const r = tl.addOverlay(d, photo("p1"), 2 * US);
    const out = ok(r);
    const c = clip(out, ids(r)[0]!);
    expect(c.start).toBe(2 * US);
    expect(c.transform?.scale).toBe(tl.OVERLAY_SCALE);
    expect(trackOf(out, c.id).name).toBe("Overlay");
    expect(out.tracks.filter((t) => t.kind === "video")).toHaveLength(d.tracks.filter((t) => t.kind === "video").length + 1);
  });
  test("a second one where that track has room goes on it, not a new track; a sound is refused", () => {
    const d = ok(tl.addFileClip(core.newDoc("9:16", 30), video("m1", 20)));
    const a = ok(tl.addOverlay(d, photo("p1"), 0));
    const r = tl.addOverlay(a, photo("p2"), 12 * US);
    const out = ok(r);
    expect(out.tracks).toHaveLength(a.tracks.length);
    expect(trackOf(out, ids(r)[0]!).name).toBe("Overlay");
    expect(err(tl.addOverlay(d, { id: "s", kind: "audio", duration: 2 }, 0))).toBe("Pick a video or a photo to lay over the picture.");
  });
});

describe("R1580 the line between the picture and the timeline", () => {
  test("a share of the visible height, between 22 and 70 percent", () => {
    expect(vc.clampSplit(0.1)).toBe(vc.SPLIT_MIN);
    expect(vc.clampSplit(0.95)).toBe(vc.SPLIT_MAX);
    expect(vc.clampSplit(0.41234)).toBe(0.412);
    expect(vc.clampSplit(Number.NaN)).toBe(vc.SPLIT_MIN);
  });
});

describe("R1580 the screens", () => {
  const bar = read("components/editor/ContextBar.tsx");
  const screen = read("components/editor/ProjectScreen.tsx");
  const time = read("components/editor/Timeline.tsx");
  const fp = read("components/editor/FilePicker.tsx");
  const left = read("components/editor/LeftPanel.tsx");
  const store = read("components/editor/store.tsx");

  test("the tool bar: text has font, size and colour; captions their own row; nothing selected offers Overlay and Filters", () => {
    expect(bar).toContain("items: [edit, font, size, colour, look, motion, place, length, fades, split, dup, del]");
    expect(bar).toContain('label: "Apply to all"');
    expect(bar).toContain('label: "Overlay"');
    expect(bar).toContain('label: "Filters"');
    expect(bar).toContain('label: "Reduce noise"');
    expect(bar).toContain('label: busy === "freeze" ? "Freezing" : "Freeze frame"');
    expect(bar).toContain('label: "Replace"');
  });
  test("a tool's panel: Reset, Cancel back to how it opened (dropped from the history), Apply", () => {
    expect(bar).toContain("if (changed) ed.rewind(mark.current.doc);");
    expect(bar).toContain('data-testid="editor-tool-reset"');
    expect(bar).toContain('data-testid="editor-tool-cancel"');
    expect(bar).toMatch(/data-testid="editor-tool-done" onClick=\{apply\}>\s*<Check className="h-4 w-4" aria-hidden \/>\s*Apply/);
    expect(store).toContain("rewind: (doc: ProjectDoc) => void;");
  });
  test("Replace and Overlay open the library for that, and say so in its title", () => {
    expect(screen).toContain('onReplace={() => setLibrary("replace")}');
    expect(screen).toContain('onOverlay={() => setLibrary("overlay")}');
    expect(left).toContain('replace: "Replace the clip with", overlay: "Lay over the picture"');
  });
  test("Centre keeps the playhead in the middle, remembered on the device; a swipe moves the time under it", () => {
    expect(time).toContain('const CENTRE_KEY = "outlly.editor.centre";');
    expect(time).toContain('data-testid="editor-centre"');
    expect(time).toContain("aria-pressed={fixed}");
    // The lanes end with the project in Centre, and a swipe that is over settles back under the playhead.
    expect(time).toContain("const contentW = fixed ? Math.max(1, (dur / US) * pps) :");
    expect(time).toContain("idle.current = setTimeout(endScroll, 160);");
  });
  test("the picture and the timeline share the height by a line that drags, takes the arrows and resets on double-click", () => {
    expect(screen).toContain('role="separator"');
    expect(screen).toContain('data-testid="editor-resize"');
    expect(screen).toContain("onDoubleClick={() => keepSplit(null)}");
    expect(screen).toContain("style={splitStyle}");
  });
  test("the menu: project settings, a copy that opens, and the project's facts", () => {
    expect(screen).toContain('label: "Project settings"');
    expect(screen).toContain('label: copying ? "Making a copy" : "Duplicate project"');
    expect(screen).toContain('{ id: "info", label: "Project info", icon: Info, onSelect: () => setInfo(true) }');
    expect(screen).toContain("router.push(`/editor/${encodeURIComponent(r.project.id)}`);");
  });
  test("the library can record with the camera on a phone, uploaded like any other file", () => {
    expect(fp).toContain('capture="environment"');
    expect(fp).toContain('data-testid="editor-library-camera"');
    expect(fp).toContain("Use the camera");
  });
  test("a freeze frame reads the signed link, not the preview path a canvas can't read", () => {
    const grab = read("lib/client/frame-grab.ts");
    expect(grab).toContain('import { directSrc } from "./media-src";');
    expect(grab).toContain("v.src = await directSrc(url);");
    expect(grab).toContain('v.crossOrigin = "anonymous";');
  });
});
