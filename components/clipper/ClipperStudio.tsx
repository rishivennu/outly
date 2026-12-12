"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Scissors } from "lucide-react";
import { api, ApiError, offerUpgrade } from "@/lib/client/api";
import { failJob, probeVideo, readJob, runJob } from "@/lib/client/clipper";
import { uploadVideo, useUploadLimits, limitsProblem, upgradeFor } from "@/lib/client/upload";
import { SCREEN_TICK_MS, browserProblem, mmss, stalledWords, workingWords, type Screen } from "@/lib/clipper/executor-core";
import { overallProgress, stageWords } from "@/lib/clipper/settings-core";
import type { JobDetail, JobView } from "@/lib/clipper/jobs";
import type { MediaView } from "@/lib/services";
import { UploadCard } from "@/components/create/UploadCard";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Card } from "@/components/intelligence/bits";
import { useToast } from "@/components/shared/Toast";
import { ReviewScreen } from "./ReviewScreen";
import { HistoryActions } from "./HistoryActions";
import { POLL_MS, deletedJobLine, liveClip, liveJob, mergePoll, needsPoll, phaseWord, refreshAt, renderNote, restoreLostLine, screenFor, withJob } from "./view-core";
import { liveServerClips, uploadNote, type ServerClipsView, type UploadNote } from "./plan-core";

/**
 * R1322, R1363: the Clipper studio. One screen per job state (upload, processing, review, done), the recent jobs on
 * the side, transcription running in this tab. While the server works (a job or any clip render) the job is re-read
 * every few seconds, paused while the tab is hidden, so the cards fill in with real clips without a reload. A job
 * that lost its tab shows as stalled with a Resume button; nothing is promised that this server cannot do.
 */

type Run = { kind: "idle" } | { kind: "uploading"; p: number } | { kind: "working"; p: number; parts?: { done: number; total: number }; stage: string } | { kind: "error"; message: string };

const DELETE_ROUNDS = 10;

