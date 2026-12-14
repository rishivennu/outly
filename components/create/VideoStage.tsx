"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Loader2, Maximize2, Minimize2, Pause, Play, RefreshCw, Replace, Volume2, VolumeX, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { aspectLabel, cn, formatBytes, formatDuration } from "@/lib/utils";
import { acceptAttr, formatProblem, formatSpeed, useUploadLimits } from "@/lib/client/upload";
import type { UploadState } from "./types";
import { OutlyMark } from "@/components/brand/Logo";
import { DancingPip } from "./Groove";
import { audible, canSetVolume, clampVolume, DEFAULT_PREFS, FIRST_FRAME, needsFirstFrame, PLAYER_PREFS_KEY, readPrefs, setVolume, toggleMute, usePlayback, VOLUME_STEP, writePrefs, type PlayerPrefs } from "./player-state";

interface Props {
  src: string | null;
  poster: string | null;
  filename?: string | null;
  meta: { duration?: number | null; width?: number | null; height?: number | null; size?: number | null; mimeType?: string | null } | null;
  upload: UploadState;
  onReplace: (f: File) => void;
  onRetry?: () => void;
  onCancel?: () => void;
  onError?: (msg: string) => void;
  compact?: boolean;
  /**
   * 1152: the one player on the page. The caption editor drives this same element (jump to a caption, live
   * overlay, clip previews), so there is never a second, out-of-sync copy of the video.
   */
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  /** Drawn over the picture, under the controls: the live caption preview canvas. */
  overlay?: React.ReactNode;
  /** Sized by its column (the editor's left rail) instead of by the viewport height. */
  column?: boolean;
  /** R1193: something sits under the column's video for now (the transcribe card): a little shorter on short screens, so it all fits. */
  roomBelow?: boolean;
  /**
   * R1484: Your Story's hero card. A 16:9 frame (4:5 for a vertical video in one column) with the picture letterboxed
   * inside it at its own shape; the file facts and Replace are not drawn here (VideoFileBar sits in the card beside it).
   */
  hero?: boolean;
}

type Load = "loading" | "ready" | "error";

