"use client";
import { CircleAlert, CircleCheck, CircleDot } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { InfoNote } from "@/components/ui/InfoNote";
import { comparisonLabel, type Comparison } from "@/lib/intelligence/evidence-core";
import { cn } from "@/lib/utils";
import { IntelFold } from "./Fold";
import { CONFIDENCE_WORD, formatLabel, isPlatformKey, platformLabel } from "./view-core";
import type { Confidence } from "./types";

// R1238: the small pieces every Content Intelligence section shares, so one card never invents its own look.
// R1384: a card folds (IntelFold); `summary` and `status` are what it shows while folded, `desc` opens with the body.
// R1399: `method` (how the numbers are counted) sits behind a "How this is counted" tap instead of a paragraph.
export function Card({ id, title, desc, method, summary, status, summaryFoldedOnly, children, className }: { id: string; title: string; desc?: React.ReactNode; method?: React.ReactNode; summary?: React.ReactNode; status?: React.ReactNode; summaryFoldedOnly?: boolean; children: React.ReactNode; className?: string }) {
  return (
    <IntelFold id={id} title={title} summary={summary} status={status} summaryFoldedOnly={summaryFoldedOnly} className={className}>
      {desc && <p className="max-w-2xl text-[13px] leading-relaxed text-muted-foreground">{desc}</p>}
      {method && <InfoNote className={desc ? "mt-1" : "-mt-2"}>{method}</InfoNote>}
      <div className={desc || method ? "mt-3" : undefined}>{children}</div>
    </IntelFold>
  );
}

const CONF_STYLE: Record<Confidence, string> = {
  high: "bg-lime text-[hsl(var(--lime-foreground))]",
  medium: "bg-secondary text-foreground",
  low: "bg-warning/[0.14] text-warning-ink",
};
const CONF_ICON: Record<Confidence, typeof CircleCheck> = { high: CircleCheck, medium: CircleDot, low: CircleAlert };

/** The word first, the colour and the glyph only as a second signal. */
export function ConfidenceBadge({ level, n, of }: { level: Confidence; n?: number; of?: string }) {
  const Icon = CONF_ICON[level];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold hairline", CONF_STYLE[level])}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {CONFIDENCE_WORD[level]}
      {n !== undefined && <span className="font-medium tabular">from {n.toLocaleString("en")}{of ? ` ${of}` : ""}</span>}
    </span>
  );
}

export function Chips({ platform, format }: { platform: string; format: string }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary/70 px-2.5 py-1 font-medium hairline">
        {isPlatformKey(platform) && <PlatformOrb platform={platform} size={14} />}
        {platformLabel(platform)}
      </span>
      <span className="rounded-full bg-secondary/70 px-2.5 py-1 font-medium hairline">{formatLabel(format)}</span>
    </span>
  );
}

/** "Small sample": a side under THIN_SIDE posts. Words first, the tint second. */
export function ThinChip() {
  return <span className="whitespace-nowrap rounded-full bg-warning/[0.14] px-2 py-0.5 text-[11px] font-semibold text-warning-ink">Small sample</span>;
}

const plural = (n: number) => `${n.toLocaleString("en")} ${n === 1 ? "post" : "posts"}`;

/**
 * R1618: one comparison as two bars on one scale, the group first and its baseline second, each with its number
 * and its posts, then the confidence, the sample and the period. A side the platform did not report is an empty
 * track named "Not reported", never a short bar; a difference whose sign disagrees with the two numbers is not
 * printed, and the card says why. A screen reader hears the whole comparison once (comparisonLabel).
 */
export function CompareBars({ c, confidence, n, of, className }: { c: Comparison; confidence?: Confidence; n?: number; of?: string; className?: string }) {
  return (
    <figure className={cn("min-w-0 rounded-2xl bg-background/60 p-3 hairline", className)}>
      <figcaption className="sr-only">{comparisonLabel(c)}</figcaption>
      <div aria-hidden="true">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <p className="text-xs font-semibold text-muted-foreground">{c.metricLabel}</p>
          {c.liftText && <p className="text-[15px] font-semibold tabular tracking-tight">{c.liftText}</p>}
        </div>
        <ul className="mt-2 grid gap-2">
          {c.sides.map((s, i) => (
            <li key={i} className="min-w-0">
              <div className="flex items-baseline justify-between gap-3 text-[13px]">
                <span className="min-w-0 truncate">
                  <span className="font-medium">{s.label}</span>
                  <span className="text-muted-foreground">, {plural(s.n)}</span>
                </span>
                <span className={cn("shrink-0 tabular", s.value === null ? "text-muted-foreground" : "font-semibold")}>{s.text}</span>
              </div>
              <div className="mt-1 h-2 rounded-full bg-secondary/80">
                {s.width > 0 && <div className={cn("h-full rounded-full", i === 0 ? "bg-lime" : "bg-foreground/35")} style={{ width: `${s.width}%` }} />}
              </div>
            </li>
          ))}
        </ul>
        {c.problem && <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{c.problem}</p>}
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {confidence && <ConfidenceBadge level={confidence} n={n} of={of} />}
        {c.thin && <ThinChip />}
        {c.period && <span>{c.period}</span>}
      </div>
    </figure>
  );
}

/** A section that is specified but not built yet. Said plainly, never dressed up as data. */
export function LaterCard({ id, title, what }: { id: string; title: string; what: string }) {
  return (
    <Card id={id} title={title} desc={what}>
      <p className="rounded-2xl bg-secondary/50 p-4 text-sm text-muted-foreground hairline">Coming in a later round. Nothing is hidden here: this section has no numbers yet.</p>
    </Card>
  );
}
