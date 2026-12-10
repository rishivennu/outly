"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CalendarClock } from "lucide-react";
import { fmt } from "@/components/shell/UserContext";
import { api } from "@/lib/client/api";
import { LOOKAHEAD_DAYS } from "@/lib/slots";
import type { QueueBooking } from "@/lib/slots-server";
import { cn } from "@/lib/utils";

type Answer = { at: string | null; slots: number; timezone: string };

export const QUEUE_SETTINGS_HREF = "/settings?tab=schedule";
/** Launch refuses a time under a minute away, so a slot this close is never offered. */
export const MIN_OFFER_MS = 60_000;
/** A shown slot this close is asked for again, so the one offered is still bookable when it is pressed. */
export const REFRESH_BEFORE_MS = 2 * 60_000;
/** Coming back to the tab asks again, at most this often. */
const FOCUS_GAP_MS = 15_000;

/** True when a shown slot can still be offered at `now`. */
export const offerable = (at: string | null, now = Date.now()) => !at || new Date(at).getTime() - now >= MIN_OFFER_MS;

/** "Thu, Dec 10, 9:00 AM" in the studio's zone. */
export const slotWhen = (at: Date | string, tz: string) => `${fmt(at, tz, { weekday: "short", month: "short", day: "numeric" })}, ${fmt(at, tz, { hour: "numeric", minute: "2-digit" })}`;

/** R1431: the time being booked is still the slot this button handed over, so the save asks the server to queue it. */
export const pickedFromQueue = (picked: number | null, when: Date) => picked !== null && Math.abs(picked - when.getTime()) < 60_000;

/** R1431: the launch answer's `queue` when the slot shown was taken (moved) and the post went to `at`. */
export const queueMovedLine = (q: QueueBooking) => `That time was just taken. Queued for ${slotWhen(q.at, q.timezone)} instead.`;

/**
 * R1421: books the earliest free queue slot. Self-contained: it asks /api/queue/next and hands the time to onPick.
 * With no slots it links to where they are set up. `exclude` is the post being booked, so its own time stays free.
 * It asks again when the tab comes back into view and before the slot it shows gets too close to book.
 */
export function NextSlotButton({ onPick, value, exclude, className }: { onPick: (d: Date) => void; value?: Date; exclude?: string | null; className?: string }) {
  const [state, setState] = useState<Answer | "loading" | "error">("loading");
  const asked = useRef(0);
  const seq = useRef(0);

  const refresh = useCallback(() => {
    const mine = ++seq.current;
    asked.current = Date.now();
    api<Answer>(`/api/queue/next${exclude ? `?exclude=${encodeURIComponent(exclude)}` : ""}`)
      .then((r) => mine === seq.current && setState(r))
      .catch(() => mine === seq.current && setState((s) => (typeof s === "object" && offerable(s.at) ? s : "error")));
  }, [exclude]);

  useEffect(() => {
    setState("loading");
    refresh();
    return () => {
      seq.current++;
    };
  }, [refresh]);

  useEffect(() => {
    const back = () => {
      if (document.visibilityState === "visible" && Date.now() - asked.current > FOCUS_GAP_MS) refresh();
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [refresh]);

  const shown = typeof state === "object" ? state.at : null;
  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(refresh, Math.max(0, new Date(shown).getTime() - Date.now() - REFRESH_BEFORE_MS));
    return () => clearTimeout(t);
  }, [shown, refresh]);

  const box = cn("flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[13px] text-muted-foreground", className);
  const link = "inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring rounded";

  if (state === "loading" || (typeof state === "object" && !offerable(state.at)))
    return <div className={cn("skeleton h-11 w-48 rounded-full", className)} aria-hidden="true" />;
  if (state === "error")
    return (
      <p className={box} role="status">
        Couldn&apos;t check your queue slots.
        <button type="button" onClick={refresh} className={link}>Try again</button>
      </p>
    );
  if (!state.at)
    return (
      <p className={box}>
        {state.slots ? `Every queue slot in the next ${LOOKAHEAD_DAYS / 7} weeks is taken.` : "No queue slots yet."}
        <Link href={QUEUE_SETTINGS_HREF} className={link}>{state.slots ? "Add slots" : "Set up queue slots"}</Link>
      </p>
    );

  const at = new Date(state.at);
  const on = !!value && Math.abs(at.getTime() - value.getTime()) < 60_000;
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => (offerable(state.at) ? onPick(at) : refresh())}
      className={cn("inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold tabular-nums outline-none transition-[background-color,color] duration-200 focus-visible:ring-2 focus-visible:ring-ring hairline motion-reduce:transition-none", on ? "bg-foreground text-background" : "[@media(hover:hover)]:hover:bg-secondary/70", className)}
    >
      <CalendarClock className="h-4 w-4" aria-hidden="true" />
      Next queue slot
      <span className={cn("font-normal", on ? "text-background/80" : "text-muted-foreground")}>
        {slotWhen(at, state.timezone)}
      </span>
    </button>
  );
}
