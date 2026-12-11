"use client";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useElementWidth } from "@/components/ui/easy/lib/chart-primitives";
import { useSeen } from "@/components/dashboard/motion";
import { RollingNumber } from "@/components/dashboard/RollingNumber";
import { cn } from "@/lib/utils";
import { Title, type TitleLevel } from "./Title";
import { clampNum, movement, nextVisit, pctText, signed, sumAfter, visitIndex, type DayPoint, type VisitState } from "./core";

export type { DayPoint };
export type VisitView = "today" | "since";
export type VisitChange = { id: string; label: string; value: ReactNode; meta?: ReactNode; icon?: ReactNode };
/** What the changes list is built for: the view, the point it is measured from, that day and the days since. */
export type VisitContext = { view: VisitView; index: number; date: string; days: number; clamped: boolean };

export interface SinceLastVisitProps {
  /** One point per day, oldest first, the newest being today. */
  data: DayPoint[];
  /** Names this chart's visit record in the browser (localStorage "outlly.slv.{storageKey}"). */
  storageKey: string;
  /** "count": a number per day (signups, views); the headline adds up the days. "level": a running level (followers). */
  kind?: "count" | "level";
  /** A visit day (YYYY-MM-DD) to use instead of the browser's record. */
  lastVisit?: string | null;
  view?: VisitView;
  defaultView?: VisitView;
  onViewChange?: (v: VisitView) => void;
  /** The list under the chart; a function gets the current view so the list can follow it. */
  changes?: VisitChange[] | ((ctx: VisitContext) => VisitChange[]);
  changesTitle?: string;
  changesSubtitle?: ReactNode;
  seen?: boolean;
  defaultSeen?: boolean;
  onSeenChange?: (s: boolean) => void;
  title?: string;
  /** The title's heading level (default h3) and an id for the section around it. */
  titleAs?: TitleLevel;
  titleId?: string;
  subtitle?: ReactNode;
  /** What is counted, lower case and plural ("signups"). */
  unit?: string;
  format?: (n: number) => string;
  formatDate?: (day: string) => string;
  height?: number;
  label?: string;
  className?: string;
}

const EASE = [0.23, 1, 0.32, 1] as const;
const PX = 6;
const TOP = 30;
const BOTTOM = 8;
const fmtDefault = (n: number) => n.toLocaleString("en-IN");
const dateDefault = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const pad2 = (n: number) => String(n).padStart(2, "0");
/** The browser's own calendar day; only read after mount, so the server never renders it. */
const localDay = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

/**
 * R1456 since-last-visit: a quiet daily line with the stretch since your last visit raised and drawn in lime, a "You
 * were here" pin on that day, and what changed in a list under it. "Compare from" switches between today (against
 * yesterday) and since the last visit. The browser keeps one record per chart (this visit's day, the visit day before
 * it and whether its changes were marked seen); a new day moves the record along. Marking the changes seen folds the
 * list into one caught-up line with Undo. On a first visit there is nothing to compare, so the chart shows today.
 */
