import "server-only";
import { Prisma, type EditorRender } from "@prisma/client";
import { db } from "../db";
import { HttpError } from "../http";
import { storage } from "../storage";
import { entitlements, monthStart, periodKey } from "../billing/entitlements";
import { retryable } from "../clipper/allowance";
import { reachableMedia } from "../media/reach";
import { docDurationUs, docMediaIds, exportMaxP, exportSize, parseDoc, pLabel } from "./doc-core";
import {
  EXPORTS_OPEN_MAX, EXPORT_ATTEMPTS_MAX, EXPORT_STALL_MS, EXPORT_TIMEOUT_MS, ExportProblem, overallProgress, parseSettings, planExport,
  type ExportAllowance, type ExportSettings, type ExportView, type Facts, type RenderStage, type RenderStatus,
} from "./export-core";
import { editorMinutesFor, exportMinutes } from "./export-minutes";
import { drainProxies, editorLane, factOf, kickEditor, parseInfo, sweepProxies } from "./media";

/**
 * R1564: Editor exports (EditorRender rows). The browser asks for one; the server renders it with ffmpeg
 * (lib/editor/render.ts), checks the file, saves it to the Media Library and tells the person.
 *
 * Money first: an export holds its length in minutes (rounded up) from the month's allowance before it is queued,
 * as one FeatureUse row ("editor-minutes", ref "<renderId>:<minutes>"). The row is the charge: done keeps it, a
 * failure or a cancel deletes it, and a retry of the same export writes the same row again, so one export is
 * never charged twice. A stalled worker's export goes back in line still holding its minutes, three tries at most.
 *
 * The timeline is copied into the row when the export is asked for, so later edits never change a running export.
 */

export const FEATURE = "editor-minutes";
const refOf = (id: string, minutes: number) => `${id}:${minutes}`;
const minutesOfRef = (ref: string) => {
  const n = Number(ref.slice(ref.lastIndexOf(":") + 1));
  return Number.isInteger(n) && n > 0 ? n : 0;
};
type Client = Pick<typeof db, "featureUse">;
const usedIn = async (c: Client, ownerId: string, period: string) => (await c.featureUse.findMany({ where: { userId: ownerId, feature: FEATURE, period }, select: { ref: true } })).reduce((n, r) => n + minutesOfRef(r.ref), 0);
const nextMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
const KEY = /^[A-Za-z0-9_-]{8,64}$/;

/** This month's export minutes. */
export async function exportAllowance(ownerId: string, now = new Date()): Promise<ExportAllowance> {
  const e = await entitlements(ownerId).catch(() => null);
  const limit = editorMinutesFor(e?.planSlug ?? "free", e?.editorMinutes ?? 0);
  const used = await usedIn(db, ownerId, periodKey("month", now));
  return { limit, used, left: Math.max(0, limit - used), resetsOn: nextMonth(monthStart(now)).toISOString() };
}

const quotaError = (a: ExportAllowance, need: number) =>
  new HttpError(
    402,
    a.left <= 0
      ? `You've used this month's ${a.limit} export minutes. They come back on the 1st, or change your plan for more.`
      : `This export needs ${need} minute${need === 1 ? "" : "s"} and you have ${a.left} left this month. Shorten the video, wait for the 1st, or change your plan.`,
    "EDITOR_MINUTES",
    { feature: "editor", upgrade: "/billing", allowance: a },
  );

class OverLimit extends Error {
  constructor(public usedBefore: number) {
    super("over");
  }
}

/** Holds `minutes` for this export (again, for a retry). Writes first, then counts, as the Clipper's allowance does. */
async function reserve(ownerId: string, id: string, minutes: number, limit: number, period: string, mark: (tx: Prisma.TransactionClient) => Promise<boolean>): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(
        async (tx) => {
          if (!(await mark(tx))) return false;
          await tx.featureUse.deleteMany({ where: { userId: ownerId, feature: FEATURE, ref: { startsWith: `${id}:` } } });
          await tx.featureUse.create({ data: { userId: ownerId, feature: FEATURE, period, ref: refOf(id, minutes) } });
          const used = await usedIn(tx, ownerId, period);
          if (used > limit) throw new OverLimit(used - minutes);
          return true;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 10_000, timeout: 15_000 },
      );
    } catch (e) {
      if (e instanceof OverLimit) throw e;
      if (attempt < 6 && retryable(e)) {
        await new Promise((r) => setTimeout(r, 20 + Math.random() * 60 * (attempt + 1)));
        continue;
      }
      throw e;
    }
  }
}

