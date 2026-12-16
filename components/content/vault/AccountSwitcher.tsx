"use client";
import { useEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import { Sheet } from "@/components/shared/Sheet";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { Button } from "@/components/ui/button";
import { PLATFORM_META } from "@/lib/domain";
import { cn } from "@/lib/utils";
import { accountName, handleOf, isPicked, pickCount, pickLabel, platformGroups, platformState, stateWord, toggleAccount, togglePlatform, type AccountPick, type PickAccount } from "@/lib/vault/view";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
/** The desktop panel opens at this width and up; below it the same list opens as a bottom sheet. */
export const SWITCHER_WIDE = "(min-width: 1024px)";

export type SwitcherAccount = PickAccount & { avatar: string | null };

/**
 * R1495: which accounts the vault shows. All accounts, one account ("Only"), one platform (its row), or any mix, with
 * a count, Select all and Clear. Every change applies at once; search, filters and sort stay as they are.
 */
export function AccountSwitcher({ accounts, pick, onPick }: { accounts: SwitcherAccount[]; pick: AccountPick; onPick: (p: AccountPick) => void }) {
  const [open, setOpen] = useState<"panel" | "sheet" | null>(null);
  const label = pickLabel(pick, accounts);
  // Closing with nothing ticked means every account again (the list already shows them all).
  const close = () => {
    setOpen(null);
    if (pick && !pick.length) onPick(null);
  };
  const trigger = (
    <button
      type="button"
      data-vault-switcher
      aria-haspopup="dialog"
      aria-expanded={open !== null}
      aria-label={`Accounts shown: ${label}. Change`}
      className={cn("inline-flex h-11 max-w-full items-center gap-2 rounded-full bg-secondary/50 pl-2 pr-4 text-[15px] font-medium hairline transition-colors hover:bg-secondary", FOCUS)}
    >
      <PickFaces pick={pick} accounts={accounts} />
      <span className="min-w-0 truncate">{label}</span>
      <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  );
  if (!accounts.length) return null;
  return (
    <>
      <Popover.Root
        open={open === "panel"}
        onOpenChange={(o) => {
          if (!o) return close();
          setOpen(window.matchMedia(SWITCHER_WIDE).matches ? "panel" : "sheet");
        }}
      >
        <Popover.Trigger asChild>{trigger}</Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            align="start"
            sideOffset={10}
            collisionPadding={12}
            aria-label="Pick accounts"
            data-lenis-prevent
            data-vault-switcher-panel
            className="lg-glass z-[70] flex max-h-[min(560px,var(--radix-popover-content-available-height))] w-[380px] flex-col overflow-hidden rounded-[24px]"
          >
            <PickerBody accounts={accounts} pick={pick} onPick={onPick} />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <Sheet open={open === "sheet"} onOpenChange={(o) => !o && close()} title="Accounts" description={pickCount(pick, accounts)}>
        <div data-vault-switcher-sheet>
          <PickerBody accounts={accounts} pick={pick} onPick={onPick} />
          <Button variant="lime" size="lg" className="mt-4 w-full" onClick={close}>
            Done
          </Button>
        </div>
      </Sheet>
    </>
  );
}

/** Up to three faces of the picked accounts beside the label. */
function PickFaces({ pick, accounts }: { pick: AccountPick; accounts: SwitcherAccount[] }) {
  const shown = (pick && pick.length ? accounts.filter((a) => pick.includes(a.id)) : accounts).slice(0, 3);
  return (
    <span className="flex shrink-0 -space-x-2" aria-hidden="true">
      {shown.map((a) => (
        <span key={a.id} className="relative">
          <AccountAvatar src={a.avatar} name={accountName(a)} className="h-7 w-7 ring-2 ring-background" />
        </span>
      ))}
    </span>
  );
}

/** A checkbox that can show "some of these" (a platform with part of its accounts ticked). */
function Box({ checked, mixed, onChange, label }: { checked: boolean; mixed?: boolean; onChange: () => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!mixed;
  }, [mixed]);
  return <input ref={ref} type="checkbox" checked={checked} aria-checked={mixed ? "mixed" : checked} onChange={onChange} aria-label={label} className="h-5 w-5 shrink-0 accent-[hsl(var(--lime))]" />;
}

