# AI Shorts Clipper (`lib/clipper`)

System B of the Personal Intelligence + Clipper plan (`docs/intelligence-clipper-plan.md`). A long video goes in;
ranked moments come out; the creator approves, trims, reframes and renders 9:16 clips; each clip can become a Post.

## Rounds

| Round | What |
| --- | --- |
| R1321 | Schema (`ClipJob`, `ClipTranscript`, `ClipCandidate`, `GeneratedClip`, `ClipEvent`), pure cores, service, API. |
| R1321 review | Transcript save and detection flip the stage inside their transaction; a `rendered` report is accepted only while the clip is `rendering` (edits make it `pending`, so stale renders are refused with `STALE_RENDER`); source, trashed and already-used media are not renders; `ruleWindows` covers the whole source; candidates per job capped at 60; `ClipJob.media` is `SetNull` so purging the source keeps the clips; heartbeat progress is a fraction 0..1; `?transcript=1` on the detail. |
| R1322 | Browser executor (`lib/client/clipper.ts`: probe, transcribe through the Caption Studio chunks, detect, render 1080x1920 through `drawFor`, upload, report) + `executor-core.ts` (tab limit 40 min, screens, words) + `/clipper` studio (`components/clipper/*`: upload, processing with resume, review with reasons, editor with live reframe preview, export, download). Nav entry after Create. |
| R1322 review | A queued job with no tab is `stalled` (Resume) and the studio re-judges the screen every 30 s; Stop reports `failed: "Stopped."` so a clip never stays `rendering`; a `STALE_RENDER` 409 after the upload bins the file; the render waits for the caption font, ends on abort/error/20 s without a frame, and releases the `<video>`; files capped at 1.5 GB and the soundtrack decode keeps the heartbeat; the editor keeps edits across refreshes (reset on `id+updatedAt`), stops an export on unmount, warns on tab close, slides tall sources on `y`, takes decimals in the range boxes (`previewStyle` is the tested mapping); the studio never marks another tab's job failed on 409, carries Cancel through the upload, and reads a fresh URL on Resume. |
| R1323 | Publish through Create: `GET clips/:id/publish` hands the composer the rendered Media and the words (`publish-core.ts clipPrefill`), `/create?clip=<id>` sets it as the video and fills the caption/hook when the boxes are empty; the first save carries `clipId` (savePostSchema), `/api/posts` links `GeneratedClip.postId` (`attachClipToPost`, idempotent, quiet) and files the post in Content Memory with origin `clipper`. Reading clips (`clipsWithPosts`) is when a clip learns its post went out: status `published`, ClipEvent `published`, LearningEvent `clip_published` (deduped, dated at publish). `GET clips/:id/performance` reads the post's destinations from the latest TargetMetric rows (`platformPerformance`: unavailable is null, never 0; `performanceLine` is the one row sentence). Clip rows: Post this clip / Open post + the line. |
| R1323 review | Numbers are the **sum** of a destination's TargetMetric deltas (`groupBy`, like the feature store), destinations taken down through Outlly are left out, and a summed 0 for a metric the platform reports late (`LAGGING`: YouTube shares) is unavailable, not zero. A `partial` post promotes the clip too and `performanceLine` names the failed destinations. A clip with a post keeps its cut (`updateClip` 409 `HAS_POST` for range/reframe/subtitle; words still editable) and cannot be discarded (`HAS_POST`; Discard hidden). `attachClipToPost` also refuses discarded/unrendered clips and a post whose video is not the clip's render (`media_mismatch`); `/api/posts` runs the attach first and files origin `clipper` only on a real link; Create drops `clipId` when a new file is chosen, keeps a `?rec=` origin alongside, and a clip that already has a post (409 `ALREADY_POSTED` + postId) opens that post; a clip whose post was deleted is unlinked and can be posted again. PerformanceLine has an error state and refetches on `updatedAt`. |
| R1326 | Hardening: `retention-core.ts` + `retention.ts` (`sweepClipper` on the housekeeping slot: running jobs with no report for 7 days are cancelled as `abandoned`, transcripts go 90 days and suggested/rejected candidates 30 days after a job closes, 500 rows per table a run); `budget-core.ts` + `budget.ts` (per-user daily AI cap from the cost ledger, 30 calls / ₹40 by default, `CLIPPER_DAILY_CALLS` / `CLIPPER_DAILY_INR`; over it `POST jobs/:id/detect` runs the rule detector and answers `budget`); the review notes and sweep bounds below. |
| R1361 | **Real clips.** Server-side render pipeline: `render-core.ts` (pure: the ffmpeg argument list, the filter graph for crop / moving crop / blur / split shots, the burned-in ASS subtitles, the checks on the finished file), `ffmpeg-run.ts` (one spawn with `-progress pipe:1`, a hard timeout, `nice` on Linux, a 4 KB stderr tail), `render.ts` (`renderClipNow`: claim, read the source through storage as a local path or a signed URL with HTTP ranges, ffprobe, auto framing, render in `os.tmpdir()`, judge the output, thumbnail from the rendered file, upload + Media row inside the storage quota, write `rendered` only while the clip still says what was rendered), `render-sweep.ts` (renders that lost their process go back in the queue, 3 attempts). `CLIP_RENDER` queue job, one render at a time per process. After detection the job moves to stage `render` and the top `settings.target` moments become clips (`auto`) that render on their own; the job reaches review when every one has settled. Schema: `GeneratedClip.aspect`, `renderProgress`, `renderPhase`, `renderAttempts`, `renderHeartbeatAt`, `auto`, `reframeNote`. Candidate ranges are fitted to whole sentences (`fitSentences`) and near-duplicates dropped (`nearSame`). `CLIPPER_OUT_LONG` (640..1920, default 1280) is the output's long side. |
| R1361 cycle 3 | **Production safety.** `CLIPPER_RENDER_MODE` (`off` / `inline`) decides whether this process renders; `jobs.dispatchRender` is the one place a queued clip is sent. A memory guard for inline renders (below), one ffmpeg at a time per process across clip renders, probes and thumbnails (`lib/media/ffmpeg-gate.ts`), the render streamed to storage (`MAX_CLIP_BYTES` 150 MB), `-protocol_whitelist file,http,https,tcp,tls,crypto`, signed source URL for timeout + 300 s, URLs and paths stripped from stored stderr, a superseded or rejected render deleted at once, round-robin render line per creator (24 queued each). Cuts land only on sentence ends (a moment with no sentence end inside `maxSec` is dropped), and the no-AI detector (`momentWindows`) follows sentences, pauses and topic turns instead of fixed slices. |
| R1362 | **Auto framing.** `auto-reframe-core.ts` (pure: faces -> shots, shot cuts, the window per stretch) + `auto-reframe.ts` (`autoShots`: samples frames through ffmpeg and finds faces) + `face/` (a port of pico, MIT; the cascade is read from disk once per process). Framing follows the faces it finds in each shot: it does not know who is speaking, so a two-up shot is framed as a split or a wide window, not switched on the voice. `reframe.mode = "auto"` asks for it; a failure falls back to the whole picture over a blurred copy (or a plain scale when the source is already the right shape) and says so in `reframeNote`. Analysis and the render run one after the other on the same half CPU, so the clip's render timeout includes the analysis budget (45 s). |
| R1328 | Review fixes: a FAILED job keeps its transcript (it can be retried at its stage; nothing re-transcribes), queued jobs nobody started for 7 days are abandoned like quiet running ones (both hold a slot), every delete repeats its condition next to the ids (an approve or a retry between read and write is kept), abandon events are one `createMany` after the loop and the step takes `ABANDON_BATCH` (100) jobs; the budget counts AI detection **runs** (`detected` events, detector `ai`) instead of ledger rows, and a budget that cannot be read fails closed to the rules (`reason: unavailable`); Pip's queue cards show queued and failed, routing sends "the clipper is broken" to help; the scoped pulse (teammate, `?client=`) carries no workspace clipper counts and `GET /api/intelligence/pulse` narrows a scoped teammate; the Monday email's baseline links are absolute; the pulse-style Home renders the card once. |

