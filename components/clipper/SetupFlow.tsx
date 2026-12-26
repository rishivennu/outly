"use client";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, Columns3, Cpu, Film, Merge, Minus, Music, Play, Plus, RotateCw, Scissors, Sparkles, Split, Trash2, X, type LucideIcon } from "lucide-react";
import { api } from "@/lib/client/api";
import { mightRenderOnDevice } from "@/lib/client/clipper-device";
import { partCapP, partPath, scanSource } from "@/lib/client/clipper-split";
import type { ScanResult } from "@/lib/render/job-core";
import {
  CLIP_MODES,
  DEFAULT_PREFS,
  ENHANCEMENTS,
  ENHANCEMENT_INFO,
  MODE_INFO,
  PARTS_MIN,
  PART_MAX_SEC,
  PART_MIN_SEC,
  TARGET_SEC_MAX,
  TARGET_SEC_MIN,
  addCut,
  aiWork,
  enhancementAvailable,
  generateLabel,
  keepQualityP,
  maxPartsFor,
  mergeRanges,
  moveCut,
  moveRange,
  partCountFor,
  partName,
  partsFromCuts,
  prefsOf,
  rangeProblem,
  removeCut,
  splitProblem,
  splitRange,
  trimRange,
  type ClipMode,
  type ClipPrefs,
  type EnhancementKey,
  type OutputAspect,
  type Range,
} from "@/lib/clipper/modes-core";
import { SHORT_MAX_SEC, SHORT_MIN_SEC } from "@/lib/clipper/settings-core";
import { DOCK_BAR_LIFT } from "@/lib/nav-config";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import { ProgressBar } from "./ClipperStudio";
import { Timeline, type TimelineHandle, type TimelineSegment } from "./Timeline";
import {
  choiceProblem,
  clockTenths,
  configOf,
  deviceProblem,
  estimateWords,
  evenLength,
  lengthWords,
  modeProblem,
  newRangeId,
  parseClock,
  partsLine,
  planCuts,
  qualityWords,
  rangeAt,
  rangesProblem,
  resolutionWords,
  shapeWords,
  sizeWords,
  timeRangeWords,
  type PickedVideo,
} from "./setup-core";

/**
 * R1590: the Clipper's setup, after the pick and while the file uploads. Four stages on one screen: the video (its
 * length, size, resolution and what it will give), how to cut it (AI Viral Clips, Sequential Split, Manual Clipping),
 * the output (split points on the timeline, hand-set clips, the frame, the AI extras, each its own switch), and a
 * review that says what runs, where, and with which AI. The choices are kept for the next video.
 */

export type UploadState = { p: number; eta: number | null; done: boolean; error: string | null };
export type SetupChoice = { mode: ClipMode; prefs: ClipPrefs; parts: { start: number; end: number }[] };

const MODE_ICON: Record<ClipMode, LucideIcon> = { ai: Sparkles, split: Columns3, manual: Scissors };
const GROUPS: { where: "video" | "post" | "analysis"; title: string; line: string }[] = [
  { where: "video", title: "In the video", line: "Drawn into the picture or the sound of every clip." },
  { where: "post", title: "With the post", line: "Text for publishing. Never shown in the video." },
  { where: "analysis", title: "Analysis", line: "How the moments are found and ranked." },
];

