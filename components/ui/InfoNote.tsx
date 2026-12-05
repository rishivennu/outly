"use client";
import { useId, useState } from "react";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * R1399: the method sentence a card used to print under its heading ("medians, not averages", "never added up"), now
 * one tap away. The card keeps its short line; the full note opens in place under a 44px "How this is counted" button
 * (a tap, not a hover, so it works on a phone) and closes the same way. A closed note is `hidden`: out of the tab
 * order and away from screen readers until asked for. The app has the same control with the same words
 * (ui/components/InfoNote.kt), so a note reads the same on both.
 */
export function InfoNote({ children, label = "How this is counted", className }: { children: React.ReactNode; label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className={cn("min-w-0", className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="-ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
        {label}
      </button>
      <div id={id} hidden={!open} className="mt-1 max-w-2xl rounded-2xl bg-secondary/50 p-3 text-[13px] leading-relaxed text-muted-foreground hairline">
        {children}
      </div>
    </div>
  );
}
