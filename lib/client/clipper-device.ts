"use client";
import { ASPECT_INFO, docDurationUs } from "../editor/doc-core";
import { estimateBytes, type ExportSettings } from "../editor/export-core";
import { BRAND_ID, MUSIC_ID, PlanProblem, SOURCE_ID, bandOf, clipInstructions, cueId, planDoc, stillRefs, type CaptionBand, type CaptionPos, type CaptionStyle, type ClipInstructions } from "../clipper/device-plan-core";
import type { Span } from "../clipper/modes-core";
import { clipFileName } from "../clipper/executor-core";
import type { ReframePlan } from "../clipper/reframe-core";
import type { Aspect } from "../clipper/settings-core";
import type { MediaRef, TextPics } from "../render/job-core";
import { suggestedMode } from "../render/modes-core";
import { drawCue, readyFont, sampleText } from "./captions";
import { directSrc } from "./media-src";
import { deviceCaps } from "./render/caps";
import { DeviceProblem, deviceCheck, deviceRenderer, release, type DeviceResult } from "./render/engine";
import { readPower } from "./render/power";

/**
 * R1582 (Phase 4): a Clipper clip made on the creator's device with the R1581 render worker. The clip becomes
 * checked instructions and an editor timeline (lib/clipper/device-plan-core.ts); each subtitle line is drawn here
 * with the Caption Studio's drawCue and handed over as a picture. Faster than the clip's length on most computers,
 * any aspect, split screen too. Anything it can't do throws a DeviceProblem in plain words, so the caller falls back
 * to the tab recorder or Outlly's servers.
 */

export type DeviceClip = {
  start: number;
  end: number;
  aspect: Aspect;
  reframe: ReframePlan;
  title: string;
};

export type DeviceClipOptions = {
  /** The source's displayed size and length (probeVideo). */
  source: { width: number; height: number; duration: number };
  /** Source-time lines to burn in, or null. */
  cues: readonly { start: number; end: number; text: string }[] | null;
  style: CaptionStyle;
  pos: CaptionPos;
  font?: string;
  /** "preview": a quick 720p draft for a look, never uploaded. */
  purpose?: "final" | "preview";
  onProgress?: (p: number) => void;
  signal?: AbortSignal;
  /** A fresh link to the source when the signed one runs out mid-render. */
  relink?: () => Promise<string>;
  /** R1590: the export's short side (the editor's p); 1080 when missing. The caller keeps it within the device and plan. */
  p?: number;
  /** R1590: what silence removal keeps, in clip seconds; null for the whole clip. */
  keep?: readonly Span[] | null;
  /** R1590: the creator's branding in a corner ("" = none). */
  brand?: string;
  /** R1590: background music under the voice (a signed link to a Media Library track), repeated to the clip's end. */
  music?: { url: string; duration: number; volume: number } | null;
};

export const CLIP_FINAL: ExportSettings = { p: 1080, codec: "h264", quality: "standard" };
export const CLIP_PREVIEW: ExportSettings = { p: 720, codec: "h264", quality: "draft" };

/** A quick first look, with no measuring: the browser has the parts a device render needs. The full check runs on click. */
export const mightRenderOnDevice = () => typeof window !== "undefined" && typeof VideoEncoder !== "undefined" && typeof OffscreenCanvas !== "undefined" && typeof Worker !== "undefined";

/** Can this browser make clips on the device at all? (The kept device check; measured once when there is none.) */
export async function deviceClipsReady(): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    return deviceRenderer.available(await deviceCaps());
  } catch {
    return { ok: false, reason: "This browser can't make videos on the device." };
  }
}

/** True when a row of the picture has any drawn pixel. */
function rowInked(data: Uint8ClampedArray, w: number, y: number): boolean {
  const end = (y + 1) * w * 4;
  for (let i = y * w * 4 + 3; i < end; i += 4) if (data[i]! > 0) return true;
  return false;
}

/** Every subtitle line drawn once at the canvas size, cut to the band it covers. */
async function captionPictures(p: ClipInstructions, font: string | undefined, signal?: AbortSignal): Promise<{ bands: (CaptionBand | null)[]; stills: TextPics }> {
  const stills: TextPics = {};
  const bands: (CaptionBand | null)[] = [];
  if (!p.captions.length) return { bands, stills };
  const { width: W, height: H } = ASPECT_INFO[p.aspect];
  // The first line must not fall back to a system font (R1322 review #13).
  await readyFont(font, sampleText(p.captions));
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new DeviceProblem("The subtitles couldn't be drawn on this device.");
  try {
    for (let i = 0; i < p.captions.length; i++) {
      if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
      ctx.clearRect(0, 0, W, H);
      drawCue(ctx, p.captions[i]!.text, W, H, p.style, p.pos, { font });
      const data = ctx.getImageData(0, 0, W, H).data;
      const band = bandOf((y) => rowInked(data, W, y), H);
      bands.push(band);
      if (band) stills[cueId(i)] = await createImageBitmap(cv, 0, band.top, W, band.height);
    }
  } catch (e) {
    for (const b of Object.values(stills)) b.close();
    throw e;
  }
  return { bands, stills };
}

