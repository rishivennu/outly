import { fontCssFor, loadFonts } from "@/components/editor/fonts";
import { api } from "@/lib/client/api";
import { directSrc } from "@/lib/client/media-src";
import { docDurationUs, exportSize, type ProjectDoc } from "@/lib/editor/doc-core";
import { exportFilename, type ExportAllowance, type ExportSettings, type ExportView } from "@/lib/editor/export-core";
import type { EditorFile } from "@/lib/editor/projects";
import { layoutText, textSvg } from "@/lib/editor/text-core";
import { mediaPreviewBase } from "@/lib/media/preview-core";
import { checkDevice, jobKey, usesFilters, type Caps, type DeviceCheck } from "@/lib/render/caps-core";
import { AUDIO_BPS, frameCount, renderFileName, textScale, usedMedia, videoBitrate, type MediaRef, type RenderSpec, type Stage, type TextPics } from "@/lib/render/job-core";
import { soundParts } from "@/lib/render/mix-core";
import type { RenderMode } from "@/lib/render/modes-core";
import { failedAt, nativeBridge } from "./caps";
import { listen, send } from "./bridge";
import { watchLag } from "./lag";

/**
 * R1581: the ways an export is made, behind one shape. `device` renders in this browser (render.worker.ts);
 * `server` is the existing export on Outlly's servers and stays the fallback for anything the device can't do;
 * `android-native` is the Outlly Android app's own encoder once it offers one (Phase 5); there is no iPhone app.
 */

export type RendererId = "device" | "server" | "android-native" | "ios-app";
export type Availability = { ok: true } | { ok: false; reason: string };

export interface Renderer<Job, Result> {
  id: RendererId;
  available(caps: Caps | null): Availability;
  render(job: Job, o?: { onProgress?: (p: DeviceProgress) => void; signal?: AbortSignal }): Promise<Result>;
}

/** `rate` (R1584): frames a second over the last few seconds, once the render can tell. */
export type DeviceProgress = { stage: Stage; done: number; frames: number; rate?: number | null; again?: boolean };

export type DeviceJob = {
  projectName: string;
  doc: ProjectDoc;
  settings: ExportSettings;
  files: ReadonlyMap<string, EditorFile>;
  caps: Caps;
  /**
   * R1582: files that are not in the Media Library list (the Clipper's source) by media id, with `relink` to fetch a
   * fresh link when one runs out; and ready pictures for image files (caption lines), which are never fetched.
   */
  refs?: Record<string, MediaRef>;
  relink?: (id: string) => Promise<string>;
  stills?: TextPics;
  /** The finished file's name (the editor's export name when missing). */
  fileName?: string;
  /** R1584: how hard the device works (Battery saver, Balanced, Maximum performance); Balanced when missing. */
  mode?: RenderMode;
};

export type DeviceResult = {
  file: File;
  /** An object URL for the file, for the preview and the download link: revoke it with `release`. */
  url: string;
  bytes: number;
  ms: number;
  /** R1584: `ms` without the rests the mode took: the device's own speed, for the next estimate. */
  workMs: number;
  frames: number;
  width: number;
  height: number;
  fps: number;
  durationUs: number;
  sound: boolean;
  /** Its name in private storage; null when the worker handed the bytes over instead. */
  stored: string | null;
};

/**
 * A reason in plain words, meant for the person. R1584: when the render stopped at the encoder or for no known
 * reason, `caps` is the device's answer with that noted (kept on the device), so the same frame isn't offered again.
 */
export class DeviceProblem extends Error {
  caps?: Caps;
}

/** The exact frame an export makes, as the device's answer keys it. */
export const settingsKey = (doc: ProjectDoc, s: ExportSettings) => jobKey({ p: s.p, codec: s.codec, fps: doc.canvas.fps, canvas: doc.canvas });

const DIR = "outlly-renders";

/** The device check for one export, with everything checkDevice needs worked out from the timeline. */
export function deviceCheck(caps: Caps, doc: ProjectDoc, s: ExportSettings, bytes: number): DeviceCheck {
  return checkDevice(caps, {
    p: s.p,
    codec: s.codec,
    fps: doc.canvas.fps,
    durationUs: docDurationUs(doc),
    sound: soundParts(doc, () => true).length > 0,
    filters: usesFilters(doc),
    bytes,
    canvas: doc.canvas,
  });
}

