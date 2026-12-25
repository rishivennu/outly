"use client";
import { useEffect, useRef, useState } from "react";
import { Captions, Film, ImageIcon, Music, Palette, Plus, Shuffle, Sparkles, Square, Type, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DEFAULT_TEXT, clock, docMediaIds, fileUs, type Clip, type TextStyle } from "@/lib/editor/doc-core";
import type { EditorFile } from "@/lib/editor/projects";
import { addColorClip, addFileClip, addFileClips, addOverlay, addTextClip, findClip, replaceMedia } from "@/lib/editor/timeline-core";
import type { LibraryFile } from "@/lib/media/library-core";
import { cn } from "@/lib/utils";
import { DRAG_MEDIA } from "./actions";
import { usePlayhead } from "./clock";
import { Section } from "./controls";
import { EXTRAS, type PanelProps } from "./extras";
import { FilePicker } from "./FilePicker";
import { AdjustPanel, LookPicker, TransitionPanel } from "./panels";
import { fileFromLibrary, useEd, type Ed, type MediaInfo } from "./store";

/**
 * R1563: what can go on the timeline. Media (the project's files and the library), Text presets, Audio, and for
 * the selected clip Transitions and Adjust. Captions and Smart tools appear only when their part is plugged in
 * (components/editor/extras.tsx), so there is never a tab that leads nowhere.
 */

export type TabId = "media" | "text" | "audio" | "transitions" | "adjust" | "captions" | "smart";
/** Which library window is open: files to place, a video to take the sound of, a file for the selected clip (R1580), or one to lay over the picture (R1580). */
export type Picking = null | "media" | "audio" | "replace" | "overlay";
const PICK_TITLE: Record<Exclude<Picking, null>, string> = { media: "Add to the timeline", audio: "Pick a video to use its sound", replace: "Replace the clip with", overlay: "Lay over the picture" };
const TABS: readonly { id: TabId; label: string; icon: LucideIcon }[] = [
  { id: "media", label: "Media", icon: Film },
  { id: "text", label: "Text", icon: Type },
  { id: "audio", label: "Audio", icon: Music },
  { id: "transitions", label: "Transitions", icon: Shuffle },
  { id: "adjust", label: "Adjust", icon: Palette },
  { id: "captions", label: "Captions", icon: Captions },
  { id: "smart", label: "Smart tools", icon: Sparkles },
];

type Preset = { id: string; label: string; text: string; style: TextStyle; /** How far below the middle it sits, as a share of the canvas height. */ down?: number };
const TEXT_PRESETS: readonly Preset[] = [
  { id: "title", label: "Title", text: "Your title", style: { ...DEFAULT_TEXT, size: 110, weight: 900 } },
  { id: "subtitle", label: "Subtitle", text: "A line under the title", style: { ...DEFAULT_TEXT, size: 56, weight: 500 }, down: 0.08 },
  { id: "caption", label: "Caption", text: "What is being said", style: { ...DEFAULT_TEXT, size: 60, shadow: false, bg: "#000000", bgOpacity: 0.6 }, down: 0.3 },
  { id: "poster", label: "Poster", text: "Big news", style: { ...DEFAULT_TEXT, font: "Bebas Neue", weight: 400, size: 170, upper: true, letter: 0.04 } },
  { id: "outline", label: "Outline", text: "Stand out", style: { ...DEFAULT_TEXT, size: 96, weight: 900, color: "#ffe14a", stroke: "#000000", strokeW: 6, animIn: "pop" } },
  { id: "telugu", label: "Telugu title", text: "\u0c2e\u0c40 \u0c36\u0c40\u0c30\u0c4d\u0c37\u0c3f\u0c15", style: { ...DEFAULT_TEXT, font: "Noto Sans Telugu", weight: 700, size: 96 } },
];

const HINT = "rounded-2xl bg-secondary/50 p-3 text-[12.5px] text-muted-foreground";
const CARD = "group relative overflow-hidden rounded-xl bg-secondary/50 text-left hairline transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** The first picture of a working copy's thumbnail sheet, at its own shape inside the card. */
function StripFirst({ url, strip, ratio }: { url: string; strip: NonNullable<MediaInfo["strip"]>; ratio: number }) {
  const wide = ratio >= 16 / 9;
  return (
    <span className="grid h-full w-full place-items-center overflow-hidden" aria-hidden>
      <span className="block bg-no-repeat" style={{ aspectRatio: String(ratio), width: wide ? "100%" : undefined, height: wide ? undefined : "100%", backgroundImage: `url(${JSON.stringify(url)})`, backgroundSize: `${strip.cols * 100}% ${strip.rows * 100}%`, backgroundPosition: "0 0" }} />
    </span>
  );
}

