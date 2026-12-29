/**
 * R1617: the Views over time chart's box heights, shared by the chart (components/dashboard/ViewsChart.tsx) and the
 * loading skeleton (PulseSkeleton, a server component, which may not import values from a "use client" file).
 * 216px on a phone leaves a 180px plot (the chart keeps 26px for the date axis and 10px above), 240px from sm;
 * expanded, 320 and 360. The box has its height before any script runs, so nothing moves when it is measured.
 */
export const CHART_BOX = { base: "h-[216px] sm:h-[240px]", tall: "h-[320px] sm:h-[360px]" } as const;
