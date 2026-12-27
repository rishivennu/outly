"use client";
import Link from "next/link";
import { CalendarDays, ListChecks, Undo2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { SMALL_BTN } from "./bits";
import { TONE_DOT } from "./agent-core";
import { captionActions, captionHeadline, captionRows, type CaptionCard } from "./task-card-core";

/** R1595: what a caption run looked at and did, six numbers that are always there, with View captions, Open Calendar and Undo. */
export function CaptionSummary({ card, busy, viewing, controls, onView, onUndo }: { card: CaptionCard; busy: boolean; viewing: boolean; controls?: string; onView: () => void; onUndo: () => void }) {
  const actions = captionActions(card);
  return (
    <div className="mt-2" data-agent-caption-summary>
      <p className="text-[15px] font-semibold [overflow-wrap:anywhere]" role="status">{captionHeadline(card)}</p>
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {captionRows(card).map((r) => (
          <div key={r.key} className="min-w-0 rounded-2xl bg-secondary/40 px-3 py-2 hairline" data-agent-caption-count={r.key}>
            <dt className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <span aria-hidden className={cn("h-1.5 w-1.5 shrink-0 rounded-full", TONE_DOT[r.tone].replace(" motion-safe:animate-pulse", ""))} />
              <span className="min-w-0 truncate">{r.label}</span>
            </dt>
            <dd className="text-lg font-semibold tabular-nums">{r.value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {actions.map((a) =>
          a.id === "calendar" ? (
            <Link key={a.id} href={a.href!} className={SMALL_BTN}>
              <CalendarDays className="h-4 w-4" aria-hidden /> {a.label}
            </Link>
          ) : a.id === "view" ? (
            <button key={a.id} type="button" className={SMALL_BTN} aria-expanded={viewing} aria-controls={controls} onClick={onView}>
              <ListChecks className="h-4 w-4" aria-hidden /> {viewing ? "Hide captions" : a.label}
            </button>
          ) : (
            <button key={a.id} type="button" className={SMALL_BTN} disabled={busy} onClick={onUndo}>
              <Undo2 className="h-4 w-4" aria-hidden /> {a.label}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
