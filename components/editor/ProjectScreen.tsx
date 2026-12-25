"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, CircleAlert, CloudOff, Copy, History, Info, ListVideo, LoaderCircle, Plus, Redo2, RefreshCw, RotateCcw, Rows3, Settings2, SlidersHorizontal, TriangleAlert, Undo2, Upload, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { PopMenu, type PopMenuItem } from "@/components/shared/PopMenu";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError } from "@/lib/client/api";
import { ASPECTS, FPS, NAME_MAX, clipCount, docDurationUs, type Aspect, type Fps } from "@/lib/editor/doc-core";
import type { ProjectDetail, VersionView } from "@/lib/editor/projects";
import { setCanvas } from "@/lib/editor/timeline-core";
import { cn } from "@/lib/utils";
import { copySelected, deleteSelected, duplicateSelected, markerAtPlayhead, pasteAtPlayhead, shuttle, splitAtPlayhead, stepFrames } from "./actions";
import { useNow } from "./device";
import { ContextBar, ToolPanel, type ToolId } from "./ContextBar";
import { EXTRAS } from "./extras";
import { Inspector } from "./Inspector";
import { LeftPanel, type Picking, type TabId } from "./LeftPanel";
import { Preview } from "./Preview";
import { EdProvider, useProjectStore, type Ed } from "./store";
import { Timeline } from "./Timeline";
import { SPLIT_MAX, SPLIT_MIN, ago, clampSplit, clipsWords, lengthWords } from "./view-core";

const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");
const STALE = "This project changed in another tab or on another device.";
const ICON = "grid h-9 w-9 shrink-0 place-items-center rounded-full text-foreground transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 disabled:hover:bg-transparent touch:h-11 touch:w-11";
const SELECT = "h-9 rounded-full bg-secondary/60 px-3 text-[13px] font-semibold hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11";
const CARD = "rounded-3xl bg-card p-3 hairline";
const PANEL_BTN = "inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-full text-[13px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** R1580: where the dragged share of the height under the picture is kept on the device. */
const SPLIT_KEY = "outlly.editor.split";

/**
 * R1563: one project in the Editor. A toolbar (name, undo and redo, shape, frame rate, the save state, history,
 * export), the library and the tools on the left, the picture in the middle, the selected clip's settings on the
 * right and the timeline under them. On a phone the picture stays at the top, the timeline sits under it and one of
 * the two side panels shows below, picked with "Add" and "Edit".
 *
 * Every change goes through the store (./store), which keeps the undo steps, saves by itself and keeps a copy on the
 * device; this file only lays the parts out, names the save state and owns the keyboard.
 *
 * R1578: the Editor is its own full-screen workspace. The page wrapper carries data-editor-workspace, and globals.css
 * then hides the studio's navigation and pins the page to the visible part of the screen, so this screen only fills
 * the room it is given. One header row: back, the name, the save state, undo and redo, Export and a menu with the
 * rest (history, the exports). Under 1024px the picture takes what is left over one of the timeline, Add or Edit,
 * picked in the bar at the foot: nothing needs the page to scroll, and a phone keyboard only shrinks the picture.
 *
 * R1580: the line between the picture and the room under it can be dragged (or moved with the arrow keys) to give
 * either more height; the share is kept on the device and double-click puts it back. The menu also has the project's
 * settings, a copy of the project and its facts (length, clips, size, frame rate, revision).
 */
export function ProjectScreen({ initial, maxP, planName }: { initial: ProjectDetail; maxP: number; planName: string }) {
  const toast = useToast();
  const ed = useProjectStore(initial, (text, tone) => toast(text, tone ?? "info"));
  return (
    <EdProvider value={ed}>
      <Screen ed={ed} initial={initial} maxP={maxP} planName={planName} />
    </EdProvider>
  );
}

