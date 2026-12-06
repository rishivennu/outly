"use client";
import { directSrc } from "@/lib/client/media-src";

/** Reads real metadata and a poster frame from a local file, entirely in the browser. */
export function readVideo(url: string): Promise<{ duration: number; width: number; height: number; poster: Blob | null }> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.src = url;
    const fail = () => reject(new Error("unreadable"));
    const timer = setTimeout(fail, 15_000);
    v.onerror = () => {
      clearTimeout(timer);
      clearTimeout(giveUp);
      clearTimeout(look);
      fail();
    };
    v.onloadedmetadata = () => {
      v.currentTime = Math.min(1.2, (v.duration || 3) / 3);
    };
    // R1366: `seeked` can come before the browser has a frame it can paint (seen with a 1080p file: a solid black
    // poster of a frame that was not black). A black grab is looked at again a few times, then once more from a later
    // moment (a video that opens on black), and only then kept as it is.
    let tries = 0;
    let moved = false;
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    let look: ReturnType<typeof setTimeout> | undefined;
    // One look at a time: "seeking" waits for a seek to land, "looking" is grabbing, "done" has its poster.
    let phase: "seeking" | "looking" | "done" = "seeking";
    v.onseeked = () => {
      // Some browsers send a second `seeked` for one seek; it must not start a second run of looks.
      if (phase !== "seeking") return;
      phase = "looking";
      clearTimeout(timer);
      clearTimeout(giveUp);
      const meta = { duration: v.duration, width: v.videoWidth, height: v.videoHeight };
      try {
        const scale = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
        const c = document.createElement("canvas");
        c.width = Math.round(v.videoWidth * scale);
        c.height = Math.round(v.videoHeight * scale);
        const ctx = c.getContext("2d")!;
        const keep = () => {
          if (phase === "done") return;
          phase = "done";
          clearTimeout(giveUp);
          clearTimeout(look);
          c.toBlob((b) => resolve({ ...meta, poster: b }), "image/jpeg", 0.82);
        };
        const grab = () => {
          if (phase !== "looking") return;
          try {
            ctx.drawImage(v, 0, 0, c.width, c.height);
            if (!blankFrame(ctx.getImageData(0, 0, c.width, c.height).data)) return keep();
            if (tries++ < POSTER_LOOKS) return void (look = setTimeout(grab, 120));
            const later = laterPosterTime(v.duration, v.currentTime);
            if (moved || later === null) return keep();
            moved = true;
            tries = 0;
            phase = "seeking";
            giveUp = setTimeout(keep, 4000);
            v.currentTime = later;
          } catch {
            phase = "done";
            resolve({ ...meta, poster: null });
          }
        };
        grab();
      } catch {
        resolve({ ...meta, poster: null });
      }
    };
  });
}

/** How many times a black grab is looked at again, 120 ms apart, before moving on. */
export const POSTER_LOOKS = 5;

/** True when the picture (RGBA bytes) is black everywhere: nothing was painted, or the frame itself is black. */
export function blankFrame(rgba: ArrayLike<number>): boolean {
  // Every 13th pixel: enough to meet thin text on a dark slide, and never in step with the rows.
  for (let i = 0; i + 2 < rgba.length; i += 52) if (rgba[i] > 16 || rgba[i + 1] > 16 || rgba[i + 2] > 16) return false;
  return true;
}

/** A later moment to take the poster from when the first one is black; null when the video has no later moment worth trying. */
export function laterPosterTime(duration: number, now: number): number | null {
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const t = Math.min(duration / 2, 8);
  return t > now + 0.5 ? Math.round(t * 100) / 100 : null;
}

/**
 * 1160: a handful of frames spread across a local video, as base64 JPEGs (no data: prefix) for the assistant to
 * watch. Read in the browser from the file, so it does not wait on the upload and nothing is downloaded again.
 * 512px on the long side at quality 0.7 is 30 to 90 KB a frame. Frames that fail to seek are left out; an
 * unreadable video gives none. Stops early on `signal`.
 */
export async function readFrames(url: string, count = 4, signal?: AbortSignal): Promise<{ frames: string[]; duration: number }> {
  const src = await directSrc(url, signal); // R1387: a canvas needs the signed link itself, not the preview path
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  v.crossOrigin = "anonymous";
  const once = (ev: "loadedmetadata" | "seeked", ms: number) =>
    new Promise<boolean>((resolve) => {
      const t = setTimeout(() => done(false), ms);
      const done = (ok: boolean) => {
        clearTimeout(t);
        v.removeEventListener(ev, onOk);
        v.removeEventListener("error", onErr);
        resolve(ok);
      };
      const onOk = () => done(true);
      const onErr = () => done(false);
      v.addEventListener(ev, onOk, { once: true });
      v.addEventListener("error", onErr, { once: true });
    });
  const meta = once("loadedmetadata", 15_000);
  v.src = src;
  if (!(await meta) || !Number.isFinite(v.duration) || v.duration <= 0) return { frames: [], duration: 0 };
  const d = v.duration;
  const n = d < 2 ? 1 : d < 6 ? Math.min(count, 2) : count;
  const times = Array.from({ length: n }, (_, i) => Math.min(Math.max(0.2, (d * (i + 0.5)) / n), Math.max(0.2, d - 0.2)));
  const scale = Math.min(1, 512 / Math.max(v.videoWidth, v.videoHeight, 1));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(v.videoWidth * scale));
  c.height = Math.max(1, Math.round(v.videoHeight * scale));
  const ctx = c.getContext("2d");
  const frames: string[] = [];
  for (const t of times) {
    if (signal?.aborted || !ctx) break;
    const seeked = once("seeked", 6000);
    v.currentTime = t;
    if (!(await seeked)) continue;
    try {
      ctx.drawImage(v, 0, 0, c.width, c.height);
      const data = c.toDataURL("image/jpeg", 0.7).split(",")[1];
      if (data) frames.push(data);
    } catch {
      // a frame the browser would not paint (tainted or not yet decodable): skip it
    }
  }
  v.removeAttribute("src");
  v.load();
  return { frames, duration: d };
}
