"use client";
import Link from "next/link";
import { memo } from "react";
import { AlertCircle } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { compact } from "@/lib/dashboard/pulse-core";
import type { PlatformRow } from "@/lib/dashboard/home-core";
import { cn } from "@/lib/utils";

const pname = (p: string) => PLATFORM_META[p as Platform]?.name ?? p;
/** The phone line under a platform's name: only the numbers it has ("No views yet" stands in for share and rate). */
export function phoneLine(r: Pick<PlatformRow, "views" | "share" | "shareText" | "posts" | "rate">): string {
  const posts = `${r.posts} ${r.posts === 1 ? "post" : "posts"}`;
  if (!r.views || r.share === null) return `No views yet · ${posts}`;
  return [`${r.shareText} share`, posts, r.rate === null ? null : `${r.rate.toFixed(1)}% eng.`].filter(Boolean).join(" · ");
}
const NUM = "whitespace-nowrap px-2 py-2 text-right tabular-nums";

/**
 * R1606: Platform performance as one compact table: views, share of all views, posts sent, engagement rate.
 * Sorted by performance (platformRows). The platform cell is a button that picks the platform in the bar; a row
 * that is not "ok" says why in words (no activity, no analytics yet, reconnect).
 */
export const PlatformTable = memo(function PlatformTable({ rows, selected, onSelect }: { rows: PlatformRow[]; selected: string; onSelect: (platform: string) => void }) {
  return (
    <table className="mt-2 w-full table-auto border-collapse text-[14px] sm:table-fixed" data-platform-table="">
      <caption className="sr-only">Views, share of views, posts sent and engagement rate by platform. Pick a platform to see only its numbers.</caption>
      <thead>
        <tr className="text-[12px] font-medium text-muted-foreground">
          {/* Below sm the table lays out by content: Platform takes every pixel Views (one short number) leaves. */}
          <th scope="col" className="w-full px-2 pb-1.5 text-left font-medium sm:w-auto">Platform</th>
          <th scope="col" className="min-w-[64px] whitespace-nowrap px-2 pb-1.5 text-right font-medium sm:w-[15%]">Views</th>
          <th scope="col" className="hidden px-2 pb-1.5 text-right font-medium sm:table-cell sm:w-[12%]">Share</th>
          <th scope="col" className="hidden px-2 pb-1.5 text-right font-medium sm:table-cell sm:w-[12%]">Posts</th>
          <th scope="col" className="hidden px-2 pb-1.5 text-right font-medium sm:table-cell sm:w-[16%]">Engagement</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const on = selected === r.platform;
          const muted = r.state === "unavailable" || r.state === "expired";
          const er = r.rate === null ? "-" : `${r.rate.toFixed(1)}%`;
          return (
            <tr key={r.platform} data-state={r.state} className={cn("border-t border-border/50 first:border-t-0", on && "bg-foreground/[0.04]")}>
              <th scope="row" className="min-w-0 px-0 py-0.5 text-left font-normal">
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => onSelect(r.platform)}
                  className="flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-xl px-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-foreground/[0.04]"
                >
                  <span className="inline-flex shrink-0"><PlatformOrb platform={r.platform as Platform} size={24} square /></span>
                  <span className="min-w-0 flex-1 py-1">
                    <span className={cn("block font-medium leading-snug", on && "text-foreground")}>{pname(r.platform)}</span>
                    {r.note && (
                      <span className={cn("flex items-start gap-1 text-[12px] leading-snug", r.state === "expired" ? "text-warning-ink" : "text-muted-foreground")}>
                        {r.state === "expired" && <AlertCircle className="mt-px h-3 w-3 shrink-0" aria-hidden="true" />}
                        {r.note}
                      </span>
                    )}
                    <span className="block text-[12px] leading-snug text-muted-foreground sm:hidden">{phoneLine(r)}</span>
                  </span>
                </button>
              </th>
              <td className={cn(NUM, "font-semibold", muted && "font-normal text-muted-foreground")}>{muted && r.views === 0 ? "-" : compact(r.views)}</td>
              <td className={cn(NUM, "hidden text-muted-foreground sm:table-cell")}>{r.shareText}</td>
              <td className={cn(NUM, "hidden sm:table-cell")}>{r.posts}</td>
              <td className={cn(NUM, "hidden sm:table-cell")}>{er}</td>
            </tr>
          );
        })}
      </tbody>
      {rows.some((r) => r.state === "expired") && (
        <tfoot>
          <tr>
            <td colSpan={5} className="px-2 pt-1">
              <Link href="/accounts" className="inline-flex min-h-11 items-center text-[13px] font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Reconnect accounts</Link>
            </td>
          </tr>
        </tfoot>
      )}
    </table>
  );
});
