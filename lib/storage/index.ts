import "server-only";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, statSync, rmSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { makeS3, partBytes, r2Endpoint, type ListedObject, type PartInfo, type S3Config } from "./s3x";
import { env } from "../env";
import { hmac, safeEqual } from "../crypto";
import { sbStorage } from "../supabase/server";

/**
 * Private object storage. Nothing is publicly addressable: the browser only ever
 * receives short-lived signed URLs, and only after an ownership check.
 */
export interface StorageDriver {
  put(key: string, body: ReadableStream<Uint8Array> | Buffer, contentType: string, maxBytes?: number): Promise<{ size: number }>;
  /** A file on this server's disk, streamed with its exact length (bucket drivers; the others take put). */
  putFile?(key: string, path: string, contentType: string, maxBytes?: number): Promise<{ size: number }>;
  /** Short-lived URL the browser (or a platform like Instagram) can fetch. */
  signedUrl(key: string, ttlSec?: number): Promise<string>;
  read(key: string, range?: { start: number; end: number }): Promise<{ stream: Readable; size: number }>;
  stat(key: string): Promise<{ size: number } | null>;
  localPath?(key: string): string;
  remove(key: string): Promise<void>;
  /** R1508: stored objects under a prefix in key order, after `after` (the bucket reconcile, lib/storage/reconcile.ts). */
  list?(prefix: string, after?: string, max?: number): Promise<{ items: ListedObject[]; truncated: boolean }>;
  /** Present when the browser can upload straight to the bucket (no bytes through our server). */
  createDirectUpload?(key: string, file: { size: number; contentType: string }): Promise<DirectUpload>;
  /** S3/R2 multipart: presigned part URLs, the parts already stored, and the final stitch. */
  multipart?: {
    /** The configured part size (UPLOAD_PART_MB). A given upload uses partSizeFor(its size), kept on its UploadSession. */
    partSize: number;
    /** R1193: the part size for a file of `size` bytes: partSize, grown when the file would need over 10,000 parts. */
    partSizeFor(size: number): number;
    /** R1193: seconds a URL from sign() stays valid (UPLOAD_URL_TTL_SEC). */
    urlTtlSec: number;
    /** Presigned part URLs, each pinned to its part's exact byte size. `partSize` is the upload's own (default partSize). */
    sign(key: string, uploadId: string, size: number, parts: number[], partSize?: number): Promise<Record<number, string>>;
    list(key: string, uploadId: string): Promise<PartInfo[]>;
    complete(key: string, uploadId: string, parts: PartInfo[]): Promise<void>;
    abort(key: string, uploadId: string): Promise<void>;
  };
  readonly name: "local" | "s3" | "r2" | "supabase";
}

export type DirectUpload =
  | { mode: "tus"; token: string; url: string; resumableUrl: string }
  | { mode: "put"; url: string }
  | { mode: "multipart"; uploadId: string; partSize: number };

export class UploadTooLargeError extends Error {}

const ROOT = resolve(process.cwd(), "storage");

function safeKey(key: string) {
  if (!/^[a-zA-Z0-9/_\-.]+$/.test(key) || key.includes("..")) throw new Error("Invalid storage key");
  const p = resolve(ROOT, key);
  if (!p.startsWith(ROOT + sep)) throw new Error("Invalid storage key");
  return p;
}

export function signKey(key: string, exp: number) {
  return hmac(`${key}:${exp}`);
}
export function verifySignedKey(key: string, exp: number, sig: string) {
  return exp > Date.now() / 1000 && safeEqual(signKey(key, exp), sig);
}

