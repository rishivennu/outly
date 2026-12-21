"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";

type TriggerProps = {
  ref: React.RefObject<HTMLButtonElement | null>;
  onClick: () => void;
  "aria-expanded": boolean;
  "aria-controls": string;
  "aria-haspopup": "dialog";
};

/**
 * R1558: a small panel under a button (Filters, More, a month day's posts). Opens with focus inside it, Escape or a
 * click outside closes it, and closing it from the keyboard or a pick puts focus back on the button.
 */
export function Popover({ label, trigger, children, align = "start", className, panelClassName }: {
  label: string;
  trigger: (p: TriggerProps) => React.ReactNode;
  children: (close: () => void) => React.ReactNode;
  align?: "start" | "end";
  className?: string;
  panelClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const btn = useRef<HTMLButtonElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("input, select, button, a[href], [tabindex]:not([tabindex='-1'])")?.focus();
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open, close]);
  return (
    <div
      ref={box}
      className={cn("relative", className)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          close();
        }
      }}
      onBlur={(e) => {
        if (open && e.relatedTarget && !box.current?.contains(e.relatedTarget as Node)) close(false);
      }}
    >
      {trigger({ ref: btn, onClick: () => setOpen((o) => !o), "aria-expanded": open, "aria-controls": id, "aria-haspopup": "dialog" })}
      {open && (
        <div
          ref={panel}
          id={id}
          role="dialog"
          aria-label={label}
          className={cn(
            "absolute top-full z-40 mt-2 rounded-2xl bg-popover p-3 text-popover-foreground shadow-xl hairline animate-in fade-in-0 zoom-in-95 motion-reduce:animate-none",
            align === "end" ? "right-0" : "left-0",
            panelClassName,
          )}
        >
          {children(() => close())}
        </div>
      )}
    </div>
  );
}
