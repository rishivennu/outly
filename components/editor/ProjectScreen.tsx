"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, History, ListVideo, Plus, Redo2, RotateCcw, SlidersHorizontal, Undo2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError } from "@/lib/client/api";
import { ASPECTS, FPS, NAME_MAX, docDurationUs, type Aspect, type Fps } from "@/lib/editor/doc-core";
import type { ProjectDetail, VersionView } from "@/lib/editor/projects";
import { setCanvas } from "@/lib/editor/timeline-core";
import { cn } from "@/lib/utils";
import { copySelected, deleteSelected, duplicateSelected, markerAtPlayhead, pasteAtPlayhead, shuttle, splitAtPlayhead, stepFrames } from "./actions";
import { useNow } from "./device";
import { EXTRAS } from "./extras";
import { Inspector } from "./Inspector";
import { LeftPanel } from "./LeftPanel";
import { Preview } from "./Preview";
import { EdProvider, useProjectStore, type Ed } from "./store";
import { Timeline } from "./Timeline";
import { ago, clipsWords, lengthWords } from "./view-core";

const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");
const STALE = "This project changed in another tab or on another device.";
const ICON = "grid h-9 w-9 shrink-0 place-items-center rounded-full text-foreground transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 disabled:hover:bg-transparent touch:h-11 touch:w-11";
const SELECT = "h-9 rounded-full bg-secondary/60 px-3 text-[13px] font-semibold hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11";
const CARD = "rounded-3xl bg-card p-3 hairline";

