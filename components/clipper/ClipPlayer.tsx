"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Play, RotateCw } from "lucide-react";
import { pauseOthers } from "@/lib/client/clipper";
import type { Aspect } from "@/lib/clipper/settings-core";
import { Button } from "@/components/ui/button";
import { frameBox, type ClipMedia } from "./view-core";

/**
 * R1363: the rendered clip itself. The thumbnail with a real play button first (nothing downloads until asked), then
 * the native player at the file's own shape. A signed URL that has expired is swapped for the fresh one the job read
 * brings, at the same playback position; the job is re-read once per failure, never in a loop.
 */
export function ClipPlayer({ media, aspect, title, outOfDate, badge, onExpired }: { media: ClipMedia; aspect: Aspect; title: string; outOfDate?: boolean; badge?: ReactNode; onExpired: () => Promise<unknown> }) {
  const video = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  const [src, setSrc] = useState(media.url);
  const [broken, setBroken] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const [thumbOk, setThumbOk] = useState(true);
  /** One re-read per failure: cleared again only once the video actually loaded. */
  const reread = useRef(false);
  const thumbReread = useRef(false);
  const resume = useRef<{ at: number; play: boolean } | null>(null);
  const playing = useRef(false);
  const box = frameBox(aspect, media);
  const latest = useRef(media.url);
  latest.current = media.url;

  // A fresh URL replaces the old one when the old one failed or nothing is playing; a playing stream keeps going.
  useEffect(() => {
    const v = video.current;
    if (!media.url || media.url === src) return;
    if (broken || !v || v.paused) {
      if (v && started) resume.current = { at: v.currentTime, play: broken ? (resume.current?.play ?? false) : false };
      setSrc(media.url);
      setBroken(false);
      setGaveUp(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.url]);

  useEffect(() => setThumbOk(true), [media.thumbnailUrl]);

  const onError = async () => {
    const v = video.current;
    if (!started && !v?.currentSrc) return;
    resume.current = { at: v?.currentTime ?? 0, play: playing.current };
    if (latest.current && latest.current !== src) {
      setSrc(latest.current);
      return;
    }
    setBroken(true);
    if (reread.current) return setGaveUp(true);
    reread.current = true;
    await onExpired().catch(() => {});
    // The re-read brought the same URL (or none): nothing new to try, so the card says so instead of looping.
    if (!latest.current || latest.current === src) setGaveUp(true);
  };

  const retry = async () => {
    setGaveUp(false);
    reread.current = true;
    await onExpired().catch(() => {});
    const v = video.current;
    if (v && latest.current === src) v.load();
  };

  const play = () => {
    const v = video.current;
    if (!v) return;
    setStarted(true);
    v.play().catch(() => {});
  };

  return (
    <div className="relative mx-auto w-full overflow-hidden rounded-2xl bg-black" style={{ aspectRatio: box.ratio, maxWidth: box.maxWidth }}>
      <video
        ref={video}
        data-clip-video=""
        src={src ?? undefined}
        poster={media.thumbnailUrl ?? undefined}
        preload={started ? "auto" : "none"}
        playsInline
        controls={started}
        aria-label={`Clip: ${title}`}
        className="absolute inset-0 h-full w-full object-contain"
        onPause={() => {
          playing.current = false;
        }}
        onPlay={(e) => {
          playing.current = true;
          setStarted(true);
          pauseOthers(e.currentTarget);
        }}
        onLoadedMetadata={(e) => {
          const r = resume.current;
          if (!r) return;
          resume.current = null;
          e.currentTarget.currentTime = r.at;
          if (r.play) e.currentTarget.play().catch(() => {});
        }}
        onLoadedData={() => {
          reread.current = false;
        }}
        onError={onError}
      />
      {!started && (
        <>
          {media.thumbnailUrl && thumbOk && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={media.thumbnailUrl}
              alt=""
              className="absolute inset-0 h-full w-full object-contain"
              onLoad={() => {
                thumbReread.current = false;
              }}
              onError={() => {
                if (thumbReread.current) return setThumbOk(false);
                thumbReread.current = true;
                onExpired().catch(() => setThumbOk(false));
              }}
            />
          )}
          <button
            type="button"
            onClick={play}
            aria-label={`Play ${title}`}
            className="absolute inset-0 m-auto flex h-14 w-14 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/40 transition-[transform,background-color] duration-200 hover:scale-105 hover:bg-black/75 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white motion-reduce:transition-none motion-reduce:hover:scale-100"
          >
            <Play className="h-6 w-6 translate-x-[1px]" aria-hidden fill="currentColor" />
          </button>
          {/* R1509: the clip's length on the thumbnail; it goes once the native controls show their own. */}
          {badge && <span className="pointer-events-none absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 text-[12px] font-semibold tabular-nums text-white">{badge}</span>}
        </>
      )}
      {outOfDate && <span className="absolute left-2 top-2 rounded-full bg-black/75 px-2 py-0.5 text-[12px] font-semibold text-white">Out of date</span>}
      {broken && gaveUp && (
        <div className="absolute inset-x-2 bottom-2 rounded-xl bg-black/80 p-2 text-[12px] text-white" role="alert">
          <p>This clip did not load.</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-1 text-white"
            onClick={retry}
          >
            <RotateCw className="h-4 w-4" aria-hidden /> Try again
          </Button>
        </div>
      )}
    </div>
  );
}
