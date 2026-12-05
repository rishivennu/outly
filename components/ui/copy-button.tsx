"use client";
/**
 * R1396 (user 12-05, from the Lightswind catalogue): one copy control for the dashboard and admin. Before this, each
 * screen copied in its own way: some swapped the icon, some only toasted, two failed silently when the browser blocked
 * the clipboard. Now every copy says it worked the same way: the icon turns into a check for a moment, the label reads
 * "Copied" (the button keeps its width, so nothing beside it shifts), a screen reader hears "<what> copied", and a
 * blocked clipboard says so in a toast. Reduced motion: the icon swaps with a short fade, nothing turns or grows.
 */
import { forwardRef, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, Copy, type LucideIcon } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { useToast } from "@/components/shared/Toast";
import { T } from "@/lib/motion/tokens";
import { cn } from "@/lib/utils";

/** How long the check stays before the copy icon comes back. */
export const COPIED_MS = 1800;

/**
 * Put text on the clipboard; true when it got there. Where the Clipboard API is missing or refused (an old webview, a
 * plain-http preview) it tries a hidden text area once, then hands focus back to whatever had it.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* refused: try the fallback below */
  }
  const had = document.activeElement as HTMLElement | null;
  const ta = document.createElement("textarea");
  try {
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.setAttribute("aria-hidden", "true");
    ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
    document.body.appendChild(ta);
    ta.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta.remove();
    had?.focus?.({ preventScroll: true });
  }
}

/** `copied` is true for COPIED_MS after a copy that worked; `copy` resolves to whether it worked. */
export function useCopy(ms = COPIED_MS) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback(
    async (text: string) => {
      const ok = await copyText(text);
      window.clearTimeout(timer.current);
      setCopied(ok);
      if (ok) timer.current = window.setTimeout(() => setCopied(false), ms);
      return ok;
    },
    [ms],
  );
  return { copied, copy };
}

/** The copy icon that turns into a check. Decorative: the button's label or aria-label names the action. */
export function CopyGlyph({ copied, icon: Icon = Copy, className = "h-4 w-4" }: { copied: boolean; icon?: LucideIcon; className?: string }) {
  const reduce = useReducedMotion();
  const fx = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1, transition: T.fade }, exit: { opacity: 0, transition: T.fade } }
    : {
        initial: { opacity: 0, scale: 0.6, rotate: -30 },
        animate: { opacity: 1, scale: 1, rotate: 0, transition: T.menu },
        exit: { opacity: 0, scale: 0.6, transition: T.menuExit },
      };
  return (
    <span className={cn("inline-grid shrink-0 place-items-center", className)} aria-hidden="true">
      <AnimatePresence initial={false}>
        <motion.span key={copied ? "done" : "copy"} className="col-start-1 row-start-1 grid h-full w-full place-items-center" {...fx}>
          {copied ? <Check className="h-full w-full" /> : <Icon className="h-full w-full" />}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

type Props = Omit<ButtonProps, "onClick" | "children" | "asChild"> & {
  /** What goes on the clipboard (a function is read at the moment of the tap). */
  text: string | (() => string);
  /** Visible label. Leave it out for an icon-only button, and give it an aria-label instead. */
  label?: ReactNode;
  copiedLabel?: ReactNode;
  /** Names the thing for the screen-reader line: "Link" is read as "Link copied". */
  what?: string;
  icon?: LucideIcon;
  iconClassName?: string;
  /** Said in a toast when the browser blocks the clipboard. */
  failText?: string;
  onCopied?: () => void;
};

export const CopyButton = forwardRef<HTMLButtonElement, Props>(function CopyButton(
  { text, label, copiedLabel = "Copied", what = "Text", icon, iconClassName, failText = "Couldn't copy. Select it and copy it by hand.", onCopied, ...rest },
  ref,
) {
  const { copied, copy } = useCopy();
  const toast = useToast();
  const run = async () => {
    const ok = await copy(typeof text === "function" ? text() : text);
    if (ok) onCopied?.();
    else toast(failText, "error");
  };
  return (
    <>
      <Button ref={ref} type="button" {...rest} onClick={() => void run()} data-copied={copied ? "" : undefined}>
        <CopyGlyph copied={copied} icon={icon} className={iconClassName} />
        {label !== undefined && (
          // both labels hold the same cell, so the button is as wide as the longer one and never jumps
          <span className="inline-grid">
            <span className={cn("col-start-1 row-start-1", copied && "invisible")}>{label}</span>
            <span className={cn("col-start-1 row-start-1", !copied && "invisible")} aria-hidden={!copied}>{copiedLabel}</span>
          </span>
        )}
      </Button>
      <span role="status" className="sr-only">{copied ? `${what} copied` : ""}</span>
    </>
  );
});
