"use client";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { PLATFORM_META } from "@/lib/domain";
import { barGroups, isPicked, pickLine, profileName, selectable, tapPlatform, tapProfile, NO_PICK, type QuickPick } from "@/lib/calendar/quick-bar-core";
import type { CalendarAccount } from "@/lib/calendar/load";
import { cn } from "@/lib/utils";
import { FIT_ICON, FIT_LABEL, FIT_ROW, useFitRow } from "@/lib/client/fit-row";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const PILL = cn("inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full text-sm transition-colors duration-200 motion-reduce:transition-none", FOCUS);
const ON = "bg-[#B5FF00] font-semibold text-[#173A24]";
const OFF = "bg-secondary/60 text-foreground hairline [@media(hover:hover)]:hover:bg-secondary";
/**
 * R1611: one line each (FitRow auto layout). With room the pills show their names; on a phone, or when the names
 * would not fit, a platform is its logo and a profile its photo with the platform badge, and the row swipes if needed.
 */
const ROW = FIT_ROW;

/**
 * R1603: the Calendar's quick platform and profile bar. All accounts, then one pill per platform; a platform shows
 * its profiles under it (a tap narrows to that profile, more taps add or take one away). Every layout and date range
 * shows what is picked; the pick is remembered for this workspace. Disconnected accounts are never offered.
 */
export function QuickBar({ accounts, pick, onPick, allLabel = "All accounts" }: { accounts: readonly CalendarAccount[]; pick: QuickPick; onPick: (p: QuickPick) => void; allLabel?: string }) {
  const live = selectable(accounts);
  const groups = barGroups(accounts);
  const one = groups.length === 1 ? groups[0]!.platform : null;
  const platform = pick.platform ?? one;
  const shown = platform ? (groups.find((g) => g.platform === platform)?.accounts ?? []) : [];
  const all = !pick.platform;
  const picked = `${pick.platform ?? ""}:${pick.accounts.join(",")}`;
  const top = useFitRow<HTMLDivElement>(picked, `${groups.map((g) => g.platform).join()}|${live.length}`);
  const under = useFitRow<HTMLDivElement>(picked, `${platform ?? ""}|${shown.map((a) => a.id).join()}`);
  if (live.length < 2) return null;
  return (
    <div data-cal-quickbar="" className="grid min-w-0 gap-2 rounded-[22px] p-2 card-glass bg-card/50 hairline">
      {groups.length > 1 && (
        <div ref={top} role="group" aria-label="Platforms" className={ROW}>
          <button type="button" aria-pressed={all} aria-label={`${allLabel}, ${live.length}`} onClick={() => onPick(NO_PICK)} className={cn(PILL, "px-4", all ? ON : OFF)}>
            <span className="whitespace-nowrap" aria-hidden="true">
              <span className={FIT_LABEL}>{allLabel}</span>
              <span className="hidden group-data-[fit=compact]/fit:inline">All</span>
            </span>
            <span aria-hidden="true" className={cn("tabular-nums text-[13px]", all ? "text-[#173A24]/80" : "text-muted-foreground")}>{live.length}</span>
          </button>
          {groups.map((g) => {
            const on = pick.platform === g.platform;
            return (
              <button key={g.platform} type="button" data-cal-platform={g.platform} aria-pressed={on} aria-label={`${PLATFORM_META[g.platform].name}, ${g.accounts.length}`} title={PLATFORM_META[g.platform].name} onClick={() => onPick(tapPlatform(pick, g.platform, accounts))} className={cn(PILL, "pl-1.5 pr-4", FIT_ICON, on ? ON : OFF)}>
                <PlatformOrb platform={g.platform} size={28} />
                <span aria-hidden="true" className={cn("whitespace-nowrap", FIT_LABEL)}>{PLATFORM_META[g.platform].name}</span>
                <span aria-hidden="true" className={cn("tabular-nums text-[13px]", FIT_LABEL, on ? "text-[#173A24]/80" : "text-muted-foreground")}>{g.accounts.length}</span>
              </button>
            );
          })}
        </div>
      )}
      {platform && shown.length > 0 && (
        <div ref={under} role="group" aria-label={`${PLATFORM_META[platform].name} profiles`} className={ROW}>
          {one && (
            <button type="button" aria-pressed={all} aria-label={allLabel} onClick={() => onPick(NO_PICK)} className={cn(PILL, "whitespace-nowrap px-4", all ? ON : OFF)}>
              <span aria-hidden="true" className={FIT_LABEL}>{allLabel}</span>
              <span aria-hidden="true" className="hidden group-data-[fit=compact]/fit:inline">All</span>
            </button>
          )}
          {!one && (
            <button type="button" aria-pressed={!pick.accounts.length} aria-label={`All ${PLATFORM_META[platform].name}`} onClick={() => onPick(tapPlatform({ platform: null, accounts: [] }, platform, accounts))} className={cn(PILL, "whitespace-nowrap px-4", !pick.accounts.length ? ON : OFF)}>
              <span aria-hidden="true">All</span>
              <span aria-hidden="true" className={FIT_LABEL}>{PLATFORM_META[platform].name}</span>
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
                title={name}
                onClick={() => onPick(tapProfile(pick, a.id, accounts))}
                className={cn(PILL, "max-w-[16rem] pl-1.5 pr-4", FIT_ICON, on ? ON : OFF)}
              >
                {/* R1611: the photo carries its platform's badge, so a photo alone says whose account and where. */}
                <span className="relative shrink-0">
                  <AccountAvatar src={a.avatar} name={name} className="h-8 w-8" />
                  <PlatformOrb platform={platform} size={14} ring className="absolute -bottom-0.5 -right-1" />
                  {reconnect && <span className="absolute -right-0.5 -top-0.5 hidden h-2.5 w-2.5 rounded-full bg-warning ring-2 ring-background group-data-[fit=compact]/fit:block" aria-hidden="true" />}
                </span>
                <span aria-hidden="true" className={cn("min-w-0 truncate", FIT_LABEL)}>{name}</span>
                {reconnect && <span aria-hidden="true" className={cn("shrink-0 rounded-full px-1.5 py-px text-[11px] font-medium hairline", FIT_LABEL, on ? "text-[#173A24]" : "text-warning-ink")}>Reconnect</span>}
              </button>
            );
          })}
        </div>
      )}
      {/* R1611: "Showing all N accounts" says nothing a phone needs, so there it is only read out, never a row. */}
      <div className={cn("flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 px-2", all && "max-sm:sr-only")}>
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
