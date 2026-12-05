"use client";
import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import { LEVEL_LABEL, type Level, type Lift } from "@/lib/intelligence/profile-core";
import { COLD_START_COPY } from "@/lib/intelligence/entitlements-core";
import { baselinesNotice, baselinesRefetchDelay, coldStartDetail, type BackfillVerdict } from "@/lib/intelligence/backfill-core";
import { Card, Chips, ConfidenceBadge } from "./bits";
import { SharingRow } from "./SharingRow";
import { baselinesLine } from "./fold-core";
import type { Confidence } from "./types";

/**
 * R1319: "Your baselines". What a typical post of each format would do on each platform, from the creator's own
 * measured posts; the traits that moved their numbers; and how the estimates have done so far. Every figure names its
 * sample and its level on the honesty ladder; a platform with nothing measured says so instead of guessing.
 */

type FormatBaseline = { format: string; n: number; level: Exclude<Level, "none">; predicted: number; low: number; high: number; confidence: Confidence; explanation: string; prior?: { shared: boolean; n: number; owners: number | null } | null };
type PlatformPredictions = { platform: string; level: Level; measured: number; byFormat: FormatBaseline[]; lifts: Lift[]; accuracy: { n: number; medianApe: number | null; within: number | null } | null; accuracyWords: string };
type Overview = { model: { key: string } | null; platforms: PlatformPredictions[]; overall: { words: string }; recent: unknown[]; coldStart?: boolean | null; backfill?: BackfillVerdict | null };

const num = (n: number) => n.toLocaleString("en");

export function PersonalBaselines({ client }: { client: string | null }) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  // R1339: how many times this card has re-read on its own while the first profile was being built.
  const [attempt, setAttempt] = useState(0);
  const url = `/api/intelligence/predictions${client ? `?client=${encodeURIComponent(client)}` : ""}`;
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    setAttempt(0);
    api<Overview>(url)
      .then((d) => live && setData(d))
      .catch((e) => live && setError(e instanceof ApiError ? e.message : "Could not read your baselines just now."));
    return () => {
      live = false;
    };
  }, [url]);
  // R1339: a cold start with a backfill running re-reads once early and once patiently (BACKFILL_REFETCH_MS), so the
  // card fills in without a reload. A failed re-read keeps what is shown and just counts the attempt.
  const delay = baselinesRefetchDelay(data, attempt);
  useEffect(() => {
    if (delay === null) return;
    let live = true;
    const t = setTimeout(() => {
      api<Overview>(url)
        .then((d) => live && setData(d))
        .catch(() => undefined)
        .finally(() => live && setAttempt((a) => a + 1));
    }, delay);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [delay, attempt, url]);
  const notice = baselinesNotice({ data, error });
  const line = baselinesLine(notice, data);

  return (
    <Card
      id="intel-baselines"
      title="Your baselines"
      summary={line.summary}
      status={line.status}
      method="What a typical post of yours does on each platform, worked out from your own measured posts; where you have few of those, from an anonymised cohort of creators your size, and the card says so. An estimate from the past, shown with its sample size, never a promise."
    >
      {notice === "error" && <p className="rounded-2xl bg-destructive/10 p-4 text-sm font-medium text-destructive hairline" role="alert">{error}</p>}
      {notice === "loading" && <p className="text-sm text-muted-foreground" role="status">Reading your measured posts...</p>}
      {notice === "cold-start" && data && (
        <p className="rounded-2xl bg-secondary/50 p-4 text-sm text-muted-foreground hairline" role="status">
          {COLD_START_COPY} {coldStartDetail(data.backfill, attempt)}
        </p>
      )}
      {notice === "empty" && (
        <p className="rounded-2xl bg-secondary/50 p-4 text-sm text-muted-foreground hairline">
          Nothing measured yet. Baselines appear once a published post is a day old and has numbers (Instagram, YouTube or Facebook report them; the other platforms give none per post).
        </p>
      )}
      {data && data.platforms.length > 0 && (
        <ul className={`grid gap-3 md:grid-cols-2${notice === "cold-start" ? " mt-3" : ""}`}>
          {data.platforms.map((p) => (
            <li key={p.platform} className="rounded-2xl bg-secondary/40 p-4 hairline">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Chips platform={p.platform} format={p.byFormat[0]?.format ?? "video"} />
                <span className="text-xs font-semibold text-muted-foreground">{LEVEL_LABEL[p.level]}</span>
              </div>
              {p.byFormat.length === 0 && <p className="mt-3 text-sm text-muted-foreground">No measured post on this platform yet, so no number.</p>}
              {p.byFormat.length > 0 && (
                <ul className="mt-3 grid gap-2">
                  {p.byFormat.map((f) => (
                    <li key={f.format} className="rounded-xl bg-background/70 p-3 hairline">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <p className="text-sm font-medium capitalize">{f.format}</p>
                        {f.n === 0 && f.prior?.shared ? <ConfidenceBadge level={f.confidence} n={f.prior.n} of={`cohort post${f.prior.n === 1 ? "" : "s"}`} /> : <ConfidenceBadge level={f.confidence} n={f.n} />}
                      </div>
                      <p className="mt-1 text-2xl font-semibold tabular tracking-tight">
                        ~{num(f.predicted)} <span className="text-sm font-medium text-muted-foreground">views</span>
                      </p>
                      <p className="text-xs text-muted-foreground tabular">
                        usually {num(f.low)} to {num(f.high)}
                      </p>
                      <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">{f.explanation}</p>
                    </li>
                  ))}
                </ul>
              )}
              {p.lifts.length > 0 && (
                <div className="mt-3">
                  <p className="text-xs font-semibold text-muted-foreground">What moved your views here</p>
                  <ul className="mt-1.5 grid gap-1">
                    {p.lifts.slice(0, 4).map((l) => (
                      <li key={l.trait} className="text-[13px] leading-relaxed">
                        Posts with {l.label}: median {num(l.withMedian)} vs {num(l.withoutMedian)} without ({l.liftPct > 0 ? "+" : ""}
                        {l.liftPct}%, {l.nWith} vs {l.nWithout} posts).
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="mt-3 text-[13px] leading-relaxed text-muted-foreground">{p.accuracyWords}</p>
            </li>
          ))}
        </ul>
      )}
      {data && data.platforms.length > 0 && <p className="mt-3 text-[13px] text-muted-foreground">{data.overall.words}</p>}
      {!client && <SharingRow />}
    </Card>
  );
}