## Files

- `settings-core.ts`: limits (source up to 2 h / 2 GiB, clips 8..90 s, up to 12 candidates, 2 active jobs per owner),
  `settingsOf` (clamps anything posted), `sourceProblem`, and the job **state machine** `nextState(cur, event)`:
  `queued -start-> running/transcribe -transcribed-> running/detect -detected-> ready/review -reviewed-> ready/done`,
  with `fail`, `retry`, `cancel`. A transition that is not in the table is a 409, never a silent overwrite.
- `reframe-core.ts`: framing maths for every aspect (`ASPECTS`, `outSize`). A `ReframePlan` is `auto` (faces, R1362),
  `crop` (a window slid by `x`/`y`), `pillarbox` (the whole picture over a blurred copy) or `split` (two windows,
  stacked for 9:16 and 1:1, side by side for 16:9; `SPLIT_ZOOM` 0.85, `SPLIT_Y` 0.35, `splitStacked(W, H)`, which the
  preview and the renderer both read). `drawFor(w, h, plan, aspect)` gives integer source and destination rectangles
  for the in-tab preview; `normalizeShots` makes a shot list cover the clip. Framing follows faces per shot: nothing
  here knows who is speaking.
- `candidates-core.ts`: deterministic scoring. `hook .3, selfContained .25, length .2, density .1, personal .15`.
  The personal part comes from the creator's own lifts (`lib/intelligence`, `hintsFor`) and is neutral (0.5) when
  there is no history. `rankCandidates` fits ranges to the settings, drops the lower of two that overlap > 30 %,
  caps at 12 and numbers ranks; `widen` grows a phrase hit to whole lines and at least the shortest clip.
  Every candidate carries a `reason` that reads its own numbers back.
