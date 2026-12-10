"use client";
/**
 * R1450: "The more you create, the better your agent understands you." An example creator profile (six facets), the
 * feedback it is built from, and three example insights. Nothing here is read from an account: the profile says
 * "Example profile", every insight carries an "Example" tag, and the two lines under it separate what works today
 * from what is still in progress. On a phone the profile opens with three facets and a button for the rest.
 */
import { useState } from "react";
import { ChevronDown, CircleCheck, Clock3, Lightbulb, Lock, ThumbsDown, ThumbsUp } from "lucide-react";
import { Shell } from "@/components/marketing/bits";
import { NumberTicker } from "@/components/ui/number-ticker";
import { FACETS, INSIGHTS, MEMORY, MEMORY_COUNTS, type Facet } from "@/lib/marketing/agent-page";
import { cn } from "@/lib/utils";
import { Head, Tag } from "./parts";
import s from "./agent.module.css";

/** Facets a phone shows before "Show the full profile". */
const FIRST = 3;

function FacetBody({ f }: { f: Facet }) {
  if (f.kind === "text") return <p className="mt-1.5 text-[14.5px] font-medium leading-snug">{f.value}</p>;
  if (f.kind === "chips")
    return (
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {f.values.map((v) => (
          <li key={v} className={s.chip}>
            {v}
          </li>
        ))}
      </ul>
    );
  return (
    <ul className="mt-2 grid gap-2">
      {f.values.map((v) => (
        <li key={v.name}>
          <div className="flex items-baseline justify-between gap-3 text-[13px]">
            <span>{v.name}</span>
            <span className="tabular-nums text-muted-foreground">{v.pct}</span>
          </div>
          <div className={cn(s.barTrack, "mt-1")} aria-hidden="true">
            <div className={s.barFill} style={{ ["--v" as string]: v.pct / 100 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Memory() {
  const [all, setAll] = useState(false);
  const total = MEMORY_COUNTS.approved + MEMORY_COUNTS.rejected;

  return (
    <section id="memory" className={cn(s.section, "scroll-mt-20")} aria-labelledby="memory-title">
      <Shell>
        <Head no="04" id="memory-title" eyebrow="Memory and personalization" title={MEMORY.title} body={MEMORY.body} />

        <div data-fx="memory" className="mx-auto mt-8 grid max-w-[1176px] gap-3.5 sm:mt-10 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-5">
          <div className={cn(s.card, "p-4 sm:p-5")}>
            <header className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[15px] font-semibold">Creator profile</h3>
              <Tag>Example profile</Tag>
            </header>
            <p className="mt-1 text-[13px] text-muted-foreground">The scores are an example scale from 0 to 100, not real results.</p>
            <ul className={cn(s.facets, "mt-3.5 grid gap-2.5 sm:grid-cols-2")} data-short={all ? undefined : ""}>
              {FACETS.map((f, i) => (
                <li key={f.id} className={cn(s.inset, "p-3 sm:p-3.5")} data-more={i >= FIRST ? "" : undefined}>
                  <h4 className="text-[12px] font-semibold uppercase tracking-[0.07em] text-muted-foreground">{f.label}</h4>
                  <FacetBody f={f} />
                </li>
              ))}
            </ul>
            {!all && (
              <button type="button" className={cn(s.btn, s.btnGhost, s.btnSm, "mt-3 w-full sm:hidden")} onClick={() => setAll(true)}>
                Show the full profile
                <ChevronDown className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="grid content-start gap-3.5 lg:gap-5">
            <div className={cn(s.card, "p-4 sm:p-5")}>
              <header className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[15px] font-semibold">What the agent noticed</h3>
                <Tag>Examples</Tag>
              </header>
              <ul className="mt-3 grid gap-2.5">
                {INSIGHTS.map((x) => (
                  <li key={x.id} className={cn(s.inset, "flex items-start gap-2.5 p-3")}>
                    <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-lime" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="text-[14px] leading-snug">{x.text}</p>
                      <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground">
                        <Tag>{MEMORY.exampleTag}</Tag>
                        {x.source}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            <div className={cn(s.card, "p-4 sm:p-5")}>
              <header className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[15px] font-semibold">Approved and rejected suggestions</h3>
                <Tag>Example</Tag>
              </header>
              <div className="mt-3 grid grid-cols-2 gap-2.5">
                <p className={cn(s.inset, "p-3")}>
                  <span className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
                    <ThumbsUp className="h-3.5 w-3.5 text-lime" aria-hidden="true" />
                    Approved
                  </span>
                  <NumberTicker value={MEMORY_COUNTS.approved} className="mt-1.5 text-[1.75rem] font-semibold leading-none" />
                </p>
                <p className={cn(s.inset, "p-3")}>
                  <span className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
                    <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" />
                    Rejected
                  </span>
                  <NumberTicker value={MEMORY_COUNTS.rejected} className="mt-1.5 text-[1.75rem] font-semibold leading-none" />
                </p>
              </div>
              <div className={cn(s.barTrack, "mt-3")} aria-hidden="true">
                <div className={s.barFill} style={{ ["--v" as string]: MEMORY_COUNTS.approved / total }} />
              </div>
              <p className="mt-2.5 text-[13px] leading-relaxed text-muted-foreground">Each yes or no is recorded with your profile. Turning that feedback into automatic adjustments is still in progress.</p>
            </div>
          </div>
        </div>

        <div data-fx="stack" className="mx-auto mt-4 grid max-w-[1176px] gap-2.5 sm:mt-5 md:grid-cols-3 md:gap-3.5">
          <p className={cn(s.inset, "flex items-start gap-2.5 p-3 text-[13.5px] leading-relaxed text-muted-foreground sm:p-3.5")}>
            <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-lime" aria-hidden="true" />
            {MEMORY.today}
          </p>
          <p className={cn(s.inset, "flex items-start gap-2.5 p-3 text-[13.5px] leading-relaxed text-muted-foreground sm:p-3.5")}>
            <Clock3 className="mt-0.5 h-4 w-4 shrink-0 text-[#ffc670]" aria-hidden="true" />
            {MEMORY.planned}
          </p>
          <p className={cn(s.inset, "flex items-start gap-2.5 p-3 text-[13.5px] leading-relaxed text-muted-foreground sm:p-3.5")}>
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-lime" aria-hidden="true" />
            One profile per creator. It is built only from the accounts you authorize and the feedback you give, and it is never shared with another creator.
          </p>
        </div>
      </Shell>
    </section>
  );
}
