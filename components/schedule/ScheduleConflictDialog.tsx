"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarCheck2, CalendarClock, CalendarSearch, Clock3, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/shared/Sheet";
import { fmt, tzShort } from "@/components/shell/UserContext";
import { api } from "@/lib/client/api";
import { CalendarLegend, CalendarPreview } from "./CalendarPreview";
import { clockOf, conflictDayKeys, firstChoice, gapLabel, GAP_CHOICES, hmText, longDay, moveToDay, rhythmLabel, slotMap, withClock, type PlanViewJson } from "@/lib/schedule/preview-core";
import { DEFAULT_INTERVAL_MIN, DEFAULT_RANGE, type Policy, type TimesAlternative } from "@/lib/schedule/calendar-core";
import { dayKey } from "@/lib/client/tz";
import { cn } from "@/lib/utils";

export type ConflictChoice = { policy: Policy; times: Record<string, string>; confirmedDays: string[]; holdId: string | null };
export type TimeRangeText = { from: string; to: string };
/** R1601: rules tried in the dialog (not sent = the saved ones). */
export type RulesTry = { intervalMin?: number | null; range?: TimeRangeText | null; maxPerDay?: number | null };
export type PreviewAsk = { policy: Policy; at?: Record<string, string>; hold?: boolean; holdId?: string | null } & RulesTry;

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
 * R1589: one dialog for every conflict a batch meets. Nothing on the calendar moves here. R1601: four ways on, and
 * none is taken for the creator:
 *  - Keep dates, adjust times: the same days, at free times under the time rules (gap, hours, posts a day). Picked
 *    first when every new item fits; when some don't, the reason and the ways out (a shorter gap, wider hours...).
 *  - Find available dates: the new items go to days with room, in order, at the chosen rhythm.
 *  - Keep original schedule: book them as they are, after confirming the days that go over the limit.
 *  - Customize schedule: pick each item's day on the calendar (or its date and time), checked as you go.
 * The times or days offered are held for 30 minutes so another tab or the Agent doesn't take them meanwhile.
 */
