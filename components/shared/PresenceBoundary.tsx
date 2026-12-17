"use client";
import { PresenceContext } from "framer-motion";

/**
 * R1500: content inside a closing container never holds its exit open.
 *
 * framer-motion 11.18's usePresence, which every `layout` / `layoutId` element uses, registers with the nearest
 * AnimatePresence and never unregisters when it unmounts. A pill that remounts on each pick (the date picker's
 * selected day, a theme or tab pill) leaves an entry behind that can't finish, so the dialog's exit never completes:
 * the closed dialog stays mounted over the page, invisible, taking every click, with the rest of the page still
 * aria-hidden. Inside this boundary nothing joins the parent's exit; it simply leaves with its container, whose own
 * scrim and panel still animate out.
 *
 * Wrap what a dialog shows, never the motion elements that carry its exit animation.
 */
export function PresenceBoundary({ children }: { children: React.ReactNode }) {
  return <PresenceContext.Provider value={null}>{children}</PresenceContext.Provider>;
}
