"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/client/api";
import { directSrc } from "@/lib/client/media-src";
import { blankFrame, laterPosterTime } from "@/components/create/frame";
import { mediaPreviewBase } from "@/lib/media/preview-core";
import { canRecoverThumb, thumbReason, type ThumbInput, type ThumbReason } from "@/lib/media/thumb-state";
import { claimOnce, createLimiter, withBackoff } from "@/lib/media/thumb-retry";

export type RecoverableMedia = ThumbInput & { id: string };

/** R1558: page-wide, two captures at a time, each media once per tab session. */
export const RECOVER_CONCURRENCY = 2;
const limit = createLimiter(RECOVER_CONCURRENCY);
const seen = new Set<string>();
const found = new Map<string, string>();
const EVENT = "outlly:thumb-recovered";

function waitFor(v: HTMLVideoElement, ev: "loadedmetadata" | "seeked", ms: number) {
  return new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(t);
      v.removeEventListener(ev, onOk);
      v.removeEventListener("error", onErr);
      resolve(ok);
    };
    const onOk = () => done(true);
    const onErr = () => done(false);
    const t = setTimeout(() => done(false), ms);
    v.addEventListener(ev, onOk, { once: true });
    v.addEventListener("error", onErr, { once: true });
  });
}

/** One JPEG frame of a stored video, read in the browser (metadata and one seek, never the whole file). */
export async function captureFrame(src: string): Promise<Blob | null> {
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "metadata";
  v.crossOrigin = "anonymous"; // a canvas needs CORS, or toBlob refuses a tainted picture
  try {
    const meta = waitFor(v, "loadedmetadata", 15_000);
    v.src = src;
    if (!(await meta) || !v.videoWidth || !v.videoHeight) return null;
    const scale = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(v.videoWidth * scale));
    c.height = Math.max(1, Math.round(v.videoHeight * scale));
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 3;
    const grabAt = async (t: number) => {
      const seeked = waitFor(v, "seeked", 8_000);
      v.currentTime = t;
      if (!(await seeked)) return false;
      await new Promise((r) => setTimeout(r, 120)); // a frame that can be painted (components/create/frame.ts readVideo)
      ctx.drawImage(v, 0, 0, c.width, c.height);
      return !blankFrame(ctx.getImageData(0, 0, c.width, c.height).data);
    };
    const first = Math.min(1.2, d / 3);
    if (!(await grabAt(first))) {
      const later = laterPosterTime(d, first);
      if (later !== null) await grabAt(later);
    }
    return await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.82));
  } catch {
    return null;
  } finally {
    v.removeAttribute("src");
    v.load();
  }
}

async function recover(id: string): Promise<string | null> {
  const src = await directSrc(mediaPreviewBase(id));
  const blob = await captureFrame(src);
  if (!blob) return null;
  const r = await withBackoff(() => api<{ media: { thumbnailUrl: string | null } }>(`/api/media/${encodeURIComponent(id)}/thumbnail`, { method: "PUT", body: blob, headers: { "content-type": "image/jpeg" } }), { tries: 3 });
  return r.media?.thumbnailUrl ?? null;
}

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * R1558: a card of a video with no picture takes one frame from the stored original when it scrolls into view, sends
 * it as the media's thumbnail and shows it. Only for a ready video whose original is still there
 * (lib/media/thumb-state.ts canRecoverThumb), at most RECOVER_CONCURRENCY at a time page-wide, once per media a session.
 *
 *   const t = useThumbRecovery<HTMLDivElement>(post.media);
 *   <div ref={t.ref}><Thumb src={t.url} reason={t.reason} alt="" /></div>
 */
export function useThumbRecovery<T extends Element = HTMLDivElement>(media: RecoverableMedia | null | undefined) {
  const id = media?.id ?? "";
  const [el, setEl] = useState<T | null>(null);
  const [got, setGot] = useState<string | null>(() => (id ? (found.get(id) ?? null) : null));
  const [working, setWorking] = useState(false);
  const ref = useCallback((node: T | null) => setEl(node), []);
  const wanted = canRecoverThumb(media);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);

  useEffect(() => {
    setGot(id ? (found.get(id) ?? null) : null);
    if (!id || typeof window === "undefined") return;
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; url: string }>).detail;
      if (d?.id === id) setGot(d.url);
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, [id]);

  useEffect(() => {
    if (!wanted || !el || found.has(id) || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((x) => x.isIntersecting)) return;
        io.disconnect();
        if (!claimOnce(sessionStore(), id, seen)) return;
        setWorking(true);
        limit(() => recover(id))
          .then((url) => {
            if (!url) return;
            found.set(id, url);
            window.dispatchEvent(new CustomEvent(EVENT, { detail: { id, url } }));
          })
          .catch(() => {})
          .finally(() => mounted.current && setWorking(false));
      },
      { rootMargin: "120px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [wanted, el, id]);

  const url = media?.thumbnailUrl || got || null;
  const reason: ThumbReason | undefined = url ? undefined : working ? "processing" : thumbReason(media);
  return { ref, url, recovering: working, reason };
}
