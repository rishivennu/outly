import "server-only";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { db } from "../db";
import { env } from "../env";
import { probe, thumbnail, ffmpegTools } from "../media/probe";
import { storage } from "../storage";
import { QuotaError, recordUpload, reserveUpload, sizeColumns, storageUsageFor } from "../storage/quota";
import { roomLeft } from "../storage/quota-core";
import { scrubTail } from "./render-core";
import { HEARTBEAT_EVERY_MS } from "./worker-core";
import { MIN_SOURCE_SEC } from "./settings-core";
import {
  DOWNLOAD_TIMEOUT_MS,
  FETCH_ATTEMPTS_MAX,
  FETCH_FAILED,
  FETCH_NO_WORKER,
  FETCH_STALL_MS,
  FETCH_WAIT_MAX_MS,
  INFO_TIMEOUT_MS,
  PROGRESS_TEMPLATE,
  YT_MAX_BYTES,
  budgetLine,
  fetchProblem,
  fetchProgress,
  infoProblem,
  parseSourceMeta,
  pickFormats,
  progressLine,
  ytFileName,
  type YtInfo,
} from "./youtube-core";

/**
 * R1511: a YouTube link becomes the job's source video. The job starts at stage `fetch` with no media; the clip worker
 * job (or this process, in inline mode) runs yt-dlp: the video's details first (live, private, age, length, formats),
 * then the picked files, merged into one MP4, stored as the owner's Media like an upload (the upload allowance, the
 * per-file cap and the storage room all apply). Then the job is queued at `transcribe` and the creator's tab listens
 * to it exactly as it does after an upload. The web process never runs yt-dlp in job mode: it has no memory to spare.
 */

const BEAT_MS = 10_000;
const HEADROOM = 1.15;

/* ------------------------------------------------------------------ the tool */

let bin: { at: number; path: string | null } | null = null;

/** The yt-dlp binary (YTDLP_PATH, else on PATH), checked once per process (a miss is asked again after 5 minutes). */
export async function ytdlpPath(): Promise<string | null> {
  if (bin && (bin.path || Date.now() - bin.at < 5 * 60_000)) return bin.path;
  const tryOne = (p: string) =>
    new Promise<boolean>((resolve) => {
      try {
        const c = spawn(p, ["--version"], { windowsHide: true, stdio: ["ignore", "ignore", "ignore"], env: childEnv(tmpdir()) });
        const t = setTimeout(() => (c.kill("SIGKILL"), resolve(false)), 20_000);
        c.on("error", () => (clearTimeout(t), resolve(false)));
        c.on("close", (code) => (clearTimeout(t), resolve(code === 0)));
      } catch {
        resolve(false);
      }
    });
  const explicit = env.YTDLP_PATH;
  // A YTDLP_PATH that is set but wrong is a miss (said once), never a silent fall back to whatever is on PATH.
  if (explicit && !existsSync(explicit) && !bin) console.warn("[clip-fetch] YTDLP_PATH is set but there is no file there: fetching is off");
  const path = explicit ? (existsSync(explicit) && (await tryOne(explicit)) ? explicit : null) : (await tryOne("yt-dlp")) ? "yt-dlp" : null;
  bin = { at: Date.now(), path };
  return path;
}

/** Where a fetch can run: the worker job, this process, or nowhere (the link box then says so). */
export async function fetcher(): Promise<"worker" | "inline" | "none"> {
  const w = await import("./worker");
  const mode = w.hostMode();
  if (mode === "off") return "none";
  if (mode === "job" && !w.isWorkerProcess()) return w.workerConfigured() ? "worker" : "none";
  const [y, t] = await Promise.all([ytdlpPath(), ffmpegTools().catch(() => ({ ffmpeg: null, ffprobe: null }))]);
  return y && t.ffmpeg && t.ffprobe ? "inline" : "none";
}

/** yt-dlp needs a JavaScript runtime for YouTube; the one running this server is always there. */
function jsRuntime(): string {
  if (env.YTDLP_JS_RUNTIME) return env.YTDLP_JS_RUNTIME;
  const exe = process.execPath;
  return /bun(\.exe)?$/i.test(exe) ? `bun:${exe}` : `node:${exe}`;
}

