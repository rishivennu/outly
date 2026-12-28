"use client";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/shared/Sheet";
import { fmt, tzShort } from "@/components/shell/UserContext";
import type { ConflictKind } from "@/lib/schedule/calendar-core";
import type { MovePlan } from "@/lib/calendar/dnd-core";

const WHEN: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
const KIND: Record<string, string> = { frequency: "over your posting limit", week: "over your weekly limit", gap: "sooner than your days between posts", interval: "too close to another post", exact: "at the same time as another post" };

export type PlanConflict = { day: string; kinds: ConflictKind[] };
export type Proposal = { plan: MovePlan; conflicts: PlanConflict[]; unconfirmed: string[]; error: string | null };

/** Every post that changes, From and To; the days that break the creator's rules in words; nothing saves until yes. */
export function MovePlanSheet({ proposal, titleOf, tz, busy, onConfirm, onCancel }: { proposal: Proposal | null; titleOf: (id: string) => string; tz: string; busy: boolean; onConfirm: (confirmedDays: string[]) => void; onCancel: () => void }) {
  const n = proposal?.plan.moves.length ?? 0;
  const clash = !!proposal?.unconfirmed.length;
  return (
    <Sheet open={!!proposal} onOpenChange={(o) => !o && !busy && onCancel()} title={n === 1 ? "Move this post?" : `Move ${n} posts?`} description={`Only these posts change. Times are in ${tzShort(tz)}.`}>
      {proposal && (
        <div className="space-y-5">
          <ol className="max-h-[45vh] space-y-2 overflow-y-auto" aria-label="Posts that move">
            {proposal.plan.moves.map((m) => (
              <li key={m.postId} className="rounded-2xl bg-secondary/50 p-3 hairline">
                <p className="truncate text-sm font-semibold">{titleOf(m.postId)}</p>
                <p className="tabular-nums mt-1 flex flex-wrap items-center gap-x-2 text-sm">
                  <span className="text-muted-foreground">
                    <span className="sr-only">From </span>
                    {fmt(m.from, tz, WHEN)}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="font-semibold">
                    <span className="sr-only">To </span>
                    {fmt(m.to, tz, WHEN)}
                  </span>
                </p>
              </li>
            ))}
          </ol>
          {proposal.conflicts.length > 0 && (
            <div role="alert" className="space-y-2 rounded-2xl bg-warning/10 p-4 text-sm hairline">
              <p className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" /> This goes against your posting rules
              </p>
              <ul className="space-y-1">
                {proposal.conflicts.map((c) => (
                  <li key={c.day}>
                    {fmt(new Date(`${c.day}T12:00:00Z`), "UTC", { weekday: "long", month: "long", day: "numeric" })}: {[...new Set(c.kinds.map((k) => KIND[k] ?? "over your posting limit"))].join(", ")}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {proposal.error && (
            <p role="alert" className="rounded-2xl bg-destructive/5 p-4 text-sm hairline">
              {proposal.error}
            </p>
          )}
          <div className="grid gap-2">
            {!proposal.error && (
              <Button variant="lime" onClick={() => onConfirm(clash ? proposal.unconfirmed : [])} disabled={busy}>
                {busy ? "Moving\u2026" : clash ? (n === 1 ? "Move it anyway" : `Move ${n} posts anyway`) : n === 1 ? "Move it" : `Move ${n} posts`}
              </Button>
            )}
            <Button variant="ghost" onClick={onCancel} disabled={busy}>
              {proposal.error ? "Close" : "Cancel"}
            </Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
