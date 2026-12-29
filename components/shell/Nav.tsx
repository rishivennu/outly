"use client";
import { HoverLink as Link } from "./HoverLink";
import { useEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import { usePathname, useRouter } from "next/navigation";
import { OutlyLogo, OutlyMark } from "@/components/brand/Logo";
import { NoticesBell } from "./NoticesBell";
import { PipEntry } from "@/components/support/PipEntry";
import { cn } from "@/lib/utils";
import { PulseRail } from "./PulseRail";
import { StudioDock } from "./StudioDock";
import type { NavStyle } from "@/lib/nav-config";
import { MobileDrawer } from "./MobileDrawer";
import { MAIN, TOUR, isActive, pageTitle } from "./nav-items";
import { hidesTabBar, slideIndex, slideLock, slideStretch, slideTarget } from "@/lib/client/tab-bar";
import { DOCK, DOCK_DEFAULT, dockForcedOpen, dockHrefs, dockLowEnd, dockScrollAt, dockSettleTarget, dockStep, dockY, type DockMotion, type DockPrefs } from "@/lib/client/dock-core";
import { openDockPanel, seedDock, useDockPrefs } from "@/lib/client/dock-prefs";
import { dockVars, runSettle } from "@/lib/client/dock-motion";
import { DockPanelSheet } from "./DockPanel";
import { haptic } from "@/lib/client/app-mode";
import { useHeaderScroll } from "@/lib/client/header-scroll";
import { TabBarGlass, useBarGlass } from "@/components/glass/TabBarGlass";

/**
 * Desktop navigation: the collapsible rail for every dashboard style (1103), or since R1290 the dock along the
 * bottom when the person (or the admin, for everyone) picked it. The server decides which (lib/nav-style.ts), so
 * the other one is never rendered and nothing swaps after paint.
 */
export function Sidebar({ style }: { style: NavStyle }) {
  if (style === "dock") return <StudioDock />;
  return <PulseRail />;
}

// Phone tab bar (1100): five destinations (Apple's tab-bar guidance: five at most), icons only since 11-19 (the
// creator's call; the top bar names the section you are in, and each tab keeps its name for screen readers). Every
// other page and the account rows live in the top bar's menu drawer (MobileDrawer). R1620: their order is the
// person's (dockHrefs in lib/client/dock-core.ts): the quick action in the centre, the other four in home order.

const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";
// An open dialog, sheet or menu owns the screen: the page under it may move, the dock does not.
// (Radix dialogs carry no aria-modal: they lock the body's scroll and say role="dialog" data-state="open".)
const MODAL = 'dialog[open], [aria-modal="true"], [data-modal-open], body[data-scroll-locked], [role="dialog"][data-state="open"]';
// After a route change the browser puts the page's old scroll back: that jump is not reading.
const ROUTE_QUIET = 500;

/**
 * R1620, the dynamic dock (it replaced 11-19's compact on scroll): reading on down a long page folds the bar from both
 * ends into one circle holding the quick action, scrolling back opens it from the centre. The progress (0 the pill,
 * 1 the circle) follows the scroll itself (lib/client/dock-core.ts dockStep: 10px of slack, 220px to fold, 120px to
 * open, a turn runs back from where it is), then settles to an end 140ms after the scroll stops (lib/client/
 * dock-motion.ts, spring, smooth or a cross-fade for reduced motion). Every frame is one rAF writing CSS variables
 * and three attributes on the bar; nothing renders React and nothing is measured on the way (the page height is
 * read on resize only). Held open: the top of the page, a short page, "Always expanded", the keyboard, keyboard or
 * screen reader focus inside the bar, a route change. Held still: typing in a field, a dialog or sheet, full-screen
 * video, a drag. data-compact (bar) and data-tabs-compact (html) still say "folded" for Pip and the pages' own bars.
 */
function useDock(nav: RefObject<HTMLElement | null>, prefs: DockPrefs, path: string | null) {
  const cfg = useRef(prefs);
  cfg.current = prefs;
  const st = useRef({ s: dockScrollAt(0, 0), p: 0, target: 0, settling: false, stop: null as (() => void) | null, movedAt: 0, rest: 0, quietTo: 0, page: 0, vh: 0, drag: false, flags: "" }).current;
  const ctl = useRef<{ open: (quiet?: number) => void; measure: () => void } | null>(null);
  type Press = { id: number; x: number; y: number; timer?: ReturnType<typeof setTimeout>; long: boolean; swiped: boolean };
  const press = useRef<Press | null>(null);
  const eat = useRef(false);

  useEffect(() => {
    if (!nav.current) return;
    const root = document.documentElement;
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const nav0 = nav.current;
    nav0.toggleAttribute("data-lite", dockLowEnd(navigator.hardwareConcurrency, (navigator as { deviceMemory?: number }).deviceMemory));
    const motion = (): DockMotion => (still.matches ? "reduced" : cfg.current.motion);
    const paint = (p: number) => {
      const el = nav.current;
      if (!el) return;
      st.p = p;
      dockVars(el, p);
      const flags = `${+(p >= 0.5)}${+(p > DOCK.tapsUntil)}${+(p > 0 && p < 1)}`;
      if (flags === st.flags) return;
      st.flags = flags;
      el.toggleAttribute("data-compact", flags[0] === "1");
      root.toggleAttribute("data-tabs-compact", flags[0] === "1");
      el.toggleAttribute("data-folding", flags[1] === "1");
      el.toggleAttribute("data-morph", flags[2] === "1");
    };
    const stop = () => {
      st.stop?.();
      st.stop = null;
      st.settling = false;
    };
    // one light tick when it comes to rest at the other end, never while it moves
    const landed = (to: 0 | 1) => {
      if (to === st.rest) return;
      st.rest = to;
      haptic(6);
    };
    const settleTo = (to: 0 | 1, v = 0) => {
      if (st.settling && st.target === to) return;
      stop();
      st.target = to;
      st.settling = true;
      st.stop = runSettle({
        el: nav.current,
        from: st.p,
        to,
        v,
        motion: motion(),
        frame: (p) => {
          paint(p);
          st.movedAt = performance.now();
        },
        done: () => {
          st.settling = false;
          st.stop = null;
          paint(to);
          st.s = { ...st.s, p: to };
          landed(to);
        },
      });
    };
    const measure = () => {
      st.page = root.scrollHeight;
      st.vh = window.innerHeight;
    };
    let raf = 0;
    let idle: ReturnType<typeof setTimeout> | undefined;
    // Open on purpose (a tap, a swipe, a new page): the settle a scroll left waiting must not fold it again.
    const open = (quiet = 0) => {
      clearTimeout(idle);
      const t = performance.now();
      st.quietTo = t + quiet;
      st.s = dockScrollAt(dockY(window.scrollY, st.page, st.vh), t, st.p);
      settleTo(0);
    };
    ctl.current = { open, measure };
    const held = () => st.drag || !!document.fullscreenElement || !!document.activeElement?.matches(TYPING) || !!document.querySelector(MODAL);
    const rest = () => {
      if (cfg.current.mode === "expanded") return;
      if (held()) {
        // caught halfway by a dialog or a drag: it finishes once that is over, never stays half folded
        if (st.p > 0 && st.p < 1) idle = setTimeout(rest, 300);
        return;
      }
      const { p, v } = st.s;
      const to = dockSettleTarget(p, v);
      st.s = { ...st.s, v: 0 };
      // the scroll's speed carries into the spring (progress per second)
      settleTo(to, (v * 1000) / (v > 0 ? DOCK.down : DOCK.up));
    };
    const frame = () => {
      raf = 0;
      const t = performance.now();
      const y = dockY(window.scrollY, st.page, st.vh);
      const forced = dockForcedOpen({ y, scrollHeight: st.page, viewport: st.vh, mode: cfg.current.mode, keyboard: root.dataset.kb === "open", assistive: !!nav.current?.querySelector(":focus-visible") });
      if (forced) {
        clearTimeout(idle);
        st.s = dockScrollAt(y, t, 0);
        if (st.p !== 0 || st.settling) settleTo(0);
        return;
      }
      if (t < st.quietTo || held()) {
        st.s = dockScrollAt(y, t, st.s.p);
        return;
      }
      if (motion() === "reduced") {
        // no morph: the progress runs unseen and the bar cross-fades to the end it settles on
        st.s = dockStep(st.s, y, t);
      } else {
        const next = dockStep(st.settling ? { ...st.s, p: st.p } : st.s, y, t);
        st.s = next;
        if (next.p !== st.p) {
          // a real scroll during the settle takes it over from where it is
          stop();
          paint(next.p);
          st.movedAt = t;
        } else if (st.settling) return; // jitter, or a resize: the settle carries on
      }
      clearTimeout(idle);
      idle = setTimeout(rest, DOCK.idle);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };
    const onResize = () => {
      measure();
      onScroll();
    };
    const dragOn = () => void (st.drag = true);
    const dragOff = () => void (st.drag = false);
    measure();
    st.s = dockScrollAt(dockY(window.scrollY, st.page, st.vh), performance.now(), 0);
    paint(0);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("dragstart", dragOn, { passive: true });
    window.addEventListener("dragend", dragOff, { passive: true });
    window.addEventListener("drop", dragOff, { passive: true });
    nav0.addEventListener("focusin", onScroll, { passive: true });
    const grew = new ResizeObserver(onResize);
    grew.observe(document.body);
    const kb = new MutationObserver(onScroll);
    kb.observe(root, { attributes: true, attributeFilter: ["data-kb"] });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("dragstart", dragOn);
      window.removeEventListener("dragend", dragOff);
      window.removeEventListener("drop", dragOff);
      nav0.removeEventListener("focusin", onScroll);
      grew.disconnect();
      kb.disconnect();
      cancelAnimationFrame(raf);
      clearTimeout(idle);
      stop();
      ctl.current = null;
      root.removeAttribute("data-tabs-compact");
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A new page opens the dock (its height is read again once it has drawn); so does "Always expanded".
  useEffect(() => {
    ctl.current?.open(ROUTE_QUIET);
    const id = requestAnimationFrame(() => ctl.current?.measure());
    return () => cancelAnimationFrame(id);
  }, [path, prefs.mode]);

  const folded = () => st.p > DOCK.tapsUntil;
  // Long-press (the pill or the circle) opens the navigation panel; a swipe up on the circle, or a tap on the glass
  // around the icons, opens the dock without going anywhere.
  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    eat.current = false;
    const pr: Press = { id: e.pointerId, x: e.clientX, y: e.clientY, long: false, swiped: false };
    pr.timer = setTimeout(() => {
      pr.long = true;
      eat.current = true;
      haptic(10);
      openDockPanel();
    }, DOCK.longPress);
    press.current = pr;
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const pr = press.current;
    if (!pr || pr.id !== e.pointerId) return;
    const dy = e.clientY - pr.y;
    if (Math.hypot(e.clientX - pr.x, dy) > 10) clearTimeout(pr.timer);
    if (!pr.swiped && folded() && dy <= -DOCK.swipeUp) {
      pr.swiped = true;
      eat.current = true;
      ctl.current?.open();
    }
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const pr = press.current;
    press.current = null;
    if (!pr || pr.id !== e.pointerId) return;
    clearTimeout(pr.timer);
    if (!pr.long && !pr.swiped && st.p > 0 && !(e.target as Element).closest(".mtab-item")) ctl.current?.open();
  };
  const onPointerCancel = () => {
    clearTimeout(press.current?.timer);
    press.current = null;
  };
  // A tap that lands while the dock is still moving, or ends a long-press or a swipe, opens nothing.
  const onClickCapture = (e: ReactMouseEvent<HTMLElement>) => {
    if (eat.current || st.settling || performance.now() - st.movedAt < 80) {
      eat.current = false;
      e.preventDefault();
      e.stopPropagation();
    }
  };
  return { folded, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onClickCapture };
}

/**
 * R1213 (11-19), finger-following tabs. Touch a tab and slide sideways: the lime pill (one element for the whole bar,
 * .mtab-ind) leaves the tab you are on and follows the finger, a soft liquid highlight (.mtab-ripple) rides under the
 * fingertip, the pill stretches a little in the direction of travel, and the tab nearest the finger lights up as you
 * cross into it (data-over, with a tick of haptics where the phone has them). Letting go snaps the pill to that tab
 * and opens it, once; letting go where you started, or a flick too short to cross a boundary, steps one tab on.
 * A finger that moves up or down instead is the page scrolling (touch-action: pan-y hands it to the browser, which
 * cancels the pointer) and nothing here fires; a plain tap stays a plain tap on the link. Everything the finger moves
 * is a CSS variable on the bar (--i the pill's tab, fractional while dragging; --fx the highlight's x; --sx the
 * stretch), so following it never renders React. Reduced motion keeps the slide (it is the control) and drops the
 * stretch and the ripple. The track the finger is measured against is the bar's inner width (inside the border and
 * --mtab-px), the same track .mtab-ind slides on, so the pill sits exactly under the finger in either bar size.
 */
function useSlideTabs(nav: RefObject<HTMLElement | null>, hrefs: string[], activeIdx: number, go: (href: string) => void) {
  type Gesture = { id: number; x0: number; y0: number; x: number; t: number; vx: number; lock: "h" | "v" | null; over: number; bx: number; left: number; w: number; scale: number };
  const g = useRef<Gesture | null>(null);
  // when the last drag let go: the click the browser sends right after it must not open the link under the finger too
  const dragEnd = useRef(0);
  const still = useRef(false);
  const timers = useRef<{ drop?: ReturnType<typeof setTimeout>; stretch?: ReturnType<typeof setTimeout> }>({});
  const n = hrefs.length;
  useEffect(() => {
    const m = matchMedia("(prefers-reduced-motion: reduce)");
    const read = () => void (still.current = m.matches);
    read();
    m.addEventListener("change", read);
    return () => m.removeEventListener("change", read);
  }, []);
  const set = (k: string, v: string) => nav.current?.style.setProperty(k, v);
  // The pill follows the tab you are on whenever a navigation lands (or does not: a redirect, a blocked route) and
  // no finger holds it; React alone would only rewrite --i when the active tab changes.
  useEffect(() => {
    if (!g.current) set("--i", String(Math.max(0, activeIdx)));
  }, [activeIdx]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {
    clearTimeout(timers.current.drop);
    clearTimeout(timers.current.stretch);
  }, []);
  // The bar may be scaled (compact): finger x in the bar's own layout pixels.
  const fingerX = (s: Gesture, clientX: number) => `${((clientX - s.bx) / s.scale).toFixed(1)}px`;
  // The track: the bar's inner width (inside its border and --mtab-px), as .mtab-ind measures it.
  const measure = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const scale = r.width / (el.offsetWidth || r.width);
    const inset = ((parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.getPropertyValue("--mtab-px")) || 0)) * scale;
    return { bx: r.left, left: r.left + inset, w: r.width - 2 * inset, scale };
  };
  const markOver = (i: number) => nav.current?.querySelectorAll<HTMLElement>(".mtab-item").forEach((el, k) => el.toggleAttribute("data-over", k === i));
  const settle = (idx: number) => {
    const el = nav.current;
    if (!el) return;
    el.removeAttribute("data-drag");
    el.removeAttribute("data-press");
    set("--i", String(Math.max(0, idx)));
    set("--sx", "1");
    clearTimeout(timers.current.stretch);
    markOver(-1);
    g.current = null;
  };
  // The release ripple: a short bloom where the finger left the glass (restarted if the last one is still going).
  const drop = () => {
    const el = nav.current;
    if (!el || still.current) return;
    clearTimeout(timers.current.drop);
    el.removeAttribute("data-drop");
    void el.offsetWidth;
    el.setAttribute("data-drop", "");
    timers.current.drop = setTimeout(() => el.removeAttribute("data-drop"), 480);
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    const el = nav.current;
    if (e.button !== 0 || !el) return;
    // a gesture whose end never reached the bar (a mouse let go outside it) gives way to the new one
    if (g.current) settle(activeIdx);
    const m = measure(el);
    const s: Gesture = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, t: e.timeStamp, vx: 0, lock: null, over: Math.round(slideIndex(e.clientX, m.left, m.w, n)), ...m };
    g.current = s;
    set("--fx", fingerX(s, e.clientX));
    el.setAttribute("data-press", "");
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const s = g.current;
    const el = nav.current;
    if (!s || !el || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x0;
    const dy = e.clientY - s.y0;
    if (!s.lock) {
      s.lock = slideLock(dx, dy);
      if (s.lock === "h") {
        try {
          el.setPointerCapture(e.pointerId);
        } catch {}
        Object.assign(s, measure(el)); // the bar may have compacted since the touch
        el.setAttribute("data-drag", "");
      } else if (s.lock === "v") el.removeAttribute("data-press");
    }
    if (s.lock !== "h") return;
    const fi = slideIndex(e.clientX, s.left, s.w, n);
    // speed, smoothed over the last few samples so one late event does not read as a stop
    s.vx = 0.6 * ((e.clientX - s.x) / Math.max(1, e.timeStamp - s.t)) + 0.4 * s.vx;
    s.x = e.clientX;
    s.t = e.timeStamp;
    // R1220: the pill fills the tab under the finger (magnetic), never rests between two icons; the glow (--fx) is
    // what follows the finger exactly.
    set("--i", String(Math.round(fi)));
    set("--fx", fingerX(s, e.clientX));
    if (!still.current) {
      set("--sx", slideStretch(s.vx).toFixed(3));
      // a finger that stops lets the pill relax
      clearTimeout(timers.current.stretch);
      timers.current.stretch = setTimeout(() => set("--sx", "1"), 90);
    }
    const near = Math.round(fi);
    if (near !== s.over) {
      s.over = near;
      markOver(near);
      haptic(5);
    }
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const s = g.current;
    const el = nav.current;
    if (!s || !el || e.pointerId !== s.id) return;
    if (s.lock === "h") {
      const from = Math.round(slideIndex(s.x0, s.left, s.w, n));
      const target = slideTarget(slideIndex(e.clientX, s.left, s.w, n), from, e.clientX - s.x0, n, 24, s.vx);
      settle(target);
      dragEnd.current = e.timeStamp;
      if (target !== activeIdx) go(hrefs[target]!);
    } else {
      el.removeAttribute("data-press");
      g.current = null;
    }
    drop();
  };
  const onPointerCancel = () => settle(activeIdx);
  // a mouse or pen that leaves the bar before it has locked sideways is a press that came to nothing
  const onPointerLeave = (e: ReactPointerEvent<HTMLElement>) => {
    const s = g.current;
    if (s && s.lock !== "h" && e.pointerId === s.id) settle(activeIdx);
  };
  // R1220: a gesture whose end never reaches the bar (the page took the touch, the app went to the background, iOS
  // dropped the pointer) can't leave the pill parked where the finger last was: the window's own end events and a
  // hidden tab put it back on the current page.
  useEffect(() => {
    const end = () => {
      if (g.current) settle(activeIdx);
    };
    const hide = () => {
      if (document.visibilityState === "hidden") end();
    };
    // Bubble phase: the bar's own handler (React, on the root) has already finished the gesture by then, so this
    // only catches the ends it never saw.
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [activeIdx]); // eslint-disable-line react-hooks/exhaustive-deps
  // the click the browser sends after a drag must not open the link under the finger as well
  const onClickCapture = (e: ReactMouseEvent<HTMLElement>) => {
    if (!dragEnd.current || e.timeStamp - dragEnd.current > 500) return;
    dragEnd.current = 0;
    e.preventDefault();
    e.stopPropagation();
  };
  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onPointerLeave, onClickCapture };
}

