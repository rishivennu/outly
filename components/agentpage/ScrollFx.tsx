"use client";
/**
 * R1450: the scroll choreography of the Outlly Agent page (user 12-10: "gsap scrolling animations for each section and
 * cards that make more engagement"). Every block under the hero carries data-fx="<kind>". When its top reaches 86% of
 * the screen (a ScrollTrigger, once) its parts arrive on GSAP's own clock, in reading order: the line from the section
 * before draws down, the numbered tag wipes on, the headline's words rise out of their masks one after another (the
 * idea of Charcoal UI's Text Reveal, through a mask instead of a blur), then the cards, each section in its own way.
 *
 * Rules (lib/motion/tokens.ts, tests/round-1119-motion.test.ts):
 * - Time-based. Scroll starts an entrance, it never scrubs one, and nothing pins.
 * - Only opacity, transform and clip-path move, and every inline style is cleared when its piece lands.
 * - No overshoot: expo.out (the token ease) and power3.out only.
 * - Phones and low-power devices get a short lift and fade, no masks. Reduced motion gets no entrances at all.
 * - Nothing framer-motion moves is touched (the demo's previews, the level panel, the comment list, the tab pills,
 *   the stepper ring): only their containers and neighbours.
 * - A block is hidden only while this runs. CSS holds it under html.js until the page carries data-fx-on (set here in
 *   the same frame the blocks still to come are hidden), with a failsafe, so without JS everything is simply there.
 *   When content above a block changes height the triggers are measured again, and when scrolling stops any block
 *   already on screen and still waiting plays at once.
 * A fine pointer also carries a faint lime light across the card under it (colour only, nothing moves).
 */
import { useRef } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import { MOTION_OK, simple } from "@/lib/motion/prefs";
import { GSAP_EASE, STAGGER_CAP } from "@/lib/motion/tokens";
import s from "./agent.module.css";

gsap.registerPlugin(ScrollTrigger, useGSAP);

/** Every value a block may carry in data-fx. */
export const FX_KINDS = ["head", "rail", "demo", "engage", "control", "stack", "memory", "hub", "cases", "faq", "final"] as const;
export type FxKind = (typeof FX_KINDS)[number];

const OUT = GSAP_EASE.out; // fast start, long soft landing
const MASK = "power3.out"; // a mask opens a touch slower than its block travels, so the edge reads
const CLEAR = "opacity,visibility,transform,transformOrigin,clipPath,transition";
/** A block's entrance starts when its top is this far down the screen. */
const START = 0.86;
/** How far outside its box an open side of a clip window sits, so shadows and corner marks are never cut. */
const PAD = 96;

type El = HTMLElement;
type Box = [number, number, number, number];
const OPEN: Box = [0, 0, 0, 0];
const IRIS: Box = [0.08, 0.06, 0.08, 0.06];
const UP: Box = [0, 0, 0.38, 0];
const WIPE: Box = [0, 1, 0, 0];
const DOT: Box = [0.5, 0.5, 0.5, 0.5];

const all = (root: Element | null | undefined, sel: string): El[] => (root ? Array.from(root.querySelectorAll<El>(sel)) : []);
const one = (root: Element | null | undefined, sel: string): El | null => root?.querySelector<El>(sel) ?? null;
const kids = (root: Element | null | undefined): El[] => (root ? (Array.from(root.children) as El[]) : []);
/** Skips what is not drawn (a phone's folded facets, the hub drawing for the other width). */
const drawn = (el: El) => el.getClientRects().length > 0;
/** Seconds between siblings, so a whole group never waits longer than the stagger cap for its last item. */
const step = (n: number, gap = 0.08) => (n > 1 ? Math.min(gap, STAGGER_CAP / 1000 / (n - 1)) : 0);

/** A clip window in px (top right bottom left, as fractions of the element), rounded like the element. */
function clip(el: El, [t, r, b, l]: Box) {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const v = [t * h, r * w, b * h, l * w].map((n) => (n > 0 ? Math.round(n) : -PAD));
  const rad = getComputedStyle(el).borderTopLeftRadius.split(" ")[0];
  return `inset(${v[0]}px ${v[1]}px ${v[2]}px ${v[3]}px${rad && rad !== "0px" ? ` round ${rad}` : ""})`;
}
const win = (box: Box) => (_i: number, el: El) => clip(el, box);
const open = win(OPEN);
/** A memory bar's share (its --v), so its fill lands exactly where the CSS draws it. */
const share = (bar: El) => {
  const v = parseFloat(bar.style.getPropertyValue("--v"));
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
};
const barTo = (_i: number, bar: El) => `inset(0px ${(100 - share(bar) * 100).toFixed(2)}% 0px 0px)`;

