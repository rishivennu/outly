"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import type Lenis from "lenis";
import { whenSettled } from "@/lib/client/when-idle";
import { SMOOTH, smoothEase } from "@/lib/motion/tokens";
import { clearSmoothEngine, scrollPageTo, setSmoothEngine } from "@/lib/motion/smooth";
import { wheelDelta } from "@/lib/motion/scroll-control";

let lenis: Lenis | null = null;
let popped = false; // back/forward: let the browser restore the old position

/** The running Lenis instance, or null (reduced motion, touch, not loaded yet). PageScrollbar drags through it. */
export const getLenis = () => lenis;

const waiting = new Set<(l: Lenis) => void>();

const LET_GO = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
/**
 * 1137: arriving on /#section from another page, the browser jumps to the section once, then the sections above it
 * finish laying out (the scroll scenes add their pin spacing) and push it a screen or more down. Keep it in place
 * while the page settles (up to 2.5 s), and let go the moment the visitor scrolls or taps themselves.
 * R1637: the browser's own place keeping is off meanwhile. It follows a line inside the section, and when that line moved
 * as it came in, the browser scrolled the page 32px past the section on phones.
 */
function holdAnchor(id: string) {
  let el: HTMLElement | null = null;
  try {
    el = document.getElementById(decodeURIComponent(id));
  } catch {
    return;
  }
  if (!el || typeof ResizeObserver === "undefined") return;
  const target = el;
  const page = document.documentElement;
  let done = false;
  const align = () => {
    if (done) return;
    const off = target.getBoundingClientRect().top - (parseFloat(getComputedStyle(target).scrollMarginTop) || 0);
    if (Math.abs(off) < 2) return;
    scrollPageTo(window.scrollY + off, true); // Lenis or native: a jump, never a glide
  };
  const ro = new ResizeObserver(align);
  const quit = () => {
    done = true;
    page.style.overflowAnchor = "";
    ro.disconnect();
    window.clearTimeout(timer);
    for (const e of LET_GO) window.removeEventListener(e, quit);
  };
  const timer = window.setTimeout(quit, 2500);
  for (const e of LET_GO) window.addEventListener(e, quit, { passive: true });
  page.style.overflowAnchor = "none";
  ro.observe(document.body);
  requestAnimationFrame(align);
  return quit;
}
/** Run `cb` with the Lenis instance as soon as it exists (now, or once the lazy import lands). Returns a cancel. */
export function whenLenis(cb: (l: Lenis) => void): () => void {
  if (lenis) {
    cb(lenis);
    return () => {};
  }
  waiting.add(cb);
  return () => waiting.delete(cb);
}

/**
 * The one smooth scroll for every page: landing, blog, studio and admin (mounted once in the root layout, so it
 * survives client navigation and is destroyed only on unmount). R1262: GSAP ScrollSmoother is gone; it left the native
 * scroll position native, so a hard flick jumped 2000+ px at once and the reveals fired in a burst. Lenis owns the
 * wheel instead, glides on SMOOTH (expo.out) and caps the speed (lib/motion/scroll-control.ts: per-event delta and how
 * far the target may run ahead). Only wheel events are shaped; keyboard, the scrollbar and find-in-page stay native.
 * Loaded after hydration so it never delays first paint. Reduced motion: no Lenis at all, plain native scroll.
 * Touch screens and the phone PWA (pointer: coarse): no Lenis either, their native momentum scroll is already fluid.
 * In-page anchor links glide to their section (anchors: true, honouring scroll-margin-top).
 * Panels that scroll on their own (sidebars, chat, dialogs, tables) keep native scroll: they are
 * marked data-lenis-prevent, and allowNestedScroll covers any we missed. While a dialog locks the
 * page (Radix sets data-scroll-locked on body) Lenis pauses so the page behind cannot drift. The phone menu sheet
 * covers the screen and is data-lenis-prevent, so wheel over it never reaches the page.
 * `lazy` (a visit that starts in the studio): Lenis waits until the page has loaded and the browser is idle, so it
 * never competes with the dashboard's first paint and hydration.
 */
export function SmoothScroll({ lazy = false }: { lazy?: boolean }) {
  const path = usePathname();

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (window.matchMedia("(pointer: coarse)").matches) return;
    let stop = () => {};
    let cancelled = false;
    let loading = false;
    const load = () => {
      if (cancelled || lenis || loading) return;
      loading = true;
      void import("lenis").then(({ default: L }) => {
        loading = false;
        if (cancelled || lenis) return;
        const l: Lenis = new L({
          duration: SMOOTH.duration,
          easing: smoothEase,
          wheelMultiplier: SMOOTH.wheel,
          anchors: true,
          autoRaf: true,
          allowNestedScroll: true,
          virtualScroll: (data) => {
            if (data.event.type.includes("wheel")) data.deltaY = wheelDelta(data.deltaY, l.targetScroll - l.animatedScroll, window.innerHeight);
            return true;
          },
        });
        lenis = l;
        setSmoothEngine({
          kind: "lenis",
          to: (y, now) => {
            // R1637: Lenis learns a new page height 250 ms late and would stop a jump at the old end of the page.
            if (now && y > l.limit) l.resize();
            l.scrollTo(y, { immediate: !!now, force: true });
          },
        });
        waiting.forEach((cb) => cb(l));
        waiting.clear();
        document.documentElement.classList.add("lenis");
        const body = document.body;
        const sync = () => (body.hasAttribute("data-scroll-locked") ? l.stop() : l.start());
        const onPop = () => (popped = true);
        window.addEventListener("popstate", onPop);
        const mo = new MutationObserver(sync);
        mo.observe(body, { attributes: true, attributeFilter: ["data-scroll-locked"] });
        sync(); // a dialog may already be open when Lenis lands
        stop = () => {
          mo.disconnect();
          window.removeEventListener("popstate", onPop);
          l.destroy();
          lenis = null;
          clearSmoothEngine("lenis");
          document.documentElement.classList.remove("lenis");
          stop = () => {};
        };
      }, () => void (loading = false));
    };
    const unwait = lazy ? whenSettled(() => void load()) : (void load(), () => {});
    return () => {
      cancelled = true;
      unwait();
      stop();
    };
  }, []);

  // A new page starts at the top (or its #anchor) instead of finishing the previous page's glide.
  useEffect(() => {
    if (popped) return void (popped = false);
    if (location.hash) return holdAnchor(location.hash.slice(1));
    if (!lenis) return;
    lenis.scrollTo(0, { immediate: true, force: true });
  }, [path]);

  // The same Lenis carries over to the new page (back/forward too): re-measure its height once the page has painted.
  useEffect(() => {
    const l = lenis;
    if (!l) return;
    const f = requestAnimationFrame(() => l.resize());
    return () => cancelAnimationFrame(f);
  }, [path]);

  return null;
}
