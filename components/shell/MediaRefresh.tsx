"use client";
import { useEffect } from "react";
import { isPreviewPath, shouldReload } from "@/lib/client/media-src";

/**
 * R1387: a video plays from a preview path whose redirect lands on a signed link that lapses after
 * MEDIA_PREVIEW_TTL_SEC, so a seek or a buffer refill after that fails. Loading the element again asks the path for
 * a fresh link; playback carries on from the same moment. Pictures are read once when shown and need nothing.
 */
export function MediaRefresh() {
  useEffect(() => {
    const last = new WeakMap<HTMLMediaElement, number>();
    const onError = (e: Event) => {
      const t = e.target;
      const v = t instanceof HTMLSourceElement ? t.parentElement : t;
      if (!(v instanceof HTMLMediaElement)) return;
      const src = (t instanceof HTMLSourceElement ? t.getAttribute("src") : v.getAttribute("src")) ?? v.currentSrc;
      const now = Date.now();
      if (!isPreviewPath(src, window.location.origin) || !shouldReload(last.get(v), now)) return;
      last.set(v, now);
      const at = v.currentTime;
      const playing = !v.paused;
      v.addEventListener(
        "loadedmetadata",
        () => {
          if (at > 0) v.currentTime = at;
          if (playing) void v.play().catch(() => {});
        },
        { once: true },
      );
      v.load();
    };
    // `error` does not bubble; the capture phase sees it for every media element on the page.
    document.addEventListener("error", onError, true);
    return () => document.removeEventListener("error", onError, true);
  }, []);
  return null;
}