/**
 * R1563: one project in the Editor. A toolbar (name, undo and redo, shape, frame rate, the save state, history,
 * export), the library and the tools on the left, the picture in the middle, the selected clip's settings on the
 * right and the timeline under them. On a phone the picture stays at the top, the timeline sits under it and one of
 * the two side panels shows below, picked with "Add" and "Edit".
 *
 * Every change goes through the store (./store), which keeps the undo steps, saves by itself and keeps a copy on the
 * device; this file only lays the parts out, names the save state and owns the keyboard.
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

/** What the save state reads as, and whether it needs the eye. */
function saveWords(ed: Ed, now: number | null): { text: string; warn: boolean } {
  switch (ed.save) {
    case "saving":
      return { text: "Saving", warn: false };
    case "offline":
      return { text: "Offline, saved on this device", warn: true };
    case "retrying":
      return { text: "Retrying", warn: true };
    case "conflict":
      return { text: "Changed in another tab", warn: true };
    case "failed":
      return { text: "Not saved", warn: true };
    default:
      return { text: now === null ? "Saved" : `Saved ${ago(ed.editedAt, now)}`, warn: false };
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
  const [side, setSide] = useState<"add" | "edit">("add");

  /* On a desktop the Editor is exactly the room left in the window, so the page itself never scrolls: from its top
     down to the window's foot, less whatever the page and the app frame keep under it (padding, the dock's room). */
  const rootRef = useRef<HTMLDivElement>(null);
  const [fitH, setFitH] = useState<number | null>(null);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const fit = () => {
      if (window.innerWidth < 1024) return setFitH(null);
      let below = parseFloat(getComputedStyle(el).marginBottom) || 0;
      for (let n = el.parentElement; n && n !== document.documentElement; n = n.parentElement) {
        const s = getComputedStyle(n);
        below += (parseFloat(s.paddingBottom) || 0) + (parseFloat(s.borderBottomWidth) || 0) + (parseFloat(s.marginBottom) || 0);
      }
      const top = el.getBoundingClientRect().top + window.scrollY;
      setFitH(Math.max(560, Math.floor(window.innerHeight - top - below)));
    };
    fit();
    window.addEventListener("resize", fit);
    // Something above it can come and go (a status bar while a post sends), which moves its top.
    const ro = new ResizeObserver(fit);
    ro.observe(document.body);
    return () => {
      window.removeEventListener("resize", fit);
      ro.disconnect();
    };
  }, []);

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

  async function openExport() {
    // The server exports what is saved, so anything pending goes first. The window says so when it could not.
    await ed.ensureSaved().catch(() => false);
    setExporting(true);
  }

  const canvas = ed.doc.canvas;
  const sizes = useMemo(() => Object.fromEntries([...ed.files].map(([id, f]) => [id, { width: f.width, height: f.height }])), [ed.files]);
  const state = saveWords(ed, now);

  return (
    <div ref={rootRef} data-testid="editor-screen" className="flex flex-col gap-3 lg:h-[calc(100dvh-6.5rem)] lg:min-h-[560px]" style={fitH ? { height: fitH } : undefined}>
      {/* ------------------------------------------------------------ toolbar */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5" role="toolbar" aria-label="Project">
        <Link href="/editor" data-testid="editor-back" aria-label="Back to your projects" className={ICON}>
          <ArrowLeft className="h-4 w-4" aria-hidden />
        </Link>
        <label className="min-w-0 flex-1 basis-40">
          <span className="sr-only">Project name</span>
          <Input data-testid="editor-name" value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} onBlur={() => void rename()} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} className="display h-10 border-transparent bg-transparent px-2 text-[18px] font-semibold shadow-none hover:bg-secondary/50 focus:bg-secondary/50 touch:h-11" />
        </label>

        <div className="flex items-center">
          <button type="button" className={ICON} data-testid="editor-undo" disabled={!ed.canUndo} onClick={ed.undo} aria-label={ed.undoLabel ? `Undo ${ed.undoLabel}` : "Undo"} title={ed.undoLabel ? `Undo ${ed.undoLabel} (Ctrl+Z)` : "Undo (Ctrl+Z)"}>
            <Undo2 className="h-4 w-4" aria-hidden />
          </button>
          <button type="button" className={ICON} data-testid="editor-redo" disabled={!ed.canRedo} onClick={ed.redo} aria-label={ed.redoLabel ? `Redo ${ed.redoLabel}` : "Redo"} title={ed.redoLabel ? `Redo ${ed.redoLabel} (Ctrl+Shift+Z)` : "Redo (Ctrl+Shift+Z)"}>
            <Redo2 className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {/* On a phone the shape and frame rate are under Edit (with nothing selected), which keeps this bar to two rows. */}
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

        <span className="flex min-h-9 items-center gap-1.5 text-[13px]">
          <span data-testid="editor-save-state" data-state={ed.save} aria-live="polite" className={cn(state.warn ? "font-semibold text-foreground" : "text-muted-foreground")}>
            {state.text}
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

        <div className="ml-auto flex items-center gap-1.5">
          <Button variant="subtle" size="sm" data-testid="editor-history" aria-label="History" onClick={() => void openHistory()}>
            <History className="h-4 w-4" aria-hidden />
            <span className="max-sm:hidden">History</span>
          </Button>
          {EXTRAS.exportUi && (
            <>
              <button type="button" className={ICON} data-testid="editor-exports" aria-label="Exports of this project" title="Exports" onClick={() => setExportList(true)}>
                <ListVideo className="h-4 w-4" aria-hidden />
              </button>
              <Button variant="lime" size="sm" data-testid="editor-export" onClick={() => void openExport()}>
                <Upload className="h-4 w-4" aria-hidden />
                Export
              </Button>
            </>
          )}
        </div>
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
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[300px_minmax(0,1fr)_320px] lg:grid-rows-[minmax(0,1fr)_minmax(230px,36%)]">
        <Preview className={cn(CARD, "sticky top-[calc(var(--sa-t)+4px)] z-20 h-[36dvh] min-h-[240px] lg:static lg:z-auto lg:col-start-2 lg:row-start-1 lg:h-auto lg:min-h-0")} />
        <Timeline className={cn(CARD, "max-h-[46dvh] lg:col-span-3 lg:row-start-2 lg:max-h-none")} />

        <div role="group" aria-label="Panels" className="grid grid-cols-2 gap-1 rounded-full bg-secondary/60 p-1 lg:hidden">
          <button type="button" aria-pressed={side === "add"} data-testid="editor-open-add" onClick={() => setSide("add")} className={cn("inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full text-[13px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", side === "add" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}>
            <Plus className="h-4 w-4" aria-hidden />
            Add
          </button>
          <button type="button" aria-pressed={side === "edit"} data-testid="editor-open-inspector" onClick={() => setSide("edit")} className={cn("inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full text-[13px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", side === "edit" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}>
            <SlidersHorizontal className="h-4 w-4" aria-hidden />
            Edit{ed.sel.length ? ` (${ed.sel.length})` : ""}
          </button>
        </div>

        <LeftPanel className={cn(CARD, "lg:col-start-1 lg:row-start-1 lg:flex lg:overflow-hidden", side !== "add" && "max-lg:hidden")} />
        <div className={cn("lg:col-start-3 lg:row-start-1 lg:block lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain", side !== "edit" && "max-lg:hidden")}>
          <Inspector maxP={maxP} planName={planName} />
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
