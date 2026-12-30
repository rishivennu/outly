"use client";
import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { PresenceBoundary } from "@/components/shared/PresenceBoundary";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { T, FX } from "@/lib/motion/tokens";

/**
 * One floating surface: bottom sheet on mobile, floating side panel on desktop.
 * Radix handles focus trap, Escape, and aria-modal. `onCloseAutoFocus` (optional, R1380) lets a caller keep
 * the focus where it moved it on close, instead of back on the trigger. `onOpenAutoFocus` (optional, R1623) is the same for
 * opening: a sheet nobody tapped for takes the focus itself, so no button wears a ring.
 * R1574: kb-sheet (app/keyboard.css) sits it on an open phone keyboard and fits it to what is visible; the body
 * scrolls, and the keyboard watcher brings a covered field into view inside it.
 * R1575: `footer` (optional) is a bar under the scrolling body, outside it, so it never sits on top of the last rows.
 */
export function Sheet({ open, onOpenChange, title, description, children, footer, side = "right", className, onOpenAutoFocus, onCloseAutoFocus }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: string; children: React.ReactNode; footer?: React.ReactNode; side?: "right" | "center"; className?: string; onOpenAutoFocus?: (e: Event) => void; onCloseAutoFocus?: (e: Event) => void }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div className="fixed inset-0 z-[60] bg-foreground/40 backdrop-blur-[3px] data-[state=closed]:pointer-events-none" {...FX.scrim} />
            </Dialog.Overlay>
            <Dialog.Content asChild forceMount aria-describedby={description ? undefined : undefined} onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus}>
              <motion.div
                initial={{ opacity: 0, y: 40 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 30 }}
                transition={T.card}
                drag="y"
                dragConstraints={{ top: 0, bottom: 0 }}
                dragElastic={{ top: 0, bottom: 0.6 }}
                onDragEnd={(_, i) => {
                  if (i.offset.y > 120 && window.innerWidth < 1024) onOpenChange(false);
                }}
                className={cn(
                  "lg-glass kb-sheet fixed z-[61] flex max-h-[88dvh] flex-col overflow-hidden",
                  "inset-x-0 bottom-0 rounded-t-[32px] pb-[var(--sa-b)] pl-[var(--sa-l)] pr-[var(--sa-r)]",
                  side === "right" ? "lg:inset-x-auto lg:bottom-4 lg:right-4 lg:top-4 lg:max-h-none lg:w-[440px] lg:rounded-[32px]" : "lg:inset-x-0 lg:bottom-auto lg:top-[8dvh] lg:mx-auto lg:w-[560px] lg:rounded-[32px]",
                  className,
                )}
              >
                <div className="mx-auto mt-3 h-1.5 w-10 shrink-0 rounded-full bg-foreground/25 lg:hidden" aria-hidden="true" />
                <div className="flex items-start justify-between gap-4 px-6 pb-2 pt-4 lg:pt-6">
                  <div>
                    <Dialog.Title className="text-lg font-semibold tracking-tight">{title}</Dialog.Title>
                    {description && <Dialog.Description className="mt-0.5 text-sm text-muted-foreground">{description}</Dialog.Description>}
                  </div>
                  <Dialog.Close className="-m-0.5 grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground" aria-label="Close">
                    <X className="h-5 w-5" />
                  </Dialog.Close>
                </div>
                <div data-lenis-prevent className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-6">
                  <PresenceBoundary>{children}</PresenceBoundary>
                </div>
                {footer && <div className="shrink-0">{footer}</div>}
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
