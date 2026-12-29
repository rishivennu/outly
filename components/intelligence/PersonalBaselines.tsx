"use client";
import { useEffect, useState } from "react";
import { Sprout, TrendingDown, TrendingUp, Minus } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { api, ApiError } from "@/lib/client/api";
import { LEVEL_LABEL } from "@/lib/intelligence/profile-core";
import { COLD_START_COPY } from "@/lib/intelligence/entitlements-core";
import { baselinesNotice, baselinesRefetchDelay, coldStartDetail, type BackfillVerdict } from "@/lib/intelligence/backfill-core";
import { Card, ConfidenceBadge } from "./bits";
import { baselinesLine } from "./fold-core";
import { ALL_ACCOUNTS_NOTE, baselineCards, type BaselineCard, type PlatformPredictions } from "./hub-core";
import { formatLabel, isPlatformKey, platformLabel } from "./view-core";
import type { Overview as IntelOverview } from "./types";

/**
 * R1319: "Your baselines". What a typical post of each format would do on each platform, from the creator's own
 * measured posts, and how the estimates have done so far. Every figure names its sample and its level on the honesty
 * ladder; a platform with nothing measured says so instead of guessing. R1553: one compact metric card per format,
 * the engagement and trend taken from the overview on screen; the traits moved to Content patterns (`onPredictions`).
 * The predictions read covers every account, so `allAccountsNote` (a narrower pick above) says so on the card.
 * R1618: each format's usual range is a bar on its platform's own scale, with the typical post marked on it.
 */
type Overview = { model: { key: string } | null; platforms: PlatformPredictions[]; overall: { words: string }; recent: unknown[]; coldStart?: boolean | null; backfill?: BackfillVerdict | null };

const TREND_ICON = { up: TrendingUp, down: TrendingDown, flat: Minus } as const;

function Metric({ c }: { c: BaselineCard }) {
  const Trend = TREND_ICON[c.trendDirection];
  return (
    <li className="flex min-w-0 flex-col rounded-2xl bg-background/70 p-4 hairline">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">{formatLabel(c.format)}</p>
        <ConfidenceBadge level={c.confidence} n={c.confidenceN} of={c.confidenceOf} />
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-[13px]">
        <div className="col-span-2">
          <dt className="text-muted-foreground">Typical views</dt>
          <dd className="text-2xl font-semibold tabular tracking-tight">{c.views}</dd>
          <dd className="text-xs text-muted-foreground tabular">{c.range}</dd>
          {/* R1618: the usual range on this platform's scale (the widest range of its formats), the typical post as a line. */}
          {c.bar && (
            <dd className="relative mt-2 h-2 rounded-full bg-secondary/80" aria-hidden="true">
              <span className="absolute inset-y-0 rounded-full bg-lime/70" style={{ left: `${c.bar.from}%`, width: `${Math.max(1.5, c.bar.to - c.bar.from)}%` }} />
              <span className="absolute -bottom-1 -top-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground" style={{ left: `${c.bar.mark}%` }} />
            </dd>
          )}
        </div>
        <div>
          <dt className="text-muted-foreground">Typical engagement</dt>
          <dd className="font-medium tabular">{c.engagement}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Posts analysed</dt>
          <dd className="font-medium tabular">{c.posts}</dd>
        </div>
        <div className="col-span-2">
          <dt className="text-muted-foreground">Trend</dt>
          <dd className="flex items-center gap-1.5 font-medium">
            <Trend className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {c.trend}
          </dd>
        </div>
      </dl>
      <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-muted-foreground">{c.explanation}</p>
    </li>
  );
}

function Learning({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-2xl bg-secondary/50 p-4 text-sm text-muted-foreground hairline" role="status">
      <Sprout className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" strokeWidth={1.8} />
      <p className="min-w-0">{children}</p>
    </div>
  );
}

export function PersonalBaselines({ client, overview = null, onPredictions, allAccountsNote = false }: { client: string | null; overview?: IntelOverview | null; onPredictions?: (p: PlatformPredictions[] | null) => void; allAccountsNote?: boolean }) {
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
  useEffect(() => {
    onPredictions?.(data ? data.platforms : null);
  }, [data, onPredictions]);
  const notice = baselinesNotice({ data, error });
  const line = baselinesLine(notice, data);

  return (
    <Card
      id="intel-baselines"
      title="Your baselines"
      summary={line.summary}
      status={line.status}
      method="What a typical post of yours does on each platform, worked out from your own measured posts; where you have few of those, from an anonymised cohort of creators your size, and the card says so. Engagement and trend come from the window above. An estimate from the past, shown with its sample size, never a promise."
    >
      {allAccountsNote && <p className="mb-3 text-[13px] font-medium text-muted-foreground">{ALL_ACCOUNTS_NOTE}</p>}
      {notice === "error" && <p className="rounded-2xl bg-destructive/10 p-4 text-sm font-medium text-destructive hairline" role="alert">{error}</p>}
      {notice === "loading" && <p className="text-sm text-muted-foreground" role="status">Reading your measured posts...</p>}
      {notice === "cold-start" && data && (
        <Learning>
          {COLD_START_COPY} {coldStartDetail(data.backfill, attempt)}
        </Learning>
      )}
      {notice === "empty" && (
        <Learning>
          Nothing measured yet. Baselines appear once a published post is a day old and has numbers (Instagram, YouTube or Facebook report them; the other platforms give none per post).
        </Learning>
      )}
      {data && data.platforms.length > 0 && (
        <div className={`grid gap-4${notice === "cold-start" ? " mt-3" : ""}`}>
          {data.platforms.map((p) => (
            <section key={p.platform} aria-label={platformLabel(p.platform)} className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                {isPlatformKey(p.platform) && <PlatformOrb platform={p.platform} size={18} />}
                <h4 className="text-sm font-semibold">{platformLabel(p.platform)}</h4>
                <span className="rounded-full bg-secondary/70 px-2.5 py-1 text-xs font-semibold text-muted-foreground hairline">{LEVEL_LABEL[p.level]}</span>
              </div>
              {p.byFormat.length === 0 ? (
                <div className="mt-2">
                  <Learning>No measured post on this platform yet, so no number.</Learning>
                </div>
              ) : (
                <ul className="mt-2 grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label={`${platformLabel(p.platform)} formats. Each bar is the usual range on one scale for this platform, the line the typical post.`}>
                  {baselineCards([p], overview).map((c) => (
                    <Metric key={c.key} c={c} />
                  ))}
                </ul>
              )}
              <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">{p.accuracyWords}</p>
            </section>
          ))}
        </div>
      )}
      {data && data.platforms.length > 0 && <p className="mt-3 text-[13px] text-muted-foreground">{data.overall.words}</p>}
    </Card>
  );
}
