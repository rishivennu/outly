"use client";
import { useCallback, useId, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Tooltip, useDismissOutside, useElementWidth } from "@/components/ui/easy/lib/chart-primitives";
import { useSeen } from "@/components/dashboard/motion";
import { RollingNumber } from "@/components/dashboard/RollingNumber";
import { cn } from "@/lib/utils";
import { Title, type TitleLevel } from "./Title";
import { pctText, sameItem, sankeyLayout, sankeyOrder, type SankeyItem, type SankeyLink, type SankeyNode } from "./core";

export type { SankeyItem, SankeyLink, SankeyNode };

export interface SankeyProps {
  nodes: SankeyNode[];
  links: SankeyLink[];
  /** Node ids along the lime path, e.g. ["instagram", "connected", "paying"]; named in a legend line under the chart. */
  highlight?: string[];
  active?: SankeyItem | null;
  defaultActive?: SankeyItem | null;
  onActiveChange?: (a: SankeyItem | null) => void;
  title?: string;
  /** The title's heading level (default h3) and an id for the section around it. */
  titleAs?: TitleLevel;
  titleId?: string;
  description?: ReactNode;
  /** Under the first column's total at the top right; shares on the card read "39% of {totalLabel}". */
  totalLabel?: string;
  format?: (n: number) => string;
  height?: number;
  label?: string;
  className?: string;
}

const EASE = [0.23, 1, 0.32, 1] as const;
const BAR = 4;
const fmtDefault = (n: number) => n.toLocaleString("en-IN");
const focusVisible = (el: Element) => {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
};

/**
 * R1456 flow chart: sources on the left, outcomes on the right, calm mono ribbons between thin bars and one path in
 * lime. Point at a ribbon or a bar and what it touches lights while the rest dims, with a card of its value and share.
 * Keyboard order follows the flow (a column's bars, then the ribbons leaving it); arrows, Home/End and Esc move and
 * clear. The SVG is a labelled group of focusable list items, and the focused item is read out in a live region.
 */
