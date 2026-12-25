"use client";
import { useEffect, useRef, useState } from "react";
import { AudioLines, Blend, Captions, Check, ChevronsLeftRight, Copy, Crop, Film, Gauge, Move, Music, PaintBucket, Palette, RectangleHorizontal, Scissors, Shuffle, Sparkles, Trash2, Type, Volume2, WandSparkles, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { clock } from "@/lib/editor/doc-core";
import { extractAudio, findClip, frameUs, trimEnd, trimStart } from "@/lib/editor/timeline-core";
import { cn } from "@/lib/utils";
import { deleteSelected, duplicateSelected, splitAtPlayhead } from "./actions";
import { usePlayhead } from "./clock";
import { Section } from "./controls";
import { EXTRAS } from "./extras";
import { ClipTool, type ClipPart } from "./Inspector";
import type { TabId } from "./LeftPanel";
import { useEd, type Ed } from "./store";
import { clipName } from "./TimelineParts";
import { secs } from "./view-core";

/**
 * R1579: the tools for what is selected, in one row under the timeline on a phone and a tablet (CapCut's bottom
 * bar). With nothing selected: what can be added, and the canvas. With a video, a photo, a text or a sound: the edits
 * that clip takes, the most used first. A tool with settings opens them in the room under the picture (ToolPanel),
 * so the picture stays in view while they change; a tool that just does something (split, delete) does it at once.
 * On a desktop the inspector shows all of this at once, so the bar is not there.
 */

export type ToolId = ClipPart | "trim";

type Item = { id: string; label: string; icon: LucideIcon; tool?: ToolId; run?: () => void; danger?: boolean };

const BTN = "flex min-h-[52px] min-w-[62px] shrink-0 flex-col items-center justify-center gap-1 rounded-2xl px-2 py-1 text-[11.5px] font-semibold leading-none text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-lime/25 aria-pressed:text-foreground";

/** The tools for the selection as it is now. `open` opens a tool's settings; the rest act at once. */
function itemsFor(ed: Ed, h: { onAdd: (t: TabId) => void; onLibrary: () => void; onCanvas: () => void }): { label: string; items: Item[] } {
  const split: Item = { id: "split", label: "Split", icon: Scissors, run: () => splitAtPlayhead(ed) };
  const trim: Item = { id: "trim", label: "Trim", icon: ChevronsLeftRight, tool: "trim" };
  const fades: Item = { id: "fades", label: "Fades", icon: Blend, tool: "fades" };
  const place: Item = { id: "transform", label: "Position", icon: Move, tool: "transform" };
  const adjust: Item = { id: "adjust", label: "Adjust", icon: Palette, tool: "adjust" };
  const crop: Item = { id: "crop", label: "Crop", icon: Crop, tool: "crop" };
  const speed: Item = { id: "speed", label: "Speed", icon: Gauge, tool: "speed" };
  const volume: Item = { id: "volume", label: "Volume", icon: Volume2, tool: "volume" };
  const join: Item = { id: "transition", label: "Transition", icon: Shuffle, tool: "transition" };
  const dup: Item = { id: "duplicate", label: "Duplicate", icon: Copy, run: () => duplicateSelected(ed) };
  const del: Item = { id: "delete", label: "Delete", icon: Trash2, run: () => deleteSelected(ed), danger: true };

  if (ed.sel.length > 1) return { label: `Tools for ${ed.sel.length} clips`, items: [split, dup, del] };
  const f = ed.sel.length === 1 ? findClip(ed.doc, ed.sel[0]!) : null;
  if (!f) {
    const items: Item[] = [
      { id: "media", label: "Media", icon: Film, run: h.onLibrary },
      { id: "text", label: "Text", icon: Type, run: () => h.onAdd("text") },
      { id: "audio", label: "Audio", icon: Music, run: () => h.onAdd("audio") },
    ];
    if (EXTRAS.captions) items.push({ id: "captions", label: "Captions", icon: Captions, run: () => h.onAdd("captions") });
    if (EXTRAS.smart) items.push({ id: "smart", label: "Smart", icon: Sparkles, run: () => h.onAdd("smart") });
    items.push({ id: "canvas", label: "Canvas", icon: RectangleHorizontal, run: h.onCanvas });
    return { label: "Add to the project", items };
  }
  const id = f.clip.id;
  switch (f.clip.kind) {
    case "video": {
      const apart: Item = {
        id: "extract",
        label: "Separate audio",
        icon: AudioLines,
        run: () => {
          if (ed.apply(extractAudio(ed.peek(), id), "Separate audio", { select: true })) ed.notify("The sound is on its own audio clip now, and the video is muted.", "ok");
        },
      };
      return { label: "Tools for this video", items: [split, trim, speed, volume, apart, fades, crop, place, adjust, join, dup, del].filter((i) => i !== apart || (f.clip.volume ?? 1) > 0) };
    }
    case "image":
      return { label: "Tools for this photo", items: [split, trim, crop, place, adjust, fades, join, dup, del] };
    case "text":
      return {
        label: "Tools for this text",
        items: [{ id: "text", label: "Edit", icon: Type, tool: "text" }, { id: "text-style", label: "Style", icon: PaintBucket, tool: "text-style" }, { id: "text-motion", label: "Motion", icon: WandSparkles, tool: "text-motion" }, place, fades, split, trim, dup, del],
      };
    case "audio":
      return { label: "Tools for this sound", items: [volume, fades, speed, split, trim, dup, del] };
    default:
      return { label: "Tools for this colour", items: [{ id: "color", label: "Colour", icon: PaintBucket, tool: "color" }, place, fades, split, trim, join, dup, del] };
  }
}

export function ContextBar({ tool, onTool, onAdd, onLibrary, onCanvas, className }: { tool: ToolId | null; onTool: (t: ToolId | null) => void; onAdd: (t: TabId) => void; onLibrary: () => void; onCanvas: () => void; className?: string }) {
  const ed = useEd();
  const { label, items } = itemsFor(ed, { onAdd, onLibrary, onCanvas });
  const tools = items.flatMap((i) => (i.tool ? [i.tool] : [])).join(",");
  const row = useRef<HTMLDivElement>(null);
  // More tools past the right edge: that edge fades, so the row reads as one that scrolls.
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const read = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
    read();
    el.addEventListener("scroll", read, { passive: true });
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", read);
      ro.disconnect();
    };
  }, [items.length]);

  // A tool the new selection can't take closes (a text's Style once a video is picked).
  useEffect(() => {
    if (tool && !tools.split(",").includes(tool)) onTool(null);
  }, [tool, tools, onTool]);

  // A new selection starts the row at its first tool.
  const selKey = ed.sel.join(",");
  useEffect(() => {
    row.current?.scrollTo({ left: 0 });
  }, [selKey]);

  /** The arrows (and Home, End) move along the row, as in any toolbar. */
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!/^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) return;
    const btns = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    const n = e.key === "Home" ? 0 : e.key === "End" ? btns.length - 1 : (i + (e.key === "ArrowLeft" ? -1 : 1) + btns.length) % btns.length;
    btns[n]?.focus();
  };

  return (
    <div ref={row} role="toolbar" aria-label={label} data-testid="editor-context-bar" data-lenis-prevent onKeyDown={onKey} className={cn("scrollbar-none flex shrink-0 gap-0.5 overflow-x-auto overscroll-x-contain", more && "[mask-image:linear-gradient(to_right,#000_calc(100%-40px),transparent)]", className)}>
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          data-testid={`editor-tool-btn-${it.id}`}
          aria-pressed={it.tool ? tool === it.tool : undefined}
          onClick={() => (it.tool ? onTool(tool === it.tool ? null : it.tool) : it.run?.())}
          className={cn(BTN, it.danger && "hover:text-destructive")}
        >
          <it.icon className="h-5 w-5 shrink-0" aria-hidden />
          <span className="whitespace-nowrap">{it.label}</span>
        </button>
      ))}
    </div>
  );
}