function PickerBody({ accounts, pick, onPick }: { accounts: SwitcherAccount[]; pick: AccountPick; onPick: (p: AccountPick) => void }) {
  const groups = platformGroups(accounts);
  const none = !!pick && pick.length === 0;
  const row = cn("flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-2xl px-3 py-1.5 text-left transition-colors hover:bg-secondary/70 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring");
  const only = cn("min-h-11 shrink-0 rounded-full px-3 text-[13px] font-medium text-muted-foreground hover:bg-secondary hover:text-foreground", FOCUS);
  return (
    <div className="flex min-h-0 flex-col">
      <div data-lenis-prevent className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
        <label className={row}>
          <Box checked={pick === null} mixed={!!pick && pick.length > 0} onChange={() => onPick(pick === null ? [] : null)} label="All accounts" />
          <span className="flex-1 text-[15px] font-semibold">All accounts</span>
          <span className="tabular text-[13px] text-muted-foreground">{accounts.length}</span>
        </label>
        {groups.map((g) => {
          const st = platformState(pick, g.platform, accounts);
          const name = PLATFORM_META[g.platform].name;
          return (
            <div key={g.platform} role="group" aria-label={name} className="mt-1 border-t border-border/60 pt-1">
              {g.accounts.length > 1 && (
                <div className="flex items-center">
                  <label className={row}>
                    <Box checked={st === "all" && !none} mixed={st === "some" && !none} onChange={() => onPick(togglePlatform(none ? [] : pick, g.platform, accounts))} label={`All ${name} accounts`} />
                    <PlatformOrb platform={g.platform} size={28} />
                    <span className="flex-1 text-[15px] font-medium">All {name}</span>
                    <span className="tabular text-[13px] text-muted-foreground">{g.accounts.length}</span>
                  </label>
                  <button type="button" className={only} onClick={() => onPick(g.accounts.map((a) => a.id))} aria-label={`Show only ${name}`}>
                    Only
                  </button>
                </div>
              )}
              {g.accounts.map((a) => {
                const word = stateWord(a);
                const nm = accountName(a);
                return (
                  <div key={a.id} className="flex items-center" data-vault-account={a.id}>
                    <label className={cn(row, g.accounts.length > 1 && "pl-6")}>
                      <Box checked={!none && isPicked(pick, a.id)} onChange={() => onPick(toggleAccount(none ? [] : pick, a.id, accounts))} label={`${nm} on ${name}`} />
                      <span className="relative shrink-0">
                        <AccountAvatar src={a.avatar} name={nm} className="h-9 w-9" />
                        <span className="absolute -bottom-1 -right-1">
                          <PlatformOrb platform={a.platform} size={18} ring />
                        </span>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-medium">{nm}</span>
                        <span className="block truncate text-[13px] text-muted-foreground">
                          {handleOf(a)} · {name}
                        </span>
                      </span>
                      {word && <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[12px] font-medium hairline", a.state === "needs_reconnect" ? "text-warning-ink" : "text-muted-foreground")}>{word}</span>}
                    </label>
                    <button type="button" className={only} onClick={() => onPick([a.id])} aria-label={`Show only ${nm}`}>
                      Only
                    </button>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border/60 px-3 py-2">
        <span role="status" aria-live="polite" className="tabular mr-auto text-[13px] text-muted-foreground">
          {none ? `0 of ${accounts.length} selected` : pickCount(pick, accounts)}
        </span>
        <button type="button" className={only} onClick={() => onPick(null)} disabled={pick === null}>
          Select all
        </button>
        <button type="button" className={only} onClick={() => onPick([])} disabled={none}>
          Clear
        </button>
      </div>
    </div>
  );
}
