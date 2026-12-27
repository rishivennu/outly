import "server-only";
import { db } from "../db";
import { clientInfo, SHELL_COOKIE, SHELL_HEADER, shellOf } from "../analytics/activity-core";
import { NATIVE_CLIENT_HEADER, parseNativeClient } from "../native-client";
import { cleanTelemetry, UPLOAD_ID_HEADER, uploadIdValue, type TelemetryBody, type UploadSource, type UploadTelemetryIn } from "./upload-telemetry";

/*
 * R1596: the server half of upload telemetry (UploadTelemetry rows, admin /admin/uploads). Every write here is best
 * effort: telemetry never fails or slows an upload, so each call swallows its own errors.
 */

type Headerish = { headers: { get(name: string): string | null }; cookies?: { get(name: string): { value: string } | undefined } };
export type UploadCtx = { correlationId: string | null; platform: string; browser: string; os: string; deviceClass: string; appVersion: string | null; country: string | null };

/** Device and link facts from the request's own headers, reduced to coarse buckets (the user agent is never kept). */
export function uploadCtx(req: Headerish): UploadCtx {
  // R1596: telemetry must never fail an upload, so a header that trips the parsers gives a blank context.
  try {
    return readCtx(req);
  } catch {
    return { correlationId: null, platform: "unknown", browser: "unknown", os: "unknown", deviceClass: "unknown", appVersion: null, country: null };
  }
}

function readCtx(req: Headerish): UploadCtx {
  const h = req.headers;
  const id = uploadIdValue.safeParse(h.get(UPLOAD_ID_HEADER) ?? "");
  const native = parseNativeClient(h.get(NATIVE_CLIENT_HEADER));
  const c = clientInfo({ ua: h.get("user-agent"), native: native ? { platform: native.platform, version: native.version } : null, shell: shellOf(h.get(SHELL_HEADER), req.cookies?.get(SHELL_COOKIE)?.value) });
  const cc = (h.get("cf-ipcountry") ?? "").trim().toUpperCase();
  return {
    correlationId: id.success ? id.data : null,
    platform: c.platform,
    browser: c.browser,
    os: c.os,
    deviceClass: c.device,
    appVersion: c.version,
    country: /^[A-Z]{2}$/.test(cc) && cc !== "XX" && cc !== "T1" ? cc : null,
  };
}

const keyOf = (ctx: UploadCtx, mediaId: string | null | undefined) => ctx.correlationId ?? (mediaId ? `m:${mediaId}` : null);
const device = (ctx: UploadCtx) => ({ platform: ctx.platform, browser: ctx.browser, os: ctx.os, deviceClass: ctx.deviceClass, appVersion: ctx.appVersion, country: ctx.country });

/** The client's figures as columns. Only fields it sent are written, so a later call never blanks an earlier one. */
export function telemetryColumns(t: UploadTelemetryIn) {
  const out: Record<string, unknown> = {};
  for (const k of ["effectiveType", "downlinkMbps", "rttMs", "saveData", "concStart", "concMax", "retries", "stalls", "resumes"] as const) if (t[k] !== undefined) out[k] = t[k];
  if (t.bytesSent !== undefined) out.bytesSent = BigInt(t.bytesSent);
  const p = t.phaseMs ?? {};
  for (const [k, col] of [["prepare", "prepareMs"], ["init", "initMs"], ["firstPart", "firstPartMs"], ["upload", "uploadMs"], ["complete", "completeMs"], ["ready", "readyMs"]] as const) if (p[k] !== undefined) out[col] = p[k];
  return out;
}

async function rowFor(userId: string, ctx: UploadCtx, mediaId: string | null | undefined) {
  const key = keyOf(ctx, mediaId);
  if (key) {
    const r = await db.uploadTelemetry.findUnique({ where: { userId_correlationId: { userId, correlationId: key } } });
    if (r) return r;
  }
  return mediaId ? db.uploadTelemetry.findFirst({ where: { userId, mediaId }, orderBy: { createdAt: "desc" } }) : null;
}

