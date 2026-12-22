"use client";
import { useEffect, useState } from "react";
import { deviceTier, type DeviceInfo, type DeviceTier } from "@/lib/editor/doc-core";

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
