"use client";
import Link from "next/link";
import { memo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { Thumb } from "@/components/shared/Thumb";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { compact, type TopPost } from "@/lib/dashboard/pulse-core";

/** R1617: the top three show; the rest of the list (the API sends up to five) is one tap away. */
export const TOP_SHOWN = 3;

/**
 * R1606: Top posts as a compact ranked list (rank, thumbnail with its platform badge, title, a bar against the
 * leader, views). A row opens the post's own performance detail on Content. Bars carry data-bar so the dashboard
 * can grow them (PulseHome).
 * R1617: smaller rows (36px thumbnails on 44px rows), the top three by default and "View all" for the rest.
 * R1621: from 1024px the card is as tall as the chart beside it, so the whole list shows there and "View all" goes.
 */
export const TopPosts = memo(function TopPosts({ top, empty }: { top: TopPost[]; empty: string }) {
  const [all, setAll] = useState(false);
  const max = Math.max(1, ...top.map((t) => t.views));
  if (!top.length) return <p className="mt-3 rounded-xl bg-secondary/40 p-3 text-[13px] text-muted-foreground">{empty}</p>;
  const more = top.length - TOP_SHOWN;
  return (
    <>
      <ol className="mt-1.5 flex flex-col" data-top-posts="" id="top-posts-list">
        {top.map((t, i) => {
          const name = PLATFORM_META[t.platform as Platform]?.name ?? t.platform;
          return (
            <li key={`${t.postId}-${t.platform}`} className={!all && i >= TOP_SHOWN ? "max-lg:hidden" : undefined}>
              <Link
                href={`/content?post=${t.postId}`}
                aria-label={`${i + 1}. ${t.title}, ${name}, ${t.views.toLocaleString("en-US")} views. Open its performance`}
                className="-mx-1.5 flex min-h-11 items-center gap-2.5 rounded-xl px-1.5 py-1 transition-colors duration-200 motion-reduce:transition-none [@media(hover:hover)]:hover:bg-foreground/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span aria-hidden="true" className="w-3.5 shrink-0 text-center text-[12.5px] font-semibold tabular-nums text-muted-foreground">{i + 1}</span>
                <span className="relative shrink-0" aria-hidden="true">
                  <Thumb src={t.thumbnailUrl} alt="" className="h-9 w-9 rounded-lg" playOnHover={false} />
                  <span className="absolute -bottom-1 -right-1"><PlatformOrb platform={t.platform as Platform} size={14} ring /></span>
                </span>
                <span className="min-w-0 flex-1" aria-hidden="true">
                  <span className="block truncate text-[13.5px] font-medium leading-snug">{t.title}</span>
                  <span className="mt-1 block h-1 overflow-hidden rounded-full bg-foreground/[0.07]">
                    <span data-bar className="pulse-bar block h-full origin-left rounded-full" style={{ width: `${Math.max(4, (t.views / max) * 100)}%` }} />
                  </span>
                </span>
                <span className="shrink-0 text-right text-[14px] font-semibold tabular-nums" aria-hidden="true">{compact(t.views)}</span>
              </Link>
            </li>
          );
        })}
      </ol>
      {more > 0 && (
        <button
          type="button"
          aria-expanded={all}
          aria-controls="top-posts-list"
          onClick={() => setAll((x) => !x)}
          data-top-more=""
          className="-mx-1.5 mt-0.5 inline-flex lg:hidden min-h-11 w-fit items-center gap-1 rounded-xl px-1.5 text-[13px] font-medium text-muted-foreground [@media(hover:hover)]:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {all ? "Show top 3" : `View all ${top.length}`}
          <ChevronDown className={`h-4 w-4 transition-transform duration-200 motion-reduce:transition-none ${all ? "rotate-180" : ""}`} aria-hidden="true" />
        </button>
      )}
    </>
  );
});
