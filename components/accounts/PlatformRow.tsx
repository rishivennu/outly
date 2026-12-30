"use client";
import { useLayoutEffect, useMemo, useRef, type ComponentProps } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { F_IN, F_OFF, F_ON, F_PILL } from "@/components/calendar/QuickBar";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { HoverLink } from "@/components/shell/HoverLink";
import { addPlatform, badgeCount, countFor, groupProfiles, platformName, profileLabel, tapAdd, tapInPlatform, tapPlatform, type BarProfile, type ProfilePick } from "@/lib/accounts-bar-core";
import { FIT_LABEL, FIT_ROW, useFitRow } from "@/lib/client/fit-row";
import { usePickPress } from "@/lib/client/pick-press";
import type { Platform } from "@/lib/domain";
import { glideCapture, glidePlay, type GlideSnap } from "@/lib/motion/row-glide";
import { cn } from "@/lib/utils";
import { ProfileFace } from "./ProfileFace";

/**
 * R1625 (user, 12-30: "for the desktop comments and messages tab give same account selections like the home screen
 * account selection bar and also use the empty space", and the same for Analytics, Calendar, Content and
 * Content Intelligence): Home's bar for the pages that pick
 * by profile, from 640px up. All, then every platform with its name and how many profiles it has, sharing the width.
 *
 * It works as Home does: a tap on a platform picks all of it and opens it in place to its photos; a photo narrows to
 * that profile, more taps in there add or take one away. Ctrl, Cmd or Shift, or a long press, adds across platforms.
 * A closed platform says on its logo how many replies wait on all of its profiles; an open one says it on each photo.
 *
 * The open platform names its profiles while there is room (useFitRow), then only the one picked (`mid1`), then none
 * (`mid`); after that the platforms are their logos (`compact`), and the row swipes if even that is too wide.
 *
 * R1626 (user, 12-30: "in the analytics social profile pages ... give them the same selection that was present on the
 * home screen"): `phone` shows it below 640px too, always as logos there, with Home's own spacing. `pages` is a
 * platform's own page: its photos switch the profile, and All and the other platforms are links to their own pages.
 */
const STEPS = ["mid1", "mid"] as const;
/** A profile's handle: only with room for all of them. */
const NAME = "group-data-[fit=compact]/fit:hidden group-data-[fit=mid]/fit:hidden group-data-[fit=mid1]/fit:hidden";
/** The handle of the only picked profile holds on one step longer. */
const NAME_ONE = "group-data-[fit=compact]/fit:hidden group-data-[fit=mid]/fit:hidden";
/** The picked pane has a ring already, so its keyboard focus is an outline inside it. */
const PICKED = cn(F_ON, "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-foreground forced-colors:outline forced-colors:outline-2");
/** The open platform of `pages`: a heading for its photos, nothing to tap. */
const HERE = "text-foreground/85";
const BADGE = "grid h-[18px] min-w-[18px] place-items-center rounded-full bg-foreground px-1 text-[10.5px] font-bold leading-none tabular-nums text-background ring-2 ring-background";

/** Each platform is a page of its own: the one that is open, and where the others (null: all of them) are. */
export type PlatformPages = { here: Platform; href: (platform: Platform | null) => string };

export type PlatformRowProps = {
  list: readonly BarProfile[];
  pick: ProfilePick;
  onPick: (next: string[]) => void;
  label: string;
  /** Exactly one profile is always picked: no All, and the platform is only a heading. */
  single?: boolean;
  counts?: Readonly<Record<string, number>>;
  countWord: string;
  /** Shown on phones as well: always as logos there. */
  phone?: boolean;
  pages?: PlatformPages;
  className?: string;
};

