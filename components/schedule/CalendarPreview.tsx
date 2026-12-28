"use client";
import { useMemo, useState } from "react";
import { fmt } from "@/components/shell/UserContext";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { longDay, monthName, weeksOf, type EntryInfoJson } from "@/lib/schedule/preview-core";
import { AV_STATE, dayCells, type CellInfo, type CellState } from "@/lib/schedule/availability-core";
import type { ConflictSummary, DayState, GridDay } from "@/lib/schedule/calendar-core";
import { cn } from "@/lib/utils";

const HEAD = ["M", "T", "W", "T", "F", "S", "S"];
const HEAD_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const WEEKS_SHOWN = 6;

/**
 * Each state's look. R1605: conflicts are amber (they are a choice, not an error); free, room left, partly full and
 * full look apart. The mark and the counts inside the cell (and its spoken name) say the same, so colour is never alone.
 */
const CELL: Record<CellState, string> = {
  conflict: "bg-warning/15 text-warning-ink ring-1 ring-inset ring-warning",
  free: "bg-card/40 hairline",
  room: "bg-secondary/70",
  partial: "bg-secondary/70 border border-dashed border-muted-foreground/60",
  full: "bg-secondary text-muted-foreground [background-image:repeating-linear-gradient(135deg,transparent_0_6px,hsl(var(--border))_6px_7px)]",
  off: "text-muted-foreground/80 hairline opacity-70",
};
const NEW_RING = "ring-1 ring-inset ring-[hsl(var(--lime)/0.75)]";

function Mark({ state, className }: { state: CellState; className?: string }) {
  const m = AV_STATE[state].mark;
  return m ? <span className={cn("text-xs font-semibold leading-none", className)} aria-hidden>{m}</span> : null;
}

/** The three counts, each with its own glyph: grey booked, lime new, amber conflict. */
export function Counts({ c, className }: { c: Pick<CellInfo, "booked" | "proposed" | "conflicts">; className?: string }) {
  return (
    <span className={cn("flex flex-wrap items-center gap-x-1 gap-y-0.5 text-[10px] font-semibold tabular-nums leading-none", className)} aria-hidden>
      {c.booked > 0 && <span className="text-muted-foreground">•{c.booked}</span>}
      {c.proposed > 0 && <span className="rounded bg-[hsl(var(--lime)/0.4)] px-0.5 text-foreground">+{c.proposed}</span>}
      {c.conflicts > 0 && <span className="rounded bg-warning/25 px-0.5 text-warning-ink">!{c.conflicts}</span>}
    </span>
  );
}

const LEGEND_OF: Record<DayState, CellState | "booked" | "new"> = { existing: "booked", proposed: "new", conflict: "conflict", available: "free", full: "full", off: "off" };
const LEGEND_ALL: (CellState | "booked" | "new")[] = ["booked", "new", "conflict", "free", "room", "partial", "full", "off"];