export function ClipperStudio({ initialJobs, openId }: { initialJobs: JobView[]; openId: string | null }) {
  const [jobs, setJobs] = useState<JobView[]>(initialJobs);
  const [current, setCurrent] = useState<string | null>(openId ?? initialJobs.find((j) => j.status === "running" || j.status === "ready")?.id ?? null);
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [run, setRun] = useState<Run>({ kind: "idle" });
  const [pickError, setPickError] = useState<string | null>(null);
  // R1326: when the daily AI budget made the rule detector run, the creator is told so, once, over the candidates.
  const [detectNote, setDetectNote] = useState<string | null>(null);
  const limits = useUploadLimits();
  // R1366: the account's clip minutes, for the meter on the upload screen; unknown (an older server) shows nothing.
  const [allowance, setAllowance] = useState<ServerClipsView | null>(null);
  const [pickedSec, setPickedSec] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const localSrc = useRef<{ id: string; file: File } | null>(null);

  const job = useMemo(() => jobs.find((j) => j.id === current) ?? null, [jobs, current]);
  // The clock the screen is judged by ticks, so a job that stops reporting turns stalled without a reload (R1322 review #8).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), SCREEN_TICK_MS);
    return () => clearInterval(t);
  }, []);
  const active = run.kind === "working" || run.kind === "uploading";
  const screen: Screen = active ? "processing" : screenFor(job, now);
  useEffect(() => {
    if (screen !== "upload") return;
    let off = false;
    setPickedSec(null);
    api<{ serverClips: unknown }>("/api/clipper/allowance")
      .then((r) => !off && setAllowance(liveServerClips(r.serverClips)))
      .catch(() => !off && setAllowance(null));
    return () => {
      off = true;
    };
  }, [screen]);

  // Leaving the page stops the run (it would keep paying for chunks otherwise), and a tab close asks first (R1322 review #6).
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);

  // R1476: videos deleted from this screen; a read that started before the delete must not bring the row back.
  const gone = useRef(new Set<string>());
  const putJob = useCallback((j: JobView) => {
    if (gone.current.has(j.id)) return;
    setJobs((all) => (all.some((x) => x.id === j.id) ? all.map((x) => (x.id === j.id ? j : x)) : [j, ...all]));
  }, []);

  /** Every read lands through here; a poll that started before a newer read never overwrites it. */
  const seq = useRef(0);
  const apply = useCallback(
    (d: JobDetail) => {
      seq.current++;
      setDetail((p) => mergePoll(p, d));
      putJob(d.job);
    },
    [putJob],
  );

  const load = useCallback(
    async (id: string, withTranscript = true) => {
      const d = await api<JobDetail>(`/api/clipper/jobs/${id}${withTranscript ? "?transcript=1" : ""}`);
      apply(d);
      return d;
    },
    [apply],
  );

  useEffect(() => {
    if (!current) return setDetail(null);
    // An older load must not land after a newer one (R1322 review #11).
    let stale = false;
    api<JobDetail>(`/api/clipper/jobs/${current}?transcript=1`)
      .then((d) => {
        if (stale) return;
        apply(d);
      })
      .catch((e) => !stale && setRun({ kind: "error", message: e instanceof ApiError ? e.message : "Couldn't load that job." }));
    return () => {
      stale = true;
    };
  }, [current, apply]);

  // Live updates: re-read while the job runs or a clip is still being rendered; stop once all have settled.
  const [tick, setTick] = useState(0);
  const [pollOff, setPollOff] = useState(false);
  useEffect(() => setPollOff(false), [current]);
  const polling = !active && !pollOff && !!current && detail?.job.id === current && needsPoll({ job: detail.job, clips: detail.clips.map((c) => liveClip(c)) }, liveJob(detail.job).renderer);
  useEffect(() => {
    if (!polling || !current) return;
    let off = false;
    const id = current;
    const t = setTimeout(async () => {
      // A hidden tab stops here; coming back to it starts the next read.
      if (document.hidden) return;
      const mine = seq.current;
      try {
        const d = await readJob(id);
        if (!off && seq.current === mine) apply(d);
      } catch (e) {
        if (e instanceof ApiError && (e.status === 402 || e.status === 403 || e.status === 404)) return setPollOff(true);
      }
      if (!off) setTick((n) => n + 1);
    }, POLL_MS);
    return () => {
      off = true;
      clearTimeout(t);
    };
  }, [polling, current, tick, apply]);
  useEffect(() => {
    const back = () => !document.hidden && setTick((n) => n + 1);
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, []);

  // Signed clip URLs are re-read shortly before they expire, so a card opened later still plays.
  useEffect(() => {
    if (!detail) return;
    const at = refreshAt(detail.clips.map((c) => liveClip(c)));
    if (at === null) return;
    const id = detail.job.id;
    const t = setTimeout(() => void readJob(id).then(apply, () => {}), Math.max(5_000, at - Date.now()));
    return () => clearTimeout(t);
  }, [detail, apply]);

  /** A card whose video or thumbnail failed asks for one fresh read. */
  const reread = useCallback(async () => {
    if (current) apply(await readJob(current));
  }, [current, apply]);

  /** Transcribe + detect in this tab; `src` is the local file right after an upload, the signed URL on a resume. */
  const work = useCallback(
    async (j: JobView, src: string | Blob, ctrl = new AbortController()) => {
      if (ctrl.signal.aborted) return setRun({ kind: "idle" });
      abort.current = ctrl;
      setRun({ kind: "working", p: 0, stage: j.stage });
      setDetectNote(null);
      try {
        const d = await runJob(j, src, {
          signal: ctrl.signal,
          onDetect: (o) => setDetectNote(o.detector === "rules" && o.budget && !o.budget.allowed ? `Moments were found by the rule detector this time. ${o.budget.line}` : null),
          onJob: (nj) => {
            putJob(nj);
            setRun((r) => (r.kind === "working" ? { ...r, stage: nj.stage } : r));
          },
          onProgress: (p, parts) => setRun((r) => (r.kind === "working" ? { ...r, p, parts } : r)),
        });
        apply(d);
        setRun({ kind: "idle" });
      } catch (e) {
        if (ctrl.signal.aborted) return setRun({ kind: "idle" });
        const message = e instanceof ApiError ? e.message : (e as Error)?.message || "The tab could not finish this job.";
        if (e instanceof ApiError && e.status === 402) offerUpgrade(message, (e.data?.feature as string | undefined) ?? "ai");
        // A 409 means another tab (or a later stage) owns the job now; this tab must not mark the live job failed (R1322 review #9).
        if (!(e instanceof ApiError && e.status === 409)) await failJob(j.id, message);
        setRun({ kind: "error", message });
        load(j.id, false).catch(() => {});
      } finally {
        if (abort.current === ctrl) abort.current = null;
      }
    },
    [apply, load, putJob],
  );

  const onFiles = useCallback(
    async (files: File[]) => {
      const file = files[0];
      if (!file) return;
      setPickError(null);
      const problem = limits ? limitsProblem(file, limits) : null;
      if (problem) {
        setPickError(problem.message);
        const f = upgradeFor(problem.kind);
        if (f) offerUpgrade(problem.message, f);
        return;
      }
      let meta: { duration: number; width: number; height: number };
      try {
        meta = await probeVideo(file);
      } catch (e) {
        return setPickError((e as Error).message);
      }
      const bp = browserProblem({ duration: meta.duration, mimeType: file.type, size: file.size });
      if (bp) return setPickError(bp);
      setPickedSec(meta.duration || null);
      const ctrl = new AbortController();
      abort.current = ctrl;
      setRun({ kind: "uploading", p: 0 });
      try {
        const up = await uploadVideo<MediaView>(file, (p) => setRun((r) => (r.kind === "uploading" ? { ...r, p } : r)), ctrl.signal);
        await api(`/api/media/${up.media.id}`, { method: "PATCH", json: { duration: Math.round(meta.duration * 100) / 100 || undefined, width: meta.width || undefined, height: meta.height || undefined } }).catch(() => null);
        const r = await api<{ job: JobView; created: boolean }>("/api/clipper/jobs", { method: "POST", json: { mediaId: up.media.id, clientKey: `m:${up.media.id}`, executor: "browser" } });
        localSrc.current = { id: r.job.id, file };
        putJob(r.job);
        setCurrent(r.job.id);
        // The same controller carries on, so a Cancel pressed during the upload is not lost (R1322 review #7).
        await work(r.job, file, ctrl);
      } catch (e) {
        if (ctrl.signal.aborted) return setRun({ kind: "idle" });
        const message = e instanceof ApiError ? e.message : (e as Error)?.message || "The upload did not finish.";
        if (e instanceof ApiError && e.status === 402) offerUpgrade(message, (e.data?.feature as string | undefined) ?? "uploads");
        setRun({ kind: "error", message });
      }
    },
    [limits, putJob, work],
  );

  const resume = useCallback(async () => {
    if (!job) return;
    let j = job;
    if (j.status === "failed") {
      const r = await api<{ job: JobView }>(`/api/clipper/jobs/${j.id}/stage`, { method: "POST", json: { event: "retry" } }).catch((e) => {
        setRun({ kind: "error", message: e instanceof ApiError ? e.message : "Couldn't restart the job." });
        return null;
      });
      if (!r) return;
      j = r.job;
      putJob(j);
    }
    // The file is still here right after an upload; otherwise a freshly signed URL, never one from an old load (R1322 review #10).
    const src = localSrc.current?.id === j.id ? localSrc.current.file : ((await load(j.id).catch(() => null))?.media?.url ?? null);
    if (!src) return setRun({ kind: "error", message: "The source video is gone. Start again from a new upload." });
    await work(j, src);
  }, [job, load, putJob, work]);

  const cancel = useCallback(async () => {
    abort.current?.abort();
    if (job && (job.status === "queued" || job.status === "running" || job.status === "failed")) {
      await api<{ job: JobView }>(`/api/clipper/jobs/${job.id}/cancel`, { method: "POST" })
        .then((r) => putJob(r.job))
        .catch(() => {});
    }
    setRun({ kind: "idle" });
  }, [job, putJob]);

  const toast = useToast();
  /** R1476: the row goes at once; a refusal puts it back where it was and says why. Undo brings the video back. */
  const undoDelete = useCallback(
    async (id: string) => {
      try {
        const r = await api<{ job: JobView; restored: number; lost: number }>(`/api/clipper/jobs/${encodeURIComponent(id)}/restore`, { method: "POST" });
        gone.current.delete(id);
        setJobs((all) => withJob(all, r.job));
        const lost = restoreLostLine(r);
        if (lost) toast(lost, "info");
      } catch (e) {
        toast(e instanceof ApiError ? e.message : "Couldn't bring the video back. Try again.", "error");
      }
    },
    [toast],
  );
  const deleteJob = useCallback(
    async (j: JobView) => {
      const wasOpen = current === j.id;
      gone.current.add(j.id);
      setJobs((all) => all.filter((x) => x.id !== j.id));
      if (wasOpen) setCurrent(null);
      try {
        type Deleted = { job: JobView | null; trashed: number; kept: number; refused?: number; more?: boolean };
        const once = () => api<Deleted>(`/api/clipper/jobs/${encodeURIComponent(j.id)}`, { method: "DELETE" });
        // A very long video takes more than one call; each repeat finishes what is left and changes nothing else.
        let r = await once();
        let trashed = r.trashed;
        let refused = r.refused ?? 0;
        for (let i = 0; r.more && i < DELETE_ROUNDS; i++) {
          // The video is already deleted; a failed repeat leaves `more` set, and the toast asks for another delete.
          const next = await once().catch(() => null);
          if (!next) break;
          r = next;
          trashed += r.trashed;
          refused = r.refused ?? 0;
        }
        r = { ...r, trashed, refused };
        if (r.job) {
          // Posted clips stay with their posts, and the video stays listed with just those.
          gone.current.delete(j.id);
          const kept = r.job;
          setJobs((all) => withJob(all, kept));
        }
        toast(deletedJobLine(r), "ok", r.trashed > 0 ? { action: { label: "Undo", onClick: () => void undoDelete(j.id) } } : undefined);
      } catch (e) {
        gone.current.delete(j.id);
        setJobs((all) => withJob(all, j));
        if (wasOpen) setCurrent(j.id);
        toast(e instanceof ApiError ? e.message : "Couldn't delete the video. Try again.", "error");
      }
    },
    [current, toast, undoDelete],
  );

  const lj = job ? liveJob(job) : null;
  const serverWorks = !active && lj?.executor === "worker";
  const knownRenderer = jobs.some((j) => "renderer" in j) ? liveJob(jobs.find((j) => "renderer" in j)!).renderer : null;
  const accountNote = uploadNote(allowance);
  // The plan line already says what happens without server clips; the render line would say it twice.
  const renderLine = accountNote.kind === "plan" ? "" : renderNote(allowance ? (allowance.state === "off" ? "none" : "server") : knownRenderer);
  const pickedNote = active && pickedSec ? uploadNote(allowance, pickedSec) : null;
  const phaseLine = run.kind === "uploading" ? "Uploading" : lj ? phaseWord(lj.phase) : "";

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="min-w-0 space-y-5">
        {screen === "upload" && (
          <Card id="clipper-upload" title="Turn a long video into shorts" desc="Upload a talk, a podcast or a vlog. The Clipper listens to it, finds the moments worth their own clip, and gives each one a reason. You keep, trim and reframe them; nothing is posted until you say so.">
            <UploadCard limits={limits} onFiles={onFiles} error={pickError} batchMax={1} className="mt-4" />
            <p className="mt-3 text-[13px] text-muted-foreground">Listening runs in this tab: videos up to 40 minutes for now. Keep the tab open while it listens. {renderLine}</p>
            <AllowanceNote note={accountNote} />
          </Card>
        )}

        {screen === "processing" && (
          <Card id="clipper-processing" title={run.kind === "uploading" ? "Uploading your video" : serverWorks ? phaseLine : workingWords(run.kind === "working" ? run.stage : job?.stage ?? "transcribe", run.kind === "working" ? run.p : 0, run.kind === "working" ? run.parts : undefined)} desc={active ? "Keep this tab open and in front until it finishes; a hidden tab works slower. You can keep using Outlly in another tab." : serverWorks ? "The server is working on this video. You can leave this page and come back; it carries on." : "Another tab may be working on this job. If nothing reports for a few minutes it shows here as stalled, and you can resume it."}>
            {phaseLine && <p className="text-[13px] font-medium">Step: {phaseLine}</p>}
            {pickedNote?.kind === "meter" && <AllowanceNote note={pickedNote} picked />}
            <div aria-live="polite" className="sr-only">{run.kind === "uploading" ? "Uploading" : run.kind === "working" ? workingWords(run.stage, run.p, run.parts) : phaseLine}</div>
            <ProgressBar value={run.kind === "uploading" ? run.p * 0.3 : run.kind === "working" ? 0.3 + 0.7 * overallProgress(run.stage, run.p) : job ? 0.3 + 0.7 * overallProgress(job.stage, job.progress) : 0} label={run.kind === "uploading" ? "Uploading" : "Working on the video"} />
            <div className="mt-4 flex gap-2">
              <Button type="button" variant="outline" onClick={cancel}>Cancel</Button>
            </div>
          </Card>
        )}

        {(screen === "stalled" || screen === "failed") && job && (
          <Card id="clipper-stalled" title={screen === "failed" ? "This job stopped" : job.status === "queued" ? "This job has not started" : "This job lost its tab"} desc={screen === "failed" ? stageWords(job) : stalledWords(job, now)}>
            {run.kind === "error" && <p className="mt-2 text-[13px] text-destructive" role="alert">{run.message}</p>}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button type="button" variant="lime" onClick={resume}>Resume</Button>
              <Button type="button" variant="outline" onClick={cancel}>Cancel job</Button>
              <Button type="button" variant="ghost" onClick={() => setCurrent(null)}>New upload</Button>
            </div>
          </Card>
        )}

        {screen === "cancelled" && job && (
          <Card id="clipper-cancelled" title="Cancelled" desc="This job was cancelled. Clips you had already approved are still below.">
            <div className="mt-4"><Button type="button" variant="lime" onClick={() => setCurrent(null)}>New upload</Button></div>
          </Card>
        )}

        {detectNote && screen === "review" && detail && detail.job.id === job?.id && (
          <p role="status" className="rounded-2xl bg-secondary/60 px-4 py-3 text-[13px] text-muted-foreground">{detectNote}</p>
        )}
        {(screen === "review" || screen === "done" || screen === "cancelled") && job && detail?.job.id !== job.id && run.kind !== "error" && (
          // R1406: the opened video's clips load after the first paint; this holds their place, so the list beside
          // (under it on a phone) does not jump down when they land.
          <div role="status" aria-busy="true" data-clipper-loading="" className="glass min-h-[640px] rounded-[28px] p-5 sm:p-6">
            <span className="sr-only">Loading this video's clips</span>
            <span aria-hidden="true" className="skeleton block h-6 w-48 rounded-lg" />
            <span aria-hidden="true" className="skeleton mt-3 block h-4 w-full max-w-md rounded-lg" />
            <span aria-hidden="true" className="skeleton mt-6 block aspect-[9/16] w-full max-w-[220px] rounded-2xl" />
          </div>
        )}
        {(screen === "review" || screen === "done" || screen === "cancelled") && detail && detail.job.id === job?.id && (
          <ReviewScreen detail={detail} sourceFile={localSrc.current?.id === detail.job.id ? localSrc.current.file : null} onChange={apply} onNew={() => setCurrent(null)} onReread={reread} />
        )}

        {run.kind === "error" && screen !== "stalled" && screen !== "failed" && (
          <p className="text-[13px] text-destructive" role="alert">{run.message}</p>
        )}
      </div>

      <aside className="min-w-0">
        <Card id="clipper-jobs" title="Your videos" desc={jobs.length ? undefined : "Nothing clipped yet."}>
          <ul className="mt-3 space-y-2">
            {jobs.slice(0, 12).map((j) => {
              const label = `${new Date(j.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })} · ${j.durationSec ? mmss(j.durationSec) : "video"}`;
              return (
                // R1476: the actions sit beside the open button, never inside it (no button in a button).
                <li key={j.id} className={cn("flex items-center gap-1 rounded-2xl pr-1.5 hairline transition", j.id === current ? "bg-secondary/70" : "bg-secondary/30 hover:bg-secondary/50")}>
                  <button
                    type="button"
                    disabled={active}
                    title={active ? "Finishes the current video first" : undefined}
                    onClick={() => setCurrent(j.id)}
                    aria-current={j.id === current ? "true" : undefined}
                    className="min-w-0 flex-1 rounded-2xl p-3 text-left disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <div className="flex items-center gap-2 text-[14px] font-medium">
                      <Scissors className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="truncate">{label}</span>
                    </div>
                    <div className="mt-1 text-[12px] text-muted-foreground">{stageWords(j)} · {j.counts.clips} clip{j.counts.clips === 1 ? "" : "s"}</div>
                  </button>
                  <HistoryActions job={j} label={`video from ${label}`} disabled={active} onDelete={deleteJob} />
                </li>
              );
            })}
          </ul>
          {current && !active && (
            <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => setCurrent(null)}>New upload</Button>
          )}
        </Card>
      </aside>
    </div>
  );
}

