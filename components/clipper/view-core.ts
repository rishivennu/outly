import { CLIP_MAX_SEC, CLIP_MIN_SEC, aspectOf, outSize, type Aspect } from "../../lib/clipper/settings-core";
import { clampRange, cuesWithin, mmss, screenOf, type Screen } from "../../lib/clipper/executor-core";
import { SPLIT_ZOOM, SPLIT_Y, splitStacked } from "../../lib/clipper/reframe-core";
import { liveRenderHost, liveServerClips, type RenderHostView, type ServerClipsView } from "./plan-core";

/**
 * R1363: the pure side of the Clipper review screen. Labels, counts, the render line, when to poll, when a signed URL
 * needs a refresh, subtitle line checks. The components only draw what these return, so every word is tested here.
 * The R1361 views (JobView.phase/renderer/counts, ClipView.media/candidate/...) are read defensively: a field the
 * server does not send yet reads as "not available", never as success.
 */

export type JobPhase = "fetching" | "uploading" | "analysing" | "transcribing" | "detecting" | "ranking" | "rendering" | "uploading_clips" | "ready" | "failed" | "cancelled";
export type RenderPhase = "queued" | "analysing" | "rendering" | "uploading";
export type RenderStatus = "pending" | "rendering" | "rendered" | "failed";

export interface ClipMedia {
  id: string;
  url: string | null;
  thumbnailUrl: string | null;
  mimeType: string;
  size: number;
  duration: number | null;
  width: number | null;
  height: number | null;
  filename: string;
  urlExpiresAt: string;
}
export interface ClipCandidateRef { id: string; kind: string; reason: string; score: number; rank: number; personal: number }
export interface ClipCue { start: number; end: number; text: string }

export interface LiveClip {
  id: string;
  start: number;
  end: number;
  status: string;
  renderStatus: RenderStatus | string;
  renderError: string | null;
  aspect: Aspect;
  renderPhase: RenderPhase | null;
  /** R1366: "memory" while a queued render waits for the server to have room for it. */
  renderWaiting: "memory" | null;
  renderProgress: number;
  reframeNote: string | null;
  auto: boolean;
  kept: boolean;
  media: ClipMedia | null;
  candidate: ClipCandidateRef | null;
  transcript: string;
  cues: ClipCue[];
}

type Loose = Record<string, unknown>;

/** A clip as the screen reads it, whatever the server sent. Missing render fields are "nothing rendered". */
export function liveClip<T extends { id: string; start: number; end: number; status: string; renderStatus: string; renderError: string | null }>(c: T): T & LiveClip {
  const o = c as unknown as Loose;
  const phase = o.renderPhase;
  const media = o.media && typeof o.media === "object" ? (o.media as ClipMedia) : null;
  return {
    ...c,
    aspect: aspectOf(o.aspect),
    renderPhase: phase === "queued" || phase === "analysing" || phase === "rendering" || phase === "uploading" ? phase : null,
    renderWaiting: o.renderWaiting === "memory" ? "memory" : null,
    renderProgress: typeof o.renderProgress === "number" && Number.isFinite(o.renderProgress) ? Math.min(1, Math.max(0, o.renderProgress)) : 0,
    reframeNote: typeof o.reframeNote === "string" && o.reframeNote ? o.reframeNote : null,
    auto: o.auto === true,
    kept: typeof o.kept === "boolean" ? o.kept : c.status === "approved",
    media,
    candidate: o.candidate && typeof o.candidate === "object" ? (o.candidate as ClipCandidateRef) : null,
    transcript: typeof o.transcript === "string" ? o.transcript : "",
    cues: Array.isArray(o.cues) ? (o.cues as ClipCue[]) : [],
  };
}

export interface LiveJobBits {
  phase: JobPhase;
  renderer: "server" | "none";
  executor: string;
  serverClips: ServerClipsView | null;
  host: RenderHostView | null;
}

/**
 * The job's phase and renderer; an older server that sends neither is treated as "cannot render". The renderer is the
 * effective one for this job (R1366): a plan without server clips, or a used-up allowance, never reads as "server".
 */
