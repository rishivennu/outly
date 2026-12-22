"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, Download, RotateCcw, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, ApiError } from "@/lib/client/api";
import { pLabel } from "@/lib/editor/doc-core";
import { CODEC_LABEL, QUALITY_LABEL, STAGE_LABEL, type ExportAllowance, type ExportView } from "@/lib/editor/export-core";
import { cn } from "@/lib/utils";
import { fileSize } from "./ExportModal";

/**
 * R1564: a project's exports with their real progress (GET /api/editor/projects/[id]/exports, every two seconds
 * while one is going and the tab is visible), and what can be done with each: stop it, try again, download it,
 * open it in Create (the Create page's own hand-off, /create?media=<id>). A finished export is already in the
 * Media Library; the row says so.
 *
 * `added` puts an export the page just started at the top before the next poll.
 */
export type ExportManagerProps = {
  projectId: string;
  added?: ExportView | null;
  className?: string;
  /** Called with this month's minutes after each load. */
  onAllowance?: (a: ExportAllowance) => void;
};

const POLL_MS = 2_000;
const going = (e: ExportView) => e.status === "queued" || e.status === "running";
const pct = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 100);
const length = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
};

export function ExportManager({ projectId, added, className, onAllowance }: ExportManagerProps) {
  const [list, setList] = useState<ExportView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const allowanceRef = useRef(onAllowance);
  allowanceRef.current = onAllowance;

  const load = useCallback(async () => {
    try {
      const r = await api<{ exports: ExportView[]; allowance: ExportAllowance }>(`/api/editor/projects/${projectId}/exports`);
      setList(r.exports);
      setError(null);
      allowanceRef.current?.(r.allowance);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The exports couldn't load.");
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!added) return;
    setList((l) => [added, ...(l ?? []).filter((e) => e.id !== added.id)]);
  }, [added]);

  const busy = !!list?.some(going);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [busy, load]);

  async function act(e: ExportView, what: "cancel" | "retry") {
    setActing(e.id);
    try {
      const r = await api<{ export: ExportView }>(`/api/editor/exports/${e.id}/${what}`, { method: "POST" });
      setList((l) => (l ?? []).map((x) => (x.id === e.id ? r.export : x)));
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : "That didn't work. Try again.");
    } finally {
      setActing(null);
    }
  }

  if (list === null && !error) return <p className={cn("text-[13px] text-muted-foreground", className)}>Loading exports...</p>;

  return (
    <section aria-labelledby="ex-list" className={cn("space-y-2", className)}>
      <h2 id="ex-list" className="text-[14px] font-semibold">
        Exports
      </h2>
      {error && (
        <p role="alert" className="text-[13px] font-semibold text-destructive">
          {error}
        </p>
      )}
      {list && list.length === 0 && <p className="text-[13px] text-muted-foreground">No exports yet.</p>}
      <ul className="space-y-2">
        {list?.map((e) => (
          <li key={e.id} className="rounded-2xl bg-card p-3 hairline">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <p className="min-w-0 truncate text-[13px] font-semibold">
                {pLabel(e.settings.p)} {CODEC_LABEL[e.settings.codec]}, {QUALITY_LABEL[e.settings.quality].toLowerCase()}
              </p>
              <p className="text-[12px] text-muted-foreground">
                {length(e.durationMs)}
                {e.sizeBytes ? `, ${fileSize(e.sizeBytes)}` : ""}
              </p>
            </div>

            {going(e) && (
              <div className="mt-2">
                <div className="flex justify-between text-[12px] text-muted-foreground" aria-live="polite">
                  <span>{e.status === "queued" ? STAGE_LABEL.queued : STAGE_LABEL[e.stage]}</span>
                  <span>{pct(e.progress)}%</span>
                </div>
                <div role="progressbar" aria-label="Export progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct(e.progress)} className="mt-1 h-2 overflow-hidden rounded-full bg-secondary">
                  <div className="h-full rounded-full bg-lime transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${pct(e.progress)}%` }} />
                </div>
              </div>
            )}
            {e.status === "done" && (
              <p className="mt-2 flex items-center gap-1.5 text-[12px] text-muted-foreground">
                <Check className="h-3.5 w-3.5" aria-hidden />
                {e.mediaId ? (
                  <>
                    Saved to your{" "}
                    <Link href="/content/library" className="font-semibold text-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      Media Library
                    </Link>
                  </>
                ) : (
                  "Done. The file was deleted from your Media Library since."
                )}
              </p>
            )}
            {e.status === "failed" && <p className="mt-2 text-[12px] text-destructive">Failed: {e.error}</p>}
            {e.status === "canceled" && <p className="mt-2 text-[12px] text-muted-foreground">Stopped. Its minutes were given back.</p>}

            <div className="mt-2 flex flex-wrap gap-2">
              {e.canCancel && (
                <Button size="sm" variant="outline" disabled={acting === e.id} onClick={() => void act(e, "cancel")}>
                  <X className="h-4 w-4" aria-hidden />
                  Stop
                </Button>
              )}
              {going(e) && !e.canCancel && <span className="self-center text-[12px] text-muted-foreground">Stopping...</span>}
              {e.canRetry && (
                <Button size="sm" variant="outline" disabled={acting === e.id} onClick={() => void act(e, "retry")}>
                  <RotateCcw className="h-4 w-4" aria-hidden />
                  Try again
                </Button>
              )}
              {e.downloadUrl && (
                <Button size="sm" variant="outline" asChild>
                  <a href={e.downloadUrl} download>
                    <Download className="h-4 w-4" aria-hidden />
                    Download
                  </a>
                </Button>
              )}
              {e.mediaId && (
                <Button size="sm" variant="lime" asChild>
                  <Link href={`/create?media=${encodeURIComponent(e.mediaId)}`}>
                    <Send className="h-4 w-4" aria-hidden />
                    Open in Create
                  </Link>
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
