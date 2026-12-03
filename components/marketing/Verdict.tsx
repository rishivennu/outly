import { Check, CircleHelp, Minus, X } from "lucide-react";
import { CELL_LABEL, type Cell } from "@/lib/marketing/comparison";
import { cn } from "@/lib/utils";

const MARK: Record<Cell, { Icon: typeof Check; tone: string; chip: string }> = {
  yes: { Icon: Check, tone: "pill-ink-ok", chip: "cmp-yes" },
  no: { Icon: X, tone: "pill-ink-bad", chip: "cmp-no" },
  partial: { Icon: Minus, tone: "pill-ink-warn", chip: "cmp-partial" },
  unknown: { Icon: CircleHelp, tone: "text-muted-foreground", chip: "cmp-unknown" },
};

/**
 * R1358: one answer on a /compare page: the same chip and word as the table on the landing page (Yes, No, Partly,
 * Unverified). The word carries the meaning; the icon and its colour only repeat it.
 */
export function Verdict({ value }: { value: Cell }) {
  const { Icon, tone, chip } = MARK[value];
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("cmp-chip cmp-chip-sm", chip)}>
        <Icon className="h-3 w-3" strokeWidth={3} aria-hidden="true" focusable="false" />
      </span>
      <span className={cn("text-[14px] font-semibold", tone)}>{CELL_LABEL[value]}</span>
    </span>
  );
}
