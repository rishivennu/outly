"use client";
/* R1398: ported from Charcoal UI's Number Ticker (https://charcoalui.com/docs/components/number-ticker),
   MIT License. Adapted for Outlly: framer-motion instead of motion/react, formatted strings (prices such as
   "₹1,599/mo") as well as numbers, and no roll from zero on the first paint unless asked (`rollIn`), so the
   server HTML and a page without JavaScript always show the real figure. */
import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";

export type NumberTickerProps = {
  /** A number, or an already formatted string; only its ASCII digits roll, everything else stays put. */
  value: number | string;
  format?: Intl.NumberFormatOptions;
  locale?: string;
  /** Start every digit at 0 and roll up to the value once mounted (e.g. as a receipt prints). */
  rollIn?: boolean;
  /** Seconds before the roll starts (rollIn only). */
  delay?: number;
  className?: string;
};

const SPRING = { type: "spring", stiffness: 140, damping: 22, mass: 0.9 } as const;

function Digit({ digit, from0, delay, reduce }: { digit: number; from0: boolean; delay: number; reduce: boolean }) {
  return (
    <span className="relative inline-block h-[1em] overflow-hidden leading-none">
      <span className="invisible">0</span>
      <motion.span
        className="absolute inset-x-0 top-0 flex flex-col"
        initial={from0 && !reduce ? { y: "0%" } : false}
        animate={{ y: `${-digit * 10}%` }}
        transition={reduce ? { duration: 0 } : { ...SPRING, delay: from0 ? delay : 0 }}
      >
        {Array.from({ length: 10 }, (_, n) => (
          <span key={n} className="h-[1em] text-center leading-none">
            {n}
          </span>
        ))}
      </motion.span>
    </span>
  );
}

/**
 * Each digit sits on its own 0-9 wheel and rolls to its new value when the number changes (a Monthly/Yearly
 * switch). Screen readers get the plain text once; the wheels are hidden from them. Reduced motion snaps.
 */
export function NumberTicker({ value, format, locale, rollIn = false, delay = 0, className }: NumberTickerProps) {
  const reduce = !!useReducedMotion();
  const text = typeof value === "number" ? new Intl.NumberFormat(locale, format).format(value) : value;
  const chars = Array.from(text);
  return (
    <span className={cn("inline-flex items-baseline tabular-nums", className)}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="inline-flex leading-none">
        {chars.map((ch, i) => {
          // Keyed from the right, so a column keeps its wheel as the number grows or shrinks.
          const key = chars.length - i;
          return /[0-9]/.test(ch) ? (
            <Digit key={`d${key}`} digit={Number(ch)} from0={rollIn} delay={delay + i * 0.03} reduce={reduce} />
          ) : (
            <span key={`s${key}`} className="whitespace-pre leading-none">
              {ch}
            </span>
          );
        })}
      </span>
    </span>
  );
}
