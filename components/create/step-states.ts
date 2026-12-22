import { STEPS, type Step } from "./types";
import type { StepCount } from "@/lib/client/validation-core";

/** R1571: what still stands on a step you have reached: issues (red mark), approvals (amber), a write or check running. */
export type StepFlag = "error" | "approval" | "pending" | null;
export function stepFlag(c: StepCount | undefined): StepFlag {
  if (!c) return null;
  return c.blocking ? "error" : c.approvals ? "approval" : c.pending ? "pending" : null;
}

export const stepIndex = (s: Step) => STEPS.findIndex((x) => x.id === s);

/** Pure, so it is tested apart from the screen: what each step shows. */
export function stepStates(step: Step, furthest: Step | undefined, reachable: Record<Step, boolean>, complete?: boolean, counts?: Partial<Record<Step, StepCount>>) {
  const at = stepIndex(step);
  const far = Math.max(at, furthest ? stepIndex(furthest) : at);
  return STEPS.map((s, i) => {
    const state: "done" | "current" | "upcoming" | "blocked" = complete ? "done" : i === at ? "current" : i < far ? "done" : reachable[s.id] ? "upcoming" : "blocked";
    // R1571: leaving a step never completes it. A step reached with something still open on it shows that instead of a tick.
    const flag: StepFlag = complete || i > far ? null : stepFlag(counts?.[s.id]);
    const count = counts?.[s.id];
    return { ...s, i, state, flag, issues: flag === "error" ? count!.blocking : flag === "approval" ? count!.approvals : 0, canGo: !complete && i !== at && reachable[s.id] };
  });
}

/** "25% done": the share of the four steps finished. */
export const donePercent = (step: Step, complete?: boolean) => (complete ? 100 : Math.round((stepIndex(step) / STEPS.length) * 100));
