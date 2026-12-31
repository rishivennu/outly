"use client";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Check, ChevronDown, Search, UsersRound } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { POP_PANEL } from "@/components/shared/PopMenu";
import { FIT_ROW, useFitRow } from "@/lib/client/fit-row";
import { usePickPress } from "@/lib/client/pick-press";
import { glideCapture, glidePlay, type GlideSnap } from "@/lib/motion/row-glide";
import { badgeCount, cleanPick, hiddenItems, orderProfiles, pickText, platformName, platformsOf, profileLabel, searchProfiles, tapAdd, tapOnly, tapPlatform, tickOne, wholePlatform, type BarProfile, type HealthItem, type ProfilePick } from "@/lib/accounts-bar-core";
import type { Platform } from "@/lib/domain";
import { cn } from "@/lib/utils";
import { AccountHealth } from "./AccountHealth";
import { PlatformRow, type PlatformPages } from "./PlatformRow";
import { ProfileFace } from "./ProfileFace";

/**
 * R1624: Connected Profiles Bar, the one profile picker of Analytics, Inbox, Calendar, Content, Intelligence and
 * Profile Review. One quiet row on every screen: All, then every profile's own photo with its platform's logo on the
 * corner, then a button that opens the whole list (search, platforms, a tick each) and, only when something is wrong,
 * the account-health button.
 *
 *  - One tap switches to that profile; a tap on the only picked one goes back to all.
 *  - Ctrl, Cmd or Shift with a click, or a long press on a touch screen, picks several. So do the ticks in the list.
 *  - Photos swipe when they are wider than the row; All, the list and the health button never leave the screen.
 *  - On a phone the row is always as wide as whole photos (never half a face) and stops on one, and the buttons beside
 *    it are 44px circles, so as many profiles as possible are in view.
 *  - A picked photo gets the soft lime tint and ring every picker uses, and the others step back.
 *  - `counts`: replies waiting per profile id, as a small badge. `countWord` says what is counted.
 *
 * R1625 (user, 12-30): `wide` (every page but Profile Review), from 640px up, is Home's bar (PlatformRow: platforms by name,
 * the picked one opening to its photos, across the whole width). `menu` (the Inbox), below 1280px (phones and tablets), is one menu button that names the pick, the
 * same shape as the Analytics view menu: a tap in it switches and closes, the tick beside a name adds that profile.
 * R1626 (user, 12-30): `phone` (Analytics) has Home's bar below 640px as well, in place of the photos.
 */
const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
const EASE = "transition-[color,background-color,box-shadow,opacity] duration-200 motion-reduce:transition-none";
const ON = "bg-[hsl(var(--pick)/0.18)] ring-2 ring-inset ring-[hsl(var(--pick))]";
const OFF = "[@media(hover:hover)]:hover:bg-foreground/[0.06]";
/** A photo button and the gap beside it (px), for "how many are not on screen". */
const ITEM = 44;
const GAP = 4;
/** Whole photos only on a phone: the widest that fits is n photos of 48px (ITEM + GAP) and the row's own 4px. No fade: "+5" says there are more. */
const WHOLE = "max-sm:[max-width:calc(round(down,100%_-_2px,48px)_+_4px)] max-sm:snap-x max-sm:snap-mandatory max-sm:![scroll-padding-inline:4px] max-sm:![--fade-w:0px]";

export type ProfilesBarProps = {
  accounts: readonly BarProfile[];
  pick: ProfilePick;
  onPick: (next: string[]) => void;
  /** Names the group for screen readers ("Profiles in Comments"). */
  label?: string;
  counts?: Readonly<Record<string, number>>;
  countWord?: string;
  problems?: readonly HealthItem[];
  elsewhere?: readonly HealthItem[];
  elsewhereTitle?: string;
  /** Exactly one profile is always picked (Profile Review): no All, no several. */
  single?: boolean;
  /** From 640px up: the platforms by name with their profiles in them, like Home, instead of one row of photos. */
  wide?: boolean;
  /** Below 1280px (phones and tablets): one menu button instead of the row. */
  menu?: boolean;
  /** On a phone the menu button shows a picked profile or platform as its photo or logo alone; its name is in the label. */
  logos?: boolean;
  /**
   * Below 640px too: the platforms, like Home, instead of the row of photos. A platform's own page, which lists only its
   * own profiles from 640px up, hands over every profile here and where each platform's page is.
   */
  phone?: true | ({ accounts: readonly BarProfile[] } & PlatformPages);
  /** The accounts are still loading: quiet placeholders, so the page below does not move when they arrive. */
  loading?: boolean;
  className?: string;
};

