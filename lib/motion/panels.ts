import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { scrollPageTo } from "./smooth";

gsap.registerPlugin(ScrollTrigger);
// 1183: the stack runs on phones too. Their address bar grows and shrinks the window as the page scrolls; re-measuring
// every pin on each of those would make them jump, so only a real resize (the width changing) re-measures.
ScrollTrigger.config({ ignoreMobileResize: true });

/**
 * 1181: pinned panels with overscroll, the GSAP demo the user asked for on the landing page (11-17,
 * demos.gsap.com/demo/pinned-panels-with-overscroll). Each panel is a full-screen sheet. When its bottom reaches the
 * bottom of the screen it stays put (pinned without spacing) while the next sheet slides up over it, and it sinks
 * away underneath: scale 1 to 0.7 and opacity 1 to 0.5 over the first 90% of that slide, then out to 0. Scrubbed,
 * so it is the scroll position itself (Lenis already smooths it, R1262), exactly as in the demo.
 *
 * A panel taller than the screen is simply read to its end first (the demo's "overscroll": its content scrolls on
 * before the next sheet comes in). It sinks around the middle of what is on screen, not its own middle far above.
 *
 * A hold (How it works, Demo) keeps a panel on screen for `hold` screens before the next sheet starts: the demo's fake
 * scroll ratio, done with bottom margin, so the panel can play its steps first. `onHold` gets that progress (0..1).
 *
 * Flow panels (data-panel="flow": a section with its own pinned header) slide over the panel before them like any
 * other sheet but are never pinned themselves, since ScrollTrigger cannot nest pins. The last panel is never pinned
 * (nothing comes after it), as in the demo.
 *
 * 1183: phones get the stack as well (it used to be 768px and up). The hold's room is set in px from the same
 * innerHeight the pin's end uses (a phone's 100vh is the tall viewport, taller than innerHeight while the address bar
 * shows), and again before every refresh. `bind` hands the hold's owner the scroll position of a given hold progress
 * (the horizontal galleries use it to bring a focused card into view).
 *
 * R1371: each pinned sheet's pin-spacer comes from the server (`.lp-spacer`, the landing page's Panel) and is handed to
 * GSAP as `pinSpacer`. Without it GSAP made its own and moved the sheet into it, and back out and in again on every
 * refresh (fonts, images, Lenis landing). A moved node restarts its CSS animations: the hero's entrance replayed and
 * its buttons blinked out about 5 s after load (12-04 audit: 3 moves, CTA opacity 1, 0, 1), and a focused element in
 * a sheet lost focus. With the spacer already in place GSAP only styles it, and nothing is ever moved.
 *
 * R1637: building the stack froze the page for a second or more on phones. GSAP copies 21 computed styles from each sheet
 * to its spacer one at a time (read, write, read...), and every write restyled the whole sheet again. So the spacers get
 * those values first, all together (SPACER_START): GSAP then writes what is already there and nothing restyles. A value
 * that ever differs is simply overwritten by GSAP, as before. The same goes for the order below: read, then write.
 * One step for all of it also means the browser no longer holds the visitor's place by itself while room is added above
 * them (arriving at /#pricing, or scrolling far down before the page is ready), so keepPlace does.
 */
export const SPACER_CLASS = "lp-spacer";
const spacerOf = (p: HTMLElement) => (p.parentElement?.classList.contains(SPACER_CLASS) ? p.parentElement : null);

/** What GSAP copies onto a pinned sheet's spacer (all but the hold's bottom margin), as computed on `.lp-panel[data-sheet]`. */
const SPACER_START: Partial<CSSStyleDeclaration> = {
  display: "flex", left: "0px", top: "0px", bottom: "0px", right: "0px", marginTop: "0px", marginRight: "0px", marginLeft: "0px",
  flexShrink: "1", float: "none", zIndex: "1", order: "0", justifySelf: "auto", alignSelf: "auto", placeSelf: "auto",
  gridColumnStart: "auto", gridColumnEnd: "auto", gridRowStart: "auto", gridRowEnd: "auto", gridArea: "auto",
};

