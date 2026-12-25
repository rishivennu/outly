"use client";
import { uploadPhoto } from "@/lib/client/image";
import { grabFrame } from "@/lib/client/frame-grab";
import { US } from "@/lib/editor/doc-core";
import { FREEZE_US, findClip, freezeFrame } from "@/lib/editor/timeline-core";
import { mediaPreviewBase } from "@/lib/media/preview-core";
import type { Ed } from "./store";
import { clipName } from "./TimelineParts";
import { secs } from "./view-core";

/**
 * R1580: Freeze frame. The video's frame at the playhead is read in the browser, kept in the library as a photo
 * (so the export and every device have the same picture), and held for FREEZE_US at that moment on the timeline.
 * True once it is on the timeline.
 */
export async function freezeAtPlayhead(ed: Ed, id: string): Promise<boolean> {
  const f = findClip(ed.peek(), id);
  const c = f?.clip;
  const mediaId = c?.kind === "video" ? c.mediaId : null;
  if (!f || !c || !mediaId) return false;
  const t = ed.clock.t;
  if (t < c.start || t > c.start + c.dur) {
    ed.notify("Move the playhead over this video first, to the moment to hold.", "info");
    return false;
  }
  if (f.track.locked) {
    ed.notify("That track is locked. Unlock it to change its clips.", "error");
    return false;
  }
  ed.clock.pause();
  const file = ed.files.get(mediaId);
  const source = ((c.in ?? 0) + (t - c.start) * (c.speed ?? 1)) / US;
  try {
    const shot = await grabFrame(file?.url ?? mediaPreviewBase(mediaId), source, `${clipName(c, file).slice(0, 120)} at ${secs(t - c.start)} s.jpg`);
    const r = await uploadPhoto(shot, "story");
    URL.revokeObjectURL(r.preview);
    ed.addFile({ id: r.media.id, name: r.media.filename || shot.name, kind: "image", duration: null, width: r.width, height: r.height, url: mediaPreviewBase(r.media.id), thumbnailUrl: r.media.thumbnailUrl ?? null });
    const ok = ed.apply(freezeFrame(ed.peek(), id, t, r.media.id), "Freeze frame", { select: true });
    if (ok) ed.notify(`The frame holds for ${secs(FREEZE_US)} seconds. Drag its end, or use Duration, to change that.`, "ok");
    return ok;
  } catch (e) {
    ed.notify(e instanceof Error && e.message ? e.message : "Couldn't take that frame. Try again.", "error");
    return false;
  }
}
