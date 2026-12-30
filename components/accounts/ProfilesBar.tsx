"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Check, ChevronDown, Search } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { POP_PANEL } from "@/components/shared/PopMenu";
import { FIT_ROW, useFitRow } from "@/lib/client/fit-row";
import { glideCapture, glidePlay, type GlideSnap } from "@/lib/motion/row-glide";
import { badgeCount, cleanPick, hiddenItems, orderProfiles, pickText, platformName, platformsOf, profileLabel, searchProfiles, tapAdd, tapOnly, tapPlatform, tickOne, wholePlatform, type BarProfile, type HealthItem, type ProfilePick } from "@/lib/accounts-bar-core";
import { cn } from "@/lib/utils";
import { AccountHealth } from "./AccountHealth";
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
 */
const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
const EASE = "transition-[color,background-color,box-shadow,opacity] duration-200 motion-reduce:transition-none";
const ON = "bg-[hsl(var(--pick)/0.18)] ring-2 ring-inset ring-[hsl(var(--pick))]";
const OFF = "[@media(hover:hover)]:hover:bg-foreground/[0.06]";
/** A photo button and the gap beside it (px), for "how many are not on screen". */
const ITEM = 44;
const GAP = 4;
const HOLD_MS = 450;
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
  /** The accounts are still loading: quiet placeholders, so the page below does not move when they arrive. */
  loading?: boolean;
  className?: string;
};

