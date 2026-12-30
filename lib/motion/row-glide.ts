"use client";
import { DUR, cssEase } from "./tokens";
import { reduced } from "./prefs";

/**
 * R1618 (user, 12-29: "while selecting the platforms on Home there is no motion, the profiles just come in directly"):
 * a picker row that rearranges instead of jumping. Small rows only (platform logos and profile photos), so it runs on
 * phones too and needs no GSAP: the Web Animations API, transform, opacity and clip-path only.
 *
 *   1. `glideCapture(row)` in the click handler, before the pick changes (the DOM still holds the old row).
 *   2. `glidePlay(row, snap)` in a layout effect once the new row is in the DOM.
 *
 * Items opt in with `data-glide="<stable id>"`. The same id before and after is the same item, even when React made a
 * new element for it (a platform logo that opened into its capsule): it glides from where it was to where it is now.
 * `data-glide-open` on an item that grew (the capsule) also unfolds it from its old width with a clip. A new item fades
 * in, a little after the movers set off and one after another; `data-glide-exit` items that left fade out where they
 * were (a ghost copy, removed when it is done), so a closing capsule does not blink away. Reduced motion: nothing moves.
 * R1625: an item that is in the page but folded away (no width) counts as not there, before and after.
 */
export const GLIDE_ATTR = "data-glide";
const SEL = `[${GLIDE_ATTR}]`;
const MAX = 80;

type Item = { left: number; top: number; width: number; height: number; ghost: HTMLElement | null; x: number; y: number };
/** `at`: when it was taken. A pick that never landed (the same pick again) must not animate a later, unrelated change. */
export type GlideSnap = { items: Map<string, Item>; at: number } | null;
const FRESH_MS = 2000;

const live = new WeakMap<Element, Animation[]>();
const own = (el: Element, a: Animation) => live.set(el, [...(live.get(el) ?? []), a]);
const stop = (el: Element) => {
  live.get(el)?.forEach((a) => a.cancel());
  live.delete(el);
};

function canAnimate(row: HTMLElement | null): row is HTMLElement {
  return !!row && typeof row.animate === "function" && !reduced();
}

/** Where every item sits now (as it is seen, mid-glide included). Null means "do not animate". */
export function glideCapture(row: HTMLElement | null): GlideSnap {
  if (!canAnimate(row)) return null;
  const els = Array.from(row.querySelectorAll<HTMLElement>(SEL));
  if (!els.length || els.length > MAX) return null;
  const box = row.getBoundingClientRect();
  const items = new Map<string, Item>();
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    const exit = el.hasAttribute("data-glide-exit");
    items.set(el.getAttribute(GLIDE_ATTR) ?? "", {
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      ghost: exit ? (el.cloneNode(true) as HTMLElement) : null,
      // Inside the row's content box (it scrolls), so a ghost lands exactly where the item was.
      x: r.left - box.left + row.scrollLeft,
      y: r.top - box.top + row.scrollTop,
    });
  }
  return { items, at: Date.now() };
}

/** Glide the items that stayed, unfold the ones that grew, fade the new ones in and the departed ones out. */
export function glidePlay(row: HTMLElement | null, snap: GlideSnap): void {
  if (!canAnimate(row) || !snap || Date.now() - snap.at > FRESH_MS) return;
  const els = Array.from(row.querySelectorAll<HTMLElement>(SEL));
  els.forEach(stop);
  const move = { duration: DUR.nav, easing: cssEase("smooth") };
  const seen = new Set<string>();
  let fresh = 0;
  for (const el of els) {
    const id = el.getAttribute(GLIDE_ATTR) ?? "";
    const was = snap.items.get(id);
    const now = el.getBoundingClientRect();
    if (!now.width) continue;
    seen.add(id);
    if (!was) {
      // A nested new item (a photo inside a capsule) waits for its capsule to start opening.
      const delay = Math.min(60 + fresh++ * 35, 260);
      own(el, el.animate([{ opacity: 0, transform: "translateX(-6px) scale(.9)" }, { opacity: 1, transform: "none" }], { duration: DUR.nav, easing: cssEase("out"), delay, fill: "backwards" }));
      continue;
    }
    const dx = was.left - now.left;
    const dy = was.top - now.top;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) own(el, el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], move));
    if (el.hasAttribute("data-glide-open") && now.width > was.width + 1) {
      const cut = Math.max(0, now.width - was.width);
      own(el, el.animate([{ clipPath: `inset(0 ${cut}px 0 0 round 999px)` }, { clipPath: "inset(0 0 0 0 round 999px)" }], move));
    }
  }
  // What left fades out in its old place, as a copy that cannot be focused, clicked or read out.
  for (const [id, it] of snap.items) {
    if (seen.has(id) || !it.ghost) continue;
    const g = it.ghost;
    for (const n of Array.from(g.attributes)) if (n.name.startsWith("data-")) g.removeAttribute(n.name);
    g.setAttribute("aria-hidden", "true");
    g.setAttribute("inert", "");
    g.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
    Object.assign(g.style, { position: "absolute", left: `${it.x}px`, top: `${it.y}px`, width: `${it.width}px`, height: `${it.height}px`, margin: "0", pointerEvents: "none", zIndex: "-1" });
    // The row holds its ghosts: positioned for them, and its own stacking layer so they sit under the items gliding over.
    if (getComputedStyle(row).position === "static") row.style.position = "relative";
    row.style.isolation = "isolate";
    row.appendChild(g);
    const a = g.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(.9)" }], { duration: DUR.menuExit, easing: cssEase("in"), fill: "forwards" });
    const gone = () => g.remove();
    a.onfinish = gone;
    a.oncancel = gone;
  }
}
