import "server-only";
import type { ClipCandidate, ClipJob, GeneratedClip, Prisma } from "@prisma/client";
import { db } from "../db";
import { hasIntelligence } from "../intelligence/entitlements";
import { HttpError } from "../http";
import { mediaView, ownedMedia } from "../services";
import { canReachMedia, reachableMedia } from "../media/reach";
import { PREVIEW_TTL_S, previewUrl } from "../media/preview";
import { normalizeCues, type Cue } from "../captions/cues";
import { cleanWords, cuesFromWords, DEFAULT_SUBTITLE_RULES, findText, type Highlight, type Word } from "../captions/subtitle-engine";
import { logLearning } from "../intelligence/learning";
import { modelStates } from "../intelligence/model/predict";
import { fitMoment, fromHighlights, momentPrompt, momentWindows, nextMoment, parseMoments, rankCandidates, sweetSpot, textOf, widen, type PersonalHints, type ScoredCandidate } from "./candidates-core";
import { draftCopy } from "./copy-core";
import { DEFAULT_REFRAME, parseReframe, reframeOf, type ReframePlan } from "./reframe-core";
import { ACTIVE_JOBS_MAX, CANDIDATES_MAX, CLIP_MAX_SEC, CLIP_MIN_SEC, FETCH_STAGE, MAX_SOURCE_SEC, ASPECTS, aspectOf, isActive, nextState, parseSettings, phaseOf, settingsOf, sourceProblem, subtitleOf, type Aspect, type ClipCounts, type ClipSettings, type Executor, type JobEvent, type JobPhase, type RenderPhase, type SubtitlePlan } from "./settings-core";
import { cuesWithin } from "./executor-core";
import { nearestAspect, PART_MAX_SEC, PART_MIN_SEC, partName, PARTS_MAX, rangeProblem, splitProblem } from "./modes-core";
import { renderer } from "./tools";
import { enqueue } from "../queue";
import { storage } from "../storage";
import { restoreMedia, trashMedia } from "../storage/lifecycle";
import { binMedia, inLane, scrubbed } from "./render";
import { MEM_WAIT_NOTE } from "./render-core";
import { clipAllowance, clipLimitError, releaseClipMinutes, reserveClipMinutes } from "./allowance";
import { serverClipsOf, type ServerClips } from "./allowance-core";
import { FETCH_NO_WORKER, PROXY_WORDS, REFUSED_WORDS, YT_DAILY_MAX, YT_FREE_DAYS, YT_FREE_LINKS, YT_FREE_RUNS, freeLinksLine, freeRunsLine, parseSourceMeta, parseYouTubeUrl, type SourceMeta } from "./youtube-core";
import { entitlements } from "../billing/entitlements";
import { uploadRoom } from "../storage/quota";
import type { HostMode, WorkerState } from "./worker";

/**
 * R1321: the Shorts Clipper's stored side. A job is created from an owned Media, moves through the state machine in
 * settings-core.ts by events an executor reports, keeps its transcript and candidates, and turns approved candidates
 * into GeneratedClips the executor renders. Every read and write is scoped by ownerId; every change writes a ClipEvent.
 */

export type Actor = { id: string; role: string };

const json = (v: unknown) => JSON.stringify(v);
const parse = <T>(s: string | null | undefined, fallback: T): T => {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};
const isUnique = (e: unknown) => (e as { code?: string })?.code === "P2002";

async function event(jobId: string, ownerId: string, type: string, data?: unknown, clipId?: string | null, actorId?: string | null) {
  await db.clipEvent.create({ data: { jobId, clipId: clipId ?? null, ownerId, actorId: actorId ?? null, type, data: data === undefined ? null : json(data).slice(0, 4000) } });
}

/* ------------------------------------------------------------------ views */

export interface JobView {
  id: string;
  mediaId: string | null;
  status: string;
  stage: string;
  progress: number;
  executor: string;
  settings: ClipSettings;
  error: string | null;
  durationSec: number | null;
  language: string | null;
  heartbeatAt: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  /** R1361: the step the screen shows, from the job row and its clips' real render states. */
  phase: JobPhase;
  /** R1361: "none" = nothing renders on the server for this job: no ffmpeg here, or (R1366) serverClips.state is not "on". */
  renderer: "server" | "none";
  /** R1366: the owner's clip minutes as they apply to this job. */
  serverClips: ServerClips;
  /** R1366: where a server render runs, and whether the render worker is up. */
  renderHost: RenderHost;
  counts: ClipCounts;
  /** R1509: the source video's file name and thumbnail, for Your videos; null once the file is gone or out of reach. */
  source?: { filename: string; thumbnailUrl: string | null } | null;
  /** R1511: the YouTube video this job was made from (null = an upload). The job waits at stage "fetch" until it is stored. */
  youtube?: { url: string; videoId: string; title: string | null; channel: string | null } | null;
}

export type RenderHost = { mode: HostMode; worker: WorkerState };

export interface CandidateView extends Omit<ScoredCandidate, "source" | "kind"> {
  id: string;
  kind: string;
  source: string;
  status: string;
  clipId: string | null;
}

