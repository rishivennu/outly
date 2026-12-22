# Outlly Studio: audit and Phase 1 plan

Source: the "Outlly Studio master implementation prompt" (41 sections, 6 phases). This file covers the audit the
prompt asks for first and the plan for Phase 1. Nothing here is built yet.

## 1. What the prompt assumes vs what Outlly has

| The prompt assumes | What is really there |
| --- | --- |
| An RTX 3060 (12 GB) render worker, NVENC/NVDEC, CUDA | No NVIDIA GPU anywhere: the dev laptop has Intel graphics, the Render service and its jobs are CPU only. "NVIDIA" in Outlly today is NVIDIA's hosted LLM API (Nemotron), not GPUs. |
| A video processing backend to reuse | Yes: the Clipper's server render pipeline. |
| Redis + BullMQ | BullMQ code exists and runs only when REDIS_URL is set. Production has no Redis (the paid worker + Redis in render.yaml is commented out). |
| Plans Free / Creator / Studio / Pro | Live plans are Free / Starter / Creator / Studio / Agency. "Studio" is already a plan name. |

## 2. What Phase 1 reuses (no duplicates)

- **Uploads and storage:** resumable R2 multipart upload sessions (`lib/media/upload-session.ts`), `Media` rows,
  storage quota (`reserveUpload`), Trash and lifecycle, workspace reach (`lib/media/reach.ts`). Studio projects point
  at existing `Media` rows; a source is never copied.
- **Media analysis:** `lib/media/probe.ts` (ffprobe), thumbnails (`lib/media/thumb-*`), one ffmpeg at a time per
  process (`lib/media/ffmpeg-gate.ts`).
- **Rendering:** the Clipper's pure argument builder and output checks (`lib/clipper/render-core.ts`), the ffmpeg
  runner with progress and hard timeout (`ffmpeg-run.ts`), the encoder probe that picks NVENC or Quick Sync when a GPU
  really works and libx264 otherwise (`encoder.ts`), and the Render one-off job worker (`worker.ts`, 1 CPU / 2 GB,
  billed per second) with its sweep and 3 retries (`render-sweep.ts`).
- **Captions (Phase 3):** Caption Studio transcription, word/cue shapes, ASS burn-in.
- **Reframe (Phase 3):** the Clipper's face framing (`lib/clipper/face`, `auto-reframe-*`).
- **Publishing:** the `/create?clip=<id>` hand-off pattern becomes `/create?studio=<renderId>`.
- **Allowances:** the `Plan.clipMinutes` reserve-then-count pattern becomes render minutes.

## 3. Measured 4K encode speed (CPU)

Dev laptop, one thread (roughly one Render job CPU), a 1080x1920 reel upscaled to 2160x3840:

| Encoder | Frames per second | A 60 s reel at 30 fps (1,800 frames) |
| --- | --- | --- |
| H.264 libx264 veryfast | 8.6 | about 3.5 min |
| H.264 libx264 faster | 5.2 | about 6 min |
| H.265 libx265 ultrafast | 5.5 | about 5.5 min |
| H.265 libx265 fast | 2.2 | about 14 min |

Render's shared CPU is likely slower than the laptop's core. Phase 1 ends with the same bench on a real Render job,
plus the cost per rendered minute from Render's per-second billing. No speed or cost is promised before that.

## 4. Recommendation: render on Render CPU jobs now, add GPU workers later

4K exports run as Render one-off jobs like the Clipper (2 CPU / 4 GB job size for 4K so frames fit in memory).
H.264 is the default; H.265 is offered with a "slower" note. A GPU machine joins later as a second worker on the same
job table: the encoder probe already switches to NVENC when one works, so nothing in the editor changes.

## 5. Phase 1 design

- **Project document:** versioned JSON (`schemaVersion: 1`). Times are integer microseconds, snapped to the project
  frame rate, never pixels. Tracks: one main video track, one overlay track (text and images), two audio tracks
  (source audio and music). Clips hold `mediaId`, source in/out, timeline start, transform (x, y, scale, rotation,
  flip, crop), opacity, volume, fades. Full multi-track comes in Phase 2.
- **Tables:** `StudioProject` (owner, workspace, name, canvas, fps, doc JSON, revision, archivedAt, deletedAt),
  `StudioProjectVersion` (snapshots; autosave keeps the last N plus named saves), `StudioProxy` (per media: proxy
  key, thumbnail strip key, waveform key, status), `StudioRender` (frozen revision, settings, status, stage,
  progress, attempts, heartbeat, output mediaId, idempotency key). Schema edits also go in
  `prisma/schema.template.prisma`.
- **Saving:** debounced autosave (PATCH with the revision it was based on; a stale revision is a 409 with a merge
  prompt, never a silent overwrite), local copy in IndexedDB for crash recovery, undo/redo as command history.
- **Proxies:** a job writes a 720p H.264 proxy with a 1 s keyframe interval (fast seeking), a thumbnail strip and
  waveform peaks. The editor plays proxies; the export reads the originals.
- **Preview:** a `<video>` per visible clip, composited on a canvas (WebGL2 when available, 2D canvas otherwise);
  Web Audio for volume and fades. WebCodecs only as an optional speed-up.
- **Text that matches on export:** one pure layout engine turns a text object into SVG. The browser shows that SVG;
  the export rasterises the same SVG with `sharp` at the export size and overlays it with ffmpeg. Fonts ship in the
  repo and are installed in the Docker image, so both sides use the same files.
- **Export:** a pure function turns the frozen revision into one ffmpeg filter graph (trim, setpts, concat,
  crop/scale/rotate/flip, pad to canvas, PNG overlays with enable windows, audio volume, fades, mix, a limiter).
  Only allowlisted operations exist, so neither users nor the AI can pass raw ffmpeg arguments. The output is checked
  with ffprobe (width, height, codec, frame rate, duration, audio present), uploaded as a `Media` row inside the
  storage quota, and a notification goes out. When a source is smaller than the export size, the modal says it will
  be upscaled.
- **Entitlements:** proposed defaults, editable in Admin > Pricing: Free 720p, Starter and Creator 1080p, Studio and
  Agency 4K. Render minutes are reserved before a job and settled after; a retry is never charged twice.
- **Feature flag:** `STUDIO_ENABLED` plus an admin-only switch, so nothing shows to users until the import-to-export
  flow passes on production.

## 6. Phase 1 rounds (each one tested and pushed on its own, behind the flag)

1. Schema, project API, project dashboard (create, import from Media Library, search, sort, rename, duplicate,
   archive, delete, resume), Studio entry in the sidebar.
2. Media pipeline: proxy, thumbnail strip, waveform job; metadata endpoint; failure and retry states.
3. Editor shell: toolbar, side panels, preview with safe areas and aspect ratios, timeline with trim, split,
   delete, move and snap, undo/redo, keyboard shortcuts (not while typing), autosave, crash recovery.
4. Transform, crop, rotate, flip, speed; text overlays; audio volume and fades.
5. Export: modal, render job, export manager (real progress, cancel, retry, download, save to Media Library, open in
   Create), 4K H.264 and H.265.
6. End-to-end checks: 720p, 1080p and 4K sources, variable frame rate, rotation metadata, no-audio files; genuine
   3840x2160 and 2160x3840 exports verified with ffprobe; Render benchmark and cost per minute; report.

Not in Phase 1: transitions, colour, keyframes, brand kits, every AI feature, Android editor, GPU workers.
