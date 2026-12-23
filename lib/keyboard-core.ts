/*
 * R1574: the phone keyboard, measured from the visual viewport. Pure, so the rules are unit tested
 * (tests/round-1574-keyboard.test.ts); lib/use-mobile-keyboard.ts feeds it the browser's numbers.
 *
 * iOS (Safari and the Home Screen app) keeps the layout viewport full height and lays the keyboard over it: only the
 * visual viewport shrinks, and it can pan (offsetTop). Android Chrome with interactive-widget=resizes-content shrinks
 * the layout viewport too, so there is nothing to cover and the occlusion (kb) is 0: no offset is ever applied twice.
 * A pinch zoom also shrinks the visual viewport, so a zoomed page never counts as a keyboard, and neither does a
 * resize with no text field focused (address bar, split screen, rotation).
 */

export type KeyboardSample = {
  innerHeight: number;
  vvHeight: number;
  vvTop: number;
  scale: number;
  /** The layout height with the keyboard closed (nextBaseline). */
  baseline: number;
  editable: boolean;
};

export type KeyboardState = {
  open: boolean;
  /** Pixels of the layout viewport the keyboard covers from the bottom (0 when the browser resized the layout). */
  kb: number;
  /** The visible height: the visual viewport while open, the layout viewport while closed. */
  vvh: number;
  /** The visible area's top inside the layout viewport (iOS pans it while open). */
  top: number;
  /** A text field has focus. */
  focused: boolean;
};

export const CLOSED: KeyboardState = { open: false, kb: 0, vvh: 0, top: 0, focused: false };

export const isZoomed = (scale: number) => scale > 1.01;

/** How much the visible height must drop before it is a keyboard: an address bar or a predictive strip is less. */
export const keyboardThreshold = (baseline: number) => Math.max(120, baseline * 0.18);

export function keyboardState(s: KeyboardSample): KeyboardState {
  const layout = Math.max(0, Math.round(s.innerHeight));
  const closed = { open: false, kb: 0, vvh: layout, top: 0, focused: s.editable };
  if (isZoomed(s.scale) || !s.editable) return closed;
  if (s.baseline - s.vvHeight <= keyboardThreshold(s.baseline)) return closed;
  const top = Math.max(0, Math.round(s.vvTop));
  const vvh = Math.max(0, Math.round(s.vvHeight));
  return { open: true, kb: Math.max(0, Math.round(s.innerHeight - s.vvHeight - s.vvTop)), vvh, top, focused: true };
}

export type Baseline = { w: number; h: number } | null;

/**
 * The closed-keyboard layout height. A new width (rotation, split screen) starts over; a taller layout is never a
 * keyboard, so it always raises it; otherwise it only follows the layout while no field has focus and the height has
 * held still for two frames (the keyboard has finished closing).
 */
export function nextBaseline(prev: Baseline, s: { width: number; innerHeight: number; scale: number; editable: boolean; stable: boolean }): Baseline {
  const h = Math.round(s.innerHeight);
  const w = Math.round(s.width);
  if (!prev || Math.abs(prev.w - w) > 1) return { w, h };
  if (h > prev.h) return { w, h };
  if (!s.editable && s.stable && !isZoomed(s.scale) && h !== prev.h) return { w, h };
  return prev;
}

export const sameKeyboard = (a: KeyboardState, b: KeyboardState) =>
  a.open === b.open && a.kb === b.kb && a.vvh === b.vvh && a.top === b.top && a.focused === b.focused;

type EditableLike = { tagName?: string; type?: string; isContentEditable?: boolean; readOnly?: boolean; disabled?: boolean } | null | undefined;

const NOT_TEXT = new Set(["checkbox", "radio", "range", "button", "submit", "reset", "file", "image", "color", "hidden"]);

/** A field that brings up the on-screen keyboard (or the iOS picker, which covers the same room). */
export function isEditable(el: EditableLike): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? "").toUpperCase();
  if (el.disabled) return false;
  if (tag === "TEXTAREA") return !el.readOnly;
  if (tag === "SELECT") return true;
  if (tag === "INPUT") return !el.readOnly && !NOT_TEXT.has((el.type ?? "text").toLowerCase());
  return false;
}

/**
 * How far a scroll box must move so the focused field sits inside the visible part of it (its own box clipped to the
 * visual viewport), with a margin. 0 when it already shows; a field taller than the room lines up its top.
 */
export function revealDelta(field: { top: number; bottom: number }, view: { top: number; bottom: number }, margin = 12): number {
  const top = view.top + margin;
  const bottom = view.bottom - margin;
  if (bottom <= top) return 0;
  if (field.top >= top && field.bottom <= bottom) return 0;
  if (field.bottom - field.top > bottom - top || field.top < top) return Math.round(field.top - top);
  return Math.round(field.bottom - bottom);
}
