"use client";
import { useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { MoreHorizontal, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * R1552 (12-21): one small "more options" menu for any card. The items are buttons in a role="menu"; arrows, Home and
 * End move between them, Escape closes and focus goes back to the trigger. A destructive item says so in its word and
 * its colour, and callers still confirm before acting.
 */
export type PopMenuItem = { id: string; label: string; icon?: LucideIcon; danger?: boolean; disabled?: boolean; onSelect: () => void };

const RING = "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
export const POP_PANEL = "z-[65] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto overscroll-contain rounded-[20px] border border-border/60 bg-card p-1.5 shadow-xl outline-none";
const ROW = cn("flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-3 text-left text-[13.5px] font-medium transition-colors duration-hover disabled:cursor-not-allowed disabled:opacity-50 [@media(hover:hover)]:hover:bg-secondary/70", RING);

export function PopMenu({ label, items, className, align = "end" }: { label: string; items: PopMenuItem[]; className?: string; align?: "start" | "end" }) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const rows = () => Array.from(panel.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not([disabled])") ?? []);
  const onKey = (e: React.KeyboardEvent) => {
    const list = rows();
    if (!list.length) return;
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: list.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    list[(to + list.length) % list.length]?.focus();
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={label} aria-haspopup="menu" className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors [@media(hover:hover)]:hover:bg-secondary/70 [@media(hover:hover)]:hover:text-foreground", RING, className)}>
          <MoreHorizontal className="h-[18px] w-[18px]" aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align={align}
          sideOffset={6}
          collisionPadding={12}
          data-lenis-prevent
          className={cn(POP_PANEL, "w-[min(88vw,15rem)]")}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            rows()[0]?.focus();
          }}
        >
          <div ref={panel} role="menu" aria-label={label} onKeyDown={onKey}>
            {items.map((it) => {
              const Icon = it.icon;
              return (
                <button
                  key={it.id}
                  type="button"
                  role="menuitem"
                  disabled={it.disabled}
                  onClick={() => {
                    setOpen(false);
                    it.onSelect();
                  }}
                  className={cn(ROW, it.danger && "text-destructive")}
                >
                  {Icon && <Icon className={cn("h-4 w-4 shrink-0", it.danger ? "text-destructive" : "text-muted-foreground")} aria-hidden="true" />}
                  {it.label}
                </button>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
