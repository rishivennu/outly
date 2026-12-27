"use client";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, Check, Clock3, Film, Loader2, Plus, RotateCw, Scissors, Sparkles, X, type LucideIcon } from "lucide-react";
import { api, ApiError, offerUpgrade } from "@/lib/client/api";
import { failJob, probeVideo, readJob, runJob } from "@/lib/client/clipper";
import { useUploadLimits, limitsProblem, upgradeFor } from "@/lib/client/upload";
import { uploadVideo, uploads } from "@/lib/client/upload-manager";
import { SCREEN_TICK_MS, mmss, stalledWords, workingWords, type Screen } from "@/lib/clipper/executor-core";
import { needsTranscript, type ClipMode } from "@/lib/clipper/modes-core";
import { configOfJob, keepChosenParts, needsParts, runSeries } from "@/lib/client/clipper-series";
import { overallProgress, stageWords } from "@/lib/clipper/settings-core";
import type { JobDetail, JobView } from "@/lib/clipper/jobs";
import type { MediaView } from "@/lib/services";
import type { AccountView } from "@/components/create/types";
import { UploadCard } from "@/components/create/UploadCard";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Card } from "@/components/intelligence/bits";
import { useToast } from "@/components/shared/Toast";
import { ReviewScreen } from "./ReviewScreen";
import { HistoryActions } from "./HistoryActions";
import { CLIP_STEPS, POLL_MS, STEP_WORD, clipCount, clockWords, deletedJobLine, etaSec, jobBadge, leftWords, liveClip, liveJob, mergePoll, needsPoll, phaseWord, refreshAt, renderNote, restoreLostLine, screenFor, stepLabels, stepStates, withJob, type JobTone, type StepState } from "./view-core";
import { YouTubeLink } from "./YouTubeLink";
import { liveServerClips, uploadNote, type ServerClipsView, type UploadNote } from "./plan-core";
import { SetupFlow, type SetupChoice, type UploadState } from "./SetupFlow";
import { configOf, makingWords, pickProblem, seriesLabels, seriesProgress, seriesSteps, settingsFor, type PickedVideo, type SeriesStage } from "./setup-core";

/**
 * R1322, R1363: the Clipper studio. One screen per job state (upload, processing, review, done), the recent jobs on
 * the side, transcription running in this tab. While the server works (a job or any clip render) the job is re-read
 * every few seconds, paused while the tab is hidden, so the cards fill in with real clips without a reload. A job
 * that lost its tab shows as stalled with a Resume button; nothing is promised that this server cannot do.
 */

// R1509: `at` is when this run started (the elapsed clock); `eta` is the upload's own estimate, in seconds.
// R1590: "series" is a Sequential Split or Manual run in this tab, from the upload to the last part made.
type Series = { kind: "series"; mode: ClipMode; listen: boolean; stage: SeriesStage; p: number; done: number; total: number; name: string | null; at: number };
type Run = { kind: "idle" } | { kind: "uploading"; p: number; eta: number | null; at: number } | { kind: "working"; p: number; parts?: { done: number; total: number }; stage: string; at: number } | Series | { kind: "error"; message: string };
/** R1590: the picked video while the creator sets it up; its upload runs meanwhile. */
type Setup = { file: File; video: PickedVideo; upload: UploadState; mediaId: string | null };

/** The key the device read of a picked file is kept under, shared by the setup screen and the run. */
const scanKeyOf = (f: File) => `f:${f.name}:${f.size}:${f.lastModified}`;
/** A short stable tag for a set of parts, so a different split of the same video gets its own job. */
function partsTag(parts: readonly { start: number; end: number }[]): string {
  let h = 5381;
  for (const ch of parts.map((p) => `${p.start.toFixed(2)}-${p.end.toFixed(2)}`).join(",")) h = ((h << 5) + h + ch.charCodeAt(0)) | 0;
  return `${parts.length}.${(h >>> 0).toString(36)}`;
}

const DELETE_ROUNDS = 10;

/** R1596: a new pick or Change video drops the old upload for good; leaving the page only pauses it. */
function dropUpload(u: { ctrl: AbortController; job: { id: string | null } } | null) {
  if (u?.job.id) void uploads().cancel(u.job.id);
  u?.ctrl.abort();
}