/** What the save state reads as, its word on a phone (shown only when it needs the eye), and its icon. */
function saveWords(ed: Ed, now: number | null): { text: string; short: string; warn: boolean; icon: LucideIcon } {
  switch (ed.save) {
    case "saving":
      return { text: "Saving", short: "Saving", warn: false, icon: LoaderCircle };
    case "offline":
      return { text: "Offline, saved on this device", short: "Offline", warn: true, icon: CloudOff };
    case "retrying":
      return { text: "Retrying", short: "Retrying", warn: true, icon: RefreshCw };
    case "conflict":
      return { text: "Changed in another tab", short: "Changed", warn: true, icon: TriangleAlert };
    case "failed":
      return { text: "Not saved", short: "Not saved", warn: true, icon: CircleAlert };
    default:
      return { text: now === null ? "Saved" : `Saved ${ago(ed.editedAt, now)}`, short: "Saved", warn: false, icon: Check };
  }
}

/** True when a key belongs to what has the focus (a field, a menu, an open window), not to the timeline. */
function keyIsTaken(e: KeyboardEvent): boolean {
  const t = e.target instanceof HTMLElement ? e.target : null;
  // An open window or menu keeps the keys. A dialog that is not modal (the cookie notice) does not, unless the
  // focus is inside it.
  if (document.querySelector('[role="dialog"][aria-modal="true"], [role="dialog"][data-state="open"], [role="alertdialog"], [role="menu"]')) return true;
  if (!t) return false;
  if (t.closest('[role="dialog"], [role="alertdialog"]')) return true;
  if (t.isContentEditable || t.tagName === "TEXTAREA") return true;
  const mod = e.ctrlKey || e.metaKey;
  // A list of choices keeps its own keys (arrows, letters jump to a choice); undo and the like still work on it.
  if (t.tagName === "SELECT") return !mod;
  if (t instanceof HTMLInputElement) {
    // A field to type in keeps every key. A slider, a switch or a colour keeps only the keys that work it, so
    // Ctrl + Z right after a drag undoes the drag.
    if (!/^(range|checkbox|radio|color|button)$/.test(t.type)) return true;
    if (mod) return false;
    if (t.type === "range") return /^(Arrow|Page|Home|End)/.test(e.key);
    return e.key === " " || e.key === "Enter" || e.key.startsWith("Arrow");
  }
  // Space and Enter press a button; the arrows move inside a group of choices or tabs.
  if ((e.key === " " || e.key === "Enter") && t.closest("button, a, summary")) return true;
  if (e.key.startsWith("Arrow") && t.closest('[role="radiogroup"], [role="tablist"], [role="slider"]')) return true;
  return false;
}

