/**
 * R1579 (Phase 2 of the Editor brief): the phone tools. A row of tools for what is selected (CapCut's bottom bar) whose
 * settings open under the picture, several library files added in one go (or straight from the device), a video's
 * sound taken onto its own audio clip, two fingers that zoom the timeline and move, resize and turn a clip in the
 * picture, a knob that turns it with one pointer, full screen, and a colour for each kind of clip.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import * as core from "../lib/editor/doc-core";
import * as fr from "../lib/editor/frame-core";
import * as tl from "../lib/editor/timeline-core";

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

describe("R1579 several files at once", () => {
  test("at the playhead: the first lands there and each next one right after it, on the same track, in the order picked", () => {
    const d0 = core.newDoc("9:16", 30);
    const r = tl.addFileClips(d0, [video("a", 2), photo("b"), video("c", 1.5)], { at: 3 * US });
    const d = ok(r);
    const [a, b, c] = ids(r) as [string, string, string];
    expect(ids(r)).toHaveLength(3);
    expect(clip(d, a).start).toBe(3 * US);
    expect(clip(d, b).start).toBe(clip(d, a).start + clip(d, a).dur);
    expect(clip(d, b).dur).toBe(core.PHOTO_US);
    expect(clip(d, c).start).toBe(clip(d, b).start + clip(d, b).dur);
    expect(new Set([a, b, c].map((id) => trackOf(d, id).id)).size).toBe(1);
    expect(clip(d, b).kind).toBe("image");
  });

  test("to the end: after the last clip of the first track of their kind", () => {
    const d1 = ok(tl.addFileClip(core.newDoc("9:16", 30), video("m1", 4)));
    const r = tl.addFileClips(d1, [video("x", 1), video("y", 1)]);
    const d = ok(r);
    const [x, y] = ids(r) as [string, string];
    expect(clip(d, x).start).toBe(4 * US);
    expect(clip(d, y).start).toBe(5 * US);
  });

  test("where the playhead is taken, the pick goes to a track with room and stays together there", () => {
    const d1 = ok(tl.addFileClip(core.newDoc("9:16", 30), video("m1", 10)));
    const r = tl.addFileClips(d1, [video("x", 1), video("y", 1)], { at: 2 * US });
    const d = ok(r);
    const [x, y] = ids(r) as [string, string];
    const m1 = tl.allClips(d1)[0]!.id;
    expect(trackOf(d, x).id).not.toBe(trackOf(d, m1).id);
    expect(trackOf(d, y).id).toBe(trackOf(d, x).id);
    expect(clip(d, y).start).toBe(3 * US);
  });

  test("only a video's sound with as audio; nothing picked is refused", () => {
    const r = tl.addFileClips(core.newDoc("9:16", 30), [video("x", 2), video("y", 2)], { at: 0, as: "audio" });
    const d = ok(r);
    for (const id of ids(r)) expect(clip(d, id).kind).toBe("audio");
    expect(err(tl.addFileClips(core.newDoc("9:16", 30), []))).toBe("Pick a file first.");
  });

  test("the whole pick is one change, so it is one undo step", () => {
    const d0 = core.newDoc("9:16", 30);
    const r = tl.addFileClips(d0, [video("a", 1), video("b", 1), video("c", 1)], { at: 0 });
    expect(r.ok).toBe(true);
    expect(tl.allClips(d0)).toHaveLength(0);
    expect(tl.allClips(ok(r))).toHaveLength(3);
  });
});

describe("R1579 separate a video's sound", () => {
  const base = () => {
    let d = ok(tl.addFileClip(core.newDoc("9:16", 30), video("m1", 10)));
    const id = tl.allClips(d)[0]!.id;
    d = ok(tl.trimStart(d, id, 2 * US));
    d = ok(tl.updateClip(d, id, { volume: 0.8, fadeIn: US / 2, fadeOut: US / 4, enhance: true }));
    d = ok(tl.setSpeed(d, id, 2));
    return { d, id };
  };

  test("an audio clip under it, as long, from the same part of the file at the same speed, level, fades and clean-up", () => {
    const { d, id } = base();
    const v = clip(d, id);
    const r = tl.extractAudio(d, id);
    const out = ok(r);
    const a = clip(out, ids(r)[0]!);
    expect(a.kind).toBe("audio");
    expect(a.mediaId).toBe("m1");
    expect(trackOf(out, a.id).kind).toBe("audio");
    expect([a.start, a.dur, a.in, a.speed]).toEqual([v.start, v.dur, v.in, v.speed]);
    expect([a.volume, a.fadeIn, a.fadeOut, a.enhance]).toEqual([0.8, US / 2, US / 4, true]);
    // The video goes quiet, so nothing is heard twice; its picture is untouched.
    const after = clip(out, id);
    expect(after.volume).toBe(0);
    expect([after.start, after.dur, after.in, after.speed]).toEqual([v.start, v.dur, v.in, v.speed]);
  });

  test("a silent video, a photo, a text, a missing clip and a locked track are refused", () => {
    const { d, id } = base();
    const once = ok(tl.extractAudio(d, id));
    expect(err(tl.extractAudio(once, id))).toContain("already silent");
    const p = tl.addFileClip(d, photo("p1"), { at: 20 * US });
    expect(err(tl.extractAudio(ok(p), ids(p)[0]!))).toBe("Only a video has sound to take out.");
    const t = tl.addTextClip(d, { text: "Hi" }, { at: 0 });
    expect(err(tl.extractAudio(ok(t), ids(t)[0]!))).toBe("Only a video has sound to take out.");
    expect(err(tl.extractAudio(d, "nope"))).not.toBe("");
    const locked = ok(tl.setTrack(d, trackOf(d, id).id, { locked: true }));
    expect(err(tl.extractAudio(locked, id))).toBe(tl.LOCKED);
  });
});

describe("R1579 the turn handle", () => {
  const W = 1080;
  const H = 1920;
  test("above the middle of the top edge, turned with the clip", () => {
    const l = { cx: 540, cy: 960, h: 400, rotation: 0 };
    expect(fr.turnHandle(l, 30, W, H)).toEqual({ x: 540, y: 960 - 200 - 30, ex: 540, ey: 760 });
    const t = fr.turnHandle({ ...l, rotation: 90 }, 30, W, H);
    expect(t.x).toBeCloseTo(540 + 230, 6);
    expect(t.y).toBeCloseTo(960, 6);
  });
  test("inside the edge when outside would be off the picture (a clip that fills the frame)", () => {
    const t = fr.turnHandle({ cx: 540, cy: 960, h: 1920, rotation: 0 }, 30, W, H);
    expect(t).toEqual({ x: 540, y: 30, ex: 540, ey: 0 });
  });
});

describe("R1579 the phone tool bar and its panels", () => {
  const bar = read("components/editor/ContextBar.tsx");
  const screen = read("components/editor/ProjectScreen.tsx");
  const insp = read("components/editor/Inspector.tsx");
  test("a toolbar with the arrows, a tool for each kind, the most used first", () => {
    expect(bar).toContain('role="toolbar"');
    expect(bar).toContain('if (!/^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) return;');
    // R1580 added Freeze and Replace to a video, and Reduce noise to a sound (tests/round-1580-editor-2b.test.ts).
    expect(bar).toContain('items: [split, trim, speed, volume, apart, freeze, fades, crop, place, adjust, swap, join, dup, del]');
    expect(bar).toContain('items: [volume, fades, speed, noise, split, trim, dup, del]');
    expect(bar).toContain('{ id: "text-style", label: "Style", icon: PaintBucket, tool: "text-style" }');
    expect(bar).toContain('label: "Separate audio"');
    // Buttons are at least 52 by 62 px, and say what they do in words, not by colour.
    expect(bar).toContain("min-h-[52px] min-w-[62px]");
    expect(bar).toContain('<span className="whitespace-nowrap">{it.label}</span>');
  });
  test("a tool's settings take the timeline's room under the picture; Done, a panel button or a new selection closes them", () => {
    expect(screen).toContain('{side === "timeline" && (\n          <ContextBar');
    expect(screen).toContain('{tool && <ToolPanel tool={tool} onDone={() => setTool(null)} className={cn(CARD, "min-h-0 flex-1 max-lg:p-2 lg:hidden")} />}');
    expect(screen).toContain('(side !== "timeline" || tool) && "max-lg:hidden"');
    expect(screen).toContain("setTool(null);\n    setSide(s);");
    expect(bar).toContain("if (tool && !tools.split(\",\").includes(tool)) onTool(null);");
    // The keyboard is up: the bar steps out like the panel bar.
    expect(screen).toContain('className="-my-1 lg:hidden [html[data-kb=open]_&]:hidden"');
  });
  test("the inspector shows one part on its own for a tool, and all of them otherwise", () => {
    expect(insp).toContain("export function ClipTool({ part }: { part: ClipPart })");
    expect(insp).toContain('const show = (p: ClipPart) => !only || only === p;');
    expect(insp).toContain('{sound && !only && (\n        <Section title="Speed and sound" testid="editor-sound">');
    // R1580: the font, the size and the colour are tools of their own too.
    expect(read("components/editor/panels.tsx")).toContain('export type TextOnly = "words" | "font" | "size" | "color" | "style" | "motion";');
    expect(read("components/editor/panels.tsx")).toContain("export function TextPanel({ clip, only }: { clip: Clip; only?: TextOnly })");
  });
});

describe("R1579 the media library window", () => {
  const fp = read("components/editor/FilePicker.tsx");
  const left = read("components/editor/LeftPanel.tsx");
  test("ticks several in order, then adds them at the playhead or at the end, in one step", () => {
    expect(fp).toContain("aria-pressed={multi ? n > 0 : undefined}");
    expect(fp).toContain('onClick={() => onPickMany!(chosen, "playhead")}');
    expect(fp).toContain('onClick={() => onPickMany!(chosen, "end")}');
    expect(left).toContain('onPickMany={picking === "media" ? fromLibraryMany : undefined} upload');
    expect(left).toContain('ed.apply(addFileClips(ed.peek(), got, { at: where === "playhead" ? ed.clock.t : undefined })');
  });
  test("each card says the kind, the length, the size in pixels and in bytes", () => {
    expect(fp).toContain('const res = f.width && f.height ? `${f.width} x ${f.height}` : "";');
  });
  test("uploads from the device one at a time, with the length, size and poster sent as Create does", () => {
    expect(fp).toContain("if (looksLikePhoto(a.file)) photos.current = photos.current.then(() => send(a.key, a.file, from));");
    expect(fp).not.toContain("queue.current.shift()");
    // An upload only ticks or picks itself in the opening of the window it started in, and its key has its own counter.
    expect(fp).toContain("if (!openRef.current || session.current !== from) toast(");
    expect(fp).toContain("key: `u${++upSeq.current}-${file.name}`");
    expect(fp).toContain("api(`/api/media/${media.id}`, { method: \"PATCH\", json: facts })");
    expect(fp).toContain("api(`/api/media/${media.id}/thumbnail`, { method: \"PUT\", body: poster, headers: { \"content-type\": \"image/jpeg\" } })");
    expect(fp).toContain('const r = await uploadPhoto(file, "story", ctrl.signal);');
    // A photo never gets cropped on the way up: "story" keeps the whole picture.
    expect(read("lib/client/image.ts")).toContain('if (fit === "story" || !w || !h) return { x: 0, y: 0, w, h };');
  });
});

describe("R1579 gestures, full screen and colours", () => {
  const timeline = read("components/editor/Timeline.tsx");
  const preview = read("components/editor/Preview.tsx");
  const parts = read("components/editor/TimelineParts.tsx");
  test("two fingers zoom the timeline (touch events, so the browser can't cancel them), never mid-drag", () => {
    expect(timeline).toContain('sc.addEventListener("touchmove", tMove, { passive: false });');
    expect(timeline).toContain("if (e.touches.length !== 2 || drag.current) return;");
    expect(timeline).toContain("anchor.current = { sec, off };");
  });
  test("the picture: the knob turns, two fingers move, resize and turn, and it sticks to 45 degrees", () => {
    expect(preview).toContain("const turn = player.turnHit(p.x, p.y, (touch ? 22 : 12) * p.px, TURN_GAP * p.px);");
    expect(preview).toContain("const corner = turn ? null : player.cornerHit(");
    expect(preview).toContain("stick45(wrapDeg(d.rotation + swept), e.altKey ? 0 : 4)");
    expect(preview).toContain('ed.apply(next, "Move, resize and turn", { merge: `pinch:${pz.id}`, hold: true, quiet: true });');
    expect(preview).toContain("e.currentTarget.setPointerCapture(e.pointerId);\n      if (fingers.current.size >= 2) {");
  });
  test("full screen is the browser's own, or the whole page where there is none, inside the safe area", () => {
    expect(preview).toContain("await el.requestFullscreen();");
    expect(preview).toContain('fake && "fixed inset-0 z-[80] rounded-none pb-[max(12px,var(--sa-b))] pl-[max(12px,var(--sa-l))] pr-[max(12px,var(--sa-r))] pt-[max(12px,var(--sa-t))]"');
    expect(preview).toContain('data-testid="editor-fullscreen"');
  });
  test("each kind of clip has its own colour, on the clip and on its track's head", () => {
    const tone = parts.slice(parts.indexOf("const TONE"), parts.indexOf("export const ClipView"));
    const fills = ["video", "image", "audio", "text"].map((k) => new RegExp(`${k}: "([^"]+)"`).exec(tone)?.[1]);
    expect(new Set(fills).size).toBe(4);
    expect(parts).toContain('<span aria-hidden data-band className={cn("pointer-events-none absolute inset-x-0 bottom-0 h-[3px]", KIND_BAND[clip.kind])} />');
    expect(parts).toContain('<span aria-hidden className={cn("absolute inset-y-1.5 left-0 w-[3px] rounded-full", KIND_BAND[track.kind])} />');
  });
});