function FileCard({ file, info, audio, onAdd }: { file: EditorFile; info?: MediaInfo; audio?: boolean; onAdd: (f: EditorFile) => void }) {
  const len = file.kind === "image" ? "Photo" : clock(fileUs({ kind: "video", duration: file.duration }));
  // No thumbnail yet: the working copy's first strip picture stands in, so the card still shows what is in it.
  const strip = !file.thumbnailUrl && info?.stripUrl && info.strip ? { url: info.stripUrl, strip: info.strip } : null;
  const w = strip?.strip.w ?? info?.width ?? file.width;
  const h = strip?.strip.h ?? info?.height ?? file.height;
  const ratio = w && h ? w / h : 16 / 9;
  return (
    <button type="button" draggable onDragStart={(e) => e.dataTransfer.setData(DRAG_MEDIA, audio ? `audio:${file.id}` : file.id)} onClick={() => onAdd(file)} data-testid={`editor-file-${file.id}`} aria-label={audio ? `Add the sound of ${file.name} at the playhead` : `Add ${file.name} at the playhead`} className={CARD}>
      <span className={cn("block bg-muted", audio ? "hidden" : "aspect-video")}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {file.thumbnailUrl ? <img src={file.thumbnailUrl} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" /> : strip ? <StripFirst url={strip.url} strip={strip.strip} ratio={ratio} /> : <span className="grid h-full place-items-center text-muted-foreground">{file.kind === "image" ? <ImageIcon className="h-5 w-5" aria-hidden /> : <Film className="h-5 w-5" aria-hidden />}</span>}
      </span>
      <span className="flex min-h-11 items-center gap-2 px-2 py-1.5">
        {audio && <Music className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12px] font-medium">{file.name}</span>
          <span className="block text-[11.5px] text-muted-foreground">{len}</span>
        </span>
        <Plus className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden />
      </span>
    </button>
  );
}

/** A plugged-in part, given the timeline and a way to change it. */
function Extra({ ed, render }: { ed: Ed; render: (p: PanelProps) => React.ReactNode }) {
  const playheadUs = usePlayhead(ed.clock, 4);
  return <>{render({ projectId: ed.id, revision: ed.revision, doc: ed.doc, selection: ed.sel, playheadUs, apply: (next, label) => ed.apply(next, label, { select: true }), ensureSaved: ed.ensureSaved })}</>;
}

/**
 * R1579: the tab and the library window can be held by the screen (`tab`, `picking`), so the tool bar on a phone
 * can open Text or the library straight away; left out, the panel keeps them itself.
 */
export function LeftPanel({ className, tab: tabIn, onTab, picking: pickIn, onPicking }: { className?: string; tab?: TabId; onTab?: (t: TabId) => void; picking?: Picking; onPicking?: (p: Picking) => void }) {
  const ed = useEd();
  const [ownTab, setOwnTab] = useState<TabId>("media");
  const [ownPick, setOwnPick] = useState<Picking>(null);
  const tab = tabIn ?? ownTab;
  const setTab = onTab ?? setOwnTab;
  const picking = pickIn !== undefined ? pickIn : ownPick;
  const setPicking = onPicking ?? setOwnPick;
  const tabs = TABS.filter((t) => (t.id === "captions" ? !!EXTRAS.captions : t.id === "smart" ? !!EXTRAS.smart : true));
  const active = tabs.find((t) => t.id === tab) ?? tabs[0]!;

  /* Every tab stays in view: with names while they fit, as icons (named in the tooltip and to screen readers) when they don't. */
  const listRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const need = useRef(0);
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const fit = () => {
      if (!compact) {
        if (el.scrollWidth > el.clientWidth + 1) {
          need.current = el.scrollWidth;
          setCompact(true);
        }
      } else if (el.clientWidth >= need.current) setCompact(false);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [compact, tabs.length]);
  const files = [...ed.files.values()];
  const videos = files.filter((f) => f.kind === "video");
  const gone = docMediaIds(ed.doc).filter((id) => !ed.files.has(id)).length;
  const picked = ed.sel.length === 1 ? findClip(ed.doc, ed.sel[0]!)?.clip : undefined;
  const visual: Clip | undefined = picked && picked.kind !== "audio" ? picked : undefined;

  const addFile = (f: EditorFile, as?: "audio") => ed.apply(addFileClip(ed.peek(), f, { at: ed.clock.t, as }), `Add ${f.name}`, { select: true });
  const fromLibrary = (f: LibraryFile) => {
    const file = fileFromLibrary(f);
    const mode = picking;
    const as = mode === "audio" ? "audio" : undefined;
    setPicking(null);
    if (!file) return ed.notify("The Editor places videos and photos. Pick one of those.", "info");
    if (mode === "replace") {
      const target = ed.sel.length === 1 ? ed.sel[0]! : null;
      if (!target) return ed.notify("Select the clip to replace first.", "info");
      ed.addFile(file);
      if (ed.apply(replaceMedia(ed.peek(), target, file, ed.sourceUs), `Replace with ${file.name}`, { select: true })) ed.notify(`The clip shows ${file.name} now, with its place and settings kept.`, "ok");
      return;
    }
    if (mode === "overlay") {
      ed.addFile(file);
      ed.apply(addOverlay(ed.peek(), file, ed.clock.t), `Overlay ${file.name}`, { select: true });
      return;
    }
    if (as && file.kind !== "video") return ed.notify("A photo has no sound. Pick a video to use its sound.", "info");
    ed.addFile(file);
    addFile(file, as);
  };
  /** R1579: several from the library at once, in the order they were ticked, at the playhead or after the last clip. */
  const fromLibraryMany = (list: LibraryFile[], where: "playhead" | "end") => {
    setPicking(null);
    const got = list.flatMap((f) => {
      const x = fileFromLibrary(f);
      return x ? [x] : [];
    });
    if (!got.length) return ed.notify("The Editor places videos and photos. Pick one of those.", "info");
    for (const x of got) ed.addFile(x);
    ed.apply(addFileClips(ed.peek(), got, { at: where === "playhead" ? ed.clock.t : undefined }), got.length === 1 ? `Add ${got[0]!.name}` : `Add ${got.length} files`, { select: true });
  };
  const addText = (p: Preset) => {
    const H = ed.peek().canvas.height;
    ed.apply(addTextClip(ed.peek(), { text: p.text, style: p.style, transform: p.down ? { x: 0, y: Math.round(H * p.down), scale: 1, rotation: 0 } : undefined }, { at: ed.clock.t }), `Add ${p.label.toLowerCase()}`, { select: true });
  };

  return (
    <div className={cn("flex min-h-0 flex-col", className)} data-testid="editor-left">
      <div ref={listRef} role="tablist" aria-label="Add to the timeline" data-compact={compact || undefined} className={cn("shrink-0 gap-1 overflow-hidden p-0.5", compact ? "grid auto-cols-fr grid-flow-col" : "flex")}>
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`ed-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls="ed-tabpanel"
            aria-label={compact ? t.label : undefined}
            title={compact ? t.label : undefined}
            data-testid={`editor-tab-${t.id}`}
            onClick={() => setTab(t.id)}
            className={cn("inline-flex h-9 min-w-0 shrink-0 items-center justify-center gap-1.5 rounded-full text-[12.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11", compact ? "px-0" : "px-3", tab === t.id ? "bg-foreground text-background" : "bg-secondary/60 text-muted-foreground hover:text-foreground")}
          >
            <t.icon className="h-4 w-4 shrink-0" aria-hidden />
            {!compact && t.label}
          </button>
        ))}
      </div>
      {compact ? (
        <p className="shrink-0 px-1 pb-1.5 pt-2 text-[13px] font-semibold" aria-hidden>
          {active.label}
        </p>
      ) : (
        <span className="block h-2 shrink-0" aria-hidden />
      )}
      <div role="tabpanel" id="ed-tabpanel" aria-labelledby={`ed-tab-${tab}`} data-lenis-prevent className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain pr-0.5">
        {tab === "media" && (
          <>
            <div className="flex flex-wrap gap-1.5">
              <Button variant="lime" size="sm" onClick={() => setPicking("media")} data-testid="editor-add-media">
                <Plus className="h-4 w-4" aria-hidden />
                Add from library
              </Button>
              <Button variant="subtle" size="sm" onClick={() => ed.apply(addColorClip(ed.peek(), "#000000", { at: ed.clock.t }), "Add colour", { select: true })} data-testid="editor-add-color">
                <Square className="h-4 w-4" aria-hidden />
                Plain colour
              </Button>
            </div>
            {gone > 0 && <p className="rounded-2xl bg-destructive/10 p-3 text-[12.5px] text-destructive">{gone === 1 ? "1 file this project uses is" : `${gone} files this project uses are`} no longer in your library. Those clips show blank; delete them or restore the file from Trash in Content.</p>}
            {files.length === 0 ? (
              <p className={HINT}>Add a video or photo from your library. It lands on the timeline at the playhead.</p>
            ) : (
              <>
                <p className="text-[12px] text-muted-foreground">In this project. Click one to add it at the playhead, or drag it onto a track.</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {files.map((f) => (
                    <FileCard key={f.id} file={f} info={ed.info.get(f.id)} onAdd={(x) => addFile(x)} />
                  ))}
                </div>
              </>
            )}
          </>
        )}
        {tab === "text" && (
          <>
            <p className="text-[12px] text-muted-foreground">Pick a style. It lands at the playhead; change the words and the look in the inspector.</p>
            <div className="grid grid-cols-2 gap-1.5">
              {TEXT_PRESETS.map((p) => (
                <button key={p.id} type="button" onClick={() => addText(p)} data-testid={`editor-text-${p.id}`} aria-label={`Add text: ${p.label}`} className={CARD}>
                  <span className="grid h-16 place-items-center bg-[#16181c] px-2">
                    <span className="max-w-full truncate text-[15px] leading-tight" style={{ color: p.style.color, fontWeight: p.style.weight, textTransform: p.style.upper ? "uppercase" : undefined, letterSpacing: p.style.letter ? `${p.style.letter}em` : undefined, background: p.style.bg ?? undefined, padding: p.style.bg ? "2px 6px" : undefined, borderRadius: 4, WebkitTextStroke: p.style.strokeW ? "0.6px #000" : undefined }}>
                      {p.text}
                    </span>
                  </span>
                  <span className="block px-2 py-1.5 text-[12px] font-medium">{p.label}</span>
                </button>
              ))}
            </div>
          </>
        )}
        {tab === "audio" && (
          <>
            <p className={HINT}>Your library holds videos and photos, not sound files yet. To use music or a voice recording, add the video it is in: only its sound goes on an audio track, where you can trim it, fade it and set its level.</p>
            <Button variant="subtle" size="sm" onClick={() => setPicking("audio")} data-testid="editor-add-audio">
              <Plus className="h-4 w-4" aria-hidden />
              Sound from a library video
            </Button>
            {videos.length > 0 && (
              <div className="grid gap-1.5">
                {videos.map((f) => (
                  <FileCard key={f.id} file={f} audio onAdd={(x) => addFile(x, "audio")} />
                ))}
              </div>
            )}
          </>
        )}
        {tab === "transitions" && (visual ? <TransitionPanel clip={visual} /> : <p className={HINT}>Select the clip the transition leads into. It joins that clip to the one right before it on the same track.</p>)}
        {tab === "adjust" &&
          (visual ? (
            <>
              <Section title="Looks">
                <LookPicker clip={visual} />
              </Section>
              <AdjustPanel clip={visual} />
            </>
          ) : (
            <p className={HINT}>Select a video, photo or text clip to change its colours.</p>
          ))}
        {tab === "captions" && EXTRAS.captions && <Extra ed={ed} render={EXTRAS.captions} />}
        {tab === "smart" && EXTRAS.smart && <Extra ed={ed} render={EXTRAS.smart} />}
      </div>
      <FilePicker open={picking !== null} onOpenChange={(o) => !o && setPicking(null)} onPick={fromLibrary} onPickMany={picking === "media" ? fromLibraryMany : undefined} upload title={picking ? PICK_TITLE[picking] : PICK_TITLE.media} />
    </div>
  );
}