- `copy-core.ts`: `draftCopy(text, title, platforms)` drafts title, hook, caption and hashtags from the clip's own
  sentences. No model: it rewords, never invents. `#shorts` only when YouTube is a target.
- `executor-core.ts`: the pure side of the tab executor. `BROWSER_MAX_SEC` (40 min: the browser decodes the whole
  soundtrack in memory), `browserProblem`, `screenOf(job)` (upload / processing / stalled / failed / review / done),
  `workingWords`, `stalledWords`, `clampRange`, `cuesWithin`, `clipFileName`.
- `render-core.ts` / `render.ts` / `ffmpeg-run.ts` / `render-sweep.ts`: the render pipeline (R1361; see the round row).
  Measured on the test video (30 s clip, blur + subtitles, the heaviest graph): 720x1280 at one thread peaks at
  241 MiB and 0.62-0.95 CPU-s per clip second; 1080x1920 peaks at 335 MiB, too much beside a 320 MB Node heap in a
  512 MB container. Defaults: `CLIPPER_OUT_LONG` 1280, one thread, and since R1508 `superfast` at CRF 24 (see below).
- `jobs.ts` (server-only): the service. Owner-scoped reads, idempotent `createJob` by `clientKey`, `moveJob` through
  the state machine with a conditional update, `saveTranscript` (words in either `{w,s,e}` or `{text,start,end}`
  shape), `detect` (Gemini through `AskJson` when allowed, else `ruleWindows`, said plainly in `detector`),
  `addTextCandidates`, approve/reject/manual, `updateClip` (a timing, reframe or subtitle edit makes the render
  `pending` again and drops the old media), `reportRender`, `clipDownload`, `clipEvents`.

## API (`app/api/clipper`)

