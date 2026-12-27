"use client";
import { AlertCircle, CheckCircle2, Loader2, Pause, Play, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatBytes, formatSpeed } from "@/lib/client/upload";
import { asUploadInfo, type JobView } from "@/lib/client/upload-manager";
import { cn } from "@/lib/utils";
import { KEEP_OPEN } from "@/components/create/UploadCard";

/** R1596: one word per manager phase, the label beside the bar (and in the progressbar's aria-valuetext). */
export const PHASE_LABEL: Record<JobView["phase"], string> = {
  queued: "Waiting",
  preparing: "Preparing",
  uploading: "Uploading",
  reconnecting: "Reconnecting",
  resuming: "Resuming",
  verifying: "Verifying",
  processing: "Processing",
  ready: "Ready",
  paused: "Paused",
  failed: "Didn't upload",
  cancelled: "Cancelled",
  elsewhere: "Uploading in another tab",
};

const left = (s: number | null) => (s == null || !isFinite(s) || s <= 0 ? null : s < 60 ? `${Math.max(1, Math.round(s))} s left` : `${Math.round(s / 60)} min left`);
const mb = (b: number) => (b < 524_288 ? "0 MB" : formatBytes(b));

/**
 * R1596: every figure on a job card, pure so the wording is tested. The percent is capped at 99 until the server
 * has the file, and speed and time left show only while bytes are moving.
 */
export function jobFigures(v: JobView) {
  const moving = v.phase === "uploading";
  const sent = v.phase === "processing" || v.phase === "ready";
  const pct = sent ? 100 : v.phase === "preparing" || v.phase === "queued" ? null : Math.min(99, Math.round(Math.max(0, Math.min(1, v.fraction)) * 100));
  const parts = asUploadInfo(v);
  return {
    label: v.needsFile ? "Pick the file again" : PHASE_LABEL[v.phase],
    pct,
    bytes: v.size > 0 ? `${mb(sent ? v.size : v.bytes)} of ${formatBytes(v.size)}` : null,
    left: !sent && v.size > v.bytes ? `${mb(v.left)} to go` : null,
    speed: moving && v.speed ? formatSpeed(v.speed) : null,
    eta: moving ? left(v.eta) : null,
    parts: parts.partsTotal > 1 && !sent ? `${parts.partsDone} of ${parts.partsTotal} parts` : null,
    busy: ["queued", "preparing", "uploading", "reconnecting", "resuming", "verifying", "processing", "elsewhere"].includes(v.phase),
  };
}

interface Props {
  job: JobView;
  onPause?: () => void;
  onResume?: () => void;
  onCancel?: () => void;
  onRetry?: () => void;
  className?: string;
}

/** R1596: the shared upload row: name and size, bytes, what is left, percent, speed, time left, phase and controls. */
export function UploadJobCard({ job, onPause, onResume, onCancel, onRetry, className }: Props) {
  const f = jobFigures(job);
  const canPause = !!onPause && ["queued", "preparing", "uploading", "reconnecting", "resuming"].includes(job.phase);
  const canResume = !!onResume && job.phase === "paused" && !job.needsFile;
  const canCancel = !!onCancel && !["verifying", "processing", "ready", "cancelled"].includes(job.phase);
  const canRetry = !!onRetry && job.phase === "failed";
  const Icon = job.phase === "ready" ? CheckCircle2 : job.phase === "failed" ? AlertCircle : job.phase === "paused" ? Pause : f.busy ? Loader2 : null;
  const facts = [f.bytes, f.left, f.speed, f.eta, f.parts].filter(Boolean).join(" · ");
  const indeterminate = f.pct === null || job.phase === "verifying" || job.phase === "processing";
  return (
    <div data-testid="upload-job" data-phase={job.phase} className={cn("min-w-0 rounded-2xl bg-card p-3 hairline", className)}>
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <p className="min-w-0 truncate text-sm font-semibold" title={job.name}>
          {job.name}
        </p>
        <p className="shrink-0 text-xs tabular-nums text-muted-foreground">{formatBytes(job.size)}</p>
      </div>
      <p role="status" aria-live="polite" className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[13px]">
        {Icon && <Icon className={cn("h-4 w-4 shrink-0", Icon === Loader2 && "animate-spin motion-reduce:animate-none", job.phase === "failed" ? "text-[hsl(0_72%_42%)] dark:text-destructive" : job.phase === "ready" ? "text-success-ink" : "text-muted-foreground")} aria-hidden="true" />}
        <span className="font-semibold">{f.label}</span>
        {f.pct !== null && <span className="tabular-nums text-muted-foreground">{f.pct}%</span>}
      </p>
      <span
        className="mt-2 block h-2 w-full overflow-hidden rounded-full bg-secondary"
        role="progressbar"
        aria-label={`Upload of ${job.name}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={f.pct ?? undefined}
        aria-valuetext={[f.label, f.pct !== null ? `${f.pct}%` : null, facts || null].filter(Boolean).join(", ")}
      >
        <span
          className={cn("block h-full rounded-full transition-[width] duration-300 ease-out motion-reduce:transition-none", job.phase === "failed" ? "bg-destructive/70" : job.phase === "paused" ? "bg-foreground/40" : "bg-lime", indeterminate && "animate-pulse motion-reduce:animate-none")}
          style={{ width: `${indeterminate && f.pct === null ? 100 : Math.max(f.pct ?? 0, 2)}%` }}
        />
      </span>
      {facts && <p data-testid="upload-job-facts" className="mt-1.5 truncate text-xs tabular-nums text-muted-foreground">{facts}</p>}
      {job.error && job.phase === "failed" && (
        <p role="alert" className="mt-1.5 text-[13px] leading-snug text-[hsl(0_72%_42%)] dark:text-destructive">
          {job.error.message}
        </p>
      )}
      {(f.busy || job.needsFile) && job.phase !== "processing" && <p className="mt-1.5 text-xs leading-snug text-muted-foreground">{KEEP_OPEN}</p>}
      {(canPause || canResume || canCancel || canRetry) && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {canPause && (
            <Button variant="subtle" size="sm" className="min-h-11" onClick={onPause} aria-label={`Pause uploading ${job.name}`}>
              <Pause className="h-4 w-4" aria-hidden="true" /> Pause
            </Button>
          )}
          {canResume && (
            <Button variant="primary" size="sm" className="min-h-11" onClick={onResume} aria-label={`Resume uploading ${job.name}`}>
              <Play className="h-4 w-4" aria-hidden="true" /> Resume
            </Button>
          )}
          {canRetry && (
            <Button variant="primary" size="sm" className="min-h-11" onClick={onRetry} aria-label={`Try uploading ${job.name} again`}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" /> Try again
            </Button>
          )}
          {canCancel && (
            <Button variant="ghost" size="sm" className="min-h-11" onClick={onCancel} aria-label={`Cancel uploading ${job.name}`}>
              <X className="h-4 w-4" aria-hidden="true" /> Cancel
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
