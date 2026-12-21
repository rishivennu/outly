"use client";
import { useRef, useState } from "react";
import { MessageCircle, MessagesSquare, MousePointerClick, Send, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { rangeTotals, SUMMARY_CAP, SUMMARY_RANGES, type AutoRepliesSummary, type DayCount, type SummaryRange } from "@/lib/auto-replies/core";

/**
 * R1464: the Auto-replies dashboard. What every auto-reply did in the last 7 or 30 days (comments matched, messages
 * and public replies sent, button taps) next to the same span before it, and a bar per day. Days are the creator's
 * own (counted on the server in User.timezone) and the labels are drawn from the date alone, so the server and the
 * browser always print the same thing.
 * R1552 (12-21): four separate KPI cards (icon, value, range, change, a small trend once there are enough days), then a
 * compact activity chart: grouped bars per day over 7 days, one bar per day with its message share over 30, and a
 * shorter chart when only a few days had any activity. The range picker lives in the page header (RangePicker).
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

/** Days with any activity; fewer than this keeps the trend lines off and the chart short. */
export const SPARSE_DAYS = 3;
export const activeDays = (days: readonly DayCount[]) => days.filter((d) => d.matched > 0 || d.clicks > 0).length;

function dayLine(d: DayCount): string {
  return `${fmtDay(d.day)}: ${plural(d.matched, "comment", "comments")} matched, ${plural(d.dms, "message", "messages")} sent, ${plural(d.replies, "public reply", "public replies")}, ${plural(d.clicks, "tap", "taps")}`;
}

/** The 7 and 30 day switch for the page header. Arrow keys move along it (a radio group). */
export function RangePicker({ value, onChange }: { value: SummaryRange; onChange: (r: SummaryRange) => void }) {
  const group = useRef<HTMLDivElement>(null);
  const pick = (i: number) => {
    const n = SUMMARY_RANGES[(i + SUMMARY_RANGES.length) % SUMMARY_RANGES.length]!;
    onChange(n);
    group.current?.querySelector<HTMLElement>(`[data-r="${n}"]`)?.focus();
  };
  const onKey = (e: React.KeyboardEvent) => {
    const i = SUMMARY_RANGES.indexOf(value);
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: SUMMARY_RANGES.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    pick(to);
  };
  return (
    <div ref={group} role="radiogroup" aria-label="Range" onKeyDown={onKey} className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-secondary/60 p-1 hairline">
      {SUMMARY_RANGES.map((r) => {
        const on = r === value;
        return (
          <button
            key={r}
            type="button"
            role="radio"
            data-r={r}
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(r)}
            className={cn(
              "inline-flex h-9 touch:h-11 items-center rounded-full px-3.5 text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
              on ? "bg-lime text-[hsl(var(--lime-foreground))]" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
            )}
          >
            {r} days
          </button>
        );
      })}
    </div>
  );
}

