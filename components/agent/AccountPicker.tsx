"use client";
import { useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Search } from "lucide-react";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import type { AccountCapsView } from "@/lib/agent/views";
import { fmtHandle } from "@/lib/handle";
import { cn } from "@/lib/utils";
import { PracticeTag } from "./bits";
import { accountGroups, platformName } from "./agent-core";
import { scopeLabel, togglePlatform } from "./chat-core";

export const accountName = (a: Pick<AccountCapsView, "handle" | "displayName" | "platform">) => fmtHandle(a.handle) || a.displayName || platformName(a.platform);

const ROW = "flex min-h-11 w-full items-center gap-3 rounded-2xl px-2 py-1.5 text-left";

function Avatar({ a }: { a: Pick<AccountCapsView, "avatarUrl" | "platform"> }) {
  return (
    <span aria-hidden className="relative grid h-7 w-7 shrink-0 place-items-center overflow-visible rounded-full bg-secondary">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {a.avatarUrl ? <img src={a.avatarUrl} alt="" className="h-7 w-7 rounded-full object-cover" loading="lazy" referrerPolicy="no-referrer" /> : <PlatformGlyph platform={a.platform} className="h-4 w-4" />}
      {a.avatarUrl && (
        <span className="absolute -bottom-0.5 -right-0.5 grid h-3.5 w-3.5 place-items-center rounded-full bg-card">
          <PlatformGlyph platform={a.platform} className="h-2.5 w-2.5" />
        </span>
      )}
    </span>
  );
}

function Tick({ on, part = false }: { on: boolean; part?: boolean }) {
  return (
    <span aria-hidden className={cn("grid h-5 w-5 shrink-0 place-items-center rounded-md hairline", on ? "bg-foreground text-background" : "bg-background")}>
      {on ? <Check className="h-3.5 w-3.5" /> : part ? <span className="h-0.5 w-2.5 rounded-full bg-foreground" /> : null}
    </span>
  );
}

/**
 * R1554: the composer's account selector. R1572: the scope of what you ask. "All accounts" (none picked: the agent
 * works out the accounts from your words and asks when it isn't sure), a whole platform, or single profiles, with
 * their pictures. An account the agent can't act on stays disabled with its reason. The scope stays for the chat's
 * follow-ups until you change it.
 */
export function AccountPicker({ accounts, picked, onChange, disabled }: { accounts: AccountCapsView[]; picked: string[]; onChange: (ids: string[]) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const groups = useMemo(() => accountGroups(accounts, q), [accounts, q]);
  const label = scopeLabel(accounts, picked);
  const one = picked.length === 1 ? accounts.find((a) => a.accountId === picked[0]) : undefined;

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
          className="inline-flex min-h-9 touch:min-h-11 min-w-0 max-w-[14rem] items-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium text-muted-foreground transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 aria-[expanded=true]:bg-secondary aria-[expanded=true]:text-foreground"
          disabled={disabled || accounts.length === 0}
          aria-label={`Accounts: ${label.text}`}
          data-agent-scope
        >
          {one ? (
            <Avatar a={one} />
          ) : (
            <span aria-hidden className="flex shrink-0 -space-x-1">
              {label.platforms.slice(0, 3).map((p) => (
                <span key={p} className="grid h-5 w-5 place-items-center rounded-full bg-card hairline">
                  <PlatformGlyph platform={p} className="h-3 w-3" />
                </span>
              ))}
            </span>
          )}
          <span className="min-w-0 truncate">{label.text}</span>
          <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform duration-menu motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          aria-label="Choose accounts"
          onOpenAutoFocus={(e) => {
            if (!search.current) return;
            e.preventDefault();
            search.current.focus();
          }}
          className="glass hairline z-[65] flex max-h-[min(28rem,60dvh,var(--radix-popover-content-available-height))] w-[min(22rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-[20px] shadow-[0_18px_40px_-20px_rgb(0_0_0/.5)] outline-none"
        >
          {accounts.length > 5 && (
            <div className="border-b border-border/60 p-2">
              <label className="flex min-h-11 items-center gap-2 rounded-full bg-background/70 px-3 hairline focus-within:outline focus-within:outline-2 focus-within:outline-ring">
                <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="sr-only">Search accounts</span>
                <input ref={search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search accounts" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
              </label>
            </div>
          )}
          <div data-lenis-prevent className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
            {!q && (
              <button type="button" aria-pressed={picked.length === 0} className={cn(ROW, "mb-1 [@media(hover:hover)]:hover:bg-secondary/60")} onClick={() => onChange([])}>
                <Tick on={picked.length === 0} />
                <span className="min-w-0 flex-1 text-sm font-medium">All accounts</span>
              </button>
            )}
            {groups.length === 0 && <p className="px-2 py-3 text-[13px] text-muted-foreground">No account matches that.</p>}
            {groups.map((g) => {
              const usable = g.items.filter((x) => !x.chip.disabled).map((x) => x.a.accountId);
              const onCount = usable.filter((x) => picked.includes(x)).length;
              const whole = usable.length > 0 && onCount === usable.length;
              return (
                <fieldset key={g.platform} className="mb-1 last:mb-0">
                  <legend className="sr-only">{g.label}</legend>
                  <button type="button" aria-pressed={whole} disabled={usable.length === 0} className={cn(ROW, "disabled:cursor-not-allowed disabled:opacity-60 [@media(hover:hover)]:hover:bg-secondary/60")} onClick={() => onChange(togglePlatform(accounts, picked, g.platform))}>
                    <Tick on={whole} part={onCount > 0 && !whole} />
                    <PlatformGlyph platform={g.platform} className="h-4 w-4 shrink-0" />
                    <span className="min-w-0 flex-1 text-sm font-semibold">All {g.label}</span>
                    <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">{g.items.length}</span>
                  </button>
                  {g.items.map(({ a, chip }) => {
                    const on = picked.includes(a.accountId);
                    return (
                      <label key={a.accountId} className={cn(ROW, "pl-6", chip.disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer [@media(hover:hover)]:hover:bg-secondary/60")}>
                        <input type="checkbox" className="peer sr-only" checked={on} disabled={chip.disabled} onChange={() => onChange(on ? picked.filter((x) => x !== a.accountId) : [...picked, a.accountId])} />
                        <span className="peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-ring rounded-md">
                          <Tick on={on} />
                        </span>
                        <Avatar a={a} />
                        <span className="min-w-0 flex-1">
                          <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
                            <span className="min-w-0 truncate">{accountName(a)}</span>
                            {a.practice && <PracticeTag />}
                          </span>
                          {chip.hint && <span className="block text-[12px] text-muted-foreground [overflow-wrap:anywhere]">{chip.disabled ? `Can't use: ${chip.hint}` : chip.hint}</span>}
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
