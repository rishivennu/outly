"use client";
import { AlertTriangle, CalendarCheck2, CalendarRange, Loader2 } from "lucide-react";
import { Label } from "@/components/ui/field";
import { tzShort } from "@/components/shell/UserContext";
import { CalendarLegend, CalendarPreview } from "./CalendarPreview";
import { FREQ_PRESETS, TIME_CHOICES, clockLabel, presetId, rhythmLabel, type PlanViewJson } from "@/lib/schedule/preview-core";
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
};

const SELECT = "mt-1.5 h-11 w-full rounded-2xl bg-secondary px-3 text-sm hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))] disabled:opacity-60";

function Fact({ term, children, alert }: { term: string; children: React.ReactNode; alert?: boolean }) {
  return (
    <div className="min-w-0 rounded-2xl bg-secondary/50 px-3 py-2.5 hairline">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{term}</dt>
      <dd className={cn("mt-0.5 truncate text-sm font-semibold tabular-nums", alert && "text-[hsl(0_72%_34%)] dark:text-destructive")}>{children}</dd>
    </div>
  );
}

/**
 * R1589: the batch before it is booked. How many new posts, how many meet the calendar, the rhythm, the time and
 * zone, the first and last day, where they go, and the month with existing, new, conflicting and free days told
 * apart. Rhythm, time and start move the whole batch at once; nothing on the calendar already moves.
 */
export function BatchPreview({ view, loading, tz, noun, freq, onFreq, time, onTime, start, onStart, places, titleOf, atOf, pinned = 0, onRespace, disabled, className }: Props) {
  const s = view?.summary;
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
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Checking your calendar…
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
          {conflicts ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[hsl(0_72%_38%)] dark:text-destructive" aria-hidden /> : <CalendarCheck2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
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

      {view && (
        <div className="mt-4 space-y-3">
          <CalendarPreview grid={view.grid} entries={view.entries} tz={tz} titleOf={titleOf} atOf={atOf} label={`Calendar preview from ${view.gridFrom}`} />
          <CalendarLegend />
        </div>
      )}
    </section>
  );
}
