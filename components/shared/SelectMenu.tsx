"use client";
import { useId, useRef, useState, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { POP_PANEL } from "./PopMenu";

/**
 * R1618 (user, 12-29: "smooth motion for the dropdowns too"): the one small picker that stands in for a native
 * <select> on the creator pages. A native list cannot animate and looks different on every system; this one opens
 * from its button with the app's menu motion (globals.css, every popover), lists the choices as a listbox (arrows,
 * Home, End, Escape, the picked one ticked and focused), and only reports the choice, like a select's onChange.
 */
export type SelectOption<V extends string = string> = { value: V; label: string; sub?: string; icon?: ReactNode; disabled?: boolean };

const RING = "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
/** The default face: a 44px pill like the other toolbar controls. */
export const SELECT_PILL = cn("inline-flex h-11 min-w-0 max-w-full items-center gap-2 rounded-full bg-card pl-3.5 pr-2.5 text-[13px] font-medium text-foreground hairline transition-colors duration-hover disabled:cursor-not-allowed disabled:opacity-60 [@media(hover:hover)]:hover:bg-secondary", RING);

export function SelectMenu<V extends string>({
  value,
  options,
  onChange,
  label,
  face,
  className,
  panelClassName,
  align = "start",
  disabled,
  title,
  chevron = true,
  testId,
}: {
  value: V;
  options: readonly SelectOption<V>[];
  onChange: (v: V) => void;
  /** What is being chosen ("Sort", "Platform"): the button's name with the current choice, and the list's name. */
  label: string;
  /** A face of your own (the button's content); the chevron is added after it. Default: icon and label of the choice. */
  face?: ReactNode;
  className?: string;
  panelClassName?: string;
  align?: "start" | "center" | "end";
  disabled?: boolean;
  title?: string;
  chevron?: boolean;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const current = options.find((o) => o.value === value) ?? options[0];
  const rows = () => Array.from(list.current?.querySelectorAll<HTMLButtonElement>("[role=option]:not([disabled])") ?? []);
  const onKey = (e: React.KeyboardEvent) => {
    const r = rows();
    if (!r.length) return;
    const i = r.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: r.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    r[(to + r.length) % r.length]?.focus();
  };
  if (!current) return null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" disabled={disabled} aria-haspopup="listbox" aria-label={`${label}: ${current.label}`} title={title} data-testid={testId} className={cn(SELECT_PILL, className)}>
          {face ?? (
            <>
              {current.icon}
              <span className="min-w-0 truncate">{current.label}</span>
            </>
          )}
          {chevron && <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-menu motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align={align}
          sideOffset={6}
          collisionPadding={12}
          data-lenis-prevent
          className={cn(POP_PANEL, "w-[max(var(--radix-popover-trigger-width),12rem)] max-w-[min(92vw,20rem)]", panelClassName)}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (rows().find((r) => r.getAttribute("aria-selected") === "true") ?? rows()[0])?.focus();
          }}
        >
          <div ref={list} id={id} role="listbox" aria-label={label} onKeyDown={onKey}>
            {options.map((o) => {
              const on = o.value === current.value;
              return (
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={on}
                  disabled={o.disabled}
                  onClick={() => {
                    setOpen(false);
                    if (!on) onChange(o.value);
                  }}
                  className={cn("flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-3 text-left text-[13.5px] transition-colors duration-hover disabled:cursor-not-allowed disabled:opacity-50 [@media(hover:hover)]:hover:bg-secondary/70", on && "bg-secondary/80 font-semibold", RING)}
                >
                  {o.icon}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{o.label}</span>
                    {o.sub && <span className="block truncate text-[12px] font-normal text-muted-foreground">{o.sub}</span>}
                  </span>
                  {on && <Check className="h-4 w-4 shrink-0" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
