"use client";
import { ArrowDownUp } from "lucide-react";
import { PopMenu } from "@/components/shared/PopMenu";
import { badgeCount } from "@/lib/accounts-bar-core";
import { INBOX_SORTS, sortLabel, type InboxSort } from "@/lib/inbox-core";
import { cn } from "@/lib/utils";

/** Phase 2: one entry of the view filter. The count is spoken, never colour only. */
export type ScopeView = { id: string; label: string; count?: number };

/**
 * R1624: what the list shows and in which order, one row for both tabs. Which profile it shows is picked in the bar
 * above. The views swipe when they do not fit; the sort button never leaves the screen (its word only from sm up).
 * The counts are drawn only where every view still fits beside them (a phone has them on the tabs and the photos).
 */
export function ViewBar({ views, view, onView, sort, onSort }: { views: readonly ScopeView[]; view: string; onView: (id: string) => void; sort: InboxSort; onSort: (s: InboxSort) => void }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <div className="min-w-0 flex-1 overflow-x-auto overscroll-x-contain rounded-full [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div role="group" aria-label="Which to show" className="gseg inline-flex min-w-full rounded-full bg-secondary lg:p-0.5">
          {views.map((v) => {
            const on = view === v.id;
            return (
              <button
                key={v.id}
                type="button"
                aria-pressed={on}
                aria-label={v.count ? `${v.label}, ${v.count}` : undefined}
                onClick={(e) => {
                  e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
                  if (!on) onView(v.id);
                }}
                className={cn(
                  "inline-flex min-h-11 flex-auto items-center justify-center whitespace-nowrap rounded-full px-2.5 max-[359px]:px-1 text-[13px] font-medium transition-[background-color,color,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                  on ? "bg-card text-foreground shadow-sm" : "text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
                )}
              >
                {v.label}
                {badgeCount(v.count) && (
                  <span aria-hidden="true" className={cn("ml-1 rounded-full px-1.5 text-xs font-bold tabular-nums leading-[17px] max-sm:hidden", on ? "bg-lime text-lime-foreground" : "bg-foreground/10 text-foreground/80 max-xl:hidden")}>
                    {badgeCount(v.count)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      <PopMenu
        label={`Sort: ${sortLabel(sort)}`}
        icon={ArrowDownUp}
        className={cn("bg-card text-foreground hairline", sort !== "recent" && "bg-[hsl(var(--pick)/0.18)]")}
        items={INBOX_SORTS.map((s) => ({ id: s.id, label: s.label, checked: s.id === sort, onSelect: () => onSort(s.id) }))}
      />
    </div>
  );
}
