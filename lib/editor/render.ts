import "server-only";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import type { EditorRender } from "@prisma/client";
import { db } from "../db";
import { storage } from "../storage";
import { QuotaError, reserveUpload, sizeColumns } from "../storage/quota";
import { ffmpegTools } from "../media/probe";
import { probeJson, runTool } from "../clipper/ffmpeg-run";
import { failureReason, scrubTail } from "../clipper/render-core";
import { docMediaIds, parseDoc, pLabel, US } from "./doc-core";
import { EXPORT_ATTEMPTS_MAX, EXPORT_TIMEOUT_MS, ExportProblem, FILTERS, exportArgs, exportFilename, graphFilters, judgeExport, outputProbeArgs, planExport, type Facts, type OutputProbe } from "./export-core";
import { FONT_FILES, textSvg } from "./text-core";
import { MediaProblem, factOf, parseInfo, readInfo, sourceFor } from "./media";
import { parseStoredSettings, releaseMinutes } from "./export";

/**
 * R1564: one Editor export, start to finish, in the process that drains the queue (lib/editor/export.ts).
 *
 *   preparing  the timeline from the row, each file read for its true size, length and sound, photos and text
 *              drawn as PNGs (sharp, with the fonts Outlly ships), the plan made (lib/editor/export-core.ts)
 *   rendering  one ffmpeg run; its progress is the row's, every few seconds, with a heartbeat. A cancel is seen at
 *              the next check and stops ffmpeg there
 *   checking   ffprobe on the file: size, codec, frame rate, length within a frame, sound
 *   saving     a Media row inside the storage quota (not an upload: the monthly upload allowance does not apply),
 *              the file and a thumbnail stored, the row marked done, the person told
 *
 * A failure that trying again could fix (ffmpeg killed, storage busy) puts the export back in line still holding its
 * minutes, at most EXPORT_ATTEMPTS_MAX runs; any other failure ends it and gives the minutes back.
 */

/** No export is kept larger than this (a 3-hour 4K export at high quality is about this big). */
export const EXPORT_BYTES_MAX = 8 * 1024 ** 3;
const CHECK_EVERY_MS = 3_000;
const BEAT_EVERY_MS = 15_000;

class ExportFail extends Error {
  final: boolean;
  log?: string;
  constructor(message: string, final: boolean, log?: string) {
    super(message);
    this.final = final;
    this.log = log;
  }
}

let fontsReady: Promise<void> | null = null;
/**
 * libvips finds a font for an SVG through fontconfig, which knows only the system's fonts. Drawing one letter with
 * each shipped font file once registers that file for this process, so every SVG after it finds Poppins, Bebas Neue
 * and Noto Sans Telugu by name.
 */
export function primeFonts(): Promise<void> {
  if (!fontsReady) {
    fontsReady = (async () => {
      const sharp = (await import("sharp")).default;
      for (const f of FONT_FILES) {
        const file = resolve(process.cwd(), f.dir, f.file);
        if (!existsSync(file)) {
          console.warn("[editor-export] font missing", f.file);
          continue;
        }
        await sharp({ text: { text: "a", font: f.family, fontfile: file } }).png().toBuffer().catch((e) => console.warn("[editor-export] font", f.file, String(e)));
      }
    })();
  }
  return fontsReady;
}

async function putFile(key: string, file: string, type: string, max: number) {
  if (storage.putFile) return storage.putFile(key, file, type, max);
  const body = storage.localPath ? (Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>) : await readFile(file);
  return storage.put(key, body, type, max);
}

async function readAll(key: string): Promise<Buffer> {
  const { stream } = await storage.read(key);
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(c as Buffer);
  return Buffer.concat(parts);
}

