"use client";
import { AlertTriangle, CalendarSearch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/shared/Sheet";
import { fmt, tzShort } from "@/components/shell/UserContext";
import type { RoomConflict } from "@/lib/schedule/preview-core";

const WHEN: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };

/**
 * R1589: one post on a day already at the creator's posting limit (Settings > Scheduling). Never a silent booking
 * over it: the next free day, or this day anyway once the creator says so. Existing posts stay where they are.
 */
export function RoomNotice({ room, tz, onNext, onAnyway, anywayLabel = "Schedule anyway", busy }: { room: RoomConflict; tz: string; onNext?: (at: Date) => void; onAnyway: () => void; anywayLabel?: string; busy?: boolean }) {
  return (
    <div role="alert" className="space-y-3 rounded-2xl bg-warning/10 p-4 text-sm hairline">
      <p className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span>{room.message}</span>
      </p>
      <div className="flex flex-wrap gap-2">
        {room.next && onNext && (
          <Button variant="lime" className="min-h-11 flex-1" onClick={() => onNext(new Date(room.next!))} disabled={busy}>
            <CalendarSearch className="h-4 w-4" aria-hidden /> Use {fmt(room.next, tz, WHEN)} {tzShort(tz)}
          </Button>
        )}
        <Button variant="subtle" className="min-h-11 flex-1" onClick={onAnyway} disabled={busy}>
          {anywayLabel}
        </Button>
      </div>
    </div>
  );
}

/** RoomNotice in its own dialog, for flows with no panel of their own to show it in (the composer's Schedule). */
export function RoomConflictDialog({ room, tz, onNext, onAnyway, onClose, busy }: { room: RoomConflict | null; tz: string; onNext: (at: Date) => void; onAnyway: () => void; onClose: () => void; busy?: boolean }) {
  return (
    <Sheet open={!!room} onOpenChange={(o) => !o && !busy && onClose()} side="center" title="That day is already at your limit" description="Posts already on your calendar stay where they are.">
      {room && <RoomNotice room={room} tz={tz} onNext={onNext} onAnyway={onAnyway} busy={busy} />}
      <Button variant="ghost" className="mt-3 min-h-11 w-full" onClick={onClose} disabled={busy}>
        Pick another time
      </Button>
    </Sheet>
  );
}
