"use client";
import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Sheet } from "@/components/shared/Sheet";
import { cn } from "@/lib/utils";
import { StatusText } from "./bits";
import type { CardShape, CardSummary } from "./workspace-core";

const ROW = "flex min-h-11 w-full min-w-0 items-center gap-3 rounded-[20px] bg-card px-4 py-2 text-left text-[13px] hairline transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * R1566: how an execution card sits in the chat. In full on desktop and tablets. On a phone it is one line with the
 * status and what the card holds: a tap opens it in place, and work that waits for a yes opens in a bottom sheet
 * with its own Approve button. A folded card stays mounted, so a change that is running keeps reading its progress
 * and the line keeps up with it.
 */
export function ExecCard({ shape, summary, title, children }: { shape: CardShape; summary: CardSummary; title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (shape === "full") return <>{children}</>;
  const sheet = shape === "sheet";
  return (
    <div className="min-w-0">
      <button type="button" className={ROW} aria-expanded={sheet ? undefined : open} aria-controls={sheet ? undefined : id} aria-haspopup={sheet ? "dialog" : undefined} onClick={() => setOpen((v) => !v)}>
        <StatusText tone={summary.tone} label={summary.label} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{summary.line}</span>
        {sheet ? (
          <span className="lime-bg shrink-0 rounded-full px-3 py-1 text-[13px] font-semibold">Review</span>
        ) : (
          <>
            <span className="sr-only">{open ? "Hide details" : "Show details"}</span>
            <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground motion-safe:transition-transform motion-safe:duration-200", open && "rotate-180")} aria-hidden />
          </>
        )}
      </button>
      {!sheet && (
        <div id={id} hidden={!open} className="mt-2 min-w-0 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1 motion-safe:duration-200">
          {children}
        </div>
      )}
      <Sheet open={sheet && open} onOpenChange={setOpen} title={title}>
        {sheet ? <div className="pt-2">{children}</div> : null}
      </Sheet>
    </div>
  );
}