type Go = (targets: El | (El | null)[] | null, from: gsap.TweenVars, to: gsap.TweenVars, at: number) => void;

/** The full choreography: masks, travel and per-section order. */
function full(kind: FxKind, el: El, go: Go, mods: El[]) {
  switch (kind) {
    case "head": {
      go(one(el, `.${s.conn}`), { scaleY: 0, transformOrigin: "50% 0%" }, { scaleY: 1, duration: 0.6, ease: MASK }, 0);
      go(one(el, `.${s.nodeTag}`), { opacity: 0, clipPath: win(WIPE) }, { opacity: 1, clipPath: open, duration: 0.55, ease: MASK }, 0.26);
      const words = all(el, `.${s.word} > span`);
      go(words, { yPercent: 118 }, { yPercent: 0, duration: 0.8, ease: OUT, stagger: step(words.length, 0.055) }, 0.36);
      go(one(el, `.${s.sub}`), { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.65, ease: OUT }, 0.62);
      return;
    }
    case "rail":
      // The stepper is drawn on from left to right (its moving ring is framer's, so only a mask touches it).
      go(el, { opacity: 0, clipPath: win(WIPE) }, { opacity: 1, clipPath: open, duration: 0.9, ease: MASK }, 0);
      return;
    case "demo": {
      // The four panels in reading order, each through an iris, then what is inside each one settles in.
      const panels = [s.pa, s.pb, s.pc, s.pd].map((c) => one(el, `.${c}`)).filter((p): p is El => !!p);
      go(panels, { opacity: 0, y: 40, clipPath: win(IRIS) }, { opacity: 1, y: 0, clipPath: open, duration: 0.85, ease: OUT, stagger: 0.12 }, 0);
      panels.forEach((p, i) => {
        const inner = kids(p).filter(drawn);
        go(inner, { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.6, ease: OUT, stagger: step(inner.length, 0.06) }, 0.22 + i * 0.12);
      });
      return;
    }
    case "engage": {
      // The inbox opens, its tabs are drawn on; the comments then arrive one by one by themselves (the animated list).
      const card = one(el, `:scope > .${s.card}`);
      go(card, { opacity: 0, y: 44, scale: 0.97, clipPath: win(IRIS) }, { opacity: 1, y: 0, scale: 1, clipPath: open, duration: 0.9, ease: OUT }, 0);
      go(one(card, '[role="tablist"]'), { opacity: 0, clipPath: win(WIPE) }, { opacity: 1, clipPath: open, duration: 0.75, ease: MASK }, 0.28);
      go(one(el, ":scope > p"), { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.6, ease: OUT }, 0.55);
      return;
    }
    case "control": {
      // The four levels slide in like a list being dealt, the panel opens, its meter fills and the rows follow.
      const card = one(el, `:scope > .${s.card}`);
      go(all(el, `.${s.level}`), { opacity: 0, x: -32 }, { opacity: 1, x: 0, duration: 0.7, ease: OUT, stagger: 0.08 }, 0);
      go(card, { opacity: 0, y: 30, clipPath: win(IRIS) }, { opacity: 1, y: 0, clipPath: open, duration: 0.85, ease: OUT }, 0.12);
      go(all(card, `.${s.meter} > i`), { scaleX: 0, transformOrigin: "0% 50%" }, { scaleX: 1, duration: 0.5, ease: MASK, stagger: 0.09 }, 0.5);
      const rows = all(card, "dl > div");
      go(rows, { opacity: 0, x: 16 }, { opacity: 1, x: 0, duration: 0.55, ease: OUT, stagger: step(rows.length, 0.06) }, 0.55);
      return;
    }
    case "stack": {
      const list = kids(el).filter(drawn);
      go(list, { opacity: 0, y: 24, clipPath: win(UP) }, { opacity: 1, y: 0, clipPath: open, duration: 0.7, ease: OUT, stagger: step(list.length, 0.1) }, 0);
      return;
    }
    case "memory": {
      // The profile opens, its facets settle and every score bar fills; the cards beside it slide in from the right.
      const [profile, ...side] = all(el, `.${s.card}`);
      go(profile ?? null, { opacity: 0, y: 34, clipPath: win(IRIS) }, { opacity: 1, y: 0, clipPath: open, duration: 0.85, ease: OUT }, 0);
      go(side, { opacity: 0, x: 36 }, { opacity: 1, x: 0, duration: 0.8, ease: OUT, stagger: 0.14 }, 0.14);
      const facets = all(profile, `.${s.facets} > li`).filter(drawn);
      go(facets, { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.6, ease: OUT, stagger: step(facets.length, 0.07) }, 0.24);
      go(all(side[0], "ul > li"), { opacity: 0, x: 18 }, { opacity: 1, x: 0, duration: 0.6, ease: OUT, stagger: 0.09 }, 0.4);
      const bars = all(el, `.${s.barFill}`).filter(drawn);
      go(bars, { clipPath: "inset(0px 100% 0px 0px)" }, { clipPath: barTo, duration: 1, ease: OUT, stagger: step(bars.length, 0.05) }, 0.5);
      return;
    }
    case "hub": {
      // The agent lights up, its lines spread out from it, and the eight modules fly out along them, clockwise.
      const hub = one(el, `.${s.hub}`);
      const core = one(hub, `.${s.core}`);
      go(core, { opacity: 0, clipPath: win(DOT) }, { opacity: 1, clipPath: open, duration: 0.75, ease: MASK }, 0);
      go(one(core, ":scope > span"), { opacity: 0, scale: 0.5 }, { opacity: 1, scale: 1, duration: 0.8, ease: OUT }, 0.12);
      go(all(hub, `.${s.hubLines}`).filter(drawn), { clipPath: "circle(0% at 50% 50%)" }, { clipPath: "circle(75% at 50% 50%)", duration: 1.1, ease: MASK }, 0.2);
      if (hub) {
        const box = hub.getBoundingClientRect();
        const cx = box.left + box.width / 2;
        const cy = box.top + box.height / 2;
        all(hub, `.${s.mod}`)
          .map((m) => {
            const r = m.getBoundingClientRect();
            const dx = r.left + r.width / 2 - cx;
            const dy = r.top + r.height / 2 - cy;
            return { m, dx, dy, a: (Math.atan2(dx, -dy) + 2 * Math.PI) % (2 * Math.PI) };
          })
          .sort((p, q) => p.a - q.a)
          .forEach(({ m, dx, dy }, k) => {
            // A module is centred on its spot by CSS `translate`; GSAP would fold that into its own transform and
            // leave it behind when it clears. So the centring rides in the tween (xPercent/yPercent) and the CSS
            // translate comes back the moment the module lands.
            mods.push(m);
            m.style.translate = "none";
            go(
              m,
              { opacity: 0, xPercent: -50, yPercent: -50, x: -dx * 0.72, y: -dy * 0.72, scale: 0.6 },
              { opacity: 1, xPercent: -50, yPercent: -50, x: 0, y: 0, scale: 1, duration: 0.9, ease: OUT, onComplete: () => m.style.removeProperty("translate") },
              0.34 + k * 0.06,
            );
          });
      }
      go(one(el, `:scope > .${s.card}`), { opacity: 0, y: 26 }, { opacity: 1, y: 0, duration: 0.7, ease: OUT }, 0.8);
      return;
    }
    case "cases": {
      // Three cards dealt onto the table: they rise from a slight fan (only when they share a row), then each one's
      // steps chain in order.
      const cards = kids(el);
      const row = cards.length > 1 && cards[0].offsetTop === cards[cards.length - 1].offsetTop;
      const mid = (cards.length - 1) / 2;
      go(cards, { opacity: 0, y: 56, rotation: (i: number) => (row ? (i - mid) * 3.5 : 0), transformOrigin: "50% 100%" }, { opacity: 1, y: 0, rotation: 0, duration: 0.95, ease: OUT, stagger: 0.11 }, 0);
      cards.forEach((c, i) => {
        go(one(c, "blockquote"), { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.6, ease: OUT }, 0.28 + i * 0.11);
        const chips = all(c, "ol > li");
        go(chips, { opacity: 0, x: -12 }, { opacity: 1, x: 0, duration: 0.5, ease: OUT, stagger: step(chips.length, 0.07) }, 0.42 + i * 0.11);
      });
      return;
    }
    case "faq": {
      const rows = all(el, ":scope > div > div");
      go(rows, { opacity: 0, y: 18, clipPath: win(WIPE) }, { opacity: 1, y: 0, clipPath: open, duration: 0.75, ease: OUT, stagger: step(rows.length, 0.07) }, 0);
      return;
    }
    case "final": {
      // The closing window opens like the first one, its rivets come up once the frame has landed, then the words.
      go(el, { opacity: 0, y: 64, scale: 0.94, clipPath: win(IRIS) }, { opacity: 1, y: 0, scale: 1, clipPath: open, duration: 1.05, ease: OUT }, 0);
      go(one(el, `.${s.finalRivets}`), { opacity: 0 }, { opacity: 1, duration: 0.6, ease: "power1.out" }, 0.55);
      const copy = kids(one(el, `.${s.finalGlass} > .relative`));
      go(copy, { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.75, ease: OUT, stagger: step(copy.length, 0.08) }, 0.38);
      return;
    }
  }
}

