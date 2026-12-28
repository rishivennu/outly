"use client";
import { useEffect, useRef, useState } from "react";
import { Search, SlidersHorizontal, X } from "lucide-react";
import { PLATFORMS, PLATFORM_META } from "@/lib/domain";
import { CAL_Q_MAX, CAL_STATUSES, CAL_STATUS_LABEL, NO_FILTERS, cleanQ, filterCount, filterPills, isCalStatus, type CalBatch, type CalFilters, type FilterKey } from "@/lib/calendar/filters";
import { cn } from "@/lib/utils";
import { Popover } from "./Popover";

export const RING = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";
const FIELD = cn("h-11 w-full rounded-xl bg-background px-3 text-sm hairline", RING);
export type ToolbarAccount = { id: string; platform: string; name?: string };

export const accountLabel = (a: ToolbarAccount) => {
  const p = PLATFORM_META[a.platform as keyof typeof PLATFORM_META]?.name ?? a.platform;
  return a.name ? `${p}: ${a.name}` : p;
};

/**
 * R1558: the Calendar's one compact, sticky row (it replaces the big page title): title and count, the date nav,
 * search, filters, the view switch and the create actions. Phones get two rows, with search behind an icon until
 * it is opened. Applied filters sit under it as pills you can remove.
 */
export function CalendarToolbar({ title, count, nav, views, actions, filters, onFilters, accounts, batches, onWantBatches, batchName, pickInBar = false }: {
  title: React.ReactNode;
  count: React.ReactNode;
  nav: React.ReactNode;
  views: React.ReactNode;
  actions: React.ReactNode;
  filters: CalFilters;
  onFilters: (f: CalFilters) => void;
  accounts: ToolbarAccount[];
  batches: CalBatch[] | null;
  onWantBatches: () => void;
  batchName: (id: string) => string | undefined;
  /** R1612: the account selector under the toolbar already shows the platform and account pick, so no pills repeat it. */
  pickInBar?: boolean;
}) {
  const latest = useRef(filters);
  latest.current = filters;
  const [text, setText] = useState(filters.q);
  const [seen, setSeen] = useState(filters.q);
  if (seen !== filters.q) {
    setSeen(filters.q);
    if (cleanQ(text) !== filters.q) setText(filters.q);
  }
  const [searchOpen, setSearchOpen] = useState(!!filters.q);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const q = cleanQ(text);
    if (q === latest.current.q) return;
    const t = setTimeout(() => onFilters({ ...latest.current, q }), 250);
    return () => clearTimeout(t);
  }, [text, onFilters]);
  const set = (k: FilterKey, v: string | null) => onFilters({ ...latest.current, [k]: v || null, ...(k === "platform" && v ? { account: null } : {}) });
  const pills = filterPills(filters, { account: (id) => { const a = accounts.find((x) => x.id === id); return a ? (a.name ?? accountLabel(a)) : undefined; }, batch: batchName }).filter((p) => !pickInBar || (p.key !== "platform" && p.key !== "account"));
  const shownAccounts = filters.platform ? accounts.filter((a) => a.platform === filters.platform) : accounts;
  const n = filterCount(filters);
  // The Filters button counts only what the bar below does not already show.
  const lit = pickInBar ? filterCount({ ...filters, platform: null, account: null }) : n;

  return (
    <div data-cal-toolbar="" className="frame-bleed z-30 border-b border-border/60 bg-background/90 py-2 backdrop-blur-md supports-[backdrop-filter]:bg-background/75 lg:sticky lg:top-[calc(var(--va-h,0px)+var(--dtop-h,0px))]">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 items-baseline gap-2 max-sm:sr-only">
          {title}
          {count}
        </div>
        {nav && <div className={cn("flex min-w-0 items-center", searchOpen && "max-sm:hidden")}>{nav}</div>}
        <div className={cn("ml-auto flex min-w-0 items-center gap-2", searchOpen && "max-sm:flex-1")}>
          <form
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              const q = cleanQ(text);
              if (q !== latest.current.q) onFilters({ ...latest.current, q });
            }}
            className={cn("relative min-w-0 items-center", searchOpen ? "flex max-sm:flex-1" : "hidden sm:flex")}
          >
            <Search className="pointer-events-none absolute left-3 h-4 w-4 text-muted-foreground" aria-hidden="true" />
            <input
              ref={input}
              type="search"
              value={text}
              maxLength={CAL_Q_MAX}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && text) {
                  e.preventDefault();
                  setText("");
                }
              }}
              placeholder="Search posts"
              aria-label="Search posts by title, caption, hashtag, file or batch"
              className={cn("h-11 w-full min-w-0 rounded-full bg-secondary/60 pl-9 pr-3 text-sm hairline placeholder:text-muted-foreground sm:w-52 xl:w-64", RING)}
            />
          </form>
          {searchOpen ? (
            <button type="button" onClick={() => { setSearchOpen(false); setText(""); }} aria-label="Close search" className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-full hairline sm:hidden", RING)}>
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : (
            <button type="button" onClick={() => { setSearchOpen(true); requestAnimationFrame(() => input.current?.focus()); }} aria-label="Search posts" className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-full hairline sm:hidden", RING)}>
              <Search className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          <Popover
            label="Filters"
            align="end"
            trigger={({ onClick, ...p }) => (
              <button
                type="button"
                {...p}
                onClick={() => {
                  onWantBatches();
                  onClick();
                }}
                aria-label={lit ? `Filters, ${lit} on` : "Filters"}
                className={cn("inline-flex h-11 shrink-0 items-center gap-2 rounded-full px-3 text-sm font-medium hairline transition-colors duration-200 motion-reduce:transition-none [@media(hover:hover)]:hover:bg-secondary sm:px-4", lit > 0 && "bg-[#B5FF00] text-[#173A24]", RING)}
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                <span className="max-sm:sr-only">Filters</span>
                {lit > 0 && <span className="tabular-nums" aria-hidden="true">{lit}</span>}
              </button>
            )}
            panelClassName="w-[min(20rem,calc(100vw-2.5rem))]"
          >
            {(close) => (
              <div className="grid gap-3">
                <label className="grid gap-1 text-xs font-medium text-muted-foreground">
                  Platform
                  <select className={FIELD} value={filters.platform ?? ""} onChange={(e) => set("platform", e.target.value)}>
                    <option value="">All platforms</option>
                    {PLATFORMS.map((p) => (
                      <option key={p} value={p}>
                        {PLATFORM_META[p]?.name ?? p}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="grid gap-1 text-xs font-medium text-muted-foreground">
                  Account
                  <select className={FIELD} value={filters.account ?? ""} onChange={(e) => set("account", e.target.value)}>
                    <option value="">All accounts</option>
                    {shownAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {accountLabel(a)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="grid gap-1 text-xs font-medium text-muted-foreground">
                  Batch
                  <select className={FIELD} value={filters.batch ?? ""} onChange={(e) => set("batch", e.target.value)}>
                    <option value="">All batches</option>
                    {batches === null && filters.batch && <option value={filters.batch}>{batchName(filters.batch) ?? "Selected batch"}</option>}
                    {batches === null ? (
                      <option disabled value="loading">Loading batches</option>
                    ) : (
                      batches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.count})
                        </option>
                      ))
                    )}
                  </select>
                </label>
                <label className="grid gap-1 text-xs font-medium text-muted-foreground">
                  Status
                  <select className={FIELD} value={filters.status ?? ""} onChange={(e) => set("status", isCalStatus(e.target.value) ? e.target.value : null)}>
                    <option value="">Any status</option>
                    {CAL_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {CAL_STATUS_LABEL[s]}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex items-center justify-between gap-2 pt-1">
                  <button type="button" disabled={!n} onClick={() => onFilters({ ...NO_FILTERS, q: latest.current.q })} className={cn("min-h-11 rounded-full px-3 text-sm font-medium text-muted-foreground disabled:opacity-50 [@media(hover:hover)]:hover:text-foreground", RING)}>
                    Clear filters
                  </button>
                  <button type="button" onClick={close} className={cn("min-h-11 rounded-full bg-[#B5FF00] px-4 text-sm font-semibold text-[#173A24]", RING)}>
                    Done
                  </button>
                </div>
              </div>
            )}
          </Popover>
        </div>
        <div className="flex min-w-0 items-center gap-2 max-sm:w-full">
          {views}
          {actions}
        </div>
      </div>
      {pills.length > 0 && (
        <ul className="mt-2 flex flex-wrap items-center gap-2" aria-label="Applied filters">
          {pills.map((p) => (
            <li key={p.key}>
              <button
                type="button"
                onClick={() => (p.key === "q" ? (setText(""), onFilters({ ...latest.current, q: "" })) : set(p.key, null))}
                aria-label={`Remove ${p.label}`}
                title={p.label}
                className={cn("inline-flex min-h-11 max-w-full items-center sm:max-w-[16rem] gap-1.5 rounded-full bg-secondary px-3 text-sm hairline [@media(hover:hover)]:hover:bg-secondary/70", RING)}
              >
                <span className="truncate">{p.label}</span>
                <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </button>
            </li>
          ))}
          <li>
            <button type="button" onClick={() => (setText(""), onFilters(NO_FILTERS))} className={cn("min-h-11 rounded-full px-3 text-sm font-medium underline-offset-4 [@media(hover:hover)]:hover:underline", RING)}>
              Clear all
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}