/** Gives an export's minutes back (it failed or was cancelled). */
export async function releaseMinutes(ownerId: string, id: string): Promise<void> {
  await db.$transaction([
    db.featureUse.deleteMany({ where: { userId: ownerId, feature: FEATURE, ref: { startsWith: `${id}:` } } }),
    db.editorRender.updateMany({ where: { id, ownerId }, data: { minutesReserved: 0, minutesUsed: 0, minutesPeriod: null } }),
  ]);
}

/* ------------------------------------------------------------------ views */

export function parseStoredSettings(raw: string): ExportSettings {
  try {
    const r = parseSettings(JSON.parse(raw), 2160);
    if (r.ok) return r.settings;
  } catch {
    /* fall through */
  }
  return { p: 1080, codec: "h264", quality: "standard" };
}

const asStatus = (s: string): RenderStatus => (["queued", "running", "done", "failed", "canceled"].includes(s) ? (s as RenderStatus) : "failed");
const asStage = (s: string): RenderStage => (["queued", "preparing", "rendering", "checking", "saving", "done"].includes(s) ? (s as RenderStage) : "queued");

export function exportView(r: EditorRender, file?: { size: number | null } | null): ExportView {
  const status = asStatus(r.status);
  const stage = status === "done" ? "done" : asStage(r.stage);
  const has = status === "done" && !!r.outputMediaId && file !== null;
  return {
    id: r.id,
    projectId: r.projectId,
    name: r.name,
    status,
    stage,
    progress: status === "done" ? 1 : status === "queued" ? 0 : status === "running" ? overallProgress(stage, r.progress) : r.progress,
    settings: parseStoredSettings(r.settings),
    width: r.width,
    height: r.height,
    fps: r.fps,
    durationMs: r.durationMs,
    error: status === "failed" ? (r.error ?? "The export didn't finish. Try again.") : null,
    mediaId: has ? r.outputMediaId : null,
    downloadUrl: has ? `/api/editor/exports/${r.id}/download` : null,
    sizeBytes: has ? (file?.size ?? null) : null,
    // A failed or stopped export gave its minutes back (0 in the row); the list still says how long it was.
    minutes: r.minutesReserved || exportMinutes(r.durationMs * 1000),
    canCancel: (status === "queued" || status === "running") && !r.cancelRequested,
    canRetry: status === "failed" || status === "canceled",
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
  };
}

/** Views for these rows, with the finished files still in the library (a file deleted since shows no download). */
async function views(ownerId: string, rows: EditorRender[]): Promise<ExportView[]> {
  const ids = rows.flatMap((r) => (r.status === "done" && r.outputMediaId ? [r.outputMediaId] : []));
  const files = ids.length ? await db.media.findMany({ where: { id: { in: ids }, userId: ownerId, deletedAt: null }, select: { id: true, size: true, workspaceKey: true, uploadedById: true } }) : [];
  const reach = new Map((await reachableMedia(ownerId, files)).map((m) => [m.id, m]));
  return rows.map((r) => {
    if (r.status !== "done" || !r.outputMediaId) return exportView(r);
    const m = reach.get(r.outputMediaId);
    return exportView(r, m ? { size: m.size ?? null } : null);
  });
}

const notFound = () => new HttpError(404, "We couldn't find that export.", "NOT_FOUND");

async function liveProject(ownerId: string, id: string) {
  const p = await db.editorProject.findFirst({ where: { id, ownerId, deletedAt: null } });
  if (!p) throw new HttpError(404, "We couldn't find that project.", "NOT_FOUND");
  return p;
}

async function ownRender(ownerId: string, id: string): Promise<EditorRender> {
  const r = await db.editorRender.findFirst({ where: { id, ownerId } });
  if (!r) throw notFound();
  return r;
}

/* ------------------------------------------------------------------ asking for one */

/** The library's own numbers for each file, enough to check a timeline before it is queued (the render reads the files themselves). */
export async function libraryFacts(ownerId: string, ids: readonly string[]): Promise<{ facts: Facts; missing: string[] }> {
  const rows = ids.length ? await db.media.findMany({ where: { id: { in: [...ids] }, userId: ownerId, deletedAt: null, originalGoneAt: null } }) : [];
  const reach = await reachableMedia(ownerId, rows);
  const proxies = new Map((reach.length ? await db.editorProxy.findMany({ where: { mediaId: { in: reach.map((m) => m.id) } } }) : []).map((p) => [p.mediaId, p]));
  const facts: Facts = {};
  for (const m of reach) {
    if (m.status !== "ready") continue;
    const info = proxies.get(m.id)?.status === "ready" ? parseInfo(proxies.get(m.id)!.info) : null;
    const kind = m.mimeType.startsWith("image/") ? "image" : m.mimeType.startsWith("audio/") ? "audio" : "video";
    facts[m.id] = factOf(m, info ?? { kind, width: m.width, height: m.height, duration: m.duration, hasAudio: kind !== "image", hasAlpha: kind === "image" && m.mimeType === "image/png" });
  }
  return { facts, missing: ids.filter((i) => !facts[i]) };
}