/** Phones and low-power devices: the same order, as a short lift and fade. No masks (a clip repaints every frame). */
function light(kind: FxKind, el: El, go: Go) {
  const rise = (list: (El | null)[], at = 0) => {
    const l = list.filter((x): x is El => !!x);
    go(l, { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.5, ease: MASK, stagger: step(l.length, 0.06) }, at);
  };
  switch (kind) {
    case "head":
      go(one(el, `.${s.conn}`), { scaleY: 0, transformOrigin: "50% 0%" }, { scaleY: 1, duration: 0.5, ease: MASK }, 0);
      rise([one(el, `.${s.nodeTag}`), one(el, `.${s.h2}`), one(el, `.${s.sub}`)], 0.15);
      return;
    case "demo":
      rise([s.pa, s.pb, s.pc, s.pd].map((c) => one(el, `.${c}`)));
      return;
    case "engage":
      rise([one(el, `:scope > .${s.card}`), one(el, ":scope > p")]);
      return;
    case "control":
      rise([...all(el, `.${s.level}`), one(el, `:scope > .${s.card}`)]);
      return;
    case "memory": {
      rise(all(el, `.${s.card}`));
      const bars = all(el, `.${s.barFill}`).filter(drawn);
      go(bars, { clipPath: "inset(0px 100% 0px 0px)" }, { clipPath: barTo, duration: 0.8, ease: OUT, stagger: step(bars.length, 0.04) }, 0.25);
      return;
    }
    case "hub":
      // Opacity only: the modules keep their CSS centring untouched.
      go([one(el, `.${s.core}`), ...all(el, `.${s.mod}`)], { opacity: 0 }, { opacity: 1, duration: 0.45, ease: "power1.out", stagger: 0.05 }, 0);
      rise([one(el, `:scope > .${s.card}`)], 0.3);
      return;
    case "cases":
    case "stack":
      rise(kids(el).filter(drawn));
      return;
    case "faq":
      rise(all(el, ":scope > div > div"));
      return;
    default:
      rise([el]);
  }
}

