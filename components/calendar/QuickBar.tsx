"use client";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { PLATFORM_META } from "@/lib/domain";
import { barGroups, isPicked, pickLine, profileName, selectable, tapPlatform, tapProfile, NO_PICK, type QuickPick } from "@/lib/calendar/quick-bar-core";
import type { CalendarAccount } from "@/lib/calendar/load";
import { cn } from "@/lib/utils";
import { FIT_ICON, FIT_LABEL, FIT_ROW, FIT_SUB, useFitRow } from "@/lib/client/fit-row";
import { useLayoutEffect, useRef } from "react";
import { glideCapture, glidePlay, type GlideSnap } from "@/lib/motion/row-glide";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
// R1618: the dimming of the profiles you did not pick, and a tap, ease too (they used to switch in one frame).
const PILL = cn("inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full text-sm transition-[color,background-color,box-shadow,opacity] duration-200 motion-reduce:transition-none", FOCUS);
const ON = "bg-[hsl(var(--pick))] font-semibold text-[#173A24]"; // R1613: --pick, a step down from full lime
// R1613: a photo-less profile shows its initial on brand lime; inside the picked fill that glowed, so it goes deep green.
const ON_INITIAL = "[&_.lime-bg]:bg-none [&_.lime-bg]:bg-[#173A24]/[0.16] group-data-[fit=compact]/fit:[&_.lime-bg]:bg-[hsl(var(--lime))]"; // compact: no fill behind it, so it stays lime
// R1614: a logo or photo alone (compact row) is not filled when picked, which put a lime disc behind a full-colour
// logo; it gets a soft tint and a lime ring instead, the way a picked photo reads elsewhere.
const ON_ICON = "group-data-[fit=compact]/fit:bg-[hsl(var(--pick)/0.2)] group-data-[fit=compact]/fit:font-medium group-data-[fit=compact]/fit:ring-2 group-data-[fit=compact]/fit:ring-inset group-data-[fit=compact]/fit:ring-[hsl(var(--pick))]";
const OFF = "bg-secondary/60 text-foreground hairline [@media(hover:hover)]:hover:bg-secondary";
/** Inside the open platform's capsule the profiles sit on its tint, so they need no outline of their own. */
const IN = "text-foreground [@media(hover:hover)]:hover:bg-background/70";
/**
 * R1611: one line (FitRow auto layout). With room the pills show their names; on a phone, or when the names would
 * not fit, a platform is its logo and a profile its photo with the platform badge, and the row swipes if needed.
 */
const ROW = FIT_ROW;

/**
 * R1621: Home's look (`fill`). The row uses the whole width: every platform takes an equal share of what is left, so
 * nothing trails off into an empty half; on a computer each keeps its name and count, and an opened platform shows its
 * profiles as photos before the names of the others give way. No outlines, no filled pills: the pick is a soft pane
 * with a thin lime edge. On a phone a platform is its logo with its account count beside it. 44px targets everywhere.
 * R1625: the bars of the other pages wear the same (components/accounts/PlatformRow.tsx).
 */
export const F_PILL = cn("inline-flex min-h-11 min-w-11 shrink-0 grow items-center justify-center gap-1.5 rounded-[14px] text-[14px] transition-[color,background-color,box-shadow,opacity] duration-200 motion-reduce:transition-none sm:gap-2", FOCUS);
export const F_ON = "bg-foreground/[0.1] font-semibold text-foreground ring-[1.5px] ring-inset ring-[hsl(var(--lime-ink)/0.75)] dark:ring-[hsl(var(--lime)/0.7)]";
export const F_OFF = "bg-secondary/50 text-foreground/85 [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground";
export const F_IN = "text-foreground/85 [@media(hover:hover)]:hover:bg-foreground/[0.06]";

/**
 * R1612: the Calendar's (and Home's) account selector, one quiet line in the Apple scope-bar manner: no card around
 * it and no status sentence under it (that is read out only). All, then a logo per platform; the picked platform
 * opens in place into a capsule of its profile photos, so a pick never adds a second row. Tapping the logo again
 * picks the whole platform, then everything. A profile tap narrows to it, more taps add or take one away. The pick
 * is remembered for this workspace. Disconnected accounts are never offered.
 */
