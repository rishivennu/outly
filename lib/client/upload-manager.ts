"use client";

import { ApiError } from "./api";
import { fileFingerprint, newStats, startConcurrency, telemetryOf, uploadVideo as sendFile, discardUpload, resumeSlot, type UploadInfo, type UploadOptions, type UploadPhase, type UploadProgress, type UploadStats, type UploadedMedia } from "./upload";
import { createUploadStore, type JobRecord, type UploadStore } from "./upload-store";
import { UPLOAD_ID_HEADER, type UploadSource } from "@/lib/media/upload-telemetry";

/**
 * R1596: the one upload manager. Every surface hands it a File and reads one JobView back; lib/client/upload.ts stays
 * the transport. One job per file (by fingerprint), at most MAX_JOBS running and one budget of part PUTs for the whole
 * tab, so two uploads share the uplink instead of fighting for it. The queue lives in IndexedDB (never the File), a
 * second tab never sends a job this tab holds (navigator.locks), and whenReady waits for the Media to be "ready".
 */
export type { UploadSource };
export type JobPhase = "queued" | "preparing" | "uploading" | "reconnecting" | "resuming" | "verifying" | "processing" | "ready" | "paused" | "failed" | "cancelled" | "elsewhere";

export interface JobView {
  id: string;
  name: string;
  size: number;
  source: UploadSource;
  phase: JobPhase;
  bytes: number;
  left: number;
  fraction: number;
  /** Bytes a second, null when nothing is moving. */
  speed: number | null;
  eta: number | null;
  partsDone: number;
  partsTotal: number;
  active: number;
  mediaId?: string;
  media?: unknown;
  reused?: boolean;
  error?: { message: string; code?: string; status?: number };
  /** Remembered from before a reload: the File is gone, so it waits for attach(). */
  needsFile: boolean;
}

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
const deferred = <T>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  promise.catch(() => {});
  return { promise, resolve, reject };
};

interface Job {
  view: JobView;
  rec: JobRecord;
  file: File | null;
  seq: number;
  ctrl: AbortController | null;
  stats: UploadStats;
  uploaded: Deferred<UploadedMedia<unknown>>;
  ready: Deferred<{ mediaId: string }>;
  lastEmit: number;
  timer: ReturnType<typeof setTimeout> | null;
  polling: boolean;
}

/** One budget of part PUTs for the tab. Earlier jobs are served first (FIFO), so the running one is never starved. */
export function partBudget(max: number) {
  let used = 0;
  const waiting: { pri: number; at: number; go: () => void; signal?: AbortSignal; drop: () => void }[] = [];
  let order = 0;
  const grant = () => {
    while (used < max && waiting.length) {
      waiting.sort((a, b) => a.pri - b.pri || a.at - b.at);
      const w = waiting.shift()!;
      used++;
      w.go();
    }
  };
  const ticket = () => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      used--;
      grant();
    };
  };
  return {
    max,
    get used() {
      return used;
    },
    get waiting() {
      return waiting.length;
    },
    acquire(pri = 0, signal?: AbortSignal): Promise<() => void> {
      if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
      if (used < max && !waiting.length) {
        used++;
        return Promise.resolve(ticket());
      }
      return new Promise((resolve, reject) => {
        const w = {
          pri,
          at: order++,
          signal,
          go: () => (signal?.removeEventListener("abort", w.drop), resolve(ticket())),
          drop: () => {
            const i = waiting.indexOf(w);
            if (i >= 0) waiting.splice(i, 1);
            reject(new DOMException("Aborted", "AbortError"));
          },
        };
        signal?.addEventListener("abort", w.drop, { once: true });
        waiting.push(w);
      });
    },
  };
}

type Locks = { request(name: string, opts: { ifAvailable?: boolean; signal?: AbortSignal }, cb: (lock: unknown) => Promise<unknown> | unknown): Promise<unknown> };
type Channel = { postMessage(m: unknown): void; onmessage: ((e: { data: unknown }) => void) | null; close?(): void };

export interface ManagerOptions {
  store?: UploadStore;
  transport?: <M>(file: File, onProgress: UploadProgress, signal?: AbortSignal, opts?: UploadOptions) => Promise<UploadedMedia<M>>;
  /** Parts in flight across the tab; capped at 6. */
  budget?: number;
  maxJobs?: number;
  emitMs?: number;
  fingerprint?: (file: File, stable: boolean) => Promise<string>;
  /** The Media's status, for whenReady. */
  mediaStatus?: (mediaId: string, uploadId: string) => Promise<{ status?: string; media?: unknown }>;
  pollMs?: { first: number; max: number; giveUpMs: number };
  locks?: Locks | null;
  channel?: Channel | null;
  beacon?: (body: unknown, uploadId: string) => void;
  newId?: () => string;
}

