"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CalendarCheck2, Check, Clock3, Loader2 } from "lucide-react";
import { api, ApiError } from "@/lib/client/api";
import { dayKey } from "@/lib/client/tz";
import { fmtHandle } from "@/lib/handle";
import { PLATFORM_META, PLATFORMS, type Platform } from "@/lib/domain";
import { supportsFormat } from "@/lib/formats";
import { BULK_ACCOUNTS_MAX } from "@/lib/posts/bulk";
import { firstTooSoon, joinAnd } from "@/lib/posts/csv";
import { bookingFailure, isBookingAnswer, keyForPayload, newIdempotencyKey } from "@/lib/posts/bulk-submit";
import { SERIES_BOOK_MAX, SERIES_HELD, bookedOrderProblem, inOrder, orderProblem, partProblem, seriesOrder, seriesTitle, seriesTotal, startAfter } from "@/lib/clipper/series-core";
import type { ClipView, JobView } from "@/lib/clipper/jobs";
import type { AccountView } from "@/components/create/types";
import { Button } from "@/components/ui/button";
import { DateTimePicker } from "@/components/shared/DateTimePicker";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { fmt, tzShort } from "@/components/shell/UserContext";
import { BatchPreview } from "@/components/schedule/BatchPreview";
import { AccountSchedule } from "@/components/schedule/AccountSchedule";
import { ScheduleConflictDialog, type ConflictChoice } from "@/components/schedule/ScheduleConflictDialog";
import { itemId, useBatchCalendar, type Placement, suggestedTimes } from "@/components/schedule/useBatchCalendar";
import { cn } from "@/lib/utils";
import { Switch } from "./SetupFlow";

/**
 * R1590: a Clipper series (or the clips picked) onto the calendar in one go. The times come from the whole calendar
 * at the creator's rhythm (the same planner as every batch), a series starts the day after its last booked part and
 * keeps Part 01 first, and "Part 1 of 10" goes in front of each caption only when switched on. Booking goes through
 * POST /api/clipper/jobs/[id]/schedule, which checks the order and the calendar again inside the workspace lock.
 * A series longer than one booking (30 posts) is booked 30 parts at a time, each batch after the one before.
 */

type Booked = {
  posts: { id: string; status: string; title?: string | null; scheduledAt?: string | null }[];
  failed: { index: number; postId: string; message: string }[];
  parts: { clipId: string; seq: number | null; at: string; linked: boolean }[];
};
type Times = Record<string, { at: string | null; pinned: boolean }>;