function Screen({ ed, initial, maxP, planName }: { ed: Ed; initial: ProjectDetail; maxP: number; planName: string }) {
  const toast = useToast();
  const now = useNow();
  const url = `/api/editor/projects/${encodeURIComponent(ed.id)}`;
  const [name, setName] = useState(initial.name);
  const savedName = useRef(initial.name);
  const [history, setHistory] = useState(false);
  const [versions, setVersions] = useState<VersionView[] | null>(null);
  const [restoring, setRestoring] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportList, setExportList] = useState(false);
  const [mergeLater, setMergeLater] = useState(false);
  // Under 1024px: what the room under the picture shows.
  const [side, setSide] = useState<"timeline" | "add" | "edit">("timeline");
  // R1579: the tool picked in the tool bar, whose settings then take the timeline's room; the Add tab; the library window.
  const [tool, setTool] = useState<ToolId | null>(null);
  const [tab, setTab] = useState<TabId>("media");
  const [library, setLibrary] = useState<Picking>(null);
  const router = useRouter();
  const [info, setInfo] = useState(false);
  const [copying, setCopying] = useState(false);
  // R1580: the dragged share of the height under the picture; null keeps the share each panel asks for.
  const [split, setSplit] = useState<number | null>(null);
  const lowerRef = useRef<HTMLDivElement>(null);
  const dragSplit = useRef<{ y: number; h: number; vh: number; f: number | null } | null>(null);
  useEffect(() => {
    try {
      const v = Number(localStorage.getItem(SPLIT_KEY));
      if (v) setSplit(clampSplit(v));
    } catch {}
  }, []);
  const keepSplit = (f: number | null) => {
    setSplit(f);
    try {
      if (f === null) localStorage.removeItem(SPLIT_KEY);
      else localStorage.setItem(SPLIT_KEY, String(f));
    } catch {}
  };
  const viewH = () => window.visualViewport?.height ?? window.innerHeight;
  const pick = (s: "timeline" | "add" | "edit") => {
    setTool(null);
    setSide(s);
  };

  const edRef = useRef(ed);
  edRef.current = ed;

  useEffect(() => {
    if (!ed.conflict) setMergeLater(false);
  }, [ed.conflict]);

  /* The keyboard. One listener for the whole screen; the newest store is read through the ref. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || keyIsTaken(e)) return;
      const E = edRef.current;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const done = () => e.preventDefault();
      if (mod) {
        if (e.altKey) return;
        if (k === "z") return done(), e.shiftKey ? E.redo() : E.undo();
        if (k === "y") return done(), E.redo();
        // Words marked on the page are what Ctrl + C is for; the clip is copied only when none are.
        if (k === "c" && E.sel.length) return window.getSelection()?.toString() ? undefined : (done(), copySelected(E));
        if (k === "v") return done(), pasteAtPlayhead(E);
        if (k === "d" && E.sel.length) return done(), duplicateSelected(E);
        return;
      }
      if (e.altKey) return;
      if (k === " ") return done(), E.clock.toggle();
      if (k === "ArrowLeft" || k === "ArrowRight") return done(), stepFrames(E, (k === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? E.peek().canvas.fps : 1));
      if (k === "Delete" || k === "Backspace") return E.sel.length ? (done(), deleteSelected(E, e.shiftKey)) : undefined;
      if (k === "Escape") return E.sel.length ? E.select([]) : undefined;
      if (e.shiftKey) return;
      if (k === "s") return done(), splitAtPlayhead(E);
      if (k === "m") return done(), markerAtPlayhead(E);
      if (k === "j" || k === "k" || k === "l") return done(), shuttle(E, k);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function rename() {
    const clean = name.trim();
    if (!clean || clean === savedName.current) return setName(savedName.current);
    try {
      await api(url, { method: "PATCH", json: { name: clean } });
      savedName.current = clean;
      setName(clean);
    } catch (e) {
      setName(savedName.current);
      toast(errText(e), "error");
    }
  }

  const reload = () =>
    ed.reload().catch((e) => {
      toast(errText(e), "error");
    });

  async function openHistory() {
    setHistory(true);
    setVersions(null);
    try {
      // Whatever is still on its way is saved first, so the list holds the state just before now too.
      await ed.ensureSaved();
      setVersions((await api<{ versions: VersionView[] }>(`${url}/versions`)).versions);
    } catch (e) {
      setHistory(false);
      toast(errText(e), "error");
    }
  }

  async function restore(v: VersionView) {
    if (restoring !== null) return;
    setRestoring(v.revision);
    try {
      if (!(await ed.ensureSaved())) return toast("Your latest changes are not saved yet. Check your connection, then restore again.", "error");
      await api(`${url}/versions`, { method: "POST", json: { revision: v.revision, from: ed.rev() } });
      setHistory(false);
      setVersions(null);
      await ed.reload();
      toast("Restored. What was there before is kept in the history.", "ok");
    } catch (e) {
      if (e instanceof ApiError && e.code === "STALE_REVISION") toast(STALE, "info", { action: { label: "Reload", onClick: () => void reload() } });
      else toast(errText(e), "error");
    } finally {
      setRestoring(null);
    }
  }

  async function duplicate() {
    if (copying) return;
    setCopying(true);
    try {
      await ed.ensureSaved();
      const r = await api<{ project: { id: string; name: string } }>(`${url}/duplicate`, { method: "POST" });
      toast(`Made “${r.project.name}”. Opening it.`, "ok");
      router.push(`/editor/${encodeURIComponent(r.project.id)}`);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setCopying(false);
    }
  }

  async function openExport() {
    // The server exports what is saved, so anything pending goes first. The window says so when it could not.
    await ed.ensureSaved().catch(() => false);
    setExporting(true);
  }

  const canvas = ed.doc.canvas;
  const sizes = useMemo(() => Object.fromEntries([...ed.files].map(([id, f]) => [id, { width: f.width, height: f.height }])), [ed.files]);
  const state = saveWords(ed, now);
  const SaveIcon = state.icon;
  const more: PopMenuItem[] = [
    { id: "history", label: "History", icon: History, onSelect: () => void openHistory() },
    ...(EXTRAS.exportUi ? [{ id: "exports", label: "Exports of this project", icon: ListVideo, onSelect: () => setExportList(true) }] : []),
    ...(EXTRAS.exportUi && (ed.save === "failed" || (ed.conflict && mergeLater)) ? [{ id: "export", label: "Export", icon: Upload, onSelect: () => void openExport() }] : []),
    {
      id: "settings",
      label: "Project settings",
      icon: Settings2,
      onSelect: () => {
        ed.select([]);
        pick("edit");
      },
    },
    { id: "duplicate", label: copying ? "Making a copy" : "Duplicate project", icon: Copy, disabled: copying, onSelect: () => void duplicate() },
    { id: "info", label: "Project info", icon: Info, onSelect: () => setInfo(true) },
  ];
  const lengthUs = docDurationUs(ed.doc);
  const splitStyle = split === null ? undefined : { height: `clamp(140px, calc(var(--vvh,100dvh)*${split}), calc(var(--vvh,100dvh)*${SPLIT_MAX}))` };

  return (
    <div data-testid="editor-screen" className="flex min-h-0 flex-1 flex-col gap-2 lg:gap-3">
      {/* ------------------------------------------------------------ header: one row */}
      <div className="flex shrink-0 items-center gap-0.5 sm:gap-1.5" role="group" aria-label="Project">
        <Link href="/editor" data-testid="editor-back" aria-label="Back to your projects" className={ICON}>
          <ArrowLeft className="h-4 w-4" aria-hidden />
        </Link>
        <label className="min-w-0 flex-1">
          <span className="sr-only">Project name</span>
          <Input data-testid="editor-name" value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} onBlur={() => void rename()} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} className="display h-10 min-w-0 border-transparent bg-transparent px-2 text-[16px] font-semibold shadow-none hover:bg-secondary/50 focus:bg-secondary/50 touch:h-11 sm:text-[18px]" />
        </label>

        {/* The save state: an icon and the words on a wider screen; on a phone the icon, plus a short word when it
            needs the eye and no button says it already (Retry, Choose). Screen readers always get the full words. */}
        <span className="flex shrink-0 items-center gap-1.5 text-[13px]">
          {/* Screen readers hear the state when it changes (Saving, Saved, Offline), never the minute-by-minute "ago". */}
          <span role="status" className="sr-only">
            {state.short}
          </span>
          <span data-testid="editor-save-state" data-state={ed.save} title={state.text} className={cn("inline-flex min-h-9 items-center gap-1 px-1", state.warn ? "font-semibold text-foreground" : "text-muted-foreground")}>
            <SaveIcon className={cn("h-4 w-4 shrink-0", ed.save === "saving" && "motion-safe:animate-spin")} aria-hidden />
            <span aria-hidden className="max-sm:hidden">
              {state.text}
            </span>
            {state.warn && ed.save !== "failed" && !(ed.conflict && mergeLater) && (
              <span aria-hidden className="sm:hidden">
                {state.short}
              </span>
            )}
          </span>
          {ed.save === "failed" && (
            <Button variant="subtle" size="sm" data-testid="editor-save-retry" onClick={ed.retry}>
              Retry
            </Button>
          )}
          {ed.conflict && mergeLater && (
            <Button variant="subtle" size="sm" onClick={() => setMergeLater(false)}>
              Choose
            </Button>
          )}
        </span>

        <div className="flex shrink-0 items-center">
          <button type="button" className={ICON} data-testid="editor-undo" disabled={!ed.canUndo} onClick={ed.undo} aria-label={ed.undoLabel ? `Undo ${ed.undoLabel}` : "Undo"} title={ed.undoLabel ? `Undo ${ed.undoLabel} (Ctrl+Z)` : "Undo (Ctrl+Z)"}>
            <Undo2 className="h-4 w-4" aria-hidden />
          </button>
          <button type="button" className={ICON} data-testid="editor-redo" disabled={!ed.canRedo} onClick={ed.redo} aria-label={ed.redoLabel ? `Redo ${ed.redoLabel}` : "Redo"} title={ed.redoLabel ? `Redo ${ed.redoLabel} (Ctrl+Shift+Z)` : "Redo (Ctrl+Shift+Z)"}>
            <Redo2 className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {/* On a phone and a tablet the shape and frame rate are under Edit (with nothing selected), which keeps this bar to one row. */}
        <div className="flex items-center gap-1.5 max-lg:hidden">
          <label>
            <span className="sr-only">Shape</span>
            <select data-testid="editor-toolbar-aspect" className={SELECT} value={canvas.aspect} onChange={(e) => ed.apply(setCanvas(ed.peek(), e.target.value as Aspect), `Shape ${e.target.value}`)}>
              {ASPECTS.map((a: Aspect) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="sr-only">Frames a second</span>
            <select data-testid="editor-toolbar-fps" className={SELECT} value={canvas.fps} onChange={(e) => ed.apply(setCanvas(ed.peek(), ed.peek().canvas.aspect, Number(e.target.value) as Fps), `${e.target.value} frames a second`)}>
              {FPS.map((f: Fps) => (
                <option key={f} value={f}>
                  {f} fps
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* On a narrow phone with Retry or Choose showing, Export waits in the menu so the name keeps its room. */}
        {EXTRAS.exportUi && (
          <Button variant="lime" size="sm" data-testid="editor-export" className={cn("shrink-0 max-sm:w-11 max-sm:px-0", (ed.save === "failed" || (ed.conflict && mergeLater)) && "max-[380px]:hidden")} onClick={() => void openExport()}>
            <Upload className="h-4 w-4" aria-hidden />
            <span className="max-sm:sr-only">Export</span>
          </Button>
        )}
        <PopMenu label="More for this project" items={more} testId="editor-more" className="h-9 w-9 text-foreground touch:h-11 touch:w-11" />
      </div>

      {initial.missing.length > 0 && (
        <p role="status" className="rounded-2xl bg-secondary/60 px-3 py-2 text-[13px]">
          {initial.missing.length === 1 ? "1 file this project uses is" : `${initial.missing.length} files this project uses are`} no longer in your library. Their clips stay on the timeline and show empty; delete them or add the file again.
        </p>
      )}

      {ed.offer && (
        <div role="alert" data-testid="editor-offer" className="flex flex-wrap items-center gap-2 rounded-2xl bg-lime/20 px-3 py-2 text-[13px] ring-1 ring-lime">
          <p className="min-w-0 flex-1 basis-60">
            This device has changes from {now === null ? "earlier" : ago(new Date(ed.offer.at).toISOString(), now)} that were never saved to your account.
            {ed.offer.behind ? " The project has changed since then, so restoring them replaces what is here now. Undo brings it back." : ""}
          </p>
          <Button variant="lime" size="sm" data-testid="editor-offer-restore" onClick={() => ed.answerOffer(true)}>
            Restore unsaved changes
          </Button>
          <Button variant="ghost" size="sm" data-testid="editor-offer-discard" onClick={() => ed.answerOffer(false)}>
            Discard them
          </Button>
        </div>
      )}

      {/* ------------------------------------------------------------ the workspace */}
      {/* Under 1024px a column: the picture takes the room that is left, one of the timeline, Add or Edit sits under it
          (a share of the visible height, so a keyboard shrinks it too) and the bar that picks it is at the foot. On a
          desktop a grid: the library, the picture and the inspector over the timeline; the middle box is then
          display: contents, so its three panels are the grid's own cells. */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 lg:grid lg:grid-cols-[300px_minmax(0,1fr)_320px] lg:grid-rows-[minmax(320px,1fr)_minmax(230px,36%)] lg:gap-3">
        {/* While a phone keyboard is up (data-kb, lib/use-mobile-keyboard.ts) the picture may shrink further and the
            panel bar steps out, like the tab bar does, so the field being typed in keeps its room. */}
        <Preview className={cn(CARD, "min-h-[150px] flex-1 max-lg:p-2 lg:col-start-2 lg:row-start-1 lg:min-h-0 [html[data-kb=open]_&]:min-h-[96px]")} />

        {/* R1580: drag the line (or use the arrow keys on it) to share the height between the picture and the room under it. */}
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Picture and timeline height"
          aria-valuemin={Math.round(SPLIT_MIN * 100)}
          aria-valuemax={Math.round(SPLIT_MAX * 100)}
          aria-valuenow={split === null ? undefined : Math.round(split * 100)}
          tabIndex={0}
          data-testid="editor-resize"
          title="Drag to resize. Double-click to reset."
          className="group relative z-10 -my-2.5 flex h-5 shrink-0 cursor-row-resize touch-none items-center justify-center rounded-full before:absolute before:inset-x-0 before:-inset-y-3 focus-visible:outline-none lg:hidden [html[data-kb=open]_&]:hidden"
          onPointerDown={(e) => {
            const el = lowerRef.current;
            if (!el || e.button > 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            dragSplit.current = { y: e.clientY, h: el.getBoundingClientRect().height, vh: viewH(), f: null };
          }}
          onPointerMove={(e) => {
            const d = dragSplit.current;
            if (!d) return;
            d.f = clampSplit((d.h - (e.clientY - d.y)) / d.vh);
            setSplit(d.f);
          }}
          onPointerUp={() => {
            const d = dragSplit.current;
            dragSplit.current = null;
            if (d?.f != null) keepSplit(d.f);
          }}
          onPointerCancel={() => (dragSplit.current = null)}
          onDoubleClick={() => keepSplit(null)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown" && e.key !== "Home" && e.key !== "End") return;
            e.preventDefault();
            const cur = split ?? (lowerRef.current ? lowerRef.current.getBoundingClientRect().height / viewH() : 0.36);
            keepSplit(e.key === "Home" ? SPLIT_MAX : e.key === "End" ? SPLIT_MIN : clampSplit(cur + (e.key === "ArrowUp" ? 0.04 : -0.04)));
          }}
        >
          <span aria-hidden className="h-1 w-10 rounded-full bg-muted-foreground/40 transition-colors group-hover:bg-muted-foreground/70 group-focus-visible:bg-ring group-focus-visible:ring-2 group-focus-visible:ring-ring" />
        </div>

        <div ref={lowerRef} style={splitStyle} data-testid="editor-lower" className={cn("flex shrink-0 flex-col lg:contents", tool ? "max-lg:h-[clamp(200px,calc(var(--vvh,100dvh)*0.4),440px)]" : side === "timeline" ? "max-lg:h-[clamp(160px,calc(var(--vvh,100dvh)*0.36),340px)]" : "max-lg:h-[clamp(220px,calc(var(--vvh,100dvh)*0.5),520px)]")}>
          <Timeline className={cn(CARD, "min-h-0 flex-1 max-lg:p-2 lg:col-span-3 lg:row-start-2", (side !== "timeline" || tool) && "max-lg:hidden")} />
          {tool && <ToolPanel tool={tool} onDone={() => setTool(null)} className={cn(CARD, "min-h-0 flex-1 max-lg:p-2 lg:hidden")} />}
          <LeftPanel tab={tab} onTab={setTab} picking={library} onPicking={setLibrary} className={cn(CARD, "min-h-0 flex-1 overflow-hidden max-lg:p-2 lg:col-start-1 lg:row-start-1", side !== "add" && "max-lg:hidden")} />
          <div data-lenis-prevent className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain lg:col-start-3 lg:row-start-1", side !== "edit" && "max-lg:hidden")}>
            <Inspector maxP={maxP} planName={planName} />
          </div>
        </div>

        {/* R1579: under the timeline, the tools for what is selected (or, with nothing selected, what can be added). */}
        {side === "timeline" && (
          <ContextBar
            tool={tool}
            onTool={setTool}
            onAdd={(t) => {
              setTab(t);
              pick("add");
            }}
            onLibrary={() => setLibrary("media")}
            onReplace={() => setLibrary("replace")}
            onOverlay={() => setLibrary("overlay")}
            onCanvas={() => pick("edit")}
            className="-my-1 lg:hidden [html[data-kb=open]_&]:hidden"
          />
        )}

        <div role="group" aria-label="Panels" className="grid shrink-0 grid-cols-3 gap-1 rounded-full bg-secondary/60 p-1 lg:hidden [html[data-kb=open]_&]:hidden">
          <button type="button" aria-pressed={side === "timeline" && !tool} data-testid="editor-open-timeline" onClick={() => pick("timeline")} className={cn(PANEL_BTN, side === "timeline" && !tool ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}>
            <Rows3 className="h-4 w-4 shrink-0" aria-hidden />
            Timeline
          </button>
          <button type="button" aria-pressed={side === "add" && !tool} data-testid="editor-open-add" onClick={() => pick("add")} className={cn(PANEL_BTN, side === "add" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}>
            <Plus className="h-4 w-4 shrink-0" aria-hidden />
            Add
          </button>
          <button type="button" aria-pressed={side === "edit" && !tool} data-testid="editor-open-inspector" onClick={() => pick("edit")} className={cn(PANEL_BTN, side === "edit" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}>
            <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden />
            Edit{ed.sel.length ? ` (${ed.sel.length})` : ""}
          </button>
        </div>
      </div>

      {/* ------------------------------------------------------------ windows */}
      {EXTRAS.exportUi?.({
        open: exporting,
        onOpenChange: setExporting,
        projectId: ed.id,
        projectName: name.trim() || savedName.current,
        revision: ed.revision,
        doc: ed.doc,
        durationUs: docDurationUs(ed.doc),
        maxP,
        planName,
        ensureSaved: ed.ensureSaved,
        sizes,
        files: ed.files,
        unsaved: ed.save !== "saved",
        listOpen: exportList,
        onListOpenChange: setExportList,
      })}

      <Sheet open={ed.conflict && !mergeLater} onOpenChange={(o) => !o && setMergeLater(true)} side="center" title="This project changed somewhere else" description="Another tab or device saved this project after you opened it here. Pick which timeline to go on with. The other one stays in the history either way.">
        <div className="flex flex-col gap-2 pt-3 sm:flex-row sm:justify-end">
          <Button variant="subtle" data-testid="editor-merge-theirs" onClick={() => void ed.resolve("theirs")}>
            Load the other version
          </Button>
          <Button variant="lime" data-testid="editor-merge-mine" onClick={() => void ed.resolve("mine")}>
            Keep mine as a new revision
          </Button>
        </div>
      </Sheet>

      <Sheet open={info} onOpenChange={setInfo} side="center" title="Project info" description="What this project holds right now.">
        <dl data-testid="editor-info" className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 pt-3 text-[14px]">
          <dt className="text-muted-foreground">Length</dt>
          <dd className="font-medium tabular-nums">{lengthUs ? lengthWords(lengthUs / 1000) : "Empty"}</dd>
          <dt className="text-muted-foreground">Clips</dt>
          <dd className="font-medium">{clipsWords(clipCount(ed.doc))}, on {ed.doc.tracks.length === 1 ? "1 track" : `${ed.doc.tracks.length} tracks`}</dd>
          <dt className="text-muted-foreground">Shape</dt>
          <dd className="font-medium tabular-nums">
            {canvas.aspect}, {canvas.width} x {canvas.height}
          </dd>
          <dt className="text-muted-foreground">Frame rate</dt>
          <dd className="font-medium tabular-nums">{canvas.fps} frames a second</dd>
          <dt className="text-muted-foreground">Revision</dt>
          <dd className="font-medium tabular-nums">{ed.revision}</dd>
          <dt className="text-muted-foreground">Saved</dt>
          <dd className="font-medium">{state.text}</dd>
        </dl>
      </Sheet>

      <Sheet open={history} onOpenChange={setHistory} title="History" description="Earlier states of this timeline, kept every few minutes while you edit.">
        <div className="pt-2">
          {versions === null && <p className="text-sm text-muted-foreground">Loading...</p>}
          {versions?.length === 0 && <p className="text-sm text-muted-foreground">Nothing kept yet. Versions appear once you change the timeline.</p>}
          <ul className="space-y-1.5">
            {versions?.map((v) => (
              <li key={v.revision} className="flex items-center gap-3 rounded-2xl bg-secondary/40 px-3 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium">{now === null ? `Version ${v.revision}` : ago(v.createdAt, now)}</span>
                  <span className="block text-[12px] text-muted-foreground">
                    {clipsWords(v.clips)}
                    {v.clips ? `, ${lengthWords(v.durationMs)}` : ""}
                    {v.reason === "restore" ? ", before a restore" : ""}
                  </span>
                </span>
                <Button variant="subtle" size="sm" disabled={restoring !== null} data-testid={`editor-restore-${v.revision}`} onClick={() => void restore(v)}>
                  <RotateCcw className="h-4 w-4" aria-hidden />
                  {restoring === v.revision ? "Restoring" : "Restore"}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </Sheet>
    </div>
  );
}
