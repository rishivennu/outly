"use client";
import { memo } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, ArrowDown, ArrowUp, CalendarClock, Layers } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { TextTile, postText } from "@/components/shared/TextTile";
import { Thumb } from "@/components/shared/Thumb";
import { useThumbRecovery } from "@/components/shared/useThumbRecovery";
import { fmt, tzShort, useUser } from "@/components/shell/UserContext";
import { PLATFORM_META } from "@/lib/domain";
import { DISPLAY_LABEL, type DisplayStatus } from "@/lib/posts/attention";
import { placedAt } from "@/lib/calendar/range";
import { timeAction, unbooked } from "@/lib/calendar/booking";
import { captionless } from "@/lib/calendar/filters";
import { cn } from "@/lib/utils";
import type { CalendarPost } from "@/lib/calendar/load";
import { Avatars, ConflictMark, PartsLine, PostMenu, SelectTick, partsLabel, useCardExtras, type CardItem } from "./CardBits";

/** Can be dragged or moved: a booked post, or a draft that already has a time saved with it. */
export const movable = (p: Pick<CalendarPost, "status" | "scheduledAt">) => p.status === "scheduled" || (p.status === "draft" && !!p.scheduledAt);

/** The words a creator wrote for it: the first caption, else the hook, else the story. */
export function captionOf(p: Pick<CalendarPost, "targets" | "hook" | "story">) {
  const c = p.targets.map((t) => t.caption ?? t.description).find((x) => x?.trim());
  return (c ?? p.hook ?? p.story ?? "").replace(/\s+/g, " ").trim();
}

/** R1558: a booked post with no words on any destination: icon and words, never colour alone. */
export function NoCaption({ className, dark }: { className?: string; dark?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-semibold", dark ? "text-amber-200" : "text-warning-ink", className)}>
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      No caption
    </span>
  );
}

/** R1558: the batch a post was booked in; a tap shows only that batch. */
/** R1601: one batch item booked at its own time on each place (its parts share Post.splitGroup). */
export const SPLIT_LABEL = "own time per place";

export function BatchPill({ post, onBatch, className }: { post: Pick<CalendarPost, "batchId" | "batchName">; onBatch: (id: string, name: string | null) => void; className?: string }) {
  if (!post.batchId) return null;
  const name = post.batchName?.trim() || "Batch";
  return (
    <button
      type="button"
      onClick={() => onBatch(post.batchId!, post.batchName)}
      aria-label={`Batch ${name}. Show only this batch`}
      title={name}
      className={cn("inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-full bg-secondary px-3 text-xs font-medium hairline transition-colors duration-200 motion-reduce:transition-none [@media(hover:hover)]:hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
    >
      <Layers className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{name}</span>
    </button>
  );
}

/** A row's up and down buttons (StackView reorders a day with them). */
const STEP = "grid h-11 w-11 place-items-center rounded-2xl text-muted-foreground hairline transition-colors duration-200 motion-reduce:transition-none [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40";

export const titleOf = (p: CalendarPost) => p.title ?? p.hook?.split("\n")[0] ?? "Untitled";
const platformsLabel = (p: CalendarPost) => [...new Set(p.targets.map((t) => PLATFORM_META[t.platform]?.name ?? t.platform))].join(", ");

type Props = {
  post: CardItem;
  status: DisplayStatus;
  tz: string;
  variant: "tile" | "row" | "chip";
  onOpen: (p: CalendarPost) => void;
  onMove?: (p: CalendarPost) => void;
  /** R1558: filter the Calendar to this post's batch. */
  onBatch?: (id: string, name: string | null) => void;
  dragging?: boolean;
  onDragStart?: (id: string) => void;
  onDragEnd?: () => void;
  /** R1610: StackView's up and down steps; plain values so the memo still holds. */
  stepDay?: string;
  stepFirst?: boolean;
  stepLast?: boolean;
  onStep?: (day: string, id: string, dir: -1 | 1) => void;
};

function Draggable({ post, dragging, onDragStart, onDragEnd, className, children }: Pick<Props, "post" | "dragging" | "onDragStart" | "onDragEnd"> & { className?: string; children: React.ReactNode }) {
  const x = useCardExtras();
  const can = movable(post) && !!onDragStart && !x?.selecting;
  // R1603: a long press drags on touch screens too (a swipe still scrolls); the mouse keeps the HTML drag.
  const touch = can ? x?.touch(post) : undefined;
  return (
    <div
      {...touch}
      data-card={post.id}
      draggable={can}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/x-outlly-post", post.id);
        e.dataTransfer.effectAllowed = "move";
        onDragStart?.(post.id);
      }}
      onDragEnd={() => onDragEnd?.()}
      className={cn(can && "cursor-grab active:cursor-grabbing", touch && "touch-pan-y select-none [-webkit-touch-callout:none]", dragging && "opacity-50", className)}
    >
      {children}
    </div>
  );
}