const local: StorageDriver = {
  name: "local",
  async put(key, body, _ct, maxBytes) {
    const p = safeKey(key);
    mkdirSync(dirname(p), { recursive: true });
    if (Buffer.isBuffer(body)) {
      if (maxBytes && body.length > maxBytes) throw new UploadTooLargeError();
      await pipeline(Readable.from(body), createWriteStream(p));
      return { size: body.length };
    }
    let size = 0;
    const src = Readable.fromWeb(body as never);
    src.on("data", (c: Buffer) => {
      size += c.length;
      if (maxBytes && size > maxBytes) src.destroy(new UploadTooLargeError());
    });
    try {
      await pipeline(src, createWriteStream(p));
    } catch (e) {
      rmSync(p, { force: true });
      throw e;
    }
    return { size };
  },
  async signedUrl(key, ttlSec = 3600) {
    const exp = Math.floor(Date.now() / 1000) + ttlSec;
    return `/api/files/${key}?exp=${exp}&sig=${signKey(key, exp)}`;
  },
  async read(key, range) {
    const p = safeKey(key);
    const size = statSync(p).size;
    return { stream: createReadStream(p, range), size };
  },
  async stat(key) {
    const p = safeKey(key);
    return existsSync(p) ? { size: statSync(p).size } : null;
  },
  localPath: (key) => safeKey(key),
  async remove(key) {
    rmSync(safeKey(key), { force: true });
  },
  async list(prefix, after = "", max = 1000) {
    const top = prefix.slice(0, prefix.lastIndexOf("/") + 1);
    const dir = top ? safeKey(top.replace(/\/$/, "")) : ROOT;
    if (!existsSync(dir)) return { items: [], truncated: false };
    const all: ListedObject[] = [];
    for (const name of readdirSync(dir, { recursive: true }) as string[]) {
      const key = (top + String(name)).split(sep).join("/");
      if (!key.startsWith(prefix) || key <= after) continue;
      const st = statSync(resolve(ROOT, key));
      if (st.isFile()) all.push({ key, size: st.size, modified: st.mtime });
    }
    all.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return { items: all.slice(0, max), truncated: all.length > max };
  },
};

const MiB = 1024 * 1024;
/** R2 and S3 multipart rules: every part but the last at least 5 MiB, and no more than 10,000 parts. */
export const MIN_PART_BYTES = 5 * MiB;
export const MAX_PARTS = 10_000;

/** R1193: the part size for a file: `base` (at least 5 MiB), grown in whole MiB only when the file would need more than 10,000 parts. */
export function partSizeFor(size: number, base: number) {
  const b = Math.max(MIN_PART_BYTES, base);
  if (Math.ceil(size / b) <= MAX_PARTS) return b;
  return Math.ceil(size / MAX_PARTS / MiB) * MiB;
}

/**
 * R1596: a streamed body written to a temp file as it arrives, so a big upload through our server never sits whole in
 * memory (the bucket PUT then streams it from disk with its exact length). Past `maxBytes` it stops, removes the file
 * and throws UploadTooLargeError. The caller removes the file when done.
 */
export async function spool(body: ReadableStream<Uint8Array>, maxBytes?: number, dir = tmpdir()): Promise<{ path: string; size: number }> {
  const path = join(dir, `outly-up-${randomUUID()}`);
  let size = 0;
  const src = Readable.fromWeb(body as never);
  src.on("data", (c: Buffer) => {
    size += c.length;
    if (maxBytes && size > maxBytes) src.destroy(new UploadTooLargeError());
  });
  try {
    await pipeline(src, createWriteStream(path));
  } catch (e) {
    rmSync(path, { force: true });
    throw e;
  }
  return { path, size };
}

