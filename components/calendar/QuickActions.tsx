"use client";
import Link from "next/link";
import { CalendarCheck, FileText, Layers, MoreHorizontal, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { Popover } from "./Popover";

/**
 * P2: the things people open the calendar to start. Real routes only: /create opens on the upload, the batch
 * planner takes several videos at once, and Content opens straight on a tab with ?filter=. R1558: New post and
 * Batch upload sit in the toolbar; Drafts and Scheduled (and, on a phone, all four) are under More.
 */
const MAIN = [
  { href: "/create", label: "New post", icon: Plus, lime: true },
  { href: "/create/bulk", label: "Batch upload", icon: Layers },
] as const;
const MORE = [
  { href: "/content?filter=draft", label: "Drafts", icon: FileText },
  { href: "/content?filter=scheduled", label: "Scheduled", icon: CalendarCheck },
] as const;
const RING = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";

export function QuickActions({ className }: { className?: string }) {
  return (
    <nav aria-label="Quick actions" className={cn("flex shrink-0 items-center gap-2 sm:grow", className)}>
      {MAIN.map(({ href, label, icon: I, ...a }) => (
        <Link
          data-press=""
          key={href}
          href={href}
          className={cn(
            "inline-flex min-h-11 grow items-center justify-center gap-2 whitespace-nowrap rounded-full px-4 text-sm font-medium transition-[background-color,transform,filter] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none max-sm:hidden",
            RING,
            "lime" in a ? "bg-[#B5FF00] font-semibold text-[#173A24] pwa:hidden [@media(hover:hover)]:hover:brightness-[1.06]" : "bg-secondary text-secondary-foreground hairline [@media(hover:hover)]:hover:bg-secondary/70",
          )}
        >
          <I className="h-4 w-4" aria-hidden="true" /> {label}
        </Link>
      ))}
      <Popover
        label="More actions"
        align="end"
        trigger={(t) => (
          <button type="button" {...t} aria-label="More actions" className={cn("grid h-11 w-11 place-items-center rounded-full hairline transition-colors duration-200 motion-reduce:transition-none [@media(hover:hover)]:hover:bg-secondary", RING)}>
            <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
          </button>
        )}
        panelClassName="w-56 p-1.5"
      >
        {(close) => (
          <ul className="grid gap-0.5">
            {[...MAIN.map((m) => ({ ...m, phone: true })), ...MORE.map((m) => ({ ...m, phone: false }))].map(({ href, label, icon: I, phone }) => (
              <li key={href} className={cn(phone && "sm:hidden")}>
                <Link href={href} onClick={() => close()} className={cn("flex min-h-11 items-center gap-2.5 rounded-xl px-3 text-sm font-medium [@media(hover:hover)]:hover:bg-secondary", RING)}>
                  <I className="h-4 w-4" aria-hidden="true" /> {label}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Popover>
    </nav>
  );
}