/** A small trend line of one count, day by day. Drawn only when enough days had activity to mean something. */
function Spark({ values }: { values: number[] }) {
  const max = Math.max(1, ...values);
  const w = 100;
  const h = 28;
  const step = values.length > 1 ? w / (values.length - 1) : w;
  const pts = values.map((v, i) => `${(i * step).toFixed(2)},${(h - 2 - (v / max) * (h - 4)).toFixed(2)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="mt-2 h-7 w-full text-foreground/50" aria-hidden="true">
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function Kpi({ icon: Icon, label, value, range, change, note, trend }: { icon: LucideIcon; label: string; value: number; range: number; change: string; note?: string; trend: number[] | null }) {
  return (
    <div className="glass flex min-w-0 flex-col rounded-[24px] p-4 sm:p-5">
      <dt className="flex items-center gap-2 text-[13px] font-medium text-muted-foreground">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-secondary/70 hairline" aria-hidden="true">
          <Icon className="h-4 w-4 text-foreground" />
        </span>
        <span className="min-w-0 truncate">{label}</span>
      </dt>
      <dd className="mt-3 text-[28px] font-semibold leading-none tracking-tight tabular-nums sm:text-[32px]">{value.toLocaleString("en-US")}</dd>
      <dd className="mt-1.5 text-[12px] text-muted-foreground">
        Last {range} days
        {change ? ` \u00b7 ${change}` : ""}
      </dd>
      {note && <dd className="mt-0.5 text-[12px] font-medium text-foreground/80">{note}</dd>}
      {trend && (
        <dd className="mt-auto">
          <Spark values={trend} />
        </dd>
      )}
    </div>
  );
}

const SERIES = [
  { key: "matched", label: "Comments matched", swatch: "bg-foreground/25" },
  { key: "dms", label: "Messages sent", swatch: "bg-lime shadow-[inset_0_0_0_1px_hsl(var(--lime-ink)/0.45)] dark:shadow-none" },
  { key: "replies", label: "Public replies", swatch: "bg-foreground/55" },
  { key: "clicks", label: "Button taps", swatch: "bg-[hsl(var(--lime-ink))]" },
] as const;

export function Overview({ summary, range }: { summary: AutoRepliesSummary; range: SummaryRange }) {
  const [at, setAt] = useState<number | null>(null);
  const days = summary.days.slice(-range);
  const { now, before, partial } = rangeTotals(summary.days, range, summary.from);
  const busy = activeDays(days);
  const sparse = busy < SPARSE_DAYS;
  const trend = (k: "matched" | "dms" | "replies" | "clicks") => (sparse ? null : days.map((d) => d[k]));
  const grouped = range <= 7;
  const max = Math.max(1, ...days.map((d) => (grouped ? Math.max(d.matched, d.dms, d.replies, d.clicks) : d.matched)));
  const busiest = days.reduce<DayCount | null>((b, d) => (d.matched > (b?.matched ?? 0) ? d : b), null);
  const picked = at !== null ? days[at] : undefined;
  const chartLabel = now.matched
    ? `Activity per day, last ${range} days: ${now.matched.toLocaleString("en-US")} comments matched, ${now.dms.toLocaleString("en-US")} messages, ${now.replies.toLocaleString("en-US")} public replies, ${now.clicks.toLocaleString("en-US")} taps.${busiest ? ` The most comments on ${fmtDay(busiest.day)}, ${busiest.matched.toLocaleString("en-US")}.` : ""} Use the arrow keys to read each day.`
    : `No comments matched in the last ${range} days.`;

  // The bars read day by day from the keyboard too: arrows move, Home and End jump, the line above says the day.
  const onChartKey = (e: React.KeyboardEvent) => {
    const last = days.length - 1;
    const cur = at ?? last;
    const to = { ArrowRight: cur + 1, ArrowLeft: cur - 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setAt(Math.max(0, Math.min(last, to)));
  };
  const pct = (v: number) => (v ? `${Math.max(4, (v / max) * 100)}%` : "3px");

  return (
    <>
      <section aria-labelledby="ar-kpis" className="mt-6">
        <h2 id="ar-kpis" className="sr-only">Overview</h2>
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi icon={MessageCircle} label="Comments matched" value={now.matched} range={range} change={changeWords(now.matched, before?.matched ?? null, range)} trend={trend("matched")} />
          <Kpi icon={Send} label="Messages sent" value={now.dms} range={range} change={changeWords(now.dms, before?.dms ?? null, range)} trend={trend("dms")} />
          <Kpi icon={MessagesSquare} label="Public replies" value={now.replies} range={range} change={changeWords(now.replies, before?.replies ?? null, range)} trend={trend("replies")} />
          <Kpi icon={MousePointerClick} label="Button taps" value={now.clicks} range={range} note={tapRate(now.tapped, now.dms)} change={changeWords(now.clicks, before?.clicks ?? null, range)} trend={trend("clicks")} />
        </dl>
      </section>

      <section className="glass mt-3 rounded-[24px] p-4 sm:p-5" aria-labelledby="ar-activity-chart">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id="ar-activity-chart" className="text-[15px] font-semibold tracking-tight">Activity</h2>
          <p className="text-[12.5px] text-muted-foreground">
            {summary.active} of {plural(summary.rules, "automation", "automations")} on
            {now.failed > 0 ? ` \u00b7 ${now.failed.toLocaleString("en-US")} not sent` : ""}
          </p>
        </div>
        <p className="mt-1 min-h-5 text-[12.5px] text-muted-foreground" aria-live="polite">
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
          className={cn("mt-2 flex items-end justify-around gap-[3px] rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card", sparse ? "h-20" : "h-32")}
        >
          {days.map((d, i) => {
            const on = at === i;
            return (
              <div key={d.day} onPointerEnter={() => setAt(i)} className={cn("relative flex h-full flex-1 items-end rounded-md", grouped ? "max-w-[96px] gap-[2px] px-1" : "max-w-[48px]", on && "bg-secondary/60")} aria-hidden="true">
                {grouped ? (
                  SERIES.map((s) => (
                    <div key={s.key} className={cn("w-full rounded-t-[4px] transition-[height] duration-300 ease-out motion-reduce:transition-none", d[s.key] ? s.swatch : "bg-foreground/[0.08]")} style={{ height: pct(d[s.key]) }} />
                  ))
                ) : (
                  <div className={cn("relative w-full rounded-t-[6px] transition-[height,background-color] duration-300 ease-out motion-reduce:transition-none", d.matched ? (on ? "bg-foreground/40" : "bg-foreground/25") : "bg-foreground/[0.08]")} style={{ height: pct(d.matched) }}>
                    {d.dms > 0 && <div className="absolute inset-x-0 bottom-0 rounded-t-[6px] bg-lime shadow-[inset_0_0_0_1px_hsl(var(--lime-ink)/0.45)] dark:shadow-none" style={{ height: `${Math.min(100, (d.dms / Math.max(1, d.matched)) * 100)}%` }} />}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="mt-1.5 flex justify-between text-[11.5px] text-muted-foreground" aria-hidden="true">
          <span>{days[0] ? fmtDay(days[0].day) : ""}</span>
          {grouped && days.length > 2 && <span className="hidden sm:inline">{fmtDay(days[Math.floor(days.length / 2)]!.day)}</span>}
          <span>Today</span>
        </div>
        <ul className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-muted-foreground" aria-label="Chart key">
          {(grouped ? SERIES : SERIES.slice(0, 2)).map((s) => (
            <li key={s.key} className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className={cn("h-2.5 w-2.5 rounded-[3px]", s.swatch)} /> {s.label}
            </li>
          ))}
          {partial && <li className="basis-full">Counting the latest {SUMMARY_CAP.toLocaleString("en-US")} answers, so the oldest days here miss some.</li>}
        </ul>
      </section>
    </>
  );
}
