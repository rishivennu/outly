"use client";
import Link from "next/link";
import { useId, useState } from "react";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { isPlatform } from "@/lib/domain";
import { nextPostCopy, type NextPostLine as Next } from "@/lib/home/next-post";
import { NextPostLine } from "./NextPostLine";

/**
 * R1617: Home's publishing summary under the greeting. Closed, it is the one status line (NextPostLine: the day's
 * count and its posts stepping through). With two or more posts that day a chevron opens the whole day in place:
 * each post's time, where it goes and its title, untruncated, and the day in the Calendar. Closed is the default
 * (and what the loading skeleton draws), so nothing moves when the numbers land.
 */
export function DayPlan({ next }: { next: Next | null }) {
  const c = nextPostCopy(next);
  const n = c.items.length;
  const total = next?.total ?? n;
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="mt-0.5 min-w-0" data-day-plan="">
      <div className="flex min-w-0 items-start gap-1 text-[13.5px] text-muted-foreground sm:text-[14px]">
        <NextPostLine next={next} />
        {n > 1 && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen((x) => !x)}
            data-day-toggle=""
            className="-mb-2.5 -mr-2 -mt-0.5 grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronDown className={`h-4 w-4 transition-transform duration-200 motion-reduce:transition-none ${open ? "rotate-180" : ""}`} aria-hidden="true" />
            <span className="sr-only">{open ? "Hide the day's posts" : `Show all ${total} posts`}</span>
          </button>
        )}
      </div>
      {open && n > 1 && (
        <div id={id} className="mt-1.5 rounded-xl bg-secondary/50 p-1.5 hairline" data-day-list="">
          <ol className="flex flex-col">
            {c.items.map((it, i) => (
              <li key={i} className="flex min-h-9 min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-[13px]">
                {isPlatform(it.platform) && <PlatformGlyph platform={it.platform} className="h-4 w-4 shrink-0" />}
                {c.timed && <span className="w-[4.5rem] shrink-0 font-semibold tabular-nums text-foreground">{it.time}</span>}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-foreground">{it.title}</span>
                  {it.handle && <span className="block truncate text-[12px] text-muted-foreground">{it.handle}</span>}
                </span>
              </li>
            ))}
          </ol>
          <Link href={c.href} className="flex min-h-11 items-center gap-1 rounded-lg px-2 text-[13px] font-medium text-foreground underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {total > n ? `All ${total} in the Calendar` : "Open in the Calendar"} <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      )}
    </div>
  );
}