const MAX_BUDGET = 6;
const LIVE: JobPhase[] = ["preparing", "uploading", "reconnecting", "resuming", "verifying", "elsewhere"];
const DONE: JobPhase[] = ["ready", "cancelled"];
/** A remembered job older than this is dropped on load: its server session (24 h) is gone too. */
const STALE_MS = 24 * 3_600_000;
const abortErr = () => new DOMException("Aborted", "AbortError");
const isAbort = (e: unknown) => (e as Error)?.name === "AbortError";

const toJobPhase = (p: UploadPhase): JobPhase => (p === "finalizing" ? "verifying" : p === "processing" ? "verifying" : p);
const toUploadPhase = (p: JobPhase): UploadPhase =>
  p === "verifying" ? "finalizing" : p === "processing" || p === "ready" ? "processing" : p === "queued" || p === "paused" ? "preparing" : p === "elsewhere" || p === "failed" || p === "cancelled" ? "reconnecting" : p;

/** JobView in the engine's terms, for the surfaces still drawing UploadInfo (UploadFileCard). */
export function asUploadInfo(v: JobView): UploadInfo {
  return { phase: toUploadPhase(v.phase), bytes: v.bytes, total: v.size, speed: v.phase === "uploading" ? v.speed : null, partsDone: v.partsDone, partsTotal: v.partsTotal, active: v.active };
}

