"use client";
import { AlertTriangle, CalendarClock, CalendarDays, CalendarRange } from "lucide-react";
import type { CalSummary } from "@/lib/calendar/filters";
import { cn } from "@/lib/utils";
import { FIT_LABEL, useFitRow } from "@/lib/client/fit-row";
import { RING } from "./CalendarToolbar";

export type SummaryPick = "upcoming" | "today" | "week" | "attention";
const CHIPS: { key: SummaryPick; label: string; icon: typeof CalendarClock }[] = [
  { key: "upcoming", label: "Upcoming", icon: CalendarClock },
  { key: "today", label: "Today", icon: CalendarDays },
  { key: "week", label: "This week", icon: CalendarRange },
  { key: "attention", label: "Needs attention", icon: AlertTriangle },
];

/** R1558: one short row of counts; each one opens what it counts (a view, a day, or the Needs attention filter). */
export function SummaryChips({ summary, active, onPick }: { summary: CalSummary | null; active: SummaryPick | null; onPick: (k: SummaryPick) => void }) {
  // R1611: FitRow auto layout. The words stay while all four fit (on a phone too); when they would not, each chip is its
  // icon and count (named in full for a screen reader and on hover), and the row swipes only if even that is too wide.
  // R1625: they share the width of the row, so it ends where the profiles bar above it ends.
  const row = useFitRow<HTMLElement>(active, summary ? CHIPS.map((c) => summary[c.key]).join() : "", false);
  return (
    <nav ref={row} aria-label="Calendar summary" className="group/fit edge-fade frame-bleed -my-1 overflow-x-auto py-1 [scrollbar-width:none]">
      <ul className="flex w-max min-w-full items-center gap-2">
        {CHIPS.map(({ key, label, icon: I }) => {
          const n = summary?.[key];
          const on = active === key;
          const warn = key === "attention" && !!n;
          return (
            <li key={key} className="grow">
              <button
                type="button"
                onClick={() => onPick(key)}
                aria-pressed={on}
                aria-label={`${label}: ${n ?? "loading"}`}
                title={label}
                className={cn(
                  "inline-flex min-h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-full px-3.5 text-sm font-medium hairline transition-colors duration-200 motion-reduce:transition-none",
                  on ? "bg-[#B5FF00] text-[#173A24]" : warn ? "bg-warning/10 text-warning-ink [@media(hover:hover)]:hover:bg-warning/15" : "bg-card/60 [@media(hover:hover)]:hover:bg-secondary",
                  RING,
                )}
              >
                <I className="h-4 w-4" aria-hidden="true" />
                <span aria-hidden="true" className={FIT_LABEL}>{label}</span>
                <span className="tabular-nums font-semibold" aria-hidden="true">{n ?? "\u2026"}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
