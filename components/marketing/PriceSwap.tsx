"use client";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

/**
 * R1356: the price swap of the landing pricing cards (Monthly <-> Yearly), split out of PricingCards so framer-motion
 * (about 120 KB) is no longer part of the landing page's first load. PricingCards loads this module once the pricing
 * section comes near the screen (or the visitor reaches for the switch) and renders a plain stand-in until then: the
 * same span with the same inline style framer renders at rest, so nothing on screen changes when this one takes over.
 * The motion itself is the pre-R1356 code, unchanged.
 */
export function PriceSwap({ label, children }: { label: string; children: React.ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.span
        key={label}
        className="block"
        initial={reduce ? false : { opacity: 0, y: 10, filter: "blur(4px)" }}
        animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
        exit={reduce ? { opacity: 0 } : { opacity: 0, y: -10, filter: "blur(4px)" }}
        transition={{ duration: 0.3 }}
      >
        {children}
      </motion.span>
    </AnimatePresence>
  );
}
