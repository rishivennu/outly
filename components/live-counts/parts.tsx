"use client";
import type { ReactNode } from "react";
import { Archive, ArrowDownRight, ArrowUpRight, Check, CircleAlert, Clock, Loader, Minus, PartyPopper } from "lucide-react";
import { ProfileFace } from "@/components/accounts/ProfileFace";
import { Thumb } from "@/components/shared/Thumb";
import { STATE_WORDS, signed, type LiveNum, type LiveState, type PostKey } from "@/lib/live-counts/core";
import type { LiveAccount, LivePost } from "@/lib/live-counts/types";
import { agoWords, chartOf, METRIC_LABEL, missing, numberNote, watchOf, type Progress } from "@/lib/live-counts/view-core";
import { cn } from "@/lib/utils";
import { Odometer } from "./Odometer";

export const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
export const CARD = "glass rounded-[24px] p-4 sm:p-5";
export const LABEL = "text-[13px] font-medium text-muted-foreground";

/** The dot beside "Outlly Live": it pulses only while new numbers can really arrive on their own. */
export function Pulse({ on, className }: { on: boolean; className?: string }) {
  return (
    <span className={cn("relative grid h-3 w-3 shrink-0 place-items-center", className)} aria-hidden="true">
      {on && <span className="absolute h-3 w-3 animate-ping rounded-full bg-lime opacity-60 motion-reduce:hidden" />}
      <span className={cn("relative h-2 w-2 rounded-full", on ? "bg-lime" : "bg-muted-foreground/60")} />
    </span>
  );
}

const STATE_ICON: Record<LiveState, ReactNode> = {
  ok: <span className="h-1.5 w-1.5 rounded-full bg-lime" aria-hidden="true" />,
  syncing: <Loader className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />,
  delayed: <Clock className="h-3.5 w-3.5" aria-hidden="true" />,
  reconnect: <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />,
  na: <Minus className="h-3.5 w-3.5" aria-hidden="true" />,
  removed: <Archive className="h-3.5 w-3.5" aria-hidden="true" />,
};
/** A state as an icon and its word: never colour alone. */
export function StateWord({ state, className }: { state: LiveState; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium", state === "reconnect" || state === "delayed" ? "text-warning-ink" : "text-muted-foreground", className)}>
      {STATE_ICON[state]}
      {STATE_WORDS[state]}
    </span>
  );
}

/** A change with its sign in words and an arrow: "+1,204". Zero is said as "No change". */
export function Delta({ n, after, className }: { n: number; after?: string; className?: string }) {
  if (n === 0) return <span className={cn("text-muted-foreground", className)}>No change{after ? ` ${after}` : ""}</span>;
  const Icon = n > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn("inline-flex items-center gap-1 tabular", n > 0 ? "text-lime-ink" : "text-warning-ink", className)}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        {signed(n)}
        {after ? ` ${after.replace(/ /g, "\u00a0")}` : ""}
      </span>
    </span>
  );
}

/**
 * A number, or the word that stands in its place with one sentence of why. A missing number is never drawn as 0.
 * Watch time is kept in minutes and shown in minutes or hours.
 */
export function Figure({ num, metric, platform, className, fit, wordClass, why = true }: { num: LiveNum; metric: PostKey | "followers"; platform?: string | null; className?: string; fit?: { max: string; min?: string }; wordClass?: string; why?: boolean }) {
  if (num.v === null) {
    const m = missing(num.s, metric, platform);
    return (
      <span className="block min-w-0">
        <span className={cn("block font-semibold text-muted-foreground", wordClass ?? "text-base")}>{m.word}</span>
        {why && <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{m.why}</span>}
      </span>
    );
  }
  const w = metric === "watchMin" ? watchOf(num.v) : null;
  return <Odometer value={w ? w.n : num.v} suffix={w?.unit} className={className} fit={fit} label={METRIC_LABEL[metric]} />;
}

/** A compact bento tile: label, the number (or its word), what changed, and a quiet note. */
export function Tile({ label, num, metric, platform, change, note, className }: { label: string; num: LiveNum; metric: PostKey | "followers"; platform?: string | null; change?: ReactNode; note?: string | null; className?: string }) {
  const side = numberNote(num);
  return (
    <div className={cn(CARD, "flex min-w-0 flex-col gap-1", className)} data-live-tile={metric}>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
        <h3 className={LABEL}>{label}</h3>
        {num.v !== null && num.s !== "ok" && <StateWord state={num.s} />}
      </div>
      <div className="[container-type:inline-size]">
        <Figure num={num} metric={metric} platform={platform} className="display" fit={{ max: "2rem", min: "1.125rem" }} />
      </div>
      {num.v !== null && change && <div className="text-[13px]">{change}</div>}
      {num.v !== null && (side ?? note) && <p className="text-xs leading-snug text-muted-foreground">{side ?? note}</p>}
    </div>
  );
}

