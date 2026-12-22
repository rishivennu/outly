"use client";
import type { AgentHomeView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { ActivityList, ApprovalsList, UsageStrip } from "./Panels";
import { InboxPanel } from "./InboxPanel";

export type SideTab = "approvals" | "activity" | "inbox" | "usage";
const TABS: { id: SideTab; label: string }[] = [
  { id: "approvals", label: "Approvals" },
  { id: "activity", label: "Activity" },
  { id: "inbox", label: "Inbox" },
  { id: "usage", label: "Usage" },
];
const TAB = "relative inline-flex min-h-[36px] touch:min-h-11 min-w-0 flex-auto items-center justify-center gap-1 rounded-full px-2 text-[13px] font-medium transition-colors duration-menu focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

/** R1554: the right panel. Each tab reads the real lists and says plainly when one is empty. */
export function SidePanel({ home, tab, onTab, homeTick, now, onRefresh }: { home: AgentHomeView; tab: SideTab; onTab: (t: SideTab) => void; homeTick: number; now: number; onRefresh: () => void }) {
  const { access } = home;
  // Arrows, Home and End move between the tabs and open the one they land on; only the open tab is in the Tab order.
  const onKey = (e: React.KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = TABS[(to + TABS.length) % TABS.length]!.id;
    onTab(next);
    e.currentTarget.querySelector<HTMLButtonElement>(`#agent-tab-${next}`)?.focus();
  };
  return (
    <section aria-label="Approvals, activity, inbox and usage" className="flex min-h-0 flex-col">
      <div role="tablist" aria-label="Agent sections" onKeyDown={onKey} className="gseg flex gap-0.5 rounded-full bg-secondary/60 p-1 hairline">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" id={`agent-tab-${t.id}`} aria-controls="agent-tabpanel" aria-selected={tab === t.id} tabIndex={tab === t.id ? 0 : -1} onClick={() => onTab(t.id)} className={cn(TAB, tab === t.id ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}>
            <span className="truncate">{t.label}</span>
            {t.id === "approvals" && home.approvals.pending > 0 && <span className="rounded-full bg-warning/20 px-1.5 text-[12px] tabular-nums text-warning-ink">{home.approvals.pending}</span>}
          </button>
        ))}
      </div>
      <div id="agent-tabpanel" role="tabpanel" aria-labelledby={`agent-tab-${tab}`} className="mt-4 min-w-0">
        {tab === "approvals" && <ApprovalsList key={homeTick} initial={home.approvals.first} canDecide={access.canDecide} now={now} onDecided={onRefresh} />}
        {tab === "activity" && <ActivityList key={homeTick} initial={home.activity} />}
        {tab === "inbox" && <InboxPanel canDecide={access.canDecide} />}
        {tab === "usage" && <UsageStrip usage={home.usage} bare />}
      </div>
    </section>
  );
}
