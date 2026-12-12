"use client";
import { useEffect, useId, useRef, useState } from "react";
import { CalendarClock, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { tzShort } from "@/components/shell/UserContext";
import { api, ApiError } from "@/lib/client/api";
import { focusAfterRemove, MAX_SLOTS, normaliseSlots, slotLabel, SLOT_STEP_MIN, timeLabel, WEEK_ORDER, WEEKDAYS, type Slot } from "@/lib/slots";

type Answer = { slots: Slot[]; timezone: string; canEdit: boolean; workspace: string | null; inherited: boolean; active: string | null; workspaces: { key: string; name: string }[] };

/** The answer for one queue: the studio's (""), a workspace's (its key), or, left out, the one the studio is in now. */
export const slotsUrl = (workspace?: string | null) => `/api/queue/slots?scoped=1${workspace === undefined ? "" : `&workspace=${encodeURIComponent(workspace ?? "")}`}`;

/**
 * R1421: the weekly times posts go out at. Create's "Next queue slot" books the first free one. Saves on every change.
 * Brand queues: each workspace can keep its own times; one without them uses the studio's.
 */
export function QueueSlotsCard() {
  const toast = useToast();
  const id = useId();
  const [data, setData] = useState<Answer | null>(null);
  const [failed, setFailed] = useState(false);
  const [day, setDay] = useState(1);
  const [time, setTime] = useState("09:00");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  const [refocus, setRefocus] = useState<{ label: string } | null>(null);
  const asked = useRef(0);
  const picked = useRef<string | undefined>(undefined);

  // Only the latest pick lands: an answer for a queue left meanwhile is dropped.
  const load = (workspace?: string | null) => {
    const n = ++asked.current;
    setFailed(false);
    setError(null);
    api<Answer>(slotsUrl(workspace))
      .then((a) => n === asked.current && setData(a))
      .catch(() => n === asked.current && setFailed(true));
  };
  useEffect(() => load(), []);

  // A removed slot's button unmounts with it, so keyboard users would land on the page body.
  useEffect(() => {
    if (!refocus || busy) return;
    setRefocus(null);
    const target = refocus.label ? section.current?.querySelector<HTMLElement>(`[aria-label="${refocus.label}"]`) : null;
    (target ?? document.getElementById(`${id}-day`))?.focus();
  }, [refocus, busy, id]);

  async function save(next: Slot[], done: string | ((a: Answer) => string | null)) {
    if (!data) return false;
    const checked = normaliseSlots(next);
    if (!checked.ok) {
      setError(checked.error);
      return false;
    }
    setBusy(true);
    setError(null);
    const n = ++asked.current;
    try {
      const a = await api<Answer>("/api/queue/slots", { method: "PUT", json: { workspace: data.workspace, base: data.slots, slots: checked.slots } });
      if (n === asked.current) setData(a);
      const said = typeof done === "string" ? done : done(a);
      if (said === null) {
        setError("These times were changed somewhere else just now. Check them and try again.");
        return false;
      }
      toast(said, "ok");
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save your slots. Check your connection and try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!data) return;
    const slot = { day, time };
    if (data.slots.some((s) => s.day === day && s.time === time)) return setError(`${slotLabel(slot)} is already a slot.`);
    await save([...data.slots, slot], `Added ${slotLabel(slot)}.`);
  }

  async function remove(s: Slot) {
    if (!data) return;
    const after = focusAfterRemove(data.slots, s);
    const removed = await save(data.slots.filter((x) => x !== s), `Removed ${slotLabel(s)}.`);
    const target = removed ? after : s;
    setRefocus({ label: target ? `Remove ${slotLabel(target)}` : "" });
  }

  async function backToStudio() {
    if (!data) return;
    await save([], (a) => (a.inherited ? "Back on the studio's times." : null));
  }

  const pick = (key: string) => {
    if (busy) return;
    picked.current = key;
    setData(null);
    load(key);
  };

  const days = data ? WEEK_ORDER.map((d) => ({ d, slots: data.slots.filter((s) => s.day === d) })).filter((g) => g.slots.length) : [];
  const full = !!data && data.slots.length >= MAX_SLOTS;

  return (
    <section ref={section} className="glass rounded-[32px] p-6 sm:p-8" aria-labelledby={`${id}-h`}>
      <div className="mb-5 flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-secondary/70 hairline" aria-hidden="true">
          <CalendarClock className="h-5 w-5" />
        </span>
        <div>
          <h2 id={`${id}-h`} className="text-2xl font-semibold tracking-tight">Queue slots</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            The times you post each week. In Create, Next queue slot picks the first one that is free.{data ? ` Times are in ${tzShort(data.timezone)}.` : ""}
          </p>
        </div>
      </div>

      {failed ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-muted-foreground">Couldn&apos;t load your slots. Check your connection and try again.</p>
          <Button variant="outline" size="sm" onClick={() => load(picked.current)}>Try again</Button>
        </div>
      ) : !data ? (
        <div className="skeleton h-24 rounded-2xl" aria-hidden="true" />
      ) : (
        <>
          {data.workspaces.length > 0 && (
            <div className="mb-5 max-w-xs">
              <Label htmlFor={`${id}-ws`}>Queue for</Label>
              <select id={`${id}-ws`} value={data.workspace ?? ""} disabled={busy} onChange={(e) => pick(e.target.value)} className="h-12 w-full rounded-2xl bg-secondary/60 px-4 text-base text-foreground hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60">
                <option value="">All workspaces</option>
                {data.workspaces.map((w) => (
                  <option key={w.key} value={w.key}>{w.name}</option>
                ))}
              </select>
            </div>
          )}
          {data.workspace && (
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <p className="text-sm text-muted-foreground">{data.inherited ? "Uses the studio's times." : "Has its own times."}</p>
              {!data.inherited && data.canEdit && (
                <Button variant="outline" size="sm" onClick={backToStudio} disabled={busy}>Use studio times</Button>
              )}
            </div>
          )}
          {data.canEdit ? (
            <form onSubmit={add} className="flex flex-wrap items-end gap-3">
              <div className="min-w-[160px] flex-1 sm:flex-none">
                <Label htmlFor={`${id}-day`}>Day</Label>
                <select id={`${id}-day`} value={day} onChange={(e) => setDay(Number(e.target.value))} className="h-12 w-full rounded-2xl bg-secondary/60 px-4 text-base text-foreground hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
                  {WEEK_ORDER.map((d) => (
                    <option key={d} value={d}>{WEEKDAYS[d]}</option>
                  ))}
                </select>
              </div>
              <div className="min-w-[140px] flex-1 sm:flex-none">
                <Label htmlFor={`${id}-time`}>Time</Label>
                <Input id={`${id}-time`} type="time" step={SLOT_STEP_MIN * 60} value={time} onChange={(e) => setTime(e.target.value)} required />
              </div>
              <Button type="submit" variant="lime" disabled={busy || full || !time}>
                <Plus className="h-4 w-4" aria-hidden="true" /> Add slot
              </Button>
            </form>
          ) : (
            <p className="text-sm text-muted-foreground">Only the owner or a manager can change these.</p>
          )}
          {error && <p role="alert" className="mt-3 text-sm text-[hsl(0_72%_42%)] dark:text-destructive">{error}</p>}
          {full && data.canEdit && <p className="mt-3 text-[13px] text-muted-foreground">That&apos;s the most you can keep ({MAX_SLOTS}). Remove one to add another.</p>}

          {days.length === 0 ? (
            <p className="mt-5 text-sm text-muted-foreground">No slots yet.</p>
          ) : (
            <ul className="mt-5 flex flex-col gap-3" aria-label="Your queue slots">
              {days.map((g) => (
                <li key={g.d} className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <span className="w-28 shrink-0 text-sm font-medium">{WEEKDAYS[g.d]}</span>
                  <ul className="flex flex-wrap gap-2">
                    {g.slots.map((s) => (
                      <li key={s.time} className="inline-flex h-11 items-center gap-1 rounded-full bg-secondary/60 pl-4 text-sm tabular-nums hairline">
                        {timeLabel(s.time)}
                        {data.canEdit && (
                          <button type="button" onClick={() => remove(s)} disabled={busy} aria-label={`Remove ${slotLabel(s)}`} className="grid h-11 w-11 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50">
                            <X className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
