"use client";
import { Card } from "./bits";
import { agoText, learningRows, type LearningStatus } from "./hub-core";
import type { Overview } from "./types";

/**
 * R1553: what the numbers on this page rest on: posts analysed, history, patterns found, the last model update,
 * confidence and which platforms report per-post numbers. Plain counts and words only; no made-up percentage of
 * "how trained" anything is.
 */
export function ModelLearning({ data, personal, status, failed, maxDays, now }: { data: Overview; personal: boolean; status: LearningStatus | null; failed: boolean; maxDays: number; now: number | null }) {
  const rows = learningRows(data, { personal, status, maxDays });
  const line = { summary: `${data.postsAnalyzed.toLocaleString("en")} posts analysed, ${data.period.label}.`, status: null };
  return (
    <Card id="intel-learning" title="Model learning" summary={line.summary} status={line.status}>
      <dl className="grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-2">
        {rows.map((r) => {
          const ago = r.at && now !== null ? agoText(r.at, now) : null;
          return (
            <div key={r.key} className="min-w-0">
              <dt className="text-muted-foreground">{r.label}</dt>
              <dd className="mt-0.5 leading-relaxed">
                {r.at ? `${r.value}${ago ? ` ${ago}` : ""}.` : r.value}
              </dd>
            </div>
          );
        })}
      </dl>
      {personal && failed && <p className="mt-3 text-[13px] text-muted-foreground" role="status">Your model's status did not load just now. The rows above come from this read.</p>}
    </Card>
  );
}
