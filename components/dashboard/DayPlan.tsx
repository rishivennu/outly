"use client";
import Link from "next/link";
import { useId, useState } from "react";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { PLATFORM_META, isPlatform } from "@/lib/domain";
import { nextPostCopy, type NextPostLine as Next } from "@/lib/home/next-post";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const ROW = `-mx-2 flex min-h-9 touch:min-h-11 min-w-0 max-w-full items-center gap-1.5 rounded-xl px-2 text-[13.5px] text-muted-foreground transition-colors duration-200 motion-reduce:transition-none [@media(hover:hover)]:hover:text-foreground sm:text-[14px] ${FOCUS}`;
const pname = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : "");

/**
 * R1621: Home's publishing summary, one row under the greeting: how many posts go out that day, then where and when the
 * next one goes. The whole row is the button; it opens in place to every post in full (time, platform, account, the
 * whole title) and a way to that day in the Calendar. Closed is the default and what the loading skeleton draws, so
 * nothing moves when the numbers land. With nothing booked it is a link to the composer.
 * It replaces R1616's line that stepped through the day's posts: the details are one tap away and never move by
 * themselves.
 */
export function DayPlan({ next }: { next: Next | null }) {
  const c = nextPostCopy(next);
  const [open, setOpen] = useState(false);
  const id = useId();
  const first = c.items[0];
  if (!next || !first) {
    return (
      <div className="flex min-w-0" data-day-plan="">
        <Link href={c.href} aria-label={c.label} className={ROW} data-next-post="">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/60" aria-hidden="true" />
          <span aria-hidden="true">{c.short}</span>
          <span aria-hidden="true" className="font-medium text-foreground underline underline-offset-4">{c.detail}</span>
        </Link>
      </div>
    );
  }
  const n = c.items.length;
  const total = Math.max(next.total, n);
  return (
    <div className="min-w-0" data-day-plan="">
      <div className="flex min-w-0">
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((x) => !x)} data-day-toggle="" className={ROW}>
          <span className="pulse-status-dot mr-0.5 !h-1.5 !w-1.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate font-medium text-foreground">{c.short}</span>
          <span className="sr-only">, next: {pname(first.platform)}</span>
          <span aria-hidden="true">{"\u00b7"}</span>
          {isPlatform(first.platform) && <PlatformGlyph platform={first.platform} className="h-4 w-4 shrink-0" />}
          {first.time && <span className="shrink-0 tabular-nums">{first.time}</span>}
          <span aria-hidden="true" className="hidden min-w-0 truncate md:inline">{[first.handle, first.title].filter(Boolean).join("  ")}</span>
          <ChevronDown className={`h-4 w-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none ${open ? "rotate-180" : ""}`} aria-hidden="true" />
          <span className="sr-only">{open ? "Hide the details" : "Show the details"}</span>
        </button>
      </div>
      {open && (
        <div id={id} className="menu-pop mb-1 mt-0.5 max-w-2xl rounded-2xl bg-secondary/50 p-1.5" data-day-list="">
          <ol className="flex flex-col">
            {c.items.map((it, i) => (
              <li key={i} className="flex min-w-0 items-start gap-2.5 rounded-xl px-2 py-1.5 text-[13.5px]">
                {isPlatform(it.platform) ? <PlatformGlyph platform={it.platform} className="mt-0.5 h-4 w-4 shrink-0" /> : <span className="h-4 w-4 shrink-0" aria-hidden="true" />}
                <span className="min-w-0 flex-1">
                  <span className="block break-words font-medium leading-snug text-foreground">{it.title}</span>
                  <span className="block truncate text-[12.5px] text-muted-foreground">{[pname(it.platform), it.handle].filter(Boolean).join(" \u00b7 ")}</span>
                </span>
                {it.time && <span className="shrink-0 font-semibold tabular-nums text-foreground">{it.time}</span>}
              </li>
            ))}
          </ol>
          <Link href={c.href} className={`flex min-h-11 w-fit items-center gap-1 rounded-xl px-2 text-[13px] font-medium text-foreground underline underline-offset-4 ${FOCUS}`}>
            {total > n ? `All ${total} in the Calendar` : "Open in the Calendar"} <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      )}
    </div>
  );
}