export function ProfilesBar({ accounts, pick, onPick, label = "Profiles", counts, countWord = "waiting for a reply", problems = [], elsewhere = [], elsewhereTitle, single = false, loading = false, className }: ProfilesBarProps) {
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
  if (list.length < 2) return problems.length || elsewhere.length ? <div className={cn("flex min-w-0 items-center justify-end", className)}>{health}</div> : null;

  return (
    <Tooltip.Provider delayDuration={250} skipDelayDuration={300}>
      <div data-profiles-bar="" className={cn("flex min-w-0 items-center gap-1 max-sm:gap-0.5 max-[359px]:gap-0", single && "-ml-1", className)}>
        {!single && (
          <button type="button" aria-pressed={all} aria-label={`All profiles, ${list.length}`} onClick={() => go([])} className={cn("inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full px-3.5 max-sm:px-1.5 text-sm font-semibold", EASE, FOCUS, all ? ON : cn(OFF, "text-muted-foreground"))}>
            <span aria-hidden="true">All</span>
            <span aria-hidden="true" className="tabular-nums text-[13px] font-medium text-muted-foreground max-sm:hidden">
              {list.length}
            </span>
          </button>
        )}
        <div className="min-w-0">
          <div ref={row} role="group" aria-label={label} className={cn(FIT_ROW, "m-0 gap-1 px-1 py-1 [overscroll-behavior-x:contain]", WHOLE)}>
            {list.map((a) => (
              <Face key={a.id} a={a} on={shown.includes(a.id)} dim={!all && !shown.includes(a.id)} named={only === a.id} count={counts?.[a.id]} countWord={countWord} onOnly={() => go(single ? [a.id] : tapOnly(now, a.id, list))} onAdd={() => go(single ? [a.id] : tapAdd(now, a.id, list))} />
            ))}
          </div>
        </div>
        <AllProfiles list={list} pick={shown} single={single} hidden={hidden} counts={counts} countWord={countWord} onPick={go} />
        {health}
        <p role="status" aria-live="polite" className="sr-only">
          Showing {pickText(shown, list)}
        </p>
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
  const hold = useRef<{ t: number; x: number; y: number } | null>(null);
  const held = useRef(false);
  const drop = () => {
    if (hold.current) window.clearTimeout(hold.current.t);
    hold.current = null;
  };
  useEffect(() => drop, []);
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
          onPointerDown={(e) => {
            held.current = false;
            if (e.pointerType === "mouse") return;
            drop();
            hold.current = {
              x: e.clientX,
              y: e.clientY,
              t: window.setTimeout(() => {
                hold.current = null;
                held.current = true;
                navigator.vibrate?.(8);
                onAdd();
              }, HOLD_MS),
            };
          }}
          onPointerMove={(e) => {
            if (hold.current && Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > 8) drop();
          }}
          onPointerUp={drop}
          onPointerCancel={drop}
          onContextMenu={(e) => {
            if (held.current || hold.current) e.preventDefault();
          }}
          onClick={(e) => {
            // The tap that ends a long press already did its work.
            if (held.current) {
              held.current = false;
              return;
            }
            if (e.metaKey || e.ctrlKey || e.shiftKey) onAdd();
            else onOnly();
          }}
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

/** Every connected profile: search, one platform at a time, and a tick each to pick several. */
function AllProfiles({ list, pick, single, hidden, counts, countWord, onPick }: { list: readonly BarProfile[]; pick: ProfilePick; single: boolean; hidden: number; counts?: Readonly<Record<string, number>>; countWord: string; onPick: (next: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const found = searchProfiles(list, q);
  const plats = platformsOf(list);
  const whole = wholePlatform(pick, list);
  const every = !pick.length;
  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQ("");
      }}
    >
      <Popover.Trigger asChild>
        <button type="button" aria-label={hidden > 0 ? `All profiles in a list, ${hidden} more` : "All profiles in a list"} title="All profiles" className={cn("inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-0.5 rounded-full px-2 max-sm:px-0 text-[13px] font-semibold tabular-nums text-muted-foreground [@media(hover:hover)]:hover:text-foreground", EASE, FOCUS, OFF)}>
          {hidden > 0 && <span aria-hidden="true">+{hidden}</span>}
          <ChevronDown className={cn("h-4 w-4 transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180", hidden > 0 && "max-sm:hidden")} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          ref={panel}
          align="end"
          sideOffset={8}
          collisionPadding={12}
          data-lenis-prevent
          aria-label="All profiles"
          className={cn(POP_PANEL, "flex w-[min(92vw,22rem)] flex-col overflow-hidden p-2")}
          onOpenAutoFocus={(e) => {
            // The keyboard of a phone would cover half the list, so only a mouse lands in the search field.
            e.preventDefault();
            const fine = window.matchMedia("(hover:hover)").matches;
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
                <button key={p.platform} type="button" aria-pressed={whole === p.platform} aria-label={`All ${platformName(p.platform)}, ${p.n}`} title={`All ${platformName(p.platform)}`} onClick={() => onPick(tapPlatform(pick, p.platform, list))} className={cn("inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium tabular-nums", EASE, FOCUS, whole === p.platform ? ON : OFF)}>
                  <PlatformOrb platform={p.platform} size={22} />
                  <span aria-hidden="true" className="text-muted-foreground">
                    {p.n}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="mt-1.5 min-h-0 flex-1 overflow-y-auto overscroll-contain" role="group" aria-label={single ? "Pick a profile" : "Pick profiles"}>
            {!single && !q && (
              <button type="button" data-first="" role="checkbox" aria-checked={every ? true : "mixed"} onClick={() => onPick([])} className={cn("flex min-h-11 w-full items-center gap-3 rounded-2xl px-2.5 text-left text-[13.5px] font-semibold", EASE, FOCUS, OFF)}>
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
              return (
                <button
                  key={a.id}
                  type="button"
                  data-first={(single || q) && i === 0 ? "" : undefined}
                  role={single ? "radio" : "checkbox"}
                  aria-checked={on}
                  aria-label={[`${who} on ${platformName(a.platform)}`, n ? `${n} ${countWord}` : null, a.issue].filter(Boolean).join(", ")}
                  onClick={() => {
                    onPick(single ? [a.id] : tickOne(pick, a.id, list));
                    if (single) setOpen(false);
                  }}
                  className={cn("flex min-h-[52px] w-full items-center gap-3 rounded-2xl px-2.5 text-left", EASE, FOCUS, OFF)}
                >
                  <ProfileFace avatar={a.avatar} name={who} platform={a.platform} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium">{who}</span>
                    <span className={cn("block truncate text-xs", a.issue ? "text-warning-ink" : "text-muted-foreground")}>{a.issue ?? platformName(a.platform)}</span>
                  </span>
                  <Count n={n} />
                  <Tick on={on} />
                </button>
              );
            })}
            {!found.length && <p className="px-3 py-6 text-center text-sm text-muted-foreground">No profile matches that.</p>}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Tick({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className={cn("grid h-5 w-5 shrink-0 place-items-center rounded-md transition-colors duration-150 motion-reduce:transition-none", on ? "bg-lime text-lime-foreground" : "ring-[1.5px] ring-inset ring-foreground/30")}>
      {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
    </span>
  );
}
