"use client";

// R1464: two more sidebar icons in the lucide-animated manner (same API as the others: the parent plays them through a
// ref). The drawings are lucide's message-square-reply and at-sign (ISC), the ones the dock and the drawer show.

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
