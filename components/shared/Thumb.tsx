"use client";
import { useEffect, useRef, useState } from "react";
import { Archive, FileText, Hourglass, ImageOff, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { THUMB_LABELS, type ThumbReason } from "@/lib/media/thumb-state";
import { bustUrl } from "@/lib/media/thumb-retry";

const ICONS: Record<ThumbReason, LucideIcon> = { processing: Hourglass, missing: ImageOff, failed: ImageOff, removed: Archive, document: FileText };
/** R1558: narrower than this the tile shows its icon only (the label stays for screen readers). */
const LABEL_MIN_PX = 88;

/**
 * Poster that previews on hover: plays the real video when we have one, otherwise a slow Ken Burns drift.
 * R1558: a picture that fails to load is asked for once more past the cache (an expired link heals through the
 * preview gateway), then the tile says why there is no picture. `reason` (lib/media/thumb-state.ts thumbReason)
 * tells a video still processing from one with no picture, a failed one or one whose original was removed.
 */
export function Thumb({ src, video, alt, className, playOnHover = true, reason }: { src: string | null; video?: string | null; alt: string; className?: string; playOnHover?: boolean; reason?: ThumbReason }) {
  const [hover, setHover] = useState(false);
  const ref = useRef<HTMLVideoElement>(null);
  const [shown, setShown] = useState(src);
  const [broken, setBroken] = useState(false);
  const retried = useRef(false);
  useEffect(() => {
    setShown(src);
    setBroken(false);
    retried.current = false;
  }, [src]);
  const onError = () => {
    if (!src) return;
    if (!retried.current) {
      retried.current = true;
      setShown(bustUrl(src));
      return;
    }
    setBroken(true);
  };
  const why: ThumbReason | null = shown && !broken ? null : broken ? "failed" : (reason ?? "missing");
  return (
    <div
      className={cn("relative overflow-hidden bg-muted", className)}
      onMouseEnter={() => {
        if (!playOnHover) return;
        setHover(true);
        ref.current?.play().catch(() => {});
      }}
      onMouseLeave={() => {
        setHover(false);
        if (ref.current) {
          ref.current.pause();
          ref.current.currentTime = 0;
        }
      }}
    >
      {shown && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={shown} src={shown} alt={alt} loading="lazy" decoding="async" onError={onError} className="absolute inset-0 h-full w-full object-cover" style={{ animation: hover && !video ? "kenburns 4s var(--ease-out) forwards" : undefined }} />
      ) : (
        <ThumbFallback reason={why ?? "missing"} />
      )}
      {video && playOnHover && <video ref={ref} src={video} muted loop playsInline preload="none" aria-hidden="true" className={cn("absolute inset-0 h-full w-full object-cover transition-opacity duration-300 motion-reduce:transition-none", hover ? "opacity-100" : "opacity-0")} />}
    </div>
  );
}

/** R1558: the calm tile in place of a picture: a small icon and a short label, readable in light and dark. */
export function ThumbFallback({ reason, className }: { reason: ThumbReason; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWide(el.clientWidth >= LABEL_MIN_PX);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const Icon = ICONS[reason];
  const label = THUMB_LABELS[reason];
  return (
    <div ref={box} data-thumb-state={reason} className={cn("absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-muted p-2 text-center text-muted-foreground", className)}>
      <Icon aria-hidden="true" className={cn("h-5 w-5 shrink-0 opacity-80", reason === "processing" && "animate-pulse motion-reduce:animate-none")} />
      <span className={cn("text-[11px] font-medium leading-tight", !wide && "sr-only")}>{label}</span>
    </div>
  );
}
