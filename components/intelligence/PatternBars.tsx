"use client";
import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { Card, ThinChip } from "./bits";
import { TRAITS_ALL_ACCOUNTS_NOTE, formatBars, hiddenDimensions, topicBars, traitBars, type Bar, type BarGroup, type PlatformPredictions } from "./hub-core";
import type { Overview } from "./types";

/**
 * R1553: the patterns as horizontal bars: topics against your usual post, formats within one platform, and (with the
 * personal layer) your traits with against without. A dimension without enough posts is left out and named under
 * the bars, so a missing chart never reads as "no effect". The traits come from the predictions read, which covers
 * every account, so `allAccountsNote` (a narrower pick above) says so on each trait chart.
 * R1618: a trait chart diverges from a centre line: right where the posts with the trait had the higher median, left
 * where the posts without it did, the longest bar the largest gap. A side under five posts says "Small sample".
 */
const TONE: Record<"up" | "down" | "flat", string> = { up: "bg-lime", down: "bg-warning/60", flat: "bg-foreground/40" };

function Track({ g, b }: { g: BarGroup; b: Bar }) {
  if (g.diverging)
    return (
      <div className="relative mt-1.5 grid h-2 grid-cols-2 rounded-full bg-background/80 hairline" aria-hidden="true">
        <div className="flex justify-end">{b.direction === "down" && <div className={cn("h-full rounded-l-full", TONE.down)} style={{ width: `${b.width}%` }} />}</div>
        <div>{b.direction === "up" && <div className={cn("h-full rounded-r-full", TONE.up)} style={{ width: `${b.width}%` }} />}</div>
        <div className="absolute -top-1 bottom-[-4px] left-1/2 w-px bg-foreground/60" />
      </div>
    );
  return (
    <div className="relative mt-1.5 h-2 rounded-full bg-background/80 hairline" aria-hidden="true">
      <div className={cn("h-full rounded-full", TONE[b.direction])} style={{ width: `${Math.max(2, b.width)}%` }} />
      {g.marker !== null && <div className="absolute -top-1 bottom-[-4px] w-px bg-foreground/60" style={{ left: `${g.marker}%` }} />}
    </div>
  );
}

function Group({ g }: { g: BarGroup }) {
  return (
    <figure className="min-w-0 rounded-2xl bg-secondary/40 p-4 hairline">
      <figcaption>
        <p className="text-sm font-semibold">{g.title}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{g.caption}</p>
      </figcaption>
      {g.diverging && (
        <p className="mt-2 grid grid-cols-2 text-[11px] font-semibold text-muted-foreground" aria-hidden="true">
          <span className="pr-2 text-right">Higher without</span>
          <span className="pl-2">Higher with</span>
        </p>
      )}
      <ul className={cn("grid gap-3", g.diverging ? "mt-1.5" : "mt-3")}>
        {g.bars.map((b) => (
          <li key={b.key} className="min-w-0">
            <div className="flex items-baseline justify-between gap-3 text-[13px]">
              <span className="min-w-0 truncate font-medium" title={b.label}>{b.label}</span>
              <span className="flex shrink-0 items-center gap-1.5">
                {b.thin && <ThinChip />}
                <span className="font-semibold tabular">{b.value}</span>
              </span>
            </div>
            <Track g={g} b={b} />
            <p className="mt-1 text-xs text-muted-foreground tabular">{b.note}</p>
          </li>
        ))}
      </ul>
    </figure>
  );
}

export function PatternBars({ data, personal, predictions, allAccountsNote = false }: { data: Pick<Overview, "topics" | "formats">; personal: boolean; predictions: PlatformPredictions[] | null; allAccountsNote?: boolean }) {
  const groups = useMemo(() => {
    const out: BarGroup[] = [];
    const t = topicBars(data.topics);
    if (t) out.push(t);
    out.push(...formatBars(data.formats));
    for (const p of predictions ?? []) {
      const g = traitBars(p.platform, p.lifts);
      if (g) out.push(allAccountsNote ? { ...g, caption: `${g.caption} ${TRAITS_ALL_ACCOUNTS_NOTE}` } : g);
    }
    return out;
  }, [data, predictions, allAccountsNote]);
  const hidden = hiddenDimensions(data);
  if (!personal) hidden.push("Caption length, hashtags, video length and posting time: compared from your own measured posts with the personal layer of paid plans.");
  else if (predictions && !predictions.some((p) => p.lifts.length)) hidden.push("Caption length, hashtags, video length and posting time: not enough measured posts with and without each one yet.");
  const line = { summary: groups.length ? `${groups.length.toLocaleString("en")} ${groups.length === 1 ? "comparison" : "comparisons"} with enough posts.` : "Not enough posts to compare yet.", status: null };
  return (
    <Card id="intel-patterns" title="Content patterns" summary={line.summary} status={line.status} method="Each chart compares like with like and only shows a row with enough posts behind it. Bars are never added across platforms, and a gap between two groups of posts is what was observed, not proof of what made it.">
      {groups.length > 0 && <div className="grid items-start gap-3 md:grid-cols-2">{groups.map((g) => <Group key={g.key} g={g} />)}</div>}
      {hidden.length > 0 && (
        <ul className={cn("grid gap-1 text-[13px] leading-relaxed text-muted-foreground", groups.length > 0 && "mt-3")} aria-label="Not shown yet">
          {hidden.map((h) => (
            <li key={h}>{h}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}
