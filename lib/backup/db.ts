import "server-only";
import { spawn as nodeSpawn } from "node:child_process";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { db } from "../db";
import { env } from "../env";
import { redact } from "../health/core";
import { r2Config, r2Configured } from "../storage/index";
import { makeS3 } from "../storage/s3x";

/**
 * R1349: nightly database backup. Supabase Free keeps no backups, so this deployment makes its own: `pg_dump` of the
 * live Postgres, gzipped while it streams, uploaded to the R2 bucket the media already lives in, one object per day,
 * the object from BACKUP_KEEP_DAYS + 1 days ago deleted after each success. Memory stays bounded on the 512 MB Render
 * instance: parts of BACKUP_PART_BYTES go up as they fill (multipart), or one PUT when the whole dump is smaller.
 * The heartbeat (when, which object, how big) lives in Settings so the Watchdog's "backup" check can shout when a
 * night is missed. /api/cron/backup runs it at 21:30 UTC (03:00 IST), see vercel.json + scripts/cron-scheduler.mjs.
 */
export const BACKUP_PREFIX = "backups/db/";
export const BACKUP_KEEP_DAYS = 14;
/** A missed night plus slack: the Watchdog warns past this and goes critical past twice this. */
export const BACKUP_STALE_MS = 36 * 3_600_000;
/** R2 wants every part but the last at or above 5 MiB; 16 MiB keeps the buffer small on a 512 MB instance. */
export const BACKUP_PART_BYTES = 16 * 1024 * 1024;
export const CONTENT_TYPE = "application/gzip";
const SETTING_AT = "backup:db:last";
const SETTING_KEY = "backup:db:lastKey";
const SETTING_BYTES = "backup:db:lastBytes";

export const dayStamp = (d: Date) => d.toISOString().slice(0, 10);
export const backupKey = (d: Date) => `${BACKUP_PREFIX}outly-${dayStamp(d)}.sql.gz`;
/** The object that falls out of the retention window once today's backup exists. */
export const pruneKey = (d: Date) => backupKey(new Date(d.getTime() - (BACKUP_KEEP_DAYS + 1) * 86_400_000));

/** Backups are the always-on deployment's job (Render) and need the R2 bucket; Vercel and local dev skip. */
export function backupEnabled(e: Record<string, string | undefined> = process.env) {
  return Boolean(e.RENDER) && r2Configured();
}

/** libpq rejects URI parameters it does not know; Prisma's pool settings are stripped, everything else (sslmode...) stays. */
export function libpqUrl(raw: string) {
  const u = new URL(raw);
  for (const p of ["connection_limit", "pool_timeout", "pgbouncer", "schema", "socket_timeout", "statement_cache_size"]) u.searchParams.delete(p);
  return u.toString();
}

export type Uploader = {
  put(key: string, body: Buffer, contentType: string): Promise<unknown>;
  head(key: string): Promise<{ size: number } | null>;
  del(key: string): Promise<unknown>;
  createMultipart(key: string, contentType: string): Promise<string>;
  presignPart(key: string, uploadId: string, n: number, size: number): Promise<string> | string;
  completeMultipart(key: string, uploadId: string, parts: { n: number; etag: string }[]): Promise<unknown>;
};

/** Collects gzip output and ships it in parts; one PUT when it never reaches a full part. */
export class R2Sink {
  private chunks: Buffer[] = [];
  private size = 0;
  private uploadId: string | null = null;
  private parts: { n: number; etag: string }[] = [];
  total = 0;
  constructor(private s3: Uploader, private key: string, private partBytes = BACKUP_PART_BYTES, private fetchFn: typeof fetch = fetch) {}
  async write(chunk: Buffer) {
    this.chunks.push(chunk);
    this.size += chunk.length;
    this.total += chunk.length;
    if (this.size >= this.partBytes) await this.flush();
  }
  private async flush() {
    const body = Buffer.concat(this.chunks);
    this.chunks = [];
    this.size = 0;
    if (!this.uploadId) this.uploadId = await this.s3.createMultipart(this.key, CONTENT_TYPE);
    const n = this.parts.length + 1;
    const r = await this.fetchFn(await this.s3.presignPart(this.key, this.uploadId, n, body.length), { method: "PUT", body });
    if (!r.ok) throw new Error(`backup part ${n}: HTTP ${r.status}`);
    this.parts.push({ n, etag: r.headers.get("etag") ?? "" });
  }
  /** Called only after pg_dump exited 0, so a failed dump never becomes a complete object. */
  async end() {
    if (!this.uploadId) {
      await this.s3.put(this.key, Buffer.concat(this.chunks), CONTENT_TYPE);
      return;
    }
    if (this.size) await this.flush();
    await this.s3.completeMultipart(this.key, this.uploadId, this.parts);
  }
  get partCount() {
    return this.parts.length;
  }
}

