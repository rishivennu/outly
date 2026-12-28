"use client";
import { useMemo, useState } from "react";
import { AlertTriangle, Plus } from "lucide-react";
import { fmt } from "@/components/shell/UserContext";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { DAY_STATE, dayAria, longDay, monthName, weeksOf, type EntryInfoJson } from "@/lib/schedule/preview-core";
import type { DayState, GridDay } from "@/lib/schedule/calendar-core";
import { cn } from "@/lib/utils";

const HEAD = ["M", "T", "W", "T", "F", "S", "S"];
const HEAD_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const WEEKS_SHOWN = 6;

/** Each state's look. The mark inside the cell (and its spoken name) says the same, so colour is never alone. */
const CELL: Record<DayState, string> = {
  conflict: "bg-destructive/12 text-[hsl(0_72%_34%)] ring-1 ring-inset ring-[hsl(0_72%_45%/0.55)] dark:text-destructive",
  proposed: "bg-[hsl(var(--lime)/0.16)] ring-1 ring-inset ring-[hsl(var(--lime)/0.65)]",
  existing: "bg-secondary",
  full: "bg-secondary text-muted-foreground [background-image:repeating-linear-gradient(135deg,transparent_0_6px,hsl(var(--border))_6px_7px)]",
  available: "bg-card/40 hairline",
  off: "text-muted-foreground/80 hairline opacity-70",
};

function Mark({ state, className }: { state: DayState; className?: string }) {
  if (state === "conflict") return <AlertTriangle className={cn("h-3.5 w-3.5", className)} aria-hidden />;
  if (state === "proposed") return <Plus className={cn("h-3.5 w-3.5", className)} aria-hidden />;
  const m = DAY_STATE[state].mark;
  return m ? <span className={cn("text-xs font-semibold leading-none", className)} aria-hidden>{m}</span> : null;
}

export function CalendarLegend({ states = ["existing", "proposed", "conflict", "available", "full", "off"] }: { states?: DayState[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground" aria-label="What the days show">
      {states.map((s) => (
        <li key={s} className="inline-flex items-center gap-1.5">
          <span className={cn("grid h-5 w-5 place-items-center rounded-md", CELL[s])}>
            <Mark state={s} className="h-3 w-3" />
          </span>
          {DAY_STATE[s].label}
        </li>
      ))}
    </ul>
  );
}

type Props = {
  grid: readonly GridDay[];
  entries: Record<string, EntryInfoJson>;
  tz: string;
  /** A new item's name ("Part 03", "Video 2"). */
  titleOf: (id: string) => string;
  /** A new item's time, as it stands. */
  atOf: (id: string) => string | null;
  /** Customize: a tap on a day hands it here (the picked item moves there). */
  onPickDay?: (day: string) => void;
  /** The day to show open. */
  focusDay?: string | null;
  label?: string;
  className?: string;
};

/**
 * The calendar preview of a batch: what is already booked, what the batch adds, the days that break the rhythm and
 * the days with room. A day opens its list underneath; in Customize a day also takes the post being moved.
 */
export function CalendarPreview({ grid, entries, tz, titleOf, atOf, onPickDay, focusDay, label = "Calendar preview", className }: Props) {
  const weeks = useMemo(() => weeksOf(grid), [grid]);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const shownDay = open ?? focusDay ?? null;
  const day = shownDay ? grid.find((g) => g.key === shownDay) ?? null : null;
  // The weeks through the last new post stay open; older iPhones lack findLastIndex, so a plain loop.
  const lastProposed = useMemo(() => {
    let last = -1;
    weeks.forEach((w, i) => {
      if (w.some((g) => g && (g.proposed.length || g.state === "conflict"))) last = i;
    });
    return last;
  }, [weeks]);
  const limit = more ? weeks.length : Math.max(WEEKS_SHOWN, lastProposed + 1);
  const shown = weeks.slice(0, limit);
  const time = (iso: string | null) => (iso ? fmt(iso, tz, { hour: "numeric", minute: "2-digit" }) : "");
  return (
    <div className={className}>
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold text-muted-foreground" aria-hidden>
        {HEAD.map((h, i) => (
          <span key={i} title={HEAD_LONG[i]}>
            {h}
          </span>
        ))}
      </div>
      <ol className="mt-1 grid grid-cols-7 gap-1" aria-label={label}>
        {shown.flat().map((g, i) => {
          if (!g) return <li key={`x${i}`} aria-hidden />;
          const first = g.civil.d === 1 || g.key === grid[0]?.key;
          const pressed = shownDay === g.key;
          return (
            <li key={g.key}>
              <button
                type="button"
                data-day={g.key}
                aria-label={dayAria(g)}
                aria-pressed={pressed}
                onClick={() => {
                  setOpen(g.key);
                  onPickDay?.(g.key);
                }}
                className={cn(
                  "relative flex min-h-11 w-full flex-col items-start justify-between rounded-xl p-1 text-left transition-[box-shadow,background-color] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))] sm:min-h-14 sm:p-1.5",
                  CELL[g.state],
                  pressed && "outline outline-2 outline-offset-1 outline-foreground",
                )}
              >
                <span className="text-[11px] font-semibold tabular-nums leading-none">{first ? `${g.civil.d} ${monthName(g.civil).slice(0, 3)}` : g.civil.d}</span>
                <span className="flex w-full items-center justify-between gap-0.5">
                  <Mark state={g.state} />
                  {g.existing.length + g.proposed.length > 0 && <span className="text-[10px] font-semibold tabular-nums leading-none">{g.existing.length + g.proposed.length}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {weeks.length > shown.length && (
        <button type="button" className="mt-2 min-h-11 text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" onClick={() => setMore(true)}>
          Show {weeks.length - shown.length} more week{weeks.length - shown.length === 1 ? "" : "s"}
        </button>
      )}
      <div aria-live="polite">
        {day && (
          <div className="mt-3 rounded-2xl p-3 text-sm hairline">
            <p className="flex items-center gap-2 font-semibold">
              <Mark state={day.state} /> {longDay(day.civil)} · {DAY_STATE[day.state].label}
            </p>
            {!day.existing.length && !day.proposed.length ? (
              <p className="mt-1 text-muted-foreground">{day.state === "off" ? "Your rhythm skips this day." : "Nothing booked yet."}</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {day.existing.map((id) => {
                  const e = entries[id];
                  return (
                    <li key={id} className="flex min-w-0 items-baseline gap-2">
                      <span className="shrink-0 text-xs font-semibold text-muted-foreground">Booked</span>
                      <span className="min-w-0 flex-1 truncate">{e?.kind === "hold" ? "Being scheduled in another tab" : (e?.title ?? "A post")}</span>
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                        {time(e?.at ?? null)}
                        {e?.platforms.length ? ` · ${e.platforms.map((p) => PLATFORM_META[p as Platform]?.name ?? p).join(", ")}` : ""}
                      </span>
                    </li>
                  );
                })}
                {day.proposed.map((id) => (
                  <li key={id} className="flex min-w-0 items-baseline gap-2">
                    <span className="shrink-0 text-xs font-semibold">New</span>
                    <span className="min-w-0 flex-1 truncate">{titleOf(id)}</span>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{time(atOf(id))}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
