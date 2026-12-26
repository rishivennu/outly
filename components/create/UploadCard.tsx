"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, ChevronDown, Film, HardDrive, Info, Layers, Loader2, Pause, Play, RefreshCw, RotateCcw, Trash2, UploadCloud } from "lucide-react";
import { Button } from "@/components/ui/button";
import { acceptAttr, acceptedFormats, formatBytes, formatProblem, formatSpeed, noFileCap, type UploadLimits } from "@/lib/client/upload";
import { cn } from "@/lib/utils";
import { fmtBytes, fmtDay, type UsageState } from "@/lib/storage/quota-core";
import type { UploadState } from "./types";
import { CloudButtons } from "@/components/cloud/CloudButtons";
import { fileHeadline, videoShape, zoneCopy, type ZoneMode } from "./step1/upload-view";

/**
 * R1484: the page-wide drop for whichever Step 1 view is on screen. Only one of the drop zone and the file card is
 * mounted at a time, so there is one set of listeners. "take" hands the files over; "hold" only shows that a drop
 * does nothing now (the workspace guard still keeps the browser from opening the file).
 */
function useWindowDrop(mode: "take" | "hold" | "off", onDrop: (files: FileList | undefined) => void): boolean {
  const [over, setOver] = useState(false);
  const latest = useRef(onDrop);
  useEffect(() => {
    latest.current = onDrop;
  });
  useEffect(() => {
    if (mode === "off") return;
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const dragover = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      if (mode === "take") latest.current(e.dataTransfer?.files);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", dragover);
    window.addEventListener("drop", drop);
    return () => {
      setOver(false);
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", dragover);
      window.removeEventListener("drop", drop);
    };
  }, [mode]);
  return over;
}

/**
 * 1170: Step 1's upload card. A calm rectangle (thin dashed border, neutral fill, one lime mark) that takes a drop
 * anywhere on the page or a click anywhere on the card. Formats, the per-file limit and the storage that is left
 * all come from the server (GET /api/media/direct); nothing here is a made-up number. A drop of several videos is
 * handed to the batch planner by the caller.
 */

/** Same file picked twice (name, size and modified time): kept once. */
export const fileKey = (f: { name: string; size: number; lastModified?: number }) => `${f.name}:${f.size}:${f.lastModified ?? 0}`;
export function uniqueFiles<T extends { name: string; size: number; lastModified?: number }>(files: T[]): { files: T[]; dropped: number } {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const f of files) {
    const k = fileKey(f);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(f);
  }
  return { files: out, dropped: files.length - out.length };
}

/** Plain facts for the card's footer: formats, the per-file cap and, when the plan has one, the storage left. */
export function limitFacts(lim: UploadLimits | null) {
  const f = acceptedFormats(lim);
  const mb = lim ? (lim.maxMb ?? Math.round(lim.maxBytes / 1048576)) : null;
  const st = lim?.storage && lim.storage.limitBytes > 0 ? lim.storage : null;
  // R1209: on Free the limit is what may be uploaded this month, never shown as storage that is kept.
  const monthly = st?.kind === "monthly";
  const resetAt = monthly ? lim?.quota?.monthly?.resetAt : undefined;
  return {
    formats: f.label,
    size: mb == null || (lim && noFileCap(lim)) ? null : `Up to ${mb >= 1024 ? formatBytes(mb * 1048576) : `${mb} MB`} per file`,
    // st.label is the server's whole sentence ("200 MB used, 300 MB remaining out of 500 MB"), so the cap is formatted here.
    storage: st
      ? monthly
        ? st.over
          ? `This month's ${formatBytes(st.limitBytes)} used`
          : `${formatBytes(st.remainingBytes)} of ${formatBytes(st.limitBytes)} left this month`
        : st.over
          ? `Storage full (${formatBytes(st.limitBytes)})`
          : `${formatBytes(st.remainingBytes)} of ${formatBytes(st.limitBytes)} left`
      : null,
    full: !!st?.over,
    monthly,
    renews: resetAt ? fmtDay(resetAt) : null,
  };
}

/**
 * R1209: Step 1's meter for the limit that binds, from the server's real figures (never negative, never invented).
 * Free reads what was uploaded this month and when it renews; a paid plan reads what is kept. Null with no cap.
 */
