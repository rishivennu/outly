"use client";
import { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, CalendarCheck2, CalendarRange, CalendarSearch, Loader2 } from "lucide-react";
import { Label } from "@/components/ui/field";
import { fmt, tzShort } from "@/components/shell/UserContext";
import { CalendarLegend, CalendarPreview } from "./CalendarPreview";
import { DayInspector } from "./DayInspector";
import { ExistingSchedule } from "./ExistingSchedule";
import type { Availability } from "./useAvailability";
import { T } from "@/lib/motion/tokens";
import { FREQ_PRESETS, TIME_CHOICES, clockLabel, longDay, presetId, rhythmLabel, type PlanViewJson } from "@/lib/schedule/preview-core";
import { AV_STATE, contentLine, dayCells, focusDayOf, landingFor, type AvProposal } from "@/lib/schedule/availability-core";
import type { Frequency } from "@/lib/schedule/calendar-core";
import { cn } from "@/lib/utils";

type Props = {
  view: PlanViewJson | null;
  loading?: boolean;
  tz: string;
  /** "video", "photo", "part". */
  noun: string;
  freq: Frequency | null;
  onFreq: (f: Frequency) => void;
  /** "" = best times, else "18:30". */
  time: string;
  onTime: (t: string) => void;
  /** "" = from today, else "2027-01-05". */
  start: string;
  onStart: (d: string) => void;
  /** Where it goes, in words ("Instagram and YouTube", "3 accounts"). */
  places: string;
  titleOf: (id: string) => string;
  atOf: (id: string) => string | null;
  /** Posts given their own time: shown with a way back to the suggested dates. */
  pinned?: number;
  onRespace?: () => void;
  disabled?: boolean;
  className?: string;
  /** R1605: the selected accounts' real schedule, the batch's new posts, and a way to move one of them. */
  availability?: Availability;
  proposals?: readonly AvProposal[];
  onMove?: (unitId: string, iso: string) => void;
  timing?: "same" | "separate";
  /** Existing schedule under the calendar even on wide screens (inside a narrow sheet). */
  stacked?: boolean;
};

const SEG = "relative h-9 touch:h-11 rounded-full px-3 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const ACTION = "inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-xs font-semibold hairline disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";
const SELECT = "mt-1.5 h-11 w-full rounded-2xl bg-secondary px-3 text-sm hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))] disabled:opacity-60";

function Fact({ term, children, alert }: { term: string; children: React.ReactNode; alert?: boolean }) {
  return (
    <div className="min-w-0 rounded-2xl bg-secondary/50 px-3 py-2.5 hairline">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{term}</dt>
      <dd className={cn("mt-0.5 truncate text-sm font-semibold tabular-nums", alert && "text-warning-ink")}>{children}</dd>
    </div>
  );
}

/**
 * R1589: the batch before it is booked. How many new posts, how many meet the calendar, the rhythm, the time and
 * zone, the first and last day, where they go, and the month with existing, new, conflicting and free days told
 * apart. Rhythm, time and start move the whole batch at once; nothing on the calendar already moves.
 */
