"use client";
/* Ported from EasyUI (https://easyui.site), MIT License, Copyright (c) 2026 Suraj Maurya.
   Adapted for Outlly in R1288: Outlly tokens, imports and formatting. */
import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Plus } from "lucide-react";
import { motionTransitions } from "@/components/ui/easy/lib/motion-tokens";

/**
 * R1356: the FAQ's two moving parts, split out of FAQ.tsx so framer-motion is fetched only when a FAQ is near, never in
 * a page's first load. The motion is unchanged: the plus turns into the close mark on a snappy spring, and the answer
 * springs on its real height while it fades. With reduced motion both jump straight to the end state.
 */
export function FaqMark({ on, className }: { on: boolean; className: string }) {
  const calm = useReducedMotion();
  return (
    <motion.span
      aria-hidden="true"
      initial={false}
      animate={{ rotate: on ? 45 : 0 }}
      transition={calm ? { duration: 0 } : motionTransitions.springSnappy}
      className={className}
    >
      <Plus className="h-4 w-4" />
    </motion.span>
  );
}

export function FaqBody({ id, head, on, children }: { id: string; head: string; on: boolean; children: React.ReactNode }) {
  const calm = useReducedMotion();
  const t = calm ? { duration: 0 } : motionTransitions.springGentle;
  return (
    <motion.div
      id={id}
      role="region"
      aria-labelledby={head}
      inert={!on}
      initial={false}
      animate={{ height: on ? "auto" : 0, opacity: on ? 1 : 0 }}
      transition={t}
      className="overflow-hidden"
    >
      {children}
    </motion.div>
  );
}
