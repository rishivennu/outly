"use client";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { cn } from "@/lib/utils";
import { Card, Chips } from "./bits";
import { bestGroups, isPlatformKey, metricLabel } from "./view-core";
import { formatMetric } from "@/lib/insights/post-core";
import { bestLine } from "./fold-core";
import type { FormatGroup, PostInfo } from "./types";

/**
 * R1238: the best posts inside each ranked group, because that is the only fair comparison the engine makes.
 * R1618: a gallery: each post's own cover (or its platform's mark when it has none), its title, its number and its
 * place. `info` comes with the read (Overview.postInfo); a post it does not cover still shows, named by its id.
 */
const RING = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** Only an https link to the post is followed; anything else shows the tile without a link. */
export function safeUrl(u: unknown): string | null {
  if (typeof u !== "string") return null;
  try {
    return new URL(u).protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

function Tile({ rank, platform, metric, value, info, fallback }: { rank: number; platform: string; metric: Parameters<typeof formatMetric>[0]; value: number; info: PostInfo | undefined; fallback: string }) {
  const title = info?.title || fallback;
  const inner = (
    <>
      <div className="relative aspect-[4/5] overflow-hidden rounded-2xl bg-secondary/60 hairline">
        {info?.thumb ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={info.thumb} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
        ) : (
          <span className="grid h-full w-full place-items-center">{isPlatformKey(platform) && <PlatformOrb platform={platform} size={30} />}</span>
        )}
        <span aria-hidden="true" className="absolute left-2 top-2 grid h-7 w-7 place-items-center rounded-full bg-background/90 text-xs font-bold tabular hairline">{rank}</span>
      </div>
      <p className="mt-1.5 line-clamp-2 break-words text-[13px] font-medium leading-snug">{title}</p>
      <p className="mt-0.5 text-[13px] font-semibold tabular">{formatMetric(metric, value)}</p>
    </>
  );
  const href = safeUrl(info?.url);
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cn("group block min-w-0 rounded-2xl transition-opacity [@media(hover:hover)]:hover:opacity-90", RING)} aria-label={`${rank}. ${title}, ${formatMetric(metric, value)}, opens the post`}>
      {inner}
    </a>
  ) : (
    <div className="min-w-0">{inner}</div>
  );
}

export function BestPerformingContent({ formats, info = {} }: { formats: FormatGroup[]; info?: Record<string, PostInfo> }) {
  const groups = bestGroups(formats);
  const line = bestLine(formats);
  return (
    <Card id="intel-best" title="Best-performing content" summary={line.summary} status={line.status} method="Ranked inside its own platform and format by the metric your objective leads with. Groups without enough posts are left out rather than ranked on thin numbers.">
      {groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">No group has enough posts with numbers to rank yet. Format performance above shows how close each one is.</p>
      ) : (
        <div className="grid gap-5">
          {groups.map((g) => (
            <div key={g.key} className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Chips platform={g.platform} format={g.format} />
                <p className="text-xs text-muted-foreground">Ranked by {metricLabel(g.metric).toLowerCase()}</p>
              </div>
              <ol className="mt-3 grid grid-cols-3 gap-2 sm:gap-3 lg:max-w-2xl">
                {g.top.map((t, i) => (
                  <li key={t.id} className="min-w-0">
                    <Tile rank={i + 1} platform={g.platform} metric={g.metric} value={t.value} info={info[t.id]} fallback="Untitled post" />
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
