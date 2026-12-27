import { z } from "zod";

/*
 * R1596: the upload telemetry wire shapes, shared by the client upload manager and the server. Zod only (no
 * "server-only"), so the browser may import it. The server reduces platform, browser, os and device class from
 * its own request headers; the client sends only what the server can't see. Never: IP, file name, storage key,
 * URL, ETag, raw user agent, keys or tokens.
 */

export const UPLOAD_ID_HEADER = "x-upload-id";
export const uploadIdValue = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const UPLOAD_SOURCES = ["create", "bulk", "editor", "clipper", "clip", "export", "agent", "format", "share", "library", "other"] as const;
export const uploadSource = z.enum(UPLOAD_SOURCES);
export type UploadSource = z.infer<typeof uploadSource>;

const ms = z.number().int().min(0).max(7 * 86_400_000);
const count = z.number().int().min(0).max(1_000_000);
export const PHASES = ["prepare", "init", "firstPart", "upload", "complete", "ready"] as const;

export const telemetryFields = {
  effectiveType: z.enum(["slow-2g", "2g", "3g", "4g"]),
  downlinkMbps: z.number().min(0).max(100_000),
  rttMs: z.number().int().min(0).max(60_000),
  saveData: z.boolean(),
  concStart: z.number().int().min(1).max(64),
  concMax: z.number().int().min(1).max(64),
  retries: count,
  stalls: count,
  resumes: count,
  bytesSent: z.number().int().min(0).max(1e13),
  phaseMs: z.object({ prepare: ms, init: ms, firstPart: ms, upload: ms, complete: ms, ready: ms }).partial(),
};
type Fields = typeof telemetryFields;
export type UploadTelemetryIn = Partial<{ [K in keyof Fields]: z.infer<Fields[K]> }>;

/** Keeps each field that passes its own check and drops the rest; never throws, so telemetry can't fail an upload. */
export function cleanTelemetry(raw: unknown): UploadTelemetryIn {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(telemetryFields) as (keyof Fields)[]) {
    if (k === "phaseMs") {
      const p = src.phaseMs;
      if (!p || typeof p !== "object" || Array.isArray(p)) continue;
      const kept: Record<string, number> = {};
      for (const ph of PHASES) {
        const r = ms.safeParse((p as Record<string, unknown>)[ph]);
        if (r.success) kept[ph] = r.data;
      }
      if (Object.keys(kept).length) out.phaseMs = kept;
      continue;
    }
    const r = telemetryFields[k].safeParse(src[k]);
    if (r.success) out[k] = r.data;
  }
  return out as UploadTelemetryIn;
}

export const TELEMETRY_EVENTS = ["failed", "aborted", "paused", "ready"] as const;
export const telemetryBody = z.object({
  mediaId: z.string().min(1).max(64).optional(),
  event: z.enum(TELEMETRY_EVENTS),
  failureCode: z.string().regex(/^[A-Z0-9_]{1,48}$/).optional(),
  source: uploadSource.optional(),
  size: z.number().int().positive().max(1e13).optional(),
  t: z.unknown().optional(),
});
export type TelemetryBody = z.infer<typeof telemetryBody>;
export const TELEMETRY_MAX_BODY = 8 * 1024;
