/**
 * R1596: the one upload manager (lib/client/upload-manager.ts) and its IndexedDB store (lib/client/upload-store.ts):
 * one job per file, one part budget for the tab, pause / resume / cancel / retry, the queue surviving a reload, the
 * old localStorage slots moved once, throttled progress, whenReady waiting for "ready", and two tabs never sending
 * the same job. The transport is a fake here; tests/round-1596-upload-bench.test.ts drives the real one.
 */
import { describe, expect, test } from "bun:test";
import { createUploadManager, partBudget, type JobView } from "../lib/client/upload-manager";
import { createUploadStore } from "../lib/client/upload-store";
import type { UploadOptions, UploadProgress, UploadedMedia } from "../lib/client/upload";

/** A tiny in-memory IndexedDB: just what upload-store uses (open + upgrade, get, put, delete, getAll). */
function fakeIdb() {
  const dbs = new Map<string, { version: number; stores: Map<string, { keyPath?: string; rows: Map<string, unknown> }> }>();
  const request = <T>(fn: () => T) => {
    const r: { result?: T; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
    queueMicrotask(() => {
      try {
        r.result = fn();
        r.onsuccess?.();
      } catch (e) {
        r.error = e;
        r.onerror?.();
      }
    });
    return r;
  };
  const dbOf = (d: NonNullable<ReturnType<typeof dbs.get>>) => ({
    objectStoreNames: { contains: (n: string) => d.stores.has(n) },
    createObjectStore: (n: string, o?: { keyPath?: string }) => d.stores.set(n, { keyPath: o?.keyPath, rows: new Map() }),
    transaction: (n: string) => ({
      objectStore: () => {
        const s = d.stores.get(n)!;
        return {
          get: (k: string) => request(() => structuredClone(s.rows.get(k))),
          put: (v: unknown, k?: string) => request(() => void s.rows.set(k ?? (v as Record<string, string>)[s.keyPath!], structuredClone(v))),
          delete: (k: string) => request(() => void s.rows.delete(k)),
          getAll: () => request(() => [...s.rows.values()].map((v) => structuredClone(v))),
        };
      },
    }),
  });
  return {
    open(name: string, version: number) {
      const r: { result?: unknown; onupgradeneeded?: () => void; onsuccess?: () => void; onerror?: () => void } = {};
      queueMicrotask(() => {
        let d = dbs.get(name);
        const fresh = !d || d.version < version;
        if (!d) dbs.set(name, (d = { version, stores: new Map() }));
        r.result = dbOf(d);
        if (fresh) (d.version = version), r.onupgradeneeded?.();
        r.onsuccess?.();
      });
      return r;
    },
  } as unknown as IDBFactory;
}

function fakeLocalStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  const ls = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
  (globalThis as { localStorage?: unknown }).localStorage = ls;
  return m;
}

const file = (name: string, size = 64 * 1048576, lastModified = 1) => {
  const f = new File([new Uint8Array(8)], name, { type: "video/mp4", lastModified });
  Object.defineProperty(f, "size", { value: size });
  return f;
};
const fp = async (f: File) => `${f.name}:${f.size}:abc`;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean, ms = 2000) {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await tick(2);
  }
}

/** A transport that sends `parts` parts through the budget, one tick each, and can be held, failed or aborted. */
function fakeTransport(o: { parts?: number; partMs?: number; failOnce?: Set<string>; status?: string; gate?: Promise<void> } = {}) {
  const calls: { name: string; opts?: UploadOptions }[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fn = async <M>(f: File, onProgress: UploadProgress, signal?: AbortSignal, opts?: UploadOptions): Promise<UploadedMedia<M>> => {
    calls.push({ name: f.name, opts });
    if (o.gate) await o.gate;
    const parts = o.parts ?? 4;
    const each = f.size / parts;
    let done = 0;
    const one = async () => {
      const release = await opts!.budget!.acquire(signal);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await tick(o.partMs ?? 5);
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        done++;
        onProgress(done / parts, 1, { phase: "uploading", bytes: done * each, total: f.size, speed: 1e6, partsDone: done, partsTotal: parts, active: inFlight });
      } finally {
        inFlight--;
        release();
      }
    };
    await Promise.all(Array.from({ length: parts }, one));
    if (o.failOnce?.has(f.name)) {
      o.failOnce.delete(f.name);
      const { ApiError } = await import("../lib/client/api");
      throw new ApiError(500, "The upload didn't go through.", "BOOM");
    }
    onProgress(0.999, null, { phase: "finalizing", bytes: f.size, total: f.size, speed: null, partsDone: parts, partsTotal: parts, active: 0 });
    return { media: { id: `m-${f.name}`, status: o.status ?? "processing" } as M };
  };
  return { fn, calls, get maxInFlight() {
    return maxInFlight;
  } };
}

