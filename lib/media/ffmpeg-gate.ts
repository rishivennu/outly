/**
 * R1361 cycle 3: one ffmpeg at a time per process. A clip render (about 240 MB) and a video thumbnail or probe must
 * never run together on a 512 MB box, so every ffmpeg / ffprobe the app spawns goes through this one FIFO gate.
 * Held on globalThis so Next's module copies share it. Never call it from inside a holder (it is not re-entrant).
 */
type Gate = { busy: boolean; waiters: (() => void)[] };
const g = globalThis as unknown as { __ffmpegGate?: Gate };
const gate = (): Gate => (g.__ffmpegGate ??= { busy: false, waiters: [] });

export async function withFfmpeg<T>(fn: () => Promise<T>): Promise<T> {
  const s = gate();
  if (s.busy) await new Promise<void>((r) => s.waiters.push(r));
  else s.busy = true;
  try {
    return await fn();
  } finally {
    const next = s.waiters.shift();
    if (next) next();
    else s.busy = false;
  }
}

export const ffmpegBusy = () => gate().busy;
