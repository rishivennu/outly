"use client";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

export type SkeletonShape = "overview" | "grid" | "calendar" | "list" | "settings" | "analytics" | "platform" | "cards" | "billing";

const Bar = ({ className, style }: { className?: string; style?: React.CSSProperties }) => <div className={cn("skeleton rounded-lg", className)} style={style} />;
const Panel = ({ className, children }: { className?: string; children?: React.ReactNode }) => <div className={cn("rounded-[24px] bg-foreground/[0.025] p-5 hairline", className)}>{children}</div>;

/** One stat card's worth of bars. */
const Stat = () => (
  <Panel>
    <Bar className="h-3 w-20" />
    <Bar className="mt-3 h-7 w-24" />
  </Panel>
);
const Rows = ({ n = 5, h = "h-11" }: { n?: number; h?: string }) => (
  <div className="space-y-3">
    {Array.from({ length: n }, (_, i) => (
      <Bar key={i} className={cn(h, "rounded-xl")} style={{ opacity: 1 - i * 0.12 }} />
    ))}
  </div>
);
const Head = ({ wide = false }: { wide?: boolean }) => (
  <div className="space-y-3">
    <Bar className="h-3 w-24" />
    <Bar className={cn("h-10 max-w-[80%] rounded-xl", wide ? "w-[34rem]" : "w-80")} />
    <Bar className="h-4 w-[26rem] max-w-[90%]" />
  </div>
);

/** The page outline each studio route draws while its data loads (block for block, roughly where it lands). */
function Shape({ shape, tabs, longTitle }: { shape: SkeletonShape; tabs?: React.ReactNode; longTitle?: boolean }) {
  switch (shape) {
    case "overview":
      return (
        <>
          <Head wide />
          <div className="mt-8 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Stat key={i} />)}</div>
          <div className="mt-3 grid gap-3 lg:grid-cols-[1.6fr_1fr]">
            <Panel className="h-72" />
            <Panel className="h-72" />
          </div>
        </>
      );
    case "analytics":
      return (
        <>
          {/* R1624: the header as it is now: the headline with the range beside it, its dates, then the row of profiles. */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="w-full space-y-2 sm:w-auto sm:flex-1">
              <Bar className="h-7 w-[34rem] max-w-[92%] rounded-xl sm:h-8" />
              <Bar className="h-4 w-72 max-w-[80%]" />
            </div>
            <Bar className="h-11 w-32 rounded-full" />
          </div>
          <div className="mt-2 flex h-[52px] items-center gap-2 overflow-hidden">
            <Bar className="h-11 w-16 shrink-0 rounded-full" />
            {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="skeleton h-9 w-9 shrink-0 rounded-full" />)}
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">{[0, 1, 2, 3, 4].map((i) => <Stat key={i} />)}</div>
          <div className="mt-3 grid gap-3 lg:grid-cols-[1.6fr_1fr]">
            <Panel className="h-[380px]" />
            <Panel className="h-[380px]" />
          </div>
        </>
      );
    case "platform":
      return (
        <>
          {/* R1626: the header as it is now, so a phone's row of platforms stays in its place from one platform to the next. */}
          <div className="mt-3 flex items-center gap-3">
            <div className="skeleton h-12 w-12 shrink-0 rounded-full sm:h-14 sm:w-14" />
            <div className="w-full space-y-2">
              <Bar className="h-6 w-56 max-w-[70%] rounded-xl sm:h-7" />
              <Bar className="h-3.5 w-32" />
            </div>
          </div>
          <div className="mt-2 flex h-11 items-center justify-between">
            <Bar className="h-11 w-28 rounded-full" />
            <Bar className="mr-14 h-6 w-14 rounded-full" />
          </div>
          <div className="mt-2 flex h-11 gap-1 overflow-hidden sm:gap-1.5">{[0, 1, 2, 3, 4, 5].map((i) => <Bar key={i} className="h-11 min-w-11 flex-1 rounded-[14px]" />)}</div>
          <div className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Stat key={i} />)}</div>
          <Panel className="mt-3 h-80" />
        </>
      );
    case "grid":
      // The Content page opens on a centred full-bleed band (ContentLibrary header), so the outline does too (1104).
      // R1497: with the Content tabs (drawn still, under the heading bar) the bar holds its place while a tab loads.
      return (
        <>
          {tabs ? (
            // R1504: the Content header as it is now, left-aligned and compact: eyebrow, title, the page's line, the tabs.
            <div className="frame-bleed -mt-8 flex flex-col items-start pb-2 pt-6 lg:-mt-14 lg:pt-8">
              {/* The eyebrow's 18px line and the title's line box (st-title 28/30/34px at 1.08), so the bar lands where the page's does. */}
              <div className="flex h-[18px] items-center">
                <Bar className="h-3 w-24" />
              </div>
              <Bar className="mt-2 h-[30px] w-[34rem] max-w-[80%] rounded-xl md:h-8 lg:h-[37px]" />
              {/* longTitle: the page's title takes two lines on a phone (Media Library, Content Vault). */}
              {longTitle && <Bar className="mt-1.5 h-6 w-[20rem] max-w-[60%] rounded-xl sm:hidden" />}
              <Bar className="mt-3 h-4 w-[30rem] max-w-[90%]" />
              {tabs}
            </div>
          ) : (
            <div className="frame-bleed -mt-8 flex flex-col items-center pt-10 lg:-mt-14 lg:pt-16 [&>div]:flex [&>div]:w-full [&>div]:flex-col [&>div]:items-center">
              <Head wide />
            </div>
          )}
          <div className="mt-5 flex flex-wrap gap-2">{[0, 1, 2, 3].map((i) => <Bar key={i} className="h-11 w-24 rounded-full" />)}</div>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">{[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <Panel key={i} className="h-60" />)}</div>
        </>
      );
    case "calendar":
      return (
        <>
          <Head />
          <div className="mt-8 flex items-center justify-between gap-3">
            <Bar className="h-11 w-48 rounded-full" />
            <Bar className="h-11 w-40 rounded-full" />
          </div>
          <Panel className="mt-5 p-3 sm:p-4">
            <div className="grid grid-cols-7 gap-2">{Array.from({ length: 35 }, (_, i) => <Bar key={i} className="h-20 rounded-xl sm:h-24" style={{ opacity: 0.55 + ((i * 7) % 5) * 0.09 }} />)}</div>
          </Panel>
        </>
      );
    case "list":
      return (
        <>
          <Head />
          <div className="mt-8 flex flex-wrap gap-2">{[0, 1, 2].map((i) => <Bar key={i} className="h-11 w-28 rounded-full" />)}</div>
          <Panel className="mt-5">
            <Rows n={6} h="h-16" />
          </Panel>
        </>
      );
    case "settings":
      return (
        <>
          <Head wide />
          <div className="mt-8 grid max-w-6xl gap-6 lg:mt-10 lg:grid-cols-[14.5rem_minmax(0,1fr)] lg:gap-10">
            <div className="hidden space-y-1.5 lg:block">{[0, 1, 2, 3, 4, 5].map((i) => <Bar key={i} className="h-11 rounded-xl" />)}</div>
            <Bar className="h-12 rounded-2xl lg:hidden" />
            <div className="space-y-3">
              <Bar className="h-7 w-40" />
              <Panel className="h-44" />
              <Panel className="h-56" />
            </div>
          </div>
        </>
      );
    case "billing":
      // 1098: header, plan + manage row, the usage grid, plan cards, then payment method + history.
      return (
        <div>
          <Head />
          <div className="mt-8 grid gap-4 lg:grid-cols-[1.4fr_1fr]">
            <Panel className="h-[300px]">
              <Bar className="h-4 w-28" />
              <Bar className="mt-5 h-8 w-48 rounded-xl" />
              <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3">{[0, 1, 2].map((i) => <Bar key={i} className="h-16 rounded-[18px]" />)}</div>
            </Panel>
            <Panel className="h-[300px]">
              <Bar className="h-4 w-36" />
              <div className="mt-5"><Rows n={3} h="h-12" /></div>
            </Panel>
          </div>
          <Panel className="mt-4">
            <Bar className="h-4 w-36" />
            <div className="mt-4 grid grid-cols-2 gap-2.5 lg:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <Bar key={i} className="h-[92px] rounded-[20px]" />)}</div>
          </Panel>
          <div className="mt-10 grid gap-4 md:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <Panel key={i} className="h-80" />)}</div>
        </div>
      );
    default:
      return (
        <>
          <Head />
          <div className="mt-8 grid gap-3 md:grid-cols-3">{[0, 1, 2].map((i) => <Panel key={i} className="h-40" />)}</div>
          <Panel className="mt-3">
            <Rows n={4} />
          </Panel>
        </>
      );
  }
}

