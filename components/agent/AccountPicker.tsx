"use client";
import { useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Search, Users } from "lucide-react";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import type { AccountCapsView } from "@/lib/agent/views";
import { fmtHandle } from "@/lib/handle";
import { cn } from "@/lib/utils";
import { PracticeTag, SMALL_BTN } from "./bits";
import { accountGroups, authorizedIds, platformName } from "./agent-core";

export const accountName = (a: Pick<AccountCapsView, "handle" | "displayName" | "platform">) => fmtHandle(a.handle) || a.displayName || platformName(a.platform);

/**
 * R1554: the composer's account selector. Searchable, grouped by platform; an account the agent can't act on stays
 * disabled with its reason, so nothing is ever picked by accident. None picked = the agent decides from the
 * instruction, and asks when it can't tell.
 */
export function AccountPicker({ accounts, picked, onChange, disabled }: { accounts: AccountCapsView[]; picked: string[]; onChange: (ids: string[]) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const groups = useMemo(() => accountGroups(accounts, q), [accounts, q]);
  const allowed = useMemo(() => authorizedIds(accounts), [accounts]);
  const allOn = allowed.length > 0 && allowed.every((x) => picked.includes(x));

  const one = picked.length === 1 ? accounts.find((a) => a.accountId === picked[0]) : undefined;
  const label = picked.length === 0 ? "Accounts" : one ? accountName(one) : `${picked.length} accounts`;

  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQ("");
      }}
    >
      <Popover.Trigger asChild>
        <button type="button" className={cn(SMALL_BTN, "min-w-0 max-w-full")} disabled={disabled || accounts.length === 0}>
          <Users className="h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">{label}</span>
          <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-menu motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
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
            e.preventDefault();
            search.current?.focus();
          }}
          className="glass hairline z-[65] flex max-h-[min(26rem,60dvh,var(--radix-popover-content-available-height))] w-[min(22rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-[20px] shadow-[0_18px_40px_-20px_rgb(0_0_0/.5)] outline-none"
        >
          <div className="border-b border-border/60 p-2">
            <label className="flex min-h-11 items-center gap-2 rounded-full bg-background/70 px-3 hairline focus-within:outline focus-within:outline-2 focus-within:outline-ring">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="sr-only">Search accounts</span>
              <input ref={search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search accounts" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
            </label>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className={SMALL_BTN} disabled={allowed.length === 0 || allOn} onClick={() => onChange([...new Set([...picked, ...allowed])])}>Select all authorized</button>
              <button type="button" className={SMALL_BTN} disabled={picked.length === 0} onClick={() => onChange([])}>Clear</button>
            </div>
          </div>
          <div data-lenis-prevent className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
            {groups.length === 0 && <p className="px-2 py-3 text-[13px] text-muted-foreground">No account matches that.</p>}
            {groups.map((g) => (
              <fieldset key={g.platform} className="mb-2 last:mb-0">
                <legend className="flex items-center gap-2 px-2 pb-1 text-[12px] font-semibold text-muted-foreground">
                  <PlatformGlyph platform={g.platform} className="h-3.5 w-3.5" /> {g.label}
                </legend>
                {g.items.map(({ a, chip }) => {
                  const on = picked.includes(a.accountId);
                  return (
                    <label key={a.accountId} className={cn("flex min-h-11 items-start gap-3 rounded-2xl px-2 py-2", chip.disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer [@media(hover:hover)]:hover:bg-secondary/60")}>
                      <input type="checkbox" className="peer sr-only" checked={on} disabled={chip.disabled} onChange={() => onChange(on ? picked.filter((x) => x !== a.accountId) : [...picked, a.accountId])} />
                      <span aria-hidden className={cn("mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md hairline peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-ring", on ? "bg-foreground text-background" : "bg-background")}>
                        {on && <Check className="h-3.5 w-3.5" />}
                      </span>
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
            ))}
          </div>
          <p className="border-t border-border/60 px-4 py-2 text-[12px] text-muted-foreground">None picked: the agent works out the accounts from your words and asks when it isn't sure.</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
