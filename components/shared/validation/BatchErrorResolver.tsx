"use client";
import { useEffect, useState } from "react";
import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { groupIssues, resolverProgress, fixStatus, type FixStatus, type Issue, type IssueGroup } from "@/lib/client/validation-core";
import { ResolutionSection, SmartErrorResolutionModal } from "./SmartErrorResolutionModal";
import { ValidationStatusIndicator } from "./SmartActionButton";

export interface BatchAction {
  label: string;
  onRun: () => void;
  icon?: React.ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" }>;
  primary?: boolean;
  disabled?: boolean;
}

/**
 * R1571: a batch's fixes, grouped by problem ("8 posts missing captions", "2 times in the past") instead of one line
 * per video. Each group has the one action that fixes all of it (write the missing captions, retry the uploads) and
 * only touches the videos in that group: a caption that checks out is never written again. Each video in a group
 * shows its own state as the checks run again, and the popup stays open until every group checks out.
 */
export function BatchErrorResolver({ open, onClose, opened, live, checking, scope, actionsFor, itemFix, online = true }: {
  open: boolean;
  onClose: () => void;
  /** The issues when the popup opened. */
  opened: readonly Issue[];
  /** The same checks now. */
  live: readonly Issue[];
  /** Ids whose fix is running (a caption being written, an upload retried). */
  checking: ReadonlySet<string>;
  scope?: string;
  /** The group's own actions: one press fixes every video in it. */
  actionsFor: (g: IssueGroup, open: Issue[]) => BatchAction[];
  /** A fix for one video, right in its line (a new time). */
  itemFix?: (i: Issue) => React.ReactNode;
  online?: boolean;
}) {
  const [seen, setSeen] = useState<Issue[]>(() => opened.filter((i) => i.severity === "blocking"));
  useEffect(() => {
    if (open) setSeen(opened.filter((i) => i.severity === "blocking"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  // A problem that turns up while open (a caption that couldn't be written) joins its group.
  useEffect(() => {
    const add = live.filter((i) => i.severity === "blocking" && !seen.some((s) => s.id === i.id));
    if (add.length) setSeen((s) => [...s, ...add]);
  }, [live, seen]);

  const track = { touched: new Set<string>(), checking, failed: new Map<string, string>() };
  const progress = resolverProgress(seen, live.filter((i) => i.severity !== "warning"), track);
  const st = (i: Issue): FixStatus => fixStatus(i.id, live, track);
  const worst = (xs: FixStatus[]): FixStatus => (["failed", "validating", "editing", "unresolved"] as const).find((s) => xs.includes(s)) ?? "resolved";
  const groups = groupIssues(seen);

  return (
    <SmartErrorResolutionModal open={open} onClose={onClose} progress={progress} dirty={false} onSave={onClose} scope={scope} saveLabel="Done" saveNote="Every video checks out. Nothing is booked until you press Schedule.">
      {groups.map((g) => {
        const still = g.items.filter((i) => st(i) !== "resolved");
        const actions = actionsFor(g, still);
        return (
          <ResolutionSection key={g.key} id={`fix-${g.kind}`} title={g.label} status={worst(g.items.map(st))} icon={<AlertCircle className="h-5 w-5 shrink-0 text-[hsl(0_72%_38%)] dark:text-destructive" aria-hidden="true" />}>
            {actions.length > 0 && still.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {actions.map((a) => (
                  <Button key={a.label} variant={a.primary ? "primary" : "subtle"} size="sm" className="min-h-11" onClick={a.onRun} disabled={a.disabled || !online}>
                    {a.icon && <a.icon className="h-4 w-4" aria-hidden="true" />} {a.label}
                  </Button>
                ))}
              </div>
            )}
            <ul className="grid gap-1.5">
              {g.items.map((i) => (
                <li key={i.id} className="rounded-2xl bg-background/60 px-3 py-2 hairline">
                  <div className="flex min-h-9 items-center gap-2">
                    <p className="min-w-0 flex-1 text-[13px] leading-snug [overflow-wrap:anywhere]">{i.message}</p>
                    <ValidationStatusIndicator status={st(i)} />
                  </div>
                  {itemFix && st(i) !== "resolved" && itemFix(i)}
                </li>
              ))}
            </ul>
          </ResolutionSection>
        );
      })}
    </SmartErrorResolutionModal>
  );
}
