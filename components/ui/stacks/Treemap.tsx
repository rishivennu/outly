"use client";
import { useCallback, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Tooltip, useDismissOutside, useElementWidth } from "@/components/ui/easy/lib/chart-primitives";
import { useSeen } from "@/components/dashboard/motion";
import { RollingNumber } from "@/components/dashboard/RollingNumber";
import { cn } from "@/lib/utils";
import { Title, type TitleLevel } from "./Title";
import { pctText, treemapLayout, type Tile, type TreeDatum } from "./core";

export type { TreeDatum };

export interface TreemapProps {
  /** Top-level items, each with optional children (one level deep). A parent's value is the sum of its children. */
  data: TreeDatum[];
  title?: string;
  /** The title's heading level (default h3) and an id for the section around it. */
  titleAs?: TitleLevel;
  titleId?: string;
  description?: ReactNode;
  /** Under the total at the top right (default "total"). Shares read "34% of {totalLabel}". */
  totalLabel?: string;
  /** Short form on the tiles, e.g. "12.4K" or "$1.2K". */
  format?: (n: number) => string;
  /** Full form on the card and for screen readers (defaults to `format`). */
  formatDetail?: (n: number) => string;
  /** Shown at the foot of the card, e.g. "Last 30 days". */
  period?: string;
  /** What a tile counts, on the card (default "Value"). */
  valueLabel?: string;
  height?: number;
  label?: string;
  className?: string;
}

const EASE = [0.23, 1, 0.32, 1] as const;
const GAP = 3;
const HEADER = 26;
const fmtDefault = (n: number) => n.toLocaleString("en-IN");
// Lime strength per rank, biggest first; children of a frame step down from their parent's.
const TONES = [100, 74, 56, 42, 32, 24, 19, 15];
const tone = (t: Tile) => Math.max(12, (TONES[Math.min(t.rank, TONES.length - 1)] ?? 15) - (t.parent ? t.sub * 9 : 0));
const fill = (pct: number) => `color-mix(in srgb, hsl(var(--lime)) ${pct}%, hsl(var(--card)))`;
// From about half strength the tile is light in both themes, so it takes the dark ink; below that the theme's text.
const ink = (pct: number) => (pct >= 48 ? "hsl(var(--lime-foreground))" : "hsl(var(--foreground))");
const focusVisible = (el: Element) => {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
};

/**
 * R1456 treemap: each tile's area is its share of the whole, biggest top left, in calm steps of lime. An item with
 * children becomes a frame with its name and total in a header strip and its children inside. Tiles too small for a
 * label stay blank and still open their card on hover, tap or focus. Tiles are a flat list in size order (a frame,
 * then its children) with roving tabIndex, arrows, Home/End and Esc; each one names its value and shares.
 */
