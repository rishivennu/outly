"use client";
import { useRef } from "react";
import { motion } from "framer-motion";
import { ease } from "@/lib/motion/tokens";
import { VIEWS, VIEW_LABEL, type CalView } from "@/lib/calendar/range";
import { cn } from "@/lib/utils";
import { useGlass } from "@/components/glass/UiStyleProvider";
import { GlassLensSlot } from "@/components/glass/lazy";

/**
 * Day / Week / Month / Upcoming / Gallery (R1558). A radio group: arrows move along it, the pill slides to the pick. R1501: with Liquid
 * Glass on, a glass lens travels instead of the pill (the flat highlight under it is the lens's colour and shape).
 */
export function ViewSwitch({ value, onChange, className }: { value: CalView; onChange: (v: CalView) => void; className?: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const glass = useGlass();
  const onKey = (e: React.KeyboardEvent) => {
    const i = VIEWS.indexOf(value);
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    const to = e.key === "Home" ? 0 : e.key === "End" ? VIEWS.length - 1 : step ? (i + step + VIEWS.length) % VIEWS.length : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(VIEWS[to]);
    refs.current[to]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Calendar view" onKeyDown={onKey} data-glass-host={glass ? "" : undefined} className={cn(glass ? "relative isolate" : "gseg", "inline-flex w-full rounded-full bg-secondary/70 p-1 hairline sm:w-auto", className)}>
      {glass && <GlassLensSlot value={value} />}
      {VIEWS.map((v, i) => {
        const on = v === value;
        return (
          <button
            key={v}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(v)}
            className={cn(
              "relative min-h-11 flex-1 rounded-full px-1.5 text-[13px] font-medium sm:text-sm transition-colors duration-200 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:flex-none sm:px-3.5",
              on ? "text-foreground" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
            )}
          >
            {on &&
              (glass ? (
                <span data-glass-highlight="" className="absolute inset-0 rounded-full bg-background shadow-sm" aria-hidden="true" />
              ) : (
                <motion.span layoutId="cal-view-pill" className="gseg-pane absolute inset-0 rounded-full bg-background shadow-sm hairline" transition={{ duration: 0.3, ease: ease("swap") }} aria-hidden="true" />
              ))}
            <span className={glass ? "relative z-20" : "relative"}>{VIEW_LABEL[v]}</span>
          </button>
        );
      })}
    </div>
  );
}
