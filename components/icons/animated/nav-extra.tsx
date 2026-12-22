"use client";

// R1464: two more sidebar icons (R1479: and a third, Live; R1511: and Clipper's scissors; R1562: the Editor's clapperboard) in the lucide-animated manner (same API as the others: the parent plays them through a
// ref). The drawings are lucide's message-square-reply, at-sign, scissors and clapperboard (ISC), the ones the dock and the drawer show.

import type { Variants } from "framer-motion";
import { motion, useAnimation } from "framer-motion";
import type { HTMLAttributes, ReactNode } from "react";
import { forwardRef, useImperativeHandle } from "react";

import { cn } from "@/lib/utils";

interface Handle {
  startAnimation: () => void;
  stopAnimation: () => void;
}

interface Props extends HTMLAttributes<HTMLSpanElement> {
  size?: number;
}

// Critically damped (1119): settles without overshoot.
const SETTLE = { type: "spring", bounce: 0, duration: 0.3 } as const;

function make(name: string, svg: Variants, part: Variants | null, draw: (part: (children: ReactNode) => ReactNode) => ReactNode) {
  const Icon = forwardRef<Handle, Props>(({ className, size = 28, ...props }, ref) => {
    const controls = useAnimation();
    useImperativeHandle(ref, () => ({ startAnimation: () => controls.start("animate"), stopAnimation: () => controls.start("normal") }));
    const wrap = (children: ReactNode) =>
      part ? (
        <motion.g animate={controls} variants={part}>
          {children}
        </motion.g>
      ) : (
        children
      );
    return (
      <span className={cn("inline-flex", className)} {...props}>
        <motion.svg animate={controls} variants={svg} fill="none" height={size} width={size} stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
          {draw(wrap)}
        </motion.svg>
      </span>
    );
  });
  Icon.displayName = name;
  return Icon;
}

/** Auto-replies: the reply arrow inside the bubble nudges back and returns. */
export const MessageSquareReplyIcon = make(
  "MessageSquareReplyIcon",
  { normal: { scale: 1 }, animate: { scale: 1.04, transition: SETTLE } },
  { normal: { x: 0 }, animate: { x: [0, -1.5, 0], transition: { duration: 0.45, ease: "easeInOut" } } },
  (part) => (
    <>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      {part(
        <>
          <path d="m10 7-3 3 3 3" />
          <path d="M17 13v-1a2 2 0 0 0-2-2H7" />
        </>,
      )}
    </>
  ),
);

/** Link in bio: the @ turns a little each way. */
export const AtSignIcon = make(
  "AtSignIcon",
  { normal: { rotate: 0, scale: 1 }, animate: { rotate: [0, -12, 8, 0], scale: 1.04, transition: { rotate: { duration: 0.5, ease: "easeInOut" }, scale: SETTLE } } },
  null,
  () => (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
    </>
  ),
);

/**
 * R1511: Clipper. The rail showed Content's grid for it; now it has the scissors the drawer shows, and the two blades
 * close a little and open again, one snip.
 */
export const ScissorsIcon = forwardRef<Handle, Props>(({ className, size = 28, ...props }, ref) => {
  const controls = useAnimation();
  useImperativeHandle(ref, () => ({ startAnimation: () => controls.start("animate"), stopAnimation: () => controls.start("normal") }));
  const snip = (dir: 1 | -1): Variants => ({ normal: { rotate: 0 }, animate: { rotate: [0, 12 * dir, 0], transition: { duration: 0.4, ease: "easeInOut" } } });
  return (
    <span className={cn("inline-flex", className)} {...props}>
      <motion.svg animate={controls} variants={{ normal: { scale: 1 }, animate: { scale: 1.04, transition: SETTLE } }} fill="none" height={size} width={size} stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
        <motion.g animate={controls} variants={snip(-1)} style={{ originX: "12px", originY: "12px", transformBox: "view-box" }}>
          <circle cx="6" cy="6" r="3" />
          <path d="M8.12 8.12 12 12" />
          <path d="M14.8 14.8 20 20" />
        </motion.g>
        <motion.g animate={controls} variants={snip(1)} style={{ originX: "12px", originY: "12px", transformBox: "view-box" }}>
          <circle cx="6" cy="18" r="3" />
          <path d="M20 4 8.12 15.88" />
        </motion.g>
      </motion.svg>
    </span>
  );
});
ScissorsIcon.displayName = "ScissorsIcon";

/** R1562: the Editor. The clapper's striped stick lifts on its hinge and claps shut, once. */
export const ClapperboardIcon = forwardRef<Handle, Props>(({ className, size = 28, ...props }, ref) => {
  const controls = useAnimation();
  useImperativeHandle(ref, () => ({ startAnimation: () => controls.start("animate"), stopAnimation: () => controls.start("normal") }));
  const clap: Variants = { normal: { rotate: 0 }, animate: { rotate: [0, -14, 0], transition: { duration: 0.45, ease: "easeInOut" } } };
  return (
    <span className={cn("inline-flex", className)} {...props}>
      <motion.svg animate={controls} variants={{ normal: { scale: 1 }, animate: { scale: 1.04, transition: SETTLE } }} fill="none" height={size} width={size} stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
        <motion.g animate={controls} variants={clap} style={{ originX: "3px", originY: "11px", transformBox: "view-box" }}>
          <path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z" />
          <path d="m6.2 5.3 3.1 3.9" />
          <path d="m12.4 3.4 3.1 4" />
        </motion.g>
        <path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
      </motion.svg>
    </span>
  );
});
ClapperboardIcon.displayName = "ClapperboardIcon";

/** R1479: Live. The dot stays; the waves fade out and back, like a signal going out. */
export const RadioIcon = make(
  "RadioIcon",
  { normal: { scale: 1 }, animate: { scale: 1.04, transition: SETTLE } },
  { normal: { opacity: 1 }, animate: { opacity: [1, 0.35, 1], transition: { duration: 0.6, ease: "easeInOut" } } },
  (part) => (
    <>
      <circle cx="12" cy="12" r="2" />
      {part(
        <>
          <path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9" />
          <path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" />
          <path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" />
          <path d="M19.1 4.9C23 8.8 23 15.1 19.1 19" />
        </>,
      )}
    </>
  ),
);
