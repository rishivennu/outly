"use client";
import { useEffect, useState } from "react";
import { scrollPageTo } from "@/lib/motion/smooth";
import { cn } from "@/lib/utils";
import { SECTIONS, sectionHref } from "./hub-core";

/**
 * R1553: the sticky strip of this page's sections. Each link keeps the page's query (scope and window), so a copied
 * link or a reload opens the same read. The section being read is marked with aria-current and a filled pill.
 * `ready`: the sections exist (a first read that failed on the server mounts them later), so they are watched then.
 */
export function SectionNav({ search, ready }: { search: string; ready: boolean }) {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    if (!ready) return;
    const els = SECTIONS.map((s) => document.getElementById(s.id)).filter((el): el is HTMLElement => !!el);
    if (!els.length || typeof IntersectionObserver === "undefined") return;
    const on = new Set<string>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) on.add(e.target.id);
          else on.delete(e.target.id);
        }
        setActive(SECTIONS.find((s) => on.has(s.id))?.id ?? null);
      },
      { rootMargin: "-30% 0px -60% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [ready]);

  const go = (id: string) => (e: React.MouseEvent<HTMLAnchorElement>) => {
    const el = document.getElementById(id);
    if (!el || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scrollPageTo(Math.max(0, el.getBoundingClientRect().top + window.scrollY - 96), reduce);
    window.history.replaceState(window.history.state, "", sectionHref(search, id));
    setActive(id);
    el.focus({ preventScroll: true });
  };

  return (
    <nav aria-label="Intelligence sections" className="sticky top-[calc(52px+var(--sa-t,0px)+0.5rem)] z-20 mt-5 min-w-0 pwa:top-[max(0.5rem,var(--sa-t,0px))] lg:top-3">
      <div className="glass scrollbar-none flex min-w-0 max-w-full gap-1 overflow-x-auto rounded-full p-1 hairline">
        {SECTIONS.map((s) => (
          <a
            key={s.id}
            href={sectionHref(search, s.id)}
            onClick={go(s.id)}
            aria-current={active === s.id ? "location" : undefined}
            className={cn(
              "inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-full px-4 text-sm font-medium transition-colors duration-menu motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
              active === s.id ? "bg-background text-foreground shadow-sm" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
            )}
          >
            {s.label}
          </a>
        ))}
      </div>
    </nav>
  );
}
