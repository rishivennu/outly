"use client";
import { CLIP_FLOOR_P, changesPicture, encodeSize, keepQualityP, keepSpans, renderPath, silencesOf, type ModeConfig, type RenderPath, type Span } from "../clipper/modes-core";
import { clipFileName } from "../clipper/executor-core";
import type { ClipView } from "../clipper/jobs";
import { AUDIO_BPS, type ScanResult, type SplitSource } from "../render/job-core";
import { deviceMaxP, type Caps } from "../render/caps-core";
import { directSrc } from "./media-src";
import { deviceCaps } from "./render/caps";
import { listen, send } from "./render/bridge";
import { DeviceProblem, release, renderClipOnDevice, type DeviceResult } from "./clipper-device";

/**
 * R1590: the Clipper's parts made on the creator's device. A quick scan reads the source's key frames from its index
 * and its loudness (no AI, no upload of anything), for smart split points and silence removal. Each part is then a
 * straight copy of the original when it can be (both cuts on key frames, nothing drawn in), else a frame-exact encode
 * at the source's own quality, inside the render worker so the page stays free. One part at a time, so memory stays
 * at one part's worth however long the video is.
 */

/** Loudness is read this many times a second: enough for pauses, tiny to keep (a 2-hour video is 72,000 numbers). */
export const SCAN_HZ = 10;

const scans = new Map<string, Promise<ScanResult | null>>();
let scanId = 0;

/**
 * Reads the source on the device: its key frames and, with `levels`, its loudness. Null when this browser has no
 * render worker or couldn't read the file (the caller then splits evenly and encodes every part). The answer is kept
 * per `key`, so the timeline and the parts share one read.
 */
export function scanSource(key: string, src: SplitSource, o: { levels: boolean; signal?: AbortSignal; onProgress?: (p: number) => void; relink?: () => Promise<string> } = { levels: false }): Promise<ScanResult | null> {
  const kept = scans.get(key);
  if (kept) return kept;
  const id = `scan-${++scanId}`;
  const p = new Promise<ScanResult | null>((done) => {
    let off = () => {};
    const stop = () => send({ type: "scan-cancel", id });
    off = listen((m) => {
      if (m.type === "scan-progress" && m.id === id) o.onProgress?.(m.p);
      else if (m.type === "relink" && src.kind === "url" && m.id === src.id)
        void (o.relink ? o.relink() : Promise.resolve(src.url))
          .then((u) => directSrc(u))
          .catch(() => "")
          .then((url) => send({ type: "link", id: m.id, url }));
      else if (m.type === "scan" && m.id === id) {
        off();
        o.signal?.removeEventListener("abort", stop);
        if (!m.result && m.message) console.warn("[clipper] the device scan stopped:", m.message);
        done(m.result);
      }
    });
    o.signal?.addEventListener("abort", stop, { once: true });
    if (!send({ type: "scan", id, src, hz: SCAN_HZ, levels: o.levels })) {
      off();
      done(null);
    }
  });
  scans.set(key, p);
  // A failed or stopped read isn't kept: the next ask tries again.
  void p.then((r) => {
    if (!r || (o.levels && !r.levels)) scans.delete(key);
  });
  return p;
}

/** Forget a kept scan (a new file under the same key). */
export const forgetScan = (key: string) => void scans.delete(key);

/** The largest export this device was checked for (h264), within the plan's `planMaxP`; 1080 when it can't tell. */
export async function partCapP(planMaxP: number): Promise<number> {
  let caps: Caps | null = null;
  try {
    caps = await deviceCaps();
  } catch {
    caps = null;
  }
  const dev = caps ? deviceMaxP(caps, "h264") : null;
  return Math.min(planMaxP, dev ?? CLIP_FLOOR_P);
}

/** Everything a part needs beyond the clip itself. */
export type PartPlan = {
  config: ModeConfig;
  scan: ScanResult | null;
  /** The device's and the plan's limit together (partCapP). */
  capP: number;
  source: { width: number; height: number; duration: number };
  /** The creator's own file while it is still open here: read from the disk instead of the network. */
  file?: Blob | null;
  /** The source's media id, the key its signed link is renewed under. */
  mediaId: string;
  brand: string;
  music: { url: string; duration: number; volume: number } | null;
};

export type MadePart = { file: File; width: number; height: number; duration: number; how: "copied" | "encoded" | "drawn"; done: () => void };

/** How this part will be made, for the screen ("Copied from the original" / "Re-encoded to cut exactly"). */
export function partPath(clip: Pick<ClipView, "start" | "end">, plan: Pick<PartPlan, "config" | "scan" | "source">): RenderPath {
  return renderPath(clip, plan.config, { duration: plan.source.duration, keyframes: plan.scan?.keyframes ?? null, copyable: !!plan.scan?.copyable });
}

/** The stretches silence removal keeps of this clip, or null when it is off or the loudness couldn't be read. */
export function partKeep(clip: Pick<ClipView, "start" | "end">, plan: Pick<PartPlan, "config" | "scan">): Span[] | null {
  if (!plan.config.enhance.silenceRemoval || plan.config.raw || !plan.scan?.levels) return null;
  const keep = keepSpans(clip.start, clip.end, silencesOf(plan.scan.levels, plan.scan.hz));
  return keep.length === 1 && keep[0]!.from === 0 ? null : keep;
}

