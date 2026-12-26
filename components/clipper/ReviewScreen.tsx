"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CalendarCheck2, Check, Download, Library, Loader2, Pencil, RefreshCw, RotateCw, Search, Send, Sparkles, Trash2, X } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { clipActions } from "@/lib/client/clipper";
import { mightRenderOnDevice } from "@/lib/client/clipper-device";
import { seriesClips } from "@/lib/client/clipper-series";
import { useDeviceClips } from "@/lib/client/render/offer";
import { mmss } from "@/lib/clipper/executor-core";
import { performanceLine, type ClipPlatformPerformance } from "@/lib/clipper/publish-core";
import type { CandidateView, ClipView, JobDetail } from "@/lib/clipper/jobs";
import type { AccountView } from "@/components/create/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Card } from "@/components/intelligence/bits";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { cn } from "@/lib/utils";
import { ClipEditor } from "./ClipEditor";
import { ClipPlayer } from "./ClipPlayer";
import { OpenInEditor } from "./OpenInEditor";
import { ProgressBar } from "./ClipperStudio";
import { SeriesScheduler } from "./SeriesScheduler";
import { DELETE_COPY, cardState, clipFileUrl, countsLine, frameBox, kindLabel, liveClip, liveJob, personalLine, renderCounts, shortfallLine, stateWords, timesLine, type LiveClip } from "./view-core";
import { actionProblem, planBanner, type RenderHostView, type ServerClipsView, type Upgrade } from "./plan-core";

type Clip = ClipView & LiveClip;
/** What an action left next to its control, in the server's words: a refusal, or a plain note that nothing changed. */
type Note = { key: string; message: string; upgrade: Upgrade | null; tone: "error" | "note" };
type Act = (key: string, fn: () => Promise<unknown>) => Promise<void>;

/**
 * R1322, R1363: review. The clips as real, playable renders in a grid (each card says what the server is doing with
 * it while it is not ready), the moments not rendered yet below them, cut by text and a hand-picked range. Every
 * count and state comes from the job read; nothing here says ready before the file is.
 */
