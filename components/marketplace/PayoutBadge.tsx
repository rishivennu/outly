import { AlertTriangle, Check, Clock, Lock, Minus, Undo2 } from "lucide-react";
import type { PayoutLabel } from "@/lib/marketplace/core";
import { cn } from "@/lib/utils";

/*
 * R1597 a payout state exactly as Razorpay reports it (core.payoutLabel): an icon AND words, never colour alone.
 * Server-safe (no hooks), so studio and admin pages both draw it.
 */
const ICON = { dash: Minus, clock: Clock, lock: Lock, check: Check, alert: AlertTriangle, undo: Undo2 } as const;
const TONE = {
  neutral: "bg-secondary text-muted-foreground",
  progress: "bg-accent/15 pill-ink-info",
  hold: "bg-warning/15 pill-ink-warn",
  done: "bg-success/15 pill-ink-ok",
  bad: "bg-destructive/15 pill-ink-bad",
} as const;

export function PayoutBadge({ label, note, className }: { label: PayoutLabel; note?: string; className?: string }) {
  const Icon = ICON[label.icon] ?? Minus;
  return (
    <span className={cn("inline-flex flex-col gap-0.5", className)}>
      <span className={cn("inline-flex min-h-6 items-center gap-1.5 self-start rounded-full px-2.5 py-0.5 text-[12px] font-medium", TONE[label.tone] ?? TONE.neutral)}>
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {label.text}
      </span>
      {(label.detail || note) && <span className="text-[12px] leading-snug text-muted-foreground [overflow-wrap:anywhere]">{label.detail || note}</span>}
    </span>
  );
}
