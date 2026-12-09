"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

/**
 * R1429: a card that floats at the bottom of the screen (NavIntro, DeviceHint) never covers something the person
 * needs to press or read. The geometry is pure (rectangles in, a lift out) so it runs without a browser; the DOM part
 * only collects rectangles.
 */
export type Box = { top: number; right: number; bottom: number; left: number };

/** Space kept between the card and anything under or next to it. */
export const GAP = 8;
/** Re-checks while a card is open come at most this often. */
export const CHECK_EVERY = 1000;

const PRESSABLE = [
  "a[href]",
  "button",
  'input:not([type="hidden"])',
  "select",
  "textarea",
  "summary",
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="menuitem"]',
  // Not pressable, but written for the person to read next to the controls (the inbox editor note).
  '[role="note"]',
  '[role="alert"]',
].join(",");
const BAR_ROLE = '[role="region"],[role="toolbar"],nav';

const across = (a: Box, b: Box, gap: number) => a.right > b.left - gap && a.left < b.right + gap;

/**
 * How far up (px) a bottom-anchored card at `home` has to move so no blocker is under it, keeping its top at or
 * below `ceiling`. 0 = it fits where it is; null = no clear spot, so the card should not show (or should go).
 * The lowest clear spot is either home or just above one of the blockers, so only those are tried, lowest first.
 */
export function clearLift(home: Box, blockers: readonly Box[], ceiling: number, gap = GAP): number | null {
  const near = blockers.filter((b) => across(home, b, gap) && b.bottom > b.top);
  const tries = [0, ...near.map((b) => home.bottom - (b.top - gap))].filter((l) => l >= 0).sort((a, b) => a - b);
  for (const l of tries) {
    const top = home.top - l;
    const bottom = home.bottom - l;
    if (top < ceiling) return null;
    if (!near.some((b) => b.top < bottom + gap && b.bottom > top - gap)) return l;
  }
  return null;
}

/**
 * A bar that stays on screen at the bottom: the bulk planner's booking bar, "Post actions", "Selected posts", the
 * phone tab bar. Found by what it already is: sticky (or fixed with a region, toolbar or nav role), in the lower half
 * of the screen, and no taller than a third of it.
 */
export function bottomBar(box: Box, position: string, barRole: boolean, viewHeight: number): boolean {
  if (position !== "sticky" && !(position === "fixed" && barRole)) return false;
  return box.bottom > viewHeight / 2 && box.bottom - box.top <= viewHeight / 3;
}

/** The card may rise, but stays in the lower half of the screen. */
export const ceilingFor = (viewHeight: number) => Math.round(viewHeight / 2);

/** Inline style that lifts a card `rise` px above its usual `base` bottom offset. `bottom`, not a transform, so the card's own entry motion is left alone. */
export const raise = (base: string, rise: number) => (rise > 0 ? { bottom: `calc(${base} + ${rise}px)` } : undefined);

const box = (r: DOMRect): Box => ({ top: r.top, right: r.right, bottom: r.bottom, left: r.left });

/**
 * What on the page the card must keep clear of: visible controls and notes, and whole bottom bars. Anything inside
 * another floating layer (toasts, Pip, popups) is left out, so floating pieces never chase each other.
 */
export function blockersFor(card: Element): Box[] {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const out: Box[] = [];
  const bars = new Set<Element>();
  const layers = new Map<Element, { el: Element; position: string } | null>();
  const layerOf = (el: Element | null): { el: Element; position: string } | null => {
    if (!el || el === document.body || el === document.documentElement) return null;
    const known = layers.get(el);
    if (known !== undefined) return known;
    const position = getComputedStyle(el).position;
    const found = position === "fixed" || position === "sticky" ? { el, position } : layerOf(el.parentElement);
    layers.set(el, found);
    return found;
  };
  for (const el of document.querySelectorAll(PRESSABLE)) {
    if (card.contains(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
    if (el.closest('[inert],[aria-hidden="true"]')) continue;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const layer = layerOf(el);
    if (layer && !card.contains(layer.el) && !layer.el.contains(card)) {
      const lr = layer.el.getBoundingClientRect();
      if (bottomBar(box(lr), layer.position, layer.el.matches(BAR_ROLE), vh)) {
        if (!bars.has(layer.el)) {
          bars.add(layer.el);
          out.push(box(lr));
        }
        continue;
      }
      if (layer.position === "fixed") continue;
    }
    out.push(box(r));
  }
  return out;
}

/**
 * Placement for one bottom-anchored card. `probe(done)` renders the card hidden for one frame (render it while
 * `probing`, with `visibility: hidden`), measures where it would land and calls done(rise), null when every spot is
 * covered. While `open`, DOM changes, scroll and resize re-check it at most once a second: the card rises above what
 * arrived under it, or `onCovered` runs when nothing is clear. Nothing is observed while the card is closed.
 */
export function useClearSpot(card: RefObject<HTMLElement | null>, open: boolean, onCovered: () => void) {
  const [probing, setProbing] = useState(false);
  const [rise, setRise] = useState(0);
  const now = useRef(0);
  now.current = rise;
  const pending = useRef<((rise: number | null) => void) | null>(null);
  const covered = useRef(onCovered);
  covered.current = onCovered;

  const measure = useCallback(() => {
    const el = card.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const home = { top: r.top + now.current, bottom: r.bottom + now.current, left: r.left, right: r.right };
    return clearLift(home, blockersFor(el), ceilingFor(window.innerHeight));
  }, [card]);

  const probe = useCallback((done: (rise: number | null) => void) => {
    pending.current = done;
    setProbing(true);
  }, []);

  useLayoutEffect(() => {
    if (!probing) return;
    const done = pending.current;
    pending.current = null;
    const r = measure();
    setProbing(false);
    if (r !== null) setRise(r);
    done?.(r);
  }, [probing, measure]);

  useEffect(() => {
    if (!open) return;
    // The probe has just checked; the first re-check waits the full second, while the card is still moving in.
    let last = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      timer = undefined;
      last = Date.now();
      const r = measure();
      if (r === null) covered.current();
      else if (r !== now.current) setRise(r);
    };
    const soon = () => {
      if (timer === undefined) timer = setTimeout(check, Math.max(0, CHECK_EVERY - (Date.now() - last)));
    };
    const watch = new MutationObserver(soon);
    watch.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("scroll", soon, { capture: true, passive: true });
    window.addEventListener("resize", soon, { passive: true });
    return () => {
      watch.disconnect();
      window.removeEventListener("scroll", soon, { capture: true });
      window.removeEventListener("resize", soon);
      clearTimeout(timer);
    };
  }, [open, measure]);

  return { probing, probe, rise };
}
