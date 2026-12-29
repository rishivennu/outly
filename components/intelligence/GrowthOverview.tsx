"use client";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { coverageOf } from "@/lib/intelligence/evidence-core";
import { OBJECTIVE_METRICS } from "@/lib/intelligence/core";
import { cn } from "@/lib/utils";
import { Card, ConfidenceBadge } from "./bits";
import { CONFIDENCE_RULE, POSTS_CAPPED_TEXT, confidenceNote, isPlatformKey, metricLabel, platformLabel } from "./view-core";
import { inSentence, postsPair } from "./hub-core";
import { overviewLine } from "./fold-core";
import type { Overview } from "./types";

/**
 * R1238: what this page was computed from, before any claim is made from it.
 * R1618: a bento of six tiles: the posts in this window, this window against the one before as two bars, how many
 * posts have numbers to compare (a platform that reports none is counted, never read as zero), the confidence, what
 * the posts are judged by, and the history the comparison spans.
 */
function Tile({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn("min-w-0 rounded-2xl bg-secondary/40 p-4 hairline", className)}>
      <h4 className="text-xs font-semibold text-muted-foreground">{label}</h4>
      <div className="mt-2">{children}</div>
    </div>
  );
}

const n = (v: number) => v.toLocaleString("en");
const posts = (v: number) => `${n(v)} ${v === 1 ? "post" : "posts"}`;

export function GrowthOverview({ data, objectiveLabel }: { data: Overview; objectiveLabel: string }) {
  const note = confidenceNote(data.posts);
  const metrics = OBJECTIVE_METRICS[data.objective];
  const line = overviewLine(data);
  const pair = postsPair(data);
  const cov = coverageOf(data.formats);
  const measured = cov.total ? Math.round((cov.measured / cov.total) * 100) : 0;
  return (
    <Card id="intel-overview" title="Growth overview" summary={line.summary} status={line.status} method={`Only published posts on platforms that report per-post numbers are compared. One destination is one post, so the same video on two platforms is two rows. ${CONFIDENCE_RULE}`}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Posts in this period">
          <p className="text-[clamp(1.75rem,3vw,2.25rem)] font-semibold leading-none tracking-tight tabular">{n(data.posts)}</p>
          <p className="mt-1.5 text-xs text-muted-foreground">{data.period.label}</p>
        </Tile>
        <Tile label="This period and the one before" className="col-span-2">
          <ul className="grid gap-2.5" aria-label="Posts in each period">
            {[
              { label: pair.nowLabel, value: pair.now, width: pair.widths[0], tone: "bg-lime", text: posts(pair.now) },
              { label: pair.beforeLabel, value: pair.before, width: pair.widths[1], tone: "bg-foreground/35", text: pair.capped ? "Not fully counted" : posts(pair.before) },
            ].map((r) => (
              <li key={r.label} className="min-w-0">
                <div className="flex items-baseline justify-between gap-3 text-[13px]">
                  <span className="min-w-0 truncate">{r.label}</span>
                  <span className="shrink-0 font-semibold tabular">{r.text}</span>
                </div>
                <div className="mt-1 h-2 rounded-full bg-background/80 hairline" aria-hidden="true">
                  {r.width > 0 && <div className={cn("h-full rounded-full", r.tone)} style={{ width: `${r.width}%` }} />}
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">{posts(data.postsAnalyzed)} compared in total</p>
        </Tile>
        <Tile label="Confidence">
          <ConfidenceBadge level={note.level} />
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{note.text}</p>
        </Tile>
        <Tile label="Posts with numbers" className="col-span-2">
          {cov.total === 0 ? (
            <p className="text-[13px] text-muted-foreground">No published posts in this window yet.</p>
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-3 text-[13px]">
                <span><span className="font-semibold tabular">{n(cov.measured)}</span> of {posts(cov.total)} can be compared</span>
              </div>
              <div className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-background/80 hairline" aria-hidden="true">
                {cov.measured > 0 && <div className="h-full bg-lime" style={{ width: `${measured}%` }} />}
              </div>
              <ul className="mt-2.5 flex flex-wrap gap-1.5 text-xs" aria-label="Per platform">
                {cov.platforms.map((p) => (
                  <li key={p.platform} className="inline-flex min-h-7 items-center gap-1.5 rounded-full bg-background/70 px-2.5 hairline">
                    {isPlatformKey(p.platform) && <PlatformOrb platform={p.platform} size={14} />}
                    <span className="font-medium">{platformLabel(p.platform)}</span>
                    <span className="text-muted-foreground">{p.measured ? posts(p.posts) : `${posts(p.posts)}, no per-post numbers`}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Tile>
        <Tile label="Judged by">
          <p className="text-[15px] font-semibold leading-snug">{objectiveLabel}</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{metrics.metrics.map(metricLabel).join(", ")}</p>
        </Tile>
        <Tile label="History">
          <p className="text-[15px] font-semibold leading-snug">{data.period.label}</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Against {inSentence(data.previous.label)}</p>
        </Tile>
      </div>
      {metrics.proxy && (
        <p className="mt-3 rounded-2xl bg-warning/[0.14] p-3 text-[13px] font-medium text-warning-ink hairline">
          Measured by a proxy: no platform gives Outlly clicks or sales, so {metrics.metrics.map(metricLabel).join(", ").toLowerCase()} stand in for it.
        </p>
      )}
      {/* R1248: the overview loads at most POSTS_CAP destinations, newest first, and says so when it hit the cap. */}
      {data.postsCapped && <p className="mt-3 text-[13px] font-medium">{POSTS_CAPPED_TEXT}</p>}
    </Card>
  );
}
