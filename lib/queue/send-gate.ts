import type { Platform } from "../domain";
import { readHeap } from "./heap";
import { underPressure, type HeapReading } from "./plan";

/**
 * R1513: how many platform sends may carry a file through this process at once. Without Redis every job is a timer
 * inside the web process (lib/queue/index.ts inProcess), so 50 posts booked for the same minute started 50 uploads
 * together, each about 60 to 80 MB at its peak (lib/social/media-io.ts), on a 512 MB server. Now a send waits its turn
 * here, first come first served, and starts no new one while the heap is past SHED_AT (it waits up to HEAP_WAIT_MAX_MS
 * for it to come down, then goes anyway: a send that never starts is worse than a slow one). The caller keeps its row
 * beating while it waits, so the stuck sweeps (handlers requeueStuckTargets) never take a waiting send for a dead one.
 *
 * SEND_CONCURRENCY sets the number of slots (default 2); 0 turns the gate off. It holds with Redis too: the BullMQ
 * worker's queues (workers/index.ts) add up to a dozen or more sends at once, so there the gate caps the ones that carry
 * a file and the link and word sends keep their queue's pace. Held on globalThis so Next's module copies share one gate.
 * Never call it from inside a holder (it is not re-entrant).
 */
export const DEFAULT_SEND_SLOTS = 2;
const MAX_SEND_SLOTS = 16;
/** How long a send that holds a slot waits for a high heap to come down before it goes anyway. */
export const HEAP_WAIT_MAX_MS = 60_000;
const HEAP_WAIT_STEP_MS = 1_000;

type Env = Record<string, string | undefined>;

/** Slots for this process: SEND_CONCURRENCY when it is a whole number (at most 16; 0 = no gate), else 2. */
export function sendSlots(e: Env = process.env) {
  const raw = e.SEND_CONCURRENCY?.trim();
  return raw && /^\d+$/.test(raw) ? Math.min(Number(raw), MAX_SEND_SLOTS) : DEFAULT_SEND_SLOTS;
}

/**
 * Whether this step of a send moves the file through this server. YouTube, X, LinkedIn and TikTok upload the bytes,
 * and so does a Bluesky video; Instagram, Threads and Facebook hand the platform a link to fetch. Telegram sends its
 * files with the post, and Bluesky photos go up right before theirs. Words alone move nothing. A platform this list
 * does not know is gated (the safe side).
 */
export function movesBytes(platform: Platform | string, step: "upload" | "publish", format: string | null | undefined) {
  const f = format ?? "video";
  if (f === "text") return false;
  if (step === "upload") {
    if (platform === "bluesky") return f === "video";
    return !LINK_UPLOADS.has(platform) && !LATE_SENDS.has(platform);
  }
  if (platform === "bluesky") return f === "photo" || f === "carousel";
  return platform === "telegram";
}
const LINK_UPLOADS = new Set<string>(["instagram", "threads", "facebook"]);
const LATE_SENDS = new Set<string>(["telegram"]);

type Gate = { busy: number; waiters: (() => void)[]; served: number; peak: number; heapWaits: number };
type Deps = { slots: () => number; read: () => HeapReading | null; sleep: (ms: number) => Promise<void>; maxWaitMs: number; stepMs: number };

const g = globalThis as unknown as { __sendGate?: Gate; __sendGateDeps?: Partial<Deps> };
const gate = (): Gate => (g.__sendGate ??= { busy: 0, waiters: [], served: 0, peak: 0, heapWaits: 0 });
/**
 * The heap reading the gate trusts. Node's is its real ceiling (--max-old-space-size). Bun (the BullMQ worker, the
 * tests) reports JavaScriptCore's heap against a fixed figure of about 210 MB that is not one, so there only the slots apply.
 */
export const gateHeap = (): HeapReading | null => (process.versions.bun ? null : readHeap());
const deps = (): Deps => ({
  slots: () => sendSlots(),
  read: gateHeap,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  maxWaitMs: HEAP_WAIT_MAX_MS,
  stepMs: HEAP_WAIT_STEP_MS,
  ...g.__sendGateDeps,
});

/** Run `fn` once a slot is free (and the heap is not high). With the gate off it runs at once. */
export async function withSendSlot<T>(fn: () => Promise<T>, what = "send"): Promise<T> {
  const d = deps();
  const limit = d.slots();
  if (limit <= 0) return fn();
  const s = gate();
  if (s.busy < limit) s.busy++;
  else await new Promise<void>((r) => s.waiters.push(r)); // a finishing send hands its slot straight to the first waiter
  s.peak = Math.max(s.peak, s.busy);
  try {
    await heapClear(d, s, what);
    s.served++;
    return await fn();
  } finally {
    const next = s.waiters.shift();
    if (next) next();
    else s.busy--;
  }
}

async function heapClear(d: Deps, s: Gate, what: string) {
  let m = d.read();
  if (!underPressure(m)) return;
  s.heapWaits++;
  console.warn(`[send-gate] heap ${m!.heap}/${m!.limit} MB, rss ${m!.rss} MB: ${what} waits for it to come down`);
  for (let i = 0, steps = Math.ceil(d.maxWaitMs / d.stepMs); underPressure(m) && i < steps; i++) {
    await d.sleep(d.stepMs);
    m = d.read();
  }
  if (underPressure(m)) console.warn(`[send-gate] heap still ${m!.heap}/${m!.limit} MB after ${Math.round(d.maxWaitMs / 1000)} s: ${what} goes anyway`);
}

/** For the sweep's response and the tests: slots, sends running, sends waiting, and what the gate has seen since start. */
export function sendGateState() {
  const s = gate();
  return { slots: deps().slots(), busy: s.busy, waiting: s.waiters.length, served: s.served, peak: s.peak, heapWaits: s.heapWaits };
}

/** Tests only: swap the clock, heap reader or slot count, and start from an empty gate. */
export const __sendGate = {
  use(d: Partial<Deps>) {
    g.__sendGateDeps = d;
  },
  reset() {
    g.__sendGate = undefined;
    g.__sendGateDeps = undefined;
  },
};
