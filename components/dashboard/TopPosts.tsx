"use client";
import Link from "next/link";
import { memo } from "react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { Thumb } from "@/components/shared/Thumb";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { compact, type TopPost } from "@/lib/dashboard/pulse-core";

/**
 * R1606: Top posts as a compact ranked list (rank, thumbnail with its platform badge, title, a bar against the
 * leader, views). A row opens the post's own performance detail on Content. Bars carry data-bar so the dashboard
 * can grow them (PulseHome).
 */
export const TopPosts = memo(function TopPosts({ top, empty }: { top: TopPost[]; empty: string }) {
  const max = Math.max(1, ...top.map((t) => t.views));
  if (!top.length) return <p className="mt-4 rounded-2xl bg-secondary/40 p-4 text-[14px] text-muted-foreground">{empty}</p>;
  return (
    <ol className="mt-2 flex flex-col" data-top-posts="">
      {top.map((t, i) => {
        const name = PLATFORM_META[t.platform as Platform]?.name ?? t.platform;
        return (
          <li key={`${t.postId}-${t.platform}`}>
            <Link
              href={`/content?post=${t.postId}`}
              aria-label={`${i + 1}. ${t.title}, ${name}, ${t.views.toLocaleString("en-US")} views. Open its performance`}
              className="flex min-h-12 items-center gap-3 rounded-xl px-1.5 py-1 transition-colors duration-200 motion-reduce:transition-none [@media(hover:hover)]:hover:bg-foreground/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span aria-hidden="true" className="w-4 shrink-0 text-center text-[13px] font-semibold tabular-nums text-muted-foreground">{i + 1}</span>
              <span className="relative shrink-0" aria-hidden="true">
                <Thumb src={t.thumbnailUrl} alt="" className="h-10 w-10 rounded-lg" playOnHover={false} />
                <span className="absolute -bottom-1 -right-1"><PlatformOrb platform={t.platform as Platform} size={16} ring /></span>
              </span>
              <span className="min-w-0 flex-1" aria-hidden="true">
                <span className="block truncate text-[14px] font-medium">{t.title}</span>
                <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-foreground/[0.07]">
                  <span data-bar className="pulse-bar block h-full origin-left rounded-full" style={{ width: `${Math.max(4, (t.views / max) * 100)}%` }} />
                </span>
              </span>
              <span className="shrink-0 text-right text-[14px] font-semibold tabular-nums" aria-hidden="true">{compact(t.views)}</span>
            </Link>
          </li>
        );
      })}
    </ol>
  );
});
