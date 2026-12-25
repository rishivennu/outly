import { EXPORT_P, US, exportSize, pLabel, type ExportP, type ProjectDoc } from "@/lib/editor/doc-core";
import { filterOf } from "@/lib/editor/frame-core";

/**
 * R1581: what this device can make, and whether it can make a given export, as plain data. The browser fills a
 * `Caps` (lib/client/render/caps.ts) from feature checks, the encoder's own answers (isConfigSupported) and one
 * short measured run; nothing here guesses RAM, a GPU model or a temperature, and no device is judged by its maker,
 * model or system alone. The numbers decide a profile; the profile and the encoder's answers decide the sizes.
 *
 * A Caps is kept on the device for CAPS_TTL_MS and only for the app build and browser that made it, so a new
 * browser or a new Outlly release measures again, and the editor never benchmarks on open (only the export window
 * asks, and only when there is no fresh answer).
 */

export const CAPS_VERSION = 1;
export const CAPS_TTL_MS = 14 * 24 * 3600_000;
/** The measured run: frames drawn and encoded at 1280 x 720, stopped at whichever comes first. */
export const BENCH_FRAMES = 60;
export const BENCH_MAX_MS = 2500;
export const BENCH_W = 1280;
export const BENCH_H = 720;

export type Os = "ios" | "android" | "windows" | "mac" | "linux" | "chromeos" | "other";
export type Browser = "safari" | "chrome" | "edge" | "firefox" | "samsung" | "other";
/** Where Outlly runs: a browser tab, the installed web app, or inside the Android or (future) iPhone app. */
export type Host = "browser" | "pwa" | "android-app" | "ios-app";
export type VCodec = "h264" | "h265";
export const VCODECS: readonly VCodec[] = ["h264", "h265"];
/** The encoder's answer for one codec at one size: it works, and whether it said so for the hardware path. */
export type Enc = { ok: boolean; hw: boolean };

export type Caps = {
  v: typeof CAPS_VERSION;
  /** The Outlly build that measured it. */
  app: string;
  ua: string;
  /** When it was measured, ms since 1970. */
  at: number;
  os: Os;
  browser: Browser;
  host: Host;
  /** navigator.hardwareConcurrency, when the browser says. */
  cores: number | null;
  /** navigator.deviceMemory (rounded, capped at 8 by the browser), when it says. */
  memoryGb: number | null;
  webcodecs: boolean;
  worker: boolean;
  offscreen: boolean;
  /** The 2D canvas `filter` works off screen (colour changes, blur). */
  canvasFilter: boolean;
  webgl: boolean;
  webgpu: boolean;
  /** Private file storage the render can stream to (OPFS with a sync handle in a worker). */
  opfs: boolean;
  /** Free bytes the browser lets this site use, when it says. */
  storageFree: number | null;
  encode: Record<VCodec, Partial<Record<ExportP, Enc>>>;
  /** Decoders for what phones and cameras record. */
  decode: { h264: boolean; h265: boolean; vp9: boolean; av1: boolean };
  audio: { aac: boolean; opus: boolean };
  /** Frames a second drawn and encoded at 720p: measured once, then learnt from real renders. */
  bench: { fps: number; from: "bench" | "render" } | null;
};

export type Profile = "essential" | "balanced" | "performance";
export const PROFILE_LABEL: Record<Profile, string> = { essential: "Essential", balanced: "Balanced", performance: "Performance" };
export const PROFILE_NOTE: Record<Profile, string> = {
  essential: "Light previews and exports up to 1080p.",
  balanced: "Hardware help where the device has it, exports up to 1440p.",
  performance: "Higher resolution previews and checked 4K exports.",
};
/** The largest export each profile makes on the device. Larger ones go to Outlly's servers. */
export const PROFILE_MAX_P: Record<Profile, ExportP> = { essential: 1080, balanced: 1440, performance: 2160 };
/** iPhone and iPad browsers stop a page that uses too much memory, so they keep to this (the spec's conservative limit). */
export const IOS_MAX_P: ExportP = 1080;
/** Measured 720p frames a second that make a profile. */
export const BALANCED_FPS = 40;
export const PERFORMANCE_FPS = 90;