| Route | Purpose |
| --- | --- |
| `GET/POST jobs` | List; create (201, or 200 for the same `clientKey`). 400 bad source, 409 too many active. |
| `GET jobs/:id` | Detail: job, source media, cues, candidates, clips. |
| `DELETE jobs/:id` | R1476: delete the video from history: `{ job, trashed, kept, more }` (`more`: over 500 clips, send DELETE again to finish). Clips without a post go to Trash with their files; published clips and clips with a post stay (the video then stays listed with only those, `job` non-null). 409 `RUNNING` while queued or running. |
| `POST jobs/:id/restore` | R1476: Undo: `{ job, restored, lost }`; the clips that delete took come back (`lost` = file already deleted for good). |
| `POST jobs/:id/stage` | Executor reports: `start`, `heartbeat`, `transcribed`, `fail`, `retry`, `reviewed`. |
| `POST jobs/:id/detect` | Rank moments. Gemini when the key, the entitlement (or an AI grant on "other") allow. R1326: `detector` names what ran and `budget` (`{ allowed, reason: ok | calls | money | unavailable, line, spend, cap }`, null without a key or entitlement) says when the daily cap (or a budget read that failed, R1328) made it the rules. |
| `POST jobs/:id/candidates` | Cut by text `{ query }`. |
| `GET/POST jobs/:id/clips` | Clips of a job; manual clip `{ start, end, title }`. |
| `POST jobs/:id/cancel` | Cancel. |
| `POST candidates/:id` | `{ action: approve | reject | render }`. Keep an approved clip, drop the moment, or render a preview clip of it. |
| `GET/PATCH/DELETE clips/:id` | Read, edit, discard. R1476: DELETE of a rendered clip moves it and its file to Trash (`deletedAt`); an unrendered one is discarded as before. 409 `PUBLISHED` / `HAS_POST`. |
| `POST clips/:id/restore` | R1476: back from Trash with its file; its video comes back to history. 410 `FILE_GONE` once the file was deleted for good. |
| `POST clips/:id/render` | R1361 `{ action: "start" }`: queue a server render (202; 503 `NO_RENDERER` when this server has no ffmpeg). The in-tab executor's reports stay: `rendering`, `rendered { mediaId }` (owned video Media), `failed { error }`. |
| `POST clips/:id/keep` | R1361 `{ kept }`: Keep (status `approved`) or un-keep a drafted clip; the same as `PATCH { status }`. |
| `POST jobs/:id/render` | R1361 `{ action: "retry_failed" }`: every failed clip of the job goes back in the queue (202). |
| `POST clips/:id/regenerate` | `{ what: "copy" | "moment" }` (default `copy`): redraft the words, or re-fit the range to whole sentences around the same point and render it again. |
| `GET clips/:id/download` | The rendered Media view (409 until rendered); `?file=1` streams the file as an attachment. |
| `GET clips/:id/events` | Audit trail. |
| `GET clips/:id/publish` | R1323: `{ clip, media, prefill }` for Create (409 `NOT_RENDERED`, 409 `ALREADY_POSTED` + `postId`, 404 `NO_MEDIA`). |
| `GET clips/:id/performance` | R1323: `{ clip, post, platforms[], line }`; summed deltas per destination; a metric the platform never gave is `null`. |

## Executor model

The job table knows an `executor`: `browser` (the tab transcribes with `lib/client/captions.ts`, up to 40 minutes of
video) or `worker`. **Rendering is always the server's** since R1361: the host runs ffmpeg, so clips are cut, framed,
subtitled, encoded, uploaded and stored by `lib/clipper/render.ts` through the `CLIP_RENDER` queue job, one at a time
per process. `JobView.renderer` is `server` or `none`; a server without ffmpeg promises nothing (no auto clips, and a
render request answers 503 `NO_RENDERER`). A job whose executor has not reported for 5 minutes is **stalled** and the
screen offers to resume; a render that lost its process is picked up by the sweep (`sweepRenders`, every tick: no
heartbeat for 3 minutes -> back in the queue, 3 attempts, then `failed` with a plain reason).

## Server render: mode, memory, quota (R1361 cycle 3)

- **Mode.** `CLIPPER_RENDER_MODE=off|inline`. Unset means `off` when `NODE_ENV=production`, `inline` elsewhere.
  `renderer()` is `none` when the mode is off or ffmpeg/ffprobe are missing, else `server`. With `none` nothing
  queues or runs a render: detection ends at review (no auto clips), render routes answer 503 `NO_RENDERER`, and the
  sweep fails any clip still waiting with a plain reason so none stays pending. `dispatchRender` in `jobs.ts` is
  the only `enqueue("CLIP_RENDER")`, so a later `job` mode (a separate worker process) is one branch there.
- **Why off in production.** Render metrics (last 24 h, 12-03): the web service idles at 370-440 MB of its 512 MB;
  one render needs about 240 MB. Rendering inside the web process would take the site down, so production stays
  `off` until renders run in their own process or the plan has the memory.
