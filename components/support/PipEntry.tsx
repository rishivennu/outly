"use client";
import { Pip } from "@/components/brand/Pip";
import { cn } from "@/lib/utils";

/**
 * R1617: Pip as a small button in a page's own header (Home on a phone or tablet), in place of the 60px floating
 * launcher that sat over the cards, the post counts and the recommendation's button. It opens the same chat
 * (outly:chat-open, which also loads Pip's code if it has not loaded yet). While one is on screen below 1024px the
 * floating launcher stays hidden (globals.css, R1617 block) and the page drops the room it kept for it; a closed chat
 * gives focus back here (ChatWidget close). The red dot is the launcher's unread badge (html[data-pip-unread]).
 */
export function PipEntry({ className }: { className?: string }) {
  return (
    <button
      type="button"
      data-pip-entry=""
      aria-haspopup="dialog"
      aria-label="Ask Pip, your assistant"
      title="Ask Pip"
      onClick={() => window.dispatchEvent(new CustomEvent("outly:chat-open"))}
      className={cn("pip-entry relative grid h-[42px] w-[42px] shrink-0 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
    >
      <Pip size={30} mood="idle" />
      <span className="pip-entry-dot" aria-hidden="true" />
    </button>
  );
}
