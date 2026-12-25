import type { FromWorker, ToWorker } from "@/lib/render/job-core";

/**
 * R1581: the page's one render worker, made the first time something asks (the export window), never on editor
 * open. Messages go out with `send`; everything the worker says reaches every `listen`er.
 */

let w: Worker | null = null;
let broken = false;
const listeners = new Set<(m: FromWorker) => void>();
const tell = (m: FromWorker) => {
  for (const f of [...listeners]) f(m);
};

export function renderWorker(): Worker | null {
  if (w) return w;
  if (broken || typeof Worker === "undefined") return null;
  try {
    w = new Worker(new URL("./render.worker.ts", import.meta.url), { type: "module" });
  } catch {
    broken = true;
    return null;
  }
  w.onmessage = (e: MessageEvent<FromWorker>) => tell(e.data);
  w.onerror = (e) => {
    e.preventDefault();
    tell({ type: "error", message: "The video couldn't be made on this device. Try again, or make it on Outlly's servers.", detail: String(e.message || "the render worker stopped").slice(0, 300) });
  };
  return w;
}

export function send(m: ToWorker, transfer: Transferable[] = []): boolean {
  const x = renderWorker();
  if (!x) return false;
  x.postMessage(m, transfer);
  return true;
}

export function listen(f: (m: FromWorker) => void): () => void {
  listeners.add(f);
  return () => void listeners.delete(f);
}

/** Sends `m` and waits for the first answer of `type`; null when the worker can't be had, fails or takes too long. */
export function ask<T extends FromWorker["type"]>(m: ToWorker, type: T, timeoutMs: number): Promise<Extract<FromWorker, { type: T }> | null> {
  return new Promise((done) => {
    let off = () => {};
    const t = setTimeout(() => {
      off();
      done(null);
    }, timeoutMs);
    off = listen((r) => {
      if (r.type !== type && r.type !== "error") return;
      clearTimeout(t);
      off();
      done(r.type === type ? (r as Extract<FromWorker, { type: T }>) : null);
    });
    if (!send(m)) {
      clearTimeout(t);
      off();
      done(null);
    }
  });
}