- **Memory guard (inline, Linux only; a no-op where the files do not exist).** The working set is read from cgroup v2
  (`memory.max`, `memory.current` less `inactive_file` from `memory.stat`), falling back to v1 (`limit_in_bytes`,
  `usage_in_bytes`, `total_inactive_file`). Before ffmpeg starts: when limit - working set is below
  `CLIPPER_MEM_NEED_MB` (default 300) the clip stays queued with "Waiting for server capacity" in `renderError`, no
  attempt used, and after 15 minutes it fails ("This server does not have enough free memory to render clips.").
  While ffmpeg runs, every 500 ms: over limit - 24 MB kills ffmpeg, the attempt fails "ran short of memory" and the
  next attempt is one size smaller (long side 1280 -> 960 -> 854). ffmpeg gets `oom_score_adj` 1000 so the kernel
  picks it, never node. The render ClipEvent stores the peak working set and ffmpeg's VmHWM (`mem`).
- **One ffmpeg at a time.** `withFfmpeg` (a process-wide FIFO gate) wraps `probe()`, `thumbnail()` and every clip
  render (including auto-framing), so a clip render never overlaps a video thumbnail or probe in the same process.
  The gate is not re-entrant: never call `probe()` from inside a render.
- **Quota.** A server render counts against storage bytes while the file exists, but not against the monthly upload
  allowance (`UploadLedger` is bytes the creator uploaded per billing cycle; `reserveUpload(..., { upload: false })`
  and no ledger row). A render that an edit supersedes is deleted at once (file and row, `purgeMedia` via
  `binMedia`) unless a post uses it. R1476: a rendered clip the person deletes or rejects is soft deleted
  (`GeneratedClip.deletedAt`) and its file goes to the storage Trash (`trashMedia`), never purged here; the Trash
  flow keeps or deletes it. Deleted clips and jobs are out of every list, count, download and `/create?clip=`;
  no clip minutes come back. A clip deleted while it renders keeps the finished file, straight into Trash with it.
  A clip deleted while queued leaves the queue; its restore queues it again through the usual checks (renderer,
  plan, RENDER_CAP), or it waits for Render. Retention keeps a deleted video's transcript and moments while any of
  its clip files is still in Trash.

## Render worker (R1366)

- **Mode `job`.** `CLIPPER_RENDER_MODE=job`: the web process never runs ffmpeg for a clip. `renderer()` is `server` when
  `RENDER_API_KEY` and `RENDER_SERVICE_ID` are set (else `none`, with one warning naming the missing variable).
  `dispatchRender` (and the `CLIP_RENDER` handler, as a second guard) only calls `requestWorker`; the clip is already
  pending + queued in the database. Upload probes and thumbnails still run in the web process (they are small).
- **Starting a worker** (`worker.ts requestWorker`, decisions in `worker-core.ts decide`). State is the Setting row
  `clipper.worker` (`renderJobId`, `requestedAt`, `heartbeatAt`, `starts`). Heartbeat under 90 s: alive. A start
  asked for under 4 minutes ago and no newer heartbeat: starting. A job requested under 46 minutes ago with no
  heartbeat: the Render API is asked whether it still runs (unreadable counts as running). Caps: one live worker,
  12 starts per rolling hour, 60 per UTC day (the money guard: Render bills per second). Otherwise the row is claimed
  with a compare-and-set on its value, then `POST /v1/services/{RENDER_SERVICE_ID}/jobs`
  `{startCommand: "sh scripts/clip-worker.sh", planId: CLIPPER_JOB_PLAN}` (15 s timeout); a failed call undoes the
  claim. Errors are scrubbed (no URLs, paths, key or bearer).
- **The worker** (`scripts/clip-worker.sh`, same image and env, 1 CPU / 2 GB): sets `CLIPPER_WORKER=1`,
  `CLIPPER_RENDER_MODE=inline`, its own port (10001) and heap (768 MB; the job inherits the web's 320 MB and port
  10000), `CLIPPER_OUT_LONG` from `CLIPPER_WORKER_OUT_LONG` (default 1920), database `connection_limit=3`; starts
  `next start` on 127.0.0.1 (no db-sync, no cron scheduler; instrumentation starts no sweeper with `CLIPPER_WORKER=1`),
  then POSTs `/api/internal/clipper/worker` (CRON_SECRET bearer) until it answers idle twice 20 s apart or 40 minutes
  pass (or, R1564, the answer has `"held":true`: an Editor export no longer fits before the hard stop and waits for a
  fresh worker), clears its heartbeat (`?bye=1`) and exits. `timeout` caps the whole job at 45 minutes.
