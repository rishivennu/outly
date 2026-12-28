"use client";
import { useEffect, useRef } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { Skeleton } from "@/components/shared/Skeleton";
import { partsInTz } from "@/lib/client/tz";
import { HOURS, byHour, startHour } from "@/lib/calendar/filters";
import { cn } from "@/lib/utils";
import type { CalendarPost } from "@/lib/calendar/load";
import type { DisplayStatus } from "@/lib/posts/attention";
import { PostCard } from "./PostCard";

export type CardHandlers = {
  tz: string;
  statusOf: (p: CalendarPost) => DisplayStatus;
  onOpen: (p: CalendarPost) => void;
  onMove: (p: CalendarPost) => void;
  onBatch?: (id: string, name: string | null) => void;
  /** R1603: Grid and Stack cards drag too. */
  dragId?: string | null;
  onDragStart?: (id: string) => void;
  onDragEnd?: () => void;
};

type DropProps = React.HTMLAttributes<HTMLElement> & { "data-drop"?: boolean };
const hourLabel = (h: number) => new Date(Date.UTC(2020, 0, 1, h)).toLocaleTimeString("en-US", { hour: "numeric", timeZone: "UTC" });

/**
 * R1558: one day as an hourly timeline, 00:00 to 23:00 in the creator's timezone. Posts sit in their hour (side by
 * side when they share one), today shows a line at the current time, and it opens scrolled to now or the first post.
 * A booked post dragged onto another hour moves there through the same Move check and confirm.
 */
export function DayView({ posts, past, loading, isToday, dropForHour, dragId, onDragStart, onDragEnd, ...h }: CardHandlers & {
  posts: CalendarPost[];
  past: boolean;
  loading: boolean;
  isToday?: boolean;
  dropForHour?: (hour: number) => DropProps;
  dragId?: string | null;
  onDragStart?: (id: string) => void;
  onDragEnd?: () => void;
}) {
  const box = useRef<HTMLOListElement | null>(null);
  const hours = byHour(posts, h.tz);
  const now = isToday ? partsInTz(new Date(), h.tz) : null;
  const first = startHour(posts, h.tz, now ? now.h : null);
  useEffect(() => {
    const el = box.current;
    const row = el?.querySelector<HTMLElement>(`[data-hour="${first}"]`);
    if (el && row) el.scrollTop = row.offsetTop;
  }, [first, loading]);
  if (loading && !posts.length)
    return (
      <div className="space-y-2" aria-busy="true" aria-label="Loading this day">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-24 rounded-2xl" />
        ))}
      </div>
    );
  return (
    <div className="space-y-3">
      {!posts.length && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[24px] px-4 py-3 card-glass bg-card/50 hairline">
          <p className="text-sm text-muted-foreground">{past ? "Nothing went out this day." : "Nothing is booked for this day yet."}</p>
          {!past && (
            <Link href="/create" className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 text-sm font-medium hairline transition-colors duration-200 [@media(hover:hover)]:hover:bg-secondary">
              <Plus className="h-4 w-4" aria-hidden="true" /> Plan something
            </Link>
          )}
        </div>
      )}
      <ol ref={box} data-day-timeline="" aria-label="Hours of the day" className="relative max-h-[min(72vh,960px)] overflow-y-auto overscroll-contain rounded-[24px] bg-card/40 hairline">
        {HOURS.map((hr) => {
          const items = hours.get(hr) ?? [];
          const gone = past || (now !== null && hr < now.h);
          const { "data-drop": over, ...drop } = (!gone && dropForHour?.(hr)) || {};
          return (
            <li key={hr} data-hour={hr} {...drop} className={cn("relative grid min-h-14 grid-cols-[4rem_1fr] border-b border-border/50 last:border-b-0", over && "bg-[hsl(var(--lime)/0.12)] ring-2 ring-inset ring-[hsl(var(--lime))]")}>
              <span className={cn("tabular-nums px-3 pt-2 text-xs font-medium", gone ? "text-muted-foreground/80" : "text-muted-foreground")}>{hourLabel(hr)}</span>
              <div className="grid min-w-0 gap-2 py-1.5 pr-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,18rem),1fr))]">
                {items.map((p) => (
                  <PostCard key={p.id} post={p} status={h.statusOf(p)} tz={h.tz} variant="row" onOpen={h.onOpen} onMove={h.onMove} onBatch={h.onBatch} dragging={dragId === p.id} onDragStart={onDragStart} onDragEnd={onDragEnd} />
                ))}
              </div>
              {now && hr === now.h && (
                <span role="presentation" className="pointer-events-none absolute inset-x-0 z-10 flex items-center" style={{ top: `${(now.min / 60) * 100}%` }}>
                  <span className="ml-1 rounded-full bg-[#B5FF00] px-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#173A24]">Now</span>
                  <span className="h-0.5 flex-1 bg-[#B5FF00]" />
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
