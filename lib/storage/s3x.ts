import { AwsClient, AwsV4Signer } from "aws4fetch";
import { createReadStream } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";

/**
 * S3-compatible object storage (Cloudflare R2, AWS S3, MinIO) over plain fetch + SigV4.
 * Kept free of "server-only" and env so it can be unit tested with a mocked fetch.
 *
 * Big browser uploads use S3 multipart with presigned part URLs: the server signs, the browser
 * PUTs each part straight to the bucket, the server completes. Every presigned PUT has its exact
 * Content-Length signed in, so a URL can only ever carry the bytes the server expected.
 */
export interface S3Config {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

export interface PartInfo {
  n: number;
  etag: string;
  size: number;
}

export const r2Endpoint = (accountId: string, override = "") =>
  (override || `https://${accountId.trim()}.r2.cloudflarestorage.com`).replace(/\/$/, "");

export const xmlEsc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
export const xmlUnesc = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#34;/g, '"').replace(/&amp;/g, "&");

/** First <name>value</name> in an XML string, unescaped. */
export function xmlTag(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? xmlUnesc(m[1]) : null;
}

export function parseParts(xml: string): { parts: PartInfo[]; truncated: boolean; next: string | null } {
  const parts: PartInfo[] = [];
  for (const m of xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g)) {
    const n = Number(xmlTag(m[1], "PartNumber"));
    const etag = xmlTag(m[1], "ETag") ?? "";
    const size = Number(xmlTag(m[1], "Size") ?? 0);
    if (n > 0 && etag) parts.push({ n, etag, size });
  }
  return { parts, truncated: xmlTag(xml, "IsTruncated") === "true", next: xmlTag(xml, "NextPartNumberMarker") };
}

/** R1508: one stored object as ListObjectsV2 reports it. */
export interface ListedObject {
  key: string;
  size: number;
  modified: Date;
}

/** R1508: a ListObjectsV2 answer: its objects in key order, and whether more follow. */
export function parseList(xml: string): { items: ListedObject[]; truncated: boolean } {
  const items: ListedObject[] = [];
  for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const key = xmlTag(m[1], "Key");
    if (!key) continue;
    const modified = new Date(xmlTag(m[1], "LastModified") ?? "");
    items.push({ key, size: Number(xmlTag(m[1], "Size") ?? 0), modified: Number.isNaN(modified.getTime()) ? new Date(0) : modified });
  }
  return { items, truncated: xmlTag(xml, "IsTruncated") === "true" };
}

