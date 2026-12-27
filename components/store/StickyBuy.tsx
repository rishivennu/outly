"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

/*
 * R1594 the phone's price bar: price and Buy Now pinned to the bottom edge (above the home indicator), out of the
 * way while the purchase box itself is on screen. Phones only; a wide screen has the hero's button and the box.
 */
export function StickyBuy({ price, was, title }: { price: string; was: string | null; title: string }) {
  const [hide, setHide] = useState(true);
  useEffect(() => {
    const box = document.getElementById("buy");
    const hero = document.getElementById("hero-buy");
    if (!box || typeof IntersectionObserver === "undefined") {
      setHide(false);
      return;
    }
    const seen = new Map<Element, boolean>();
    const io = new IntersectionObserver((list) => {
      for (const e of list) seen.set(e.target, e.isIntersecting);
      setHide([...seen.values()].some(Boolean));
    });
    io.observe(box);
    if (hero) io.observe(hero);
    return () => io.disconnect();
  }, []);

  return (
    <div
      aria-hidden={hide || undefined}
      className={cn(
        "fixed inset-x-0 bottom-0 z-40 border-t border-foreground/10 bg-background/90 px-4 pb-[calc(0.75rem+var(--sa-b))] pt-3 backdrop-blur-md transition-[opacity,translate] duration-200 motion-reduce:transition-none lg:hidden",
        hide ? "pointer-events-none translate-y-full opacity-0" : "translate-y-0 opacity-100",
      )}
    >
      <div className="mx-auto flex max-w-xl items-center gap-3 pl-[var(--sa-l)] pr-[var(--sa-r)]">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] text-muted-foreground">{title}</p>
          <p className="text-[18px] font-semibold leading-tight tabular-nums">
            {was && <s className="mr-2 text-[14px] font-normal text-muted-foreground">{was}</s>}
            {price} <span className="text-[13px] font-normal text-muted-foreground">one-time</span>
          </p>
        </div>
        <a
          href="#buy"
          tabIndex={hide ? -1 : undefined}
          className="lime-bg lime-glow inline-flex h-12 shrink-0 items-center justify-center rounded-full px-6 text-[15px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          Buy Now
        </a>
      </div>
    </div>
  );
}
