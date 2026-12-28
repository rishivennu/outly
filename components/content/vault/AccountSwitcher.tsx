"use client";
import { useEffect, useState } from "react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { cn } from "@/lib/utils";
import { FIT_ICON, FIT_LABEL, FIT_ROW, useFitRow } from "@/lib/client/fit-row";
import { accountName, handleOf, platformGroups, scopeIds, scopeOf, stateWord, tapPlatform, tapProfile, tickerWord, wholeScope, type AccountPick, type PickAccount } from "@/lib/vault/view";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
/** One pill, 44px tall. ON = picked (solid, like the filter chips), OFF = in view, OUT = left out of a narrowed view. */
const PILL = cn("inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full text-sm transition-colors", FOCUS);
const ON = "bg-foreground font-medium text-background";
const OFF = "bg-secondary/50 text-foreground hairline hover:bg-secondary";
const OUT = "text-muted-foreground hairline hover:bg-secondary/60 hover:text-foreground";
/** R1611: a row of pills, one line (FitRow auto layout): names while they fit, else logos and photos, swiping if needed. */
const ROW = FIT_ROW;

export type SwitcherAccount = PickAccount & { avatar: string | null };

/**
 * R1502 (was a dropdown list in R1495): which accounts the vault shows, as pills that are all on screen at once.
 * The top row is the platforms (All accounts, then one pill per platform); under it, that platform's profiles. A
 * platform pill shows all of its accounts; a profile pill narrows to that one, more taps add or take one away. With
 * one platform there is a single row: All accounts, then the profiles. Every tap applies at once.
 */
export function AccountSwitcher({ accounts, pick, onPick }: { accounts: SwitcherAccount[]; pick: AccountPick; onPick: (p: AccountPick) => void }) {
  const groups = platformGroups(accounts);
  const [scope, setScope] = useState<Platform | null>(() => scopeOf(pick, accounts));
  // Clear filters (or a link to every account) resets the pick from outside: back to All.
  useEffect(() => {
    if (!pick || !pick.length) setScope(null);
  }, [pick]);
  const tops = useFitRow<HTMLDivElement>(`${scope}:${pick?.join() ?? ""}`, `${groups.map((g) => g.platform).join()}|${accounts.length}`);
  const unders = useFitRow<HTMLDivElement>(`${scope}:${pick?.join() ?? ""}`, `${scope}|${accounts.map((a) => a.id).join()}`);
  if (accounts.length < 2) return null;
  // A pick reaching past the platform that is on (set from outside) moves the pills to where it really is.
  const fits = (p: Platform) => !pick || pick.every((id) => scopeIds(p, accounts).includes(id));
  const sc = scope && groups.length > 1 && groups.some((g) => g.platform === scope) ? (fits(scope) ? scope : scopeOf(pick, accounts)) : null;
  const whole = wholeScope(pick, sc, accounts);
  const all = !pick || !pick.length;
  const shown = sc ? accounts.filter((a) => a.platform === sc) : groups.flatMap((g) => g.accounts);
  const toAll = () => {
    setScope(null);
    onPick(null);
  };
  // The pill already on goes back to its whole platform first, then to every account.
  const toPlatform = (p: Platform) => {
    const next = p === sc && whole ? null : p;
    setScope(next);
    onPick(tapPlatform(next, accounts));
  };
  const allPill = (
    <button type="button" data-vault-all aria-pressed={all} aria-label={`All accounts, ${accounts.length}`} onClick={toAll} className={cn(PILL, "whitespace-nowrap px-4", all ? ON : OFF)}>
      <span aria-hidden="true">All</span>
      <span aria-hidden="true" className={FIT_LABEL}>accounts</span>
      <span aria-hidden="true" className={cn("tabular text-[13px]", all ? "text-background/70" : "text-muted-foreground")}>{accounts.length}</span>
    </button>
  );
  return (
    <div data-vault-switcher className="grid gap-2.5">
      {groups.length > 1 && (
        <div ref={tops} role="group" aria-label="Platforms" className={ROW}>
          {allPill}
          {groups.map((g) => {
            const on = sc === g.platform;
            return (
              <button key={g.platform} type="button" data-vault-platform={g.platform} aria-pressed={on} aria-label={`${PLATFORM_META[g.platform].name}, ${g.accounts.length}`} title={PLATFORM_META[g.platform].name} onClick={() => toPlatform(g.platform)} className={cn(PILL, "pl-1.5 pr-4", FIT_ICON, on ? ON : OFF)}>
                <PlatformOrb platform={g.platform} size={30} />
                <span aria-hidden="true" className={cn("whitespace-nowrap", FIT_LABEL)}>{PLATFORM_META[g.platform].name}</span>
                <span aria-hidden="true" className={cn("tabular text-[13px]", FIT_LABEL, on ? "text-background/70" : "text-muted-foreground")}>{g.accounts.length}</span>
              </button>
            );
          })}
        </div>
      )}
      <div ref={unders} role="group" aria-label={sc ? `${PLATFORM_META[sc].name} accounts` : "Accounts"} className={ROW}>
        {groups.length < 2 && allPill}
        {shown.map((a) => {
          const on = !whole && !!pick?.includes(a.id);
          const out = !whole && !on;
          const nm = accountName(a);
          const word = stateWord(a);
          return (
            <button
              key={a.id}
              type="button"
              data-vault-account={a.id}
              aria-pressed={on}
              aria-label={`${nm}, ${handleOf(a)} on ${PLATFORM_META[a.platform].name}${word ? `, ${word}` : ""}`}
              title={nm}
              onClick={() => onPick(tapProfile(pick, sc, a.id, accounts))}
              className={cn(PILL, "max-w-[17rem] pl-1.5 pr-4", FIT_ICON, on ? ON : out ? OUT : OFF)}
            >
              <span className={cn("relative shrink-0", out && "opacity-60")}>
                <AccountAvatar src={a.avatar} name={nm} className="h-8 w-8" />
                <span className="absolute -bottom-1 -right-1">
                  <PlatformOrb platform={a.platform} size={16} ring />
                </span>
              </span>
              <span aria-hidden="true" className={cn("min-w-0 truncate", FIT_LABEL)}>{nm}</span>
              {word && <span aria-hidden="true" className={cn(FIT_LABEL, "shrink-0 rounded-full px-1.5 py-px text-[11px] font-medium", on ? "bg-background/15" : "hairline", !on && a.state === "needs_reconnect" ? "text-warning-ink" : !on && "text-muted-foreground")}>{word}</span>}
            </button>
          );
        })}
      </div>
      <div className="flex min-h-11 flex-wrap items-center gap-x-3">
        <p role="status" aria-live="polite" className="tabular text-[13px] text-muted-foreground">
          {tickerWord(pick, sc, accounts)}
        </p>
        {!all && (
          <button type="button" onClick={toAll} className={cn("min-h-11 rounded-full px-2 text-[13px] font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground", FOCUS)}>
            Show all accounts
          </button>
        )}
      </div>
    </div>
  );
}
