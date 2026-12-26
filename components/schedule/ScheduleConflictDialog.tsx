"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarCheck2, CalendarClock, CalendarSearch, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/shared/Sheet";
import { fmt, tzShort } from "@/components/shell/UserContext";
import { api } from "@/lib/client/api";
import { CalendarLegend, CalendarPreview } from "./CalendarPreview";
import { clockOf, conflictDayKeys, longDay, moveToDay, rhythmLabel, slotMap, withClock, type PlanViewJson } from "@/lib/schedule/preview-core";
import type { Policy } from "@/lib/schedule/calendar-core";
import { cn } from "@/lib/utils";

export type ConflictChoice = { policy: Policy; times: Record<string, string>; confirmedDays: string[]; holdId: string | null };
export type PreviewAsk = { policy: Policy; at?: Record<string, string>; hold?: boolean; holdId?: string | null };

type Props = {
  open: boolean;
  onClose: () => void;
  tz: string;
  /** "video", "photo", "part". */
  noun: string;
  /** The new items in publishing order. */
  items: readonly { id: string; title: string }[];
  /** Their times as they stand (the ones that conflict). */
  times: Record<string, string>;
  /** The calendar for those times (policy keep/custom): its conflicts and grid. */
  current: PlanViewJson | null;
  /** Set when the server refused because the calendar changed meanwhile: its words, and its fresh free days. */
  changed?: { message: string; plan: PlanViewJson | null } | null;
  /** POST /api/schedule/preview for this batch (the caller knows where it goes). */
  preview: (ask: PreviewAsk) => Promise<PlanViewJson>;
  onConfirm: (c: ConflictChoice) => void;
  busy?: boolean;
};

const OPTION = "flex w-full items-start gap-3 rounded-2xl p-3 text-left transition-colors hairline focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[hsl(var(--ring))]";
const FIELD = "h-11 rounded-xl bg-secondary px-2 text-sm tabular-nums hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";

/**
 * R1589: one dialog for every conflict a batch meets. Nothing on the calendar moves here. Three ways on:
 *  - Find available dates (recommended): the new items go to days with room, in order, at the chosen rhythm.
 *  - Keep selected dates: book them as they are, after confirming the days that go over the limit.
 *  - Customize schedule: pick each item's day on the calendar (or its date and time), checked as you go.
 * The free days found are held for 30 minutes so another tab or the Agent doesn't take them meanwhile.
 */
