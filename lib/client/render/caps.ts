import { EXPORT_P, exportSize } from "@/lib/editor/doc-core";
import { CAPS_VERSION, VCODECS, canRender, capsFresh, exactKey, learn, noteFailure, noteSuccess, platformOf, type Caps, type Host } from "@/lib/render/caps-core";
import { videoBitrate, type CheckItem } from "@/lib/render/job-core";
import { ask, listen, send } from "./bridge";

/**
 * R1581: what this device can make, measured in the browser (feature checks, the encoder's own answers in the
 * render worker, one short 720p run) and kept on the device for this Outlly build and this browser. Only the
 * export window asks; the editor never measures on open.
 */

const KEY = "outlly:render-caps";
const APP = process.env.NEXT_PUBLIC_BUILD || "dev";
const PROBE_MS = 15_000;
const BENCH_MS = 10_000;

type NativeBridge = { platform?: string; render?: unknown };
type Nav = Navigator & { deviceMemory?: number; standalone?: boolean; gpu?: { requestAdapter(): Promise<unknown> } };

/** The Outlly app's bridge, when the page runs inside it. */
export const nativeBridge = (): NativeBridge | null => (typeof window === "undefined" ? null : ((window as Window & { OutllyNative?: NativeBridge }).OutllyNative ?? null));

export function hostOf(): Host {
  const n = nativeBridge();
  if (n) return n.platform === "ios" ? "ios-app" : "android-app";
  const nav = navigator as Nav;
  if (nav.standalone || window.matchMedia?.("(display-mode: standalone)").matches) return "pwa";
  return "browser";
}

function webglOk(): boolean {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") ?? c.getContext("webgl"));
  } catch {
    return false;
  }
}

async function webgpuOk(): Promise<boolean> {
  const gpu = (navigator as Nav).gpu;
  if (!gpu) return false;
  const adapter = await Promise.race([gpu.requestAdapter().catch(() => null), new Promise((r) => setTimeout(() => r(null), 1500))]);
  return adapter != null;
}

async function storageFree(): Promise<number | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    if (!e || typeof e.quota !== "number") return null;
    return Math.max(0, e.quota - (e.usage ?? 0));
  } catch {
    return null;
  }
}

export function keptCaps(): Caps | null {
  try {
    const c: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return capsFresh(c, APP, navigator.userAgent, Date.now()) ? c : null;
  } catch {
    return null;
  }
}

function keep(c: Caps) {
  try {
    localStorage.setItem(KEY, JSON.stringify(c));
  } catch {}
}

async function measure(): Promise<Caps> {
  const nav = navigator as Nav;
  const ua = nav.userAgent;
  const { os, browser } = platformOf(ua, nav.maxTouchPoints ?? 0);
  const [webgpu, free] = await Promise.all([webgpuOk(), storageFree()]);
  const c: Caps = {
    v: CAPS_VERSION,
    app: APP,
    ua,
    at: Date.now(),
    os,
    browser,
    host: hostOf(),
    cores: nav.hardwareConcurrency || null,
    memoryGb: typeof nav.deviceMemory === "number" ? nav.deviceMemory : null,
    webcodecs: false,
    worker: typeof Worker !== "undefined",
    offscreen: false,
    canvasFilter: false,
    webgl: webglOk(),
    webgpu,
    opfs: false,
    storageFree: free,
    encode: { h264: {}, h265: {} },
    decode: { h264: false, h265: false, vp9: false, av1: false },
    audio: { aac: false, opus: false },
    bench: null,
  };
  const probe = await ask({ type: "probe" }, "probe", PROBE_MS);
  // No answer (the worker didn't load, or took too long) is not kept, so the next export window tries again.
  if (!probe) return { ...c, worker: false };
  Object.assign(c, probe.probe);
  if (canRender(c)) {
    const b = await ask({ type: "bench" }, "bench", BENCH_MS);
    if (b?.fps) c.bench = { fps: b.fps, from: "bench" };
  }
  keep(c);
  return c;
}

let pending: Promise<Caps> | null = null;

/** The device's answer: the kept one when fresh (its free space read again), or measured now. */
export async function deviceCaps(force = false): Promise<Caps> {
  const kept = force ? null : keptCaps();
  if (kept) return { ...kept, storageFree: await storageFree() };
  pending ??= measure().finally(() => {
    pending = null;
  });
  return pending;
}

/** A finished render teaches the device's real speed for the next estimate (R1584: and clears earlier stops at `key`). */
export function learnFrom(c: Caps, run: { frames: number; ms: number; width: number; height: number }, key?: string): Caps {
  const next = learn(key ? noteSuccess(c, key) : c, run);
  keep(next);
  return next;
}

/** R1584: a device render stopped at this exact frame: kept, so a frame the device can't make is not offered again. */
export function failedAt(c: Caps, key: string, kind: "encoder" | "unexpected"): Caps {
  const next = noteFailure(c, key, kind, Date.now());
  keep(next);
  return next;
}

const CHECK_MS = 8000;
/** The exact answers kept at most (a person's projects share a few shapes). */
const EXACT_MAX = 80;
let checks = 0;

/**
 * R1584: the encoder's own answer for this project's frames (its shape at every size, at its frames a second), for
 * the sizes the general check passed. Asked once per frame and kept with the rest; an answer that doesn't come
 * changes nothing, and the render asks again for its one frame before it starts.
 */
export async function exactCaps(c: Caps, canvas: { width: number; height: number }, fps: number): Promise<Caps> {
  if (!canRender(c)) return c;
  const items: CheckItem[] = [];
  for (const codec of VCODECS)
    for (const p of EXPORT_P) {
      if (!c.encode[codec]?.[p]?.ok) continue;
      const size = exportSize(canvas, p);
      const key = exactKey(codec, size, fps);
      if (!c.exact?.[key]) items.push({ key, codec, width: size.width, height: size.height, fps, bitrate: videoBitrate({ p, codec, quality: "standard" }, fps) });
    }
  if (!items.length) return c;
  const id = ++checks;
  const answers = await new Promise<Record<string, { ok: boolean; hw: boolean }> | null>((done) => {
    let off = () => {};
    const t = setTimeout(() => {
      off();
      done(null);
    }, CHECK_MS);
    off = listen((m) => {
      if (m.type !== "check" || m.id !== id) return;
      clearTimeout(t);
      off();
      done(m.answers);
    });
    if (!send({ type: "check", id, items })) {
      clearTimeout(t);
      off();
      done(null);
    }
  });
  if (!answers) return c;
  const exact = Object.fromEntries(Object.entries({ ...c.exact, ...answers }).slice(-EXACT_MAX));
  const next = { ...c, exact };
  keep(next);
  return next;
}