/** "64,120 / 100,000", the bar, "35,880 views remaining", "64.1%", and the step already behind. */
export function MilestoneBar({ p, cheer, className, big = false }: { p: Progress | null; cheer?: string | null; className?: string; big?: boolean }) {
  if (!p && !cheer) return null;
  return (
    <div className={cn("min-w-0", className)} data-live-milestone="">
      {cheer && (
        <p role="status" className={cn("mb-2 inline-flex max-w-full items-center gap-2 rounded-full bg-lime px-3 py-1.5 font-semibold text-lime-foreground motion-safe:animate-[kpi-rise_450ms_ease-out]", big ? "text-lg" : "text-sm")}>
          <PartyPopper className={cn("shrink-0", big ? "h-5 w-5" : "h-4 w-4")} aria-hidden="true" />
          <span className="min-w-0 truncate">{cheer}</span>
        </p>
      )}
      {p && (
        <>
          <div className={cn("flex items-baseline justify-between gap-3 tabular", big ? "text-lg sm:text-xl" : "text-sm")}>
            <span className="font-semibold">{p.line}</span>
            <span className="font-semibold text-lime-ink">{p.pctWords}</span>
          </div>
          <div role="progressbar" aria-label={`Next milestone: ${p.line}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.pct} className={cn("mt-1.5 overflow-hidden rounded-full bg-foreground/10", big ? "h-3" : "h-2", cheer && "lime-glow")}>
            <div className="h-full rounded-full bg-lime transition-[width] duration-700 ease-out motion-reduce:transition-none" style={{ width: `${Math.max(1, p.pct)}%` }} />
          </div>
          <div className={cn("mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-muted-foreground", big ? "text-base" : "text-[13px]")}>
            <span className="tabular">{p.left}</span>
            {p.done && (
              <span className="inline-flex items-center gap-1">
                <Check className="h-3.5 w-3.5 text-lime-ink" aria-hidden="true" />
                {p.done}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** The recorded reads as a line. Drawn from real snapshots only; with fewer than two there is no line, and it says so. */
export function GrowthLine({ line, clock }: { line: [number, number][]; clock: (t: number) => string }) {
  const W = 600;
  const H = 150;
  const c = chartOf(line, W, H, 6);
  if (!c)
    return (
      <p className="rounded-2xl bg-secondary/40 px-4 py-6 text-center text-[13px] text-muted-foreground hairline">
        The line needs two recorded reads. It starts drawing with the next sync.
      </p>
    );
  return (
    <figure className="min-w-0">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-36 w-full sm:h-44" role="img" aria-label={`Views went from ${c.lo.toLocaleString("en-US")} to ${c.hi.toLocaleString("en-US")} between ${clock(c.from)} and ${clock(c.to)}, over ${line.length} recorded reads.`}>
        <defs>
          <linearGradient id="live-area" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="hsl(var(--lime))" stopOpacity="0.28" />
            <stop offset="1" stopColor="hsl(var(--lime))" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={c.area} fill="url(#live-area)" />
        <path d={c.d} fill="none" stroke="hsl(var(--lime-ink))" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <figcaption className="mt-1 flex justify-between gap-3 text-xs text-muted-foreground tabular">
        <span>
          {clock(c.from)} · {c.lo.toLocaleString("en-US")}
        </span>
        <span>
          {clock(c.to)} · {c.hi.toLocaleString("en-US")}
        </span>
      </figcaption>
    </figure>
  );
}

/** One post in a list: its real picture, what it is, whose it is, and its views (or the word in their place). */
export function PostRow({ post, account, now, onOpen }: { post: LivePost; account: LiveAccount | undefined; now: number; onOpen: (id: string) => void }) {
  const v = post.n.views;
  return (
    <li>
      <button type="button" onClick={() => onOpen(post.id)} className={cn("flex min-h-16 w-full items-center gap-3 rounded-2xl px-2 py-2 text-left transition-colors [@media(hover:hover)]:hover:bg-foreground/[0.05] active:bg-foreground/[0.07]", ring)} data-live-post={post.id}>
        <Thumb src={post.thumb} alt="" playOnHover={false} className="h-12 w-12 shrink-0 overflow-hidden rounded-xl max-[359px]:h-11 max-[359px]:w-11" />
        {/* Two lines: the title shares its line only with the number, so a narrow phone still shows what the post is. */}
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{post.title || `Untitled ${post.noun}`}</span>
            {v.v === null ? <StateWord state={v.s} className="shrink-0" /> : <Odometer value={v.v} label="Views" className="shrink-0 text-[15px] font-semibold" />}
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {account && <ProfileFace avatar={account.avatar} name={account.name} platform={account.platform} size={20} />}
            <span className="min-w-0 flex-1 truncate pl-1">
              {account?.name ?? "Account"} · {post.noun}
              {post.publishedAt !== null && ` · ${agoWords(post.publishedAt, now)}`}
            </span>
            {v.v !== null && post.day > 0 && <Delta n={post.day} after="in 24 h" className="shrink-0 text-xs" />}
            {v.v !== null && post.day <= 0 && v.s !== "ok" && <StateWord state={v.s} className="shrink-0" />}
          </span>
        </span>
      </button>
    </li>
  );
}

/** Words for a missing section, with one thing to do when there is one. */
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className={cn(CARD, "py-10 text-center")}>
      <p className="text-base font-semibold">{title}</p>
      {children && <div className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}
