"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/shared/Sheet";
import { DateTimePicker, defaultSchedule } from "@/components/shared/DateTimePicker";
import { fmt, tzShort, useUser } from "@/components/shell/UserContext";
import { api, ApiError } from "@/lib/client/api";
import { scheduleBody, timeAction } from "@/lib/calendar/booking";
import { newIdempotencyKey } from "@/lib/posts/bulk-submit";
import { beginTurn } from "@/components/glass/turn";
import { RoomNotice } from "@/components/schedule/RoomConflict";
import { roomConflictOf, type RoomConflict } from "@/lib/schedule/preview-core";
import { announcePostsChanged } from "@/lib/client/posts-changed";
import type { PostView } from "@/lib/services";

type Issue = { code: string; message: string; platform?: string };
type Conflict = { postId: string; title: string; scheduledAt: string; platform: string };
type Check = { ok: boolean; issues: Issue[]; conflicts?: Conflict[]; room?: RoomConflict | null };
type MovePost = Pick<PostView, "id" | "title" | "hook" | "status" | "scheduledAt">;

const WHEN: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };

/** What the server said no to, in its own words (409 schedule_conflict, 422 platform_limit, anything else). */
export function moveError(e: unknown, verb = "move"): { message: string; conflicts: Conflict[] } {
  if (e instanceof ApiError) {
    const conflicts = e.code === "schedule_conflict" && Array.isArray(e.data?.conflicts) ? (e.data.conflicts as Conflict[]) : [];
    return { message: e.message, conflicts };
  }
  return { message: `Couldn't ${verb} it. Check your connection and try again.`, conflicts: [] };
}

/**
 * P2: pick a time, let the server check it (GET /api/posts/[id]/check), confirm with anything it found, then save.
 * Used by the calendar's Move (and drag and drop, which opens straight on the check) and by PostSheet's Reschedule.
 * R1499: for a draft, saving books it (the launch route, the same checks as Schedule in the composer), so it is
 * scheduled and goes out at that time. Saving only the time, which keeps it a draft, is the second choice, and the
 * only one for an editor, who can't book posts.
 * R1603: a booked post's move saves through POST /api/schedule/move (the Calendar's one move path: lock, limit and
 * gap, audit, an undo token for `onSaved`). `parts`: the other parts of a split item, which shift by the same time.
 */