export interface ClipView {
  id: string;
  jobId: string;
  candidateId: string | null;
  start: number;
  end: number;
  title: string;
  hook: string | null;
  caption: string | null;
  hashtags: string | null;
  aspect: Aspect;
  /** R1590: the place in a Sequential Split or hand-set series (1 = Part 01); null for a moment the AI found. */
  seq: number | null;
  /** R1590: "original" = the part keeps the source's own frame. */
  frame: "original" | null;
  reframe: ReframePlan;
  subtitle: ClipSettings["subtitle"];
  renderStatus: "pending" | "rendering" | "rendered" | "failed";
  renderPhase: RenderPhase | null;
  /** 0..1, from ffmpeg's own progress. */
  renderProgress: number;
  /** R1361 cycle 4: a queued render that is held back, and why: "memory" = the server is short of free memory (the card reads "Waiting for server capacity"). */
  renderWaiting: "memory" | null;
  /** What auto-reframe did, one plain sentence. */
  reframeNote: string | null;
  /** Made by the pipeline (the top moments), not by an Approve click. */
  auto: boolean;
  /** The creator pressed Keep. */
  kept: boolean;
  media: ClipMediaView | null;
  candidate: ClipCandidateBrief | null;
  /** The words spoken inside [start, end]. */
  transcript: string;
  /** Subtitle lines for the clip, seconds from the clip start (the hand-edited ones when there are any). */
  cues: Cue[];
  /** True when `cues` are the creator's own lines, saved with the clip; false when they are the transcript's (R1366). */
  ownLines: boolean;
  renderError: string | null;
  renderedAt: string | null;
  mediaId: string | null;
  postId: string | null;
  /** R1323: the post made from this clip, when the detail was read with its posts (null = none, or not looked up). */
  post: ClipPostView | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface ClipMediaView {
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

export interface ClipCandidateBrief {
  id: string;
  kind: string;
  reason: string;
  score: number;
  rank: number;
  personal: number;
}

/** R1323: what the clip screen needs to know about the post a clip became. */
export interface ClipPostView {
  id: string;
  status: string;
  scheduledAt: string | null;
  publishedAt: string | null;
}

type JobRow = ClipJob & { _count?: { candidates: number; clips: number } };
type JobExtra = { counts?: Omit<ClipCounts, "candidates"> & { uploading?: number }; renderer?: "server" | "none"; serverClips: ServerClips; renderHost: RenderHost; sourceUploading?: boolean; source?: JobView["source"] };
const NO_CLIPS = { clips: 0, rendered: 0, rendering: 0, failed: 0, pending: 0, uploading: 0 };

const jobView = (j: JobRow, x: JobExtra): JobView => ({
  id: j.id,
  mediaId: j.mediaId,
  status: j.status,
  stage: j.stage,
  progress: j.progress,
  executor: j.executor,
  settings: parseSettings(j.settings),
  error: j.error,
  durationSec: j.durationSec,
  language: j.language,
  heartbeatAt: j.heartbeatAt?.toISOString() ?? null,
  createdAt: j.createdAt.toISOString(),
  updatedAt: j.updatedAt.toISOString(),
  completedAt: j.completedAt?.toISOString() ?? null,
  phase: phaseOf(j, x.counts ? { ...x.counts, rendering: x.counts.rendering - (x.counts.uploading ?? 0) } : NO_CLIPS, x.sourceUploading),
  renderer: x.renderer === "server" && x.serverClips.state === "on" ? "server" : "none",
  serverClips: x.serverClips,
  renderHost: x.renderHost,
  counts: (({ uploading: _u, ...c }) => ({ candidates: j._count?.candidates ?? 0, ...c }))({ ...NO_CLIPS, ...x.counts }),
  source: x.source ?? null,
  youtube: youtubeOf(j),
});

function youtubeOf(j: Pick<ClipJob, "sourceUrl" | "sourceMeta">): JobView["youtube"] {
  const m = j.sourceUrl ? parseSourceMeta(j.sourceMeta) : null;
  return m ? { url: j.sourceUrl!, videoId: m.videoId, title: m.title, channel: m.channel } : null;
}

/** R1511: before the video is stored, the list shows the YouTube title and YouTube's own public thumbnail. */
function linkSource(j: Pick<ClipJob, "mediaId" | "sourceUrl" | "sourceMeta">): JobView["source"] {
  const m = !j.mediaId && j.sourceUrl ? parseSourceMeta(j.sourceMeta) : null;
  return m ? { filename: m.title || "YouTube video", thumbnailUrl: `https://i.ytimg.com/vi/${m.videoId}/mqdefault.jpg` } : null;
}

/** Job views with their clips counted from real rows (one groupBy for every job in the list), the renderer and one allowance read. */
async function viewJobs(ownerId: string, rows: JobRow[]): Promise<JobView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const mediaIds = rows.map((r) => r.mediaId).filter((m): m is string => !!m);
  const [r, allowance, renderHost, groups, files] = await Promise.all([
    renderer(),
    clipAllowance(ownerId),
    import("./worker").then((w) => w.workerState()),
    db.generatedClip.groupBy({ by: ["jobId", "renderStatus", "renderPhase"], where: { ownerId, jobId: { in: ids }, status: { not: "discarded" }, deletedAt: null }, _count: { _all: true } }),
    // R1509: the same one read now also brings the file's name and thumbnail for the list (was: uploading ids only).
    mediaIds.length ? db.media.findMany({ where: { id: { in: mediaIds }, userId: ownerId }, select: { id: true, status: true, deletedAt: true, originalFilename: true, storageKey: true, thumbnailKey: true, mimeType: true, workspaceKey: true, uploadedById: true } }) : [],
  ]);
  const up = new Set(files.filter((m) => m.status === "uploading").map((m) => m.id));
  const shown = files.length ? await reachableMedia(ownerId, files.filter((m) => !m.deletedAt)).catch(() => []) : [];
  const sources = new Map(await Promise.all(shown.map(async (m) => [m.id, { filename: m.originalFilename, thumbnailUrl: m.thumbnailKey ? await previewUrl(m, "thumb").catch(() => null) : null }] as const)));
  const counts = new Map<string, typeof NO_CLIPS>();
  for (const g of groups) {
    const c = counts.get(g.jobId) ?? { ...NO_CLIPS };
    const n = g._count._all;
    c.clips += n;
    if (g.renderStatus === "rendered") c.rendered += n;
    else if (g.renderStatus === "rendering") (c.rendering += n), g.renderPhase === "uploading" && (c.uploading += n);
    else if (g.renderStatus === "failed") c.failed += n;
    else c.pending += n;
    counts.set(g.jobId, c);
  }
  return rows.map((j) =>
    jobView(j, { renderer: r, serverClips: serverClipsOf(allowance, { rendererOn: r === "server", job: j }), renderHost, sourceUploading: !!j.mediaId && up.has(j.mediaId), counts: counts.get(j.id) ?? { ...NO_CLIPS }, source: (j.mediaId && sources.get(j.mediaId)) || linkSource(j) }),
  );
}
const viewJob = async (ownerId: string, j: JobRow) => (await viewJobs(ownerId, [j]))[0];

const candidateView = (c: ClipCandidate & { clip?: { id: string } | null }): CandidateView => ({
  id: c.id,
  start: c.start,
  end: c.end,
  kind: c.kind,
  title: c.title,
  reason: c.reason,
  scores: parse(c.scores, { hook: 0, selfContained: 0, length: 0, density: 0, personal: 0.5, total: c.score }),
  score: c.score,
  rank: c.rank,
  source: c.source,
  status: c.status,
  clipId: c.clip?.id ?? null,
});

type ClipExtra = { media?: ClipMediaView | null; candidate?: ClipCandidateBrief | null; cues?: Cue[] | null };

export const clipSubtitle = (c: Pick<GeneratedClip, "subtitle" | "start" | "end">): SubtitlePlan => subtitleOf(parse(c.subtitle, {}), c.end - c.start);

/**
 * R1590: a clip's first draft of copy with only what the creator switched on: the post caption, the hashtags and (for
 * AI moments) the hook. The title always comes: it names the clip. A job from before R1590 has them all on.
 */
export function copyFor(s: ClipSettings, text: string, title: string | null | undefined) {
  const c = draftCopy(text, title, s.platforms);
  return { title: c.title, hook: s.mode === "ai" && s.enhance.hookDetection ? c.hook : null, caption: s.enhance.socialCaptions ? c.caption : null, hashtags: s.enhance.hashtags ? c.hashtags : null };
}
/** R1590: Smart reframing off is the whole picture over a soft blur, never a guessed crop. */
export const reframeFor = (s: ClipSettings) => json(s.enhance.reframe ? DEFAULT_REFRAME : { ...DEFAULT_REFRAME, mode: "pillarbox" });

export const clipView = (c: GeneratedClip, post: ClipPostView | null = null, x: ClipExtra = {}): ClipView => {
  const plan = clipSubtitle(c);
  const spoken = cuesWithin(x.cues ?? [], c);
  return {
  id: c.id,
  jobId: c.jobId,
  candidateId: c.candidateId,
  start: c.start,
  end: c.end,
  title: c.title,
  hook: c.hook,
  caption: c.caption,
  hashtags: c.hashtags,
  aspect: aspectOf(c.aspect),
  seq: c.seq ?? null,
  frame: c.frame === "original" ? "original" : null,
  reframe: parseReframe(c.reframe),
  subtitle: { style: plan.style, pos: plan.pos, burn: plan.burn },
  renderStatus: (["pending", "rendering", "rendered", "failed"].includes(c.renderStatus) ? c.renderStatus : "pending") as ClipView["renderStatus"],
  renderPhase: (c.renderPhase as RenderPhase | null) ?? null,
  renderProgress: Math.min(1, Math.max(0, c.renderProgress ?? 0)),
  renderWaiting: c.renderStatus === "pending" && c.renderPhase === "queued" && c.renderError === MEM_WAIT_NOTE ? "memory" : null,
  reframeNote: c.reframeNote ?? null,
  auto: !!c.auto,
  kept: c.status === "approved" || c.status === "published",
  media: x.media ?? null,
  candidate: x.candidate ?? null,
  transcript: spoken.map((q) => q.text).join(" "),
  cues: plan.cues ?? spoken,
  ownLines: !!plan.cues,
  renderError: c.renderError,
  renderedAt: c.renderedAt?.toISOString() ?? null,
  mediaId: c.mediaId,
  postId: c.postId,
  post,
  status: c.status,
  createdAt: c.createdAt.toISOString(),
  updatedAt: c.updatedAt.toISOString(),
  };
};

/**
 * R1387: the Clipper keeps direct signed links (its canvas reads them) that live MEDIA_PREVIEW_TTL_SEC; the view says
 * when, so a screen can refetch before (components/clipper/view-core.ts refreshAt).
 */
const SIGNED_TTL_MS = PREVIEW_TTL_S * 1000;

/** R1361: what a clip view carries besides its row: its render (fresh signed URLs), its moment and its words. */
async function clipExtras(ownerId: string, clips: GeneratedClip[], jobCues?: Map<string, Cue[]>): Promise<Map<string, ClipExtra>> {
  const out = new Map<string, ClipExtra>();
  if (!clips.length) return out;
  const mediaIds = [...new Set(clips.filter((c) => c.renderStatus === "rendered" && c.mediaId).map((c) => c.mediaId!))];
  const candIds = [...new Set(clips.map((c) => c.candidateId).filter((id): id is string => !!id))];
  const needCues = [...new Set(clips.map((c) => c.jobId))].filter((id) => !jobCues?.has(id));
  const [media, cands, transcripts] = await Promise.all([
    // R1373: a render made from a file in a workspace this person may not enter carries no file for them.
    mediaIds.length ? db.media.findMany({ where: { id: { in: mediaIds }, userId: ownerId, deletedAt: null } }).then((rows) => reachableMedia(ownerId, rows)) : [],
    candIds.length ? db.clipCandidate.findMany({ where: { id: { in: candIds }, ownerId }, select: { id: true, kind: true, reason: true, score: true, rank: true, scores: true } }) : [],
    needCues.length ? db.clipTranscript.findMany({ where: { jobId: { in: needCues }, ownerId }, select: { jobId: true, cues: true } }) : [],
  ]);
  const expires = new Date(Date.now() + SIGNED_TTL_MS).toISOString();
  const views = new Map(
    await Promise.all(
      media.map(async (m) => {
        const v = await mediaView(m, { signed: true });
        return [m.id, { id: m.id, url: v.url, thumbnailUrl: v.thumbnailUrl, mimeType: m.mimeType, size: m.size, duration: m.duration, width: m.width, height: m.height, filename: m.originalFilename, urlExpiresAt: expires }] as const;
      }),
    ),
  );
  const byCand = new Map(cands.map((c) => [c.id, { id: c.id, kind: c.kind, reason: c.reason, score: c.score, rank: c.rank, personal: Number(parse<{ personal?: number }>(c.scores, {}).personal ?? 0.5) }]));
  const cues = new Map(jobCues ?? []);
  for (const t of transcripts) cues.set(t.jobId, parse<Cue[]>(t.cues, []));
  for (const c of clips) out.set(c.id, { media: c.mediaId ? views.get(c.mediaId) ?? null : null, candidate: c.candidateId ? byCand.get(c.candidateId) ?? null : null, cues: cues.get(c.jobId) ?? [] });
  return out;
}

const postSummary = (p: { id: string; status: string; scheduledAt: Date | null; publishedAt: Date | null }): ClipPostView => ({ id: p.id, status: p.status, scheduledAt: p.scheduledAt?.toISOString() ?? null, publishedAt: p.publishedAt?.toISOString() ?? null });

/**
 * R1323: clips with the posts they became. Reading is also when a clip learns its post went out: the clip turns
 * `published`, gets a ClipEvent and one LearningEvent (`clip_published`, deduped), so the loop closes without a hook
 * in the publishing path. A post that was deleted leaves `post` null and the clip as it was.
 */
export async function clipsWithPosts(ownerId: string, clips: GeneratedClip[], jobCues?: Map<string, Cue[]>): Promise<ClipView[]> {
  const extras = await clipExtras(ownerId, clips, jobCues);
  const ids = clips.map((c) => c.postId).filter((id): id is string => !!id);
  if (!ids.length) return clips.map((c) => clipView(c, null, extras.get(c.id)));
  const posts = await db.post.findMany({ where: { id: { in: ids }, userId: ownerId }, select: { id: true, status: true, scheduledAt: true, publishedAt: true } });
  const byId = new Map(posts.map((p) => [p.id, postSummary(p)]));
  const out: ClipView[] = [];
  for (let c of clips) {
    const post = c.postId ? byId.get(c.postId) ?? null : null;
    if (post && (post.status === "published" || post.status === "partial") && c.status !== "published" && c.status !== "discarded") {
      const n = await db.generatedClip.updateMany({ where: { id: c.id, ownerId, status: c.status }, data: { status: "published" } });
      if (n.count) {
        await event(c.jobId, ownerId, "published", { postId: post.id, publishedAt: post.publishedAt }, c.id, null);
        await logLearning(ownerId, "clip_published", { subjectType: "clip", subjectId: c.id, dedupeKey: `clip_published:${c.id}`, data: { jobId: c.jobId, postId: post.id, start: c.start, end: c.end, candidateId: c.candidateId, length: Math.round((c.end - c.start) * 10) / 10 }, at: post.publishedAt ? new Date(post.publishedAt) : undefined }).catch(() => false);
        c = { ...c, status: "published" };
      }
    }
    out.push(clipView(c, post, extras.get(c.id)));
  }
  return out;
}

/** One clip, with everything a view carries. */
export async function fullClip(ownerId: string, id: string): Promise<ClipView> {
  return (await clipsWithPosts(ownerId, [await ownedClip(ownerId, id)]))[0];
}

/* ------------------------------------------------------------------ jobs */

const COUNT = { _count: { select: { candidates: true, clips: true } } } as const;

/**
 * R1476: a job the person deleted leaves Clipper history, unless it still has clips to show: the ones that were
 * published or have a post stay with their posts, so the video stays listed with only those.
 */
const SHOWN_JOB: Prisma.ClipJobWhereInput = { OR: [{ deletedAt: null }, { clips: { some: { deletedAt: null, status: { not: "discarded" } } } }] };

/** `deleted: true` also finds a job that left history (delete and restore need it). */
export async function ownedJob(ownerId: string, id: string, opts: { deleted?: boolean } = {}) {
  const j = await db.clipJob.findFirst({ where: { id, ownerId, ...(opts.deleted ? {} : SHOWN_JOB) }, include: COUNT });
  if (!j) throw new HttpError(404, "We couldn't find that clipper job.", "NO_JOB");
  return j;
}

export async function createJob(ownerId: string, input: { mediaId: string; clientKey?: string | null; settings?: unknown; executor?: Executor }, actor: Actor): Promise<{ job: JobView; created: boolean }> {
  const clientKey = input.clientKey?.trim() || null;
  if (clientKey) {
    const same = await db.clipJob.findUnique({ where: { ownerId_clientKey: { ownerId, clientKey } }, include: COUNT });
    if (same && same.mediaId !== input.mediaId) throw new HttpError(409, "That client key already names a job for another video.", "KEY_IN_USE");
    if (same?.deletedAt) throw new HttpError(409, "You deleted the Clipper video for this file. Restore it from Trash, or upload the video again.", "DELETED");
    if (same) return { job: await viewJob(ownerId, same), created: false };
  }
  const media = await ownedMedia(ownerId, input.mediaId);
  if (media.deletedAt) throw new HttpError(400, "That video is in the Trash. Restore it first.", "TRASHED");
  const problem = sourceProblem(media, settingsOf(input.settings).mode);
  if (problem) throw new HttpError(400, problem, "BAD_SOURCE");
  const active = await db.clipJob.count({ where: { ownerId, status: { in: ["queued", "running"] } } });
  if (active >= ACTIVE_JOBS_MAX) throw new HttpError(409, `You already have ${active} clipper ${active === 1 ? "job" : "jobs"} running. Let ${active === 1 ? "it" : "one"} finish or cancel ${active === 1 ? "it" : "one"} first.`, "TOO_MANY_JOBS");
  const settings = settingsOf(input.settings);
  try {
    const job = await db.clipJob.create({ data: { ownerId, mediaId: media.id, clientKey, settings: json(settings), executor: input.executor ?? "browser", durationSec: media.duration ?? null, language: settings.language || null }, include: COUNT });
    await event(job.id, ownerId, "created", { mediaId: media.id, settings, executor: job.executor }, null, actor.id);
    return { job: await viewJob(ownerId, job), created: true };
  } catch (e) {
    if (!isUnique(e) || !clientKey) throw e;
    const same = await db.clipJob.findUnique({ where: { ownerId_clientKey: { ownerId, clientKey } }, include: COUNT });
    if (!same) throw e;
    return { job: await viewJob(ownerId, same), created: false };
  }
}

/**
 * R1511: a job from a YouTube link. The link is read here (watch, youtu.be, shorts, live, embed, mobile), YouTube's
 * oEmbed says in about 200 ms whether the video exists and what it is called, and the job is made at stage "fetch"
 * with no video yet; the clip worker fetches and stores it (lib/clipper/youtube.ts), then the creator's tab listens to
 * it like an upload. The same video pasted again opens the job it already has (a fetch that stopped is tried again);
 * after a cancel or a delete it gets a new job. Up to YT_DAILY_MAX links a day, each one a server download.
 * R1512: a Free account gets YT_FREE_LINKS in YT_FREE_DAYS (freeFetchGuard): each fetch is paid proxy traffic.
 */
export async function createYouTubeJob(ownerId: string, input: { url: string; settings?: unknown; filed: SourceMeta["filed"] }, actor: Actor): Promise<{ job: JobView; created: boolean; retried?: boolean }> {
  const link = parseYouTubeUrl(input.url);
  if (!link.ok) throw new HttpError(400, link.error, "BAD_LINK");
  const yt = await import("./youtube");
  if ((await yt.fetcher()) === "none") throw new HttpError(503, NO_FETCHER, "NO_FETCHER");
  const clientKey = `yt:${link.id}`;
  const same = await db.clipJob.findUnique({ where: { ownerId_clientKey: { ownerId, clientKey } }, include: COUNT });
  if (same && !same.deletedAt && same.status !== "cancelled") {
    if (same.status === "failed" && same.stage === FETCH_STAGE) return { job: await moveJob(ownerId, same.id, "retry", actor), created: false, retried: true };
    return { job: await viewJob(ownerId, same), created: false };
  }
  // A cancelled or deleted job keeps its history and its clips; the key moves off it, so this paste makes a new job.
  if (same) await db.clipJob.updateMany({ where: { id: same.id, ownerId, clientKey }, data: { clientKey: `${clientKey}:${same.id}` } });
  const active = await db.clipJob.count({ where: { ownerId, status: { in: ["queued", "running"] } } });
  if (active >= ACTIVE_JOBS_MAX) throw new HttpError(409, `You already have ${active} clipper ${active === 1 ? "job" : "jobs"} running. Let ${active === 1 ? "it" : "one"} finish or cancel ${active === 1 ? "it" : "one"} first.`, "TOO_MANY_JOBS");
  const today = await db.clipJob.count({ where: { ownerId, sourceUrl: { not: null }, createdAt: { gte: new Date(Date.now() - DAY_MS) } } });
  if (today >= YT_DAILY_MAX) throw new HttpError(429, `You've pasted ${YT_DAILY_MAX} YouTube links in the last 24 hours, the most for now. Try again tomorrow, or upload the file.`, "YT_DAILY");
  await freeFetchGuard(ownerId, true);
  if ((await uploadRoom(ownerId)) < NO_ROOM_BYTES) throw new HttpError(413, "There's no room left for another video on your plan. Free some space or upgrade, then paste the link again.", "NO_ROOM");
  const found = await yt.oembed(link.url);
  if (!found.found) throw new HttpError(400, "That video is unavailable on YouTube: removed, or never there. Check the link.", "NO_VIDEO");
  const settings = settingsOf(input.settings);
  const meta: SourceMeta = { provider: "youtube", videoId: link.id, title: found.title, channel: found.channel, filed: input.filed };
  let job: JobRow;
  try {
    job = await db.clipJob.create({ data: { ownerId, mediaId: null, clientKey, status: "queued", stage: FETCH_STAGE, settings: json(settings), executor: "browser", sourceUrl: link.url, sourceMeta: json(meta), language: settings.language || null }, include: COUNT });
  } catch (e) {
    if (!isUnique(e)) throw e;
    const again = await db.clipJob.findUnique({ where: { ownerId_clientKey: { ownerId, clientKey } }, include: COUNT });
    if (!again) throw e;
    return { job: await viewJob(ownerId, again), created: false };
  }
  await event(job.id, ownerId, "created", { source: "youtube", videoId: link.id, settings }, null, actor.id);
  if (!(await yt.dispatchFetch(job.id).catch(() => false))) console.warn("[clip-fetch] could not hand out", job.id, "(the sweep tries again)");
  return { job: await viewJob(ownerId, job), created: true };
}

const DAY_MS = 24 * 3600_000;

/** Fetches that stopped on our side (the proxy, no worker, YouTube refusing our address): the creator got nothing. */
const OUR_SIDE = [PROXY_WORDS, FETCH_NO_WORKER, REFUSED_WORDS];

/**
 * R1512: the Free plan's YouTube links. A new link counts against YT_FREE_LINKS (cancelled and deleted jobs too, so
 * delete-and-paste is no way round it; a fetch that stopped on our side does not count), and every fetch run, a
 * retry included, against YT_FREE_RUNS, since each is another download through the paid proxy. Judged by the plan
 * (planSlug "free"), so a paid or gifted plan saved without clip minutes is never capped.
 */
async function freeFetchGuard(ownerId: string, newLink: boolean): Promise<void> {
  if ((await entitlements(ownerId)).planSlug !== "free") return;
  const since = new Date(Date.now() - YT_FREE_DAYS * DAY_MS);
  const over = (line: string) => new HttpError(402, line, "YT_FREE", { feature: "clips", upgrade: "/billing" });
  if (newLink) {
    const links = await db.clipJob.count({ where: { ownerId, sourceUrl: { not: null }, createdAt: { gte: since }, NOT: { status: "failed", error: { in: OUR_SIDE } } } });
    if (links >= YT_FREE_LINKS) throw over(freeLinksLine());
  }
  // Runs through the account's own link jobs (ClipEvent is indexed by job); a job is only ever hard-deleted with the account.
  const jobs = await db.clipJob.findMany({ where: { ownerId, sourceUrl: { not: null } }, select: { id: true }, orderBy: { createdAt: "desc" }, take: 200 });
  if (!jobs.length) return;
  const ids = jobs.map((x) => x.id);
  const [runs, ours, requeued] = await Promise.all([
    db.clipEvent.count({ where: { jobId: { in: ids }, type: "fetch", at: { gte: since } } }),
    // A run that stopped on our side gave the creator nothing, so it is not theirs to count: the proxy, no worker,
    // YouTube refusing us, or a worker that went away mid-fetch (a deploy, a crash; the sweep gave up on it).
    db.clipEvent.count({ where: { jobId: { in: ids }, type: "fetch_failed", at: { gte: since }, OR: [...OUR_SIDE.map((w) => ({ data: { contains: w } })), { data: { contains: '"reason":"no heartbeat"' } }] } }),
    // A sweep requeue (the worker went away) makes a second claim for the same paste.
    db.clipEvent.count({ where: { jobId: { in: ids }, type: "fetch_requeued", at: { gte: since } } }),
  ]);
  if (runs - ours - requeued >= YT_FREE_RUNS) throw over(freeRunsLine());
}
/** Less room than this and no video fits: said before anything is fetched. */
const NO_ROOM_BYTES = 10 * 1024 * 1024;
/** A creator's own retries of one fetch in a day (each one asks YouTube again, maybe downloads again). */
const FETCH_RETRIES_PER_DAY = 6;
const NO_FETCHER = "Fetching from YouTube isn't available on this server right now. Download the video and upload the file instead.";

export async function listJobs(ownerId: string, opts: { limit?: number; status?: string } = {}): Promise<JobView[]> {
  const take = Math.min(100, Math.max(1, Math.floor(opts.limit ?? 20) || 20));
  const rows = await db.clipJob.findMany({ where: { ownerId, ...SHOWN_JOB, ...(opts.status ? { status: opts.status } : {}) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take, include: COUNT });
  return viewJobs(ownerId, rows);
}

export interface JobDetail {
  job: JobView;
  /** The same as job.serverClips and job.renderHost. */
  serverClips: ServerClips;
  renderHost: RenderHost;
  media: Awaited<ReturnType<typeof mediaView>> | null;
  transcript: { engine: string; language: string; wordCount: number; cues: Cue[] } | null;
  candidates: CandidateView[];
  clips: ClipView[];
}

/** One job with everything the screen needs. Cues (up to 6000 lines) come only with `transcript: true`; polling goes without. */
export async function jobDetail(ownerId: string, id: string, opts: { transcript?: boolean } = {}): Promise<JobDetail> {
  const j = await ownedJob(ownerId, id);
  const [media, transcript, candidates, clips] = await Promise.all([
    j.mediaId ? db.media.findFirst({ where: { id: j.mediaId, userId: ownerId } }).then(async (m) => (m && (await canReachMedia(ownerId, m)) ? mediaView(m, { signed: true }) : null)) : null,
    db.clipTranscript.findUnique({ where: { jobId: j.id }, select: { engine: true, language: true, wordCount: true, cues: true } }),
    db.clipCandidate.findMany({ where: { jobId: j.id, ownerId }, orderBy: [{ rank: "asc" }, { start: "asc" }], take: 50, include: { clip: { select: { id: true } } } }),
    // R1590: a series lists in its own order (Part 01 first, hand-set clips as the creator ordered them), all of it.
    db.generatedClip.findMany({ where: { jobId: j.id, ownerId, status: { not: "discarded" }, deletedAt: null }, orderBy: [{ seq: { sort: "asc", nulls: "last" } }, { start: "asc" }, { id: "asc" }], take: PARTS_MAX + 30 }),
  ]);
  const cues = transcript ? parse<Cue[]>(transcript.cues, []) : [];
  const job = await viewJob(ownerId, j);
  return {
    job,
    serverClips: job.serverClips,
    renderHost: job.renderHost,
    media,
    transcript: transcript ? { engine: transcript.engine, language: transcript.language, wordCount: transcript.wordCount, cues: opts.transcript ? cues : [] } : null,
    candidates: candidates.map(candidateView),
    clips: await clipsWithPosts(ownerId, clips, new Map([[j.id, cues]])),
  };
}

/** Move the job by an event; an event the state machine refuses is a 409 that names where the job is. */
export async function moveJob(ownerId: string, id: string, ev: JobEvent, actor: Actor | null, extra: Prisma.ClipJobUpdateInput = {}): Promise<JobView> {
  const j = await ownedJob(ownerId, id);
  const next = nextState(j, ev);
  if (!next) throw new HttpError(409, `This job is ${j.status} at the ${j.stage} stage; "${ev}" does not apply here.`, "BAD_TRANSITION");
  if (j.deletedAt && (ev === "start" || ev === "retry")) throw new HttpError(409, "You deleted this video. Restore it from Trash first.", "DELETED");
  const refetch = ev === "retry" && j.stage === FETCH_STAGE;
  if (refetch) {
    // R1511: a stopped fetch goes back in line with a fresh set of attempts, while a server can fetch and not too often.
    if ((await (await import("./youtube")).fetcher()) === "none") throw new HttpError(503, NO_FETCHER, "NO_FETCHER");
    await freeFetchGuard(ownerId, false);
    const runs = await db.clipEvent.count({ where: { jobId: j.id, type: "fetch", at: { gte: new Date(Date.now() - DAY_MS) } } });
    if (runs >= FETCH_RETRIES_PER_DAY) throw new HttpError(429, `This video was tried ${runs} times today. Try again tomorrow, or download it and upload the file.`, "FETCH_RETRIES");
    // A retry puts the job back among the running ones, so the same cap as a new job applies.
    const active = await db.clipJob.count({ where: { ownerId, status: { in: ["queued", "running"] } } });
    if (active >= ACTIVE_JOBS_MAX) throw new HttpError(409, `You already have ${active} clipper ${active === 1 ? "job" : "jobs"} running. Let ${active === 1 ? "it" : "one"} finish or cancel ${active === 1 ? "it" : "one"} first.`, "TOO_MANY_JOBS");
    // A fresh set of attempts without resetting the counter (each claim's number stays unique, so a stuck old run
    // can never match a new claim): the sweep counts from retryBase.
    const meta = parseSourceMeta(j.sourceMeta);
    if (meta) extra = { ...extra, sourceMeta: JSON.stringify({ ...meta, retryBase: j.fetchAttempts }) };
  }
  const now = new Date();
  if (ev === "start" && j.status === "running") {
    // Already running (a second tab, a retry of the same call): only the heartbeat and the executor move.
    await db.clipJob.updateMany({ where: { id: j.id, ownerId, status: "running" }, data: { heartbeatAt: now, ...extra } });
    return await viewJob(ownerId, await ownedJob(ownerId, id));
  }
  const n = await db.clipJob.updateMany({
    where: { id: j.id, ownerId, status: j.status, stage: j.stage },
    data: { status: next.status, stage: next.stage, heartbeatAt: now, ...(ev === "start" || ev === "retry" ? { error: null, progress: 0 } : {}), ...(next.stage === "done" || next.status === "cancelled" ? { completedAt: now } : {}), ...extra },
  });
  if (!n.count) throw new HttpError(409, "The job just changed under you. Refresh to see where it is.", "CONFLICT");
  await event(j.id, ownerId, ev, { from: { status: j.status, stage: j.stage }, to: next }, null, actor?.id ?? null);
  if (refetch && !(await (await import("./youtube")).dispatchFetch(j.id, "retry").catch(() => false))) console.warn("[clip-fetch] could not hand out", j.id, "(the sweep tries again)");
  return await viewJob(ownerId, await ownedJob(ownerId, id));
}

export async function heartbeat(ownerId: string, id: string, progress: number, executor?: Executor): Promise<JobView> {
  const j = await ownedJob(ownerId, id);
  if (!isActive(j.status)) throw new HttpError(409, `This job is ${j.status}; nothing is running.`, "NOT_RUNNING");
  if (j.stage === FETCH_STAGE) throw new HttpError(409, "The server is fetching this video; there is nothing for a tab to report yet.", "FETCHING");
  const p = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  await db.clipJob.updateMany({ where: { id: j.id, ownerId }, data: { progress: p, heartbeatAt: new Date(), ...(executor ? { executor } : {}) } });
  return await viewJob(ownerId, await ownedJob(ownerId, id));
}

export async function failJob(ownerId: string, id: string, error: string, actor: Actor | null) {
  return moveJob(ownerId, id, "fail", actor, { error: error.slice(0, 300) });
}

/* ------------------------------------------------------------------ transcript */

export const TRANSCRIPT_MAX = { words: 40_000, cues: 6_000 } as const;

/** The executor's transcript: words cleaned and cues rebuilt (or taken as sent) with the shared rules, stored once. */
export async function saveTranscript(ownerId: string, id: string, input: { words: unknown; cues?: unknown; language?: string; engine?: string; durationSec?: number | null }, actor: Actor | null): Promise<{ job: JobView; wordCount: number; cues: number }> {
  const j = await ownedJob(ownerId, id);
  if (j.status !== "running" || j.stage !== "transcribe") throw new HttpError(409, `This job is ${j.status} at the ${j.stage} stage; it is not waiting for a transcript.`, "BAD_TRANSITION");
  const reported = input.durationSec && input.durationSec > 0 ? Math.min(input.durationSec, MAX_SOURCE_SEC) : null;
  const duration = reported ?? j.durationSec ?? MAX_SOURCE_SEC;
  const words = cleanWords(input.words, 0, duration).slice(0, TRANSCRIPT_MAX.words);
  if (words.length < 3) throw new HttpError(400, "The transcript is empty. The video may have no speech, or the audio did not come through.", "EMPTY_TRANSCRIPT");
  const cues = (Array.isArray(input.cues) && input.cues.length ? normalizeCues(input.cues as { start: unknown; end: unknown; text: unknown }[], duration) : cuesFromWords(words, DEFAULT_SUBTITLE_RULES)).slice(0, TRANSCRIPT_MAX.cues);
  const language = (input.language ?? "").trim().slice(0, 12);
  const engine = (input.engine ?? "unknown").trim().slice(0, 24) || "unknown";
  // The transcript and the stage move land together, guarded by the stage: a second "transcribed" racing the first
  // cannot overwrite a transcript detection is already reading.
  const next = nextState(j, "transcribed")!;
  await db.$transaction(async (tx) => {
    const n = await tx.clipJob.updateMany({
      where: { id: j.id, ownerId, status: "running", stage: "transcribe" },
      data: { status: next.status, stage: next.stage, heartbeatAt: new Date(), progress: 0, language: language || j.language, ...(reported ? { durationSec: reported } : {}) },
    });
    if (!n.count) throw new HttpError(409, "The job just changed under you. Refresh to see where it is.", "CONFLICT");
    await tx.clipTranscript.upsert({
      where: { jobId: j.id },
      create: { jobId: j.id, ownerId, engine, language, words: json(words), cues: json(cues), wordCount: words.length },
      update: { engine, language, words: json(words), cues: json(cues), wordCount: words.length },
    });
  });
  await event(j.id, ownerId, "transcribed", { from: { status: j.status, stage: j.stage }, to: next, words: words.length, cues: cues.length, engine }, null, actor?.id ?? null);
  return { job: await viewJob(ownerId, await ownedJob(ownerId, id)), wordCount: words.length, cues: cues.length };
}

async function transcriptOf(ownerId: string, jobId: string): Promise<{ words: Word[]; cues: Cue[] }> {
  const t = await db.clipTranscript.findFirst({ where: { jobId, ownerId } });
  if (!t) throw new HttpError(409, "This job has no transcript yet.", "NO_TRANSCRIPT");
  return { words: parse<Word[]>(t.words, []), cues: parse<Cue[]>(t.cues, []) };
}

/* ------------------------------------------------------------------ detection */

/** What the creator's own history says about hooks and short videos, on the platforms this job is for. */
export async function hintsFor(ownerId: string, platforms: readonly string[]): Promise<PersonalHints> {
  // R1334: the personal part of the score is a paid capability; without it every candidate scores neutral (0.5), which
  // is what `personalScore` does with null hints, and the reason line never says "what works for you".
  if (!(await hasIntelligence(ownerId, "personalized_clip_ranking_enabled").catch(() => false))) return { hookLiftPct: null, shortVideoLiftPct: null };
  const states = await modelStates(ownerId).catch(() => []);
  const pick = (trait: string) => {
    const mine = states.filter((s) => platforms.includes(s.platform) && (s.level === "personal" || s.level === "blended"));
    const l = mine.flatMap((s) => s.lifts).find((x) => x.trait === trait);
    return l ? l.liftPct : null;
  };
  return { hookLiftPct: pick("hasHook"), shortVideoLiftPct: pick("shortVideo") };
}

/** Asks a model for a JSON answer (lib/ai/creative gemini in the app, injected in tests). Null = no AI available. */
export type AskJson = (system: string, prompt: string) => Promise<unknown>;

/**
 * Without a model: windows that start at a line start and run to the last line end inside the sweet spot, every
 * few lines, so the creator always gets ranked moments to pick from. Scored exactly like the model's picks.
 */
export const RULE_WINDOWS_MAX = 60;
/**
 * The fallback detector (no AI answer): runs of whole sentences that end where the talk turns, never fixed-length
 * slices (candidates-core momentWindows). A long source gives many; they are sampled evenly down to RULE_WINDOWS_MAX
 * so every part of the video stays in the running. Fewer good moments means fewer, or none.
 */
export function ruleWindows(cues: Cue[], settings: ClipSettings): Highlight[] {
  return momentWindows(cues, settings, RULE_WINDOWS_MAX);
}

export interface DetectResult {
  job: JobView;
  candidates: CandidateView[];
  detector: "ai" | "rules";
}

/** Runs detection over the stored transcript, replaces the job's suggested AI candidates, moves the job to review. */
export async function detect(ownerId: string, id: string, opts: { ask: AskJson | null; actor: Actor | null; note?: Record<string, unknown> | null }): Promise<DetectResult> {
  const j = await ownedJob(ownerId, id);
  if (j.status !== "running" || j.stage !== "detect") throw new HttpError(409, `This job is ${j.status} at the ${j.stage} stage; it is not waiting for detection.`, "BAD_TRANSITION");
  const settings = parseSettings(j.settings);
  if (settings.mode !== "ai") throw new HttpError(409, "This video is split by your own points, so there are no moments to detect.", "BAD_MODE");
  const { words, cues } = await transcriptOf(ownerId, j.id);
  const duration = j.durationSec ?? (cues.length ? cues[cues.length - 1].end : 0);
  const rules = { ...DEFAULT_SUBTITLE_RULES, highlights: { count: Math.min(12, settings.target + 3), minSec: settings.minSec, maxSec: settings.maxSec } };
  let detector: DetectResult["detector"] = "rules";
  let highlights: Highlight[] = [];
  if (opts.ask) {
    const { system, prompt } = momentPrompt(cues, rules.highlights);
    const out = await opts.ask(system, prompt).catch(() => null);
    if (out) {
      highlights = parseMoments(out, cues, duration, rules.highlights);
      detector = "ai";
    }
  }
  if (!highlights.length) {
    highlights = ruleWindows(cues, settings);
    detector = "rules";
  }
  const hints = await hintsFor(ownerId, settings.platforms);
  const ranked = rankCandidates(fromHighlights(highlights), { cues, words, settings, hints, duration });
  // R1361: with a renderer on this server the top `target` moments become clips that render on their own (fewer good
  // moments means fewer clips, never padding), and the job waits in the render stage until each has settled.
  // R1366: and only while the owner's plan covers this video's minutes (booked here, once per job); otherwise the job
  // goes to review as with rendering off, and the event says why.
  let server = ranked.length > 0 && (await renderer()) === "server";
  let booked = 0;
  let skipped: "plan" | "quota" | null = null;
  if (server) {
    const r = await reserveClipMinutes(ownerId, j.id);
    if (r.ok) booked = r.booked ? r.minutes : 0;
    else (server = false), (skipped = r.state);
  }
  const top = new Set(server ? ranked.slice(0, settings.target) : []);
  // The stage flips inside the same transaction as the candidate writes: a cancel or a second detect that landed
  // while the model was thinking makes the whole write roll back (409), never half a candidate set.
  const next = nextState(j, server ? "render" : "detected")!;
  const autoIds: string[] = [];
  const write = db.$transaction(async (tx) => {
    const now = new Date();
    const n = await tx.clipJob.updateMany({ where: { id: j.id, ownerId, status: "running", stage: "detect" }, data: { status: next.status, stage: next.stage, progress: server ? 0 : 1, heartbeatAt: now } });
    if (!n.count) throw new HttpError(409, "The job just changed under you. Refresh to see where it is.", "CONFLICT");
    await tx.clipCandidate.deleteMany({ where: { jobId: j.id, ownerId, source: "ai", status: "suggested", clip: { is: null } } });
    for (const c of ranked) {
      const row = await tx.clipCandidate.create({ data: { jobId: j.id, ownerId, start: c.start, end: c.end, kind: c.kind, title: c.title, reason: c.reason, scores: json(c.scores), score: c.score, rank: c.rank, source: "ai" } });
      if (!top.has(c)) continue;
      const copy = copyFor(settings, textOf(words, c), c.title);
      const clip = await tx.generatedClip.create({
        data: { jobId: j.id, ownerId, candidateId: row.id, start: c.start, end: c.end, title: copy.title, hook: copy.hook, caption: copy.caption, hashtags: copy.hashtags, reframe: reframeFor(settings), subtitle: json(settings.subtitle), aspect: settings.aspect, status: "draft", auto: true, renderPhase: "queued", renderHeartbeatAt: now },
      });
      autoIds.push(clip.id);
    }
  });
  await write.catch(async (e) => {
    if (booked) await releaseClipMinutes(ownerId, j.id).catch(() => false);
    throw e;
  });
  if (booked) await event(j.id, ownerId, "minutes_booked", { minutes: booked }, null, null);
  if (skipped) await event(j.id, ownerId, "render_skipped", { reason: skipped }, null, opts.actor?.id ?? null);
  // R1508: the window and what it found, so a job with fewer clips than asked for says why in its own history.
  const lengths = ranked.map((c) => Math.round((c.end - c.start) * 10) / 10);
  await event(j.id, ownerId, server ? "render" : "detected", { detector, candidates: ranked.length, clips: autoIds.length, target: settings.target, window: [settings.minSec, settings.maxSec], lengths, hints, from: { status: j.status, stage: j.stage }, to: next, ...(opts.note ?? {}) }, null, opts.actor?.id ?? null);
  for (const clipId of autoIds) await dispatchRender(clipId);
  const job = await viewJob(ownerId, await ownedJob(ownerId, id));
  const rows = await db.clipCandidate.findMany({ where: { jobId: j.id, ownerId }, orderBy: [{ rank: "asc" }, { start: "asc" }], take: 50, include: { clip: { select: { id: true } } } });
  return { job, candidates: rows.map(candidateView), detector };
}

/** The creator's own words -> ranges from the transcript, scored and added as "text" candidates. */
/** Candidates a job may hold in all (AI, text and manual together). */
export const CANDIDATES_PER_JOB_MAX = CANDIDATES_MAX * 5;

export async function addTextCandidates(ownerId: string, id: string, query: string, actor: Actor): Promise<{ added: CandidateView[]; missing: string[] }> {
  const j = await ownedJob(ownerId, id);
  if (j.status !== "ready") throw new HttpError(409, "Finish detection first, then cut by text.", "BAD_TRANSITION");
  const settings = parseSettings(j.settings);
  const { words, cues } = await transcriptOf(ownerId, j.id);
  const { ranges, missing } = findText(words, query.slice(0, 500), DEFAULT_SUBTITLE_RULES, j.durationSec ?? Infinity);
  const have = await db.clipCandidate.findMany({ where: { jobId: j.id, ownerId }, select: { start: true, end: true, source: true }, take: CANDIDATES_PER_JOB_MAX });
  const existing = have.length;
  if (existing >= CANDIDATES_PER_JOB_MAX) throw new HttpError(409, `This job already has ${existing} moments. Reject some before adding more.`, "TOO_MANY_CANDIDATES");
  // A phrase is a second or two wide; grow each hit to whole lines and (R1508) to the job's own clip window, phrase
  // first, so a moment found by text is a Short like the detected ones. A pick a creator sets by hand stays 8 to 90 s.
  const widened = ranges.map((r) => ({ ...widen(r, cues, settings.minSec, settings.maxSec, j.durationSec ?? Infinity), source: "text" as const, hit: r }));
  // The same phrase searched twice adds nothing; a moment the AI also picked is still added (the creator asked for
  // it by name), unless the ranges are all but identical.
  const share = (a: { start: number; end: number }, b: { start: number; end: number }) => (Math.min(a.end, b.end) - Math.max(a.start, b.start)) / Math.max(0.01, Math.min(a.end - a.start, b.end - b.start));
  const same = (a: { start: number; end: number }, b: { start: number; end: number }) => (Math.min(a.end, b.end) - Math.max(a.start, b.start)) / Math.max(0.01, Math.max(a.end, b.end) - Math.min(a.start, b.start));
  const fresh = widened.filter((r) => !have.some((h) => (h.source === "text" ? share(h, r) > 0.5 : same(h, r) > 0.9)));
  // R1508: ranking refits each range to the clip window. A refit that slid off the phrase asked for is not that
  // moment, so that phrase keeps its own widened range (whole lines, inside the window) as it was found.
  const ctx = { cues, words, settings, hints: await hintsFor(ownerId, settings.platforms), duration: j.durationSec ?? undefined };
  const holds = (c: { start: number; end: number }, h: { start: number; end: number }) => c.start <= h.start + 0.05 && c.end >= h.end - 0.05;
  const refit = rankCandidates(fresh, ctx).filter((c) => fresh.some((w) => holds(c, w.hit)));
  const lost = fresh.filter((w) => !refit.some((c) => holds(c, w.hit))).map((w) => ({ start: w.start, end: w.end, source: "manual" as const }));
  const ranked = [...refit, ...(lost.length ? rankCandidates(lost, ctx) : [])].sort((a, b) => b.score - a.score || a.start - b.start).slice(0, CANDIDATES_PER_JOB_MAX - existing);
  const added: CandidateView[] = [];
  for (const [i, c] of ranked.entries()) {
    const row = await db.clipCandidate.create({ data: { jobId: j.id, ownerId, start: c.start, end: c.end, kind: "text", title: c.title, reason: c.reason, scores: json(c.scores), score: c.score, rank: existing + i + 1, source: "text" } });
    added.push(candidateView(row));
  }
  await event(j.id, ownerId, "text_search", { query: query.slice(0, 200), added: added.length, missing }, null, actor.id);
  return { added, missing };
}

/* ------------------------------------------------------------------ clips */

async function ownedCandidate(ownerId: string, id: string) {
  const c = await db.clipCandidate.findFirst({ where: { id, ownerId }, include: { clip: { select: { id: true } }, job: true } });
  if (!c) throw new HttpError(404, "We couldn't find that moment.", "NO_CANDIDATE");
  return c;
}

/** R1476: a clip the person deleted (its file in Trash) reads as gone, unless `deleted: true`. */
export async function ownedClip(ownerId: string, id: string, opts: { deleted?: boolean } = {}) {
  const c = await db.generatedClip.findFirst({ where: { id, ownerId, ...(opts.deleted ? {} : { deletedAt: null }) } });
  if (!c) throw new HttpError(404, "We couldn't find that clip.", "NO_CLIP");
  return c;
}

/** Approve a moment: it becomes a clip with a first draft of copy. Approving twice returns the same clip. */
export async function approveCandidate(ownerId: string, candidateId: string, actor: Actor, opts: { keep?: boolean } = {}): Promise<{ clip: ClipView; created: boolean }> {
  const c = await ownedCandidate(ownerId, candidateId);
  if (c.clip) {
    // R1361: Keep on a moment the pipeline already made into a clip: it is kept, and rendered if it is not yet.
    const row = await ownedClip(ownerId, c.clip.id, { deleted: true });
    if (row.deletedAt) throw new HttpError(409, "This clip is in Trash. Restore it first.", "DELETED");
    if (row.status === "draft") {
      await db.generatedClip.updateMany({ where: { id: row.id, ownerId, status: "draft" }, data: { status: "approved" } });
      await db.clipCandidate.updateMany({ where: { id: c.id, ownerId }, data: { status: "approved" } });
      await event(c.jobId, ownerId, "kept", { candidateId: c.id }, row.id, actor.id);
    }
    if (row.status !== "discarded") await renderIfNeeded(row);
    return { clip: await fullClip(ownerId, row.id), created: false };
  }
  if (c.job.status === "cancelled") throw new HttpError(409, "This job was cancelled.", "CANCELLED");
  const settings = parseSettings(c.job.settings);
  const { words } = await transcriptOf(ownerId, c.jobId);
  const copy = copyFor(settings, textOf(words, c), c.title);
  try {
    const clip = await db.$transaction(async (tx) => {
      const row = await tx.generatedClip.create({
        data: { jobId: c.jobId, ownerId, candidateId: c.id, start: c.start, end: c.end, title: copy.title, hook: copy.hook, caption: copy.caption, hashtags: copy.hashtags, reframe: reframeFor(settings), subtitle: json(settings.subtitle), aspect: settings.aspect, status: opts.keep === false ? "draft" : "approved" },
      });
      if (opts.keep !== false) await tx.clipCandidate.updateMany({ where: { id: c.id, ownerId }, data: { status: "approved" } });
      return row;
    });
    await event(c.jobId, ownerId, opts.keep === false ? "preview" : "approved", { candidateId: c.id, start: c.start, end: c.end }, clip.id, actor.id);
    await renderIfNeeded(clip);
    return { clip: await fullClip(ownerId, clip.id), created: true };
  } catch (e) {
    if (!isUnique(e)) throw e;
    const again = await db.generatedClip.findFirst({ where: { candidateId: c.id, ownerId } });
    if (!again) throw e;
    return { clip: await fullClip(ownerId, again.id), created: false };
  }
}

export async function rejectCandidate(ownerId: string, candidateId: string, actor: Actor): Promise<CandidateView> {
  const c = await ownedCandidate(ownerId, candidateId);
  // R1361: rejecting a moment discards its clip (a clip with a post keeps the HAS_POST rule). R1476: a rendered one
  // goes to Trash with its file, like Delete.
  if (c.clip) await discardClip(ownerId, c.clip.id, actor);
  await db.clipCandidate.updateMany({ where: { id: c.id, ownerId }, data: { status: "rejected" } });
  await event(c.jobId, ownerId, "rejected", { candidateId: c.id }, null, actor.id);
  return candidateView({ ...c, status: "rejected" });
}

/** R1361: "Make a preview": the moment is rendered as a clip without being kept. */
export async function renderCandidate(ownerId: string, candidateId: string, actor: Actor): Promise<{ clip: ClipView; created: boolean }> {
  const c = await ownedCandidate(ownerId, candidateId);
  if ((await renderer()) === "none") throw noRenderer();
  await mayRender(ownerId, c.jobId);
  if (c.clip) return { clip: await requestRender(ownerId, c.clip.id, actor), created: false };
  return approveCandidate(ownerId, candidateId, actor, { keep: false });
}

const within = (j: { durationSec: number | null }, r: { start: number; end: number }, part = false) => {
  if (!Number.isFinite(r.start) || !Number.isFinite(r.end) || r.start < 0 || r.end <= r.start) throw new HttpError(400, "The clip needs a start before its end, both inside the video.", "BAD_RANGE");
  if (j.durationSec && r.end > j.durationSec + 0.5) throw new HttpError(400, "The clip runs past the end of the video.", "BAD_RANGE");
  const d = r.end - r.start;
  // R1590: a part of a series (Sequential Split, Manual Clipping) runs 5 s to 10 min; an AI moment keeps 8 to 90 s.
  if (part) {
    if (d < PART_MIN_SEC - 0.01 || d > PART_MAX_SEC + 0.01) throw new HttpError(400, `A part is ${PART_MIN_SEC} seconds to ${PART_MAX_SEC / 60} minutes long.`, "BAD_LENGTH");
    return;
  }
  if (d < CLIP_MIN_SEC || d > CLIP_MAX_SEC) throw new HttpError(400, `A clip is ${CLIP_MIN_SEC} to ${CLIP_MAX_SEC} seconds long.`, "BAD_LENGTH");
};

/** A clip from a range the creator set by hand (a manual candidate is recorded so the history stays complete). */
export async function createManualClip(ownerId: string, jobId: string, input: { start: number; end: number; title?: string | null }, actor: Actor): Promise<ClipView> {
  const j = await ownedJob(ownerId, jobId);
  if (j.status !== "ready") throw new HttpError(409, "Finish detection first, then add your own clip.", "BAD_TRANSITION");
  within(j, input);
  const settings = parseSettings(j.settings);
  const { words, cues } = await transcriptOf(ownerId, j.id);
  const [scored] = rankCandidates([{ start: input.start, end: input.end, title: input.title ?? undefined, source: "manual" }], { cues, words, settings: { ...settings, minSec: CLIP_MIN_SEC, maxSec: CLIP_MAX_SEC }, sweet: sweetSpot(settings), hints: await hintsFor(ownerId, settings.platforms) });
  const copy = copyFor(settings, textOf(words, input), input.title ?? scored?.title);
  const n = await db.clipCandidate.count({ where: { jobId: j.id, ownerId } });
  const clip = await db.$transaction(async (tx) => {
    const cand = await tx.clipCandidate.create({ data: { jobId: j.id, ownerId, start: input.start, end: input.end, kind: "manual", title: copy.title, reason: scored?.reason ?? "Chosen by hand.", scores: json(scored?.scores ?? {}), score: scored?.score ?? 0, rank: n + 1, source: "manual", status: "approved" } });
    return tx.generatedClip.create({ data: { jobId: j.id, ownerId, candidateId: cand.id, start: input.start, end: input.end, title: copy.title, hook: copy.hook, caption: copy.caption, hashtags: copy.hashtags, reframe: reframeFor(settings), subtitle: json(settings.subtitle), aspect: settings.aspect, status: "approved" } });
  });
  await event(j.id, ownerId, "manual_clip", { start: input.start, end: input.end }, clip.id, actor.id);
  await renderIfNeeded(clip);
  return fullClip(ownerId, clip.id);
}

/* ------------------------------------------------------------------ R1590 parts (Sequential Split, Manual Clipping) */

export type PartInput = { start: number; end: number; title?: string | null };

const sameRange = (a: { start: number; end: number }, b: { start: number; end: number }) => Math.abs(a.start - b.start) < 0.001 && Math.abs(a.end - b.end) < 0.001;

/**
 * R1590: a Sequential Split or Manual Clipping job's clips, made in one go from the parts the creator reviewed. No AI
 * runs here (the split points were found on the device). Split parts must cover the whole video end to end, in order,
 * with nothing skipped or repeated: checked again here, never trusted from the screen. Hand-set clips are each 5 s to
 * 10 min, in the creator's order. The same parts again return the same clips; new parts replace the old ones: one
 * not made yet is removed, one already made goes to Trash with its file, and one with a post stops the change (409).
 * From a running job (listening done or skipped) this is what moves it to review.
 */
export async function createParts(ownerId: string, jobId: string, input: { parts: PartInput[] }, actor: Actor): Promise<{ job: JobView; clips: ClipView[]; created: number; kept: number; trashed: number }> {
  const j = await ownedJob(ownerId, jobId);
  const settings = parseSettings(j.settings);
  if (settings.mode === "ai") throw new HttpError(409, "This video's clips are found with AI; it has no parts to set.", "BAD_MODE");
  const fromRun = j.status === "running" && (j.stage === "transcribe" || j.stage === "detect");
  if (!fromRun && j.status !== "ready") throw new HttpError(409, `This job is ${j.status} at the ${j.stage} stage; its parts can't be set now.`, "BAD_TRANSITION");
  if (j.deletedAt) throw new HttpError(409, "You deleted this video. Restore it from Trash first.", "DELETED");
  const duration = j.durationSec ?? 0;
  if (!(duration > 0)) throw new HttpError(409, "The video's length isn't known yet. Wait for the upload to finish.", "NO_DURATION");
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  const parts = input.parts.map((p) => ({ start: r3(p.start), end: r3(p.end), title: p.title?.replace(/\s+/g, " ").trim().slice(0, 80) || null }));
  if (!parts.length) throw new HttpError(400, "Add at least one part.", "NO_PARTS");
  if (parts.length > PARTS_MAX) throw new HttpError(400, `A video makes ${PARTS_MAX} parts at most.`, "TOO_MANY_PARTS");
  if (settings.mode === "split") {
    const why = splitProblem(parts, duration);
    if (why) throw new HttpError(400, why, "BAD_SPLIT");
  } else {
    for (let i = 0; i < parts.length; i++) {
      const why = rangeProblem(parts[i]!, duration);
      if (why) throw new HttpError(400, `Clip ${i + 1}: ${why}`, "BAD_RANGE");
    }
  }
  const needWords = settings.enhance.socialCaptions || settings.enhance.hashtags;
  const words: Word[] = needWords ? await transcriptOf(ownerId, j.id).then((t) => t.words, () => []) : [];
  const media = j.mediaId ? await db.media.findFirst({ where: { id: j.mediaId, userId: ownerId }, select: { width: true, height: true } }) : null;
  const frame = settings.output === "original" ? "original" : null;
  const aspect: Aspect = frame ? nearestAspect(media?.width ?? 0, media?.height ?? 0) : "9:16";
  const total = parts.length;
  const nameOf = (i: number, own: string | null) => own ?? (settings.mode === "split" ? partName(i + 1, total) : partName(i + 1, total).replace("Part", "Clip"));
  const old = await db.generatedClip.findMany({ where: { jobId: j.id, ownerId, seq: { not: null }, deletedAt: null, status: { not: "discarded" } }, orderBy: { seq: "asc" } });
  // Each new part reuses an old clip with exactly its range (made or not), so asking twice changes nothing.
  const reuse = new Map<number, GeneratedClip>();
  const used = new Set<string>();
  parts.forEach((p, i) => {
    const hit = old.find((c) => !used.has(c.id) && sameRange(c, p) && c.frame === frame);
    if (hit) reuse.set(i, hit), used.add(hit.id);
  });
  const gone = old.filter((c) => !used.has(c.id));
  const posted = gone.find((c) => c.postId);
  if (posted) throw new HttpError(409, `${posted.title} already has a post, so the parts can't change. Delete that post first, or keep these parts.`, "HAS_POST");
  const toTrash = gone.filter((c) => c.mediaId || c.renderStatus === "rendered");
  const toDrop = gone.filter((c) => !toTrash.includes(c));
  const same = !gone.length && reuse.size === parts.length && parts.every((p, i) => reuse.get(i)!.seq === i + 1);
  let created = 0;
  if (!same || fromRun) {
    await db.$transaction(async (tx) => {
      if (fromRun) {
        const n = await tx.clipJob.updateMany({ where: { id: j.id, ownerId, status: "running", stage: j.stage }, data: { status: "ready", stage: "review", progress: 1, heartbeatAt: new Date() } });
        if (!n.count) throw new HttpError(409, "The job just changed under you. Refresh to see where it is.", "CONFLICT");
      }
      if (toDrop.length) await tx.generatedClip.deleteMany({ where: { id: { in: toDrop.map((c) => c.id) }, ownerId, postId: null, mediaId: null } });
      // Out of the series first, so the numbers below never meet an old one halfway.
      if (toTrash.length) await tx.generatedClip.updateMany({ where: { id: { in: toTrash.map((c) => c.id) }, ownerId }, data: { seq: null } });
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i]!;
        const hit = reuse.get(i);
        const title = nameOf(i, p.title);
        if (hit) {
          const auto = /^(Part|Clip) \d+$/.test(hit.title);
          await tx.generatedClip.updateMany({ where: { id: hit.id, ownerId }, data: { seq: i + 1, ...(auto || p.title ? { title } : {}) } });
          continue;
        }
        const copy = copyFor(settings, textOf(words, p), title);
        await tx.generatedClip.create({
          data: { jobId: j.id, ownerId, start: p.start, end: p.end, seq: i + 1, frame, title, hook: copy.hook, caption: copy.caption, hashtags: copy.hashtags, reframe: reframeFor(settings), subtitle: json(settings.subtitle), aspect, status: "approved", auto: false },
        });
        created++;
      }
    });
  }
  let trashed = 0;
  for (const c of toTrash) if ((await trashClip(ownerId, c.id, actor).catch(() => null))?.trashed) trashed++;
  if (fromRun) await event(j.id, ownerId, "parted", { from: { status: j.status, stage: j.stage }, to: { status: "ready", stage: "review" } }, null, actor.id);
  if (!same) await event(j.id, ownerId, "parts", { mode: settings.mode, parts: total, created, kept: reuse.size, trashed, removed: toDrop.length, frame: frame ?? aspect }, null, actor.id);
  const rows = await db.generatedClip.findMany({ where: { jobId: j.id, ownerId, seq: { not: null }, deletedAt: null, status: { not: "discarded" } }, orderBy: { seq: "asc" } });
  const t = await db.clipTranscript.findUnique({ where: { jobId: j.id }, select: { cues: true } });
  return { job: await viewJob(ownerId, await ownedJob(ownerId, j.id)), clips: await clipsWithPosts(ownerId, rows, new Map([[j.id, t ? parse<Cue[]>(t.cues, []) : []]])), created, kept: reuse.size, trashed };
}