const defaultId = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`);

async function defaultStatus(mediaId: string, uploadId: string) {
  const r = await fetch(`/api/media/${encodeURIComponent(mediaId)}`, { credentials: "same-origin", headers: { [UPLOAD_ID_HEADER]: uploadId } });
  if (r.status === 404) return { status: "failed" };
  if (!r.ok) throw new ApiError(r.status, "status");
  const j = (await r.json()) as { media?: { status?: string } };
  return { status: j.media?.status, media: j.media };
}

function defaultBeacon(body: unknown, uploadId: string) {
  if (typeof fetch === "undefined") return;
  void fetch("/api/media/direct/telemetry", { method: "POST", keepalive: true, credentials: "same-origin", headers: { "content-type": "application/json", [UPLOAD_ID_HEADER]: uploadId }, body: JSON.stringify(body) }).catch(() => {});
}

export function createUploadManager(o: ManagerOptions = {}) {
  const store = o.store ?? createUploadStore();
  const transport = o.transport ?? sendFile;
  const nav = typeof navigator === "undefined" ? undefined : (navigator as Parameters<typeof startConcurrency>[0]);
  const budget = partBudget(Math.min(MAX_BUDGET, Math.max(1, o.budget ?? startConcurrency(nav).max)));
  const maxJobs = o.maxJobs ?? 3;
  const emitMs = o.emitMs ?? 200;
  const fingerprint = o.fingerprint ?? fileFingerprint;
  const mediaStatus = o.mediaStatus ?? defaultStatus;
  const poll = o.pollMs ?? { first: 1500, max: 10_000, giveUpMs: 15 * 60_000 };
  const locks: Locks | null = o.locks !== undefined ? o.locks : typeof navigator !== "undefined" ? ((navigator as { locks?: Locks }).locks ?? null) : null;
  const channel: Channel | null = o.channel !== undefined ? o.channel : typeof BroadcastChannel !== "undefined" ? (new BroadcastChannel("outly-uploads") as unknown as Channel) : null;
  const beacon = o.beacon ?? defaultBeacon;
  const newId = o.newId ?? defaultId;

  const jobs = new Map<string, Job>();
  const subs = new Map<string, Set<(v: JobView) => void>>();
  const picking = new Map<string, Promise<string>>();
  let seq = 0;
  let loaded: Promise<void> | null = null;

  const deliver = (j: Job) => {
    j.lastEmit = Date.now();
    if (j.timer) clearTimeout(j.timer);
    j.timer = null;
    const v = { ...j.view };
    for (const k of [j.view.id, "*"]) for (const cb of subs.get(k) ?? []) cb(v);
  };
  /** Bytes at most every emitMs (the last value always lands); a phase change at once. */
  const emit = (j: Job, force = false) => {
    if (force || Date.now() - j.lastEmit >= emitMs) return deliver(j);
    j.timer ??= setTimeout(() => deliver(j), emitMs - (Date.now() - j.lastEmit));
  };
  const save = (j: Job) => {
    j.rec = { ...j.rec, phase: j.view.phase, bytes: j.view.bytes, mediaId: j.view.mediaId, updatedAt: Date.now() };
    if (DONE.includes(j.view.phase)) void store.delJob(j.rec.id).catch(() => {});
    else void store.putJob(j.rec).catch(() => {});
  };
  const setPhase = (j: Job, p: JobPhase, extra: Partial<JobView> = {}) => {
    const changed = j.view.phase !== p;
    j.view = { ...j.view, ...extra, phase: p };
    if (p !== "uploading") j.view.speed = j.view.eta = null;
    if (changed) save(j);
    emit(j, true);
    if (changed) channel?.postMessage({ type: "view", view: { ...j.view, media: undefined } });
  };
  const opts = (j: Job): UploadOptions => ({
    resumeKey: j.rec.resumeKey,
    budget: { acquire: (signal) => budget.acquire(j.seq, signal) },
    uploadId: j.rec.uploadId,
    source: j.rec.source,
    reuse: true,
    store,
    stats: j.stats,
  });
  const slotOf = (j: Job) => resumeSlot({ name: j.rec.name, size: j.rec.size, lastModified: j.rec.lastModified }, j.rec.resumeKey);

  function viewOf(r: JobRecord, needsFile: boolean): JobView {
    return { id: r.id, name: r.name, size: r.size, source: r.source as UploadSource, phase: r.phase as JobPhase, bytes: r.bytes, left: Math.max(0, r.size - r.bytes), fraction: r.size ? r.bytes / r.size : 0, speed: null, eta: null, partsDone: 0, partsTotal: 0, active: 0, mediaId: r.mediaId, needsFile };
  }
  function makeJob(r: JobRecord, file: File | null): Job {
    return { view: viewOf(r, !file), rec: r, file, seq: seq++, ctrl: null, stats: newStats(), uploaded: deferred(), ready: deferred(), lastEmit: 0, timer: null, polling: false };
  }

  /** Jobs from an earlier visit: paused until the file is picked again, or still waiting on the server's processing. */
  function load() {
    loaded ??= (async () => {
      await store.migrate().catch(() => 0);
      const recs = await store.jobs().catch(() => [] as JobRecord[]);
      for (const r of recs.sort((a, b) => a.createdAt - b.createdAt)) {
        if (jobs.has(r.id)) continue;
        if (Date.now() - r.updatedAt > STALE_MS || DONE.includes(r.phase as JobPhase)) {
          void store.delJob(r.id).catch(() => {});
          continue;
        }
        const j = makeJob(r, null);
        jobs.set(r.id, j);
        if (r.phase === "processing" && r.mediaId) watchReady(j);
        else if (r.phase !== "failed") j.view.phase = "paused";
        emit(j, true);
      }
    })();
    return loaded;
  }

  const running = () => [...jobs.values()].filter((j) => j.ctrl && LIVE.includes(j.view.phase)).length;
  function schedule() {
    const queued = [...jobs.values()].filter((j) => j.view.phase === "queued" && j.file && !j.ctrl).sort((a, b) => a.seq - b.seq);
    for (const j of queued) {
      if (running() >= maxJobs) return;
      void start(j);
    }
  }

  /** Holds this job's cross-tab lock; when another tab holds it, waits (phase "elsewhere") until it lets go. */
  async function hold(j: Job, signal: AbortSignal): Promise<() => void> {
    if (!locks) return () => {};
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const name = `outly-upload:${j.rec.id}`;
    const got = await new Promise<boolean>((resolve, reject) => {
      locks.request(name, { ifAvailable: true }, (lock) => (resolve(!!lock), lock ? held : undefined)).catch(reject);
    });
    if (got) return release;
    setPhase(j, "elsewhere");
    await new Promise<void>((resolve, reject) => {
      locks.request(name, { signal }, () => (resolve(), held)).catch(reject);
    });
    return release;
  }

  async function start(j: Job) {
    const file = j.file!;
    const ctrl = new AbortController();
    j.ctrl = ctrl;
    j.view.error = undefined;
    setPhase(j, "preparing");
    let lastBytes = j.view.bytes;
    const onProgress: UploadProgress = (fraction, eta, info) => {
      if (ctrl.signal.aborted || j.ctrl !== ctrl) return;
      const bytes = info?.bytes ?? Math.round(fraction * file.size);
      const p = info ? toJobPhase(info.phase) : "uploading";
      lastBytes = bytes;
      const extra: Partial<JobView> = { bytes, left: Math.max(0, file.size - bytes), fraction: Math.min(1, fraction), speed: info?.speed ?? null, eta, partsDone: info?.partsDone ?? 0, partsTotal: info?.partsTotal ?? 0, active: info?.active ?? 0 };
      if (p !== j.view.phase) setPhase(j, p, extra);
      else {
        j.view = { ...j.view, ...extra };
        emit(j);
      }
    };
    let release: (() => void) | null = null;
    try {
      release = await hold(j, ctrl.signal);
      if (j.view.phase === "elsewhere") setPhase(j, "preparing");
      const r = await transport<unknown>(file, onProgress, ctrl.signal, opts(j));
      if (j.ctrl !== ctrl) return;
      const media = r.media as { id?: string; status?: string } | null;
      finish(j, { ...r, media });
    } catch (e) {
      if (j.ctrl !== ctrl) return;
      if (isAbort(e) || ctrl.signal.aborted) return;
      const err = e instanceof ApiError ? { message: e.message, code: e.code, status: e.status } : { message: (e as Error)?.message || "The upload didn't go through." };
      j.ctrl = null;
      setPhase(j, "failed", { error: err, active: 0 });
      beacon({ mediaId: (await sessionMedia(j)) ?? undefined, event: "failed", failureCode: failureCode(e), source: j.rec.source, size: j.rec.size, t: telemetryOf(j.stats, nav as never) }, j.rec.uploadId);
      const old = j.uploaded;
      j.uploaded = deferred();
      old.reject(e);
    } finally {
      release?.();
      if (j.ctrl === ctrl) j.ctrl = null;
      schedule();
    }
  }

  async function sessionMedia(j: Job) {
    const s = (await store.get(slotOf(j)).catch(() => null)) as { mediaId?: string } | null;
    return s?.mediaId ?? j.view.mediaId ?? null;
  }

  function finish(j: Job, r: UploadedMedia<unknown>) {
    const media = r.media as { id?: string; status?: string } | null;
    const mediaId = media?.id;
    j.ctrl = null;
    const ready = !!r.reused || media?.status === "ready";
    setPhase(j, ready ? "ready" : "processing", { mediaId, media: r.media, reused: r.reused, bytes: j.rec.size, left: 0, fraction: 1, active: 0 });
    j.uploaded.resolve(r);
    channel?.postMessage({ type: "done", id: j.rec.id, media: r.media, reused: r.reused });
    if (ready && mediaId) j.ready.resolve({ mediaId });
    else watchReady(j);
  }

  /** The verification gate: polls the Media until the server says "ready" (or "failed"), backing off to `max`. */
  function watchReady(j: Job) {
    if (j.polling || !j.view.mediaId) return;
    j.polling = true;
    const t0 = Date.now();
    const mediaId = j.view.mediaId;
    void (async () => {
      for (let wait = poll.first; ; wait = Math.min(poll.max, Math.round(wait * 1.5))) {
        await new Promise((r) => setTimeout(r, wait));
        if (!jobs.has(j.rec.id) || j.view.phase === "cancelled") return;
        const s = await mediaStatus(mediaId, j.rec.uploadId).catch(() => null);
        if (s?.status === "ready") {
          setPhase(j, "ready", { media: s.media ?? j.view.media });
          beacon({ mediaId, event: "ready", source: j.rec.source, t: { phaseMs: { ready: Date.now() - t0 } } }, j.rec.uploadId);
          j.ready.resolve({ mediaId });
          break;
        }
        if (s?.status === "failed") {
          const error = { message: "We couldn't read this video. Try exporting it again as MP4.", code: "MEDIA_FAILED" };
          setPhase(j, "failed", { error });
          j.ready.reject(new ApiError(422, error.message, error.code));
          j.ready = deferred();
          break;
        }
        if (Date.now() - t0 > poll.giveUpMs) {
          j.ready.reject(new ApiError(504, "This video is still processing. Try again in a minute.", "STILL_PROCESSING"));
          j.ready = deferred();
          break;
        }
      }
      j.polling = false;
    })();
  }

  channel &&
    (channel.onmessage = (e) => {
      const m = e.data as { type?: string; id?: string; view?: JobView; media?: unknown; reused?: boolean };
      const id = m.id ?? m.view?.id;
      const j = id ? jobs.get(id) : undefined;
      if (!j) return;
      if (m.type === "view" && m.view && j.view.phase === "elsewhere") {
        j.view = { ...j.view, bytes: m.view.bytes, left: m.view.left, fraction: m.view.fraction };
        emit(j);
      }
      // The other tab finished it: take its answer instead of sending the file again.
      if (m.type === "done" && (j.view.phase === "elsewhere" || j.view.phase === "queued" || j.view.phase === "paused")) {
        const c = j.ctrl;
        j.ctrl = null;
        c?.abort();
        finish(j, { media: m.media, reused: m.reused });
      }
    });

  const failureCode = (e: unknown) => {
    if (e instanceof ApiError) return (e.code && /^[A-Z0-9_]{1,48}$/.test(e.code) ? e.code : e.status === 0 ? "NETWORK" : `HTTP_${e.status}`).slice(0, 48);
    return "UNKNOWN";
  };

  const api = {
    /** One job per file: the same file again (queued, running, paused or done) is the same job. */
    async enqueue(file: File, o: { source: UploadSource; resumeKey?: string; meta?: Record<string, string> }): Promise<string> {
      await load();
      const key = `${file.name}:${file.size}:${file.lastModified}:${o.resumeKey ?? ""}`;
      const pending = picking.get(key);
      if (pending) return pending;
      const p = (async () => {
        const fp = await fingerprint(file, !!o.resumeKey);
        const id = `j:${fp}`;
        const old = jobs.get(id);
        if (old) {
          if (!old.file) old.file = file;
          old.view.needsFile = false;
          if (old.view.phase === "failed" || old.view.phase === "paused" || old.view.phase === "cancelled") {
            if (old.view.phase === "paused") old.stats.resumes++;
            setPhase(old, "queued");
            schedule();
          }
          return id;
        }
        const now = Date.now();
        const rec: JobRecord = { id, uploadId: newId(), name: file.name, size: file.size, type: file.type, lastModified: file.lastModified, source: o.source, resumeKey: o.resumeKey, meta: o.meta, phase: "queued", bytes: 0, createdAt: now, updatedAt: now };
        const j = makeJob(rec, file);
        jobs.set(id, j);
        save(j);
        emit(j, true);
        schedule();
        return id;
      })();
      picking.set(key, p);
      try {
        return await p;
      } finally {
        picking.delete(key);
      }
    },
    /** A job remembered from before a reload, given its file again. Refuses a different file. */
    async attach(id: string, file: File) {
      await load();
      const j = jobs.get(id);
      if (!j) throw new ApiError(404, "That upload isn't here any more. Pick the file to start it again.", "NO_JOB");
      const fp = await fingerprint(file, !!j.rec.resumeKey);
      if (`j:${fp}` !== id) throw new ApiError(409, "That's a different file from the one that was uploading.", "FILE_CHANGED");
      j.file = file;
      j.view.needsFile = false;
      j.stats.resumes++;
      setPhase(j, "queued");
      schedule();
    },
    pause(id: string) {
      const j = jobs.get(id);
      if (!j || !(LIVE.includes(j.view.phase) || j.view.phase === "queued")) return;
      const c = j.ctrl;
      j.ctrl = null;
      c?.abort();
      setPhase(j, "paused", { active: 0 });
      beacon({ event: "paused", source: j.rec.source, t: telemetryOf(j.stats, nav as never) }, j.rec.uploadId);
      schedule();
    },
    resume(id: string) {
      const j = jobs.get(id);
      if (!j || j.view.phase !== "paused" || !j.file) return;
      j.stats.resumes++;
      setPhase(j, "queued");
      schedule();
    },
    retry(id: string) {
      const j = jobs.get(id);
      if (!j || j.view.phase !== "failed") return;
      if (!j.file && j.view.mediaId) {
        // Uploaded, but the server said "failed" or took too long: only the readiness check runs again.
        setPhase(j, "processing", { error: undefined });
        watchReady(j);
        return;
      }
      if (!j.file) return;
      setPhase(j, "queued", { error: undefined });
      schedule();
    },
    /** Stops for good: drops the saved session and tells the server to let go of the parts and the space. */
    async cancel(id: string) {
      const j = jobs.get(id);
      if (!j) return;
      const c = j.ctrl;
      j.ctrl = null;
      c?.abort();
      const was = j.view.phase;
      // R1596: marked first, so a surface that aborts its own signal right after (a pause) finds nothing to pause.
      setPhase(j, "cancelled", { active: 0 });
      jobs.delete(id);
      if (was !== "ready" && was !== "processing") {
        await discardUpload({ name: j.rec.name, size: j.rec.size, lastModified: j.rec.lastModified }, { resumeKey: j.rec.resumeKey, store, uploadId: j.rec.uploadId });
        beacon({ event: "aborted", source: j.rec.source, size: j.rec.size, t: telemetryOf(j.stats, nav as never) }, j.rec.uploadId);
      }
      j.uploaded.reject(abortErr());
      j.ready.reject(abortErr());
      schedule();
    },
    /** Forgets a finished job (ready, failed) so the list stays short. */
    dismiss(id: string) {
      const j = jobs.get(id);
      if (!j || LIVE.includes(j.view.phase)) return;
      jobs.delete(id);
      void store.delJob(id).catch(() => {});
    },
    get(id: string): JobView | null {
      const j = jobs.get(id);
      return j ? { ...j.view } : null;
    },
    list(): JobView[] {
      return [...jobs.values()].sort((a, b) => a.seq - b.seq).map((j) => ({ ...j.view }));
    },
    /** `cb` gets the view now and on every change: bytes at most every 200 ms, a phase change at once. */
    subscribe(id: string | "*", cb: (v: JobView) => void): () => void {
      const set = subs.get(id) ?? new Set();
      subs.set(id, set);
      set.add(cb);
      if (id !== "*") {
        const j = jobs.get(id);
        if (j) cb({ ...j.view });
      }
      return () => void set.delete(cb);
    },
    /** In the server: the parts are stitched and checked (Media "processing" or "ready"). Rejects on failure or cancel. */
    whenUploaded<M = unknown>(id: string): Promise<UploadedMedia<M>> {
      const j = jobs.get(id);
      if (!j) return Promise.reject(new ApiError(404, "No such upload.", "NO_JOB"));
      if (j.view.phase === "processing" || j.view.phase === "ready") return Promise.resolve({ media: j.view.media as M, reused: j.view.reused });
      return j.uploaded.promise as Promise<UploadedMedia<M>>;
    },
    /** Only once the Media is "ready": scheduling and publishing wait on this. */
    whenReady(id: string): Promise<{ mediaId: string }> {
      const j = jobs.get(id);
      if (!j) return Promise.reject(new ApiError(404, "No such upload.", "NO_JOB"));
      if (j.view.phase === "ready" && j.view.mediaId) return Promise.resolve({ mediaId: j.view.mediaId });
      return j.ready.promise;
    },
    /**
     * The old uploadVideo call shape on top of the manager, for surfaces that draw their own progress: resolves when
     * the server has the file, rejects on failure. Aborting `signal` pauses the job (Resume picks it up again), or
     * cancels it with `cancelOnAbort` for surfaces where a stop means the file is not wanted.
     */
    async upload<M>(file: File, onProgress: UploadProgress, signal: AbortSignal | undefined, o: UploadCall): Promise<UploadedMedia<M>> {
      if (signal?.aborted) throw abortErr();
      const id = await api.enqueue(file, o);
      o.onJob?.(id);
      const off = api.subscribe(id, (v) => {
        if (v.phase === "processing" || v.phase === "ready") return;
        onProgress(v.fraction, v.eta, asUploadInfo(v));
      });
      const stop = () => (o.cancelOnAbort ? api.cancel(id) : api.pause(id));
      signal?.addEventListener("abort", stop, { once: true });
      try {
        const aborted = new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(abortErr()), { once: true }));
        aborted.catch(() => {});
        const r = await Promise.race([api.whenUploaded<M>(id), aborted]);
        onProgress(1, 0, asUploadInfo({ ...api.get(id)!, phase: "processing" }));
        return r;
      } finally {
        off();
        signal?.removeEventListener("abort", stop);
      }
    },
    /** For tests and the admin view. */
    budget,
    ready: load,
  };
  return api;
}

export type UploadManager = ReturnType<typeof createUploadManager>;

export interface UploadCall {
  source: UploadSource;
  resumeKey?: string;
  onJob?: (id: string) => void;
  cancelOnAbort?: boolean;
}

let shared: UploadManager | null = null;
/** The tab's manager, made on first use in the browser. */
export function uploads(): UploadManager {
  shared ??= createUploadManager();
  return shared;
}

/** R1596: the old uploadVideo shape, sent through the tab's manager so every surface shares one uplink budget. */
export function uploadVideo<M = unknown>(file: File, onProgress: UploadProgress | undefined, signal: AbortSignal | undefined, o: UploadCall): Promise<UploadedMedia<M>> {
  return uploads().upload<M>(file, onProgress ?? (() => {}), signal, o);
}
