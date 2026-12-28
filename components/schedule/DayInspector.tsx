"use client";
import { useMemo, useRef, useState } from "react";
import { CalendarClock, CalendarSearch, Clock3, GripVertical, MoveRight, X } from "lucide-react";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { fmt } from "@/components/shell/UserContext";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { longDay, type EntryInfoJson } from "@/lib/schedule/preview-core";
import { AV_STATE, contentLine, freeSlots, landingFor, nextOpenDay, type AvailabilityJson, type AvDest, type AvProposal, type CellInfo } from "@/lib/schedule/availability-core";
import type { GridDay } from "@/lib/schedule/calendar-core";
import { cn } from "@/lib/utils";
import { UNIT_DRAG } from "./CalendarPreview";
import { ItemThumb, destText } from "./ExistingSchedule";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";
const ACTION = cn("inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-xs font-semibold hairline disabled:opacity-50", FOCUS);
const SLOTS_SHOWN = 12;

type Props = {
  day: GridDay;
  cell: CellInfo;
  tz: string;
  av: AvailabilityJson | null;
  entries: Record<string, EntryInfoJson>;
  proposals: readonly AvProposal[];
  /** New posts that take part in a conflict. */
  conflicted: readonly string[];
  titleOf: (id: string) => string;
  /** Only ever moves the one new post named; booked posts are never touched. */
  onMove?: (unitId: string, iso: string) => void;
  /** The new post waiting for a tap on a date (Move proposed post). */
  moving: string | null;
  onMoving: (id: string | null) => void;
  /** Opens another day (after Find next available date). */
  onDay: (day: string) => void;
  timing?: "same" | "separate";
  disabled?: boolean;
};

/**
 * R1605: one day across the selected accounts. Every booked and new post with its exact time, each account's own
 * room, the free times, and the ways to change only the new posts. Nothing changes unless the creator taps.
 */
