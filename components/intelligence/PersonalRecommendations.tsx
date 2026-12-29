"use client";
import { useEffect, useId, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { LEVEL_LABEL, type Level } from "@/lib/intelligence/profile-core";
import { personalEvidenceLine } from "@/lib/intelligence/personal-reco-core";
import { compareEvidence } from "@/lib/intelligence/evidence-core";
import { cn } from "@/lib/utils";
import { Card, Chips, CompareBars } from "./bits";
import { RecActions } from "./RecActions";
import { personalLine } from "./fold-core";
import { platformLabel, primaryLabel, recStatusWord } from "./view-core";
import type { StoredRecommendation } from "./types";

/**
 * R1320: "Made for you". Recommendations drawn from the creator's own history only: the traits that moved their
 * numbers and the format their baselines favour on each platform. Each card says why it fits them, with both sides
 * of the comparison and their sample sizes. A platform without enough measured posts is named with its level on the
 * honesty ladder instead of being guessed about. The planner's buttons work here as on the workspace list.
 * R1618: both sides drawn as bars, the better one first, the gap written "40% apart" (it is measured from the better
 * side, so a sign would mislead); the idea and the numbers open under "Why this recommendation?", and the first
 * button names the draft the trait asks for ("Draft one with a hook").
 */

type Read = { recommendations: StoredRecommendation[]; reason: string | null; levels: { platform: string; level: Level; measured: number }[]; window: { label: string } };

function PersonalCard({ r }: { r: StoredRecommendation }) {
  const [status, setStatus] = useState<string>(r.status);
  const [why, setWhy] = useState(false);
  const body = useId();
  const c = useMemo(() => compareEvidence(r.evidence, { apart: true }), [r.evidence]);
  return (
    <li className="flex min-w-0 flex-col rounded-2xl bg-secondary/40 p-4 hairline">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h4 className="min-w-0 text-[15px] font-semibold leading-snug">{r.title}</h4>
        <span className="whitespace-nowrap rounded-full bg-background/70 px-2.5 py-1 text-xs font-semibold hairline" aria-live="polite">
          {recStatusWord(status)}
        </span>
      </div>
      <div className="mt-2">
        <Chips platform={r.platform} format={r.format} />
      </div>
      <CompareBars c={c} confidence={r.confidence} n={r.evidence.n + r.evidence.baselineN} className="mt-3" />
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
              <dt className="text-muted-foreground">Why this fits you</dt>
              <dd>{r.why}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Your numbers</dt>
              <dd className="tabular">{personalEvidenceLine(r.evidence)}</dd>
            </div>
          </dl>
        </div>
      </div>
      {r.id && <RecActions id={r.id} status={status} hadFeedback={!!r.feedback} onStatus={setStatus} createLabel={primaryLabel(r)} />}
    </li>
  );
}

export function PersonalRecommendations({ client }: { client: string | null }) {
  const [data, setData] = useState<Read | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    api<Read>(`/api/intelligence/recommendations${client ? `?client=${encodeURIComponent(client)}` : ""}`)
      .then((d) => live && setData(d))
      .catch((e) => live && setError(e instanceof ApiError ? e.message : "Could not read your personal recommendations just now."));
    return () => {
      live = false;
    };
  }, [client]);
  const line = personalLine({ data, error });

  return (
    <Card id="intel-personal" title="Made for you" summary={line.summary} status={line.status} method="From your own measured posts only: the traits and formats where your numbers differed most, each with both sides of the comparison. Not general advice.">
      {error && <p className="rounded-2xl bg-destructive/10 p-4 text-sm font-medium text-destructive hairline">{error}</p>}
      {!data && !error && <p className="text-sm text-muted-foreground">Comparing your posts with each other...</p>}
      {data && (
        <>
          {data.recommendations.length ? (
            <ul className="grid items-start gap-3 lg:grid-cols-2">{data.recommendations.map((r) => <PersonalCard key={`${r.id}:${r.status}`} r={r} />)}</ul>
          ) : (
            <p className="rounded-2xl bg-secondary/50 p-4 text-sm text-muted-foreground hairline">{data.reason}</p>
          )}
          {data.levels.length > 0 && (
            <ul className="mt-4 flex flex-wrap gap-2 text-xs text-muted-foreground" aria-label="How much of this is your own data, per platform">
              {data.levels.map((l) => (
                <li key={l.platform} className="rounded-full bg-background/60 px-2.5 py-1 hairline">
                  {platformLabel(l.platform)}: {LEVEL_LABEL[l.level]} ({l.measured.toLocaleString("en")} measured)
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}