export type CreateResult = { export: ExportView; created: boolean; allowance: ExportAllowance };

export async function createExport(ownerId: string, actor: { id: string }, projectId: string, body: unknown, idemKey: string | null, now = new Date()): Promise<CreateResult> {
  const key = idemKey?.trim() || null;
  if (key && !KEY.test(key)) throw new HttpError(400, "That Idempotency-Key can't be used. Send a UUID of up to 64 characters.", "BAD_IDEMPOTENCY_KEY");
  if (key) {
    const same = await db.editorRender.findUnique({ where: { ownerId_idemKey: { ownerId, idemKey: key } } });
    if (same) return { export: (await views(ownerId, [same]))[0]!, created: false, allowance: await exportAllowance(ownerId, now) };
  }
  const p = await liveProject(ownerId, projectId);
  const e = await entitlements(ownerId);
  const s = parseSettings(body && typeof body === "object" ? body : {}, exportMaxP(e.planSlug, e.editorExportP));
  if (!s.ok) throw new HttpError(s.status, s.message, s.code);
  const parsed = parseDoc(p.doc);
  if (!parsed.ok) throw new HttpError(400, "This project can't be read. Open it in the Editor and save it again.", "BAD_DOC");
  const doc = parsed.doc;
  const durationUs = docDurationUs(doc);
  if (durationUs <= 0) throw new HttpError(400, "The timeline is empty. Add a clip, then export.", "EXPORT_EMPTY");
  const { facts, missing } = await libraryFacts(ownerId, docMediaIds(doc));
  if (missing.length) throw new HttpError(400, `${missing.length === 1 ? "One file" : `${missing.length} files`} in this project ${missing.length === 1 ? "is" : "are"} no longer in your library. Remove ${missing.length === 1 ? "it" : "them"} from the timeline, then export.`, "EXPORT_FILE_MISSING", { missing });
  let frames: number;
  try {
    frames = planExport(doc, s.settings, facts).frames;
  } catch (err) {
    if (err instanceof ExportProblem) throw new HttpError(400, err.message, err.code);
    throw err;
  }
  const open = await db.editorRender.count({ where: { ownerId, status: { in: ["queued", "running"] } } });
  if (open >= EXPORTS_OPEN_MAX) throw new HttpError(409, `You have ${open} exports waiting or running. Wait for one to finish, then export again.`, "EXPORTS_BUSY");

  const size = exportSize(doc.canvas, s.settings.p);
  const durationMs = Math.round((frames / doc.canvas.fps) * 1000);
  const minutes = exportMinutes(durationMs * 1000);
  const a = await exportAllowance(ownerId, now);
  if (minutes > a.left) throw quotaError(a, minutes);
  const period = periodKey("month", now);
  const row = await db.editorRender
    .create({
      data: {
        projectId: p.id, ownerId, createdById: actor.id, name: p.name, revision: p.revision, doc: p.doc, settings: JSON.stringify(s.settings),
        width: size.width, height: size.height, fps: doc.canvas.fps, durationMs,
        status: "reserving", stage: "queued", idemKey: key, minutesReserved: minutes, minutesPeriod: period,
      },
    })
    .catch(async (err) => {
      // The same key sent twice at once: the first one won.
      if (key && (err as { code?: string })?.code === "P2002") {
        const same = await db.editorRender.findUnique({ where: { ownerId_idemKey: { ownerId, idemKey: key } } });
        if (same) return same;
      }
      throw err;
    });
  if (row.status !== "reserving") return { export: (await views(ownerId, [row]))[0]!, created: false, allowance: await exportAllowance(ownerId, now) };
  try {
    await reserve(ownerId, row.id, minutes, a.limit, period, async (tx) => (await tx.editorRender.updateMany({ where: { id: row.id, status: "reserving" }, data: { status: "queued" } })).count === 1);
  } catch (err) {
    await db.editorRender.delete({ where: { id: row.id } }).catch(() => {});
    if (err instanceof OverLimit) {
      const used = err.usedBefore;
      throw quotaError({ ...a, used, left: Math.max(0, a.limit - used) }, minutes);
    }
    throw err;
  }
  await kickEditor("editor");
  const fresh = await ownRender(ownerId, row.id);
  return { export: exportView(fresh), created: true, allowance: await exportAllowance(ownerId, now) };
}

