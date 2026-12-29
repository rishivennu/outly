"use client";
import Link from "next/link";
import { memo } from "react";
import { AlertCircle, ChevronDown } from "lucide-react";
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
/** R1617: a row with something recorded this period (views or posts sent) leads; the rest wait under Other platforms. */
export const isActiveRow = (r: Pick<PlatformRow, "views" | "posts" | "state">) => r.state === "ok" || r.views > 0 || r.posts > 0;
const NUM = "whitespace-nowrap px-2 py-2 text-right tabular-nums";
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
/** A partial reconnect ("1 account needs reconnecting") or a fully expired platform gets its own Reconnect, in the row. */
const needsReconnect = (r: PlatformRow) => r.state === "expired" || !!r.note?.includes("reconnecting");

function Reconnect({ r }: { r: PlatformRow }) {
  return (
    <Link href="/accounts" aria-label={`Reconnect ${pname(r.platform)}`} data-reconnect={r.platform} className={cn("inline-flex h-8 shrink-0 items-center rounded-full bg-[hsl(var(--warning)/0.14)] px-3 text-[12.5px] font-semibold text-warning-ink touch:h-11 touch:px-3.5 [@media(hover:hover)]:hover:bg-[hsl(var(--warning)/0.22)]", FOCUS)}>
      Reconnect
    </Link>
  );
}

/**
 * R1606: Platform performance as one compact table: views, share of all views, posts sent, engagement rate.
 * Sorted by performance (platformRows). The platform cell is a button that picks the platform in the bar.
 *
 * R1617: only platforms with something recorded this period sit in the table; no activity, no analytics yet and
 * disconnected ones fold into "Other platforms" below it, each saying why, and an account that needs reconnecting
 * gets its own Reconnect in its row (no global button). With a platform picked on Home, only its row shows, with a
 * way back to all of them.
 */
export const PlatformTable = memo(function PlatformTable({ rows, selected, onSelect, onShowAll }: { rows: PlatformRow[]; selected: string; onSelect: (platform: string) => void; onShowAll?: () => void }) {
  const picked = selected !== "all" ? rows.filter((r) => r.platform === selected) : [];
  const scoped = picked.length > 0;
  const active = scoped ? picked : rows.filter(isActiveRow);
  const other = scoped ? [] : rows.filter((r) => !isActiveRow(r));
  return (
    <div data-platform-perf="">
      {active.length > 0 ? (
        <table className="mt-1.5 w-full table-auto border-collapse text-[14px] sm:table-fixed" data-platform-table="">
          <caption className="sr-only">Views, share of views, posts sent and engagement rate by platform. Pick a platform to see only its numbers.</caption>
          <thead>
            <tr className="text-[12px] font-medium text-muted-foreground">
              {/* Below sm the table lays out by content: Platform takes every pixel Views (one short number) leaves. */}
              <th scope="col" className="w-full px-2 pb-1 text-left font-medium sm:w-auto">Platform</th>
              <th scope="col" className="min-w-[64px] whitespace-nowrap px-2 pb-1 text-right font-medium sm:w-[15%]">Views</th>
              <th scope="col" className="hidden px-2 pb-1 text-right font-medium sm:table-cell sm:w-[12%]">Share</th>
              <th scope="col" className="hidden px-2 pb-1 text-right font-medium sm:table-cell sm:w-[12%]">Posts</th>
              <th scope="col" className="hidden px-2 pb-1 text-right font-medium sm:table-cell sm:w-[16%]">Engagement</th>
            </tr>
          </thead>
          <tbody>
            {active.map((r) => {
              const on = selected === r.platform;
              const muted = r.state === "unavailable" || r.state === "expired";
              const er = r.rate === null ? "-" : `${r.rate.toFixed(1)}%`;
              return (
                <tr key={r.platform} data-state={r.state} className={cn("border-t border-border/50 first:border-t-0", on && !scoped && "bg-foreground/[0.04]")}>
                  <th scope="row" className="min-w-0 px-0 py-0.5 text-left font-normal">
                    <span className="flex min-w-0 items-center gap-1">
                      <button
                        type="button"
                        aria-pressed={on}
                        onClick={() => onSelect(r.platform)}
                        className={cn("flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-xl px-2 text-left [@media(hover:hover)]:hover:bg-foreground/[0.04]", FOCUS)}
                      >
                        <span className="inline-flex shrink-0"><PlatformOrb platform={r.platform as Platform} size={24} square /></span>
                        <span className="min-w-0 flex-1 py-1">
                          <span className={cn("block font-medium leading-snug", on && "text-foreground")}>{pname(r.platform)}</span>
                          {r.note && (
                            <span className={cn("flex items-start gap-1 text-[12px] leading-snug", needsReconnect(r) ? "text-warning-ink" : "text-muted-foreground")}>
                              {needsReconnect(r) && <AlertCircle className="mt-px h-3 w-3 shrink-0" aria-hidden="true" />}
                              {r.note}
                            </span>
                          )}
                          <span className="block text-[12px] leading-snug text-muted-foreground tabular-nums sm:hidden">{phoneLine(r)}</span>
                        </span>
                      </button>
                      {needsReconnect(r) && <Reconnect r={r} />}
                    </span>
                  </th>
                  <td className={cn(NUM, "font-semibold", muted && "font-normal text-muted-foreground")}>{muted && r.views === 0 ? "-" : compact(r.views)}</td>
                  <td className={cn(NUM, "hidden text-muted-foreground sm:table-cell")}>{r.shareText}</td>
                  <td className={cn(NUM, "hidden sm:table-cell")}>{r.posts}</td>
                  <td className={cn(NUM, "hidden sm:table-cell")}>{er}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="mt-1.5 text-[13px] text-muted-foreground">Nothing recorded on any platform in this period.</p>
      )}
      {scoped && (
        <button type="button" onClick={() => (onShowAll ? onShowAll() : onSelect(selected))} className={cn("mt-1 inline-flex min-h-11 items-center rounded-xl px-2 text-[13px] font-medium text-muted-foreground underline underline-offset-4 [@media(hover:hover)]:hover:text-foreground", FOCUS)}>
          Show all platforms
        </button>
      )}
      {other.length > 0 && (
        <details className="group mt-1 border-t border-border/50" open={active.length === 0 || undefined} data-other-platforms="">
          <summary className={cn("flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl px-2 text-[13px] font-medium text-muted-foreground [@media(hover:hover)]:hover:text-foreground [&::-webkit-details-marker]:hidden", FOCUS)}>
            <span className="flex-1">Other platforms</span>
            <span className="tabular-nums">{other.length}</span>
            <ChevronDown className="h-4 w-4 transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
          </summary>
          <ul className="flex flex-col pb-1">
            {other.map((r) => (
              <li key={r.platform} data-state={r.state} className="flex min-h-11 items-center gap-2.5 px-2 py-1">
                <span className="inline-flex shrink-0 opacity-80"><PlatformOrb platform={r.platform as Platform} size={22} square /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px] font-medium leading-snug">{pname(r.platform)}</span>
                  <span className={cn("block text-[12px] leading-snug", needsReconnect(r) ? "text-warning-ink" : "text-muted-foreground")}>{r.note ?? "No activity this period"}</span>
                </span>
                {needsReconnect(r) && <Reconnect r={r} />}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
});
