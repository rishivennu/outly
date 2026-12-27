/**
 * R1596: the upload bench as a CI-sized test. The real lib/client/upload.ts, driven through the upload manager, sends
 * a 100 MB file to an in-process stand-in for /api/media/direct* and an S3 bucket behind one 100 Mbps uplink:
 * it must fill the link, a cut at 90% must resend at most two parts on the resume, and a bucket answering 503 must
 * not stop it. XMLHttpRequest is real HTTP over node:http streaming the Blob from disk; browser globals are put back
 * after. Zero-filled files in the OS temp folder; they are deleted at the end.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import http from "node:http";
import { closeSync, ftruncateSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MiB = 1048576;
const PART = 16 * MiB;
const MBPS = 100;

// ---- stub server (same rules as the bench's stub-server.ts) ----
type Up = { mediaId: string; uploadId: string; size: number; parts: number; got: Map<number, number>; refused: Set<number> };
const ups = new Map<string, Up>();
const seen = { uploadIds: new Set<string>(), completeT: [] as Record<string, unknown>[], initBodies: [] as Record<string, unknown>[], received: 0, refused: 0 };
let fail503At = 0;
let seq = 0;
let tokens = 0;
let tokensAt = performance.now();
async function throttle(bytes: number) {
  const rate = (MBPS * 1e6) / 8;
  for (;;) {
    const now = performance.now();
    tokens = Math.min(rate * 0.25, tokens + ((now - tokensAt) / 1000) * rate);
    tokensAt = now;
    if (tokens >= bytes) return void (tokens -= bytes);
    await Bun.sleep(Math.max(1, ((bytes - tokens) / rate) * 1000));
  }
}
async function drain(req: Request) {
  let n = 0;
  const r = req.body!.getReader();
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    await throttle(value.byteLength);
    n += value.byteLength;
    seen.received += value.byteLength;
  }
  return n;
}
const partBytes = (u: Up, n: number) => (n < u.parts ? PART : u.size - PART * (u.parts - 1));
let server: ReturnType<typeof Bun.serve>;
let BASE = "";
function startStub() {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    maxRequestBodySize: 1024 * MiB,
    idleTimeout: 120,
    async fetch(req) {
      const p = new URL(req.url).pathname;
      const id = req.headers.get("x-upload-id");
      if (id && p.startsWith("/api/media/direct")) seen.uploadIds.add(id);
      if (p === "/api/media/direct" && req.method === "GET") return Response.json({ direct: true, maxBytes: Number.MAX_SAFE_INTEGER, maxMb: 0 });
      if (p === "/api/media/direct" && req.method === "POST") {
        const b = (await req.json()) as { size: number };
        seen.initBodies.push(b);
        const u: Up = { mediaId: `m${++seq}`, uploadId: `u${seq}`, size: b.size, parts: Math.ceil(b.size / PART), got: new Map(), refused: new Set() };
        ups.set(u.uploadId, u);
        return Response.json({ mediaId: u.mediaId, key: `k/${u.mediaId}`, mode: "multipart", bucket: "b", token: "", uploadUrl: "", resumableUrl: "", chunkSize: 0, uploadId: u.uploadId, partSize: PART, parts: u.parts, sessionId: `s${seq}`, expiresAt: Date.now() + 86_400_000, ttl: 900 }, { status: 201 });
      }
      if (p === "/api/media/direct/parts") {
        const b = (await req.json()) as { uploadId: string; parts: number[]; list?: boolean };
        const u = ups.get(b.uploadId)!;
        const urls: Record<string, string> = {};
        for (const n of b.parts) urls[n] = `${BASE}/s3/${u.uploadId}/${n}`;
        return Response.json({ urls, uploaded: b.list ? [...u.got].map(([n, size]) => ({ n, size })) : undefined, partSize: PART, total: u.parts, ttl: 900 });
      }
      const m = /^\/s3\/(u\d+)\/(\d+)$/.exec(p);
      if (m && req.method === "PUT") {
        const u = ups.get(m[1])!;
        const n = Number(m[2]);
        if (fail503At && n > fail503At * u.parts && !u.refused.has(n)) {
          u.refused.add(n);
          seen.refused++;
          await drain(req);
          return new Response("<Error><Code>SlowDown</Code></Error>", { status: 503 });
        }
        const got = await drain(req);
        if (got !== partBytes(u, n)) return new Response("<Error><Code>IncompleteBody</Code></Error>", { status: 400 });
        u.got.set(n, got);
        return new Response(null, { status: 200, headers: { ETag: `"${u.uploadId}-${n}"` } });
      }
      if (p === "/api/media/direct/complete") {
        const b = (await req.json()) as { uploadId: string; t?: Record<string, unknown> };
        const u = ups.get(b.uploadId)!;
        if (b.t) seen.completeT.push(b.t);
        const missing = Array.from({ length: u.parts }, (_, i) => i + 1).filter((n) => u.got.get(n) !== partBytes(u, n));
        if (missing.length) return Response.json({ error: "parts missing", code: "PARTS_MISSING" }, { status: 409 });
        return Response.json({ media: { id: u.mediaId, status: "processing" } });
      }
      if (p === "/api/media/direct/abort" || p === "/api/media/direct/telemetry") return Response.json({ ok: true });
      if (p.startsWith("/api/media/m")) return Response.json({ media: { id: p.split("/").pop(), status: "ready" } });
      return new Response("not found", { status: 404 });
    },
  });
  BASE = `http://127.0.0.1:${server.port}`;
}

// ---- browser shims (as the bench's shims.ts), put back in afterAll ----
const wire = { sent: 0 };
const G = globalThis as Record<string, unknown>;
const KEYS = ["window", "document", "navigator", "XMLHttpRequest", "fetch", "localStorage", "location", "matchMedia", "addEventListener", "removeEventListener", "dispatchEvent"];
const saved = new Map<string, PropertyDescriptor | undefined>();
function installShims() {
  for (const k of KEYS) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  const target = new EventTarget();
  const def = (k: string, v: unknown) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  def("window", globalThis);
  def("addEventListener", target.addEventListener.bind(target));
  def("removeEventListener", target.removeEventListener.bind(target));
  def("dispatchEvent", target.dispatchEvent.bind(target));
  def("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  def("location", { href: `${BASE}/create`, pathname: "/create", search: "", origin: BASE });
  const docT = new EventTarget();
  def("document", { visibilityState: "visible", documentElement: { hasAttribute: () => false }, addEventListener: docT.addEventListener.bind(docT), removeEventListener: docT.removeEventListener.bind(docT) });
  def("navigator", { userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/131 r1596-test", onLine: true });
  const mem = new Map<string, string>();
  def("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k), key: (i: number) => [...mem.keys()][i] ?? null, get length() {
    return mem.size;
  } });
  const realFetch = saved.get("fetch")!.value as typeof fetch;
  def("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return realFetch(url.startsWith("/") ? BASE + url : url, { ...init, redirect: "error" });
  });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 6 });
  class XHR {
    upload: { onprogress: ((e: { loaded: number }) => void) | null } = { onprogress: null };
    status = 0;
    responseText = "";
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    onprogress: (() => void) | null = null;
    private m = "GET";
    private u = "";
    private h: Record<string, string> = {};
    private rh: http.IncomingHttpHeaders = {};
    private req: http.ClientRequest | null = null;
    private finished = false;
    open(m: string, u: string) {
      this.m = m;
      this.u = u.startsWith("/") ? BASE + u : u;
    }
    setRequestHeader(k: string, v: string) {
      this.h[k.toLowerCase()] = v;
    }
    getResponseHeader(k: string) {
      const v = this.rh[k.toLowerCase()];
      return v == null ? null : String(v);
    }
    abort() {
      if (this.finished) return;
      this.finished = true;
      this.req?.destroy();
      this.onabort?.();
    }
    send(body: Blob | null) {
      const headers = { ...this.h, "content-length": String(body?.size ?? 0) };
      const req = http.request(new URL(this.u), { method: this.m, headers, agent }, (res) => {
        this.status = res.statusCode ?? 0;
        this.rh = res.headers;
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => (chunks.push(c), this.onprogress?.()));
        res.on("end", () => {
          if (this.finished) return;
          this.finished = true;
          this.responseText = Buffer.concat(chunks).toString("utf8");
          this.onload?.();
        });
        res.on("error", () => this.fail());
      });
      this.req = req;
      req.on("error", () => this.fail());
      if (!body) return void req.end();
      void (async () => {
        let loaded = 0;
        let tick = 0;
        const reader = body.stream().getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done || this.finished) break;
            if (!req.write(value)) await new Promise<void>((r) => req.once("drain", () => r()));
            loaded += value.byteLength;
            wire.sent += value.byteLength;
            if (loaded - tick >= 256 * 1024 || loaded === body.size) (tick = loaded), this.upload.onprogress?.({ loaded });
          }
          req.end();
        } catch {
          this.fail();
        }
      })();
    }
    private fail() {
      if (this.finished) return;
      this.finished = true;
      this.onerror?.();
    }
  }
  def("XMLHttpRequest", XHR);
}
function restoreShims() {
  for (const [k, d] of saved) {
    if (d) Object.defineProperty(globalThis, k, d);
    else delete G[k];
  }
}

let dir = "";
function diskFile(size: number, name: string): File {
  const p = join(dir, `${name}-${size}.mp4`);
  const fd = openSync(p, "w");
  ftruncateSync(fd, size);
  closeSync(fd);
  const f = Bun.file(p, { type: "video/mp4" }) as unknown as File;
  Object.defineProperty(f, "name", { value: name, configurable: true });
  Object.defineProperty(f, "lastModified", { value: 1_700_000_000_000, configurable: true });
  return f;
}

type Mod = typeof import("../lib/client/upload-manager");
let mgr: Mod;
let storeMod: typeof import("../lib/client/upload-store");
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "r1596-bench-"));
  startStub();
  installShims();
  mgr = await import("../lib/client/upload-manager");
  storeMod = await import("../lib/client/upload-store");
});
afterAll(() => {
  restoreShims();
  server?.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

const make = (store = storeMod.createUploadStore(null)) => mgr.createUploadManager({ store, locks: null, channel: null, budget: 6, pollMs: { first: 50, max: 200, giveUpMs: 10_000 } });

describe("R1596 upload bench (100 Mbps stub)", () => {
  test(
    "100 MB fills the 100 Mbps link through the manager, with x-upload-id and telemetry on /complete",
    async () => {
      const m = make();
      const f = diskFile(100 * MiB, "full");
      const sent0 = wire.sent;
      const t0 = performance.now();
      const id = await m.enqueue(f, { source: "create" });
      let maxActive = 0;
      m.subscribe(id, (v) => (maxActive = Math.max(maxActive, v.active)));
      await m.whenUploaded(id);
      const sec = (performance.now() - t0) / 1000;
      const mbps = ((wire.sent - sent0) * 8) / sec / 1e6;
      expect(mbps).toBeGreaterThan(85);
      expect(wire.sent - sent0).toBe(100 * MiB);
      expect(maxActive).toBeGreaterThan(1);
      expect(maxActive).toBeLessThanOrEqual(6);
      expect(await m.whenReady(id)).toEqual({ mediaId: expect.any(String) });
      const uploadId = [...seen.uploadIds].at(-1)!;
      expect(uploadId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
      expect(seen.initBodies.at(-1)).toMatchObject({ reuse: true, source: "create" });
      const t = seen.completeT.at(-1)!;
      expect(t.bytesSent).toBe(100 * MiB);
      expect(t.concStart).toBeGreaterThan(0);
      expect(JSON.stringify(t)).not.toContain("full");
      expect(Object.keys(t)).not.toEqual(expect.arrayContaining(["browser", "os", "platform"]));
    },
    40_000,
  );

  test(
    "cut at 90%, then picked up again: at most two parts are sent again",
    async () => {
      const store = storeMod.createUploadStore(null);
      const f = diskFile(100 * MiB, "resume");
      const a = make(store);
      const id = await a.enqueue(f, { source: "bulk", resumeKey: "draft-r" });
      await new Promise<void>((resolve) => {
        const off = a.subscribe(id, (v) => {
          if (v.bytes >= 0.9 * f.size) {
            off();
            a.pause(id);
            resolve();
          }
        });
      });
      const sentBefore = wire.sent;
      // A reload: a new manager on the same store, and the file picked again.
      const b = make(store);
      await b.ready();
      expect(b.get(id)?.needsFile).toBe(true);
      await b.attach(id, f);
      await b.whenUploaded(id);
      const resent = wire.sent - sentBefore;
      console.log(`resume: ${(resent / MiB).toFixed(1)} MB sent again after the cut (ideal ${(0.1 * f.size / MiB).toFixed(1)} MB)`);
      expect(resent).toBeLessThanOrEqual(2 * PART + 4 * MiB);
      expect(resent).toBeGreaterThan(0);
      expect(seen.completeT.at(-1)!.resumes).toBe(1);
    },
    40_000,
  );

  test(
    "the bucket answering 503 once for each part of the second half: it slows down and still finishes",
    async () => {
      fail503At = 0.5;
      seen.refused = 0;
      try {
        const m = make();
        const f = diskFile(100 * MiB, "slowdown");
        const id = await m.enqueue(f, { source: "editor" });
        await m.whenUploaded(id);
        const t = seen.completeT.at(-1)!;
        console.log(`503: ${seen.refused} parts refused once, t.retries ${t.retries}, t.bytesSent ${t.bytesSent}`);
        expect(seen.refused).toBe(4); // parts 4 to 7 of 7
        expect(t.retries).toBe(4);
        expect(t.retries as number).toBeGreaterThan(0);
        expect(m.get(id)!.phase === "processing" || m.get(id)!.phase === "ready").toBe(true);
      } finally {
        fail503At = 0;
      }
    },
    60_000,
  );
});
