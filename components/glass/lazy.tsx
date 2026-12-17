"use client";
import { lazy, Suspense, type ReactNode } from "react";
import type { GlassLayerProps } from "@/components/liquid-glass/glass-layer";
import type { GlassLensProps } from "@/components/liquid-glass/glass-lens";
import type { GlassSwitchProps } from "./kit/switch";

/*
 * R1501: every piece of liquid glass Outlly draws, as lazy chunks. Nothing here imports the kit itself (types only),
 * so a page that never renders one of these never downloads the glass. The pieces render only once useGlass() says
 * so (Liquid Glass on, after hydration), so the server never renders them either. R1503: the Sweep is the fourth
 * chunk, fetched by components/glass/turn.ts only while a job that ends in a turn runs on Liquid Glass.
 */
const loadLayer = () => import("./kit/layer");
const loadLens = () => import("./kit/lens");
const loadSwitch = () => import("./kit/switch");
/** The kit's Sweep (a screen that turns behind a ring of colour), for components/glass/turn.ts. */
export const loadSweep = () => import("./kit/sweep");
const Layer = lazy(loadLayer);
const Lens = lazy(loadLens);
const SwitchKit = lazy(loadSwitch);

let gl2: boolean | null = null;
/**
 * Whether this browser can draw the glass at all. The kit's switch is canvas only (no CSS look to fall back on), so
 * without WebGL2 it keeps the classic switch. Checked once; the test context is released at once.
 */
export function hasWebGL2(): boolean {
  if (gl2 !== null) return gl2;
  try {
    const ctx = document.createElement("canvas").getContext("webgl2");
    gl2 = !!ctx;
    ctx?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    gl2 = false;
  }
  return gl2;
}

/** Fetch the common glass ahead of the first control that needs it (UiStyleProvider, when the page is idle). */
export function preloadGlass() {
  void loadLayer().catch(() => {});
  void loadLens().catch(() => {});
}

/**
 * The glass of one control. Put it first inside a host marked `data-glass-host`. Nothing shows until its chunk has
 * arrived and the first frame is drawn; until then, and without WebGL2, the host keeps its own CSS look.
 */
export function GlassLayerSlot(props: GlassLayerProps) {
  return (
    <Suspense fallback={null}>
      <Layer {...props} />
    </Suspense>
  );
}

/**
 * A glass switch, or `fallback` (the classic switch) until its chunk arrives and wherever WebGL2 is missing, so a
 * switch is never missing from the page.
 */
export function GlassSwitchSlot({ fallback, ...props }: GlassSwitchProps & { fallback: ReactNode }) {
  if (!hasWebGL2()) return <>{fallback}</>;
  return (
    <Suspense fallback={fallback}>
      <SwitchKit {...props} />
    </Suspense>
  );
}

/** The travelling lens of a segmented control (role="radio" or role="tab" options). First inside the group. */
export function GlassLensSlot(props: GlassLensProps) {
  return (
    <Suspense fallback={null}>
      <Lens {...props} />
    </Suspense>
  );
}