export interface ClipPatch {
  title?: string;
  hook?: string | null;
  caption?: string | null;
  hashtags?: string | null;
  start?: number;
  end?: number;
  aspect?: string;
  reframe?: unknown;
  subtitle?: unknown;
  /** Keep ("approved") or un-keep ("draft"). */
  status?: "approved" | "draft";
  /** Queue the server render in the same call. */
  render?: boolean;
}

/**
 * The clip as it was read: an edit lands only while these still hold. Not updatedAt, which a running render's
 * progress writes move every few seconds.
 */
const asRead = (c: GeneratedClip) => ({ start: c.start, end: c.end, aspect: c.aspect, reframe: c.reframe, subtitle: c.subtitle, title: c.title, hook: c.hook, caption: c.caption, hashtags: c.hashtags, status: c.status, mediaId: c.mediaId, postId: c.postId });

/** Edit a clip. A change to its timing, aspect, reframe or subtitles makes the render stale (pending, old file binned). */
export async function updateClip(ownerId: string, clipId: string, patch: ClipPatch, actor: Actor): Promise<ClipView> {
  const c = await ownedClip(ownerId, clipId);
  if (c.status === "published") throw new HttpError(409, "This clip is published; edit the post instead.", "PUBLISHED");
  if (c.status === "discarded") throw new HttpError(409, "This clip was discarded.", "DISCARDED");
  const j = await ownedJob(ownerId, c.jobId);
  const data: Prisma.GeneratedClipUpdateManyMutationInput = {};
  if (patch.aspect !== undefined && !(ASPECTS as readonly string[]).includes(patch.aspect)) throw new HttpError(400, `The shape is one of ${ASPECTS.join(", ")}.`, "BAD_ASPECT");
  // R1323 review: a clip with a post keeps its render; cut, frame and subtitles are what the post carries.
  const cut = (patch.start !== undefined && patch.start !== c.start) || (patch.end !== undefined && patch.end !== c.end) || (patch.aspect !== undefined && patch.aspect !== c.aspect) || patch.reframe !== undefined || patch.subtitle !== undefined;
  if (c.postId && cut) throw new HttpError(409, "This clip has a post. Its cut, frame and subtitles stay as posted; edit the words here or the post in Create.", "HAS_POST");
  if (patch.render && (await renderer()) === "none") throw noRenderer();
  if (patch.render) await mayRender(ownerId, c.jobId);
  const changed: string[] = [];
  if (patch.title !== undefined && patch.title.trim() && patch.title.trim() !== c.title) (data.title = patch.title.trim().slice(0, 80)), changed.push("title");
  for (const k of ["hook", "caption", "hashtags"] as const) {
    if (patch[k] !== undefined && (patch[k] ?? null) !== c[k]) (data[k] = patch[k] === null ? null : patch[k]!.slice(0, k === "caption" ? 2200 : 300)), changed.push(k);
  }
  if (patch.status !== undefined && patch.status !== c.status) (data.status = patch.status), changed.push("status");
  const range = { start: patch.start ?? c.start, end: patch.end ?? c.end };
  if (range.start !== c.start || range.end !== c.end) {
    within(j, range, c.seq !== null);
    data.start = Math.round(range.start * 100) / 100;
    data.end = Math.round(range.end * 100) / 100;
    changed.push("range");
  }
  if (patch.aspect !== undefined && patch.aspect !== c.aspect) (data.aspect = patch.aspect), changed.push("aspect");
  if (patch.reframe !== undefined) {
    const plan = json(reframeOf(patch.reframe));
    if (plan !== c.reframe) (data.reframe = plan), changed.push("reframe");
  }
  if (patch.subtitle !== undefined) {
    const sub = json(subtitleOf(patch.subtitle, range.end - range.start));
    if (sub !== c.subtitle) (data.subtitle = sub), changed.push("subtitle");
  }
  const stale = changed.some((k) => k === "range" || k === "aspect" || k === "reframe" || k === "subtitle");
  if (!changed.length) {
    if (patch.render) return requestRender(ownerId, c.id, actor);
    return fullClip(ownerId, c.id);
  }
  if (stale) Object.assign(data, { renderStatus: "pending", renderError: null, renderedAt: null, mediaId: null, renderProgress: 0, renderPhase: null, renderAttempts: 0 });
  const n = await db.generatedClip.updateMany({ where: { id: c.id, ownerId, ...asRead(c) }, data });
  if (!n.count) throw new HttpError(409, "The clip just changed under you. Refresh and try again.", "CONFLICT");
  if (stale && c.mediaId) await binMedia(ownerId, c.mediaId);
  if (data.status !== undefined && c.candidateId) await db.clipCandidate.updateMany({ where: { id: c.candidateId, ownerId }, data: { status: data.status === "approved" ? "approved" : "suggested" } });
  await event(c.jobId, ownerId, "edited", { changed, renderStale: stale }, c.id, actor.id);
  if (patch.render) return requestRender(ownerId, c.id, actor);
  if (stale) await settleJob(ownerId, c.jobId);
  return await fullClip(ownerId, clipId);
}