export function SinceLastVisit({
  data,
  storageKey,
  kind = "count",
  lastVisit,
  view,
  defaultView,
  onViewChange,
  changes,
  changesTitle,
  changesSubtitle,
  seen,
  defaultSeen = false,
  onSeenChange,
  title,
  titleAs,
  titleId,
  subtitle,
  unit = "",
  format = fmtDefault,
  formatDate = dateDefault,
  height = 160,
  label,
  className,
}: SinceLastVisitProps) {
  const reduce = useReducedMotion();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [rootRef, width] = useElementWidth<HTMLDivElement>(560);
  const { ref: seenRef, seen: onScreen } = useSeen<HTMLDivElement>(0.2);
  const key = `outlly.slv.${storageKey}`;
  const [store, setStore] = useState<VisitState | null>(null);
  const [ownView, setOwnView] = useState<VisitView | null>(defaultView ?? null);
  const [ownSeen, setOwnSeen] = useState<boolean | null>(null);
  const radios = useRef<(HTMLButtonElement | null)[]>([]);
  const markRef = useRef<HTMLButtonElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<"mark" | "undo" | null>(null);
  // The live line speaks only after a switch, never on load.
  const [spoke, setSpoke] = useState(false);

  useEffect(() => {
    let stored: unknown = null;
    try {
      stored = JSON.parse(window.localStorage.getItem(key) ?? "null");
    } catch {
      stored = null;
    }
    const st = nextVisit(stored, localDay());
    try {
      window.localStorage.setItem(key, JSON.stringify(st));
    } catch {
      /* private mode: the record lives for this page only */
    }
    setStore(st);
  }, [key]);

  const visitDay = lastVisit !== undefined ? lastVisit : store?.prev ?? null;
  const vi = useMemo(() => visitIndex(data, visitDay), [data, visitDay]);
  const canSince = vi !== null;
  const picked = view ?? ownView ?? (canSince ? "since" : "today");
  const cur: VisitView = canSince ? picked : "today";
  const isSeen = seen ?? ownSeen ?? (store?.seen || defaultSeen);

  const pick = useCallback(
    (v: VisitView) => {
      if (v === "since" && !canSince) return;
      if (view === undefined) setOwnView(v);
      setSpoke(true);
      onViewChange?.(v);
    },
    [canSince, view, onViewChange],
  );
  const markSeen = (s: boolean) => {
    if (seen === undefined) setOwnSeen(s);
    onSeenChange?.(s);
    focusNext.current = s ? "undo" : "mark";
    if (store && lastVisit === undefined) {
      const next = { ...store, seen: s };
      setStore(next);
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* ignore */
      }
    }
  };
  useEffect(() => {
    const f = focusNext.current;
    if (!f) return;
    focusNext.current = null;
    (f === "undo" ? undoRef : markRef).current?.focus();
  }, [isSeen]);

  const n = data.length;
  const values = data.map((d) => d.value);
  const from = cur === "since" && vi ? vi.index : Math.max(0, n - 2);
  const fromDate = data[from]?.date.slice(0, 10) ?? "";
  const days = Math.max(0, n - 1 - from);
  const ctx: VisitContext = { view: cur, index: from, date: fromDate, days, clamped: cur === "since" && !!vi?.clamped };
  const items = n ? (typeof changes === "function" ? changes(ctx) : changes ?? []) : [];

  // Headline: a count adds up the days after the start point (today alone in the today view); a level is the newest value.
  const head = kind === "count" ? (cur === "since" ? sumAfter(values, from) : values[n - 1] ?? 0) : values[n - 1] ?? 0;
  const delta = kind === "count" ? (cur === "today" && n > 1 ? values[n - 1] - values[n - 2] : null) : movement(data, cur, cur === "since" ? from : null);
  const base = kind === "count" ? values[n - 2] ?? 0 : values[from] ?? 0;
  const caption =
    cur === "since"
      ? `${unit ? `${unit} ` : ""}since ${ctx.clamped ? `${formatDate(data[0].date)}, the earliest day here` : formatDate(fromDate)}`
      : kind === "count"
        ? `${unit ? `${unit} ` : ""}today`
        : "vs yesterday";

  // Plot.
  const w = Math.max(120, width);
  const lo = kind === "count" ? 0 : Math.min(...values);
  const hiRaw = Math.max(...values, lo + 1);
  const hi = hiRaw + (hiRaw - lo) * 0.08;
  const xAt = (i: number) => (n > 1 ? PX + (i / (n - 1)) * (w - PX * 2) : w / 2);
  const yAt = (v: number) => TOP + (1 - (v - lo) / (hi - lo || 1)) * (height - TOP - BOTTOM);
  const line = values.map((v, i) => `${i ? "L" : "M"}${xAt(i).toFixed(2)},${yAt(v).toFixed(2)}`).join("");
  const area = n > 1 ? `${line}L${xAt(n - 1).toFixed(2)},${height - BOTTOM}L${xAt(0).toFixed(2)},${height - BOTTOM}Z` : "";
  const fx = xAt(from);
  const grow = !reduce;
  const shown = onScreen || !grow;
  const dur = grow ? 0.38 : 0;
  const pillW = 168;
  const pillLeft = clampNum(fx - pillW / 2, 0, Math.max(0, w - pillW));

  const onRadioKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const next: VisitView = e.key === "Home" ? "today" : e.key === "End" ? "since" : cur === "today" ? "since" : "today";
    if (next === "since" && !canSince) return;
    pick(next);
    radios.current[next === "today" ? 0 : 1]?.focus();
  };

  const headText = format(head);
  const deltaText = delta === null ? null : `${signed(delta, format)}${base > 0 && delta !== 0 ? ` (${pctText(Math.abs(delta), base)})` : ""}`;
  const status = n ? `${headText} ${caption}${deltaText ? `, ${deltaText} ${kind === "count" ? "vs yesterday" : cur === "since" ? "since then" : ""}` : ""}`.trim() : "";
  const chartLabel = label ?? (n ? `${title ? `${title}: ` : ""}${n} days from ${formatDate(data[0].date)} to ${formatDate(data[n - 1].date)}, newest ${format(values[n - 1])}. ${cur === "since" ? `Your last visit was ${formatDate(fromDate)}.` : ""}`.trim() : "No data yet");
  const listTitle = changesTitle ?? (cur === "since" ? "Since your last visit" : "Today so far");

  return (
    <div ref={rootRef} className={cn("w-full min-w-0", className)}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          {title && <Title as={titleAs} id={titleId} className="truncate">{title}</Title>}
          {subtitle && <p className="mt-0.5 text-pretty text-[13px] leading-5 text-muted-foreground">{subtitle}</p>}
        </div>
        <div role="radiogroup" aria-label="Compare from" className="inline-flex shrink-0 rounded-full bg-secondary p-0.5">
          {(["today", "since"] as const).map((v, i) => {
            const on = cur === v;
            const off = v === "since" && !canSince;
            return (
              <button
                key={v}
                ref={(el) => { radios.current[i] = el; }}
                type="button"
                role="radio"
                aria-checked={on}
                aria-disabled={off || undefined}
                tabIndex={on ? 0 : -1}
                onClick={() => pick(v)}
                onKeyDown={onRadioKey}
                className={cn(
                  "h-8 rounded-full px-3 text-[12.5px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring touch:h-11 touch:px-4",
                  on ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                  off && "cursor-not-allowed opacity-50 hover:text-muted-foreground",
                )}
              >
                {v === "today" ? "Today" : "Since last visit"}
              </button>
            );
          })}
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <RollingNumber value={headText} tier="main" className="text-[28px] font-semibold leading-8 tracking-[-0.02em]" />
        {deltaText && (
          <span className={cn("rounded-full px-2 py-0.5 text-[12px] font-medium tabular-nums", delta! > 0 ? "bg-success/15 text-success-ink" : delta! < 0 ? "bg-destructive/10 text-destructive" : "bg-secondary text-muted-foreground")}>
            {deltaText}
          </span>
        )}
        <span className="text-[13px] text-muted-foreground">{caption}</span>
      </div>

      <div ref={seenRef} className="relative" style={{ height }}>
        {n > 1 ? (
          <svg role="img" aria-label={chartLabel} width={w} height={height} className="absolute left-0 top-0 block overflow-visible">
            <defs>
              <clipPath id={`sv-${uid}`}>
                <motion.rect y={0} height={height} initial={false} animate={{ x: fx, width: Math.max(0, w - fx + PX) }} transition={{ duration: dur, ease: EASE }} />
              </clipPath>
              <linearGradient id={`sg-${uid}`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="hsl(var(--lime))" stopOpacity="0.28" />
                <stop offset="1" stopColor="hsl(var(--lime))" stopOpacity="0.02" />
              </linearGradient>
            </defs>
            <motion.rect y={0} height={height} rx={12} fill="hsl(var(--foreground) / 0.045)" initial={false} animate={{ x: fx - PX, width: Math.max(0, w - fx + PX) }} transition={{ duration: dur, ease: EASE }} />
            <motion.path d={line} fill="none" stroke="hsl(var(--foreground) / 0.32)" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" initial={grow ? { pathLength: 0 } : false} animate={{ pathLength: shown ? 1 : 0 }} transition={{ duration: grow ? 0.9 : 0, ease: EASE }} />
            <g clipPath={`url(#sv-${uid})`}>
              <motion.path d={area} fill={`url(#sg-${uid})`} initial={grow ? { opacity: 0 } : false} animate={{ opacity: shown ? 1 : 0 }} transition={{ duration: grow ? 0.5 : 0, delay: grow ? 0.6 : 0 }} />
              <motion.path d={line} fill="none" stroke="hsl(var(--lime-ink))" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" initial={grow ? { pathLength: 0 } : false} animate={{ pathLength: shown ? 1 : 0 }} transition={{ duration: grow ? 0.9 : 0, ease: EASE }} />
            </g>
            <motion.g initial={false} animate={{ x: fx }} transition={{ duration: dur, ease: EASE }}>
              <line x1={0} x2={0} y1={TOP - 6} y2={height - BOTTOM} stroke="hsl(var(--foreground) / 0.28)" strokeDasharray="3 3" />
            </motion.g>
            <motion.circle r={4} fill="hsl(var(--card))" stroke="hsl(var(--lime-ink))" strokeWidth={2} initial={false} animate={{ cx: fx, cy: yAt(values[from] ?? 0) }} transition={{ duration: dur, ease: EASE }} />
            <circle cx={xAt(n - 1)} cy={yAt(values[n - 1])} r={3.5} fill="hsl(var(--lime-ink))" />
          </svg>
        ) : (
          <p className="pt-10 text-center text-[13px] text-muted-foreground">Not enough days to draw yet.</p>
        )}
        {n > 1 && (
          <motion.span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 flex h-6 items-center justify-center gap-1 whitespace-nowrap rounded-full bg-card px-2.5 text-[11.5px] font-medium text-foreground shadow-sm ring-1 ring-foreground/10"
            style={{ width: pillW }}
            initial={false}
            animate={{ left: pillLeft }}
            transition={{ duration: dur, ease: EASE }}
          >
            {cur === "since" ? (
              <>
                <span>You were here</span>
                <span className="text-muted-foreground">{"\u00b7"} {formatDate(fromDate)}</span>
              </>
            ) : (
              <>
                <span>Yesterday</span>
                <span className="text-muted-foreground">{"\u00b7"} {formatDate(fromDate)}</span>
              </>
            )}
          </motion.span>
        )}
      </div>
      <p className="sr-only" role="status" aria-live="polite">{spoke ? status : ""}</p>

      {items.length > 0 && (
        <div className="mt-4 border-t border-foreground/[0.08] pt-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h4 className="truncate text-[13px] font-semibold leading-5">{listTitle}</h4>
              {changesSubtitle && <p className="text-[12px] leading-4 text-muted-foreground">{changesSubtitle}</p>}
            </div>
            {!isSeen && (
              <button ref={markRef} type="button" onClick={() => markSeen(true)} className="h-8 shrink-0 rounded-full px-3 text-[12.5px] font-medium text-foreground outline-none ring-1 ring-foreground/15 transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring touch:h-11">
                Mark as seen
              </button>
            )}
          </div>
          <AnimatePresence initial={false} mode="wait">
            {isSeen ? (
              <motion.div key="seen" initial={grow ? { opacity: 0, height: 0 } : false} animate={{ opacity: 1, height: "auto" }} exit={grow ? { opacity: 0, height: 0 } : undefined} transition={{ duration: dur, ease: EASE }} className="overflow-hidden">
                <div className="mt-2 flex items-center justify-between gap-3">
                  <p role="status" className="text-[13px] text-muted-foreground">
                    All caught up. {items.length === 1 ? "1 change" : `${items.length} changes`} marked as seen.
                  </p>
                  <button ref={undoRef} type="button" onClick={() => markSeen(false)} className="h-8 shrink-0 rounded-full px-3 text-[12.5px] font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:h-11">
                    Undo
                  </button>
                </div>
              </motion.div>
            ) : (
              <motion.ul key="list" initial={grow ? { opacity: 0, height: 0 } : false} animate={{ opacity: 1, height: "auto" }} exit={grow ? { opacity: 0, height: 0 } : undefined} transition={{ duration: dur, ease: EASE }} className="mt-1 overflow-hidden">
                {items.map((c) => (
                  <li key={c.id} className="flex min-h-10 items-center gap-3 border-b border-foreground/[0.05] py-2 last:border-b-0">
                    {c.icon && <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-full bg-secondary text-foreground">{c.icon}</span>}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] leading-5 text-foreground">{c.label}</span>
                      {c.meta && <span className="block truncate text-[12px] leading-4 text-muted-foreground">{c.meta}</span>}
                    </span>
                    <span className="shrink-0 text-[13px] font-medium tabular-nums text-foreground">{c.value}</span>
                  </li>
                ))}
              </motion.ul>
            )}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}
