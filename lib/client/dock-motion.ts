"use client";
import { DOCK, dockGeometry, dockSmooth, dockSpring, type DockMotion } from "./dock-core";

/**
 * R1620: the dock's settle, one rAF loop that writes through `frame` (CSS variables, never React state). "spring"
 * integrates the contract's spring from the current progress and speed (so a reversal carries on from where it is),
 * "smooth" eases 260ms, "reduced" does not move: it fades the bar out and back in on the end state (120ms in all).
 * Returns a stop; `done` runs only when it lands.
 */
export function runSettle(o: { el?: HTMLElement | null; from: number; to: number; v?: number; motion: DockMotion; frame: (p: number) => void; done: () => void }): () => void {
  if (o.motion === "reduced") {
    if (o.from === o.to || !o.el?.animate) {
      o.frame(o.to);
      o.done();
      return () => {};
    }
    const half = DOCK.fadeMs / 2;
    let stopped = false;
    const out = o.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: half, easing: "linear" });
    let back: Animation | null = null;
    out.onfinish = () => {
      if (stopped) return;
      o.frame(o.to);
      back = o.el!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: half, easing: "linear" });
      back.onfinish = () => !stopped && o.done();
    };
    return () => {
      stopped = true;
      out.cancel();
      back?.cancel();
    };
  }
  if (o.from === o.to) {
    o.frame(o.to);
    o.done();
    return () => {};
  }
  let raf = 0;
  let x = o.from;
  let v = o.v ?? 0;
  let last = 0;
  let start = 0;
  const tick = (now: number) => {
    if (!start) start = now;
    if (o.motion === "smooth") {
      const r = dockSmooth(o.from, o.to, now - start);
      o.frame(r.x);
      if (r.done) return o.done();
    } else {
      const r = dockSpring(x, v, o.to, last ? (now - last) / 1000 : 1 / 60);
      last = now;
      x = r.x;
      v = r.v;
      o.frame(Math.min(1, Math.max(0, x)));
      if (r.done) return o.done();
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}

/**
 * The dock at progress p, written as CSS variables on the bar (globals.css .mtab[data-dock] turns them into the width,
 * the bar's scale and each side item's move, scale and fade). Writes only, nothing measured.
 */
export function dockVars(el: HTMLElement, p: number) {
  const g = dockGeometry(p, 0);
  const st = el.style;
  st.setProperty("--dock-p", Math.min(1, Math.max(0, p)).toFixed(4));
  st.setProperty("--dock-s", g.scale.toFixed(4));
  st.setProperty("--dock-is", g.sideScale.toFixed(4));
  st.setProperty("--dock-io", g.sideOpacity.toFixed(4));
  return g;
}
