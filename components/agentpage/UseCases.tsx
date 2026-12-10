"use client";
/**
 * R1450: three example instructions. "Try Demo" loads that instruction into the guided demo above, starts it and
 * takes the visitor there; it is the same demo, on the same sample data, not a second one.
 */
import { Building2, ChevronRight, Clapperboard, Info, Play, Store, type LucideIcon } from "lucide-react";
import { Shell } from "@/components/marketing/bits";
import { SCENARIOS, USE_CASES } from "@/lib/marketing/agent-page";
import { cn } from "@/lib/utils";
import { glideTo, useDemo } from "./demo-store";
import { Head } from "./parts";
import s from "./agent.module.css";

const ICON: Record<(typeof USE_CASES)[number]["id"], LucideIcon> = { creator: Clapperboard, business: Store, agency: Building2 };

export function UseCases() {
  const { send } = useDemo();
  return (
    <section id="examples" className={cn(s.section, "scroll-mt-20")} aria-labelledby="examples-title">
      <Shell>
        <Head no="06" id="examples-title" eyebrow="Example workflows" title="Three instructions to try." body="Pick one and the guided demo runs it with sample data." />
        <ul data-fx="cases" className="mx-auto mt-8 grid max-w-[1176px] gap-3.5 sm:mt-10 md:grid-cols-3 md:gap-4">
          {USE_CASES.map((u) => {
            const sc = SCENARIOS[u.id];
            const Icon = ICON[u.id];
            return (
              <li key={u.id} className={cn(s.card, "flex flex-col p-4 sm:p-5")}>
                <div className="flex items-center gap-3">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-lime/[0.1] text-lime" aria-hidden="true">
                    <Icon className="h-5 w-5" />
                  </span>
                  <h3 className="text-[16.5px] font-semibold leading-tight">{sc.who}</h3>
                </div>
                <blockquote className="mt-3.5 text-[15px] leading-snug">&ldquo;{sc.instruction}&rdquo;</blockquote>
                <ol className="mt-4 flex flex-wrap items-center gap-x-1 gap-y-1.5" aria-label={`What the agent does for ${sc.who}`}>
                  {u.flow.map((f, i) => (
                    <li key={f} className="flex items-center gap-1">
                      {i > 0 && <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />}
                      <span className={s.chip}>{f}</span>
                    </li>
                  ))}
                </ol>
                {u.tag && (
                  <p className="mt-3 flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
                    <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    {u.tag}
                  </p>
                )}
                <div className="mt-auto pt-4">
                  <button
                    type="button"
                    className={cn(s.btn, s.btnGhost)}
                    aria-label={`Try Demo: ${sc.who}`}
                    onClick={() => {
                      send({ type: "scenario", id: u.id, start: true });
                      glideTo("demo-run", 104);
                    }}
                  >
                    <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                    Try Demo
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </Shell>
    </section>
  );
}