export function VideoStage({ src, poster, filename, meta, upload, onReplace, onRetry, onCancel, onError, compact, videoRef, overlay, column, roomBelow, hero }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const own = useRef<HTMLVideoElement>(null);
  const video = videoRef ?? own;
  const [playing, setPlaying] = useState(false);
  /* Volume and mute follow the creator from video to video on this device. */
  const [prefs, setPrefs] = useState<PlayerPrefs>(DEFAULT_PREFS);
  const muted = !audible(prefs);
  /* iOS has no programmatic volume: mute only there. Known once the element exists. */
  const [volCtl, setVolCtl] = useState(false);
  const [volOpen, setVolOpen] = useState(false);
  /* The picture's own shape once decoded: probe data can miss the rotation of phone footage. */
  const [natural, setNatural] = useState<number | null>(null);
  const [roomy, setRoomy] = useState(true);
  const volId = useId();
  const [t, setT] = useState(0);
  const [d, setD] = useState(meta?.duration ?? 0);
  const [full, setFull] = useState(false);
  const [justIn, setJustIn] = useState(false);
  /* Never a black box that looks like a loaded video: until a frame is decoded we say we're loading, and a source
     the browser can't play says so with a retry. */
  const [load, setLoad] = useState<Load>("loading");

  useEffect(() => {
    if (upload.kind !== "done") return;
    setJustIn(true);
    const id = setTimeout(() => setJustIn(false), 2800);
    return () => clearTimeout(id);
  }, [upload.kind]);

  useEffect(() => {
    try {
      setPrefs(readPrefs(localStorage.getItem(PLAYER_PREFS_KEY)));
    } catch {}
  }, []);
  const changePrefs = useCallback((next: PlayerPrefs) => {
    setPrefs(next);
    try {
      localStorage.setItem(PLAYER_PREFS_KEY, writePrefs(next));
    } catch {}
  }, []);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.muted = muted;
    if (volCtl) v.volume = clampVolume(prefs.volume);
  }, [muted, prefs.volume, volCtl, video, src]);

  usePlayback(video, "main", src);

  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setRoomy(e.contentRect.width >= 300));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const f = () => setFull(document.fullscreenElement === wrap.current);
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, []);

  useEffect(() => {
    setPlaying(false);
    setT(0);
    setNatural(null);
    const v = video.current;
    // A cached source can be ready before React attaches the listeners.
    setLoad(v && v.readyState >= 2 ? "ready" : "loading");
  }, [src, video]);

  const toggle = useCallback(() => {
    const v = video.current;
    if (!v || !src) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  }, [src, video]);

  const seek = (s: number) => {
    const v = video.current;
    if (!v || !d) return;
    v.currentTime = Math.max(0, Math.min(d, s));
    setT(v.currentTime);
  };

  const fullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else wrap.current?.requestFullscreen?.().catch(() => {});
  };

  const reload = () => {
    setLoad("loading");
    video.current?.load();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input,button")) return;
    if (e.key === " " || e.key === "k") (e.preventDefault(), toggle());
    else if (e.key === "ArrowRight") (e.preventDefault(), seek(t + 5));
    else if (e.key === "ArrowLeft") (e.preventDefault(), seek(t - 5));
    else if (e.key === "m") changePrefs(toggleMute(prefs));
    else if (volCtl && (e.key === "ArrowUp" || e.key === "ArrowDown")) (e.preventDefault(), changePrefs(setVolume((muted ? 0 : prefs.volume) + (e.key === "ArrowUp" ? VOLUME_STEP : -VOLUME_STEP))));
    else if (e.key === "f") fullscreen();
  };

  const etaLabel = (() => {
    if (upload.kind !== "uploading") return null;
    const s = upload.eta;
    if (s == null || !Number.isFinite(s) || s < 0) return null;
    if (s < 60) return `about ${Math.max(1, Math.round(s))}s left`;
    return `about ${Math.round(s / 60)}m left`;
  })();
  // R1193: the pill follows the engine's phase when it reports one (direct uploads); otherwise it reads the percent.
  const pill = (() => {
    if (upload.kind !== "uploading") return null;
    const i = upload.info;
    switch (i?.phase) {
      case "preparing":
        return { title: "Getting it ready", sub: "Preparing" };
      case "resuming":
        return { title: "Picking it up again", sub: "Where it left off" };
      case "reconnecting":
        return { title: "Reconnecting", sub: "What's up is kept" };
      case "finalizing":
        return { title: "Putting it together", sub: "Almost there" };
      case "processing":
        return { title: "Making it ready", sub: "Almost there" };
      case "uploading":
        return { title: "Bringing it over", sub: etaLabel ?? (i.speed ? formatSpeed(i.speed) : "On its way") };
    }
    return upload.progress < 1 ? { title: "Bringing it over", sub: etaLabel ?? "On its way" } : { title: "Making it ready", sub: etaLabel ?? "Almost there" };
  })();

  const ratio = natural ?? (meta?.width && meta?.height ? meta.width / meta.height : 9 / 16);
  const vertical = ratio < 1;
  const p = d ? (t / d) * 100 : 0;
  const showLoading = !!src && load === "loading" && !poster;

  // Column: as wide as the column, never taller than the screen leaves room for (--stage-h: shorter on phones). Stage: sized by height.
  const box: React.CSSProperties | undefined = full
    ? { aspectRatio: String(ratio), height: "100%", maxWidth: "100%" }
    : hero
      ? { aspectRatio: String(ratio), width: `min(100%, calc(100% * ${ratio.toFixed(4)} / var(--fr)))` }
      : column
        ? { aspectRatio: String(ratio), width: vertical ? `min(100%, calc(var(--stage-h) * ${ratio.toFixed(4)}))` : "100%" }
      : { aspectRatio: String(ratio), height: vertical ? (compact ? "min(46dvh, 420px)" : "min(64dvh, 680px)") : undefined, width: vertical ? undefined : "100%", maxWidth: "100%" };

  return (
    <div className="flex w-full flex-col items-center">
      <div
        ref={wrap}
        tabIndex={0}
        role="region"
        aria-label={`Video player${filename ? `: ${filename}` : ""}. Space to play or pause, left and right arrows to seek,${volCtl ? " up and down arrows for volume," : ""} M to mute, F for fullscreen.`}
        aria-busy={showLoading || undefined}
        onKeyDown={onKey}
        data-shape={hero ? (vertical ? "vertical" : "wide") : undefined}
        className={cn(
          "group relative isolate mx-auto overflow-hidden bg-[hsl(240_8%_4%)] hairline",
          !hero && "shadow-[0_40px_100px_-40px_hsl(262_40%_18%/0.55)]",
          full ? "flex h-full w-full items-center justify-center rounded-none" : hero ? "story-frame flex w-full items-center justify-center rounded-[18px]" : column ? cn("rounded-[24px] [--stage-h:min(54dvh,480px)]", roomBelow ? "md:[--stage-h:min(54dvh,640px)]" : "md:[--stage-h:min(68dvh,640px)]") : "rounded-[28px]",
        )}
        style={full || hero ? undefined : box}
      >
        {/* The picture and its caption overlay share one box, so the overlay always lands on the frame (even in fullscreen). */}
        <div className={cn("relative", full ? "mx-auto" : hero ? "shrink-0" : "h-full w-full")} style={full || hero ? box : undefined}>
          {src ? (
            <video
              ref={video}
              src={src}
              poster={poster ?? undefined}
              muted={muted}
              playsInline
              preload="metadata"
              className="h-full w-full object-cover"
              onClick={toggle}
              onPlay={() => (setPlaying(true), setLoad("ready"))}
              onPause={() => setPlaying(false)}
              onTimeUpdate={(e) => setT(e.currentTarget.currentTime)}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                setD(v.duration);
                if (v.videoWidth && v.videoHeight) setNatural(v.videoWidth / v.videoHeight);
                setVolCtl(canSetVolume(v));
                // No poster: ask for the first frame now, so the box never sits black until play.
                if (needsFirstFrame(v, !!poster)) v.currentTime = FIRST_FRAME;
              }}
              onLoadedData={() => setLoad("ready")}
              onCanPlay={() => setLoad("ready")}
              onError={() => setLoad("error")}
              onEnded={() => setPlaying(false)}
            />
          ) : poster ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={poster} alt="" decoding="async" className="h-full w-full object-cover" />
          ) : (
            <div className="skeleton h-full w-full" />
          )}
          {overlay}
        </div>

        {showLoading && (
          <div className="skeleton absolute inset-0 grid place-items-center" aria-hidden="true">
            <span className="flex items-center gap-2 rounded-full bg-black/55 px-3.5 py-2 text-[13px] font-medium text-white">
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> Loading your preview
            </span>
          </div>
        )}

        {/* Soft vignette so controls stay legible on bright footage */}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-black/25" aria-hidden="true" />

        {src && load === "error" && (
          <div role="alert" className="absolute inset-0 z-[1] grid place-items-center bg-[hsl(240_8%_6%/0.92)] p-5 text-center text-white">
            <div>
              <p className="text-sm font-semibold">This preview didn&apos;t load.</p>
              <p className="mt-1 text-[13px] text-white/80">Your video is still saved. Try loading it again, or replace it.</p>
              <Button size="sm" variant="subtle" className="mt-3 min-h-11" onClick={reload}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" /> Load it again
              </Button>
            </div>
          </div>
        )}

        {/* Centre play affordance */}
        <AnimatePresence>
          {src && !playing && load !== "error" && (
            <motion.button
              type="button"
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 1.15 }}
              onClick={toggle}
              aria-label="Play"
              className={cn(
                "absolute left-1/2 top-1/2 grid -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white/15 text-white backdrop-blur-md hairline transition hover:bg-white/25",
                column ? "h-16 w-16" : "h-20 w-20",
              )}
            >
              <Play className={cn("ml-1 fill-current", column ? "h-7 w-7" : "h-8 w-8")} />
            </motion.button>
          )}
        </AnimatePresence>

        {!src && (
          <p className="absolute inset-x-6 top-1/2 -translate-y-1/2 text-center text-sm text-white/80">
            Sample video. The preview plays once you upload your own.
          </p>
        )}

        {/* Upload status pill */}
        <div className="absolute inset-x-0 top-4 flex justify-center px-4" aria-live="polite">
          <AnimatePresence mode="wait">
            {upload.kind === "uploading" && (
              <motion.div key="up" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} className="la-card relative w-full max-w-[340px] overflow-hidden rounded-[1.6rem] p-3 text-[13px] font-medium text-white">
                <span className="la-grid" aria-hidden="true" />
                <div className="relative flex items-center gap-2.5">
                  <DancingPip size={40} className="groove-glass shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{pill?.title}</p>
                    <p className="truncate text-xs font-bold uppercase tracking-[0.1em] text-[hsl(var(--lime))]">{pill?.sub}</p>
                  </div>
                  {/* The number has its own slot in the header (1053): inside the track the rocket rode over it near 100%. */}
                  <span className="w-[3.25rem] shrink-0 text-right font-mono text-sm font-semibold tabular-nums text-white/85" aria-hidden="true">
                    {Math.round(upload.progress * 100)}%
                  </span>
                  {onCancel && (
                    <button
                      type="button"
                      onClick={onCancel}
                      aria-label="Cancel upload"
                      title="Cancel upload"
                      className="-my-1 -mr-1 grid h-11 w-11 shrink-0 place-items-center rounded-full text-white/80 transition hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
                <div className="la-track relative mt-2.5 h-9 rounded-full" role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(upload.progress * 100)}>
                  <div className="la-fill la-fill-anim absolute inset-0 rounded-full" style={{ ["--p" as string]: `max(2.25rem, ${Math.round(upload.progress * 100)}%)` }} />
                  <span className="la-rider" style={{ ["--p" as string]: `max(2.25rem, ${Math.round(upload.progress * 100)}%)` }} aria-hidden="true">
                    <span className="absolute right-1 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center">
                      <OutlyMark variant="ink" size={18} className="la-rocket la-rocket-anim" />
                    </span>
                  </span>
                </div>
              </motion.div>
            )}
            {upload.kind === "done" && justIn && (
              <motion.div key="in" initial={{ opacity: 0, y: -8, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -8 }} className="lime-bg lime-glow rounded-full px-4 py-2 text-[13px] font-semibold">
                Your video is in.
              </motion.div>
            )}
            {upload.kind === "failed" && (
              <motion.div key="fail" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className="flex max-w-full items-center gap-3 rounded-full bg-[hsl(240_10%_8%/0.62)] py-1.5 pl-4 pr-1.5 backdrop-blur-xl text-[13px] text-white hairline">
                <span>{upload.message}</span>
                {onRetry && (
                  <Button size="sm" variant="primary" onClick={onRetry} className="min-h-11">
                    <RefreshCw className="h-3.5 w-3.5" /> Let&apos;s try again
                  </Button>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Controls */}
        {src && load !== "error" && (
          <div className={cn("absolute inset-x-0 bottom-0 flex flex-col gap-1 px-3 pb-2.5 pt-10 text-white transition-opacity duration-300", playing ? "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" : "opacity-100")}>
            {volCtl && !roomy && volOpen && (
              <div className="flex items-center gap-1 rounded-full bg-black/55 py-0.5 pl-0.5 pr-3 backdrop-blur-md">
                <button type="button" onClick={() => changePrefs(toggleMute(prefs))} aria-label={muted ? "Unmute" : "Mute"} aria-pressed={muted} className="grid h-11 w-11 shrink-0 place-items-center rounded-full [@media(hover:hover)]:hover:bg-white/15">
                  {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
                </button>
                <VolumeSlider id={volId} className="min-w-0 flex-1" prefs={prefs} onChange={changePrefs} />
              </div>
            )}
            <input
              type="range"
              className="timeline w-full"
              min={0}
              max={1000}
              value={Math.round(p * 10)}
              style={{ ["--p" as string]: `${p}%` }}
              onChange={(e) => seek((Number(e.target.value) / 1000) * d)}
              aria-label="Timeline"
              aria-valuetext={`${formatDuration(t)} of ${formatDuration(d)}`}
            />
            <div className="flex items-center gap-1">
              <button type="button" onClick={toggle} aria-label={playing ? "Pause" : "Play"} className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/15">
                {playing ? <Pause className="h-5 w-5 fill-current" /> : <Play className="h-5 w-5 fill-current" />}
              </button>
              {volCtl && !roomy ? (
                <button type="button" onClick={() => setVolOpen((o) => !o)} aria-label={`Volume, ${muted ? "muted" : `${Math.round(prefs.volume * 100)}%`}`} aria-expanded={volOpen} aria-controls={volId} className="grid h-11 w-11 place-items-center rounded-full [@media(hover:hover)]:hover:bg-white/15">
                  {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
                </button>
              ) : (
                <button type="button" onClick={() => changePrefs(toggleMute(prefs))} aria-label={muted ? "Unmute" : "Mute"} aria-pressed={muted} className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/15">
                  {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
                </button>
              )}
              {volCtl && roomy && <VolumeSlider id={volId} className="w-[72px]" prefs={prefs} onChange={changePrefs} />}
              <span className="tabular ml-1 whitespace-nowrap text-xs text-white/85">
                {formatDuration(t)} / {formatDuration(d)}
              </span>
              <span className="flex-1" />
              <button type="button" onClick={fullscreen} aria-label={full ? "Exit fullscreen" : "Fullscreen"} className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/15">
                {full ? <Minimize2 className="h-5 w-5" /> : <Maximize2 className="h-5 w-5" />}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* One compact toolbar: what the file is, and the way to swap it. Sits right under the picture. */}
      {!hero && <VideoFileBar meta={meta} upload={upload} onReplace={onReplace} onError={onError} column={column} className="mt-3" />}
    </div>
  );
}

/**
 * What the file is (length, resolution, shape, size, format) and the way to swap it. Under the picture in the
 * stage and column layouts; R1484 "card" lays the facts out with their labels for Your Story's settings card.
 */
export function VideoFileBar({ meta, upload, onReplace, onError, column, card, className }: { meta: Props["meta"]; upload: UploadState; onReplace: (f: File) => void; onError?: (msg: string) => void; column?: boolean; card?: boolean; className?: string }) {
  const picker = useRef<HTMLInputElement>(null);
  const limits = useUploadLimits();
  const facts: { k: string; v: string }[] = [
    meta?.duration ? { k: "Length", v: formatDuration(meta.duration) } : null,
    meta?.width && meta?.height ? { k: "Resolution", v: `${meta.width}×${meta.height}` } : null,
    meta?.width && meta?.height ? { k: "Aspect ratio", v: aspectLabel(meta.width, meta.height) } : null,
    meta?.size ? { k: "File size", v: formatBytes(meta.size) } : null,
    meta?.mimeType ? { k: "Format", v: meta.mimeType.includes("quicktime") ? "MOV" : "MP4" } : null,
  ].filter(Boolean) as { k: string; v: string }[];
  const input = (
    <input
      ref={picker}
      type="file"
      accept={acceptAttr(limits)}
      className="sr-only"
      tabIndex={-1}
      aria-hidden="true"
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (!f) return;
        const err = formatProblem(f, limits);
        if (err) onError?.(err);
        else onReplace(f);
      }}
    />
  );
  const replace = (
    <Button variant={card ? "subtle" : "ghost"} size="sm" className={cn("min-h-11 shrink-0", column && "-ml-2.5 self-start")} onClick={() => picker.current?.click()} disabled={upload.kind === "uploading"} aria-label="Replace video">
      <Replace className="h-4 w-4" aria-hidden="true" /> Replace
    </Button>
  );
  if (card)
    return (
      <div className={cn("flex flex-wrap items-start gap-x-4 gap-y-2", className)}>
        <dl className="grid min-w-0 flex-1 basis-56 grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-x-4 gap-y-2 text-[13px]" aria-label="Video details">
          {facts.map((f) => (
            <div key={f.k} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{f.k}</dt>
              <dd className="tabular truncate font-medium">{f.v}</dd>
            </div>
          ))}
        </dl>
        {replace}
        {input}
      </div>
    );
  return (
    <div className={cn("flex w-full rounded-2xl bg-secondary/50 hairline", column ? "flex-col gap-0.5 py-1.5 pl-3 pr-1.5" : "max-w-[520px] items-center gap-2 py-1 pl-3 pr-1", className)}>
      <dl className={cn("min-w-0 text-xs text-secondary-foreground", column ? "grid grid-cols-3 gap-x-3 gap-y-1 py-1" : "flex flex-1 flex-wrap items-center gap-x-2.5 gap-y-0.5 py-1")} aria-label="Video details">
        {facts.map((f, i) => (
          <div key={f.k} className="flex items-center">
            <dt className="sr-only">{f.k}</dt>
            <dd className={cn("tabular whitespace-nowrap", i > 0 && !column && "before:mr-2.5 before:text-muted-foreground before:content-['·']")}>{f.v}</dd>
          </div>
        ))}
      </dl>
      {replace}
      {input}
    </div>
  );
}

function VolumeSlider({ id, prefs, onChange, className }: { id: string; prefs: PlayerPrefs; onChange: (p: PlayerPrefs) => void; className?: string }) {
  const level = audible(prefs) ? prefs.volume : 0;
  return (
    <input
      id={id}
      type="range"
      min={0}
      max={100}
      step={5}
      value={Math.round(level * 100)}
      onChange={(e) => onChange(setVolume(Number(e.target.value) / 100))}
      aria-label="Volume"
      aria-valuetext={level ? `${Math.round(level * 100)}%` : "Muted"}
      className={cn("timeline h-11", className)}
      style={{ ["--p" as string]: `${level * 100}%` }}
    />
  );
}