export function liveJob(job: { status: string; stage: string; executor?: string }): LiveJobBits {
  const j = job as unknown as Loose & { status: string; stage: string };
  const serverClips = liveServerClips(j.serverClips);
  const renderer = j.renderer === "server" && (!serverClips || serverClips.state === "on") ? "server" : "none";
  const phase = typeof j.phase === "string" && j.phase in PHASE_WORD ? (j.phase as JobPhase) : phaseFromStage(j.status, j.stage);
  return { phase, renderer, executor: typeof j.executor === "string" ? j.executor : "browser", serverClips, host: liveRenderHost(j.renderHost) };
}

function phaseFromStage(status: string, stage: string): JobPhase {
  if (status === "failed") return "failed";
  if (status === "cancelled") return "cancelled";
  if (status === "ready") return "ready";
  if (stage === "fetch") return "fetching";
  if (stage === "transcribe") return status === "queued" ? "analysing" : "transcribing";
  if (stage === "detect") return "detecting";
  if (stage === "render") return "rendering";
  return "ready";
}

export const PHASE_WORD: Record<JobPhase, string> = {
  fetching: "Fetching from YouTube",
  uploading: "Uploading",
  analysing: "Analysing",
  transcribing: "Transcribing",
  detecting: "Detecting moments",
  ranking: "Ranking clips",
  rendering: "Rendering clips",
  uploading_clips: "Uploading generated clips",
  ready: "Ready for preview",
  failed: "Failed",
  cancelled: "Cancelled",
};
export const phaseWord = (p: string): string => PHASE_WORD[p as JobPhase] ?? p;

const KIND_WORD: Record<string, string> = { hook: "Hook", insight: "Insight", story: "Story", punchline: "Funny", takeaway: "Educational", text: "From your words", manual: "Picked by hand" };
/** The moment's category; a kind this screen does not know is shown as it is, an unknown one not at all. */
export const kindLabel = (kind: string | null | undefined): string => (kind ? (KIND_WORD[kind] ?? kind) : "");

/** The personal score in words; null when it is neutral (no history, or history that says nothing). */
export function personalLine(personal: number | null | undefined): string | null {
  if (typeof personal !== "number" || !Number.isFinite(personal) || Math.abs(personal - 0.5) < 0.05) return null;
  return personal > 0.5 ? "Matches what works for your audience" : "Unlike what has worked for your audience so far";
}

export type CardState =
  | { kind: "ready" }
  | { kind: "queued" }
  | { kind: "starting" }
  | { kind: "waiting" }
  | { kind: "analysing" }
  | { kind: "rendering"; pct: number }
  | { kind: "uploading" }
  | { kind: "failed"; error: string }
  | { kind: "not_rendered" }
  | { kind: "missing" };

type Renderer = "server" | "none";

/**
 * What the card's video area is doing. "ready" only when the server says rendered AND the file came with the view.
 * With no server renderer a clip is a moment until a tab exports it: a queued, stuck or failed server render must not
 * read as work in progress or a fault the creator cannot act on (R1363 render-off mode).
 */
export function cardState(c: Pick<LiveClip, "renderStatus" | "renderPhase" | "renderProgress" | "renderError" | "media"> & { renderWaiting?: LiveClip["renderWaiting"] }, renderer: Renderer = "server", host: RenderHostView | null = null): CardState {
  if (renderer === "none") return c.renderStatus === "rendered" ? (c.media?.url ? { kind: "ready" } : { kind: "missing" }) : { kind: "not_rendered" };
  if (c.renderStatus === "failed") return { kind: "failed", error: c.renderError?.trim() || "The render stopped without a reason." };
  if (c.renderStatus === "rendered") return c.media?.url ? { kind: "ready" } : { kind: "missing" };
  if (c.renderWaiting === "memory") return { kind: "waiting" };
  // R1366: in job mode a queued clip waits for a one-off worker to boot, which takes about a minute.
  const queued = (s: CardState): CardState => (host?.mode === "job" && host.worker !== "alive" ? { kind: "starting" } : s);
  if (c.renderStatus === "rendering") {
    if (c.renderPhase === "uploading") return { kind: "uploading" };
    if (c.renderPhase === "analysing") return { kind: "analysing" };
    if (c.renderPhase === "queued") return queued({ kind: "queued" });
    return { kind: "rendering", pct: Math.round(c.renderProgress * 100) };
  }
  return c.renderPhase ? queued({ kind: "queued" }) : { kind: "not_rendered" };
}

