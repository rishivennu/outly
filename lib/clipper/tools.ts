import "server-only";
import { env } from "../env";
import { ffmpegTools } from "../media/probe";
import { renderModeOf, type RenderMode } from "./render-core";
import { missingWorkerVar } from "./worker-core";

export const renderMode = (): RenderMode => renderModeOf(env.CLIPPER_RENDER_MODE, env.NODE_ENV);

let warnedWorker = false;

/**
 * "server" when clips render on the server: mode "inline" with both ffmpeg and ffprobe found here, or mode "job" with
 * the worker configured (the job has its own ffmpeg). Else "none".
 */
export async function renderer(): Promise<"server" | "none"> {
  if (renderMode() === "off") return "none";
  if (renderMode() === "job") {
    const missing = missingWorkerVar(env);
    if (missing && !warnedWorker) console.warn(`[clip-worker] CLIPPER_RENDER_MODE=job but ${missing} is not set: server clips are off`);
    warnedWorker ||= !!missing;
    return missing ? "none" : "server";
  }
  const t = await ffmpegTools().catch(() => ({ ffmpeg: null, ffprobe: null }));
  return t.ffmpeg && t.ffprobe ? "server" : "none";
}
