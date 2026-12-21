// R1558: pure rules for server thumbnails (no server imports, so tests can pin them).
import { INPUT_FORMAT, isUrl, protocolsFor } from "../clipper/render-core";

/** Waits before retry 1, 2 and 3 of a failed server thumbnail; after the last one the job gives up. */
export const THUMB_RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000] as const;
/** How long the signed source link lives: the probe and the frame each time out well inside it. */
export const THUMB_SOURCE_TTL_S = 300;
export const THUMB_TIMEOUT_MS = 60_000;
export const PROBE_TIMEOUT_MS = 30_000;
/** The backfill looks at videos this young, a few per housekeeping run. */
export const BACKFILL_WINDOW_MS = 60 * 86_400_000;
export const BACKFILL_PER_RUN = 2;
export const BACKFILL_CURSOR_KEY = "thumb-backfill:cursor";

/** The wait before retry `attempt + 1`, or null when the job has used its retries. */
export const thumbRetryDelay = (attempt: number): number | null => (attempt >= 0 && attempt < THUMB_RETRY_DELAYS_MS.length ? THUMB_RETRY_DELAYS_MS[attempt] : null);

/** Marks a video the server gave up on, so the backfill skips it (the browser can still recover it). */
export const thumbFailKey = (mediaId: string) => `thumb-failed:${mediaId}`;

/** About 1 s in, or a third of the way for a very short video (as the clipper does). */
export const serverThumbAt = (duration: number | null | undefined) => {
  const d = Number(duration);
  if (!Number.isFinite(d) || d <= 0) return 1;
  return d >= 3 ? 1 : Math.round((d / 3) * 1000) / 1000;
};

/** A signed link only gets the network protocols and a bounded read wait; a path only `file` (render-core rules). */
const net = (input: string) => (isUrl(input) ? ["-rw_timeout", "30000000"] : []);

/** One JPEG frame on stdout, 720 px wide (as the local-disk thumbnail always was). */
export function serverThumbArgs(input: string, atSec: number): string[] {
  return ["-hide_banner", "-nostdin", "-loglevel", "error", ...net(input), "-ss", String(atSec), "-protocol_whitelist", protocolsFor(input), "-f", INPUT_FORMAT, "-i", input, "-frames:v", "1", "-vf", "scale=720:-2", "-q:v", "3", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"];
}

export function serverProbeArgs(input: string): string[] {
  return ["-v", "error", "-protocol_whitelist", protocolsFor(input), "-f", INPUT_FORMAT, ...net(input), "-select_streams", "v:0", "-show_entries", "stream=width,height,codec_name:format=duration", "-of", "json", input];
}

export const isJpeg = (b: Uint8Array | null | undefined) => !!b && b.length > 100 && b[0] === 0xff && b[1] === 0xd8;

/**
 * The key a new thumbnail is stored at. The preview path's `v=` tag is a hash of the key (preview-core keyTag), so a
 * replaced thumbnail gets a new key and every card's image URL changes with it.
 */
export function nextThumbKey(userId: string, mediaId: string, prev: string | null | undefined, now = Date.now()): string {
  const base = `thumbs/${userId}/${mediaId}.jpg`;
  return prev ? `thumbs/${userId}/${mediaId}-${now.toString(36)}.jpg` : base;
}

/** A previous thumbnail this media alone owns (safe to remove once replaced). */
export const ownThumbKey = (userId: string, mediaId: string, key: string | null | undefined) =>
  !!key && (key === `thumbs/${userId}/${mediaId}.jpg` || (key.startsWith(`thumbs/${userId}/${mediaId}-`) && key.endsWith(".jpg")));

/** A log line never carries a signed link or a path. */
export const scrubLog = (s: string) => s.replace(/https?:\/\/\S+/gi, "<url>").replace(/[A-Za-z]:[\\/][^\s'"]+|\/[^\s'"]*\/[^\s'"]+/g, "<path>").replace(/\s+/g, " ").trim().slice(0, 200);

/** Videos the server should make a picture for: a stored video, not trashed, original still there. */
export function wantsServerThumb(m: { mimeType: string; storageKey: string; thumbnailKey: string | null; deletedAt?: Date | null; originalGoneAt?: Date | null; status: string }) {
  return m.mimeType.startsWith("video/") && !m.thumbnailKey && !m.deletedAt && !m.originalGoneAt && !m.storageKey.startsWith("sample/") && m.status !== "uploading" && m.status !== "failed";
}