/** Every text clip drawn once, as sharp as its largest size, with its own fonts: the worker can't draw an SVG. */
async function textPictures(doc: ProjectDoc, k: number): Promise<TextPics> {
  const out: TextPics = {};
  const W = doc.canvas.width;
  for (const t of doc.tracks) {
    if (t.hidden) continue;
    for (const c of t.clips) {
      if (c.kind !== "text" || !(c.text ?? "").trim()) continue;
      const text = c.text ?? "";
      const files = layoutText(text, c.style, W).files;
      await loadFonts(files);
      const made = textSvg(text, c.style, W, textScale(c, k), { fontCss: fontCssFor(files) });
      const url = URL.createObjectURL(new Blob([made.svg], { type: "image/svg+xml" }));
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        // Through a canvas: some browsers can't make a bitmap from an SVG picture directly.
        const cv = document.createElement("canvas");
        cv.width = Math.max(1, img.naturalWidth);
        cv.height = Math.max(1, img.naturalHeight);
        cv.getContext("2d")?.drawImage(img, 0, 0);
        out[c.id] = await createImageBitmap(cv);
      } catch {
        throw new DeviceProblem("A title in this project couldn't be drawn on this device. Make it on Outlly's servers instead.");
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  }
  return out;
}

const linkFor = (files: ReadonlyMap<string, EditorFile>, id: string, signal?: AbortSignal) => directSrc(files.get(id)?.url ?? mediaPreviewBase(id), signal);

async function mediaRefs(doc: ProjectDoc, files: ReadonlyMap<string, EditorFile>, signal?: AbortSignal, refs: Record<string, MediaRef> = {}): Promise<Record<string, MediaRef>> {
  const out: Record<string, MediaRef> = {};
  for (const id of usedMedia(doc)) {
    const given = refs[id];
    if (given) {
      out[id] = given;
      continue;
    }
    const f = files.get(id);
    if (!f) throw new DeviceProblem("A file this project uses is no longer in your Media Library.");
    out[id] = { id, kind: f.kind, url: await linkFor(files, id, signal), name: f.name, width: f.width, height: f.height, hasAudio: f.kind !== "image" };
  }
  return out;
}

/** The finished file, from private storage (or the bytes the worker sent when there is none). */
async function finished(name: string, file: string, buffer: ArrayBuffer | undefined): Promise<File> {
  if (buffer) return new File([buffer], name, { type: "video/mp4" });
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIR);
  const f = await (await dir.getFileHandle(file)).getFile();
  return new File([f], name, { type: "video/mp4" });
}