/** The system and the browser from the user agent. iPadOS reports itself as a Mac with a touch screen. */
export function platformOf(ua: string, touchPoints = 0): { os: Os; browser: Browser } {
  const u = ua.toLowerCase();
  let os: Os = "other";
  if (/iphone|ipad|ipod/.test(u) || (u.includes("macintosh") && touchPoints > 1)) os = "ios";
  else if (u.includes("android")) os = "android";
  else if (u.includes("cros")) os = "chromeos";
  else if (u.includes("windows")) os = "windows";
  else if (u.includes("mac os") || u.includes("macintosh")) os = "mac";
  else if (u.includes("linux")) os = "linux";
  let browser: Browser = "other";
  if (u.includes("edg/") || u.includes("edga/") || u.includes("edgios/")) browser = "edge";
  else if (u.includes("samsungbrowser/")) browser = "samsung";
  else if (u.includes("firefox/") || u.includes("fxios/")) browser = "firefox";
  else if (u.includes("crios/") || (u.includes("chrome/") && !u.includes("chromium/"))) browser = "chrome";
  else if (u.includes("chromium/")) browser = "chrome";
  else if (u.includes("safari/")) browser = "safari";
  return { os, browser };
}

/** The device can make a video itself at all. */
export const canRender = (c: Caps) => c.webcodecs && c.worker && c.offscreen && VCODECS.some((k) => EXPORT_P.some((p) => c.encode[k]?.[p]?.ok));

/** The profile from what was measured, never from the maker or the model. */
export function profileOf(c: Caps): Profile {
  if (!canRender(c)) return "essential";
  const fps = c.bench?.fps ?? 0;
  const mem = c.memoryGb;
  let p: Profile = "essential";
  if (fps >= BALANCED_FPS && (mem === null || mem >= 4)) p = "balanced";
  if (fps >= PERFORMANCE_FPS && (c.cores ?? 0) >= 8 && (mem === null || mem >= 8)) p = "performance";
  if (c.os === "ios" && p === "performance") p = "balanced";
  return p;
}

/** The largest size the encoder said yes to for this codec. */
export function encodeMaxP(c: Caps, codec: VCodec): ExportP | null {
  let best: ExportP | null = null;
  for (const p of EXPORT_P) if (c.encode[codec]?.[p]?.ok) best = p;
  return best;
}

/** The largest size this device makes for this codec: what the encoder takes, kept within the profile. */
export function deviceMaxP(c: Caps, codec: VCodec): ExportP | null {
  const enc = encodeMaxP(c, codec);
  if (enc === null) return null;
  let cap = PROFILE_MAX_P[profileOf(c)];
  if (c.os === "ios") cap = Math.min(cap, IOS_MAX_P) as ExportP;
  let best: ExportP | null = null;
  for (const p of EXPORT_P) if (p <= cap && p <= enc && c.encode[codec]?.[p]?.ok) best = p;
  return best;
}

/** Colour changes (brightness, contrast, blur, warmth, vignette) on any clip that shows. */
export function usesFilters(doc: ProjectDoc): boolean {
  return doc.tracks.some((t) => !t.hidden && t.clips.some((c) => filterOf(c.adjust) !== null));
}

export type DeviceJob = {
  p: ExportP;
  codec: VCodec;
  fps: number;
  durationUs: number;
  /** Any clip has sound to mix. */
  sound: boolean;
  /** Any clip has colour changes. */
  filters: boolean;
  /** The file's expected size. */
  bytes: number;
  canvas: { width: number; height: number };
};

export type Alt = { kind: "size"; p: ExportP } | { kind: "codec"; codec: VCodec } | { kind: "server" };
export type DeviceCheck = { ok: true; profile: Profile; hw: boolean; seconds: number | null } | { ok: false; reason: string; alts: Alt[] };

/** Room kept free beyond the file itself. */
export const STORAGE_SPARE = 64 * 1024 * 1024;

