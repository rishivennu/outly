"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { deviceTier, type DeviceInfo, type DeviceTier } from "@/lib/editor/doc-core";
import { isPreviewChoice, nextLower, type PreviewChoice } from "@/lib/editor/preview-core";

/**
 * R1562: what this browser says about its device, read once after the first paint (the server can't know it). The
 * tier only sets how sharp the preview is while editing; exports always render on the server at the plan's size.
 */
export function readDevice(): DeviceInfo {
  const n = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean }; userAgentData?: { mobile?: boolean } };
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches && !matchMedia("(pointer: fine)").matches;
  return {
    cores: n.hardwareConcurrency || null,
    memoryGb: typeof n.deviceMemory === "number" ? n.deviceMemory : null,
    mobile: n.userAgentData?.mobile ?? coarse,
    saveData: !!n.connection?.saveData,
    webcodecs: typeof (globalThis as { VideoEncoder?: unknown }).VideoEncoder === "function",
  };
}

export function useDeviceTier(): DeviceTier | null {
  const [tier, setTier] = useState<DeviceTier | null>(null);
  useEffect(() => {
    try {
      setTier(deviceTier(readDevice()));
    } catch {
      setTier("balanced");
    }
  }, []);
  return tier;
}

/* ------------------------------------------------------------------ preview quality (R1584) */

/**
 * The preview size the person picked (kept on this device) and how many steps Auto has lowered itself since the
 * editor opened. One small store, so the preview and the Canvas panel show the same thing.
 */
export type PreviewState = { choice: PreviewChoice; lowered: number };
const PREVIEW_KEY = "outlly:preview-quality";
const FIRST: PreviewState = { choice: "auto", lowered: 0 };
let preview: PreviewState = FIRST;
let previewRead = false;
const previewSubs = new Set<() => void>();

function setPreview(next: PreviewState) {
  preview = next;
  for (const f of [...previewSubs]) f();
}

function previewNow(): PreviewState {
  if (!previewRead) {
    previewRead = true;
    try {
      const raw = localStorage.getItem(PREVIEW_KEY);
      const v: unknown = raw === "auto" ? raw : Number(raw);
      if (isPreviewChoice(v)) preview = { choice: v, lowered: 0 };
    } catch {}
  }
  return preview;
}

/** Picks a preview size; Auto starts again from the device's own size. */
export function pickPreview(choice: PreviewChoice) {
  try {
    localStorage.setItem(PREVIEW_KEY, String(choice));
  } catch {}
  setPreview({ choice, lowered: 0 });
}

/**
 * Auto steps down to the next size under what is drawn now (`drawnShort`, the canvas's short side in pixels):
 * playback kept missing frames. False when no step would draw fewer pixels, or a size is picked.
 */
export function lowerPreview(tier: DeviceTier, drawnShort: number): boolean {
  const now = previewNow();
  const to = nextLower(now.choice, tier, now.lowered, drawnShort);
  if (to === null) return false;
  setPreview({ choice: now.choice, lowered: to });
  return true;
}

export function usePreviewQuality(): PreviewState {
  return useSyncExternalStore(
    (f) => {
      previewSubs.add(f);
      return () => void previewSubs.delete(f);
    },
    previewNow,
    () => FIRST,
  );
}

/** The clock for time words: null until the first paint, then ticking each minute. */
export function useNow(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}