const quiet = { locks: null, channel: null, beacon: () => {}, fingerprint: fp };

describe("upload-store", () => {
  test("sessions and jobs round-trip through IndexedDB, and survive a new store on the same database", async () => {
    fakeLocalStorage();
    const idb = fakeIdb();
    const a = createUploadStore(idb);
    await a.set("outly-up:k:d1:a.mp4:10", { mediaId: "m1", at: 1 });
    await a.putJob({ id: "j:1", uploadId: "u-123456789", name: "a.mp4", size: 10, type: "video/mp4", lastModified: 1, source: "create", phase: "uploading", bytes: 5, createdAt: 1, updatedAt: 1 });
    const b = createUploadStore(idb);
    expect(await b.get("outly-up:k:d1:a.mp4:10")).toEqual({ mediaId: "m1", at: 1 });
    expect((await b.jobs()).map((j) => j.id)).toEqual(["j:1"]);
    await b.del("outly-up:k:d1:a.mp4:10");
    await b.delJob("j:1");
    expect(await b.get("outly-up:k:d1:a.mp4:10")).toBeNull();
    expect(await b.jobs()).toEqual([]);
  });
  test("the old localStorage slots move once, and nothing else is touched", async () => {
    const ls = fakeLocalStorage({ "outly-up:a.mp4:10:1": JSON.stringify({ mediaId: "m1" }), "outly-up:k:d:b.mp4:20": JSON.stringify({ mediaId: "m2" }), "other-key": "x" });
    const s = createUploadStore(fakeIdb());
    expect(await s.migrate()).toBe(2);
    expect([...ls.keys()].sort()).toEqual(["other-key", "outly-uploads:migrated"]);
    expect(await s.get("outly-up:a.mp4:10:1")).toEqual({ mediaId: "m1" });
    ls.set("outly-up:late.mp4:1:1", JSON.stringify({ mediaId: "m3" }));
    expect(await s.migrate()).toBe(0);
    // A slot written after the move (an old tab still open) is still found, and moved on that read.
    expect(await s.get("outly-up:late.mp4:1:1")).toEqual({ mediaId: "m3" });
    expect(ls.has("outly-up:late.mp4:1:1")).toBe(false);
  });
  test("no IndexedDB (private mode, SSR): memory only, same API", async () => {
    fakeLocalStorage();
    const s = createUploadStore(null);
    await s.set("x", { a: 1 });
    expect(await s.get("x")).toEqual({ a: 1 });
  });
  test("never stores a File: a job record is plain data", async () => {
    const src = await Bun.file(new URL("../lib/client/upload-store.ts", import.meta.url)).text();
    expect(src).not.toMatch(/\bBlob\b|: File\b/);
  });
});

describe("part budget", () => {
  test("at most max at once; earlier jobs first, then arrival order", async () => {
    const b = partBudget(2);
    const order: string[] = [];
    const r1 = await b.acquire(5);
    const r2 = await b.acquire(5);
    const late = b.acquire(9).then((r) => (order.push("job9"), r));
    const early = b.acquire(1).then((r) => (order.push("job1"), r));
    expect(b.used).toBe(2);
    r1();
    r1(); // a second release of the same slot is a no-op
    await tick();
    expect(order).toEqual(["job1"]);
    r2();
    await tick();
    expect(order).toEqual(["job1", "job9"]);
    (await early)();
    (await late)();
    expect(b.used).toBe(0);
  });
  test("an aborted wait leaves the queue", async () => {
    const b = partBudget(1);
    const r = await b.acquire();
    const ac = new AbortController();
    const w = b.acquire(0, ac.signal);
    ac.abort();
    await expect(w).rejects.toThrow();
    expect(b.waiting).toBe(0);
    r();
    expect(b.used).toBe(0);
  });
});

