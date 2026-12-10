"use client";
/* R1450: adapted from the 21st.dev registry component "Agent Plan" (agent-plan.tsx, https://21st.dev), which draws
   an agent's task list. Kept from theirs: the status mark of a task, which changes with a short turn and fade when
   the status does (AnimatePresence, 0.2 s, their curve), their marks for "in progress" and "needs help", and the
   small pop of the status label. Left out: their sample tasks, the random status toggle and the Tailwind colour
   classes; the Outlly demo has its own steps, statuses and squared look. Under reduced motion the mark simply
   changes: only the durations differ, never the markup, so the server HTML and the first client paint agree. */
import { useEffect, useRef, type ReactNode } from "react";
import { AnimatePresence, motion, useAnimate, useReducedMotion } from "framer-motion";
import { Check, CircleAlert, CircleDotDashed, Minus, Pause } from "lucide-react";

export type PlanStatus = "waiting" | "progress" | "done" | "attention" | "approval" | "skipped";

const EASE: [number, number, number, number] = [0.2, 0.65, 0.3, 0.9];
const POP: [number, number, number, number] = [0.34, 1.56, 0.64, 1];

function mark(status: PlanStatus, idle: ReactNode) {
  if (status === "done") return <Check className="h-3 w-3" strokeWidth={3.2} aria-hidden="true" />;
  if (status === "progress") return <CircleDotDashed className="h-3.5 w-3.5 motion-safe:animate-spin motion-safe:[animation-duration:2.6s]" strokeWidth={2.4} aria-hidden="true" />;
  if (status === "attention") return <CircleAlert className="h-3.5 w-3.5" strokeWidth={2.4} aria-hidden="true" />;
  if (status === "approval") return <Pause className="h-3 w-3" strokeWidth={3} aria-hidden="true" />;
  if (status === "skipped") return <Minus className="h-3 w-3" strokeWidth={3} aria-hidden="true" />;
  return idle;
}

/** The mark inside a step's box. `idle` is what a step that has not started shows (its number). */
export function PlanStatusIcon({ status, idle, className }: { status: PlanStatus; idle?: ReactNode; className?: string }) {
  const still = useReducedMotion();
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.span
        key={status}
        className={className}
        initial={{ opacity: 0, scale: 0.8, rotate: -10 }}
        animate={{ opacity: 1, scale: 1, rotate: 0 }}
        exit={{ opacity: 0, scale: 0.8, rotate: 10 }}
        transition={{ duration: still ? 0 : 0.2, ease: EASE }}
      >
        {mark(status, idle)}
      </motion.span>
    </AnimatePresence>
  );
}

/** Wraps a status label; it pops once each time the status changes, never on the first paint. */
export function PlanStatusPop({ status, children, className }: { status: PlanStatus; children: ReactNode; className?: string }) {
  const still = useReducedMotion();
  const [scope, animate] = useAnimate<HTMLSpanElement>();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!still && scope.current) animate(scope.current, { scale: [1, 1.08, 1] }, { duration: 0.35, ease: POP });
  }, [status, still, scope, animate]);
  return (
    <span ref={scope} className={className}>
      {children}
    </span>
  );
}
