"use client";

/**
 * R1596: where unfinished uploads are remembered, in IndexedDB "outly-uploads". Two stores: `sessions` (the engine's
 * saved init per resume slot, what lib/client/upload.ts used to keep in localStorage) and `jobs` (the manager's
 * queue, so a reload or another page still knows what was going up). Files are never stored: only names, sizes,
 * fingerprints and the server's session ids. Without IndexedDB (private mode, SSR) it keeps them in memory.
 */
export interface JobRecord {
  id: string;
  /** The x-upload-id of this job, kept across pause, resume and reload. */
  uploadId: string;
  name: string;
  size: number;
  type: string;
  lastModified: number;
  source: string;
  resumeKey?: string;
  meta?: Record<string, string>;
  phase: string;
  bytes: number;
  mediaId?: string;
  createdAt: number;
  updatedAt: number;
}

/** The engine's view: one saved init per resume slot. Async because IndexedDB is. */
export interface SessionStore {
  get(slot: string): Promise<unknown | null>;
  set(slot: string, value: unknown): Promise<void>;
  del(slot: string): Promise<void>;
}

export interface UploadStore extends SessionStore {
  getJob(id: string): Promise<JobRecord | null>;
  putJob(j: JobRecord): Promise<void>;
  delJob(id: string): Promise<void>;
  jobs(): Promise<JobRecord[]>;
  /** Moves every old localStorage slot (outly-up:*) into `sessions`, once per browser. Returns how many moved. */
  migrate(): Promise<number>;
}

const DB = "outly-uploads";
const SESSIONS = "sessions";
const JOBS = "jobs";
const LEGACY_PREFIX = "outly-up:";
const MIGRATED = "outly-uploads:migrated";

type Ls = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
const legacy = (): Ls | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

function openDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = idb.open(DB, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains(SESSIONS)) d.createObjectStore(SESSIONS);
      if (!d.objectStoreNames.contains(JOBS)) d.createObjectStore(JOBS, { keyPath: "id" });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function memoryBackend() {
  const s = new Map<string, unknown>();
  const j = new Map<string, JobRecord>();
  return {
    get: async (store: string, k: string) => ((store === SESSIONS ? s.get(k) : j.get(k)) ?? null) as never,
    put: async (store: string, v: unknown, k?: string) => void (store === SESSIONS ? s.set(k!, v) : j.set((v as JobRecord).id, v as JobRecord)),
    del: async (store: string, k: string) => void (store === SESSIONS ? s.delete(k) : j.delete(k)),
    all: async () => [...j.values()],
  };
}

function idbBackend(idb: IDBFactory) {
  let db: Promise<IDBDatabase> | null = null;
  const tx = async (store: string, mode: IDBTransactionMode) => {
    db ??= openDb(idb).catch((e) => ((db = null), Promise.reject(e)));
    return (await db).transaction(store, mode).objectStore(store);
  };
  return {
    get: async (store: string, k: string) => ((await req((await tx(store, "readonly")).get(k))) ?? null) as never,
    put: async (store: string, v: unknown, k?: string) => void (await req(k === undefined ? (await tx(store, "readwrite")).put(v) : (await tx(store, "readwrite")).put(v, k))),
    del: async (store: string, k: string) => void (await req((await tx(store, "readwrite")).delete(k))),
    all: async () => (await req((await tx(JOBS, "readonly")).getAll())) as JobRecord[],
  };
}

/** `idb` null = memory only (tests, private mode). Any IndexedDB failure falls back to memory for the rest of the tab. */
export function createUploadStore(idb: IDBFactory | null = typeof indexedDB === "undefined" ? null : indexedDB): UploadStore {
  const mem = memoryBackend();
  let be: ReturnType<typeof memoryBackend> = idb ? idbBackend(idb) : mem;
  const safe = async <T>(fn: (b: typeof be) => Promise<T>): Promise<T> => {
    try {
      return await fn(be);
    } catch {
      be = mem;
      return fn(mem);
    }
  };
  const store: UploadStore = {
    async get(slot) {
      const v = await safe((b) => b.get(SESSIONS, slot));
      if (v) return v;
      // A slot written by a build before R1596 (or by a surface still on the old path) is read once and moved.
      const ls = legacy();
      const raw = ls?.getItem(slot);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw);
        await safe((b) => b.put(SESSIONS, parsed, slot));
        ls?.removeItem(slot);
        return parsed;
      } catch {
        return null;
      }
    },
    set: (slot, value) => safe((b) => b.put(SESSIONS, value, slot)),
    async del(slot) {
      await safe((b) => b.del(SESSIONS, slot));
      try {
        legacy()?.removeItem(slot);
      } catch {}
    },
    getJob: (id) => safe((b) => b.get(JOBS, id)),
    putJob: (j) => safe((b) => b.put(JOBS, j)),
    delJob: (id) => safe((b) => b.del(JOBS, id)),
    jobs: () => safe((b) => b.all()),
    async migrate() {
      const ls = legacy();
      if (!ls || ls.getItem(MIGRATED)) return 0;
      const keys: string[] = [];
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        if (k?.startsWith(LEGACY_PREFIX)) keys.push(k);
      }
      let moved = 0;
      for (const k of keys) {
        const raw = ls.getItem(k);
        try {
          if (raw) await safe((b) => b.put(SESSIONS, JSON.parse(raw), k));
          moved++;
        } catch {}
        ls.removeItem(k);
      }
      try {
        ls.setItem(MIGRATED, "1");
      } catch {}
      return moved;
    },
  };
  return store;
}
