"use client";
import { forwardRef } from "react";
import { AlertCircle, CheckCircle2, ClipboardCheck, Loader2, Lock, RotateCcw } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { actionLabel, type ActionLabels, type ActionState, type ActionView } from "@/lib/client/validation-core";

/**
 * R1571: the one action button for anything that sends, books, approves or runs. Its look comes from the workflow's
 * real checks (lib/client/validation-core actionState), never from a colour picked on the page:
 *   incomplete: neutral, off, says what is missing      approval: amber, "Review & approve", opens the review
 *   error: red tint, "Fix 2 issues", still pressable     ready: solid lime, the one action
 *   processing: spinner, same size, ignores more presses done: success tick, never runs twice
 *   failed: "Try again", what was entered stays          locked: lock icon, the reason, opens the way to unlock
 * Every state also has an icon and words, so colour is never the only signal.
 */
export const STATE_LOOK: Record<ActionState, string> = {
  incomplete: "",
  approval: "bg-warning/15 text-warning-ink ring-1 ring-inset ring-warning/45 hover:bg-warning/25 hover:text-warning-ink",
  error: "bg-destructive/10 text-[hsl(0_72%_38%)] ring-1 ring-inset ring-destructive/40 hover:bg-destructive/15 hover:text-[hsl(0_72%_38%)] dark:text-destructive dark:hover:text-destructive",
  ready: "",
  processing: "",
  done: "bg-success/15 text-success-ink ring-1 ring-inset ring-success/40 hover:bg-success/15 hover:text-success-ink",
  failed: "",
  locked: "text-muted-foreground",
};
const VARIANT: Record<ActionState, ButtonProps["variant"]> = {
  incomplete: "subtle",
  approval: "ghost",
  error: "ghost",
  ready: "lime",
  processing: "lime",
  done: "ghost",
  failed: "danger",
  locked: "subtle",
};
const ICON = { approval: ClipboardCheck, error: AlertCircle, processing: Loader2, done: CheckCircle2, failed: RotateCcw, locked: Lock } as const;

export interface SmartActionButtonProps extends Omit<ButtonProps, "onClick" | "variant" | "children"> {
  view: ActionView;
  labels: ActionLabels;
  /** Runs the action (ready, failed without issues). */
  onRun: () => void;
  /** Opens the fix popup (error, approval, failed with issues). */
  onResolve?: () => void;
  /** Explains a lock and offers the way out (reconnect, upgrade). */
  onLocked?: () => void;
  /** The icon a ready button leads with (Send, CalendarCheck). */
  icon?: React.ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" }>;
  /** Keep the icon after the words (a forward arrow). */
  iconAfter?: boolean;
  /** The id of the line that says why, for screen readers. */
  describedBy?: string;
  labelClassName?: string;
}

export const SmartActionButton = forwardRef<HTMLButtonElement, SmartActionButtonProps>(function SmartActionButton({ view, labels, onRun, onResolve, onLocked, icon: ReadyIcon, iconAfter, describedBy, className, labelClassName, disabled, ...rest }, ref) {
  const s = view.state;
  const label = actionLabel(view, labels);
  const Icon = s === "ready" || s === "incomplete" ? ReadyIcon : ICON[s as keyof typeof ICON];
  // Processing and done stay focusable (aria-disabled) so the focus never jumps; a real `disabled` only when off.
  const off = disabled || s === "incomplete";
  const inert = s === "processing" || s === "done";
  const press = () => {
    if (inert || off) return;
    if (s === "locked") return onLocked?.();
    if (view.resolves && onResolve) return onResolve();
    onRun();
  };
  const count = s === "error" ? view.summary.blocking : s === "approval" ? view.summary.approvals : 0;
  return (
    <Button
      ref={ref}
      type="button"
      variant={VARIANT[s]}
      data-state={s}
      data-smart-action=""
      disabled={off}
      aria-disabled={inert || undefined}
      aria-busy={s === "processing" || undefined}
      aria-haspopup={view.resolves && onResolve ? "dialog" : undefined}
      aria-describedby={describedBy}
      onClick={press}
      className={cn("transition-[background-color,color,box-shadow,transform] duration-200 motion-reduce:transition-none", STATE_LOOK[s], inert && "cursor-default active:scale-100", className)}
      {...rest}
    >
      {Icon && !iconAfter && <Icon className={cn("h-4 w-4 shrink-0", s === "processing" && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />}
      <span className={cn("min-w-0", labelClassName)}>{label}</span>
      {count > 1 && s === "approval" && (
        <span className="grid h-5 min-w-5 place-items-center rounded-full bg-warning/25 px-1 text-[11px] font-bold tabular-nums" aria-hidden="true">
          {count}
        </span>
      )}
      {Icon && iconAfter && <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />}
    </Button>
  );
});

/** "2 issues" beside a step or a card: red with a mark for blocking, amber with a clipboard for approvals. Never colour alone. */
export function ErrorCountIndicator({ blocking, approvals = 0, className, onClick }: { blocking: number; approvals?: number; className?: string; onClick?: () => void }) {
  if (!blocking && !approvals) return null;
  const err = blocking > 0;
  const n = err ? blocking : approvals;
  const text = err ? `${n} ${n === 1 ? "issue" : "issues"}` : `${n} to approve`;
  const Icon = err ? AlertCircle : ClipboardCheck;
  const cls = cn(
    "inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-semibold tabular-nums",
    err ? "bg-destructive/10 text-[hsl(0_72%_38%)] dark:text-destructive" : "bg-warning/15 text-warning-ink",
    className,
  );
  const body = (
    <>
      <Icon className="h-3 w-3" aria-hidden="true" />
      {text}
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className={cn(cls, "outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11")} aria-label={`${text}. Open the fixes`}>
      {body}
    </button>
  ) : (
    <span className={cls}>{body}</span>
  );
}

/** One issue's live state in the popup, as an icon and a word. */
export function ValidationStatusIndicator({ status, className }: { status: "unresolved" | "editing" | "validating" | "resolved" | "failed"; className?: string }) {
  const look = {
    unresolved: { Icon: AlertCircle, text: "Needs a fix", cls: "text-[hsl(0_72%_38%)] dark:text-destructive" },
    editing: { Icon: AlertCircle, text: "Not fixed yet", cls: "text-warning-ink" },
    validating: { Icon: Loader2, text: "Checking", cls: "text-muted-foreground" },
    resolved: { Icon: CheckCircle2, text: "Fixed", cls: "text-success-ink" },
    failed: { Icon: RotateCcw, text: "Didn't work", cls: "text-[hsl(0_72%_38%)] dark:text-destructive" },
  }[status];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 text-xs font-semibold", look.cls, className)} data-fix-status={status}>
      <look.Icon className={cn("h-3.5 w-3.5", status === "validating" && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
      {look.text}
    </span>
  );
}
