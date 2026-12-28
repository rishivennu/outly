"use client";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/shared/Skeleton";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { TextTile, postText } from "@/components/shared/TextTile";
import { fmt, tzShort } from "@/components/shell/UserContext";
import { placedAt } from "@/lib/calendar/range";
import { unbooked } from "@/lib/calendar/booking";
import { captionless } from "@/lib/calendar/filters";
import type { CalendarPost } from "@/lib/calendar/load";
import { Thumb } from "@/components/shared/Thumb";
import { useThumbRecovery } from "@/components/shared/useThumbRecovery";
import { BatchPill, NoCaption, movable, titleOf } from "./PostCard";
import type { CardHandlers } from "./DayView";
import { Avatars, ConflictMark, PartsLine, PostMenu, SelectTick, useCardExtras, type CardItem } from "./CardBits";
import { cn } from "@/lib/utils";

function GalleryThumb({ post }: { post: CalendarPost }) {
  const t = useThumbRecovery<HTMLDivElement>(post.media);
  return (
    <div ref={t.ref} className="absolute inset-0 transition-transform duration-500 motion-reduce:transition-none [@media(hover:hover)]:group-hover:scale-[1.03]">
      <Thumb src={t.url} reason={t.reason} alt="" playOnHover={false} className="h-full w-full" />
    </div>
  );
}

/**
 * R1558: Gallery, for creators who book videos in batches: 9:16 thumbnails in time order with the facts under the
 * picture (never on it): when, where, status and batch. As many columns as the width holds.
 * R1603: the Calendar's Grid layout, over any range: account avatars, the conflict mark, a split item's times, the
 * overflow menu and select mode; booked cards drag onto the calendar like the others.
 */
export function GalleryView({ posts, loading, error, hasMore, onMore, empty, ...h }: CardHandlers & {
  posts: CardItem[];
  loading: boolean;
  error?: string | null;
  hasMore?: boolean;
  onMore?: () => void;
  empty: string;
}) {
  const x = useCardExtras();
  if (loading && !posts.length)
    return (
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(10.5rem,1fr))]" aria-busy="true" aria-label="Loading posts">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="aspect-[9/16] rounded-2xl" />
        ))}
      </div>
    );
  if (!posts.length && !error)
    return (
      <div className="rounded-[24px] p-6 text-center card-glass bg-card/50 hairline">
        <p className="text-muted-foreground">{empty}</p>
        <Link href="/create" className="mt-3 inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium hairline transition-colors duration-200 [@media(hover:hover)]:hover:bg-secondary">
          Plan a post
        </Link>
      </div>
    );
  return (
    <div className="space-y-4">
      <ol data-cal-gallery="" className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(10.5rem,calc(50%-0.375rem)),1fr))]">
        {posts.map((p) => {
          const when = placedAt(p);
          const status = h.statusOf(p);
          const notBooked = status === "draft" && unbooked(p);
          const selecting = !!x?.selecting;
          const picked = selecting && x!.isSelected(p.id);
          const touch = movable(p) && !selecting ? x?.touch(p) : undefined;
          return (
            <li
              key={p.id}
              {...touch}
              data-card={p.id}
              draggable={movable(p) && !selecting && !!h.onDragStart}
              onDragStart={(e) => {
                e.dataTransfer.setData("text/x-outlly-post", p.id);
                e.dataTransfer.effectAllowed = "move";
                h.onDragStart?.(p.id);
              }}
              onDragEnd={() => h.onDragEnd?.()}
              className={cn("relative flex min-w-0 flex-col gap-2", touch && "touch-pan-y select-none [-webkit-touch-callout:none]", h.dragId === p.id && "opacity-50")}
            >
              <button
                type="button"
                onClick={() => (selecting ? x!.onSelect(p) : h.onOpen(p))}
                aria-pressed={selecting ? picked : undefined}
                aria-label={`${titleOf(p)}, ${when ? fmt(when, h.tz, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }) : "no date"}${selecting ? (picked ? ", selected" : ", not selected") : ""}`}
                className={cn("group relative block aspect-[9/16] w-full overflow-hidden rounded-2xl bg-secondary text-left hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", picked && "ring-2 ring-[#B5FF00]")}
              >
                {p.format === "text" ? <TextTile text={postText(p)} className="absolute inset-0" /> : <GalleryThumb post={p} />}
                {selecting && (
                  <span className="absolute right-2 top-2">
                    <SelectTick on={picked} dark />
                  </span>
                )}
              </button>
              {x?.menu && !selecting && <PostMenu post={p} menu={x.menu} title={titleOf(p)} dark className="!absolute right-1 top-1" />}
              <div className="min-w-0 space-y-1 px-0.5">
                <p className="tabular-nums text-xs font-semibold">
                  {when ? (
                    <>
                      {fmt(when, h.tz, { weekday: "short", month: "short", day: "numeric" })}, {fmt(when, h.tz, { hour: "numeric", minute: "2-digit" })} <span className="font-medium text-muted-foreground">{tzShort(h.tz)}</span>
                    </>
                  ) : (
                    <span className="text-muted-foreground">No date yet</span>
                  )}
                </p>
                <p className="truncate text-sm font-semibold">{titleOf(p)}</p>
                <div className="flex flex-wrap items-center gap-2">
                  {p.targets.length > 0 && (
                    <span className="flex -space-x-1.5" aria-hidden="true">
                      {p.targets.map((t) => (
                        <PlatformOrb key={t.id} platform={t.platform} size={18} ring />
                      ))}
                    </span>
                  )}
                  {x && <Avatars post={p} accounts={x.accounts} size="h-5 w-5" />}
                  <StatusBadge status={status} label={notBooked ? "Not scheduled" : undefined} className="py-0.5" />
                </div>
                <PartsLine post={p} tz={h.tz} />
                {captionless(p) && <NoCaption />}
                <ConflictMark kinds={x?.conflictOf(p)} className="max-w-full" />
                {h.onBatch && <BatchPill post={p} onBatch={h.onBatch} />}
              </div>
            </li>
          );
        })}
      </ol>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {(hasMore || error) && onMore && (
        <Button variant="subtle" className="w-full sm:w-auto" onClick={onMore} disabled={loading}>
          {loading ? "Loading\u2026" : error ? "Try again" : "Show more"}
        </Button>
      )}
    </div>
  );
}
