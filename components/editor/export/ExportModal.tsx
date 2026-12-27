"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Check, Download, Lock, Send, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/shared/Sheet";
import { api, ApiError } from "@/lib/client/api";
import { deviceCaps, exactCaps, learnFrom } from "@/lib/client/render/caps";
import { DeviceProblem, deviceCheck, deviceRenderer, release, serverRenderer, settingsKey, type DeviceProgress, type DeviceResult } from "@/lib/client/render/engine";
import { refreshDeviceOffer, useDeviceOffer } from "@/lib/client/render/offer";
import { watchPower } from "@/lib/client/render/power";
import { uploadVideo } from "@/lib/client/upload-manager";
import { EXPORT_P, docDurationUs, exportSize, pLabel, type ProjectDoc } from "@/lib/editor/doc-core";
import { CODECS, CODEC_LABEL, CODEC_NOTE, QUALITIES, QUALITY_LABEL, QUALITY_NOTE, estimateBytes, sourcesSmaller, type Codec, type ExportAllowance, type ExportSettings, type ExportView, type Quality } from "@/lib/editor/export-core";
import { exportMinutes } from "@/lib/editor/export-minutes";
import type { ExportP } from "@/lib/editor/doc-core";
import type { EditorFile } from "@/lib/editor/projects";
import { PROFILE_LABEL, bestP, runningSlow, sizeProblem, sizeReason, type Alt, type Caps, type SizeProblem } from "@/lib/render/caps-core";
import { STAGE_TEXT } from "@/lib/render/job-core";
import { MODE_LABEL, MODE_NOTE, NO_POWER, RENDER_MODES, modeSeconds, powerNote, powerWarning, remainingSeconds, suggestedMode, type Power, type RenderMode } from "@/lib/render/modes-core";
import { cn } from "@/lib/utils";

/**
 * R1564: the export window. Sizes come from the plan (larger ones are shown locked, with why), then the codec and
 * the quality; it shows the size of the file it will make, the minutes it uses and a note when the footage is
 * smaller than the export. Export asks the server (POST /api/editor/projects/[id]/exports) and hands the new export
 * to `onStarted`; ExportManager shows its progress.
 *
 * R1581: "Where" picks Outlly's servers (the default, and the way for anything this device can't make) or this
 * device (lib/client/render). The device answer is measured here, never on editor open. A device export shows its
 * progress here, can be stopped, uses no export minutes, and ends with the file to download, share or save to the
 * Media Library; nothing is uploaded unless the person asks.
 *
 * R1584: on this device, a size the device can't make for this project is shown switched off with why (the
 * encoder's own answer for the project's exact frame, the device's measured profile, or a render that already
 * stopped there), never tried and never swapped for a smaller one. "Mode" sets how hard the device works (Battery
 * saver, Balanced, Maximum performance); the battery is read where the browser shows one and never guessed. The
 * progress shows the time left once the render's own speed can tell.
 *
 * Mount it with the saved timeline: the server exports what is saved, so save first.
 */
export type ExportModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  /** The project's name, for the device file's name. */
  projectName?: string;
  /** The timeline as saved. */
  doc: ProjectDoc;
  /** The largest size the plan exports (exportMaxP). */
  maxP: number;
  planName: string;
  /** Each file's own size, to tell when footage is smaller than the export. */
  sizes: Record<string, { width: number | null; height: number | null } | undefined>;
  /** The project's files: with them the window offers making the video on this device. */
  files?: ReadonlyMap<string, EditorFile>;
  /** True while the timeline has changes not saved yet. */
  unsaved?: boolean;
  onStarted?: (e: ExportView) => void;
};

type Where = "server" | "device";
type Run = { at: number; p: DeviceProgress; ctrl: AbortController; expected: number | null; s: ExportSettings; mode: RenderMode };
type Save = { state: "idle" } | { state: "saving"; fraction: number } | { state: "saved"; mediaId: string };

const SEG = "min-h-11 rounded-2xl px-3 py-2 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed";
const on = "bg-lime/25 text-foreground ring-2 ring-lime";
const off = "hairline text-foreground hover:bg-secondary";
const DEVICE_FAILED = "The video couldn't be made on this device. Try again, or make it on Outlly's servers.";