export function stateWords(s: CardState, renderer: "server" | "none"): string {
  switch (s.kind) {
    case "ready":
      return "Ready";
    case "queued":
      return renderer === "none" ? "Waiting to render. Rendering is unavailable on this server right now." : "Queued to render";
    case "starting":
      return "Starting the clip server, about a minute";
    case "waiting":
      return "Waiting for server capacity";
    case "analysing":
      return "Analysing the picture";
    case "rendering":
      return `Rendering ${s.pct}%`;
    case "uploading":
      return "Uploading the clip";
    case "failed":
      return `Render failed: ${s.error}`;
    case "missing":
      return renderer === "none" ? "The exported file is missing. Export it again from Edit." : "The rendered file is missing. Render it again.";
    case "not_rendered":
      return renderer === "none" ? "Not exported yet. Open Edit to export it in this tab." : "Not rendered yet";
  }
}

/** True while the server is still working on the clip, so the screen keeps reading it. */
export const unsettled = (c: Pick<LiveClip, "renderStatus" | "renderPhase">) => c.renderStatus === "rendering" || (c.renderStatus === "pending" && c.renderPhase !== null);

export interface RenderCounts { total: number; ready: number; working: number; failed: number; notRendered: number }
export function renderCounts(clips: readonly Pick<LiveClip, "renderStatus" | "renderPhase" | "media">[], renderer: Renderer = "server"): RenderCounts {
  const n: RenderCounts = { total: clips.length, ready: 0, working: 0, failed: 0, notRendered: 0 };
  for (const c of clips) {
    if (c.renderStatus === "rendered" && c.media?.url) n.ready++;
    else if (renderer === "none") n.notRendered++;
    else if (c.renderStatus === "failed") n.failed++;
    else if (unsettled(c)) n.working++;
    else n.notRendered++;
  }
  return n;
}

/** "3 of 5 clips ready, 1 rendering, 1 failed". Never says ready while a render is pending. */
export function countsLine(n: RenderCounts, renderer: Renderer = "server"): string {
  if (!n.total) return "No clips yet";
  if (renderer === "none") return `${n.total} moment${n.total === 1 ? "" : "s"}${n.ready ? `, ${n.ready} exported` : ""}`;
  const parts = [`${n.ready} of ${n.total} clip${n.total === 1 ? "" : "s"} ready`];
  if (n.working) parts.push(`${n.working} rendering`);
  if (n.failed) parts.push(`${n.failed} failed`);
  if (n.notRendered) parts.push(`${n.notRendered} not rendered`);
  return parts.join(", ");
}

/** Poll while the job runs or a clip is still being worked on; stop once everything has settled. With no server renderer nothing renders on its own, so only the job counts. */
export function needsPoll(d: { job: { status: string }; clips: readonly Pick<LiveClip, "renderStatus" | "renderPhase">[] } | null, renderer: Renderer = "server"): boolean {
  if (!d) return false;
  if (d.job.status === "queued" || d.job.status === "running") return true;
  return renderer === "server" && d.clips.some(unsettled);
}
export const POLL_MS = 3000;

/** Signed URLs are refreshed this long before they expire. */
export const URL_MARGIN_MS = 60_000;
/** When the screen should re-read the job to get fresh signed URLs; null = no URL needs it (or it is already too late, the error path handles that). */
export function refreshAt(clips: readonly { media: { url: string | null; urlExpiresAt?: string | null } | null }[], now = Date.now()): number | null {
  let soonest = Infinity;
  for (const c of clips) {
    const t = c.media?.url && c.media.urlExpiresAt ? new Date(c.media.urlExpiresAt).getTime() : NaN;
    if (Number.isFinite(t) && t < soonest) soonest = t;
  }
  if (!Number.isFinite(soonest) || soonest - now <= URL_MARGIN_MS) return null;
  return soonest - URL_MARGIN_MS;
}

/** Keep the transcript cues of the first full read when a poll (which never carries them) replaces the detail. */
export function mergePoll<D extends { job: { id: string }; transcript: { cues: unknown[] } | null }>(prev: D | null, next: D): D {
  if (!prev || prev.job.id !== next.job.id || !prev.transcript || !next.transcript || next.transcript.cues.length) return next;
  return { ...next, transcript: { ...next.transcript, cues: prev.transcript.cues } };
}