- **The route** (404 outside the worker process, 401 without the bearer) calls `drainQueue`: heartbeat every 15 s;
  queued clips of every owner (up to 24 each per round) go through `queueRender`, so the claim, memory guard, three
  attempts, `settleClipJob` and events are the inline path's; each render's wall seconds are booked with
  `recordCost` category `clip_render` for the clip's owner. `idle: true` = there was nothing to render.
- **The sweep** (web, every tick): stalled renders go back to queued as before; queued clips and no worker on its way
  -> `requestWorker("sweep")`.
- A job runs the service's last successful build: deploy the code before switching the mode on.

## Hardening (R1326)

### Retention

Rules in `retention-core.ts`, applied by `retention.ts sweepClipper(now)` every 5 minutes (housekeeping slot):

| What | When | Why |
| --- | --- | --- |
| Running job, no heartbeat for `ABANDON_DAYS` (7); queued job untouched for as long (R1328) | cancelled, `error` = the reason, ClipEvent `abandoned` (one `createMany` after the loop) | frees one of the owner's `ACTIVE_JOBS_MAX` slots (the count includes queued); a stall under 7 days is the creator's to resume |
| `ClipTranscript` | `TRANSCRIPT_RETENTION_DAYS` (90) after the job closed **for good** (cancelled or ready/done; `completedAt`, else `updatedAt`). A FAILED job keeps its transcript (R1328): it can be retried at its stage and detect needs the words; nothing re-transcribes on a retry | the heaviest rows (up to 40k words); clips keep title, copy and plans; afterwards Regenerate copy, Find in words, Add your own clip and approving a leftover candidate answer `NO_TRANSCRIPT` |
| `ClipCandidate` suggested / rejected | `CANDIDATE_RETENTION_DAYS` (30) after close (failed jobs included: a retry detects afresh) | approved candidates stay: a clip's candidate holds the reason and scores feedback learns from |

A job at `ready/review` is the creator's desk and is never pruned. The transcript and candidate steps read at most
`RETENTION_BATCH` (500) ids each and delete by id **and** the same condition (R1328), so a candidate approved or a job
retried between the read and the write is kept; the abandon step takes `ABANDON_BATCH` (100) jobs because it writes per
row, and its update repeats the condition so a heartbeat or a start landing mid-sweep keeps the job. There is no index on
`ClipJob(status, completedAt)` yet; the relation filter scans jobs each tick, which is fine at current size (add
`@@index([status, completedAt])` in both schema files before volume grows).

### Daily AI budget

`budget-core.ts budgetVerdict(spend, cap)`; `budget.ts clipperSpend(userId, now)` counts today's AI detection **runs**
(ClipEvent `detected` with detector `ai` by this actor; R1328, because one run can book 2-3 hedged model calls in the
ledger, or none when a call times out before usage) and sums `inrMinor` for feature `clipper` in the cost ledger
(R1315). Two caps, first hit wins: **calls** (safety net while a model has no unit price and books at ₹0) and
**money**. Defaults 30 runs / ₹40 a UTC day (the reset is 00:00 UTC, 05:30 IST, and the line says so), overridable
with `CLIPPER_DAILY_CALLS` and `CLIPPER_DAILY_INR` (rupees). The cap never blocks a job: detection falls back to the
rules and the response and the `detected` event carry the reason; the studio shows `budget.line` once over the
candidates (`detectNote`). The check precedes the run and the run is counted when it ends, so a day can overshoot by
the runs in flight at once (at most `ACTIVE_JOBS_MAX`). A budget that cannot be read fails **closed** to the rules
(`reason: unavailable`, R1328), never to unlimited AI. Keyed by the user the ledger books (the person detecting).

### Review notes (ownership, RLS)

- Every clipper table carries `ownerId`, and every read and write in `jobs.ts` filters by it (`ownedJob`,
  `ownedClip`, `updateMany({ where: { id, ownerId, ... } })`); routes pass `user.id` (the workspace owner) and
  `realUserId(user)` only for the actor on events. There is no path from a clip id alone to a row.
- Children (`ClipTranscript`, `ClipCandidate`, `GeneratedClip`, `ClipEvent`) repeat `ownerId` instead of trusting the
  join, so a wrong join can only narrow a result, never widen it.
