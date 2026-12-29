"use client";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { coverageOf } from "@/lib/intelligence/evidence-core";
import { Card } from "./bits";
import { agoText, learningRows, type LearningStatus } from "./hub-core";
import { isPlatformKey, platformLabel } from "./view-core";
import type { Overview } from "./types";

/**
 * R1553: what the numbers on this page rest on: posts analysed, history, patterns found, the last model update,
 * confidence and which platforms report per-post numbers. Plain counts and words only; no made-up percentage of
 * "how trained" anything is.
 * R1618: laid out as tiles, with the coverage drawn per platform: a platform that reports per-post numbers, and one
 * whose posts are counted but not compared. With the personal layer, the measured posts are a bar of the real count.
 */
export function ModelLearning({ data, personal, status, failed, maxDays, now }: { data: Overview; personal: boolean; status: LearningStatus | null; failed: boolean; maxDays: number; now: number | null }) {
  const rows = learningRows(data, { personal, status, maxDays });
  const line = { summary: `${data.postsAnalyzed.toLocaleString("en")} posts analysed, ${data.period.label}.`, status: null };
  const cov = coverageOf(data.formats);
  const share = status && status.featureRows > 0 ? Math.round((status.measuredRows / status.featureRows) * 100) : null;
  return (
    <Card id="intel-learning" title="Model learning" summary={line.summary} status={line.status}>
      <dl className="grid gap-2 text-[13px] sm:grid-cols-2 xl:grid-cols-3">
        {rows.map((r) => {
          const ago = r.at && now !== null ? agoText(r.at, now) : null;
          return (
            <div key={r.key} className="min-w-0 rounded-2xl bg-secondary/40 p-3.5 hairline">
              <dt className="text-xs font-semibold text-muted-foreground">{r.label}</dt>
              <dd className="mt-1 leading-relaxed">{r.at ? `${r.value}${ago ? ` ${ago}` : ""}.` : r.value}</dd>
              {r.key === "coverage" && cov.platforms.length > 0 && (
                <dd className="mt-2 flex flex-wrap gap-1.5 text-xs">
                  {cov.platforms.map((p) => (
                    <span key={p.platform} className="inline-flex min-h-7 items-center gap-1.5 rounded-full bg-background/70 px-2.5 hairline">
                      {isPlatformKey(p.platform) && <PlatformOrb platform={p.platform} size={14} />}
                      {platformLabel(p.platform)}
                      <span className="text-muted-foreground">{p.measured ? "compared" : "counted only"}</span>
                    </span>
                  ))}
                </dd>
              )}
              {r.key === "measured" && share !== null && (
                <dd className="mt-2 h-2 rounded-full bg-background/80 hairline" aria-hidden="true">
                  {share > 0 && <div className="h-full rounded-full bg-lime" style={{ width: `${share}%` }} />}
                </dd>
              )}
            </div>
          );
        })}
      </dl>
      {personal && failed && <p className="mt-3 text-[13px] text-muted-foreground" role="status">Your model's status did not load just now. The rows above come from this read.</p>}
    </Card>
  );
}