/** Keep (or un-keep) a clip: the same as PATCH { status }. */
export async function keepClip(ownerId: string, clipId: string, kept: boolean, actor: Actor): Promise<ClipView> {
  const view = await updateClip(ownerId, clipId, { status: kept ? "approved" : "draft" }, actor);
  if (kept) await renderIfNeeded(await ownedClip(ownerId, clipId));
  return kept ? fullClip(ownerId, clipId) : view;
}

/**
 * R1361 cycle 4: Regenerate gives the clip a DIFFERENT moment: the best of the job's unused candidates (then of the
 * transcript's own topic windows) that, fitted to whole sentences, overlaps no live clip of the job, this one
 * included. The clip takes that moment's candidate and fresh copy, and renders again. With no such moment: 409
 * NO_OTHER_MOMENT and the clip stays as it is.
 */
export async function regenerateMoment(ownerId: string, clipId: string, actor: Actor): Promise<ClipView> {
  const c = await ownedClip(ownerId, clipId);
  if (c.status === "published" || c.status === "discarded") throw new HttpError(409, "This clip can no longer be changed.", "CLOSED");
  if (c.postId) throw new HttpError(409, "This clip has a post. Its cut stays as posted.", "HAS_POST");
  if ((await renderer()) === "none") throw noRenderer();
  await mayRender(ownerId, c.jobId);
  const j = await ownedJob(ownerId, c.jobId);
  const settings = parseSettings(j.settings);
  const { cues, words } = await transcriptOf(ownerId, c.jobId);
  const duration = j.durationSec ?? (cues.length ? cues[cues.length - 1].end : Infinity);
  const minSec = Math.max(CLIP_MIN_SEC, Math.min(CLIP_MAX_SEC, settings.minSec));
  const maxSec = Math.min(CLIP_MAX_SEC, Math.max(minSec, settings.maxSec));
  // R1508: the new moment keeps the job's window (whole sentences, refitted when its own do not land in it).
  const sweet = sweetSpot({ ...settings, minSec, maxSec });
  const fit = (r: { start: number; end: number }) => fitMoment(r, { cues, words, duration }, minSec, maxSec, sweet);
  const [live, unused] = await Promise.all([
    db.generatedClip.findMany({ where: { jobId: c.jobId, ownerId, status: { not: "discarded" }, deletedAt: null }, select: { start: true, end: true } }),
    db.clipCandidate.findMany({ where: { jobId: c.jobId, ownerId, status: { not: "rejected" }, clip: { is: null } }, orderBy: [{ rank: "asc" }, { start: "asc" }], take: 50 }),
  ]);
  let pick: { candidateId: string | null; title: string; range: { start: number; end: number } } | null = null;
  const fromCand = nextMoment(unused, live, fit);
  if (fromCand) pick = { candidateId: fromCand.from.id, title: fromCand.from.title, range: fromCand.range };
  else {
    const fresh = rankCandidates(fromHighlights(momentWindows(cues, settings)), { cues, words, settings, hints: await hintsFor(ownerId, settings.platforms), duration });
    const w = nextMoment(fresh, live, fit);
    if (w) {
      const n = await db.clipCandidate.count({ where: { jobId: c.jobId, ownerId } });
      const row = n < CANDIDATES_PER_JOB_MAX
        ? await db.clipCandidate.create({ data: { jobId: c.jobId, ownerId, start: w.range.start, end: w.range.end, kind: w.from.kind, title: w.from.title, reason: w.from.reason, scores: json(w.from.scores), score: w.from.score, rank: n + 1, source: "ai" } })
        : null;
      pick = { candidateId: row?.id ?? null, title: w.from.title, range: w.range };
    }
  }
  if (!pick) {
    await event(c.jobId, ownerId, "moment_regenerated", { from: { start: c.start, end: c.end }, to: null }, c.id, actor.id);
    throw new HttpError(409, "No other moment fits this video.", "NO_OTHER_MOMENT");
  }
  const chosen = pick;
  const kept = c.status === "approved";
  try {
    await db.$transaction(async (tx) => {
      if (c.candidateId) await tx.clipCandidate.updateMany({ where: { id: c.candidateId, ownerId }, data: { status: "suggested" } });
      await tx.generatedClip.updateMany({ where: { id: c.id, ownerId }, data: { candidateId: chosen.candidateId } });
      if (chosen.candidateId) await tx.clipCandidate.updateMany({ where: { id: chosen.candidateId, ownerId }, data: { status: kept ? "approved" : "suggested" } });
    });
  } catch (e) {
    if (isUnique(e)) throw new HttpError(409, "That moment just became another clip. Try again.", "CONFLICT");
    throw e;
  }
  const copy = draftCopy(textOf(words, chosen.range), chosen.title, settings.platforms);
  await event(c.jobId, ownerId, "moment_regenerated", { from: { start: c.start, end: c.end }, to: chosen.range, candidateId: chosen.candidateId }, c.id, actor.id);
  return updateClip(ownerId, c.id, { start: chosen.range.start, end: chosen.range.end, title: copy.title, hook: copy.hook, caption: copy.caption, hashtags: copy.hashtags, render: true }, actor);
}

