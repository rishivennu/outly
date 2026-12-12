import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

gsap.registerPlugin(ScrollTrigger);

/**
 * R1397 (user 12-05): stacking cards for the landing page's phone sections whose cards had no scroll motion of their
 * own (Why Outlly, How it works, Growth engine). Each card sticks under the header, a little lower than the one
 * before, and the next one slides up over it, so the section reads as a pile being dealt. The page's own vertical
 * scroll does it (CSS position: sticky, no swipe and no scroll hijack); the page only grows by the room below.
 *
 * When a card lands, the one it covers eases back (a touch smaller, a touch darker): time-based at the section pace,
 * played forward on the way down and back on the way up, never scrubbed (1119).
 *
 * The landing sheets pin when their bottom reaches the bottom of the screen (lib/motion/panels.ts), and a pinned sheet
 * no longer scrolls its cards. So when the list sits in a pinned sheet it gets just enough room at its end for the last
 * card to land before the pin starts; the next sheet then slides up over the pile like one more card. Measured with
 * offsets (transforms do not count) and again before every ScrollTrigger refresh.
 *
 * Nothing stacks unless the cards are one column and every covered card fits on screen under its sticky line, so no
 * card is ever cut off. Reduced motion never gets here (ScrollScenes runs under MOTION_OK); everything is undone on kill.
 */
export const STACK_STEP = 12; // px each card sits below the one before it
const GAP = 12; // px between the header and the first card

export type CardStack = {
  /** Create the covered-card tweens. Call after the panel stack, so every start counts the pins before it. */
  arm: (o: { duration: number; ease: string }) => void;
  kill: () => void;
};

/**
 * el's top in the page through the offsetParent chain: layout only, so no transform counts (scene 7's entrance moves
 * and scales the list, a pinned sheet sinks). Read during a ScrollTrigger refresh, when every pin is back in the flow.
 */
function pageTop(el: HTMLElement): number {
  let y = 0;
  for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) y += e.offsetTop;
  return y;
}

// What eases back when a card is covered: the card itself, or its inner card when the reveal engine tweens the item
// (a staggered child: its entrance clears transform when it ends, which would drop the scale).
const face = (el: HTMLElement) => (el.parentElement?.matches("[data-stagger]") && el.firstElementChild instanceof HTMLElement ? el.firstElementChild : el);

const headerBottom = () => {
  const h = document.querySelector<HTMLElement>("header");
  return h ? Math.max(0, Math.round(h.getBoundingClientRect().bottom)) : 0;
};

/**
 * Stack `items` (the direct children of `list`, in order). `sheet` is the pinned landing sheet the list sits in, or null
 * when its sheet never pins. Returns null (and changes nothing) when the cards are not one column or do not fit.
 */
export function stackCards(list: HTMLElement, items: HTMLElement[], sheet: HTMLElement | null): CardStack | null {
  const n = items.length;
  if (n < 2) return null;
  const left = items[0].offsetLeft;
  if (items.some((el) => Math.abs(el.offsetLeft - left) > 1)) return null; // not one column
  const top = headerBottom() + GAP;
  const line = (i: number) => top + i * STACK_STEP;
  // every covered card must fit between its sticky line and the bottom of the screen
  if (items.slice(0, -1).some((el, i) => el.offsetHeight > innerHeight - line(i) - 8)) return null;

  list.setAttribute("data-stk", "");
  items.forEach((el, i) => {
    el.setAttribute("data-stk-card", "");
    el.style.position = "sticky";
    el.style.top = `${line(i)}px`;
    el.style.transition = "none"; // a card's own hover transition on transform would lag the covered-card tween
  });

  // Room at the end of the list so the last card lands before a pinned sheet stops scrolling.
  let given = 0; // the room set last time, px (0: none)
  const room = () => {
    list.style.paddingBottom = "";
    if (!sheet) return;
    const base = parseFloat(getComputedStyle(list).paddingBottom) || 0;
    // Measured to the bottom of the sheet's content, not the sheet's own height: a pin sets the sheet's height inline
    // (GSAP keeps the last refresh's), so the sheet would still count the room given before.
    let end = 0;
    for (const c of Array.from(sheet.children)) {
      if (c instanceof HTMLElement) end = Math.max(end, pageTop(c) + c.offsetHeight + (parseFloat(getComputedStyle(c).marginBottom) || 0));
    }
    const after = end - (pageTop(list) + list.offsetHeight);
    // the last card's bottom sits `after + base` above the sheet's bottom; it must land by the time that reaches the screen's
    const need = innerHeight - line(n - 1) - items[n - 1].offsetHeight - after - base;
    const want = need > 0 ? Math.ceil(base + need) : 0;
    // R1466: the same layout can measure a pixel apart from one refresh to the next (the sheets have fractional heights
    // and offsets round), and every 1px flip resized the page, which asked for another refresh: an endless re-measure
    // on phones. So a new room within 2px of the one given keeps the one given.
    if (!(given && want && Math.abs(want - given) <= 2)) given = want;
    if (given) list.style.paddingBottom = `${given}px`;
  };
  room();
  ScrollTrigger.addEventListener("refreshInit", room);

  const made: ScrollTrigger[] = [];
  const tweens: gsap.core.Tween[] = [];
  // Where card i sits in the list (its natural, unstuck place).
  const at = (i: number) => {
    const cs = getComputedStyle(list);
    const gap = parseFloat(cs.rowGap) || 0;
    let y = parseFloat(cs.paddingTop) || 0;
    for (let j = 0; j < i; j++) y += items[j].offsetHeight + gap;
    return y;
  };

  return {
    arm: ({ duration, ease }) => {
      for (let i = 1; i < n; i++) {
        const tw = gsap.to(face(items[i - 1]), { scale: 0.94, filter: "brightness(0.72)", transformOrigin: "50% 0%", duration, ease, paused: true });
        tweens.push(tw);
        // card i lands when its natural top meets its sticky line
        made.push(ScrollTrigger.create({ trigger: list, start: () => Math.round(pageTop(list) + at(i) - line(i)), animation: tw, toggleActions: "play none none reverse", invalidateOnRefresh: true }));
      }
    },
    kill: () => {
      ScrollTrigger.removeEventListener("refreshInit", room);
      made.forEach((st) => st.kill());
      tweens.forEach((tw) => tw.revert());
      for (const el of items) {
        el.removeAttribute("data-stk-card");
        for (const prop of ["position", "top", "transition"]) el.style.removeProperty(prop);
      }
      list.removeAttribute("data-stk");
      list.style.removeProperty("padding-bottom");
    },
  };
}