/* ------------------------------------------------------------------ the rest */

export async function listExports(ownerId: string, projectId: string): Promise<{ exports: ExportView[]; allowance: ExportAllowance; maxP: number }> {
  await liveProject(ownerId, projectId);
  const rows = await db.editorRender.findMany({ where: { ownerId, projectId, status: { not: "reserving" } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 20 });
  const e = await entitlements(ownerId).catch(() => null);
  return { exports: await views(ownerId, rows), allowance: await exportAllowance(ownerId), maxP: exportMaxP(e?.planSlug ?? "free", e?.editorExportP ?? 0) };
}

export async function getExport(ownerId: string, id: string): Promise<ExportView> {
  const r = await ownRender(ownerId, id);
  if (r.status === "reserving") throw notFound();
  return (await views(ownerId, [r]))[0]!;
}

/** Stops an export. A waiting one stops at once; a running one at ffmpeg's next progress report. Its minutes come back. */
export async function cancelExport(ownerId: string, id: string): Promise<ExportView> {
  const r = await ownRender(ownerId, id);
  if (r.status === "queued") {
    const w = await db.editorRender.updateMany({ where: { id, ownerId, status: "queued" }, data: { status: "canceled", cancelRequested: true, finishedAt: new Date() } });
    if (w.count) await releaseMinutes(ownerId, id);
  } else if (r.status === "running") {
    await db.editorRender.updateMany({ where: { id, ownerId, status: "running" }, data: { cancelRequested: true } });
  } else if (r.status !== "canceled") throw new HttpError(409, r.status === "done" ? "That export already finished." : "That export already stopped.", "NOT_RUNNING");
  return getExport(ownerId, id);
}

/** A failed or cancelled export, again: the same timeline and settings, its minutes held again. */
export async function retryExport(ownerId: string, id: string, now = new Date()): Promise<ExportView> {
  const r = await ownRender(ownerId, id);
  if (r.status !== "failed" && r.status !== "canceled") throw new HttpError(409, r.status === "done" ? "That export already finished." : "That export is still going.", "NOT_FAILED");
  const open = await db.editorRender.count({ where: { ownerId, status: { in: ["queued", "running"] } } });
  if (open >= EXPORTS_OPEN_MAX) throw new HttpError(409, `You have ${open} exports waiting or running. Wait for one to finish, then try again.`, "EXPORTS_BUSY");
  const minutes = exportMinutes(r.durationMs * 1000);
  const a = await exportAllowance(ownerId, now);
  if (minutes > a.left) throw quotaError(a, minutes);
  const period = periodKey("month", now);
  try {
    const ok = await reserve(ownerId, id, minutes, a.limit, period, async (tx) =>
      (await tx.editorRender.updateMany({
        where: { id, ownerId, status: r.status },
        data: { status: "queued", stage: "queued", progress: 0, attempts: 0, error: null, cancelRequested: false, heartbeatAt: null, startedAt: null, finishedAt: null, outputMediaId: null, minutesReserved: minutes, minutesUsed: 0, minutesPeriod: period },
      })).count === 1,
    );
    if (!ok) throw new HttpError(409, "That export changed. Reload and try again.", "STALE");
  } catch (err) {
    if (err instanceof OverLimit) throw quotaError({ ...a, used: err.usedBefore, left: Math.max(0, a.limit - err.usedBefore) }, minutes);
    throw err;
  }
  await kickEditor("editor");
  return getExport(ownerId, id);
}

/** The finished file, for an attachment download. */
export async function exportFile(ownerId: string, id: string) {
  const r = await ownRender(ownerId, id);
  if (r.status !== "done" || !r.outputMediaId) throw new HttpError(409, "That export hasn't finished.", "NOT_DONE");
  const m = await db.media.findFirst({ where: { id: r.outputMediaId, userId: ownerId, deletedAt: null } });
  if (!m || !(await reachableMedia(ownerId, [m])).length) throw new HttpError(404, "The exported file was deleted from your Media Library. Export again.", "NO_MEDIA");
  const f = await storage.read(m.storageKey).catch(() => null);
  if (!f) throw new HttpError(404, "The exported file is gone. Export again.", "NO_MEDIA");
  return { stream: f.stream, size: f.size, filename: m.originalFilename || `export-${pLabel(r.height > r.width ? r.width : r.height).toLowerCase()}.mp4`, mimeType: m.mimeType };
}

/* ------------------------------------------------------------------ the queue */

/** The worker's script (scripts/clip-worker.sh) is stopped for good this long after its 40-minute `deadline`. */
const HARD_STOP_AFTER_MS = 5 * 60_000;

export type ExportsDrained = { done: number; failed: number; held: boolean };
export type EditorDrained = ExportsDrained & { proxies: number };
/** For tests: a clock, and what renders one export. */
type DrainOptions = { now?: () => number; run?: (id: string) => Promise<string> };

/**
 * Runs queued exports here, oldest first, one at a time, until none is left.
 * An export starts only while a whole one (EXPORT_TIMEOUT_MS) still fits before the hard stop: one killed there is
 * thrown away, uses up one of its three tries and is rendered all over again. An export that no longer fits stays
 * queued, still holding its minutes, and `held` tells the worker to make room for a fresh one.
 */
export async function drainExports(deadline = Date.now() + 40 * 60_000, o: DrainOptions = {}): Promise<ExportsDrained> {
  const now = o.now ?? Date.now;
  const run = o.run ?? (await import("./render")).renderExport;
  let done = 0;
  let failed = 0;
  const tries = new Map<string, number>();
  for (;;) {
    const skip = [...tries].filter(([, n]) => n > EXPORT_ATTEMPTS_MAX).map(([i]) => i);
    const next = await db.editorRender.findFirst({ where: { status: "queued", ...(skip.length ? { id: { notIn: skip } } : {}) }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true } });
    if (!next) return { done, failed, held: false };
    if (deadline + HARD_STOP_AFTER_MS - now() < EXPORT_TIMEOUT_MS) return { done, failed, held: true };
    tries.set(next.id, (tries.get(next.id) ?? 0) + 1);
    const r = await editorLane(() => run(next.id));
    if (r === "done") done++;
    else if (r === "failed") failed++;
  }
}

