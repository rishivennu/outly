"use client";
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { rangeTotals, SUMMARY_CAP, SUMMARY_RANGES, type AutoRepliesSummary, type DayCount, type SummaryRange } from "@/lib/auto-replies/core";
import { CARD } from "@/components/agent/bits";

/**
 * R1464: the Auto-replies dashboard. What every auto-reply did in the last 7 or 30 days (comments matched, messages
 * and public replies sent, button taps) next to the same span before it, and a bar per day: the comments matched,
 * the part that got a message in lime. Days are the creator's own (counted on the server in User.timezone) and the
 * labels are drawn from the date alone, so the server and the browser always print the same thing.
 */

const fmtDay = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "+3 on the 7 days before", "Same as the 30 days before"; nothing when there is no earlier span to compare. */
export function changeWords(now: number, before: number | null, range: number): string {
  if (before === null || (now === 0 && before === 0)) return "";
  const d = now - before;
  if (d === 0) return `Same as the ${range} days before`;
  return `${d > 0 ? "+" : "\u2212"}${Math.abs(d).toLocaleString("en-US")} on the ${range} days before`;
}

/** The share of messages whose button was tapped at least once, as a whole percent; "" before any message went. */
export function tapRate(tapped: number, dms: number): string {
  if (dms <= 0) return "";
  return `${Math.round((Math.min(tapped, dms) / dms) * 100)}% of messages tapped`;
}

function dayLine(d: DayCount): string {
  return `${fmtDay(d.day)}: ${plural(d.matched, "comment", "comments")} matched, ${plural(d.dms, "message", "messages")} sent, ${plural(d.clicks, "tap", "taps")}`;
}

function Kpi({ label, value, change, note }: { label: string; value: number; change: string; note?: string }) {
  return (
    <div className="rounded-2xl bg-secondary/40 px-3.5 py-3">
      <dt className="text-[12.5px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-[26px] font-semibold leading-tight tracking-tight tabular-nums">{value.toLocaleString("en-US")}</dd>
      {(note || change) && (
        <dd className="mt-0.5 text-[12px] text-muted-foreground">
          {note}
          {note && change ? " \u00b7 " : ""}
          {change}
        </dd>
      )}
    </div>
  );
}

