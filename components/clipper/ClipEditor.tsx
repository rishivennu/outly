"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Minus, Pause, Play, Plus, Trash2, X } from "lucide-react";
import { ApiError, offerUpgrade, api } from "@/lib/client/api";
import { clipActions, exportClip, pauseOthers, type MadeWhere } from "@/lib/client/clipper";
import { mightRenderOnDevice } from "@/lib/client/clipper-device";
import { useDeviceClips } from "@/lib/client/render/offer";
import { clampRange, mmss, previewStyle } from "@/lib/clipper/executor-core";
import { drawFor, keptShare, type ReframePlan } from "@/lib/clipper/reframe-core";
import { ASPECTS, outSize, type Aspect } from "@/lib/clipper/settings-core";
import type { Cue } from "@/lib/captions/cues";
import type { ClipView } from "@/lib/clipper/jobs";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/field";
import { Card } from "@/components/intelligence/bits";
import { cn } from "@/lib/utils";
import { ProgressBar } from "./ClipperStudio";
import { ActionNote, DownloadButton } from "./ReviewScreen";
import { actionProblem, type RenderHostView, type ServerClipsView, type Upgrade } from "./plan-core";
import { ClipPlayer } from "./ClipPlayer";
import { axisFor, cardState, clipCues, cueProblems, fitsAlready, moveLines, nudge, splitDraw, stateWords, tabExportProblem, type ClipCue, type LiveClip } from "./view-core";

type Clip = ClipView & LiveClip;
type Sub = ClipView["subtitle"];
interface Draft { title: string; hook: string; caption: string; hashtags: string; start: number; end: number; aspect: Aspect; reframe: ReframePlan; subtitle: Sub; cues: ClipCue[] }

const NUDGE = 0.5;
const MODE_WORD: Record<ReframePlan["mode"], string> = { auto: "Auto", crop: "Crop", pillarbox: "Whole picture", split: "Split screen" };

/**
 * R1322, R1363: one clip, around a playable preview. The rendered file plays when it is current; while edits are not
 * rendered the source plays through the same rectangles the render uses, so a change is seen before it is paid for.
 * Render preview saves and queues a new server render; any trim, shape, framing or subtitle change marks the old file
 * out of date. When the server cannot render, the clip can still be exported in this tab.
 */