export function ReviewScreen({
  detail,
  sourceFile,
  onChange,
  onNew,
  onReread,
  accounts,
  tz,
  noX,
  onMakeRemaining,
}: {
  detail: JobDetail;
  sourceFile: File | null;
  onChange: (d: JobDetail) => void;
  onNew: () => void;
  onReread: () => Promise<unknown>;
  /** R1590: where a series can be scheduled to, and the creator's zone. */
  accounts: AccountView[];
  tz: string;
  noX: string | null;
  /** R1590: make the parts of a split or hand-set series that aren't made yet (or just these), on this device. */
  onMakeRemaining?: (only?: string[]) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [query, setQuery] = useState("");
  const [manual, setManual] = useState<{ start: string; end: string }>({ start: "", end: "" });
  const [editing, setEditing] = useState<string | null>(null);
  const [src, setSrc] = useState<string | null>(null);

  // The local file gets one blob URL for as long as it is here; it is never revoked under a render because a refresh
  // signed a new remote URL (R1322 review #1). Without a file, the latest signed URL is used.
  const remoteUrl = detail.media?.url ?? null;
  useEffect(() => {
    if (!sourceFile) return;
    const u = URL.createObjectURL(sourceFile);
    setSrc(u);
    return () => URL.revokeObjectURL(u);
  }, [sourceFile]);
  useEffect(() => {
    if (!sourceFile) setSrc(remoteUrl);
  }, [sourceFile, remoteUrl]);

  const refresh = useCallback(async () => onChange(await api<JobDetail>(`/api/clipper/jobs/${detail.job.id}?transcript=1`)), [detail.job.id, onChange]);

  const { renderer, serverClips, host } = liveJob(detail.job);
  // A refused action shows once, next to its control; nothing retries it and the screen stays usable (R1366).
  const act = useCallback<Act>(
    async (key, fn) => {
      setBusy(key);
      setNote(null);
      try {
        await fn();
        await refresh();
      } catch (e) {
        const p = e instanceof ApiError ? actionProblem(e, serverClips) : null;
        setNote({ key, message: p?.message ?? (e instanceof ApiError ? e.message : "Something got in the way. Try again."), upgrade: p?.upgrade ?? null, tone: e instanceof ApiError && e.code === "NO_OTHER_MOMENT" ? "note" : "error" });
      } finally {
        setBusy(null);
      }
    },
    [refresh, serverClips],
  );
  const noteFor = (key: string | ((k: string) => boolean)) => (note && (typeof key === "string" ? note.key === key : key(note.key)) ? note : null);
  const banner = planBanner(serverClips);
  // R1476: a deleted clip leaves the grid at once; a refusal brings it back. Undo restores it from Trash.
  const toast = useToast();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [asking, setAsking] = useState<ClipView | null>(null);
  const shown = (id: string, on: boolean) =>
    setHidden((h) => {
      const n = new Set(h);
      if (on) n.delete(id);
      else n.add(id);
      return n;
    });
  const undoDelete = async (c: ClipView) => {
    try {
      await api(`/api/clipper/clips/${encodeURIComponent(c.id)}/restore`, { method: "POST" });
      await refresh().catch(() => {});
      shown(c.id, true);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't bring the clip back. Try again.", "error");
    }
  };
  const deleteClip = async (c: ClipView) => {
    shown(c.id, false);
    if (editing === c.id) setEditing(null);
    try {
      await api(`/api/clipper/clips/${encodeURIComponent(c.id)}`, { method: "DELETE" });
      toast("Clip moved to Trash.", "ok", { action: { label: "Undo", onClick: () => void undoDelete(c) } });
      await refresh().catch(() => {});
    } catch (e) {
      shown(c.id, true);
      toast(e instanceof ApiError ? e.message : "Couldn't delete the clip. Try again.", "error");
    }
  };
  const clips = useMemo(() => detail.clips.filter((c) => !hidden.has(c.id)).map((c) => liveClip(c)), [detail.clips, hidden]);
  const suggested = useMemo(() => detail.candidates.filter((c) => c.status === "suggested" && !c.clipId), [detail.candidates]);
  const counts = renderCounts(clips, renderer);
  const duration = detail.job.durationSec ?? detail.media?.duration ?? 0;
  const editingClip = clips.find((c) => c.id === editing) ?? null;
  const transcriptCues = detail.transcript?.cues ?? [];
  const shortfall = shortfallLine(detail);

  // R1590: a Sequential Split or hand-set series: its parts in order, the ones still to make, what can be picked.
  const series = detail.job.settings.mode !== "ai";
  const noun = detail.job.settings.mode === "manual" ? "clip" : "part";
  const { parts, todo } = useMemo(() => (series ? seriesClips(detail.clips) : { parts: [], todo: [] }), [series, detail.clips]);
  const pickable = useMemo(() => clips.filter((c) => c.renderStatus === "rendered" && !!c.mediaId && !c.post && c.status !== "discarded"), [clips]);
  const [sel, setSel] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => setSel((s) => (s.size ? new Set([...s].filter((id) => pickable.some((c) => c.id === id))) : s)), [pickable]);
  const [scheduling, setScheduling] = useState<readonly string[] | null | false>(false);
  const select = (id: string, on: boolean) =>
    setSel((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });

  return (
    <div className="space-y-5">
      {banner && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-secondary/60 px-4 py-3 hairline" role="status">
          <p className="min-w-0 flex-1 text-[13px]">{banner.line}</p>
          <Button asChild variant="lime" size="sm" className="min-h-[44px]"><Link href={banner.upgrade.href}>{banner.upgrade.label}</Link></Button>
        </div>
      )}
      {editingClip && src ? (
        <ClipEditor clip={editingClip} src={src} cues={transcriptCues} duration={duration} sourceName={detail.media?.filename ?? "video"} renderer={renderer} host={host} serverClips={serverClips} onClose={() => setEditing(null)} onSaved={refresh} onSourceError={onReread} />
      ) : null}

      <Card id="clipper-clips" title={clips.length ? countsLine(counts, renderer) : "Your clips"} desc={clips.length ? clipsDesc(renderer) : "Clips show up here as soon as a moment is made into one."}>
        <p className="sr-only" aria-live="polite">{clips.length ? countsLine(counts, renderer) : ""}</p>
        {shortfall && (
          <p className="mt-1 rounded-2xl bg-secondary/60 px-4 py-3 text-[13px] text-muted-foreground" role="status">{shortfall}</p>
        )}
        {renderer === "none" && !banner && (
          <p className="mt-1 rounded-2xl bg-secondary/60 px-4 py-3 text-[13px] text-muted-foreground" role="status">
            Rendering is unavailable on this server right now. Open a clip with Edit and use Export in this tab instead.
          </p>
        )}
        {counts.failed > 0 && renderer === "server" && (
          <Button type="button" variant="outline" size="sm" className="mt-3" disabled={busy === "retry"} onClick={() => act("retry", () => clipActions.retryFailed(detail.job.id))}>
            <RotateCw className="h-4 w-4" aria-hidden /> Retry failed
          </Button>
        )}
        <ActionNote note={noteFor("retry")} className="mt-2" />
        {clips.length > 0 && (
          <ClipsBar
            series={series}
            noun={noun}
            parts={parts.length}
            todo={todo.length}
            booked={clips.filter((c) => !!c.post).length}
            rendered={clips.filter((c) => c.renderStatus === "rendered")}
            pickable={pickable}
            sel={sel}
            onSelectAll={(on) => setSel(new Set(on ? pickable.map((c) => c.id) : []))}
            onMakeRemaining={onMakeRemaining && todo.length ? () => onMakeRemaining() : undefined}
            onSchedule={(pick) => setScheduling(pick)}
            onEdit={(id) => setEditing(id)}
          />
        )}
        <ul className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))] gap-4 sm:gap-5">
          {clips.map((c) => (
            <ClipCard
              key={c.id}
              c={c}
              renderer={renderer}
              host={host}
              busy={busy}
              act={act}
              note={noteFor((k) => k.startsWith(`${c.id}:`))}
              onEdit={() => setEditing(c.id)}
              onDelete={() => setAsking(c)}
              onExpired={onReread}
              selected={sel.has(c.id)}
              onSelect={pickable.some((p) => p.id === c.id) ? (on) => select(c.id, on) : undefined}
            />
          ))}
        </ul>
        <SeriesScheduler
          open={scheduling !== false}
          onOpenChange={(o) => !o && setScheduling(false)}
          job={detail.job}
          clips={detail.clips}
          pick={scheduling === false ? null : scheduling}
          accounts={accounts}
          tz={tz}
          noX={noX}
          onBooked={async () => {
            setSel(new Set());
            await refresh();
          }}
        />
        <ConfirmDialog
          open={!!asking}
          onOpenChange={(o) => !o && setAsking(null)}
          title={DELETE_COPY.clip.title}
          body={DELETE_COPY.clip.body}
          confirmLabel={DELETE_COPY.clip.confirm}
          onConfirm={() => {
            const c = asking;
            setAsking(null);
            if (c) void deleteClip(c);
          }}
        />
        <div className="mt-5 flex flex-wrap gap-2">
          {detail.job.status === "ready" && detail.job.stage === "review" && (
            <Button type="button" variant="lime" disabled={busy === "reviewed"} onClick={() => act("reviewed", () => api(`/api/clipper/jobs/${detail.job.id}/stage`, { method: "POST", json: { event: "reviewed" } }))}>
              Finish review
            </Button>
          )}
          <Button type="button" variant="outline" onClick={onNew}>New video</Button>
        </div>
        <ActionNote note={noteFor("reviewed")} className="mt-2" />
      </Card>

      {!series && (
      <Card id="clipper-moments" title={suggested.length ? `${suggested.length} more moment${suggested.length === 1 ? "" : "s"}, not rendered yet` : "More moments"} desc={suggested.length ? "Found in the video but not made into clips. Each one says why it ranked where it did." : "Cut by text or pick a range to make your own."}>
        <ol className="mt-4 space-y-2">
          {suggested.map((c) => (
            <CandidateRow
              key={c.id}
              c={c}
              busy={busy === c.id}
              note={noteFor(c.id)}
              canRender={renderer === "server"}
              onMake={() => act(c.id, () => (renderer === "server" ? clipActions.renderCandidate(c.id) : clipActions.approveCandidate(c.id)))}
              onReject={() => act(c.id, () => clipActions.rejectCandidate(c.id))}
            />
          ))}
        </ol>

        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <form
            className="rounded-2xl bg-secondary/40 p-3 hairline"
            onSubmit={(e) => {
              e.preventDefault();
              if (query.trim().length < 2) return;
              act("text", () => api(`/api/clipper/jobs/${detail.job.id}/candidates`, { method: "POST", json: { query: query.trim() } }).then(() => setQuery("")));
            }}
          >
            <label className="text-[13px] font-medium" htmlFor="clip-text">Cut by text</label>
            <p className="text-[12px] text-muted-foreground">Type words that were said; every place they appear becomes a moment.</p>
            <div className="mt-2 flex gap-2">
              <Input id="clip-text" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={300} className="h-11 min-w-0 flex-1 rounded-xl text-[14px]" placeholder="e.g. the biggest mistake" />
              <Button type="submit" variant="outline" disabled={busy === "text" || query.trim().length < 2}><Search className="h-4 w-4" aria-hidden /> Find</Button>
            </div>
            <ActionNote note={noteFor("text")} className="mt-2" />
          </form>
          <form
            className="rounded-2xl bg-secondary/40 p-3 hairline"
            onSubmit={(e) => {
              e.preventDefault();
              const s = Number(manual.start);
              const en = Number(manual.end);
              if (!Number.isFinite(s) || !Number.isFinite(en)) return;
              act("manual", () => api(`/api/clipper/jobs/${detail.job.id}/clips`, { method: "POST", json: { start: s, end: en } }).then(() => setManual({ start: "", end: "" })));
            }}
          >
            <span className="text-[13px] font-medium">Pick a range</span>
            <p className="text-[12px] text-muted-foreground">Seconds into the video; 8 to 90 s long. {duration ? `The video is ${mmss(duration)}.` : ""}{renderer === "server" ? " The server renders it like the others." : ""}</p>
            <div className="mt-2 flex gap-2">
              <Input aria-label="Start, seconds" inputMode="decimal" value={manual.start} onChange={(e) => setManual((m) => ({ ...m, start: e.target.value }))} className="h-11 w-24 min-w-0 rounded-xl text-[14px]" placeholder="Start" />
              <Input aria-label="End, seconds" inputMode="decimal" value={manual.end} onChange={(e) => setManual((m) => ({ ...m, end: e.target.value }))} className="h-11 w-24 min-w-0 rounded-xl text-[14px]" placeholder="End" />
              <Button type="submit" variant="outline" disabled={busy === "manual" || !manual.start || !manual.end}>Add</Button>
            </div>
            <ActionNote note={noteFor("manual")} className="mt-2" />
          </form>
        </div>
      </Card>
      )}
    </div>
  );
}