export function ProfilesBar({ accounts, pick, onPick, label = "Profiles", counts, countWord = "waiting for a reply", problems = [], elsewhere = [], elsewhereTitle, single = false, wide = false, menu = false, logos = false, phone, loading = false, className }: ProfilesBarProps) {
  const list = useMemo(() => orderProfiles(accounts), [accounts]);
  const now = cleanPick(pick, list);
  const shown = single ? pick.slice(0, 1) : now;
  const all = !shown.length;
  const only = shown.length === 1 ? shown[0]! : null;
  const picked = shown.join();
  const row = useFitRow<HTMLDivElement>(picked, list.map((a) => a.id).join());
  const snap = useRef<GlideSnap>(null);
  const [hidden, setHidden] = useState(0);

  const go = (next: string[]) => {
    snap.current = glideCapture(row.current);
    onPick(next);
  };
  useLayoutEffect(() => {
    if (!snap.current) return;
    glidePlay(row.current, snap.current);
    snap.current = null;
  }, [picked, row]);

  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const measure = () => setHidden(hiddenItems(el.clientWidth - 4, ITEM, GAP, list.length));
    measure();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [list.length, row]);

  if (loading && !list.length)
    return (
      <div className={cn("flex h-11 min-w-0 items-center gap-2 overflow-hidden", className)} aria-hidden="true">
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className="h-9 w-9 shrink-0 animate-pulse rounded-full bg-secondary motion-reduce:animate-none" />
        ))}
      </div>
    );
  const health = <AccountHealth problems={problems} elsewhere={elsewhere} elsewhereTitle={elsewhereTitle} />;
  const away = typeof phone === "object" && phone.accounts.length > 1 ? phone : null;
  const few = list.length < 2;
  const issues = problems.length + elsewhere.length > 0;
  if (few && !away) return issues ? <div className={cn("flex min-w-0 items-center justify-end", className)}>{health}</div> : null;

  return (
    <Tooltip.Provider delayDuration={250} skipDelayDuration={300}>
      <div data-profiles-bar="" className={cn("flex min-w-0 items-center gap-1 max-sm:gap-0.5 max-[359px]:gap-0", single && !phone && (wide ? "max-sm:-ml-1" : "-ml-1"), few && (issues ? "sm:justify-end" : "sm:hidden"), menu && "max-sm:gap-2 sm:max-xl:gap-2", className)}>
        {wide && !few && (
          <div className={cn("min-w-0 flex-1", menu ? "max-xl:hidden" : phone !== true && "max-sm:hidden")}>
            <PlatformRow list={list} pick={shown} onPick={onPick} label={label} single={single} counts={counts} countWord={countWord} phone={phone === true} />
          </div>
        )}
        {away && (
          <div className="min-w-0 flex-1 sm:hidden">
            <PlatformRow list={away.accounts} pick={shown} onPick={onPick} label={label} single countWord={countWord} phone pages={away} />
          </div>
        )}
        {menu && <AllProfiles look="menu" logos={logos} list={list} pick={shown} single={single} hidden={0} counts={counts} countWord={countWord} onPick={onPick} className="xl:hidden" />}
        {!single && !menu && !phone && (
          <button type="button" aria-pressed={all} aria-label={`All profiles, ${list.length}`} onClick={() => go([])} className={cn("inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full px-3.5 max-sm:px-1.5 text-sm font-semibold", EASE, FOCUS, all ? ON : cn(OFF, "text-muted-foreground"), wide && "sm:hidden")}>
            <span aria-hidden="true">All</span>
            <span aria-hidden="true" className="tabular-nums text-[13px] font-medium text-muted-foreground max-sm:hidden">
              {list.length}
            </span>
          </button>
        )}
        {!phone && (
          <div className={cn("min-w-0", menu ? "hidden" : wide && "sm:hidden")}>
            <div ref={row} role="group" aria-label={label} className={cn(FIT_ROW, "m-0 gap-1 px-1 py-1 [overscroll-behavior-x:contain]", WHOLE)}>
              {list.map((a) => (
                <Face key={a.id} a={a} on={shown.includes(a.id)} dim={!all && !shown.includes(a.id)} named={only === a.id} count={counts?.[a.id]} countWord={countWord} onOnly={() => go(single ? [a.id] : tapOnly(now, a.id, list))} onAdd={() => go(single ? [a.id] : tapAdd(now, a.id, list))} />
              ))}
            </div>
          </div>
        )}
        {(!phone || list.length > 5) && <AllProfiles list={list} pick={shown} single={single} hidden={hidden} counts={counts} countWord={countWord} onPick={go} className={cn(menu && "max-xl:hidden", phone ? "max-sm:hidden" : wide && list.length < 6 && "sm:hidden")} />}
        {health}
        {list.length > 0 && (
          <p role="status" aria-live="polite" className="sr-only">
            Showing {pickText(shown, list)}
          </p>
        )}
      </div>
    </Tooltip.Provider>
  );
}

