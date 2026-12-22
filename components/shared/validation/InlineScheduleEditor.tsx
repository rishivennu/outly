"use client";
import { useState } from "react";
import { CalendarClock, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DateTimePicker } from "@/components/shared/DateTimePicker";
import { fmt, tzShort } from "@/components/shell/UserContext";

/**
 * R1571: a booking time fixed from the popup. It shows the time picked, in the profile's time zone, and what is wrong
 * with it; a new time is picked here and checked before it is kept. The time is never moved by itself: only the
 * person's own pick, saved with Use this time, changes it (and the server's dry run then checks it again).
 */
export function InlineScheduleEditor({ value, tz, problem, onSave, onSendNow, destination, check }: {
  value: Date;
  tz: string;
  /** What is wrong with the time now, in words (past, a clash, a platform rule). */
  problem: string | null;
  onSave: (d: Date) => void;
  /** Offers sending now instead, as the person's own choice. */
  onSendNow?: () => void;
  /** Where it is going, for the line under the time ("Instagram and X"). */
  destination?: string | null;
  /** The local rule (a minute ahead at least); the server's dry run runs after it is kept. */
  check: (d: Date) => string | null;
}) {
  const [draft, setDraft] = useState<Date>(value);
  const [open, setOpen] = useState(false);
  const local = check(draft);
  const changed = draft.getTime() !== value.getTime();
  return (
    <div className="grid grid-cols-1 gap-3">
      <div className="flex items-center gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-secondary hairline" aria-hidden="true">
          <CalendarClock className="h-5 w-5 text-muted-foreground" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">
            {fmt(value, tz, { weekday: "short", month: "short", day: "numeric" })}, {fmt(value, tz, { hour: "numeric", minute: "2-digit" })} <span className="font-normal text-muted-foreground">{tzShort(tz)}</span>
          </p>
          {destination && <p className="truncate text-xs text-muted-foreground">{destination}</p>}
        </div>
      </div>
      {problem && <p className="text-[13px] leading-snug text-[hsl(0_72%_38%)] dark:text-destructive">Fix: {problem}</p>}
      {open ? (
        <div className="rounded-2xl bg-background/60 p-2 hairline">
          <DateTimePicker value={draft} onChange={setDraft} tz={tz} />
          {changed && local && <p className="mt-2 px-1 text-xs text-[hsl(0_72%_38%)] dark:text-destructive">{local}</p>}
          <div className="mt-2 flex flex-wrap gap-2 px-1 pb-1">
            <Button variant="primary" size="sm" className="min-h-11" disabled={!changed || !!local} onClick={() => (onSave(draft), setOpen(false))}>
              Use this time
            </Button>
            <Button variant="ghost" size="sm" className="min-h-11" onClick={() => (setDraft(value), setOpen(false))}>
              Keep the old time
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" className="min-h-11" onClick={() => setOpen(true)}>
            <CalendarClock className="h-4 w-4" aria-hidden="true" /> Pick a new time
          </Button>
          {onSendNow && (
            <Button variant="ghost" size="sm" className="min-h-11" onClick={onSendNow}>
              <Send className="h-4 w-4" aria-hidden="true" /> Send it now instead
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
