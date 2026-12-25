"use client";
import { useEffect, useRef, useState } from "react";
import { AudioLines, AudioWaveform, Blend, Captions, Check, ChevronsLeftRight, Copy, Crop, Film, Gauge, Layers, LoaderCircle, Move, Music, PaintBucket, Palette, RectangleHorizontal, Replace, RotateCcw, Scissors, Shuffle, Snowflake, Sparkles, SwatchBook, Timer, Trash2, Type, Volume2, WandSparkles, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { restyleCaptions } from "@/lib/editor/ai-core";
import { DEFAULT_TEXT, MIN_CLIP_US, US, clock, type Clip, type ProjectDoc, type TextStyle } from "@/lib/editor/doc-core";
import { clipsAt, deleteKey, extractAudio, findClip, frameUs, setSpeed, setTransition, trimEnd, trimStart, updateClip, type ClipPatch, type Result } from "@/lib/editor/timeline-core";
import { cn } from "@/lib/utils";
import { deleteSelected, duplicateSelected, splitAtPlayhead } from "./actions";
import { usePlayhead } from "./clock";
import { Section, Seg, Slider } from "./controls";
import { EXTRAS } from "./extras";
import { freezeAtPlayhead } from "./freeze";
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
 *
 * R1580: more tools (freeze frame, replace, reduce noise, the text's font, size, colour and duration, captions with
 * "apply to all", overlays and filters with nothing selected), and every tool's settings end in Cancel, Reset and
 * Apply: Cancel takes the timeline back to how it was when the tool opened.
 */

export type ToolId = ClipPart | "trim" | "duration";

type Item = { id: string; label: string; icon: LucideIcon; tool?: ToolId; run?: () => void; danger?: boolean; /** A switch: on or off. */ on?: boolean; busy?: boolean };

export type BarHandlers = {
  onAdd: (t: TabId) => void;
  onLibrary: () => void;
  onCanvas: () => void;
  /** R1580: the library, to put another file in the selected clip's place. */
  onReplace: () => void;
  /** R1580: the library, to lay a file over the picture on a new track. */
  onOverlay: () => void;
  /** R1580: a tool for a clip the bar picked itself (Filters with nothing selected). */
  onTool: (t: ToolId) => void;
};

const BTN = "flex min-h-[52px] min-w-[62px] shrink-0 flex-col items-center justify-center gap-1 rounded-2xl px-2 py-1 text-[11.5px] font-semibold leading-none text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 aria-pressed:bg-lime/25 aria-pressed:text-foreground";

/** The picture on top at the playhead: the clip Filters opens with nothing selected. */
export function topPictureAt(doc: ProjectDoc, t: number): Clip | null {
  const order = doc.tracks.map((x) => x.id);
  const under = clipsAt(doc, t).filter((c) => c.kind === "video" || c.kind === "image");
  const hidden = new Set(doc.tracks.filter((x) => x.hidden).map((x) => x.id));
  const on = under.filter((c) => !hidden.has(doc.tracks.find((x) => x.clips.includes(c))!.id));
  const rank = (c: Clip) => order.indexOf(doc.tracks.find((x) => x.clips.includes(c))!.id);
  return on.sort((a, b) => rank(b) - rank(a))[0] ?? null;
}

/** The tools for the selection as it is now. `tool` opens a tool's settings; the rest act at once. */
function itemsFor(ed: Ed, h: BarHandlers, busy: string | null, run: (id: string, job: () => Promise<unknown>) => void): { label: string; items: Item[] } {
  const split: Item = { id: "split", label: "Split", icon: Scissors, run: () => splitAtPlayhead(ed) };
  const trim: Item = { id: "trim", label: "Trim", icon: ChevronsLeftRight, tool: "trim" };
  const length: Item = { id: "duration", label: "Duration", icon: Timer, tool: "duration" };
  const fades: Item = { id: "fades", label: "Fades", icon: Blend, tool: "fades" };
  const place: Item = { id: "transform", label: "Position", icon: Move, tool: "transform" };
  const adjust: Item = { id: "adjust", label: "Adjust", icon: Palette, tool: "adjust" };
  const crop: Item = { id: "crop", label: "Crop", icon: Crop, tool: "crop" };
  const speed: Item = { id: "speed", label: "Speed", icon: Gauge, tool: "speed" };
  const volume: Item = { id: "volume", label: "Volume", icon: Volume2, tool: "volume" };
  const join: Item = { id: "transition", label: "Transition", icon: Shuffle, tool: "transition" };
  const swap: Item = { id: "replace", label: "Replace", icon: Replace, run: h.onReplace };
  const dup: Item = { id: "duplicate", label: "Duplicate", icon: Copy, run: () => duplicateSelected(ed) };
  const del: Item = { id: "delete", label: "Delete", icon: Trash2, run: () => deleteSelected(ed), danger: true };
  const edit: Item = { id: "text", label: "Edit", icon: Type, tool: "text" };
  const font: Item = { id: "text-font", label: "Font", icon: Type, tool: "text-font" };
  const size: Item = { id: "text-size", label: "Size", icon: ChevronsLeftRight, tool: "text-size" };
  const colour: Item = { id: "text-color", label: "Colour", icon: PaintBucket, tool: "text-color" };
  const look: Item = { id: "text-style", label: "Style", icon: PaintBucket, tool: "text-style" };
  const motion: Item = { id: "text-motion", label: "Animation", icon: WandSparkles, tool: "text-motion" };

  if (ed.sel.length > 1) return { label: `Tools for ${ed.sel.length} clips`, items: [split, dup, del] };
  const f = ed.sel.length === 1 ? findClip(ed.doc, ed.sel[0]!) : null;
  if (!f) {
    const items: Item[] = [
      { id: "media", label: "Media", icon: Film, run: h.onLibrary },
      { id: "text", label: "Text", icon: Type, run: () => h.onAdd("text") },
      { id: "audio", label: "Audio", icon: Music, run: () => h.onAdd("audio") },
    ];
    if (EXTRAS.captions) items.push({ id: "captions", label: "Captions", icon: Captions, run: () => h.onAdd("captions") });
    items.push({ id: "overlay", label: "Overlay", icon: Layers, run: h.onOverlay });
    items.push({
      id: "filters",
      label: "Filters",
      icon: SwatchBook,
      run: () => {
        const c = topPictureAt(ed.peek(), ed.clock.t);
        if (!c) return ed.notify("Move the playhead over a video or a photo first.", "info");
        ed.select([c.id]);
        h.onTool("adjust");
      },
    });
    if (EXTRAS.smart) items.push({ id: "smart", label: "Smart", icon: Sparkles, run: () => h.onAdd("smart") });
    items.push({ id: "canvas", label: "Canvas", icon: RectangleHorizontal, run: h.onCanvas });
    return { label: "Add to the project", items };
  }
  const c = f.clip;
  const id = c.id;
  switch (c.kind) {
    case "video": {
      const apart: Item = {
        id: "extract",
        label: "Separate audio",
        icon: AudioLines,
        run: () => {
          if (ed.apply(extractAudio(ed.peek(), id), "Separate audio", { select: true })) ed.notify("The sound is on its own audio clip now, and the video is muted.", "ok");
        },
      };
      const freeze: Item = { id: "freeze", label: busy === "freeze" ? "Freezing" : "Freeze frame", icon: busy === "freeze" ? LoaderCircle : Snowflake, busy: busy === "freeze", run: () => run("freeze", () => freezeAtPlayhead(ed, id)) };
      return { label: "Tools for this video", items: [split, trim, speed, volume, apart, freeze, fades, crop, place, adjust, swap, join, dup, del].filter((i) => i !== apart || (c.volume ?? 1) > 0) };
    }
    case "image":
      return { label: "Tools for this photo", items: [split, trim, length, crop, place, adjust, fades, swap, join, dup, del] };
    case "text": {
      if (c.captionOf) {
        const all: Item = {
          id: "captions-all",
          label: "Apply to all",
          icon: Copy,
          run: () => {
            const now = findClip(ed.peek(), id)?.clip;
            if (!now) return;
            if (ed.apply(restyleCaptions(ed.peek(), { style: now.style ?? DEFAULT_TEXT, transform: now.transform }), "Style every caption")) ed.notify("Every caption has this look and place now.", "ok");
          },
        };
        const items: Item[] = [{ ...edit, label: "Edit caption" }];
        if (EXTRAS.captions) items.push({ id: "captions-edit", label: "All captions", icon: Captions, run: () => h.onAdd("captions") });
        items.push(look, font, size, colour, place, { ...length, label: "Timing" }, all, del);
        return { label: "Tools for this caption", items };
      }
      return { label: "Tools for this text", items: [edit, font, size, colour, look, motion, place, length, fades, split, dup, del] };
    }
    case "audio": {
      const noise: Item = { id: "enhance", label: "Reduce noise", icon: AudioWaveform, on: !!c.enhance, run: () => ed.apply(updateClip(ed.peek(), id, { enhance: !c.enhance }), c.enhance ? "Sound as recorded" : "Reduce noise") };
      return { label: "Tools for this sound", items: [volume, fades, speed, noise, split, trim, dup, del] };
    }
    default:
      return { label: "Tools for this colour", items: [{ id: "color", label: "Colour", icon: PaintBucket, tool: "color" }, place, fades, length, split, trim, join, dup, del] };
  }
}

export function ContextBar({ tool, onTool, onAdd, onLibrary, onCanvas, onReplace, onOverlay, className }: { tool: ToolId | null; onTool: (t: ToolId | null) => void; onAdd: (t: TabId) => void; onLibrary: () => void; onCanvas: () => void; onReplace: () => void; onOverlay: () => void; className?: string }) {
  const ed = useEd();
  // R1580: a tool that takes a moment (Freeze frame) says so on its button, and the others wait.
  const [busy, setBusy] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const run = (id: string, job: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(id);
    void job().finally(() => alive.current && setBusy(null));
  };
  const { label, items } = itemsFor(ed, { onAdd, onLibrary, onCanvas, onReplace, onOverlay, onTool }, busy, run);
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
    <div ref={row} role="toolbar" aria-label={label} aria-busy={busy ? true : undefined} data-testid="editor-context-bar" data-lenis-prevent onKeyDown={onKey} className={cn("scrollbar-none flex shrink-0 gap-0.5 overflow-x-auto overscroll-x-contain", more && "[mask-image:linear-gradient(to_right,#000_calc(100%-40px),transparent)]", className)}>
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          data-testid={`editor-tool-btn-${it.id}`}
          aria-pressed={it.tool ? tool === it.tool : it.on}
          disabled={!!busy && !it.busy}
          onClick={() => (it.tool ? onTool(tool === it.tool ? null : it.tool) : it.run?.())}
          className={cn(BTN, it.danger && "hover:text-destructive")}
        >
          <it.icon className={cn("h-5 w-5 shrink-0", it.busy && "motion-safe:animate-spin")} aria-hidden />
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

const LENGTHS = [1, 2, 3, 5, 10] as const;
const DURATION_MAX_S = 60;

/** R1580: how long a photo, a text or a colour lasts, in seconds. Its start stays; it stops at the next clip on its track. */
function DurationTool() {
  const ed = useEd();
  const f = ed.sel.length === 1 ? findClip(ed.doc, ed.sel[0]!) : null;
  if (!f) return <p className="rounded-2xl bg-secondary/50 p-3 text-[12.5px] text-muted-foreground">Select a clip first.</p>;
  const c = f.clip;
  const set = (s: number, merge?: boolean) => ed.apply(trimEnd(ed.peek(), c.id, c.start + Math.round(s * US), ed.sourceUs), "Duration", merge ? { merge: `duration:${c.id}`, quiet: true } : {});
  const now = secs(c.dur);
  return (
    <Section title={c.captionOf ? "Timing" : "Duration"} testid="editor-duration">
      <Seg label="Quick lengths" value={(LENGTHS as readonly number[]).includes(now) ? now : null} options={LENGTHS.map((s) => ({ value: s as number, label: `${s} s` }))} onChange={(s) => set(s)} testid="editor-duration-presets" />
      <Slider label="Lasts" min={Math.ceil((MIN_CLIP_US / US) * 10) / 10} max={Math.max(DURATION_MAX_S, Math.ceil(now))} step={0.1} value={now} show={`${now} s`} onChange={(s) => set(s, true)} onDone={ed.seal} disabled={f.track.locked} testid="editor-duration-slider" />
      <p className="text-[12px] text-muted-foreground">Starts at {secs(c.start)} s on the timeline. It can't run into the next clip on its track; move that one first.</p>
    </Section>
  );
}

/* ------------------------------------------------------------------ Reset, per tool */

const textReset: Partial<Record<ToolId, (s: TextStyle) => TextStyle>> = {
  "text-font": (s) => ({ ...s, font: DEFAULT_TEXT.font, weight: DEFAULT_TEXT.weight, upper: DEFAULT_TEXT.upper, italic: DEFAULT_TEXT.italic }),
  "text-size": (s) => ({ ...s, size: DEFAULT_TEXT.size }),
  "text-color": (s) => ({ ...s, color: DEFAULT_TEXT.color }),
  "text-style": (s) => ({ ...s, bg: DEFAULT_TEXT.bg, bgOpacity: DEFAULT_TEXT.bgOpacity, stroke: DEFAULT_TEXT.stroke, strokeW: DEFAULT_TEXT.strokeW, shadow: DEFAULT_TEXT.shadow }),
  "text-motion": (s) => ({ ...s, lineHeight: DEFAULT_TEXT.lineHeight, letter: DEFAULT_TEXT.letter, maxW: DEFAULT_TEXT.maxW, animIn: DEFAULT_TEXT.animIn, animOut: DEFAULT_TEXT.animOut }),
};

/** What Reset does for a tool on a clip: the tool's own settings back to where a new clip starts. Null: nothing to reset. */
export function resetTool(doc: ProjectDoc, tool: ToolId, id: string): Result | null {
  const c = findClip(doc, id)?.clip;
  if (!c) return null;
  const patch = (p: ClipPatch) => updateClip(doc, id, p);
  switch (tool) {
    case "speed":
      return setSpeed(doc, id, 1);
    case "volume":
      return patch({ volume: null, enhance: null });
    case "fades":
      return patch({ fadeIn: null, fadeOut: null });
    case "crop":
      return patch({ crop: null, fit: null });
    case "adjust":
      return patch({ adjust: null });
    case "transition":
      return setTransition(doc, id, null);
    case "transform": {
      const base = c.keys?.length ? deleteKey(doc, id) : ({ ok: true, doc, ids: [id] } as Result);
      return base.ok ? updateClip(base.doc, id, { transform: null, opacity: null }) : base;
    }
    default: {
      const fn = textReset[tool];
      return fn && c.kind === "text" ? patch({ style: fn(c.style ?? DEFAULT_TEXT) }) : null;
    }
  }
}

const sameClip = (a: ProjectDoc, b: ProjectDoc, id: string) => JSON.stringify(findClip(a, id)?.clip ?? null) === JSON.stringify(findClip(b, id)?.clip ?? null);

/**
 * A picked tool's settings, in the room under the picture. They change the clip as they move, so the picture shows
 * them at once. R1580: Cancel takes the timeline back to how it was when the tool opened (one step, dropped from the
 * history), Reset puts this tool's settings back to a new clip's, Apply keeps what is there and closes the tool.
 */
export function ToolPanel({ tool, onDone, className }: { tool: ToolId; onDone: () => void; className?: string }) {
  const ed = useEd();
  const f = ed.sel.length === 1 ? findClip(ed.doc, ed.sel[0]!) : null;
  const name = f ? clipName(f.clip, f.clip.mediaId ? ed.files.get(f.clip.mediaId) : undefined) : "Nothing selected";
  const key = `${tool}|${ed.sel.join(",")}`;
  // The timeline when this tool opened on this clip: what Cancel goes back to.
  const mark = useRef({ key, doc: ed.peek() });
  if (mark.current.key !== key) mark.current = { key, doc: ed.peek() };
  const changed = ed.doc !== mark.current.doc;
  const reset = f ? resetTool(ed.doc, tool, f.clip.id) : null;
  const canReset = !!reset && reset.ok && !f!.track.locked && !sameClip(reset.doc, ed.doc, f!.clip.id);
  const cancel = () => {
    ed.seal();
    if (changed) ed.rewind(mark.current.doc);
    onDone();
  };
  const apply = () => {
    ed.seal();
    onDone();
  };
  return (
    <section aria-label={`Settings for ${name}`} data-testid="editor-tool-panel" className={cn("flex min-h-0 flex-col", className)}>
      <div className="flex shrink-0 items-center gap-1 pb-1.5 pl-1">
        <p className="min-w-0 flex-1 truncate text-[13px] font-semibold">{name}</p>
        {reset && (
          <Button variant="ghost" size="sm" disabled={!canReset} data-testid="editor-tool-reset" onClick={() => reset.ok && ed.apply(reset, "Reset")}>
            <RotateCcw className="h-4 w-4" aria-hidden />
            <span className="max-[359px]:sr-only">Reset</span>
          </Button>
        )}
        <Button variant="ghost" size="sm" data-testid="editor-tool-cancel" onClick={cancel} title={changed ? "Undo what this tool changed, then close it" : "Close"}>
          <X className="h-4 w-4" aria-hidden />
          <span className="max-[359px]:sr-only">Cancel</span>
        </Button>
        <Button variant="lime" size="sm" data-testid="editor-tool-done" onClick={apply}>
          <Check className="h-4 w-4" aria-hidden />
          Apply
        </Button>
      </div>
      <div data-lenis-prevent className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {tool === "trim" ? <TrimTool /> : tool === "duration" ? <DurationTool /> : <ClipTool part={tool} />}
      </div>
    </section>
  );
}
