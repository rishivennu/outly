/**
 * R1626: the desktop dock's magnification as plain numbers (components/ui/motion/Dock.tsx runs it, no React here).
 *
 * It used to widen every icon's box with its own spring. The bar grew with them, and each new width made the glass
 * draw a new lens (LiquidGlass.tsx), about forty of them for one pass of the pointer, on top of a style and layout
 * pass for twenty springs a frame. Now nothing changes size: every place in the bar keeps its 44px, and the icons
 * only move and scale, which costs the browser no layout and the glass no new lens. As on a Mac, the icon under the
 * pointer grows the most, its neighbours a little less, and they step aside to make room.
 */
export const DOCK_FX = {
  /** The tile under the pointer, and the icon inside it (22px at rest, 32 at its largest). */
  tile: 1.12,
  icon: 1.3,
  /** px from the pointer at which an icon stops growing. */
  reach: 140,
  /** px over which stepping aside dies out past the reach, and near the ends of the bar (where `spare` px are left). */
  fade: 280,
  end: 132,
  spare: 36,
  /** How quickly the effect follows (ms to cover about two thirds of the way): the pointer, coming in, going out. */
  follow: 34,
  grow: 60,
  shrink: 80,
} as const;

/**
 * Where one icon stands for a pointer at `x`, all in px along the bar at rest; `first` and `last` are its end icons.
 * The step aside adds up the growth between the pointer and the icon, so the gaps next to the pointer stay as they
 * were, and the icons further out close up again: the ends of the bar stay inside the glass.
 */
export function dockPose(c: number, x: number, first: number, last: number) {
  const { tile, reach, fade, end, spare } = DOCK_FX;
  const a = Math.abs(c - x);
  const inside = a < reach;
  const near = inside ? (1 + Math.cos((Math.PI * a) / reach)) / 2 : 0;
  const grown = ((tile - 1) / 2) * (inside ? a + (reach / Math.PI) * Math.sin((Math.PI * a) / reach) : reach * Math.max(0, 1 - (a - reach) / fade));
  const room = Math.min(1, ((c < x ? c - first : last - c) + spare) / end);
  return { near, shift: Math.sign(c - x) * grown * Math.max(0, room) };
}

/** One frame of following: the same path whatever the frame rate, and it never overshoots. */
export const dockFollow = (from: number, to: number, dt: number, ms: number) => to + (from - to) * Math.exp(-dt / ms);