export function fileSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** 45 s, 2 min 05 s. */
export function seconds(s: number): string {
  const n = Math.max(0, Math.round(s));
  return n < 60 ? `${n} s` : `${Math.floor(n / 60)} min ${String(n % 60).padStart(2, "0")} s`;
}

/** The share of a device export done, as the bar shows it (finishing the file is the last bit). */
export function devicePercent(p: DeviceProgress): number {
  if (p.stage === "preparing" || p.frames <= 0) return 0;
  if (p.stage === "finishing") return 99;
  return Math.min(98, Math.floor((p.done / p.frames) * 98));
}

/** Why a size is switched off on this device, in a few words under its name. */
export const SIZE_OFF: Record<SizeProblem, string> = { encoder: "Not supported on this device", profile: "More than this device makes safely", refused: "Didn't finish on this device before" };

export const altLabel = (a: Alt) => (a.kind === "size" ? `Use ${pLabel(a.p)}` : a.kind === "codec" ? `Use ${CODEC_LABEL[a.codec]}` : "Make it on Outlly's servers");

export function ExportModal({ open, onOpenChange, projectId, projectName, doc, maxP, planName, sizes, files: projectFiles, unsaved, onStarted }: ExportModalProps) {
  const { width: canvasW, height: canvasH, fps: canvasFps } = doc.canvas;
  // R1585: the admin's switch. Off, the window is what it was before device rendering: every export on the servers.
  const offered = useDeviceOffer().editor;
  const files = offered ? projectFiles : undefined;
  const [p, setP] = useState<ExportP>(() => (EXPORT_P.filter((x) => x <= Math.min(1080, maxP)).at(-1) ?? 720) as ExportP);
  const [codec, setCodec] = useState<Codec>("h264");
  const [quality, setQuality] = useState<Quality>("standard");
  const [allowance, setAllowance] = useState<ExportAllowance | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [where, setWhere] = useState<Where>("server");
  const [caps, setCaps] = useState<Caps | null>(null);
  const [capsDone, setCapsDone] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [tick, setTick] = useState(0);
  const [result, setResult] = useState<{ r: DeviceResult; s: ExportSettings } | null>(null);
  const [save, setSave] = useState<Save>({ state: "idle" });
  const [picked, setPicked] = useState<RenderMode | null>(null);
  const [power, setPower] = useState<Power>(NO_POWER);
  const key = useRef<string | null>(null);
  const runRef = useRef<Run | null>(null);
  runRef.current = run;
  const resultRef = useRef<DeviceResult | null>(null);
  resultRef.current = result?.r ?? null;
  const savingRef = useRef(false);
  const saveCtrl = useRef<AbortController | null>(null);
  savingRef.current = save.state === "saving";

  useEffect(() => {
    if (!open) return;
    if (!runRef.current && !resultRef.current) setError(null);
    key.current = null;
    let live = true;
    void refreshDeviceOffer();
    serverAllowance(projectId)
      .then((a) => live && setAllowance(a))
      .catch(() => {});
    if (files)
      deviceCaps()
        .then((c) => {
          if (live) setCaps(c);
          // The encoder's answer for this project's own frames; the sizes show as they were until it comes.
          return exactCaps(c, { width: canvasW, height: canvasH }, canvasFps);
        })
        .then((c) => live && setCaps(c))
        .catch(() => live && setCaps(null))
        .finally(() => live && setCapsDone(true));
    return () => {
      live = false;
    };
  }, [open, projectId, files, canvasW, canvasH, canvasFps]);

  // Asked as the editor opens too, so the window already knows by the time it is opened.
  useEffect(() => {
    void refreshDeviceOffer();
  }, []);

  // The device choice was taken away while it was picked: back to the servers (a running or finished export is left alone).
  useEffect(() => {
    if (!offered && where === "device" && !run && !result) setWhere("server");
  }, [offered, where, run, result]);

  // The battery, where the browser shows one, while the window is open or a device export runs.
  // R1586: a running device export keeps its battery reading even when the admin takes the choice away meanwhile.
  const watching = (open && !!files) || !!run;
  useEffect(() => {
    if (!watching) return;
    return watchPower(setPower);
  }, [watching]);

  // Leaving the editor stops a device export and lets its file go (unless it is still being saved).
  useEffect(
    () => () => {
      runRef.current?.ctrl.abort();
      if (!savingRef.current) release(resultRef.current);
    },
    [],
  );

  useEffect(() => {
    if (!run) return;
    setTick(performance.now());
    const t = setInterval(() => setTick(performance.now()), 1000);
    const stay = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", stay);
    return () => {
      clearInterval(t);
      window.removeEventListener("beforeunload", stay);
    };
  }, [run]);

  const durationUs = docDurationUs(doc);
  const settings: ExportSettings = { p, codec, quality };
  const out = exportSize(doc.canvas, p);
  const bytes = estimateBytes(settings, doc.canvas.fps, durationUs);
  const minutes = exportMinutes(durationUs);
  const smaller = useMemo(() => sourcesSmaller(doc, sizes, p), [doc, sizes, p]);
  const short = allowance ? minutes > allowance.left : false;
  const empty = durationUs <= 0;
  const device = where === "device";
  const avail = files ? deviceRenderer.available(capsDone ? caps : null) : null;
  const unavailable = avail && !avail.ok ? (capsDone && !caps ? "This browser can't make videos on the device." : avail.reason) : null;
  const check = caps && avail?.ok ? deviceCheck(caps, doc, settings, bytes) : null;
  const mode = picked ?? suggestedMode(power);
  const note = device ? powerNote(power, mode) : null;
  /** Why this device doesn't make a size for this project (only when making it here). */
  const sizeOff = (x: ExportP): SizeProblem | null => (device && caps && avail?.ok ? sizeProblem(caps, { p: x, codec, fps: canvasFps, canvas: doc.canvas }) : null);
  const best = device && caps && avail?.ok ? bestP(caps, { codec, fps: canvasFps, canvas: doc.canvas }) : null;

  // A change of choice is a new request; the same choice sent again (a double click, a retry after a network blip) is not.
  useEffect(() => {
    key.current = null;
  }, [p, codec, quality]);

  async function startServer() {
    setBusy(true);
    setError(null);
    key.current ??= typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    try {
      const r = await serverRenderer.render({ projectId, settings, key: key.current });
      setAllowance(r.allowance);
      onStarted?.(r.export);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : "The export couldn't start. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function startDevice() {
    if (!caps || !files || !check?.ok) return;
    setError(null);
    const ctrl = new AbortController();
    const s = settings;
    const m = mode;
    setRun({ at: performance.now(), p: { stage: "preparing", done: 0, frames: 0 }, ctrl, expected: modeSeconds(check.seconds, m), s, mode: m });
    let lock: { release(): Promise<void> } | null = null;
    try {
      lock = (await (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock?.request("screen")) ?? null;
    } catch {}
    try {
      const r = await deviceRenderer.render({ projectName: projectName || "video", doc, settings: s, files, caps, mode: m }, { signal: ctrl.signal, onProgress: (pr) => setRun((x) => (x && x.ctrl === ctrl ? { ...x, p: pr } : x)) });
      setCaps(learnFrom(caps, { frames: r.frames, ms: r.workMs, width: r.width, height: r.height }, settingsKey(doc, s)));
      setResult({ r, s });
      setSave({ state: "idle" });
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") setError(e instanceof DeviceProblem ? e.message : DEVICE_FAILED);
      // A frame the device couldn't make is remembered, so it shows switched off instead of being tried again.
      if (e instanceof DeviceProblem && e.caps) setCaps(e.caps);
    } finally {
      setRun(null);
      void lock?.release().catch(() => {});
    }
  }

  async function saveToLibrary() {
    if (!result) return;
    setError(null);
    setSave({ state: "saving", fraction: 0 });
    const ctrl = new AbortController();
    saveCtrl.current = ctrl;
    try {
      const r = await uploadVideo<{ id: string }>(result.r.file, (f) => setSave({ state: "saving", fraction: f }), ctrl.signal, { source: "export", cancelOnAbort: true });
      setSave({ state: "saved", mediaId: r.media.id });
    } catch (e) {
      setSave({ state: "idle" });
      if (!ctrl.signal.aborted) setError(e instanceof ApiError || e instanceof Error ? e.message : "It couldn't be saved. Try again.");
    } finally {
      if (saveCtrl.current === ctrl) saveCtrl.current = null;
    }
  }

  async function share() {
    if (!result) return;
    try {
      await navigator.share({ files: [result.r.file], title: result.r.file.name });
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") setError("It couldn't be shared from here. Download it instead.");
    }
  }

  function another() {
    release(result?.r ?? null);
    setResult(null);
    setSave({ state: "idle" });
    setError(null);
  }

  function pick(a: Alt) {
    if (a.kind === "size") setP(a.p);
    else if (a.kind === "codec") setCodec(a.codec);
    else setWhere("server");
  }

  const errorLine = error && (
    <p role="alert" className="text-[13px] font-semibold text-destructive">
      {error}
    </p>
  );

  if (run) {
    const pct = devicePercent(run.p);
    const elapsed = Math.max(0, tick - run.at);
    const slow = runningSlow(run.expected, elapsed, run.p.frames ? run.p.done / run.p.frames : 0);
    const left = run.p.stage === "rendering" ? remainingSeconds(run.p, elapsed) : null;
    const low = powerWarning(power);
    return (
      <Sheet open={open} onOpenChange={onOpenChange} title="Export video" description="Made on this device. Keep this tab open until it is done.">
        <div className="space-y-4" data-testid="device-export-run">
          <p className="text-[14px] font-semibold" data-testid="device-export-title">
            Making {pLabel(run.s.p)} {CODEC_LABEL[run.s.codec]} on this device · {pct}%
          </p>
          <p className="text-[12px] text-muted-foreground" data-testid="device-export-mode-run">
            {MODE_LABEL[run.mode]} mode
          </p>
          <div>
            <div className="flex justify-between text-[12px] text-muted-foreground" aria-live="polite">
              <span>{STAGE_TEXT[run.p.stage]}</span>
              <span>{pct}%</span>
            </div>
            <div role="progressbar" aria-label="Export progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="mt-1 h-2 overflow-hidden rounded-full bg-secondary">
              <div className="h-full rounded-full bg-lime transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
            </div>
            <p className="mt-2 text-[12px] text-muted-foreground">
              {seconds(elapsed / 1000)} so far
              {left !== null ? <span data-testid="device-export-left">, about {seconds(left)} left</span> : run.expected && !run.p.again ? `, about ${seconds(run.expected)} in all` : ""}
            </p>
          </div>
          {run.p.again && (
            <p role="status" className="rounded-2xl bg-secondary/50 p-3 text-[13px]" data-testid="device-export-again">
              This device&apos;s video encoder stopped part-way, so the video is being made again from the start in a steadier way. It takes longer. You don&apos;t need to do anything.
            </p>
          )}
          {low && (
            <p role="status" className="rounded-2xl bg-secondary/50 p-3 text-[13px]" data-testid="device-export-low">
              {low}
            </p>
          )}
          {slow && (
            <div className="space-y-2 rounded-2xl bg-secondary/50 p-3 text-[13px]">
              <p>This is taking much longer than expected. The device may be busy or warm.</p>
              <Button
                variant="outline"
                onClick={() => {
                  run.ctrl.abort();
                  setWhere("server");
                }}
              >
                Stop and switch to Outlly&apos;s servers
              </Button>
            </div>
          )}
          {errorLine}
          <div className="flex justify-end">
            <Button variant="outline" data-testid="device-export-stop" onClick={() => run.ctrl.abort()}>
              Stop
            </Button>
          </div>
        </div>
      </Sheet>
    );
  }

  if (result) {
    const { r, s } = result;
    const canShare = typeof navigator !== "undefined" && typeof navigator.canShare === "function" && navigator.canShare({ files: [r.file] });
    return (
      <Sheet open={open} onOpenChange={onOpenChange} title="Your video is ready" description="Made on this device. Download it, or save it to your Media Library to post it.">
        <div className="space-y-4" data-testid="device-export-done">
          <video src={r.url} controls playsInline preload="metadata" aria-label="The finished video" className="max-h-72 w-full rounded-2xl bg-black object-contain" />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-2xl bg-secondary/50 p-3 text-[13px]">
            <dt className="text-muted-foreground">Frame</dt>
            <dd className="text-right font-semibold">
              {r.width} x {r.height}, {r.fps} fps
            </dd>
            <dt className="text-muted-foreground">Length</dt>
            <dd className="text-right font-semibold">{seconds(r.durationUs / 1e6)}</dd>
            <dt className="text-muted-foreground">File size</dt>
            <dd className="text-right font-semibold" data-testid="device-export-bytes">
              {fileSize(r.bytes)}
            </dd>
            <dt className="text-muted-foreground">Format</dt>
            <dd className="text-right font-semibold">
              MP4, {CODEC_LABEL[s.codec]}
              {r.sound ? ", AAC sound" : ""}
            </dd>
            <dt className="text-muted-foreground">Made in</dt>
            <dd className="text-right font-semibold">{seconds(r.ms / 1000)}</dd>
          </dl>
          {save.state === "saved" && (
            <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground" data-testid="device-export-saved">
              <Check className="h-4 w-4" aria-hidden />
              Saved to your{" "}
              <Link href="/content/library" className="font-semibold text-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                Media Library
              </Link>
            </p>
          )}
          {errorLine}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={another} disabled={save.state === "saving"}>
              Export another version
            </Button>
            {canShare && (
              <Button variant="outline" onClick={() => void share()}>
                <Share2 className="h-4 w-4" aria-hidden />
                Share
              </Button>
            )}
            <Button variant="outline" asChild>
              <a href={r.url} download={r.file.name}>
                <Download className="h-4 w-4" aria-hidden />
                Download
              </a>
            </Button>
            {save.state === "saved" ? (
              <Button variant="lime" asChild>
                <Link href={`/create?media=${encodeURIComponent(save.mediaId)}`}>
                  <Send className="h-4 w-4" aria-hidden />
                  Open in Create
                </Link>
              </Button>
            ) : (
              <>
                {save.state === "saving" && (
                  <Button variant="outline" className="min-h-11" data-testid="device-export-save-cancel" aria-label="Cancel saving to Media Library" onClick={() => saveCtrl.current?.abort()}>
                    Cancel
                  </Button>
                )}
                <Button variant="lime" className="min-h-11" data-testid="device-export-save" onClick={() => void saveToLibrary()} disabled={save.state === "saving"}>
                  {save.state === "saving" ? `Saving... ${Math.round(save.fraction * 100)}%` : "Save to Media Library"}
                </Button>
              </>
            )}
          </div>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Export video" description={device ? "Made on this device. Download it or save it to your Media Library after." : "Rendered on Outlly's servers and saved to your Media Library."}>
      <div className="space-y-5">
        {files && (
          <fieldset>
            <legend className="text-[14px] font-semibold">Where</legend>
            <div role="radiogroup" aria-label="Where" className="mt-2 grid gap-2 sm:grid-cols-2">
              <button type="button" role="radio" aria-checked={!device} disabled={busy} onClick={() => setWhere("server")} className={cn(SEG, !device ? on : off)} data-testid="export-where-server">
                <span className="font-semibold">On Outlly&apos;s servers</span>
                <span className="block text-[12px] text-muted-foreground">Saved to your Media Library. Uses export minutes.</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={device}
                aria-disabled={!!unavailable}
                disabled={busy || !!unavailable}
                onClick={() => setWhere("device")}
                className={cn(SEG, device ? on : off, unavailable && "opacity-60")}
                data-testid="export-where-device"
              >
                <span className="font-semibold">On this device</span>
                <span className="block text-[12px] text-muted-foreground">{unavailable ?? "Made in this browser. Uses no export minutes."}</span>
              </button>
            </div>
          </fieldset>
        )}

        <fieldset>
          <legend className="text-[14px] font-semibold">Size</legend>
          <div role="radiogroup" aria-label="Size" className="mt-2 grid grid-cols-2 gap-2">
            {EXPORT_P.map((x) => {
              const locked = x > maxP;
              const cant = locked ? null : sizeOff(x);
              const s = exportSize(doc.canvas, x);
              return (
                <button
                  key={x}
                  type="button"
                  role="radio"
                  aria-checked={p === x}
                  aria-disabled={locked || !!cant}
                  aria-describedby={locked ? "ex-locked" : cant ? "ex-device" : undefined}
                  disabled={locked || busy || (!!cant && p !== x)}
                  onClick={() => setP(x)}
                  className={cn(SEG, p === x ? on : off, (locked || cant) && "opacity-60")}
                  data-testid={`export-size-${x}`}
                  data-device={cant ?? "ok"}
                >
                  <span className="flex items-center gap-1.5 font-semibold">
                    {pLabel(x)}
                    {locked && <Lock className="h-3.5 w-3.5" aria-label="Not on your plan" />}
                  </span>
                  <span className="block text-[12px] text-muted-foreground">
                    {s.width} x {s.height}
                  </span>
                  {cant && <span className="block text-[12px] text-muted-foreground">{SIZE_OFF[cant]}</span>}
                </button>
              );
            })}
          </div>
          {device && caps && avail?.ok && EXPORT_P.some((x) => x <= maxP && sizeOff(x)) && (
            <p id="ex-device" className="mt-2 text-[12px] text-muted-foreground" data-testid="export-device-sizes">
              {best !== null ? `This device makes up to ${pLabel(best)} for this project.` : "This device can't make this project in this codec."} Larger sizes can be made on Outlly&apos;s servers.
            </p>
          )}
          {maxP < 2160 && (
            <p id="ex-locked" className="mt-2 text-[12px] text-muted-foreground">
              {planName} exports up to {pLabel(maxP)}. Larger sizes come with a bigger plan.{" "}
              <a href="/billing" className="font-semibold text-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                See plans
              </a>
            </p>
          )}
        </fieldset>

        <fieldset>
          <legend className="text-[14px] font-semibold">Codec</legend>
          <div role="radiogroup" aria-label="Codec" className="mt-2 grid gap-2">
            {CODECS.map((c) => (
              <button key={c} type="button" role="radio" aria-checked={codec === c} disabled={busy} onClick={() => setCodec(c)} className={cn(SEG, codec === c ? on : off)}>
                <span className="font-semibold">
                  {CODEC_LABEL[c]}
                  {c === "h265" && <span className="ml-2 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">Slower</span>}
                </span>
                <span className="block text-[12px] text-muted-foreground">{CODEC_NOTE[c]}</span>
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="text-[14px] font-semibold">Quality</legend>
          <div role="radiogroup" aria-label="Quality" className="mt-2 grid grid-cols-3 gap-2">
            {QUALITIES.map((q) => (
              <button key={q} type="button" role="radio" aria-checked={quality === q} disabled={busy} onClick={() => setQuality(q)} className={cn(SEG, "text-center font-semibold", quality === q ? on : off)}>
                {QUALITY_LABEL[q]}
              </button>
            ))}
          </div>
          <p className="mt-2 text-[12px] text-muted-foreground">{QUALITY_NOTE[quality]}</p>
        </fieldset>

        {device && (
          <fieldset data-testid="export-mode">
            <legend className="text-[14px] font-semibold">Mode</legend>
            <div role="radiogroup" aria-label="Mode" className="mt-2 grid gap-2 sm:grid-cols-3">
              {RENDER_MODES.map((m) => (
                <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setPicked(m)} className={cn(SEG, "font-semibold", mode === m ? on : off)} data-testid={`export-mode-${m}`}>
                  {MODE_LABEL[m]}
                </button>
              ))}
            </div>
            <p className="mt-2 text-[12px] text-muted-foreground">{MODE_NOTE[mode]}</p>
            {note && (
              <p role="status" className="mt-2 text-[13px] text-foreground" data-testid="export-power-note">
                {note}
              </p>
            )}
          </fieldset>
        )}

        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-2xl bg-secondary/50 p-3 text-[13px]">
          <dt className="text-muted-foreground">Made</dt>
          <dd className="text-right font-semibold">{device ? "On this device" : "On Outlly's servers"}</dd>
          <dt className="text-muted-foreground">Frame</dt>
          <dd className="text-right font-semibold">
            {out.width} x {out.height}, {doc.canvas.fps} fps
          </dd>
          <dt className="text-muted-foreground">Format</dt>
          <dd className="text-right font-semibold">
            MP4, {CODEC_LABEL[codec]}, {QUALITY_LABEL[quality]}
          </dd>
          <dt className="text-muted-foreground">File size</dt>
          <dd className="text-right font-semibold">about {fileSize(bytes)}</dd>
          <dt className="text-muted-foreground">Uses</dt>
          {device ? (
            <dd className="text-right font-semibold">No export minutes</dd>
          ) : (
            <dd className="text-right font-semibold">
              {minutes} export minute{minutes === 1 ? "" : "s"}
              {allowance && <span className="block text-[12px] font-normal text-muted-foreground">{allowance.left} of {allowance.limit} left this month</span>}
            </dd>
          )}
          {device && check?.ok && (
            <>
              <dt className="text-muted-foreground">This device</dt>
              <dd className="text-right font-semibold" data-testid="export-device-profile">
                {PROFILE_LABEL[check.profile]}
              </dd>
            </>
          )}
          {device && check?.ok && check.seconds !== null && (
            <>
              <dt className="text-muted-foreground">Time</dt>
              <dd className="text-right font-semibold">about {seconds(modeSeconds(check.seconds, mode) ?? check.seconds)}</dd>
            </>
          )}
        </dl>
        {device && (
          <p className="text-[12.5px] text-muted-foreground" data-testid="export-device-note">
            Powered by your device. Outlly uses this phone, tablet or computer to make the video, so how long it takes depends on the device, its free memory, the video and the size you pick. No graphics card is needed. Keep Outlly open until it is done: closing it or switching away may pause or stop the export.
          </p>
        )}

        {device && check && !check.ok && (
          <div className="space-y-2 rounded-2xl bg-secondary/50 p-3 text-[13px]" data-testid="device-export-why">
            <p className="text-foreground">{check.reason}</p>
            <div className="flex flex-wrap gap-2">
              {check.alts.map((a) => (
                <Button key={`${a.kind}-${a.kind === "size" ? a.p : a.kind === "codec" ? a.codec : ""}`} size="sm" variant="outline" disabled={a.kind === "size" && a.p > maxP} onClick={() => pick(a)}>
                  {altLabel(a)}
                </Button>
              ))}
            </div>
          </div>
        )}
        {smaller && <p className="text-[13px] text-muted-foreground">Some footage is smaller than {pLabel(p)}, so it will be stretched and look softer than the rest. A smaller size keeps the file lighter with no loss.</p>}
        {unsaved && !device && <p className="text-[13px] text-muted-foreground">Your latest changes are still saving. The export uses the timeline as it was last saved.</p>}
        {short && allowance && !device && (
          <p className="text-[13px] text-foreground">
            This export needs {minutes} minute{minutes === 1 ? "" : "s"} and {allowance.left === 0 ? "none are" : `only ${allowance.left} ${allowance.left === 1 ? "is" : "are"}`} left this month. They come back on {new Date(allowance.resetsOn).toLocaleDateString(undefined, { day: "numeric", month: "long" })}.
          </p>
        )}
        {errorLine}

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          {device ? (
            <Button variant="lime" data-testid="device-export-start" onClick={() => void startDevice()} disabled={empty || p > maxP || !check?.ok}>
              {empty ? "Add a clip to export" : `Make ${pLabel(p)} here`}
            </Button>
          ) : (
            <Button variant="lime" onClick={() => void startServer()} disabled={busy || empty || short || p > maxP}>
              {busy ? "Starting..." : empty ? "Add a clip to export" : `Export ${pLabel(p)}`}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}

/** This month's export minutes for the project's owner. */
const serverAllowance = async (projectId: string) => (await api<{ allowance: ExportAllowance }>(`/api/editor/projects/${projectId}/exports`)).allowance;