/** The copy drafted again from the clip's current words (after a range edit, or to undo hand edits). */
export async function regenerateCopy(ownerId: string, clipId: string, actor: Actor): Promise<ClipView> {
  const c = await ownedClip(ownerId, clipId);
  if (c.status === "published" || c.status === "discarded") throw new HttpError(409, "This clip can no longer be changed.", "CLOSED");
  const j = await ownedJob(ownerId, c.jobId);
  const { words } = await transcriptOf(ownerId, c.jobId);
  const copy = draftCopy(textOf(words, c), null, parseSettings(j.settings).platforms);
  const n = await db.generatedClip.updateMany({ where: { id: c.id, ownerId, ...asRead(c) }, data: { title: copy.title, hook: copy.hook, caption: copy.caption, hashtags: copy.hashtags } });
  if (!n.count) throw new HttpError(409, "The clip just changed under you. Refresh and try again.", "CONFLICT");
  await event(c.jobId, ownerId, "copy_regenerated", null, c.id, actor.id);
  return await fullClip(ownerId, clipId);
}

/**
 * Reject (or DELETE) a clip. A clip that was never rendered is discarded as before: its moment goes back to rejected.
 * R1476: a rendered clip goes to Trash instead (trashClip), so it can be restored; only a superseded render is ever
 * deleted for good at once (binMedia). Repeating it on a clip already in Trash changes nothing.
 */