/** Init answered: the job, its size and split, and the device. */
export async function telemetryStart(userId: string, ctx: UploadCtx, d: { mediaId: string; sessionId?: string | null; mode: string; bytes: number; partSize?: number | null; parts?: number | null; source?: UploadSource | null }) {
  try {
    const key = keyOf(ctx, d.mediaId)!;
    const data = { mediaId: d.mediaId, sessionId: d.sessionId ?? null, mode: d.mode, bytes: BigInt(d.bytes), partSize: d.partSize ?? null, parts: d.parts ?? null, source: d.source ?? null, status: "started", failureCode: null, finishedAt: null, ...device(ctx) };
    // A new init under the same job id (a fresh start after an expired link) replaces the row.
    await db.uploadTelemetry.upsert({ where: { userId_correlationId: { userId, correlationId: key } }, create: { userId, correlationId: key, ...data }, update: data });
  } catch {}
}

/** /complete answered (or failed for good). */
export async function telemetryComplete(userId: string, ctx: UploadCtx, d: { mediaId: string; t: unknown; serverMs: number; ok: boolean; failureCode?: string | null }) {
  try {
    const cols = telemetryColumns(cleanTelemetry(d.t));
    const s = await db.uploadSession.findUnique({ where: { mediaId: d.mediaId }, select: { createdAt: true, firstPartAt: true } });
    const serverFirstPartMs = s?.firstPartAt ? Math.max(0, s.firstPartAt.getTime() - s.createdAt.getTime()) : undefined;
    const outcome = d.ok ? { status: "ok", failureCode: null, finishedAt: new Date() } : { status: "failed", failureCode: d.failureCode ?? "UNKNOWN", finishedAt: new Date() };
    const data = { ...cols, ...outcome, serverCompleteMs: Math.max(0, Math.round(d.serverMs)), ...(serverFirstPartMs !== undefined ? { serverFirstPartMs } : {}) };
    const row = await rowFor(userId, ctx, d.mediaId);
    // R1596: a finished upload is never downgraded, nor its server time overwritten, by a later complete.
    if (row?.status === "ok") return;
    if (row) await db.uploadTelemetry.update({ where: { id: row.id }, data });
    else await db.uploadTelemetry.create({ data: { userId, correlationId: keyOf(ctx, d.mediaId)!, mediaId: d.mediaId, ...device(ctx), ...data } });
  } catch {}
}

/** POST /api/media/direct/telemetry. A media id that is not the caller's writes nothing (and says nothing). */
export async function telemetryEvent(userId: string, ctx: UploadCtx, b: TelemetryBody) {
  try {
    if (b.mediaId && !(await db.media.findFirst({ where: { id: b.mediaId, userId }, select: { id: true } }))) return;
    const key = keyOf(ctx, b.mediaId);
    if (!key) return;
    const cols = telemetryColumns(cleanTelemetry(b.t));
    const row = await rowFor(userId, ctx, b.mediaId);
    const done = row?.status === "ok";
    const data: Record<string, unknown> = b.event === "ready" ? (cols.readyMs !== undefined ? { readyMs: cols.readyMs } : {}) : { ...cols };
    if (b.event === "paused") data.pauses = (row?.pauses ?? 0) + 1;
    // An upload that finished is never marked failed by a late beacon.
    if ((b.event === "failed" || b.event === "aborted") && !done) Object.assign(data, { status: b.event, failureCode: b.failureCode ?? null, finishedAt: new Date() });
    if (b.source && !row?.source) data.source = b.source;
    if (row) {
      if (Object.keys(data).length) await db.uploadTelemetry.update({ where: { id: row.id }, data });
      return;
    }
    await db.uploadTelemetry.create({ data: { userId, correlationId: key, mediaId: b.mediaId ?? null, bytes: b.size ? BigInt(b.size) : null, ...device(ctx), ...data } });
  } catch {}
}
