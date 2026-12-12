"use client";
import { useState } from "react";
import { Download, Trash2 } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import type { ClipView, JobView } from "@/lib/clipper/jobs";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { DownloadButton } from "./ReviewScreen";
import { DELETE_COPY, RUNNING_DELETE, clipFileUrl, deletable, renderedOnly, timesLine } from "./view-core";

/**
 * R1476: the actions beside one video in "Your videos", next to (never inside) the row's open button. Download takes
 * the one rendered clip straight away, or lists them when there are several; Delete asks first, then the studio
 * removes the row at once (onDelete) and rolls it back if the server refuses.
 */
export function HistoryActions({ job, label, disabled, onDelete }: { job: JobView; label: string; disabled: boolean; onDelete: (j: JobView) => void }) {
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [list, setList] = useState<ClipView[] | null>(null);

  const download = async () => {
    setBusy(true);
    try {
      const r = await api<{ clips: ClipView[] }>(`/api/clipper/jobs/${encodeURIComponent(job.id)}/clips`);
      const ready = renderedOnly(r.clips);
      if (!ready.length) return toast("No clip of this video is ready to download yet.", "info");
      if (ready.length > 1) return setList(ready);
      const a = document.createElement("a");
      a.href = clipFileUrl(ready[0].id);
      a.rel = "noopener";
      a.download = "";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't fetch the clips. Try again.", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex shrink-0 items-center gap-1">
      {job.counts.rendered > 0 && (
        <Button type="button" variant="ghost" size="icon-sm" disabled={disabled || busy} onClick={download} aria-label={`Download clips of ${label}`} title="Download">
          <Download className="h-4 w-4" aria-hidden />
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        onClick={() => (deletable(job) ? setAsking(true) : toast(RUNNING_DELETE, "info"))}
        aria-label={`Delete ${label}`}
        title="Delete"
      >
        <Trash2 className="h-4 w-4" aria-hidden />
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={DELETE_COPY.job.title}
        body={DELETE_COPY.job.body}
        confirmLabel={DELETE_COPY.job.confirm}
        onConfirm={() => {
          setAsking(false);
          onDelete(job);
        }}
      />
      <Sheet open={!!list} onOpenChange={(o) => !o && setList(null)} title="Download clips" description={label}>
        <ul className="space-y-2">
          {list?.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-secondary/40 p-3 hairline">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-medium">{c.title}</p>
                <p className="text-[12px] text-muted-foreground">{timesLine(c)}</p>
              </div>
              <DownloadButton clip={c} />
            </li>
          ))}
        </ul>
      </Sheet>
    </div>
  );
}
