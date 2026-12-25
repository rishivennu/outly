/**
 * R1580: one frame of a video as a JPEG, read in the browser, for a freeze frame. The video is opened on its own (not
 * the preview's element, which keeps playing its part), sent to the moment, and drawn once. The longest side is kept
 * at most FRAME_MAX_EDGE, never made larger than the file. A preview path is swapped for its signed link first
 * (directSrc): a CORS request that follows a redirect to the bucket is refused, and a canvas needs CORS to be read.
 */
import { directSrc } from "./media-src";

export const FRAME_MAX_EDGE = 1920;

/** The size to draw a frame at: the file's own, shrunk so the longest side is at most `max`. */
export function frameSize(w: number, h: number, max = FRAME_MAX_EDGE): { w: number; h: number } {
  const k = Math.min(1, max / Math.max(1, w, h));
  return { w: Math.max(2, Math.round(w * k)), h: Math.max(2, Math.round(h * k)) };
}

/** The moment to read: inside the file, a little short of its very end (the last frame is not always there to draw). */
export function frameTime(atSec: number, durSec: number | null): number {
  const t = Math.max(0, atSec);
  if (!durSec || !Number.isFinite(durSec) || durSec <= 0) return t;
  return Math.min(t, Math.max(0, durSec - 0.05));
}

const OPEN_MS = 20_000;

function wait(v: HTMLVideoElement, ev: "loadeddata" | "seeked", tooLong: string): Promise<void> {
  return new Promise((ok, bad) => {
    const end = (err?: Error) => {
      clearTimeout(timer);
      v.removeEventListener(ev, onOk);
      v.removeEventListener("error", onErr);
      if (err) bad(err);
      else ok();
    };
    const onOk = () => end();
    const onErr = () => end(new Error("Couldn't open the video to take the frame. Check your connection and try again."));
    const timer = setTimeout(() => end(new Error(tooLong)), OPEN_MS);
    v.addEventListener(ev, onOk);
    v.addEventListener("error", onErr);
  });
}

/** Waits for the frame at the new time to be on the element (a browser may report the seek a moment before). */
function painted(v: HTMLVideoElement): Promise<void> {
  return new Promise((ok) => {
    const timer = setTimeout(ok, 250);
    const rv = (v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback;
    if (typeof rv === "function")
      rv.call(v, () => {
        clearTimeout(timer);
        ok();
      });
  });
}

export async function grabFrame(url: string, atSec: number, name: string): Promise<File> {
  const v = document.createElement("video");
  v.crossOrigin = "anonymous";
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  try {
    const opened = wait(v, "loadeddata", "The video took too long to open. Try again.");
    v.src = await directSrc(url);
    await opened;
    const t = frameTime(atSec, v.duration);
    if (Math.abs(v.currentTime - t) > 0.001) {
      const there = wait(v, "seeked", "The video took too long to reach that moment. Try again.");
      v.currentTime = t;
      await there;
    }
    await painted(v);
    if (!v.videoWidth || !v.videoHeight) throw new Error("That video has no picture to take a frame from.");
    const { w, h } = frameSize(v.videoWidth, v.videoHeight);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d");
    if (!g) throw new Error("This browser couldn't draw the frame. Try another browser.");
    g.imageSmoothingQuality = "high";
    g.drawImage(v, 0, 0, w, h);
    let blob: Blob | null;
    try {
      blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/jpeg", 0.92));
    } catch {
      throw new Error("This video can't be read here, so its frame can't be taken.");
    }
    if (!blob) throw new Error("Couldn't take that frame. Try again.");
    return new File([blob], name, { type: "image/jpeg" });
  } finally {
    v.removeAttribute("src");
    v.load();
  }
}