- The database is reached through one Prisma role; Postgres row-level security is not on. If direct access (Supabase
  client, SQL console for staff) is ever added, enable RLS on these five tables with `owner_id = auth.uid()` policies
  and keep the service role for the sweep only; the schema needs no change for that.
- Media: `ClipJob.mediaId` and `GeneratedClip.mediaId` are `SetNull`, so purging a source or a render (account cleanup,
  trash) never orphans a job; `sourceProblem` refuses trashed or already-used media before a job starts.
- Idempotency: `(ownerId, clientKey)` on jobs, `candidateId` and `postId` unique on clips, `updatedAt` compare on
  edits (409 `CONFLICT`), stage flips inside the writing transaction.

### Sweep bounds

Steps of `/api/cron/sweep` this plan added, what bounds each one, and the slot it runs on:

| Step | Slot | Bound |
| --- | --- | --- |
| `sweepPersonal` (features, profiles) | minute % 10 == 2 | 5 owners a run; per owner up to 5 batches of 2000 PostTargets (`refreshFeatures`), `rebuildProfiles` for the workspace plus up to 50 client scopes (5000-row profile and 200-row groupBy pre-reads), then `syncPredictions` |
| `sweepOutcomes` | minute % 10 == 4 | 10 owners a run |
| `sweepBackfill` | minute % 10 == 7 | 5 owners x 100 posts |
| `sweepShared` | every tick | one `findUnique` read; rebuild only when the document is 55 min old; 50k rows, 180 days |
| `sweepClipper` | housekeeping (every 5 min) | abandon: 1 read + up to `ABANDON_BATCH` (100) conditional updates + 1 `createMany`; transcripts and candidates: 1 read x 500 ids + 1 conditional `deleteMany` each |
| `syncPredictions` | inside `sweepPersonal` per owner | scoring in batches of 50, at most 200 attempts; `history()` reads all of the owner's measured rows (unbounded) |

`tests/round-1326-hardening.test.ts` seeds 300 closed jobs (half failed, which keep their transcripts) and times one
`sweepClipper` pass with a 100-row batch under 3 s on SQLite as the regression line, then drains with the default batch;
the abandon step is the only per-row loop and takes `ABANDON_BATCH` jobs a run.

## Clip length, render speed and the bucket (R1508)

**Length.** Every clip is 45 to 55 seconds, about 50 (`SHORT_MIN_SEC` / `SHORT_MAX_SEC` / `SHORT_TARGET_SEC` in
`settings-core.ts`), cut on whole sentences. `fitWindow` / `fitMoment` (candidates-core) grow or trim a pick to the
nearest sentence edges around the 50 s sweet spot and reach at most `REFIT_REACH_SEC` (12 s) past it; a pick the
transcript cannot carry to 45 s is dropped, never padded, and two picks may share at most 15% (`SHARED_MAX`). A source
shorter than 45 s (`MIN_SOURCE_SEC`) is refused with words that say so (`shortSourceLine`), and a long video that
yields fewer clips than asked for says why on the review screen (`view-core.ts shortfallLine`). Jobs saved with the old
15-60 s settings keep them. Bench (real transcripts, run locally, not in the repo): the top 5 averaged 27 s with 1 of 5
in range before, 49 s with 5 of 5 after. `tests/round-1508-clip-length.test.ts` holds the rules on a synthetic talk.

**Encoder.** Measured on a 50 s 1080x1920 crop render, one thread (CPU seconds, SSIM against a slow CRF 16 reference):

| Setting | CPU s | Wall s | MB | SSIM |
| --- | --- | --- | --- | --- |
| `veryfast` CRF 22 (before) | 44.5 | 35 | 19.7 | 0.9902 |
| **`superfast` CRF 24 (now)** | 29.5 | 19 | 23.9 | 0.9901 |
| `ultrafast` CRF 24 | 20.8 | 10 | 36.0 | 0.9837 |
| `h264_qsv` (Intel iGPU) | 11 | 6 | 12.7 | 0.9860 |