/**
 * Can this device make this export? When it can't, why, in plain words, and what can: a smaller size, the other
 * codec, or Outlly's servers (always offered, and never started without the person choosing it).
 */
export function checkDevice(c: Caps, j: DeviceJob): DeviceCheck {
  const server: Alt = { kind: "server" };
  if (!c.webcodecs || !c.worker || !c.offscreen) return { ok: false, reason: "This browser can't make videos on the device.", alts: [server] };
  const profile = profileOf(c);
  if (j.fps > 30 && profile === "essential") return { ok: false, reason: `${j.fps} frames a second is more than this device makes smoothly.`, alts: [server] };
  const max = deviceMaxP(c, j.codec);
  if (max === null) {
    const other = VCODECS.find((k) => k !== j.codec && deviceMaxP(c, k) !== null);
    return { ok: false, reason: `This browser can't make ${j.codec === "h265" ? "H.265" : "H.264"} video.`, alts: other ? [{ kind: "codec", codec: other }, server] : [server] };
  }
  if (j.p > max) return { ok: false, reason: `${pLabel(j.p)} is more than this device makes safely. ${pLabel(max)} works here.`, alts: [{ kind: "size", p: max }, server] };
  if (j.sound && !c.audio.aac) return { ok: false, reason: "This browser can't make AAC sound, the kind every app plays.", alts: [server] };
  if (j.filters && !c.canvasFilter) return { ok: false, reason: "This browser can't draw the colour changes in this project.", alts: [server] };
  if (c.storageFree !== null && c.storageFree < j.bytes * 1.5 + STORAGE_SPARE) {
    const smaller = EXPORT_P.filter((p) => p < j.p && c.encode[j.codec]?.[p]?.ok).at(-1);
    return { ok: false, reason: "There isn't enough free space on this device for a file this size.", alts: smaller ? [{ kind: "size", p: smaller }, server] : [server] };
  }
  return { ok: true, profile, hw: Boolean(c.encode[j.codec]?.[j.p]?.hw), seconds: estimateSeconds(c, j) };
}

/** About how long the device takes, from what it measured; null before anything was measured. */
export function estimateSeconds(c: Caps, j: Pick<DeviceJob, "p" | "fps" | "durationUs" | "canvas">): number | null {
  const fps = c.bench?.fps;
  if (!fps || fps <= 0) return null;
  const s = exportSize(j.canvas, j.p);
  const rate = fps / Math.max(1, (s.width * s.height) / (BENCH_W * BENCH_H));
  const frames = Math.ceil((j.durationUs / US) * j.fps);
  return Math.max(1, Math.ceil(frames / rate + 2));
}

/** A real render teaches the device's speed: half the old measure, half the new, both at 720p. */
export function learn(c: Caps, run: { frames: number; ms: number; width: number; height: number }): Caps {
  if (!(run.frames > 0) || !(run.ms > 0)) return c;
  const seen = (run.frames / (run.ms / 1000)) * Math.max(1, (run.width * run.height) / (BENCH_W * BENCH_H));
  const fps = c.bench ? (c.bench.fps + seen) / 2 : seen;
  return { ...c, bench: { fps: Math.round(fps * 10) / 10, from: "render" } };
}

/** A kept answer still holds: same layout, same build, same browser, not too old. */
export function capsFresh(c: unknown, app: string, ua: string, now: number): c is Caps {
  if (!c || typeof c !== "object") return false;
  const x = c as Partial<Caps>;
  return x.v === CAPS_VERSION && x.app === app && x.ua === ua && typeof x.at === "number" && now - x.at >= 0 && now - x.at < CAPS_TTL_MS && typeof x.encode === "object";
}

/** Running much slower than expected (a hot or busy device): worth telling the person, with the other way to make it. */
export function runningSlow(expectedSec: number | null, elapsedMs: number, done: number): boolean {
  if (!expectedSec || done <= 0.05 || elapsedMs < 15_000) return false;
  const projected = elapsedMs / 1000 / done;
  return projected > expectedSec * 3;
}
