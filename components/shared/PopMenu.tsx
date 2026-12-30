"use client";
import { useRef, useState, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, MoreHorizontal, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * R1552 (12-21): one small "more options" menu for any card. The items are buttons in a role="menu"; arrows, Home and
 * End move between them, Escape closes and focus goes back to the trigger. A destructive item says so in its word and
 * its colour, and callers still confirm before acting.
 * R1578: items with `checked` are one choice among them (menuitemradio, a tick on the chosen one); `icon`, `side` and
 * `testId` dress the trigger for a menu that is not "more options" (the Editor's safe-area guides).
 * R1624: `children` is the trigger's own content (a pill that says what is chosen: a date range, a sort order), with
 * a chevron after it; `label` then names what it changes.
 */
export type PopMenuItem = { id: string; label: string; icon?: LucideIcon; danger?: boolean; disabled?: boolean; checked?: boolean; onSelect: () => void };

const RING = "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
export const POP_PANEL = "z-[65] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto overscroll-contain rounded-[20px] border border-border/60 bg-card p-1.5 shadow-xl outline-none";
const ROW = cn("flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-3 text-left text-[13.5px] font-medium transition-colors duration-hover disabled:cursor-not-allowed disabled:opacity-50 [@media(hover:hover)]:hover:bg-secondary/70", RING);

export function PopMenu({ label, items, className, align = "end", side = "bottom", icon: Icon = MoreHorizontal, testId, children }: { label: string; items: PopMenuItem[]; className?: string; align?: "start" | "end"; side?: "top" | "bottom"; icon?: LucideIcon; testId?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const rows = () => Array.from(panel.current?.querySelectorAll<HTMLButtonElement>("[role^=menuitem]:not([disabled])") ?? []);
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
        <button type="button" aria-label={label} aria-haspopup="menu" data-testid={testId} className={cn(children ? "group/pm inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-sm font-semibold transition-colors duration-200 [@media(hover:hover)]:hover:bg-secondary/70" : "grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors [@media(hover:hover)]:hover:bg-secondary/70 [@media(hover:hover)]:hover:text-foreground", RING, className)}>
          {children ? (
            <>
              {children}
              <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]/pm:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
            </>
          ) : (
            <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={12}
          data-lenis-prevent
          className={cn(POP_PANEL, "w-[min(88vw,15rem)]")}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (panel.current?.querySelector<HTMLElement>("[aria-checked=true]") ?? rows()[0])?.focus();
          }}
        >
          <div ref={panel} role="menu" aria-label={label} onKeyDown={onKey}>
            {items.map((it) => {
              const Icon = it.icon;
              return (
                <button
                  key={it.id}
                  type="button"
                  role={it.checked === undefined ? "menuitem" : "menuitemradio"}
                  aria-checked={it.checked}
                  disabled={it.disabled}
                  onClick={() => {
                    setOpen(false);
                    it.onSelect();
                  }}
                  className={cn(ROW, it.danger && "text-destructive")}
                >
                  {Icon && <Icon className={cn("h-4 w-4 shrink-0", it.danger ? "text-destructive" : "text-muted-foreground")} aria-hidden="true" />}
                  <span className="min-w-0 flex-1">{it.label}</span>
                  {it.checked && <Check className="h-4 w-4 shrink-0 text-foreground" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
