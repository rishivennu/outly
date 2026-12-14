import type { UploadState } from "../types";

/** R1364: what Step 1's upload card shows, read off the real upload state only. Pure, so the rules are tested. */

/**
 * R1484: one container, one view at a time. Empty: the drop zone is the whole card. With a video: the same card is
 * the picked file (preview and progress), and a drop on the page replaces it. Never the drop zone and the file together.
 */
export type CardLayout = "drop" | "file";
export const cardLayout = (hasMedia: boolean): CardLayout => (hasMedia ? "file" : "drop");

/**
 * What a drop or a pick does. "pick" starts the first upload (several go to the batch planner) through the drop zone;
 * with a video in, the file card takes the drop: "replace" asks before swapping the video; "locked" while bytes are
 * moving, the same rule as the Replace button (paused may replace).
 */
export type ZoneMode = "pick" | "replace" | "locked";
export function zoneMode(hasMedia: boolean, upload: UploadState["kind"]): ZoneMode {
  if (!hasMedia) return "pick";
  return upload === "uploading" ? "locked" : "replace";
}

export function zoneCopy(mode: ZoneMode, over: boolean): { heading: string; sub: string | null } {
  if (mode === "locked") return { heading: "Your video is uploading", sub: "To use a different video, pause or stop this upload first." };
  if (over) return { heading: mode === "replace" ? "Let go to replace your video" : "Let go to upload", sub: null };
  if (mode === "replace") return { heading: "Drag & drop a new video here", sub: "It replaces your current video once you confirm." };
  return { heading: "Drag & drop your video here", sub: null };
}

export type Shape = "Vertical" | "Square" | "Horizontal";
/** The video's own shape and ratio, so the preview is never stretched or cropped. Null when the size isn't known yet. */
export function videoShape(width: number | null | undefined, height: number | null | undefined): { shape: Shape; ratio: string } | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  return { shape: height > width ? "Vertical" : height === width ? "Square" : "Horizontal", ratio: `${width} / ${height}` };
}

/** The file panel's headline. "Upload complete" only once the server has confirmed the file (kind "done"). */
export function fileHeadline(upload: UploadState, label: string): string {
  return upload.kind === "done" ? "Upload complete" : label;
}