function PostCardImpl(props: Props) {
  const { post: p, status, tz, variant, onOpen, onMove, onBatch, stepDay, stepFirst, stepLast, onStep } = props;
  const { workspace } = useUser();
  const x = useCardExtras();
  const selecting = !!x?.selecting;
  const picked = selecting && x!.isSelected(p.id);
  const tap = () => (selecting ? x!.onSelect(p) : onOpen(p));
  const clash = x?.conflictOf(p);
  const parts = partsLabel(p, tz);
  // R1558: a missing or broken picture shows a labelled tile and is captured again where it can be.
  const thumb = useThumbRecovery<HTMLDivElement>(p.format === "text" ? null : p.media);
  const when = placedAt(p);
  const time = when ? fmt(when, tz, { hour: "numeric", minute: "2-digit" }) : null;
  // R1499: a draft with a time sits on its day but won't go out; its badge says so instead of a bare "Draft".
  const notBooked = status === "draft" && unbooked(p);
  const badge = notBooked ? "Not scheduled" : undefined;
  const bare = captionless(p);
  const batch = p.batchId ? p.batchName?.trim() || "Batch" : null;
  const label = `${titleOf(p)}, ${when ? fmt(when, tz, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }) : "no date"}, ${notBooked ? "Draft, not scheduled" : DISPLAY_LABEL[status]}${p.targets.length ? `, ${platformsLabel(p)}` : ""}${bare ? ", no caption" : ""}${batch ? `, batch ${batch}` : ""}${parts ? `, ${SPLIT_LABEL}: ${parts}` : p.splitGroup ? `, ${SPLIT_LABEL}` : ""}${clash ? `, ${clash.includes("interval") && clash.length === 1 ? "too close to another post" : "over your posting limit"}` : ""}${selecting ? (picked ? ", selected" : ", not selected") : ""}`;

  if (variant === "chip")
    return (
      <Draggable {...props}>
        <button
          type="button"
          onClick={tap}
          aria-label={label}
          aria-pressed={selecting ? picked : undefined}
          className={cn(
            "flex min-h-11 w-full items-center gap-1.5 rounded-xl px-1.5 text-left text-xs transition-colors duration-200 [@media(hover:hover)]:hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            status === "attention" || status === "failed" ? "bg-warning/10" : "bg-secondary/50",
          )}
        >
          <span className={cn("h-2 w-2 shrink-0 rounded-full", DOT[status])} aria-hidden="true" />
          {time && <span className="tabular-nums shrink-0 font-semibold">{time}</span>}
          {(bare || clash) && <AlertTriangle className="h-3 w-3 shrink-0 text-warning-ink" aria-hidden="true" />}
          <span className="min-w-0 truncate text-muted-foreground">{titleOf(p)}</span>
          {picked && <SelectTick on />}
        </button>
      </Draggable>
    );

  if (variant === "row") {
    const caption = captionOf(p);
    const steps = stepDay !== undefined && !!onStep && !selecting;
    const menu = !!x?.menu && !selecting;
    const move = !menu && !!onMove && !selecting && (p.status === "scheduled" || p.status === "draft");
    const batchTool = !!onBatch && !!p.batchId;
    // R1610: on a phone the tools sit in a line inside the card, under the words, so the words get the full width.
    const tools = steps || menu || move || batchTool;
    return (
      <Draggable {...props} className={cn("flex min-w-0 items-stretch gap-2", tools && "max-sm:flex-col max-sm:gap-0 max-sm:rounded-2xl max-sm:bg-card/60 max-sm:hairline", tools && picked && "max-sm:ring-2 max-sm:ring-inset max-sm:ring-[#B5FF00]")}>
        <button
          type="button"
          onClick={tap}
          aria-label={label}
          aria-pressed={selecting ? picked : undefined}
          className={cn("group flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-2xl p-2.5 text-left transition-[background-color,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none [@media(hover:hover)]:hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", tools ? "sm:bg-card/60 sm:hairline" : "bg-card/60 hairline", picked && (tools ? "sm:ring-2 sm:ring-inset sm:ring-[#B5FF00]" : "ring-2 ring-inset ring-[#B5FF00]"))}
        >
          {selecting && <SelectTick on={picked} />}
          <span className="relative aspect-[3/4] w-14 shrink-0 overflow-hidden rounded-xl bg-secondary hairline">
            {p.format === "text" ? (
              <TextTile text={postText(p)} className="absolute inset-0" />
            ) : (
              <div ref={thumb.ref} className="absolute inset-0">
                <Thumb src={thumb.url} reason={thumb.reason} alt="" playOnHover={false} className="h-full w-full" />
              </div>
            )}
          </span>
          <span className="min-w-0 flex-1 space-y-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {when ? (
                <span className="tabular-nums text-xs font-semibold">
                  {fmt(when, tz, { weekday: "short", month: "short", day: "numeric" })}, {time} <span className="font-medium text-muted-foreground">{tzShort(tz)}</span>
                </span>
              ) : (
                <span className="text-xs font-semibold text-muted-foreground">No date yet</span>
              )}
              <StatusBadge status={status} label={badge} className="py-0.5" />
            </span>
            <span className="block break-words text-sm font-semibold max-sm:line-clamp-2 sm:truncate">{titleOf(p)}</span>
            {caption && <span className="line-clamp-2 break-words text-xs text-muted-foreground">{caption}</span>}
            {(p.targets.length > 0 || bare || batch) && (
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5">
                {p.targets.length > 0 && (
                  <span className="flex -space-x-1.5" aria-hidden="true">
                    {p.targets.map((t) => (
                      <PlatformOrb key={t.id} platform={t.platform} size={18} ring />
                    ))}
                  </span>
                )}
                {x && <Avatars post={p} accounts={x.accounts} size="h-5 w-5" />}
                {bare && <NoCaption />}
                <ConflictMark kinds={clash} />
                {batch && (
                  <span className="inline-flex min-w-0 max-w-[12rem] items-center gap-1 text-xs text-muted-foreground">
                    <Layers className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{p.splitGroup && !parts ? `${batch} · ${SPLIT_LABEL}` : batch}</span>
                  </span>
                )}
              </span>
            )}
            <PartsLine post={p} tz={tz} />
          </span>
        </button>
        {tools && (
          <div className="flex shrink-0 items-center gap-2 max-sm:px-2.5 max-sm:pb-2.5">
            {steps && (
              <div className="flex gap-1 sm:order-last sm:flex-col sm:justify-center">
                <button type="button" className={STEP} disabled={stepFirst} onClick={() => onStep!(stepDay!, p.id, -1)} aria-label={`Move ${titleOf(p)} up`}>
                  <ArrowUp className="h-4 w-4" aria-hidden="true" />
                </button>
                <button type="button" className={STEP} disabled={stepLast} onClick={() => onStep!(stepDay!, p.id, 1)} aria-label={`Move ${titleOf(p)} down`}>
                  <ArrowDown className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            )}
            <div className="flex items-center gap-2 max-sm:ml-auto">
              {batchTool && (
                <button
                  type="button"
                  onClick={() => onBatch!(p.batchId!, p.batchName)}
                  aria-label={`Batch ${batch}. Show only this batch`}
                  className="grid min-h-11 w-11 shrink-0 place-items-center rounded-2xl text-muted-foreground hairline transition-colors duration-200 motion-reduce:transition-none [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Layers className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
              {menu ? (
                <PostMenu post={p} menu={x!.menu!} title={titleOf(p)} className="shrink-0 self-center" />
              ) : move ? (
                <button
                  type="button"
                  onClick={() => onMove!(p)}
                  aria-label={`${{ move: "Move", schedule: "Schedule", save_time: "Set a time for" }[timeAction(p.status, workspace?.role)]} ${titleOf(p)}`}
                  className="grid min-h-11 w-11 shrink-0 place-items-center rounded-2xl text-muted-foreground hairline transition-[background-color,color,transform] duration-200 motion-reduce:transition-none [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <CalendarClock className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        )}
      </Draggable>
    );
  }

  const text = p.format === "text";
  // R1425: a text post's tile already shows its words, so the caption line under the title would repeat them.
  const caption = text ? "" : captionOf(p);
  return (
    <Draggable {...props} className="relative">
      {/* R1603 QA: the words flow in rows (time, title, split line) and the tile grows past its shape rather than
          stack them; the picture layer clips itself so the tile need not. */}
      <motion.button
        layout
        type="button"
        onClick={tap}
        className={cn("group relative flex aspect-[4/5] w-full flex-col rounded-2xl p-2 text-left text-white hairline md:aspect-[4/3]", p.status === "published" && "opacity-75 [@media(hover:hover)]:hover:opacity-100", picked && "ring-2 ring-[#B5FF00]")}
        aria-label={label}
        aria-pressed={selecting ? picked : undefined}
      >
        <span data-tile-art="" className="absolute inset-0 overflow-hidden rounded-2xl bg-muted">
          {text ? (
            <TextTile text={postText(p)} className="absolute inset-x-0 bottom-0 top-8" />
          ) : (
            <div ref={thumb.ref} className="absolute inset-0 transition-transform duration-500 motion-reduce:transition-none [@media(hover:hover)]:group-hover:scale-105 [&_[data-thumb-state]>*]:hidden">
              <Thumb src={thumb.url} reason={thumb.reason} alt="" playOnHover={false} className="h-full w-full" />
            </div>
          )}
          <span className={cn("absolute inset-0 bg-gradient-to-t", text ? "from-black/90 via-black/25 to-transparent" : "from-black/90 via-black/30 to-black/40")} />
        </span>
        <span className="relative flex min-h-8 min-w-0 items-center pr-9">
          {time && <span className="tabular-nums truncate rounded-full bg-black/55 px-2 py-0.5 text-xs font-semibold backdrop-blur">{time}</span>}
        </span>
        {status !== "scheduled" && <StatusBadge status={status} label={badge} className="relative mt-1 max-w-full self-start overflow-hidden whitespace-nowrap" />}
        <span className="relative mt-auto block min-w-0 pt-1.5">
          <span className="line-clamp-2 text-[13px] font-semibold leading-tight">{titleOf(p)}</span>
          {caption && <span className="mt-1 line-clamp-1 text-xs leading-snug text-white/80 max-md:hidden">{caption}</span>}
          {bare && <NoCaption dark className="mt-1" />}
          <ConflictMark kinds={clash} dark className="mt-1 max-w-full" />
          {parts && <span className="mt-1 block"><PartsLine post={p} tz={tz} dark /></span>}
          {batch && <span className="mt-1 flex min-w-0 items-center gap-1 text-[11px] text-white/80"><Layers className="h-3 w-3 shrink-0" aria-hidden="true" /><span className="truncate">{batch}</span></span>}
          <span className="mt-1.5 flex items-center gap-2">
            <span className="flex -space-x-1.5">
              {p.targets.map((t) => (
                <PlatformOrb key={t.id} platform={t.platform} size={18} ring surface="dark" />
              ))}
            </span>
            {x && <Avatars post={p} accounts={x.accounts} size="h-5 w-5" dark />}
          </span>
        </span>
        {selecting && (
          <span className="absolute right-2 top-2">
            <SelectTick on={picked} dark />
          </span>
        )}
      </motion.button>
      {x?.menu && !selecting && <PostMenu post={p} menu={x.menu} title={titleOf(p)} dark className="!absolute right-2 top-2" />}
    </Draggable>
  );
}

const DOT: Record<DisplayStatus, string> = {
  draft: "bg-muted-foreground",
  scheduled: "bg-accent",
  publishing: "bg-accent",
  published: "bg-success",
  failed: "bg-destructive",
  attention: "bg-warning",
};

export const PostCard = memo(PostCardImpl);
