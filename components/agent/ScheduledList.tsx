"use client";
import { useState } from "react";
import Link from "next/link";
import { CalendarDays, Pencil } from "lucide-react";
import { ApiError } from "@/lib/client/api";
import { PLATFORMS, type Platform } from "@/lib/domain";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { cn } from "@/lib/utils";
import { agentApi, errText, SectionTitle, SMALL_BTN, When } from "./bits";
import { platformName, TONE_DOT } from "./agent-core";
import { mergePage, restrictedLines, scheduledCountLabel, scheduledRow, showMoreLabel, type ScheduledCard, type ScheduledRowView } from "./task-card-core";

const isPlatform = (p: string): p is Platform => (PLATFORMS as readonly string[]).includes(p);

/** R1595: the scheduled posts the agent found, every destination its own row, paged with the service's own cursor. */
export function ScheduledList({ taskId, card, titleId, title }: { taskId: string; card: ScheduledCard; titleId: string; title?: string | null }) {
  const [shown, setShown] = useState<ScheduledCard>(card);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // R1595: the page route answers 404 for a task with no stored query or someone else's task: the button goes away.
  const [noMore, setNoMore] = useState(false);
  // A newer answer from the server (the task was read again) starts the list over.
  const [from, setFrom] = useState(card);
  if (from !== card) {
    setFrom(card);
    setShown(card);
  }
  const more = noMore ? null : showMoreLabel(shown);
  const rows = shown.rows.map((r) => scheduledRow(r, platformName));
  const notes = restrictedLines(shown);

  const loadMore = async () => {
    if (!shown.nextCursor) return;
    setLoading(true);
    setProblem(null);
    try {
      const r = await agentApi<{ page: ScheduledCard }>(`/api/agent/tasks/${encodeURIComponent(taskId)}/scheduled?cursor=${encodeURIComponent(shown.nextCursor)}`);
      setShown((s) => mergePage(s, r.page));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setNoMore(true);
      else setProblem(errText(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div data-agent-scheduled>
      <SectionTitle id={titleId} aside={<span className="text-[13px] tabular-nums text-muted-foreground">{scheduledCountLabel(shown)}</span>}>
        {title ?? shown.title ?? "Scheduled posts"}
      </SectionTitle>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No scheduled posts match this.</p>
      ) : (
        <ul className="grid grid-cols-1 divide-y divide-border/60" aria-label="Scheduled posts">
          {rows.map((r) => (
            <ScheduledRow key={r.key} r={r} />
          ))}
        </ul>
      )}
      {notes.length > 0 && (
        <div role="note" className="mt-3 grid gap-1 rounded-2xl bg-warning/10 px-3 py-2 text-[13px] text-warning-ink [overflow-wrap:anywhere]" data-agent-restricted-count>
          {notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      )}
      {problem && <p role="alert" className="mt-3 text-[13px] text-destructive">{problem}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {more && (
          <button type="button" className={SMALL_BTN} disabled={loading} aria-busy={loading} onClick={() => void loadMore()} data-agent-show-more>
            {loading ? "Loading…" : more}
          </button>
        )}
        <Link href="/calendar" className={SMALL_BTN}>
          <CalendarDays className="h-4 w-4" aria-hidden /> Open Calendar
        </Link>
      </div>
    </div>
  );
}

function ScheduledRow({ r }: { r: ScheduledRowView }) {
  return (
    <li className="flex min-w-0 items-center gap-3 py-2.5 text-[13px]" data-agent-scheduled-row={r.key}>
      {r.thumb ? <img src={r.thumb} alt="" loading="lazy" decoding="async" className="h-11 w-11 shrink-0 rounded-lg bg-secondary object-cover" /> : <span aria-hidden className="h-11 w-11 shrink-0 rounded-lg bg-secondary" />}
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate font-medium">{r.title}</span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground">
          <When at={r.at} long />
          <span aria-hidden>·</span>
          <span className="inline-flex min-w-0 items-center gap-1">
            {isPlatform(r.platform) && <PlatformGlyph platform={r.platform} className="h-4 w-4 shrink-0" />}
            <span className="truncate">
              {r.platformLabel} {r.account}
            </span>
          </span>
        </span>
        <span className="inline-flex items-center gap-1.5 text-[12px]">
          <span aria-hidden className={cn("h-1.5 w-1.5 shrink-0 rounded-full", TONE_DOT[r.caption.tone].replace(" motion-safe:animate-pulse", ""))} />
          <span className={r.caption.missing ? "font-medium text-warning-ink" : "text-muted-foreground"}>{r.caption.label}</span>
        </span>
      </div>
      <Link href={r.editHref} aria-label={r.editLabel} className={cn(SMALL_BTN, "shrink-0")}>
        <Pencil className="h-4 w-4" aria-hidden /> Edit
      </Link>
    </li>
  );
}