export function Sankey({ nodes, links, highlight = [], active, defaultActive = null, onActiveChange, title, titleAs, titleId, description, totalLabel = "total", format = fmtDefault, height = 240, label, className }: SankeyProps) {
  const reduce = useReducedMotion();
  const [rootRef, width] = useElementWidth<HTMLDivElement>(560);
  const { ref: seenRef, seen } = useSeen<HTMLDivElement>(0.2);
  const wrap = useRef<HTMLDivElement>(null);
  const els = useRef(new Map<string, SVGGElement | null>());
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [own, setOwn] = useState<SankeyItem | null>(defaultActive);
  const cur = active !== undefined ? active : own;
  const [tab, setTab] = useState(0);
  // The ring shows only for keyboard focus, never for the first item at rest or after a click.
  const [ring, setRing] = useState(false);
  const set = useCallback(
    (a: SankeyItem | null) => {
      if (active === undefined) setOwn(a);
      onActiveChange?.(a);
    },
    [active, onActiveChange],
  );
  useDismissOutside(wrap, cur !== null, useCallback(() => set(null), [set]));

  const lay = useMemo(() => sankeyLayout(nodes, links, Math.max(120, width), height, { bar: BAR, gap: 12 }), [nodes, links, width, height]);
  const order = useMemo(() => sankeyOrder(lay.nodes, lay.links), [lay]);
  const byId = useMemo(() => new Map(lay.nodes.map((n) => [n.id, n])), [lay]);
  const lit = useMemo(() => {
    const pairs = new Set<string>();
    for (let i = 0; i < highlight.length - 1; i++) pairs.add(`${highlight[i]}>${highlight[i + 1]}`);
    return { nodes: new Set(highlight), pairs };
  }, [highlight]);

  if (!lay.nodes.length) return <p className="py-8 text-center text-[13px] text-muted-foreground">Nothing to show yet.</p>;

  const key = (it: SankeyItem) => (it.type === "node" ? `n:${it.id}` : `l:${it.source}>${it.target}`);
  const touches = (it: SankeyItem) => {
    if (!cur) return true;
    if (cur.type === "node") return it.type === "node" ? it.id === cur.id : it.source === cur.id || it.target === cur.id;
    return it.type === "node" ? it.id === cur.source || it.id === cur.target : sameItem(it, cur);
  };
  const nameOf = (id: string) => byId.get(id)?.label ?? id;
  const showValues = width >= 520;
  const total = lay.total;
  const describe = (it: SankeyItem) => {
    if (it.type === "node") {
      const n = byId.get(it.id)!;
      return `${n.label}: ${format(n.value)}, ${pctText(n.value, total)} of ${totalLabel}`;
    }
    const l = lay.links.find((x) => x.source === it.source && x.target === it.target)!;
    const s = byId.get(l.source)!;
    return `${s.label} to ${nameOf(l.target)}: ${format(l.value)}, ${pctText(l.value, s.outValue)} of ${s.label}`;
  };
  const move = (i: number) => {
    const k = Math.max(0, Math.min(order.length - 1, i));
    setTab(k);
    els.current.get(key(order[k]))?.focus();
  };
  const onKey = (e: KeyboardEvent<SVGGElement>, i: number) => {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") move(i + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") move(i - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(order.length - 1);
    else if (e.key === "Escape") set(null);
    else return;
    e.preventDefault();
  };
  const handlers = (it: SankeyItem, i: number) => ({
    ref: (el: SVGGElement | null) => { els.current.set(key(it), el); },
    role: "listitem",
    tabIndex: i === tab ? 0 : -1,
    "aria-label": describe(it),
    onFocus: (e: FocusEvent<SVGGElement>) => { setTab(i); set(it); setRing(focusVisible(e.currentTarget)); },
    onBlur: (e: FocusEvent<SVGGElement>) => { if (!wrap.current?.contains(e.relatedTarget as Node)) { set(null); setRing(false); } },
    onKeyDown: (e: KeyboardEvent<SVGGElement>) => onKey(e, i),
    onPointerEnter: () => set(it),
    onPointerDown: () => set(it),
    onPointerLeave: (e: PointerEvent<SVGGElement>) => { if (e.pointerType === "mouse") set(null); },
    style: { outline: "none", cursor: "default" },
  });

  const grow = !reduce;
  const shown = seen || !grow;
  const anchor = (() => {
    if (!cur) return null;
    if (cur.type === "node") {
      const n = byId.get(cur.id);
      return n ? { x: n.x + BAR / 2, y: n.y } : null;
    }
    const l = lay.links.find((x) => x.source === cur.source && x.target === cur.target);
    if (!l) return null;
    const s = byId.get(l.source)!;
    const t = byId.get(l.target)!;
    return { x: (s.x + BAR + t.x) / 2, y: (l.sy + l.ty) / 2 };
  })();
  const card = (() => {
    if (!cur) return null;
    if (cur.type === "node") {
      const n = byId.get(cur.id);
      if (!n) return null;
      return { title: n.label, rows: [["Value", format(n.value)], [`Of ${totalLabel}`, pctText(n.value, total)]] };
    }
    const l = lay.links.find((x) => x.source === cur.source && x.target === cur.target);
    if (!l) return null;
    const s = byId.get(l.source)!;
    return { title: `${s.label} to ${nameOf(l.target)}`, rows: [["Value", format(l.value)], [`Of ${s.label}`, pctText(l.value, s.outValue)], [`Of ${totalLabel}`, pctText(l.value, total)]] };
  })();
  const focused = ring ? order[tab] ?? null : null;
  const legend = highlight.filter((id) => byId.has(id));
  const summary = `${title ? `${title}. ` : ""}${lay.nodes.map((n) => `${n.label} ${format(n.value)}`).join(", ")}. Use the arrow keys to read each step and flow.`;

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
        <svg role="group" aria-label={label ?? summary} width={width} height={height} className="absolute left-0 top-0 block overflow-visible">
          <defs>
            <linearGradient id={`sa-${uid}`} x1="0" x2="1" y1="0" y2="0">
              <stop offset="0" stopColor="hsl(var(--lime))" stopOpacity="0.5" />
              <stop offset="1" stopColor="hsl(var(--lime))" stopOpacity="0.26" />
            </linearGradient>
            <clipPath id={`sr-${uid}`}>
              <motion.rect x={-8} y={-8} height={height + 16} initial={grow ? { width: 0 } : false} animate={{ width: shown ? width + 16 : 0 }} transition={{ duration: grow ? 0.9 : 0, ease: EASE, delay: grow ? 0.15 : 0 }} />
            </clipPath>
          </defs>
          <g role="list" aria-label={title ?? label ?? "Flows"}>
            <g clipPath={`url(#sr-${uid})`}>
              {lay.links.map((l) => {
                const it: SankeyItem = { type: "link", source: l.source, target: l.target };
                const i = order.findIndex((o) => sameItem(o, it));
                const on = touches(it);
                const accent = lit.pairs.has(`${l.source}>${l.target}`);
                const fill = cur ? (on ? (accent || cur.type === "link" ? `url(#sa-${uid})` : "hsl(var(--lime) / 0.3)") : accent ? "hsl(var(--lime) / 0.1)" : "hsl(var(--foreground) / 0.04)") : accent ? `url(#sa-${uid})` : "hsl(var(--foreground) / 0.09)";
                return (
                  <g key={key(it)} {...handlers(it, i)}>
                    <path d={l.path} fill={fill} style={{ transition: "fill .18s" }} />
                    {focused && sameItem(focused, it) && <path d={l.path} fill="none" stroke="hsl(var(--ring))" strokeWidth={1.5} className="sk-ring" />}
                  </g>
                );
              })}
            </g>
            {lay.nodes.map((n) => {
              const it: SankeyItem = { type: "node", id: n.id };
              const i = order.findIndex((o) => sameItem(o, it));
              const on = touches(it);
              const last = n.col === lay.columns - 1 && lay.columns > 1;
              const tx = last ? n.x - 6 : n.x + BAR + 6;
              const accent = lit.nodes.has(n.id);
              const barFill = accent || (cur?.type === "node" && cur.id === n.id) ? "hsl(var(--lime-ink))" : "hsl(var(--foreground) / 0.42)";
              return (
                <g key={key(it)} {...handlers(it, i)} opacity={on ? 1 : 0.45} style={{ outline: "none", cursor: "default", transition: "opacity .18s" }}>
                  <rect x={last ? n.x - 110 : n.x - 4} y={n.y} width={114} height={Math.max(12, n.h)} fill="transparent" />
                  <motion.rect x={n.x} y={n.y} width={BAR} height={Math.max(1, n.h)} rx={2} fill={barFill} style={{ transformBox: "fill-box", transformOrigin: "50% 50%", transition: "fill .18s" }} initial={grow ? { scaleY: 0 } : false} animate={{ scaleY: shown ? 1 : 0 }} transition={{ duration: 0.6, ease: EASE, delay: grow ? n.col * 0.15 : 0 }} />
                  <motion.g initial={grow ? { opacity: 0 } : false} animate={{ opacity: shown ? 1 : 0 }} transition={{ duration: 0.4, delay: grow ? 0.5 + n.col * 0.12 : 0 }} aria-hidden="true">
                    <text x={tx} y={n.y + n.h / 2} dominantBaseline="central" textAnchor={last ? "end" : "start"} className="text-[12px] font-medium" fill="hsl(var(--foreground))" stroke="hsl(var(--card))" strokeOpacity={0.8} strokeWidth={3} strokeLinejoin="round" paintOrder="stroke">
                      {n.label}
                      {showValues && <tspan dx={6} fill="hsl(var(--muted-foreground))" className="font-normal tabular-nums">{format(n.value)}</tspan>}
                    </text>
                  </motion.g>
                  {focused && sameItem(focused, it) && <rect x={n.x - 3} y={n.y - 3} width={BAR + 6} height={Math.max(1, n.h) + 6} rx={4} fill="none" stroke="hsl(var(--ring))" strokeWidth={1.5} className="sk-ring" />}
                </g>
              );
            })}
          </g>
        </svg>
        <Tooltip pos={anchor} boundsWidth={width}>
          {card && (
            <>
              <p className="mb-1 font-semibold text-foreground">{card.title}</p>
              {card.rows.map(([k, v]) => (
                <p key={k} className="flex justify-between gap-4">
                  <span className="text-muted-foreground">{k}</span>
                  <span className="tabular-nums text-foreground">{v}</span>
                </p>
              ))}
            </>
          )}
        </Tooltip>
      </div>
      {legend.length > 1 && (
        <p className="mt-3 flex items-center gap-2 text-[12.5px] text-muted-foreground">
          <span aria-hidden="true" className="h-2 w-5 shrink-0 rounded-full" style={{ background: "linear-gradient(90deg, hsl(var(--lime) / .7), hsl(var(--lime) / .35))" }} />
          <span className="min-w-0">{legend.map(nameOf).join(" to ")}</span>
        </p>
      )}
      <p className="sr-only" role="status" aria-live="polite">{cur ? describe(cur) : ""}</p>
    </div>
  );
}
