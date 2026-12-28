import Link from "next/link";
import { ArrowUpRight, BrainCircuit } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { isPlatform } from "@/lib/domain";
import { LEVEL_LABEL, LEVEL_SHORT } from "@/lib/intelligence/profile-core";
import { baselineLine, platformName, recoView, sampleShort, type IntelligencePulse } from "@/lib/intelligence/pulse-core";

const num = (n: number) => Math.round(n).toLocaleString("en");
const ROWS = 3;

/**
 * R1606: Intelligence pulse inside the Analytics Home grid. The personal recommendation leads (action, platform,
 * confidence, the numbers behind it and their sample, said as an observed pattern); compact baseline rows follow,
 * and the full lines sit behind "More detail". Rendered only when intelligencePulse() returns one, so the plan
 * gating is the engine's own. The Clipper has its own summary on this page.
 */
/** An entitled owner with nothing learned yet (or a read that ran out of time) still gets the panel, in words. */
export const EMPTY_INTEL: IntelligencePulse = { platforms: [], recommendation: null, clipper: null, computedAt: "" };

export function IntelPanel({ p }: { p: IntelligencePulse }) {
  const r = p.recommendation ? recoView(p.recommendation) : null;
  const rows = p.platforms.slice(0, ROWS);
  return (
    <section aria-labelledby="intel-panel-h" data-intel-panel="" className="pulse-card flex h-full min-w-0 flex-col p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 id="intel-panel-h" className="flex items-center gap-2 text-[16px] font-semibold tracking-tight">
          <BrainCircuit className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> Intelligence pulse
        </h2>
        <Link href="/intelligence" className="-mr-2 inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-[13px] font-medium text-muted-foreground [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          Open <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>

      {r ? (
        <div className="mt-3 rounded-2xl bg-[hsl(var(--lime)/0.07)] p-3.5 hairline" data-reco="">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted-foreground">
            <span>Worth testing on {r.platform}</span>
            <span className="rounded-full bg-background/60 px-2 py-0.5 font-medium text-foreground/80 hairline">{r.confidence}</span>
          </p>
          <p className="mt-1.5 text-[15px] font-semibold leading-snug">{r.action}</p>
          {r.support && <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground tabular-nums">{r.support}</p>}
          {r.sample && <p className="mt-0.5 text-[12px] text-muted-foreground tabular-nums">{r.sample}</p>}
          <p className="mt-1 text-[12px] text-muted-foreground">{r.caveat}</p>
          <Link href="/intelligence#intel-personal" className="mt-3 inline-flex h-11 items-center gap-1.5 rounded-2xl bg-lime px-4 text-[14px] font-semibold text-[hsl(var(--lime-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
            Review recommendation
          </Link>
        </div>
      ) : (
        <p className="mt-3 rounded-2xl bg-secondary/40 p-3.5 text-[13px] text-muted-foreground">No recommendation yet. One shows up when your own posts point to a clear pattern.</p>
      )}

      <h3 className="mt-4 text-[13px] font-medium text-muted-foreground">Your baselines</h3>
      {rows.length === 0 ? (
        <p className="mt-1.5 text-[13px] text-muted-foreground">Nothing measured yet. Baselines appear once a published post is a day old and has numbers.</p>
      ) : (
        <ul className="mt-1 flex flex-col" data-baselines="">
          {rows.map((x) => (
            <li key={x.platform} className="flex min-h-11 items-center gap-2.5 border-t border-border/50 py-1.5 first:border-t-0">
              {isPlatform(x.platform) && <PlatformOrb platform={x.platform} size={22} square />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">
                  {platformName(x.platform)}
                  {x.top && <span className="font-normal text-muted-foreground"> · {x.top.format}</span>}
                </span>
                <span className="block truncate text-[12px] text-muted-foreground tabular-nums">
                  {x.top ? `${num(x.top.low)} to ${num(x.top.high)} · ${sampleShort(x.top) ?? "sample unknown"}` : "No measured post yet, so no number."}
                </span>
              </span>
              {x.top && (
                <span className="shrink-0 text-right">
                  <span className="block text-[15px] font-semibold tabular-nums">~{num(x.top.predicted)}</span>
                  <span className="block text-[11px] text-muted-foreground">typical views</span>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {p.platforms.length > 0 && (
        <details className="group mt-auto pt-2">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 rounded-xl text-[13px] font-medium text-muted-foreground [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <span className="group-open:hidden">More detail</span>
            <span className="hidden group-open:inline">Less detail</span>
          </summary>
          <ul className="flex flex-col gap-1.5 pb-1 text-[13px] leading-relaxed text-muted-foreground">
            {p.platforms.map((x) => (
              <li key={x.platform}>
                <span title={LEVEL_LABEL[x.level]} className="mr-1.5 rounded-full bg-secondary px-1.5 py-px text-[11px] font-medium text-foreground/80">
                  <span aria-hidden="true">{LEVEL_SHORT[x.level]}</span>
                  <span className="sr-only">{LEVEL_LABEL[x.level]}</span>
                </span>
                {baselineLine(x)}
              </li>
            ))}
          </ul>
          <Link href="/intelligence#intel-baselines" className="inline-flex min-h-11 items-center gap-1 text-[13px] font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            All baselines <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </details>
      )}
    </section>
  );
}
