"use client";
import { useSyncExternalStore } from "react";
import { CLOSED, isEditable, keyboardState, nextBaseline, revealDelta, sameKeyboard, type Baseline, type KeyboardState } from "./keyboard-core";

/*
 * R1574: one keyboard watcher for the whole app (mounted once in components/shared/RootClient.tsx). It writes the
 * visible viewport on <html> as --vvh, --vv-top and --kb (px) and data-kb="open" while a phone keyboard is up, so
 * CSS (app/keyboard.css) hides the tab bar, pins the Agent workspace and the full-screen layers to what is visible
 * and lifts bottom sheets over the keyboard. Components that need it in React read the same store
 * (useMobileKeyboard / useKeyboardOpen), never a listener set of their own.
 */

let state: KeyboardState = CLOSED;
const subs = new Set<() => void>();
let running = 0;
let teardown: (() => void) | null = null;

const subscribe = (cb: () => void) => {
  subs.add(cb);
  return () => subs.delete(cb);
};

export const keyboardNow = () => state;

/** The keyboard state; re-renders on every change while it moves, so prefer useKeyboardOpen when that is enough. */
export function useMobileKeyboard(): KeyboardState {
  return useSyncExternalStore(subscribe, keyboardNow, () => CLOSED);
}

/** Only whether a phone keyboard is open: one render when it opens, one when it closes. */
export function useKeyboardOpen(): boolean {
  return useSyncExternalStore(subscribe, () => state.open, () => false);
}

const scrollable = (el: Element) => {
  const y = getComputedStyle(el).overflowY;
  return (y === "auto" || y === "scroll" || y === "overlay") && el.scrollHeight > el.clientHeight + 1;
};

/** The nearest scroll box inside the page; the page itself is left to the browser's own focus scrolling. */
function scrollBoxOf(el: Element): Element | null {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    if (scrollable(p)) return p;
  }
  return null;
}

function reveal(el: Element, vv: VisualViewport) {
  const box = scrollBoxOf(el);
  if (!box) return;
  const r = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  const view = { top: Math.max(vv.offsetTop, b.top), bottom: Math.min(vv.offsetTop + vv.height, b.bottom) };
  const d = revealDelta(r, view);
  if (!d) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  box.scrollBy({ top: d, behavior: reduce ? "auto" : "smooth" });
}

export function startKeyboardWatch(): () => void {
  running++;
  if (!teardown) teardown = watch();
  return () => {
    running--;
    if (running <= 0 && teardown) {
      teardown();
      teardown = null;
      running = 0;
    }
  };
}

function watch(): () => void {
  const root = document.documentElement;
  const vv = window.visualViewport ?? null;
  const touch = window.matchMedia("(pointer: coarse)");
  let baseline: Baseline = null;
  let frame = 0;
  let lastH = -1;
  let still = 0;
  let settle = 0;
  let pendingReveal = false;
  const written: Record<string, string> = {};

  const put = (name: string, value: string) => {
    if (written[name] === value) return;
    written[name] = value;
    root.style.setProperty(name, value);
  };

  const sample = () => {
    frame = 0;
    const active = document.activeElement;
    const editable = isEditable(active as HTMLInputElement | null);
    const h = vv ? vv.height : window.innerHeight;
    still = Math.abs(h - lastH) < 0.5 ? still + 1 : 0;
    lastH = h;
    const scale = vv?.scale ?? 1;
    baseline = nextBaseline(baseline, { width: window.innerWidth, innerHeight: window.innerHeight, scale, editable, stable: still >= 1 });
    // Desktop (a fine pointer) and browsers without the API keep the closed values: a window resized with a field
    // focused is not a keyboard.
    const next =
      vv && touch.matches
        ? keyboardState({ innerHeight: window.innerHeight, vvHeight: vv.height, vvTop: vv.offsetTop, scale, baseline: baseline!.h, editable })
        : { ...CLOSED, vvh: Math.round(window.innerHeight), focused: editable };
    put("--vvh", `${next.vvh}px`);
    put("--vv-top", `${next.top}px`);
    put("--kb", `${next.kb}px`);
    if (next.open !== state.open) {
      if (next.open) root.setAttribute("data-kb", "open");
      else root.removeAttribute("data-kb");
      if (next.open) pendingReveal = true;
    }
    if (!sameKeyboard(next, state)) {
      state = next;
      subs.forEach((cb) => cb());
    }
    // The keyboard animates over several frames and the browser reports it late: keep sampling until the height has
    // held for two frames (at most about a second), then bring a covered field into view once.
    if (still < 2 && settle < 60) {
      settle++;
      frame = requestAnimationFrame(sample);
      return;
    }
    settle = 0;
    if (pendingReveal) {
      pendingReveal = false;
      if (state.open && vv && active instanceof Element && isEditable(active as HTMLInputElement)) reveal(active, vv);
    }
  };

  const schedule = () => {
    settle = 0;
    if (!frame) frame = requestAnimationFrame(sample);
  };
  const onFocus = () => {
    // Moving between fields with the keyboard up: the new one may sit under it.
    if (state.open) pendingReveal = true;
    schedule();
  };
  const onRotate = () => {
    baseline = null;
    schedule();
  };
  const onVisible = () => {
    if (!document.hidden) schedule();
  };

  vv?.addEventListener("resize", schedule);
  vv?.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  window.addEventListener("orientationchange", onRotate);
  window.addEventListener("pageshow", schedule);
  document.addEventListener("visibilitychange", onVisible);
  document.addEventListener("focusin", onFocus);
  document.addEventListener("focusout", schedule);
  touch.addEventListener("change", schedule);
  sample();

  return () => {
    cancelAnimationFrame(frame);
    vv?.removeEventListener("resize", schedule);
    vv?.removeEventListener("scroll", schedule);
    window.removeEventListener("resize", schedule);
    window.removeEventListener("orientationchange", onRotate);
    window.removeEventListener("pageshow", schedule);
    document.removeEventListener("visibilitychange", onVisible);
    document.removeEventListener("focusin", onFocus);
    document.removeEventListener("focusout", schedule);
    touch.removeEventListener("change", schedule);
    root.removeAttribute("data-kb");
    for (const name of Object.keys(written)) root.style.removeProperty(name);
    state = CLOSED;
    subs.forEach((cb) => cb());
  };
}