export function Overview({ summary }: { summary: AutoRepliesSummary }) {
  const [range, setRange] = useState<SummaryRange>(7);
  const [at, setAt] = useState<number | null>(null);
  const group = useRef<HTMLDivElement>(null);
  const days = summary.days.slice(-range);
  const { now, before, partial } = rangeTotals(summary.days, range, summary.from);
  const max = Math.max(1, ...days.map((d) => d.matched));
  const busiest = days.reduce<DayCount | null>((b, d) => (d.matched > (b?.matched ?? 0) ? d : b), null);
  const picked = at !== null ? days[at] : undefined;
  const chartLabel = now.matched
    ? `Comments matched per day, last ${range} days: ${now.matched.toLocaleString("en-US")} in all, ${now.dms.toLocaleString("en-US")} got a message.${busiest ? ` The most on ${fmtDay(busiest.day)}, ${busiest.matched.toLocaleString("en-US")}.` : ""}`
    : `No comments matched in the last ${range} days.`;

  const pick = (i: number) => {
    const n = SUMMARY_RANGES[(i + SUMMARY_RANGES.length) % SUMMARY_RANGES.length]!;
    setRange(n);
    setAt(null);
    group.current?.querySelector<HTMLElement>(`[data-r="${n}"]`)?.focus();
  };
  const onRangeKey = (e: React.KeyboardEvent) => {
    const i = SUMMARY_RANGES.indexOf(range);
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: SUMMARY_RANGES.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    pick(to);
  };
  // The bars read day by day from the keyboard too: arrows move, Home and End jump, the line above says the day.
  const onChartKey = (e: React.KeyboardEvent) => {
    const last = days.length - 1;
    const cur = at ?? last;
    const to = { ArrowRight: cur + 1, ArrowLeft: cur - 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setAt(Math.max(0, Math.min(last, to)));
  };

  return (
    <section className={cn(CARD, "mt-6")} aria-labelledby="ar-overview">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="ar-overview" className="text-[15px] font-semibold tracking-tight">Overview</h2>
        <div ref={group} role="radiogroup" aria-label="Range" onKeyDown={onRangeKey} className="inline-flex items-center gap-0.5 rounded-full bg-secondary/60 p-1">
          {SUMMARY_RANGES.map((r) => {
            const on = r === range;
            return (
              <button
                key={r}
                type="button"
                role="radio"
                data-r={r}
                aria-checked={on}
                tabIndex={on ? 0 : -1}
                onClick={() => {
                  setRange(r);
                  setAt(null);
                }}
                className={cn(
                  "inline-flex h-9 touch:h-11 items-center rounded-full px-3.5 text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                  on ? "bg-foreground text-background" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
                )}
              >
                {r} days
              </button>
            );
          })}
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Kpi label="Comments matched" value={now.matched} change={changeWords(now.matched, before?.matched ?? null, range)} />
        <Kpi label="Messages sent" value={now.dms} change={changeWords(now.dms, before?.dms ?? null, range)} />
        <Kpi label="Public replies" value={now.replies} change={changeWords(now.replies, before?.replies ?? null, range)} />
        <Kpi label="Button taps" value={now.clicks} note={tapRate(now.tapped, now.dms)} change={changeWords(now.clicks, before?.clicks ?? null, range)} />
      </dl>

      <div className="mt-5">
        <p className="min-h-5 text-[12.5px] text-muted-foreground" aria-live="polite">
          {picked ? dayLine(picked) : now.matched ? `${plural(now.matched, "comment", "comments")} matched in the last ${range} days` : `No comments matched in the last ${range} days`}
        </p>
        <div
          tabIndex={0}
          role="group"
          aria-label={chartLabel}
          onKeyDown={onChartKey}
          // A tap is a pointerenter then a pointerleave straight after; only a mouse leaving clears the day, so a tap keeps it.
          onPointerLeave={(e) => e.pointerType === "mouse" && setAt(null)}
          onBlur={() => setAt(null)}
          className="mt-2 flex h-32 items-end justify-around gap-[3px] rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
        >
          {days.map((d, i) => {
            const on = at === i;
            return (
              <div key={d.day} onPointerEnter={() => setAt(i)} className="relative flex h-full max-w-[48px] flex-1 items-end" aria-hidden="true">
                <div
                  className={cn("relative w-full rounded-t-[6px] transition-[height,background-color] duration-300 ease-out motion-reduce:transition-none", d.matched ? (on ? "bg-foreground/40" : "bg-foreground/20") : "bg-foreground/[0.08]")}
                  style={{ height: d.matched ? `${Math.max(4, (d.matched / max) * 100)}%` : "3px" }}
                >
                  {d.dms > 0 && <div className="absolute inset-x-0 bottom-0 rounded-t-[6px] bg-lime shadow-[inset_0_0_0_1px_hsl(var(--lime-ink)/0.45)] dark:shadow-none" style={{ height: `${Math.min(100, (d.dms / d.matched) * 100)}%` }} />}
                </div>
              </div>
            );
          })}
        </div>
        <div className="mt-1.5 flex justify-between text-[11.5px] text-muted-foreground" aria-hidden="true">
          <span>{days[0] ? fmtDay(days[0].day) : ""}</span>
          <span>Today</span>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px] bg-foreground/20" /> Comments matched
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px] bg-lime shadow-[inset_0_0_0_1px_hsl(var(--lime-ink)/0.45)] dark:shadow-none" /> Got a message
          </span>
          <span className="ml-auto">
            {summary.active} of {plural(summary.rules, "auto-reply", "auto-replies")} on
            {now.failed > 0 ? ` \u00b7 ${now.failed.toLocaleString("en-US")} not sent` : ""}
          </span>
          {partial && <span className="basis-full">Counting the latest {SUMMARY_CAP.toLocaleString("en-US")} answers, so the oldest days here miss some.</span>}
        </div>
      </div>
    </section>
  );
}
