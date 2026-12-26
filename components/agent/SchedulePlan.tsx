"use client";
import { useState } from "react";
import type { ScheduleSummary, ScheduleVerify } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { TONE_DOT } from "./agent-core";
import { SMALL_BTN } from "./bits";
import { ANY_DAY_CHOICE, FREQ_CHOICES, planRows, timeSay, verifyRows } from "./task-card-core";

/**
 * R1588: the parts of the task card that belong to a spread over days. The plan in a few lines (what was found, the
 * days over the rhythm now, what moves, the new dates, rhythm, time and timezone, accounts, what is held back), the
 * two pickers behind "Change time" and "Change frequency" (each says its choice in the chat, where the plan in play
 * is adjusted), and the calendar read back after the run.
 */
export function SchedulePlan({ s }: { s: ScheduleSummary }) {
  return (
    <dl className="mt-4 grid grid-cols-1 gap-x-4 gap-y-1.5 rounded-2xl bg-secondary/40 px-3 py-3 text-[13px] hairline sm:grid-cols-[auto_minmax(0,1fr)]" data-agent-schedule-plan>
      {planRows(s).map((r) => (
        <div key={r.key} className="contents">
          <dt className="text-muted-foreground">{r.label}</dt>
          <dd className="min-w-0 font-medium tabular-nums [overflow-wrap:anywhere]">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ScheduleVerified({ v, frequency }: { v: ScheduleVerify; frequency: string }) {
  return (
    <div className="mt-4" data-agent-schedule-verify>
      <h3 className="text-[13px] font-semibold">Checked on the calendar</h3>
      <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {verifyRows(v).map((r) => (
          <div key={r.key} className="min-w-0 rounded-2xl bg-secondary/40 px-3 py-2 hairline">
            <dt className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <span aria-hidden className={cn("h-1.5 w-1.5 shrink-0 rounded-full", TONE_DOT[r.tone].replace(" motion-safe:animate-pulse", ""))} />
              <span className="min-w-0 truncate">{r.label}</span>
            </dt>
            <dd className="text-lg font-semibold tabular-nums">{r.value}</dd>
          </div>
        ))}
      </dl>
      {v.remainingConflicts > 0 ? (
        <p className="mt-2 text-[13px] text-warning-ink">
          {v.remainingConflicts === 1 ? "1 day still goes" : `${v.remainingConflicts} days still go`} over {frequency || "the rhythm"} on these accounts. Ask the agent to spread them out again to fix {v.remainingConflicts === 1 ? "it" : "them"}.
        </p>
      ) : (
        <p className="mt-2 text-[13px] text-muted-foreground">No day goes over {frequency || "the rhythm"} on these accounts.</p>
      )}
      {v.lost > 0 && <p className="mt-1 text-[13px] text-warning-ink">{v.lost === 1 ? "1 post" : `${v.lost} posts`} from this change {v.lost === 1 ? "is" : "are"} no longer on the calendar.</p>}
      {v.duplicated > 0 && <p className="mt-1 text-[13px] text-warning-ink">{v.duplicated === 1 ? "1 new post uses" : `${v.duplicated} new posts use`} the same file as a moved one. The agent made no copies; check the Calendar.</p>}
    </div>
  );
}

export function ScheduleAdjust({ mode, disabled, onSay, frequency = "" }: { mode: "time" | "frequency"; disabled: boolean; onSay: (text: string) => void; frequency?: string }) {
  const [value, setValue] = useState("");
  const said = timeSay(value);
  if (mode === "time") {
    return (
      <div className="mt-3 flex flex-wrap items-end gap-2" data-agent-schedule-adjust="time">
        <label className="grid gap-1 text-[12px] text-muted-foreground">
          New time
          <input type="time" value={value} onChange={(e) => setValue(e.target.value)} className="min-h-11 rounded-xl bg-background px-3 text-[16px] text-foreground hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
        </label>
        <button type="button" className={SMALL_BTN} disabled={disabled || !said} onClick={() => said && onSay(said)}>
          Use this time
        </button>
      </div>
    );
  }
  return (
    <div role="group" aria-label="New frequency" className="mt-3 flex flex-wrap gap-2" data-agent-schedule-adjust="frequency">
      {[...FREQ_CHOICES, ...(/\b(?:weekdays|weekends) only\b/.test(frequency) ? [ANY_DAY_CHOICE] : [])].map((c) => (
        <button key={c.label} type="button" className={SMALL_BTN} disabled={disabled} onClick={() => onSay(c.say)}>
          {c.label}
        </button>
      ))}
    </div>
  );
}
