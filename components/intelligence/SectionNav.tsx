"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { scrollPageTo } from "@/lib/motion/smooth";
import { reduced } from "@/lib/motion/prefs";
import { cn } from "@/lib/utils";
import { SECTIONS, rovingIndex, type TabKey } from "./hub-core";

/**
 * R1553: the sticky strip of this page's sections. R1618 (user, 12-29): the five sections are tabs, one panel on
 * screen at a time, so the page reads as a dashboard instead of one long scroll. They are real tabs: role="tab" with
 * aria-selected and aria-controls, arrow keys, Home and End, and only the picked tab in the tab order. The filled
 * pill glides to the picked tab (transform and width on the tab curve; none with reduced motion). Picking a tab while
 * the strip is stuck brings the new panel's top back under it, so a panel never opens half way down.
 * R1625: the tabs share the width of the strip, and from 640px up it is 44px tall like the profiles bar.
 * `ready`: the panels exist (a first read that failed on the server mounts them later), so the tabs point at them then.
 */
const TAB =
  "relative z-[1] inline-flex min-h-11 shrink-0 grow items-center justify-center whitespace-nowrap rounded-full px-4 text-sm font-medium before:absolute before:inset-x-0 before:-inset-y-1 sm:h-9 sm:min-h-0 sm:max-md:px-2 sm:max-md:text-[13px] transition-colors duration-menu motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

export function SectionNav({ tab, onTab, ready }: { tab: TabKey; onTab: (t: TabKey) => void; ready: boolean }) {
  const strip = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);

  useLayoutEffect(() => {
    const s = strip.current;
    const el = s?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!s || !el) return;
    const measure = () => setPill({ x: el.offsetLeft, w: el.offsetWidth });
    measure();
    // On a phone the strip scrolls sideways: the picked tab is kept inside it.
    const behavior: ScrollBehavior = reduced() ? "auto" : "smooth";
    const left = el.offsetLeft - 12;
    const right = el.offsetLeft + el.offsetWidth + 12 - s.clientWidth;
    if (left < s.scrollLeft) s.scrollTo({ left, behavior });
    else if (right > s.scrollLeft) s.scrollTo({ left: right, behavior });
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    // Every tab, not only the picked one: an earlier tab that changes width (a font swap) moves the picked one.
    s.querySelectorAll<HTMLElement>('[role="tab"]').forEach((t) => ro.observe(t));
    ro.observe(s);
    return () => ro.disconnect();
  }, [tab]);

  const pick = (t: TabKey) => {
    if (t !== tab) onTab(t);
    const a = anchor.current;
    if (!a) return;
    const top = a.getBoundingClientRect().top;
    // Scrolled past the strip's own place: the new panel starts at its top, under the strip.
    if (top < 0) scrollPageTo(Math.max(0, top + window.scrollY - 72), reduced());
  };

  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") return;
    const next = rovingIndex(e.key, SECTIONS.findIndex((s) => s.tab === tab), SECTIONS.length);
    if (next === null) return;
    e.preventDefault();
    pick(SECTIONS[next].tab);
    document.getElementById(`${SECTIONS[next].id}-tab`)?.focus();
  };

  return (
    <>
      <div ref={anchor} aria-hidden="true" />
      <div className="sticky top-[calc(52px+var(--sa-t,0px)+0.5rem)] z-20 mt-5 min-w-0 pwa:top-[max(0.5rem,var(--sa-t,0px))] lg:top-3">
        <div ref={strip} role="tablist" aria-label="Intelligence sections" onKeyDown={onKey} className="glass scrollbar-none relative flex min-w-0 max-w-full gap-1 overflow-x-auto rounded-full p-1 hairline sm:h-11 sm:items-center">
          {pill && (
            <span
              aria-hidden="true"
              className="absolute bottom-1 left-0 top-1 rounded-full bg-background shadow-sm transition-[transform,width] duration-nav ease-swap motion-reduce:transition-none"
              style={{ transform: `translateX(${pill.x}px)`, width: pill.w }}
            />
          )}
          {SECTIONS.map((s) => {
            const on = s.tab === tab;
            return (
              <button
                key={s.id}
                id={`${s.id}-tab`}
                type="button"
                role="tab"
                aria-selected={on}
                aria-controls={ready ? s.id : undefined}
                tabIndex={on ? 0 : -1}
                onClick={() => pick(s.tab)}
                className={cn(TAB, on ? cn("text-foreground", !pill && "bg-background shadow-sm") : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground")}
              >
                {s.label}
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
