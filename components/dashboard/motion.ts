"use client";
/**
 * The analytics dashboard's motion (1080), after the Arix brief: ONE requestAnimationFrame loop per root that
 * writes transform and opacity straight to element.style (no React state per frame), staggered as
 * easeOut(clamp01((t - 0.02 - min(i, 8) * 0.03) / 0.36)). Reduced motion keeps the timing but only cross-fades.
 * 1142: quicker (was 0.1 s + 45 ms apart over 0.7 s, so a full Home kept fading in for about 1.5 s and read as
 * a slow page). Now the last card is settled by about 0.6 s, however many there are.
 * Time-based: it plays at a fixed pace once the root is on screen, never scrubbed to scroll.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

const useIso = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/**
 * R1555: true when the dashboard comes back already played (lib/client/home-motion.ts). Everything under it shows
 * its final state at once on the first render: no entrance, no roll up from zero, no line drawing in. Later changes
 * (a new range, a refresh) still move as before.
 */
export const CalmEnter = createContext(false);
export const useCalm = () => useContext(CalmEnter);

export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const easeOut = (x: number) => 1 - (1 - x) ** 3;
/** Charts draw in with ease-in-out (Round 1, 700ms). */
export const easeInOut = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
export const prefersReduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Progress of the i-th staggered element at time t (seconds since start). */
export const stagger = (t: number, i: number) => easeOut(clamp01((t - 0.02 - Math.min(i, 8) * 0.03) / 0.36));

/**
 * R1487: the longest a card may stay hidden by the entrance. The stagger settles by about 0.62 s; whatever has not
 * finished by this time is shown as it is, so a browser that stops or slows animation frames (a throttled or occluded
 * window, an efficiency mode, a frame loop cut short by an unmount) never leaves a page of blank cards.
 */
export const ENTER_FAILSAFE_MS = 1000;

/**
 * Plays every [data-enter] inside the root, in DOM order, when the root first scrolls into view.
 * Returns `replay()`. Inline styles are cleared at the end so nothing keeps a stacking context.
 * R1487: and at ENTER_FAILSAFE_MS at the latest, and when the root unmounts mid-play.
 */
export function useEnter<T extends HTMLElement>(calm = false) {
  const root = useRef<T>(null);
  const raf = useRef(0);
  const failsafe = useRef(0);
  const playing = useRef<HTMLElement[]>([]);

  /** Every card the entrance touched back to its own styles: shown, in place, its hover transition back. */
  const settle = useCallback(() => {
    cancelAnimationFrame(raf.current);
    clearTimeout(failsafe.current);
    for (const it of playing.current) {
      it.style.opacity = "";
      it.style.transform = "";
      it.style.transition = "";
    }
    playing.current = [];
  }, []);

  const play = useCallback(() => {
    const el = root.current;
    if (!el) return;
    cancelAnimationFrame(raf.current);
    clearTimeout(failsafe.current);
    const items = [...el.querySelectorAll<HTMLElement>("[data-enter]")];
    playing.current = items;
    const reduced = prefersReduced();
    for (const it of items) {
      it.style.animation = "none"; // the CSS fallback reveal (globals.css) stands down once JS runs
      it.style.transition = "none"; // a card's own hover transition (admin-card) would smear every frame
      it.style.opacity = "0";
      if (!reduced) it.style.transform = "translate3d(0,14px,0)";
    }
    el.dispatchEvent(new CustomEvent("pulse:enter"));
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = (now - t0) / 1000;
      let done = true;
      items.forEach((it, i) => {
        const p = stagger(t, i);
        if (p < 1) done = false;
        it.style.opacity = String(p);
        if (!reduced) it.style.transform = p < 1 ? `translate3d(0,${(1 - p) * 14}px,0)` : "";
      });
      if (!done) raf.current = requestAnimationFrame(tick);
      else settle();
    };
    raf.current = requestAnimationFrame(tick);
    failsafe.current = window.setTimeout(settle, ENTER_FAILSAFE_MS);
  }, [settle]);

  // R1555: calm, the CSS reveal stands down before the first paint and nothing is hidden; replay() still plays.
  useIso(() => {
    if (calm) root.current?.setAttribute("data-enter-js", "");
  }, [calm]);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    if (calm) return settle; // a replay cut short by leaving the page still leaves every card shown
    // No observer (very old browsers): no data-enter-js, so the CSS reveal (globals.css) shows the cards; nothing here hides them.
    if (typeof IntersectionObserver === "undefined") return;
    el.setAttribute("data-enter-js", "");
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          io.disconnect();
          play();
        }
      },
      { threshold: 0.05 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      settle();
    };
  }, [play, settle, calm]);

  return { root, replay: play };
}

/**
 * A 0..1 progress driven by its own rAF, for one-off draws (sparklines, bars). Calls `write(p)` every frame;
 * reduced motion jumps straight to 1. `delay` in seconds.
 */
export function drawIn(write: (p: number) => void, { duration = 0.9, delay = 0, ease = easeOut } = {}): () => void {
  if (prefersReduced()) {
    write(1);
    return () => {};
  }
  let id = 0;
  const t0 = performance.now() + delay * 1000;
  const tick = (now: number) => {
    const p = ease(clamp01((now - t0) / (duration * 1000)));
    write(p);
    if (p < 1) id = requestAnimationFrame(tick);
  };
  write(0);
  id = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(id);
}

/**
 * True once the element has been on screen (and stays true). Reduced motion or no IntersectionObserver:
 * true at once, so nothing waits to appear.
 */
export function useSeen<T extends HTMLElement>(threshold = 0.25) {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || prefersReduced() || typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        io.disconnect();
        setSeen(true);
      }
    }, { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);
  return { ref, seen };
}