/** "0:12 to 0:47 · 35 s". The final duration is the rendered file's when there is one. */
export function timesLine(c: { start: number; end: number; media?: { duration: number | null } | null }): string {
  const d = c.media?.duration && c.media.duration > 0 ? c.media.duration : c.end - c.start;
  return `${mmss(c.start)} to ${mmss(c.end)} · ${Math.round(d * 10) / 10} s`;
}

/** CSS aspect-ratio and a width cap per aspect, so a 9:16 card is not huge on a wide screen. Real file size wins. */
export function frameBox(aspect: Aspect, media?: { width: number | null; height: number | null } | null): { ratio: string; maxWidth: number } {
  const w = media?.width && media.width > 0 ? media.width : null;
  const h = media?.height && media.height > 0 ? media.height : null;
  const [rw, rh] = w && h ? [w, h] : aspect === "1:1" ? [1, 1] : aspect === "16:9" ? [16, 9] : [9, 16];
  const tall = rh / rw;
  return { ratio: `${rw} / ${rh}`, maxWidth: Math.round(Math.min(480, 440 / tall)) };
}

/** A nudge of the trim by `delta` seconds on one end, kept inside the clip limits and the video. */
export function nudge(r: { start: number; end: number }, which: "start" | "end", delta: number, duration: number): { start: number; end: number } {
  const next = which === "start" ? { start: r.start + delta, end: r.end } : { start: r.start, end: r.end + delta };
  const len = next.end - next.start;
  // A nudge that would break the limits does nothing, instead of moving the other end behind the creator's back.
  if (len < CLIP_MIN_SEC - 1e-6 || len > CLIP_MAX_SEC + 1e-6 || next.start < 0 || next.end > duration + 1e-6) return r;
  return clampRange(next, duration);
}

/** Problems with the subtitle lines, one per bad line (index, words). Times are seconds from the clip start. */
export function cueProblems(cues: readonly ClipCue[], clipLen: number): { index: number; message: string }[] {
  const out: { index: number; message: string }[] = [];
  cues.forEach((c, i) => {
    if (!c.text.trim()) out.push({ index: i, message: "Line is empty." });
    else if (c.text.length > 200) out.push({ index: i, message: "Line is over 200 characters." });
    else if (!Number.isFinite(c.start) || !Number.isFinite(c.end)) out.push({ index: i, message: "Times must be numbers." });
    else if (c.start < 0) out.push({ index: i, message: "Starts before the clip." });
    else if (c.end <= c.start) out.push({ index: i, message: "Ends before it starts." });
    else if (c.end > clipLen + 0.05) out.push({ index: i, message: `Ends after the clip (${Math.round(clipLen * 10) / 10} s).` });
  });
  return out;
}

/** The clip's own lines: the edited ones when the server sent them, else the transcript's lines for the range. */
export function clipCues(c: { start: number; end: number; cues: readonly ClipCue[] }, transcript: readonly ClipCue[]): ClipCue[] {
  // The server's lines come from a subtraction (275.78 - 272.7 = 3.0799999999999841); the boxes show 3.08.
  if (c.cues.length) return c.cues.map((x) => ({ start: Math.round(x.start * 1000) / 1000, end: Math.round(x.end * 1000) / 1000, text: x.text }));
  return cuesWithin(transcript as ClipCue[], c).map((x) => ({ start: Math.round(x.start * 100) / 100, end: Math.round(x.end * 100) / 100, text: x.text }));
}

/** The same words at the same times, within one rounding step. Exact equality called every clip hand-edited (R1366). */
export function sameLines(a: readonly ClipCue[], b: readonly ClipCue[], tol = 0.011): boolean {
  return a.length === b.length && a.every((x, i) => x.text === b[i].text && Math.abs(x.start - b[i].start) <= tol && Math.abs(x.end - b[i].end) <= tol);
}

/**
 * Hand-written lines after a trim: each stays on the words it was written for (times are from the clip start, so a
 * later start moves them earlier), is cut at the new ends, and goes when nothing of it is left inside the clip.
 * A line still being typed (a time box left empty) is kept so its own message shows.
 */
export function moveLines(lines: readonly ClipCue[], startDelta: number, clipLen: number): ClipCue[] {
  const r = (n: number) => Math.round(n * 100) / 100;
  return lines
    .map((c) => ({ start: r(Math.max(0, c.start - startDelta)), end: r(Math.min(clipLen, c.end - startDelta)), text: c.text }))
    .filter((c) => !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.end > c.start);
}