/** One part through the worker's split (copy or plain encode, the source's frame kept). */
function splitOnDevice(src: string, clip: ClipView, sourceName: string, plan: PartPlan, copy: boolean, o: { signal?: AbortSignal; onProgress?: (p: number) => void; relink?: () => Promise<string> }): Promise<MadePart> {
  const file = `clip-${clip.id}-${Date.now().toString(36)}.mp4`;
  const name = clipFileName(sourceName, clip);
  return (async () => {
    const source: SplitSource = plan.file ? { kind: "blob", blob: plan.file } : { kind: "url", id: plan.mediaId, url: await directSrc(src, o.signal) };
    let video: { width: number; height: number; hw: boolean } | null = null;
    if (!copy) {
      const size = encodeSize(plan.source, plan.capP);
      let hw = false;
      try {
        const caps = await deviceCaps();
        const p = Math.min(size.width, size.height);
        hw = Object.entries(caps.encode.h264 ?? {}).some(([k, v]) => Number(k) >= p && !!v?.hw);
      } catch {}
      video = { ...size, hw };
    }
    return new Promise<MadePart>((resolve, reject) => {
      const stop = () => send({ type: "cancel" });
      const off = listen((m) => {
        if (m.type === "split-progress" && m.file === file) o.onProgress?.(m.p);
        else if (m.type === "relink" && source.kind === "url" && m.id === source.id)
          void (o.relink ? o.relink() : Promise.resolve(src))
            .then((u) => directSrc(u))
            .catch(() => "")
            .then((url) => send({ type: "link", id: m.id, url }));
        else if (m.type === "split-done" || m.type === "error" || m.type === "canceled") {
          if (m.type === "split-done" && m.file !== file) return;
          off();
          o.signal?.removeEventListener("abort", stop);
          if (m.type === "error") {
            if (m.detail) console.warn("[clipper] device split stopped:", m.detail);
            reject(new DeviceProblem(m.message));
          } else if (m.type === "canceled") reject(new DOMException("Stopped", "AbortError"));
          else {
            const read = m.buffer ? Promise.resolve(new File([m.buffer], name, { type: "video/mp4" })) : readStored(m.file, name);
            read.then(
              (f) => {
                const r: DeviceResult = { file: f, url: URL.createObjectURL(f), bytes: m.bytes, ms: m.ms, workMs: m.ms, frames: 0, width: m.width, height: m.height, fps: 0, durationUs: Math.round((clip.end - clip.start) * 1e6), sound: true, stored: m.buffer ? null : m.file };
                resolve({ file: f, width: m.width, height: m.height, duration: clip.end - clip.start, how: m.copied ? "copied" : "encoded", done: () => release(r) });
              },
              () => reject(new DeviceProblem("The part was made but couldn't be read back from this device's storage. Try again.")),
            );
          }
        }
      });
      o.signal?.addEventListener("abort", stop, { once: true });
      if (o.signal?.aborted) {
        off();
        reject(new DOMException("Stopped", "AbortError"));
        return;
      }
      if (!send({ type: "split", spec: { file, src: source, start: clip.start, end: clip.end, copy, video, audioBps: AUDIO_BPS } })) {
        off();
        reject(new DeviceProblem("This browser can't make videos on the device."));
      }
    });
  })();
}

async function readStored(file: string, name: string): Promise<File> {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("outlly-renders");
  const f = await (await dir.getFileHandle(file)).getFile();
  return new File([f], name, { type: "video/mp4" });
}

export type PartOptions = {
  cues: readonly { start: number; end: number; text: string }[] | null;
  style: "pop" | "box" | "clean";
  pos: "bottom" | "middle" | "top";
  font?: string;
  signal?: AbortSignal;
  onProgress?: (p: number) => void;
  relink?: () => Promise<string>;
};

/**
 * One part made on this device, the lightest way that keeps everything asked for: a copy, a plain encode at the
 * source's own size, or the full drawing (9:16, subtitles, branding, music, silence removal) at the largest size the
 * source has detail for and this device was checked for (4K on a checked 4K device). Throws DeviceProblem in words.
 */
export async function makePart(src: string, clip: ClipView, sourceName: string, plan: PartPlan, o: PartOptions): Promise<MadePart> {
  const path = partPath(clip, plan);
  const plain = plan.config.output === "original" && !changesPicture(plan.config);
  if (plain) {
    try {
      return await splitOnDevice(src, clip, sourceName, plan, path.path === "remux", o);
    } catch (e) {
      if ((e as Error)?.name === "AbortError" || o.signal?.aborted) throw e;
      // A copy the file refused, or an encoder that said no to this size: the full drawing path is next.
      console.warn("[clipper] the plain split didn't work here, drawing the part instead:", (e as Error)?.message ?? e);
    }
  }
  const keep = partKeep(clip, plan);
  const r = await renderClipOnDevice(src, clip, sourceName, {
    source: plan.source,
    cues: o.cues,
    style: o.style,
    pos: o.pos,
    font: o.font,
    signal: o.signal,
    onProgress: o.onProgress,
    relink: o.relink,
    p: keepQualityP(plan.source, plan.config.output, plan.capP),
    keep,
    brand: plan.config.enhance.branding && !plan.config.raw ? plan.brand : "",
    music: plan.config.enhance.music && !plan.config.raw ? plan.music : null,
  });
  const duration = keep ? keep.reduce((n, s) => n + s.to - s.from, 0) : clip.end - clip.start;
  return { file: r.file, width: r.width, height: r.height, duration, how: "drawn", done: () => release(r) };
}