/**
 * Route loader for the studio (1065; replaces the full-screen hopping mascot, which made every click read as
 * "page, loader, page"). The outline of the page appears in place, after a 120ms beat so a fast route
 * swaps straight in without a flash, and the route stage settles the real blocks over it when they arrive.
 * Only a slow load (over 1.2 s) adds the old cheerful line, in a small pill at the top.
 */
export function RouteSkeleton({ shape, label, lines = [], frame = "page-frame pb-16 pt-8 lg:pt-14", tabs, longTitle }: { shape: SkeletonShape; label: string; lines?: string[]; frame?: string; tabs?: React.ReactNode; longTitle?: boolean }) {
  const [slow, setSlow] = useState(false);
  const [n, setN] = useState(0);
  // 1079: a loader still up after 12 s has almost always lost its request (a dropped connection, a deploy
  // mid-visit). Say so and offer the one fix that works, instead of spinning on forever.
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 1200);
    const u = setTimeout(() => setStuck(true), 12_000);
    return () => {
      clearTimeout(t);
      clearTimeout(u);
    };
  }, []);
  useEffect(() => {
    if (!slow || lines.length < 2) return;
    const t = setInterval(() => setN((v) => v + 1), 1800);
    return () => clearInterval(t);
  }, [slow, lines.length]);
  const line = lines.length ? lines[n % lines.length] : null;
  return (
    <div data-route-skeleton="" role="status" aria-busy="true" className={cn("route-skel relative", frame)}>
      <span className="sr-only">{label}</span>
      {stuck ? (
        <div className="route-slow absolute left-1/2 top-3 z-10 flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-full bg-background/95 py-1 pl-4 pr-1 text-[13px] font-medium text-foreground/80 shadow-sm hairline" role="alert">
          <span>Taking longer than usual.</span>
          <button type="button" onClick={() => location.reload()} className="inline-flex h-11 items-center rounded-full bg-foreground px-4 text-[13px] font-semibold text-background focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground">
            Reload
          </button>
        </div>
      ) : slow && (
        <p className="route-slow absolute left-1/2 top-3 z-10 flex h-8 -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full bg-background/90 px-3.5 text-[13px] font-medium text-muted-foreground shadow-sm hairline" aria-hidden="true">
          <span className="live-dot" />
          {label}
          {line && <span key={line} className="fl-line hidden text-foreground/80 sm:inline">· {line}</span>}
        </p>
      )}
      <div aria-hidden="true">
        <Shape shape={shape} tabs={tabs} longTitle={longTitle} />
      </div>
    </div>
  );
}
