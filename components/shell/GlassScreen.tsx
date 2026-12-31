"use client";
import { useEffect, useRef, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * R1631: the phone menu's frosted screen (R1613, MobileDrawer) for everything else that opens over a phone or tablet
 * page: the notification lists and the admin menu. No panel and no edge: the page blurs behind one full-screen glass
 * layer (.mdrawer-scrim), the content sits straight on it in the menu's 520px column and slides in from the right
 * (.mdrawer), then leaves in half the time; reduced motion only fades, reduced transparency and more contrast are solid.
 * Radix gives the focus trap, scroll lock and Escape. A tap on empty glass closes it, and so does 1024px, where the
 * desktop has its own surfaces. Focus goes back to `returnFocus`.
 */
export const GLASS_ROW =
  "group flex h-12 w-full items-center gap-3.5 rounded-2xl px-3 text-left text-[17px] font-medium outline-none transition-[background-color,color] duration-nav ease-out motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-foreground/[0.09]";
export const GLASS_IDLE = "text-foreground/85 [@media(hover:hover)]:hover:bg-foreground/[0.06] [@media(hover:hover)]:hover:text-foreground";
export const GLASS_ON = "bg-lime font-semibold text-lime-foreground active:bg-lime";
export const GLASS_ICON = "h-5 w-5 shrink-0 text-foreground/65 transition-colors duration-nav ease-out motion-reduce:transition-none group-aria-[current=page]:text-lime-foreground";
/** The small group heading over a set of rows. */
export const GLASS_HEAD = "px-3 pb-1.5 text-[12px] font-semibold uppercase tracking-[0.06em] text-muted-foreground";

const WIDE = "(min-width: 1024px)";
const onWide = (cb: () => void) => {
  const mq = matchMedia(WIDE);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};
/** True under 1024px, where lists and menus open as glass. False on the server and on the first client pass. */
export const useGlassWidth = () => useSyncExternalStore(onWide, () => !matchMedia(WIDE).matches, () => false);

export function GlassScreen({ open, onClose, id, title, head, closeLabel, foot, children, panel, returnFocus, admin, byPointer, bodyClass }: {
  open: boolean;
  onClose: () => void;
  id?: string;
  /** Names the dialog. Shown big at the top unless `head.lead` takes its place. */
  title: string;
  /** The top row beside the X: `lead` instead of the title, `note` under it, `actions` after it; `below` is a second row. */
  head?: { lead?: ReactNode; actions?: ReactNode; below?: ReactNode; note?: string };
  closeLabel: string;
  /** A bottom row that stays put under the scrolling list. */
  foot?: ReactNode;
  children: ReactNode;
  panel?: RefObject<HTMLDivElement | null>;
  returnFocus?: RefObject<HTMLElement | null>;
  /** The admin's stacking scale and typeface; "aurora" also carries that design's tokens. */
  admin?: "classic" | "aurora";
  /** False when it was opened from the keyboard: focus then goes to the first row instead of the screen itself. */
  byPointer?: RefObject<boolean>;
  bodyClass?: string;
}) {
  const own = useRef<HTMLDivElement>(null);
  const ref = panel ?? own;
  // Rotating a tablet past the desktop breakpoint; never leave an invisible modal behind.
  useEffect(() => {
    if (!open) return;
    const mq = matchMedia(WIDE);
    const off = () => mq.matches && onClose();
    mq.addEventListener("change", off);
    return () => mq.removeEventListener("change", off);
  }, [open, onClose]);
  const layer = cn(admin && "admin-layer", admin === "aurora" && "aurora");
  return (
    <Dialog.Root open={open} onOpenChange={(v) => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={cn(layer, "mdrawer-scrim fixed inset-0 lg:hidden", admin ? "z-[var(--admin-z-drawer)]" : "z-[65]")} />
        <Dialog.Content
          ref={ref}
          id={id}
          aria-describedby={undefined}
          onClick={(e) => (e.target as HTMLElement).hasAttribute("data-glass") && onClose()}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            const first = byPointer && !byPointer.current ? ref.current?.querySelector<HTMLElement>("[data-mi]") : null;
            (first ?? ref.current)?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            returnFocus?.current?.focus({ preventScroll: true });
          }}
          data-glass=""
          className={cn(layer, "mdrawer fixed inset-0 flex flex-col text-foreground outline-none focus:outline-none focus-visible:outline-none lg:hidden", admin ? "z-[var(--admin-z-drawer)]" : "z-[66]")}
        >
          <div data-glass="" className="mx-auto flex min-h-0 w-full max-w-[520px] flex-1 flex-col">
            <div className="flex min-h-[4.5rem] items-center gap-1 px-2 pb-2 pt-3">
              {head?.lead ? (
                <>
                  <Dialog.Title className="sr-only">{title}</Dialog.Title>
                  {head.lead}
                </>
              ) : (
                <div className="min-w-0 flex-1 pl-3">
                  <Dialog.Title className="truncate text-[20px] font-semibold leading-tight tracking-tight min-[380px]:text-[22px]">{title}</Dialog.Title>
                  {head?.note && <p className="truncate text-[13px] leading-snug text-muted-foreground">{head.note}</p>}
                </div>
              )}
              {head?.actions}
              <Dialog.Close className="mtop-btn shrink-0" aria-label={closeLabel}>
                <X aria-hidden="true" />
              </Dialog.Close>
            </div>
            {head?.below}
            <div className="acct-sep mx-3 !my-0 shrink-0" role="separator" />
            {/* The list scrolls on its own; the top and bottom rows stay put. */}
            <div data-lenis-prevent data-glass="" className={cn("min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-2 pb-3", bodyClass)}>
              {children}
            </div>
            {foot && <div className="flex items-center gap-2 border-t border-foreground/[0.08] px-2 pb-2 pt-2">{foot}</div>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