export function completeXml(parts: { n: number; etag: string }[]) {
  const body = [...parts]
    .sort((a, b) => a.n - b.n)
    .map((p) => `<Part><PartNumber>${p.n}</PartNumber><ETag>${xmlEsc(p.etag)}</ETag></Part>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${body}</CompleteMultipartUpload>`;
}

/** Byte size of part n (1-based) of a file split into equal parts, the last one taking the rest. */
export function partBytes(size: number, partSize: number, n: number) {
  const total = Math.max(1, Math.ceil(size / partSize));
  if (n < 1 || n > total) return 0;
  return n < total ? partSize : size - partSize * (total - 1);
}

/** R1506: a ranged GET's answer is the range asked for: a 206, or a 200 whose body is exactly bytes 0..end. */
export const rangeAnswered = (status: number, range: { start: number; end: number }, contentLength: number) =>
  status === 206 || (status === 200 && range.start === 0 && contentLength === range.end + 1);

export class S3Error extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

async function fail(r: Response, what: string): Promise<never> {
  const text = await r.text().catch(() => "");
  throw new S3Error(r.status, xmlTag(text, "Code") ?? "", `${what} failed: ${r.status} ${xmlTag(text, "Message") ?? ""}`.trim());
}

export function makeS3(cfg: S3Config, opts: { pinLength?: boolean } = {}) {
  const pin = opts.pinLength !== false;
  const aws = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region || "auto", service: "s3", retries: 2 });
  const base = cfg.endpoint.replace(/\/$/, "");
  const url = (key: string, q = "") => `${base}/${cfg.bucket}/${key.split("/").map(encodeURIComponent).join("/")}${q ? `?${q}` : ""}`;

  /**
   * R1598: every GET/HEAD goes to fetch with a signal of its own. Inside a Next request, fetch dedupes a GET that has
   * no signal: it tee()s the body and keeps the unread branch, which buffers the WHOLE object in native memory (a
   * 150 MB video read held 150 MB of RSS until the request scope died). aws4fetch passes a bare Request, so it can
   * never opt out; sign here and call fetch the way put() does.
   */
  const fetchRead = async (target: string, method: "GET" | "HEAD" = "GET", headers: Record<string, string> = {}) => {
    for (let attempt = 0; ; attempt++) {
      const s = await new AwsV4Signer({
        url: target,
        method,
        headers,
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
        region: cfg.region || "auto",
        service: "s3",
      }).sign();
      const r = await fetch(s.url.toString(), { method, headers: s.headers, cache: "no-store", signal: new AbortController().signal });
      if (attempt >= 2 || (r.status < 500 && r.status !== 429)) return r;
      await r.body?.cancel().catch(() => {});
      await new Promise((ok) => setTimeout(ok, 100 * 2 ** attempt));
    }
  };

  const presign = async (method: "GET" | "PUT", target: string, ttlSec: number, contentLength?: number) => {
    const u = new URL(target);
    u.searchParams.set("X-Amz-Expires", String(ttlSec));
    const headers = new Headers();
    const pinned = pin && contentLength !== undefined;
    if (pinned) headers.set("content-length", String(contentLength));
    const signed = await new AwsV4Signer({
      url: u.toString(),
      method,
      headers,
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
      region: cfg.region || "auto",
      service: "s3",
      signQuery: true,
      allHeaders: pinned, // content-length is "unsignable" by default; we want it pinned
    }).sign();
    return signed.url.toString();
  };

  return {
    url,
    /**
     * 1134: server-side PUT of a whole object. R2 refuses a PUT without Content-Length (411 MissingContentLength).
     * aws4fetch hands fetch a Request object, and inside Next that body can go out chunked with no length, so every
     * photo upload failed. Sign the headers here and give fetch the raw bytes, which always carry their length.
     */
    async put(key: string, body: Buffer, contentType: string) {
      const bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      for (let attempt = 0; ; attempt++) {
        const s = await new AwsV4Signer({
          url: url(key),
          method: "PUT",
          headers: { "content-type": contentType },
          accessKeyId: cfg.accessKeyId,
          secretAccessKey: cfg.secretAccessKey,
          region: cfg.region || "auto",
          service: "s3",
        }).sign();
        const r = await fetch(s.url.toString(), { method: "PUT", headers: s.headers, body: bytes, cache: "no-store" });
        if (r.ok) return;
        if (attempt >= 2 || (r.status < 500 && r.status !== 429)) await fail(r, "put");
        await r.body?.cancel().catch(() => {});
        await new Promise((ok) => setTimeout(ok, 100 * 2 ** attempt));
      }
    },
    /**
     * R1361 cycle 5: PUT a file from disk as a stream with its exact Content-Length, never whole in memory. The
     * payload is UNSIGNED-PAYLOAD (aws4fetch's default for s3 header signing), so the bytes need no hash first. Not
     * through fetch: a stream body there can go out chunked with no length, which R2 refuses (411, see put above).
     */
    async putFile(key: string, path: string, size: number, contentType: string) {
      for (let attempt = 0; ; attempt++) {
        const s = await new AwsV4Signer({
          url: url(key),
          method: "PUT",
          headers: { "content-type": contentType },
          accessKeyId: cfg.accessKeyId,
          secretAccessKey: cfg.secretAccessKey,
          region: cfg.region || "auto",
          service: "s3",
        }).sign();
        const headers: Record<string, string> = Object.fromEntries(s.headers.entries());
        headers["content-length"] = String(size);
        const r = await sendFile(s.url, headers, path);
        if (r.status >= 200 && r.status < 300) return;
        if (attempt >= 2 || (r.status < 500 && r.status !== 429)) await fail(new Response(r.text, { status: r.status }), "put");
        await new Promise((ok) => setTimeout(ok, 100 * 2 ** attempt));
      }
    },
    presignGet: (key: string, ttlSec: number) => presign("GET", url(key), ttlSec),
    /** One-shot browser PUT for a whole small file, pinned to exactly `size` bytes. */
    presignPut: (key: string, size: number, ttlSec = 3600) => presign("PUT", url(key), ttlSec, size),
    presignPart: (key: string, uploadId: string, n: number, size: number, ttlSec = 3600) =>
      presign("PUT", url(key, `partNumber=${n}&uploadId=${encodeURIComponent(uploadId)}`), ttlSec, size),
    async head(key: string) {
      const r = await fetchRead(url(key), "HEAD");
      if (r.status === 404) return null;
      if (!r.ok) await fail(r, "head");
      return { size: Number(r.headers.get("content-length") ?? 0), type: r.headers.get("content-type") ?? "" };
    },
    async get(key: string, range?: { start: number; end: number }) {
      const headers: Record<string, string> = {};
      if (range) headers.range = `bytes=${range.start}-${range.end}`;
      const r = await fetchRead(url(key), "GET", headers);
      if (!r.ok || !r.body) await fail(r, "get");
      // R1506: a ranged read must come back as that range. A 200 here would stream the whole object into an upload
      // that promised a few MiB; only a range that is already the whole file may answer 200.
      if (range && !rangeAnswered(r.status, range, Number(r.headers.get("content-length") ?? -1))) {
        await r.body?.cancel().catch(() => {});
        throw new S3Error(502, "RangeIgnored", `get ${range.start}-${range.end}: storage answered ${r.status} without the range`);
      }
      // A ranged read reports the WHOLE object size, like the other drivers (Content-Range: bytes a-b/total).
      const total = Number(r.headers.get("content-range")?.split("/")[1] ?? r.headers.get("content-length") ?? 0);
      return { body: r.body!, size: total };
    },
    async del(key: string) {
      const r = await aws.fetch(url(key), { method: "DELETE" });
      if (!r.ok && r.status !== 404) await fail(r, "delete");
    },
    /** R1508: up to `max` objects under `prefix`, in key order, after the key `after` (ListObjectsV2 start-after). */
    async listPage(prefix: string, after = "", max = 1000) {
      const q = `list-type=2&max-keys=${Math.max(1, Math.min(1000, max))}&prefix=${encodeURIComponent(prefix)}${after ? `&start-after=${encodeURIComponent(after)}` : ""}`;
      const r = await fetchRead(`${base}/${cfg.bucket}?${q}`);
      if (!r.ok) await fail(r, "list");
      return parseList(await r.text());
    },
    async createMultipart(key: string, contentType: string) {
      const r = await aws.fetch(url(key, "uploads="), { method: "POST", headers: { "content-type": contentType } });
      if (!r.ok) await fail(r, "create multipart");
      const id = xmlTag(await r.text(), "UploadId");
      if (!id) throw new S3Error(502, "NoUploadId", "create multipart returned no UploadId");
      return id;
    },
    async listParts(key: string, uploadId: string) {
      const all: PartInfo[] = [];
      let marker: string | null = null;
      for (let page = 0; page < 20; page++) {
        const q = `uploadId=${encodeURIComponent(uploadId)}&max-parts=1000${marker ? `&part-number-marker=${encodeURIComponent(marker)}` : ""}`;
        const r = await fetchRead(url(key, q));
        if (!r.ok) await fail(r, "list parts");
        const { parts, truncated, next } = parseParts(await r.text());
        all.push(...parts);
        if (!truncated || !next) break;
        marker = next;
      }
      return all.sort((a, b) => a.n - b.n);
    },
    async completeMultipart(key: string, uploadId: string, parts: { n: number; etag: string }[]) {
      const r = await aws.fetch(url(key, `uploadId=${encodeURIComponent(uploadId)}`), {
        method: "POST",
        body: completeXml(parts),
        headers: { "content-type": "application/xml" },
      });
      // S3 can answer 200 and still put an <Error> in the body.
      const text = r.ok ? await r.text() : "";
      if (!r.ok) await fail(r, "complete multipart");
      if (/<Error>/.test(text)) throw new S3Error(500, xmlTag(text, "Code") ?? "", `complete multipart failed: ${xmlTag(text, "Message") ?? ""}`);
    },
    async abortMultipart(key: string, uploadId: string) {
      const r = await aws.fetch(url(key, `uploadId=${encodeURIComponent(uploadId)}`), { method: "DELETE" });
      if (!r.ok && r.status !== 404) await fail(r, "abort multipart");
    },
  };
}
/** One PUT of a file, piped from disk. Resolves with the answer (any status); rejects on a network or file error. */
function sendFile(target: URL, headers: Record<string, string>, path: string): Promise<{ status: number; text: string }> {
  const send = target.protocol === "http:" ? httpRequest : httpsRequest;
  return new Promise((ok, no) => {
    const req = send(target, { method: "PUT", headers, timeout: 120_000 }, (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      let kept = 0;
      res.on("data", (c: Buffer) => {
        if (kept < 64 * 1024) (chunks.push(c), (kept += c.length));
      });
      res.on("end", () => ok({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", no);
    });
    req.on("timeout", () => req.destroy(new Error("put timed out")));
    req.on("error", no);
    const file = createReadStream(path);
    file.on("error", (e) => req.destroy(e));
    file.pipe(req);
  });
}

export type S3 = ReturnType<typeof makeS3>;