/** S3-compatible bucket (Cloudflare R2 or AWS S3). Private; reads and browser uploads go through presigned URLs. */
export function s3Driver(cfg: S3Config, name: "s3" | "r2", partSize = env.UPLOAD_PART_MB * MiB, urlTtlSec = env.UPLOAD_URL_TTL_SEC): StorageDriver {
  const c = makeS3(cfg, { pinLength: env.UPLOAD_PIN_LENGTH });
  return {
    name,
    async put(key, body, contentType, maxBytes) {
      if (Buffer.isBuffer(body)) {
        if (maxBytes && body.length > maxBytes) throw new UploadTooLargeError();
        await c.put(key, body, contentType);
        return { size: body.length };
      }
      // R1596: a stream (POST /api/media) goes through a temp file, not a Buffer of the whole video.
      const f = await spool(body, maxBytes);
      try {
        await c.putFile(key, f.path, f.size, contentType);
        return { size: f.size };
      } finally {
        rmSync(f.path, { force: true });
      }
    },
    async putFile(key, path, contentType, maxBytes) {
      const size = statSync(path).size;
      if (maxBytes && size > maxBytes) throw new UploadTooLargeError();
      await c.putFile(key, path, size, contentType);
      return { size };
    },
    signedUrl: (key, ttlSec = 3600) => c.presignGet(key, Math.min(ttlSec, 7 * 86400)),
    async read(key, range) {
      const r = await c.get(key, range);
      return { stream: Readable.fromWeb(r.body as never), size: r.size };
    },
    async stat(key) {
      const h = await c.head(key);
      return h ? { size: h.size } : null;
    },
    remove: (key) => c.del(key),
    list: (prefix, after, max) => c.listPage(prefix, after, max),
    async createDirectUpload(key, file) {
      const ps = partSizeFor(file.size, partSize);
      if (file.size <= ps) return { mode: "put", url: await c.presignPut(key, file.size, urlTtlSec) };
      return { mode: "multipart", uploadId: await c.createMultipart(key, file.contentType), partSize: ps };
    },
    multipart: {
      partSize,
      partSizeFor: (size) => partSizeFor(size, partSize),
      urlTtlSec,
      async sign(key, uploadId, size, parts, ps = partSize) {
        const out: Record<number, string> = {};
        for (const n of parts) out[n] = await c.presignPart(key, uploadId, n, partBytes(size, ps, n), urlTtlSec);
        return out;
      },
      list: (key, uploadId) => c.listParts(key, uploadId),
      complete: (key, uploadId, parts) => c.completeMultipart(key, uploadId, parts),
      abort: (key, uploadId) => c.abortMultipart(key, uploadId),
    },
  };
}

export const r2Config = (): S3Config => ({
  endpoint: r2Endpoint(env.R2_ACCOUNT_ID, env.R2_ENDPOINT),
  bucket: env.R2_BUCKET,
  accessKeyId: env.R2_ACCESS_KEY_ID,
  secretAccessKey: env.R2_SECRET_ACCESS_KEY,
  region: "auto",
});
export const r2Configured = () => Boolean((env.R2_ACCOUNT_ID || env.R2_ENDPOINT) && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_BUCKET);

const signCache = new Map<string, { url: string | null; exp: number }>();
const MISSING_TTL_MS = 60_000;

/*
 * Request coalescing for signed URLs. A page that renders 30 thumbnails asks for 30
 * URLs in the same tick; instead of 30 sequential round-trips to Supabase they are
 * collected for one macrotask and signed in a single batch call. Concurrent asks
 * for the same key share one promise, and a key that does not exist is remembered
 * as missing for a minute so a broken thumbnail does not cost a request per render.
 */
type Batch = { keys: Map<string, { resolve: (u: string | null) => void; reject: (e: unknown) => void }[]>; ttl: number };
// R1619: one batch (and one in-flight sign) per lifetime. A single shared batch took the FIRST caller's ttl, so a publish
// asking for a 6-hour link that joined a preview's batch got a 1-hour one, which a platform fetching hours later found dead.
const pending = new Map<number, Batch>();
const inflight = new Map<string, Promise<string | null>>();

function flushSoon(ttlSec: number) {
  const open = pending.get(ttlSec);
  if (open) return open;
  const fresh: Batch = { keys: new Map(), ttl: ttlSec };
  pending.set(ttlSec, fresh);
  setTimeout(async () => {
    const batch = fresh;
    pending.delete(ttlSec);
    const keys = [...batch.keys.keys()];
    try {
      const urls = keys.length === 1 ? new Map([[keys[0], await sbStorage.signedUrl(keys[0], batch.ttl).catch(() => null)]]) : await sbStorage.signedUrls(keys, batch.ttl);
      const now = Date.now();
      for (const k of keys) {
        const url = urls.get(k) ?? null;
        signCache.set(k, { url, exp: url ? now + batch.ttl * 1000 : now + MISSING_TTL_MS });
        batch.keys.get(k)!.forEach((w) => w.resolve(url));
      }
      while (signCache.size > 5000) signCache.delete(signCache.keys().next().value as string);
    } catch (e) {
      for (const k of keys) batch.keys.get(k)!.forEach((w) => w.reject(e));
    }
  }, 0);
  return fresh;
}

