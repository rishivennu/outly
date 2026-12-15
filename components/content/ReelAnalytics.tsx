"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { BarChart3, Bookmark, ChevronDown, CircleAlert, Clock3, ExternalLink, Eye, Heart, Info, MessageCircle, Percent, RefreshCw, ScanEye, Share2, Timer, Users, Zap, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PostModal, PostStatus, PostThumb, formatName, postLinks } from "@/components/posts/PostModal";
import { fmt, useUser } from "@/components/shell/UserContext";
import { api, ApiError } from "@/lib/client/api";
import { PLATFORM_META, isPlatform } from "@/lib/domain";
import { ago, formatMetric, METRIC_LABEL, METRIC_ORDER, type MetricKey, type PostInsights, type TargetInsights } from "@/lib/insights/post-core";
import { cn } from "@/lib/utils";
import type { PostView } from "@/lib/services";

/** A number the platform did not give reads as a dash, never as 0. */
const DASH = "\u2014";
/** R1488: numbers older than this (the popup left open) say so in amber; Refresh fetches new ones. */
const STALE_MS = 15 * 60_000;
const ICON: Record<MetricKey, LucideIcon> = { views: Eye, reach: Users, impressions: ScanEye, likes: Heart, comments: MessageCircle, shares: Share2, saves: Bookmark, engagementRate: Percent, watchTimeMin: Clock3, avgWatchSec: Timer };

/**
 * 1088: a published post's live numbers, per platform, in a centred popup over the Content page.
 * Only what the platform returned is shown as a number; the rest says "Not available", never 0.
 * R1488: Post Performance. Details & Actions opens on top of it and closing that comes back here, numbers kept;
 * `onDetails` also hands over the account names the insights answer carried.
 */