export async function discardClip(ownerId: string, clipId: string, actor: Actor): Promise<ClipView> {
  const c = await ownedClip(ownerId, clipId, { deleted: true });
  if (c.deletedAt) return clipView(c);
  if (c.status === "published") throw new HttpError(409, "This clip is published; archive the post instead.", "PUBLISHED");
  if (c.postId && c.status !== "discarded") throw new HttpError(409, "This clip has a post. Delete or archive the post first.", "HAS_POST");
  if (c.status !== "discarded" && hasRender(c)) return clipView((await trashClip(ownerId, c.id, actor)).clip);
  if (c.status !== "discarded") {
    const n = await db.generatedClip.updateMany({ where: { id: c.id, ownerId, status: { notIn: ["published", "discarded"] } }, data: { status: "discarded" } });
    if (!n.count) throw new HttpError(409, "The clip just changed under you. Refresh and try again.", "CONFLICT");
    if (c.candidateId) await db.clipCandidate.updateMany({ where: { id: c.candidateId, ownerId }, data: { status: "rejected" } });
    const binned = await binMedia(ownerId, c.mediaId);
    await event(c.jobId, ownerId, "discarded", { binned: binned ? c.mediaId : null }, c.id, actor.id);
    await settleJob(ownerId, c.jobId);
  }
  return await fullClip(ownerId, clipId);
}