/** The choreography is decoration: if it cannot start, the page is simply shown. */
function enter(root: El, lite: boolean) {
  try {
    return arrive(root, lite);
  } catch {
    gsap.set(all(root, "[data-fx]"), { clearProps: "opacity" });
  }
}

/** Hide every block still to come, play each one once as it arrives; returns the cleanup. */
function arrive(root: El, lite: boolean) {
  const blocks = all(root, "[data-fx]");
  if (!blocks.length) return;
  const waiting = new Set(blocks);
  const triggers = new Map<El, ScrollTrigger>();
  const made: gsap.core.Timeline[] = [];
  const touched = new Set<El>();
  const mods: El[] = [];
  let ro: ResizeObserver | null = null;
  let later = 0;

  const play = (el: El) => {
    if (!waiting.delete(el)) return;
    triggers.get(el)?.kill();
    triggers.delete(el);
    gsap.set(el, { clearProps: "opacity" });
    const tl = gsap.timeline();
    made.push(tl);
    const go: Go = (targets, from, to, at) => {
      const list = (Array.isArray(targets) ? targets : [targets]).filter((t): t is El => !!t);
      if (!list.length) return;
      list.forEach((t) => touched.add(t));
      // A CSS transition on a piece would ease every GSAP frame and make it lag; it comes back when the piece lands.
      gsap.set(list, { transition: "none" });
      tl.fromTo(list, from, { clearProps: CLEAR, ...to }, at);
    };
    const kind = (el.dataset.fx ?? "") as FxKind;
    if (FX_KINDS.includes(kind)) {
      if (lite) light(kind, el, go);
      else full(kind, el, go, mods);
    }
    if (!waiting.size) {
      ro?.disconnect();
      window.clearTimeout(later);
    }
  };
  // Anything on screen (or above it) and still waiting plays now: a reload part way down, a jump to a section, a
  // trigger measured before the content above it grew.
  const sweep = () => {
    const vh = window.innerHeight;
    // At the very end of the page nothing more can scroll up to the line: whatever is left plays.
    const end = window.scrollY + vh >= document.documentElement.scrollHeight - 2;
    waiting.forEach((el) => {
      if (end || el.getBoundingClientRect().top < vh * START) play(el);
    });
  };
  // A keyboard can reach a control inside a block that has not arrived yet: that block arrives at once, so focus
  // is never on something invisible.
  const onFocus = (e: FocusEvent) => {
    let b = (e.target as Element | null)?.closest<El>("[data-fx]") ?? null;
    while (b) {
      play(b);
      b = b.parentElement?.closest<El>("[data-fx]") ?? null;
    }
  };

  // The demo, the inbox and the FAQ change height as people use them: the triggers below them are measured again,
  // but only while the page is still. A refresh puts the scroll position back, which would cut a native smooth
  // scroll short (Try Demo on a phone, where Lenis is off) or stop a finger's flick; scrollEnd picks it up instead.
  let stale = false;
  const remeasure = () => {
    window.clearTimeout(later);
    if (!stale || !waiting.size || ScrollTrigger.isScrolling()) return;
    stale = false;
    ScrollTrigger.refresh();
  };
  const settled = () => {
    remeasure();
    sweep();
  };

  gsap.set(blocks, { opacity: 0 });
  blocks.forEach((el) => triggers.set(el, ScrollTrigger.create({ trigger: el, start: `top ${START * 100}%`, once: true, onEnter: () => play(el) })));
  sweep();
  ScrollTrigger.addEventListener("scrollEnd", settled);
  root.addEventListener("focusin", onFocus);
  if (waiting.size && typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => {
      stale = true;
      window.clearTimeout(later);
      later = window.setTimeout(remeasure, 400);
    });
    ro.observe(root);
  }

  return () => {
    ro?.disconnect();
    window.clearTimeout(later);
    ScrollTrigger.removeEventListener("scrollEnd", settled);
    root.removeEventListener("focusin", onFocus);
    triggers.forEach((t) => t.kill());
    made.forEach((t) => t.kill());
    const list = [...touched];
    if (list.length) gsap.set(list, { clearProps: CLEAR });
    mods.forEach((m) => m.style.removeProperty("translate"));
  };
}