export function Treemap({ data, title, titleAs, titleId, description, totalLabel = "total", format = fmtDefault, formatDetail, period, valueLabel = "Value", height = 360, label, className }: TreemapProps) {
  const detail = formatDetail ?? format;
  const reduce = useReducedMotion();
  const [rootRef, width] = useElementWidth<HTMLDivElement>(560);
  const { ref: seenRef, seen } = useSeen<HTMLDivElement>(0.2);
  const wrap = useRef<HTMLDivElement>(null);
  const els = useRef(new Map<string, HTMLLIElement | null>());
  const [cur, setCur] = useState<string | null>(null);
  const [tab, setTab] = useState(0);
  const [ring, setRing] = useState(false);
  useDismissOutside(wrap, cur !== null, useCallback(() => setCur(null), []));

  const lay = useMemo(() => treemapLayout(data, Math.max(80, width), height, { gap: GAP, header: HEADER }), [data, width, height]);
  const order = useMemo(() => [...lay.tiles].sort((a, b) => a.rank - b.rank || (a.parent ? 1 : 0) - (b.parent ? 1 : 0) || a.sub - b.sub), [lay]);
  const frames = useMemo(() => new Map(lay.tiles.filter((t) => !t.parent).map((t) => [t.label, t])), [lay]);

  if (!order.length) return <p className="py-8 text-center text-[13px] text-muted-foreground">Nothing to show yet.</p>;

  const total = lay.total;
  const describe = (t: Tile) => {
    const parts = [`${t.parent ? `${t.parent}, ${t.label}` : t.label}: ${detail(t.value)}`, `${pctText(t.value, total)} of ${totalLabel}`];
    const p = t.parent ? frames.get(t.parent) : null;
    if (p) parts.push(`${pctText(t.value, p.value)} of ${p.label}`);
    if (!t.leaf) parts.push(`${lay.tiles.filter((c) => c.parent === t.label).length} parts`);
    return parts.join(", ");
  };
  const move = (i: number) => {
    const k = Math.max(0, Math.min(order.length - 1, i));
    setTab(k);
    els.current.get(order[k].key)?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLLIElement>, i: number) => {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") move(i + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") move(i - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(order.length - 1);
    else if (e.key === "Escape") setCur(null);
    else return;
    e.preventDefault();
  };
  const grow = !reduce;
  const shown = seen || !grow;
  const a = cur ? lay.tiles.find((t) => t.key === cur) ?? null : null;
  const ap = a?.parent ? frames.get(a.parent) ?? null : null;
  const top = [...frames.values()].sort((x, y) => x.rank - y.rank);
  const summary = `${title ? `${title}. ` : ""}${top.map((t) => `${t.label} ${pctText(t.value, total)}`).join(", ")}. Use the arrow keys to read each tile.`;

  return (
    <div ref={rootRef} className={cn("w-full min-w-0", className)}>
      {(title || description) && (
        <div className="mb-4 flex items-start justify-between gap-4">
          <div className="min-w-0">
            {title && <Title as={titleAs} id={titleId} className="truncate">{title}</Title>}
            {description && <p className="mt-0.5 text-pretty text-[13px] leading-5 text-muted-foreground">{description}</p>}
          </div>
          <div className="shrink-0 text-right">
            <RollingNumber value={format(total)} className="block text-[22px] font-semibold leading-7 tracking-[-0.02em]" />
            <p className="text-[12px] leading-4 text-muted-foreground">{totalLabel}</p>
          </div>
        </div>
      )}
      <div ref={(el) => { wrap.current = el; seenRef.current = el; }} className="relative" style={{ height }}>
        <ul aria-label={label ?? summary} className="absolute inset-0">
          {order.map((t, i) => {
            const frame = !t.leaf;
            const pct = frame ? 9 : tone(t);
            const color = ink(pct);
            const on = cur === t.key;
            const dim = cur !== null && !on && !(a && !a.parent && t.parent === a.label) && !(ap && t.key === ap.key);
            const big = t.rect.w >= 60 && t.rect.h >= 40;
            const showValue = t.rect.h >= 56 && t.rect.w >= 60;
            return (
              <motion.li
                key={t.key}
                ref={(el: HTMLLIElement | null) => { els.current.set(t.key, el); }}
                tabIndex={i === tab ? 0 : -1}
                aria-label={describe(t)}
                onFocus={(e: FocusEvent<HTMLLIElement>) => { setTab(i); setCur(t.key); setRing(focusVisible(e.currentTarget)); }}
                onBlur={(e: FocusEvent<HTMLLIElement>) => { if (!wrap.current?.contains(e.relatedTarget as Node)) { setCur(null); setRing(false); } }}
                onKeyDown={(e: KeyboardEvent<HTMLLIElement>) => onKey(e, i)}
                onPointerEnter={() => setCur(t.key)}
                onPointerDown={() => setCur(t.key)}
                onPointerLeave={(e) => { if (e.pointerType === "mouse") setCur((c) => (c === t.key ? null : c)); }}
                className={cn("absolute overflow-hidden rounded-[10px] outline-none", on && ring ? "ring-2 ring-ring" : frame && "ring-1 ring-inset ring-foreground/[0.06]")}
                style={{ left: t.rect.x, top: t.rect.y, width: t.rect.w, height: t.rect.h, background: fill(pct), color, zIndex: frame ? 0 : 1, filter: dim ? "opacity(0.55)" : "none", transition: "filter .18s" }}
                initial={grow ? { opacity: 0, scale: 0.97 } : false}
                animate={{ opacity: shown ? 1 : 0, scale: shown ? 1 : 0.97 }}
                transition={{ duration: grow ? 0.45 : 0, ease: EASE, delay: grow ? Math.min(i, 10) * 0.04 : 0 }}
              >
                {frame ? (
                  <span aria-hidden="true" className="flex items-baseline justify-between gap-2 px-2.5 text-[12.5px] leading-[26px]">
                    <span className="min-w-0 truncate font-semibold">{t.label}</span>
                    {t.rect.w >= 120 && <span className="shrink-0 tabular-nums">{format(t.value)}</span>}
                  </span>
                ) : (
                  big && (
                    <span aria-hidden="true" className="flex h-full flex-col p-2.5">
                      <span className={cn("truncate text-[12.5px] leading-4", on || t.rank === 0 ? "font-semibold" : "font-medium")}>{t.label}</span>
                      {showValue && <span className="mt-0.5 truncate text-[12px] leading-4 tabular-nums">{format(t.value)}</span>}
                    </span>
                  )
                )}
                {on && !ring && <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[10px] ring-1 ring-inset ring-foreground/30" />}
              </motion.li>
            );
          })}
        </ul>
        <Tooltip pos={a ? { x: a.rect.x + a.rect.w / 2, y: a.rect.y + (a.leaf ? Math.min(14, a.rect.h / 2) : 6) } : null} boundsWidth={width}>
          {a && (
            <>
              <p className="mb-1 font-semibold text-foreground">{a.parent ? `${a.parent} \u00b7 ${a.label}` : a.label}</p>
              <p className="flex justify-between gap-4">
                <span className="text-muted-foreground">{valueLabel}</span>
                <span className="tabular-nums text-foreground">{detail(a.value)}</span>
              </p>
              <p className="flex justify-between gap-4">
                <span className="text-muted-foreground">Of {totalLabel}</span>
                <span className="tabular-nums text-foreground">{pctText(a.value, total)}</span>
              </p>
              {ap && (
                <p className="flex justify-between gap-4">
                  <span className="text-muted-foreground">Of {ap.label}</span>
                  <span className="tabular-nums text-foreground">{pctText(a.value, ap.value)}</span>
                </p>
              )}
              {period && <p className="mt-1.5 border-t border-foreground/[0.08] pt-1.5 text-muted-foreground">{period}</p>}
            </>
          )}
        </Tooltip>
      </div>
    </div>
  );
}