export function DayInspector({ day, cell, tz, av, entries, proposals, conflicted, titleOf, onMove, moving, onMoving, onDay, timing, disabled }: Props) {
  const time = (iso: string) => fmt(iso, tz, { hour: "numeric", minute: "2-digit" });
  const dayOf = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-CA", { timeZone: tz }) : null);
  const here = useMemo(() => proposals.filter((p) => dayOf(p.at) === day.key).sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!)), [proposals, day.key, tz]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const slotsRef = useRef<HTMLDivElement>(null);
  const unitId = moving ?? (chosen && proposals.some((p) => p.id === chosen) ? chosen : null) ?? here.find((p) => conflicted.includes(p.id))?.id ?? here[0]?.id ?? null;
  const unit = proposals.find((p) => p.id === unitId) ?? null;

  const rec = av?.days.find((d) => d.key === day.key) ?? null;
  const booked = useMemo(() => {
    if (!av || !rec) return null;
    const byId = new Map(av.items.map((it) => [it.id, it]));
    return rec.items.map((id) => byId.get(id)).filter((x) => !!x).sort((a, b) => Date.parse(a!.at) - Date.parse(b!.at));
  }, [av, rec]);
  const destsOf = (p: AvProposal | null): AvDest[] => (av ? av.accounts.filter((a) => !p || p.accounts.includes(a.id)).map((a) => ({ account: a.id, platform: a.platform })) : []);
  const slotInput = (key: string) => ({ day: key, accounts: destsOf(unit), items: av?.items ?? [], proposals, skip: unit?.id, rules: av!.rules, tz, now: new Date() });
  const slots = useMemo(() => (av && cell.state !== "off" ? freeSlots(slotInput(day.key)) : []), [av, day.key, unit, proposals, cell.state]);
  const landOn = (key: string) => (unit && av ? landingFor({ av, unit, day: key, proposals, tz, now: new Date() }) : null);

  const put = (at: string) => {
    if (!unit || !onMove) return;
    onMove(unit.id, at);
    onMoving(null);
    setNote(`${titleOf(unit.id)} now goes on ${fmt(at, tz, { weekday: "long", day: "numeric", month: "long" })} at ${time(at)}.`);
  };
  const move = (key: string) => {
    if (!unit || !av) return;
    const at = landOn(key);
    if (!at) return setNote(`No free time that day for ${titleOf(unit.id)}. Nothing moved.`);
    put(at);
  };
  const findNext = () => {
    if (!unit || !av) return;
    const next = nextOpenDay({ av, accounts: unit.accounts, after: day.key, proposals, skip: unit.id, tz });
    if (!next) return setNote(`No day with room in the next ${Math.round(av.span / 7)} weeks. Nothing moved.`);
    move(next);
    onDay(next);
  };
  const unitDay = dayOf(unit?.at ?? null);
  const can = !!onMove && !!av && !!unit && !disabled;

  return (
    <div role="region" className="mt-3 rounded-2xl p-3 text-sm hairline" aria-labelledby={`day-${day.key}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id={`day-${day.key}`} className="font-semibold">
          {longDay(day.civil)} · {AV_STATE[cell.state].label}
        </h3>
        <span className="text-xs text-muted-foreground">
          {rec ? `${contentLine(rec.posts, rec.destinations)} booked` : `${cell.booked} booked`} · {cell.proposed} new
        </span>
      </div>

      {av && rec && av.accounts.length > 0 && (
        <ul className="mt-2 grid gap-1.5 sm:grid-cols-2" aria-label="Each account that day">
          {av.accounts.map((a) => {
            const d = rec.accounts[a.id];
            const n = d?.posts ?? 0;
            return (
              <li key={a.id} className="flex min-w-0 items-center gap-2 rounded-xl bg-secondary/50 px-2 py-1.5">
                <PlatformOrb platform={a.platform as Platform} size={20} />
                <span className="min-w-0 flex-1 truncate text-xs font-medium">{a.handle}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {n ? `${n} booked` : "Nothing booked"} · {rec.state === "off" ? "rest day" : d?.room === false ? "full" : "room left"}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <h4 className="mt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Already booked</h4>
      {booked ? (
        booked.length ? (
          <ul className="mt-1.5 space-y-1.5">
            {booked.map((it) => (
              <li key={it!.id} className="flex min-w-0 items-center gap-2">
                <ItemThumb it={it!} className="h-8 w-8" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{it!.status === "hold" ? "Being scheduled in another tab" : it!.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">{destText(av!, it!)}</span>
                </span>
                <span className="shrink-0 text-xs font-semibold tabular-nums">{time(it!.at)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-muted-foreground">Nothing booked on these accounts.</p>
        )
      ) : day.existing.length ? (
        <ul className="mt-1.5 space-y-1.5">
          {day.existing.map((id) => {
            const e = entries[id];
            return (
              <li key={id} className="flex min-w-0 items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate">{e?.kind === "hold" ? "Being scheduled in another tab" : (e?.title ?? "A post")}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {e ? time(e.at) : ""}
                  {e?.platforms.length ? ` · ${e.platforms.map((p) => PLATFORM_META[p as Platform]?.name ?? p).join(", ")}` : ""}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-1 text-muted-foreground">Nothing booked.</p>
      )}

      <h4 className="mt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">New from this batch</h4>
      {here.length ? (
        <ul className="mt-1.5 space-y-1">
          {here.map((p) => {
            const clash = conflicted.includes(p.id);
            return (
              <li
                key={p.id}
                draggable={!!onMove && !disabled}
                onDragStart={(e) => {
                  e.dataTransfer.setData(UNIT_DRAG, p.id);
                  e.dataTransfer.effectAllowed = "move";
                }}
                className={cn("flex min-w-0 items-center gap-2 rounded-xl px-2 py-1", p.id === unitId ? "bg-[hsl(var(--lime)/0.25)]" : "bg-secondary/40")}
              >
                {onMove && <GripVertical className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
                <button type="button" className={cn("min-h-11 min-w-0 flex-1 truncate text-left", FOCUS)} aria-pressed={p.id === unitId} onClick={() => setChosen(p.id)}>
                  {titleOf(p.id)}
                  {clash && <span className="ml-2 rounded bg-warning/25 px-1 text-[11px] font-semibold text-warning-ink">! Conflict</span>}
                </button>
                <span className="shrink-0 text-xs font-semibold tabular-nums">{p.at ? time(p.at) : ""}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-1 text-muted-foreground">{cell.state === "off" ? "Your rhythm skips this day." : "No new post here yet."}</p>
      )}
      {timing && <p className="mt-1.5 text-xs text-muted-foreground">{timing === "separate" ? "Own time per place" : "Same time on every place"}</p>}

      {onMove && av && proposals.length > 0 && (
        <div className="mt-3 space-y-3">
          {!here.some((p) => p.id === unitId) && (
            <label className="block text-xs font-semibold text-muted-foreground">
              New post to change
              <select className={cn("mt-1 h-11 w-full rounded-2xl bg-secondary px-3 text-sm font-normal text-foreground hairline", FOCUS)} value={unitId ?? ""} disabled={disabled} onChange={(e) => setChosen(e.target.value || null)}>
                {!unitId && <option value="">Choose one</option>}
                {proposals.map((p) => (
                  <option key={p.id} value={p.id}>
                    {titleOf(p.id)}
                    {p.at ? ` · ${fmt(p.at, tz, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : ""}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div ref={slotsRef} role="group" aria-label={`Free times on ${longDay(day.civil)}${unit ? ` for ${titleOf(unit.id)}` : ""}`}>
            <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <Clock3 className="h-3.5 w-3.5" aria-hidden /> Free times
            </p>
            {slots.length ? (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {slots.slice(0, SLOTS_SHOWN).map((iso) => (
                  <button key={iso} type="button" disabled={!can} aria-pressed={unit?.at === iso} className={cn("min-h-11 min-w-16 rounded-full px-3 text-xs font-semibold tabular-nums hairline aria-pressed:bg-[hsl(var(--lime)/0.4)] disabled:opacity-50", FOCUS)} onClick={() => put(iso)}>
                    {time(iso)}
                  </button>
                ))}
              </div>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground">{cell.state === "off" ? "Your rhythm skips this day." : "No free time left on this day."}</p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {unitDay !== day.key && (
              <button type="button" className={ACTION} disabled={!can || !slots.length} onClick={() => move(day.key)}>
                <CalendarClock className="h-4 w-4" aria-hidden /> Schedule on this date
              </button>
            )}
            <button type="button" className={ACTION} disabled={!can || !slots.length} onClick={() => slotsRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus()}>
              <Clock3 className="h-4 w-4" aria-hidden /> Choose another time
            </button>
            <button type="button" className={ACTION} disabled={!can} onClick={findNext}>
              <CalendarSearch className="h-4 w-4" aria-hidden /> Find next available date
            </button>
            {moving && moving === unitId ? (
              <button type="button" className={ACTION} onClick={() => onMoving(null)}>
                <X className="h-4 w-4" aria-hidden /> Cancel move
              </button>
            ) : (
              <button type="button" className={ACTION} disabled={!can} onClick={() => unit && onMoving(unit.id)}>
                <MoveRight className="h-4 w-4" aria-hidden /> Move proposed post
              </button>
            )}
          </div>
          {moving && <p className="text-xs font-medium">Tap a date on the calendar for {titleOf(moving)}, or drag it there.</p>}
          {here.some((p) => conflicted.includes(p.id)) && <p className="text-xs text-muted-foreground">Or keep it here: you confirm the conflict when you book. Posts already on your calendar never move.</p>}
        </div>
      )}
      <p className="mt-2 text-xs font-medium empty:hidden" role="status">
        {note ?? ""}
      </p>
    </div>
  );
}