/* ------------------------------------------------------------------ delete and restore (R1476) */

const hasRender = (c: Pick<GeneratedClip, "renderStatus" | "mediaId">) => c.renderStatus === "rendered" && !!c.mediaId;
const isMissing = (e: unknown) => e instanceof HttpError && e.status === 404;
const fileGone = () => new HttpError(410, "This clip's file was already deleted for good, so it can't come back.", "FILE_GONE");

/**
 * Delete a clip from Clipper: it leaves history and review at once, its rendered file goes to Trash (Settings,
 * Storage), where it can be kept or deleted for good. Published clips and clips with a post stay: they are part of
 * their posts. No clip minutes come back. Repeating it changes nothing. `at` stamps the clip (a whole-video delete
 * stamps every clip it takes with the job's own time, so its restore brings back exactly those).
 */
export async function trashClip(ownerId: string, clipId: string, actor: Actor | null, at = new Date()): Promise<{ clip: GeneratedClip; trashed: boolean }> {
  const c = await ownedClip(ownerId, clipId, { deleted: true });
  if (c.deletedAt) return { clip: c, trashed: false };
  if (c.status === "published") throw new HttpError(409, "This clip is published, so it stays with its post.", "PUBLISHED");
  if (c.postId) throw new HttpError(409, "This clip has a post, so it stays. Delete the post first if you want it gone.", "HAS_POST");
  if (c.status === "discarded") throw new HttpError(409, "This clip was already rejected.", "DISCARDED");
  const file = hasRender(c) ? c.mediaId : null;
  if (file) {
    await trashMedia(ownerId, file, at).catch((e) => {
      // A file that is gone (or out of this person's reach) leaves nothing to move; the clip still goes.
      if (isMissing(e)) return null;
      if (e instanceof HttpError && e.code === "in_use") throw new HttpError(409, "This clip's file is used by a post, so it stays. Remove it from that post first.", "HAS_POST");
      throw e;
    });
  }
  // Out of the render queue too, so nothing renders a clip nobody can see (Undo queues it again); a render already
  // running finishes and its file goes straight to Trash with the clip (render.ts).
  const queued = c.renderStatus === "pending" && c.renderPhase === "queued";
  const n = await db.generatedClip.updateMany({
    where: { id: c.id, ownerId, deletedAt: null, postId: null, status: { notIn: ["published", "discarded"] } },
    data: { deletedAt: at, ...(c.renderStatus === "pending" ? { renderPhase: null } : {}) },
  });
  if (!n.count) {
    const now = await ownedClip(ownerId, c.id, { deleted: true });
    if (now.deletedAt) return { clip: now, trashed: false };
    if (file) await restoreMedia(ownerId, file).catch(() => null);
    throw new HttpError(409, "The clip just changed under you. Refresh and try again.", "CONFLICT");
  }
  await event(c.jobId, ownerId, "deleted", { mediaId: file, ...(queued ? { queued: true } : {}) }, c.id, actor?.id ?? null);
  return { clip: { ...c, deletedAt: at, ...(c.renderStatus === "pending" ? { renderPhase: null } : {}) }, trashed: true };
}

/** The delete took this clip out of the render queue (its "deleted" event says so). */
async function wasQueued(c: GeneratedClip): Promise<boolean> {
  const e = await db.clipEvent.findFirst({ where: { clipId: c.id, ownerId: c.ownerId, type: "deleted" }, orderBy: { at: "desc" }, select: { data: true } });
  try {
    return !!e?.data && JSON.parse(e.data)?.queued === true;
  } catch {
    return false;
  }
}

/** Back from Trash: the clip and its file (a file already deleted for good is 410), then its moment and its video. */
async function reviveClip(ownerId: string, c: GeneratedClip, actor: Actor | null): Promise<boolean> {
  if (!c.deletedAt) return false;
  if (c.renderStatus === "rendered" && !c.mediaId) throw fileGone();
  // Claimed before restoreMedia, which also clears deletedAt on every clip of that file, so a repeat counts once.
  const n = await db.generatedClip.updateMany({ where: { id: c.id, ownerId, deletedAt: { not: null } }, data: { deletedAt: null } });
  if (!n.count) return false;
  if (c.renderStatus === "rendered" && c.mediaId) {
    try {
      await restoreMedia(ownerId, c.mediaId);
    } catch (e) {
      await db.generatedClip.updateMany({ where: { id: c.id, ownerId, deletedAt: null }, data: { deletedAt: c.deletedAt } });
      throw isMissing(e) ? fileGone() : e;
    }
  }
  if (c.candidateId) await db.clipCandidate.updateMany({ where: { id: c.candidateId, ownerId, status: "rejected" }, data: { status: c.status === "approved" ? "approved" : "suggested" } });
  await db.clipJob.updateMany({ where: { id: c.jobId, ownerId, deletedAt: { not: null } }, data: { deletedAt: null } });
  await event(c.jobId, ownerId, "restored", null, c.id, actor?.id ?? null);
  if (c.renderStatus === "pending" && !c.renderPhase && (await wasQueued(c))) {
    // Back in line through the same checks as any render (renderer, plan, the job's render cap); else it waits for Render.
    await renderIfNeeded(c).catch((e) => console.error("[clipper] requeue restored clip", c.id, e));
  }
  return true;
}

/** POST clips/:id/restore (the toast's Undo). Its video comes back to history with it. Repeating it changes nothing. */
export async function restoreClip(ownerId: string, clipId: string, actor: Actor | null): Promise<ClipView> {
  await reviveClip(ownerId, await ownedClip(ownerId, clipId, { deleted: true }), actor);
  return fullClip(ownerId, clipId);
}

export const JOB_CLIPS_MAX = 500;
const RESTORE_BATCHES = 10;
const DELETE_BATCHES = 4;

/**
 * DELETE jobs/:id: the whole video leaves history. Refused while it is still being worked on (cancel first). Every
 * clip that is not published and has no post goes to Trash with its file (trashClip, stamped with the job's time);
 * the others stay with their posts, and then the video stays listed with just those (`job` is its view, else null).
 * A repeat (or a retry after a partial failure) finishes what is left and changes nothing else.
 */
export async function deleteJob(ownerId: string, jobId: string, actor: Actor): Promise<{ job: JobView | null; trashed: number; kept: number; refused: number; more: boolean }> {
  const j = await ownedJob(ownerId, jobId, { deleted: true });
  if (isActive(j.status)) throw new HttpError(409, "This video is still being worked on. Cancel it first, then delete it.", "RUNNING");
  const at = j.deletedAt ?? new Date();
  if (!j.deletedAt) {
    const n = await db.clipJob.updateMany({ where: { id: j.id, ownerId, deletedAt: null, status: { notIn: ["queued", "running"] } }, data: { deletedAt: at } });
    if (!n.count) throw new HttpError(409, "This video just changed. Refresh and try again.", "CONFLICT");
  }
  const kept = await db.generatedClip.count({ where: { jobId: j.id, ownerId, deletedAt: null, status: { not: "discarded" }, OR: [{ status: "published" }, { postId: { not: null } }] } });
  let trashed = 0;
  let refused = 0;
  let more = false;
  // In id order past each batch, so a clip refused with 409 (its file used by another post, or it just changed) is
  // counted once and passed, never read again; `more` is only clips this call did not reach.
  let after: string | undefined;
  for (let batch = 0; ; batch++) {
    if (batch === DELETE_BATCHES) {
      more = true;
      break;
    }
    const rows = await db.generatedClip.findMany({ where: { jobId: j.id, ownerId, deletedAt: null, postId: null, status: { notIn: ["discarded", "published"] }, ...(after ? { id: { gt: after } } : {}) }, orderBy: { id: "asc" }, take: JOB_CLIPS_MAX });
    for (const c of rows) {
      try {
        if ((await trashClip(ownerId, c.id, actor, at)).trashed) trashed++;
      } catch (e) {
        if (!(e instanceof HttpError && e.status === 409)) throw e;
        refused++;
      }
    }
    if (rows.length < JOB_CLIPS_MAX) break;
    after = rows[rows.length - 1].id;
  }
  if (!j.deletedAt) await event(j.id, ownerId, "deleted", { trashed, kept, refused }, null, actor.id);
  const shown = await db.clipJob.findFirst({ where: { id: j.id, ownerId, ...SHOWN_JOB }, include: COUNT });
  return { job: shown ? await viewJob(ownerId, shown) : null, trashed, kept, refused, more };
}

/**
 * POST jobs/:id/restore (Undo): the video and the clips its delete took come back. A clip whose file was already
 * deleted for good stays gone (`lost`). Clips deleted one by one before keep their own Trash state.
 */
export async function restoreJob(ownerId: string, jobId: string, actor: Actor): Promise<{ job: JobView; restored: number; lost: number }> {
  const j = await ownedJob(ownerId, jobId, { deleted: true });
  let restored = 0;
  let lost = 0;
  if (j.deletedAt) {
    // In id order, a batch at a time, so a video above JOB_CLIPS_MAX comes back whole before its own deletedAt clears.
    let after: string | undefined;
    for (let batch = 0; batch < RESTORE_BATCHES; batch++) {
      const rows = await db.generatedClip.findMany({ where: { jobId: j.id, ownerId, deletedAt: j.deletedAt, ...(after ? { id: { gt: after } } : {}) }, orderBy: { id: "asc" }, take: JOB_CLIPS_MAX });
      for (const c of rows) {
        try {
          if (await reviveClip(ownerId, c, actor)) restored++;
        } catch (e) {
          if (!(e instanceof HttpError && (e.status === 404 || e.status === 409 || e.status === 410))) throw e;
          lost++;
        }
      }
      if (rows.length < JOB_CLIPS_MAX) break;
      after = rows[rows.length - 1].id;
    }
    const n = await db.clipJob.updateMany({ where: { id: j.id, ownerId, deletedAt: { not: null } }, data: { deletedAt: null } });
    if (n.count || restored) await event(j.id, ownerId, "restored", { restored, lost }, null, actor.id);
  }
  return { job: await viewJob(ownerId, await ownedJob(ownerId, j.id)), restored, lost };
}

/* ------------------------------------------------------------------ render */

export type RenderReport = { status: "rendering"; executor?: Executor } | { status: "rendered"; mediaId: string; executor?: Executor } | { status: "failed"; error: string; executor?: Executor };