export function SetupFlow({
  file,
  video,
  upload,
  maxP,
  scanKey,
  onGenerate,
  onChangeVideo,
  onRetryUpload,
}: {
  file: File;
  video: PickedVideo;
  upload: UploadState;
  /** The plan's largest export (the editor's p). */
  maxP: number;
  /** The key the device read of this file is kept under, shared with the run. */
  scanKey: string;
  onGenerate: (c: SetupChoice) => void;
  onChangeVideo: () => void;
  onRetryUpload: () => void;
}) {
  const duration = video.duration;
  const [prefs, setPrefs] = useState<ClipPrefs | null>(null);
  const [mode, setMode] = useState<ClipMode | null>(null);
  const [loadNote, setLoadNote] = useState<string | null>(null);

  // The saved choices, then the first mode this video can take.
  useEffect(() => {
    let off = false;
    const start = (p: ClipPrefs) => {
      if (off) return;
      setPrefs(p);
      const order: ClipMode[] = [p.mode, ...CLIP_MODES.filter((m) => m !== p.mode)];
      setMode(order.find((m) => !modeProblem(m, duration)) ?? p.mode);
    };
    api<{ prefs: unknown }>("/api/clipper/prefs")
      .then((r) => start(prefsOf(r.prefs)))
      .catch(() => {
        start(prefsOf(DEFAULT_PREFS));
        if (!off) setLoadNote("Your saved choices didn't load, so the defaults are in. What you change now is still saved.");
      });
    return () => {
      off = true;
    };
  }, [duration]);

  // Every change is saved for the next video, a moment after the last one.
  const latest = useRef<ClipPrefs | null>(null);
  const saveT = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback(() => {
    if (saveT.current) clearTimeout(saveT.current);
    saveT.current = null;
    const n = latest.current;
    latest.current = null;
    if (n) void api("/api/clipper/prefs", { method: "PUT", json: n }).catch(() => {});
  }, []);
  const update = useCallback(
    (fn: (p: ClipPrefs) => ClipPrefs) => {
      setPrefs((p) => {
        if (!p) return p;
        const n = fn(p);
        latest.current = n;
        return n;
      });
      if (saveT.current) clearTimeout(saveT.current);
      saveT.current = setTimeout(flush, 700);
    },
    [flush],
  );
  useEffect(() => () => flush(), [flush]);

  const pickMode = (m: ClipMode) => {
    setMode(m);
    update((p) => ({ ...p, mode: m }));
  };

  // The device: what it can export, and whether it can make videos at all.
  const [capP, setCapP] = useState<number | null>(null);
  const [deviceOk, setDeviceOk] = useState(true);
  useEffect(() => {
    setDeviceOk(mightRenderOnDevice());
    let off = false;
    void partCapP(maxP).then((p) => !off && setCapP(p));
    return () => {
      off = true;
    };
  }, [maxP]);

  // The device read (key frames, loudness): no AI, nothing uploaded. It feeds smart split points and silence removal.
  const [scan, setScan] = useState<{ state: "idle" | "reading" | "done" | "none"; p: number; result: ScanResult | null }>({ state: "idle", p: 0, result: null });
  const config = prefs && mode ? configOf(prefs, mode) : null;
  const wantScan = mode === "split" || (mode === "manual" && !!config?.enhance.silenceRemoval);
  const generating = useRef(false);
  const scanCtrl = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!wantScan || scan.state !== "idle") return;
    const ctrl = new AbortController();
    scanCtrl.current = ctrl;
    setScan({ state: "reading", p: 0, result: null });
    void scanSource(scanKey, { kind: "blob", blob: file }, { levels: true, signal: ctrl.signal, onProgress: (p) => setScan((s) => (s.state === "reading" ? { ...s, p } : s)) }).then((r) => {
      if (!ctrl.signal.aborted) setScan({ state: r ? "done" : "none", p: 1, result: r });
    });
  }, [wantScan, scan.state, scanKey, file]);
  // Leaving the setup stops the read, unless the run is about to use it.
  useEffect(() => () => void (!generating.current && scanCtrl.current?.abort()), []);

  // The preview player.
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  const vid = useRef<HTMLVideoElement>(null);
  const stopAt = useRef<number | null>(null);
  const [playhead, setPlayhead] = useState(0);
  const seek = useCallback((t: number) => {
    stopAt.current = null;
    const v = vid.current;
    if (v) v.currentTime = t;
    setPlayhead(t);
  }, []);
  const preview = useCallback((start: number, end: number) => {
    const v = vid.current;
    if (!v) return;
    stopAt.current = end;
    v.currentTime = start;
    setPlayhead(start);
    void v.play().catch(() => {});
  }, []);

  // Sequential Split: the split points, from the settings and the device read, until moved by hand.
  const split = prefs?.split ?? DEFAULT_PREFS.split;
  const splitKey = `${split.by}:${split.parts}:${split.targetSec}:${split.smart}`;
  const autoCuts = useMemo(() => (mode === "split" ? planCuts(duration, split, scan.result) : []), [mode, duration, splitKey, scan.result]); // eslint-disable-line react-hooks/exhaustive-deps
  const [hand, setHand] = useState<number[] | null>(null);
  useEffect(() => setHand(null), [splitKey]);
  const cuts = hand ?? autoCuts;
  const parts = useMemo(() => partsFromCuts(duration, cuts), [duration, cuts]);
  const [cutNote, setCutNote] = useState<string | null>(null);

  // Manual Clipping: the clips set by hand, in the creator's order, and which of them to export.
  const [ranges, setRanges] = useState<Range[]>([]);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  const [active, setActive] = useState<string | null>(null);
  const addRange = () => {
    const r = { id: newRangeId(), ...rangeAt(duration, playhead) };
    setRanges((l) => [...l, r]);
    setChosen((s) => new Set(s).add(r.id));
    setActive(r.id);
  };

  if (!prefs || !mode || !config) {
    return (
      <div className="space-y-5" aria-busy="true">
        <SourceSummary file={file} url={url} video={video} upload={upload} estimate="" onChangeVideo={onChangeVideo} onRetryUpload={onRetryUpload} />
        <div className="glass min-h-[320px] rounded-[28px] p-6" role="status">
          <span className="sr-only">Loading your Clipper choices</span>
          <span aria-hidden className="skeleton block h-6 w-56 rounded-lg" />
          <span aria-hidden className="mt-5 grid gap-3 sm:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <span key={i} className="skeleton block h-32 rounded-2xl" />
            ))}
          </span>
        </div>
      </div>
    );
  }

  const e = config.enhance;
  const chosenRanges = ranges.filter((r) => chosen.has(r.id));
  const count = mode === "split" ? parts.length : mode === "manual" ? chosenRanges.length : 0;
  const problem =
    modeProblem(mode, duration, config) ??
    deviceProblem(config, deviceOk) ??
    choiceProblem(prefs, mode) ??
    (mode === "split" ? splitProblem(parts, duration) : mode === "manual" ? rangesProblem(ranges, chosen, duration) : null) ??
    (upload.error ? "The upload stopped. Try it again to generate." : null);
  const estimate = estimateWords(mode, duration, { split, ranges: chosenRanges.length });

  const generate = () => {
    if (problem) return;
    generating.current = true;
    flush();
    onGenerate({ mode, prefs, parts: mode === "split" ? parts.map((p) => ({ start: p.start, end: p.end })) : mode === "manual" ? chosenRanges.map((r) => ({ start: r.start, end: r.end })) : [] });
  };

  const source = { width: video.width, height: video.height, duration };
  const copied = mode === "split" && scan.result ? parts.filter((p) => partPath(p, { config, scan: scan.result, source }).path === "remux").length : 0;

  return (
    <div className="space-y-5">
      <SourceSummary file={file} url={url} video={video} upload={upload} estimate={estimate} onChangeVideo={onChangeVideo} onRetryUpload={onRetryUpload} />
      {loadNote && <p className="rounded-2xl bg-secondary/60 px-4 py-3 text-[13px] text-muted-foreground" role="status">{loadNote}</p>}

      <Stage n={2} id="clip-mode" title="Choose how to cut it">
        <fieldset>
          <legend className="sr-only">Clipping mode</legend>
          <div className="grid gap-3 md:grid-cols-3">
            {CLIP_MODES.map((m) => {
              const Icon = MODE_ICON[m];
              const why = modeProblem(m, duration);
              const on = m === mode;
              return (
                <label
                  key={m}
                  className={cn(
                    "relative flex min-h-[44px] cursor-pointer flex-col gap-2 rounded-[22px] p-4 transition-colors duration-200 motion-reduce:transition-none has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring",
                    on ? "bg-lime/15 ring-2 ring-lime" : "bg-secondary/40 hairline hover:bg-secondary/60",
                    why && "cursor-not-allowed opacity-60",
                  )}
                >
                  <input type="radio" name="clip-mode" value={m} checked={on} disabled={!!why} onChange={() => pickMode(m)} aria-describedby={`clip-mode-note-${m}`} className="sr-only" />
                  <span className="flex items-center gap-2.5">
                    <span aria-hidden className={cn("grid h-9 w-9 place-items-center rounded-xl", on ? "lime-bg" : "bg-background/70 hairline")}>
                      <Icon className="h-[18px] w-[18px]" />
                    </span>
                    <span className="text-[15px] font-semibold">{MODE_INFO[m].name}</span>
                    {on && <Check className="ml-auto h-4 w-4 text-lime-ink" aria-hidden />}
                  </span>
                  <span className="text-[13px] leading-relaxed text-muted-foreground">{MODE_INFO[m].line}</span>
                  <span id={`clip-mode-note-${m}`} className="mt-auto text-[12px] font-medium">{why ?? estimateWords(m, duration, { split, ranges: m === "manual" ? chosenRanges.length : undefined })}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      </Stage>

      <Stage n={3} id="clip-output" title="Customise the output">
        {mode === "ai" && (
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            Vertical 9:16 clips, {SHORT_MIN_SEC} to {SHORT_MAX_SEC} seconds each, cut on whole sentences so none starts or ends mid-thought. Each one comes with a title{e.viralScore ? " and a viral score" : ""}.
          </p>
        )}

        {mode === "split" && (
          <div className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Segmented
                label="Split by"
                value={split.by}
                options={[
                  { value: "parts", label: "Number of parts" },
                  { value: "duration", label: "Target length" },
                ]}
                onChange={(by) => update((p) => ({ ...p, split: { ...p.split, by } }))}
              />
              {split.by === "parts" ? (
                <NumberField label="Parts" value={split.parts} min={PARTS_MIN} max={maxPartsFor(duration)} onCommit={(n) => update((p) => ({ ...p, split: { ...p.split, parts: n } }))} />
              ) : (
                <NumberField label="Seconds per part" value={split.targetSec} min={TARGET_SEC_MIN} max={TARGET_SEC_MAX} suffix="s" presets={[30, 45, 60, 90]} onCommit={(n) => update((p) => ({ ...p, split: { ...p.split, targetSec: n } }))} />
              )}
            </div>
            <p className="text-[13px]" aria-live="polite">
              <span className="font-semibold">{partCountFor(duration, split)} parts</span>
              <span className="text-muted-foreground"> · about {lengthWords(evenLength(duration, split))} each · the whole {lengthWords(duration)}, in order</span>
            </p>
            <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
              <Switch
                label="Smart split points"
                line="Moves each split to the nearest pause or scene change, a few seconds at most, and onto a key frame so the part can be copied without re-encoding."
                on={split.smart}
                onChange={(smart) => update((p) => ({ ...p, split: { ...p.split, smart } }))}
              />
              <Switch label="Raw Split" line="Only cuts the video: no subtitles, captions, reframing, music or AI. The original frame and sound, part by part." on={prefs.raw} onChange={(raw) => update((p) => ({ ...p, raw }))} />
            </div>
            {!prefs.raw && <OutputPick value={config.output} video={video} onChange={(o) => update((p) => ({ ...p, output: { ...p.output, split: o } }))} />}

            <Player url={url} vid={vid} stopAt={stopAt} onTime={setPlayhead} />
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[13px] font-medium">{partsLine(parts)}</p>
                <p className="text-[12px] text-muted-foreground" aria-live="polite">
                  {scan.state === "reading" ? `Reading pauses and scene changes on this device… ${Math.round(scan.p * 100)}%` : scan.state === "none" && split.smart ? "Couldn't read this file's pauses here, so the splits are even." : hand ? "Moved by hand" : split.smart ? "Split at pauses and scene changes" : "Split evenly"}
                </p>
              </div>
              <Timeline
                duration={duration}
                label="Split points"
                playhead={playhead}
                onSeek={seek}
                segments={parts.map((p, i): TimelineSegment => ({ id: `p${p.seq}`, start: p.start, end: p.end, label: String(p.seq).padStart(2, "0"), tone: i % 2 ? "b" : "a" }))}
                handles={cuts.map((at, i): TimelineHandle => ({ id: `c${i}`, at, label: `Split ${i + 1}, between ${partName(i + 1, parts.length)} and ${partName(i + 2, parts.length)}`, min: (i ? cuts[i - 1]! : 0) + PART_MIN_SEC, max: (i + 1 < cuts.length ? cuts[i + 1]! : duration) - PART_MIN_SEC }))}
                onMove={(id, at, done) => {
                  setHand(moveCut(cuts, Number(id.slice(1)), at, duration));
                  if (done) seek(at);
                  else if (vid.current) vid.current.currentTime = at;
                }}
                onRemove={(id) => {
                  const next = removeCut(cuts, Number(id.slice(1)), duration);
                  setCutNote(next.length === cuts.length ? `Joining those parts would make one longer than ${PART_MAX_SEC / 60} minutes.` : null);
                  setHand(next);
                }}
              />
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const next = addCut(cuts, playhead, duration);
                    setCutNote(next.length === cuts.length ? `A split needs ${PART_MIN_SEC} seconds on both sides. Move the playhead and try again.` : null);
                    setHand(next);
                  }}
                >
                  <Split className="h-4 w-4" aria-hidden /> Split at {clockTenths(playhead)}
                </Button>
                {hand && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => (setHand(null), setCutNote(null))}>
                    <RotateCw className="h-4 w-4" aria-hidden /> Reset split points
                  </Button>
                )}
              </div>
              {cutNote && <p className="mt-2 text-[12px] font-medium text-destructive" role="alert">{cutNote}</p>}
              <p className="mt-2 text-[12px] text-muted-foreground">Drag a split, or focus it and use the arrow keys (Shift moves 5 seconds). Delete joins the two parts.</p>
              <ol className="mt-3 max-h-[340px] space-y-1.5 overflow-y-auto overscroll-contain pr-1" data-lenis-prevent aria-label="Parts">
                {parts.map((p, i) => (
                  <li key={p.seq} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-secondary/40 px-3 py-2 hairline">
                    <span className="text-[13px] font-semibold tabular-nums">{partName(p.seq, parts.length)}</span>
                    <span className="text-[12px] tabular-nums text-muted-foreground">
                      {timeRangeWords(p.start, p.end)} · {lengthWords(p.end - p.start)}
                    </span>
                    <span className="flex-1" aria-hidden />
                    <Button type="button" variant="ghost" size="sm" onClick={() => preview(p.start, p.end)} aria-label={`Preview ${partName(p.seq, parts.length)}`}>
                      <Play className="h-4 w-4" aria-hidden /> Preview
                    </Button>
                    {i + 1 < parts.length && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          const next = removeCut(cuts, i, duration);
                          setCutNote(next.length === cuts.length ? `Joining those parts would make one longer than ${PART_MAX_SEC / 60} minutes.` : null);
                          setHand(next);
                        }}
                        aria-label={`Join ${partName(p.seq, parts.length)} with the next part`}
                      >
                        <Merge className="h-4 w-4" aria-hidden /> Join next
                      </Button>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          </div>
        )}

        {mode === "manual" && (
          <div className="space-y-5">
            <OutputPick value={config.output} video={video} onChange={(o) => update((p) => ({ ...p, output: { ...p.output, manual: o } }))} />
            <Player url={url} vid={vid} stopAt={stopAt} onTime={setPlayhead} />
            <ManualClips duration={duration} playhead={playhead} ranges={ranges} chosen={chosen} active={active} onSeek={seek} onPreview={preview} onAdd={addRange} onActive={setActive} onRanges={setRanges} onChosen={setChosen} />
          </div>
        )}

        <div className="mt-6">
          {config.raw ? (
            <p className="rounded-2xl bg-secondary/50 px-4 py-3 text-[13px] hairline">Raw Split is on: the parts are cut from the original and nothing is added. No AI runs.</p>
          ) : (
            <Enhancements mode={mode} prefs={prefs} output={config.output} update={update} />
          )}
        </div>
      </Stage>

      <Stage n={4} id="clip-review" title="Review and generate">
        <dl className="grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-2">
          <Fact term="Mode" value={MODE_INFO[mode].name} />
          <Fact term="Output" value={config.output === "original" ? `Original frame${video.width ? `, ${resolutionWords(video.width, video.height)}` : ""}` : "Vertical 9:16"} />
          <Fact term={mode === "ai" ? "Clips" : mode === "split" ? "Parts" : "Clips to export"} value={mode === "ai" ? `${estimate}, ${SHORT_MIN_SEC} to ${SHORT_MAX_SEC} s each` : mode === "split" ? partsLine(parts) : `${chosenRanges.length} of ${ranges.length}`} />
          <Fact term="AI" value={aiLine(aiWork(config))} />
          <Fact term="Quality" value={qualityLine(mode, config.output, e, copied, parts.length, scan.state, source, capP)} />
          <Fact term="This device" value={capP === null ? "Checking what it can export…" : `${deviceOk ? "Makes the clips here" : "Records the clips in this tab"}, up to ${capP >= 2160 ? "4K" : `${capP}p`}`} />
        </dl>
        <p className="mt-4 flex gap-2 rounded-2xl bg-secondary/50 px-4 py-3 text-[13px] leading-relaxed hairline">
          <Cpu className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <span>
            {mode === "ai" ? "Listening runs in this tab and the clips are made on your device." : "The clips are made on your device: nothing waits in a server queue."} Processing speed depends on your phone or laptop. Keep this tab open; the rest of Outlly stays usable in another tab while it works.
          </span>
        </p>
      </Stage>

      <div className={cn("sticky bottom-[calc(var(--sa-b)+80px)] z-10 flex flex-wrap items-center justify-between gap-3 rounded-[24px] p-3 pl-5 glass hairline lg:bottom-4", DOCK_BAR_LIFT)}>
        <p className={cn("min-w-0 flex-1 text-[13px]", problem ? "font-medium text-destructive" : "text-muted-foreground")} aria-live="polite">
          {problem ?? (upload.done ? `${MODE_INFO[mode].name} · ${mode === "ai" ? estimate : mode === "split" ? partsLine(parts) : `${count} clip${count === 1 ? "" : "s"}`}` : `Uploading ${Math.round(upload.p * 100)}%. You can generate now; it starts when the upload is in.`)}
        </p>
        <div className="flex shrink-0 gap-2">
          {upload.error && (
            <Button type="button" variant="outline" onClick={onRetryUpload}>
              <RotateCw className="h-4 w-4" aria-hidden /> Retry upload
            </Button>
          )}
          <Button type="button" variant="lime" disabled={!!problem} onClick={generate} data-testid="clipper-generate">
            {mode === "ai" ? <Sparkles className="h-4 w-4" aria-hidden /> : <Scissors className="h-4 w-4" aria-hidden />} {generateLabel(mode, count, config.raw)}
          </Button>
        </div>
      </div>
    </div>
  );
}

function aiLine(work: string[]): string {
  if (!work.length) return "None. Nothing is sent for analysis.";
  const list = work.length > 1 ? `${work.slice(0, -1).join(", ")} and ${work[work.length - 1]}` : work[0]!;
  return `Used for ${list}.`;
}

function qualityLine(mode: ClipMode, output: "original" | "9:16", e: Record<EnhancementKey, boolean>, copied: number, total: number, scan: string, source: { width: number; height: number }, capP: number | null): string {
  const drawn = output === "9:16" || e.subtitles || e.branding || e.music || e.silenceRemoval;
  if (mode !== "ai" && !drawn) {
    if (scan === "done" && mode === "split") return copied === total ? "Every part is copied from the original: no quality lost." : `${copied} of ${total} parts copied from the original; the rest re-encoded at its own size to cut exactly.`;
    return "Copied from the original where a cut sits on a key frame; otherwise re-encoded at its own size.";
  }
  if (capP === null) return "Made at the source's quality.";
  const p = keepQualityP(source, output, capP);
  return `Made at ${p >= 2160 ? "4K" : `${p}p`}, as much detail as the source has.`;
}

function Stage({ n, id, title, children }: { n: number; id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`} className="glass rounded-[28px] p-5 sm:p-6">
      <div className="flex items-center gap-3">
        <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-secondary text-[13px] font-semibold tabular-nums hairline">{n}</span>
        <h2 id={`${id}-title`} className="text-lg font-semibold tracking-tight">
          <span className="sr-only">Step {n} of 4: </span>
          {title}
        </h2>
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Fact({ term, value }: { term: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] font-medium text-muted-foreground">{term}</dt>
      <dd className="mt-0.5 font-medium">{value}</dd>
    </div>
  );
}

/** Stage 1: the picked video, what it is, and its upload. */
function SourceSummary({ file, url, video, upload, estimate, onChangeVideo, onRetryUpload }: { file: File; url: string | null; video: PickedVideo; upload: UploadState; estimate: string; onChangeVideo: () => void; onRetryUpload: () => void }) {
  const facts = [
    { k: "Length", v: lengthWords(video.duration) },
    { k: "Resolution", v: [resolutionWords(video.width, video.height), qualityWords(video.width, video.height)].filter(Boolean).join(", ") },
    { k: "Size", v: sizeWords(video.size) },
    { k: "Frame", v: shapeWords(video.width, video.height) },
  ].filter((f) => f.v);
  return (
    <section aria-labelledby="clip-source-title" className="glass rounded-[28px] p-5 sm:p-6">
      <div className="flex items-center gap-3">
        <span aria-hidden className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-full text-[13px] font-semibold", upload.done ? "lime-bg" : "bg-secondary hairline")}>
          {upload.done ? <Check className="h-4 w-4" /> : 1}
        </span>
        <h2 id="clip-source-title" className="text-lg font-semibold tracking-tight">
          <span className="sr-only">Step 1 of 4: </span>Upload video
        </h2>
      </div>
      <div className="mt-4 grid gap-4 sm:grid-cols-[200px_minmax(0,1fr)]">
        <div className="relative aspect-video overflow-hidden rounded-2xl bg-black hairline">
          {url ? <video src={`${url}#t=0.5`} muted playsInline preload="metadata" aria-hidden tabIndex={-1} className="absolute inset-0 h-full w-full object-contain" /> : <Film className="absolute inset-0 m-auto h-6 w-6 text-white/60" aria-hidden />}
        </div>
        <div className="min-w-0">
          <p className="truncate text-[15px] font-semibold" title={file.name}>
            {file.name}
          </p>
          <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px]">
            {facts.map((f) => (
              <div key={f.k} className="flex gap-1.5">
                <dt className="text-muted-foreground">{f.k}</dt>
                <dd className="font-medium tabular-nums">{f.v}</dd>
              </div>
            ))}
            {estimate && (
              <div className="flex gap-1.5">
                <dt className="text-muted-foreground">Estimated</dt>
                <dd className="font-medium">{estimate}</dd>
              </div>
            )}
          </dl>
          {upload.error ? (
            <div className="mt-3 flex flex-wrap items-center gap-2" role="alert">
              <p className="text-[13px] font-medium text-destructive">{upload.error}</p>
              <Button type="button" variant="outline" size="sm" onClick={onRetryUpload}>
                <RotateCw className="h-4 w-4" aria-hidden /> Retry upload
              </Button>
            </div>
          ) : upload.done ? (
            <p className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-medium">
              <Check className="h-4 w-4 text-lime-ink" aria-hidden /> Uploaded to your Media Library
            </p>
          ) : (
            <div className="mt-1 max-w-sm">
              <ProgressBar value={upload.p} label="Uploading" />
            </div>
          )}
          <Button type="button" variant="ghost" size="sm" className="-ml-2 mt-2" onClick={onChangeVideo}>
            <X className="h-4 w-4" aria-hidden /> Use another video
          </Button>
        </div>
      </div>
    </section>
  );
}