export function BatchPreview({ view, loading, tz, noun, freq, onFreq, time, onTime, start, onStart, places, titleOf, atOf, pinned = 0, onRespace, disabled, className, availability, proposals = [], onMove, timing, stacked }: Props) {
  const s = view?.summary;
  const av = availability?.data ?? null;
  const [mode, setMode] = useState<"calendar" | "list">("calendar");
  const [picked, setPicked] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const cells = useMemo(() => (view ? dayCells({ grid: view.grid, conflicts: view.conflicts, av, proposals, tz }) : null), [view, av, proposals, tz]);
  const openDay = focusDayOf(view?.conflicts, picked);
  const tapDay = (day: string) => {
    if (moving && onMove && av) {
      const unit = proposals.find((p) => p.id === moving);
      const at = unit ? landingFor({ av, unit, day, proposals, tz, now: new Date() }) : null;
      if (unit && at) onMove(unit.id, at);
      setMoving(null);
    }
    setPicked(day);
  };
  const dropUnit = (id: string, day: string) => {
    const unit = proposals.find((p) => p.id === id);
    const at = unit && av ? landingFor({ av, unit, day, proposals, tz, now: new Date() }) : null;
    if (unit && at && onMove) onMove(unit.id, at);
    setMoving(null);
    setPicked(day);
  };
  // Found dates go to the new posts in their order, only on this tap; posts past the last date keep theirs.
  const useDates = () => {
    found?.dates.forEach((d, i) => proposals[i] && onMove?.(proposals[i]!.id, d.at));
    availability?.clearFound();
  };
  const dests = proposals.reduce((n, p) => n + Math.max(1, p.accounts.length), 0);
  const found = availability?.found ?? null;
  const findCount = Math.max(proposals.length, 5);
  const custom = presetId(freq) === "custom";
  const today = new Date().toLocaleDateString("en-CA", { timeZone: tz });
  const conflicts = view?.conflicts.days.length ?? 0;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  return (
    <section aria-labelledby="batch-schedule" className={cn("rounded-[24px] p-4 hairline sm:p-5", className)}>
      <div className="flex items-center justify-between gap-3">
        <h2 id="batch-schedule" className="flex items-center gap-2 text-sm font-semibold">
          <CalendarRange className="h-4 w-4" aria-hidden /> Schedule
        </h2>
        {loading && (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> Checking your calendar…
          </span>
        )}
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <div>
          <Label htmlFor="batch-freq">How often</Label>
          <select id="batch-freq" className={SELECT} value={custom ? "custom" : presetId(freq)} disabled={disabled} onChange={(e) => onFreq(FREQ_PRESETS.find((p) => p.id === e.target.value)?.freq ?? freq!)}>
            {custom && <option value="custom">{rhythmLabel(freq, noun)}</option>}
            {FREQ_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {rhythmLabel(p.freq, noun)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="batch-time">Time · {tzShort(tz)}</Label>
          <select id="batch-time" className={SELECT} value={time} disabled={disabled} onChange={(e) => onTime(e.target.value)}>
            {TIME_CHOICES.map((t) => (
              <option key={t || "best"} value={t}>
                {clockLabel(t)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="batch-start">Starting</Label>
          <input id="batch-start" type="date" className={SELECT} value={start || today} min={today} disabled={disabled} onChange={(e) => onStart(e.target.value === today ? "" : e.target.value)} />
        </div>
      </div>

      {s && (
        <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label="This batch">
          <Fact term={`New ${noun}s`}>{s.posts}</Fact>
          <Fact term="Conflicts" alert={conflicts > 0}>
            {conflicts ? `${s.conflicts} on ${plural(s.conflictDays, "day")}` : "None"}
          </Fact>
          <Fact term="Rhythm">{rhythmLabel(view?.frequency ?? freq, noun)}</Fact>
          <Fact term="Time">
            {time ? clockLabel(time) : "Your best times"} · {tzShort(tz)}
          </Fact>
          <Fact term="First and last">{s.first ? (s.last && s.last !== s.first ? `${s.first} – ${s.last}` : s.first) : "–"}</Fact>
          <Fact term="Going to">{places || "–"}</Fact>
        </dl>
      )}

      {view && (
        <p className={cn("mt-4 flex items-start gap-2 text-sm", conflicts ? "text-foreground" : "text-muted-foreground")} role="status">
          {conflicts ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-ink" aria-hidden /> : <CalendarCheck2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
          <span>
            {view.line}
            {conflicts ? " You choose what happens when you book. Posts already on your calendar never move." : ""}
          </span>
        </p>
      )}
      {pinned > 0 && onRespace && (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          {plural(pinned, noun)} keep{pinned === 1 ? "s" : ""} the time you gave {pinned === 1 ? "it" : "them"}.
          <button type="button" className="min-h-11 font-medium text-foreground underline underline-offset-4" onClick={onRespace} disabled={disabled}>
            Put every {noun} on free days
          </button>
        </p>
      )}

      {proposals.length > 0 && av && <p className="mt-2 text-sm text-muted-foreground">This batch: {contentLine(proposals.length, dests)}.</p>}

      {view && (
        <div className={cn("mt-4 grid gap-4", availability && !stacked && "lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]")}>
          <div className="min-w-0 space-y-3">
            {availability && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div role="radiogroup" aria-label="Availability view" className="gseg flex gap-1 rounded-full bg-secondary/60 p-1">
                  {(["calendar", "list"] as const).map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={cn(SEG, mode === m ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
                      {mode === m && <motion.span layoutId="preview-mode" className="gseg-pane absolute inset-0 rounded-full bg-background shadow-sm" transition={T.glide} />}
                      <span className="relative">{m === "calendar" ? "Calendar" : "List"}</span>
                    </button>
                  ))}
                </div>
                <button type="button" className={ACTION} disabled={disabled || availability.finding || !av} onClick={() => void availability.find(findCount)}>
                  {availability.finding ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <CalendarSearch className="h-4 w-4" aria-hidden />} Find free dates
                </button>
              </div>
            )}

            {found && (
              <div className="rounded-2xl p-3 text-sm hairline" role="status">
                {found.dates.length ? (
                  <>
                    <p className="font-semibold">Next open dates for {places || "these accounts"}</p>
                    <ul className="mt-2 flex flex-wrap gap-1.5">
                      {found.dates.map((d) => (
                        <li key={d.at} className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-secondary/60 px-3 text-xs">
                          <span className="font-semibold tabular-nums">{fmt(d.at, tz, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
                          <span className="text-muted-foreground">{AV_STATE[d.state].label}</span>
                        </li>
                      ))}
                    </ul>
                    {found.more && <p className="mt-2 text-xs text-muted-foreground">Fewer dates than posts in the next {Math.round((av?.span ?? 42) / 7)} weeks.</p>}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {onMove && proposals.length > 0 && (
                        <button type="button" className={ACTION} disabled={disabled} onClick={useDates}>
                          <CalendarCheck2 className="h-4 w-4" aria-hidden /> Use these dates
                        </button>
                      )}
                      <button type="button" className={ACTION} onClick={() => availability?.clearFound()}>
                        Close
                      </button>
                    </div>
                  </>
                ) : (
                  <p>No open dates in this window. Nothing changed.</p>
                )}
              </div>
            )}

            {mode === "calendar" || !av ? (
              <>
                <CalendarPreview
                  grid={view.grid}
                  entries={view.entries}
                  tz={tz}
                  titleOf={titleOf}
                  atOf={atOf}
                  label={`Calendar preview from ${view.gridFrom}`}
                  cells={availability ? cells : undefined}
                  conflicts={view.conflicts}
                  openDay={availability ? openDay : undefined}
                  onOpenDay={availability ? tapDay : undefined}
                  onDropUnit={availability && onMove ? dropUnit : undefined}
                  renderDay={
                    availability && cells
                      ? (key) => {
                          const g = view.grid.find((d) => d.key === key);
                          const c = cells.get(key);
                          return g && c ? <DayInspector day={g} cell={c} tz={tz} av={av} entries={view.entries} proposals={proposals} conflicted={view.conflicts.items} titleOf={titleOf} onMove={onMove} moving={moving} onMoving={setMoving} onDay={setPicked} timing={timing} disabled={disabled} /> : null;
                        }
                      : undefined
                  }
                />
                <CalendarLegend />
              </>
            ) : (
              <ul className="divide-y divide-border rounded-2xl hairline" aria-label="Upcoming dates">
                {av.days.map((d) => {
                  const c = cells?.get(d.key);
                  const st = c?.state ?? d.state;
                  return (
                    <li key={d.key}>
                      <button type="button" className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]" onClick={() => (setMode("calendar"), tapDay(d.key))}>
                        <span className="w-36 shrink-0 font-medium">{longDay(c?.civil ?? civilOf(d.key))}</span>
                        <span className={cn("shrink-0 rounded px-1.5 text-xs font-semibold", st === "conflict" ? "bg-warning/25 text-warning-ink" : "bg-secondary text-muted-foreground")}>
                          {AV_STATE[st].mark ? `${AV_STATE[st].mark} ` : ""}
                          {AV_STATE[st].label}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-right text-xs tabular-nums text-muted-foreground">
                          {d.posts ? `${contentLine(d.posts, d.destinations)} booked` : "Nothing booked"}
                          {c?.proposed ? ` · ${c.proposed} new` : ""}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {availability && <ExistingSchedule availability={availability} tz={tz} onDay={(d) => (setMode("calendar"), setPicked(d))} />}
        </div>
      )}
    </section>
  );
}

const civilOf = (key: string) => {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  return { y, m, d };
};
