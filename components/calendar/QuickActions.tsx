import Link from "next/link";
import { FileText, Layers, Plus, CalendarCheck } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * P2: the four things people open the calendar to start. Real routes only: /create opens on the upload, the batch
 * planner takes several videos at once, and Content opens straight on a tab with ?filter=.
 */
const ACTIONS = [
  { href: "/create", label: "New post", icon: Plus, lime: true },
  { href: "/create/bulk", label: "Upload videos", short: "Upload", icon: Layers },
  { href: "/content?filter=draft", label: "Drafts", icon: FileText },
  { href: "/content?filter=scheduled", label: "Scheduled", icon: CalendarCheck },
] as const;

export function QuickActions({ className }: { className?: string }) {
  return (
    /* R1531: in the Home Screen app, New post is the + in the bottom bar, so the other three share one row. */
    <nav aria-label="Quick actions" className={cn("grid grid-cols-2 gap-2 sm:flex sm:flex-wrap pwa:flex pwa:flex-nowrap pwa:gap-1.5", className)}>
      {ACTIONS.map(({ href, label, icon: I, ...a }) => (
        <Link
          data-press=""
          key={href}
          href={href}
          className={cn(
            "inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-4 text-sm font-medium transition-[background-color,transform,filter] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            "lime" in a ? "lime-bg font-semibold pwa:hidden [@media(hover:hover)]:hover:brightness-[1.06]" : "bg-secondary text-secondary-foreground hairline pwa:flex-1 pwa:gap-1.5 pwa:px-3 pwa:text-[13px] [@media(hover:hover)]:hover:bg-secondary/70",
          )}
        >
          <I className="h-4 w-4" aria-hidden="true" />{" "}
          {"short" in a ? (
            <>
              <span className="pwa:hidden">{label}</span>
              <span className="hidden pwa:inline">{a.short}</span>
            </>
          ) : (
            label
          )}
        </Link>
      ))}
    </nav>
  );
}
