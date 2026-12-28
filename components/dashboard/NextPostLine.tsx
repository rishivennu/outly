"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { isPlatform } from "@/lib/domain";
import { NEXT_ROTATE_MS, nextPostCopy, type NextPostItem, type NextPostLine as Next } from "@/lib/home/next-post";

/**
 * R1615: Home's status line, shared by the dashboard and its loading skeleton so nothing moves when the numbers land.
 * One tappable line: the sentence in full, then the post's title (or "Schedule one"), which gives way first. On a phone
 * the title sits on its own line under the sentence.
 *
 * R1616: with several posts going out that day, the sentence gives the count ("3 posts go live today") and the second
 * part steps through them, each with its time, where it goes and its title, one every NEXT_ROTATE_MS. It only moves
 * while someone can read it: it holds while hovered, focused or pressed, while scrolled away or in a hidden tab, and
 * never for Reduce Motion (the soonest one stays, with "+2"). The moving text is hidden from screen readers; the
 * link's label reads the whole day once.
 */
export function NextPostLine({ next }: { next: Next | null }) {
  const c = nextPostCopy(next);
  const n = c.items.length;
  const ref = useRef<HTMLAnchorElement>(null);
  const [at, setAt] = useState<{ i: number; prev: number }>({ i: 0, prev: -1 });

  useEffect(() => {
    const el = ref.current;
    if (n < 2 || !el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let onScreen = true;
    let hover = false;
    let focus = false;
    let press = false;
    let timer: number | undefined;
    const run = () => {
      window.clearTimeout(timer);
      timer = undefined;
      if (!onScreen || hover || focus || press || document.hidden) return;
      timer = window.setTimeout(() => {
        setAt(({ i }) => ({ i: (i + 1) % n, prev: i }));
        run();
      }, NEXT_ROTATE_MS);
    };
    const io = new IntersectionObserver(([e]) => {
      onScreen = !!e?.isIntersecting;
      run();
    });
    io.observe(el);
    const enter = (e: PointerEvent) => { if (e.pointerType === "mouse") { hover = true; run(); } };
    const leave = (e: PointerEvent) => { if (e.pointerType === "mouse") { hover = false; run(); } };
    const down = (e: PointerEvent) => { if (e.pointerType !== "mouse") { press = true; run(); } };
    const up = () => { if (press) { press = false; run(); } };
    const fin = () => { focus = el.matches(":focus-visible"); run(); };
    const fout = () => { focus = false; run(); };
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", leave);
    el.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    el.addEventListener("focusin", fin);
    el.addEventListener("focusout", fout);
    document.addEventListener("visibilitychange", run);
    run();
    return () => {
      window.clearTimeout(timer);
      io.disconnect();
      el.removeEventListener("pointerenter", enter);
      el.removeEventListener("pointerleave", leave);
      el.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      el.removeEventListener("focusin", fin);
      el.removeEventListener("focusout", fout);
      document.removeEventListener("visibilitychange", run);
    };
  }, [n]);

  const cur = n ? c.items[at.i % n]! : null;
  const prev = at.prev >= 0 && n > 1 ? c.items[at.prev % n]! : null;
  return (
    <Link ref={ref} href={c.href} aria-label={c.label} data-next-post="" data-next-count={n} className="pulse-status min-w-0 max-w-full rounded-full max-sm:flex-wrap max-sm:items-start max-sm:gap-y-0.5 max-sm:rounded-2xl touch:min-h-11 [@media(hover:hover)]:hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      <span className="pulse-status-dot shrink-0 max-sm:mt-1.5" aria-hidden="true" />
      <span aria-hidden="true" className="shrink-0 font-medium text-foreground/85 max-sm:min-w-0 max-sm:flex-1">{c.lead}</span>
      {cur ? (
        <>
          <span aria-hidden="true" className="shrink-0 max-sm:hidden">{"\u00b7"}</span>
          <span aria-hidden="true" className="grid min-w-0 grid-cols-[minmax(0,1fr)] max-sm:basis-full max-sm:pl-4" data-next-roll="">
            {prev && <Item key={`out-${at.prev}-${at.i}`} item={prev} timed={c.timed} className="nextline-out" />}
            <Item key={`in-${at.i}`} item={cur} timed={c.timed} className={at.prev >= 0 ? "nextline-in" : undefined} more={n > 1 ? (next?.total ?? n) - 1 : 0} />
          </span>
        </>
      ) : (
        <span aria-hidden="true" className="shrink-0 underline underline-offset-4">{c.detail}</span>
      )}
    </Link>
  );
}

/** One of the day's posts: [logo] 8:00 AM  @handle  Title… (the title gives way first, then the handle). */
function Item({ item, timed, className, more = 0 }: { item: NextPostItem; timed: boolean; className?: string; more?: number }) {
  return (
    <span className={`col-start-1 row-start-1 flex min-w-0 items-center gap-1.5 ${className ?? ""}`} data-next-item="">
      {isPlatform(item.platform) && <PlatformGlyph platform={item.platform} className="h-3.5 w-3.5 shrink-0" />}
      {timed && <span className="shrink-0 font-medium tabular-nums text-foreground/85">{item.time}</span>}
      {item.handle && <span className="min-w-0 max-w-[45%] shrink-0 truncate">{item.handle}</span>}
      <span className="min-w-0 truncate">{item.title}</span>
      {more > 0 && <span className="hidden shrink-0 tabular-nums motion-reduce:inline">+{more}</span>}
    </span>
  );
}
