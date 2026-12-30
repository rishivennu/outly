"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { clampList, LIST_DEFAULT, LIST_MAX, LIST_MIN, LIST_STEP } from "@/lib/inbox-core";

const KEY = "outlly:inbox-list";

/**
 * R1624: the line between the list and the open item (desktop only). Drag it, or use the arrow keys, Home and End;
 * a double click puts the usual width back. The width stays on this device. It is written to the grid as a variable,
 * so a drag never renders the list again.
 */
export function ListResizer() {
  const line = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(LIST_DEFAULT);
  const drag = useRef<{ x: number; from: number; now: number } | null>(null);
  const show = (n: number) => line.current?.parentElement?.style.setProperty("--inbox-list", `${n}px`);
  useLayoutEffect(() => {
    let kept = LIST_DEFAULT;
    try {
      const v = window.localStorage.getItem(KEY);
      if (v) kept = clampList(Number(v));
    } catch {}
    show(kept);
    setWidth(kept);
  }, []);
  const keep = (n: number) => {
    const w = clampList(n);
    show(w);
    setWidth(w);
    try {
      window.localStorage.setItem(KEY, String(w));
    } catch {}
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (d && d.now !== d.from) keep(d.now);
  };
  return (
    <div
      ref={line}
      role="separator"
      tabIndex={0}
      aria-label="List width"
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={LIST_MIN}
      aria-valuemax={LIST_MAX}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        // What is on screen: a narrow window may hold the list below the kept width.
        const from = line.current?.previousElementSibling?.getBoundingClientRect().width ?? width;
        drag.current = { x: e.clientX, from: Math.round(from), now: Math.round(from) };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        d.now = clampList(d.from + e.clientX - d.x);
        show(d.now);
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => keep(LIST_DEFAULT)}
      onKeyDown={(e) => {
        const to = { ArrowLeft: width - LIST_STEP, ArrowRight: width + LIST_STEP, Home: LIST_MIN, End: LIST_MAX }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        keep(to);
      }}
      className="group relative z-[2] hidden w-px cursor-col-resize touch-none select-none bg-border outline-none before:absolute before:-inset-x-1.5 before:inset-y-0 before:content-[''] lg:block"
    >
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 -left-px w-[3px] bg-foreground/25 opacity-0 transition-opacity duration-150 group-focus-visible:bg-ring group-focus-visible:opacity-100 motion-reduce:transition-none [@media(hover:hover)]:group-hover:opacity-100" />
    </div>
  );
}
