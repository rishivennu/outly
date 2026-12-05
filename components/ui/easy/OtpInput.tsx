"use client";
/* Ported from EasyUI (https://easyui.site), MIT License, Copyright (c) 2026 Suraj Maurya.
   Adapted for Outlly in R1288: Outlly tokens, imports and formatting. R1398: the cell's digit face, caret and
   error tint follow Charcoal UI's OTP Input (https://charcoalui.com, MIT License). */
import * as React from "react";
import { AnimatePresence, motion, useAnimationControls, useReducedMotion } from "framer-motion";
import { SHAKE_X } from "@/lib/client/shake";
import { cn } from "@/lib/utils";

type CellProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, "value"> & {
  value: string;
  /** A wrong code: the digit turns the error colour. */
  invalid?: boolean;
  /** Classes for the box's frame (size, and the font the digit face shares with the input). */
  frameClassName?: string;
};

/**
 * One digit box. R1398, after Charcoal UI's OTP Input (https://charcoalui.com/docs/components/otp-input, MIT):
 * the real input stays (typing, paste, autofill and screen readers all use it) but its own text is hidden under a
 * face that shows the digit. A new digit rises in out of a blur, the empty box you're in blinks a caret, and a
 * wrong code tints the digits. Forced-colours mode shows the input's own text instead (globals.css .otp-cell).
 */
export const OtpCell = React.forwardRef<HTMLInputElement, CellProps>(function OtpCell({ value, invalid, className, frameClassName, ...props }, ref) {
  const calm = useReducedMotion();
  return (
    <span className={cn("otp-cell relative block", frameClassName)}>
      <input ref={ref} value={value} className={cn("otp-cell-input", className)} {...props} />
      <span aria-hidden="true" className={cn("otp-face pointer-events-none absolute inset-0 grid place-items-center", invalid ? "text-destructive" : "text-foreground")}>
        <AnimatePresence initial={false} mode="popLayout">
          {value && (
            <motion.span
              key={value}
              className="col-start-1 row-start-1"
              initial={calm ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.6, filter: "blur(4px)" }}
              animate={{ opacity: 1, y: 0, scale: 1, filter: "blur(0px)" }}
              exit={calm ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.8, filter: "blur(4px)" }}
              transition={calm ? { duration: 0.12 } : { type: "spring", stiffness: 600, damping: 30 }}
            >
              {value}
            </motion.span>
          )}
        </AnimatePresence>
        {!value && <span className="otp-caret col-start-1 row-start-1" />}
      </span>
    </span>
  );
});

/**
 * The row of boxes as one group. When `invalid` turns on (a wrong code came back) the row shakes once, the
 * same small shake the auth forms use. Pass shake={false} where the page already shakes the boxes itself.
 */
export function OtpGroup({ invalid, shake = true, className, children, ...props }: Omit<React.HTMLAttributes<HTMLDivElement>, "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"> & { invalid?: boolean; shake?: boolean }) {
  const calm = useReducedMotion();
  const move = useAnimationControls();
  const was = React.useRef(!!invalid);
  React.useEffect(() => {
    const before = was.current;
    was.current = !!invalid;
    if (!shake || calm || !invalid || before) return;
    void move.start({ x: [0, ...SHAKE_X] }, { duration: 0.4, ease: "easeOut" });
  }, [invalid, shake, calm, move]);
  return (
    <motion.div role="group" animate={move} className={className} {...props}>
      {children}
    </motion.div>
  );
}