function commonArgs(): string[] {
  return [
    "--ignore-config",
    "--no-playlist",
    "--no-color",
    "--socket-timeout",
    "30",
    "--retries",
    "3",
    "--fragment-retries",
    "3",
    "--extractor-retries",
    "2",
    "--cache-dir",
    join(tmpdir(), "outlly-yt-dlp-cache"),
    "--js-runtimes",
    jsRuntime(),
    ...(env.YTDLP_PROXY ? ["--proxy", env.YTDLP_PROXY] : []),
    ...(env.FFMPEG_PATH ? ["--ffmpeg-location", env.FFMPEG_PATH] : []),
  ];
}

type Run = { code: number | null; stdout: string; stderrTail: string; timedOut: boolean; aborted: boolean };

/**
 * What yt-dlp (and the JavaScript runtime it starts for YouTube's player code) may see: no server secrets, its home and
 * temp inside the run's own folder (the onefile build unpacks itself there, so the cleanup takes that too).
 */
function childEnv(home: string): NodeJS.ProcessEnv {
  const e: Record<string, string> = { HOME: home, TMPDIR: home, TEMP: home, TMP: home, USERPROFILE: home, LANG: "C.UTF-8", PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
  for (const k of ["PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "windir", "ComSpec"]) if (process.env[k]) e[k] = process.env[k]!;
  return e as unknown as NodeJS.ProcessEnv; // the app types NODE_ENV as required; the child needs none of it
}

/**
 * The whole tree goes: the onefile build is a bootloader with the real yt-dlp under it, and yt-dlp starts ffmpeg and
 * node. On POSIX the run has its own process group (detached), so one signal to -pid reaches all of them.
 */
function killTree(pid: number | undefined, sig: NodeJS.Signals) {
  if (!pid) return;
  try {
    if (process.platform === "win32") spawn("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true, stdio: "ignore" }).on("error", () => {});
    else process.kill(-pid, sig);
  } catch {}
}

/** One yt-dlp run with a hard timeout; stdout kept up to `maxOut` characters, stderr's last 8 KB. Lines go to `onLine`. */
function runYtdlp(path: string, args: string[], o: { cwd: string; timeoutMs: number; signal?: AbortSignal; maxOut?: number; onLine?: (l: string) => void }): Promise<Run> {
  return new Promise((resolve) => {
    let stdout = "";
    let tail = "";
    let buf = "";
    let timedOut = false;
    let aborted = false;
    const max = o.maxOut ?? 0;
    const posix = process.platform !== "win32";
    const c = spawn(path, args, { cwd: o.cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], detached: posix, env: childEnv(o.cwd) });
    // Whole characters only: a title in Hindi or Telugu split across two chunks stays whole.
    c.stdout.setEncoding("utf8");
    c.stderr.setEncoding("utf8");
    let hard: ReturnType<typeof setTimeout> | null = null;
    let grace: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    const kill = () => {
      killTree(c.pid, "SIGTERM");
      hard ??= setTimeout(() => killTree(c.pid, "SIGKILL"), 5000);
    };
    const t = setTimeout(() => ((timedOut = true), kill()), o.timeoutMs);
    const onAbort = () => ((aborted = true), kill());
    o.signal?.addEventListener("abort", onAbort, { once: true });
    c.stdout.on("data", (s: string) => {
      if (max && stdout.length < max) stdout += s.slice(0, max - stdout.length);
      if (o.onLine) {
        buf += s;
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        for (const l of lines) o.onLine(l);
      }
    });
    c.stderr.on("data", (s: string) => {
      tail = (tail + s).slice(-8192);
    });
    const done = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      if (hard) clearTimeout(hard);
      if (grace) clearTimeout(grace);
      o.signal?.removeEventListener("abort", onAbort);
      // Anything the run left behind (a merge, a JS runtime) goes with it, and its pipes no longer hold this process.
      if (posix) killTree(c.pid, "SIGKILL");
      c.stdout.destroy();
      c.stderr.destroy();
      resolve({ code, stdout, stderrTail: tail, timedOut, aborted });
    };
    c.on("error", (e) => ((tail += `\n${String(e?.message ?? e)}`), done(null)));
    // 'close' waits for the pipes; a child that outlives its parent may hold them, so the exit is enough after a moment.
    c.on("exit", (code) => (grace = setTimeout(() => done(code), 3000)));
    c.on("close", (code) => done(code));
  });
}

/* ------------------------------------------------------------------ dispatch */

const line = new Set<string>();
let chain: Promise<unknown> = Promise.resolve();
export const inFetchLine = (id: string) => line.has(id);

/**
 * Where a queued fetch goes: the worker job in job mode (asked to start if it is not up), else this process's fetch
 * line, one at a time. Inside the worker the drain loop takes every queued fetch, so nothing is handed out there.
 */
export async function dispatchFetch(jobId: string, reason = "youtube"): Promise<boolean> {
  const w = await import("./worker");
  if (w.isWorkerProcess()) return true;
  if (w.hostMode() === "job") {
    const r = await w.requestWorker(reason);
    return r.state !== "unconfigured" && r.state !== "error";
  }
  if ((await fetcher()) === "none") return false;
  if (line.has(jobId)) return true;
  line.add(jobId);
  chain = chain
    .then(() => fetchNow(jobId))
    .catch((e) => console.error("[clip-fetch] line", jobId, scrubTail(String((e as Error)?.stack ?? e))))
    .finally(() => line.delete(jobId));
  return true;
}

/* ------------------------------------------------------------------ the fetch */

class FetchFail extends Error {
  constructor(public reason: string, public detail = "") {
    super(reason);
  }
}

async function jobEvent(jobId: string, ownerId: string, type: string, data: unknown) {
  await db.clipEvent.create({ data: { jobId, ownerId, type, data: JSON.stringify(data).slice(0, 4000) } }).catch(() => {});
}

/** The room this account has for one more upload, and which limit is the tight one. */
async function budgetFor(ownerId: string): Promise<{ bytes: number; why: "storage" | "file" | "tab" }> {
  const u = await storageUsageFor(ownerId);
  const room = roomLeft(u.monthly, u.storage);
  const options: { bytes: number; why: "storage" | "file" | "tab" }[] = [
    { bytes: YT_MAX_BYTES, why: "tab" },
    { bytes: u.maxFileBytes, why: "file" },
    { bytes: room, why: "storage" },
  ];
  return options.reduce((a, b) => (b.bytes < a.bytes ? b : a));
}

export type FetchResult = { ok: true; mediaId: string } | { ok: false; reason: string; gone?: boolean };

/**
 * Claims one queued fetch and runs it to the end: details, pick, download (heartbeat every 10 s, stopped at once when
 * the job is cancelled or deleted), checks, storage, then the job moves to `transcribe`. Never throws.
 */
export async function fetchNow(jobId: string): Promise<FetchResult> {
  const now = new Date();
  const claimed = await db.clipJob.updateMany({ where: { id: jobId, status: "queued", stage: "fetch", deletedAt: null }, data: { status: "running", progress: 0, error: null, heartbeatAt: now, fetchAttempts: { increment: 1 } } });
  if (!claimed.count) return { ok: false, reason: "not queued", gone: true };
  const j = await db.clipJob.findUnique({ where: { id: jobId } });
  if (!j || !j.sourceUrl) return { ok: false, reason: "no job", gone: true };
  const meta = parseSourceMeta(j.sourceMeta);
  const ownerId = j.ownerId;
  // The claim's attempt number fences every later write: a run the sweep gave up on (and another worker took) can
  // never move, fail or report on the job again.
  const attempt = j.fetchAttempts;
  const mine = { id: j.id, status: "running", stage: "fetch", fetchAttempts: attempt, deletedAt: null } as const;
  await jobEvent(j.id, ownerId, "fetch", { attempt });
  let workDir: string | null = null;
  const ac = new AbortController();
  let made: { mediaId: string; keys: string[] } | null = null;
  const started = Date.now();
  let progress = 0;
  // Heartbeat with progress; a job that is no longer running/fetch (cancelled, deleted, failed by the sweep) stops the run.
  const beat = async () => {
    const n = await db.clipJob.updateMany({ where: mine, data: { heartbeatAt: new Date(), progress } }).catch(() => ({ count: 1 }));
    if (!n.count) ac.abort();
  };
  /** Checked before each costly step: a cancel never reserves room, stores or uploads anything. */
  const still = async () => {
    await beat();
    if (ac.signal.aborted) throw new FetchFail("stopped", "aborted");
  };
  const timer = setInterval(() => void beat(), BEAT_MS);
  try {
    const work = (workDir = mkdtempSync(join(tmpdir(), "clip-fetch-")));
    const path = await ytdlpPath();
    if (!path) throw new FetchFail("This server cannot fetch from YouTube right now. Download the video and upload the file instead.", "yt-dlp missing");

    // 1. What the video is.
    const info = await runYtdlp(path, [...commonArgs(), "-J", "--", j.sourceUrl], { cwd: work, timeoutMs: INFO_TIMEOUT_MS, signal: ac.signal, maxOut: 48 * 1024 * 1024 });
    if (info.aborted) throw new FetchFail("stopped", "aborted");
    if (info.timedOut) throw new FetchFail("YouTube took too long to answer. Try again in a few minutes.", info.stderrTail);
    if (info.code !== 0) throw new FetchFail(fetchProblem(info.stderrTail), info.stderrTail);
    let data: YtInfo;
    try {
      data = JSON.parse(info.stdout) as YtInfo;
    } catch {
      throw new FetchFail(FETCH_FAILED, "info json unreadable");
    }
    const bad = infoProblem(data);
    if (bad) throw new FetchFail(bad, "info");
    const duration = data.duration!;

    // 2. Which files, inside the room this account has.
    const budget = await budgetFor(ownerId);
    const pick = pickFormats(data.formats, duration, budget.bytes);
    if (!pick.ok) throw new FetchFail(pick.error || budgetLine(pick.needBytes, budget), `budget ${budget.why} ${budget.bytes}`);
    const title = (typeof data.title === "string" && data.title.trim()) || meta?.title || null;
    await db.clipJob.updateMany({
      where: mine,
      data: { durationSec: duration, sourceMeta: JSON.stringify({ ...(meta ?? { provider: "youtube", videoId: data.id, filed: { uploadedById: null, workspaceKey: null } }), title, channel: data.channel ?? data.uploader ?? meta?.channel ?? null, height: pick.height, bytes: pick.bytes }) },
    });

    // 3. The download. The JSON from step 1 is reused, so YouTube is asked once.
    const infoPath = join(work, "info.json");
    writeFileSync(infoPath, info.stdout);
    info.stdout = "";
    const done: Record<string, number> = {};
    // Never past the room the account has or what the tab can read back (YT_MAX_BYTES), whatever the headroom says.
    const cap = Math.min(budget.bytes, YT_MAX_BYTES, Math.ceil(pick.bytes * HEADROOM) + 8 * 1024 * 1024);
    const dl = await runYtdlp(
      path,
      [...commonArgs(), "--load-info-json", infoPath, "-f", pick.formatSpec, "--merge-output-format", "mp4", "--remux-video", "mp4", "-o", join(work, "source.%(ext)s"), "--newline", "--progress-template", PROGRESS_TEMPLATE, "--no-mtime", "--no-write-thumbnail", "--concurrent-fragments", "1", "--max-filesize", String(cap)],
      {
        cwd: work,
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
        signal: ac.signal,
        onLine: (l) => {
          const p = progressLine(l);
          if (!p) return;
          done[p.formatId] = p.done;
          progress = fetchProgress(done, pick);
          // Whatever the estimate said, the files on disk never pass the cap (a wrong size cannot fill the disk).
          if (Object.values(done).reduce((a, b) => a + b, 0) > cap) ac.abort();
        },
      },
    );
    if (dl.aborted) {
      const left = await db.clipJob.findUnique({ where: { id: j.id }, select: { status: true, stage: true, deletedAt: true, fetchAttempts: true } });
      if (!left || left.status !== "running" || left.stage !== "fetch" || left.deletedAt || left.fetchAttempts !== attempt) throw new FetchFail("stopped", "aborted");
      throw new FetchFail("That video came out bigger than YouTube said, so the fetch stopped. Try again, or upload the file.", "over cap");
    }
    if (dl.timedOut) throw new FetchFail("The download from YouTube took too long. Try again in a few minutes, or upload the file.", dl.stderrTail);
    if (dl.code !== 0) throw new FetchFail(fetchProblem(dl.stderrTail), dl.stderrTail);
    const file = readdirSync(work).find((f) => /^source\.mp4$/i.test(f));
    if (!file) throw new FetchFail(FETCH_FAILED, `no output: ${readdirSync(work).join(",")}`);
    const out = join(work, file);
    const size = statSync(out).size;
    if (size <= 0 || size > cap) throw new FetchFail("That video came out bigger than YouTube said, so the fetch stopped. Try again, or upload the file.", `size ${size} cap ${cap}`);

    // 4. Is it a real, whole video?
    progress = 0.99;
    await still();
    const pr = await probe(out).catch(() => null);
    if (!pr?.duration || !pr.width || !pr.height) throw new FetchFail("The video from YouTube could not be read. Try again, or upload the file.", JSON.stringify(pr));
    if (pr.duration < Math.min(MIN_SOURCE_SEC, duration * 0.9)) throw new FetchFail("Only part of the video arrived from YouTube. Try again in a few minutes.", `got ${pr.duration} of ${duration}`);
    const thumbPath = join(work, "thumb.jpg");
    const hasThumb = await thumbnail(out, thumbPath, Math.min(10, pr.duration / 3)).then(() => existsSync(thumbPath), () => false);

    // 5. Stored like an upload: the allowance, the per-file cap and the room apply.
    const id = randomUUID();
    const key = `videos/${ownerId}/${id}.mp4`;
    const thumbKey = hasThumb ? `thumbs/${ownerId}/${id}.jpg` : null;
    const filed = meta?.filed ?? { uploadedById: null, workspaceKey: null };
    let media: { id: string; userId: string };
    await still();
    try {
      media = await reserveUpload(ownerId, size, (tx) =>
        tx.media.create({ data: { userId: ownerId, originalFilename: ytFileName(title, meta?.videoId ?? String(data.id ?? "video")), storageKey: key, mimeType: "video/mp4", ...sizeColumns(size), duration: pr.duration, width: pr.width, height: pr.height, status: "uploading", uploadedById: filed.uploadedById, workspaceKey: filed.workspaceKey } }),
      );
    } catch (e) {
      if (e instanceof QuotaError) throw new FetchFail(e.message, e.code ?? "quota");
      throw e;
    }
    made = { mediaId: media.id, keys: [key, ...(thumbKey ? [thumbKey] : [])] };
    await still();
    try {
      if (storage.putFile) await storage.putFile(key, out, "video/mp4", cap);
      else await storage.put(key, Readable.toWeb(createReadStream(out)) as ReadableStream<Uint8Array>, "video/mp4", cap);
      if (thumbKey) await storage.put(thumbKey, await readFile(thumbPath), "image/jpeg");
    } catch (e) {
      throw new FetchFail("The video could not be saved to storage. Try again in a few minutes.", String((e as Error)?.message ?? e));
    }
    // 6. The file turns ready and the job moves on together, only if it is still this run's fetch. Otherwise (a cancel,
    // a delete, another worker's claim) nothing changed and the catch drops the row and its files: no orphan Media.
    const mediaId = media.id;
    const moved = await db.$transaction(async (tx) => {
      const n = await tx.clipJob.updateMany({ where: mine, data: { status: "queued", stage: "transcribe", mediaId, durationSec: pr.duration, progress: 0, error: null, heartbeatAt: new Date() } });
      if (!n.count) return false;
      await tx.media.update({ where: { id: mediaId }, data: { status: "ready", ...(thumbKey ? { thumbnailKey: thumbKey } : {}) } });
      return true;
    });
    if (!moved) throw new FetchFail("stopped", "the job moved on");
    made = null;
    // Counted against the monthly upload allowance once the job has the file, like a finished upload (keyed by the media id).
    await recordUpload(media, size).catch((e) => console.error("[clip-fetch] ledger", j.id, scrubTail(String((e as Error)?.message ?? e))));
    await jobEvent(j.id, ownerId, "fetched", { mediaId: media.id, bytes: size, height: pick.height, formats: pick.ids, seconds: Math.round((Date.now() - started) / 1000) });
    console.info(`[clip-fetch] ${j.id} fetched ${Math.round(size / 1048576)} MB at ${pick.height}p in ${Math.round((Date.now() - started) / 1000)} s`);
    return { ok: true, mediaId: media.id };
  } catch (e) {
    const fail = e instanceof FetchFail ? e : new FetchFail(/enospc|no space/i.test(String((e as Error)?.message)) ? "The server ran out of disk space while fetching. Try again in a few minutes." : FETCH_FAILED, String((e as Error)?.stack ?? e));
    // A commit that went through but reported an error (the connection dropped after COMMIT): the job has the file.
    if (made && (await db.clipJob.count({ where: { id: j.id, mediaId: made.mediaId } }).catch(() => 0))) made = null;
    if (made) {
      // Still ours alone (no job points at it yet): the row and its files go together.
      await db.media.deleteMany({ where: { id: made.mediaId } }).catch(() => {});
      for (const k of made.keys) await storage.remove(k).catch(() => {});
    }
    if (fail.reason === "stopped") return { ok: false, reason: "stopped", gone: true };
    console.warn(`[clip-fetch] ${j.id} failed: ${fail.reason}`, scrubTail(fail.detail.slice(-1500)));
    const n = await db.clipJob.updateMany({ where: mine, data: { status: "failed", error: fail.reason.slice(0, 300), progress: 0 } }).catch(() => ({ count: 0 }));
    if (!n.count) return { ok: false, reason: fail.reason, gone: true };
    await jobEvent(j.id, ownerId, "fetch_failed", { error: fail.reason, detail: scrubTail(fail.detail.slice(-1500)) });
    return { ok: false, reason: fail.reason };
  } finally {
    clearInterval(timer);
    ac.abort();
    if (workDir) {
      try {
        rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
      } catch (e) {
        console.warn("[clip-fetch] could not clear", j.id, String((e as Error)?.message ?? e));
      }
    }
  }
}

let fetching = false;

/**
 * Worker process: every queued fetch, oldest first, one at a time, while there is time left for one more whole
 * download before `deadline`. Returns how many it ran (0 = there was nothing to fetch).
 */
export async function drainFetches(deadline: number): Promise<number> {
  if (fetching) return 0;
  fetching = true;
  let n = 0;
  const tried = new Set<string>();
  const w = await import("./worker");
  let alive: ReturnType<typeof setInterval> | null = null;
  try {
    while (Date.now() + DOWNLOAD_TIMEOUT_MS + 2 * 60_000 < deadline) {
      const next = await db.clipJob.findFirst({ where: { status: "queued", stage: "fetch", deletedAt: null, ...(tried.size ? { id: { notIn: [...tried] } } : {}) }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true } });
      if (!next) break;
      tried.add(next.id);
      // The worker row stays fresh through a long download (drainQueue's beat stops once it has no clips), so the
      // web side neither asks for another worker nor says this one is idle.
      if (!alive && w.isWorkerProcess()) {
        await w.heartbeat().catch(() => {});
        alive = setInterval(() => void w.heartbeat().catch(() => {}), HEARTBEAT_EVERY_MS);
      }
      await fetchNow(next.id).catch((e) => console.error("[clip-fetch] drain", next.id, scrubTail(String((e as Error)?.stack ?? e))));
      n++;
    }
  } catch (e) {
    console.error("[clip-fetch] drain", scrubTail(String((e as Error)?.stack ?? e)));
  } finally {
    if (alive) clearInterval(alive);
    fetching = false;
  }
  return n;
}

/**
 * On every sweep tick: a fetch whose worker went quiet goes back in line (up to FETCH_ATTEMPTS_MAX, then it fails in
 * plain words), and queued fetches nobody holds are handed out again (job mode: a worker is asked for).
 */
export async function sweepFetches(now = new Date()) {
  const cutoff = new Date(now.getTime() - FETCH_STALL_MS);
  let requeued = 0;
  let failed = 0;
  const stale = await db.clipJob.findMany({ where: { status: "running", stage: "fetch", OR: [{ heartbeatAt: { lt: cutoff } }, { heartbeatAt: null }] }, select: { id: true, ownerId: true, heartbeatAt: true, fetchAttempts: true, deletedAt: true, sourceMeta: true }, take: 20 });
  for (const j of stale) {
    if (line.has(j.id)) continue;
    if (j.deletedAt) {
      // Deleted while its worker was gone: it ends here, never back in line.
      await db.clipJob.updateMany({ where: { id: j.id, status: "running", stage: "fetch", heartbeatAt: j.heartbeatAt }, data: { status: "cancelled", completedAt: now } });
      continue;
    }
    const tries = j.fetchAttempts - (parseSourceMeta(j.sourceMeta)?.retryBase ?? 0);
    const give = tries >= FETCH_ATTEMPTS_MAX;
    const won = await db.clipJob.updateMany({
      where: { id: j.id, status: "running", stage: "fetch", heartbeatAt: j.heartbeatAt },
      data: give ? { status: "failed", error: `Fetching stopped ${tries} times before it finished. Try again, or upload the file.` } : { status: "queued", heartbeatAt: now, progress: 0 },
    });
    if (!won.count) continue;
    await jobEvent(j.id, j.ownerId, give ? "fetch_failed" : "fetch_requeued", { reason: "no heartbeat", attempts: j.fetchAttempts });
    if (give) failed++;
    else requeued++;
  }
  // Queued an hour (no worker came: start caps, start errors, the mode changed) and not in this process's line: it
  // fails in plain words, so the screen stops waiting and the job's slot is free again. Any queueing touches updatedAt.
  const late = await db.clipJob.findMany({ where: { status: "queued", stage: "fetch", updatedAt: { lt: new Date(now.getTime() - FETCH_WAIT_MAX_MS) } }, select: { id: true, ownerId: true, updatedAt: true }, take: 20 });
  for (const j of late) {
    if (line.has(j.id)) continue;
    const won = await db.clipJob.updateMany({ where: { id: j.id, status: "queued", stage: "fetch", updatedAt: j.updatedAt }, data: { status: "failed", error: FETCH_NO_WORKER, progress: 0 } });
    if (!won.count) continue;
    await jobEvent(j.id, j.ownerId, "fetch_failed", { reason: "never started" });
    failed++;
  }
  const waiting = await db.clipJob.findMany({ where: { status: "queued", stage: "fetch", deletedAt: null }, select: { id: true }, orderBy: { createdAt: "asc" }, take: 20 });
  const w = await import("./worker");
  if (waiting.length && !w.isWorkerProcess()) {
    if (w.hostMode() === "job") {
      const s = await w.workerState();
      if (s.worker === "idle") await w.requestWorker("sweep-fetch");
    } else for (const j of waiting) if (!line.has(j.id)) await dispatchFetch(j.id, "sweep");
  }
  return { requeued, failed, waiting: waiting.length };
}

/* ------------------------------------------------------------------ the web side */

/**
 * A quick check from the web process before a job is made: YouTube's oEmbed answers in about 200 ms with the title,
 * and a 400/404 means the link names no video. Anything else (private, embedding off, a timeout) is left to the
 * fetch, which says exactly what is wrong.
 */
export async function oembed(url: string): Promise<{ found: boolean; title: string | null; channel: string | null }> {
  try {
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(4000), redirect: "error", headers: { accept: "application/json" } });
    if (r.status === 400 || r.status === 404) return { found: false, title: null, channel: null };
    if (!r.ok) return { found: true, title: null, channel: null };
    const o = (await r.json().catch(() => ({}))) as { title?: unknown; author_name?: unknown };
    return { found: true, title: typeof o.title === "string" ? o.title.slice(0, 200) : null, channel: typeof o.author_name === "string" ? o.author_name.slice(0, 120) : null };
  } catch {
    return { found: true, title: null, channel: null };
  }
}
