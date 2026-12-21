"use client";
import { useId, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Search, Users } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { scopeMatches, type ScopeGroup, type ScopeOption } from "@/lib/scope-core";
import type { Platform } from "@/lib/domain";
import { cn } from "@/lib/utils";
import { POP_PANEL } from "./PopMenu";

/**
 * R1551 (12-21): the one account switcher of Analytics and Auto-replies. A compact button names the current scope
 * (every account, one platform, or one profile); the panel lists the choices grouped by platform, with a search once
 * the list is long. Picking only reports the choice: the page reloads its data for it, so nothing here ever shows
 * numbers from an account the person cannot see.
 */
const RING = "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
const SEARCH_FROM = 7;

function Mark({ o, size = 18 }: { o: Pick<ScopeOption, "kind" | "platform" | "avatar">; size?: number }) {
  if (o.kind === "all" || !o.platform) return <Users className="shrink-0 text-muted-foreground" style={{ width: size, height: size }} aria-hidden="true" />;
  if (o.kind === "profile" && o.avatar)
    return (
      <span className="relative shrink-0" style={{ width: size + 4, height: size + 4 }} aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={o.avatar} alt="" referrerPolicy="no-referrer" className="h-full w-full rounded-full object-cover hairline" />
        <span className="absolute -bottom-0.5 -right-0.5">
          <PlatformOrb platform={o.platform as Platform} size={11} />
        </span>
      </span>
    );
  return <PlatformOrb platform={o.platform as Platform} size={size} />;
}

export function ScopePicker({ groups, value, onChange, label = "Accounts", className, disabled }: { groups: ScopeGroup[]; value: string; onChange: (id: string) => void; label?: string; className?: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const searchId = useId();
  const all = useMemo(() => groups.flatMap((g) => g.options), [groups]);
  const current = all.find((o) => o.id === value) ?? all[0];
  const shown = useMemo(() => groups.map((g) => ({ ...g, options: g.options.filter((o) => scopeMatches(o, q)) })).filter((g) => g.options.length), [groups, q]);
  const rows = () => Array.from(list.current?.querySelectorAll<HTMLButtonElement>("[role=option]") ?? []);
  const onKey = (e: React.KeyboardEvent) => {
    const r = rows();
    if (!r.length) return;
    const i = r.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: r.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    r[(to + r.length) % r.length]?.focus();
  };
  if (!current) return null;
  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQ("");
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`${label}: ${current.label}`}
          aria-haspopup="listbox"
          className={cn("inline-flex min-h-11 min-w-0 max-w-full items-center gap-2 rounded-full bg-secondary/60 py-1 pl-2 pr-3 text-[13.5px] font-medium hairline transition-colors disabled:opacity-60 [@media(hover:hover)]:hover:bg-secondary", RING, className)}
        >
          <Mark o={current} />
          <span className="min-w-0 truncate">{current.label}</span>
          <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-menu motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          data-lenis-prevent
          className={cn(POP_PANEL, "w-[min(92vw,20rem)]")}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (all.length >= SEARCH_FROM ? document.getElementById(searchId) : rows().find((r) => r.getAttribute("aria-selected") === "true") ?? rows()[0])?.focus();
          }}
        >
          {all.length >= SEARCH_FROM && (
            <label className="mb-1 flex min-h-11 items-center gap-2 rounded-2xl bg-secondary/50 px-3 hairline">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="sr-only">Search accounts</span>
              <input
                id={searchId}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    rows()[0]?.focus();
                  }
                }}
                placeholder="Search accounts"
                className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-muted-foreground"
              />
            </label>
          )}
          <div ref={list} role="listbox" aria-label={label} onKeyDown={onKey}>
            {shown.map((g) => (
              <div key={g.id} role="group" aria-label={g.label || undefined}>
                {g.label && <p className="px-3 pb-1 pt-2 text-[11.5px] font-semibold text-muted-foreground">{g.label}</p>}
                {g.options.map((o) => {
                  const on = o.id === current.id;
                  return (
                    <button
                      key={o.id}
                      type="button"
                      role="option"
                      aria-selected={on}
                      onClick={() => {
                        setOpen(false);
                        setQ("");
                        if (!on) onChange(o.id);
                      }}
                      className={cn("flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-3 text-left text-[13.5px] transition-colors [@media(hover:hover)]:hover:bg-secondary/70", on && "bg-secondary/80 font-semibold", RING)}
                    >
                      <Mark o={o} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{o.label}</span>
                        {o.sub && <span className="block truncate text-[12px] font-normal text-muted-foreground">{o.sub}</span>}
                      </span>
                      {on && <Check className="h-4 w-4 shrink-0" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            ))}
            {!shown.length && <p className="px-3 py-3 text-[13px] text-muted-foreground">No account matches that.</p>}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
