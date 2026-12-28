/**
 * R1601: the batch board's rules, pure so the screens and the tests share them.
 *  - Reorder: the content order changes, the slot sequence stays. The times the batch holds, earliest first, are dealt
 *    out again in the new order (five reels in a row, the fifth dragged to the top: it takes the first slot and the
 *    other four shift down one). The plan is then checked again with the current rules.
 *  - Move slot: one item gets another date or time; the board then reads in time order.
 *  - Undo is a history of whole board states; Reset order goes back to the order the items came in.
 */

export type BoardState = { order: string[]; at: Record<string, string | null>; pinned: Record<string, boolean> };
export type History = { past: BoardState[]; present: BoardState; initial: BoardState };
export const HISTORY_MAX = 50;

export const boardOf = (items: readonly { id: string; at: string | null; pinned?: boolean }[]): BoardState => ({
  order: items.map((i) => i.id),
  at: Object.fromEntries(items.map((i) => [i.id, i.at])),
  pinned: Object.fromEntries(items.map((i) => [i.id, !!i.pinned])),
});

/** `order` with the item at `from` taken out and put back at `to` (clamped). */
export function moveIndex<T>(order: readonly T[], from: number, to: number): T[] {
  const out = [...order];
  if (from < 0 || from >= out.length) return out;
  const [x] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, to)), 0, x!);
  return out;
}

const ms = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : Infinity);

/** The board's times, earliest first (items without a time go last). */
export const slotSequence = (s: BoardState): (string | null)[] => s.order.map((id) => s.at[id] ?? null).sort((a, b) => ms(a) - ms(b));

/** Reorder: `order` is the new content order; each position takes the slot sequence's time at that position. */
export function reorder(s: BoardState, order: readonly string[]): BoardState {
  const same = order.length === s.order.length && order.every((id) => id in s.at);
  if (!same) return s;
  const slots = slotSequence(s);
  return { order: [...order], at: Object.fromEntries(order.map((id, i) => [id, slots[i] ?? null])), pinned: { ...s.pinned } };
}

/** Move slot: one item to another time (pinned: the creator's own pick); the order follows the times again. */
export function moveSlot(s: BoardState, id: string, at: string): BoardState {
  if (!(id in s.at) || Number.isNaN(new Date(at).getTime())) return s;
  const times = { ...s.at, [id]: at };
  const index = new Map(s.order.map((x, i) => [x, i]));
  const order = [...s.order].sort((a, b) => ms(times[a]) - ms(times[b]) || index.get(a)! - index.get(b)!);
  return { order, at: times, pinned: { ...s.pinned, [id]: true } };
}

export const sameBoard = (a: BoardState, b: BoardState) => a.order.join("|") === b.order.join("|") && a.order.every((id) => (a.at[id] ?? null) === (b.at[id] ?? null) && !!a.pinned[id] === !!b.pinned[id]);

export const historyOf = (s: BoardState): History => ({ past: [], present: s, initial: s });

/** A new state on top of the history (a no-op change adds nothing). */
export function push(h: History, next: BoardState): History {
  if (sameBoard(h.present, next)) return h;
  return { past: [...h.past, h.present].slice(-HISTORY_MAX), present: next, initial: h.initial };
}

export function undo(h: History): History {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1]!, initial: h.initial };
}

/** Reset order: the order the items came in, the current slot sequence dealt out to it (undoable). */
export const resetOrder = (h: History): History => push(h, reorder(h.present, h.initial.order.filter((id) => id in h.present.at)));

export const canUndo = (h: History) => h.past.length > 0;
export const orderChanged = (h: History) => h.present.order.join("|") !== h.initial.order.filter((id) => id in h.present.at).join("|");

/* ---------- input ---------- */

/** Touch drag starts after a still press this long; moving first means the finger is scrolling. */
export const LONG_PRESS_MS = 350;
export const PRESS_SLOP_PX = 8;

export type PressIntent = "wait" | "drag" | "scroll";
/** A touch press so far: still waiting, a drag (held still long enough), or a scroll (moved before that). */
export function pressIntent(elapsedMs: number, dx: number, dy: number): PressIntent {
  if (Math.hypot(dx, dy) > PRESS_SLOP_PX) return elapsedMs >= LONG_PRESS_MS ? "drag" : "scroll";
  return elapsedMs >= LONG_PRESS_MS ? "drag" : "wait";
}

/** Pixels a drag scrolls per frame near an edge of the scroller: 0 outside the zone, up to `max` at the very edge. */
export function edgeSpeed(y: number, top: number, bottom: number, zone = 64, max = 18): number {
  if (y < top + zone) return -Math.round(max * Math.min(1, (top + zone - y) / zone));
  if (y > bottom - zone) return Math.round(max * Math.min(1, (y - (bottom - zone)) / zone));
  return 0;
}

/** Which slot a pointer at `y` is over, given each card's vertical middle (in order). */
export function dropIndex(y: number, middles: readonly number[]): number {
  let i = 0;
  while (i < middles.length && y > middles[i]!) i++;
  return i;
}

export type KeyStep = { picked: number | null; index: number; done?: "drop" | "cancel" };
/**
 * Keyboard: Space picks the focused card up (or drops it), arrows move it, Enter drops, Escape puts it back where it was.
 * `origin` is where the picked card started, for Escape.
 */
export function keyStep(key: string, st: { picked: number | null; index: number; origin: number | null; count: number }): KeyStep {
  const last = st.count - 1;
  if (st.picked === null) return key === " " || key === "Spacebar" ? { picked: st.index, index: st.index } : { picked: null, index: st.index };
  if (key === "ArrowUp" || key === "ArrowLeft") return { picked: Math.max(0, st.index - 1), index: Math.max(0, st.index - 1) };
  if (key === "ArrowDown" || key === "ArrowRight") return { picked: Math.min(last, st.index + 1), index: Math.min(last, st.index + 1) };
  if (key === "Home") return { picked: 0, index: 0 };
  if (key === "End") return { picked: last, index: last };
  if (key === "Enter" || key === " " || key === "Spacebar") return { picked: null, index: st.index, done: "drop" };
  if (key === "Escape") return { picked: null, index: st.origin ?? st.index, done: "cancel" };
  return { picked: st.picked, index: st.index };
}

/** What a screen reader hears after a move ("Reel 5 moved to position 1 of 5. It now goes out Mon 4 Jan, 7:00 PM."). */
export const moveSay = (title: string, index: number, count: number, when: string | null) => `${title} moved to position ${index + 1} of ${count}.${when ? ` It now goes out ${when}.` : ""}`;