/** The upload box's line about rendering: what this server will really do once the moments are found. */
export function renderNote(renderer: "server" | "none" | null): string {
  if (renderer === "server") return "The server then renders the best moments as clips you can play here.";
  if (renderer === "none") return "Rendering is unavailable on this server right now; you can export each clip in this tab instead.";
  return "";
}

/**
 * The studio screen for a job. On top of screenOf: while the server renders, the clips are already on the review
 * screen (each card shows its own progress); a job the server works on is never "stalled for lack of a tab".
 */
export function screenFor(j: ({ status: string; stage: string; executor?: string; heartbeatAt: string | Date | null; updatedAt: string | Date }) | null, now = Date.now()): Screen {
  if (j && j.status === "running" && j.stage === "render") return "review";
  // R1511: a YouTube fetch is the server's; it is never stalled for lack of a tab (the sweep fails one that dies).
  if (j && j.stage === "fetch" && (j.status === "queued" || j.status === "running")) return "processing";
  if (j && j.executor === "worker" && (j.status === "queued" || j.status === "running")) return "processing";
  return screenOf(j, now);
}

/** Which way the crop window slides for a w x h source going to `aspect`: across a wider source, down a taller one. */
export function axisFor(w: number, h: number, aspect: Aspect): "x" | "y" {
  const o = outSize(aspect);
  return w / Math.max(1, h) >= o.w / o.h ? "x" : "y";
}

/** True when the source already has the output's shape, so a crop window has nowhere to slide. */
export function fitsAlready(w: number, h: number, aspect: Aspect): boolean {
  const o = outSize(aspect);
  return Math.abs(w / Math.max(1, h) - o.w / o.h) < 0.01;
}

/**
 * Split screen preview, the same windows the server render cuts (render-core layoutGraph): two speaker crops,
 * stacked for tall and square frames, side by side for wide ones; each window keeps 85% of the source's short side,
 * sits a little above the middle, and is centred on `centre` (0..1 across), clamped inside the picture.
 */
export { SPLIT_ZOOM, SPLIT_Y };
export function splitDraw(w: number, h: number, aspect: Aspect, centre: number) {
  const o = outSize(aspect);
  const W = Math.max(1, Math.floor(w));
  const H = Math.max(1, Math.floor(h));
  const stacked = splitStacked(o.w, o.h);
  const pw = stacked ? o.w : Math.round(o.w / 2);
  const ph = stacked ? Math.round(o.h / 2) : o.h;
  const target = pw / ph;
  let sw: number;
  let sh: number;
  if (W / H > target) {
    sh = Math.round(H * SPLIT_ZOOM);
    sw = Math.round(Math.min(W, sh * target));
  } else {
    sw = Math.round(W * SPLIT_ZOOM);
    sh = Math.round(Math.min(H, sw / target));
  }
  const c = Math.min(1, Math.max(0, Number.isFinite(centre) ? centre : 0.5));
  const sx = Math.round(Math.min(W - sw, Math.max(0, W * c - sw / 2)));
  const sy = Math.round(Math.min(H - sh, Math.max(0, (H - sh) * SPLIT_Y)));
  return { sx, sy, sw, sh, dx: 0, dy: 0, dw: pw, dh: ph, half: { w: pw, h: ph }, stacked };
}

/**
 * Which way the in-tab export cannot go: it draws one 9:16 crop or blur plan, nothing else.
 * R1366: Auto is allowed. Every new clip starts on Auto, and the tab draws Auto as the centre crop the preview already
 * shows (drawFor), so the one export a Free account has is never switched off before the first click. Only Split is refused.
 */
export function tabExportProblem(c: { aspect: Aspect; reframe: { mode: string } }): string | null {
  if (c.aspect !== "9:16") return "Exporting in this tab makes 9:16 only. Pick 9:16 to export here.";
  if (c.reframe.mode === "split") return "Exporting in this tab cannot make a split screen. Pick Auto, Crop or Whole picture.";
  return null;
}

/* ------------------------------------------------------------------ R1476: delete, restore, download from history */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The confirm dialogs' words. Trash is where a deleted file waits (Settings, Storage) until it is kept or deleted for good. */
export const DELETE_COPY = {
  job: {
    title: "Delete this video?",
    body: "It leaves your Clipper history and its clips move to Trash with their files. You can bring them back from Trash in Settings, Storage, in the next few days. Clips you already posted stay, because they are part of your posts.",
    confirm: "Delete video",
  },
  clip: {
    title: "Delete this clip?",
    body: "It moves to Trash with its file. You can bring it back from Trash in Settings, Storage, in the next few days. Clips you already posted stay, because they are part of your posts.",
    confirm: "Delete clip",
  },
} as const;

