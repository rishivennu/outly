"use client";
import { useState } from "react";
import { ChevronDown, Lightbulb, TrendingDown, TrendingUp } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { cn } from "@/lib/utils";
import { ConfidenceBadge } from "./bits";
import { useFolds } from "./Fold";
import { differenceText, firstActionable, summaryCards, type SummaryCard, type SummaryId } from "./hub-core";
import { attentionEmptyText, evidenceLine, formatLabel, isPlatformKey, platformLabel, workingEmptyText } from "./view-core";
import type { Overview, Signal } from "./types";

/**
 * R1553: the three cards at the top: what is working, what needs improvement, what to try next. Each leads with one
 * line and opens to the measured changes behind it. They fold through the page's FoldProvider, so Expand all and a
 * #intel-working link reach them like every other card.
 */
const ICON: Record<SummaryId, typeof TrendingUp> = { "intel-working": TrendingUp, "intel-attention": TrendingDown, "intel-try": Lightbulb };

function SignalRow({ s }: { s: Signal }) {
  return (
    <li className="rounded-2xl bg-background/60 p-3 hairline">
      <p className="text-[14px] font-medium leading-snug">{s.title}</p>
      <p className="mt-1 text-[13px] text-muted-foreground tabular">{evidenceLine(s.evidence)}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary/70 px-2.5 py-1 font-medium hairline">
          {isPlatformKey(s.platform) && <PlatformOrb platform={s.platform} size={14} />}
          {platformLabel(s.platform)}, {formatLabel(s.format).toLowerCase()}
        </span>
        <ConfidenceBadge level={s.confidence} n={s.postsAnalyzed} />
      </div>
    </li>
  );
}

function Explanation({ card, data }: { card: SummaryCard; data: Pick<Overview, "working" | "attention" | "recommendations" | "recommendationsReason"> }) {
  if (card.id === "intel-try") {
    const r = firstActionable(data.recommendations ?? []);
    if (!r) return <p className="text-[13px] text-muted-foreground">{card.headline}</p>;
    return (
      <div className="grid gap-2">
        <p className="text-[13px] leading-relaxed">{r.why}</p>
        <p className="text-[13px] text-muted-foreground tabular">{evidenceLine(r.evidence)}</p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-secondary/70 px-2.5 py-1 text-xs font-semibold hairline">{differenceText(r.evidence)}</span>
          <ConfidenceBadge level={r.confidence} n={r.postsAnalyzed} />
        </div>
      </div>
    );
  }
  const signals = card.id === "intel-working" ? data.working : data.attention;
  if (!signals.length) return <p className="text-[13px] text-muted-foreground">{card.id === "intel-working" ? workingEmptyText : attentionEmptyText}</p>;
  return <ul className="grid gap-2">{signals.map((s) => <SignalRow key={s.id} s={s} />)}</ul>;
}

function SummaryTile({ card, data }: { card: SummaryCard; data: Pick<Overview, "working" | "attention" | "recommendations" | "recommendationsReason"> }) {
  const folds = useFolds();
  const [solo, setSolo] = useState(false);
  const open = folds ? folds.isOpen(card.id) : solo;
  const toggle = () => (folds ? folds.toggle(card.id) : setSolo((v) => !v));
  const Icon = ICON[card.id];
  return (
    <section aria-labelledby={card.id} data-fold={open ? "open" : "closed"} className="glass flex min-w-0 flex-col rounded-[28px] p-5">
      <div className="flex items-start justify-between gap-3">
        <h3 id={card.id} className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
          <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" strokeWidth={1.8} />
          {card.title}
        </h3>
        {card.status && <span className="whitespace-nowrap rounded-full bg-secondary/70 px-2.5 py-1 text-xs font-semibold hairline">{card.status}</span>}
      </div>
      <p className="mt-2 line-clamp-3 text-[14px] leading-snug">{card.headline}</p>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${card.id}-body`}
        onClick={toggle}
        className="-mx-2 mt-auto inline-flex min-h-11 items-center gap-1.5 self-start rounded-full px-2 pt-2 text-[13px] font-medium text-muted-foreground transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [@media(hover:hover)]:hover:text-foreground"
      >
        {open ? "Hide the explanation" : "Why we say this"}
        <ChevronDown aria-hidden="true" className={cn("h-4 w-4 transition-transform duration-menu motion-reduce:transition-none", open && "rotate-180")} strokeWidth={1.8} />
      </button>
      <div id={`${card.id}-body`} inert={!open || undefined} className={cn("grid transition-[grid-template-rows,opacity] duration-menu motion-reduce:transition-none", open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
        <div className="min-h-0 overflow-hidden">
          <div className="grid gap-2 pt-2">
            <Explanation card={card} data={data} />
            <p className="text-xs leading-relaxed text-muted-foreground">{card.rule}</p>
          </div>
        </div>
      </div>
    </section>
  );
}

export function SummaryCards({ data }: { data: Pick<Overview, "working" | "attention" | "recommendations" | "recommendationsReason"> }) {
  const cards = summaryCards(data);
  return (
    <div className="grid min-w-0 items-start gap-3 md:grid-cols-3">
      {cards.map((c) => (
        <SummaryTile key={c.id} card={c} data={data} />
      ))}
    </div>
  );
}
