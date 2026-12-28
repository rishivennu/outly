"use client";
import Link from "next/link";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/shared/Skeleton";
import { fmt } from "@/components/shell/UserContext";
import { dayKey } from "@/lib/client/tz";
import { placedAt } from "@/lib/calendar/range";
import { cn } from "@/lib/utils";
import { PostCard, movable, titleOf } from "./PostCard";
import { useCardExtras, type CardItem } from "./CardBits";
import type { CardHandlers } from "./DayView";

export type DropProps = React.HTMLAttributes<HTMLElement> & { "data-drop"?: boolean };
const STEP = "grid h-11 w-11 place-items-center rounded-2xl text-muted-foreground hairline transition-colors duration-200 motion-reduce:transition-none [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40";
const ms = (p: CardItem) => {
  const at = placedAt(p);
  return at ? +new Date(at) : Infinity;
};

/** Days in time order, each with its posts in time order. */
export function stackDays(posts: readonly CardItem[], tz: string): { key: string; items: CardItem[] }[] {
  const out: { key: string; items: CardItem[] }[] = [];
  for (const p of [...posts].sort((a, b) => ms(a) - ms(b))) {
    const at = placedAt(p);
    if (!at) continue;
    const k = dayKey(new Date(at), tz);
    const last = out[out.length - 1];
    if (last?.key === k) last.items.push(p);
    else out.push({ key: k, items: [p] });
  }
  return out;
}

/**
 * R1603: the Calendar's Stack layout: one row per post, under its date, in time order. A booked post can be dragged
 * between others of its day (the day's times are dealt out again in the new order) or onto another date, and Move up
 * and Move down do the same without a drag.
 */
export function StackView({ posts, loading, error, hasMore, onMore, empty, today, onStep, dropBefore, ...h }: CardHandlers & {
  posts: CardItem[];
  loading: boolean;
  error?: string | null;
  hasMore?: boolean;
  onMore?: () => void;
  empty: string;
  today: string;
  onStep: (day: string, id: string, dir: -1 | 1) => void;
  dropBefore: (day: string, before: string | null, past: boolean) => DropProps;
}) {
  const x = useCardExtras();
  const days = stackDays(posts, h.tz);
  if (loading && !posts.length)
    return (
      <div className="space-y-2" aria-busy="true" aria-label="Loading posts">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-24 rounded-2xl" />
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
    <div className="space-y-6" data-cal-stack="">
      {days.map((g) => {
        const past = g.key < today;
        const order = g.items.filter((p) => movable(p));
        const { "data-drop": endOver, ...end } = dropBefore(g.key, null, past);
        return (
          <section key={g.key} aria-labelledby={`stack-${g.key}`} {...end} className={cn("rounded-[20px]", endOver && "ring-2 ring-[hsl(var(--lime))]")}>
            <h2 id={`stack-${g.key}`} className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              {fmt(new Date(`${g.key}T12:00:00Z`), "UTC", { weekday: "long", month: "long", day: "numeric" })}
            </h2>
            <ol className="space-y-2">
              {g.items.map((p) => {
                const { "data-drop": over, ...drop } = dropBefore(g.key, p.id, past);
                const i = order.findIndex((o) => o.id === p.id);
                const steps = i >= 0 && order.length > 1 && !x?.selecting;
                return (
                  <li key={p.id} {...drop} className={cn("flex min-w-0 items-stretch gap-2 rounded-2xl", over && "shadow-[0_-3px_0_0_#B5FF00]")}>
                    <div className="min-w-0 flex-1">
                      <PostCard post={p} status={h.statusOf(p)} tz={h.tz} variant="row" onOpen={h.onOpen} onMove={h.onMove} onBatch={h.onBatch} dragging={h.dragId === p.id} onDragStart={h.onDragStart} onDragEnd={h.onDragEnd} />
                    </div>
                    {steps && (
                      <div className="flex shrink-0 flex-col justify-center gap-1">
                        <button type="button" className={STEP} disabled={i === 0} onClick={() => onStep(g.key, p.id, -1)} aria-label={`Move ${titleOf(p)} up`}>
                          <ArrowUp className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button type="button" className={STEP} disabled={i === order.length - 1} onClick={() => onStep(g.key, p.id, 1)} aria-label={`Move ${titleOf(p)} down`}>
                          <ArrowDown className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}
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
