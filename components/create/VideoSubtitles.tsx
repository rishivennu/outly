"use client";
import { useId, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, Circle, Loader2, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CaptionState } from "./captions/run-store";

/** R1206: what the status line says about the subtitles, in the brief's own vocabulary. */
export type SubtitleFacts = { lines: number; busy: "transcribe" | "translate" | "burn" | null; failed: boolean; gaps: number; english: boolean };
export type SubtitleTone = "idle" | "busy" | "ok" | "warn";

export const subtitleFacts = (s: CaptionState): SubtitleFacts => ({ lines: s.tracks.orig.length, busy: s.busy?.kind ?? null, failed: s.outcome === "failed", gaps: s.gaps.length, english: !!s.tracks.en });

/** A short string, so a reader re-renders only when one of these facts changes. */
export const subtitleFactsKey = (s: CaptionState) => JSON.stringify(subtitleFacts(s) satisfies SubtitleFacts);

/**
 * R1206: the one status line, the brief's six states in priority order. A run in progress wins, then a failure,
 * then parts that came back empty, then the English track, then the count. Never a claim the video has words
 * on it when it has none.
 */
export function subtitleStatus(f: SubtitleFacts): { label: string; tone: SubtitleTone } {
  if (f.busy === "transcribe") return { label: "Transcribing", tone: "busy" };
  if (f.busy === "translate") return { label: "Translating", tone: "busy" };
  if (f.busy === "burn") return { label: "Adding them to the video", tone: "busy" };
  if (f.failed) return { label: "Failed, try again", tone: "warn" };
  if (f.gaps > 0) return { label: "Needs review", tone: "warn" };
  if (!f.lines) return { label: "Not generated yet", tone: "idle" };
  const count = `${f.lines} ${f.lines === 1 ? "subtitle" : "subtitles"} ready`;
  return f.english ? { label: `${count} · translation available`, tone: "ok" } : { label: count, tone: "ok" };
}

const TONE: Record<SubtitleTone, string> = {
  idle: "text-muted-foreground",
  busy: "text-foreground",
  ok: "text-success-ink",
  warn: "text-destructive",
};
const ICON: Record<SubtitleTone, LucideIcon> = { idle: Circle, busy: Loader2, ok: CheckCircle2, warn: AlertCircle };

/** The status in words with an icon, so it never rests on colour alone. */
export function SubtitleStatusBadge({ status, className }: { status: { label: string; tone: SubtitleTone }; className?: string }) {
  const Icon = ICON[status.tone];
  return (
    <p data-testid="subtitle-status" data-tone={status.tone} aria-live="polite" className={cn("flex min-w-0 items-center gap-1.5 text-xs font-semibold tabular-nums", TONE[status.tone], className)}>
      <Icon className={cn("h-3.5 w-3.5 shrink-0", status.tone === "busy" && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
      <span className="min-w-0">{status.label}</span>
    </p>
  );
}

/**
 * R1484: Your Story's "Video and subtitles" bento card (R1198 and R1206's collapsible "Video subtitles" section
 * became this card, always open, so a transcribe or burn is never hidden). Subtitles are the spoken words on the video;
 * they are a separate thing from each platform's social caption and never feed or replace one. The file facts and Replace come first; the caption editor passes its switch,
 * status and runs as children. With no editor mounted yet (the video is still on its way) it holds the file alone.
 */
export function SubtitleStatusCard({ file, children, className }: { file?: ReactNode; children?: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section aria-labelledby={`${id}-h`} data-testid="bento-status" className={cn("glass bento-card", className)}>
      <h2 id={`${id}-h`} className="bento-title">Video and subtitles</h2>
      {file && <div className="mt-3">{file}</div>}
      {children && <div className={cn(file ? "mt-4 border-t border-border/60 pt-4" : "mt-3")}>{children}</div>}
    </section>
  );
}
