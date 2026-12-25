"use client";
import { memo, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Eye, EyeOff, Film, ImageIcon, Lock, Music, Pencil, Square, Trash2, Type, Unlock, Volume2, VolumeX, type LucideIcon } from "lucide-react";
import { PopMenu, type PopMenuItem } from "@/components/shared/PopMenu";
import { NAME_MAX, US, clock, type Clip, type ClipKind, type ProjectDoc, type Track, type TrackKind } from "@/lib/editor/doc-core";
import type { EditorFile } from "@/lib/editor/projects";
import { moveTrack, removeTrack, setTrack, trackLabel } from "@/lib/editor/timeline-core";
import { cn } from "@/lib/utils";
import type { Ed, MediaInfo } from "./store";

/** R1563: the pieces of the timeline: one clip, one track's header, the sound picture inside a clip. */

export const ROW_H: Record<TrackKind, number> = { video: 56, text: 44, audio: 44 };
export const KIND_ICON: Record<ClipKind, LucideIcon> = { video: Film, image: ImageIcon, audio: Music, text: Type, color: Square };

/** What a clip is called on screen. */
export function clipName(c: Clip, file: EditorFile | undefined): string {
  if (c.name) return c.name;
  if (c.kind === "text") return (c.text ?? "").replace(/\s+/g, " ").trim() || "Text";
  if (c.kind === "color") return "Colour";
  return file?.name ?? "Missing file";
}

/* ------------------------------------------------------------------ the sound picture */

type Wave = { rate: number; peaks: number[] };
const waves = new Map<string, Promise<Wave | null>>();

/** The peaks the media pipeline made for a file: { rate, peaks } with peaks 0 to 255. None, or a failed read, is null. */
function loadWave(mediaId: string, url: string): Promise<Wave | null> {
  let p = waves.get(mediaId);
  if (!p) {
    p = fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: unknown) => {
        const o = j as { rate?: unknown; peaks?: unknown } | unknown[] | null;
        const peaks = Array.isArray(o) ? o : o?.peaks;
        const rate = !Array.isArray(o) && typeof o?.rate === "number" && o.rate > 0 ? o.rate : 100;
        return Array.isArray(peaks) && peaks.length ? { rate, peaks: peaks as number[] } : null;
      })
      .catch(() => null)
      .then((w) => {
        if (!w) waves.delete(mediaId);
        return w;
      });
    waves.set(mediaId, p);
  }
  return p;
}

function useWave(mediaId: string | undefined, url: string | null | undefined): Wave | null {
  const [w, setW] = useState<Wave | null>(null);
  useEffect(() => {
    if (!mediaId || !url) return setW(null);
    let live = true;
    void loadWave(mediaId, url).then((v) => live && setW(v));
    return () => {
      live = false;
    };
  }, [mediaId, url]);
  return w;
}