/**
 * How long a cached link must still live to be handed out again. R1619: a publish link (longer than an hour) must keep
 * 90% of what was asked, so a platform that fetches late (Instagram containers, a long retry) never gets one about to
 * die; a preview link keeps the old 25%.
 */
export const minLeftMs = (ttlSec: number) => (ttlSec > 3600 ? ttlSec * 900 : ttlSec * 250);

function signBatched(key: string, ttlSec: number): Promise<string | null> {
  const hit = signCache.get(key);
  const now = Date.now();
  // reuse a URL while it still has enough of its life left (minLeftMs); remember misses briefly
  if (hit && (hit.url ? hit.exp - now > minLeftMs(ttlSec) : hit.exp > now)) return Promise.resolve(hit.url);
  const flight = `${ttlSec}:${key}`;
  const running = inflight.get(flight);
  if (running) return running;
  const p = new Promise<string | null>((resolve, reject) => {
    const b = flushSoon(ttlSec);
    const list = b.keys.get(key) ?? [];
    list.push({ resolve, reject });
    b.keys.set(key, list);
  }).finally(() => inflight.delete(flight));
  inflight.set(flight, p);
  return p;
}

/**
 * R1596: Supabase's own guidance for big uploads is the direct storage hostname (`<ref>.storage.supabase.co`), which
 * skips the API gateway and is much faster for large files. Only a hosted project URL is rewritten; a self-hosted or
 * custom domain is kept as it is.
 */
export function storageHost(base: string): string {
  const u = base.replace(/\/$/, "");
  const m = /^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(u);
  return m ? `https://${m[1]}.storage.supabase.co` : u;
}

/** Supabase Storage over its REST API with the server secret key. Bucket is private; reads go through signed URLs. */
function supabase(): StorageDriver {
  return {
    name: "supabase",
    async put(key, body, contentType, maxBytes) {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(await new Response(body).arrayBuffer());
      if (maxBytes && buf.length > maxBytes) throw new UploadTooLargeError();
      await sbStorage.put(key, buf, contentType);
      return { size: buf.length };
    },
    async signedUrl(key, ttlSec = 3600) {
      const url = await signBatched(key, ttlSec);
      if (!url) throw new Error(`object not found: ${key}`);
      return url;
    },
    async read(key, range) {
      const r = await sbStorage.get(key, range);
      const total = Number(r.headers.get("content-range")?.split("/")[1] ?? r.headers.get("content-length") ?? 0);
      return { stream: Readable.fromWeb(r.body as never), size: total };
    },
    stat: (key) => sbStorage.info(key),
    async remove(key) {
      signCache.delete(key);
      await sbStorage.remove([key]);
    },
    async createDirectUpload(key) {
      const { token, url } = await sbStorage.createSignedUpload(key);
      return { mode: "tus", token, url, resumableUrl: `${storageHost(env.SUPABASE_URL)}/storage/v1/upload/resumable/sign` };
    },
  };
}

function pick(): StorageDriver {
  switch (env.STORAGE_DRIVER) {
    case "supabase":
      return supabase();
    case "r2":
      if (!r2Configured()) console.error("[storage] STORAGE_DRIVER=r2 but R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET are not all set");
      return s3Driver(r2Config(), "r2");
    case "s3":
      return s3Driver(
        { endpoint: env.S3_ENDPOINT, bucket: env.S3_BUCKET, accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY, region: env.S3_REGION },
        "s3",
      );
    default:
      return local;
  }
}

export const storage: StorageDriver = pick();
