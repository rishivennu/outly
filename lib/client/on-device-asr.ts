"use client";
/**
 * R1633: hears one caption part on this device (public/asr/worker.js) for Telugu, Hindi and Tamil. It never fails a run:
 * every answer is either words or null, and null means "use Whisper", which is what the caller already has or asks next.
 * One worker, one part at a time, loaded once and let go when nobody has used it for a minute (about 140 MB).
 */
import { ASR_FILES, ASR_VERSION, asrFiles, tidyWords, type AsrFile, type DeviceHint } from "@/lib/captions/asr-pack";
import { checkChunkWords } from "@/lib/captions/timing";
import { cleanWords, type Word } from "@/lib/captions/subtitle-engine";
import { track } from "@/lib/analytics/track";

/** What the screen may say meanwhile, 0 to 1: the one-time download, then how far into this part it is. */
export type DeviceNews = { lang: string; pack?: number; part?: number };
export type DevicePart = { blob: Blob; offset: number; duration: number };
type WorkerLike = { postMessage(m: unknown, move?: Transferable[]): void; terminate(): void; onmessage: ((e: MessageEvent) => void) | null; onerror: ((e: ErrorEvent) => void) | null };

export type DeviceDeps = {
  spawn: () => WorkerLike;
  /** What this device can run, or null for Whisper. */
  able: () => { fast: boolean } | null;
  now: () => number;
  /** Calls back once a second until the returned stop. A phone that locks or switches app stops ticking, so time away is never held against it. */
  everySecond: (cb: () => void) => () => void;
  later: (cb: () => void, ms: number) => () => void;
  store: () => Pick<Storage, "getItem" | "setItem"> | null;
  track: typeof track;
};

/** How long a run waits for the one-time download before it goes on with Whisper (the download carries on for next time). */
export const PACK_PATIENCE_MS = 45_000;
/** A part may take this share of its own length, and never less than MIN_LIMIT_S: a device slower than that keeps Whisper. */
const PACE = 0.8;
const MIN_LIMIT_S = 30;
/** A long video (an hour in the Clipper) is heard here only by a device this quick, so it takes a quarter of its length at most. */
export const LONG_PACE = 0.25;
/** After a download or an engine that failed, leave it alone for a while; a device that was too slow, for a day. */
const REST_MS = 10 * 60_000;
const SLOW_MS = 24 * 3_600_000;
const SLOW_KEY = "outly-asr-slow";
const IDLE_MS = 60_000;

/** The smallest WebAssembly modules that use SIMD and relaxed SIMD: does this browser take them? */
const SIMD = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11];
const RELAXED = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253, 128, 2, 11];
const takes = (code: number[]) => {
  try {
    return WebAssembly.validate(new Uint8Array(code));
  } catch {
    return false;
  }
};

/** Null on an old browser, a phone with little memory, or with Save-Data on (the download is about 40 MB). */
export function ableHere(): { fast: boolean } | null {
  if (typeof Worker === "undefined" || typeof WebAssembly !== "object" || typeof DecompressionStream === "undefined" || !globalThis.crypto?.subtle || !takes(SIMD)) return null;
  const n = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  if (n.connection?.saveData || (n.deviceMemory !== undefined && n.deviceMemory < 3)) return null;
  return { fast: takes(RELAXED) };
}

const DEPS: DeviceDeps = {
  spawn: () => new Worker(`/asr/worker.js?v=${ASR_VERSION}`) as unknown as WorkerLike,
  able: ableHere,
  now: () => Date.now(),
  everySecond: (cb) => {
    const t = setInterval(cb, 1000);
    return () => clearInterval(t);
  },
  later: (cb, ms) => {
    const t = setTimeout(cb, ms);
    return () => clearTimeout(t);
  },
  store: () => {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  },
  track,
};

const stopped = () => new DOMException("Cancelled", "AbortError");
type Answer = { words: Word[] } | { why: string };
type Ears = { w: WorkerLike; pack: string; ready: Promise<string>; isReady: boolean; share: number; news: Set<(share: number) => void>; asks: Map<number, { step: (done: number, total: number) => void; end: (a: Answer) => void }>; end: (why: string) => void };

