"use client";
import { useEffect, useId, useState } from "react";
import { motion } from "framer-motion";
import { AlertCircle, Check, ChevronLeft, ClipboardCheck, Loader2, Lock } from "lucide-react";
import { ErrorCountIndicator } from "@/components/shared/validation/SmartActionButton";
import type { StepCount } from "@/lib/client/validation-core";
import { cn } from "@/lib/utils";
import { STEPS, type Step } from "./types";
import { createFont } from "./font";
import { T } from "@/lib/motion/tokens";
import { CaptionRunPill } from "./captions/CaptionRun";

/**
 * 1170: the one progress indicator for all four creation steps (it replaced the 200px JourneyRail and the
 * tablet JourneyBar). A slim row of four numbered steps on a thin line from 768px; below that one 44px line,
 * "Step 2 of 4" with four short segments (R1484). Kept visually secondary: no cards, about 48px tall.
 *
 * A step is done once the creator has moved past it (`furthest`), and stays done when they go back. Done
 * steps can be revisited; a step whose requirements are not met says why (`blocked`) instead of doing nothing.
 */
export interface StepProgressProps {
  step: Step;
  /** The furthest step reached this session; everything before it shows as done. */
  furthest?: Step;
  /** Which steps can be opened right now. */
  reachable: Record<Step, boolean>;
  /** Why a step can't be opened yet, in plain words. Shown when it is pressed. */
  blocked?: Partial<Record<Step, string>>;
  onGo: (s: Step) => void;
  /** The post was sent or booked: every step is done and nothing is clickable. */
  complete?: boolean;
  /** Small draft controls at the end of the row (sync status, Start over). */
  trailing?: React.ReactNode;
  /** R1523: one small control at the end of the phone row (Step 1's Start over), after the segments. */
  phoneTrailing?: React.ReactNode;
  /** R1571: what is still open on each step (lib/client/validation-core stepCounts), shown beside the steps reached. */
  counts?: Partial<Record<Step, StepCount>>;
  /** Opens the fixes for a step's open issues. */
  onIssues?: (s: Step) => void;
  className?: string;
}

// The pure step logic lives apart (no fonts or motion), so tests import it without the screen.
import { donePercent, stepIndex, stepStates } from "./step-states";
export { donePercent, stepIndex, stepStates };

/** R1571: the words a flagged step adds for screen readers. */
const FLAG_SR = { error: (n: number) => `, ${n} ${n === 1 ? "issue" : "issues"} to fix`, approval: (n: number) => `, ${n} to approve`, pending: () => ", still being written" } as const;

