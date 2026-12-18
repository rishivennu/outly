import "server-only";
import { spawn } from "node:child_process";
import { setImmediate as yieldToLoop } from "node:timers/promises";
import {
  type AutoReframeInput,
  type AutoReframeResult,
  DENSE_SEC,
  type FrameSample,
  SAMPLE_FPS,
  cutScore,
  fullFrame,
  planShots,
  sameShape,
  sampleSize,
  scanFrame,
  summarize,
} from "./auto-reframe-core";
import { detectFaces } from "./face/detect";

export type { AutoReframeInput, AutoReframeResult } from "./auto-reframe-core";

/** Whole analysis budget. A 60 s clip measured about 4 s locally (1 decoder thread); production has half a CPU. */
export const AUTO_REFRAME_BUDGET_MS = 45_000;

export function sampleArgs(i: Pick<AutoReframeInput, "input" | "start" | "end">, w: number, h: number): string[] {
  const http = /^https?:\/\//i.test(i.input);
  return [
    "-hide_banner",
    "-nostdin",
    "-v",
    "error",
    ...(http ? ["-rw_timeout", "15000000"] : []),
    "-threads",
    "1",
    // Deblocking is skipped: the frames are scaled to 320 px for analysis only.
    "-skip_loop_filter",
    "all",
    "-ss",
    i.start.toFixed(3),
    "-t",
    (i.end - i.start).toFixed(3),
    // Same input rules as the render: MP4/MOV demuxer only, and a URL may not reach local files.
    "-protocol_whitelist",
    http ? "http,https,tcp,tls,crypto" : "file",
    "-f",
    "mov",
    "-i",
    i.input,
    "-map",
    "0:v:0",
    "-an",
    "-sn",
    "-dn",
    "-vf",
    `fps=${SAMPLE_FPS},scale=${w}:${h}:flags=area,format=gray`,
    "-f",
    "rawvideo",
    "-pix_fmt",
    "gray",
    "pipe:1",
  ];
}

/**
 * One framing per camera shot of [start, end) of the source. Never throws for "no faces" (that is a blur shot with a
 * note); throws a plain Error when ffmpeg fails, the budget runs out or the signal aborts, so the caller falls back.
 */
export async function autoShots(i: AutoReframeInput): Promise<AutoReframeResult> {
  const duration = i.end - i.start;
  if (!(duration > 0) || !(i.width > 0) || !(i.height > 0)) throw new Error("Auto reframe needs a clip range and the video size.");
  if (sameShape(i.width, i.height, i.aspect)) return fullFrame(duration);
  if (i.signal?.aborted) throw new Error("Auto reframe was stopped.");

  const { w, h } = sampleSize(i.width, i.height);
  const size = w * h;
  const frames: FrameSample[] = [];
  const frame = new Uint8Array(size);
  let filled = 0;
  let index = 0;
  // Every frame of the first second after a likely cut (and of the clip start) is scanned, so a flash shot of another
  // person has enough detections to keep its own framing.
  const dense = Math.round(DENSE_SEC * SAMPLE_FPS);
  let denseUntil = dense;
  let stderr = "";

  const child = spawn(i.ffmpeg, sampleArgs(i, w, h), { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let failure: Error | null = null;
  const stop = (e: Error) => {
    failure ??= e;
    child.kill("SIGKILL");
  };
  const timer = setTimeout(() => stop(new Error(`Auto reframe took longer than ${AUTO_REFRAME_BUDGET_MS / 1000} s.`)), AUTO_REFRAME_BUDGET_MS);
  const onAbort = () => stop(new Error("Auto reframe was stopped."));
  i.signal?.addEventListener("abort", onAbort, { once: true });
  child.stderr.on("data", (d: Buffer) => {
    if (stderr.length < 4000) stderr += d.toString();
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  exited.catch(() => undefined);

  try {
    for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      let off = 0;
      while (off < chunk.length) {
        const take = Math.min(size - filled, chunk.length - off);
        frame.set(chunk.subarray(off, off + take), filled);
        filled += take;
        off += take;
        if (filled < size) break;
        filled = 0;
        const { grid, hist } = summarize(frame, w, h);
        const prev = frames[frames.length - 1];
        if (prev && cutScore(prev, { grid, hist }) >= 1) denseUntil = index + dense;
        const scan = scanFrame(index, denseUntil);
        frames.push({ t: index / SAMPLE_FPS, grid, hist, faces: scan ? detectFaces(frame, w, h) : null });
        index++;
        // Detection is synchronous: give the server's other requests a turn between scanned frames.
        if (scan) await yieldToLoop();
        if (failure) break;
      }
      if (failure) break;
    }
    const code = await exited;
    if (failure) throw failure;
    if (code !== 0) throw new Error(`ffmpeg could not read the clip (exit ${code}): ${stderr.trim().split("\n").pop() ?? ""}`.trim());
    if (!frames.length) throw new Error("ffmpeg returned no frames for this range.");
    return planShots({ duration, width: i.width, height: i.height, aspect: i.aspect, frames: frames.filter((f) => f.t < duration) });
  } catch (e) {
    child.kill("SIGKILL");
    throw failure ?? (e instanceof Error ? e : new Error(String(e)));
  } finally {
    clearTimeout(timer);
    i.signal?.removeEventListener("abort", onAbort);
  }
}