/** R1590: the clips together: make the rest, pick, download, schedule them (a series in its order). */
function ClipsBar({
  series,
  noun,
  parts,
  todo,
  booked,
  rendered,
  pickable,
  sel,
  onSelectAll,
  onMakeRemaining,
  onSchedule,
  onEdit,
}: {
  series: boolean;
  noun: string;
  parts: number;
  todo: number;
  booked: number;
  rendered: readonly ClipView[];
  pickable: readonly ClipView[];
  sel: ReadonlySet<string>;
  onSelectAll: (on: boolean) => void;
  onMakeRemaining?: () => void;
  onSchedule: (pick: readonly string[] | null) => void;
  onEdit: (id: string) => void;
}) {
  const toast = useToast();
  const [downloading, setDownloading] = useState<{ done: number; total: number } | null>(null);
  const picked = pickable.filter((c) => sel.has(c.id));
  const all = pickable.length > 0 && picked.length === pickable.length;
  // One file at a time from this server (an attachment each), a beat apart, so the browser takes every one.
  const download = async () => {
    const list = picked.length ? picked : rendered;
    if (!list.length) return toast("No clip is ready to download yet.", "info");
    setDownloading({ done: 0, total: list.length });
    try {
      for (let i = 0; i < list.length; i++) {
        const a = document.createElement("a");
        a.href = clipFileUrl(list[i]!.id);
        a.rel = "noopener";
        a.download = "";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setDownloading({ done: i + 1, total: list.length });
        if (i < list.length - 1) await new Promise((r) => setTimeout(r, 1200));
      }
      if (list.length > 1) toast(`${list.length} downloads started. If your browser asks, allow more than one download.`, "info");
    } finally {
      setDownloading(null);
    }
  };
  return (
    <div className="mt-3 space-y-2 rounded-2xl bg-secondary/40 p-3 hairline sm:px-4">
      {series && (
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <p className="text-[13px] font-medium">{[`${parts} ${noun}${parts === 1 ? "" : "s"} in order`, `${parts - todo} made`, booked ? `${booked} scheduled` : ""].filter(Boolean).join(" · ")}</p>
          <Link href="/content/library" className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md text-[13px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
            <Library className="h-4 w-4" aria-hidden /> Saved to your Media Library as each is made
          </Link>
        </div>
      )}
      {onMakeRemaining && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button type="button" variant="lime" size="sm" onClick={onMakeRemaining}>
            <RotateCw className="h-4 w-4" aria-hidden /> Make the other {todo} {noun}{todo === 1 ? "" : "s"}
          </Button>
          <p className="text-[12px] text-muted-foreground">Made on this device. How fast depends on your phone or laptop.</p>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {pickable.length > 0 && (
          <label className="mr-1 inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-[13px] font-medium">
            <input
              type="checkbox"
              checked={all}
              ref={(el) => {
                if (el) el.indeterminate = picked.length > 0 && !all;
              }}
              onChange={(e) => onSelectAll(e.target.checked)}
              className="h-5 w-5 rounded accent-[hsl(var(--lime))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
            />
            {picked.length ? `${picked.length} selected` : "Select all"}
          </label>
        )}
        <span className="flex-1" aria-hidden />
        {series && pickable.length > 0 && (
          <Button type="button" variant="lime" size="sm" onClick={() => onSchedule(null)}>
            <CalendarCheck2 className="h-4 w-4" aria-hidden /> Schedule as a series
          </Button>
        )}
        {pickable.length > 0 && (
          <Button type="button" variant={series ? "outline" : "lime"} size="sm" disabled={!picked.length} onClick={() => onSchedule(picked.map((c) => c.id))}>
            <CalendarCheck2 className="h-4 w-4" aria-hidden /> Schedule selected{picked.length ? ` (${picked.length})` : ""}
          </Button>
        )}
        {picked.length === 1 && (
          <Button type="button" variant="outline" size="sm" onClick={() => onEdit(picked[0]!.id)}>
            <Pencil className="h-4 w-4" aria-hidden /> Edit
          </Button>
        )}
        {rendered.length > 0 && (
          <Button type="button" variant="outline" size="sm" disabled={!!downloading} onClick={() => void download()} aria-busy={!!downloading || undefined}>
            {downloading ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />}
            {downloading ? `Downloading ${downloading.done} of ${downloading.total}` : picked.length ? `Download ${picked.length}` : rendered.length === 1 ? "Download" : `Download all ${rendered.length}`}
          </Button>
        )}
      </div>
    </div>
  );
}

const clipsDesc = (renderer: "server" | "none") =>
  renderer === "server" ? "Play each one, keep the ones you want, edit or reject the rest. Rendered files land in your Content library." : "Edit the words and the framing, then make each clip in this browser.";

export function ActionNote({ note, className }: { note: Pick<Note, "message" | "upgrade" | "tone"> | null; className?: string }) {
  if (!note) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-x-2 text-[12px]", className)} role={note.tone === "error" ? "alert" : "status"}>
      <p className={note.tone === "error" ? "font-medium text-destructive" : "text-muted-foreground"}>{note.message}</p>
      {note.upgrade && (
        <Link href={note.upgrade.href} className="inline-flex min-h-[44px] items-center rounded-md font-semibold underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">{note.upgrade.label}</Link>
      )}
    </div>
  );
}

function CandidateRow({ c, busy, note, canRender, onMake, onReject }: { c: CandidateView; busy: boolean; note: Note | null; canRender: boolean; onMake: () => void; onReject: () => void }) {
  return (
    <li className="rounded-2xl bg-secondary/40 p-4 hairline">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground">
            <span className="rounded-full bg-background/70 px-2 py-0.5 font-semibold hairline">#{c.rank}</span>
            <span>{kindLabel(c.kind)}</span>
            <span aria-hidden>·</span>
            <span>{mmss(c.start)} to {mmss(c.end)} ({Math.round(c.end - c.start)} s)</span>
            <span aria-hidden>·</span>
            <span title="Score, 0 to 1, from the clip's own words and your history">score {c.score.toFixed(2)}</span>
            <span aria-hidden>·</span>
            <span>Not rendered yet</span>
          </div>
          <h3 className="mt-1 text-[15px] font-semibold leading-snug">{c.title}</h3>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{c.reason}</p>
          {personalLine(c.scores?.personal) && <p className="mt-1 text-[12px] text-muted-foreground">{personalLine(c.scores?.personal)}</p>}
        </div>
        <div className="flex shrink-0 gap-2">
          <Button type="button" variant="lime" size="sm" disabled={busy} onClick={onMake}><Sparkles className="h-4 w-4" aria-hidden /> {canRender ? "Make this clip" : "Add as a clip"}</Button>
          <Button type="button" variant="ghost" size="icon-sm" disabled={busy} onClick={onReject} aria-label={`Reject ${c.title}`}><X className="h-4 w-4" aria-hidden /></Button>
        </div>
      </div>
      <ActionNote note={note} className="mt-2" />
    </li>
  );
}

function ClipCard({ c, renderer, host, busy, act, note, onEdit, onDelete, onExpired, selected, onSelect }: { c: Clip; renderer: "server" | "none"; host: RenderHostView | null; busy: string | null; act: Act; note: Note | null; onEdit: () => void; onDelete: () => void; onExpired: () => Promise<unknown>; selected?: boolean; onSelect?: (on: boolean) => void }) {
  const [more, setMore] = useState(false);
  const device = useDeviceClips(mightRenderOnDevice);
  const state = cardState(c, renderer, host);
  const words = stateWords(state, renderer, device);
  const playable = !!c.media?.url;
  const moment = !playable && renderer === "none";
  const box = frameBox(c.aspect, c.media);
  const personal = personalLine(c.candidate?.personal);
  const kind = kindLabel(c.candidate?.kind ?? (c.candidateId ? null : "manual"));
  const long = c.transcript.length > 180;
  const isBusy = busy?.startsWith(`${c.id}:`) ?? false;
  const reject = () => act(`${c.id}:reject`, () => (c.candidateId ? clipActions.rejectCandidate(c.candidateId) : clipActions.discard(c.id)));
  return (
    <li data-clip-id={c.id} data-state={state.kind} className="flex min-w-0 flex-col rounded-[22px] bg-secondary/40 p-3 hairline transition-[transform,background-color] duration-300 ease-out hover:-translate-y-0.5 hover:bg-secondary/60 motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      {playable && c.media ? (
        <ClipPlayer media={c.media} aspect={c.aspect} title={c.title} outOfDate={state.kind !== "ready"} badge={mmss(c.media.duration && c.media.duration > 0 ? c.media.duration : c.end - c.start)} onExpired={onExpired} />
      ) : moment ? null : (
        <div className="relative mx-auto flex w-full flex-col items-center justify-center gap-2 overflow-hidden rounded-2xl bg-background/60 p-4 text-center hairline" style={{ aspectRatio: box.ratio, maxWidth: box.maxWidth }}>
          <p className={cn("text-[13px] font-medium", state.kind === "failed" && "text-destructive")}>{words}</p>
          {state.kind === "rendering" && <div className="w-full max-w-[200px]"><ProgressBar value={state.pct / 100} label={`Rendering ${c.title}`} /></div>}
          {state.kind === "failed" && renderer === "server" && (
            <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={() => act(`${c.id}:render`, () => clipActions.render(c.id))}><RotateCw className="h-4 w-4" aria-hidden /> Retry</Button>
          )}
          {(state.kind === "not_rendered" || state.kind === "missing") && renderer === "server" && (
            <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={() => act(`${c.id}:render`, () => clipActions.render(c.id))}>Render</Button>
          )}
        </div>
      )}

      <div className="mt-3 min-w-0 flex-1 space-y-1.5">
        {onSelect && (
          <label className="-my-1 inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-[13px] font-medium">
            <input type="checkbox" checked={!!selected} onChange={(e) => onSelect(e.target.checked)} className="h-5 w-5 rounded accent-[hsl(var(--lime))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" />
            Select<span className="sr-only"> {c.title}</span>
          </label>
        )}
        {(moment || (playable && state.kind !== "ready")) && (
          <div className="text-[12px]">
            <p className={cn("font-medium", state.kind === "failed" ? "text-destructive" : "text-muted-foreground")}>{words}</p>
            {state.kind === "rendering" && <ProgressBar value={state.pct / 100} label={`Rendering ${c.title}`} />}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-muted-foreground">
          {kind && <span className="rounded-full bg-background/70 px-2 py-0.5 font-medium hairline">{kind}</span>}
          {c.kept && <span className="inline-flex items-center gap-1 rounded-full bg-background/70 px-2 py-0.5 font-semibold text-foreground hairline"><Check className="h-3 w-3" aria-hidden /> Kept</span>}
          {c.status === "published" && <span className="rounded-full bg-background/70 px-2 py-0.5 font-semibold hairline">Published</span>}
          <span>{timesLine(c)}</span>
        </div>
        <h3 className="text-[16px] font-semibold leading-snug">{c.title}</h3>
        {c.transcript && (
          <div>
            <p className={cn("text-[13px] leading-relaxed", !more && "line-clamp-3")}>&ldquo;{c.transcript}&rdquo;</p>
            {long && (
              <button type="button" className="mt-0.5 min-h-[44px] rounded-md text-[12px] font-medium underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" aria-expanded={more} onClick={() => setMore((m) => !m)}>
                {more ? "Show less" : "Show more"}
              </button>
            )}
          </div>
        )}
        {c.candidate?.reason && (
          <p className="flex gap-1.5 rounded-xl bg-background/50 px-2.5 py-2 text-[12px] leading-relaxed text-muted-foreground">
            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-lime-ink" aria-hidden />
            <span><span className="sr-only">Why this clip: </span>{c.candidate.reason}</span>
          </p>
        )}
        {personal && <p className="text-[12px] text-muted-foreground">{personal}</p>}
        {c.reframeNote && <p className="text-[12px] text-muted-foreground">{c.reframeNote}</p>}
        {c.post && <PerformanceLine clip={c} />}
      </div>

      {/* R1509: the clip's next step first (post it, keep it), the tools under it, delete at the end of the row. */}
      <div className="mt-3 flex flex-wrap gap-2">
        {c.renderStatus === "rendered" && !c.post && (
          <Button asChild variant="lime" size="sm"><Link href={`/create?clip=${encodeURIComponent(c.id)}`}><Send className="h-4 w-4" aria-hidden /> Post this clip</Link></Button>
        )}
        {c.post && (
          <Button asChild variant="outline" size="sm"><Link href={`/create?post=${encodeURIComponent(c.post.id)}`}>Open post</Link></Button>
        )}
        {c.status !== "published" && (
          <Button type="button" size="sm" variant={c.kept ? "lime" : "outline"} aria-pressed={c.kept} disabled={isBusy} onClick={() => act(`${c.id}:keep`, () => clipActions.keep(c.id, !c.kept))}>
            <Check className="h-4 w-4" aria-hidden /> {c.kept ? "Kept" : "Keep"}
          </Button>
        )}
        {c.renderStatus === "rendered" && <OpenInEditor mediaId={c.mediaId} title={c.title} />}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-border/50 pt-2">
        <Button type="button" variant="ghost" size="icon-sm" onClick={onEdit} aria-label={`Edit ${c.title}`} title="Edit"><Pencil className="h-4 w-4" aria-hidden /></Button>
        {renderer === "server" && c.status !== "published" && c.seq === null && (
          <Button type="button" variant="ghost" size="icon-sm" disabled={isBusy} onClick={() => act(`${c.id}:regen`, () => clipActions.regenerate(c.id, "moment"))} aria-label={`Regenerate ${c.title}: pick another moment and render it`} title="Regenerate">
            <RefreshCw className="h-4 w-4" aria-hidden />
          </Button>
        )}
        {c.renderStatus === "rendered" && <DownloadButton clip={c} />}
        <span className="flex-1" aria-hidden />
        {/* R1476: a rendered clip is deleted to Trash (asks first); one that was never rendered is rejected at once. */}
        {c.status !== "published" && !c.post && c.renderStatus === "rendered" && (
          <Button type="button" variant="ghost" size="icon-sm" disabled={isBusy} onClick={onDelete} aria-label={`Delete ${c.title}`} title="Delete"><Trash2 className="h-4 w-4" aria-hidden /></Button>
        )}
        {c.status !== "published" && !c.post && c.renderStatus !== "rendered" && <Button type="button" variant="ghost" size="sm" disabled={isBusy} onClick={reject} aria-label={`Reject ${c.title}`}><X className="h-4 w-4" aria-hidden /> Reject</Button>}
      </div>
      <ActionNote note={note} className="mt-2" />
    </li>
  );
}

/**
 * R1323: the one line about the clip's post. Drafts and scheduled posts need no fetch; a published one reads its
 * numbers (from the same rows Insights uses) and says so only for what the platform actually gave.
 */
function PerformanceLine({ clip }: { clip: ClipView }) {
  const live = clip.post?.status === "published" || clip.post?.status === "partial";
  const [perf, setPerf] = useState<{ platforms: ClipPlatformPerformance[]; line: string } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!live) return;
    let alive = true;
    setFailed(false);
    api<{ platforms: ClipPlatformPerformance[]; line: string }>(`/api/clipper/clips/${clip.id}/performance`)
      .then((r) => alive && setPerf(r))
      .catch(() => alive && (setPerf(null), setFailed(true)));
    return () => {
      alive = false;
    };
  }, [clip.id, clip.post?.status, live]);
  const line = perf?.line ?? (live ? (failed ? "Published. The numbers didn't load; they'll show on the next refresh." : "Published. Reading the numbers…") : performanceLine(clip.post, []));
  const given = perf?.platforms.flatMap((p) => p.metrics.filter((m) => m.value !== null).map((m) => `${p.platform}: ${m.value!.toLocaleString()} ${m.key}`)) ?? [];
  return (
    <p className="text-[12px] text-muted-foreground" title={given.length ? given.join(" · ") : undefined}>
      {line}
    </p>
  );
}

export function DownloadButton({ clip }: { clip: ClipView }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        aria-label={`Download ${clip.title}`}
        onClick={async () => {
          setBusy(true);
          setError(null);
          // The window opens in the click itself (after an await a popup blocker eats it, R1322 review #20); the file lands in it.
          const w = window.open("", "_blank");
          if (w) w.opener = null;
          try {
            const r = await api<{ media: { url: string | null; filename: string } }>(`/api/clipper/clips/${clip.id}/download`);
            if (!r.media.url) throw new Error("The rendered file is not ready to download yet.");
            if (w) w.location.href = r.media.url;
            else window.location.assign(r.media.url);
          } catch (e) {
            w?.close();
            setError(e instanceof ApiError ? e.message : (e as Error)?.message || "Couldn't fetch the file.");
          } finally {
            setBusy(false);
          }
        }}
      >
        <Download className="h-4 w-4" aria-hidden /> Download
      </Button>
      {error && <span className="text-[12px] text-destructive" role="alert">{error}</span>}
    </span>
  );
}