export function StepProgress({ step, furthest, reachable, blocked, onGo, complete, trailing, phoneTrailing, counts, onIssues, className }: StepProgressProps) {
  const items = stepStates(step, furthest, reachable, complete, counts);
  const flagged = items.filter((s) => s.flag === "error" || s.flag === "approval");
  const at = stepIndex(step);
  const [why, setWhy] = useState<string | null>(null);
  const whyId = useId();
  useEffect(() => setWhy(null), [step]);
  const current = items[at];
  const back = !complete && at > 0 && reachable[STEPS[at - 1].id] ? STEPS[at - 1] : null;
  const pct = donePercent(step, complete);

  const press = (s: (typeof items)[number]) => {
    if (s.canGo) return onGo(s.id);
    if (s.state === "current" || complete) return;
    setWhy(blocked?.[s.id] ?? `Finish ${current.label} first.`);
  };

  return (
    <nav aria-label="Creation steps" data-testid="step-progress" className={cn(createFont.variable, "font-create", className)}>
      {/* Phones: one line, the step in words and four short segments, never four squeezed labels. */}
      <div className="md:hidden">
        <div className="flex min-h-11 items-center gap-2">
          {back && (
            <button type="button" onClick={() => onGo(back.id)} className="-ml-2 grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-secondary" aria-label={`Back to ${back.label}`}>
              <ChevronLeft className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
          <p className="min-w-0 flex-1 truncate text-[13px] font-semibold tracking-[-0.005em]" aria-current="step">
            <span className="tabular-nums">Step {complete ? STEPS.length : at + 1} of {STEPS.length}</span>
            <span className="text-muted-foreground" aria-hidden="true"> · </span>
            <span>{complete ? "Sent" : current.label}</span>
            <span className="sr-only">. {complete ? "Every step is done." : current.hint}</span>
          </p>
          <span className="flex shrink-0 items-center gap-1" role="progressbar" aria-label="Creation progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-valuetext={`${pct}% done`}>
            {items.map((it) => {
              // R1571: a step left with something open is not shown as done.
              const s = { ...it, state: it.flag && it.state === "done" ? ("open" as const) : it.state };
              return <span key={s.id} className={cn("h-1.5 rounded-full transition-colors duration-200 motion-reduce:transition-none", phoneTrailing ? "w-4" : "w-5", s.flag === "error" && s.state !== "current" ? "bg-destructive/70" : s.flag === "approval" && s.state !== "current" ? "bg-warning/80" : s.state === "current" ? "bg-lime" : s.state === "done" ? "bg-success/70" : "bg-secondary hairline")} />;
            })}
          </span>
          {/* R1571: on a phone the one count that matters most, beside the segments; it opens the fixes. */}
          {flagged[0] && <ErrorCountIndicator blocking={items.reduce((n, s) => n + (s.flag === "error" ? s.issues : 0), 0)} approvals={items.reduce((n, s) => n + (s.flag === "approval" ? s.issues : 0), 0)} onClick={onIssues ? () => onIssues(flagged[0].id) : undefined} />}
          {phoneTrailing && (
            <>
              <span className="ml-1 h-5 w-px shrink-0 bg-border" aria-hidden="true" />
              {phoneTrailing}
            </>
          )}
        </div>
        {step === "story" && <CaptionRunPill />}
      </div>

      {/* Tablet and up: all four steps in one slim row, labels never cut; the rail status drops to its own line when it does not fit. */}
      <div className="hidden min-h-12 flex-wrap items-center gap-x-4 gap-y-1 md:flex">
        <ol className="flex min-w-0 flex-[1_0_auto] items-center">
          {items.map((s, i) => {
            const on = s.state === "current";
            // R1571: a step with something open is never shown as done, however it was left.
            const done = s.state === "done" && !s.flag;
            return (
              <li key={s.id} className={cn("flex items-center", i < items.length - 1 && "flex-1")}>
                <button
                  type="button"
                  onClick={() => press(s)}
                  aria-current={on ? "step" : undefined}
                  aria-disabled={!s.canGo || undefined}
                  aria-describedby={why && !s.canGo && !on ? whyId : undefined}
                  title={s.canGo ? `Go to ${s.label}` : !on && !complete ? (blocked?.[s.id] ?? undefined) : undefined}
                  className={cn(
                    "group flex min-h-11 shrink-0 items-center gap-2 rounded-full py-1 pl-1 pr-2.5 text-left outline-none transition-colors duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                    // R1364: the step you are on sits on a faint lime wash, so it reads at a glance without a second colour.
                    s.canGo ? "cursor-pointer [@media(hover:hover)]:hover:bg-secondary/70" : on ? "cursor-default bg-[hsl(var(--lime)/0.12)]" : "cursor-not-allowed",
                  )}
                >
                  <span
                    className={cn(
                      "grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums transition-colors duration-200 motion-reduce:transition-none",
                      // 1212: lime for the step you are on, deep green with a check once it is done, a quiet lock until it opens.
                      on ? "lime-bg ring-2 ring-[hsl(var(--lime)/0.35)]" : done ? "bg-[#173A24] text-white" : s.flag === "error" ? "bg-destructive/10 text-[hsl(0_72%_38%)] ring-1 ring-inset ring-destructive/40 dark:text-destructive" : s.flag === "approval" ? "bg-warning/20 text-warning-ink ring-1 ring-inset ring-warning/45" : "bg-secondary text-muted-foreground hairline",
                    )}
                    aria-hidden="true"
                  >
                    {s.flag === "error" && !on ? <AlertCircle className="h-3.5 w-3.5" strokeWidth={2.5} /> : s.flag === "approval" && !on ? <ClipboardCheck className="h-3 w-3" strokeWidth={2.5} /> : s.flag === "pending" && !on ? <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" /> : done ? <Check className="h-3 w-3" strokeWidth={3} /> : s.state === "blocked" ? <Lock className="h-2.5 w-2.5" /> : s.n}
                  </span>
                  <span className="min-w-0">
                    <span className={cn("block whitespace-nowrap text-[13px] font-semibold leading-tight tracking-[-0.01em]", on ? "text-foreground" : "text-muted-foreground")}>
                      <span className="sr-only">Step {s.i + 1}: </span>
                      {s.label}
                    </span>
                    {!done && (
                      <span className={cn("hidden whitespace-nowrap text-xs leading-tight lg:block", on ? "text-muted-foreground" : "text-muted-foreground/80")}>
                        {s.hint}
                      </span>
                    )}
                    <span className="sr-only">{done ? ", done" : s.flag && !on ? FLAG_SR[s.flag](s.issues) : on ? ", current step" : s.state === "blocked" ? ", not available yet" : ""}</span>
                  </span>
                </button>
                {(s.flag === "error" || s.flag === "approval") && <ErrorCountIndicator className="ml-1" blocking={s.flag === "error" ? s.issues : 0} approvals={s.flag === "approval" ? s.issues : 0} onClick={onIssues ? () => onIssues(s.id) : undefined} />}
                {i < items.length - 1 && (
                  <span className="relative mx-1.5 h-px min-w-3 flex-1 bg-border lg:mx-2.5" aria-hidden="true">
                    <motion.span className="absolute inset-0 origin-left bg-[#173A24]/70" initial={false} animate={{ scaleX: done || complete ? 1 : 0 }} transition={T.fill} />
                  </span>
                )}
              </li>
            );
          })}
        </ol>
        {step === "story" && <CaptionRunPill className="mt-0 hidden shrink-0 lg:inline-flex" />}
        {trailing && <div className="ml-auto hidden shrink-0 items-center gap-1 border-l border-border/70 pl-3 xl:flex">{trailing}</div>}
      </div>
      <p id={whyId} role="status" aria-live="polite" className={cn("text-xs text-muted-foreground", why ? "mt-1" : "sr-only")}>
        {why ?? ""}
      </p>
    </nav>
  );
}
