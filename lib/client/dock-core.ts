/**
 * R1620: the dynamic Liquid Glass dock, the phone tab bar's pure rules. The Android app uses the same numbers
 * (R-APP53), so both bars fold and open alike: the person's dock preferences, the order of the five tabs, the scroll
 * progress (0 the full pill, 1 the single circle), how it settles, and the geometry at any progress. No window, no
 * clock: callers pass the scroll position and the time.
 */
import { SPRING_TABBAR } from "@/lib/motion/tokens";

export const DOCK_QUICKS = ["home", "create", "calendar", "inbox", "analytics"] as const;
export const DOCK_MODES = ["dynamic", "expanded"] as const;
export const DOCK_MOTIONS = ["spring", "smooth", "reduced"] as const;
export const DOCK_LOOKS = ["glass", "solid"] as const;
export type DockQuick = (typeof DOCK_QUICKS)[number];
export type DockMode = (typeof DOCK_MODES)[number];
export type DockMotion = (typeof DOCK_MOTIONS)[number];
export type DockLook = (typeof DOCK_LOOKS)[number];
export interface DockPrefs {
  mode: DockMode;
  quick: DockQuick;
  motion: DockMotion;
  look: DockLook;
  /** When the person last changed it (ISO); the newer of this device's copy and the account's wins. */
  at: string | null;
}
export type DockPatch = Partial<Pick<DockPrefs, "mode" | "quick" | "motion" | "look">>;
export const DOCK_DEFAULT: DockPrefs = { mode: "dynamic", quick: "create", motion: "spring", look: "glass", at: null };

/** Bump when the dock changes enough to announce it again. */
export const DOCK_INTRO_VERSION = 1;
export type DockIntroState = "dismissed" | "customized";
export type DockIntro = { v: number; state: DockIntroState; at: string };

export const DOCK_HREF: Record<DockQuick, string> = { home: "/home", create: "/create", calendar: "/calendar", inbox: "/inbox", analytics: "/analytics" };

const oneOf = <T extends string>(list: readonly T[], v: unknown, d: T): T => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : d);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const isIso = (v: unknown): v is string => typeof v === "string" && ISO.test(v) && !Number.isNaN(Date.parse(v));

/** Whatever was stored (or sent) as the dock: absent or unknown values fall back to the defaults, never a throw. */
export function parseDock(v: unknown): DockPrefs {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  return {
    mode: oneOf(DOCK_MODES, o.mode, DOCK_DEFAULT.mode),
    quick: oneOf(DOCK_QUICKS, o.quick, DOCK_DEFAULT.quick),
    motion: oneOf(DOCK_MOTIONS, o.motion, DOCK_DEFAULT.motion),
    look: oneOf(DOCK_LOOKS, o.look, DOCK_DEFAULT.look),
    at: isIso(o.at) ? o.at : null,
  };
}

export function parseDockIntro(v: unknown): DockIntro | undefined {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || typeof o.v !== "number" || !Number.isFinite(o.v)) return undefined;
  if (o.state !== "dismissed" && o.state !== "customized") return undefined;
  return { v: o.v, state: o.state, at: typeof o.at === "string" ? o.at : "" };
}

/** The announcement is due until it is answered (on any device) for this DOCK_INTRO_VERSION. */
export const dockIntroDue = (i: DockIntro | undefined) => !i || i.v < DOCK_INTRO_VERSION;

/** A change (or "reset", back to the defaults) stamped `at`. */
export function applyDock(p: DockPrefs, change: DockPatch | "reset", at: string): DockPrefs {
  if (change === "reset") return { ...DOCK_DEFAULT, at };
  return { ...parseDock({ ...p, ...change }), at };
}

/** This device's copy against the account's: the newer `at` wins, and the account wins a tie or an unstamped copy. */
export function newestDock(local: DockPrefs | null, account: DockPrefs): DockPrefs {
  if (!local?.at) return account;
  if (!account.at) return local;
  return Date.parse(local.at) > Date.parse(account.at) ? local : account;
}

/** GET /api/me/dock (and PUT's answer): the dock and whether the announcement was answered. */
export function dockAnswer(dock: DockPrefs | undefined, intro: DockIntro | undefined) {
  const d = parseDock(dock);
  return { dock: { mode: d.mode, quick: d.quick, motion: d.motion, look: d.look, at: d.at }, intro: { version: DOCK_INTRO_VERSION, seen: !dockIntroDue(intro) } };
}

