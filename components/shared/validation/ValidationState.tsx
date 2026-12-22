"use client";
import { createContext, useContext, useMemo } from "react";
import { summarize, type Issue, type IssueSummary } from "@/lib/client/validation-core";

/**
 * R1571: the one place a workflow's issues live while its screen is open. The workflow (Create, a batch, an agent card)
 * computes its issues once from its own state and the last server check, and puts them here; the step row, the
 * action bar, the counts and the fix popup read them from here instead of each checking on its own. A change of
 * caption, account, time or media changes the workflow's state, so this updates on the same render: no refresh.
 */
export interface ValidationValue {
  issues: readonly Issue[];
  summary: IssueSummary;
  /** When the server last checked it (ms), or null when only this browser has. */
  checkedAt: number | null;
  /** Opens the fix popup, optionally on one issue. */
  openResolver: (focusId?: string) => void;
}

const Ctx = createContext<ValidationValue | null>(null);

export function ValidationStateProvider({ issues, checkedAt = null, openResolver, children }: { issues: readonly Issue[]; checkedAt?: number | null; openResolver: (focusId?: string) => void; children: React.ReactNode }) {
  const value = useMemo<ValidationValue>(() => ({ issues, summary: summarize(issues), checkedAt, openResolver }), [issues, checkedAt, openResolver]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The workflow's issues, or null outside one (a component used on its own keeps its old behaviour). */
export const useValidation = () => useContext(Ctx);