export const RUNNING_DELETE = "This video is still being worked on. Cancel it first, then delete it.";

/** A job the server still works on cannot be deleted (DELETE answers 409 RUNNING); the row says so instead of asking. */
export const deletable = (j: { status: string }) => j.status !== "queued" && j.status !== "running";

/** The toast after a video was deleted, from what the server did. */
export function deletedJobLine(r: { trashed: number; kept: number; refused?: number; more?: boolean }): string {
  const refused = r.refused ?? 0;
  const busy = refused > 0 ? ` ${plural(refused, "clip")} ${refused === 1 ? "is" : "are"} in use by a post or just changed, so ${refused === 1 ? "it stays" : "they stay"}. Try again in a minute.` : "";
  if (r.more) return `${plural(r.trashed, "clip")} moved to Trash. Some clips are still in the list: delete the video again to finish.${busy}`;
  if (r.kept > 0 || refused > 0) {
    const stay = r.kept > 0 ? ` ${plural(r.kept, "posted clip")} ${r.kept === 1 ? "stays" : "stay"} with ${r.kept === 1 ? "its post" : "their posts"}, so the video stays in your list.` : "";
    return `${r.trashed > 0 ? `${plural(r.trashed, "clip")} moved to Trash.` : "Nothing moved to Trash."}${stay}${busy}`;
  }
  return r.trashed > 0 ? `Video deleted. ${plural(r.trashed, "clip")} moved to Trash.` : "Video deleted.";
}

/** Said only when an Undo could not bring every clip back (their files were already deleted for good). */
export function restoreLostLine(r: { lost: number }): string | null {
  return r.lost > 0 ? `${plural(r.lost, "clip")} couldn't come back: ${r.lost === 1 ? "its file was" : "their files were"} already deleted for good.` : null;
}

/**
 * R1508: why a finished job has fewer moments than it asked for, in plain words, or null when it has them. Moments
 * are never padded or stretched to reach the window, so a short video or a talk of short points says so here instead
 * of getting filler clips. Only the detector's own moments count (a range found by text or set by hand does not).
 */
export function shortfallLine(d: { job: { status: string; durationSec: number | null; settings?: { minSec?: number; maxSec?: number; target?: number } | null }; candidates: readonly { source: string }[] }): string | null {
  if (d.job.status !== "ready") return null;
  const min = d.job.settings?.minSec ?? 45;
  const max = d.job.settings?.maxSec ?? 55;
  const target = d.job.settings?.target ?? 1;
  const found = d.candidates.filter((c) => c.source === "ai").length;
  if (found >= target) return null;
  const len = d.job.durationSec;
  if (!found && typeof len === "number" && len > 0 && len < min) return `This video is ${Math.max(1, Math.floor(len))} seconds long, shorter than one ${min} to ${max} second clip, so nothing was cut. It is already a short: post it as it is.`;
  if (!found) return `No part of this video holds one whole thought for ${min} to ${max} seconds, so no clip was made. Nothing was stretched to fit. Cut by text or pick a range to make one yourself.`;
  return `${found} moment${found === 1 ? "" : "s"} in this video hold${found === 1 ? "s" : ""} a whole thought for ${min} to ${max} seconds; the rest of it had no more. Nothing was padded to reach ${target}.`;
}

/** The attachment download of one rendered clip (Content-Disposition from the server, so the page stays put). */
export const clipFileUrl = (id: string) => `/api/clipper/clips/${encodeURIComponent(id)}/download?file=1`;

/** The clips that have a file this person can download (a file in Trash or out of reach reads as no media). */
export function renderedOnly<T extends { renderStatus: string; media: unknown }>(clips: readonly T[]): T[] {
  return clips.filter((c) => c.renderStatus === "rendered" && !!c.media);
}

/** The list with `j` in it once, newest first (how the server lists them), for a rollback or an Undo. */
export function withJob<T extends { id: string; createdAt: string }>(all: readonly T[], j: T): T[] {
  return [...all.filter((x) => x.id !== j.id), j].sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1));
}