/**
 * R1590: the branding line drawn once at the canvas size, cut to its band: near the top, right-aligned, clear of
 * the subtitles (it goes lower when they sit at the top).
 */
async function brandPicture(text: string, p: ClipInstructions, font: string | undefined): Promise<{ band: CaptionBand | null; still: ImageBitmap | null }> {
  const { width: W, height: H } = ASPECT_INFO[p.aspect];
  const family = font || "Poppins";
  await readyFont(family, text).catch(() => {});
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { band: null, still: null };
  const size = Math.round(Math.min(W, H) * 0.036);
  ctx.font = `700 ${size}px ${JSON.stringify(family)}, system-ui, sans-serif`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0,0,0,0.55)";
  ctx.shadowBlur = Math.round(size * 0.35);
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  const y = p.pos === "top" ? H * 0.74 : H * (p.aspect === "9:16" ? 0.09 : 0.08);
  ctx.fillText(text, W - Math.round(W * 0.05), y, W * 0.6);
  const data = ctx.getImageData(0, 0, W, H).data;
  const band = bandOf((row) => rowInked(data, W, row), H);
  if (!band) return { band: null, still: null };
  return { band, still: await createImageBitmap(cv, 0, band.top, W, band.height) };
}

/**
 * Makes the clip on this device. Resolves with the finished file (in the browser's private storage); call
 * `release` on it when it has been uploaded or is no longer shown.
 */
export async function renderClipOnDevice(src: string, clip: DeviceClip, sourceName: string, o: DeviceClipOptions): Promise<DeviceResult> {
  const caps = await deviceCaps();
  const avail = deviceRenderer.available(caps);
  if (!avail.ok) throw new DeviceProblem(avail.reason);
  const brandText = (o.brand ?? "").trim();
  const music = o.music && o.music.url && o.music.duration > 0 ? o.music : null;
  const made = clipInstructions({ clip, source: { ...o.source, hasAudio: true }, cues: o.cues, style: o.style, pos: o.pos, keep: o.keep ?? null, brand: !!brandText, music: music ? { duration: music.duration, volume: music.volume } : null });
  if (!made.ok) throw new DeviceProblem(made.error);
  const settings: ExportSettings = o.purpose === "preview" ? CLIP_PREVIEW : { ...CLIP_FINAL, p: (o.p ?? CLIP_FINAL.p) as ExportSettings["p"] };
  const { bands, stills } = await captionPictures(made.plan, o.font, o.signal);
  let brandBand: CaptionBand | null = null;
  if (brandText) {
    const b = await brandPicture(brandText, made.plan, o.font);
    if (b.still) {
      stills[BRAND_ID] = b.still;
      brandBand = b.band;
    }
  }
  let doc;
  try {
    doc = planDoc(made.plan, bands, brandBand);
  } catch (e) {
    for (const b of Object.values(stills)) b.close();
    if (e instanceof PlanProblem) throw new DeviceProblem(e.message);
    throw e;
  }
  const check = deviceCheck(caps, doc, settings, estimateBytes(settings, doc.canvas.fps, docDurationUs(doc)));
  if (!check.ok) {
    for (const b of Object.values(stills)) b.close();
    throw new DeviceProblem(check.reason);
  }
  const url = await directSrc(src, o.signal);
  // R1584: no mode picker here, so the battery decides: Battery saver when it is low and not charging, else Balanced.
  const mode = suggestedMode(await readPower());
  const refs: Record<string, MediaRef> = { [SOURCE_ID]: { id: SOURCE_ID, kind: "video" as const, url, name: sourceName || "the video", width: o.source.width, height: o.source.height, hasAudio: true }, ...stillRefs(stills) };
  if (music) refs[MUSIC_ID] = { id: MUSIC_ID, kind: "audio", url: await directSrc(music.url, o.signal), name: "the background music", width: null, height: null, hasAudio: true };
  return deviceRenderer.render(
    { projectName: sourceName, doc, settings, files: new Map(), caps, mode, refs, stills, relink: async (id: string) => (id === MUSIC_ID && music ? directSrc(music.url) : directSrc(o.relink ? await o.relink() : src)), fileName: clipFileName(sourceName, clip) },
    { signal: o.signal, onProgress: (p) => o.onProgress?.(p.stage === "rendering" && p.frames ? Math.min(0.99, p.done / p.frames) : p.stage === "finishing" ? 0.99 : 0) },
  );
}

export { DeviceProblem, release, type DeviceResult };
