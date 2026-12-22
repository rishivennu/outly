import { parseDoc, type ProjectDoc } from "@/lib/editor/doc-core";

/**
 * R1563: the copy of a project this browser keeps in IndexedDB while it is being edited. It is written a moment
 * after every change, before the server has it, so a crash, a closed lid or a dead connection loses nothing: the next
 * time the project opens here, a copy that is newer than the server's is offered back.
 *
 * `revision` is the server revision the copy was edited from; `dirty` is false once the server has the same timeline.
 * Only the timeline is kept (ids, times, words): no file ever is. Any failure (private mode, a full disk) is quiet:
 * the server save still runs.
 */
export type LocalCopy = { id: string; doc: ProjectDoc; revision: number; at: number; dirty: boolean };

const DB = "outlly-editor";
const STORE = "projects";

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const req = work(tx.objectStore(STORE));
      tx.oncomplete = () => (db.close(), resolve(req.result ?? null));
      tx.onerror = () => (db.close(), resolve(null));
      tx.onabort = () => (db.close(), resolve(null));
    } catch {
      db.close();
      resolve(null);
    }
  });
}

/** The copy kept for a project, or null. A copy that no longer reads as a project is dropped. */
export async function loadLocal(id: string): Promise<LocalCopy | null> {
  const raw = (await run("readonly", (s) => s.get(id))) as Partial<LocalCopy> | null;
  if (!raw || typeof raw.revision !== "number" || typeof raw.at !== "number") return null;
  const p = parseDoc(raw.doc);
  if (!p.ok) {
    void dropLocal(id);
    return null;
  }
  return { id, doc: p.doc, revision: raw.revision, at: raw.at, dirty: !!raw.dirty };
}

export async function saveLocal(copy: LocalCopy): Promise<boolean> {
  return (await run("readwrite", (s) => s.put(copy))) !== null;
}

export async function dropLocal(id: string): Promise<void> {
  await run("readwrite", (s) => s.delete(id));
}