export function QuickBar({ accounts, pick, onPick, allLabel = "All accounts", fill = false }: { accounts: readonly CalendarAccount[]; pick: QuickPick; onPick: (p: QuickPick) => void; allLabel?: string; fill?: boolean }) {
  const live = selectable(accounts);
  const groups = barGroups(accounts);
  const one = groups.length === 1 ? groups[0]!.platform : null;
  const open = pick.platform ?? one;
  const all = !pick.platform;
  const picked = `${pick.platform ?? ""}:${pick.accounts.join(",")}`;
  const row = useFitRow<HTMLDivElement>(picked, `${groups.map((g) => `${g.platform}${g.accounts.length}`).join()}|${open ?? ""}`, true, true, fill);
  const [pill, onC, offC, inC] = fill ? [F_PILL, F_ON, F_OFF, F_IN] : [PILL, ON, OFF, IN];
  const onNote = fill ? "text-foreground/70" : "text-[#173A24]/80";
  // R1618: a pick glides. The row is measured just before the pick goes up; once the new row is drawn, the logos slide to
  // their new places, the opened platform unfolds into its capsule and its photos arrive one after another.
  const snap = useRef<GlideSnap>(null);
  const go = (p: QuickPick) => {
    snap.current = glideCapture(row.current);
    onPick(p);
  };
  useLayoutEffect(() => {
    if (!snap.current) return;
    glidePlay(row.current, snap.current);
    snap.current = null;
  }, [picked, open, row]);
  if (live.length < 2) return null;
  return (
    <div data-cal-quickbar="" className="min-w-0">
      <div ref={row} role="group" aria-label="Accounts" className={fill ? cn(ROW, "gap-1 sm:gap-2") : ROW}>
        <button type="button" aria-pressed={all} aria-label={`${allLabel}, ${live.length}`} onClick={() => go(NO_PICK)} data-glide="all" className={cn(pill, fill ? "px-2.5 sm:px-4" : "px-4", all ? onC : offC)}>
          <span className="whitespace-nowrap" aria-hidden="true">
            <span className={FIT_LABEL}>{allLabel}</span>
            <span className="hidden group-data-[fit=compact]/fit:inline">All</span>
          </span>
          <span aria-hidden="true" className={cn("tabular-nums text-[13px]", all ? onNote : "text-muted-foreground")}>{live.length}</span>
        </button>
        {groups.map((g) => {
          const name = PLATFORM_META[g.platform].name;
          const whole = pick.platform === g.platform && !pick.accounts.length;
          const logo = (
            <button key={g.platform} type="button" data-cal-platform={g.platform} aria-pressed={whole} aria-label={`${name}, ${g.accounts.length}`} title={name} onClick={() => go(tapPlatform(pick, g.platform, accounts))} data-glide={open === g.platform ? undefined : `p:${g.platform}`} className={fill ? cn(pill, "px-2 sm:px-3", whole ? onC : open === g.platform ? inC : offC) : cn(PILL, "pl-1.5 pr-4", FIT_ICON, whole ? cn(ON, ON_ICON) : open === g.platform ? IN : OFF)}>
              <PlatformOrb platform={g.platform} size={fill ? 24 : 28} />
              <span aria-hidden="true" className={cn("whitespace-nowrap", FIT_LABEL)}>{name}</span>
              <span aria-hidden="true" className={cn("tabular-nums text-[13px]", !fill && FIT_LABEL, whole ? onNote : "text-muted-foreground")}>{g.accounts.length}</span>
            </button>
          );
          if (open !== g.platform) return logo;
          return (
            <div key={g.platform} role="group" aria-label={`${name} profiles`} data-glide={`p:${g.platform}`} data-glide-open="" className={fill ? "flex shrink-0 grow-[2] items-center gap-0.5 rounded-[14px] bg-secondary/50" : "flex shrink-0 items-center gap-0.5 rounded-full bg-secondary/70 p-0.5 hairline"}>
              {logo}
              <span className="mx-0.5 h-6 w-px shrink-0 bg-border" aria-hidden="true" />
              {g.accounts.map((a) => {
                const on = isPicked(pick, a.id);
                const who = profileName(a);
                const reconnect = a.status === "needs_reconnect";
                // With some profiles picked, the others step back so the pick reads at a glance (photos are all colour).
                return (
                  <button
                    key={a.id}
                    type="button"
                    data-cal-account={a.id}
                    data-glide={`a:${a.id}`}
                    data-glide-exit=""
                    aria-pressed={on}
                    aria-label={`${who} on ${name}${reconnect ? ", needs reconnecting" : ""}`}
                    title={who}
                    onClick={() => go(tapProfile(pick, a.id, accounts))}
                    className={cn(fill ? cn(pill, "max-w-[16rem] px-1.5", on ? onC : inC) : cn(PILL, "max-w-[16rem] pl-1.5 pr-4", FIT_ICON, on ? cn(ON, ON_INITIAL, ON_ICON) : IN), !on && pick.accounts.length > 0 && "opacity-55 [@media(hover:hover)]:hover:opacity-100")}
                  >
                    {/* R1611: the photo carries its platform's badge, so a photo alone says whose account and where. */}
                    <span className="relative shrink-0">
                      <AccountAvatar src={a.avatar} name={who} className="h-8 w-8" />
                      <PlatformOrb platform={g.platform} size={14} ring className="absolute -bottom-0.5 -right-1" />
                      {reconnect && <span className="absolute -right-0.5 -top-0.5 hidden h-2.5 w-2.5 rounded-full bg-warning ring-2 ring-background group-data-[fit=compact]/fit:block group-data-[fit=mid]/fit:block" aria-hidden="true" />}
                    </span>
                    <span aria-hidden="true" className={cn("min-w-0 truncate", fill ? FIT_SUB : FIT_LABEL)}>{who}</span>
                    {reconnect && <span aria-hidden="true" className={cn("shrink-0 rounded-full px-1.5 py-px text-[11px] font-medium hairline", fill ? FIT_SUB : FIT_LABEL, on && !fill ? "text-[#173A24]" : "text-warning-ink")}>Reconnect</span>}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
      {/* What is showing is read out, never a sentence on screen: the lit pills already say it. */}
      <p role="status" aria-live="polite" className="sr-only">
        {pickLine(pick, accounts)}
      </p>
    </div>
  );
}
