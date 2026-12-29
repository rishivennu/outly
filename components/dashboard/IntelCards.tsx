"use client";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { ArrowUpRight, BrainCircuit, ChevronDown } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PLATFORM_META, isPlatform, type Platform } from "@/lib/domain";
import type { BaselineRow, RecoCompare } from "@/lib/intelligence/pulse-core";
import { inScope, usePulseScope } from "./pulse-scope";
import { cn } from "@/lib/utils";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const SUMMARY = cn("flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl [&::-webkit-details-marker]:hidden", FOCUS);
const pname = (p: string) => PLATFORM_META[p as Platform]?.name ?? p;

/** What the server hands the card: plain words and numbers, already in observed-pattern language (recoView). */
export type RecoData = {
  platformId: string;
  platform: string;
  action: string;
  confidence: string;
  compare: RecoCompare | null;
  support: string | null;
  sample: string | null;
  caveat: string;
} | null;

/**
 * R1617: the one recommendation that matters most, as a comparison card: the action, where, how sure, the two sides'
 * medians next to each other with their own samples, and the gap. The full sentences (method, both samples, the
 * window, the caveat) sit behind "Evidence"; one short line keeps "observed, not promised" on the card itself. With
 * another platform picked on Home, a recommendation for a different one steps out of the way.
 */
