"use client";
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useReducedMotion } from "framer-motion";
import { cellsOf, changedCells, rollBy, type Cell } from "@/lib/live-counts/core";
import { cn } from "@/lib/utils";

const useIso = typeof window !== "undefined" ? useLayoutEffect : useEffect;
/** One line of digits, in em: the column's height and how far a strip moves per digit. */
const LINE = 1.12;
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

type Roll = { strip: (number | null)[]; up: boolean; n: number };

/**
 * One column. It stands still until its own digit changes; then a short strip (the digits between the old and the new
 * one) slides past, upward when the number grew and downward when it fell. 9 to 0 on the way up is one step.
 * A column that did not exist before (999 to 1,000) rolls in from blank.
 */
const Column = memo(function Column({ digit, up, ms, move, fresh }: { digit: number; up: boolean; ms: number; move: boolean; fresh: boolean }) {
  const shown = useRef<number | null>(fresh ? null : digit);
  const [roll, setRoll] = useState<Roll | null>(null);
  const strip = useRef<HTMLSpanElement>(null);
  const n = useRef(0);

  useIso(() => {
    const from = shown.current;
    if (from === digit) return;
    shown.current = digit;
    if (!move) return setRoll(null);
    const list: (number | null)[] = [from];
    if (from === null) list.push(digit);
    else {
      const by = rollBy(from, digit, up);
      for (let i = 1; i <= Math.abs(by); i++) list.push((((from + Math.sign(by) * i) % 10) + 10) % 10);
    }
    setRoll({ strip: up ? list : list.reverse(), up, n: ++n.current });
  }, [digit, up, move]);

  useIso(() => {
    const el = strip.current;
    if (!roll || !el || typeof el.animate !== "function") {
      if (roll) setRoll(null);
      return;
    }
    const far = `translateY(${-(roll.strip.length - 1) * LINE}em)`;
    const a = el.animate(roll.up ? [{ transform: "translateY(0)" }, { transform: far }] : [{ transform: far }, { transform: "translateY(0)" }], { duration: ms + Math.min(4, roll.strip.length - 2) * 60, easing: EASE, fill: "both" });
    let live = true;
    a.finished.then(() => live && setRoll((r) => (r?.n === roll.n ? null : r))).catch(() => {});
    return () => {
      live = false;
      a.cancel();
    };
  }, [roll, ms]);

  return (
    <span className="relative block shrink-0 overflow-hidden text-center" style={{ height: `${LINE}em`, lineHeight: LINE }}>
      {/* The still digit holds the column's width; while a strip passes it is only a placeholder. */}
      <span className={roll ? "invisible" : undefined}>{digit}</span>
      {roll && (
        <span ref={strip} className="absolute inset-x-0 top-0 flex flex-col will-change-transform">
          {roll.strip.map((d, i) => (
            <span key={i} className="block" style={{ height: `${LINE}em` }}>
              {d ?? "\u00a0"}
            </span>
          ))}
        </span>
      )}
    </span>
  );
});

/**
 * R1629 Outlly Live: a number as an odometer. The server and the first paint show the number itself, standing still.
 * After that only the columns whose digit changed move, and only when `value` (a number the sync stored) changes.
 * Reduced motion: the new number simply replaces the old one. Screen readers get the whole number, once, as text.
 * `fit`: the size follows the room (the parent must be an inline-size container), so a long number never spills.
 */
export function Odometer({ value, className, ms = 900, fit, suffix, label }: { value: number; className?: string; ms?: number; fit?: { max: string; min?: string }; suffix?: string; label?: string }) {
  const reduce = useReducedMotion();
  const was = useRef(value);
  const first = useRef(true);
  const cells = cellsOf(value);
  const up = value >= was.current;
  const moved = first.current ? new Set<string>() : changedCells(was.current, value);
  const had = useRef<Set<string>>(new Set(cells.map((c) => c.id)));
  const fresh = (c: Cell) => !first.current && !had.current.has(c.id);
  useEffect(() => {
    first.current = false;
    was.current = value;
    had.current = new Set(cellsOf(value).map((c) => c.id));
  }, [value]);
  const text = value.toLocaleString("en-US");
  // 0.66em per digit and 0.32em per comma is a little more than tabular figures take in the page's fonts.
  const width = cells.reduce((w, c) => w + (c.digit === null ? 0.32 : 0.66), 0) + (suffix ? 0.5 + suffix.length * 0.3 : 0);
  const style: CSSProperties | undefined = fit ? { fontSize: `clamp(${fit.min ?? "1.5rem"}, ${(100 / width).toFixed(2)}cqi, ${fit.max})` } : undefined;
  return (
    <span className={cn("tabular inline-flex max-w-full whitespace-nowrap", className)} style={style} data-odometer="">
      <span className="sr-only">
        {label ? `${label}: ` : ""}
        {text}
        {suffix ? ` ${suffix}` : ""}
      </span>
      {/* Every column and comma is one line high, so they sit on one line without leaning on a baseline. */}
      <span aria-hidden="true" className="inline-flex items-end">
        {cells.map((c) =>
          c.digit === null ? (
            <span key={c.id} className="block shrink-0" style={{ height: `${LINE}em`, lineHeight: LINE }}>
              {c.text}
            </span>
          ) : (
            <Column key={c.id} digit={c.digit} up={up} ms={ms} move={!reduce && (moved.has(c.id) || fresh(c))} fresh={fresh(c)} />
          ),
        )}
        {suffix && <span className="mb-[0.42em] ml-[0.5em] block shrink-0 text-[0.42em] font-medium leading-none tracking-normal text-muted-foreground">{suffix}</span>}
      </span>
    </span>
  );
}