export function quotaMeter(lim: UploadLimits | null): { state: UsageState; pct: number; label: string; text: string; tight: boolean } | null {
  const q = lim?.quota;
  if (!q) return null;
  const m = q.monthly && !q.monthly.unlimited && q.monthly.allowanceBytes > 0 ? q.monthly : null;
  const s = q.storage && !q.storage.unlimited && q.storage.capacityBytes > 0 ? q.storage : null;
  const useMonthly = lim?.storage?.kind ? lim.storage.kind === "monthly" && !!m : !!m && !s;
  const pct = (x: number) => Math.max(0, Math.min(100, Number.isFinite(x) ? x : 0));
  if (useMonthly && m) {
    const used = Math.max(0, m.usedBytes + m.reservedBytes);
    return { state: q.state, pct: pct(m.percent), label: "Monthly upload allowance", text: `${fmtBytes(used)} of ${fmtBytes(m.allowanceBytes)} uploaded this month. Renews ${fmtDay(m.resetAt)}.`, tight: q.state !== "normal" };
  }
  if (!s) return null;
  return { state: q.state, pct: pct(s.percent), label: "Storage", text: `${fmtBytes(Math.max(0, s.usedBytes))} of ${fmtBytes(s.capacityBytes)} storage used (${Math.round(pct(s.percent))}%).`, tight: q.state !== "normal" };
}

const METER_BAR: Record<UsageState, string> = { normal: "bg-lime", warning: "bg-warning", critical: "bg-destructive", full: "bg-destructive" };

/** R1209: the binding limit as a thin bar and one plain line, from quotaMeter's real figures. */
function QuotaMeterBar({ meter, full, className }: { meter: NonNullable<ReturnType<typeof quotaMeter>>; full: boolean; className?: string }) {
  return (
    <div className={cn("w-full", className)} data-testid="upload-quota" data-state={meter.state}>
      <div role="progressbar" aria-label={meter.label} aria-valuetext={meter.text} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(meter.pct)} className="h-1.5 overflow-hidden rounded-full bg-secondary">
        <div className={cn("h-full rounded-full", METER_BAR[meter.state])} style={{ width: `${meter.pct > 0 ? Math.max(2, meter.pct) : 0}%` }} />
      </div>
      <p className="mt-1.5 text-[12px] leading-snug text-muted-foreground tabular-nums">
        {meter.text}
        {meter.tight && !full && (
          <>
            {" "}
            <Link href="/billing" className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 sm:min-h-0 touch:min-h-11">
              Upgrade
            </Link>
          </>
        )}
      </p>
    </div>
  );
}

interface CardProps {
  limits: UploadLimits | null;
  /** The limits request failed (offline, server away): the size is checked when the upload starts. */
  limitsFailed?: boolean;
  onFiles: (files: File[]) => void;
  /** Why the last pick was turned away, said on the card. */
  error?: string | null;
  /** How many videos fit in one batch, for the guidance line. */
  batchMax: number;
  className?: string;
  /** R1364: Step 1 with a video already in. "replace" hands one file to onReplace (the caller asks first); "locked" takes nothing. */
  mode?: ZoneMode;
  onReplace?: (f: File) => void;
}