/**
 * The five, left to right: the quick action in the centre slot, the other four in their home order around it (two
 * each side). The quick action is what the folded circle shows; the page you are on is marked separately.
 */
export function dockOrder(quick: DockQuick): DockQuick[] {
  const rest = DOCK_QUICKS.filter((q) => q !== quick);
  return [rest[0]!, rest[1]!, quick, rest[2]!, rest[3]!];
}
export const dockHrefs = (quick: DockQuick) => dockOrder(quick).map((q) => DOCK_HREF[q]);

/** Every number of the motion model (CONTRACT.md); the Android app holds the same. */
export const DOCK = {
  /** px in one direction, from where the direction last changed, before scrolling moves the dock */
  threshold: 10,
  /** px of reading down that fold it fully, and of scrolling up that open it fully */
  down: 220,
  up: 120,
  /** ms without a scroll before it settles */
  idle: 140,
  /** px/ms: faster than this, it settles the way it was going; slower, to the nearer end */
  flingV: 0.3,
  /** above this it is always open (px from the top) */
  top: 24,
  /** a page shorter than this many viewports never folds it */
  minPage: 1.25,
  circle: 60,
  height: 60,
  maxWidth: 440,
  /** side items fade out by this progress, the bar's own scale reaches its floor by scaleUntil */
  fadeBy: 0.7,
  scaleUntil: 0.35,
  barScale: 0.92,
  sideScale: 0.6,
  /** side items stop taking taps past this progress */
  tapsUntil: 0.15,
  swipeUp: 16,
  longPress: 500,
  smooth: { ms: 260, bezier: [0.22, 1, 0.36, 1] as const },
  fadeMs: 120,
} as const;

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

export type DockScroll = {
  /** progress, 0 open .. 1 folded */
  p: number;
  y: number;
  t: number;
  /** where the direction last changed */
  turn: number;
  dir: -1 | 0 | 1;
  /** past the threshold since the last turn */
  armed: boolean;
  /** px/ms, smoothed */
  v: number;
};
export const dockScrollAt = (y: number, t: number, p = 0): DockScroll => ({ p, y, t, turn: y, dir: 0, armed: false, v: 0 });

/** The page's scroll, without overscroll: iOS's rubber band (negative, or past the end) never moves the dock. */
export const dockY = (scrollY: number, scrollHeight: number, viewport: number) => Math.min(Math.max(0, scrollY), Math.max(0, scrollHeight - viewport));

/**
 * One scroll sample. Reading down folds it (p += dy / 220), scrolling up opens it faster (p -= dy / 120); a fast
 * scroll is a fast fold because it is the same mapping. Nothing moves until the scroll has gone 10px one way from
 * the last turn (finger jitter); a turn keeps p where it is and runs back from there, never from an end.
 */
export function dockStep(s: DockScroll, y: number, t: number): DockScroll {
  const dy = y - s.y;
  const dt = t - s.t;
  const v = dt > 0 ? 0.6 * (dy / dt) + 0.4 * s.v : s.v;
  if (dy === 0) return { ...s, t, v };
  const dir = dy > 0 ? 1 : -1;
  let { turn, armed, p } = s;
  if (dir !== s.dir) {
    // the first move ever counts from where the scroll started, a turn from the point it turned at
    turn = s.dir === 0 ? s.turn : s.y;
    armed = false;
  }
  let move = dy;
  if (!armed) {
    const past = Math.abs(y - turn) - DOCK.threshold;
    if (past <= 0) return { p, y, t, turn, dir, armed, v };
    armed = true;
    move = dir * Math.min(past, Math.abs(dy));
  }
  p = clamp01(p + (move > 0 ? move / DOCK.down : move / DOCK.up));
  return { p, y, t, turn, dir, armed, v };
}

/** Where a still scroll settles: the way it was going after a fast scroll, else the nearer end. */
export function dockSettleTarget(p: number, v: number): 0 | 1 {
  if (Math.abs(v) > DOCK.flingV) return v > 0 ? 1 : 0;
  return p >= 0.5 ? 1 : 0;
}

