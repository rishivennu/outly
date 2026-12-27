import "server-only";
import { env } from "../env";

/**
 * R1594 store files on Supabase Storage, through its REST API with the server's secret key (never sent to a browser).
 *   store-files (PRIVATE): the paid PDFs. Never a public URL; a buyer only ever gets a signed link that lives
 *     SIGNED_URL_SECONDS, minted after every check in app/api/store/download.
 *   store-media (public): covers and preview samples. Keys are random, and nothing paid is ever written here.
 * Tests swap the driver with setStoreFiles().
 */
export const PRIVATE_BUCKET = "store-files";
export const PUBLIC_BUCKET = "store-media";

export interface StoreFiles {
  configured(): boolean;
  ensureBuckets(): Promise<void>;
  put(bucket: string, key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(bucket: string, key: string): Promise<Uint8Array | null>;
  remove(bucket: string, keys: string[]): Promise<void>;
  signedUrl(bucket: string, key: string, seconds: number, downloadName?: string): Promise<string>;
  publicUrl(bucket: string, key: string): string;
}

export class StorageDown extends Error {}

const base = () => env.SUPABASE_URL.replace(/\/+$/, "");
const headers = (extra: Record<string, string> = {}) => ({ apikey: env.SUPABASE_SECRET_KEY, authorization: `Bearer ${env.SUPABASE_SECRET_KEY}`, ...extra });
const path = (key: string) => key.split("/").map(encodeURIComponent).join("/");

async function call(url: string, init: RequestInit & { timeout?: number } = {}) {
  try {
    return await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(init.timeout ?? 30_000) });
  } catch (e) {
    throw new StorageDown(`Storage unreachable: ${(e as Error).message}`.slice(0, 200));
  }
}
async function fail(r: Response, what: string): Promise<never> {
  const t = (await r.text().catch(() => "")).slice(0, 200);
  if (r.status >= 500) throw new StorageDown(`${what}: storage answered ${r.status}`);
  throw new Error(`${what}: storage answered ${r.status} ${t}`);
}

const BUCKETS: Record<string, { public: boolean; file_size_limit: number; allowed_mime_types: string[] }> = {
  [PRIVATE_BUCKET]: { public: false, file_size_limit: 50 * 1024 * 1024, allowed_mime_types: ["application/pdf"] },
  [PUBLIC_BUCKET]: { public: true, file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ["image/jpeg", "image/png", "image/webp", "application/pdf"] },
};

let ensured = false;
const supabase: StoreFiles = {
  configured: () => !!(env.SUPABASE_URL && env.SUPABASE_SECRET_KEY),
  async ensureBuckets() {
    if (ensured) return;
    for (const [id, cfg] of Object.entries(BUCKETS)) {
      const r = await call(`${base()}/storage/v1/bucket/${id}`, { headers: headers() });
      if (r.ok) {
        const b: any = await r.json().catch(() => ({}));
        // A private bucket that somebody made public would expose every paid file: put it back, loudly.
        if (b && b.public !== cfg.public) {
          const u = await call(`${base()}/storage/v1/bucket/${id}`, { method: "PUT", headers: headers({ "content-type": "application/json" }), body: JSON.stringify({ ...cfg }) });
          if (!u.ok) await fail(u, `bucket ${id} visibility`);
          console.error(`[store] bucket ${id} had public=${b.public}; set back to ${cfg.public}`);
        }
        continue;
      }
      if (r.status !== 404 && r.status !== 400) await fail(r, `bucket ${id}`);
      const c = await call(`${base()}/storage/v1/bucket`, { method: "POST", headers: headers({ "content-type": "application/json" }), body: JSON.stringify({ id, name: id, ...cfg }) });
      if (!c.ok && c.status !== 409) await fail(c, `create bucket ${id}`);
    }
    ensured = true;
  },
  async put(bucket, key, body, contentType) {
    const r = await call(`${base()}/storage/v1/object/${bucket}/${path(key)}`, {
      method: "POST",
      headers: headers({ "content-type": contentType, "x-upsert": "false", "cache-control": bucket === PUBLIC_BUCKET ? "max-age=31536000" : "no-store" }),
      body: body as unknown as BodyInit,
      timeout: 120_000,
    });
    if (!r.ok) await fail(r, "upload");
  },
  async get(bucket, key) {
    const r = await call(`${base()}/storage/v1/object/authenticated/${bucket}/${path(key)}`, { headers: headers(), timeout: 60_000 });
    if (r.status === 404 || r.status === 400) return null;
    if (!r.ok) await fail(r, "read");
    return new Uint8Array(await r.arrayBuffer());
  },
  async remove(bucket, keys) {
    if (!keys.length) return;
    const r = await call(`${base()}/storage/v1/object/${bucket}`, { method: "DELETE", headers: headers({ "content-type": "application/json" }), body: JSON.stringify({ prefixes: keys }) });
    if (!r.ok && r.status !== 404) await fail(r, "delete");
  },
  async signedUrl(bucket, key, seconds, downloadName) {
    const r = await call(`${base()}/storage/v1/object/sign/${bucket}/${path(key)}`, { method: "POST", headers: headers({ "content-type": "application/json" }), body: JSON.stringify({ expiresIn: seconds }) });
    if (!r.ok) await fail(r, "sign");
    const j: any = await r.json().catch(() => ({}));
    const rel = typeof j?.signedURL === "string" ? j.signedURL : typeof j?.signedUrl === "string" ? j.signedUrl : "";
    if (!rel) throw new Error("Storage returned no signed link.");
    const url = new URL(rel.startsWith("http") ? rel : `${base()}/storage/v1${rel.startsWith("/") ? "" : "/"}${rel}`);
    if (downloadName) url.searchParams.set("download", downloadName);
    return url.toString();
  },
  publicUrl: (bucket, key) => `${base()}/storage/v1/object/public/${bucket}/${path(key)}`,
};

let driver: StoreFiles = supabase;
export const storeFiles = () => driver;
/** Tests only. */
export function setStoreFiles(d: StoreFiles | null) {
  driver = d ?? supabase;
  ensured = false;
}