export function RecoCard({ r }: { r: RecoData }) {
  const scope = usePulseScope();
  if (r && !inScope(scope, r.platformId)) return null;
  if (!r && scope !== "all") return null;
  return (
    <section aria-labelledby="intel-panel-h" data-intel-panel="" className="pulse-card flex min-w-0 flex-col p-3.5 sm:p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 id="intel-panel-h" className="flex items-center gap-2 text-[15px] font-semibold tracking-tight sm:text-[16px]">
          <BrainCircuit className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> Intelligence pulse
        </h2>
        <Link href="/intelligence" className={cn("-my-1.5 -mr-2 inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-[13px] font-medium text-muted-foreground [@media(hover:hover)]:hover:text-foreground", FOCUS)}>
          Open <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>
      {r ? (
        <div className="mt-2" data-reco="">
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-muted-foreground">
            {isPlatform(r.platformId) && <PlatformOrb platform={r.platformId} size={16} square />}
            <span>{r.platform}</span>
            <span aria-hidden="true">{"\u00b7"}</span>
            <span className="rounded-full bg-secondary px-2 py-px font-medium text-foreground/85" data-reco-confidence="">{r.confidence}</span>
          </p>
          <p className="mt-1.5 text-[15px] font-semibold leading-snug">{r.action}</p>
          {r.compare ? (
            <div className="mt-2.5" data-reco-compare="">
              <dl className="grid grid-cols-2 gap-2">
                {([r.compare.better, r.compare.worse] as const).map((s, i) => (
                  <div key={i} className={cn("min-w-0 rounded-xl px-3 py-2", i === 0 ? "bg-[hsl(var(--lime)/0.1)] ring-1 ring-inset ring-[hsl(var(--lime)/0.28)]" : "bg-secondary/60")}>
                    <dt className="truncate text-[12px] font-medium text-muted-foreground">{s.label}</dt>
                    <dd className="text-[18px] font-bold leading-tight tabular-nums">{s.value}</dd>
                    <dd className="text-[11.5px] text-muted-foreground tabular-nums">{s.n} {s.n === 1 ? "post" : "posts"}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-1.5 text-[12px] text-muted-foreground tabular-nums">
                {r.compare.metric}, {r.compare.lift}% apart <span aria-hidden="true">{"\u00b7"}</span> observed, not a guarantee
              </p>
            </div>
          ) : (
            r.support && <p className="mt-1 text-[13px] leading-snug text-muted-foreground tabular-nums">{r.support}</p>
          )}
          <details className="group mt-1">
            <summary className={cn(SUMMARY, "text-[13px] font-medium text-muted-foreground [@media(hover:hover)]:hover:text-foreground")}>
              Evidence
              <ChevronDown className="h-4 w-4 transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
            </summary>
            <div className="flex flex-col gap-1 pb-2 text-[13px] leading-relaxed text-muted-foreground" data-reco-evidence="">
              {r.support && <p className="tabular-nums">{r.support}.</p>}
              {r.sample && <p className="tabular-nums">{r.sample}.</p>}
              {r.compare && !r.support?.includes(r.compare.period) && <p>Measured over {r.compare.period}.</p>}
              <p>{r.caveat}</p>
              <Link href="/intelligence#intel-personal" className={cn("inline-flex min-h-11 w-fit items-center gap-1 font-medium text-foreground underline underline-offset-4", FOCUS)}>
                How it was worked out <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>
          </details>
          <Link href="/intelligence#intel-personal" className={cn("mt-1 inline-flex h-10 items-center rounded-xl bg-lime px-4 text-[14px] font-semibold text-[hsl(var(--lime-foreground))] touch:h-11 focus-visible:ring-offset-2 focus-visible:ring-offset-background", FOCUS)}>
            Review recommendation
          </Link>
        </div>
      ) : (
        <p className="mt-2 rounded-xl bg-secondary/40 p-3 text-[13px] text-muted-foreground">No recommendation yet. One shows up when your own posts point to a clear pattern.</p>
      )}
    </section>
  );
}

/**
 * R1617: "Your baselines", closed by default: one row per platform with its typical views, the usual range and the
 * sample behind it. Only those numbers; the recommendation's statistics stay on its own card. A picked platform
 * leaves only its own row.
 */
export function BaselinesCard({ rows }: { rows: BaselineRow[] }) {
  const scope = usePulseScope();
  const shown = rows.filter((x) => inScope(scope, x.platform));
  const count = shown.filter((x) => x.typical).length;
  // R1621: with a platform picked the recommendation often steps aside and this card is alone beside the table, so on
  // a computer it opens to that platform's numbers. It only opens on a new pick; closing it stays closed.
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (scope !== "all" && box.current && window.matchMedia("(min-width: 1024px)").matches) box.current.open = true;
  }, [scope]);
  return (
    <details ref={box} className="pulse-card group min-w-0 px-3.5 sm:px-4" data-baselines-card="">
      <summary className={cn(SUMMARY, "-mx-1 min-h-12 px-1")}>
        <span className="flex-1 text-[15px] font-semibold tracking-tight sm:text-[16px]">Your baselines</span>
        <span className="text-[13px] text-muted-foreground tabular-nums">
          {scope !== "all" ? pname(scope) : count ? `${count} ${count === 1 ? "platform" : "platforms"}` : "None yet"}
        </span>
        <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
      </summary>
      {shown.length === 0 || count === 0 ? (
        <p className="pb-3 text-[13px] text-muted-foreground">
          {scope !== "all" ? `No baseline for ${pname(scope)} yet.` : "Nothing measured yet."} Baselines appear once a published post is a day old and has numbers.
        </p>
      ) : (
        <ul className="flex flex-col pb-1" data-baselines="">
          {shown.map((x) => (
            <li key={x.platform} className="flex min-h-11 items-center gap-2.5 border-t border-border/50 py-1.5">
              {isPlatform(x.platform) && <PlatformOrb platform={x.platform} size={22} square />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">
                  {x.name}
                  {x.format && <span className="font-normal text-muted-foreground"> {"\u00b7"} {x.format}</span>}
                </span>
                <span className="block truncate text-[12px] text-muted-foreground tabular-nums">
                  {x.range ? `${x.range} ${"\u00b7"} ${x.sample}` : "No measured post yet, so no number."}
                </span>
              </span>
              {x.typical && (
                <span className="shrink-0 text-right">
                  <span className="block text-[15px] font-semibold tabular-nums">~{x.typical}</span>
                  <span className="block text-[11px] text-muted-foreground">typical views</span>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <Link href="/intelligence#intel-baselines" className={cn("mb-1 inline-flex min-h-11 items-center gap-1 text-[13px] font-medium underline underline-offset-4", FOCUS)}>
        All baselines <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
      </Link>
    </details>
  );
}