/** The part of a clip's sound that is on screen, drawn one bar a pixel. */
function WaveView({ wave, clip, pps, from, width, height }: { wave: Wave; clip: Clip; pps: number; from: number; width: number; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const start = clip.in ?? 0;
  const speed = clip.speed ?? 1;
  useEffect(() => {
    const cv = ref.current;
    if (!cv || width <= 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.max(1, Math.round(width * dpr));
    cv.height = Math.max(1, Math.round(height * dpr));
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = getComputedStyle(cv).color;
    const at = (x: number) => (start / US + ((from + x) / pps) * speed) * wave.rate;
    for (let x = 0; x < width; x++) {
      const a = Math.max(0, Math.floor(at(x)));
      const b = Math.min(wave.peaks.length - 1, Math.max(a, Math.ceil(at(x + 1)) - 1));
      let m = 0;
      const stride = Math.max(1, Math.floor((b - a) / 32));
      for (let i = a; i <= b; i += stride) m = Math.max(m, wave.peaks[i] ?? 0);
      const bar = Math.max(1, (m / 255) * height);
      ctx.fillRect(x, (height - bar) / 2, 1, bar);
    }
  }, [wave, start, speed, pps, from, width, height]);
  return <canvas ref={ref} aria-hidden className="pointer-events-none absolute bottom-0 text-foreground/55" style={{ left: from, width, height }} />;
}

/* ------------------------------------------------------------------ a clip */

export type ClipDown = (e: React.PointerEvent, clip: Clip, track: Track, mode: "move" | "start" | "end") => void;

/**
 * R1579: each kind has its own colour, as in a phone editor: video violet, photo pink, sound cyan, text lime. The
 * clip's fill (under a video's pictures), a band along its foot and the bar on its track's head. The icon and the
 * name still say the kind; the colour only makes a busy timeline quicker to read.
 */
const TONE: Record<ClipKind, string> = {
  video: "bg-[hsl(var(--accent)/0.2)]",
  image: "bg-[hsl(var(--pink)/0.18)]",
  audio: "bg-[hsl(var(--cyan)/0.2)]",
  text: "bg-[hsl(var(--lime)/0.22)]",
  color: "",
};
export const KIND_BAND: Record<ClipKind | TrackKind, string> = {
  video: "bg-[hsl(var(--accent))]",
  image: "bg-[hsl(var(--pink))]",
  audio: "bg-[hsl(var(--cyan))]",
  text: "bg-[hsl(var(--lime))]",
  color: "bg-[hsl(var(--foreground)/0.35)]",
};

export const ClipView = memo(function ClipView({ clip, track, pps, selected, viewFrom, viewTo, file, info, missing, onDown, onPick, onKey }: { clip: Clip; track: Track; pps: number; selected: boolean; viewFrom: number; viewTo: number; file: EditorFile | undefined; info: MediaInfo | undefined; missing: boolean; onDown: ClipDown; onPick: (e: React.MouseEvent, clip: Clip) => void; onKey: (e: React.KeyboardEvent, clip: Clip) => void }) {
  const left = (clip.start / US) * pps;
  const width = Math.max(2, (clip.dur / US) * pps);
  const h = ROW_H[track.kind] - 6;
  const name = clipName(clip, file);
  const Icon = KIND_ICON[clip.kind];
  const wave = useWave(clip.kind === "video" || clip.kind === "audio" ? clip.mediaId : undefined, info?.waveformUrl);
  // The part of this clip that is on screen, in its own pixels.
  const from = Math.max(0, viewFrom - left);
  const to = Math.min(width, viewTo - left);
  const onScreen = to > from;
  const pictures = clip.kind === "video" || clip.kind === "image";
  const strip = clip.kind === "video" && info?.stripUrl && info.strip ? info.strip : null;
  const tiles: React.ReactNode[] = [];
  if (strip && onScreen) {
    const tw = Math.max(24, strip.w && strip.h ? (h * strip.w) / strip.h : (h * 16) / 9);
    const first = Math.floor(from / tw);
    const last = Math.min(Math.ceil(width / tw) - 1, Math.floor(to / tw), first + 200);
    for (let i = first; i <= last; i++) {
      const sec = (clip.in ?? 0) / US + ((i * tw) / pps) * (clip.speed ?? 1);
      const frame = Math.min(strip.frames - 1, Math.max(0, Math.round(sec / strip.every)));
      tiles.push(<span key={i} className="absolute top-0 bg-no-repeat" style={{ left: i * tw, width: tw, height: h, backgroundImage: `url("${info!.stripUrl}")`, backgroundSize: `${strip.cols * tw}px ${strip.rows * h}px`, backgroundPosition: `-${(frame % strip.cols) * tw}px -${Math.floor(frame / strip.cols) * h}px` }} />);
    }
  }
  const thumb = pictures && !strip && file?.thumbnailUrl ? file.thumbnailUrl : null;
  const lockedCls = track.locked ? "cursor-not-allowed" : "cursor-grab active:cursor-grabbing";
  const HANDLE = "absolute inset-y-0 z-10 cursor-ew-resize";
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={`clip-${clip.id}`}
      data-selected={selected || undefined}
      aria-pressed={selected}
      aria-label={`${name}, ${clip.kind} clip, starts at ${clock(clip.start)}, lasts ${clock(clip.dur)}${missing ? ", its file is no longer in your library" : ""}`}
      title={name}
      onPointerDown={(e) => onDown(e, clip, track, "move")}
      onClick={(e) => onPick(e, clip)}
      onKeyDown={(e) => onKey(e, clip)}
      className={cn("group absolute top-[3px] overflow-hidden rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", TONE[clip.kind], lockedCls, selected ? "z-10 touch-none ring-2 ring-lime" : "touch-pan-x hairline", missing && "bg-destructive/20", (track.hidden || track.muted) && "opacity-60")}
      style={{ left, width, height: h, background: clip.kind === "color" ? clip.color : undefined }}
    >
      {tiles.length > 0 && <span className="pointer-events-none absolute inset-0 opacity-90">{tiles}</span>}
      {thumb && <span className="pointer-events-none absolute inset-0 opacity-90" style={{ backgroundImage: `url("${thumb}")`, backgroundSize: "auto 100%", backgroundRepeat: "repeat-x" }} />}
      {wave && onScreen && <WaveView wave={wave} clip={clip} pps={pps} from={Math.floor(from)} width={Math.ceil(to - from)} height={clip.kind === "audio" ? h : Math.round(h * 0.4)} />}
      <span aria-hidden data-band className={cn("pointer-events-none absolute inset-x-0 bottom-0 h-[3px]", KIND_BAND[clip.kind])} />
      {clip.transition && <span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 bg-gradient-to-r from-[hsl(var(--lime)/0.7)] to-transparent" style={{ width: Math.max(4, (clip.transition.dur / US) * pps) }} />}
      {clip.keys?.map((k) => <span key={k.t} aria-hidden className="pointer-events-none absolute bottom-0.5 h-1.5 w-1.5 -translate-x-1/2 rotate-45 bg-lime" style={{ left: (k.t / US) * pps }} />)}
      {width > 34 && (
        <span className={cn("pointer-events-none absolute left-1.5 top-1 flex max-w-[calc(100%-12px)] items-center gap-1 rounded px-1 text-[11px] font-medium leading-4", pictures || clip.kind === "color" ? "bg-black/55 text-white" : "text-foreground")}>
          <Icon className="h-3 w-3 shrink-0" aria-hidden />
          <span className="truncate">{name}</span>
        </span>
      )}
      {!track.locked && (
        <>
          <span data-testid={`clip-${clip.id}-start`} aria-hidden onPointerDown={(e) => onDown(e, clip, track, "start")} className={cn(HANDLE, "left-0 w-2", selected ? "bg-lime/80 touch:w-11 touch:bg-lime/40" : "touch:hidden")} />
          <span data-testid={`clip-${clip.id}-end`} aria-hidden onPointerDown={(e) => onDown(e, clip, track, "end")} className={cn(HANDLE, "right-0 w-2", selected ? "bg-lime/80 touch:w-11 touch:bg-lime/40" : "touch:hidden")} />
        </>
      )}
    </div>
  );
});

/* ------------------------------------------------------------------ a track's header */

const HEAD_BTN = "grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-foreground";

export function TrackHead({ ed, doc, track, width, compact, up, down }: { ed: Ed; doc: ProjectDoc; track: Track; width: number; compact: boolean; /** The place in doc.tracks this track takes when it moves up or down the list on screen; null at the edge. */ up: number | null; down: number | null }) {
  const [naming, setNaming] = useState(false);
  const label = trackLabel(doc, track);
  const set = (patch: Parameters<typeof setTrack>[2], what: string) => ed.apply(setTrack(ed.peek(), track.id, patch), what);
  const sound = track.kind !== "text";
  const picture = track.kind !== "audio";
  const items: PopMenuItem[] = [
    ...(sound ? [{ id: "mute", label: track.muted ? "Unmute" : "Mute", icon: track.muted ? Volume2 : VolumeX, onSelect: () => void set({ muted: !track.muted }, track.muted ? "Unmute track" : "Mute track") }] : []),
    ...(picture ? [{ id: "hide", label: track.hidden ? "Show" : "Hide", icon: track.hidden ? Eye : EyeOff, onSelect: () => void set({ hidden: !track.hidden }, track.hidden ? "Show track" : "Hide track") }] : []),
    { id: "lock", label: track.locked ? "Unlock" : "Lock", icon: track.locked ? Unlock : Lock, onSelect: () => void set({ locked: !track.locked }, track.locked ? "Unlock track" : "Lock track") },
    { id: "rename", label: "Rename", icon: Pencil, onSelect: () => setNaming(true) },
    { id: "up", label: "Move up", icon: ArrowUp, disabled: up === null, onSelect: () => up !== null && void ed.apply(moveTrack(ed.peek(), track.id, up), "Move track") },
    { id: "down", label: "Move down", icon: ArrowDown, disabled: down === null, onSelect: () => down !== null && void ed.apply(moveTrack(ed.peek(), track.id, down), "Move track") },
    { id: "delete", label: track.clips.length ? "Delete track and its clips" : "Delete track", icon: Trash2, danger: true, disabled: doc.tracks.length <= 1, onSelect: () => void ed.apply(removeTrack(ed.peek(), track.id), "Delete track") },
  ];
  const Kind = track.kind === "video" ? Film : track.kind === "audio" ? Music : Type;
  return (
    <div className="sticky left-0 z-10 flex shrink-0 items-center border-r border-border/60 bg-card pl-1.5" style={{ width }}>
      <span aria-hidden className={cn("absolute inset-y-1.5 left-0 w-[3px] rounded-full", KIND_BAND[track.kind])} />
      {naming ? (
        <input
          autoFocus
          defaultValue={track.name ?? ""}
          placeholder={label}
          maxLength={NAME_MAX}
          aria-label={`Name for ${label}`}
          onBlur={(e) => {
            setNaming(false);
            if (e.target.value.trim() !== (track.name ?? "")) set({ name: e.target.value }, "Rename track");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") setNaming(false);
          }}
          className="absolute left-1 z-30 h-9 w-40 rounded-lg bg-background px-2 text-[13px] hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      ) : (
        !compact && (
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] font-medium">
            <Kind className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate">{label}</span>
          </span>
        )
      )}
      {!compact && sound && (
        <button type="button" className={HEAD_BTN} aria-pressed={!!track.muted} aria-label={`${track.muted ? "Unmute" : "Mute"} ${label}`} data-testid={`track-${track.id}-mute`} onClick={() => set({ muted: !track.muted }, track.muted ? "Unmute track" : "Mute track")}>
          {track.muted ? <VolumeX className="h-4 w-4" aria-hidden /> : <Volume2 className="h-4 w-4" aria-hidden />}
        </button>
      )}
      {!compact && picture && (
        <button type="button" className={HEAD_BTN} aria-pressed={!!track.hidden} aria-label={`${track.hidden ? "Show" : "Hide"} ${label}`} data-testid={`track-${track.id}-hide`} onClick={() => set({ hidden: !track.hidden }, track.hidden ? "Show track" : "Hide track")}>
          {track.hidden ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
        </button>
      )}
      {!compact && (
        <button type="button" className={HEAD_BTN} aria-pressed={!!track.locked} aria-label={`${track.locked ? "Unlock" : "Lock"} ${label}`} data-testid={`track-${track.id}-lock`} onClick={() => set({ locked: !track.locked }, track.locked ? "Unlock track" : "Lock track")}>
          {track.locked ? <Lock className="h-4 w-4" aria-hidden /> : <Unlock className="h-4 w-4" aria-hidden />}
        </button>
      )}
      <PopMenu label={`${label} options`} items={items} align="start" className={compact ? undefined : "h-8 w-8"} />
    </div>
  );
}