export function ReelAnalytics({ post, onClose, onDetails }: { post: PostView | null; onClose: () => void; onDetails: (p: PostView, accounts: Record<string, string>) => void }) {
  const { timezone: tz } = useUser();
  const [data, setData] = useState<(PostInsights & { cached?: boolean; refreshLimited?: boolean }) | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  const seq = useRef(0);

  const load = useCallback(
    async (fresh: boolean) => {
      if (!post) return;
      const my = ++seq.current;
      setBusy(true);
      setErr(null);
      try {
        const r = await api<PostInsights & { cached?: boolean; refreshLimited?: boolean }>(`/api/posts/${post.id}/insights${fresh ? "?fresh=1" : ""}`);
        if (my === seq.current) setData(r); // a slower, older answer never replaces a newer one
      } catch (e) {
        if (my === seq.current) setErr(e instanceof ApiError ? e.message : "We couldn't load the numbers just now.");
      } finally {
        if (my === seq.current) setBusy(false);
      }
    },
    [post],
  );

  useEffect(() => {
    setData(null);
    if (post) void load(false);
  }, [post, load]);

  // Keeps "Updated 2 min ago" honest while the popup stays open.
  useEffect(() => {
    if (!post) return;
    const id = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, [post]);

  const caption = post ? (post.targets.find((t) => t.caption?.trim())?.caption ?? post.targets.find((t) => t.description?.trim())?.description ?? null) : null;
  const publishedAt = post?.publishedAt ?? post?.targets.find((t) => t.publishedAt)?.publishedAt ?? null;
  const accounts: Record<string, string> = {};
  for (const t of data?.targets ?? []) if (t.accountName) accounts[t.targetId] = t.accountName;
  const link = post ? postLinks(post)[0] : undefined;
  const n = data?.targets.length ?? 0;

  return (
    <PostModal
      open={!!post}
      onClose={onClose}
      layer={0}
      width="lg"
      icon={<BarChart3 />}
      title="Post Performance"
      subtitle="Performance across connected platforms"
      badge={post ? <PostStatus status={post.status} /> : null}
      closeLabel="Close analytics"
      footer={
        post && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="flex min-w-0 items-center justify-between gap-2 sm:justify-start">
              <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" role="status" aria-live="polite" title={data ? fmt(data.fetchedAt, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : undefined}>
                <Clock3 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {busy && !data ? "Fetching the latest numbers…" : data ? (data.refreshLimited ? `Refresh limit reached, try again in a minute. Updated ${ago(data.fetchedAt)}` : `Updated ${ago(data.fetchedAt)}`) : err ? "Not loaded yet" : ""}
                </span>
              </p>
              <Button variant="ghost" size="sm" onClick={() => void load(true)} disabled={busy} aria-label="Refresh analytics" className="min-h-[44px] shrink-0">
                <RefreshCw className={cn("h-4 w-4", busy && "animate-spin motion-reduce:animate-none")} aria-hidden="true" /> {busy && data ? "Refreshing…" : "Refresh"}
              </Button>
            </div>
            <div className="flex gap-2">
              <Button variant="subtle" className="flex-1 sm:min-w-[7rem] sm:flex-none" onClick={onClose}>
                Close
              </Button>
              <Button variant="lime" className="flex-1 sm:flex-none" onClick={() => onDetails(post, accounts)}>
                <Zap className="h-4 w-4" aria-hidden="true" /> Details &amp; Actions
              </Button>
            </div>
          </div>
        )
      }
    >
      {post && (
        <div className="space-y-6">
          <section aria-label="Post summary" className="pm-card flex gap-4 p-3 sm:gap-5 sm:p-4">
            <PostThumb post={post} className="h-[120px] sm:h-[164px]" />
            <div className="flex min-w-0 flex-1 flex-col">
              <h3 className="line-clamp-2 text-[15px] font-semibold leading-snug tracking-tight [overflow-wrap:anywhere] sm:text-base">{post.title ?? "Untitled"}</h3>
              {caption && <p className="mt-1 line-clamp-2 whitespace-pre-line text-sm text-muted-foreground [overflow-wrap:anywhere] sm:line-clamp-3">{caption}</p>}
              <div className="mt-auto flex flex-wrap items-end justify-between gap-x-4 gap-y-3 pt-3">
                <dl className="flex flex-wrap gap-x-6 gap-y-2">
                  {publishedAt && (
                    <Meta label="Published">{fmt(publishedAt, tz, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}</Meta>
                  )}
                  <Meta label="Type">{formatName(post.format)}</Meta>
                  {post.targets.length > 0 && (
                    <Meta label="Platforms">
                      <span className="flex -space-x-1">
                        {post.targets.map((t) => (
                          <PlatformOrb key={t.id} platform={t.platform} size={22} ring surface="dark" />
                        ))}
                      </span>
                      <span className="sr-only">{post.targets.map((t) => PLATFORM_META[t.platform].name).join(", ")}</span>
                    </Meta>
                  )}
                </dl>
                {link && (
                  <Button asChild variant="outline" size="sm" className="min-h-[44px] shrink-0">
                    <a href={link.url} target="_blank" rel="noopener noreferrer">
                      View post <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="sr-only">on {PLATFORM_META[link.platform].name} (new tab)</span>
                    </a>
                  </Button>
                )}
              </div>
            </div>
          </section>

          <section aria-labelledby="pm-platforms-h" aria-busy={busy}>
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h3 id="pm-platforms-h" className="text-sm font-semibold">
                Platforms
              </h3>
              {n > 0 && <p className="text-xs text-muted-foreground">{n === 1 ? "1 destination" : `${n} destinations`}</p>}
            </div>
            {err && !data && (
              <div role="alert" className="pm-card flex flex-col items-start gap-3 p-4 text-sm sm:flex-row sm:items-center">
                <CircleAlert className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
                <p className="min-w-0 flex-1">{err}</p>
                <Button variant="subtle" size="sm" className="min-h-[44px]" onClick={() => void load(false)}>
                  Try again
                </Button>
              </div>
            )}
            {!data && !err && <Skeleton count={post.targets.length || 1} />}
            {data && n === 0 && (
              <div className="pm-card flex flex-col items-center gap-2 px-4 py-8 text-center">
                <span className="grid h-11 w-11 place-items-center rounded-full bg-white/[0.05] text-muted-foreground" aria-hidden="true">
                  <BarChart3 className="h-5 w-5" />
                </span>
                <p className="text-sm text-muted-foreground">This post has no destinations.</p>
              </div>
            )}
            {data && n > 0 && (
              <div className={cn("grid gap-3 transition-opacity duration-200 motion-reduce:transition-none", n > 1 && "md:grid-cols-2 md:[&>*:last-child:nth-child(odd)]:col-span-2", busy && "opacity-60")}>
                {data.targets.map((t) => (
                  <TargetBlock key={t.targetId} t={t} />
                ))}
              </div>
            )}
            {err && data && (
              <p role="alert" className="mt-3 flex items-center gap-2 text-sm text-destructive">
                <CircleAlert className="h-4 w-4 shrink-0" aria-hidden="true" /> {err}
              </p>
            )}
          </section>

          {data && n > 0 && <AboutMetrics targets={data.targets} />}
        </div>
      )}
    </PostModal>
  );
}

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 flex items-center text-[13px] font-medium">{children}</dd>
    </div>
  );
}