/** Trim without the timeline: pick a moment inside the clip, then make it the clip's start or end. */
function TrimTool() {
  const ed = useEd();
  const t = usePlayhead(ed.clock, 8);
  const f = ed.sel.length === 1 ? findClip(ed.doc, ed.sel[0]!) : null;
  if (!f) return <p className="rounded-2xl bg-secondary/50 p-3 text-[12.5px] text-muted-foreground">Select a clip first.</p>;
  const c = f.clip;
  const fps = ed.doc.canvas.fps;
  const one = frameUs(1, fps);
  const lo = c.start + one;
  const hi = c.start + c.dur - one;
  const inside = t >= lo && t <= hi;
  const at = Math.min(hi, Math.max(lo, t));
  return (
    <Section title="Trim" testid="editor-trim">
      <p className="text-[12.5px] text-muted-foreground">Move to the moment the clip should start or end, then pick which. Dragging either end of the clip on the timeline works too.</p>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2">
        <label htmlFor="ed-trim-at" className="text-[12.5px] text-muted-foreground">
          Moment in this clip
        </label>
        <output htmlFor="ed-trim-at" className="text-[12.5px] tabular-nums">
          {secs(at - c.start)} s of {secs(c.dur)} s
        </output>
        <input
          id="ed-trim-at"
          type="range"
          min={lo}
          max={Math.max(lo, hi)}
          step={one}
          value={at}
          disabled={hi <= lo}
          data-testid="editor-trim-at"
          onChange={(e) => {
            ed.clock.pause();
            ed.clock.seek(Number(e.target.value));
          }}
          className="col-span-2 mt-1 h-6 w-full accent-[hsl(var(--lime))] touch:h-11"
        />
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <Button variant="subtle" size="sm" disabled={!inside || f.track.locked} data-testid="editor-trim-start" onClick={() => ed.apply(trimStart(ed.peek(), c.id, ed.clock.t), "Trim the start")}>
          Start here
        </Button>
        <Button variant="subtle" size="sm" disabled={!inside || f.track.locked} data-testid="editor-trim-end" onClick={() => ed.apply(trimEnd(ed.peek(), c.id, ed.clock.t, ed.sourceUs), "Trim the end")}>
          End here
        </Button>
      </div>
      <p className="text-[12px] text-muted-foreground">
        Lasts {clock(c.dur)}. {c.dur <= 2 * one ? "This clip is as short as a clip can be." : `Starts at ${secs(c.start)} s on the timeline.`}
      </p>
    </Section>
  );
}

/** A picked tool's settings, in the room under the picture. "Done" goes back to the timeline. */
export function ToolPanel({ tool, onDone, className }: { tool: ToolId; onDone: () => void; className?: string }) {
  const ed = useEd();
  const f = ed.sel.length === 1 ? findClip(ed.doc, ed.sel[0]!) : null;
  const name = f ? clipName(f.clip, f.clip.mediaId ? ed.files.get(f.clip.mediaId) : undefined) : "Nothing selected";
  return (
    <section aria-label={`Settings for ${name}`} data-testid="editor-tool-panel" className={cn("flex min-h-0 flex-col", className)}>
      <div className="flex shrink-0 items-center gap-2 pb-1.5 pl-1">
        <p className="min-w-0 flex-1 truncate text-[13px] font-semibold">{name}</p>
        <Button variant="subtle" size="sm" data-testid="editor-tool-done" onClick={onDone}>
          <Check className="h-4 w-4" aria-hidden />
          Done
        </Button>
      </div>
      <div data-lenis-prevent className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {tool === "trim" ? <TrimTool /> : <ClipTool part={tool} />}
      </div>
    </section>
  );
}