/** The executor reports a render: started, finished with the rendered Media (owned, a video), or failed. */
export async function reportRender(ownerId: string, clipId: string, r: RenderReport, actor: Actor | null): Promise<ClipView> {
  const c = await ownedClip(ownerId, clipId);
  if (c.status === "discarded") throw new HttpError(409, "This clip was discarded.", "DISCARDED");
  if (r.status === "rendering") {
    // A render in the creator's tab has no server phase, so the server's sweep never takes it for a lost render of its own.
    await db.generatedClip.updateMany({ where: { id: c.id, ownerId }, data: { renderStatus: "rendering", renderError: null, renderPhase: null } });
  } else if (r.status === "rendered") {
    const m = await ownedMedia(ownerId, r.mediaId);
    if (m.id === c.mediaId && c.renderStatus === "rendered") return fullClip(ownerId, c.id);
    // Only a render this clip is waiting on counts: after an edit the status is "pending" again, so a report from
    // the render that started before the edit is stale and refused rather than marking old content as current.
    // Checked before the file checks because R1361 bins the old render on that edit.
    if (c.renderStatus !== "rendering") throw new HttpError(409, "This clip changed since that render started. Render it again.", "STALE_RENDER");
    if (!m.mimeType.startsWith("video/")) throw new HttpError(400, "The rendered clip must be a video.", "BAD_RENDER");
    if (m.deletedAt) throw new HttpError(400, "That rendered file is in the Trash.", "BAD_RENDER");
    const j = await ownedJob(ownerId, c.jobId);
    if (m.id === j.mediaId) throw new HttpError(400, "That is the source video, not a rendered clip.", "BAD_RENDER");
    const other = await db.generatedClip.findFirst({ where: { mediaId: m.id, ownerId, NOT: { id: c.id } }, select: { id: true } });
    if (other) throw new HttpError(409, "That file already belongs to another clip.", "MEDIA_IN_USE");
    const n = await db.generatedClip.updateMany({ where: { id: c.id, ownerId, renderStatus: "rendering", updatedAt: c.updatedAt }, data: { renderStatus: "rendered", renderError: null, renderedAt: new Date(), mediaId: m.id } });
    if (!n.count) throw new HttpError(409, "This clip changed since that render started. Render it again.", "STALE_RENDER");
  } else {
    await db.generatedClip.updateMany({ where: { id: c.id, ownerId }, data: { renderStatus: "failed", renderError: r.error.slice(0, 300) } });
  }
  if (r.executor) await db.clipJob.updateMany({ where: { id: c.jobId, ownerId }, data: { executor: r.executor } });
  await event(c.jobId, ownerId, `render_${r.status}`, r.status === "rendered" ? { mediaId: r.mediaId } : r.status === "failed" ? { error: r.error.slice(0, 300) } : null, c.id, actor?.id ?? null);
  return await fullClip(ownerId, clipId);
}

async function renderedMedia(ownerId: string, clipId: string) {
  const c = await ownedClip(ownerId, clipId);
  if (c.renderStatus !== "rendered" || !c.mediaId) throw new HttpError(409, "This clip is not rendered yet.", "NOT_RENDERED");
  const m = await db.media.findFirst({ where: { id: c.mediaId, userId: ownerId } });
  if (!m || m.deletedAt || !(await canReachMedia(ownerId, m))) throw new HttpError(404, "The rendered file is gone. Render the clip again.", "NO_MEDIA");
  return { c, m };
}

/** A link that downloads the rendered file as an attachment (through clipFile below), or 409 when it is not rendered yet. */
export async function clipDownload(ownerId: string, clipId: string) {
  const { c, m } = await renderedMedia(ownerId, clipId);
  const filename = m.originalFilename || `${c.id}.mp4`;
  return { clip: clipView(c), media: { ...(await mediaView(m, { signed: true })), url: `/api/clipper/clips/${c.id}/download?file=1`, filename } };
}

/** The rendered file's bytes as a stream, for the attachment download (no driver signs a Content-Disposition). */
export async function clipFile(ownerId: string, clipId: string) {
  const { m } = await renderedMedia(ownerId, clipId);
  const r = await storage.read(m.storageKey).catch(() => null);
  if (!r) throw new HttpError(404, "The rendered file is gone. Render the clip again.", "NO_MEDIA");
  return { stream: r.stream, size: r.size, filename: m.originalFilename || `${clipId}.mp4`, mimeType: m.mimeType };
}

export async function clipEvents(ownerId: string, clipId: string, limit = 50) {
  const c = await ownedClip(ownerId, clipId);
  const rows = await db.clipEvent.findMany({ where: { clipId: c.id, ownerId }, orderBy: [{ at: "desc" }, { id: "desc" }], take: Math.min(50, Math.max(1, limit)) });
  // Older rows may carry ffmpeg's stderr with a signed URL or a server path: scrubbed on the way out too.
  return rows.map((e) => ({ id: e.id, type: e.type, actorId: e.actorId, data: scrubbed(parse(e.data, null)), at: e.at.toISOString() }));
}

/* ------------------------------------------------------------------ server render (R1361) */

export const noRenderer = () => new HttpError(503, "This server cannot make clips right now: its video tools are missing. Try again later, or export the clip from this tab.", "NO_RENDERER");

/**
 * Where a queued clip goes: the one place a render leaves the API. "inline" = this process's render line (through
 * the queue); "off" (or no ffmpeg) = nowhere, and the caller says so. A worker mode adds its branch here.
 */
export async function dispatchRender(clipId: string): Promise<boolean> {
  if ((await renderer()) === "none") return false;
  // R1366 job mode: the clip is already pending + queued in the database; the worker job takes it from there.
  const worker = await import("./worker");
  if (worker.hostMode() === "job" && !worker.isWorkerProcess()) {
    await worker.requestWorker("clip");
    return true;
  }
  await enqueue("CLIP_RENDER", { clipId });
  return true;
}

/** Marks the clip asked for and hands it to the render queue. A failed clip goes back to pending. */
async function queueClip(c: { id: string }, extra: Prisma.GeneratedClipUpdateManyMutationInput = {}) {
  const n = await db.generatedClip.updateMany({ where: { id: c.id, renderStatus: { in: ["pending", "failed"] }, status: { not: "discarded" }, deletedAt: null }, data: { renderStatus: "pending", renderPhase: "queued", renderProgress: 0, renderError: null, renderHeartbeatAt: new Date(), ...extra } });
  if (n.count) await dispatchRender(c.id);
  return n.count > 0;
}

/** A kept or new clip that has no current render gets one, when this server can render. */
async function renderIfNeeded(c: Pick<GeneratedClip, "id" | "jobId" | "ownerId" | "renderStatus" | "renderPhase" | "status">) {
  if (c.status === "discarded" || c.renderStatus === "rendered" || c.renderStatus === "rendering") return false;
  if (c.renderStatus === "pending" && c.renderPhase === "queued" && inLane(c.id)) return false;
  if ((await renderer()) === "none") return false;
  // Over the plan, the quota or the job's render cap this is render-off: the clip waits for an explicit Render.
  if (!(await mayRender(c.ownerId, c.jobId).then(() => true, (e) => (e instanceof HttpError && (e.status === 402 || e.status === 429) ? false : Promise.reject(e))))) return false;
  return queueClip(c);
}

/** R1366: a job may start this many server renders in all (the auto clips, every re-render and retry). */
export const RENDER_CAP = 60;
const OUTCOMES = ["render_rendered", "render_failed", "render_oom", "render_stale"];

/** Renders this job has started: each finished one left an outcome event; the open ones are queued or rendering now. */
export async function rendersUsed(ownerId: string, jobId: string): Promise<number> {
  const [done, open] = await Promise.all([
    db.clipEvent.count({ where: { jobId, ownerId, type: { in: OUTCOMES } } }),
    db.generatedClip.count({ where: { jobId, ownerId, status: { not: "discarded" }, OR: [{ renderStatus: "rendering" }, { renderStatus: "pending", renderPhase: "queued" }] } }),
  ]);
  return done + open;
}

/**
 * R1366: after the renderer check, before a render is queued. Books the job's clip minutes the first time (a job that
 * holds them passes) and keeps it under RENDER_CAP. Returns how many more renders the job may start.
 */
async function mayRender(ownerId: string, jobId: string): Promise<number> {
  const used = await rendersUsed(ownerId, jobId);
  if (used >= RENDER_CAP) throw new HttpError(429, `This video has used its ${RENDER_CAP} renders. Upload it again to keep editing.`, "RENDER_CAP");
  const r = await reserveClipMinutes(ownerId, jobId);
  if (!r.ok) throw clipLimitError(r.clips);
  if (r.booked) await event(jobId, ownerId, "minutes_booked", { minutes: r.minutes }, null, null);
  return RENDER_CAP - used;
}

/** R1366: a job whose renders all failed for good, with nothing ever rendered, gives its clip minutes back. */
async function releaseIfAllFailed(ownerId: string, jobId: string): Promise<boolean> {
  const j = await db.clipJob.findFirst({ where: { id: jobId, ownerId }, select: { clipMinutes: true } });
  if (!j || j.clipMinutes <= 0) return false;
  const [open, failed] = await Promise.all([
    db.generatedClip.count({ where: { jobId, ownerId, status: { not: "discarded" }, OR: [{ renderStatus: "rendering" }, { renderStatus: "pending", renderPhase: "queued" }] } }),
    db.generatedClip.count({ where: { jobId, ownerId, renderStatus: "failed", deletedAt: null } }),
  ]);
  if (open || !failed) return false;
  if (!(await releaseClipMinutes(ownerId, jobId))) return false;
  await event(jobId, ownerId, "minutes_released", { minutes: j.clipMinutes, reason: "all_failed" }, null, null);
  return true;
}

/** POST clips/:id/render { action: "start" }: queue a server render (first time, after a failure, after an edit). */
export async function requestRender(ownerId: string, clipId: string, actor: Actor | null): Promise<ClipView> {
  const c = await ownedClip(ownerId, clipId);
  if (c.status === "discarded") throw new HttpError(409, "This clip was discarded.", "DISCARDED");
  if ((await renderer()) === "none") throw noRenderer();
  if (c.renderStatus === "rendered" || c.renderStatus === "rendering") return fullClip(ownerId, c.id);
  await mayRender(ownerId, c.jobId);
  if (await queueClip(c, { renderAttempts: 0 })) await event(c.jobId, ownerId, "render_requested", { executor: "server" }, c.id, actor?.id ?? null);
  return fullClip(ownerId, c.id);
}

/** POST jobs/:id/render { action: "retry_failed" }: every failed clip of the job goes back in the queue. */
export async function retryFailedRenders(ownerId: string, jobId: string, actor: Actor): Promise<{ queued: number; job: JobView }> {
  const j = await ownedJob(ownerId, jobId);
  if (j.status === "cancelled") throw new HttpError(409, "This job was cancelled.", "CANCELLED");
  if ((await renderer()) === "none") throw noRenderer();
  const room = await mayRender(ownerId, j.id);
  const failed = await db.generatedClip.findMany({ where: { jobId: j.id, ownerId, renderStatus: "failed", status: { not: "discarded" }, deletedAt: null }, select: { id: true }, take: Math.min(50, room) });
  let queued = 0;
  for (const c of failed) if (await queueClip(c, { renderAttempts: 0 })) queued++;
  if (queued) await event(j.id, ownerId, "render_retry", { clips: queued }, null, actor.id);
  return { queued, job: await viewJob(ownerId, await ownedJob(ownerId, j.id)) };
}

/** Auto clips still in the works: rendering, or pending with a render asked for. */
const openAuto = (jobId: string, ownerId: string): Prisma.GeneratedClipWhereInput => ({ jobId, ownerId, auto: true, status: { not: "discarded" }, OR: [{ renderStatus: "rendering" }, { renderStatus: "pending", renderPhase: "queued" }] });

/** The job leaves the render stage once every auto clip has settled; until then its progress is the settled share. */
export async function settleJob(ownerId: string, jobId: string): Promise<boolean> {
  await releaseIfAllFailed(ownerId, jobId).catch((e) => console.error("[clipper] release minutes", jobId, e));
  const j = await db.clipJob.findFirst({ where: { id: jobId, ownerId }, select: { id: true, status: true, stage: true } });
  if (!j || j.status !== "running" || j.stage !== "render") return false;
  const [open, all] = await Promise.all([db.generatedClip.count({ where: openAuto(jobId, ownerId) }), db.generatedClip.count({ where: { jobId, ownerId, auto: true, status: { not: "discarded" } } })]);
  if (open) {
    await db.clipJob.updateMany({ where: { id: jobId, ownerId, status: "running", stage: "render" }, data: { progress: all ? (all - open) / all : 0, heartbeatAt: new Date() } });
    return false;
  }
  try {
    await moveJob(ownerId, jobId, "rendered", null);
    return true;
  } catch (e) {
    if (e instanceof HttpError && e.status === 409) return false;
    throw e;
  }
}

/** The render line calls this after each clip. */
export async function settleClipJob(clipId: string) {
  const c = await db.generatedClip.findUnique({ where: { id: clipId }, select: { jobId: true, ownerId: true } });
  if (c) await settleJob(c.ownerId, c.jobId);
}