export function ClipEditor({ clip, src, cues, duration, sourceName, renderer, host = null, serverClips = null, onClose, onSaved, onSourceError }: { clip: Clip; src: string; cues: Cue[]; duration: number; sourceName: string; renderer: "server" | "none"; host?: RenderHostView | null; serverClips?: ServerClipsView | null; onClose: () => void; onSaved: () => Promise<unknown>; onSourceError: () => Promise<unknown> }) {
  const fromClip = (c: Clip): Draft => ({ title: c.title, hook: c.hook ?? "", caption: c.caption ?? "", hashtags: c.hashtags ?? "", start: c.start, end: c.end, aspect: c.aspect, reframe: c.reframe, subtitle: c.subtitle, cues: clipCues(c, cues) });
  const [draft, setDraft] = useState<Draft>(() => fromClip(clip));
  const [base, setBase] = useState<Draft>(() => fromClip(clip));
  const [cuesTouched, setCuesTouched] = useState(false);
  /** The range boxes hold text while they are typed in ("12." stays "12."); the numbers land on blur (R1322 review #19). */
  const [rangeText, setRangeText] = useState<{ start: string; end: string }>({ start: String(clip.start), end: String(clip.end) });
  const [state, setState] = useState<{ kind: "idle" } | { kind: "saving" } | { kind: "exporting"; p: number; phase: "render" | "upload"; where: MadeWhere } | { kind: "error"; message: string; upgrade?: Upgrade | null }>({ kind: "idle" });
  const [view, setView] = useState<"rendered" | "live">("rendered");
  const abort = useRef<AbortController | null>(null);
  /** The export reads the source URL at the moment it starts, never one captured by an older render (R1322 review #1). */
  const srcRef = useRef(src);
  srcRef.current = src;

  // Polls change updatedAt while a render moves; only a change to what was saved replaces the creator's edits.
  const saved = useRef<string>("");
  useEffect(() => {
    const next = fromClip(clip);
    const snap = JSON.stringify({ ...next, cues: clip.cues });
    if (snap === saved.current) return;
    saved.current = snap;
    setDraft(next);
    setBase(next);
    setCuesTouched(false);
    setRangeText({ start: String(clip.start), end: String(clip.end) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id, clip.updatedAt]);

  // Leaving the editor stops a render that is still running, and a tab close asks first (R1322 review #5, #6).
  useEffect(() => () => abort.current?.abort(), []);
  // R1582: whether to offer the device render (the full check, and the fallback, happen on the click).
  const device = useDeviceClips(mightRenderOnDevice);
  const exporting = state.kind === "exporting";
  useEffect(() => {
    if (!exporting) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [exporting]);

  const len = Math.round((draft.end - draft.start) * 100) / 100;
  const problems = useMemo(() => cueProblems(draft.cues, len), [draft.cues, len]);
  // The server says whose lines these are. Comparing them with the transcript's here called every clip hand-edited
  // (the server's times are not rounded like the ones worked out here): the lines then never followed a trim, and any
  // shorter clip could not be saved or rendered (R1366).
  const handLines = clip.ownLines;
  const cuesChanged = (cuesTouched || handLines) && JSON.stringify(draft.cues) !== JSON.stringify(base.cues);
  const renderDirty = draft.start !== base.start || draft.end !== base.end || draft.aspect !== base.aspect || JSON.stringify(draft.reframe) !== JSON.stringify(base.reframe) || JSON.stringify(draft.subtitle) !== JSON.stringify(base.subtitle) || cuesChanged;
  const copyDirty = draft.title.trim() !== base.title || draft.hook !== base.hook || draft.caption !== base.caption || draft.hashtags !== base.hashtags;
  const dirty = renderDirty || copyDirty;
  const live = cardState(clip, renderer, host);
  const current = live.kind === "ready" && !renderDirty;
  const showRendered = !!clip.media?.url && view === "rendered" && !renderDirty;

  const body = (render: boolean): Record<string, unknown> => {
    const b: Record<string, unknown> = {};
    if (draft.title.trim() && draft.title.trim() !== base.title) b.title = draft.title.trim();
    if (draft.hook !== base.hook) b.hook = draft.hook || null;
    if (draft.caption !== base.caption) b.caption = draft.caption || null;
    if (draft.hashtags !== base.hashtags) b.hashtags = draft.hashtags || null;
    if (draft.start !== base.start) b.start = draft.start;
    if (draft.end !== base.end) b.end = draft.end;
    if (draft.aspect !== base.aspect) b.aspect = draft.aspect;
    if (JSON.stringify(draft.reframe) !== JSON.stringify(base.reframe)) b.reframe = draft.reframe;
    // A subtitle change sent without lines puts the transcript's lines back, so hand-written ones always go along.
    if (JSON.stringify(draft.subtitle) !== JSON.stringify(base.subtitle) || cuesChanged) b.subtitle = cuesChanged || handLines ? { ...draft.subtitle, cues: draft.cues } : draft.subtitle;
    if (render) b.render = true;
    return b;
  };

  /** True when the clip is now saved (or had nothing to save); false stops what was about to follow. */
  const save = async (render = false): Promise<boolean> => {
    if (problems.length) {
      setState({ kind: "error", message: "Fix the subtitle lines marked below first." });
      return false;
    }
    setState({ kind: "saving" });
    try {
      if (dirty) await clipActions.patch(clip.id, body(render));
      else if (render) await clipActions.render(clip.id);
      await onSaved();
      setView("rendered");
      setState({ kind: "idle" });
      return true;
    } catch (e) {
      const p = e instanceof ApiError ? actionProblem(e, serverClips) : null;
      setState({ kind: "error", message: p?.message ?? (e instanceof ApiError ? e.message : "Couldn't save the clip."), upgrade: p?.upgrade ?? null });
      return false;
    }
  };

  const doExport = async () => {
    // Unsaved edits go first; a save that fails must not export the older server copy (R1322 review #3).
    if (dirty && !(await save())) return;
    const src = srcRef.current;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setState({ kind: "exporting", p: 0, phase: "render", where: device ? "device" : "tab" });
    try {
      const fresh = await api<{ clip: ClipView }>(`/api/clipper/clips/${clip.id}`);
      const lines = draft.cues.map((c) => ({ start: c.start + fresh.clip.start, end: c.end + fresh.clip.start, text: c.text }));
      await exportClip(src, fresh.clip, sourceName, {
        cues: fresh.clip.subtitle.burn ? lines : null,
        style: fresh.clip.subtitle.style,
        pos: fresh.clip.subtitle.pos,
        signal: ctrl.signal,
        prefer: device ? "device" : "tab",
        // A server-rendered job keeps its server as the executor; the device only made this one clip.
        executor: renderer === "none",
        relink: async () => {
          await onSourceError().catch(() => null);
          return srcRef.current;
        },
        onPhase: (phase, where) => setState((s) => (s.kind === "exporting" ? { ...s, phase, where: where ?? s.where, p: 0 } : s)),
        onProgress: (p) => setState((s) => (s.kind === "exporting" ? { ...s, p } : s)),
      });
      await onSaved();
      setState({ kind: "idle" });
    } catch (e) {
      if (ctrl.signal.aborted) {
        setState({ kind: "idle" });
        await onSaved().catch(() => {});
        return;
      }
      const message = e instanceof ApiError ? e.message : (e as Error)?.message || "The export stopped.";
      // The rendered file counts as an upload; a full library is a plan question, not a render fault (R1322 review #21).
      if (e instanceof ApiError && e.status === 402) offerUpgrade(message, (e.data?.feature as string | undefined) ?? "uploads");
      setState({ kind: "error", message });
      await onSaved().catch(() => {});
    } finally {
      if (abort.current === ctrl) abort.current = null;
    }
  };

  const redraft = async () => {
    setState({ kind: "saving" });
    try {
      await clipActions.regenerate(clip.id, "copy");
      await onSaved();
      setState({ kind: "idle" });
    } catch (e) {
      setState({ kind: "error", message: e instanceof ApiError ? e.message : "Couldn't redraft the words." });
    }
  };

  /**
   * A new range re-reads the transcript's lines for it. Lines the creator wrote move with the trim instead: the ones
   * being typed now from where they are, saved ones from the saved copy, so stepping back brings a cut line back.
   */
  const setRange = (r: { start: number; end: number }) => {
    const rl = Math.round((r.end - r.start) * 100) / 100;
    setDraft((d) => ({ ...d, ...r, cues: cuesTouched ? moveLines(d.cues, r.start - d.start, rl) : handLines ? moveLines(base.cues, r.start - base.start, rl) : clipCues({ ...r, cues: [] }, cues) }));
    setRangeText({ start: String(r.start), end: String(r.end) });
  };
  const commitRange = () => {
    const s = Number(rangeText.start);
    const e = Number(rangeText.end);
    setRange(clampRange({ start: Number.isFinite(s) ? s : draft.start, end: Number.isFinite(e) ? e : draft.end }, duration || Math.max(e || 0, draft.end)));
  };
  const step = (which: "start" | "end", delta: number) => setRange(nudge(draft, which, delta, duration || draft.end));
  const editCue = (i: number, patch: Partial<ClipCue>) => {
    setCuesTouched(true);
    setDraft((d) => ({ ...d, cues: d.cues.map((c, j) => (j === i ? { ...c, ...patch } : c)) }));
  };
  const addCue = () => {
    setCuesTouched(true);
    setDraft((d) => {
      const last = d.cues[d.cues.length - 1];
      const start = Math.min(Math.max(0, len - 0.5), last ? last.end : 0);
      return { ...d, cues: [...d.cues, { start: Math.round(start * 10) / 10, end: Math.round(Math.min(len, start + 2) * 10) / 10, text: "" }] };
    });
  };
  const removeCue = (i: number) => {
    setCuesTouched(true);
    setDraft((d) => ({ ...d, cues: d.cues.filter((_, j) => j !== i) }));
  };
  const setAspect = (a: Aspect) => setDraft((d) => ({ ...d, aspect: a }));
  const setMode = (m: ReframePlan["mode"]) => setDraft((d) => ({ ...d, reframe: m === "split" ? { ...d.reframe, mode: m, a: d.reframe.a ?? 0.25, b: d.reframe.b ?? 0.75 } : { ...d.reframe, mode: m } }));

  const busy = state.kind === "saving" || state.kind === "exporting";
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const axis = size ? axisFor(size.w, size.h, draft.aspect) : "x";
  const tabProblem = tabExportProblem(draft, device);
  const modes: ReframePlan["mode"][] = ["auto", "crop", "pillarbox", "split"];
  const wide = draft.aspect === "16:9";
  const statusLine = renderDirty ? (clip.media?.url ? "Out of date: these changes are not rendered yet." : "These changes are not rendered yet.") : stateWords(live, renderer, device);

  return (
    <Card id="clipper-editor" className="relative" title={clip.title} desc={`${mmss(draft.start)} to ${mmss(draft.end)} in the video, ${len} s.`}>
      <div className="absolute right-4 top-4"><Button type="button" variant="ghost" size="icon-sm" disabled={exporting} onClick={onClose} aria-label={exporting ? "Stop the export before closing" : "Close editor"}><X className="h-4 w-4" aria-hidden /></Button></div>
      <div className="mt-4 grid gap-5 md:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        <div className="min-w-0">
          {clip.media?.url && (
            <div className="mb-3 flex gap-2" role="group" aria-label="Preview">
              <Button type="button" size="sm" variant={showRendered ? "lime" : "outline"} aria-pressed={showRendered} disabled={renderDirty} onClick={() => setView("rendered")}>Rendered clip</Button>
              <Button type="button" size="sm" variant={!showRendered ? "lime" : "outline"} aria-pressed={!showRendered} onClick={() => setView("live")}>Live preview</Button>
            </div>
          )}
          {showRendered && clip.media ? (
            <ClipPlayer key={clip.media.id} media={clip.media} aspect={clip.aspect} title={clip.title} outOfDate={!current} onExpired={onSaved} />
          ) : (
            <LivePreview src={src} draft={draft} onSize={setSize} onError={onSourceError} />
          )}
          <p className={cn("mt-2 text-[12px]", live.kind === "failed" && !renderDirty ? "text-destructive" : "text-muted-foreground")} aria-live="polite">{statusLine}</p>
          {!renderDirty && live.kind === "rendering" && <ProgressBar value={live.pct / 100} label="Rendering" />}
          {clip.reframeNote && !renderDirty && <p className="mt-1 text-[12px] text-muted-foreground">{clip.reframeNote}</p>}
          {!showRendered && draft.reframe.mode === "auto" && <p className="mt-1 text-[12px] text-muted-foreground">{renderer === "none" ? "Exporting in this tab keeps the centre of the picture, as shown here. Pick Crop to move it." : "Auto framing is worked out when the clip renders. This preview shows the centre of the picture."}</p>}
        </div>

        <div className="min-w-0 space-y-4">
          <fieldset className="space-y-2">
            <legend className="text-[13px] font-medium">Trim</legend>
            <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
              {(["start", "end"] as const).map((k) => (
                <div key={k}>
                  <label className="text-[13px]" htmlFor={`clip-${k}`}>{k === "start" ? "Start (s)" : "End (s)"}</label>
                  <div className="mt-1 flex items-center gap-1.5">
                    <Button type="button" variant="outline" size="icon-sm" onClick={() => step(k, -NUDGE)} aria-label={`${k === "start" ? "Start" : "End"} ${NUDGE} s earlier`}><Minus className="h-4 w-4" aria-hidden /></Button>
                    <Input id={`clip-${k}`} inputMode="decimal" value={rangeText[k]} onChange={(e) => setRangeText((t) => ({ ...t, [k]: e.target.value }))} onBlur={commitRange} className="h-11 min-w-0 flex-1 rounded-xl text-[14px]" />
                    <Button type="button" variant="outline" size="icon-sm" onClick={() => step(k, NUDGE)} aria-label={`${k === "start" ? "Start" : "End"} ${NUDGE} s later`}><Plus className="h-4 w-4" aria-hidden /></Button>
                  </div>
                </div>
              ))}
            </div>
            <p className="text-[12px] text-muted-foreground">{len} s long. Clips run 8 to 90 s{duration ? `, inside the ${mmss(duration)} video` : ""}.</p>
          </fieldset>

          <fieldset>
            <legend className="text-[13px] font-medium">Shape</legend>
            <div className="mt-1 flex flex-wrap gap-2">
              {ASPECTS.map((a) => (
                <Button key={a} type="button" size="sm" variant={draft.aspect === a ? "lime" : "outline"} aria-pressed={draft.aspect === a} onClick={() => setAspect(a)}>{a}</Button>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend className="text-[13px] font-medium">Framing</legend>
            <div className="mt-1 flex flex-wrap gap-2">
              {modes.map((m) => (
                <Button key={m} type="button" size="sm" variant={draft.reframe.mode === m ? "lime" : "outline"} aria-pressed={draft.reframe.mode === m} onClick={() => setMode(m)}>{MODE_WORD[m]}</Button>
              ))}
            </div>
            {draft.reframe.mode === "crop" && size && (
              fitsAlready(size.w, size.h, draft.aspect) ? (
                <p className="mt-2 text-[12px] text-muted-foreground">The picture already has this shape, so nothing is cropped.</p>
              ) : (
                <label className="mt-3 block text-[13px]">
                  <span className="font-medium">Window position</span>
                  <input type="range" min={0} max={100} value={Math.round(draft.reframe[axis] * 100)} onChange={(e) => setDraft((d) => ({ ...d, reframe: { ...d.reframe, [axis]: Number(e.target.value) / 100 } }))} className="mt-1 h-11 w-full accent-[hsl(var(--lime))]" aria-label={axis === "x" ? "Horizontal position of the crop window" : "Vertical position of the crop window"} />
                  <span className="text-[12px] text-muted-foreground">Keeps {Math.round(keptShare(size.w, size.h, draft.reframe, draft.aspect) * 100)}% of the picture.</span>
                </label>
              )
            )}
            {draft.reframe.mode === "pillarbox" && <p className="mt-2 text-[12px] text-muted-foreground">The whole picture over a blurred copy of itself.</p>}
            {draft.reframe.mode === "split" && (
              <div className="mt-3 space-y-2">
                {(["a", "b"] as const).map((k) => (
                  <label key={k} className="block text-[13px]">
                    <span className="font-medium">{k === "a" ? (wide ? "Left half follows" : "Top half follows") : wide ? "Right half follows" : "Bottom half follows"}</span>
                    <input type="range" min={0} max={100} value={Math.round((draft.reframe[k] ?? (k === "a" ? 0.25 : 0.75)) * 100)} onChange={(e) => setDraft((d) => ({ ...d, reframe: { ...d.reframe, [k]: Number(e.target.value) / 100 } }))} className="mt-1 h-11 w-full accent-[hsl(var(--lime))]" aria-label={`Horizontal position shown in the ${k === "a" ? (wide ? "left" : "top") : wide ? "right" : "bottom"} half`} />
                  </label>
                ))}
              </div>
            )}
          </fieldset>

          <fieldset className="rounded-2xl bg-secondary/40 p-3 hairline">
            <legend className="px-1 text-[13px] font-medium">Subtitles</legend>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex min-h-[44px] items-center gap-2 text-[13px]"><input type="checkbox" checked={draft.subtitle.burn} onChange={(e) => setDraft((d) => ({ ...d, subtitle: { ...d.subtitle, burn: e.target.checked } }))} className="h-5 w-5 accent-[hsl(var(--lime))]" /> Subtitles on</label>
              <select aria-label="Subtitle style" value={draft.subtitle.style} onChange={(e) => setDraft((d) => ({ ...d, subtitle: { ...d.subtitle, style: e.target.value as Sub["style"] } }))} className="h-11 rounded-xl bg-background/70 px-2 text-[13px] hairline">
                <option value="pop">Pop</option>
                <option value="box">Box</option>
                <option value="clean">Clean</option>
              </select>
              <select aria-label="Subtitle position" value={draft.subtitle.pos} onChange={(e) => setDraft((d) => ({ ...d, subtitle: { ...d.subtitle, pos: e.target.value as Sub["pos"] } }))} className="h-11 rounded-xl bg-background/70 px-2 text-[13px] hairline">
                <option value="bottom">Bottom</option>
                <option value="middle">Middle</option>
                <option value="top">Top</option>
              </select>
            </div>
            {draft.subtitle.burn && (
              <div className="mt-3">
                <p className="text-[12px] text-muted-foreground">Lines, in seconds from the start of the clip.</p>
                <ol className="mt-2 space-y-2">
                  {draft.cues.map((c, i) => {
                    const bad = problems.find((p) => p.index === i);
                    return (
                      <li key={i} className="rounded-xl bg-background/50 p-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Input aria-label={`Line ${i + 1} start, seconds`} type="number" step={0.1} min={0} value={Number.isFinite(c.start) ? c.start : ""} onChange={(e) => editCue(i, { start: e.target.value === "" ? NaN : Number(e.target.value) })} aria-invalid={!!bad} className="h-11 w-20 rounded-xl text-[13px]" />
                          <Input aria-label={`Line ${i + 1} end, seconds`} type="number" step={0.1} min={0} value={Number.isFinite(c.end) ? c.end : ""} onChange={(e) => editCue(i, { end: e.target.value === "" ? NaN : Number(e.target.value) })} aria-invalid={!!bad} className="h-11 w-20 rounded-xl text-[13px]" />
                          <Input aria-label={`Line ${i + 1} text`} value={c.text} maxLength={200} onChange={(e) => editCue(i, { text: e.target.value })} aria-invalid={!!bad} className="h-11 min-w-[8rem] flex-1 rounded-xl text-[13px]" />
                          <Button type="button" variant="ghost" size="icon-sm" onClick={() => removeCue(i)} aria-label={`Remove line ${i + 1}`}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                        </div>
                        {bad && <p className="mt-1 text-[12px] text-destructive">{bad.message}</p>}
                      </li>
                    );
                  })}
                </ol>
                {!draft.cues.length && <p className="mt-1 text-[12px] text-muted-foreground">{(cuesTouched || handLines) && clipCues({ start: draft.start, end: draft.end, cues: [] }, cues).length ? "With no lines of your own, the clip uses the words said in the video. Untick Subtitles on for none." : "No lines for this stretch of the video yet."}</p>}
                <Button type="button" variant="outline" size="sm" className="mt-2" onClick={addCue}><Plus className="h-4 w-4" aria-hidden /> Add line</Button>
              </div>
            )}
          </fieldset>

          <label className="block text-[13px]">
            <span className="font-medium">Title</span>
            <Input value={draft.title} maxLength={80} onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} className="mt-1 h-11 rounded-xl text-[14px]" />
          </label>
          <label className="block text-[13px]">
            <span className="font-medium">Hook</span>
            <Input value={draft.hook} maxLength={300} onChange={(e) => setDraft((d) => ({ ...d, hook: e.target.value }))} className="mt-1 h-11 rounded-xl text-[14px]" />
          </label>
          <label className="block text-[13px]">
            <span className="font-medium">Caption</span>
            <Textarea value={draft.caption} maxLength={2200} rows={3} onChange={(e) => setDraft((d) => ({ ...d, caption: e.target.value }))} className="mt-1 text-[14px]" />
          </label>
          <label className="block text-[13px]">
            <span className="font-medium">Hashtags</span>
            <Input value={draft.hashtags} maxLength={300} onChange={(e) => setDraft((d) => ({ ...d, hashtags: e.target.value }))} className="mt-1 h-11 rounded-xl text-[14px]" />
          </label>
          <p className="text-[12px] text-muted-foreground">The words were drafted from what is said in the clip. Redraft puts them back.</p>

          {state.kind === "exporting" && <ProgressBar value={state.p} label={state.phase === "upload" ? "Uploading" : state.where === "device" ? "Making on this device" : "Rendering in this tab"} />}
          {state.kind === "exporting" && (
            <p className="text-[12px] text-muted-foreground" data-testid="clip-export-note">
              {state.phase === "upload" ? "Uploading the clip to your library." : state.where === "device" ? "Made in this browser, faster than playing it. Keep this page open until it finishes." : "Rendering plays the clip once in this tab. Keep this tab in front until it finishes; browsers slow a hidden tab down."}
            </p>
          )}
          {state.kind === "error" && <ActionNote note={{ message: state.message, upgrade: state.upgrade ?? null, tone: "error" }} className="text-[13px]" />}
          {renderDirty && clip.media?.url && <p className="text-[12px] text-muted-foreground">Saving these changes takes the old render away; render again to get the new clip.</p>}

          <div className="flex flex-wrap gap-2">
            {renderer === "server" && (
              <Button type="button" variant="lime" disabled={busy || clip.status === "published" || !!problems.length || (current && !dirty) || (!dirty && ["queued", "starting", "waiting", "analysing", "rendering", "uploading"].includes(live.kind))} onClick={() => save(true)}>
                Render preview
              </Button>
            )}
            <Button type="button" variant={renderer === "server" ? "outline" : "lime"} disabled={busy || !dirty || !!problems.length} onClick={() => save(false)}>Save</Button>
            {renderer === "none" && (
              <Button type="button" variant="primary" disabled={busy || clip.status === "published" || !!tabProblem} onClick={doExport} title={tabProblem ?? undefined} data-testid={device ? "clip-device-export" : "clip-tab-export"}>
                {device ? "Make on this device" : "Export in this tab"}
              </Button>
            )}
            {renderer === "server" && device && (
              <Button type="button" variant="outline" disabled={busy || clip.status === "published" || !!problems.length || ["queued", "starting", "waiting", "analysing", "rendering", "uploading"].includes(live.kind)} onClick={doExport} data-testid="clip-device-export">
                Make on this device
              </Button>
            )}
            {state.kind === "exporting" && <Button type="button" variant="outline" onClick={() => abort.current?.abort()}>Stop</Button>}
            {clip.renderStatus === "rendered" && !renderDirty && <DownloadButton clip={clip} />}
            <Button type="button" variant="ghost" disabled={busy} onClick={redraft}>Redraft words</Button>
          </div>
          {renderer === "none" && tabProblem && <p className="text-[12px] text-muted-foreground">{tabProblem}</p>}
          {device && state.kind !== "exporting" && <p className="text-[12px] text-muted-foreground">Make on this device uses no server time. The clip is made in this browser, then saved to your library.</p>}
        </div>
      </div>
    </Card>
  );
}

const CUE_STYLE: Record<Sub["style"], string> = {
  pop: "font-extrabold text-white [text-shadow:0_2px_0_#000,0_0_6px_#000]",
  box: "rounded-md bg-black/80 px-1.5 py-0.5 font-semibold text-white",
  clean: "font-medium text-white [text-shadow:0_1px_3px_rgba(0,0,0,0.8)]",
};
const CUE_POS: Record<Sub["pos"], string> = { bottom: "bottom-[12%]", middle: "top-1/2 -translate-y-1/2", top: "top-[10%]" };
const PREVIEW_W: Record<Aspect, number> = { "9:16": 220, "1:1": 300, "16:9": 320 };

/**
 * The source through the reframe rectangles, at preview size, playing the trimmed range. The same drawFor the render
 * uses for crop and whole-picture framing; split shows each half's window. The subtitle line on top is the draft's.
 */
function LivePreview({ src, draft, onSize, onError }: { src: string; draft: Draft; onSize: (s: { w: number; h: number }) => void; onError: () => Promise<unknown> }) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const main = useRef<HTMLVideoElement>(null);
  const extra = useRef<HTMLVideoElement>(null);
  const reread = useRef(false);
  const out = outSize(draft.aspect);
  const W = PREVIEW_W[draft.aspect];
  const k = W / out.w;
  const H = Math.round(out.h * k);
  const plan = draft.reframe;
  const split = plan.mode === "split";
  const d = size && !split ? drawFor(size.w, size.h, plan, draft.aspect) : null;
  const style = d && size ? previewStyle(size, d, k) : undefined;
  const top = size && split ? splitDraw(size.w, size.h, draft.aspect, plan.a ?? 0.25) : null;
  const bottom = size && split ? splitDraw(size.w, size.h, draft.aspect, plan.b ?? 0.75) : null;
  const backdrop = !!d?.backdrop;

  const all = () => [main.current, extra.current].filter((v): v is HTMLVideoElement => !!v);
  useEffect(() => {
    for (const v of all()) v.currentTime = draft.start;
    setT(0);
  }, [draft.start, split, backdrop]);

  const toggle = () => {
    const v = main.current;
    if (!v) return;
    if (!v.paused) return all().forEach((x) => x.pause());
    const at = v.currentTime < draft.start || v.currentTime >= draft.end - 0.05 ? draft.start : v.currentTime;
    for (const x of all()) {
      x.currentTime = at;
      x.play().catch(() => {});
    }
  };
  const onTime = () => {
    const v = main.current;
    if (!v) return;
    if (v.currentTime >= draft.end) {
      all().forEach((x) => {
        x.pause();
        x.currentTime = draft.start;
      });
    }
    const e = extra.current;
    if (e && Math.abs(e.currentTime - v.currentTime) > 0.25) e.currentTime = v.currentTime;
    setT(Math.max(0, v.currentTime - draft.start));
  };
  const line = draft.subtitle.burn ? draft.cues.find((c) => t >= c.start && t < c.end)?.text : undefined;
  const meta = (v: HTMLVideoElement) => {
    reread.current = false;
    const s = { w: v.videoWidth || 1920, h: v.videoHeight || 1080 };
    setSize(s);
    onSize(s);
  };
  const failed = () => {
    if (reread.current) return;
    reread.current = true;
    onError().catch(() => {});
  };
  const common = { src, playsInline: true, preload: "metadata" as const, crossOrigin: "anonymous" as const };
  const half = (r: ReturnType<typeof splitDraw>, ref: React.RefObject<HTMLVideoElement | null>, isMain: boolean) => (
    <div className="relative overflow-hidden" style={{ width: Math.round(r.half.w * k), height: Math.round(r.half.h * k) }}>
      <video
        ref={ref}
        {...common}
        muted={!isMain}
        data-clip-video={isMain ? "" : undefined}
        aria-hidden={!isMain || undefined}
        onLoadedMetadata={isMain ? (e) => meta(e.currentTarget) : undefined}
        onTimeUpdate={isMain ? onTime : undefined}
        onPlay={isMain ? (e) => (setPlaying(true), pauseOthers(e.currentTarget)) : undefined}
        onPause={isMain ? () => setPlaying(false) : undefined}
        onError={isMain ? failed : undefined}
        className="absolute left-0 top-0 max-w-none"
        style={size ? previewStyle(size, r, k) : undefined}
      />
    </div>
  );

  return (
    <div>
      <div className="relative mx-auto overflow-hidden rounded-2xl bg-black hairline" style={{ width: W, height: H, maxWidth: "100%" }} role="img" aria-label={`${draft.aspect} live preview of the clip, ${MODE_WORD[plan.mode].toLowerCase()} framing`}>
        {split && top && bottom ? (
          <div className={cn("flex", top.stacked ? "flex-col" : "flex-row")}>
            {half(top, main, true)}
            {half(bottom, extra, false)}
          </div>
        ) : (
          <>
            {/* The render blurs a cover-fitted copy behind the picture; the preview shows the same at its own scale. */}
            {backdrop && <video ref={extra} {...common} muted aria-hidden className="absolute inset-0 h-full w-full object-cover blur-[8px] brightness-75" />}
            <video
              ref={main}
              {...common}
              data-clip-video=""
              onLoadedMetadata={(e) => meta(e.currentTarget)}
              onTimeUpdate={onTime}
              onPlay={(e) => (setPlaying(true), pauseOthers(e.currentTarget))}
              onPause={() => setPlaying(false)}
              onError={failed}
              className="absolute left-0 top-0 max-w-none"
              style={style}
            />
          </>
        )}
        {line && <span className={cn("pointer-events-none absolute inset-x-3 text-center text-[13px] leading-tight", CUE_POS[draft.subtitle.pos])}><span className={CUE_STYLE[draft.subtitle.style]}>{line}</span></span>}
      </div>
      <div className="mt-2 flex items-center justify-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={toggle} aria-label={playing ? "Pause the live preview" : "Play the live preview"}>
          {playing ? <Pause className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />} {playing ? "Pause" : "Play preview"}
        </Button>
        <span className="text-[12px] tabular-nums text-muted-foreground">{mmss(t)} / {mmss(draft.end - draft.start)}</span>
      </div>
    </div>
  );
}