export function SeriesScheduler({
  open,
  onOpenChange,
  job,
  clips,
  pick,
  accounts,
  tz,
  noX,
  onBooked,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  job: JobView;
  /** Every clip of the job, for the part numbers and the parts already booked. */
  clips: readonly ClipView[];
  /** The clips picked on the review screen; null = the whole series. */
  pick: readonly string[] | null;
  accounts: AccountView[];
  tz: string;
  noX: string | null;
  onBooked: () => Promise<unknown>;
}) {
  const toast = useToast();
  const series = job.settings.mode !== "ai";
  const noun = series ? (job.settings.mode === "manual" ? "clip" : "part") : "clip";
  const total = seriesTotal(clips);
  const titleOf = (c: Pick<ClipView, "seq" | "title">) => seriesTitle(c, total);

  /* ---------- the parts this booking takes ---------- */
  const chosen = useMemo(() => seriesOrder(clips.filter((c) => c.status !== "discarded" && (pick ? pick.includes(c.id) : c.seq !== null))), [clips, pick]);
  const ready = useMemo(() => chosen.filter((c) => !partProblem(c)), [chosen]);
  const booked = chosen.filter((c) => !!c.post).length;
  const unmade = chosen.length - ready.length - booked;
  const batch = useMemo(() => ready.slice(0, SERIES_BOOK_MAX), [ready]);
  const later = ready.length - batch.length;
  const batchKey = batch.map((c) => c.id).join(",");

  /* ---------- where they go (video places only), as the bulk planner picks them ---------- */
  const live = useMemo(() => accounts.filter((a) => a.status === "connected" && supportsFormat(a.platform, "video") && !(noX && a.platform === "x")), [accounts, noX]);
  const connected = useMemo(() => PLATFORMS.filter((p) => live.some((a) => a.platform === p)), [live]);
  const multi = useMemo(() => connected.some((p) => live.filter((a) => a.platform === p).length > 1), [connected, live]);
  const [chosenPlaces, setChosenPlaces] = useState<Platform[]>(() => connected);
  const [acctIds, setAcctIds] = useState<string[]>(() => connected.map((p) => live.find((a) => a.platform === p)!.id));
  const platforms = multi ? PLATFORMS.filter((p) => acctIds.some((id) => live.find((a) => a.id === id)?.platform === p)) : chosenPlaces;
  const sendIds = multi ? acctIds : live.filter((a) => chosenPlaces.includes(a.platform)).map((a) => a.id);
  const toggleAcct = (id: string) => setAcctIds((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : xs.length >= BULK_ACCOUNTS_MAX ? xs : live.filter((a) => a.id === id || xs.includes(a.id)).map((a) => a.id)));
  const togglePlace = (p: Platform) => setChosenPlaces((ps) => (ps.includes(p) ? ps.filter((x) => x !== p) : PLATFORMS.filter((x) => x === p || ps.includes(x))));
  const placesText = multi ? `${acctIds.length} account${acctIds.length === 1 ? "" : "s"}` : joinAnd(platforms.map((p) => PLATFORM_META[p].name));

  /* ---------- the times, found on the whole calendar ---------- */
  const [times, setTimes] = useState<Times>({});
  const [tag, setTag] = useState(series);
  const [editing, setEditing] = useState<string | null>(null);
  const respace = () => setTimes((t) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, { ...v, pinned: false }])));
  const cal = useBatchCalendar({ platforms, accountIds: sendIds, items: batch.map((c) => ({ title: titleOf(c), at: times[c.id]?.at ?? null, pinned: !!times[c.id]?.pinned })), format: "video", onReplan: respace, enabled: open && batch.length > 0 });
  const plan = cal.plan;
  // A new batch (the next 30, or after a booking) starts the day after the series' last booked part.
  const startedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!open || startedFor.current === batchKey) return;
    startedFor.current = batchKey;
    setTimes({});
    setEditing(null);
    const s = series ? startAfter(clips, tz) : "";
    cal.setStart(s && s > dayKey(new Date(), tz) ? s : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, batchKey]);
  useEffect(() => {
    if (!open) startedFor.current = null;
  }, [open]);
  // The found times, earliest first, go to the parts in watching order; a time picked by hand stays.
  useEffect(() => {
    if (!plan) return;
    setTimes((t) => {
      const pinnedAt = new Set(batch.filter((c) => t[c.id]?.pinned && t[c.id]?.at).map((c) => t[c.id]!.at));
      const free = inOrder(suggestedTimes(plan).filter((s) => !pinnedAt.has(s)), batch.length);
      let i = 0;
      return Object.fromEntries(batch.map((c) => [c.id, t[c.id]?.pinned ? t[c.id]! : { at: free[i++] ?? t[c.id]?.at ?? null, pinned: false }]));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan]);

  /* ---------- booking ---------- */
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsure, setUnsure] = useState<string | null>(null);
  const [done, setDone] = useState<Booked | null>(null);
  const inFlight = useRef(false);
  const lastKey = useRef<{ fingerprint: string; key: string } | null>(null);
  useEffect(() => {
    if (!open) {
      setDone(null);
      setError(null);
      setUnsure(null);
    }
  }, [open]);

  const at = (c: ClipView) => times[c.id]?.at ?? null;
  // The parts of this series already on the calendar: the new ones fit between them in part order (the server checks too).
  const held = useMemo(() => clips.filter((c) => c.seq !== null && c.post && SERIES_HELD.has(c.post.status) && c.post.scheduledAt && !batchKey.split(",").includes(c.id)).map((c) => ({ seq: c.seq, title: seriesTitle(c, total), at: c.post!.scheduledAt })), [clips, batchKey, total]);
  const orderOf = (ts: readonly (string | null)[]) => orderProblem(batch.map((c) => ({ seq: c.seq, title: titleOf(c) })), ts) ?? bookedOrderProblem(batch.map((c, i) => ({ seq: c.seq, title: titleOf(c), at: ts[i] ?? null })), held);
  const orderWhy = series ? orderOf(batch.map(at)) : null;
  const why = !batch.length
    ? chosen.length
      ? `${booked ? `${booked} already ${booked === 1 ? "has a post" : "have posts"}` : ""}${booked && unmade ? " and " : ""}${unmade ? `${unmade} ${unmade === 1 ? "isn't" : "aren't"} made yet` : ""}. Nothing is left to schedule here.`
      : `Pick the ${noun}s to schedule first.`
    : !connected.length
      ? "Connect a place that takes videos first."
      : !platforms.length
        ? "Pick at least one place to send them."
        : batch.some((c) => !at(c))
          ? "Finding times…"
          : orderWhy;
  const canBook = !why && !busy && !done;

  const book = async (placed?: Placement) => {
    if (inFlight.current) return;
    const atOf = (i: number) => placed?.times?.[itemId(i)] ?? at(batch[i]!);
    if (cal.needsChoice(placed)) return;
    const ts = batch.map((_, i) => atOf(i));
    if (series) {
      const o = orderOf(ts);
      if (o) return setError(o);
    }
    const late = firstTooSoon(ts, Date.now());
    if (late >= 0) return setError(`The time for ${titleOf(batch[late]!)} has passed or is under a minute away. Pick a new time for it, then schedule.`);
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const payload = { clipIds: batch.map((c) => c.id), times: ts as string[], platforms, accountIds: sendIds, seriesTag: series && tag, schedule: cal.placement(placed) };
    const idem = (lastKey.current = keyForPayload(lastKey.current, JSON.stringify(payload), newIdempotencyKey));
    try {
      const r = await api<unknown>(`/api/clipper/jobs/${encodeURIComponent(job.id)}/schedule`, { method: "POST", json: payload, headers: { "idempotency-key": idem.key } });
      if (!isBookingAnswer(r)) throw new Error("unreadable answer");
      const b = r as unknown as Booked;
      lastKey.current = null;
      setDone(b);
      if (!b.failed.length) toast(`${b.parts.length} ${noun}${b.parts.length === 1 ? "" : "s"} scheduled.`);
      await onBooked().catch(() => {});
    } catch (e) {
      // The calendar changed since the preview, or a day wasn't confirmed: nothing was written. The one dialog again.
      if (await cal.refused(e, Object.fromEntries(ts.map((t, i) => [itemId(i), t ?? ""])))) {
        lastKey.current = null;
        return;
      }
      if (bookingFailure(e) === "refused") setError((e as ApiError).message);
      else setUnsure(e instanceof ApiError && e.status >= 500 && e.message !== "Something got in the way." ? e.message : "We lost touch with Outlly before it answered.");
      // Read the parts again either way (R1590 review #3): one booked in that lost answer, or linked by the refusal,
      // shows its post, so it can't be picked and sent a second time.
      await onBooked().catch(() => {});
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const when = (iso: string) => fmt(iso, tz, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const heading = series ? (pick ? `Schedule ${batch.length || chosen.length} picked ${noun}${(batch.length || chosen.length) === 1 ? "" : "s"}` : `Schedule the series`) : `Schedule ${batch.length || chosen.length} clip${(batch.length || chosen.length) === 1 ? "" : "s"}`;

  const footer = done ? (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button asChild variant="outline">
        <Link href="/calendar">See them on the Calendar</Link>
      </Button>
      {ready.length > 0 ? (
        <Button type="button" variant="lime" onClick={() => setDone(null)}>
          <CalendarCheck2 className="h-4 w-4" aria-hidden /> Schedule the next {Math.min(ready.length, SERIES_BOOK_MAX)}
        </Button>
      ) : (
        <Button type="button" variant="lime" onClick={() => onOpenChange(false)}>Done</Button>
      )}
    </div>
  ) : unsure ? (
    <div className="flex justify-end">
      <Button asChild variant="lime">
        <Link href="/calendar">Check the Calendar</Link>
      </Button>
    </div>
  ) : (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p id="series-status" tabIndex={-1} className="min-w-0 flex-1 text-[13px] text-muted-foreground outline-none" aria-live="polite">
        {busy ? `Scheduling ${batch.length} ${noun}${batch.length === 1 ? "" : "s"}…` : (why ?? `${batch.length} ${noun}${batch.length === 1 ? "" : "s"} to ${placesText}${later ? `. The other ${later} come next.` : "."}`)}
      </p>
      <Button type="button" variant="lime" onClick={() => void book()} disabled={!canBook} aria-busy={busy || undefined}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <CalendarCheck2 className="h-4 w-4" aria-hidden />}
        {busy ? "Scheduling…" : `Schedule ${batch.length > 1 ? `${batch.length} ` : ""}${noun}${batch.length === 1 ? "" : "s"}`}
      </Button>
    </div>
  );

  return (
    <Sheet open={open} onOpenChange={(o) => !busy && onOpenChange(o)} title={heading} description={`${tzShort(tz)} · ${series ? `Part 01 goes out first, each ${noun} after the one before it.` : "Each clip on its own day, at your rhythm."}`} footer={footer} className="lg:max-w-[640px]">
      <div data-lenis-prevent className="space-y-6">
        {done ? (
          <BookedList done={done} batchTitles={new Map(clips.map((c) => [c.id, titleOf(c)]))} when={when} noun={noun} />
        ) : unsure ? (
          <div role="alert" className="flex gap-2 rounded-2xl bg-secondary/60 p-4 text-[13px] hairline">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <p>{unsure} Some or all of these may already be scheduled. Check the Calendar before scheduling them again.</p>
          </div>
        ) : (
          <div inert={busy || undefined} className="space-y-6">
            {(booked > 0 || unmade > 0) && batch.length > 0 && (
              <p className="rounded-2xl bg-secondary/50 px-4 py-3 text-[13px] text-muted-foreground hairline" role="status">
                {[booked ? `${booked} already ${booked === 1 ? "has a post" : "have posts"}` : "", unmade ? `${unmade} ${unmade === 1 ? "isn't" : "aren't"} made yet` : ""].filter(Boolean).join(" and ")}, so {booked + unmade === 1 ? "it stays" : "they stay"} out of this booking.
              </p>
            )}
            <section aria-labelledby="series-where">
              <h3 id="series-where" className="text-[14px] font-semibold">Send them to</h3>
              {!connected.length ? (
                <div className="mt-2 rounded-2xl p-4 hairline">
                  <p className="text-[13px]">None of your connected accounts takes videos yet.</p>
                  <Button asChild variant="lime" size="sm" className="mt-3">
                    <Link href="/accounts">Connect an account</Link>
                  </Button>
                </div>
              ) : (
                <>
                  {multi && <p className="mt-1 text-[13px] text-muted-foreground">Each {noun} becomes one post per account, all at the same time.</p>}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {multi
                      ? live.map((a) => {
                          const on = acctIds.includes(a.id);
                          return (
                            <button key={a.id} type="button" aria-pressed={on} onClick={() => toggleAcct(a.id)} title={fmtHandle(a.username)} className={cn("inline-flex min-h-[44px] min-w-0 max-w-full items-center gap-2 rounded-full py-1.5 pl-1.5 pr-4 text-[13px] font-medium transition hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring", on ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}>
                              <PlatformOrb platform={a.platform} size={28} surface={on ? "inverse" : undefined} />
                              <span className="min-w-0 truncate">{fmtHandle(a.username)}</span>
                              <span className="sr-only"> on {PLATFORM_META[a.platform].name}</span>
                              {on && <Check className="h-4 w-4 shrink-0" aria-hidden />}
                            </button>
                          );
                        })
                      : connected.map((p) => {
                          const on = platforms.includes(p);
                          return (
                            <button key={p} type="button" aria-pressed={on} onClick={() => togglePlace(p)} className={cn("inline-flex min-h-[44px] items-center gap-2 rounded-full py-1.5 pl-1.5 pr-4 text-[13px] font-medium transition hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring", on ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}>
                              <PlatformOrb platform={p} size={28} surface={on ? "inverse" : undefined} />
                              {PLATFORM_META[p].name}
                              {on && <Check className="h-4 w-4" aria-hidden />}
                            </button>
                          );
                        })}
                  </div>
                </>
              )}
              <AccountSchedule className="mt-3" availability={cal.availability} tz={tz} />
            </section>

            {batch.length > 0 && connected.length > 0 && (
              <BatchPreview
                view={cal.view}
                loading={cal.checking}
                tz={tz}
                noun={noun}
                freq={cal.freq}
                onFreq={cal.setFreq}
                time={cal.clock}
                onTime={cal.setClock}
                start={cal.start}
                onStart={cal.setStart}
                places={placesText}
                titleOf={(id) => titleOf(batch[Number(id) - 1] ?? { seq: null, title: "" })}
                atOf={(id) => at(batch[Number(id) - 1]!) ?? null}
                pinned={cal.pinned}
                onRespace={respace}
                disabled={busy}
                availability={cal.availability}
                proposals={cal.proposals}
                stacked
                onMove={(id, iso) => {
                  const c = batch[Number(id) - 1];
                  if (c) setTimes((x) => ({ ...x, [c.id]: { at: iso, pinned: true } }));
                }}
              />
            )}

            {series && batch.length > 0 && (
              <Switch label={`Add "Part 1 of ${total}" to each caption`} line="Goes in front of each part's own caption. Nothing you wrote is replaced." on={tag} onChange={setTag} />
            )}

            {batch.length > 0 && (
              <section aria-labelledby="series-list">
                <h3 id="series-list" className="text-[14px] font-semibold">
                  {later ? `The first ${batch.length} of ${ready.length}` : `${batch.length} ${noun}${batch.length === 1 ? "" : "s"}`}, in order
                </h3>
                <ol className="mt-2 space-y-1.5">
                  {batch.map((c) => {
                    const t = at(c);
                    return (
                      <li key={c.id} className="rounded-2xl bg-secondary/40 px-3 py-2 hairline">
                        <div className="flex min-h-[44px] items-center gap-3">
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[14px] font-medium">{titleOf(c)}</span>
                            <span className="flex items-center gap-1 text-[12px] text-muted-foreground">
                              <Clock3 className="h-3 w-3" aria-hidden />
                              {t ? when(t) : "Finding a time…"}
                              {times[c.id]?.pinned && <span className="ml-1 font-medium text-foreground">· set by you</span>}
                            </span>
                          </span>
                          {t && (
                            <Button type="button" variant="ghost" size="sm" aria-expanded={editing === c.id} onClick={() => setEditing((e) => (e === c.id ? null : c.id))} aria-label={`Change the time of ${titleOf(c)}`}>
                              {editing === c.id ? "Close" : "Change"}
                            </Button>
                          )}
                        </div>
                        {editing === c.id && t && (
                          <div className="mt-2 border-t border-border/60 pt-3">
                            <DateTimePicker value={new Date(t)} tz={tz} peakHours={plan?.peakHours} onChange={(d) => setTimes((x) => ({ ...x, [c.id]: { at: d.toISOString(), pinned: true } }))} />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </section>
            )}

            {error && (
              <p role="alert" className="flex items-start gap-1.5 text-[13px] text-[hsl(0_72%_38%)] dark:text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <span>Nothing was scheduled. {error}</span>
              </p>
            )}
          </div>
        )}
      </div>
      <ScheduleConflictDialog
        open={!!cal.clash}
        onClose={cal.closeClash}
        tz={tz}
        noun={noun}
        items={batch.map((c, i) => ({ id: itemId(i), title: titleOf(c) }))}
        times={Object.fromEntries(batch.map((c, i) => [itemId(i), at(c) ?? ""]))}
        current={cal.clash?.current ?? null}
        changed={cal.clash?.changed ?? null}
        preview={cal.previewAsk}
        busy={busy}
        onConfirm={(choice: ConflictChoice) => {
          // A series keeps its order: the days found go to the parts earliest first.
          const picked = series && choice.policy === "find" ? inOrderTimes(choice.times, batch.length) : choice.times;
          setTimes((x) => ({ ...x, ...Object.fromEntries(batch.flatMap((c, i) => (picked[itemId(i)] ? [[c.id, { at: picked[itemId(i)]!, pinned: choice.policy !== "find" || !!x[c.id]?.pinned }]] : []))) }));
          cal.closeClash();
          void book({ policy: choice.policy, confirmedDays: choice.confirmedDays, holdId: choice.holdId, times: picked });
        }}
      />
    </Sheet>
  );
}

/** The found times re-dealt earliest first: item 1 (Part 01) gets the first one. */
function inOrderTimes(times: Record<string, string>, n: number): Record<string, string> {
  const sorted = inOrder(Object.values(times).filter(Boolean), n);
  return Object.fromEntries(sorted.map((t, i) => [itemId(i), t]));
}

function BookedList({ done, batchTitles, when, noun }: { done: Booked; batchTitles: Map<string, string>; when: (iso: string) => string; noun: string }) {
  const ok = done.parts.filter((p) => p.linked).length;
  return (
    <section aria-labelledby="series-done">
      <h3 id="series-done" className="text-[16px] font-semibold">
        {ok === done.parts.length ? `All ${ok} ${noun}${ok === 1 ? " is" : "s are"} scheduled.` : `${ok} of ${done.parts.length} ${noun}s scheduled.`}
      </h3>
      <ul className="mt-3 space-y-1.5">
        {done.parts.map((p, i) => {
          const fail = done.failed.find((f) => f.index === i);
          const good = p.linked && !fail;
          return (
            <li key={p.clipId} className="flex items-center gap-3 rounded-2xl p-3 hairline">
              <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-full", good ? "lime-bg" : "bg-destructive/15")} aria-hidden>
                {good ? <Check className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-medium">{batchTitles.get(p.clipId) ?? "Part"}</p>
                <p className="text-[12px] text-muted-foreground">{good ? when(p.at) : fail ? `Saved as a draft. ${fail.message} Open it from Content to finish it.` : "Booked, but not linked back to this part. Check the Calendar."}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