/** The bell (and a phone notification) when an export is done or has failed for good. Never throws. */
export async function tellOwner(r: Pick<EditorRender, "id" | "ownerId" | "projectId" | "name">, outcome: "done" | "failed", p?: number) {
  const { notify } = await import("../retention/notices");
  const name = r.name.trim() || "Your project";
  const n =
    outcome === "done"
      ? { tone: "info" as const, title: `${name} is exported`, body: `The ${p ? `${pLabel(p)} ` : ""}video is in your Media Library, ready to post or download.`, action: "Open project", key: `editor-export:${r.id}:done` }
      : { tone: "warn" as const, title: `${name} didn't export`, body: "Open the project to see why and try again. The minutes it held were given back.", action: "Open project", key: `editor-export:${r.id}:failed` };
  await notify(r.ownerId, { kind: "editor_export", href: `/editor/${r.projectId}`, ...n }).catch((e) => console.error("[editor-export] notify", r.id, String(e)));
}

export type RenderOutcome = "done" | "failed" | "requeued" | "canceled" | "skipped";

export async function renderExport(id: string): Promise<RenderOutcome> {
  const now = new Date();
  const took = await db.editorRender.updateMany({ where: { id, status: "queued", cancelRequested: false }, data: { status: "running", stage: "preparing", progress: 0, attempts: { increment: 1 }, heartbeatAt: now, startedAt: now, error: null } });
  if (!took.count) return "skipped";
  const row = await db.editorRender.findUnique({ where: { id } });
  if (!row) return "skipped";
  const work = mkdtempSync(join(tmpdir(), "editor-export-"));
  const stop = new AbortController();
  let progress = 0;
  let stage = "preparing";
  let lastBeat = 0;
  let canceled = false;
  let checking = false;
  const check = async () => {
    if (checking) return;
    checking = true;
    try {
      const beat = Date.now() - lastBeat >= BEAT_EVERY_MS;
      if (beat) lastBeat = Date.now();
      const r = await db.editorRender.findUnique({ where: { id }, select: { cancelRequested: true, status: true } });
      if (r?.cancelRequested && stage !== "saving") {
        canceled = true;
        stop.abort();
      }
      if (beat || stage === "rendering") await db.editorRender.updateMany({ where: { id, status: "running" }, data: { progress, stage, ...(beat ? { heartbeatAt: new Date() } : {}) } });
    } catch {
      /* the next check tries again */
    } finally {
      checking = false;
    }
  };
  const timer = setInterval(() => void check(), CHECK_EVERY_MS);
  const to = async (s: string, p = 0) => {
    stage = s;
    progress = p;
    lastBeat = Date.now();
    await db.editorRender.updateMany({ where: { id, status: "running" }, data: { stage: s, progress: p, heartbeatAt: new Date() } });
    if (canceled) throw new ExportFail("canceled", true);
  };
  const t0 = Date.now();
  let made: { mediaId: string; keys: string[] } | null = null;
  try {
    const settings = parseStoredSettings(row.settings);
    const parsed = parseDoc(row.doc);
    if (!parsed.ok) throw new ExportFail("This project can't be read. Open it in the Editor and save it again.", true);
    const doc = parsed.doc;
    const tools = await ffmpegTools();
    if (!tools.ffmpeg || !tools.ffprobe) throw new ExportFail("This server can't make videos right now. Try again later.", false, "ffmpeg missing");

    // Every file as it really is (the working copy's reading when there is one, else the file itself).
    const ids = docMediaIds(doc);
    const files = ids.length ? await db.media.findMany({ where: { id: { in: ids }, userId: row.ownerId, deletedAt: null, originalGoneAt: null, status: "ready" } }) : [];
    const byId = new Map(files.map((m) => [m.id, m]));
    if (ids.some((i) => !byId.has(i))) throw new ExportFail("A file this project uses was deleted from your Media Library. Remove it from the timeline, then export again.", true);
    const proxies = new Map((await db.editorProxy.findMany({ where: { mediaId: { in: ids }, status: "ready" } })).map((p) => [p.mediaId, p]));
    const facts: Facts = {};
    for (const m of files) {
      const info = proxies.has(m.id) ? parseInfo(proxies.get(m.id)!.info) : null;
      try {
        facts[m.id] = factOf(m, info ?? (await readInfo(m, tools.ffprobe)));
      } catch (e) {
        if (e instanceof MediaProblem) throw new ExportFail(`${m.originalFilename}: ${e.message}`, e.final);
        throw e;
      }
    }
    let plan;
    try {
      plan = planExport(doc, settings, facts);
    } catch (e) {
      if (e instanceof ExportProblem) throw new ExportFail(e.message, true);
      throw e;
    }
    const outside = graphFilters(plan.graph).filter((f) => !(FILTERS as readonly string[]).includes(f));
    if (outside.length) throw new ExportFail("The export couldn't be put together. Try again; if it keeps failing, tell support.", true, `filters outside the list: ${outside.join(",")}`);

    // Photos and text become PNGs.
    const sharp = (await import("sharp")).default;
    if (plan.inputs.some((i) => i.kind === "text")) await primeFonts();
    const inputs: string[] = [];
    for (const inp of plan.inputs) {
      if (inp.kind === "media") inputs.push(await sourceFor(byId.get(inp.mediaId)!.storageKey, Math.ceil(EXPORT_TIMEOUT_MS / 1000) + 600));
      else if (inp.kind === "image") {
        const file = join(work, inp.file);
        await sharp(await readAll(byId.get(inp.mediaId)!.storageKey)).rotate().resize({ width: inp.maxW, height: inp.maxH, fit: "inside", withoutEnlargement: true }).png().toFile(file);
        inputs.push(file);
      } else {
        const file = join(work, inp.file);
        await sharp(Buffer.from(textSvg(inp.text, inp.style, inp.canvasWidth, inp.scale).svg)).png().toFile(file);
        inputs.push(file);
      }
      if (canceled) throw new ExportFail("canceled", true);
    }
    const graphFile = join(work, "graph.txt");
    writeFileSync(graphFile, plan.graph);
    const out = join(work, "export.mp4");

    await to("rendering", 0);
    const total = plan.frames / plan.fps;
    const run = await runTool(tools.ffmpeg, exportArgs(plan, settings, { inputs, out, graphFile }), {
      cwd: work,
      timeoutMs: EXPORT_TIMEOUT_MS,
      signal: stop.signal,
      oomFirst: true,
      onProgress: (s) => {
        progress = Math.min(1, Math.max(progress, s / total));
      },
    });
    if (canceled || run.aborted) throw new ExportFail("canceled", true);
    if (run.code !== 0 || !existsSync(out)) {
      // Killed from outside (memory, a restart) is worth another go; ffmpeg refusing the job is not.
      const killed = run.code === null || run.code === 137 || run.code === 255;
      throw new ExportFail(run.timedOut ? "The export took too long. Try a shorter video or a smaller size." : failureReason(run.stderrTail, { timedOut: run.timedOut, code: run.code }), !killed || run.timedOut, run.stderrTail);
    }

    await to("checking", 1);
    const probe = await probeJson(tools.ffprobe, outputProbeArgs(out), 60_000);
    const bad = probe.json ? judgeExport(probe.json as OutputProbe, { width: plan.width, height: plan.height, fps: plan.fps, frames: plan.frames, codec: settings.codec, audio: true }) : "unreadable";
    if (bad) throw new ExportFail("The finished video didn't pass its checks. Try again.", false, bad);
    const size = statSync(out).size;
    if (size > EXPORT_BYTES_MAX) throw new ExportFail("The finished video is too big to keep. Export a smaller size or a lower quality.", true);
    const thumb = join(work, "thumb.jpg");
    const t = await runTool(tools.ffmpeg, ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-ss", String(Math.min(1, total / 2)), "-f", "mp4", "-i", out, "-frames:v", "1", "-vf", "scale='min(720,iw)':-2", "-q:v", "3", thumb], { cwd: work, timeoutMs: 60_000, oomFirst: true });
    const hasThumb = t.code === 0 && existsSync(thumb);

    await to("saving", 1);
    const uuid = randomUUID();
    const key = `videos/${row.ownerId}/${uuid}.mp4`;
    const thumbKey = hasThumb ? `thumbs/${row.ownerId}/editor-${uuid}.jpg` : null;
    let media: { id: string };
    try {
      media = await reserveUpload(
        row.ownerId,
        size,
        (tx) => tx.media.create({ data: { userId: row.ownerId, originalFilename: exportFilename(row.name, settings.p), storageKey: key, mimeType: "video/mp4", ...sizeColumns(size), duration: plan.frames / plan.fps, width: plan.width, height: plan.height, status: "uploading", uploadedById: row.createdById } }),
        new Date(),
        { upload: false },
      );
    } catch (e) {
      if (e instanceof QuotaError) throw new ExportFail("Your storage is full. Free some space or change your plan, then try again.", true, e.message);
      throw e;
    }
    made = { mediaId: media.id, keys: [key, ...(thumbKey ? [thumbKey] : [])] };
    try {
      await putFile(key, out, "video/mp4", EXPORT_BYTES_MAX);
      if (thumbKey) await storage.put(thumbKey, await readFile(thumb), "image/jpeg");
    } catch (e) {
      throw new ExportFail("The video couldn't be saved to storage. Try again.", false, String((e as Error)?.message ?? e));
    }
    await db.media.update({ where: { id: media.id }, data: { status: "ready", ...(thumbKey ? { thumbnailKey: thumbKey } : {}) } });
    made = null;
    // R1602: the export speaks its sources' language, so Create's captions start from it without hearing it again.
    await import("../captions/multilingual").then((m) => m.inheritLanguage(row.ownerId, ids, media.id)).catch((e) => console.error("[editor-export] language", e));
    await db.editorRender.updateMany({ where: { id }, data: { status: "done", stage: "done", progress: 1, outputMediaId: media.id, minutesUsed: row.minutesReserved, error: null, finishedAt: new Date(), heartbeatAt: new Date() } });
    const sec = Math.max(1, Math.round((Date.now() - t0) / 1000));
    await import("../subscriptions/costs").then((m) => m.recordCost({ userId: row.ownerId, category: "clip_render", units: sec })).catch(() => {});
    console.info(`[editor-export] ${id} ${plan.width}x${plan.height} ${Math.round(plan.durationUs / US)}s ${settings.codec}/${settings.quality} in ${sec}s, ${plan.inputs.length} inputs`);
    await tellOwner(row, "done", settings.p);
    return "done";
  } catch (e) {
    const known = e instanceof ExportFail;
    if (made) {
      for (const k of made.keys) await storage.remove(k).catch(() => {});
      await db.media.deleteMany({ where: { id: made.mediaId, status: "uploading" } }).catch(() => {});
    }
    if (canceled || (known && e.message === "canceled")) {
      await db.editorRender.updateMany({ where: { id }, data: { status: "canceled", stage: "queued", finishedAt: new Date() } });
      await releaseMinutes(row.ownerId, id).catch((x) => console.error("[editor-export] release", id, x));
      return "canceled";
    }
    const log = known ? e.log : String((e as Error)?.stack ?? e);
    console.error(`[editor-export] ${id} attempt ${row.attempts}: ${known ? e.message : "crashed"}${log ? ` | ${scrubTail(log.slice(-800))}` : ""}`);
    // `row` was read after the claim counted this try.
    const again = !(known && e.final) && row.attempts < EXPORT_ATTEMPTS_MAX;
    const message = known ? e.message : "The export didn't finish. Try again.";
    if (again) {
      await db.editorRender.updateMany({ where: { id, status: "running" }, data: { status: "queued", stage: "queued", progress: 0, error: message, heartbeatAt: null } });
      return "requeued";
    }
    await db.editorRender.updateMany({ where: { id }, data: { status: "failed", error: message, finishedAt: new Date() } });
    await releaseMinutes(row.ownerId, id).catch((x) => console.error("[editor-export] release", id, x));
    await tellOwner(row, "failed");
    return "failed";
  } finally {
    clearInterval(timer);
    rmSync(work, { recursive: true, force: true });
  }
}
