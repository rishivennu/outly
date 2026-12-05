"use client";
/* R1398: Outlly's own animated list, built from the behaviour of Charcoal UI's Animated List
   (https://charcoalui.com/docs/components/animated-list). That one is a Pro component, so nothing is copied:
   only the idea. Items arrive one at a time with the newest on top, and the ones already there are pushed down. */
import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";

export type AnimatedListProps<T> = {
  items: readonly T[];
  keyOf: (item: T) => string;
  children: (item: T, index: number) => React.ReactNode;
  as?: "ul" | "ol" | "tbody";
  itemAs?: "li" | "tr";
  className?: string;
  itemClassName?: string;
  /** Seconds between two arrivals. */
  step?: number;
};

const useIsoLayout = typeof window === "undefined" ? React.useEffect : React.useLayoutEffect;
const EASE = [0.22, 1, 0.36, 1] as const;

/**
 * The list renders finished on the server and for reduced motion. One that starts below the fold replays its
 * items in order (oldest first, each new one on top) the first time it scrolls into view; one already on screen
 * never blinks out. Items that appear at the top later (a payment that just landed) arrive the same way.
 * Only transforms and opacity move: every row keeps its final slot, so nothing below the list shifts.
 */
export function AnimatedList<T>({ items, keyOf, children, as = "ul", itemAs = "li", className, itemClassName, step = 0.11 }: AnimatedListProps<T>) {
  const reduce = useReducedMotion();
  const listRef = React.useRef<HTMLElement | null>(null);
  const rows = React.useRef<(HTMLElement | null)[]>([]);
  const known = React.useRef<Set<string> | null>(null);
  // How many of the newest items are still waiting to arrive; 0 = the whole list, at rest.
  const [waiting, setWaiting] = React.useState(0);
  const [live, setLive] = React.useState(false);
  const [tops, setTops] = React.useState<number[]>([]);
  const n = items.length;

  const measure = React.useCallback(() => setTops(rows.current.slice(0, n).map((el) => el?.offsetTop ?? 0)), [n]);

  useIsoLayout(() => {
    const el = listRef.current;
    const keys = new Set(items.map(keyOf));
    const before = known.current;
    known.current = keys;
    if (!el || reduce || n < 2) return;
    if (!before) {
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.top < window.innerHeight && r.bottom > 0) return setLive(true); // already on screen
      measure();
      setWaiting(n);
      return;
    }
    if (!live) {
      measure();
      setWaiting(n);
      return;
    }
    let fresh = 0;
    while (fresh < n && !before.has(keyOf(items[fresh]))) fresh++;
    if (fresh > 0 && fresh < n) {
      measure();
      setWaiting(fresh);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, reduce]);

  // Start once the list is (mostly) on screen.
  React.useEffect(() => {
    const el = listRef.current;
    if (live || !waiting || !el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        io.disconnect();
        setLive(true);
      }
    }, { rootMargin: "0px 0px -12% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [live, waiting]);

  React.useEffect(() => {
    if (!live || waiting <= 0) return;
    const t = window.setTimeout(() => setWaiting((w) => Math.max(0, w - 1)), waiting === n ? 0 : step * 1000);
    return () => window.clearTimeout(t);
  }, [live, waiting, n, step]);

  React.useEffect(() => {
    if (!waiting) return;
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [waiting, measure]);

  const top0 = tops[0] ?? 0;
  // A waiting item sits in the top slot (invisible) so it fades in right there; the arrived ones ride up by the
  // height of everything still waiting and slide down as each new one lands.
  const lift = (i: number) => (waiting > 0 && tops.length >= n ? (tops[i < waiting ? i : waiting] ?? top0) - top0 : 0);
  const Item = (itemAs === "tr" ? motion.tr : motion.li) as typeof motion.li;
  const body = items.map((item, i) => {
    const hidden = i < waiting;
    return (
      <Item
        key={keyOf(item)}
        ref={(el: HTMLElement | null) => {
          rows.current[i] = el;
        }}
        className={itemClassName}
        initial={false}
        animate={{ y: -lift(i), opacity: hidden ? 0 : 1, scale: hidden ? 0.96 : 1 }}
        transition={live ? { y: { duration: 0.42, ease: EASE }, opacity: { duration: 0.26, ease: "easeOut" }, scale: { duration: 0.32, ease: EASE } } : { duration: 0 }}
        // Visual only: a row waiting for its replay is still read out, so a screen reader that never scrolls
        // the list into view hears every invoice (review R1398).
        style={hidden ? { pointerEvents: "none" } : undefined}
      >
        {children(item, i)}
      </Item>
    );
  });
  return React.createElement(as, { ref: listRef, className }, body);
}
