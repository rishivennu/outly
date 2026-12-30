"use client";
import { useRef } from "react";
import { motion } from "framer-motion";
import { CalendarDays, LayoutGrid, Rows3 } from "lucide-react";
import { ease } from "@/lib/motion/tokens";
import { LAYOUTS, LAYOUT_LABEL, SPAN_LABEL, spansFor, type Layout, type LayoutState, type Span } from "@/lib/calendar/layout-core";
import { cn } from "@/lib/utils";
import { useGlass } from "@/components/glass/UiStyleProvider";
import { GlassLensSlot } from "@/components/glass/lazy";

const ICON = { calendar: CalendarDays, grid: LayoutGrid, stack: Rows3 } as const;
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * R1603: how the Calendar draws its posts (Calendar, Grid, Stack) and over which dates (Day, Week, Month, and
 * Upcoming for Grid and Stack). The date range, the anchor day and the filters stay when the layout changes.
 */
/**
 * R1603 QA: the row wraps instead of squeezing. On a phone the Dates group takes a full row of its own under the
 * layout buttons and the actions (children); wider, everything sits in one line and wraps only when it must.
 * R1625: from 640px up each line fills the row (the dates take what is free; the actions only on a line of their own),
 * and the two groups are 44px tall like the profiles bar: 36px of pill, with the whole height to click (`before`).
 */
export function LayoutSwitch({ value, onLayout, onSpan, children }: { value: LayoutState; onLayout: (l: Layout) => void; onSpan: (s: Span) => void; children?: React.ReactNode }) {
  return (
    <div data-cal-views="" className="flex min-w-0 max-w-full flex-wrap items-center gap-2 max-sm:w-full sm:grow">
      <div role="group" aria-label="Layout" className="inline-flex shrink-0 gap-1 rounded-full bg-secondary/70 p-1 hairline sm:h-11 sm:items-center">
        {LAYOUTS.map((l) => {
          const Icon = ICON[l];
          const on = value.layout === l;
          return (
            <button
              key={l}
              type="button"
              aria-pressed={on}
              aria-label={LAYOUT_LABEL[l]}
              title={LAYOUT_LABEL[l]}
              onClick={() => onLayout(l)}
              className={cn("relative grid h-11 w-11 place-items-center rounded-full before:absolute before:inset-x-0 before:-inset-y-1 sm:h-9 transition-colors duration-200 motion-reduce:transition-none", on ? "bg-[#B5FF00] text-[#173A24]" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground", FOCUS)}
            >
              <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
            </button>
          );
        })}
      </div>
      <SpanSwitch value={value.span} spans={spansFor(value.layout)} onChange={onSpan} />
      {children && <div className="flex shrink-0 items-center gap-2 max-sm:ml-auto sm:grow">{children}</div>}
    </div>
  );
}

/** A radio group like the old view switch: arrows move along it, the pill (or the glass lens) slides to the pick. */
function SpanSwitch({ value, spans, onChange }: { value: Span; spans: readonly Span[]; onChange: (s: Span) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const glass = useGlass();
  const onKey = (e: React.KeyboardEvent) => {
    const i = spans.indexOf(value);
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    const to = e.key === "Home" ? 0 : e.key === "End" ? spans.length - 1 : step ? (i + step + spans.length) % spans.length : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(spans[to]!);
    refs.current[to]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Dates" onKeyDown={onKey} data-glass-host={glass ? "" : undefined} className={cn(glass ? "relative isolate" : "gseg", "inline-flex max-w-full rounded-full bg-secondary/70 p-1 hairline max-sm:order-last max-sm:basis-full sm:h-11 sm:grow-[999] sm:items-center")}>
      {glass && <GlassLensSlot value={value} />}
      {spans.map((s, i) => {
        const on = s === value;
        return (
          <button
            key={s}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(s)}
            className={cn(
              "relative min-h-11 flex-1 whitespace-nowrap rounded-full px-2 text-[13px] font-medium transition-colors duration-200 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring before:absolute before:inset-x-0 before:-inset-y-1 sm:h-9 sm:min-h-0 sm:px-3.5 sm:text-sm",
              on ? "text-foreground" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
            )}
          >
            {on &&
              (glass ? (
                <span data-glass-highlight="" className="absolute inset-0 rounded-full bg-background shadow-sm" aria-hidden="true" />
              ) : (
                <motion.span layoutId="cal-span-pill" className="gseg-pane absolute inset-0 rounded-full bg-background shadow-sm hairline" transition={{ duration: 0.3, ease: ease("swap") }} aria-hidden="true" />
              ))}
            <span className={glass ? "relative z-20" : "relative"}>{SPAN_LABEL[s]}</span>
          </button>
        );
      })}
    </div>
  );
}
