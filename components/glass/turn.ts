"use client";
import { flushSync } from "react-dom";
import { hasWebGL2, loadSweep } from "./lazy";
import type * as SweepKit from "./kit/sweep";

/*
 * R1503: the kit's Sweep (components/liquid-glass/glass-sweep.ts) wherever a job is done and the screen becomes
 * another: a post goes out or is booked, a batch is booked, a send finishes everywhere, Liquid Glass goes on or off.
 * A ring of colour leaves what was pressed and the new screen is there behind it. Only on Liquid Glass (or, with
 * `always`, while turning it on), with WebGL2, view transitions and motion allowed. Anywhere else, and whenever the
 * wave can't play, the screen changes at once, as it always has. A job that fails never turns anything.
 *
 * The wave's code is fetched while the job runs (beginTurn), never on classic, and a finished job never waits for
 * it longer than TURN_WAIT_MS. The kit's wave gathers only once the job is done, so nothing is added to a job that
 * runs: the turn takes about a second and a half after it, and a press, a wheel or a key ends it at once.
 */

type Sweep = typeof SweepKit;
let mod: Sweep | null = null;
let loading: Promise<Sweep | null> | null = null;
const fetchSweep = () =>
  (loading ??= loadSweep().then(
    (m) => (mod = m),
    () => {
      loading = null;
      return null;
    },
  ));

/** How long a finished job waits for the wave's code before its screen just changes (ms). */
export const TURN_WAIT_MS = 700;
/** The new screen is put in by then even if the wave never got to it (a stalled frame, a hidden tab), ms. */
export const TURN_LATE_MS = 3000;
/** A press this recent is the one the job was started from (ms). */
const PRESS_MS = 2000;

const PRESSABLE = 'button, a[href], label, input, select, [role="button"], [role="radio"], [role="tab"], [role="switch"], [role="menuitem"], [role="option"]';
let pressed: { el: Element; at: number } | null = null;
if (typeof window !== "undefined") {
  window.addEventListener(
    "click",
    (e) => {
      const el = e.target instanceof Element ? e.target.closest(PRESSABLE) : null;
      if (el) pressed = { el, at: performance.now() };
    },
    { capture: true, passive: true },
  );
}

/** What the ring leaves from: on screen and at least a fingertip across. A hidden radio gives its label. */
function shown(el: Element | null | undefined): Element | null {
  if (!el?.isConnected) return null;
  const box = el instanceof HTMLInputElement ? (el.closest("label") ?? el) : el;
  const r = box.getBoundingClientRect();
  if (r.width < 8 || r.height < 8 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return null;
  return box;
}

/** The control the job was started from: the last press, or the focused control (a key press). */
function recent(): Element | null {
  if (pressed && performance.now() - pressed.at < PRESS_MS) return shown(pressed.el);
  const f = document.activeElement;
  return f && f !== document.body && f.matches(PRESSABLE) ? shown(f) : null;
}

/** Whether a turn can play now. `always`: even before the page is on Liquid Glass (turning it on). */
export function canTurn(always = false): boolean {
  if (typeof document === "undefined" || document.hidden) return false;
  if (!always && document.documentElement.dataset.ui !== "glass") return false;
  return typeof document.startViewTransition === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches && hasWebGL2();
}

/** Fetch the wave ahead (a screen whose job will end in a turn, a pointer on the glass choice). Nothing on classic. */
export function warmTurn(always = false) {
  if (canTurn(always)) void fetchSweep();
}

export type Turn = (change: () => void) => Promise<void>;

/**
 * Call as a job starts, inside its press: remembers what was pressed and fetches the wave while the job runs.
 * Returns the turn for when the job is done: `await turn(() => setPhase("done"))`. A failed job just never calls it.
 * `press: false` for a change nobody made on this screen (the OS, another tab): the ring opens from the middle.
 */
export function beginTurn(opts: { always?: boolean; control?: Element | null; press?: boolean } = {}): Turn {
  const always = !!opts.always;
  if (!canTurn(always)) return async (change) => change();
  const control = shown(opts.control) ?? (opts.press === false ? null : recent());
  // One press starts one job: a later turn in the same moment (a send that ends) doesn't leave from it again.
  pressed = null;
  const ready = fetchSweep().then((m) => {
    // The wave's programs are made while the job runs, not in the first frames of the turn.
    try {
      m?.warmSweep();
    } catch {}
    return m;
  });
  return (change) => turnPage(change, { always, control, ready });
}

/**
 * Puts the new screen in (`change`) behind the wave, a ring out of `control` (or the middle of the screen), or at
 * once where no wave can play. Resolves once `change` has run; rejects only if `change` throws. Call it once a
 * job's answer is in (after an await), never while React renders or in an effect's body: `change` runs in flushSync.
 */
export async function turnPage(change: () => void, opts: { always?: boolean; control?: Element | null; ready?: Promise<Sweep | null> } = {}): Promise<void> {
  const always = !!opts.always;
  if (!canTurn(always)) return change();
  const m = mod ?? (await Promise.race([opts.ready ?? fetchSweep(), wait(TURN_WAIT_MS).then(() => null)]));
  if (!m || !canTurn(always)) return change();
  const control = shown(opts.control);
  return new Promise<void>((resolve, reject) => {
    let ran = false;
    let late = 0;
    const apply = () => {
      if (ran) return;
      ran = true;
      window.clearTimeout(late);
      try {
        // Inside the view transition: the new screen has to be in the page when this returns.
        flushSync(change);
        resolve();
      } catch (e) {
        reject(e);
      }
    };
    let played = false;
    try {
      const from = control ? m.sweepFrom(control, "center") : { at: { x: innerWidth / 2, y: innerHeight / 2 }, from: "center" as const };
      // Glass shows the page through it: kept clear of the ring, it would be a hole in it (the kit's own rule).
      const clear = !!control && (control.hasAttribute("data-glass-host") || !!control.querySelector("[data-glass-host]"));
      played = m.sweepPage({ ...from, ...(clear ? { under: null } : {}), work: Promise.resolve(), change: apply });
    } catch {
      played = false;
    }
    if (!played) return apply();
    if (!ran) late = window.setTimeout(apply, TURN_LATE_MS);
  });
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