function FetchPill({ t, name }: { t: TargetInsights; name: string }) {
  // Says when the numbers came from the platform, never "live": a cached answer can be up to 2 minutes old.
  if (t.status === "live") {
    const old = !!t.fetchedAt && Date.now() - Date.parse(t.fetchedAt) > STALE_MS;
    return (
      <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium", old ? "bg-warning/10 text-warning-ink" : "bg-lime/10 text-lime-ink")} title={`Numbers from ${name}'s API`}>
        <span className={cn("h-1.5 w-1.5 rounded-full", old ? "bg-warning" : "bg-lime")} aria-hidden="true" />
        {t.fetchedAt ? `Fetched ${ago(t.fetchedAt)}` : `From ${name}`}
      </span>
    );
  }
  const label = t.status === "error" ? "Couldn't fetch" : t.status === "unavailable" ? "Not available" : t.status === "not_published" ? "Not live" : t.status === "removed" ? "Removed" : "Practice";
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium", t.status === "error" ? "bg-destructive/10 text-destructive" : "bg-white/[0.06] text-muted-foreground")}>
      <span className={cn("h-1.5 w-1.5 rounded-full", t.status === "error" ? "bg-destructive" : "bg-muted-foreground")} aria-hidden="true" />
      {label}
    </span>
  );
}