/** Remember where the sheet in the middle of the screen sits; the returned call puts it back there. At the top: nothing. */
function keepPlace(panels: HTMLElement[]): () => void {
  if (window.scrollY <= 0) return () => {};
  const top = (p: HTMLElement) => (spacerOf(p) ?? p).getBoundingClientRect().top;
  const mid = innerHeight / 2;
  const here = panels.filter((p) => top(p) <= mid).pop();
  if (!here) return () => {};
  const was = top(here);
  return () => {
    const off = top(here) - was;
    if (Math.abs(off) >= 1) scrollPageTo(window.scrollY + off, true);
  };
}

export type PanelHold = {
  screens: number;
  onHold?: (p: number, active: boolean) => void;
  bind?: (toScroll: (p: number) => number) => void;
};

export function stackPanels(panels: HTMLElement[], holds = new Map<HTMLElement, PanelHold>()): () => void {
  const made: ScrollTrigger[] = [];
  // Sheet styling first (globals.css .lp-panel[data-sheet]: full-screen, opaque, rounded top), so every pin measures the
  // final layout. Attributes on the panels themselves: a pin wraps each one in a pin-spacer, breaking sibling selectors.
  const root = panels[0] && (spacerOf(panels[0]) ?? panels[0]).parentElement;
  const pinned = panels.slice(0, -1).filter((p) => p.dataset.panel !== "flow");
  // The next sheet waits this long. The window height is read once, before any write: after one, reading it makes the
  // browser lay the whole page out again.
  const space = () => {
    const vh = innerHeight;
    for (const p of pinned) {
      const k = holds.get(p)?.screens ?? 0;
      if (k) p.style.marginBottom = `${Math.round(k * vh)}px`;
    }
  };
  const back = keepPlace(panels);
  space();
  const spacers = pinned.map(spacerOf).filter((s): s is HTMLElement => s !== null);
  for (const s of spacers) Object.assign(s.style, SPACER_START);
  root?.setAttribute("data-stack", "");
  panels.forEach((p, i) => p.setAttribute("data-sheet", i ? "next" : "first"));
  back();
  for (const panel of pinned) {
    const hold = holds.get(panel);
    const k = hold?.screens ?? 0;
    const sink = () => gsap.set(panel, { transformOrigin: `50% ${Math.max(panel.offsetHeight - innerHeight / 2, 0)}px` });
    const tl = gsap.timeline({
      scrollTrigger: {
        trigger: panel,
        start: "bottom bottom",
        end: () => `+=${Math.round(innerHeight * (1 + k))}`,
        pin: true,
        pinSpacing: false,
        pinSpacer: spacerOf(panel) ?? undefined,
        scrub: true,
        invalidateOnRefresh: true,
        onRefresh: sink,
        onUpdate: hold?.onHold ? (st) => hold.onHold?.(Math.min(1, (st.progress * (1 + k)) / k), st.isActive) : undefined,
        onToggle: hold?.onHold ? (st) => hold.onHold?.(Math.min(1, (st.progress * (1 + k)) / k), st.isActive) : undefined,
      },
    });
    if (k) tl.to({}, { duration: k }); // the hold: the panel stays whole while its steps play
    tl.fromTo(panel, { scale: 1, opacity: 1 }, { scale: 0.7, opacity: 0.5, duration: 0.9, ease: "power1.out" })
      .to(panel, { opacity: 0, duration: 0.1, ease: "power1.out" });
    sink();
    const st = tl.scrollTrigger;
    if (st) {
      made.push(st);
      if (k) hold?.bind?.((p) => st.start + p * (st.end - st.start) * (k / (1 + k)));
    }
  }
  ScrollTrigger.addEventListener("refreshInit", space);
  return () => {
    ScrollTrigger.removeEventListener("refreshInit", space);
    made.forEach((st) => st.kill(true));
    for (const s of spacers) for (const prop of Object.keys(SPACER_START)) s.style[prop as "display"] = "";
    for (const p of pinned) {
      p.style.marginBottom = "";
      gsap.set(p, { clearProps: "transform,opacity,transformOrigin" });
    }
    root?.removeAttribute("data-stack");
    panels.forEach((p) => p.removeAttribute("data-sheet"));
  };
}
