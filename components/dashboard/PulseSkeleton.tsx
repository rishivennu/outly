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

export function PulseSkeleton({ firstName, nextPost, bar = true }: { firstName: string; nextPost: NextPost | null; bar?: boolean }) {
  return (
    <div className="page-frame pb-3 pt-2 sm:pt-5 lg:pb-16 lg:pt-8" aria-busy="true" aria-label="Loading your numbers" data-pulse-skeleton="">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 sm:gap-y-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="font-display st-title pulse-hello min-w-0 flex-1 truncate font-bold tracking-tight">Welcome back, {firstName || "there"}</h1>
            <span aria-hidden="true" className="-mb-0 -mr-1 -mt-2 h-[42px] w-[42px] shrink-0 lg:hidden" />
          </div>
          <DayPlan next={nextPost} />
        </div>
        <div className="flex min-w-0 items-center gap-2 max-sm:w-full">
          <Bar className="h-[42px] w-[132px] rounded-[15px] max-sm:flex-1" />
        </div>
      </header>

      <div className="mt-2.5 grid min-w-0 gap-2 sm:mt-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start lg:gap-4">
        <div className="min-w-0 empty:hidden">
          {bar && <Bar className="h-[60px] w-full rounded-[22px]" />}
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 lg:justify-end">
          <span className="pulse-seg gseg relative">
            {[7, 30, 90].map((r) => (
              <span key={r} className="relative z-[1] grid h-9 min-w-[48px] place-items-center rounded-[12px] px-2.5 text-[14px] font-semibold tabular-nums text-muted-foreground sm:min-w-[52px] sm:px-3">{r}D</span>
            ))}
          </span>
          <Bar className="ml-auto h-4 w-36" />
        </div>
      </div>

      <section aria-hidden="true" className="mt-2.5 grid grid-cols-2 gap-2.5 sm:mt-3 sm:gap-3 lg:grid-cols-4 lg:gap-4">
        {LABELS.map((label) => (
          <article key={label} data-kpi="" className="pulse-card flex min-w-0 flex-col p-3 sm:p-4">
            <p className="flex items-center gap-1.5 text-[12.5px] font-medium leading-tight text-muted-foreground sm:gap-2 sm:text-[13px]">
              <span className="pulse-ico" />
              <span className="min-w-0">{label}</span>
            </p>
            <span className="font-display mt-1.5 block text-[22px] font-bold leading-tight tracking-tight tabular-nums min-[400px]:text-[24px] sm:mt-2 sm:text-[28px]">
              <span className="inline-flex leading-none"><span className="skeleton inline-block h-[1em] w-[2.4em] rounded-md" /></span>
            </span>
            <div className="mt-1.5 flex min-w-0 items-center gap-2 sm:mt-2" data-kpi-foot="">
              <span className="shrink-0 whitespace-nowrap"><span className="pulse-delta is-flat w-12">{"\u00a0"}</span></span>
              <span className="h-6 min-w-0 flex-1 sm:h-7"><Bar className="h-full w-full rounded-md" /></span>
            </div>
          </article>
        ))}
      </section>

      <div aria-hidden="true" className="pulse-row mt-2.5 grid grid-cols-[minmax(0,1fr)] gap-2.5 sm:mt-3 sm:gap-3 lg:mt-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] lg:gap-4">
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
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex min-h-11 items-center gap-2.5 px-1 py-1">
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
