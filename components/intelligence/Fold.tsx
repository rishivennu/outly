"use client";
import { createContext, useContext } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * R1384: every Content Intelligence section is a card that folds. The view owns which cards are open (FoldProvider);
 * a card rendered on its own, outside the view, is simply open with no switch. The height eases with grid rows, so
 * nothing is measured in JS, and a folded body is inert: out of the tab order and away from screen readers.
 * R1553: inside the view each card sits in a section whose heading is the h2, so the card's title is an h3.
 */
type FoldApi = { isOpen: (id: string) => boolean; toggle: (id: string) => void };
const FoldContext = createContext<FoldApi | null>(null);
export const FoldProvider = FoldContext.Provider;
/** R1553: for a card that folds its own way (the summary cards), so Expand all and #hash links reach it too. */
export const useFolds = () => useContext(FoldContext);

const chip = "whitespace-nowrap rounded-full bg-secondary/70 px-2.5 py-1 text-xs font-semibold tracking-normal hairline";

/**
 * The title alone names the button (and the section); the summary and status describe it. `summaryFoldedOnly` is for
 * a card whose open body starts with the same sentence.
 */
export function IntelFold({ id, title, summary, status, summaryFoldedOnly = false, children, className }: { id: string; title: string; summary?: React.ReactNode; status?: React.ReactNode; summaryFoldedOnly?: boolean; children: React.ReactNode; className?: string }) {
  const folds = useContext(FoldContext);
  if (!folds) {
    return (
      <section aria-labelledby={id} className={cn("glass rounded-[28px] p-5 sm:p-6", className)}>
        <h2 id={id} className="text-lg font-semibold tracking-tight">{title}</h2>
        <div className="mt-1.5">{children}</div>
      </section>
    );
  }
  const open = folds.isOpen(id);
  const line = summary && !(summaryFoldedOnly && open) ? summary : null;
  const described = [line ? `${id}-summary` : "", status ? `${id}-status` : ""].filter(Boolean).join(" ") || undefined;
  return (
    <section aria-labelledby={id} data-fold={open ? "open" : "closed"} className={cn("glass min-w-0 rounded-[28px]", className)}>
      <h3 className="text-lg font-semibold tracking-tight">
        {/* One status element: under the line on a phone, beside the title from sm, so it is read once. */}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          aria-labelledby={id}
          aria-describedby={described}
          onClick={() => folds.toggle(id)}
          className="grid min-h-11 w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 rounded-[28px] px-5 py-4 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:px-6 [@media(hover:hover)]:hover:bg-secondary/30"
        >
          <span className="col-start-1 row-start-1 min-w-0">
            <span id={id} className="block">{title}</span>
            {line && <span id={`${id}-summary`} className="mt-0.5 line-clamp-2 block break-words text-[13px] font-normal leading-snug tracking-normal text-muted-foreground">{line}</span>}
          </span>
          {status && <span id={`${id}-status`} className={cn(chip, "col-start-1 row-start-2 mt-1.5 justify-self-start sm:col-start-2 sm:row-start-1 sm:mt-0.5")}>{status}</span>}
          <ChevronDown aria-hidden="true" className={cn("col-start-2 row-start-1 mt-1 h-5 w-5 text-muted-foreground transition-transform duration-menu motion-reduce:transition-none sm:col-start-3", open && "rotate-180")} strokeWidth={1.8} />
        </button>
      </h3>
      <div
        id={`${id}-body`}
        inert={!open || undefined}
        className={cn("grid transition-[grid-template-rows,opacity] duration-menu motion-reduce:transition-none", open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="px-5 pb-5 sm:px-6 sm:pb-6">{children}</div>
        </div>
      </div>
    </section>
  );
}
