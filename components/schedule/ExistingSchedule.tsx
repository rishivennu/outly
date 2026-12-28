"use client";
import { useMemo, useState } from "react";
import { ChevronDown, Film, Image as ImageIcon, Type } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { fmt } from "@/components/shell/UserContext";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { contentLine, type AvailabilityJson, type AvItem } from "@/lib/schedule/availability-core";
import { cn } from "@/lib/utils";
import type { Availability } from "./useAvailability";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";
const CHIP = cn("inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-medium hairline", FOCUS);
const FREE_SHOWN = 8;

const dayName = (key: string, tz: string) => {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  return fmt(new Date(Date.UTC(y, m - 1, d, 12)), "UTC", { weekday: "short", day: "numeric", month: "short" });
};

export function ItemThumb({ it, className }: { it: Pick<AvItem, "thumb" | "format">; className?: string }) {
  const Icon = it.format === "text" ? Type : it.format === "photo" || it.format === "carousel" ? ImageIcon : Film;
  return (
    <span className={cn("grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-secondary text-muted-foreground", className)}>
      {it.thumb ? <img src={it.thumb} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" /> : <Icon className="h-4 w-4" aria-hidden />}
    </span>
  );
}

/** Platform and profile of a booked post on the selected accounts: "Instagram @name, YouTube @other". */
export function destText(av: Pick<AvailabilityJson, "accounts">, it: Pick<AvItem, "dest">) {
  return it.dest.map((d) => `${PLATFORM_META[d.platform as Platform]?.name ?? d.platform} ${av.accounts.find((a) => a.id === d.account)?.handle ?? ""}`.trim()).join(", ");
}

/**
 * R1605 (spec 2): what is already booked on the selected accounts, by date, without leaving the batch. Each date
 * folds on its own; free days are listed apart so an open day is easy to spot. `onDay` opens a date on the calendar.
 */
export function ExistingSchedule({ availability, tz, onDay, className }: { availability: Availability; tz: string; onDay?: (day: string) => void; className?: string }) {
  const av = availability.data;
  const { panel, setPanel } = availability;
  const [shut, setShut] = useState<Set<string>>(new Set());
  const groups = useMemo(() => {
    if (!av) return [];
    const byId = new Map(av.items.map((it) => [it.id, it]));
    return av.days.flatMap((d) => {
      const items = d.items.map((id) => byId.get(id)!).filter((it) => it && (!panel.account || it.dest.some((x) => x.account === panel.account)));
      if (!items.length) return [];
      const posts = new Set(items.map((i) => i.content)).size;
      const destinations = items.reduce((n, i) => n + (panel.account ? i.dest.filter((x) => x.account === panel.account).length : i.dest.length), 0);
      return [{ key: d.key, items, posts, destinations }];
    });
  }, [av, panel.account]);
  const free = useMemo(() => (av ? av.days.filter((d) => d.state !== "off" && (panel.account ? (d.accounts[panel.account]?.posts ?? 0) === 0 : d.posts === 0)).map((d) => d.key) : []), [av, panel.account]);
  if (!av) return null;
  const shown = panel.account ? av.accounts.find((a) => a.id === panel.account) : null;
  const total = new Set(groups.flatMap((g) => g.items.map((i) => i.content))).size;
  const weeks = Math.round(av.span / 7);
  const toggle = (k: string) => setShut((s) => (s.has(k) ? new Set([...s].filter((x) => x !== k)) : new Set([...s, k])));
  return (
    <section id="existing-schedule" aria-labelledby="existing-h" className={cn("min-w-0 rounded-[20px] p-3 hairline", className)}>
      <button type="button" aria-expanded={panel.open} aria-controls="existing-body" onClick={() => setPanel({ ...panel, open: !panel.open })} className={cn("flex min-h-11 w-full items-center justify-between gap-2 rounded-xl text-left", FOCUS)}>
        <span className="min-w-0">
          <span id="existing-h" className="block text-sm font-semibold">
            Existing schedule
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {total ? `${total} post${total === 1 ? "" : "s"} on ${groups.length} day${groups.length === 1 ? "" : "s"}` : "Nothing booked"} · next {weeks} weeks{shown ? ` · ${shown.handle}` : ""}
          </span>
        </span>
        <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none", panel.open && "rotate-180")} aria-hidden />
      </button>
      {panel.open && (
        <div id="existing-body" className="mt-2 space-y-3">
          {av.accounts.length > 1 && (
            <div role="group" aria-label="Show the schedule of" className="scrollbar-none -m-1 flex min-w-0 gap-2 overflow-x-auto p-1">
              <button type="button" aria-pressed={!panel.account} onClick={() => setPanel({ open: true, account: null })} className={cn(CHIP, !panel.account ? "bg-foreground text-background" : "bg-background/60")}>
                All selected
              </button>
              {av.accounts.map((a) => (
                <button key={a.id} type="button" aria-pressed={panel.account === a.id} onClick={() => setPanel({ open: true, account: a.id })} className={cn(CHIP, "pl-1.5", panel.account === a.id ? "bg-foreground text-background" : "bg-background/60")}>
                  <PlatformOrb platform={a.platform as Platform} size={22} surface={panel.account === a.id ? "inverse" : undefined} />
                  <span className="max-w-[9rem] truncate">{a.handle}</span>
                  <span className="sr-only"> on {PLATFORM_META[a.platform as Platform]?.name ?? a.platform}</span>
                </button>
              ))}
            </div>
          )}
          {free.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-muted-foreground">Free days</p>
              <ul className="mt-1 flex flex-wrap gap-1.5" aria-label="Free days">
                {free.slice(0, FREE_SHOWN).map((k) => (
                  <li key={k}>
                    {onDay ? (
                      <button type="button" onClick={() => onDay(k)} className={cn(CHIP, "min-h-9 bg-card/40 touch:min-h-11")}>
                        {dayName(k, tz)}
                      </button>
                    ) : (
                      <span className="inline-flex min-h-9 items-center rounded-full px-3 text-xs hairline">{dayName(k, tz)}</span>
                    )}
                  </li>
                ))}
                {free.length > FREE_SHOWN && <li className="self-center text-xs text-muted-foreground">and {free.length - FREE_SHOWN} more</li>}
              </ul>
            </div>
          )}
          {groups.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing is booked on {shown ? shown.handle : "these accounts"} in the next {weeks} weeks.</p>
          ) : (
            <ol className="space-y-2" aria-label="Booked posts by date">
              {groups.map((g) => {
                const open = !shut.has(g.key);
                return (
                  <li key={g.key} className="rounded-2xl bg-secondary/30 hairline">
                    <button type="button" aria-expanded={open} onClick={() => toggle(g.key)} className={cn("flex min-h-11 w-full items-center justify-between gap-2 rounded-2xl px-3 text-left", FOCUS)}>
                      <span className="text-sm font-semibold">{dayName(g.key, tz)}</span>
                      <span className="flex items-center gap-2 text-xs tabular-nums text-muted-foreground">
                        {contentLine(g.posts, g.destinations)} that day
                        <ChevronDown className={cn("h-4 w-4 transition-transform motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
                      </span>
                    </button>
                    {open && (
                      <ul className="space-y-1 px-2 pb-2">
                        {g.items.map((it) => (
                          <li key={it.id} className="flex min-w-0 items-center gap-2.5 rounded-xl p-1.5">
                            <ItemThumb it={it} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm">{it.title}</span>
                              <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                                {[...new Set(it.dest.map((d) => d.platform))].map((p) => (
                                  <PlatformOrb key={p} platform={p as Platform} size={16} />
                                ))}
                                <span className="truncate">{destText(av, it)}</span>
                              </span>
                            </span>
                            <span className="shrink-0 text-xs font-semibold tabular-nums">{fmt(it.at, tz, { hour: "numeric", minute: "2-digit" })}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {open && onDay && (
                      <button type="button" onClick={() => onDay(g.key)} className={cn("mb-2 ml-3 min-h-11 text-xs font-medium text-muted-foreground underline underline-offset-4", FOCUS)}>
                        Open this day
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
          {av.truncated && <p className="text-xs text-muted-foreground">Showing the first {av.items.length} posts of a very busy stretch.</p>}
        </div>
      )}
    </section>
  );
}
