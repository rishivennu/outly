"use client";
import type { Clip } from "@/lib/editor/doc-core";
import { deleteClips, duplicateClips, findClip, frameOf, frameUs, pasteClips, splitAt, toggleMarker } from "@/lib/editor/timeline-core";
import type { Ed } from "./store";

/**
 * R1563: the edits that both a button and a key can ask for. Each reads the timeline as it is this instant, so a
 * key pressed right after a drag works on what the drag left.
 */

const PICK_FIRST = "Select a clip first.";

/** What a file card carries while it is dragged from the Media tab onto a track: `<file id>` or `audio:<file id>`. */
export const DRAG_MEDIA = "application/x-outlly-media";

/** What was copied: kept for this tab, so it can be pasted into another place on the timeline. */
let copied: { clips: Clip[]; tracks: string[] } | null = null;
export const hasCopied = () => !!copied?.clips.length;

/** Cuts the selected clips under the playhead in two; with nothing selected, every clip under it. */
export function splitAtPlayhead(ed: Ed) {
  ed.apply(splitAt(ed.peek(), ed.clock.t, ed.sel), "Split", { select: true });
}

export function deleteSelected(ed: Ed, ripple = false) {
  if (!ed.sel.length) return ed.notify(PICK_FIRST, "info");
  ed.apply(deleteClips(ed.peek(), ed.sel, { ripple }), ripple ? "Delete and close the gap" : "Delete");
}

export function duplicateSelected(ed: Ed) {
  if (!ed.sel.length) return ed.notify(PICK_FIRST, "info");
  ed.apply(duplicateClips(ed.peek(), ed.sel), "Duplicate", { select: true });
}

export function copySelected(ed: Ed) {
  const doc = ed.peek();
  const found = ed.sel.flatMap((id) => {
    const f = findClip(doc, id);
    return f ? [f] : [];
  });
  if (!found.length) return ed.notify(PICK_FIRST, "info");
  found.sort((a, b) => a.clip.start - b.clip.start);
  copied = { clips: found.map((f) => f.clip), tracks: found.map((f) => f.track.id) };
  ed.notify(found.length === 1 ? "Copied 1 clip." : `Copied ${found.length} clips.`, "ok");
}

export function pasteAtPlayhead(ed: Ed) {
  if (!copied?.clips.length) return ed.notify("Nothing copied yet. Select a clip and copy it first.", "info");
  ed.apply(pasteClips(ed.peek(), copied.clips, ed.clock.t, copied.tracks), "Paste", { select: true });
}

export function markerAtPlayhead(ed: Ed) {
  ed.apply(toggleMarker(ed.peek(), ed.clock.t), "Marker");
}

/** Moves the playhead by whole frames and stops playing. */
export function stepFrames(ed: Ed, frames: number) {
  const fps = ed.peek().canvas.fps;
  ed.clock.pause();
  ed.clock.seek(frameUs(frameOf(ed.clock.t, fps) + frames, fps));
}

/** J, K, L: backwards, stop, forwards; pressing J or L again goes faster (2x, 4x). */
export function shuttle(ed: Ed, key: "j" | "k" | "l") {
  const c = ed.clock;
  if (key === "k") return c.pause();
  const dir = key === "l" ? 1 : -1;
  const same = c.playing && Math.sign(c.rate) === dir;
  c.play(dir * (same ? Math.min(4, Math.abs(c.rate) * 2) : 1));
}