export function MovePanel({ post, initial, onSaved, onCancel, checkFirst = false, parts }: { post: MovePost; initial: Date; onSaved: (p: PostView, undoToken?: string | null) => void; onCancel: () => void; checkFirst?: boolean; parts?: { id: string; at: string | null }[] }) {
  const { timezone: tz, workspace } = useUser();
  const action = timeAction(post.status, workspace?.role);
  const [when, setWhen] = useState(initial);
  const [step, setStep] = useState<"pick" | "confirm">("pick");
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ message: string; conflicts: Conflict[] } | null>(null);
  // R1589: the day is at the creator's posting limit (the check said so, or the save's 409 calendar_conflict).
  const [room, setRoom] = useState<RoomConflict | null>(null);

  const runCheck = async (at: Date) => {
    setFailed(null);
    setNote(null);
    setRoom(null);
    if (at.getTime() < Date.now() + 60_000) {
      setFailed({ message: "That time has already passed. Pick a later one.", conflicts: [] });
      setStep("pick");
      return;
    }
    setBusy(true);
    try {
      const c = await api<Check>(`/api/posts/${post.id}/check?at=${encodeURIComponent(at.toISOString())}`);
      setCheck(c);
      setRoom(c.room ?? null);
    } catch (e) {
      // Saving runs the same checks, so a check that could not run never blocks the move.
      setCheck(null);
      setNote(e instanceof ApiError && e.status < 500 && e.status !== 404 ? e.message : "Couldn't check this time first. Saving still runs every check.");
    } finally {
      setBusy(false);
      setStep("confirm");
    }
  };
  // A drop already picked the time: go straight to the check (once per panel).
  useEffect(() => {
    if (checkFirst) void runCheck(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** One key per time picked: a retry after a lost answer gets the first booking back instead of a second one. */
  const bookKey = useRef<{ at: number; key: string } | null>(null);
  const [saving, setSaving] = useState<"book" | "time" | null>(null);
  const [tried, setTried] = useState<"book" | "time">("book");
  /** `anyway`: the creator chose this day over their posting limit (allowConflicts). */
  const save = async (book: boolean, anyway = false) => {
    setBusy(true);
    setSaving(book ? "book" : "time");
    setTried(book ? "book" : "time");
    setFailed(null);
    setRoom(null);
    try {
      if (book) {
        // R1503: a booking that goes through closes behind the Sweep (Liquid Glass only).
        const turn = beginTurn();
        if (bookKey.current?.at !== +when) bookKey.current = { at: +when, key: newIdempotencyKey() };
        const r = await api<{ post: PostView }>(`/api/posts/${post.id}/launch`, { method: "POST", json: { ...scheduleBody(when), ...(anyway ? { allowConflicts: true } : {}) }, headers: { "idempotency-key": bookKey.current.key } });
        bookKey.current = null;
        await turn(() => onSaved(r.post));
      } else if (action === "move" && post.scheduledAt) {
        const delta = +when - +new Date(post.scheduledAt);
        const others = (parts ?? []).filter((x) => x.id !== post.id && x.at).map((x) => ({ postId: x.id, scheduledAt: new Date(+new Date(x.at!) + delta).toISOString() }));
        const moves = [{ postId: post.id, scheduledAt: when.toISOString() }, ...others];
        // "Anyway": the days this move would break the limit on, asked for first, are the ones confirmed.
        const days = anyway ? ((await api<{ unconfirmed?: string[] }>("/api/schedule/move", { method: "POST", json: { moves, dryRun: true } })).unconfirmed ?? []) : [];
        const r = await api<{ token: string | null }>("/api/schedule/move", { method: "POST", json: { moves, ...(days.length ? { confirmedDays: days } : {}) } });
        announcePostsChanged();
        const fresh = await api<{ post: PostView }>(`/api/posts/${post.id}`);
        onSaved(fresh.post, r.token);
      } else {
        const r = await api<{ post: PostView }>(`/api/posts/${post.id}`, { method: "PATCH", json: { scheduledAt: when.toISOString(), ...(anyway ? { allowConflicts: true } : {}) } });
        onSaved(r.post);
      }
    } catch (e) {
      // R1589: the day filled up since the check (another tab, the Agent): the same choice as the check's.
      const full = roomConflictOf(e) ?? (e instanceof ApiError && e.status === 409 && e.code === "calendar_conflict" ? { message: e.message, next: null, limit: null } : null);
      if (full) {
        bookKey.current = null;
        setRoom(full);
        return;
      }
      setFailed(moveError(e, book ? "schedule" : action === "move" ? "move" : "save"));
    } finally {
      setBusy(false);
      setSaving(null);
    }
  };

  const blocking = !!check && check.issues.length > 0;
  const conflicts = failed?.conflicts.length ? failed.conflicts : (check?.conflicts ?? []);

  return (
    <div className="space-y-5">
      {step === "pick" ? (
        <>
          <DateTimePicker value={when} onChange={setWhen} tz={tz} />
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onCancel}>
              Back
            </Button>
            <Button variant="lime" className="flex-1" onClick={() => runCheck(when)} disabled={busy}>
              <CalendarClock className="h-4 w-4" aria-hidden="true" /> {busy ? "Checking…" : "Check this time"}
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="rounded-2xl bg-secondary/50 p-4 hairline">
            <p className="text-sm text-muted-foreground">{post.scheduledAt ? `From ${fmt(post.scheduledAt, tz, WHEN)}` : "No time yet"}</p>
            <p className="mt-1 text-base font-semibold tabular-nums">
              To {fmt(when, tz, WHEN)} <span className="text-sm font-medium text-muted-foreground">{tzShort(tz)}</span>
            </p>
            {action === "save_time" && <p className="mt-2 text-xs text-muted-foreground">Editors can&rsquo;t book posts, so this saves the time with the draft. The owner or a manager schedules it.</p>}
          </div>
          {busy && !check && !note && <p className="text-sm text-muted-foreground" aria-live="polite">Checking the time with your other posts and each platform&rsquo;s rules…</p>}
          {check?.ok && !failed && !room && <p className="text-sm text-muted-foreground">No clashes and nothing against the platform rules.</p>}
          {note && <p className="text-sm text-muted-foreground">{note}</p>}
          {room && !blocking && (
            <RoomNotice
              room={room}
              tz={tz}
              busy={busy}
              onNext={(d) => {
                setWhen(d);
                void runCheck(d);
              }}
              onAnyway={() => void save(action === "schedule", true)}
              anywayLabel={action === "schedule" ? "Schedule anyway" : action === "move" ? "Move it anyway" : "Save this time anyway"}
            />
          )}
          {(blocking || failed) && (
            <div role="alert" className="space-y-2 rounded-2xl bg-warning/10 p-4 text-sm hairline">
              <p className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" /> {failed ? (action === "move" ? "It wasn't moved" : action === "schedule" && tried === "book" ? "It wasn't scheduled" : "The time wasn't saved") : "This time won't work"}
              </p>
              <ul className="space-y-1 text-foreground">
                {failed ? <li>{failed.message}</li> : check!.issues.map((i, n) => <li key={n}>{i.message}</li>)}
              </ul>
              {conflicts.length > 0 && (
                <ul className="space-y-1 text-muted-foreground" aria-label="Already booked near this time">
                  {conflicts.map((c) => (
                    <li key={`${c.postId}-${c.platform}`} className="tabular-nums">
                      {c.title || "Untitled"}: {fmt(c.scheduledAt, tz, { hour: "numeric", minute: "2-digit" })}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="grid grid-cols-1 gap-2">
            {!room && (
              <Button variant="lime" onClick={() => save(action === "schedule")} disabled={busy || blocking}>
                {action === "schedule" ? (saving === "book" ? "Scheduling…" : "Schedule it") : saving === "time" ? "Saving…" : action === "move" ? "Move it" : "Save this time"}
              </Button>
            )}
            <Button variant="subtle" onClick={() => setStep("pick")} disabled={busy}>
              Change the time
            </Button>
            {action === "schedule" && (
              <Button variant="ghost" onClick={() => save(false)} disabled={busy || blocking}>
                {saving === "time" ? "Saving…" : "Only save the time (stays a draft)"}
              </Button>
            )}
            <Button variant="ghost" onClick={onCancel} disabled={busy}>
              {post.status === "draft" ? "Cancel" : "Keep it where it is"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** The calendar's own Move sheet. `at` set: a drop, so it opens on the check for that time. */
export function MoveDialog({ post, at, onClose, onMoved, parts }: { post: MovePost | null; at: Date | null; onClose: () => void; onMoved: (p: PostView, undoToken?: string | null) => void; parts?: { id: string; at: string | null }[] }) {
  const { timezone: tz, workspace } = useUser();
  const verb = post && timeAction(post.status, workspace?.role) === "schedule" ? "Schedule" : "Move";
  const id = post?.id;
  const booked = post?.scheduledAt;
  const start = useMemo(() => (id ? (at ?? (booked ? new Date(booked) : defaultSchedule(tz))) : null), [id, at, booked, tz]);
  return (
    <Sheet open={!!post} onOpenChange={(o) => !o && onClose()} title={post ? `${verb} \u201c${post.title ?? post.hook?.split("\n")[0] ?? "Untitled"}\u201d` : ""} description={`Times are in ${tzShort(tz)}.`}>
      {post && start && <MovePanel key={`${post.id}:${+start}`} post={post} initial={start} checkFirst={!!at} onSaved={onMoved} onCancel={onClose} parts={parts} />}
    </Sheet>
  );
}
