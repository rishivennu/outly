"use client";
import { CalendarSearch, Loader2 } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { fmt } from "@/components/shell/UserContext";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { cn } from "@/lib/utils";
import { stillSelected } from "@/lib/schedule/availability-core";
import type { Availability } from "./useAvailability";
import { ExistingSchedule } from "./ExistingSchedule";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";

/**
 * R1605 (spec 1): one compact row per SELECTED account, right under the account picker: platform, picture and handle,
 * upcoming posts, busy days in the window, the next post, and View schedule. `inline`: the batch has no preview yet,
 * so View schedule opens the Existing schedule panel right here.
 */
export function AccountSchedule({ availability, tz, inline, className }: { availability: Availability; tz: string; inline?: boolean; className?: string }) {
  const av = availability.data;
  if (!av && !availability.loading) return null;
  const weeks = av ? Math.round(av.span / 7) : 6;
  return (
    <div className={cn("mt-4", className)}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Already booked on these accounts</h3>
        {availability.loading && (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> Checking
          </span>
        )}
      </div>
      {availability.error && !av && <p className="mt-2 text-sm text-muted-foreground">We couldn&apos;t read your schedule just now. Booking still checks every day.</p>}
      {av && (
        <ul className="mt-2 grid gap-2 sm:grid-cols-2" aria-label="Selected accounts' schedules">
          {stillSelected(av.accounts, availability.selection.accountIds, availability.selection.platforms).map((a) => {
            const name = PLATFORM_META[a.platform as Platform]?.name ?? a.platform;
            const viewing = availability.panel.open && availability.panel.account === a.id;
            return (
              <li key={a.id} className="flex min-w-0 items-center gap-3 rounded-2xl bg-secondary/40 p-2.5 hairline">
                <span className="relative shrink-0">
                  <AccountAvatar src={a.avatar} name={a.handle} className="h-10 w-10" />
                  <span className="absolute -bottom-1 -right-1">
                    <PlatformOrb platform={a.platform as Platform} size={20} />
                  </span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">
                    {a.handle}
                    <span className="sr-only"> on {name}</span>
                  </span>
                  <span className="block text-xs tabular-nums text-muted-foreground">
                    {a.upcoming} upcoming · {a.busyDays} busy day{a.busyDays === 1 ? "" : "s"} in {weeks} weeks from {fmt(`${av.from}T12:00:00Z`, "UTC", { day: "numeric", month: "short" })}
                  </span>
                  <span className="block truncate text-xs tabular-nums text-muted-foreground">
                    {a.next ? `Next: ${fmt(a.next.at, tz, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : "Nothing booked yet"}
                  </span>
                </span>
                <button
                  type="button"
                  aria-pressed={viewing}
                  aria-label={`View schedule for ${a.handle} on ${name}`}
                  onClick={() => availability.viewAccount(viewing ? null : a.id)}
                  className={cn("inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-semibold hairline", viewing ? "bg-foreground text-background" : "bg-background/60", FOCUS)}
                >
                  <CalendarSearch className="h-4 w-4" aria-hidden />
                  <span className="hidden min-[400px]:inline">View schedule</span>
                  <span className="min-[400px]:hidden">View</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {inline && av && availability.panel.account !== null && <ExistingSchedule availability={availability} tz={tz} className="mt-3" />}
    </div>
  );
}