/**
 * 1105 refinement, 1115 docked, 11-19 floating, R1213 liquid glass, R1620 the dynamic dock: a pill 12px off the bottom
 * edge and the sides (plus the safe area, so it clears the home indicator and Android's gesture strip), never wider
 * than 440px. The pill is glass (.mtab in globals.css), or solid when the person picks Solid; 60px tall, five equal
 * icon-only tabs (22px icons on a 56 x 32 pill), named for screen readers by visually hidden text. The person's quick
 * action sits in the centre (dockOrder), the other four in their home order around it. One lime pill (.mtab-ind) marks
 * the page you are on, which is not the quick action: the folded circle shows the quick action, the open pill marks the
 * page. A finger can drag the lime pill across the open bar (useSlideTabs). Reading on folds it into the circle
 * (useDock); it never leaves the screen. Long-press opens the navigation panel (DockPanelSheet).
 */
export function MobileNav({ dock: initial, who }: { dock?: DockPrefs; who: string }) {
  const path = usePathname();
  const router = useRouter();
  const prefs = useDockPrefs(initial);
  useEffect(() => seedDock(who, initial ?? DOCK_DEFAULT), [who]); // eslint-disable-line react-hooks/exhaustive-deps
  const hrefs = useMemo(() => dockHrefs(prefs.quick), [prefs.quick]);
  const tabs = hrefs.map((h) => MAIN.find((m) => m.href === h)!);
  // A page may opt out of the tab bar (lib/client/tab-bar.ts; none does since 11-16, /create's post actions bar
  // now sits above the tabs). The studio layout then drops the room it keeps for the bar (data-tabbar-off below).
  const off = hidesTabBar(path);
  const nav = useRef<HTMLElement | null>(null);
  const dock = useDock(nav, prefs, path);
  // One rule for every tab (1053): green marks where you are, nothing else. A page outside the five (Content,
  // Settings) has no pill (data-none) until a finger brings one in.
  const activeIdx = tabs.findIndex((t) => isActive(path, t.href));
  const slide = useSlideTabs(nav, hrefs, activeIdx, (href) => router.push(href));
  // R1522: on Liquid Glass the bar is the kit's clear glass (TabBarGlass) in place of its CSS blur; R1620: Solid keeps it plain.
  const kit = useBarGlass();
  const glass = kit && prefs.look === "glass";
  if (off) return <span hidden data-tabbar-off="" />;
  return (
    <>
      <nav
        ref={nav}
        aria-label="Primary"
        data-dock=""
        data-look={prefs.look}
        data-none={activeIdx < 0 ? "" : undefined}
        data-ind-side={activeIdx >= 0 && activeIdx !== 2 ? "" : undefined}
        style={{ ["--i" as string]: Math.max(0, activeIdx), ["--n" as string]: tabs.length }}
        className="mtab web-only fixed inset-x-0 z-40 flex items-stretch lg:hidden"
        data-glass-host={glass ? "" : undefined}
        onPointerDown={(e) => {
          dock.onPointerDown(e);
          if (!dock.folded()) slide.onPointerDown(e);
        }}
        onPointerMove={(e) => {
          dock.onPointerMove(e);
          slide.onPointerMove(e);
        }}
        onPointerUp={(e) => {
          dock.onPointerUp(e);
          slide.onPointerUp(e);
        }}
        onPointerCancel={() => {
          dock.onPointerCancel();
          slide.onPointerCancel();
        }}
        onPointerLeave={slide.onPointerLeave}
        onClickCapture={(e) => {
          dock.onClickCapture(e);
          if (!e.defaultPrevented) slide.onClickCapture(e);
        }}
        // the long-press is ours: no link menu on Android
        onContextMenu={(e) => e.preventDefault()}
      >
        {glass && <TabBarGlass />}
        <div className="mtab-track">
          <span className="mtab-ind" aria-hidden="true" />
          <span className="mtab-ripple" aria-hidden="true" />
          {tabs.map(({ href, label, icon: Icon }, i) => {
            const active = isActive(path, href);
            return (
              <Link key={href} href={href} data-tour={TOUR[href]} data-quick={i === 2 ? "" : undefined} aria-current={active ? "page" : undefined} draggable={false} style={{ ["--k" as string]: 2 - i }} className="mtab-item group flex min-w-0 flex-1 flex-col items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-0">
                <span className="mtab-pill relative grid h-[32px] w-[56px] place-items-center">
                  <Icon className="mtab-ico relative h-[22px] w-[22px]" strokeWidth={2} aria-hidden="true" />
                </span>
                <span className="sr-only">{label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
      <DockPanelSheet />
    </>
  );
}

/**
 * Phone top bar (1105): three parts. Left the logo, centre the section you are in (it cross-fades as you move,
 * 250ms), right the notices bell and the menu. Search, the theme switch and Account live in the menu drawer, so
 * the bar stays as light as the tab bar. 52px tall plus the top safe area, which only this bar pads (the drawer
 * pads its own, being a separate layer), so it is never applied twice.
 * 1099: no box. At rest it sits on the page background (the same colour the status bar is painted, see
 * lib/theme/colors.ts), with no border or shadow; R1284: once content scrolls under it the bar takes the page colour
 * and a soft fade sits under it (.mtop, R1284 in globals.css). One 44px button size, 20px icons. R1214: the bell and the menu are the shared
 * .gbtn-icon buttons; R1284 strips their glass inside the bar (bare icons, a tonal fill only while touched). The brand is the
 * rocket and wordmark, the rocket alone under 360px (.mtop-brand-*).
 * R1216: the bar follows the scroll (lib/client/header-scroll.ts): moving down the page folds it away
 * (data-folded, a 300ms translate in globals.css), moving back brings it in, at the top it always shows. One
 * listener here for every mobile route and for pages that scroll in their own container; nothing else changed.
 */
export function MobileTopBar() {
  const path = usePathname();
  const title = pageTitle(path);
  const bar = useRef<HTMLElement>(null);
  const { lifted, hidden } = useHeaderScroll(path, bar);
  // R1621: Home greets by name right below, so its section name steps out and Pip's button takes the room beside the
  // bell (the floating launcher is hidden there, see .pip-entry in globals.css).
  const home = path === "/home";
  return (
    <header ref={bar} data-mtop="" data-lifted={lifted ? "" : undefined} data-folded={hidden ? "" : undefined} className="mtop web-only sticky top-0 z-30 lg:hidden">
      {/* R1523: on the studio gutter (--frame-gutter): the logo (4px inside its link) and the menu icon (12px inside its
          44px button) line up with the page's left and right edges below. */}
      <div className="mtop-row grid h-[52px] grid-cols-[1fr_auto_1fr] items-center gap-2 pl-[calc(var(--frame-gutter)-4px)] pr-[calc(var(--frame-gutter)-12px)]">
        <Link href="/home" className="mtop-logo flex h-11 min-w-11 items-center justify-self-start rounded-full px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="Outlly dashboard">
          <span className="mtop-brand-full inline-flex"><OutlyLogo size={22} /></span>
          <span className="mtop-brand-mark"><OutlyMark size={22} /></span>
        </Link>
        {!home && (
          <span key={title} className="mtop-title max-w-[40vw] truncate text-[16px] font-medium tracking-[-0.01em] text-foreground">
            {title}
          </span>
        )}
        {/* R1487: while a post sends, the Everywhere status bar (SendingPill) sits here in the title's place. */}
        <div className="mtop-slot" data-status-slot="" />
        <div className={cn("col-start-3 flex items-center justify-self-end", home ? "gap-0.5" : "gap-2")}>
          <NoticesBell placement="below" className="mtop-btn gbtn-icon ripple-host" />
          {home && <PipEntry className="mtop-pip h-11 w-11" />}
          <MobileDrawer className="mtop-btn gbtn-icon ripple-host" />
        </div>
      </div>
    </header>
  );
}