function TargetBlock({ t }: { t: TargetInsights }) {
  const name = isPlatform(t.platform) ? PLATFORM_META[t.platform].name : t.platform;
  const shown = METRIC_ORDER.filter((k) => t.metrics[k] !== undefined);
  // Only metrics this platform can give at all are listed as missing; the rest it never offers.
  const missing = METRIC_ORDER.filter((k) => t.metrics[k] === undefined && (t.supported ?? []).includes(k));
  // R1488: a metric the platform offers but did not give for this post keeps its tile, with a dash (never 0).
  const tiles = METRIC_ORDER.filter((k) => shown.includes(k) || missing.includes(k));
  const lead = shown[0];
  return (
    <section aria-label={`${name} analytics`} className="pm-card flex min-w-0 flex-col p-4 sm:p-5">
      <header className="flex items-center gap-3">
        {isPlatform(t.platform) && <PlatformOrb platform={t.platform} size={36} surface="dark" />}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{name}</p>
          {t.accountName && <p className="truncate text-xs text-muted-foreground">{t.accountName}</p>}
        </div>
        <FetchPill t={t} name={name} />
        {t.url && /^https:\/\//i.test(t.url) && (
          <a
            href={t.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open on ${name} (new tab)`}
            title={`Open on ${name}`}
            className="-mr-1.5 grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-white/[0.07] hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring touch:h-11 touch:w-11"
          >
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
          </a>
        )}
      </header>
      {t.status !== "live" ? (
        <div className={cn("mt-4 flex items-start gap-2.5 rounded-xl p-3 text-sm", t.status === "error" ? "bg-destructive/10 text-destructive" : "bg-white/[0.04] text-muted-foreground")}>
          {t.status === "error" ? <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
          <p className="min-w-0">{t.message}</p>
        </div>
      ) : shown.length === 0 ? (
        <p className="mt-4 rounded-xl bg-white/[0.04] p-3 text-sm text-muted-foreground">{name} returned no numbers for this post yet.</p>
      ) : (
        <dl className="pm-metrics mt-4" data-n={tiles.length}>
          {tiles.map((k) => {
            const v = t.metrics[k];
            const Icon = ICON[k];
            return (
              <div key={k} className="pm-metric" data-key={k === lead ? "" : undefined} data-na={v === undefined ? "" : undefined} title={v === undefined ? `${name} didn't share this for this post` : undefined}>
                <dt className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{METRIC_LABEL[k]}</span>
                </dt>
                <dd className="tabular mt-2 text-[22px] font-semibold leading-none tracking-tight">
                  {v === undefined ? (
                    <>
                      <span aria-hidden="true">{DASH}</span>
                      <span className="sr-only">Not available</span>
                    </>
                  ) : (
                    formatMetric(k, v)
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </section>
  );
}

/** Why a number is missing, per platform: collapsed until asked for. */
function AboutMetrics({ targets }: { targets: TargetInsights[] }) {
  const rows = targets
    .map((t) => ({
      id: t.targetId,
      name: isPlatform(t.platform) ? PLATFORM_META[t.platform].name : t.platform,
      missing: t.status === "live" ? METRIC_ORDER.filter((k) => t.metrics[k] === undefined && (t.supported ?? []).includes(k)) : [],
      notes: t.status === "live" ? t.notes : [],
    }))
    .filter((r) => r.missing.length || r.notes.length);
  return (
    <details className="pm-card group px-4 sm:px-5">
      <summary className="-mx-1 flex min-h-[52px] cursor-pointer list-none items-center gap-2.5 rounded-xl px-1 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <Info className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="flex-1">About these metrics</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
      </summary>
      <div className="space-y-3 pb-4 text-[13px] leading-relaxed text-muted-foreground">
        <p>Outlly shows only the numbers each platform shares through its API. A dash means the platform didn&rsquo;t return that number for this post, and it is never counted as zero.</p>
        {rows.map((r) => (
          <div key={r.id}>
            <p className="font-medium text-foreground">{r.name}</p>
            {r.missing.length > 0 && <p>Not available for this post: {r.missing.map((k) => METRIC_LABEL[k].toLowerCase()).join(", ")}.</p>}
            {r.notes.length > 0 && (
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {r.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            )}
          </div>
        ))}
        <a href="/guides/track-reels-shorts-analytics" target="_blank" rel="noopener" className="inline-flex min-h-[44px] items-center gap-1 font-medium text-lime-ink underline-offset-4 hover:underline">
          How Outlly reads analytics <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="sr-only">(new tab)</span>
        </a>
      </div>
    </details>
  );
}

function Skeleton({ count }: { count: number }) {
  return (
    <div aria-hidden="true" className={cn("grid gap-3", count > 1 && "md:grid-cols-2")}>
      {Array.from({ length: Math.min(count, 4) }).map((_, i) => (
        <div key={i} className="pm-card p-4 sm:p-5">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 animate-pulse rounded-full bg-white/[0.07] motion-reduce:animate-none" />
            <div className="h-4 w-28 animate-pulse rounded-full bg-white/[0.07] motion-reduce:animate-none" />
          </div>
          <div className="pm-metrics mt-4">
            {Array.from({ length: 6 }).map((__, j) => (
              <div key={j} className="h-[84px] animate-pulse rounded-xl bg-white/[0.05] motion-reduce:animate-none" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