/** The clip minutes meter, the plan line, or (for a picked video) what it will use; never colour alone. */
function AllowanceNote({ note, picked = false }: { note: UploadNote; picked?: boolean }) {
  if (note.kind === "hidden") return null;
  const link = (u: { label: string; href: string }) => (
    <Link href={u.href} className="inline-flex min-h-[44px] items-center rounded-md text-[13px] font-semibold text-foreground underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">{u.label}</Link>
  );
  if (note.kind === "plan") {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-x-3 rounded-2xl bg-secondary/50 px-4 py-2 hairline">
        <p className="min-w-0 flex-1 text-[13px]">{note.line}</p>
        {link(note.upgrade)}
      </div>
    );
  }
  return (
    <div className="mt-3 rounded-2xl bg-secondary/50 px-4 py-2 text-[13px] hairline">
      {!picked && <p aria-live="polite">{note.meter}</p>}
      {note.video && <p aria-live="polite" className="font-medium">{note.video}</p>}
      {note.over && <p className="mt-1 font-medium">{note.over}</p>}
      {note.upgrade && link(note.upgrade)}
    </div>
  );
}

export function ProgressBar({ value, label }: { value: number; label?: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div className="mt-4" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label ?? "Progress"}>
      <div className="h-2 overflow-hidden rounded-full bg-secondary">
        <div className="h-full rounded-full lime-bg transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-1.5 text-[12px] text-muted-foreground">{pct}%</div>
    </div>
  );
}
