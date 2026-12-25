import { PREVIEW_P, type DeviceTier } from "./doc-core";

/**
 * R1584: how sharp the preview is while editing, apart from the export (which always uses the files themselves).
 * "Auto" starts at the device tier's size and steps down when playback keeps missing frames; a picked size stays
 * as picked. The measure is the player's own: how long each frame took to draw and how far apart they landed.
 */

export const PREVIEW_CHOICES = ["auto", 360, 480, 720, 1080] as const;
export type PreviewChoice = (typeof PREVIEW_CHOICES)[number];
export const isPreviewChoice = (v: unknown): v is PreviewChoice => (PREVIEW_CHOICES as readonly unknown[]).includes(v);
export const previewLabel = (c: PreviewChoice) => (c === "auto" ? "Auto" : `${c}p`);

/** The sizes a device is offered: 1080p only where the device tier is the full one. */
export const previewChoices = (tier: DeviceTier): PreviewChoice[] => PREVIEW_CHOICES.filter((c) => c !== 1080 || tier === "full");

/** The sizes Auto steps down through, largest first. */
export const AUTO_STEPS = [720, 540, 480, 360] as const;
export const PREVIEW_MIN = AUTO_STEPS[AUTO_STEPS.length - 1]!;

/** Auto's sizes for a tier: its own size, then every smaller step. */
const ladder = (tier: DeviceTier): number[] => [PREVIEW_P[tier], ...AUTO_STEPS.filter((s) => s < PREVIEW_P[tier])];

/** The preview's short side in pixels. `lowered` counts the steps Auto took down; a picked size ignores it. */
export function previewShort(choice: PreviewChoice, tier: DeviceTier, lowered = 0): number {
  if (choice !== "auto") return choice === 1080 && tier !== "full" ? 720 : choice;
  const l = ladder(tier);
  return l[Math.min(l.length - 1, Math.max(0, Math.floor(lowered)))]!;
}

/** Auto has a smaller size left to step down to. */
export const canLower = (choice: PreviewChoice, tier: DeviceTier, lowered: number) => choice === "auto" && lowered < ladder(tier).length - 1;

/**
 * Where Auto steps down to: the first size under what is drawn now (`drawnShort`, the canvas's short side in
 * pixels, which the preview's size on screen also limits). null when no step would draw fewer pixels: a picked
 * size, the smallest already, or a preview small enough on screen that every step is above it.
 */
export function nextLower(choice: PreviewChoice, tier: DeviceTier, lowered: number, drawnShort: number): number | null {
  if (choice !== "auto") return null;
  const l = ladder(tier);
  for (let i = Math.max(0, Math.floor(lowered)) + 1; i < l.length; i++) if (l[i]! < drawnShort) return i;
  return null;
}

/**
 * A frame is late when drawing it took most of its time, or it landed well over a frame's time after the last
 * (1.4: on a 60 Hz screen that is two refreshes missed in a row for a 30 fps project, one for a 60 fps project).
 */
export const DROP_COST = 0.8;
export const DROP_GAP = 1.4;
/** Frames looked at together, the share of them late that lowers the preview, and the rest after a change. */
export const DROP_WINDOW = 60;
export const DROP_MIN = 45;
export const DROP_SHARE = 0.3;
export const DROP_HOLD_MS = 4000;
/** A step down helped when frames then land this much closer together; when it didn't, the size isn't the cause. */
export const DROP_HELPED = 0.9;
/** A gap this long is a pause (a hidden tab, a seek), not a missed frame. */
export const DROP_PAUSE_MS = 1000;

/**
 * Counts late frames while playing; `push` answers true when the preview should step down. After a step that
 * didn't bring the frames closer together it stops asking: something else is slow (a screen that refreshes
 * slowly, a busy device), and a blurrier preview would not fix it.
 */
export class DropMeter {
  private late: boolean[] = [];
  private gaps: number[] = [];
  private holdUntil = 0;
  private before: number | null = null;
  private stopped = false;
  /** `costMs` to draw the frame, `gapMs` since the one before (0 for the first), for a project at `fps`, at time `now`. */
  push(costMs: number, gapMs: number, fps: number, now: number): boolean {
    const budget = 1000 / Math.max(1, fps);
    if (gapMs >= DROP_PAUSE_MS) {
      this.late = [];
      this.gaps = [];
      return false;
    }
    if (this.stopped || now < this.holdUntil) return false;
    this.late.push(costMs > budget * DROP_COST || gapMs > budget * DROP_GAP);
    this.gaps.push(gapMs);
    if (this.late.length > DROP_WINDOW) {
      this.late.shift();
      this.gaps.shift();
    }
    if (this.late.length < DROP_MIN) return false;
    const share = this.late.filter(Boolean).length / this.late.length;
    if (share < DROP_SHARE) return false;
    const mean = this.gaps.reduce((a, b) => a + b, 0) / this.gaps.length;
    this.late = [];
    this.gaps = [];
    if (this.before !== null && mean >= this.before * DROP_HELPED) {
      this.stopped = true;
      return false;
    }
    this.before = mean;
    this.holdUntil = now + DROP_HOLD_MS;
    return true;
  }
  reset() {
    this.late = [];
    this.gaps = [];
    this.holdUntil = 0;
    this.before = null;
    this.stopped = false;
  }
}
