import "server-only";
import { db } from "../db";

/*
 * R1596 Admin > Uploads: how fast and how reliably real uploads go, from UploadTelemetry rows (one per upload job,
 * keyed by its correlation id). Speeds are bytes over the client's upload phase; only finished uploads count.
 */

export type UploadRow = {
  correlationId: string;
  mediaId: string | null;
  status: string;
  failureCode: string | null;
  mode: string | null;
  source: string | null;
  platform: string | null;
  browser: string | null;
  effectiveType: string | null;
  bytes: bigint | null;
  retries: number | null;
  stalls: number | null;
  uploadMs: number | null;
  readyMs: number | null;
  serverCompleteMs: number | null;
  createdAt: Date;
};

const MB = 1_000_000;
const GiB = 1024 ** 3;
export const SIZE_BUCKETS = [
  { key: "<100 MB", max: 100 * MB },
  { key: "<500 MB", max: 500 * MB },
  { key: "<1 GB", max: 1000 * MB },
  { key: "<2 GB", max: 2000 * MB },
  { key: ">=2 GB", max: Infinity },
] as const;
export const FINISHED = ["ok", "failed", "aborted"] as const;
export const UPLOAD_WINDOWS = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 } as const;
export type UploadWindow = keyof typeof UPLOAD_WINDOWS;
export const parseUploadWindow = (v: string | null | undefined): UploadWindow => (v && Object.hasOwn(UPLOAD_WINDOWS, v) ? (v as UploadWindow) : "7d");
const ROW_CAP = 20_000;

export const sizeBucket = (bytes: number) => SIZE_BUCKETS.find((b) => bytes < b.max)!.key;

/** R1596: linear interpolation between closest ranks; null for an empty list. */
export function quantile(xs: number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo);
}

export const mbps = (r: Pick<UploadRow, "bytes" | "uploadMs">) => (r.bytes != null && r.uploadMs && r.uploadMs > 0 ? (Number(r.bytes) * 8) / MB / (r.uploadMs / 1000) : null);

/** R1596: a user's own Cancel ("aborted") is counted apart and kept out of the success rate. */
export type Speed = { n: number; ok: number; finished: number; aborted: number; successRate: number | null; p50Mbps: number | null; p90Mbps: number | null; p50Ms: number | null; p90Ms: number | null };

function speed(rows: UploadRow[]): Speed {
  const finished = rows.filter((r) => (FINISHED as readonly string[]).includes(r.status));
  const ok = finished.filter((r) => r.status === "ok");
  const aborted = finished.filter((r) => r.status === "aborted").length;
  const judged = finished.length - aborted;
  const rates = ok.map(mbps).filter((v): v is number => v != null);
  const ms = ok.map((r) => r.uploadMs).filter((v): v is number => v != null && v > 0);
  return {
    n: rows.length,
    ok: ok.length,
    finished: finished.length,
    aborted,
    successRate: judged ? ok.length / judged : null,
    p50Mbps: quantile(rates, 0.5),
    p90Mbps: quantile(rates, 0.9),
    p50Ms: quantile(ms, 0.5),
    p90Ms: quantile(ms, 0.9),
  };
}

function by(rows: UploadRow[], key: (r: UploadRow) => string, order?: readonly string[]) {
  const groups = new Map<string, UploadRow[]>();
  for (const r of rows) {
    const k = key(r);
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  const keys = order ? order.filter((k) => groups.has(k)) : [...groups.keys()].sort((a, b) => groups.get(b)!.length - groups.get(a)!.length);
  return keys.map((k) => ({ key: k, ...speed(groups.get(k)!) }));
}

const label = (v: string | null | undefined) => (v && v.trim() ? v : "unknown");

export type UploadSummary = ReturnType<typeof summarizeUploads>;

export function summarizeUploads(rows: UploadRow[]) {
  const finished = rows.filter((r) => (FINISHED as readonly string[]).includes(r.status));
  const failures = new Map<string, number>();
  for (const r of finished) {
    if (r.status !== "failed") continue;
    const code = r.failureCode ?? "UNKNOWN";
    failures.set(code, (failures.get(code) ?? 0) + 1);
  }
  const withRetries = finished.filter((r) => r.retries != null && r.bytes != null);
  const gb = withRetries.reduce((a, r) => a + Number(r.bytes) / GiB, 0);
  const ok = finished.filter((r) => r.status === "ok");
  const nums = (f: (r: UploadRow) => number | null) => ok.map(f).filter((v): v is number => v != null && v >= 0);
  const ready = nums((r) => r.readyMs);
  const server = nums((r) => r.serverCompleteMs);
  const upload = nums((r) => r.uploadMs);
  return {
    total: speed(rows),
    open: rows.length - finished.length,
    bySize: by(rows.filter((r) => r.bytes != null), (r) => sizeBucket(Number(r.bytes)), SIZE_BUCKETS.map((b) => b.key)),
    byPlatform: by(rows, (r) => label(r.platform)),
    byBrowser: by(rows, (r) => label(r.browser)),
    byNetwork: by(rows, (r) => label(r.effectiveType)),
    failures: [...failures.entries()].sort((a, b) => b[1] - a[1]).map(([code, n]) => ({ code, n })),
    retriesPerGb: gb > 0 ? withRetries.reduce((a, r) => a + (r.retries ?? 0), 0) / gb : null,
    phases: {
      uploadP50: quantile(upload, 0.5),
      uploadP90: quantile(upload, 0.9),
      processingP50: quantile(ready, 0.5),
      processingP90: quantile(ready, 0.9),
      serverCompleteP50: quantile(server, 0.5),
      serverCompleteP90: quantile(server, 0.9),
    },
  };
}

const SELECT = {
  correlationId: true, mediaId: true, status: true, failureCode: true, mode: true, source: true, platform: true, browser: true,
  effectiveType: true, bytes: true, retries: true, stalls: true, uploadMs: true, readyMs: true, serverCompleteMs: true, createdAt: true,
} as const;

export async function uploadDiagnostics(window: UploadWindow, now = Date.now()) {
  const since = new Date(now - UPLOAD_WINDOWS[window]);
  const rows: UploadRow[] = await db.uploadTelemetry.findMany({ where: { createdAt: { gte: since } }, select: SELECT, orderBy: { createdAt: "desc" }, take: ROW_CAP });
  return { window, since, capped: rows.length === ROW_CAP, summary: summarizeUploads(rows), recent: rows.slice(0, 50) };
}