/** A faint lime light that follows a fine pointer across the card under it. */
function glow(root: El) {
  const sel = `.${s.card}`;
  let cur: El | null = null;
  let raf = 0;
  let px = 0;
  let py = 0;
  const paint = () => {
    raf = 0;
    if (!cur) return;
    const r = cur.getBoundingClientRect();
    cur.style.setProperty("--lx", `${Math.round(px - r.left)}px`);
    cur.style.setProperty("--ly", `${Math.round(py - r.top)}px`);
  };
  const drop = () => {
    cur?.removeAttribute("data-lit");
    cur = null;
  };
  const move = (e: PointerEvent) => {
    px = e.clientX;
    py = e.clientY;
    const c = (e.target as Element | null)?.closest?.<El>(sel) ?? null;
    if (c !== cur) {
      drop();
      cur = c;
      if (cur) {
        paint();
        cur.setAttribute("data-lit", "");
      }
      return;
    }
    if (cur && !raf) raf = requestAnimationFrame(paint);
  };
  root.addEventListener("pointermove", move, { passive: true });
  root.addEventListener("pointerleave", drop);
  return () => {
    root.removeEventListener("pointermove", move);
    root.removeEventListener("pointerleave", drop);
    cancelAnimationFrame(raf);
    drop();
  };
}

/** Rendered once inside the page root (AgentPage.tsx); it draws nothing itself. */
export function ScrollFx() {
  const ref = useRef<HTMLSpanElement>(null);
  useGSAP(() => {
    const root = ref.current?.parentElement;
    if (!root) return;
    const mm = gsap.matchMedia();
    mm.add(MOTION_OK, () => enter(root, simple()));
    mm.add("(hover: hover) and (pointer: fine)", () => glow(root));
    // From here a block still to come is hidden by its own inline style (set just above), not by the CSS that held
    // it until now; with reduced motion nothing is hidden at all.
    root.setAttribute("data-fx-on", "");
    return () => mm.revert();
  }, []);
  return <span ref={ref} hidden />;
}
