import { env } from "../env";
import { runTool } from "./ffmpeg-run";
import type { Encoder } from "./render-core";

/**
 * R1508: which H.264 encoder this process renders clips with (env CLIPPER_ENCODER). "libx264" (the default) never
 * probes. "auto" tries NVENC, then Quick Sync, with a tiny test encode each, and keeps the first that really works on
 * this machine (an ffmpeg build lists NVENC even where there is no NVIDIA card); none works = libx264. A GPU encoder
 * named outright is probed the same way. The answer is kept for the life of the process. A GPU encode that fails
 * later is marked broken (encoderFailed) and every render after it uses libx264. No "server-only", so the bench and
 * the tests run this exact code.
 */

export const GPU_ENCODERS: readonly Encoder[] = ["h264_nvenc", "h264_qsv"];
const PROBE_TIMEOUT_MS = 20_000;

/** A fifth of a second of black, encoded and thrown away: enough to open the GPU and fail fast when there is none. */
export const encoderProbeArgs = (e: Encoder) => ["-hide_banner", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=640x360:r=25:d=0.2", "-frames:v", "5", "-pix_fmt", "yuv420p", "-c:v", e, "-f", "null", "-"];

type State = { picked: Map<string, Promise<Encoder>>; broken: Set<Encoder> };
const g = globalThis as unknown as { __clipEncoder?: State };
const state = (): State => (g.__clipEncoder ??= { picked: new Map(), broken: new Set() });

/** The candidates for a CLIPPER_ENCODER value, best first. */
export function encoderCandidates(want: string): Encoder[] {
  if (want === "auto") return [...GPU_ENCODERS];
  return (GPU_ENCODERS as readonly string[]).includes(want) ? [want as Encoder] : [];
}

export async function encoderFor(ffmpeg: string, want: string = env.CLIPPER_ENCODER): Promise<Encoder> {
  const list = encoderCandidates(want);
  if (!list.length) return "libx264";
  const s = state();
  let picking = s.picked.get(want);
  if (!picking) {
    picking = (async () => {
      for (const e of list) {
        if (s.broken.has(e)) continue;
        const r = await runTool(ffmpeg, encoderProbeArgs(e), { timeoutMs: PROBE_TIMEOUT_MS }).catch(() => null);
        if (r?.code === 0) {
          console.info(`[clip-render] encoder ${e}: works here (${r.ms} ms test)`);
          return e;
        }
        console.warn(`[clip-render] encoder ${e}: not available here, ${(r?.stderrTail ?? "").trim().split("\n").pop()?.slice(0, 160) ?? ""}`);
      }
      console.info("[clip-render] encoder libx264 (no GPU encoder works here)");
      return "libx264" as Encoder;
    })();
    s.picked.set(want, picking);
  }
  const e = await picking;
  return s.broken.has(e) ? "libx264" : e;
}

/** A GPU encode failed: this process stops using that encoder. */
export function encoderFailed(e: Encoder) {
  if (e !== "libx264") state().broken.add(e);
}

/** True once a GPU encoder failed in this process (encoderFor then answers libx264). */
export const encoderBroken = (e: Encoder) => state().broken.has(e);

/**
 * One encode with `first`, and when that was a GPU encoder whose result is unusable (`unusable` says why: a non-zero
 * exit, or a file that exits 0 but fails the output checks), the encoder is marked broken and the clip is encoded once
 * more with libx264. A libx264 result is returned as it is: its failure is the render's failure.
 */
export async function encodeOrFallback<R>(first: Encoder, encode: (e: Encoder) => Promise<R>, unusable: (r: R) => string | null, onFallback?: (why: string) => unknown): Promise<R> {
  const r = await encode(first);
  if (first === "libx264") return r;
  const why = unusable(r);
  if (!why) return r;
  encoderFailed(first);
  await onFallback?.(why);
  return encode("libx264");
}

/** For tests: forget what was probed. */
export function resetEncoders() {
  g.__clipEncoder = undefined;
}