/* ------------------------------------------------------------------ R1509 workspace */

/** R1509: the four steps every video goes through, in the creator's words. */
export const CLIP_STEPS = ["Upload", "Listen", "Find moments", "Make clips"] as const;
/** R1511: the same steps for a video that came from a YouTube link: its first step is the fetch. */
export const stepLabels = (fromLink: boolean): readonly string[] => (fromLink ? ["Fetch", ...CLIP_STEPS.slice(1)] : CLIP_STEPS);
export type StepState = "done" | "active" | "next" | "stopped";
/** Said with every step, so its state never rests on colour alone. */
export const STEP_WORD: Record<StepState, string> = { done: "Done", active: "In progress", next: "Up next", stopped: "Stopped" };

/**
 * Where a video is on those steps. `uploading` is this tab sending the file; the job's stage says the rest. A job that
 * failed or was cancelled shows the step it stopped on; a ready one has all four done.
 */
export function stepStates(x: { uploading?: boolean; job?: { status: string; stage: string; phase?: string } | null }): StepState[] {
  const j = x.job ?? null;
  if (!x.uploading && !j) return CLIP_STEPS.map(() => "next");
  let at: number;
  if (x.uploading || j?.phase === "uploading" || j?.stage === "fetch") at = 0;
  else if (j!.status === "ready" || j!.stage === "review" || j!.stage === "done") at = CLIP_STEPS.length;
  else at = j!.stage === "detect" ? 2 : j!.stage === "render" ? 3 : 1;
  const stopped = !x.uploading && !!j && (j.status === "failed" || j.status === "cancelled");
  return CLIP_STEPS.map((_, i) => (i < at ? "done" : i === at ? (stopped ? "stopped" : "active") : "next"));
}

/** The time-left estimate waits for this much run time, and this much progress, before it says anything. */
export const ETA_MIN_MS = 8_000;
export const ETA_MIN_STEP = 0.01;

/**
 * About how many seconds are left, from the average rate since `from` (the first reading of this run, 0 to 1); null
 * until there is enough to judge by, and once it is done. Never a guess from one tick.
 */
export function etaSec(from: { at: number; p: number } | null, now: number, p: number): number | null {
  if (!from || !Number.isFinite(p) || p >= 1) return null;
  const ms = now - from.at;
  const dp = p - from.p;
  if (ms < ETA_MIN_MS || dp < ETA_MIN_STEP) return null;
  const left = ((1 - p) * ms) / dp / 1000;
  return Number.isFinite(left) && left >= 0 ? Math.min(left, 24 * 3600) : null;
}

/** "About 4 min left", "Less than a minute left to upload"; null without an estimate. */
export function leftWords(sec: number | null | undefined, what = ""): string | null {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return null;
  const tail = what ? ` left ${what}` : " left";
  if (sec < 45) return `Less than a minute${tail}`;
  const m = Math.max(1, Math.round(sec / 60));
  if (m < 60) return `About ${m} min${tail}`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `About ${h} h${r ? ` ${r} min` : ""}${tail}`;
}

/** A run's clock: 0:42, 12:05, 1:02:09. */
export function clockWords(sec: number): string {
  const t = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export type JobTone = "busy" | "ready" | "done" | "stopped" | "idle";
/**
 * R1509: the short status a row in Your videos shows (beside an icon, never colour alone). The full words stay on the
 * job's own screen, so the list stays readable.
 */
export function jobBadge(j: { status: string; stage: string; executor?: string; heartbeatAt: string | Date | null; updatedAt: string | Date }, now = Date.now()): { label: string; tone: JobTone } {
  const s = screenFor(j, now);
  if (s === "processing") return { label: j.stage === "fetch" ? "Fetching" : "Processing", tone: "busy" };
  if (s === "stalled") return { label: j.status === "queued" ? "Not started" : "Stalled", tone: "idle" };
  if (s === "failed") return { label: "Stopped", tone: "stopped" };
  if (s === "cancelled") return { label: "Cancelled", tone: "idle" };
  if (s === "done") return { label: "Reviewed", tone: "done" };
  return j.status === "running" ? { label: "Making clips", tone: "busy" } : { label: "Ready to review", tone: "ready" };
}

/** "1 clip", "5 clips". */
export const clipCount = (n: number) => `${n} clip${n === 1 ? "" : "s"}`;
