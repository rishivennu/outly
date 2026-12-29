import { DayPlan } from "./DayPlan";
import type { NextPostLine as NextPost } from "@/lib/home/next-post";
import { CHART_BOX } from "@/lib/dashboard/chart-box";

/**
 * Perf: what Home shows while its numbers stream in (app/(studio)/home/page.tsx, PULSE_MS). It repeats PulseHome's
 * own boxes with the same classes (header row, account bar row with the range switch, the four number cards, the
 * chart and the top posts card), so the real dashboard lands in the same place and nothing above or beside it moves.
 * The greeting, the day's posts and the card labels are already known, so they are real text, not bars. What only the
 * data can tell (the recommendation, the platform table, the baselines, the Clipper) comes after, where a different
 * length moves nothing above it. R1617: the compact phone boxes (KPI foot row, 216px chart box, three top posts).
 */
const LABELS = ["Views", "Interactions", "Engagement", "Posts sent"];

const Bar = ({ className }: { className: string }) => <span aria-hidden="true" className={`skeleton block rounded-lg ${className}`} />;

/** The dates and the range switch, as PulseHome's RangeRow draws them. */
const Range = ({ className = "" }: { className?: string }) => (
  <div className={`flex min-w-0 items-center justify-between gap-3 ${className}`}>
    <Bar className="h-4 w-36" />
    <span className="pulse-seg gseg relative shrink-0">
      {[7, 30, 90].map((r) => (
        <span key={r} className="relative z-[1] grid h-[30px] min-w-[46px] place-items-center rounded-[10px] px-2 text-[13.5px] font-semibold tabular-nums text-muted-foreground sm:min-w-[50px]">{r}D</span>
      ))}
    </span>
  </div>
);

export function PulseSkeleton({ firstName, nextPost, bar = true }: { firstName: string; nextPost: NextPost | null; bar?: boolean }) {
  return (
    <div className="page-frame pb-3 pt-0 sm:pt-3 lg:pb-16 lg:pt-6" aria-busy="true" aria-label="Loading your numbers" data-pulse-skeleton="">
      <header className="flex min-w-0 flex-col gap-y-0.5 sm:gap-y-1">
        <div className="flex min-w-0 items-center gap-2 lg:gap-3">
          <h1 className="font-display st-title pulse-hello min-w-0 flex-1 truncate font-bold tracking-tight">Hey, {firstName || "there"}.</h1>
          <Bar className="h-[42px] w-24 rounded-[15px]" />
          <span aria-hidden="true" className="hidden h-11 sm:block" />
        </div>
        <DayPlan next={nextPost} />
      </header>

      <div className="home-filters flex min-w-0 items-center gap-2 sm:mt-2 lg:gap-4">
        {bar && <Bar className="h-11 min-w-0 flex-1 rounded-[14px]" />}
        <Range className={bar ? "max-lg:hidden" : "flex-1"} />
      </div>
      {bar && <div className="mt-0.5 sm:mt-1.5 lg:hidden"><Range /></div>}

      <section aria-hidden="true" className="mt-2 grid grid-cols-2 gap-2 sm:mt-3 sm:gap-3 lg:grid-cols-4 lg:gap-4">
        {LABELS.map((label) => (
          <article key={label} data-kpi="" className="pulse-card flex min-w-0 flex-col justify-between gap-1.5 px-3 py-2.5 sm:gap-2 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5">
              <p className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium leading-tight text-muted-foreground sm:gap-2 sm:text-[13px]">
                <span className="pulse-ico" />
                <span className="min-w-0">{label}</span>
              </p>
              <span className="pulse-delta is-flat w-8">{"\u00a0"}</span>
            </div>
            <div className="flex min-w-0 items-center gap-2.5" data-kpi-foot="">
              <span className="font-display block shrink-0 text-[22px] font-bold leading-tight tracking-tight tabular-nums min-[380px]:text-[24px] sm:text-[28px]">
                <span className="inline-flex leading-none"><span className="skeleton inline-block h-[1em] w-[2.4em] rounded-md" /></span>
              </span>
              <span className="ml-auto h-6 min-w-0 max-w-[11rem] flex-1 sm:h-8"><Bar className="h-full w-full rounded-md" /></span>
            </div>
          </article>
        ))}
      </section>

      <div aria-hidden="true" className="pulse-row mt-2 grid grid-cols-[minmax(0,1fr)] gap-2.5 sm:mt-3 sm:gap-3 lg:mt-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] lg:gap-4">
        <section className="pulse-card flex min-w-0 flex-col p-3.5 sm:p-5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 pt-0.5">
              <h2 className="text-[15px] font-semibold tracking-tight sm:text-[16px]">Views over time</h2>
              <p className="mt-0.5 text-[12px] text-muted-foreground sm:text-[13px]">All platforms, compared with the 7 days before</p>
            </div>
          </div>
          <div className="relative mt-2 sm:mt-3">
            <Bar className={`${CHART_BOX.base} w-full rounded-xl`} />
          </div>
        </section>
        <section className="pulse-card flex min-w-0 flex-col p-3.5 sm:p-5">
          <h2 className="text-[15px] font-semibold tracking-tight sm:text-[16px]">Top posts</h2>
          <div className="mt-1.5 flex flex-col">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex max-lg:[&:nth-child(n+4)]:hidden min-h-11 items-center gap-2.5 px-1 py-1">
                <Bar className="h-9 w-9 shrink-0 rounded-lg" />
                <span className="min-w-0 flex-1">
                  <Bar className="h-3.5 w-3/4" />
                  <Bar className="mt-2 h-1 w-full rounded-full" />
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