export const deviceRenderer: Renderer<DeviceJob, DeviceResult> = {
  id: "device",
  available(caps) {
    if (!caps) return { ok: false, reason: "Checking this device..." };
    if (!caps.worker) return { ok: false, reason: "This browser can't make videos on the device." };
    if (!caps.webcodecs) return { ok: false, reason: "This browser can't make videos on the device. Recent Chrome, Edge and Safari can." };
    return { ok: true };
  },
  async render(job, o = {}) {
    const { doc, settings, caps, files } = job;
    const { signal, onProgress } = o;
    const size = exportSize(doc.canvas, settings.p);
    const fps = doc.canvas.fps;
    const durationUs = docDurationUs(doc);
    const frames = frameCount(durationUs, fps);
    if (frames <= 0) throw new DeviceProblem("Add a clip to export.");
    const k = size.width / doc.canvas.width;
    onProgress?.({ stage: "preparing", done: 0, frames });
    const stills = job.stills ?? {};
    let media: Record<string, MediaRef>;
    let texts: TextPics;
    try {
      [media, texts] = await Promise.all([mediaRefs(doc, files, signal, job.refs), textPictures(doc, k)]);
    } catch (e) {
      for (const b of Object.values(stills)) b.close();
      throw e;
    }
    if (signal?.aborted) {
      for (const b of Object.values(texts)) b.close();
      for (const b of Object.values(stills)) b.close();
      throw new DOMException("Stopped", "AbortError");
    }
    const spec: RenderSpec = {
      doc,
      width: size.width,
      height: size.height,
      fps,
      frames,
      codec: settings.codec,
      quality: settings.quality,
      videoBps: videoBitrate(settings, fps),
      audioBps: AUDIO_BPS,
      hw: Boolean(caps.encode[settings.codec]?.[settings.p]?.hw),
      audio: caps.audio.aac,
      media,
      file: renderFileName(job.projectName, settings.p, Date.now()),
      mode: job.mode,
    };
    const name = job.fileName ?? exportFilename(job.projectName, settings.p);
    const fresh = (id: string) => (job.refs?.[id] && job.relink ? job.relink(id) : linkFor(files, id));
    return new Promise<DeviceResult>((resolve, reject) => {
      const stop = () => send({ type: "cancel" });
      // The page tells the worker how busy it is, so the render gives way when the screen starts to stutter.
      const calm = watchLag((level) => send({ type: "lag", level }));
      const off = listen((m) => {
        if (m.type === "progress") onProgress?.(m);
        else if (m.type === "relink")
          void fresh(m.id)
            .catch(() => "")
            .then((url) => send({ type: "link", id: m.id, url }));
        else if (m.type === "done" || m.type === "error" || m.type === "canceled") {
          off();
          calm();
          signal?.removeEventListener("abort", stop);
          if (m.type === "error") {
            if (m.detail) console.warn("[render] device render stopped:", m.detail);
            const problem = new DeviceProblem(m.message);
            if (m.code) problem.caps = failedAt(caps, settingsKey(doc, settings), m.code);
            reject(problem);
          }
          else if (m.type === "canceled") reject(new DOMException("Stopped", "AbortError"));
          else
            finished(name, m.file, m.buffer).then(
              (file) => resolve({ file, url: URL.createObjectURL(file), bytes: m.bytes, ms: m.ms, workMs: m.workMs ?? m.ms, frames: m.frames, width: size.width, height: size.height, fps, durationUs, sound: spec.audio, stored: m.buffer ? null : m.file }),
              () => reject(new DeviceProblem("The video was made but couldn't be read back from this device's storage. Try again.")),
            );
        }
      });
      signal?.addEventListener("abort", stop, { once: true });
      if (!send({ type: "render", spec, texts, stills }, [...Object.values(texts), ...Object.values(stills)])) {
        off();
        calm();
        for (const b of Object.values(stills)) b.close();
        reject(new DeviceProblem("This browser can't make videos on the device."));
      }
    });
  },
};

/** How long a let-go file stays, so a download started just before the window closed can finish copying it. */
export const RELEASE_MS = 60_000;

/** Lets go of a device result: its link and its file in private storage (and any left over from a day ago). */
export function release(r: DeviceResult | null) {
  if (!r) return;
  send({ type: "sweep" });
  setTimeout(() => {
    URL.revokeObjectURL(r.url);
    if (r.stored) send({ type: "remove", file: r.stored });
  }, RELEASE_MS);
}

export type ServerJob = { projectId: string; settings: ExportSettings; key: string };
export type ServerResult = { export: ExportView; allowance: ExportAllowance };

export const serverRenderer: Renderer<ServerJob, ServerResult> = {
  id: "server",
  available: () => ({ ok: true }),
  render: (job) => api<ServerResult>(`/api/editor/projects/${job.projectId}/exports`, { method: "POST", json: job.settings, headers: { "idempotency-key": job.key } }),
};

/** The Android app's own encoder (Media3), once the app offers it to the page. Not there yet: Phase 5. */
export const androidRenderer: Renderer<DeviceJob, DeviceResult> = {
  id: "android-native",
  available: () => (typeof nativeBridge()?.render === "function" ? { ok: true } : { ok: false, reason: "The Outlly Android app doesn't make videos on the phone yet." }),
  render: () => Promise.reject(new DeviceProblem("The Outlly Android app doesn't make videos on the phone yet.")),
};

export const iosRenderer: Renderer<DeviceJob, DeviceResult> = {
  id: "ios-app",
  available: () => ({ ok: false, reason: "There is no Outlly iPhone app yet." }),
  render: () => Promise.reject(new DeviceProblem("There is no Outlly iPhone app yet.")),
};
