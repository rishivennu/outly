"use client";
import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { PresenceBoundary } from "@/components/shared/PresenceBoundary";
import { Button } from "@/components/ui/button";
import { T, FX } from "@/lib/motion/tokens";

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  busy?: boolean;
  tone?: "danger" | "primary";
  onConfirm: () => void;
  /** optional content between the text and the buttons (e.g. a softer alternative) */
  extra?: React.ReactNode;
  /** "wide" fits a small form (e.g. an email composer) */
  size?: "default" | "wide";
  /** Confirm stays off until the caller's precondition holds (e.g. "I checked the preview"). */
  disabled?: boolean;
  /** R1398 "stack": a checkout look, the confirm button full width with the way back under it. */
  layout?: "row" | "stack";
  /** An icon before the confirm label (stack only). */
  confirmIcon?: React.ReactNode;
}

/**
 * Small glass confirmation for destructive actions. Radix gives it the focus
 * trap, Escape handling and aria-modal; the cancel button keeps initial focus.
 */
export function ConfirmDialog({ open, onOpenChange, title, body, confirmLabel, cancelLabel = "Keep it", busy, tone = "danger", onConfirm, extra, size = "default", disabled = false, layout = "row", confirmIcon }: Props) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div className="fixed inset-0 z-[70] bg-foreground/35 backdrop-blur-[3px]" {...FX.scrim} />
            </Dialog.Overlay>
            {/* Centred by a grid wrapper, not translate classes: framer-motion writes its own inline
                transform for y/scale, which wiped -translate-x/-y and pushed the card off-screen on phones. */}
            <Dialog.Content asChild forceMount>
              <div
                className="kb-fit fixed inset-0 z-[71] grid place-items-center overflow-y-auto p-4 pb-[max(1rem,var(--sa-b))]"
                data-lenis-prevent
                onPointerDown={(e) => { if (e.target === e.currentTarget && !busy) onOpenChange(false); }}
              >
                <motion.div
                  {...FX.dialog}
                  className={`glass-strong w-full ${size === "wide" ? "max-w-[580px]" : "max-w-[420px]"} rounded-[28px] p-5 sm:p-6`}
                >
                  <Dialog.Title className="text-lg font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</Dialog.Title>
                  <Dialog.Description className="mt-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">{body}</Dialog.Description>
                  <PresenceBoundary>{extra}</PresenceBoundary>
                  {layout === "stack" ? (
                    <div className="mt-5 grid gap-1.5">
                      <Button variant={tone} className="h-12 w-full text-[15px]" onClick={onConfirm} disabled={busy || disabled}>
                        {!busy && confirmIcon}
                        {busy ? "Working…" : confirmLabel}
                      </Button>
                      <Dialog.Close asChild>
                        <Button variant="ghost" className="w-full" autoFocus>
                          {cancelLabel}
                        </Button>
                      </Dialog.Close>
                    </div>
                  ) : (
                    <div className="mt-6 flex flex-wrap-reverse gap-2">
                      <Dialog.Close asChild>
                        <Button variant="ghost" className="min-w-[8rem] flex-1" autoFocus>
                          {cancelLabel}
                        </Button>
                      </Dialog.Close>
                      <Button variant={tone} className="min-w-[8rem] flex-1" onClick={onConfirm} disabled={busy || disabled}>
                        {busy ? "Working…" : confirmLabel}
                      </Button>
                    </div>
                  )}
                </motion.div>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