export function UploadCard({ limits, limitsFailed, onFiles, error, batchMax: batchProp, className, mode = "pick", onReplace }: CardProps) {
  const input = useRef<HTMLInputElement>(null);
  const [typeError, setTypeError] = useState<string | null>(null);
  const facts = limitFacts(limits);
  const meter = quotaMeter(limits);
  const full = facts.full;
  const locked = mode === "locked";
  const disabled = full || locked;
  const replace = mode === "replace";
  // A batch only starts from an empty Step 1; with a video in, one file replaces it.
  const batchMax = mode === "pick" ? batchProp : 1;
  const errId = useId();
  const factsId = useId();

  const take = (list: FileList | File[] | null | undefined) => {
    const all = Array.from(list ?? []);
    if (!all.length) return;
    const bad = all.map((f) => formatProblem(f, limits)).find(Boolean) ?? null;
    const good = all.filter((f) => !formatProblem(f, limits));
    setTypeError(bad && !good.length ? bad : bad ? `Skipped what wasn't a video. ${bad}` : null);
    if (!good.length) return;
    if (replace && onReplace) return onReplace(good[0]);
    onFiles(good);
  };

  // The whole page takes a drop while this card is on screen, so a video let go a little off target is not
  // opened by the browser in place of Create.
  const over = useWindowDrop(disabled ? "off" : "take", take);
  const copy = zoneCopy(mode, over);

  const shownError = error ?? typeError;
  const compact = mode !== "pick";

  return (
    <div className={cn("flex w-full flex-col", className)}>
      <div
        data-testid="upload-card"
        data-state={locked ? "locked" : full ? "disabled" : over ? "over" : "idle"}
        data-mode={mode}
        onClick={(e) => {
          if (disabled || (e.target as HTMLElement).closest("a,button")) return;
          input.current?.click();
        }}
        className={cn(
          "group relative flex flex-1 flex-col items-center justify-center rounded-[20px] border-[1.5px] border-dashed text-center transition-[border-color,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
          // R1523: 24px top and bottom on phones, so the zone reads as one block and not a page of its own.
          compact ? "px-4 py-6 sm:px-6" : "px-4 py-6 sm:px-8 sm:py-10",
          "focus-within:border-foreground/40 focus-within:ring-2 focus-within:ring-ring/40",
          disabled
            ? cn("border-border bg-secondary/25", full ? "cursor-not-allowed opacity-80" : "cursor-default")
            : over
              ? "cursor-copy border-[hsl(var(--lime))] bg-[hsl(var(--lime)/0.07)] shadow-[0_0_0_4px_hsl(var(--lime)/0.12)]"
              : "cursor-pointer border-foreground/20 bg-secondary/35 [@media(hover:hover)]:hover:border-foreground/35 [@media(hover:hover)]:hover:bg-secondary/50",
        )}
      >
        <span className={cn("grid shrink-0 place-items-center rounded-2xl transition-transform duration-200 motion-reduce:transition-none", compact ? "h-10 w-10" : "h-12 w-12", disabled ? "bg-secondary text-muted-foreground" : "lime-bg", over && "scale-105")} aria-hidden="true">
          {full ? <HardDrive className="h-5 w-5" /> : locked ? <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" /> : <UploadCloud className="h-5 w-5" />}
        </span>
        <h2 className={cn("font-semibold tracking-[-0.015em]", compact ? "mt-3 text-base" : "mt-4 text-lg sm:text-xl")}>{full ? (facts.monthly ? "This month's uploads are used up" : "Your storage is full") : mode === "pick" && !over ? (
          // R1531: a phone in the Home Screen app has nothing to drag, so it names the tap instead.
          <>
            <span className="pwa:hidden">{copy.heading}</span>
            <span className="hidden pwa:inline">Upload your video</span>
          </>
        ) : (
          copy.heading
        )}</h2>
        {full ? (
          <p className="mt-1 max-w-[46ch] text-sm text-muted-foreground">
            {facts.monthly ? `Your allowance renews on ${facts.renews ?? "your renewal date"}. Upgrade your plan to unlock more upload capacity immediately.` : "Delete files you no longer need in Storage, or upgrade for more room. Your files are safe."}
          </p>
        ) : copy.sub ? (
          <p className="mt-1 max-w-[46ch] text-sm text-muted-foreground">{copy.sub}</p>
        ) : null}
        {!locked && (
          <div className={cn("flex flex-wrap items-center justify-center gap-2", compact ? "mt-4" : "mt-3")}>
            {full ? (
              <>
                <Button asChild variant="primary" className="min-h-11">
                  <Link href="/billing">See plans</Link>
                </Button>
                {!facts.monthly && (
                  <Button asChild variant="subtle" className="min-h-11">
                    <Link href="/settings#storage">Manage storage</Link>
                  </Button>
                )}
              </>
            ) : (
              <>
                {!compact && <span className="basis-full pb-1 text-[13px] text-muted-foreground pwa:hidden">or</span>}
                <Button type="button" variant="primary" className="min-h-11 px-5" onClick={() => input.current?.click()} aria-describedby={cn(factsId, shownError && errId) || undefined}>
                  <UploadCloud className="h-4 w-4" aria-hidden="true" /> {replace ? "Choose another file" : "Choose File"}
                </Button>
                {/* R1461: or bring it in from Google Drive or Dropbox (shown only when their keys are set). */}
                <CloudButtons kinds={["video"]} multiple={!compact} room={batchMax} caps={{ video: limits?.maxBytes ?? null }} disabled={!limits && !limitsFailed} onFiles={take} />
              </>
            )}
          </div>
        )}
        <input
          ref={input}
          type="file"
          multiple={!compact}
          accept={acceptAttr(limits)}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          disabled={disabled}
          onChange={(e) => {
            take(e.target.files);
            e.target.value = "";
          }}
        />
        <ul id={factsId} className={cn("flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[13px] text-muted-foreground", compact ? "mt-4" : "mt-4 sm:mt-5")} aria-label="What you can upload" data-testid="upload-limits">
          <li className="inline-flex items-center gap-1.5">
            <Film className="h-3.5 w-3.5" aria-hidden="true" /> {facts.formats}
          </li>
          {facts.size ? (
            <li className="tabular-nums">{facts.size}</li>
          ) : limitsFailed ? (
            <li>Size checked when the upload starts</li>
          ) : (
            <li className="h-4 w-28 animate-pulse rounded-full bg-secondary motion-reduce:animate-none" aria-label="Checking your limits" />
          )}
          {facts.storage && (
            <li className={cn("inline-flex items-center gap-1.5 tabular-nums", facts.full && "text-foreground")}>
              <HardDrive className="h-3.5 w-3.5" aria-hidden="true" /> {facts.storage}
            </li>
          )}
        </ul>
        {/* R1531: in the app the line above already says what is left; the bar stays when storage runs low. */}
        {meter && <QuotaMeterBar meter={meter} full={full} className={cn("mt-3 max-w-[340px]", !meter.tight && !full && "pwa:hidden")} />}
        {/* R1351: only where a batch is possible. The Clipper takes one long video (batchMax 1), so it said "Drop up to 1". */}
        {batchMax > 1 && (
          <p className="mt-2 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground" data-testid="upload-batch-hint">
            <Layers className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Several videos? Drop up to {batchMax} and{" "}
              <Link href="/create/bulk" className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 sm:min-h-0 touch:min-h-11">
                plan them as a batch
              </Link>
              .
            </span>
          </p>
        )}
      </div>
      {shownError && (
        <p id={errId} role="alert" className="mt-3 flex items-start gap-2 text-sm leading-snug text-[hsl(0_72%_42%)] dark:text-destructive">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{shownError}</span>
        </p>
      )}
    </div>
  );
}

const pct = (p: number) => Math.round(Math.max(0, Math.min(1, p)) * 100);
const eta = (s?: number | null) => (s == null || !isFinite(s) || s <= 0 ? null : s < 60 ? `about ${Math.max(1, Math.round(s))} s left` : `about ${Math.round(s / 60)} min left`);
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

/** What the file row says, pure so the wording is tested: never "Uploaded" before the server has it. */
export function fileStatus(upload: UploadState, online = true): { tone: "busy" | "ok" | "bad" | "idle"; text: string } {
  switch (upload.kind) {
    case "uploading": {
      const at = pct(upload.progress);
      switch (upload.info?.phase) {
        case "preparing":
          return { tone: "busy", text: "Preparing the upload" };
        case "resuming":
          return { tone: "busy", text: `Resuming from ${at}%` };
        case "reconnecting":
          return { tone: "busy", text: online ? `Reconnecting at ${at}%. What's up is kept.` : `Waiting for a connection at ${at}%. It picks up on its own.` };
        case "finalizing":
          return { tone: "busy", text: "Finalizing the upload" };
        case "processing":
          return { tone: "busy", text: "Processing your video" };
      }
      const left = eta(upload.eta);
      return { tone: "busy", text: `Uploading ${at}%${left ? `, ${left}` : ""}` };
    }
    case "paused":
      return { tone: "idle", text: `Paused at ${pct(upload.progress)}%` };
    case "failed":
      return { tone: "bad", text: !online ? "Waiting for a connection. It starts again on its own." : upload.message };
    case "done":
      return { tone: "ok", text: "Uploaded" };
    default:
      return { tone: "idle", text: "Getting ready" };
  }
}

/** Less than half a megabyte reads as nothing yet, not as "1 MB". */
const amount = (b: number) => (b < 524_288 ? "0 MB" : formatBytes(b));

/** R1193: the quiet line under the status, "750 MB of 1 GB · 18 MB/s · 47 of 63 parts". Null when there's nothing to add. */
export function uploadDetail(upload: UploadState): string | null {
  const i = upload.kind === "uploading" ? upload.info : undefined;
  if (!i || i.phase === "preparing" || i.phase === "processing" || i.total <= 0) return null;
  const bits = [`${amount(i.bytes)} of ${formatBytes(i.total)}`];
  if (i.phase === "uploading" && i.speed) bits.push(formatSpeed(i.speed));
  if (i.partsTotal > 1) bits.push(`${i.partsDone} of ${i.partsTotal} parts`);
  return bits.join(" · ");
}

/** iPhone and iPad suspend a page in the background (an iPad says it is a Mac, but has touch). */
const isIos = () => typeof navigator !== "undefined" && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

/** The stage the card is in, read off the one upload state so no two readouts can disagree. */
export type UploadStage = "idle" | "preparing" | "uploading" | "reconnecting" | "paused" | "finalizing" | "processing" | "done" | "failed" | "offline";

export interface UploadFigures {
  stage: UploadStage;
  /** One word for the stage, the card's status pill. */
  label: string;
  /** 0..100 from the engine's fraction. Null when a number would mislead (processing, failed, not started). */
  pct: number | null;
  /** "750 MB of 1 GB" from the engine's bytes, or null (streamed uploads and the stages with no bytes moving). */
  bytes: string | null;
  /** "18 MB/s" only while bytes are moving, never a stale figure. */
  speed: string | null;
  /** "about 30 s left" only while bytes are moving and the engine has enough signal. */
  eta: string | null;
  /** "47 of 63 parts" for a multipart upload (R1193), null for a single part or when nothing is moving. */
  parts: string | null;
  /** The bar has no honest width: it animates instead (preparing, finalizing, processing). */
  indeterminate: boolean;
}

/**
 * R1212: every number on the card, from the one UploadState (lib/client/upload reports fraction, eta and info in
 * the same tick, so percent and bytes always agree). Paused keeps its percent and drops speed and time; processing
 * is its own stage with no percent at all, so "100%" never shows before the server has confirmed the file.
 */
export function uploadFigures(upload: UploadState, online = true): UploadFigures {
  const none = { bytes: null, speed: null, eta: null, parts: null, indeterminate: false };
  switch (upload.kind) {
    case "uploading": {
      const i = upload.info;
      // The number is capped at 99 until the server says done: a rounded 99.6% or the finalizing stitch is not "100%".
      const at = Math.min(pct(upload.progress), 99);
      const parts = i && i.partsTotal > 1 && i.phase !== "preparing" && i.phase !== "processing" ? `${i.partsDone} of ${i.partsTotal} parts` : null;
      const bytes = i && i.total > 0 && i.phase !== "preparing" && i.phase !== "processing" ? `${amount(i.bytes)} of ${formatBytes(i.total)}` : null;
      switch (i?.phase) {
        case "preparing":
          return { ...none, stage: "preparing", label: "Preparing", pct: null, indeterminate: true };
        case "finalizing":
          return { ...none, stage: "finalizing", label: "Finalizing", pct: at, bytes, parts, indeterminate: true };
        case "processing":
          return { ...none, stage: "processing", label: "Processing", pct: null, indeterminate: true };
        case "reconnecting":
          return { ...none, stage: online ? "reconnecting" : "offline", label: online ? "Reconnecting" : "Offline", pct: at, bytes, parts };
        case "resuming":
          return { ...none, stage: "uploading", label: "Resuming", pct: at, bytes, parts };
      }
      const moving = !i || i.phase === "uploading";
      return { stage: "uploading", label: "Uploading", pct: at, bytes, speed: moving && i?.speed ? formatSpeed(i.speed) : null, eta: moving ? eta(upload.eta) : null, parts, indeterminate: false };
    }
    case "paused":
      return { ...none, stage: "paused", label: "Paused", pct: pct(upload.progress) };
    case "done":
      return { ...none, stage: "done", label: "Uploaded", pct: 100 };
    case "failed":
      return { ...none, stage: online ? "failed" : "offline", label: online ? "Didn't upload" : "Offline", pct: null };
    default:
      return { ...none, stage: "idle", label: "Getting ready", pct: null };
  }
}

const MB = 1048576;

/**
 * R1480: a quiet line for a big file, never a block. While bytes move, a file over 100 MB hears that a 1080p export
 * goes up faster; once the bucket is putting a file over 200 MB together, that the wait is normal.
 */
export function bigFileNote(size: number | null | undefined, stage: UploadStage): string | null {
  if (!size || size <= 100 * MB) return null;
  if (stage === "finalizing" || stage === "processing") return size > 200 * MB ? "Big files take a minute here. Keep this tab open." : null;
  if (stage === "preparing" || stage === "uploading" || stage === "reconnecting" || stage === "offline" || stage === "paused") return "Big file. It will upload, but a 1080p export uploads faster.";
  return null;
}

/** "MP4", "MOV", "WEBM": the container, from the type the browser or server gave, else the file's extension. */
export function fileFormat(mimeType: string | null | undefined, name: string): string | null {
  const m = (mimeType ?? "").toLowerCase();
  if (m === "video/quicktime") return "MOV";
  if (m === "video/x-matroska") return "MKV";
  const sub = /^video\/([a-z0-9.-]+)$/.exec(m)?.[1];
  if (sub && !/^x-/.test(sub)) return sub.toUpperCase();
  const ext = /\.([a-z0-9]{2,5})$/i.exec(name)?.[1];
  return ext ? ext.toUpperCase() : null;
}

interface FileProps {
  name: string;
  size: number | null;
  poster: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  /** The container type, for the format fact. */
  mimeType?: string | null;
  upload: UploadState;
  online: boolean;
  onPause?: () => void;
  onResume?: () => void;
  onRetry?: () => void;
  /** R1193: stop for good, and tell the server to drop what already went up. */
  onCancel?: () => void;
  onRemove: () => void;
  onReplace: (f: File) => void;
  limits: UploadLimits | null;
  limitsFailed?: boolean;
  /** The playable video once it is in (the preview shows it in place of the poster). */
  src?: string | null;
  /** R1484: what a drop on the page does with a video in: "replace" (after the confirm) or "locked" while bytes move. */
  dropMode?: ZoneMode;
  className?: string;
}

/**
 * The video picked on Step 1, with its own progress, pause, retry, replace and remove.
 * R1212: every figure comes from uploadFigures, so the percentage, the bytes and the bar never tell different
 * stories, and "Uploaded" waits for the server (upload.kind "done").
 * R1484: Step 1's one container once a video is in (the drop zone is no longer beside it). Preview on the left and
 * the details on the right from 768px, stacked on phones. Once the server has the file the preview is the video
 * itself. A drop anywhere on the page replaces it (after the same confirm as Replace), never while bytes are moving.
 */
export function UploadFileCard({ name, size, poster, src, duration, width, height, mimeType, upload, online, onPause, onResume, onRetry, onCancel, onRemove, onReplace, limits, limitsFailed, dropMode = "replace", className }: FileProps) {
  const picker = useRef<HTMLInputElement>(null);
  const st = fileStatus(upload, online);
  const fig = uploadFigures(upload, online);
  // Read after mount: the server render can't know the device.
  const [ios, setIos] = useState(false);
  useEffect(() => setIos(isIos()), []);
  const [pickError, setPickError] = useState<string | null>(null);
  const errId = useId();
  const dims = videoShape(width, height);
  const shape = dims?.shape ?? null;
  const format = fileFormat(mimeType, name);
  const facts = [size ? formatBytes(size) : null, duration ? clock(duration) : null, shape, format].filter(Boolean) as string[];
  const lim = limitFacts(limits);
  const meter = quotaMeter(limits);
  const busy = upload.kind === "uploading";
  const locked = dropMode === "locked";
  // Once the bucket is stitching the parts there is nothing left to pause, and once it's processing nothing to cancel.
  const phase = upload.kind === "uploading" ? upload.info?.phase : undefined;
  const stitching = phase === "finalizing" || phase === "processing";
  const cancellable = ((busy && phase !== "processing") || upload.kind === "paused") && !!onCancel;
  const showBar = upload.kind !== "done" && upload.kind !== "idle";
  const barWidth = fig.indeterminate ? 100 : Math.max(fig.pct ?? 0, 2);
  const barTone = upload.kind === "failed" ? "bg-destructive/70" : upload.kind === "paused" ? "bg-foreground/40" : fig.stage === "offline" || fig.stage === "reconnecting" ? "bg-warning" : fig.stage === "processing" ? "bg-accent" : "bg-lime";
  const under = [fig.bytes, fig.speed, fig.eta, fig.parts].filter(Boolean).join(" · ");
  const bigNote = bigFileNote(size ?? (upload.kind === "uploading" ? upload.info?.total : null), fig.stage);
  // With the big number on show, the status line says what is happening in words; the figures live in the progress block
  // (st.text keeps the numbers for the progressbar's aria-valuetext).
  const LINE: Partial<Record<UploadStage, string>> = { uploading: "Sending to Outlly.", paused: "Resume whenever you're ready.", reconnecting: "Picking up where it left off.", offline: "Waiting for your connection.", finalizing: "Putting the parts together.", processing: "Checking the file on our side.", preparing: "Reading the file." };
  const statusText = upload.kind === "done" ? "Ready for your story." : showBar && st.tone !== "bad" ? (LINE[fig.stage] ?? st.text) : st.text;
  const headline = fileHeadline(upload, fig.label);
  const StatusIcon = st.tone === "busy" ? Loader2 : st.tone === "ok" ? CheckCircle2 : st.tone === "bad" ? AlertCircle : fig.stage === "paused" ? Pause : null;
  /** A pick or a drop: the first video in it, checked like the drop zone checks; the caller confirms the swap. */
  const pickOne = (list: FileList | File[] | null | undefined) => {
    const all = Array.from(list ?? []);
    if (!all.length) return;
    const good = all.find((f) => !formatProblem(f, limits));
    setPickError(good ? null : (all.map((f) => formatProblem(f, limits)).find(Boolean) ?? null));
    if (good) onReplace(good);
  };
  const over = useWindowDrop(locked ? "hold" : "take", pickOne);
  const dropCopy = zoneCopy(locked ? "locked" : "replace", true);
  return (
    <div data-testid="upload-file" data-state={upload.kind} data-stage={fig.stage} data-drop={over ? (locked ? "locked" : "over") : undefined} className={cn("relative flex min-w-0 flex-col overflow-hidden rounded-[20px] bg-card", over && !locked && "ring-2 ring-[hsl(var(--lime))]", className)}>
      <div className="grid min-w-0 gap-3 p-3 sm:gap-4 sm:p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:items-center">
        <div className="grid min-w-0 place-items-center overflow-hidden rounded-2xl bg-secondary/60 p-2" data-testid="upload-thumb" data-shape={shape ?? undefined}>
          {upload.kind === "done" && src ? (
            <video
              data-testid="upload-video"
              src={src}
              poster={poster ?? undefined}
              controls
              playsInline
              preload="metadata"
              aria-label={`Preview of ${name}`}
              className="block h-auto max-h-[clamp(180px,42vh,380px)] w-auto max-w-full rounded-xl bg-black object-contain"
            />
          ) : poster ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={poster} alt="" decoding="async" className="block h-auto max-h-[clamp(160px,36vh,340px)] w-auto max-w-full rounded-xl object-contain" />
          ) : (
            <span className="grid h-[clamp(120px,22vh,200px)] max-w-full place-items-center rounded-xl bg-secondary" style={{ aspectRatio: dims?.ratio ?? "16 / 9" }}>
              <Film className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
            </span>
          )}
        </div>
        <div className="flex min-w-0 flex-col">
          <p className="truncate text-[15px] font-semibold leading-tight" title={name}>
            {name}
          </p>
          {facts.length > 0 && (
            <ul className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums text-muted-foreground" aria-label="About this video">
              {facts.map((f, i) => (
                <li key={f} className="inline-flex items-center gap-2">
                  {i > 0 && <span aria-hidden="true">·</span>}
                  {f}
                </li>
              ))}
            </ul>
          )}
          <p role="status" aria-live="polite" className="mt-3 flex min-w-0 items-start gap-2 text-[13px] leading-snug">
            {StatusIcon && <StatusIcon className={cn("mt-px h-4 w-4 shrink-0", st.tone === "busy" && "animate-spin motion-reduce:animate-none", st.tone === "ok" ? "text-success-ink" : st.tone === "bad" ? "text-[hsl(0_72%_42%)] dark:text-destructive" : "text-muted-foreground")} aria-hidden="true" />}
            <span className="min-w-0">
              <span className="font-semibold text-foreground">{headline}</span>
              <span className={cn("tabular-nums", st.tone === "bad" ? "text-[hsl(0_72%_42%)] dark:text-destructive" : "text-muted-foreground")}>
                {" "}
                {statusText}
              </span>
            </span>
          </p>
          {showBar && (
            <div className="mt-3" data-testid="upload-progress">
              <div className="flex items-end justify-between gap-3">
                <p className="text-2xl font-semibold leading-none tabular-nums tracking-[-0.02em]" aria-hidden="true">
                  {fig.pct === null ? <span className="text-base text-muted-foreground">{fig.stage === "processing" ? "Processing" : fig.stage === "preparing" ? "Preparing" : "Stopped"}</span> : `${fig.pct}%`}
                </p>
                {under && (
                  <p data-testid="upload-detail" className="min-w-0 truncate text-xs tabular-nums text-muted-foreground">
                    {under}
                  </p>
                )}
              </div>
              <span className="mt-2 block h-2 w-full overflow-hidden rounded-full bg-secondary" role="progressbar" aria-label={`Upload of ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={fig.pct ?? undefined} aria-valuetext={st.text}>
                <span className={cn("block h-full rounded-full transition-[width] duration-300 ease-out motion-reduce:transition-none", barTone, fig.indeterminate && "animate-pulse motion-reduce:animate-none")} style={{ width: `${barWidth}%` }} />
              </span>
              {bigNote && (
                <p data-testid="upload-big-note" className="mt-2 flex items-start gap-1.5 text-xs leading-snug text-muted-foreground">
                  <Info className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{bigNote}</span>
                </p>
              )}
              {busy && !(bigNote && stitching) && (
                <p className="mt-2 text-xs leading-snug text-muted-foreground">
                  {ios ? "Keep Outlly open. Uploads pause in the background and pick up when you come back." : "Keep this tab open while it uploads. A dropped connection picks up where it left off."}
                </p>
              )}
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2" data-testid="upload-actions">
            {busy && !stitching && onPause && (
              <Button variant="subtle" size="sm" className="min-h-11" onClick={onPause}>
                <Pause className="h-4 w-4" aria-hidden="true" /> Pause
              </Button>
            )}
            {upload.kind === "paused" && onResume && (
              <Button variant="primary" size="sm" className="min-h-11" onClick={onResume}>
                <Play className="h-4 w-4" aria-hidden="true" /> Resume
              </Button>
            )}
            {((busy && phase !== "processing") || upload.kind === "paused") && onCancel && (
              <Button variant="ghost" size="sm" className="min-h-11" onClick={onCancel}>
                Cancel upload
              </Button>
            )}
            {upload.kind === "failed" && onRetry && (
              <Button variant="primary" size="sm" className="min-h-11" onClick={onRetry} disabled={!online}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" /> Try again
              </Button>
            )}
            <div className="ml-auto flex items-center gap-1.5">
              {!busy && (
                <Button variant="subtle" size="sm" className="min-h-11" onClick={() => picker.current?.click()} aria-describedby={pickError ? errId : undefined}>
                  <RefreshCw className="h-4 w-4" aria-hidden="true" /> Replace
                </Button>
              )}
              {!cancellable && (
                <Button variant="ghost" size="sm" className="min-h-11" onClick={onRemove} aria-label={busy ? `Stop uploading ${name}` : `Remove ${name}`}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" /> {busy ? "Stop" : "Remove"}
                </Button>
              )}
            </div>
            <input
              ref={picker}
              type="file"
              accept={acceptAttr(limits)}
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                pickOne(e.target.files);
                e.target.value = "";
              }}
            />
          </div>
          {pickError && (
            <p id={errId} role="alert" className="mt-2 flex items-start gap-2 text-sm leading-snug text-[hsl(0_72%_42%)] dark:text-destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{pickError}</span>
            </p>
          )}
        </div>
      </div>
      {/* The same real limits the empty drop zone shows, so they stay in sight once a video is in. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border/70 px-3 py-2.5 sm:px-4" data-testid="upload-file-limits">
        <ul className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted-foreground" aria-label="What you can upload">
          <li className="inline-flex items-center gap-1.5">
            <Film className="h-3.5 w-3.5" aria-hidden="true" /> {lim.formats}
          </li>
          {lim.size ? <li className="tabular-nums">{lim.size}</li> : limitsFailed ? <li>Size checked when the upload starts</li> : null}
          {!busy && <li>Drop another video here to replace it</li>}
        </ul>
        {meter ? (
          <QuotaMeterBar meter={meter} full={lim.full} className="min-w-[200px] flex-1 sm:max-w-[340px]" />
        ) : lim.storage ? (
          <p className={cn("inline-flex items-center gap-1.5 text-[13px] tabular-nums text-muted-foreground", lim.full && "text-foreground")}>
            <HardDrive className="h-3.5 w-3.5" aria-hidden="true" /> {lim.storage}
          </p>
        ) : null}
      </div>
      {over && (
        <div data-testid="upload-file-drop" className={cn("pointer-events-none absolute inset-0 z-[1] grid place-items-center rounded-[20px] p-6 text-center backdrop-blur-sm", locked ? "bg-background/85" : "bg-background/80")} aria-hidden="true">
          <div>
            <span className={cn("mx-auto grid h-12 w-12 place-items-center rounded-2xl", locked ? "bg-secondary text-muted-foreground" : "lime-bg")}>
              {locked ? <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" /> : <UploadCloud className="h-5 w-5" />}
            </span>
            <p className="mt-3 text-lg font-semibold tracking-[-0.015em]">{dropCopy.heading}</p>
            {dropCopy.sub && <p className="mt-1 max-w-[46ch] text-sm text-muted-foreground">{dropCopy.sub}</p>}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * R1212: the tips under the card, folded by default. The formats and the per-file cap are the server's own
 * (GET /api/media/direct, through limitFacts), never typed in here; the rest is guidance.
 */
export function UploadTips({ limits, limitsFailed, className }: { limits: UploadLimits | null; limitsFailed?: boolean; className?: string }) {
  const facts = limitFacts(limits);
  const [open, setOpen] = useState(false);
  const rows: { k: string; v: ReactNode }[] = [
    { k: "Formats", v: facts.formats },
    { k: "File size", v: facts.size ?? (limitsFailed ? "Checked when the upload starts" : "Checking your limits") },
    { k: "Shape", v: "Vertical 9:16 fits Reels, Shorts and TikTok without bars. Square and 16:9 suit feeds and YouTube." },
    { k: "Connection", v: "Keep this tab open while it uploads. A dropped connection picks up where it left off, and a reload resumes from the parts already in." },
    { k: "Music", v: "Want trending music? Add it in Instagram, YouTube or your editor, export the video, then upload it here. Outlly posts the sound that's in your video to every platform." },
    { k: "Saving", v: "Your work saves as you go: to this browser straight away, and to Outlly once the video is in." },
  ];
  return (
    <details data-testid="upload-tips" onToggle={(e) => setOpen(e.currentTarget.open)} className={cn("group rounded-2xl bg-card/60 hairline", className)}>
      <summary aria-expanded={open} className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-2xl px-4 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-secondary/50 [&::-webkit-details-marker]:hidden">
        <span className="inline-flex items-center gap-2">
          <Info className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> Tips for a smooth upload
        </span>
        <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
      </summary>
      <dl className="grid gap-x-6 gap-y-3 px-4 pb-4 pt-1 text-[13px] leading-relaxed duration-200 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1 sm:grid-cols-2">
        {rows.map((r) => (
          <div key={r.k} className={cn(r.k === "Music" && "sm:col-span-2")}>
            <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">{r.k}</dt>
            <dd className="mt-0.5 text-foreground/90">{r.v}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