export function ScheduleConflictDialog({ open, onClose, tz, noun, items, times, current, changed, preview, onConfirm, busy }: Props) {
  const [choice, setChoice] = useState<Policy>("times");
  const [adjusted, setAdjusted] = useState<PlanViewJson | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const [adjustError, setAdjustError] = useState<string | null>(null);
  const [rules, setRules] = useState<RulesTry>({});
  const [savingRules, setSavingRules] = useState(false);
  const [rulesNote, setRulesNote] = useState<string | null>(null);
  const touched = useRef(false);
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

  // Each opening starts from the times as they are, and looks both ways: free times on the same days (held while the
  // dialog is open, and picked first when everything fits) and free days.
  useEffect(() => {
    if (!open) return;
    kept.current = false;
    touched.current = false;
    setChoice("times");
    setRules({});
    setRulesNote(null);
    setAdjusted(null);
    setAckKeep(false);
    setAckMine(false);
    setMine(times);
    setMineView(current);
    setActive(items[0]?.id ?? null);
    setFindError(null);
    let alive = true;
    setFinding(true);
    preview({ policy: "find" })
      .then((p) => {
        if (!alive) return;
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

  const rulesKey = JSON.stringify(rules);
  // Keep dates, adjust times: asked again (and held) whenever a rule is tried.
  useEffect(() => {
    if (!open || choice !== "times") return;
    let alive = true;
    setAdjusting(true);
    setAdjustError(null);
    const t = setTimeout(() => {
      preview({ policy: "times", at: times, hold: true, holdId: hold.current, ...rules })
        .then((p) => {
          if (!alive) return;
          hold.current = p.holdId ?? hold.current;
          setAdjusted(p);
          if (!touched.current && firstChoice(p) === "find") setChoice("find");
        })
        .catch(() => alive && setAdjustError("Couldn't look for free times just now. Try again, or pick another way."))
        .finally(() => alive && setAdjusting(false));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, choice, rulesKey]);

  // Find available dates: held when it is the choice (the hold moves from the times to these days).
  useEffect(() => {
    if (!open || choice !== "find") return;
    let alive = true;
    setFinding(true);
    preview({ policy: "find", hold: true, holdId: hold.current })
      .then((p) => {
        if (!alive) return;
        hold.current = p.holdId ?? hold.current;
        setFound(p);
        setFindError(null);
      })
      .catch(() => alive && !found && setFindError("Couldn't look for free days just now. Try again, or pick dates yourself."))
      .finally(() => alive && setFinding(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, choice]);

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
  const adjustedAt = slotMap(adjusted);
  const unfit = adjusted?.times?.unfit ?? [];
  const fits = !!adjusted && !adjusting && !unfit.length && !adjusted.noSlot.length;
  const tried = Object.keys(rules).length > 0;
  const recommended: Policy | null = adjusted ? firstChoice(adjusted) : null;
  const saved = adjusted?.prefs;
  const gapNow = rules.intervalMin !== undefined ? rules.intervalMin : (saved?.intervalMin ?? null);
  const rangeNow: TimeRangeText = rules.range ?? (saved?.range ? { from: hmText(saved.range.from), to: hmText(saved.range.to) } : { from: hmText(DEFAULT_RANGE.from), to: hmText(DEFAULT_RANGE.to) });
  const maxNow = rules.maxPerDay !== undefined ? rules.maxPerDay : null;
  const pick = (p: Policy) => {
    touched.current = true;
    setChoice(p);
  };
  const tryRules = (r: RulesTry) => {
    touched.current = true;
    setRulesNote(null);
    setRules((cur) => Object.fromEntries(Object.entries({ ...cur, ...r }).filter(([, v]) => v !== undefined)) as RulesTry);
  };
  const takeAlternative = (a: TimesAlternative) => {
    if (a.kind === "find") pick("find");
    else if (a.kind === "keep") pick("keep");
    else if (a.kind === "interval") tryRules({ intervalMin: a.minutes });
    else if (a.kind === "range") tryRules({ range: { from: a.from, to: a.to } });
    else tryRules({ maxPerDay: a.perDay });
  };
  // The gap and the hours become the creator's own rules (Settings > Scheduling); posts a day stays this batch's.
  const saveRules = async () => {
    setSavingRules(true);
    try {
      await api("/api/schedule/prefs", { method: "PATCH", json: { intervalMin: gapNow, range: rangeNow } });
      setRules((r) => (r.maxPerDay !== undefined ? { maxPerDay: r.maxPerDay } : {}));
      setRulesNote("Saved as your scheduling rules.");
    } catch (e) {
      setRulesNote(e instanceof Error ? e.message : "Couldn't save the rules.");
    } finally {
      setSavingRules(false);
    }
  };

  const confirm = () => {
    if (choice === "times" && adjusted) {
      kept.current = true;
      const at = Object.fromEntries(items.map((i) => [i.id, adjustedAt.get(i.id) ?? times[i.id]!]));
      // Rules tried here but not saved: the server checks by the saved ones, so these times go as chosen, their days
      // confirmed (the creator saw every one of them above).
      if (tried) onConfirm({ policy: "custom", times: at, confirmedDays: [...new Set(Object.values(at).map((t) => dayKey(new Date(t), tz)))], holdId: hold.current });
      else onConfirm({ policy: "times", times: at, confirmedDays: [], holdId: hold.current });
    } else if (choice === "find" && found) {
      kept.current = true;
      onConfirm({ policy: "find", times: Object.fromEntries(items.map((i) => [i.id, foundAt.get(i.id) ?? times[i.id]!])), confirmedDays: [], holdId: hold.current });
    } else if (choice === "keep") {
      onConfirm({ policy: "keep", times, confirmedDays: conflictDayKeys(current?.conflicts), holdId: null });
    } else if (choice === "custom") {
      onConfirm({ policy: "custom", times: mine, confirmedDays: conflictDayKeys(mineView?.conflicts), holdId: null });
    }
  };
  const ready = choice === "times" ? fits : choice === "find" ? !!found && !finding && !noRoom : choice === "keep" ? ackKeep : !checking && (!mineConflicts.length || ackMine);
  const label = busy ? "Booking…" : choice === "times" ? "Use these times" : choice === "find" ? "Use these dates" : choice === "keep" ? "Keep my schedule" : "Save this schedule";
  const badge = <span className="rounded-full bg-foreground px-2 py-0.5 text-[11px] font-semibold text-background">Recommended</span>;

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

        <label className={cn(OPTION, choice === "times" ? "bg-[hsl(var(--lime)/0.12)] ring-1 ring-inset ring-[hsl(var(--lime)/0.6)]" : "hover:bg-secondary/60")}>
          <input type="radio" name="conflict-choice" className="mt-1 h-4 w-4 accent-[hsl(var(--lime))]" checked={choice === "times"} onChange={() => pick("times")} />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              <Clock3 className="h-4 w-4" aria-hidden /> Keep dates, adjust times
              {recommended === "times" && badge}
            </span>
            <span className="mt-1 block text-sm text-muted-foreground">
              {adjusting && !adjusted
                ? "Finding free times on your dates…"
                : adjustError
                  ? adjustError
                  : adjusted
                    ? unfit.length
                      ? (adjusted.times?.message ?? `${unfit.length} of ${items.length} don't fit on their day.`)
                      : `Same days, at free times at least ${gapLabel(gapNow ?? DEFAULT_INTERVAL_MIN)} apart.`
                    : ""}
            </span>
          </span>
        </label>

        <label className={cn(OPTION, choice === "find" ? "bg-[hsl(var(--lime)/0.12)] ring-1 ring-inset ring-[hsl(var(--lime)/0.6)]" : "hover:bg-secondary/60")}>
          <input type="radio" name="conflict-choice" className="mt-1 h-4 w-4 accent-[hsl(var(--lime))]" checked={choice === "find"} onChange={() => pick("find")} />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              <CalendarSearch className="h-4 w-4" aria-hidden /> Find available dates
              {recommended === "find" && badge}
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
          <input type="radio" name="conflict-choice" className="mt-1 h-4 w-4 accent-[hsl(var(--lime))]" checked={choice === "keep"} onChange={() => pick("keep")} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 text-sm font-semibold">
              <CalendarCheck2 className="h-4 w-4" aria-hidden /> Keep original schedule
            </span>
            <span className="mt-1 block text-sm text-muted-foreground">Book them as they are, with more than one on {plural(conflictDays.length, "day")}.</span>
          </span>
        </label>

        <label className={cn(OPTION, choice === "custom" ? "bg-secondary ring-1 ring-inset ring-foreground/30" : "hover:bg-secondary/60")}>
          <input type="radio" name="conflict-choice" className="mt-1 h-4 w-4 accent-[hsl(var(--lime))]" checked={choice === "custom"} onChange={() => pick("custom")} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 text-sm font-semibold">
              <CalendarClock className="h-4 w-4" aria-hidden /> Customize schedule
            </span>
            <span className="mt-1 block text-sm text-muted-foreground">Pick other dates and times yourself on the calendar.</span>
          </span>
        </label>
      </fieldset>

      <div className="mt-5" aria-live="polite">
        {choice === "times" && (
          <div className="space-y-4">
            {adjusted && !adjusting && (
              <>
                <ol className="space-y-1" aria-label="New times">
                  {items.map((it) => {
                    const at = adjustedAt.get(it.id);
                    const out = unfit.includes(it.id) || !at;
                    return (
                      <li key={it.id} className="flex min-h-11 items-center gap-2 rounded-xl px-2 text-sm hairline">
                        {out && <AlertTriangle className="h-4 w-4 shrink-0 text-[hsl(0_72%_38%)] dark:text-destructive" aria-label="Doesn't fit" />}
                        <span className="min-w-0 flex-1 truncate font-medium">{it.title}</span>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{out ? "No free time that day" : when(at)}</span>
                      </li>
                    );
                  })}
                </ol>
                {unfit.length > 0 && !!adjusted.times?.alternatives.length && (
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Ways to fit them">
                    {adjusted.times.alternatives.map((a) => (
                      <Button key={`${a.kind}-${a.label}`} variant="outline" className="min-h-11" onClick={() => takeAlternative(a)}>
                        {a.label}
                      </Button>
                    ))}
                  </div>
                )}
                <CalendarPreview grid={adjusted.grid} entries={adjusted.entries} tz={tz} titleOf={titleOf} atOf={(id) => adjustedAt.get(id) ?? null} label="Calendar with the new times" />
              </>
            )}
            {adjusting && (
              <p className="flex items-center gap-2 text-sm" role="status">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Checking…
              </p>
            )}
            <fieldset className="grid grid-cols-2 gap-3 rounded-2xl p-3 hairline sm:grid-cols-4">
              <legend className="px-1 text-sm font-semibold">Time rules</legend>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Gap between posts
                <select className={FIELD} value={String(gapNow ?? DEFAULT_INTERVAL_MIN)} onChange={(e) => tryRules({ intervalMin: Number(e.target.value) })}>
                  {[...new Set([...GAP_CHOICES, gapNow ?? DEFAULT_INTERVAL_MIN])].sort((a, b) => a - b).map((m) => (
                    <option key={m} value={m}>
                      {gapLabel(m)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                From
                <input type="time" step={900} className={FIELD} value={rangeNow.from} onChange={(e) => e.target.value && tryRules({ range: { ...rangeNow, from: e.target.value } })} />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Until
                <input type="time" step={900} className={FIELD} value={rangeNow.to} onChange={(e) => e.target.value && tryRules({ range: { ...rangeNow, to: e.target.value } })} />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Posts a day
                <select className={FIELD} value={maxNow === null ? "" : String(maxNow)} onChange={(e) => tryRules({ maxPerDay: e.target.value ? Number(e.target.value) : undefined })}>
                  <option value="">Your limit</option>
                  {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              {(rules.intervalMin !== undefined || rules.range !== undefined || rulesNote) && (
                <div className="col-span-2 flex flex-wrap items-center gap-2 sm:col-span-4">
                  {(rules.intervalMin !== undefined || rules.range !== undefined) && (
                    <Button variant="outline" className="min-h-11" onClick={saveRules} disabled={savingRules}>
                      {savingRules && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Save gap and hours as my rules
                    </Button>
                  )}
                  {rulesNote && (
                    <p className="text-sm" role="status">
                      {rulesNote}
                    </p>
                  )}
                </div>
              )}
            </fieldset>
          </div>
        )}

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
