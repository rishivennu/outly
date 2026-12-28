/**
 * R1603: the Calendar's three layouts (Calendar, Grid, Stack) over one date range. Pure and client-safe.
 * The layout only changes how the posts are drawn; the range (day, week, month or what's coming up), the anchor
 * day and the filters stay, so switching never loads other posts or loses the place.
 * Each pair maps to one of the older views (lib/calendar/range.ts VIEWS) for loading, so the windows, the cache and
 * the server stay the same: Grid or Stack over a month loads the calendar month (the old Gallery), Calendar over a
 * month loads the 6-week grid.
 */
import { PHONE_MAX } from "./filters";
import { isView, type CalView } from "./range";

export const LAYOUTS = ["calendar", "grid", "stack"] as const;
export type Layout = (typeof LAYOUTS)[number];
export const LAYOUT_LABEL: Record<Layout, string> = { calendar: "Calendar", grid: "Grid", stack: "Stack" };
export const SPANS = ["day", "week", "month", "upcoming"] as const;
export type Span = (typeof SPANS)[number];
export const SPAN_LABEL: Record<Span, string> = { day: "Day", week: "Week", month: "Month", upcoming: "Upcoming" };
export type LayoutState = { layout: Layout; span: Span };

export const isLayout = (v: unknown): v is Layout => typeof v === "string" && (LAYOUTS as readonly string[]).includes(v);
export const isSpan = (v: unknown): v is Span => typeof v === "string" && (SPANS as readonly string[]).includes(v);

/** A calendar grid has no "what's coming up"; Grid and Stack have all four. */
export const spansFor = (layout: Layout): readonly Span[] => (layout === "calendar" ? ["day", "week", "month"] : SPANS);

/** The older view that loads (and labels) this layout and range. */
export function dataView(s: LayoutState): CalView {
  if (s.span === "upcoming") return s.layout === "calendar" ? "week" : "upcoming";
  if (s.span === "month" && s.layout !== "calendar") return "gallery";
  return s.span;
}

/** A view saved before R1603 (or by another tab) as a layout and range. */
export function fromView(v: CalView): LayoutState {
  if (v === "gallery") return { layout: "grid", span: "month" };
  if (v === "upcoming") return { layout: "stack", span: "upcoming" };
  return { layout: "calendar", span: v };
}

export const layoutKey = (s: LayoutState) => `${s.layout}:${s.span}`;

/** "grid:week" as saved now, or an old view name ("gallery"); anything else is null. */
export function parseLayout(raw: unknown): LayoutState | null {
  if (typeof raw !== "string") return null;
  if (isView(raw)) return fromView(raw);
  const [l, s] = raw.split(":");
  if (!isLayout(l) || !isSpan(s) || !spansFor(l).includes(s)) return null;
  return { layout: l, span: s };
}

/** Nothing saved: a phone starts on the Stack of what's coming up, anything wider on the week's calendar. */
export function defaultLayout(width: number, saved: unknown): LayoutState {
  return parseLayout(saved) ?? (width > 0 && width <= PHONE_MAX ? { layout: "stack", span: "upcoming" } : { layout: "calendar", span: "week" });
}

/** Another layout keeps the range when it can (Calendar has no Upcoming: it shows the week). */
export function switchLayout(cur: LayoutState, layout: Layout): LayoutState {
  return { layout, span: spansFor(layout).includes(cur.span) ? cur.span : "week" };
}

export const switchSpan = (cur: LayoutState, span: Span): LayoutState => (spansFor(cur.layout).includes(span) ? { layout: cur.layout, span } : cur);

/** Window scroll to bring back after a switch: the same offset, never past the new page's end. */
export const restoreScroll = (saved: number, pageHeight: number, viewport: number) => Math.max(0, Math.min(saved, Math.max(0, pageHeight - viewport)));