export function ScheduleConflictDialog({ open, onClose, tz, noun, items, times, current, changed, preview, onConfirm, busy }: Props) {
  const [choice, setChoice] = useState<Policy>("find");
  const [found, setFound] = useState<PlanViewJson | null>(null);
  const [finding, setFinding] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [ackKeep, setAckKeep] = useState(false);
  const [mine, setMine] = useState<Record<string, string>>(times);
  const [mineView, setMineView] = useState<PlanViewJson | null>(current);
  const [checking, setChecking] = useState(false);
  const [ackMine, setAckMine] = useState(false);
  const [active, setActive] = useState<string | null>(items[0]?.id ?? null);
  const hold = useRef<string | null>(null);
  const kept = useRef(false);
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const nameOf = useMemo(() => new Map(items.map((i) => [i.id, i.title])), [items]);
  const titleOf = (id: string) => nameOf.get(id) ?? id;

  // Each opening starts from the times as they are, and looks for free days (held while the dialog is open).
  useEffect(() => {
    if (!open) return;
    kept.current = false;
    setChoice("find");
    setAckKeep(false);
    setAckMine(false);
    setMine(times);
    setMineView(current);
    setActive(items[0]?.id ?? null);
    setFindError(null);
    let alive = true;
    setFinding(true);
    preview({ policy: "find", hold: true, holdId: hold.current })
      .then((p) => {
        if (!alive) return;
        hold.current = p.holdId ?? null;
        setFound(p);
      })
      .catch(() => {
        if (!alive) return;
        setFound(changed?.plan ?? null);
        setFindError(changed?.plan ? null : "Couldn't look for free days just now. Try again, or pick dates yourself.");
      })
      .finally(() => alive && setFinding(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Customize: every change is checked against the calendar (a short pause first, so typing a time is one check).
  useEffect(() => {
    if (!open || choice !== "custom") return;
    let alive = true;
    setChecking(true);
    const t = setTimeout(() => {
      preview({ policy: "custom", at: mine })
        .then((p) => alive && setMineView(p))
        .catch(() => {})
        .finally(() => alive && setChecking(false));
    }, 350);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, choice, mine]);

  const close = () => {
    if (busy) return;
    // Let the held days go when nothing was booked with them.
    if (hold.current && !kept.current) void api(`/api/schedule/holds?id=${encodeURIComponent(hold.current)}`, { method: "DELETE" }).catch(() => {});
    hold.current = null;
    onClose();
  };

  const conflictDays = current?.conflicts.days ?? [];
  const mineConflicts = mineView?.conflicts.days ?? [];
  const rhythm = rhythmLabel(found?.frequency ?? current?.frequency ?? null, noun);
  const foundAt = slotMap(found);
  const noRoom = !!found && found.noSlot.length > 0;

  const confirm = () => {
    if (choice === "find" && found) {
      kept.current = true;
      onConfirm({ policy: "find", times: Object.fromEntries(items.map((i) => [i.id, foundAt.get(i.id) ?? times[i.id]!])), confirmedDays: [], holdId: hold.current });
    } else if (choice === "keep") {
      onConfirm({ policy: "keep", times, confirmedDays: conflictDayKeys(current?.conflicts), holdId: null });
    } else if (choice === "custom") {
      onConfirm({ policy: "custom", times: mine, confirmedDays: conflictDayKeys(mineView?.conflicts), holdId: null });
    }
  };
  const ready = choice === "find" ? !!found && !finding && !noRoom : choice === "keep" ? ackKeep : !checking && (!mineConflicts.length || ackMine);
  const label = busy ? "Booking…" : choice === "find" ? "Use these dates" : choice === "keep" ? "Keep my dates" : "Save this schedule";

  const pickDay = (day: string) => {
    if (!active || !mine[active]) return;
    setMine((m) => ({ ...m, [active]: moveToDay(m[active]!, day, tz) }));
    setAckMine(false);
  };
  const when = (iso: string | undefined) => (iso ? fmt(iso, tz, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "–");

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && close()}
      side="center"
      title={changed ? "Your calendar changed" : "Some days already have posts"}
      description={changed ? changed.message : `${current?.line ?? ""} Posts already on your calendar stay where they are.`}
      footer={
        <div className="flex flex-wrap-reverse gap-2">
          <Button variant="ghost" className="min-h-11 flex-1 sm:flex-none" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="lime" className="min-h-11 min-w-[11rem] flex-1" onClick={confirm} disabled={!ready || busy}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} {label}
          </Button>
        </div>
      }
    >
      <fieldset className="space-y-2">
        <legend className="sr-only">How to schedule this batch</legend>

        <label className={cn(OPTION, choice === "find" ? "bg-[hsl(var(--lime)/0.12)] ring-1 ring-inset ring-[hsl(var(--lime)/0.6)]" : "hover:bg-secondary/60")}>
          <input type="radio" name="conflict-choice" className="mt-1 h-4 w-4 accent-[hsl(var(--lime))]" checked={choice === "find"} onChange={() => setChoice("find")} />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              <CalendarSearch className="h-4 w-4" aria-hidden /> Find available dates
              <span className="rounded-full bg-foreground px-2 py-0.5 text-[11px] font-semibold text-background">Recommended</span>
            </span>
            <span className="mt-1 block text-sm text-muted-foreground">
              {finding
                ? "Finding days with room…"
                : findError
                  ? findError
                  : found
                    ? noRoom
                      ? `Only ${found.slots.length} of ${items.length} fit in the next year at ${rhythm.toLowerCase()}. Pick a lighter rhythm, or keep your dates.`
                      : `Skips the busy days and keeps ${rhythm.toLowerCase()}, in order. ${found.summary.first && found.summary.last ? (found.summary.first === found.summary.last ? `All on ${found.summary.first}.` : `${found.summary.first} to ${found.summary.last}.`) : ""}`
                    : ""}
            </span>
          </span>
        </label>

        <label className={cn(OPTION, choice === "keep" ? "bg-secondary ring-1 ring-inset ring-foreground/30" : "hover:bg-secondary/60")}>
          <input type="radio" name="conflict-choice" className="mt-1 h-4 w-4 accent-[hsl(var(--lime))]" checked={choice === "keep"} onChange={() => setChoice("keep")} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 text-sm font-semibold">
              <CalendarCheck2 className="h-4 w-4" aria-hidden /> Keep selected dates
            </span>
            <span className="mt-1 block text-sm text-muted-foreground">Book them as they are, with more than one on {plural(conflictDays.length, "day")}.</span>
          </span>
        </label>

        <label className={cn(OPTION, choice === "custom" ? "bg-secondary ring-1 ring-inset ring-foreground/30" : "hover:bg-secondary/60")}>
          <input type="radio" name="conflict-choice" className="mt-1 h-4 w-4 accent-[hsl(var(--lime))]" checked={choice === "custom"} onChange={() => setChoice("custom")} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 text-sm font-semibold">
              <CalendarClock className="h-4 w-4" aria-hidden /> Customize schedule
            </span>
            <span className="mt-1 block text-sm text-muted-foreground">Pick other dates and times yourself on the calendar.</span>
          </span>
        </label>
      </fieldset>

      <div className="mt-5" aria-live="polite">
        {choice === "find" && found && !finding && (
          <div className="space-y-3">
            <p className="text-sm font-semibold">Where they would go</p>
            <CalendarPreview grid={found.grid} entries={found.entries} tz={tz} titleOf={titleOf} atOf={(id) => foundAt.get(id) ?? null} label="Calendar with the new dates" />
            <CalendarLegend states={["existing", "proposed", "available", "full", "off"]} />
          </div>
        )}

        {choice === "keep" && (
          <div className="space-y-3">
            <ul className="space-y-2" aria-label="Days over your limit">
              {conflictDays.map((d) => (
                <li key={d.day} className="rounded-2xl bg-destructive/10 p-3 text-sm hairline">
                  <p className="flex items-center gap-2 font-semibold">
                    <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden /> {longDay(d.civil)}
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    {d.existing.length ? `${plural(d.existing.length, "post")} already booked, ` : ""}
                    {plural(d.proposed.length, `new ${noun}`)}: {d.proposed.map(titleOf).join(", ")}
                  </p>
                </li>
              ))}
            </ul>
            <label className="flex min-h-11 items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1 h-4 w-4 accent-[hsl(var(--lime))]" checked={ackKeep} onChange={(e) => setAckKeep(e.target.checked)} />
              <span>
                Post more than {rhythm.toLowerCase()} on {conflictDays.length === 1 ? "this day" : `these ${conflictDays.length} days`}.
              </span>
            </label>
          </div>
        )}

        {choice === "custom" && (
          <div className="space-y-4">
            <ol className="space-y-2" aria-label={`New ${noun}s`}>
              {items.map((it) => {
                const at = mine[it.id];
                const on = active === it.id;
                const clash = mineView?.conflicts.items.includes(it.id);
                return (
                  <li key={it.id} className={cn("flex flex-wrap items-center gap-2 rounded-2xl p-2 hairline", on && "ring-2 ring-inset ring-foreground/40")}>
                    <button type="button" aria-pressed={on} onClick={() => setActive(it.id)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl px-2 text-left text-sm">
                      {clash && <AlertTriangle className="h-4 w-4 shrink-0 text-[hsl(0_72%_38%)] dark:text-destructive" aria-label="Conflict" />}
                      <span className="min-w-0 truncate font-medium">{it.title}</span>
                      <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">{when(at)}</span>
                    </button>
                    {at && (
                      <span className="flex gap-2">
                        <input
                          type="date"
                          aria-label={`Date for ${it.title}`}
                          className={FIELD}
                          value={new Date(at).toLocaleDateString("en-CA", { timeZone: tz })}
                          min={new Date().toLocaleDateString("en-CA", { timeZone: tz })}
                          onChange={(e) => e.target.value && (setMine((m) => ({ ...m, [it.id]: moveToDay(m[it.id]!, e.target.value, tz) })), setAckMine(false))}
                        />
                        <input
                          type="time"
                          step={300}
                          aria-label={`Time for ${it.title} (${tzShort(tz)})`}
                          className={FIELD}
                          value={clockOf(at, tz)}
                          onChange={(e) => e.target.value && (setMine((m) => ({ ...m, [it.id]: withClock(m[it.id]!, e.target.value, tz) })), setAckMine(false))}
                        />
                      </span>
                    )}
                  </li>
                );
              })}
            </ol>
            {mineView && (
              <>
                <p className="text-sm text-muted-foreground">{active ? `Tap a day to move ${titleOf(active)} there, at the same time.` : "Pick one above, then tap a day."}</p>
                <CalendarPreview grid={mineView.grid} entries={mineView.entries} tz={tz} titleOf={titleOf} atOf={(id) => mine[id] ?? null} onPickDay={pickDay} label="Calendar: tap a day to move the picked post" />
                <CalendarLegend />
                <p className="flex items-center gap-2 text-sm" role="status">
                  {checking ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : mineConflicts.length ? <AlertTriangle className="h-4 w-4 text-[hsl(0_72%_38%)] dark:text-destructive" aria-hidden /> : <CalendarCheck2 className="h-4 w-4" aria-hidden />}
                  {checking ? "Checking…" : mineView.line}
                </p>
                {mineConflicts.length > 0 && !checking && (
                  <label className="flex min-h-11 items-start gap-3 text-sm">
                    <input type="checkbox" className="mt-1 h-4 w-4 accent-[hsl(var(--lime))]" checked={ackMine} onChange={(e) => setAckMine(e.target.checked)} />
                    <span>Post more than {rhythm.toLowerCase()} on {mineConflicts.length === 1 ? "that day" : `those ${mineConflicts.length} days`}.</span>
                  </label>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}