/** When the dock is held open whatever the scroll does. */
export function dockForcedOpen(o: { y: number; scrollHeight: number; viewport: number; mode: DockMode; keyboard?: boolean; assistive?: boolean }): boolean {
  return o.mode === "expanded" || !!o.keyboard || !!o.assistive || o.y < DOCK.top || o.scrollHeight < DOCK.minPage * o.viewport;
}

/**
 * The dock at progress p for a full pill `full` px wide: the bar's width (pill to circle, the height and the round
 * ends stay, so it ends a circle), the bar's own scale (the old compact 0.92, now the start of the fold), and each of
 * the five items: the four side ones move to the centre, shrink to 0.6 and are gone by p 0.7; the centre never moves.
 * `inset` is the bar's border and padding on both sides together (the items' track is the rest).
 */
export function dockGeometry(p: number, full: number, inset = 14) {
  const q = clamp01(p);
  const w = full + (DOCK.circle - full) * q;
  const scale = 1 - (1 - DOCK.barScale) * Math.min(1, q / DOCK.scaleUntil);
  const sideScale = 1 - (1 - DOCK.sideScale) * q;
  const sideOpacity = Math.max(0, 1 - q / DOCK.fadeBy);
  const slot = Math.max(0, full - inset) / 5;
  const items = [0, 1, 2, 3, 4].map((i) => (i === 2 ? { x: 0, scale: 1, opacity: 1 } : { x: -(i - 2) * slot * q, scale: sideScale, opacity: sideOpacity }));
  return { w, h: DOCK.height, radius: DOCK.height / 2, scale, sideScale, sideOpacity, slot, items, sidesTap: q <= DOCK.tapsUntil };
}

/** The full pill's width on a screen this wide (12px off each edge, or the notch, never past 440). */
export const dockFullWidth = (viewport: number, edge = 12) => Math.min(viewport - 2 * edge, DOCK.maxWidth);

/** One step of the settle spring (SPRING_TABBAR), in seconds, sub-stepped for stability. */
export function dockSpring(x: number, v: number, target: number, dt: number) {
  const k = SPRING_TABBAR.stiffness;
  const c = 2 * SPRING_TABBAR.ratio * Math.sqrt(k);
  let left = Math.min(dt, 0.064);
  while (left > 0) {
    const h = Math.min(left, 1 / 240);
    v += (-k * (x - target) - c * v) * h;
    x += v * h;
    left -= h;
  }
  const done = Math.abs(x - target) < 0.001 && Math.abs(v) < 0.01;
  return { x: done ? target : x, v: done ? 0 : v, done };
}

/** cubic-bezier(x1, y1, x2, y2) at time u (0..1), as CSS evaluates it. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const bx = (t: number) => 3 * x1 * t * (1 - t) ** 2 + 3 * x2 * t * t * (1 - t) + t ** 3;
  const by = (t: number) => 3 * y1 * t * (1 - t) ** 2 + 3 * y2 * t * t * (1 - t) + t ** 3;
  const dx = (t: number) => 3 * x1 * (1 - t) ** 2 + 6 * (x2 - x1) * t * (1 - t) + 3 * (1 - x2) * t * t;
  return (u: number) => {
    if (u <= 0) return 0;
    if (u >= 1) return 1;
    let t = u;
    for (let i = 0; i < 8; i++) {
      const d = dx(t);
      if (Math.abs(d) < 1e-6) break;
      t -= (bx(t) - u) / d;
      t = clamp01(t);
    }
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 20 && Math.abs(bx(t) - u) > 1e-5; i++) {
      if (bx(t) < u) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return by(t);
  };
}
export const dockEase = cubicBezier(...DOCK.smooth.bezier);

/** The "smooth" settle at ms since it started: 260ms on the ease, no overshoot. */
export function dockSmooth(from: number, to: number, ms: number) {
  const u = Math.min(1, Math.max(0, ms / DOCK.smooth.ms));
  return { x: from + (to - from) * dockEase(u), done: u >= 1 };
}

/** Low-end phones swap the blur for a denser tint while the dock moves. */
export const dockLowEnd = (cores: number | undefined, memoryGb: number | undefined) => (cores !== undefined && cores > 0 && cores <= 4) || (memoryGb !== undefined && memoryGb > 0 && memoryGb <= 4);