export function ClipperStudio({
  initialJobs,
  openId,
  header,
  maxP = 1080,
  accounts = [],
  tz = "UTC",
  noX = null,
}: {
  initialJobs: JobView[];
  openId: string | null;
  header?: ReactNode;
  /** R1590: the plan's largest export (short side, px). */
  maxP?: number;
  /** R1590: where a series can be scheduled to. */
  accounts?: AccountView[];
  tz?: string;
  noX?: string | null;
}) {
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
  // R1511: whether this server can fetch a pasted YouTube link (unknown = the box is not offered).
  const [youtubeOn, setYoutubeOn] = useState(false);
  // R1511: the YouTube job this tab pasted (or tried again): once its video is in, this tab starts listening by itself.
  const ytMine = useRef<string | null>(null);
  const [ytOwned, setYtOwned] = useState(false);
  const [pickedSec, setPickedSec] = useState<number | null>(null);
  // R1509: the file being uploaded, for its first frame and name before the job exists.
  const [picked, setPicked] = useState<File | null>(null);
  const abort = useRef<AbortController | null>(null);
  const localSrc = useRef<{ id: string; file: File } | null>(null);
  // R1590: the picked video on the setup screen, and its upload (running while the creator chooses).
  const [setup, setSetup] = useState<Setup | null>(null);
  const setupNow = useRef<Setup | null>(null);
  setupNow.current = setup;
  const upload = useRef<{ file: File; ctrl: AbortController; done: Promise<string>; job: { id: string | null } } | null>(null);
  const toast = useToast();

  const job = useMemo(() => jobs.find((j) => j.id === current) ?? null, [jobs, current]);
  // The clock the screen is judged by ticks, so a job that stops reporting turns stalled without a reload (R1322 review #8).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), SCREEN_TICK_MS);
    return () => clearInterval(t);
  }, []);
  const active = run.kind === "working" || run.kind === "uploading" || run.kind === "series";
  const uploadingSetup = !!setup && !setup.upload.done && !setup.upload.error;
  const screen: Screen = active ? "processing" : screenFor(job, now);
  useEffect(() => {
    if (screen !== "upload") return;
    let off = false;
    setPickedSec(null);
    api<{ serverClips: unknown; youtube?: unknown }>("/api/clipper/allowance")
      .then((r) => {
        if (off) return;
        setAllowance(liveServerClips(r.serverClips));
        setYoutubeOn(r.youtube === true);
      })
      .catch(() => !off && (setAllowance(null), setYoutubeOn(false)));
    return () => {
      off = true;
    };
  }, [screen]);

  // Leaving the page stops the run (it would keep paying for chunks otherwise), and a tab close asks first (R1322 review #6).
  useEffect(
    () => () => {
      abort.current?.abort();
      upload.current?.ctrl.abort();
    },
    [],
  );
  useEffect(() => {
    if (!active && !uploadingSetup) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active, uploadingSetup]);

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
      setRun((r) => ({ kind: "working", p: 0, stage: j.stage, at: r.kind === "uploading" ? r.at : Date.now() }));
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
      // R1590: which modes the video can take is told on the setup screen; only a file no mode can take stops here.
      const video: PickedVideo = { name: file.name, size: file.size, type: file.type, duration: meta.duration, width: meta.width, height: meta.height };
      const bp = pickProblem(video);
      if (bp) return setPickError(bp);
      setPickedSec(meta.duration || null);
      setPicked(file);
      setRun({ kind: "idle" });
      startUpload(file, video);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [limits],
  );

  /** R1590: the upload starts at the pick and runs while the creator chooses the mode; Generate waits for it. */
  const startUpload = useCallback((file: File, video: PickedVideo) => {
    dropUpload(upload.current);
    const ctrl = new AbortController();
    const job: { id: string | null } = { id: null };
    setSetup({ file, video, upload: { p: 0, eta: null, done: false, error: null }, mediaId: null });
    const mine = (s: Setup | null) => s?.file === file;
    const done = (async () => {
      try {
        const up = await uploadVideo<MediaView>(
          file,
          (p, eta) => {
            setSetup((s) => (mine(s) ? { ...s!, upload: { ...s!.upload, p, eta } } : s));
            setRun((r) => (r.kind === "uploading" ? { ...r, p, eta } : r.kind === "series" && r.stage === "upload" ? { ...r, p } : r));
          },
          ctrl.signal,
          { source: "clipper", onJob: (id) => (job.id = id) },
        );
        await api(`/api/media/${up.media.id}`, { method: "PATCH", json: { duration: Math.round(video.duration * 100) / 100 || undefined, width: video.width || undefined, height: video.height || undefined } }).catch(() => null);
        setSetup((s) => (mine(s) ? { ...s!, upload: { p: 1, eta: null, done: true, error: null }, mediaId: up.media.id } : s));
        return up.media.id;
      } catch (e) {
        if (!ctrl.signal.aborted) {
          const message = e instanceof ApiError ? e.message : (e as Error)?.message || "The upload did not finish.";
          // A plan limit found before sending was already offered by uploadVideo (R1590 review #7).
          if (e instanceof ApiError && e.status === 402 && e.code !== "PLAN_LIMIT") offerUpgrade(message, (e.data?.feature as string | undefined) ?? "uploads");
          setSetup((s) => (mine(s) ? { ...s!, upload: { ...s!.upload, eta: null, error: message } } : s));
        }
        throw e;
      }
    })();
    done.catch(() => {});
    upload.current = { file, ctrl, done, job };
  }, []);

  const changeVideo = useCallback(() => {
    dropUpload(upload.current);
    upload.current = null;
    setSetup(null);
    setPicked(null);
    setPickedSec(null);
    setPickError(null);
  }, []);
  const retryUpload = useCallback(() => {
    const s = setupNow.current;
    if (s) startUpload(s.file, s.video);
  }, [startUpload]);

  /**
   * R1590: a Sequential Split or Manual job in this tab: listened to only when its switches need the words, its parts
   * set, then each part made on this device. `file` is the creator's file while it is here, else the signed link is
   * used (read fresh here, and again when it runs out). Parts already made are never made again.
   */
  const series = useCallback(
    async (j: JobView, file: File | null, parts: { start: number; end: number }[] | null, ctrl = new AbortController(), o: { only?: string[]; dims?: { width: number; height: number } } = {}) => {
      if (ctrl.signal.aborted) return setRun({ kind: "idle" });
      abort.current = ctrl;
      const cfg = configOfJob(j);
      const listen = needsTranscript(cfg);
      const noun = cfg.mode === "manual" ? "clip" : "part";
      let latest = j;
      setRun((r) => ({ kind: "series", mode: cfg.mode, listen, stage: needsParts(j) ? (listen ? "transcribe" : "read") : "parts", p: 0, done: 0, total: parts?.length ?? 0, name: null, at: r.kind === "series" || r.kind === "uploading" ? r.at : Date.now() }));
      try {
        const d = await load(j.id).catch(() => null);
        const src: Blob | string | null = file ?? d?.media?.url ?? null;
        if (!src) throw new Error("The source video is gone. Start again from a new upload.");
        const out = await runSeries({
          job: d?.job ?? j,
          src,
          scanKey: file ? scanKeyOf(file) : `m:${j.mediaId ?? j.id}`,
          parts,
          maxP,
          sourceName: file?.name ?? d?.media?.filename ?? j.source?.filename ?? "video",
          source: { width: o.dims?.width ?? d?.media?.width ?? 0, height: o.dims?.height ?? d?.media?.height ?? 0, duration: j.durationSec ?? d?.media?.duration ?? 0 },
          signal: ctrl.signal,
          onJob: (nj) => {
            latest = nj;
            putJob(nj);
          },
          onEvent: (e) => setRun((r) => (r.kind === "series" ? { ...r, ...e } : r)),
          relink: file
            ? undefined
            : async () => {
                const fresh = await load(j.id);
                if (!fresh.media?.url) throw new Error("The source video is gone. Start again from a new upload.");
                return fresh.media.url;
              },
          only: o.only,
        });
        apply(out.detail);
        setRun({ kind: "idle" });
        if (out.failed.length) toast(`${out.failed.length} ${noun}${out.failed.length === 1 ? "" : "s"} didn't finish. ${out.failed[0]!.name}: ${out.failed[0]!.message} Make ${out.failed.length === 1 ? "it" : "them"} again from the list.`, "error");
        else if (out.made) toast(`${out.made} ${noun}${out.made === 1 ? "" : "s"} made and saved to your Media Library.`, "ok");
      } catch (e) {
        if (ctrl.signal.aborted) {
          setRun({ kind: "idle" });
          load(j.id, false).catch(() => {});
          return;
        }
        const message = e instanceof ApiError ? e.message : (e as Error)?.message || "The tab could not finish this video.";
        if (e instanceof ApiError && e.status === 402) offerUpgrade(message, (e.data?.feature as string | undefined) ?? "uploads");
        // Only a job still before its parts is marked failed; once the parts are set, each part keeps its own state.
        if (needsParts(latest) && !(e instanceof ApiError && e.status === 409)) await failJob(j.id, message);
        setRun({ kind: "error", message });
        load(j.id, false).catch(() => {});
      } finally {
        if (abort.current === ctrl) abort.current = null;
      }
    },
    [apply, load, putJob, maxP, toast],
  );

  /** R1590: Generate on the setup screen. It waits for the upload, makes the job with the chosen mode and switches, and runs it. */
  const onGenerate = useCallback(
    async (choice: SetupChoice) => {
      const s = setupNow.current;
      const up = upload.current;
      if (!s || !up) return;
      // The upload's controller carries on, so a Cancel pressed while it finishes is not lost (R1322 review #7).
      const ctrl = up.ctrl;
      abort.current = ctrl;
      const at = Date.now();
      const isSeries = choice.mode !== "ai";
      if (isSeries) setRun({ kind: "series", mode: choice.mode, listen: needsTranscript(configOf(choice.prefs, choice.mode)), stage: "upload", p: s.upload.p, done: 0, total: choice.parts.length, name: null, at });
      else setRun({ kind: "uploading", p: s.upload.p, eta: s.upload.eta, at });
      let uploaded = false;
      try {
        const mediaId = await up.done;
        uploaded = true;
        if (ctrl.signal.aborted) return setRun({ kind: "idle" });
        const clientKey = isSeries ? `m:${mediaId}:${choice.mode}:${partsTag(choice.parts)}` : `m:${mediaId}`;
        const r = await api<{ job: JobView; created: boolean }>("/api/clipper/jobs", { method: "POST", json: { mediaId, clientKey: clientKey.slice(0, 64), executor: "browser", settings: settingsFor(choice.prefs, choice.mode) } });
        // Cancel pressed while the job was being made (R1590 review #5): the new job is stopped, not left queued.
        if (ctrl.signal.aborted) {
          if (r.created) await api(`/api/clipper/jobs/${encodeURIComponent(r.job.id)}/cancel`, { method: "POST" }).catch(() => {});
          return setRun({ kind: "idle" });
        }
        localSrc.current = { id: r.job.id, file: s.file };
        putJob(r.job);
        setCurrent(r.job.id);
        setSetup(null);
        upload.current = null;
        if (!isSeries) return await work(r.job, s.file, ctrl);
        keepChosenParts(r.job.id, choice.parts);
        await series(r.job, s.file, choice.parts, ctrl, { dims: { width: s.video.width, height: s.video.height } });
      } catch (e) {
        if (ctrl.signal.aborted) return setRun({ kind: "idle" });
        const message = e instanceof ApiError ? e.message : (e as Error)?.message || "The upload did not finish.";
        // An upload's own refusal was offered once already, in startUpload.
        if (uploaded && e instanceof ApiError && e.status === 402) offerUpgrade(message, (e.data?.feature as string | undefined) ?? "uploads");
        setRun({ kind: "error", message });
      }
    },
    [putJob, work, series],
  );

  /** R1590: the parts of a series not made yet (or just these), made on this device from the review screen. */
  const makeRemaining = useCallback(
    async (only?: string[]) => {
      if (!job || active) return;
      await series(job, localSrc.current?.id === job.id ? localSrc.current.file : null, null, new AbortController(), { only });
    },
    [job, active, series],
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
      // R1511: a fetch that stopped goes back to the server; this tab takes over once the video is in.
      if (j.stage === "fetch") {
        claimYt(j.id, true);
        ytMine.current = j.id;
        return setRun({ kind: "idle" });
      }
    }
    // The file is still here right after an upload; otherwise a freshly signed URL, never one from an old load (R1322 review #10).
    // R1590: a split or hand-set job carries on with its parts (kept in this browser until the server has them).
    if (j.settings.mode !== "ai") return series(j, localSrc.current?.id === j.id ? localSrc.current.file : null, null);
    const src = localSrc.current?.id === j.id ? localSrc.current.file : ((await load(j.id).catch(() => null))?.media?.url ?? null);
    if (!src) return setRun({ kind: "error", message: "The source video is gone. Start again from a new upload." });
    await work(j, src);
  }, [job, load, putJob, work, series]);

  const cancel = useCallback(async () => {
    // R1590: a Cancel before the job exists stops the upload and goes back to the pick.
    const pre = !!upload.current && abort.current === upload.current.ctrl;
    abort.current?.abort();
    if (pre) {
      changeVideo();
      return setRun({ kind: "idle" });
    }
    if (job && (job.status === "queued" || job.status === "running" || job.status === "failed")) {
      await api<{ job: JobView }>(`/api/clipper/jobs/${job.id}/cancel`, { method: "POST" })
        .then((r) => putJob(r.job))
        .catch(() => {});
    }
    setRun({ kind: "idle" });
  }, [job, putJob, changeVideo]);

  /** R1511: a pasted YouTube link becomes a job the server fetches; the screen follows it from here. */
  const onLink = useCallback(
    async (url: string): Promise<string | null> => {
      setPickError(null);
      try {
        const r = await api<{ job: JobView; created: boolean; retried?: boolean }>("/api/clipper/youtube", { method: "POST", json: { url } });
        putJob(r.job);
        setRun({ kind: "idle" });
        setCurrent(r.job.id);
        // Only the tab that made (or restarted) the fetch listens by itself; a paste of a video already in hand opens it.
        if (r.created || r.retried) {
          claimYt(r.job.id, true);
          ytMine.current = r.job.id;
        } else toast("That video is already in your Clipper, so it opened that one.", "info");
        return null;
      } catch (e) {
        const message = e instanceof ApiError ? e.message : "Couldn't add that link. Try again.";
        if (e instanceof ApiError && e.status === 402) offerUpgrade(message, (e.data?.feature as string | undefined) ?? "uploads");
        return message;
      }
    },
    [putJob, toast],
  );

  // R1511: the video this tab pasted is in: listening starts here at once, while the tab is in front (a hidden tab
  // waits until it is back). Only the tab that pasted it, so two open tabs never both listen to one video.
  // The claim also lives in this tab's sessionStorage, so a reload during the fetch still starts listening here.
  useEffect(() => {
    const mine = !!job && (ytMine.current === job.id || hasYt(job.id));
    setYtOwned(mine && job?.stage === "fetch");
    if (!job || active || !mine) return;
    if (job.status === "failed" || job.status === "cancelled" || job.status === "ready") {
      claimYt(job.id, false);
      ytMine.current = null;
      return;
    }
    if (job.status !== "queued" || job.stage !== "transcribe" || !job.mediaId || document.hidden) return;
    claimYt(job.id, false);
    ytMine.current = null;
    void resume();
  }, [job, active, resume, tick]);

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
  // R1590: before the job exists (the upload), the screen shows the picked file.
  const preJob = run.kind === "uploading" || (run.kind === "series" && run.stage === "upload");
  const phaseLine = preJob ? "Uploading" : run.kind === "series" ? SERIES_PHASE[run.stage] : lj ? phaseWord(lj.phase) : "";

  // R1509: the workspace. What the processing panel shows: the video itself, where it is on the four steps, and time.
  const inBrowser = useInBrowser();
  // R1511: a YouTube fetch fills the first 30%, as an upload does.
  const fetching = !active && job?.stage === "fetch";
  const overall = run.kind === "series" ? seriesProgress(run.stage, run.p, run.listen) : run.kind === "uploading" ? run.p * 0.3 : run.kind === "working" ? 0.3 + 0.7 * overallProgress(run.stage, run.p) : fetching ? 0.3 * Math.min(1, Math.max(0, job!.progress)) : job ? 0.3 + 0.7 * overallProgress(job.stage, job.progress) : 0;
  const labels = run.kind === "series" ? seriesLabels(run.listen, run.mode) : stepLabels(run.kind !== "uploading" && !!job?.youtube);
  const steps = run.kind === "series" ? seriesSteps(run.stage) : stepStates({ uploading: run.kind === "uploading", job: run.kind === "uploading" ? null : run.kind === "working" && job ? { ...job, stage: run.stage } : job });
  const stepIdx = steps.findIndex((s) => s === "active" || s === "stopped");
  const stepAt = stepIdx < 0 ? (steps.every((s) => s === "done") ? CLIP_STEPS.length - 1 : 0) : stepIdx;
  const localFile = preJob ? picked : job && localSrc.current?.id === job.id ? localSrc.current.file : null;
  const sourceName = preJob ? (picked?.name ?? null) : (localFile?.name ?? job?.source?.filename ?? null);
  const sourceThumb = preJob ? null : (job?.source?.thumbnailUrl ?? null);
  const sourceSec = preJob ? pickedSec : (job?.durationSec ?? pickedSec);
  // Only this tab knows when its run started; a server job (maybe resumed hours later) shows no elapsed clock.
  const since = run.kind === "uploading" || run.kind === "working" || run.kind === "series" ? run.at : null;
  const uploadBox = useRef<HTMLDivElement>(null);
  const newVideo = () => {
    if (screen === "upload" && setup) {
      if (uploadingSetup && !window.confirm("Stop this upload and pick another video?")) return;
      return changeVideo();
    }
    if (screen === "upload") return uploadBox.current?.querySelector<HTMLInputElement>('input[type="file"]')?.click();
    setCurrent(null);
    window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  const stalledSteps = job && screen === "stalled" ? stepStates({ job }).map((s): StepState => (s === "active" ? (job.status === "queued" ? "next" : "stopped") : s)) : null;
  const shownJobs = jobs.slice(0, 12);

  return (
    <div className="space-y-5 lg:space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        {header}
        <Button type="button" variant="lime" className="shrink-0" disabled={active} onClick={newVideo}>
          <Plus className="h-4 w-4" aria-hidden /> New video
        </Button>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_360px] 2xl:gap-6">
        <div className="min-w-0 space-y-5">
          {setup && (screen === "upload" || preJob) && (
            // Kept mounted (hidden) while Generate waits for the upload, so an upload that fails keeps the cuts set by hand (R1590 review #6).
            <div className={screen === "upload" ? "contents" : "hidden"}>
              <SetupFlow key={scanKeyOf(setup.file)} file={setup.file} video={setup.video} upload={setup.upload} maxP={maxP} scanKey={scanKeyOf(setup.file)} onGenerate={(c) => void onGenerate(c)} onChangeVideo={changeVideo} onRetryUpload={retryUpload} />
            </div>
          )}
          {screen === "upload" && !setup && (
            <Card id="clipper-upload" title="Turn a long video into shorts" desc={`${youtubeOn ? "Upload a talk, a podcast or a vlog, or paste its YouTube link." : "Upload a talk, a podcast or a vlog."} Let AI find the moments worth their own clip, split the whole video into parts in order, or cut the clips yourself. You choose what else is added; nothing is posted until you say so.`}>
              <div className="mt-4 grid gap-6 xl:grid-cols-[minmax(0,1fr)_260px]">
                <div ref={uploadBox} className="min-w-0">
                  <UploadCard limits={limits} onFiles={onFiles} error={pickError} batchMax={1} />
                  {youtubeOn && <YouTubeLink onSubmit={onLink} disabled={active} />}
                </div>
                <ol aria-label="How the Clipper works" className="grid content-start gap-4 sm:grid-cols-2 xl:grid-cols-1">
                  {SETUP_STEPS.map((s, i) => (
                    <li key={s} className="flex gap-3">
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-secondary text-[13px] font-semibold tabular-nums hairline" aria-hidden>{i + 1}</span>
                      <div className="min-w-0">
                        <p className="text-[14px] font-medium">{s}</p>
                        <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">{HOW[i]}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
              <p className="mt-5 text-[13px] text-muted-foreground">Everything runs in this tab, on your phone or laptop. AI Viral Clips listens to videos up to 40 minutes; Sequential Split and Manual Clipping take videos up to 2 hours. {renderLine}</p>
              <AllowanceNote note={accountNote} />
            </Card>
          )}

          {screen === "processing" && (
            <>
              <section id="clipper-processing" aria-labelledby="clipper-processing-title" className="glass rounded-[28px] p-5 sm:p-6">
                <div className="grid gap-5 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-6">
                  <SourceCard file={localFile} thumb={sourceThumb} name={sourceName} sec={sourceSec} working />
                  <div className="flex min-w-0 flex-col">
                    <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                      Step {stepAt + 1} of {labels.length}{phaseLine ? ` · ${phaseLine}` : ""}
                    </p>
                    <h2 id="clipper-processing-title" className="mt-1.5 text-xl font-semibold tracking-tight sm:text-2xl">
                      {run.kind === "series" ? seriesHeadline(run) : run.kind === "uploading" ? "Uploading your video" : fetching && job ? stageWords(job) : serverWorks ? phaseLine : workingWords(run.kind === "working" ? run.stage : job?.stage ?? "transcribe", run.kind === "working" ? run.p : 0, run.kind === "working" ? run.parts : undefined)}
                    </h2>
                    <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-muted-foreground">
                      {run.kind === "series" ? `Each ${run.mode === "manual" ? "clip" : "part"} is made on this device and saved to your Media Library as it is done. Processing speed depends on your phone or laptop. Keep this tab open and in front; you can keep using Outlly in another tab.` : active ? "Keep this tab open and in front until it finishes; a hidden tab works slower. Processing speed depends on your phone or laptop. You can keep using Outlly in another tab." : fetching ? (ytOwned ? "The server is fetching this video from YouTube, then this tab listens to it. Stay on this page and listening starts by itself, or come back later and start it." : "The server is fetching this video from YouTube. Once it is in, start listening here.") : serverWorks ? "The server is working on this video. You can leave this page and come back; it carries on." : "Another tab may be working on this job. If nothing reports for a few minutes it shows here as stalled, and you can resume it."}
                    </p>
                    {/* Said once per step, not on every progress tick. */}
                    <div aria-live="polite" className="sr-only">{run.kind === "uploading" ? "Uploading" : run.kind === "working" ? workingWords(run.stage, 0) : run.kind === "series" ? `${phaseLine}${run.stage === "parts" && run.total ? `, ${run.done} of ${run.total} done` : ""}` : phaseLine}</div>
                    <div className="mt-auto pt-6">
                      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                        <p className="display text-4xl leading-none tabular-nums" aria-hidden>
                          {Math.round(Math.min(1, Math.max(0, overall)) * 100)}
                          <span className="ml-0.5 text-xl text-muted-foreground">%</span>
                        </p>
                        <RunClock key={`${run.kind}:${job?.id ?? "new"}`} since={since} p={overall} eta={run.kind === "uploading" ? (run.p >= 1 ? null : run.eta) : undefined} what={preJob ? "to upload" : ""} />
                      </div>
                      <ProgressBar value={overall} label={preJob ? "Uploading" : run.kind === "series" ? phaseLine : fetching ? "Fetching from YouTube" : "Working on the video"} size="lg" />
                    </div>
                  </div>
                </div>
                <StepTimeline steps={steps} labels={labels} className="mt-6" />
                {pickedNote?.kind === "meter" && <AllowanceNote note={pickedNote} picked />}
                <div className="mt-5 flex justify-end border-t border-border/60 pt-4">
                  <Button type="button" variant="outline" size="sm" onClick={cancel}>
                    <X className="h-4 w-4" aria-hidden /> Cancel
                  </Button>
                </div>
              </section>
              {run.kind !== "series" && <ClipsToCome />}
            </>
          )}

          {(screen === "stalled" || screen === "failed") && job && (
            <section id="clipper-stalled" aria-labelledby="clipper-stalled-title" className="glass rounded-[28px] p-5 sm:p-6">
              <div className="grid gap-5 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-6">
                <SourceCard file={localFile} thumb={sourceThumb} name={sourceName} sec={sourceSec} />
                <div className="flex min-w-0 flex-col">
                  <StatusBadge badge={jobBadge(job, now)} />
                  <h2 id="clipper-stalled-title" className="mt-2 text-xl font-semibold tracking-tight sm:text-2xl">
                    {screen === "failed" ? (job.stage === "fetch" ? "The video didn't come through" : "This job stopped") : job.status === "queued" ? (job.youtube ? "Your video is here" : "This job has not started") : "This job lost its tab"}
                  </h2>
                  <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-muted-foreground">{screen === "failed" ? stageWords(job) : job.youtube && job.status === "queued" ? "It came in from YouTube. Start listening here, and keep this tab open and in front until it finishes." : stalledWords(job, now)}</p>
                  {run.kind === "error" && <p className="mt-2 text-[13px] text-destructive" role="alert">{run.message}</p>}
                  <div className="mt-auto flex flex-wrap gap-2 pt-5">
                    <Button type="button" variant="lime" onClick={resume}>
                      <RotateCw className="h-4 w-4" aria-hidden /> {screen === "failed" && job.stage === "fetch" ? "Try again" : job.status === "queued" && job.youtube ? "Start listening" : "Resume"}
                    </Button>
                    <Button type="button" variant="outline" onClick={cancel}>Cancel job</Button>
                  </div>
                </div>
              </div>
              <StepTimeline steps={stalledSteps ?? steps} labels={labels} className="mt-6" />
            </section>
          )}

          {screen === "cancelled" && job && (
            <section id="clipper-cancelled" aria-labelledby="clipper-cancelled-title" className="glass flex flex-col gap-4 rounded-[28px] p-4 sm:flex-row sm:items-center sm:p-5">
              <Thumb url={sourceThumb} className="aspect-video w-full sm:w-40" />
              <div className="min-w-0 flex-1">
                <h2 id="clipper-cancelled-title" className="text-lg font-semibold tracking-tight">Cancelled</h2>
                <p className="mt-1 text-[13px] text-muted-foreground">
                  {sourceName ? `${sourceName}. ` : ""}This job was cancelled. Clips you had already approved are still below.
                </p>
              </div>
              <Button type="button" variant="lime" className="shrink-0 self-start sm:self-center" onClick={() => setCurrent(null)}>New video</Button>
            </section>
          )}

          {(screen === "review" || screen === "done") && job && (
            <section aria-label="This video" className="glass flex items-center gap-4 rounded-[28px] p-3 pr-4 sm:pr-5">
              <Thumb url={sourceThumb} className="aspect-video w-24 sm:w-32" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-semibold">{sourceName ?? "Untitled video"}</p>
                <p className="mt-0.5 truncate text-[12px] text-muted-foreground">
                  {[inBrowser ? dayWords(job.createdAt) : "", job.durationSec ? mmss(job.durationSec) : "", clipCount(job.counts.clips)].filter(Boolean).join(" · ")}
                </p>
              </div>
              <StatusBadge badge={jobBadge(job, now)} />
            </section>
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
              <span aria-hidden="true" className="mt-6 grid grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] gap-4">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="skeleton block aspect-[9/16] w-full rounded-2xl" />
                ))}
              </span>
            </div>
          )}
          {(screen === "review" || screen === "done" || screen === "cancelled") && detail && detail.job.id === job?.id && (
            <ReviewScreen
              detail={detail}
              sourceFile={localSrc.current?.id === detail.job.id ? localSrc.current.file : null}
              onChange={apply}
              onNew={() => setCurrent(null)}
              onReread={reread}
              accounts={accounts}
              tz={tz}
              noX={noX}
              onMakeRemaining={detail.job.settings.mode !== "ai" ? (only) => void makeRemaining(only) : undefined}
            />
          )}

          {run.kind === "error" && screen !== "stalled" && screen !== "failed" && (
            <p className="text-[13px] text-destructive" role="alert">{run.message}</p>
          )}
        </div>

        <aside className="min-w-0 lg:sticky lg:top-6">
          <section aria-labelledby="clipper-jobs" className="glass rounded-[28px] p-4 sm:p-5">
            <div className="flex items-baseline justify-between gap-3 px-1">
              <h2 id="clipper-jobs" className="text-lg font-semibold tracking-tight">Your videos</h2>
              {shownJobs.length > 0 && <span className="text-[12px] tabular-nums text-muted-foreground">{shownJobs.length < jobs.length ? `${shownJobs.length} newest` : shownJobs.length}</span>}
            </div>
            {jobs.length === 0 ? (
              <div className="mt-4 flex flex-col items-center rounded-2xl border border-dashed border-border px-4 py-10 text-center">
                <span className="grid h-11 w-11 place-items-center rounded-2xl bg-secondary text-muted-foreground hairline" aria-hidden>
                  <Scissors className="h-5 w-5" />
                </span>
                <p className="mt-3 text-[14px] font-medium">No videos yet</p>
                <p className="mt-1 max-w-[28ch] text-[13px] text-muted-foreground">Each video you upload stays here with its clips.</p>
              </div>
            ) : (
              <ul className="mt-3 space-y-1.5 lg:max-h-[calc(100dvh-11rem)] lg:overflow-y-auto lg:pr-1">
                {shownJobs.map((j) => {
                  const name = j.source?.filename || null;
                  const day = inBrowser ? dayWords(j.createdAt) : j.createdAt.slice(0, 10);
                  const label = name ? `"${name}"` : `video from ${day}`;
                  return (
                    // R1476: the actions sit beside the open button, never inside it (no button in a button).
                    <li key={j.id} className={cn("flex items-center gap-1 rounded-2xl pr-1.5 transition-colors duration-200 motion-reduce:transition-none", j.id === current ? "bg-secondary/80 hairline" : "hover:bg-secondary/45")}>
                      <button
                        type="button"
                        disabled={active}
                        title={active ? "Finishes the current video first" : undefined}
                        onClick={() => setCurrent(j.id)}
                        aria-current={j.id === current ? "true" : undefined}
                        className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl p-2 text-left disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <Thumb url={j.source?.thumbnailUrl ?? null} className="aspect-video w-[84px]" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-medium">{name ?? "Untitled video"}</span>
                          <span className="mt-0.5 block truncate text-[12px] text-muted-foreground">
                            {[inBrowser ? day : "", j.durationSec ? mmss(j.durationSec) : ""].filter(Boolean).join(" · ") || "\u00a0"}
                          </span>
                          <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                            <StatusBadge badge={jobBadge(j, now)} />
                            <span className="text-[12px] text-muted-foreground">{clipCount(j.counts.clips)}</span>
                          </span>
                        </span>
                      </button>
                      <HistoryActions job={j} label={label} disabled={active} onDelete={deleteJob} />
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

// R1590: the four stages of the setup, said once on the first screen.
const SETUP_STEPS = ["Upload video", "Select clipping mode", "Customize output", "Review and generate"] as const;
const HOW = [
  "One long video: a talk, a podcast or a vlog. Its length, resolution and size show at once.",
  "AI Viral Clips finds the moments; Sequential Split keeps the whole video in order; Manual Clipping is yours to cut.",
  "Where the parts split, the frame (original or 9:16), and each AI extra, on or off.",
  "See what runs and where, then make the clips on this device and schedule them as a series.",
];

const SERIES_PHASE: Record<SeriesStage, string> = { upload: "Uploading", read: "Reading the video", transcribe: "Listening", split: "Setting the parts", parts: "Making the parts" };
function seriesHeadline(r: Series): string {
  if (r.stage === "upload") return "Uploading your video";
  if (r.stage === "read") return "Reading the video";
  if (r.stage === "transcribe") return `Listening for the words${r.p > 0 ? ` · ${Math.round(r.p * 100)}%` : ""}`;
  if (r.stage === "split") return r.mode === "manual" ? "Setting your clips" : "Setting the parts";
  return makingWords(r.mode, { done: r.done, total: r.total, name: r.name ?? undefined });
}

const never = () => () => {};
/** False in the server HTML and the render that hydrates it, true after: local dates and clocks wait for it (R1379). */
function useInBrowser() {
  return useSyncExternalStore(never, () => true, () => false);
}

/** "Dec 18", or "Dec 18, 2025" for another year; on the reader's own clock, so only after hydration. */
function dayWords(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, d.getFullYear() === new Date().getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

/** A video's frame: its thumbnail, or a quiet film tile when there is none (or it fails to load). */
/** R1511: which tab pasted a link (this tab's sessionStorage: it survives a reload, never reaches another tab). */
const ytKey = (id: string) => `outlly:clipper-yt:${id}`;
function claimYt(id: string, on: boolean) {
  try {
    if (on) sessionStorage.setItem(ytKey(id), "1");
    else sessionStorage.removeItem(ytKey(id));
  } catch {}
}
function hasYt(id: string): boolean {
  try {
    return sessionStorage.getItem(ytKey(id)) === "1";
  } catch {
    return false;
  }
}

function Thumb({ url, className, children }: { url: string | null; className?: string; children?: ReactNode }) {
  const [ok, setOk] = useState(true);
  useEffect(() => setOk(true), [url]);
  return (
    <span className={cn("relative grid shrink-0 place-items-center overflow-hidden rounded-xl bg-secondary hairline", className)}>
      {url && ok ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" loading="lazy" decoding="async" onError={() => setOk(false)} className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <Film className="h-5 w-5 text-muted-foreground" aria-hidden />
      )}
      {children}
    </span>
  );
}

/** The video being worked on: its first frame (from the file while it is here), its name and length. */
function SourceCard({ file, thumb, name, sec, working = false }: { file: File | null; thumb: string | null; name: string | null; sec: number | null | undefined; working?: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return setUrl(null);
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return (
    <figure className="min-w-0">
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-black hairline">
        {url ? (
          <video src={`${url}#t=0.5`} muted playsInline preload="metadata" aria-hidden tabIndex={-1} className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <Thumb url={thumb} className="absolute inset-0 rounded-none ring-0" />
        )}
        {working && (
          <>
            <span aria-hidden className="pointer-events-none absolute inset-0 animate-shimmer bg-[linear-gradient(110deg,transparent_35%,hsl(var(--lime)/0.12)_50%,transparent_65%)] bg-[length:200%_100%] motion-reduce:hidden" />
            <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-[12px] font-medium text-white">
              <span aria-hidden className="h-1.5 w-1.5 animate-pulse-soft rounded-full bg-lime motion-reduce:animate-none" /> Working
            </span>
          </>
        )}
        {!!sec && <span className="absolute bottom-3 right-3 rounded-md bg-black/75 px-1.5 py-0.5 text-[12px] font-semibold tabular-nums text-white">{mmss(sec)}</span>}
      </div>
      <figcaption className="mt-2.5 flex min-w-0 items-center gap-2 text-[13px]">
        <Film className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="truncate font-medium" title={name ?? undefined}>{name ?? "Your video"}</span>
      </figcaption>
    </figure>
  );
}

/** Elapsed time and, once there is enough to judge by, about how long is left; it ticks on its own each second. */
function RunClock({ since, p, eta, what }: { since: number | null; p: number; eta?: number | null; what: string }) {
  const inBrowser = useInBrowser();
  const [now, setNow] = useState(() => Date.now());
  const [from, setFrom] = useState<{ at: number; p: number } | null>(null);
  useEffect(() => {
    const t = setInterval(() => !document.hidden && setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!from && p > 0 && p < 1) setFrom({ at: Date.now(), p });
  }, [from, p]);
  if (!inBrowser) return <p className="h-5" aria-hidden />;
  const left = leftWords(eta !== undefined ? eta : etaSec(from, now, p), what);
  return (
    <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
      {since !== null && Number.isFinite(since) && (
        <div className="flex items-center gap-1.5">
          <Clock3 className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
          <dt className="text-muted-foreground">Elapsed</dt>
          <dd className="font-medium tabular-nums">{clockWords((now - since) / 1000)}</dd>
        </div>
      )}
      <div>
        <dt className="sr-only">Time left</dt>
        <dd className={left ? "font-medium" : "text-muted-foreground"}>{left ?? "Estimating time left"}</dd>
      </div>
    </dl>
  );
}

const STEP_STYLE: Record<StepState, string> = {
  done: "lime-bg",
  active: "bg-background text-foreground ring-2 ring-lime",
  next: "bg-secondary text-muted-foreground hairline",
  stopped: "bg-destructive/15 text-[hsl(0_72%_38%)] dark:text-destructive",
};

/** Upload, Listen, Find moments, Make clips: each says its state in words, the colour and glyph only second. */
function StepTimeline({ steps, labels = CLIP_STEPS, className }: { steps: StepState[]; labels?: readonly string[]; className?: string }) {
  return (
    <ol aria-label="Steps" className={cn("grid grid-cols-4 gap-1 sm:gap-2", className)}>
      {labels.map((label, i) => {
        const s = steps[i] ?? "next";
        return (
          <li key={label} aria-current={s === "active" ? "step" : undefined} className="relative flex min-w-0 flex-col items-center text-center">
            {i < labels.length - 1 && (
              <span aria-hidden className={cn("absolute left-[calc(50%+20px)] right-[calc(-50%+20px)] top-[15px] h-0.5 rounded-full transition-colors duration-500 motion-reduce:transition-none", s === "done" ? "bg-lime" : "bg-border")} />
            )}
            <span aria-hidden className={cn("relative grid h-8 w-8 place-items-center rounded-full text-[13px] font-semibold tabular-nums transition-colors duration-500 motion-reduce:transition-none", STEP_STYLE[s])}>
              {s === "done" ? <Check className="h-4 w-4" /> : s === "stopped" ? <X className="h-4 w-4" /> : s === "active" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : i + 1}
            </span>
            <span className={cn("mt-2 text-[13px] font-medium leading-tight", s === "next" && "text-muted-foreground")}>{label}</span>
            <span className="mt-0.5 text-[12px] text-muted-foreground">{STEP_WORD[s]}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** Where the clips will land, held open while the video is worked on, so the screen says what comes next. */
function ClipsToCome() {
  return (
    <section aria-labelledby="clipper-soon" className="glass rounded-[28px] p-5 sm:p-6">
      <h2 id="clipper-soon" className="text-lg font-semibold tracking-tight">Your clips</h2>
      <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted-foreground">They show up here as soon as the moments are found, each with the reason it made the cut.</p>
      <ul aria-hidden className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {[0, 1, 2, 3, 4].map((i) => (
          <li key={i} className={cn("flex aspect-[9/16] flex-col justify-end gap-2 rounded-2xl border border-dashed border-border bg-secondary/20 p-3", i === 2 && "hidden sm:flex", i > 2 && "hidden xl:flex")}>
            <span className="block h-2.5 w-3/4 rounded-full bg-secondary" />
            <span className="block h-2 w-1/2 rounded-full bg-secondary" />
          </li>
        ))}
      </ul>
    </section>
  );
}

const TONE: Record<JobTone, string> = {
  busy: "bg-lime/15 text-lime-ink",
  ready: "bg-lime/15 text-lime-ink",
  done: "bg-secondary text-foreground",
  stopped: "bg-destructive/15 text-[hsl(0_72%_38%)] dark:text-destructive",
  idle: "bg-secondary text-muted-foreground",
};
const TONE_ICON: Record<Exclude<JobTone, "busy">, LucideIcon> = { ready: Sparkles, done: Check, stopped: AlertTriangle, idle: Clock3 };

/** A job's short status: the word first, an icon (or a live dot while it works) and the colour only second. */
function StatusBadge({ badge }: { badge: { label: string; tone: JobTone } }) {
  const Icon = badge.tone === "busy" ? null : TONE_ICON[badge.tone];
  return (
    <span className={cn("inline-flex w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[12px] font-semibold", TONE[badge.tone])}>
      {Icon ? <Icon className="h-3 w-3" aria-hidden /> : <span aria-hidden className="h-1.5 w-1.5 animate-pulse-soft rounded-full bg-current motion-reduce:animate-none" />}
      {badge.label}
    </span>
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

/** R1509: a thin bar on the cards, a taller one with a soft moving sheen for the job itself (still under reduced motion). */
export function ProgressBar({ value, label, size = "sm" }: { value: number; label?: string; size?: "sm" | "lg" }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  const lg = size === "lg";
  return (
    <div className={lg ? "mt-3" : "mt-4"} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label ?? "Progress"}>
      <div className={cn("overflow-hidden rounded-full bg-secondary", lg ? "h-2.5" : "h-2")}>
        <div className="relative h-full overflow-hidden rounded-full lime-bg transition-[width] duration-700 ease-out motion-reduce:transition-none" style={{ width: `${pct}%` }}>
          {lg && pct > 0 && pct < 100 && <span aria-hidden className="absolute inset-0 animate-shimmer bg-[linear-gradient(90deg,transparent,hsl(0_0%_100%/0.45),transparent)] bg-[length:200%_100%] motion-reduce:hidden" />}
        </div>
      </div>
      {!lg && <div className="mt-1.5 text-[12px] text-muted-foreground">{pct}%</div>}
    </div>
  );
}
