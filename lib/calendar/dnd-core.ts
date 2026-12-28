/**
 * R1603: Calendar drag and drop as plans, pure so every input (mouse, a long press, Move up/down, keyboard, the
 * menu) makes the same plan and tests need no browser. A plan lists only the posts that really change; nothing else
 * on the calendar ever moves. Every plan is saved through POST /api/schedule/move (checked there again).
 *  - Drop on a day: each item keeps its time of day (several selected items move by the same number of days).
 *  - Drop on an hour (Day view): that hour, keeping the minutes (selected items move by the same time).
 *  - Reorder in a day: the day's times stay, dealt out again in the new order (lib/schedule/board-core.ts rules).
 *  - Split items move all their parts by the same shift.
 */
import { addDaysKey, dayKey, fromTzParts, partsInTz } from "@/lib/client/tz";
import { daysBetween } from "./range";

export type DragItem = { id: string; at: string; title?: string | null; parts?: { id: string; at: string | null }[] };
export type PlanMove = { postId: string; from: string; to: string };
export type MovePlan = { moves: PlanMove[]; kind: "day" | "hour" | "order" };

const LEAD_MS = 60_000;

function shiftDaysIso(iso: string, n: number, tz: string): string {
  if (!n) return iso;
  const p = partsInTz(new Date(iso), tz);
  const key = addDaysKey(`${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`, n);
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  return fromTzParts(y, m, d, p.h, p.min, tz).toISOString();
}

/** Every post an item stands for, with its time now. */
const postsOf = (it: DragItem): { id: string; at: string }[] => (it.parts?.length ? it.parts.filter((x): x is { id: string; at: string } => !!x.at) : [{ id: it.id, at: it.at }]);

function collect(items: readonly DragItem[], to: (at: string, it: DragItem) => string): PlanMove[] {
  const out: PlanMove[] = [];
  const seen = new Set<string>();
  for (const it of items)
    for (const p of postsOf(it)) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      const next = to(p.at, it);
      if (new Date(next).getTime() !== new Date(p.at).getTime()) out.push({ postId: p.id, from: p.at, to: next });
    }
  return out;
}

/** The items a drag carries: the dragged one, plus the selection when the dragged one is part of it. */
export function carried<I extends { id: string }>(dragged: I, selected: ReadonlySet<string>, all: readonly I[]): I[] {
  if (!selected.has(dragged.id) || selected.size < 2) return [dragged];
  return [dragged, ...all.filter((x) => x.id !== dragged.id && selected.has(x.id))];
}

/** Drop on a day: the dragged item lands on `day`, the others it carries move the same number of days. */
export function planDay(dragged: DragItem, items: readonly DragItem[], day: string, tz: string): MovePlan {
  const n = daysBetween(dayKey(new Date(dragged.at), tz), day);
  return { kind: "day", moves: n ? collect(items, (at) => shiftDaysIso(at, n, tz)) : [] };
}

/** Drop on an hour of `day`: the dragged item takes that hour with its own minutes; the others shift by the same time. */
export function planHour(dragged: DragItem, items: readonly DragItem[], day: string, hour: number, tz: string): MovePlan {
  const was = partsInTz(new Date(dragged.at), tz);
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const delta = fromTzParts(y, m, d, hour, was.min, tz).getTime() - new Date(dragged.at).getTime();
  return { kind: "hour", moves: delta ? collect(items, (at) => new Date(new Date(at).getTime() + delta).toISOString()) : [] };
}

/**
 * Reorder one day: `dayItems` in time order, the item `id` put at `index`. The day's times, earliest first, are
 * handed out again in the new order (an item's other parts shift with its lead).
 */
export function planOrder(dayItems: readonly DragItem[], id: string, index: number): MovePlan {
  const from = dayItems.findIndex((x) => x.id === id);
  if (from < 0) return { kind: "order", moves: [] };
  const order = [...dayItems];
  const [x] = order.splice(from, 1);
  order.splice(Math.max(0, Math.min(order.length, index)), 0, x!);
  const slots = dayItems.map((i) => i.at).sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
  const target = new Map(order.map((it, i) => [it.id, slots[i]!]));
  return {
    kind: "order",
    moves: collect(order, (at, it) => {
      const delta = new Date(target.get(it.id)!).getTime() - new Date(it.at).getTime();
      return new Date(new Date(at).getTime() + delta).toISOString();
    }),
  };
}

/** Move up / Move down inside a day (keyboard and no-drag alternative). */
export const planStep = (dayItems: readonly DragItem[], id: string, dir: -1 | 1): MovePlan => {
  const i = dayItems.findIndex((x) => x.id === id);
  return i < 0 ? { kind: "order", moves: [] } : planOrder(dayItems, id, i + dir);
};

/** Where a drop between cards lands: before the card under the pointer, or at the end. */
export function indexBefore(dayItems: readonly { id: string }[], beforeId: string | null, draggedId: string): number {
  const rest = dayItems.filter((x) => x.id !== draggedId);
  if (!beforeId) return rest.length;
  const i = rest.findIndex((x) => x.id === beforeId);
  return i < 0 ? rest.length : i;
}

/** Why a plan can't be sent as it is (a time already gone), else null. */
export function planProblem(plan: MovePlan, now = Date.now()): string | null {
  if (!plan.moves.length) return null;
  if (plan.moves.some((m) => new Date(m.to).getTime() < now + LEAD_MS)) return "That time has already passed. Pick a later one.";
  return null;
}

export type DryAnswer = { moved: { postId: string; from: string | null; to: string }[]; unconfirmed?: string[]; conflicts?: { days: { day: string }[] } };

/** A single post landing where nothing clashes saves at once (with Undo); anything bigger shows the proposal first. */
export const needsConfirm = (plan: MovePlan, dry: DryAnswer | null) => plan.moves.length > 1 || !dry || (dry.unconfirmed?.length ?? 0) > 0 || (dry.conflicts?.days.length ?? 0) > 0;

/** The body POST /api/schedule/move takes for a plan. */
export const moveBody = (plan: MovePlan, o: { dryRun?: boolean; confirmedDays?: readonly string[]; updatedAt?: (id: string) => string | undefined } = {}) => ({
  moves: plan.moves.map((m) => ({ postId: m.postId, scheduledAt: m.to, ...(o.updatedAt?.(m.postId) ? { expectedUpdatedAt: o.updatedAt(m.postId) } : {}) })),
  ...(o.confirmedDays?.length ? { confirmedDays: [...o.confirmedDays] } : {}),
  ...(o.dryRun ? { dryRun: true } : {}),
});

/** Select mode: a tap adds or takes away an item. */
export function toggle(set: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** What the toast says after a plan saved. */
export function movedLine(n: number, when: string | null): string {
  if (n === 1) return when ? `Moved to ${when}.` : "Moved.";
  return `Moved ${n} posts.`;
}
