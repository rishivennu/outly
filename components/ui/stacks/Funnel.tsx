"use client";
import { useCallback, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Tooltip, useDismissOutside, useElementWidth } from "@/components/ui/easy/lib/chart-primitives";
import { useSeen } from "@/components/dashboard/motion";
import { RollingNumber } from "@/components/dashboard/RollingNumber";
import { cn } from "@/lib/utils";
import { Title, type TitleLevel } from "./Title";
import { clampNum, funnelStats, pctText, type FunnelStage } from "./core";

export type { FunnelStage };

export interface FunnelProps {
  /** In order, widest first: Visited, Signed up, Activated, Paid. */
  stages: FunnelStage[];
  title?: string;
  /** The title's heading level (default h3) and an id for the section around it. */
  titleAs?: TitleLevel;
  titleId?: string;
  description?: ReactNode;
  /** Under the overall conversion at the top right (default "first to last"). */
  summaryLabel?: string;
  active?: number | null;
  defaultActive?: number | null;
  onActiveChange?: (i: number | null) => void;
  format?: (n: number) => string;
  /** Plot height with the value labels, in px (default 176). */
  height?: number;
  /** What is counted, for the card (default "People"; "" when the stages count different things). */
  unit?: string;
  label?: string;
  className?: string;
}

const EASE = [0.23, 1, 0.32, 1] as const;
const VAL = 24;
const NAMES = 40;
const fmtDefault = (n: number) => n.toLocaleString("en-IN");

/**
 * R1456 funnel: calm mono bars narrowing left to right with a soft flow between them, the drop-off on each flow and
 * the overall conversion at the top right. Pointing at or focusing a stage lights it in lime and opens its card.
 * Stages are a list of focusable items (roving tabIndex, arrows, Home/End, Esc); the drawing is hidden from screen
 * readers, which hear each stage's count and shares instead. Narrow cards move the drop-offs under the stage names.
 */