export function CalendarLegend({ states }: { states?: DayState[] }) {
  const shown = states ? [...new Set(states.map((s) => LEGEND_OF[s]))] : LEGEND_ALL;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground" aria-label="What the days show">
      {shown.map((s) => (
        <li key={s} className="inline-flex items-center gap-1.5">
          {s === "booked" ? (
            <span className="grid h-5 min-w-5 place-items-center rounded-md bg-secondary/70 px-1 text-[10px] font-semibold">•2</span>
          ) : s === "new" ? (
            <span className="grid h-5 min-w-5 place-items-center rounded-md bg-[hsl(var(--lime)/0.4)] px-1 text-[10px] font-semibold text-foreground">+1</span>
          ) : s === "conflict" ? (
            <span className={cn("grid h-5 min-w-5 place-items-center rounded-md px-1 text-[10px] font-semibold", CELL.conflict)}>!1</span>
          ) : (
            <span className={cn("grid h-5 w-5 place-items-center rounded-md", CELL[s])}>
              <Mark state={s} className="text-[10px]" />
            </span>
          )}
          {s === "booked" ? "Already booked" : s === "new" ? "New post" : AV_STATE[s].label}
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
  /** R1605: the cells worked out with the selected accounts' availability (else from the grid). */
  cells?: Map<string, CellInfo> | null;
  conflicts?: ConflictSummary | null;
  /** R1605: what opens under the grid for a day (the inspector); the plain day list when missing. */
  renderDay?: (day: string) => React.ReactNode;
  /** Controlled open day (with onOpenDay). */
  openDay?: string | null;
  onOpenDay?: (day: string) => void;
  /** R1605: a new post dragged from the day list onto this day (the same as Move, then a tap). */
  onDropUnit?: (unitId: string, day: string) => void;
};

export const UNIT_DRAG = "application/x-outlly-unit";

/**
 * The calendar preview of a batch: what is already booked, what the batch adds, the days that break the rhythm and
 * the days with room. A day opens its list underneath; in Customize a day also takes the post being moved.
 */
export function CalendarPreview({ grid, entries, tz, titleOf, atOf, onPickDay, focusDay, label = "Calendar preview", className, cells, conflicts, renderDay, openDay, onOpenDay, onDropUnit }: Props) {
  const weeks = useMemo(() => weeksOf(grid), [grid]);
  const [more, setMore] = useState(false);
  const [ownOpen, setOwnOpen] = useState<string | null>(null);
  const open = openDay !== undefined ? openDay : ownOpen;
  const shownDay = open ?? focusDay ?? null;
  const day = shownDay ? (grid.find((g) => g.key === shownDay) ?? null) : null;
  const info = useMemo(() => {
    if (cells) return cells;
    // Older callers: the conflicts are the grid's own conflict days.
    const c: ConflictSummary = conflicts ?? { days: grid.filter((g) => g.state === "conflict").map((g) => ({ day: g.key, civil: g.civil, kinds: [], existing: g.existing, proposed: g.proposed })), items: [], withExisting: 0 };
    return dayCells({ grid, conflicts: c, tz });
  }, [cells, conflicts, grid, tz]);
  // The weeks through the last new post stay open; older iPhones lack findLastIndex, so a plain loop.
  const lastProposed = useMemo(() => {
    let last = -1;
    weeks.forEach((w, i) => {
      if (w.some((g) => g && (g.proposed.length || g.state === "conflict" || info.get(g.key)?.state === "conflict" || g.key === shownDay))) last = i;
    });
    return last;
  }, [weeks, info, shownDay]);
  const limit = more ? weeks.length : Math.max(WEEKS_SHOWN, lastProposed + 1);
  const shown = weeks.slice(0, limit);
  const time = (iso: string | null) => (iso ? fmt(iso, tz, { hour: "numeric", minute: "2-digit" }) : "");
  const cellOf = (g: GridDay): CellInfo => info.get(g.key) ?? { key: g.key, civil: g.civil, booked: g.existing.length, destinations: g.existing.length, proposed: g.proposed.length, conflicts: 0, state: "free", aria: longDay(g.civil) };
  const shownCell = day ? cellOf(day) : null;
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
          const c = cellOf(g);
          const first = g.civil.d === 1 || g.key === grid[0]?.key;
          const pressed = shownDay === g.key;
          return (
            <li key={g.key} className="min-w-0">
              <button
                type="button"
                data-day={g.key}
                data-state={c.state}
                aria-label={c.aria}
                aria-pressed={pressed}
                onDragOver={onDropUnit ? (e) => e.dataTransfer.types.includes(UNIT_DRAG) && e.preventDefault() : undefined}
                onDrop={
                  onDropUnit
                    ? (e) => {
                        const id = e.dataTransfer.getData(UNIT_DRAG);
                        if (!id) return;
                        e.preventDefault();
                        onDropUnit(id, g.key);
                      }
                    : undefined
                }
                onClick={() => {
                  if (openDay === undefined) setOwnOpen(g.key);
                  onOpenDay?.(g.key);
                  onPickDay?.(g.key);
                }}
                className={cn(
                  "relative flex min-h-12 w-full min-w-0 flex-col items-start justify-between gap-0.5 overflow-hidden rounded-xl p-1 text-left transition-[box-shadow,background-color] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))] motion-reduce:transition-none sm:min-h-14 sm:p-1.5",
                  CELL[c.state],
                  c.proposed > 0 && c.state !== "conflict" && NEW_RING,
                  pressed && "outline outline-2 outline-offset-1 outline-foreground",
                )}
              >
                <span className="flex w-full items-start justify-between gap-0.5">
                  <span className="truncate text-[11px] font-semibold tabular-nums leading-none">{first ? `${g.civil.d} ${monthName(g.civil).slice(0, 3)}` : g.civil.d}</span>
                  <Mark state={c.state} className="text-[10px]" />
                </span>
                <Counts c={c} />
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
        {day && renderDay
          ? renderDay(day.key)
          : day &&
            shownCell && (
              <div className="mt-3 rounded-2xl p-3 text-sm hairline">
                <p className="flex items-center gap-2 font-semibold">
                  <Mark state={shownCell.state} /> {longDay(day.civil)} · {AV_STATE[shownCell.state].label}
                </p>
                {!day.existing.length && !day.proposed.length ? (
                  <p className="mt-1 text-muted-foreground">{shownCell.state === "off" ? "Your rhythm skips this day." : "Nothing booked yet."}</p>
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