export type BackupResult = { key: string; bytes: number; rawBytes: number; parts: number; ms: number; pruned: string };

type Opts = {
  now?: Date;
  s3?: Uploader;
  spawn?: typeof nodeSpawn;
  fetchFn?: typeof fetch;
  url?: string;
  partBytes?: number;
};

export async function runDbBackup(opts: Opts = {}): Promise<BackupResult> {
  const now = opts.now ?? new Date();
  const t = Date.now();
  const url = libpqUrl(opts.url ?? process.env.DIRECT_URL ?? env.DATABASE_URL);
  const s3 = opts.s3 ?? makeS3(r2Config());
  const key = backupKey(now);
  const sink = new R2Sink(s3, key, opts.partBytes, opts.fetchFn);

  // --no-owner/--no-privileges: restorable into any role (Supabase's `postgres` is not a superuser). Plain SQL so a
  // restore is `gunzip -c file | psql "$URL"` with nothing to install.
  const child = (opts.spawn ?? nodeSpawn)("pg_dump", ["--no-owner", "--no-privileges", "--format=plain", "--dbname", url], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PGCONNECT_TIMEOUT: "20" },
  });
  let stderr = "";
  child.stderr?.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2_000)));
  const exit = new Promise<number>((res, rej) => {
    child.on("error", rej);
    child.on("close", (code) => res(code ?? 1));
  });

  let rawBytes = 0;
  const count = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      rawBytes += chunk.length;
      cb(null, chunk);
    },
  });
  const out = new Writable({
    highWaterMark: 1 << 20,
    write(chunk: Buffer, _enc, cb) {
      sink.write(chunk).then(() => cb(), cb);
    },
  });
  await pipeline(child.stdout!, count, createGzip({ level: 6 }), out);
  const code = await exit;
  if (code !== 0) throw new Error(`pg_dump exited ${code}: ${redact(stderr.trim() || "(no stderr)", 300)}`);
  if (rawBytes === 0) throw new Error("pg_dump produced no output");
  await sink.end();

  const head = await s3.head(key);
  if (!head || head.size !== sink.total) throw new Error(`backup object ${key} is ${head ? head.size : "missing"} bytes, expected ${sink.total}`);

  const ms = Date.now() - t;
  await Promise.all([
    upsert(SETTING_AT, String(now.getTime())),
    upsert(SETTING_KEY, key),
    upsert(SETTING_BYTES, String(sink.total)),
  ]);
  const pruned = pruneKey(now);
  await s3.del(pruned).catch((e) => console.warn("[backup] prune", redact(e, 120)));
  return { key, bytes: sink.total, rawBytes, parts: sink.partCount, ms, pruned };
}

async function upsert(key: string, value: string) {
  await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export type LastBackup = { at: number | null; key: string | null; bytes: number | null };

export async function lastDbBackup(): Promise<LastBackup> {
  const rows = await db.setting.findMany({ where: { key: { in: [SETTING_AT, SETTING_KEY, SETTING_BYTES] } } });
  const v = (k: string) => rows.find((r) => r.key === k)?.value ?? null;
  const at = v(SETTING_AT);
  const bytes = v(SETTING_BYTES);
  return { at: at && /^\d+$/.test(at) ? Number(at) : null, key: v(SETTING_KEY), bytes: bytes && /^\d+$/.test(bytes) ? Number(bytes) : null };
}