function Count({ n, className }: { n: number | undefined; className?: string }) {
  const s = badgeCount(n);
  if (!s) return null;
  return (
    <span aria-hidden="true" className={cn("grid h-[18px] min-w-[18px] place-items-center rounded-full bg-foreground px-1 text-[10.5px] font-bold leading-none tabular-nums text-background", className)}>
      {s}
    </span>
  );
}

function Face({ a, on, dim, named, count, countWord, onOnly, onAdd }: { a: BarProfile; on: boolean; dim: boolean; named: boolean; count?: number; countWord: string; onOnly: () => void; onAdd: () => void }) {
  const who = profileLabel(a);
  const press = usePickPress(onOnly, onAdd);
  const waiting = count && count > 0 ? `${count} ${countWord}` : null;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          data-profile={a.id}
          data-glide={a.id}
          aria-pressed={on}
          aria-label={[`${who} on ${platformName(a.platform)}`, waiting, a.issue].filter(Boolean).join(", ")}
          {...press}
          className={cn("relative inline-flex h-11 min-w-11 shrink-0 snap-start select-none items-center justify-center gap-2 rounded-full px-1 [-webkit-touch-callout:none]", EASE, FOCUS, on ? ON : OFF, dim && "opacity-60 [@media(hover:hover)]:hover:opacity-100")}
        >
          <ProfileFace avatar={a.avatar} name={who} platform={a.platform} />
          {/* The only picked profile says its name where there is room for it. */}
          {named && (
            <span aria-hidden="true" className="hidden max-w-[11rem] truncate pr-2.5 text-[13.5px] font-semibold sm:inline">
              {who}
            </span>
          )}
          <Count n={count} className="absolute -right-0.5 -top-0.5 ring-2 ring-background" />
          {a.issue && (
            <span aria-hidden="true" className={cn("absolute -top-0.5 grid h-4 w-4 place-items-center rounded-full bg-warning text-[11px] font-bold leading-none text-[#2a1a00] ring-2 ring-background", waiting ? "-left-0.5" : "-right-0.5")}>
              !
            </span>
          )}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content side="bottom" sideOffset={8} collisionPadding={12} className="rail-tip">
          {who}
          {waiting ? `, ${waiting}` : ""}
          {a.issue ? `, ${a.issue}` : ""}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/** What the menu button says: the one profile, the whole platform, or how many of them. */
function PickName({ list, pick, logos }: { list: readonly BarProfile[]; pick: ProfilePick; logos: boolean }) {
  const one = pick.length === 1 ? list.find((a) => a.id === pick[0]) : undefined;
  const whole = wholePlatform(pick, list);
  const [icon, text, n] = one
    ? [<ProfileFace key="f" avatar={one.avatar} name={profileLabel(one)} platform={one.platform} size={28} />, profileLabel(one), null]
    : whole
      ? [<PlatformOrb key="p" platform={whole as Platform} size={24} />, `All ${platformName(whole)}`, pick.length]
      : [<UsersRound key="a" className="h-[18px] w-[18px] shrink-0 text-muted-foreground" aria-hidden="true" />, pick.length ? `${pick.length} of ${list.length} profiles` : "All profiles", pick.length ? null : list.length];
  return (
    <span aria-hidden="true" className="flex min-w-0 flex-1 items-center gap-2.5">
      {icon}
      <span className={cn("min-w-0 truncate", logos && (one || whole) && "max-sm:hidden")}>{text}</span>
      {n !== null && <span className="shrink-0 text-[13px] tabular-nums text-muted-foreground">{n}</span>}
    </span>
  );
}

/**
 * Every connected profile: search, one platform at a time, and a tick each to pick several. `look="menu"` (R1625) is the
 * one selector of a phone and a tablet (two columns there): a tap on a name, a platform or All switches and closes; the tick at the end adds that profile.
 */
function AllProfiles({ list, pick, single, hidden, counts, countWord, onPick, look = "list", logos = false, className }: { list: readonly BarProfile[]; pick: ProfilePick; single: boolean; hidden: number; counts?: Readonly<Record<string, number>>; countWord: string; onPick: (next: string[]) => void; look?: "list" | "menu"; logos?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const found = searchProfiles(list, q);
  const plats = platformsOf(list);
  const whole = wholePlatform(pick, list);
  const every = !pick.length;
  const menu = look === "menu";
  const shut = (o: boolean) => {
    setOpen(o);
    if (!o) setQ("");
  };
  const choose = (next: string[]) => {
    onPick(next);
    if (menu || single) shut(false);
  };
  return (
    <Popover.Root open={open} onOpenChange={shut}>
      <Popover.Trigger asChild>
        {menu ? (
          <button type="button" data-profiles-menu="" aria-label={`Profiles: ${pickText(pick, list)}`} className={cn("glass flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-full px-4 text-[15px] font-medium hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", className)}>
            <PickName list={list} pick={pick} logos={logos} />
            <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />
          </button>
        ) : (
          <button type="button" aria-label={hidden > 0 ? `All profiles in a list, ${hidden} more` : "All profiles in a list"} title="All profiles" className={cn("inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-0.5 rounded-full px-2 max-sm:px-0 text-[13px] font-semibold tabular-nums text-muted-foreground [@media(hover:hover)]:hover:text-foreground", EASE, FOCUS, OFF, className)}>
            {hidden > 0 && <span aria-hidden="true">+{hidden}</span>}
            <ChevronDown className={cn("h-4 w-4 transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180", hidden > 0 && "max-sm:hidden")} aria-hidden="true" />
          </button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          ref={panel}
          align={menu ? "start" : "end"}
          sideOffset={8}
          collisionPadding={12}
          data-lenis-prevent
          aria-label="All profiles"
          className={cn(POP_PANEL, "flex w-[min(92vw,22rem)] flex-col overflow-hidden p-2", menu && "w-[min(calc(100vw-2*var(--frame-gutter)),26rem)] rounded-[22px] sm:w-[var(--radix-popover-trigger-width)] xl:hidden")}
          onOpenAutoFocus={(e) => {
            // The keyboard of a phone would cover half the list, so only a mouse lands in the search field.
            e.preventDefault();
            const fine = window.matchMedia("(hover:hover)").matches;
            const now = menu ? panel.current?.querySelector<HTMLElement>('[aria-current="true"]') : null;
            if (now) return now.focus();
            (panel.current?.querySelector<HTMLElement>(fine ? "input" : "[data-first]") ?? panel.current?.querySelector<HTMLElement>("[data-first]"))?.focus();
          }}
        >
          {list.length > 5 && (
            <label className="relative block shrink-0">
              <span className="sr-only">Search profiles</span>
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search profiles" autoComplete="off" className="h-11 w-full rounded-2xl bg-secondary/60 pl-10 pr-3 text-base outline-none placeholder:text-muted-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:text-sm" />
            </label>
          )}
          {!single && plats.length > 1 && !q && (
            <div role="group" aria-label="Pick a platform" className="scrollbar-none mt-1.5 flex shrink-0 gap-1 overflow-x-auto p-0.5">
              {plats.map((p) => (
                <button key={p.platform} type="button" aria-pressed={whole === p.platform} aria-label={`All ${platformName(p.platform)}, ${p.n}`} title={`All ${platformName(p.platform)}`} onClick={() => choose(menu ? list.filter((a) => a.platform === p.platform).map((a) => a.id) : tapPlatform(pick, p.platform, list))} className={cn("inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium tabular-nums max-[359px]:px-1.5", EASE, FOCUS, whole === p.platform ? ON : OFF)}>
                  <PlatformOrb platform={p.platform} size={22} />
                  <span aria-hidden="true" className="text-muted-foreground">
                    {p.n}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className={cn("mt-1.5 min-h-0 flex-1 overflow-y-auto overscroll-contain", menu && "sm:grid sm:grid-cols-2 sm:content-start sm:gap-x-2")} role="group" aria-label={single ? "Pick a profile" : "Pick profiles"}>
            {!single && !q && (
              <button type="button" data-first="" {...(menu ? { "aria-current": every } : { role: "checkbox", "aria-checked": every ? true : ("mixed" as const) })} onClick={() => choose([])} className={cn("flex min-h-11 w-full items-center gap-3 rounded-2xl px-2.5 text-left text-[13.5px] font-semibold sm:col-span-2", EASE, FOCUS, OFF)}>
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-secondary text-[13px] tabular-nums" aria-hidden="true">
                  {list.length}
                </span>
                <span className="min-w-0 flex-1">All profiles</span>
                <Tick on={every} />
              </button>
            )}
            {found.map((a, i) => {
              const who = profileLabel(a);
              const on = single ? pick[0] === a.id : every || pick.includes(a.id);
              const n = counts?.[a.id];
              if (menu)
                return (
                  <div key={a.id} className="flex items-center">
                    <button type="button" data-first={q && i === 0 ? "" : undefined} aria-current={pick.length === 1 && on} aria-label={[`${who} on ${platformName(a.platform)}`, n ? `${n} ${countWord}` : null, a.issue].filter(Boolean).join(", ")} onClick={() => choose([a.id])} className={cn("flex min-h-[52px] min-w-0 flex-1 items-center gap-3 rounded-2xl px-2.5 text-left", EASE, FOCUS, pick.length === 1 && on ? "bg-secondary" : OFF)}>
                      <ProfileWords a={a} who={who} n={n} />
                    </button>
                    <button type="button" role="checkbox" aria-checked={pick.includes(a.id)} aria-label={`Show ${who} on ${platformName(a.platform)} as well`} onClick={() => onPick(tapAdd(pick, a.id, list))} className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-full", EASE, FOCUS, OFF)}>
                      <Tick on={pick.includes(a.id)} />
                    </button>
                  </div>
                );
              return (
                <button
                  key={a.id}
                  type="button"
                  data-first={(single || q) && i === 0 ? "" : undefined}
                  role={single ? "radio" : "checkbox"}
                  aria-checked={on}
                  aria-label={[`${who} on ${platformName(a.platform)}`, n ? `${n} ${countWord}` : null, a.issue].filter(Boolean).join(", ")}
                  onClick={() => choose(single ? [a.id] : tickOne(pick, a.id, list))}
                  className={cn("flex min-h-[52px] w-full items-center gap-3 rounded-2xl px-2.5 text-left", EASE, FOCUS, OFF)}
                >
                  <ProfileWords a={a} who={who} n={n} />
                  <Tick on={on} />
                </button>
              );
            })}
            {!found.length && <p className="px-3 py-6 text-center text-sm text-muted-foreground sm:col-span-2">No profile matches that.</p>}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ProfileWords({ a, who, n }: { a: BarProfile; who: string; n?: number }) {
  return (
    <>
      <ProfileFace avatar={a.avatar} name={who} platform={a.platform} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-medium">{who}</span>
        <span className={cn("block truncate text-xs", a.issue ? "text-warning-ink" : "text-muted-foreground")}>{a.issue ?? platformName(a.platform)}</span>
      </span>
      <Count n={n} />
    </>
  );
}

function Tick({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className={cn("grid h-5 w-5 shrink-0 place-items-center rounded-md transition-colors duration-150 motion-reduce:transition-none", on ? "bg-lime text-lime-foreground" : "ring-[1.5px] ring-inset ring-foreground/30")}>
      {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
    </span>
  );
}