export function createDeviceAsr(deps: Partial<DeviceDeps> = {}) {
  const d: DeviceDeps = { ...DEPS, ...deps };
  let ears: Ears | null = null;
  let users = 0;
  let restUntil = 0;
  let stopIdle = () => {};
  let line: Promise<unknown> = Promise.resolve();
  let seq = 0;
  /** Seconds of work per second of sound, from the last part this device heard. */
  let pace = 0;

  const wasSlow = () => {
    try {
      const [v, at] = (d.store()?.getItem(SLOW_KEY) ?? "").split(":").map(Number);
      return v === ASR_VERSION && d.now() - at < SLOW_MS;
    } catch {
      return false;
    }
  };
  const markSlow = () => {
    try {
      d.store()?.setItem(SLOW_KEY, `${ASR_VERSION}:${d.now()}`);
    } catch {
      /* private window: remembered until the page closes, by restUntil */
    }
  };
  const able = () => (d.now() < restUntil || wasSlow() ? null : d.able());

  /** The worker for this language: the one already loaded, or a new one. `ready` ends with "" or why not. */
  function open(hint: DeviceHint, fast: boolean): Ears {
    const files = asrFiles(hint.lang, fast);
    if (ears?.pack === files.pack.name) return ears;
    ears?.end("another language");
    let settle = (_why: string) => {};
    const w = d.spawn();
    const e: Ears = {
      w,
      pack: files.pack.name,
      ready: new Promise<string>((r) => (settle = r)),
      isReady: false,
      share: 0,
      news: new Set(),
      asks: new Map(),
      end: (why) => {
        if (ears === e) ears = null;
        w.onmessage = w.onerror = null;
        w.terminate();
        settle(why);
        for (const a of [...e.asks.values()]) a.end({ why });
        e.asks.clear();
      },
    };
    const broke = (why: string) => {
      restUntil = d.now() + REST_MS;
      console.warn("[captions] on this device:", why);
      e.end(why);
    };
    w.onmessage = ({ data: m }) => {
      if (m.t === "pack") {
        e.share = m.total ? Math.min(1, m.got / m.total) : 0;
        for (const f of e.news) f(e.share);
      } else if (m.t === "ready") {
        e.isReady = true;
        settle("");
      } else if (m.t === "step") e.asks.get(m.id)?.step(m.done, m.total);
      else if (m.t === "words") e.asks.get(m.id)?.end({ words: m.words });
      else if (m.t === "fail" && m.id !== undefined) e.asks.get(m.id)?.end({ why: String(m.why) });
      else if (m.t === "fail") broke(String(m.why));
    };
    w.onerror = (x) => broke(x?.message || "the worker did not start");
    const from = (f: AsrFile) => ({ url: hint.urls[f.name], sha: f.sha, bytes: f.bytes });
    w.postMessage({ t: "open", engine: from(files.engine), vad: from(files.vad), pack: from(files.pack), known: ASR_FILES.map((f) => f.sha) });
    return (ears = e);
  }

  /** Nobody is using it: once the download is in, let the memory go after a minute. */
  function rest() {
    const e = ears;
    if (users || !e) return;
    void e.ready.then(() => {
      if (users || ears !== e) return;
      stopIdle();
      stopIdle = d.later(() => !users && ears === e && e.end("idle"), IDLE_MS);
    });
  }

  /** One part in the worker, from its turn to its answer. Too slow ends the worker: nothing else can stop a step that hangs. */
  function ask(e: Ears, lang: string, wav: ArrayBuffer, seconds: number, signal: AbortSignal, onPart: (share: number) => void): Promise<Answer> {
    const limit = Math.max(MIN_LIMIT_S, seconds * PACE);
    const id = ++seq;
    return new Promise<Answer>((res) => {
      let spent = 0;
      const tooSlow = () => {
        markSlow();
        restUntil = d.now() + REST_MS;
        e.end("too slow");
      };
      const stopTicks = d.everySecond(() => ++spent > limit && tooSlow());
      const stop = () => e.w.postMessage({ t: "stop", id });
      signal.addEventListener("abort", stop, { once: true });
      // Stopped while the sound was being read: said first, so the worker drops the part before it starts.
      if (signal.aborted) stop();
      e.asks.set(id, {
        step: (done, total) => {
          if (total > 0) onPart(Math.min(1, done / total));
          // A third of the way in the pace is known: don't sit out the whole limit to learn it will not be met.
          if (done >= 15 && done >= total / 3 && (spent / done) * total > limit * 1.25) tooSlow();
        },
        end: (a) => {
          e.asks.delete(id);
          stopTicks();
          signal.removeEventListener("abort", stop);
          res(a);
        },
      });
      e.w.postMessage({ t: "hear", id, lang, wav }, [wav]);
    });
  }

  async function hear(part: DevicePart, hint: DeviceHint, signal: AbortSignal, o: { until?: number; maxPace?: number; onNews?: (n: DeviceNews) => void } = {}): Promise<Word[] | null> {
    if (signal.aborted) throw stopped();
    const can = able();
    if (!can) return null;
    const began = d.now();
    if (o.maxPace && pace > o.maxPace) return null;
    const say = (n: Omit<DeviceNews, "lang">) => o.onNews?.({ lang: hint.lang, ...n });
    let drop = () => {};
    const gone = new Promise<never>((_, rej) => {
      const f = () => rej(stopped());
      signal.addEventListener("abort", f, { once: true });
      drop = () => signal.removeEventListener("abort", f);
    });
    gone.catch(() => {});
    const over = (outcome: "device" | "whisper", why = "") => {
      d.track("captions_on_device", { outcome, why: why.slice(0, 80), language: hint.lang, audio_s: Math.round(part.duration), took_s: Math.round((d.now() - began) / 1000) });
      return null;
    };
    stopIdle();
    users++;
    let e: Ears | null = null;
    try {
      e = open(hint, can.fast);
      if (!e.isReady) {
        const tell = (share: number) => say({ pack: share });
        e.news.add(tell);
        let unwait = () => {};
        const late = new Promise<"late">((r) => (unwait = d.later(() => r("late"), Math.max(0, (o.until ?? began + PACK_PATIENCE_MS) - d.now()))));
        try {
          const why = await Promise.race([e.ready, late, gone]);
          if (why) return over("whisper", why);
        } finally {
          unwait();
          e.news.delete(tell);
        }
      }
      const mine = e;
      const turn = line.then(async (): Promise<Answer> => {
        if (signal.aborted) return { why: "stopped" };
        if (ears !== mine) return { why: "closed" };
        say({ part: 0 });
        const at = d.now();
        const a = await ask(mine, hint.lang, await part.blob.arrayBuffer(), part.duration, signal, (share) => say({ part: share }));
        if ("words" in a && part.duration >= 10) pace = (d.now() - at) / 1000 / part.duration;
        return a;
      });
      line = turn.catch(() => {});
      // Stop answers at once; the worker is free again when its step ends.
      const a = await Promise.race([turn, gone]);
      if ("why" in a) return signal.aborted ? Promise.reject(stopped()) : over("whisper", a.why);
      const t = checkChunkWords(a.words, part.duration);
      if (!t.ok) return over("whisper", t.reason);
      const words = tidyWords(cleanWords(t.words, part.offset, part.offset + part.duration));
      // It heard nobody. Whisper may still have: music under a soft voice.
      if (!words.length) return over("whisper", "no words");
      over("device");
      return words;
    } catch (err) {
      if ((err as Error)?.name === "AbortError") throw err;
      return over("whisper", (err as Error)?.message || "failed");
    } finally {
      drop();
      users--;
      // Stopped during the download, and nobody else waits for it: stop that too.
      if (signal.aborted && !users && e && !e.isReady) e.end("stopped");
      rest();
    }
  }

  return { hear, able: () => !!able() };
}

let here: ReturnType<typeof createDeviceAsr> | null = null;
/** The page's one set of ears. */
export const deviceAsr = () => (here ??= createDeviceAsr());