function Player({ url, vid, stopAt, onTime }: { url: string | null; vid: React.RefObject<HTMLVideoElement | null>; stopAt: React.MutableRefObject<number | null>; onTime: (t: number) => void }) {
  return (
    <div className="overflow-hidden rounded-2xl bg-black hairline">
      {url && (
        <video
          ref={vid}
          src={url}
          controls
          playsInline
          preload="metadata"
          aria-label="Your video"
          className="mx-auto block max-h-[min(52vh,420px)] w-full object-contain"
          onTimeUpdate={(ev) => {
            const t = ev.currentTarget.currentTime;
            onTime(t);
            if (stopAt.current !== null && t >= stopAt.current) {
              ev.currentTarget.pause();
              stopAt.current = null;
            }
          }}
          onSeeked={(ev) => onTime(ev.currentTarget.currentTime)}
        />
      )}
    </div>
  );
}

function OutputPick({ value, video, onChange }: { value: "original" | "9:16"; video: PickedVideo; onChange: (v: "original" | "9:16") => void }) {
  const shape = shapeWords(video.width, video.height);
  return (
    <Segmented
      label="Output frame"
      value={value}
      options={[
        { value: "original", label: `Original${shape ? ` (${shape.toLowerCase()})` : ""}` },
        { value: "9:16", label: "Vertical 9:16" },
      ]}
      onChange={onChange}
    />
  );
}

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  const name = useId();
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-[13px] font-medium">{label}</legend>
      <div className="flex rounded-2xl bg-secondary/60 p-1 hairline">
        {options.map((o) => (
          <label
            key={o.value}
            className={cn(
              "flex min-h-[44px] flex-1 cursor-pointer items-center justify-center rounded-xl px-3 text-center text-[13px] font-medium transition-colors duration-200 motion-reduce:transition-none has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring",
              o.value === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <input type="radio" name={name} value={o.value} checked={o.value === value} onChange={() => onChange(o.value)} className="sr-only" />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A number typed freely, kept when it is left or Enter is pressed; the buttons step it for a thumb. */
function NumberField({ label, value, min, max, suffix, presets, onCommit }: { label: string; value: number; min: number; max: number; suffix?: string; presets?: number[]; onCommit: (n: number) => void }) {
  const id = useId();
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = (raw: string | number) => {
    const n = Math.round(Number(raw));
    const v = Number.isFinite(n) && String(raw).trim() !== "" ? Math.min(max, Math.max(min, n)) : value;
    setText(String(v));
    if (v !== value) onCommit(v);
  };
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-medium">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="icon-sm" aria-label={`Less: ${label}`} disabled={value <= min} onClick={() => commit(value - 1)}>
          <Minus className="h-4 w-4" aria-hidden />
        </Button>
        <div className="relative w-24">
          <Input id={id} inputMode="numeric" value={text} onChange={(ev) => setText(ev.target.value.replace(/[^\d]/g, "").slice(0, 4))} onBlur={() => commit(text)} onKeyDown={(ev) => ev.key === "Enter" && commit(text)} className="h-11 rounded-xl text-center text-[15px] font-semibold tabular-nums" aria-describedby={`${id}-range`} />
          {suffix && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-muted-foreground">{suffix}</span>}
        </div>
        <Button type="button" variant="outline" size="icon-sm" aria-label={`More: ${label}`} disabled={value >= max} onClick={() => commit(value + 1)}>
          <Plus className="h-4 w-4" aria-hidden />
        </Button>
      </div>
      <p id={`${id}-range`} className="mt-1 text-[12px] text-muted-foreground">
        {min} to {max}
      </p>
      {presets && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <button key={p} type="button" aria-pressed={p === value} onClick={() => commit(p)} className={cn("min-h-[36px] rounded-full px-3 text-[12px] font-medium hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring touch:min-h-[44px]", p === value ? "lime-bg" : "bg-secondary/60 hover:bg-secondary")}>
              {p} {suffix ?? ""}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Switch({ label, line, on, onChange, disabled, badges }: { label: string; line?: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean; badges?: string[] }) {
  const id = useId();
  return (
    <div className={cn("flex items-start justify-between gap-4 py-2", disabled && "opacity-60")}>
      <div className="min-w-0">
        <span id={`${id}-l`} className="flex flex-wrap items-center gap-1.5 text-[14px] font-medium">
          {label}
          {badges?.map((b) => (
            <span key={b} className="rounded-full bg-secondary px-1.5 py-px text-[11px] font-semibold text-muted-foreground hairline">
              {b}
            </span>
          ))}
        </span>
        {line && (
          <span id={`${id}-d`} className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">
            {line}
          </span>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={`${id}-l`}
        aria-describedby={line ? `${id}-d` : undefined}
        disabled={disabled}
        onClick={() => onChange(!on)}
        className="grid h-11 w-14 shrink-0 place-items-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed"
      >
        <span aria-hidden className={cn("relative h-6 w-11 rounded-full transition-colors duration-200 motion-reduce:transition-none", on ? "bg-lime" : "bg-[hsl(var(--foreground)/0.2)]")}>
          <span className={cn("absolute top-0.5 h-5 w-5 rounded-full bg-background shadow transition-[left] duration-200 motion-reduce:transition-none", on ? "left-[22px]" : "left-0.5")} />
        </span>
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ AI enhancements */

function Enhancements({ mode, prefs, output, update }: { mode: ClipMode; prefs: ClipPrefs; output: OutputAspect; update: (fn: (p: ClipPrefs) => ClipPrefs) => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const e = prefs.enhance[mode];
  const keys = ENHANCEMENTS.filter((k) => enhancementAvailable(mode, k));
  const blocked = (k: EnhancementKey) => (k === "animatedCaptions" && !e.subtitles) || (k === "reframe" && output === "original");
  const on = keys.filter((k) => e[k] && !blocked(k));
  const set = (k: EnhancementKey, v: boolean) => update((p) => ({ ...p, enhance: { ...p.enhance, [mode]: { ...p.enhance[mode], [k]: v } } }));
  const summary = on.length ? `${on.length} on: ${on.map((k) => ENHANCEMENT_INFO[k].name).join(", ")}` : "All off. The clips are cut as they are.";

  return (
    <section className="rounded-[22px] bg-secondary/30 hairline" aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`} className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-panel`}
          onClick={() => setOpen((o) => !o)}
          className="flex min-h-[56px] w-full items-center justify-between gap-3 rounded-[22px] px-4 py-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="min-w-0">
            <span className="flex items-center gap-2 text-[15px] font-semibold">
              <Sparkles className="h-4 w-4 text-lime-ink" aria-hidden /> AI enhancements
            </span>
            <span className="mt-0.5 block truncate text-[12px] font-normal text-muted-foreground">{summary}</span>
          </span>
          <ChevronDown className={cn("h-5 w-5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
        </button>
      </h3>
      {open && (
        <div id={`${id}-panel`} className="space-y-4 border-t border-border/60 px-4 pb-4 pt-3">
          {mode === "split" && <p className="text-[12px] leading-relaxed text-muted-foreground">Anything that cuts content starts off here, so each part runs on from the one before.</p>}
          {GROUPS.map((g) => {
            const list = keys.filter((k) => ENHANCEMENT_INFO[k].where === g.where);
            if (!list.length) return null;
            return (
              <div key={g.where}>
                <p className="text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">{g.title}</p>
                <p className="text-[12px] text-muted-foreground">{g.line}</p>
                <div className="mt-1 divide-y divide-border/50">
                  {list.map((k) => {
                    const info = ENHANCEMENT_INFO[k];
                    const badges = [info.ai ? "AI" : null, info.removes ? "Cuts content" : null, k === "reframe" ? "9:16 only" : null].filter((b): b is string => !!b);
                    const line = k === "animatedCaptions" && !e.subtitles ? "Turn on subtitles in the video first." : k === "reframe" && output === "original" ? "Only for vertical 9:16 output." : info.line;
                    return (
                      <div key={k}>
                        <Switch label={info.name} line={line} on={e[k] && !blocked(k)} disabled={blocked(k)} badges={badges} onChange={(v) => set(k, v)} />
                        {k === "branding" && e.branding && <BrandText value={prefs.brandText} onChange={(brandText) => update((p) => ({ ...p, brandText }))} />}
                        {k === "music" && e.music && <MusicPick prefs={prefs} update={update} />}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function BrandText({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div className="pb-3">
      <label htmlFor={id} className="text-[12px] font-medium">
        Words in the corner
      </label>
      <Input id={id} value={value} maxLength={40} placeholder="@yourhandle" onChange={(ev) => onChange(ev.target.value.slice(0, 40))} className="mt-1 h-11 rounded-xl" />
    </div>
  );
}

type MusicFile = { id: string; name: string; duration: number | null };

function MusicPick({ prefs, update }: { prefs: ClipPrefs; update: (fn: (p: ClipPrefs) => ClipPrefs) => void }) {
  const id = useId();
  const [picking, setPicking] = useState(!prefs.music.mediaId);
  const [q, setQ] = useState("");
  const [files, setFiles] = useState<MusicFile[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!picking) return;
    let off = false;
    const t = setTimeout(
      () => {
        const term = q.trim().slice(0, 100);
        api<{ files: MusicFile[] }>(`/api/library?kind=video${term ? `&q=${encodeURIComponent(term)}` : ""}`)
          .then((v) => {
            if (off) return;
            setFiles(v.files.filter((f) => (f.duration ?? 0) > 0));
            setFailed(false);
          })
          .catch(() => !off && setFailed(true));
      },
      q ? 300 : 0,
    );
    return () => {
      off = true;
      clearTimeout(t);
    };
  }, [picking, q]);
  const vol = Math.round(prefs.music.volume * 100);

  return (
    <div className="space-y-3 pb-3">
      {prefs.music.mediaId && !picking ? (
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-background/60 px-3 py-2 hairline">
          <span className="flex min-w-0 items-center gap-2 text-[13px]">
            <Music className="h-4 w-4 shrink-0 text-lime-ink" aria-hidden />
            <span className="truncate">{prefs.music.name ?? "Your track"}</span>
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={() => setPicking(true)}>
            Change
          </Button>
        </div>
      ) : (
        <div>
          <label htmlFor={`${id}-q`} className="text-[12px] font-medium">
            The sound of a video in your Media Library
          </label>
          <Input id={`${id}-q`} type="search" value={q} placeholder="Search your library" onChange={(ev) => setQ(ev.target.value)} className="mt-1 h-11 rounded-xl" />
          <div className="mt-2 max-h-56 space-y-1 overflow-y-auto overscroll-contain" data-lenis-prevent role="list" aria-label="Tracks">
            {failed ? (
              <p className="py-2 text-[13px] text-muted-foreground" role="status">
                Your library didn&apos;t load. Check your connection and search again.
              </p>
            ) : files === null ? (
              <span aria-hidden className="skeleton block h-11 rounded-xl" />
            ) : files.length === 0 ? (
              <p className="py-2 text-[13px] text-muted-foreground">{q ? "No video with sound matches that." : "Upload a track as a video to your Media Library first."}</p>
            ) : (
              files.slice(0, 20).map((f) => (
                <div role="listitem" key={f.id}>
                  <button
                    type="button"
                    aria-pressed={f.id === prefs.music.mediaId}
                    onClick={() => {
                      update((p) => ({ ...p, music: { ...p.music, mediaId: f.id, name: f.name.slice(0, 120) } }));
                      setPicking(false);
                    }}
                    className={cn("flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl px-3 text-left text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring", f.id === prefs.music.mediaId ? "lime-bg" : "hover:bg-secondary/70")}
                  >
                    <span className="truncate">{f.name}</span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">{lengthWords(f.duration ?? 0)}</span>
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
      <div>
        <label htmlFor={`${id}-v`} className="flex justify-between text-[12px] font-medium">
          <span>Music under the voice</span>
          <span className="tabular-nums text-muted-foreground">{vol}%</span>
        </label>
        <input
          id={`${id}-v`}
          type="range"
          min={5}
          max={60}
          step={1}
          value={vol}
          onChange={(ev) => update((p) => ({ ...p, music: { ...p.music, volume: Number(ev.target.value) / 100 } }))}
          className="mt-1 h-11 w-full accent-[hsl(var(--lime))]"
        />
      </div>
      <p className="text-[12px] text-muted-foreground">Use music you own or have a licence for. A shorter track repeats.</p>
    </div>
  );
}

/* ------------------------------------------------------------------ Manual Clipping */

function ManualClips({
  duration,
  playhead,
  ranges,
  chosen,
  active,
  onSeek,
  onPreview,
  onAdd,
  onActive,
  onRanges,
  onChosen,
}: {
  duration: number;
  playhead: number;
  ranges: Range[];
  chosen: ReadonlySet<string>;
  active: string | null;
  onSeek: (t: number) => void;
  onPreview: (start: number, end: number) => void;
  onAdd: () => void;
  onActive: (id: string | null) => void;
  onRanges: (fn: (l: Range[]) => Range[]) => void;
  onChosen: (fn: (s: ReadonlySet<string>) => ReadonlySet<string>) => void;
}) {
  const at = Math.round(playhead * 10) / 10;
  const cur = ranges.find((r) => r.id === active) ?? null;
  const curN = cur ? ranges.indexOf(cur) + 1 : 0;
  const trim = (id: string, start: number, end: number) => onRanges((l) => trimRange(l, id, start, end, duration));
  const pick = (id: string, on: boolean) =>
    onChosen((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  const remove = (id: string) => {
    onRanges((l) => l.filter((r) => r.id !== id));
    pick(id, false);
    if (active === id) onActive(null);
  };
  const splitHere = () => {
    if (!cur) return;
    const nid = newRangeId();
    onRanges((l) => splitRange(l, cur.id, at, nid));
    pick(nid, chosen.has(cur.id));
  };
  const canSplit = !!cur && at - cur.start >= PART_MIN_SEC && cur.end - at >= PART_MIN_SEC;
  const allOn = ranges.length > 0 && ranges.every((r) => chosen.has(r.id));

  const segments = ranges.map(
    (r, i): TimelineSegment => ({ id: r.id, start: r.start, end: r.end, label: `Clip ${i + 1}, ${timeRangeWords(r.start, r.end)}${chosen.has(r.id) ? "" : ", not exported"}`, tone: r.id === active ? "picked" : chosen.has(r.id) ? (i % 2 ? "b" : "a") : "off" }),
  );
  const handles: TimelineHandle[] = cur
    ? [
        { id: "s", at: cur.start, label: `Start of clip ${curN}`, min: Math.max(0, cur.end - PART_MAX_SEC), max: cur.end - PART_MIN_SEC },
        { id: "e", at: cur.end, label: `End of clip ${curN}`, min: cur.start + PART_MIN_SEC, max: Math.min(duration, cur.start + PART_MAX_SEC) },
      ]
    : [];

  return (
    <div className="space-y-4">
      <Timeline
        duration={duration}
        label={cur ? `Clips on the video, clip ${curN} selected` : "Clips on the video"}
        segments={segments}
        handles={handles}
        playhead={playhead}
        step={0.1}
        onSeek={onSeek}
        onMove={(id, t, done) => {
          if (!cur) return;
          trim(cur.id, id === "s" ? t : cur.start, id === "e" ? t : cur.end);
          if (done) onSeek(t);
        }}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="md" onClick={onAdd} data-testid="clipper-add-clip">
          <Plus className="h-4 w-4" aria-hidden /> Add clip at {clockTenths(at)}
        </Button>
        {cur && (
          <>
            <Button type="button" variant="subtle" size="md" disabled={cur.end - at < PART_MIN_SEC} onClick={() => trim(cur.id, at, cur.end)}>
              Start clip {curN} here
            </Button>
            <Button type="button" variant="subtle" size="md" disabled={at - cur.start < PART_MIN_SEC} onClick={() => trim(cur.id, cur.start, at)}>
              End clip {curN} here
            </Button>
            <Button type="button" variant="subtle" size="md" disabled={!canSplit} onClick={splitHere}>
              <Split className="h-4 w-4" aria-hidden /> Split clip {curN} at {clockTenths(at)}
            </Button>
          </>
        )}
      </div>

      {ranges.length === 0 ? (
        <p className="rounded-2xl bg-secondary/40 px-4 py-5 text-center text-[13px] text-muted-foreground hairline">No clips yet. Play or scrub to a moment, then add a clip there.</p>
      ) : (
        <div>
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="text-[13px] font-medium">
              {ranges.filter((r) => chosen.has(r.id)).length} of {ranges.length} {ranges.length === 1 ? "clip" : "clips"} to export, in this order
            </p>
            <Button type="button" variant="ghost" size="sm" onClick={() => onChosen(() => new Set(allOn ? [] : ranges.map((r) => r.id)))}>
              {allOn ? "Clear all" : "Pick all"}
            </Button>
          </div>
          <ol className="space-y-2">
            {ranges.map((r, i) => {
              const next = ranges[i + 1];
              const canMerge = !!next && Math.max(r.end, next.end) - Math.min(r.start, next.start) <= PART_MAX_SEC;
              return (
                <RangeRow
                  key={r.id}
                  n={i + 1}
                  range={r}
                  duration={duration}
                  on={chosen.has(r.id)}
                  current={r.id === active}
                  first={i === 0}
                  last={i === ranges.length - 1}
                  canMerge={canMerge}
                  onPick={(v) => pick(r.id, v)}
                  onSelect={() => {
                    onActive(r.id);
                    onSeek(r.start);
                  }}
                  onTrim={(s, e) => trim(r.id, s, e)}
                  onPreview={() => onPreview(r.start, r.end)}
                  onMove={(d) => onRanges((l) => moveRange(l, i, i + d))}
                  onMerge={() => next && onRanges((l) => mergeRanges(l, r.id, next.id))}
                  onRemove={() => remove(r.id)}
                />
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}

function RangeRow({
  n,
  range,
  duration,
  on,
  current,
  first,
  last,
  canMerge,
  onPick,
  onSelect,
  onTrim,
  onPreview,
  onMove,
  onMerge,
  onRemove,
}: {
  n: number;
  range: Range;
  duration: number;
  on: boolean;
  current: boolean;
  first: boolean;
  last: boolean;
  canMerge: boolean;
  onPick: (v: boolean) => void;
  onSelect: () => void;
  onTrim: (start: number, end: number) => void;
  onPreview: () => void;
  onMove: (d: -1 | 1) => void;
  onMerge: () => void;
  onRemove: () => void;
}) {
  const id = useId();
  const why = rangeProblem(range, duration);
  return (
    <li className={cn("rounded-2xl px-3 py-2.5 hairline", current ? "bg-lime/10 ring-1 ring-lime" : "bg-secondary/30")}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <label className="grid h-11 w-11 shrink-0 cursor-pointer place-items-center rounded-xl focus-within:outline focus-within:outline-2 focus-within:outline-ring">
          <input type="checkbox" checked={on} onChange={(ev) => onPick(ev.target.checked)} aria-label={`Export clip ${n}`} className="h-5 w-5 accent-[hsl(var(--lime))]" />
        </label>
        <button type="button" aria-pressed={current} onClick={onSelect} className="min-h-[44px] rounded-xl px-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
          <span className="block text-[14px] font-semibold">Clip {n}</span>
          <span className="block text-[12px] tabular-nums text-muted-foreground">{lengthWords(range.end - range.start)}</span>
        </button>
        <div className="flex items-end gap-2">
          <ClockInput label={`Start of clip ${n}`} short="Start" value={range.start} min={0} max={Math.max(0, range.end - PART_MIN_SEC)} onCommit={(t) => onTrim(t, range.end)} />
          <ClockInput label={`End of clip ${n}`} short="End" value={range.end} min={range.start + PART_MIN_SEC} max={duration} onCommit={(t) => onTrim(range.start, t)} />
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Preview clip ${n}`} onClick={onPreview}>
            <Play className="h-4 w-4" aria-hidden />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move clip ${n} up`} disabled={first} onClick={() => onMove(-1)}>
            <ArrowUp className="h-4 w-4" aria-hidden />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move clip ${n} down`} disabled={last} onClick={() => onMove(1)}>
            <ArrowDown className="h-4 w-4" aria-hidden />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Merge clip ${n} with clip ${n + 1}`} disabled={!canMerge} onClick={onMerge}>
            <Merge className="h-4 w-4" aria-hidden />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove clip ${n}`} onClick={onRemove}>
            <Trash2 className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      </div>
      {why && (
        <p id={`${id}-why`} className="mt-1 text-[12px] text-destructive" role="status">
          {why}
        </p>
      )}
    </li>
  );
}

function ClockInput({ label, short, value, min, max, onCommit }: { label: string; short: string; value: number; min: number; max: number; onCommit: (t: number) => void }) {
  const id = useId();
  const [text, setText] = useState(() => clockTenths(value));
  const [bad, setBad] = useState(false);
  useEffect(() => {
    setText(clockTenths(value));
    setBad(false);
  }, [value]);
  const commit = () => {
    const t = parseClock(text);
    if (t === null || t < min - 0.05 || t > max + 0.05) {
      setBad(true);
      return;
    }
    setBad(false);
    const c = Math.min(max, Math.max(min, t));
    if (Math.abs(c - value) > 0.001) onCommit(c);
    else setText(clockTenths(value));
  };
  return (
    <div className="flex flex-col">
      <label htmlFor={id} className="text-[11px] font-medium text-muted-foreground">
        <span aria-hidden>{short}</span>
        <span className="sr-only">{label}, minutes and seconds</span>
      </label>
      <Input
        id={id}
        inputMode="decimal"
        value={text}
        aria-invalid={bad || undefined}
        aria-describedby={bad ? `${id}-bad` : undefined}
        onChange={(ev) => setText(ev.target.value.slice(0, 10))}
        onBlur={commit}
        onKeyDown={(ev) => ev.key === "Enter" && commit()}
        className={cn("h-11 w-[5.5rem] rounded-xl text-center text-[14px] tabular-nums", bad && "border-destructive")}
      />
      {bad && (
        <span id={`${id}-bad`} className="mt-0.5 text-[11px] text-destructive">
          {clockTenths(min)} to {clockTenths(max)}
        </span>
      )}
    </div>
  );
}
