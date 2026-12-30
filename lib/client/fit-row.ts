"use client";
import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * R1611: auto layout for a row of pickers (platforms, accounts, filters, tools). A FitRow is always one line, so a
 * long list never pushes the page down. While every item fits with its words it shows them; on a phone, or when the
 * words would not fit, the row goes compact (data-fit="compact"): an item shows only its picture (the platform logo,
 * the profile photo with its platform badge) and its words stay for screen readers. If even that is wider than the
 * screen the row swipes sideways, fades the edge that has more (.edge-fade) and keeps the picked item in view.
 *
 * R1621: a row whose items hold smaller items (Home's platforms, each opening to its profiles) asks for a step in
 * between (`mid`): the platforms keep their names and counts, only the profiles (FIT_SUB) are down to their photos.
 * R1625: a row may name its own steps instead, widest first; each is tried until the row fits.
 *
 * Items opt in with the FIT_* classes below; the row decides from its own width, never from hand-set breakpoints.
 */
export const FIT_ROW = "group/fit edge-fade scrollbar-none -m-1 flex min-w-0 flex-nowrap items-center gap-2 overflow-x-auto p-1";
/** Words that give way to the picture when the row is compact. */
export const FIT_LABEL = "group-data-[fit=compact]/fit:sr-only";
/** The same for an item inside an item: its words also give way in the middle step (`mid`). */
export const FIT_SUB = "group-data-[fit=compact]/fit:sr-only group-data-[fit=mid]/fit:sr-only";
/** Shown only when compact (a short form, a dot). */
export const FIT_ONLY = "hidden group-data-[fit=compact]/fit:inline-flex";
/** An item that becomes a 44px circle around its picture when compact. */
export const FIT_ICON = "group-data-[fit=compact]/fit:min-w-11 group-data-[fit=compact]/fit:justify-center group-data-[fit=compact]/fit:!px-1";
/** Below this viewport width a row of pictures is always compact. */
export const FIT_PHONE = "(max-width: 639.98px)";
const MID = ["mid"] as const;
const NONE: readonly string[] = [];
const PICKED = '[aria-checked="true"],[aria-selected="true"],[aria-pressed="true"],[aria-current="page"]';

/** Pure: compact on a phone (when asked) or whenever the words are wider than the row. */
export const fitCompact = (o: { phone: boolean; onPhone: boolean; need: number; room: number }) => (o.onPhone && o.phone) || o.need > o.room + 1;

/** Pure: which edge has more behind it ("start", "end", "both" or ""). */
export function fadeOf(left: number, scroll: number, client: number) {
  const max = scroll - client;
  const l = left > 2;
  const r = max > 2 && left < max - 2;
  return l && r ? "both" : l ? "start" : r ? "end" : "";
}

/**
 * How wide the row's content is. While its items glide (row-glide.ts) the browser also counts where they are drawn on
 * the way, so then it is worked out from where they were laid out; copies that fade out do not count.
 */
export function rowNeed(el: HTMLElement) {
  if (!el.getAnimations?.({ subtree: true }).length) return el.scrollWidth;
  const kids = Array.from(el.children).filter((k): k is HTMLElement => k instanceof HTMLElement && k.offsetWidth > 0 && getComputedStyle(k).position !== "absolute");
  if (!kids.length) return el.scrollWidth;
  const box = getComputedStyle(el);
  const last = kids[kids.length - 1]!;
  return Math.max(el.clientWidth, last.offsetLeft + last.offsetWidth - kids[0]!.offsetLeft + parseFloat(box.paddingLeft) + parseFloat(box.paddingRight));
}

/**
 * `active`: what is picked (the picked item is scrolled into view when it changes). `key`: what changes the items
 * (their number, their words), so the row measures again. `onPhone` false: a tool row that keeps its words on a phone
 * while they fit. `mid`: try the middle step (or the steps named here, a constant list) before pictures only. `follow` false: a tool row that always starts at its first tool (nothing in it is "the pick").
 */
export function useFitRow<T extends HTMLElement>(active: unknown, key: unknown = active, onPhone = true, follow = true, mid: boolean | readonly string[] = false) {
  const ref = useRef<T>(null);
  const steps = mid === true ? MID : mid || NONE;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const phone = typeof window.matchMedia === "function" ? window.matchMedia(FIT_PHONE) : null;
    const fade = () => {
      const v = fadeOf(el.scrollLeft, rowNeed(el), el.clientWidth);
      if (v) el.dataset.fade = v;
      else delete el.dataset.fade;
    };
    const fit = () => {
      // Measured with the words on, in the same task, so the row never paints the wrong way first.
      delete el.dataset.fit;
      const tight = () => fitCompact({ phone: !!phone?.matches, onPhone, need: rowNeed(el), room: el.clientWidth });
      for (const step of [...steps, "compact"]) {
        if (!tight()) break;
        el.dataset.fit = step;
      }
      fade();
    };
    fit();
    el.addEventListener("scroll", fade, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    ro?.observe(el);
    phone?.addEventListener?.("change", fit);
    void document.fonts?.ready.then(fit);
    return () => {
      el.removeEventListener("scroll", fade);
      ro?.disconnect();
      phone?.removeEventListener?.("change", fit);
    };
  }, [key, onPhone, steps]);
  useEffect(() => {
    const el = ref.current;
    const on = follow ? el?.querySelector<HTMLElement>(PICKED) : null;
    if (!el || !on || el.scrollWidth <= el.clientWidth) return;
    // Only the row scrolls, never the page (scrollIntoView would also move the window on iOS).
    const want = on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: Math.max(0, want), behavior: reduce ? "auto" : "smooth" });
  }, [active, key, follow]);
  return ref;
}
