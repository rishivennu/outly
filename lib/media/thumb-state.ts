// R1558: why a card shows the picture it does. Pure, so the Calendar, Content, the Media Library, the Vault and the
// editor all read a media row the same way (components/shared/Thumb.tsx `reason`).

export type ThumbState = "ready" | "processing" | "missing" | "failed" | "removed" | "document";
export type ThumbReason = Exclude<ThumbState, "ready">;

export type ThumbInput = {
  thumbnailUrl?: string | null;
  status?: string | null;
  /** The row's date, or MediaView's `originalGone` flag. */
  originalGoneAt?: Date | string | null;
  originalGone?: boolean | null;
  kind?: string | null;
  mimeType?: string | null;
};

const gone = (m: ThumbInput) => !!m.originalGone || !!m.originalGoneAt;

export function thumbState(m: ThumbInput | null | undefined): ThumbState {
  if (!m) return "missing";
  if (m.thumbnailUrl) return "ready";
  if (m.status === "uploading" || m.status === "processing") return "processing";
  if (m.status === "failed") return "failed";
  if (gone(m)) return "removed";
  if (m.kind === "document" || m.mimeType === "application/pdf") return "document";
  return "missing";
}

/** The reason Thumb shows when there is no picture; undefined when there is one. */
export const thumbReason = (m: ThumbInput | null | undefined): ThumbReason | undefined => {
  const s = thumbState(m);
  return s === "ready" ? undefined : s;
};

export const THUMB_LABELS: Record<ThumbReason, string> = {
  processing: "Preparing preview",
  missing: "No preview yet",
  failed: "Preview unavailable",
  removed: "Original removed",
  document: "Document",
};

/** A ready video with no picture whose original is still stored: the browser can take a frame from it. */
export function canRecoverThumb(m: (ThumbInput & { id?: string | null }) | null | undefined): boolean {
  if (!m?.id || m.thumbnailUrl || gone(m)) return false;
  const video = m.kind ? m.kind === "video" : !!m.mimeType?.startsWith("video/");
  return video && (m.status === "ready" || m.status === "uploaded" || m.status == null);
}
