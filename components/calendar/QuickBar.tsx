"use client";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { PLATFORM_META } from "@/lib/domain";
import { barGroups, isPicked, pickLine, profileName, selectable, tapPlatform, tapProfile, NO_PICK, type QuickPick } from "@/lib/calendar/quick-bar-core";
import type { CalendarAccount } from "@/lib/calendar/load";
import { cn } from "@/lib/utils";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const PILL = cn("inline-flex min-h-11 max-w-full shrink-0 items-center gap-2 rounded-full text-sm transition-colors duration-200 motion-reduce:transition-none", FOCUS);
const ON = "bg-[#B5FF00] font-semibold text-[#173A24]";
const OFF = "bg-secondary/60 text-foreground hairline [@media(hover:hover)]:hover:bg-secondary";
/** R1610: wraps onto more lines, so every platform and profile stays in view on a phone; nothing is cut at the edge. */
const ROW = "flex min-w-0 flex-wrap gap-2";

/**
 * R1603: the Calendar's quick platform and profile bar. All accounts, then one pill per platform; a platform shows
 * its profiles under it (a tap narrows to that profile, more taps add or take one away). Every layout and date range
 * shows what is picked; the pick is remembered for this workspace. Disconnected accounts are never offered.
 */
export function QuickBar({ accounts, pick, onPick, allLabel = "All accounts" }: { accounts: readonly CalendarAccount[]; pick: QuickPick; onPick: (p: QuickPick) => void; allLabel?: string }) {
  const live = selectable(accounts);
  if (live.length < 2) return null;
  const groups = barGroups(accounts);
  const one = groups.length === 1 ? groups[0]!.platform : null;
  const platform = pick.platform ?? one;
  const shown = platform ? (groups.find((g) => g.platform === platform)?.accounts ?? []) : [];
  const all = !pick.platform;
  return (
    <div data-cal-quickbar="" className="grid min-w-0 gap-2 rounded-[22px] p-2 card-glass bg-card/50 hairline">
      {groups.length > 1 && (
        <div role="group" aria-label="Platforms" className={ROW}>
          <button type="button" aria-pressed={all} onClick={() => onPick(NO_PICK)} className={cn(PILL, "px-4", all ? ON : OFF)}>
            {allLabel}
            <span className={cn("tabular-nums text-[13px]", all ? "text-[#173A24]/80" : "text-muted-foreground")}>{live.length}</span>
          </button>
          {groups.map((g) => {
            const on = pick.platform === g.platform;
            return (
              <button key={g.platform} type="button" data-cal-platform={g.platform} aria-pressed={on} onClick={() => onPick(tapPlatform(pick, g.platform, accounts))} className={cn(PILL, "pl-1.5 pr-4", on ? ON : OFF)}>
                <PlatformOrb platform={g.platform} size={28} />
                {PLATFORM_META[g.platform].name}
                <span className={cn("tabular-nums text-[13px]", on ? "text-[#173A24]/80" : "text-muted-foreground")}>{g.accounts.length}</span>
              </button>
            );
          })}
        </div>
      )}
      {platform && shown.length > 0 && (
        <div role="group" aria-label={`${PLATFORM_META[platform].name} profiles`} className={ROW}>
          {one && (
            <button type="button" aria-pressed={all} onClick={() => onPick(NO_PICK)} className={cn(PILL, "px-4", all ? ON : OFF)}>
              {allLabel}
            </button>
          )}
          {!one && (
            <button type="button" aria-pressed={!pick.accounts.length} onClick={() => onPick(tapPlatform({ platform: null, accounts: [] }, platform, accounts))} className={cn(PILL, "px-4", !pick.accounts.length ? ON : OFF)}>
              All {PLATFORM_META[platform].name}
            </button>
          )}
          {shown.map((a) => {
            const on = isPicked(pick, a.id);
            const name = profileName(a);
            const reconnect = a.status === "needs_reconnect";
            return (
              <button
                key={a.id}
                type="button"
                data-cal-account={a.id}
                aria-pressed={on}
                aria-label={`${name} on ${PLATFORM_META[platform].name}${reconnect ? ", needs reconnecting" : ""}`}
                onClick={() => onPick(tapProfile(pick, a.id, accounts))}
                className={cn(PILL, "min-w-0 pl-1.5 pr-4 sm:max-w-[16rem]", on ? ON : OFF)}
              >
                <AccountAvatar src={a.avatar} name={name} className="h-8 w-8" />
                <span className="min-w-0 truncate">{name}</span>
                {reconnect && <span className={cn("shrink-0 rounded-full px-1.5 py-px text-[11px] font-medium hairline", on ? "text-[#173A24]" : "text-warning-ink")}>Reconnect</span>}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 px-2">
        <p role="status" aria-live="polite" className="tabular-nums min-w-0 text-[13px] text-muted-foreground">
          {pickLine(pick, accounts)}
        </p>
        {!all && (
          <button type="button" onClick={() => onPick(NO_PICK)} className={cn("min-h-11 rounded-full px-2 text-[13px] font-medium text-muted-foreground underline underline-offset-4 [@media(hover:hover)]:hover:text-foreground", FOCUS)}>
            Clear
          </button>
        )}
      </div>
    </div>
  );
}
