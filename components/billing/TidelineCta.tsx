"use client";
/* R1398: a closing call to action after 21st.dev's Tideline CTA (@ham7a311). Outlly's own code: a tide rises to
   a real share as the card scrolls into view (time-based, never scrubbed), the words change colour where the
   water covers them, and the button rides the water line. The share is the person's own Free usage (tide-core). */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NumberTicker } from "@/components/ui/number-ticker";
import { tideLevel, type Tide } from "@/lib/billing/tide-core";
import { cn } from "@/lib/utils";

const useIsoLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function TidelineCta({ tide, from, onPlans, className }: { tide: Tide; from: string | null; onPlans: () => void; className?: string }) {
  const ref = useRef<HTMLElement>(null);
  const level = tideLevel(tide.pct);
  // Server HTML and reduced motion show the tide already risen; a card that starts below the fold drains
  // (unseen) and rises once it is on screen.
  const [shown, setShown] = useState(level);
  const [rising, setRising] = useState(false);
  useIsoLayout(() => {
    const el = ref.current;
    // A new level while on screen (or with reduced motion) moves the water straight to it.
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches || typeof IntersectionObserver === "undefined") return setShown(level);
    const r = el.getBoundingClientRect();
    if (r.top < window.innerHeight && r.bottom > 0) return setShown(level);
    setShown(0);
    let raf = 0;
    const io = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return;
      io.disconnect();
      setRising(true);
      raf = requestAnimationFrame(() => (raf = requestAnimationFrame(() => setShown(level))));
    }, { threshold: 0.35 });
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [level]);

  const words = (wet: boolean) => (
    <div className="tide-words relative px-6 pb-8 pt-9 sm:px-12 sm:pb-12 sm:pt-12">
      <p className={cn("font-mono text-[11.5px] font-semibold uppercase tracking-[0.16em]", wet ? "text-[#0b0f14]/75" : "text-[#d5ff8a]")}>Free plan · {tide.label}</p>
      <h2 id={wet ? undefined : "tide-h"} className="display mt-3 max-w-[13ch] text-[clamp(2.1rem,5.4vw,3.6rem)] leading-[0.98]">{tide.headline}</h2>
      <p className={cn("mt-4 max-w-md text-[15px] leading-relaxed", wet ? "text-[#0b0f14]/80" : "text-[#f4f1e8]/80")}>
        {tide.text}. Paid plans give you more room{from ? `, from ${from} a month` : ""}.
      </p>
      <p className={cn("mt-6 flex items-baseline gap-2 font-mono text-[12px] uppercase tracking-[0.14em]", wet ? "text-[#0b0f14]/75" : "text-[#f4f1e8]/70")}>
        <NumberTicker key={rising ? "rise" : "rest"} value={`${tide.pct}%`} rollIn={rising} delay={0.25} className="text-[1.6rem] font-semibold tracking-normal" />
        used
      </p>
      {/* Phones: the button sits under the words (the water line would cross them). The dry copy holds the real one. */}
      <div className="mt-6 sm:hidden">
        {wet ? <span className="invisible block h-12" /> : <PlansButton onPlans={onPlans} className="relative z-30" />}
      </div>
    </div>
  );

  return (
    <section
      ref={ref}
      aria-labelledby="tide-h"
      data-pip-avoid
      className={cn("tide relative isolate mt-10 overflow-hidden rounded-[32px] bg-[#0b0f14] text-[#f4f1e8] sm:min-h-[25rem]", rising && "tide-rising", className)}
      style={{ "--tide": shown } as React.CSSProperties}
    >
      {words(false)}
      <div className="tide-water pointer-events-none absolute inset-0 z-10" aria-hidden="true">
        <span className="tide-crest absolute bottom-full left-[-120px] right-0 h-[14px]" />
        <div className="absolute inset-0 overflow-hidden bg-lime">
          <div className="tide-wet absolute inset-0 text-[#0b0f14]" inert>
            {words(true)}
          </div>
        </div>
      </div>
      <div className="tide-ride pointer-events-none absolute inset-0 z-30 hidden sm:block">
        <div className="pointer-events-auto absolute right-8 top-0 -translate-y-1/2 lg:right-12">
          <PlansButton onPlans={onPlans} />
        </div>
      </div>
    </section>
  );
}

function PlansButton({ onPlans, className }: { onPlans: () => void; className?: string }) {
  return (
    <Button variant="ghost" onClick={onPlans} className={cn("h-12 rounded-full bg-[#f4f1e8] px-6 text-[15px] font-semibold text-[#0b0f14] shadow-[0_14px_30px_-12px_rgba(0,0,0,0.55)] hover:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f4f1e8]", className)}>
      See paid plans
      <ArrowRight className="h-4 w-4" aria-hidden="true" />
    </Button>
  );
}
