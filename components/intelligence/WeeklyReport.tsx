"use client";
import Link from "next/link";
import { useMemo } from "react";
import { InfoNote } from "@/components/ui/InfoNote";
import { weeklyIntelligence } from "@/lib/intelligence/report-core";
import { Card } from "./bits";
import { weeklyReportNote } from "./view-core";
import { weeklyLine } from "./fold-core";
import { weeklyEditorial } from "./hub-core";
import type { Objective, Overview } from "./types";

/**
 * R1243: section 9, the Monday summary built from the overview already on screen (no extra fetch), with the same
 * report-core the weekly email uses, so the two can never disagree. R1553: laid out as a short editorial: the
 * summary, then the biggest improvement, the strongest content, what needs attention and the next step. Reports are
 * not stored, so only this read is shown; there is no list of past weeks to pretend to.
 * R1618: the week's counts first, as tiles: posts, posts analysed, and how many groups are ahead of or behind the
 * period before (all of them, not only the three the editorial names).
 */
function Tile({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-2xl bg-secondary/40 p-4 hairline">
      <h4 className="text-xs font-semibold text-muted-foreground">{label}</h4>
      <div className="mt-1.5 grid gap-1">{children}</div>
    </div>
  );
}

export function WeeklyReport({ data, savedObjective, client }: { data: Overview; savedObjective: Objective | null; client?: string | null }) {
  const w = useMemo(() => weeklyIntelligence(data), [data]);
  const e = useMemo(() => weeklyEditorial(w, data.formats), [w, data.formats]);
  const line = weeklyLine(w);
  return (
    <Card id="intel-weekly" title="Weekly intelligence report" summary={line.summary} status={line.status} summaryFoldedOnly desc={weeklyReportNote({ days: data.period.days, objective: data.objective, savedObjective, client: client ?? null })}>
      <div className="grid gap-4">
        <div>
          <p className="display text-[clamp(1.15rem,2.4vw,1.45rem)] leading-snug">{e.summary}</p>
          <p className="mt-1.5 text-[13px] text-muted-foreground">{e.sub}</p>
          {w.emptyText && <p className="mt-2 text-sm text-muted-foreground">{w.emptyText}</p>}
        </div>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            { label: "Posts this period", value: w.posts },
            { label: "Posts analysed", value: w.postsAnalyzed },
            { label: "Ahead of before", value: data.working?.length ?? 0 },
            { label: "Behind before", value: data.attention?.length ?? 0 },
          ].map((s) => (
            <div key={s.label} className="min-w-0 rounded-2xl bg-secondary/40 p-3 hairline">
              <dt className="text-xs font-semibold text-muted-foreground">{s.label}</dt>
              <dd className="mt-1.5 text-2xl font-semibold leading-none tracking-tight tabular">{s.value.toLocaleString("en")}</dd>
            </div>
          ))}
        </dl>
        <div className="grid items-start gap-3 sm:grid-cols-2">
          {e.improvement && (
            <Tile label="Biggest improvement">
              <p className="text-[14px] font-medium leading-snug">{e.improvement.title}</p>
              <p className="text-[13px] text-muted-foreground tabular">{e.improvement.evidence}</p>
            </Tile>
          )}
          {e.strongest && (
            <Tile label="Strongest content">
              <p className="text-[14px] leading-snug">{e.strongest}</p>
            </Tile>
          )}
          {e.attention.length > 0 && (
            <Tile label="Needs attention">
              <ul className="grid gap-2">
                {e.attention.map((a) => (
                  <li key={a.title}>
                    <p className="text-[14px] font-medium leading-snug">{a.title}</p>
                    <p className="text-[13px] text-muted-foreground tabular">{a.evidence}</p>
                  </li>
                ))}
              </ul>
            </Tile>
          )}
          {e.next ? (
            <Tile label="Next step">
              <p className="text-[14px] font-medium leading-snug">{e.next.title}</p>
              <p className="text-[13px] text-muted-foreground">{e.next.why}</p>
              {e.next.href && (
                <Link href={e.next.href} className="mt-1 inline-flex min-h-11 items-center self-start rounded-full bg-secondary px-4 text-sm font-medium hairline transition-colors hover:bg-secondary/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  Create from this
                </Link>
              )}
            </Tile>
          ) : (
            e.nextNote && (
              <Tile label="Next step">
                <p className="text-[13px] text-muted-foreground">{e.nextNote}</p>
              </Tile>
            )
          )}
        </div>
        {w.caveats.length > 0 && (
          <InfoNote label="How to read this report">
            <span className="grid gap-1">
              {w.caveats.map((c) => (
                <span key={c} className="block">{c}</span>
              ))}
            </span>
          </InfoNote>
        )}
      </div>
    </Card>
  );
}