let draining: Promise<EditorDrained> | null = null;
let again = false;

/** All the Editor's queued work (working copies first: they are quick and the person is waiting in the Editor). */
export function drainEditor(deadline = Date.now() + 40 * 60_000): Promise<EditorDrained> {
  if (draining) {
    again = true;
    return draining;
  }
  draining = (async () => {
    const total: EditorDrained = { proxies: 0, done: 0, failed: 0, held: false };
    try {
      do {
        again = false;
        total.proxies += await drainProxies(deadline);
        const x = await drainExports(deadline);
        total.done += x.done;
        total.failed += x.failed;
        total.held = x.held;
      } while (again && Date.now() < deadline);
    } finally {
      draining = null;
    }
    return total;
  })();
  return draining;
}

/** The sweep: a running export whose worker went quiet goes back in line (three tries, then it fails and its minutes come back). */
export async function sweepExports(now = new Date()): Promise<{ requeued: number; failed: number; proxies: Awaited<ReturnType<typeof sweepProxies>> | null }> {
  const quiet = new Date(now.getTime() - EXPORT_STALL_MS);
  const stale = { status: "running", OR: [{ heartbeatAt: null }, { heartbeatAt: { lt: quiet } }] };
  const stuck = await db.editorRender.findMany({ where: stale, select: { id: true, ownerId: true, attempts: true, cancelRequested: true, projectId: true, name: true }, take: 50 });
  let requeued = 0;
  let failed = 0;
  for (const s of stuck) {
    const end = s.cancelRequested || s.attempts >= EXPORT_ATTEMPTS_MAX;
    const w = await db.editorRender.updateMany({
      where: { id: s.id, ...stale },
      data: end
        ? { status: s.cancelRequested ? "canceled" : "failed", error: s.cancelRequested ? null : "The export stopped three times before it finished. Try again, or export a shorter video.", finishedAt: now }
        : { status: "queued", stage: "queued", progress: 0, heartbeatAt: null },
    });
    if (!w.count) continue;
    if (end) {
      failed++;
      await releaseMinutes(s.ownerId, s.id).catch((e) => console.error("[editor-export] release", s.id, e));
      if (!s.cancelRequested) await import("./render").then((m) => m.tellOwner(s, "failed")).catch(() => {});
    } else requeued++;
  }
  // A reservation that never finished (the process died between the two writes) is cleared after a minute.
  await db.editorRender.deleteMany({ where: { status: "reserving", createdAt: { lt: new Date(now.getTime() - 60_000) } } }).catch(() => {});
  const proxies = await sweepProxies(now).catch((e) => (console.error("[editor-export] proxies", e), null));
  if (requeued || (await db.editorRender.count({ where: { status: "queued" } })) > 0) await kickEditor("editor");
  return { requeued, failed, proxies };
}