export function PlatformRow({ list, pick, onPick, label, single = false, counts, countWord, phone = false, pages, className }: PlatformRowProps) {
  const groups = useMemo(() => groupProfiles(list), [list]);
  const all = !pick.length;
  const only = pick.length === 1 ? pick[0]! : null;
  const picked = pick.join();
  const row = useFitRow<HTMLDivElement>(picked, `${groups.map((g) => `${g.platform}:${g.accounts.map((a) => `${a.id}${counts?.[a.id] ? "+" : ""}`).join()}`).join("|")}#${picked}`, phone, true, STEPS);
  const snap = useRef<GlideSnap>(null);
  // A platform that opens or closes is a new element, so the focus it had is given back to it once the row is drawn.
  const had = useRef<string | null>(null);
  const go = (next: string[]) => {
    const at = document.activeElement;
    had.current = at instanceof HTMLElement && row.current?.contains(at) ? (at.dataset.platform ?? at.dataset.profile ?? null) : null;
    snap.current = glideCapture(row.current);
    onPick(next);
  };
  useLayoutEffect(() => {
    const k = had.current;
    had.current = null;
    if (k && document.activeElement === document.body) {
      const p = list.find((a) => a.id === k)?.platform;
      const find = (s: string) => row.current?.querySelector<HTMLElement>(s);
      (find(`[data-profile="${CSS.escape(k)}"]`) ?? find(`[data-platform="${CSS.escape(p ?? k)}"]`))?.focus({ preventScroll: true });
    }
  }, [picked, row, list]);
  useLayoutEffect(() => {
    if (!snap.current) return;
    glidePlay(row.current, snap.current);
    snap.current = null;
  }, [picked, row]);
  /** One platform only: its profiles straight away, without its name (All, or the page's title, says the same). */
  const alone = groups.length === 1 && (!pages || groups[0]!.platform === pages.here);
  const allLook = {
    "data-glide": "all",
    "aria-label": `All profiles, ${list.length}`,
    className: cn(F_PILL, "px-2.5 sm:px-4", all && !pages ? PICKED : F_OFF),
    children: (
      <>
        <span aria-hidden="true" className="whitespace-nowrap">
          <span className={FIT_LABEL}>All profiles</span>
          <span className="hidden group-data-[fit=compact]/fit:inline">All</span>
        </span>
        <span aria-hidden="true" className={cn("tabular-nums text-[13px]", all && !pages ? "text-foreground/70" : "text-muted-foreground")}>
          {list.length}
        </span>
      </>
    ),
  };

  return (
    <div ref={row} data-platform-row="" role="group" aria-label={label} className={cn(FIT_ROW, "gap-1 sm:gap-1.5 xl:gap-2", className)}>
      {pages ? <HoverLink href={pages.href(null)} prefetch={false} {...allLook} /> : !single && <button type="button" aria-pressed={all} onClick={() => go([])} {...allLook} />}
      {groups.map((g) => {
        const name = platformName(g.platform);
        // Every profile of it picked: its name wears the ring for all of them.
        const on = !alone && !pages && g.accounts.every((a) => pick.includes(a.id));
        const open = alone || (pages ? g.platform === pages.here : g.accounts.some((a) => pick.includes(a.id)));
        const waiting = counts ? countFor(g.accounts.map((a) => a.id), counts) : 0;
        const n = open ? null : badgeCount(waiting);
        const says = [`${name}, ${g.accounts.length}`, waiting ? `${waiting} ${countWord}` : null].filter(Boolean).join(", ");
        const pill = cn(F_PILL, "select-none px-2 sm:px-3 [-webkit-touch-callout:none]", on ? PICKED : !open ? F_OFF : pages ? HERE : F_IN);
        const face = (
          <>
            <span className="relative shrink-0">
              <PlatformOrb platform={g.platform} size={24} />
              {/* It grows away from the logo, towards the name, which makes room for it. */}
              {n && (
                <span aria-hidden="true" className={cn("absolute -top-2 left-3.5", BADGE)}>
                  {n}
                </span>
              )}
            </span>
            <span aria-hidden="true" className={cn("whitespace-nowrap", FIT_LABEL, n && (n.length > 2 ? "pl-3.5" : "pl-1.5"))}>
              {name}
            </span>
            <span aria-hidden="true" className={cn("tabular-nums text-[13px]", on ? "text-foreground/70" : "text-muted-foreground", n && "group-data-[fit=compact]/fit:pl-2")}>
              {g.accounts.length}
            </span>
          </>
        );
        const logo = !pages ? (
          <PlatformButton key={g.platform} platform={g.platform} data-glide={open ? undefined : `p:${g.platform}`} aria-pressed={on} aria-label={says} title={name} onOnly={() => go(tapPlatform(pick, g.platform, list))} onAdd={() => go(addPlatform(pick, g.platform, list))} className={pill}>
            {face}
          </PlatformButton>
        ) : open ? (
          <span key={g.platform} data-platform={g.platform} title={name} className={pill}>
            {face}
          </span>
        ) : (
          <HoverLink key={g.platform} href={pages.href(g.platform)} prefetch={false} data-platform={g.platform} data-glide={`p:${g.platform}`} aria-label={says} title={name} className={pill}>
            {face}
          </HoverLink>
        );
        if (!open) return logo;
        return (
          <div key={g.platform} role="group" aria-label={`${name} profiles`} data-glide={`p:${g.platform}`} data-glide-open={alone ? undefined : ""} className="flex shrink-0 grow-[2] items-center gap-0.5 rounded-[14px] bg-secondary/50">
            {!alone && logo}
            {!alone && <span className="mx-0.5 h-6 w-px shrink-0 bg-border" aria-hidden="true" />}
            {g.accounts.map((a) => (
              <Profile
                key={a.id}
                a={a}
                picked={pick.includes(a.id)}
                on={pick.includes(a.id) && !on}
                dim={!all && !on && !pick.includes(a.id)}
                only={only === a.id}
                count={counts?.[a.id]}
                countWord={countWord}
                onOnly={() => go(single ? [a.id] : tapInPlatform(pick, a.id, list))}
                onAdd={() => go(single ? [a.id] : tapAdd(pick, a.id, list))}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}

function PlatformButton({ platform, onOnly, onAdd, ...rest }: Omit<ComponentProps<"button">, "type"> & { platform: string; onOnly: () => void; onAdd: () => void }) {
  return <button type="button" data-platform={platform} {...rest} {...usePickPress(onOnly, onAdd)} />;
}

/** `on`: drawn as picked. When its whole platform is picked, the platform's name wears the ring for all of them. */
function Profile({ a, picked, on, dim, only, count, countWord, onOnly, onAdd }: { a: BarProfile; picked: boolean; on: boolean; dim: boolean; only: boolean; count?: number; countWord: string; onOnly: () => void; onAdd: () => void }) {
  const press = usePickPress(onOnly, onAdd);
  const who = profileLabel(a);
  const waiting = count && count > 0 ? `${count} ${countWord}` : null;
  const n = badgeCount(count);
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          data-profile={a.id}
          data-glide={`a:${a.id}`}
          data-glide-exit=""
          aria-pressed={picked}
          aria-label={[`${who} on ${platformName(a.platform)}`, waiting, a.issue].filter(Boolean).join(", ")}
          {...press}
          className={cn(F_PILL, "max-w-[18rem] select-none px-1.5 sm:px-2 [-webkit-touch-callout:none]", on ? PICKED : F_IN, dim && "opacity-55 [@media(hover:hover)]:hover:opacity-100")}
        >
          <span className="relative shrink-0">
            <ProfileFace avatar={a.avatar} name={who} platform={a.platform} size={32} className="block" />
            {n && (
              <span aria-hidden="true" className={cn("absolute -right-2.5 -top-1.5", BADGE)}>
                {n}
              </span>
            )}
            {a.issue && (
              <span aria-hidden="true" className={cn("absolute -top-1 grid h-4 w-4 place-items-center rounded-full bg-warning text-[11px] font-bold leading-none text-[#2a1a00] ring-2 ring-background", n ? "-left-1.5" : "-right-1.5")}>
                !
              </span>
            )}
          </span>
          <span aria-hidden="true" className={cn("min-w-0 truncate", n && "pl-1.5", only ? NAME_ONE : NAME)}>
            {who}
          </span>
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content side="bottom" sideOffset={8} collisionPadding={12} className="rail-tip">
          {[who, waiting, a.issue].filter(Boolean).join(", ")}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
