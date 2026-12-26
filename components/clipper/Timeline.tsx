"use client";
import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { mmss } from "@/lib/clipper/executor-core";
import { cn } from "@/lib/utils";
import { clockTenths } from "./setup-core";

/**
 * R1590: the Clipper's timeline. The video's length as one bar: the parts (or the hand-set clips) as blocks on it,
 * each split point (or clip edge) a handle that drags with a finger or a mouse and moves with the arrow keys, and the
 * playhead. A click on the bar moves the video there. Every handle is a slider with its time in words, so the bar
 * works without a pointer and without seeing the colours.
 */

export type TimelineSegment = { id: string; start: number; end: number; label: string; tone?: "a" | "b" | "picked" | "off" };
export type TimelineHandle = { id: string; at: number; label: string; min: number; max: number };

const pct = (t: number, d: number) => `${d > 0 ? Math.min(100, Math.max(0, (t / d) * 100)) : 0}%`;

const TONE: Record<NonNullable<TimelineSegment["tone"]>, string> = {
  a: "bg-lime/30",
  b: "bg-lime/15",
  picked: "bg-lime/40 ring-2 ring-inset ring-lime",
  off: "bg-foreground/10",
};

export function Timeline({
  duration,
  segments,
  handles,
  playhead,
  onSeek,
  onMove,
  onRemove,
  label,
  step = 0.5,
  className,
}: {
  duration: number;
  segments: readonly TimelineSegment[];
  handles: readonly TimelineHandle[];
  playhead: number;
  onSeek: (t: number) => void;
  /** `done` is the end of a drag (or a key press): the moment to save. */
  onMove: (id: string, at: number, done: boolean) => void;
  onRemove?: (id: string) => void;
  label: string;
  /** Seconds an arrow key moves a handle; Shift moves ten times as far. */
  step?: number;
  className?: string;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string | null; at: number } | null>(null);
  const timeAt = (clientX: number) => {
    const r = bar.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return 0;
    return Math.min(duration, Math.max(0, ((clientX - r.left) / r.width) * duration));
  };
  const dense = handles.length > 24;

  const down = (e: PointerEvent<HTMLElement>, id: string | null) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const at = timeAt(e.clientX);
    drag.current = { id, at };
    if (id === null) onSeek(at);
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    d.at = timeAt(e.clientX);
    if (d.id === null) onSeek(d.at);
    else onMove(d.id, d.at, false);
  };
  const up = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d?.id) onMove(d.id, d.at, true);
  };

  const keys = (e: KeyboardEvent<HTMLButtonElement>, h: TimelineHandle) => {
    const big = e.shiftKey ? 10 : 1;
    let at: number | null = null;
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") at = h.at - step * big;
    else if (e.key === "ArrowRight" || e.key === "ArrowUp") at = h.at + step * big;
    else if (e.key === "PageDown") at = h.at - 10;
    else if (e.key === "PageUp") at = h.at + 10;
    else if (e.key === "Home") at = h.min;
    else if (e.key === "End") at = h.max;
    else if ((e.key === "Delete" || e.key === "Backspace") && onRemove) {
      e.preventDefault();
      onRemove(h.id);
      return;
    } else if (e.key === "Enter") {
      e.preventDefault();
      onSeek(h.at);
      return;
    }
    if (at === null) return;
    e.preventDefault();
    onMove(h.id, Math.min(h.max, Math.max(h.min, at)), true);
  };

  return (
    <div className={cn("select-none", className)}>
      <div
        ref={bar}
        role="group"
        aria-label={label}
        className="relative h-16 cursor-pointer touch-none rounded-2xl bg-secondary/70 hairline"
        onPointerDown={(e) => down(e, null)}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        {segments.map((s) => {
          const wide = duration > 0 && (s.end - s.start) / duration > 0.045;
          return (
            <div key={s.id} aria-hidden className={cn("absolute inset-y-2 overflow-hidden rounded-[10px]", TONE[s.tone ?? "a"])} style={{ left: pct(s.start, duration), width: `calc(${pct(s.end - s.start, duration)} - 2px)` }}>
              {wide && <span className="absolute left-1.5 top-1 text-[11px] font-semibold tabular-nums text-foreground/80">{s.label}</span>}
            </div>
          );
        })}
        <div aria-hidden className="pointer-events-none absolute inset-y-0 z-10 w-0.5 -translate-x-1/2 bg-foreground" style={{ left: pct(playhead, duration) }}>
          <span className="absolute -top-1 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rounded-full bg-foreground" />
        </div>
        {handles.map((h) => (
          <button
            key={h.id}
            type="button"
            role="slider"
            aria-label={h.label}
            aria-valuemin={Math.round(h.min * 10) / 10}
            aria-valuemax={Math.round(h.max * 10) / 10}
            aria-valuenow={Math.round(h.at * 10) / 10}
            aria-valuetext={clockTenths(h.at)}
            aria-keyshortcuts={onRemove ? "Delete" : undefined}
            title={`${h.label}: ${clockTenths(h.at)}`}
            onPointerDown={(e) => down(e, h.id)}
            onPointerMove={(e) => (e.stopPropagation(), move(e))}
            onPointerUp={(e) => (e.stopPropagation(), up(e))}
            onPointerCancel={(e) => (e.stopPropagation(), up(e))}
            onKeyDown={(e) => keys(e, h)}
            className={cn(
              "group absolute inset-y-0 z-20 grid -translate-x-1/2 cursor-ew-resize touch-none place-items-center rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring",
              dense ? "w-5" : "w-11",
            )}
            style={{ left: pct(h.at, duration) }}
          >
            <span aria-hidden className="h-full w-1 rounded-full bg-foreground/85 group-hover:bg-foreground group-focus-visible:bg-foreground" />
            <span aria-hidden className={cn("absolute top-1/2 h-5 -translate-y-1/2 rounded-md bg-background shadow-sm ring-1 ring-foreground/40", dense ? "w-2.5" : "w-3.5")} />
          </button>
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-[12px] tabular-nums text-muted-foreground" aria-hidden>
        <span>0:00</span>
        <span>{mmss(duration / 2)}</span>
        <span>{mmss(duration)}</span>
      </div>
    </div>
  );
}
