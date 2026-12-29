"use client";
import { useId, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { compareEvidence } from "@/lib/intelligence/evidence-core";
import { cn } from "@/lib/utils";
import { Card, Chips, CompareBars, ConfidenceBadge } from "./bits";
import { RecActions } from "./RecActions";
import { nextLine } from "./fold-core";
import { differenceText } from "./hub-core";
import { evidenceLine, hasOutcomeLine, isPlatformKey, outcomeLine, primaryLabel, recStatusWord } from "./view-core";
import type { StoredOutcome, StoredRecommendation } from "./types";

/**
 * R1238: drafts the engine derived from upward signals only. Nothing generic is ever added to fill the list: when
 * there is nothing to say, the engine's own reason says why. R1239 gives these a stored id and a lifecycle; until a
 * recommendation has an id there is nothing to create from, so no button is shown. R1248: the planner's buttons
 * and, on accepted and done cards, the outcome of the post made from it. R1553: a compact card; the idea, the
 * evidence and the period open under "Why this recommendation?".
 * R1618: the card leads with its comparison drawn as two bars (this group against its baseline, each with its
 * posts), the confidence and the period; a difference that fails the direction check is never printed. The first
 * button says what to make (primaryLabel), and every one opens the composer with the card's prefill.
 */
export function OutcomeLine({ outcome }: { outcome: StoredOutcome | null | undefined }) {
  const line = outcomeLine(outcome);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-2xl bg-background/60 p-3 text-[13px] hairline">
      <p className="min-w-0 flex-1">{line.text}</p>
      {line.confidence && <ConfidenceBadge level={line.confidence} n={outcome?.n} />}
    </div>
  );
}

function RecommendationCard({ r, outcome }: { r: StoredRecommendation; outcome: StoredOutcome | null | undefined }) {
  const [status, setStatus] = useState<string>(r.status);
  const [why, setWhy] = useState(false);
  const body = useId();
  const c = useMemo(() => compareEvidence(r.evidence), [r.evidence]);
  return (
    <li className="flex min-w-0 flex-col rounded-2xl bg-secondary/40 p-4 hairline">
      <div className="flex items-start justify-between gap-3">
        <h4 className="flex min-w-0 items-start gap-2 text-[15px] font-semibold leading-snug">
          {isPlatformKey(r.platform) && <PlatformOrb platform={r.platform} size={18} />}
          <span className="min-w-0">{r.title}</span>
        </h4>
        <span className="whitespace-nowrap rounded-full bg-background/70 px-2.5 py-1 text-xs font-semibold hairline" aria-live="polite">
          {recStatusWord(status)}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        {c.liftText && <span className="rounded-full bg-background/70 px-2.5 py-1 font-semibold tabular hairline">{differenceText(r.evidence)}</span>}
        <span className="text-muted-foreground tabular">{r.postsAnalyzed.toLocaleString("en")} posts analysed</span>
      </div>
      <CompareBars c={c} confidence={r.confidence} className="mt-3" />
      <p className="mt-3 line-clamp-2 text-[13px] leading-relaxed text-muted-foreground">{r.why}</p>
      <button
        type="button"
        aria-expanded={why}
        aria-controls={body}
        onClick={() => setWhy((v) => !v)}
        className="-mx-2 mt-1 inline-flex min-h-11 items-center gap-1.5 self-start rounded-full px-2 text-[13px] font-medium text-muted-foreground transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [@media(hover:hover)]:hover:text-foreground"
      >
        Why this recommendation?
        <ChevronDown aria-hidden="true" className={cn("h-4 w-4 transition-transform duration-menu motion-reduce:transition-none", why && "rotate-180")} strokeWidth={1.8} />
      </button>
      <div id={body} inert={!why || undefined} className={cn("grid transition-[grid-template-rows,opacity] duration-menu motion-reduce:transition-none", why ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
        <div className="min-h-0 overflow-hidden">
          <dl className="grid gap-2 pb-1 pt-1 text-[13px]">
            <div>
              <dt className="text-muted-foreground">The idea</dt>
              <dd className="font-medium">{r.concept}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Why</dt>
              <dd>{r.why}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Evidence</dt>
              <dd className="tabular">{evidenceLine(r.evidence)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Period</dt>
              <dd>{r.period}, {r.postsAnalyzed.toLocaleString("en")} posts analysed</dd>
            </div>
            <div>
              <dt className="sr-only">Where</dt>
              <dd><Chips platform={r.platform} format={r.format} /></dd>
            </div>
          </dl>
        </div>
      </div>
      {hasOutcomeLine(status) && <OutcomeLine outcome={outcome} />}
      {r.id && <RecActions id={r.id} status={status} hadFeedback={!!r.feedback} onStatus={setStatus} createLabel={primaryLabel(r)} />}
    </li>
  );
}

export function NextContentRecommendations({ recommendations, reason, outcomes = {} }: { recommendations: StoredRecommendation[]; reason: string | null; outcomes?: Record<string, StoredOutcome> }) {
  const line = nextLine(recommendations, reason);
  return (
    <Card id="intel-next" title="Next content recommendations" summary={line.summary} status={line.status} method="Built only from measured lifts, strongest first. Each one carries the numbers it rests on: an observed difference between two groups of your posts, not a promise of what the next post will do.">
      {recommendations.length ? (
        <ul className="grid items-start gap-3 lg:grid-cols-2">{recommendations.map((r) => <RecommendationCard key={`${r.id}:${r.status}`} r={r} outcome={outcomes[r.id]} />)}</ul>
      ) : (
        <p className="text-sm text-muted-foreground">{reason ?? "No recommendation yet: no format or topic is far enough ahead of the period before to act on."}</p>
      )}
    </Card>
  );
}
