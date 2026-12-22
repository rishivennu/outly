"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/shared/Sheet";
import { api, ApiError } from "@/lib/client/api";
import { EXPORT_P, docDurationUs, exportSize, pLabel, type ProjectDoc } from "@/lib/editor/doc-core";
import { CODECS, CODEC_LABEL, CODEC_NOTE, QUALITIES, QUALITY_LABEL, QUALITY_NOTE, estimateBytes, sourcesSmaller, type Codec, type ExportAllowance, type ExportSettings, type ExportView, type Quality } from "@/lib/editor/export-core";
import { exportMinutes } from "@/lib/editor/export-minutes";
import type { ExportP } from "@/lib/editor/doc-core";
import { cn } from "@/lib/utils";

/**
 * R1564: the export window. Sizes come from the plan (larger ones are shown locked, with why), then the codec and
 * the quality; it shows the size of the file it will make, the minutes it uses and a note when the footage is
 * smaller than the export. Export asks the server (POST /api/editor/projects/[id]/exports) and hands the new export
 * to `onStarted`; ExportManager shows its progress.
 *
 * Mount it with the saved timeline: the server exports what is saved, so save first.
 */
export type ExportModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  /** The timeline as saved. */
  doc: ProjectDoc;
  /** The largest size the plan exports (exportMaxP). */
  maxP: number;
  planName: string;
  /** Each file's own size, to tell when footage is smaller than the export. */
  sizes: Record<string, { width: number | null; height: number | null } | undefined>;
  /** True while the timeline has changes not saved yet. */
  unsaved?: boolean;
  onStarted?: (e: ExportView) => void;
};

const SEG = "min-h-11 rounded-2xl px-3 py-2 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed";
const on = "bg-lime/25 text-foreground ring-2 ring-lime";
const off = "hairline text-foreground hover:bg-secondary";

export function fileSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function ExportModal({ open, onOpenChange, projectId, doc, maxP, planName, sizes, unsaved, onStarted }: ExportModalProps) {
  const [p, setP] = useState<ExportP>(() => (EXPORT_P.filter((x) => x <= Math.min(1080, maxP)).at(-1) ?? 720) as ExportP);
  const [codec, setCodec] = useState<Codec>("h264");
  const [quality, setQuality] = useState<Quality>("standard");
  const [allowance, setAllowance] = useState<ExportAllowance | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    key.current = null;
    let live = true;
    api<{ allowance: ExportAllowance }>(`/api/editor/projects/${projectId}/exports`)
      .then((r) => live && setAllowance(r.allowance))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [open, projectId]);

  const durationUs = docDurationUs(doc);
  const settings: ExportSettings = { p, codec, quality };
  const out = exportSize(doc.canvas, p);
  const bytes = estimateBytes(settings, doc.canvas.fps, durationUs);
  const minutes = exportMinutes(durationUs);
  const smaller = useMemo(() => sourcesSmaller(doc, sizes, p), [doc, sizes, p]);
  const short = allowance ? minutes > allowance.left : false;
  const empty = durationUs <= 0;

  // A change of choice is a new request; the same choice sent again (a double click, a retry after a network blip) is not.
  useEffect(() => {
    key.current = null;
  }, [p, codec, quality]);

  async function start() {
    setBusy(true);
    setError(null);
    key.current ??= typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    try {
      const r = await api<{ export: ExportView; allowance: ExportAllowance }>(`/api/editor/projects/${projectId}/exports`, { method: "POST", json: settings, headers: { "idempotency-key": key.current } });
      setAllowance(r.allowance);
      onStarted?.(r.export);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : "The export couldn't start. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Export video" description="Rendered on Outlly's servers and saved to your Media Library.">
      <div className="space-y-5">
        <fieldset>
          <legend className="text-[14px] font-semibold">Size</legend>
          <div role="radiogroup" aria-label="Size" className="mt-2 grid grid-cols-2 gap-2">
            {EXPORT_P.map((x) => {
              const locked = x > maxP;
              const s = exportSize(doc.canvas, x);
              return (
                <button
                  key={x}
                  type="button"
                  role="radio"
                  aria-checked={p === x}
                  aria-disabled={locked}
                  aria-describedby={locked ? "ex-locked" : undefined}
                  disabled={locked || busy}
                  onClick={() => setP(x)}
                  className={cn(SEG, p === x ? on : off, locked && "opacity-60")}
                >
                  <span className="flex items-center gap-1.5 font-semibold">
                    {pLabel(x)}
                    {locked && <Lock className="h-3.5 w-3.5" aria-label="Not on your plan" />}
                  </span>
                  <span className="block text-[12px] text-muted-foreground">
                    {s.width} x {s.height}
                  </span>
                </button>
              );
            })}
          </div>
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

        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-2xl bg-secondary/50 p-3 text-[13px]">
          <dt className="text-muted-foreground">Frame</dt>
          <dd className="text-right font-semibold">
            {out.width} x {out.height}, {doc.canvas.fps} fps
          </dd>
          <dt className="text-muted-foreground">File size</dt>
          <dd className="text-right font-semibold">about {fileSize(bytes)}</dd>
          <dt className="text-muted-foreground">Uses</dt>
          <dd className="text-right font-semibold">
            {minutes} export minute{minutes === 1 ? "" : "s"}
            {allowance && <span className="block text-[12px] font-normal text-muted-foreground">{allowance.left} of {allowance.limit} left this month</span>}
          </dd>
        </dl>

        {smaller && <p className="text-[13px] text-muted-foreground">Some footage is smaller than {pLabel(p)}, so it will be stretched and look softer than the rest. A smaller size keeps the file lighter with no loss.</p>}
        {unsaved && <p className="text-[13px] text-muted-foreground">Your latest changes are still saving. The export uses the timeline as it was last saved.</p>}
        {short && allowance && (
          <p className="text-[13px] text-foreground">
            This export needs {minutes} minute{minutes === 1 ? "" : "s"} and {allowance.left === 0 ? "none are" : `only ${allowance.left} ${allowance.left === 1 ? "is" : "are"}`} left this month. They come back on {new Date(allowance.resetsOn).toLocaleDateString(undefined, { day: "numeric", month: "long" })}.
          </p>
        )}
        {error && (
          <p role="alert" className="text-[13px] font-semibold text-destructive">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="lime" onClick={() => void start()} disabled={busy || empty || short || p > maxP}>
            {busy ? "Starting..." : empty ? "Add a clip to export" : `Export ${pLabel(p)}`}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