export function Funnel({ stages, title, titleAs, titleId, description, summaryLabel = "first to last", active, defaultActive = null, onActiveChange, format = fmtDefault, height = 176, unit = "People", label, className }: FunnelProps) {
  const reduce = useReducedMotion();
  const [rootRef, width] = useElementWidth<HTMLDivElement>(560);
  const { ref: seenRef, seen } = useSeen<HTMLDivElement>(0.2);
  const wrap = useRef<HTMLDivElement>(null);
  const items = useRef<(HTMLLIElement | null)[]>([]);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [own, setOwn] = useState<number | null>(defaultActive);
  const cur = active !== undefined ? active : own;
  const [tab, setTab] = useState(0);
  const set = useCallback(
    (i: number | null) => {
      if (active === undefined) setOwn(i);
      onActiveChange?.(i);
    },
    [active, onActiveChange],
  );
  useDismissOutside(wrap, cur !== null, useCallback(() => set(null), [set]));

  const st = useMemo(() => funnelStats(stages), [stages]);
  const n = stages.length;
  if (!n) return <p className="py-8 text-center text-[13px] text-muted-foreground">Nothing to show yet.</p>;

  const max = Math.max(1e-9, ...st.rows.map((r) => r.value));
  const ph = Math.max(64, height - VAL);
  const cw = width / n;
  const bw = clampNum(cw * 0.34, 14, 72);
  const narrow = cw < 104;
  const bx = (i: number) => i * cw + (cw - bw) / 2;
  const bh = (i: number) => Math.max(st.rows[i].value > 0 ? 3 : 1.5, (ph * st.rows[i].value) / max);
  const by = (i: number) => VAL + (ph - bh(i)) / 2;
  const flow = (i: number) => {
    const xa = bx(i) + bw;
    const xb = bx(i + 1);
    const xm = (xa + xb) / 2;
    const ta = by(i);
    const ba = ta + bh(i);
    const tb = by(i + 1);
    const bb = tb + bh(i + 1);
    return `M${xa},${ta}C${xm},${ta} ${xm},${tb} ${xb},${tb}L${xb},${bb}C${xm},${bb} ${xm},${ba} ${xa},${ba}Z`;
  };
  const first = stages[0].label;
  const name = (i: number) => {
    const r = st.rows[i];
    const parts = [`${r.label}: ${format(r.value)}${unit ? ` ${unit.toLowerCase()}` : ""}`];
    if (r.ofPrev !== null) parts.push(`${pctText(r.ofPrev, 1)} of ${stages[i - 1].label}`);
    // Step 2's share of the step before is already its share of the first step; say it once.
    if (i > 1) parts.push(`${pctText(r.ofFirst, 1)} of ${first}`);
    return parts.join(", ");
  };
  const move = (i: number) => {
    const k = clampNum(i, 0, n - 1);
    setTab(k);
    items.current[k]?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLLIElement>, i: number) => {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") move(i + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") move(i - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(n - 1);
    else if (e.key === "Escape") set(null);
    else return;
    e.preventDefault();
  };
  const grow = !reduce;
  const shown = seen || !grow;
  const a = cur !== null && cur >= 0 && cur < n ? cur : null;
  const r = a !== null ? st.rows[a] : null;
  const conv = st.conversion;

  return (
    <div ref={rootRef} className={cn("w-full min-w-0", className)}>
      {(title || description || conv !== null) && (
        <div className="mb-4 flex items-start justify-between gap-4">
          <div className="min-w-0">
            {title && <Title as={titleAs} id={titleId}>{title}</Title>}
            {description && <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">{description}</p>}
          </div>
          {conv !== null && (
            <div className="shrink-0 text-right">
              <RollingNumber value={pctText(conv, 1)} tier="pct" className="block text-[22px] font-semibold leading-7 tracking-[-0.02em]" />
              <p className="text-[12px] leading-4 text-muted-foreground">{summaryLabel}</p>
            </div>
          )}
        </div>
      )}
      <div ref={(el) => { wrap.current = el; seenRef.current = el; }} className="relative" style={{ height: height + NAMES }}>
        <svg width={width} height={height} aria-hidden="true" className="absolute left-0 top-0 block overflow-visible">
          <defs>
            <linearGradient id={`fl-${uid}`} x1="0" x2="1" y1="0" y2="0">
              <stop offset="0" stopColor="hsl(var(--foreground))" stopOpacity="0.08" />
              <stop offset="1" stopColor="hsl(var(--foreground))" stopOpacity="0.035" />
            </linearGradient>
            <linearGradient id={`fa-${uid}`} x1="0" x2="1" y1="0" y2="0">
              <stop offset="0" stopColor="hsl(var(--lime))" stopOpacity="0.34" />
              <stop offset="1" stopColor="hsl(var(--lime))" stopOpacity="0.12" />
            </linearGradient>
          </defs>
          {stages.slice(0, -1).map((_, i) => (
            <motion.path
              key={`f${i}`}
              d={flow(i)}
              fill={a === i || a === i + 1 ? `url(#fa-${uid})` : `url(#fl-${uid})`}
              initial={grow ? { opacity: 0 } : false}
              animate={{ opacity: shown ? 1 : 0 }}
              transition={{ duration: 0.5, ease: EASE, delay: grow ? 0.3 + i * 0.08 : 0 }}
            />
          ))}
          {stages.map((_, i) => (
            <motion.rect
              key={`b${i}`}
              x={bx(i)}
              y={by(i)}
              width={bw}
              height={bh(i)}
              rx={Math.min(8, bw / 3)}
              fill={a === i ? "hsl(var(--lime))" : "hsl(var(--foreground) / 0.16)"}
              stroke={a === i ? "hsl(var(--lime-ink))" : "none"}
              strokeWidth={1}
              style={{ transformBox: "fill-box", transformOrigin: "50% 50%", transition: "fill .18s" }}
              initial={grow ? { scaleY: 0 } : false}
              animate={{ scaleY: shown ? 1 : 0 }}
              transition={{ duration: 0.6, ease: EASE, delay: grow ? i * 0.08 : 0 }}
            />
          ))}
        </svg>

        {/* Values above the bars and the drop-off on each flow. Visual only; each stage's label says the same. */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0" style={{ height }}>
          {st.rows.map((row, i) => (
            <span key={`v${i}`} className={cn("absolute top-0 -translate-x-1/2 whitespace-nowrap text-[12.5px] leading-5 tabular-nums transition-colors", a === i ? "font-semibold text-foreground" : "text-foreground/80")} style={{ left: bx(i) + bw / 2 }}>
              {format(row.value)}
            </span>
          ))}
          {!narrow &&
            st.rows.slice(0, -1).map((row, i) => (
              <span key={`d${i}`} className={cn("absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-full bg-card px-2 py-0.5 text-[11.5px] font-medium tabular-nums ring-1 ring-foreground/10", a === i ? "text-foreground" : "text-muted-foreground")} style={{ left: (bx(i) + bw + bx(i + 1)) / 2, top: VAL + ph / 2 }}>
                {row.dropNext && row.dropNext > 0 ? `\u2212${pctText(row.dropNext, 1)}` : "0%"}
              </span>
            ))}
        </div>

        <ol aria-label={label ?? title ?? "Funnel"} className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
          {st.rows.map((row, i) => (
            <li
              key={`s${i}`}
              ref={(el) => { items.current[i] = el; }}
              tabIndex={i === tab ? 0 : -1}
              aria-label={name(i)}
              onFocus={() => { setTab(i); set(i); }}
              onBlur={(e) => { if (!wrap.current?.contains(e.relatedTarget as Node)) set(null); }}
              onKeyDown={(e) => onKey(e, i)}
              onPointerEnter={() => set(i)}
              onPointerDown={() => set(i)}
              onPointerLeave={(e) => { if (e.pointerType === "mouse") set(null); }}
              className="flex min-w-0 cursor-default flex-col justify-end rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span aria-hidden="true" className={cn("line-clamp-2 px-1 text-center text-[12.5px] leading-4 transition-colors", a === i ? "font-semibold text-foreground" : "text-muted-foreground")} style={{ minHeight: NAMES - 8, marginBottom: 4 }}>
                {row.label}
              </span>
            </li>
          ))}
        </ol>

        <Tooltip pos={a === null ? null : { x: bx(a) + bw / 2, y: by(a) }} boundsWidth={width}>
          {r && a !== null && (
            <>
              <p className="mb-1 font-semibold text-foreground">{r.label}</p>
              <p className="flex justify-between gap-4">
                <span className="text-muted-foreground">{unit || "Count"}</span>
                <span className="tabular-nums text-foreground">{format(r.value)}</span>
              </p>
              {r.ofPrev !== null && (
                <p className="flex justify-between gap-4">
                  <span className="text-muted-foreground">Of {stages[a - 1].label}</span>
                  <span className="tabular-nums text-foreground">{pctText(r.ofPrev, 1)}</span>
                </p>
              )}
              {a > 0 && (
                <p className="flex justify-between gap-4">
                  <span className="text-muted-foreground">Of {first}</span>
                  <span className="tabular-nums text-foreground">{pctText(r.ofFirst, 1)}</span>
                </p>
              )}
              {r.lost !== null && (
                <p className="mt-1.5 flex justify-between gap-4 border-t border-foreground/[0.08] pt-1.5">
                  <span className="text-muted-foreground">Lost before next</span>
                  <span className="tabular-nums text-foreground">{format(r.lost)}</span>
                </p>
              )}
            </>
          )}
        </Tooltip>
      </div>
      {narrow && n > 1 && (
        <div aria-hidden="true" className="relative mt-1 h-6">
          {st.rows.slice(0, -1).map((row, i) => (
            <span key={`n${i}`} className="absolute top-0 -translate-x-1/2 whitespace-nowrap rounded-full bg-secondary/70 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground" style={{ left: (i + 1) * cw }}>
              {row.dropNext && row.dropNext > 0 ? `\u2212${pctText(row.dropNext, 1)}` : "0%"}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