Same picture quality for a third less CPU: about 1.5x faster where CPU time is the limit (Render's share), 1.8x
wall time on the bench machine. Two threads cost 32%
more CPU for the same clip, so renders stay one at a time on one thread. `CLIPPER_ENCODER` (env) is `libx264` by
default because Render has no GPU; `auto` tries NVENC, then Quick Sync, each with a 0.2 s test encode (`encoder.ts`;
an ffmpeg build lists NVENC where no NVIDIA card exists), and a GPU encode that fails falls back to libx264 for that
clip and the rest of the process. `CLIPPER_X264_PRESET` / `CLIPPER_X264_CRF` tune libx264.

**Per-stage timings.** `render.ts` logs `probe / reframe / encode / check / upload` milliseconds per clip and stores
them, with the encoder, on the `render_rendered` ClipEvent. A source's ffprobe answer is kept 30 minutes (16 sources)
so the clips of one job probe it once. Measured: face detection is about 2 s of a 50 s clip under Node; the rest of the
reframe stage is reading the source over its signed URL.

**Files the Clipper uses.** The 3-day draft sweep (`trashOrphanMedia`) no longer bins a video a live Clipper job is
cut from or a rendered clip still in the Clipper (`lifecycle.ts inClipper`), nor a saved Content Vault original
(every carousel slide, through its `save_original` download row). A GPU encode that fails, or exits cleanly with a
file that fails the output checks, is encoded again with libx264 (`encoder.ts encodeOrFallback`).

**Bucket reconcile.** `lib/storage/reconcile.ts`, daily from the retention cron (10 s budget, resumable cursor):
objects under `clips/ thumbs/ videos/ images/ docs/` that no Media row, upload session or pending StorageCleanup row
names and that are 2 days old are orphans; Media rows whose object is a different size, or gone, are reported.
`STORAGE_RECONCILE=report` (default) only reports to the admin feed; `delete` removes orphans a week old (younger ones
are only reported, so a database restored a few days back cannot delete newer files) after a fresh re-check,
a failed delete becomes a StorageCleanup row (purpose `orphan`) that `runCleanups` retries, and a page that is mostly
orphans pauses deleting (the database may not own the bucket). Covers, support photos, partner files, profile cards,
backups and `sample/` are never listed.

## YouTube links (R1511, R1512)

A pasted link makes a job at stage `fetch`; the clip worker runs yt-dlp (`lib/clipper/youtube.ts`), stores the file as
the owner's Media and queues the job at `transcribe`. YouTube refuses most data-center addresses ("Sign in to confirm
you're not a bot", HTTP 429), so in production the fetch needs a residential proxy:

- `YTDLP_PROXY`: for yt-dlp only, e.g. `http://LOGIN{session}:PASSWORD@GATEWAY:PORT`. `{session}` (wherever the
  gateway wants its sticky-session name) is filled in per job, attempt and round. YouTube's file links only work from
  the address that asked for them, so the details and the download of one fetch share a session; a refusal moves to a
  fresh session, up to `YT_PROXY_ROUNDS` (3) in all, and a download picks up from the bytes it already has. A proxy
  that says no itself (402/407, unreachable) is "paused on our side", never retried. The URL never reaches a log or
  a job event (`hideProxy`).
- `CLIPPER_YOUTUBE=off`: hides the link box and refuses links (503 `NO_FETCHER`), e.g. while no proxy is set.
- Cost: traffic is billed per GB, so the pick stays at 1080p H.264 at most (plays everywhere, enough for a 9:16 crop)
  and every check that can refuse a video (length, live, private, room) runs on the details, before any download.
  Free accounts (no clip minutes) get `YT_FREE_LINKS` (2) links in 30 days, cancelled and deleted jobs included; paid
  plans get `YT_DAILY_MAX` (10) a day. Each fetch logs one line with its size and route
  (`[clip-fetch] <job> fetched N MB at 1080p in S s, via the proxy (1 address)`), which is the bill to watch.

## Honesty

Candidates are never shown without a reason; the detector is named (`ai` or `rules`); the personal weight only
moves a score when the creator's own history has a measured lift; copy is drafted from the transcript, not invented.
- Test fixture `tests/fixtures/clip-e2e-transcript.json` (the real end-to-end transcript, a third-party podcast) is local-only and never pushed: without it round-1361-moments skips whole and round-1361-render skips only its 3 real-transcript tests.