describe("upload manager", () => {
  test("the same file twice is one job and one transport run", async () => {
    fakeLocalStorage();
    const t = fakeTransport();
    const m = createUploadManager({ ...quiet, store: createUploadStore(fakeIdb()), transport: t.fn });
    const f = file("a.mp4");
    const [a, b] = await Promise.all([m.enqueue(f, { source: "create" }), m.enqueue(f, { source: "create" })]);
    expect(a).toBe(b);
    await m.whenUploaded(a);
    expect(await m.enqueue(f, { source: "bulk" })).toBe(a);
    expect(t.calls.length).toBe(1);
    expect(t.calls[0].opts?.reuse).toBe(true);
    expect(t.calls[0].opts?.uploadId).toBeTruthy();
  });

  test("three jobs share one budget of parts, never over it", async () => {
    fakeLocalStorage();
    const t = fakeTransport({ parts: 8, partMs: 4 });
    const m = createUploadManager({ ...quiet, store: createUploadStore(fakeIdb()), transport: t.fn, budget: 5, maxJobs: 3 });
    const ids = await Promise.all(["a", "b", "c"].map((n) => m.enqueue(file(`${n}.mp4`), { source: "agent" })));
    await Promise.all(ids.map((id) => m.whenUploaded(id)));
    expect(t.maxInFlight).toBeLessThanOrEqual(5);
    expect(t.maxInFlight).toBeGreaterThanOrEqual(4);
    expect(m.budget.used).toBe(0);
  });

  test("the budget is capped at 6 whatever is asked", () => {
    const m = createUploadManager({ ...quiet, store: createUploadStore(null), budget: 40 });
    expect(m.budget.max).toBe(6);
  });

  test("more jobs than maxJobs wait in order", async () => {
    fakeLocalStorage();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const t = fakeTransport({ gate });
    const m = createUploadManager({ ...quiet, store: createUploadStore(fakeIdb()), transport: t.fn, maxJobs: 2 });
    const ids = [];
    for (const n of ["a", "b", "c"]) ids.push(await m.enqueue(file(`${n}.mp4`), { source: "bulk" }));
    await tick(5);
    expect(t.calls.map((c) => c.name)).toEqual(["a.mp4", "b.mp4"]);
    expect(m.get(ids[2])!.phase).toBe("queued");
    release();
    await Promise.all(ids.map((id) => m.whenUploaded(id)));
    expect(t.calls.map((c) => c.name)).toEqual(["a.mp4", "b.mp4", "c.mp4"]);
  });

  test("pause, resume, cancel and retry", async () => {
    fakeLocalStorage();
    const beacons: { event: string }[] = [];
    const t = fakeTransport({ parts: 20, partMs: 10, failOnce: new Set(["r.mp4"]) });
    const store = createUploadStore(fakeIdb());
    const m = createUploadManager({ ...quiet, beacon: (b) => beacons.push(b as { event: string }), store, transport: t.fn, budget: 2 });

    const id = await m.enqueue(file("p.mp4"), { source: "editor" });
    await until(() => (m.get(id)?.bytes ?? 0) > 0);
    m.pause(id);
    expect(m.get(id)!.phase).toBe("paused");
    const at = m.get(id)!.bytes;
    await tick(40);
    expect(m.get(id)!.bytes).toBe(at); // nothing moves while paused
    m.resume(id);
    await m.whenUploaded(id);
    expect(t.calls.filter((c) => c.name === "p.mp4").length).toBe(2);
    expect(t.calls.at(-1)!.opts!.stats!.resumes).toBe(1);

    const r = await m.enqueue(file("r.mp4"), { source: "editor" });
    await expect(m.whenUploaded(r)).rejects.toThrow("didn't go through");
    expect(m.get(r)!.phase).toBe("failed");
    expect(m.get(r)!.error?.code).toBe("BOOM");
    expect(beacons.some((b) => b.event === "failed")).toBe(true);
    m.retry(r);
    await m.whenUploaded(r);
    expect(m.get(r)!.phase).toBe("processing");

    const c = await m.enqueue(file("c.mp4"), { source: "editor" });
    await store.set("outly-up:c.mp4:67108864:1", { mediaId: "mc", uploadId: "x", at: Date.now() });
    const seen: string[] = [];
    m.subscribe(c, (v) => seen.push(v.phase));
    const wait = m.whenUploaded(c);
    await m.cancel(c);
    await expect(wait).rejects.toThrow();
    expect(seen.at(-1)).toBe("cancelled");
    expect(m.get(c)).toBeNull();
    expect(await store.get("outly-up:c.mp4:67108864:1")).toBeNull();
    expect(beacons.some((b) => b.event === "aborted")).toBe(true);
  });

  test("the queue survives a reload: paused until the same file is picked again", async () => {
    fakeLocalStorage();
    const idb = fakeIdb();
    let release!: () => void;
    const t1 = fakeTransport({ gate: new Promise<void>((r) => (release = r)) });
    const m1 = createUploadManager({ ...quiet, store: createUploadStore(idb), transport: t1.fn });
    const f = file("long.mp4");
    const id = await m1.enqueue(f, { source: "create", resumeKey: "draft-1" });
    await tick(5);
    void release;
    // "Reload": a new manager on the same database, without the File.
    const t2 = fakeTransport();
    const m2 = createUploadManager({ ...quiet, store: createUploadStore(idb), transport: t2.fn });
    await m2.ready();
    const v = m2.get(id)!;
    expect(v.phase).toBe("paused");
    expect(v.needsFile).toBe(true);
    expect(v.source).toBe("create");
    await expect(m2.attach(id, file("other.mp4"))).rejects.toThrow("different file");
    await m2.attach(id, f);
    await m2.whenUploaded(id);
    expect(t2.calls[0].opts?.resumeKey).toBe("draft-1");
    expect(t2.calls[0].opts?.uploadId).toBe(t1.calls[0].opts?.uploadId); // one x-upload-id for the job, across the reload
  });

  test("progress is throttled; phase changes are not", async () => {
    fakeLocalStorage();
    const t = fakeTransport({ parts: 200, partMs: 0 });
    const m = createUploadManager({ ...quiet, store: createUploadStore(fakeIdb()), transport: t.fn, budget: 6, emitMs: 200 });
    const views: JobView[] = [];
    m.subscribe("*", (v) => views.push(v));
    const id = await m.enqueue(file("t.mp4"), { source: "format" });
    await m.whenUploaded(id);
    await tick(250);
    const uploading = views.filter((v) => v.phase === "uploading");
    expect(uploading.length).toBeLessThan(20);
    expect(views.map((v) => v.phase)).toEqual(expect.arrayContaining(["queued", "preparing", "uploading", "verifying", "processing"]));
  });

  test("whenReady waits for the Media to be ready; a reuse is ready at once", async () => {
    fakeLocalStorage();
    let status = "processing";
    let asked = 0;
    const t = fakeTransport();
    const m = createUploadManager({ ...quiet, store: createUploadStore(fakeIdb()), transport: t.fn, mediaStatus: async () => (asked++, { status }), pollMs: { first: 5, max: 10, giveUpMs: 5000 } });
    const id = await m.enqueue(file("w.mp4"), { source: "bulk" });
    let ready = false;
    const p = m.whenReady(id).then((r) => ((ready = true), r));
    await m.whenUploaded(id);
    await tick(30);
    expect(ready).toBe(false);
    expect(m.get(id)!.phase).toBe("processing");
    status = "ready";
    expect(await p).toEqual({ mediaId: "m-w.mp4" });
    expect(m.get(id)!.phase).toBe("ready");
    expect(asked).toBeGreaterThan(1);

    const reuse = createUploadManager({ ...quiet, store: createUploadStore(fakeIdb()), transport: (async () => ({ media: { id: "old", status: "ready" }, reused: true })) as never });
    const rid = await reuse.enqueue(file("same.mp4"), { source: "library" });
    expect(await reuse.whenReady(rid)).toEqual({ mediaId: "old" });
    expect(reuse.get(rid)!.reused).toBe(true);
  });

  test("a Media that fails processing fails whenReady", async () => {
    fakeLocalStorage();
    const m = createUploadManager({ ...quiet, store: createUploadStore(fakeIdb()), transport: fakeTransport().fn, mediaStatus: async () => ({ status: "failed" }), pollMs: { first: 2, max: 5, giveUpMs: 5000 } });
    const id = await m.enqueue(file("bad.mp4"), { source: "create" });
    await expect(m.whenReady(id)).rejects.toThrow("couldn't read");
    expect(m.get(id)!.phase).toBe("failed");
  });

  test("two tabs: the second waits on the lock and takes the first tab's answer, never sending the file", async () => {
    fakeLocalStorage();
    // navigator.locks stand-in shared by both "tabs".
    const held = new Map<string, Promise<unknown>>();
    const locks = {
      async request(name: string, o: { ifAvailable?: boolean; signal?: AbortSignal }, cb: (l: unknown) => unknown) {
        if (held.has(name)) {
          if (o.ifAvailable) return cb(null);
          while (held.has(name)) await held.get(name);
        }
        const p = Promise.resolve(cb({ name }));
        held.set(name, p);
        await p;
        held.delete(name);
      },
    };
    const ports: { onmessage: ((e: { data: unknown }) => void) | null; postMessage(m: unknown): void }[] = [];
    const chan = () => {
      const me = { onmessage: null as ((e: { data: unknown }) => void) | null, postMessage: (m: unknown) => ports.filter((p) => p !== me).forEach((p) => queueMicrotask(() => p.onmessage?.({ data: structuredClone(m) }))) };
      ports.push(me);
      return me;
    };
    const idb = fakeIdb();
    const t1 = fakeTransport({ parts: 10, partMs: 5 });
    const t2 = fakeTransport();
    const tabA = createUploadManager({ ...quiet, locks, channel: chan(), store: createUploadStore(idb), transport: t1.fn });
    const tabB = createUploadManager({ ...quiet, locks, channel: chan(), store: createUploadStore(idb), transport: t2.fn });
    const f = file("shared.mp4");
    const id = await tabA.enqueue(f, { source: "create" });
    await until(() => tabA.get(id)?.phase === "uploading");
    const idB = await tabB.enqueue(f, { source: "create" });
    expect(idB).toBe(id);
    await until(() => tabB.get(id)?.phase === "elsewhere");
    const r = await tabB.whenUploaded(id);
    expect((r.media as { id: string }).id).toBe("m-shared.mp4");
    expect(t2.calls.length).toBe(0);
  });

  test("upload(): the old uploadVideo shape, where an abort pauses the job", async () => {
    fakeLocalStorage();
    const t = fakeTransport({ parts: 30, partMs: 5 });
    const m = createUploadManager({ ...quiet, store: createUploadStore(fakeIdb()), transport: t.fn, budget: 1 });
    const ac = new AbortController();
    let jobId = "";
    const fr: number[] = [];
    const p = m.upload(file("u.mp4"), (f) => fr.push(f), ac.signal, { source: "clipper", onJob: (id) => (jobId = id) });
    await until(() => fr.length > 1);
    ac.abort();
    await expect(p).rejects.toThrow();
    expect(m.get(jobId)!.phase).toBe("paused");
    const again = await m.upload<{ id: string }>(file("u.mp4"), () => {}, undefined, { source: "clipper" });
    expect(again.media.id).toBe("m-u.mp4");
  });
});
