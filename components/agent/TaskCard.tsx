"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CalendarDays, Check, ListChecks, RotateCcw, ShieldCheck, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Sheet } from "@/components/shared/Sheet";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { SmartActionButton } from "@/components/shared/validation/SmartActionButton";
import { offerUpgrade } from "@/lib/client/api";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { announcePostsChanged } from "@/lib/client/posts-changed";
import { PLATFORMS, type Platform } from "@/lib/domain";
import type { AccountCapsView, ChangeLine, OperationView, PostLine, TaskView } from "@/lib/agent/views";
import { CAPTION_LANGUAGES, LANGUAGE_LABEL, languageSay, type CaptionLanguage } from "@/lib/agent/captions/caption-language-core";
import { cn } from "@/lib/utils";
import { agentApi, CARD, errText, SectionTitle, SMALL_BTN, StatusText, When } from "./bits";
import { platformName, TONE_DOT, unwrap } from "./agent-core";
import { outsideScope, phasesOf, resultLine, scopeName, type Phase } from "./chat-core";
import { approveMiss, approveView, blockedLine, canGrant, cardKind, cardsOf, resolutionView, type AccountChip, CHANGE_TABS, CHANGED_TEXT, changeStatus, clip, codeLabel, countRows, excerpt, fieldLabel, GRANT_LOCKED_TEXT, GRANT_OUTSIDE_TEXT, grantLabel, headerStatus, isPastRow, isRewrite, isTaskLive, isTaskMoving, isTimeField, missFor, missMoved, needsLine, noteParts, numbersLabel, isLocked, LOCKED_TEXT, pickedTime, pressedOn, PREVIEW_TABS, progressOf, reapproveText, restrictionReason, statusWord, stopText, TASK_MAX_MISSES, TASK_POLL_MS, undoLabel, writingOf, zoneLine, type ApproveMiss, type ChangeTab } from "./task-card-core";
import { SchedulePlan, ScheduleAdjust, ScheduleVerified } from "./SchedulePlan";
import { ScheduledList } from "./ScheduledList";
import { CaptionSummary } from "./CaptionSummary";
import { AccountActionChip } from "./AccountActionChip";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { AccessCard, AccessSheet, type AccessAnswer } from "./AccessCard";
import { CaptionReview } from "./CaptionReview";

type Answer = { task: TaskView };
/** R1574: a decision about posts whose requested time has passed. No postId = every such post in the change. */
type Decide = (d: { choice: "keep" | "next_day" | "at"; postId?: string; at?: string }) => Promise<boolean>;
const isPlatform = (p: string | null): p is Platform => !!p && (PLATFORMS as readonly string[]).includes(p);
const taskUrl = (id: string, tail = "") => `/api/agent/tasks/${encodeURIComponent(id)}${tail}`;
const CHIP = "inline-flex min-h-11 items-center rounded-full bg-secondary/60 px-4 text-sm font-medium hairline transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60";

function usePageVisible() {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    on();
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return visible;
}

const UNDO_BODY = "The posts go back to how they were before this change. A post you edited since then, or one that already went out, is left as it is.";

/**
 * R1565: the card under the agent's words for work on posts that already exist. One card per task, and it only ever
 * shows what the server answered: the quick answers to a question, the preview (nothing is written before Approve),
 * progress from the database's own counts, and the result with Undo. A list request shows the posts that were found.
 * R1569: a change with no stored operation (an Editor change, an auto-reply switched off) waits here for the same
 * Approve or Cancel, and the card then says what happened in the task's own words.
 */
export function TaskCard({ task, disabled, canDecide, onTask, onSay, onScope, picked = [], accounts = [], onGrant, onPicked }: { task: TaskView; disabled: boolean; canDecide: boolean; onTask: (t: TaskView) => void; onSay: (text: string) => void; onScope: () => void; picked?: AccountCapsView[]; accounts?: AccountCapsView[]; onGrant?: () => void; onPicked?: (ids: string[]) => void }) {
  const toast = useToast();
  const visible = usePageVisible();
  const [busy, setBusy] = useState<string | null>(null);
  const [misses, setMisses] = useState(0);
  const [showChanges, setShowChanges] = useState(false);
  const [askApprove, setAskApprove] = useState(false);
  const [askUndo, setAskUndo] = useState(false);
  const [perms, setPerms] = useState(false);
  const [only, setOnly] = useState<string[]>([]);
  // R1588: "Change time" / "Change frequency" on a spread plan open one small picker under the buttons.
  const [adjust, setAdjust] = useState<"time" | "frequency" | null>(null);
  // R1571: a refused Approve is answered on the card, by what it means, never by a toast that disappears.
  const [miss, setMiss] = useState<ApproveMiss | null>(null);
  const kind = cardKind(task);
  const op = task.operation;
  const on = pressedOn(task);
  const shown = missFor(miss, on);
  const moved = missMoved(miss, on);
  const live = isTaskMoving(task);
  // A retry publishes, so it is the owner's or a manager's to start: anyone else sees the card without the button.
  const locked = isLocked(task, canDecide);

  // While the change runs and the tab can be seen: ask the server, which carries the change on and answers its counts.
  useEffect(() => {
    if (!live || !visible || misses >= TASK_MAX_MISSES) return;
    let off = false;
    const t = setTimeout(async () => {
      try {
        const r = await agentApi<Answer>(taskUrl(task.id));
        if (off) return;
        setMisses(0);
        // Calendar, Content and Home read again once, when the change has finished.
        if (isTaskLive(task.status) && !isTaskLive(r.task.status)) announcePostsChanged();
        onTask(r.task);
      } catch {
        if (!off) setMisses((n) => n + 1);
      }
    }, TASK_POLL_MS);
    return () => {
      off = true;
      clearTimeout(t);
    };
    // `task` is a new object on every answer, so each answer schedules exactly one next read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task, live, visible, misses]);

  const act = async (name: string, tail: string, body: unknown = {}, done?: string): Promise<TaskView | null> => {
    setBusy(name);
    if (name === "approve") setMiss(null);
    try {
      const r = await agentApi<Answer>(taskUrl(task.id, tail), { method: "POST", json: body });
      onTask(r.task);
      if (done) toast(done, "ok");
      return r.task;
    } catch (e) {
      if (name === "approve") {
        // One more yes needed: the dialog opens. Anything else stays on the card next to the button (see approveView).
        const m = approveMiss(e, on);
        setMiss(m);
        if (m.kind === "confirm") setAskApprove(true);
      } else toast(errText(e), "error");
      // The card may be out of date (a newer preview, a change that already finished): show what the server has now.
      try {
        onTask((await agentApi<Answer>(taskUrl(task.id))).task);
      } catch {
        /* the card keeps what it had */
      }
      return null;
    } finally {
      setBusy(null);
    }
  };

  const answerAccess = async (a: AccessAnswer): Promise<boolean> => !!(await act(a.mode === "recheck" ? "recheck" : "grant", "/permissions", a));

  if (!kind) return null;
  const titleId = `agent-task-${task.id}`;
  const missId = `agent-task-miss-${task.id}`;
  const lockedLabel = shown?.kind === "plan" ? "See plans" : "Can't start";
  const unlock = () => {
    if (shown?.kind === "plan") offerUpgrade(shown.text, "agent");
    // R1571: a role lock has nothing to buy; pressing it takes you to the reason, read out where the button is.
    else document.getElementById(missId)?.focus();
  };
  const head = headerStatus(task, op, kind);
  const status = <StatusText tone={head.tone} label={head.label} />;

  // R1595: the router v2 parts (scheduled list, caption summary, account steps, diagnostics) when the server sent them.
  const v2 = cardsOf(task);
  const res = resolutionView(v2?.resolution, platformName);
  // Select Account adds it to this chat's pick (saved on the chat, as the control bar does), then asks again on it.
  const selectAccount = async (chip: AccountChip) => {
    const cid = task.conversationId;
    if (!cid) return;
    setBusy("select");
    try {
      const ids = [...new Set([...picked.map((a) => a.accountId), chip.accountId])];
      const r = await agentApi<unknown>(`/api/agent/conversations/${encodeURIComponent(cid)}`, { method: "PATCH", json: { accountIds: ids } });
      onPicked?.(unwrap<{ accountIds?: string[] | null }>(r, "conversation").accountIds ?? ids);
      const a = v2?.resolution ? [...v2.resolution.accounts, ...(v2.resolution.restricted ?? [])].find((x) => x.id === chip.accountId) : null;
      if (a) onSay(`On @${a.handle.replace(/^@/, "")}`);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setBusy(null);
    }
  };
  const accountsBlock =
    res.notes.length || res.chips.length || res.choices.length ? (
      <div className="mt-2 grid gap-2" data-agent-accounts>
        {res.notes.map((n) => (
          <p key={n} className="text-[13px] [overflow-wrap:anywhere]">{n}</p>
        ))}
        {res.choices.length > 0 && (
          <div role="group" aria-label="Which account" className="flex flex-wrap items-center gap-2">
            {res.choices.map((c) => (
              <button key={c.id} type="button" disabled={disabled} className={CHIP} onClick={() => onSay(c.say)}>{c.label}</button>
            ))}
          </div>
        )}
        {res.chips.length > 0 && (
          <ul className="grid grid-cols-1 gap-2" aria-label="Accounts that need a step">
            {res.chips.map((c) => (
              <AccountActionChip key={c.key} chip={c} disabled={disabled || busy !== null} onGrant={onGrant} onSelect={task.conversationId ? () => void selectAccount(c) : undefined} />
            ))}
          </ul>
        )}
      </div>
    ) : null;
  const diag = v2?.diagnostics ? <DiagnosticsPanel d={v2.diagnostics} /> : null;

  if (kind === "ask") {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-2 pl-11">
        {/* R1566: the question stays tied to what was asked first, however many answers ago that was. */}
        {task.objective && (
          <p className="text-[12px] text-muted-foreground [overflow-wrap:anywhere]">
            <span className="font-medium text-foreground">You asked: </span>
            {clip(task.objective, 160)}
          </p>
        )}
        <div role="group" aria-label="Quick answers" className="flex flex-wrap items-center gap-2">
          {task.replies.map((r) => (
            <button key={r} type="button" disabled={disabled} className={CHIP} onClick={() => onSay(r)}>{r}</button>
          ))}
          <button type="button" disabled={busy === "cancel"} className={cn(SMALL_BTN, "bg-transparent text-muted-foreground")} onClick={() => void act("cancel", "/cancel", {}, "Cancelled. Nothing was changed.")}>
            {busy === "cancel" ? "Cancelling…" : "Cancel"}
          </button>
        </div>
      </div>
    );
  }

  const asked = task.objective ? (
    <p className="text-[12px] text-muted-foreground [overflow-wrap:anywhere]">
      <span className="font-medium text-foreground">You asked: </span>
      {clip(task.objective, 160)}
    </p>
  ) : null;

  if (kind === "access" && task.access) {
    return <AccessCard task={task} need={task.access} accounts={accounts} canDecide={canDecide} busy={busy} status={status} asked={asked} onAnswer={answerAccess} onCancel={() => void act("cancel", "/cancel", {}, "Cancelled. Nothing was changed.")} />;
  }

  if (kind === "writing" && op) {
    const w = writingOf(op.counts);
    return (
      <section className={CARD} aria-labelledby={titleId} data-agent-writing>
        <SectionTitle id={titleId} aside={status}>{op.what}</SectionTitle>
        {asked}
        {w && (
          <div className="mt-4" aria-live="polite">
            <div role="progressbar" aria-label="Captions written" aria-valuemin={0} aria-valuemax={w.total} aria-valuenow={w.done} className="h-2 w-full overflow-hidden rounded-full bg-secondary">
              <div className="h-full rounded-full lime-bg motion-safe:transition-[width] motion-safe:duration-300" style={{ width: `${w.pct}%` }} />
            </div>
            <p className="mt-2 text-[13px] tabular-nums text-muted-foreground">{w.done} of {w.total} posts ready</p>
          </div>
        )}
        {misses >= TASK_MAX_MISSES && (
          <p className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-destructive" role="alert">
            Can't read the progress right now.
            <button type="button" className={SMALL_BTN} onClick={() => setMisses(0)}>Check again</button>
          </p>
        )}
        <div className="mt-4">
          <button type="button" className={SMALL_BTN} disabled={busy !== null} onClick={() => void act("cancel", "/cancel", {}, "Cancelled. Nothing was changed.")}>
            {busy === "cancel" ? "Cancelling…" : "Cancel"}
          </button>
        </div>
      </section>
    );
  }

  if (kind === "preview" && op && isRewrite(op)) {
    return (
      <>
        <CaptionReview
          task={task}
          op={op}
          busy={busy}
          locked={locked ? LOCKED_TEXT : null}
          lockedLabel={lockedLabel}
          status={status}
          asked={asked}
          miss={shown}
          missId={shown || moved ? missId : undefined}
          missLine={<MissLine id={missId} miss={shown} moved={moved} />}
          onLocked={unlock}
          onApprove={() => void act("approve", "/approve", { rev: op.rev })}
          onRetry={() => void act("retry", "/retry", {})}
          onCancel={() => void act("cancel", "/cancel", {}, "Cancelled. Nothing was changed.")}
          onAccess={task.access ? () => setPerms(true) : null}
          onTask={(t) => (setMiss(null), onTask(t))}
        />
        {task.access && <AccessSheet need={task.access} open={perms} busy={busy === "grant"} canDecide={canDecide} onOpenChange={setPerms} onAnswer={async (a) => { if (await answerAccess(a)) setPerms(false); }} />}
        {diag}
      </>
    );
  }

  if (kind === "confirm") {
    return (
      <section className={CARD} aria-labelledby={titleId}>
        <SectionTitle id={titleId} aside={status}>Confirm this change</SectionTitle>
        {asked}
        {task.note && <NoteText note={task.note} className="mt-2 text-sm" />}
        {locked && <p className="mt-3 text-[13px] text-muted-foreground">{LOCKED_TEXT}</p>}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {!locked && (
            <SmartActionButton
              size="sm"
              view={approveView({ busy: busy === "approve", pending: null, miss: shown })}
              labels={{ ready: "Approve", processing: "Working…", done: "Approved", locked: lockedLabel }}
              disabled={busy !== null && busy !== "approve"}
              describedBy={shown || moved ? missId : undefined}
              onRun={() => void act("approve", "/approve", {})}
              onLocked={unlock}
            />
          )}
          <button type="button" className={SMALL_BTN} disabled={busy !== null} onClick={() => void act("cancel", "/cancel", {}, "Cancelled. Nothing was changed.")}>
            {busy === "cancel" ? "Cancelling…" : "Cancel"}
          </button>
        </div>
        <MissLine id={missId} miss={shown} moved={moved} />
      </section>
    );
  }

  if (kind === "outcome" && task.outcome) {
    const failed = task.status === "failed";
    return (
      <section className={CARD} aria-labelledby={titleId}>
        <SectionTitle id={titleId} aside={status}>Result</SectionTitle>
        {asked}
        <div role={failed ? "alert" : "status"}>
          <NoteText note={task.outcome} className={cn("mt-2 text-sm", failed && "text-destructive")} />
        </div>
      </section>
    );
  }

  if (kind === "scheduled" && v2?.scheduled) {
    return (
      <section className={CARD} aria-labelledby={titleId}>
        {asked}
        {accountsBlock}
        <div className={asked || accountsBlock ? "mt-3" : undefined}>
          <ScheduledList taskId={task.id} card={v2.scheduled} titleId={titleId} title={v2.scheduled.title ?? task.list?.title ?? null} />
        </div>
        {task.note && <NoteText note={task.note} className="mt-3 text-[13px] text-muted-foreground" />}
        {diag}
      </section>
    );
  }

  if (kind === "captions" && v2?.captions) {
    const viewId = `agent-task-captions-${task.id}`;
    return (
      <section className={CARD} aria-labelledby={titleId}>
        <SectionTitle id={titleId} aside={status}>Captions</SectionTitle>
        {asked}
        {accountsBlock}
        <CaptionSummary card={v2.captions} busy={busy !== null} viewing={showChanges} controls={viewId} onView={() => setShowChanges((v) => !v)} onUndo={() => setAskUndo(true)} />
        {/* R1595: always in the page, so the View button's aria-controls points at a real element. */}
        <div id={viewId} hidden={!showChanges} className="mt-4">
          {showChanges && <Changes taskId={task.id} stamp={`${v2.captions.operationId ?? ""}:${v2.captions.generated}`} preview={false} busy={busy !== null} />}
        </div>
        {diag}
        <ConfirmDialog
          open={askUndo}
          onOpenChange={(o) => busy === null && setAskUndo(o)}
          title="Undo this change?"
          body={UNDO_BODY}
          confirmLabel="Undo"
          cancelLabel="Keep the change"
          tone="primary"
          busy={busy === "undo"}
          onConfirm={async () => {
            const next = await act("undo", "/undo", {});
            if (next) {
              const u = next.operation?.undo;
              toast(u ? (u.undone === 1 ? "1 change put back." : `${u.undone} changes put back.`) : "Put back.", "ok");
            }
            setAskUndo(false);
          }}
        />
      </section>
    );
  }

  if (kind === "accounts") {
    return (
      <section className={CARD} aria-labelledby={titleId}>
        <SectionTitle id={titleId} aside={status}>Accounts</SectionTitle>
        {asked}
        {accountsBlock}
        {task.note && <NoteText note={task.note} className="mt-3 text-[13px] text-muted-foreground" />}
        {diag}
      </section>
    );
  }

  if (kind === "list" && task.list) {
    return (
      <section className={CARD} aria-labelledby={titleId}>
        <SectionTitle id={titleId} aside={<span className="text-[13px] tabular-nums text-muted-foreground">{task.list.total === 1 ? "1 post" : `${task.list.total} posts`}</span>}>
          {task.list.title ?? task.scope ?? "Posts"}
        </SectionTitle>
        <ul className="grid grid-cols-1 divide-y divide-border/60">
          {task.list.lines.map((p) => (
            <PostRow key={p.id} p={p} />
          ))}
        </ul>
        {task.list.total > task.list.lines.length && <p className="mt-3 text-[12px] text-muted-foreground">Showing the first {task.list.lines.length} of {task.list.total}. Narrow it down (a platform, a week, a status) to see the rest.</p>}
        <div className="mt-4">
          <Link href="/calendar" className={SMALL_BTN}><CalendarDays className="h-4 w-4" aria-hidden /> Open Calendar</Link>
        </div>
      </section>
    );
  }

  if (!op) return task.error ? <p role="alert" className="pl-11 text-[13px] text-destructive">{task.error}</p> : null;

  const preview = kind === "preview";
  const bar = progressOf(op.counts);
  const postsWord = op.counts.pending === 1 ? "1 post" : `${op.counts.pending} posts`;
  const changesId = `agent-task-changes-${task.id}`;
  // R1572: a change that reaches accounts outside the ones picked in the composer says so before the yes.
  const outside = preview ? outsideScope(op, picked, accounts) : [];
  const phases = kind === "progress" ? phasesOf(task) : [];
  const done = kind === "result" ? resultLine(op) : null;
  // R1574: posts held back by access, and posts waiting for a decision about a time that has passed.
  const blocked = preview || kind === "result" ? blockedLine(op) : null;
  const deciding = preview ? needsLine(op.counts.needsInput) : null;
  const restricted = op.result?.restrictedAccounts ?? [];
  const grantable = canGrant(restricted, accounts);
  const decide: Decide | undefined = preview
    ? async (d) => !!(await act("decide", "/decide", d, d.choice === "keep" ? "Kept the original time." : "New time set. Approve to apply it."))
    : undefined;
  const approveAllowed = () => (op.risk === "high" ? setAskApprove(true) : void act("approve", "/approve", {}));
  // R1588: a spread over days has its own plan, its own words on the buttons, and the calendar read back after it ran.
  const spread = op.kind === "redistribute" && op.schedule ? op.schedule : null;
  // R1595: a finished caption run reads as its summary (six numbers, View captions, Open Calendar, Undo).
  const captionsDone = kind === "result" && v2?.captions ? { ...v2.captions, canUndo: v2.captions.canUndo && op.canUndo } : null;
  const say = (text: string) => {
    setAdjust(null);
    onSay(text);
  };

  return (
    <section className={CARD} aria-labelledby={titleId}>
      <SectionTitle id={titleId} aside={status}>
        {preview ? "Review this change" : kind === "result" ? "Result" : "Change in progress"}
      </SectionTitle>
      <p className="text-sm font-medium [overflow-wrap:anywhere]">{op.what}</p>
      <p className="mt-1 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{op.scope}</p>
      {preview && task.captionLanguage && <LanguageSwitch value={task.captionLanguage} disabled={disabled || busy !== null || locked} onPick={(l) => say(languageSay(l))} />}
      {done && <p className="mt-2 text-[15px] font-semibold" data-agent-result-line>{done}</p>}

      {(kind === "progress" || kind === "paused") && (
        <div className="mt-4" aria-live="polite">
          {bar ? (
            <>
              <div role="progressbar" aria-label="Changes done" aria-valuemin={0} aria-valuemax={bar.total} aria-valuenow={bar.done} className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                <div className="h-full rounded-full lime-bg motion-safe:transition-[width] motion-safe:duration-300" style={{ width: `${bar.pct}%` }} />
              </div>
              <p className="mt-2 text-[13px] tabular-nums text-muted-foreground">{bar.done} of {bar.total} changes done{task.status === "verifying" ? ", checking each one" : ""}</p>
            </>
          ) : null}
          {phases.length > 0 && <Phases phases={phases} />}
          {kind === "paused" && <p className="mt-2 text-[13px]">This change is waiting because the agent is paused or off. Turn the agent back on, then continue. Posts already changed stay changed.</p>}
          {live && misses >= TASK_MAX_MISSES && (
            <p className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-destructive" role="alert">
              Can't read the progress right now. The change keeps going on the server.
              <button type="button" className={SMALL_BTN} onClick={() => setMisses(0)}>Check again</button>
            </p>
          )}
        </div>
      )}

      {accountsBlock}
      {captionsDone && <CaptionSummary card={captionsDone} busy={busy !== null} viewing={showChanges} controls={changesId} onView={() => setShowChanges((v) => !v)} onUndo={() => (setOnly([]), setAskUndo(true))} />}
      {!captionsDone && <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {countRows(op.counts, preview ? "preview" : "result").map((r) => (
          <div key={r.key} className="min-w-0 rounded-2xl bg-secondary/40 px-3 py-2 hairline">
            <dt className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <span aria-hidden className={cn("h-1.5 w-1.5 shrink-0 rounded-full", TONE_DOT[r.tone].replace(" motion-safe:animate-pulse", ""))} />
              <span className="min-w-0 truncate">{r.label}</span>
            </dt>
            <dd className="text-lg font-semibold tabular-nums">{r.value}</dd>
          </div>
        ))}
      </dl>}

      {spread && (preview || kind === "progress") && <SchedulePlan s={spread} />}
      {spread && kind === "result" && op.verify && <ScheduleVerified v={op.verify} frequency={spread.frequency} />}

      {(op.platforms.length > 0 || op.accounts.length > 0) && (
        <div className="mt-3 grid grid-cols-1 gap-1 text-[13px]">
          {op.platforms.length > 0 && (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-muted-foreground">Platforms</span>
              {op.platforms.map((p) => (
                <span key={p} className="inline-flex items-center gap-1.5">
                  {isPlatform(p) && <PlatformGlyph platform={p} className="h-4 w-4 shrink-0" />}
                  {platformName(p)}
                </span>
              ))}
            </p>
          )}
          {op.accounts.length > 0 && (
            <p className="[overflow-wrap:anywhere]">
              <span className="text-muted-foreground">Accounts</span> {op.accounts.join(", ")}
            </p>
          )}
        </div>
      )}

      {blocked && (
        <div role="note" className="mt-3 rounded-2xl bg-warning/10 px-3 py-2 text-[13px] text-warning-ink [overflow-wrap:anywhere]" data-agent-blocked>
          <p>{blocked}</p>
          {preview && (restricted.length > 0 || !!task.access) && (
            <button type="button" className={cn(SMALL_BTN, "mt-2")} disabled={busy !== null} onClick={() => setPerms(true)}>
              <ShieldCheck className="h-4 w-4" aria-hidden /> Review permissions
            </button>
          )}
        </div>
      )}
      {deciding && (
        <div role="note" className="mt-3 rounded-2xl bg-warning/10 px-3 py-2 text-[13px] text-warning-ink [overflow-wrap:anywhere]" data-agent-needs-decision>
          <p>{deciding}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className={SMALL_BTN} disabled={busy !== null} onClick={() => void decide?.({ choice: "keep" })}>Keep original time</button>
            <button type="button" className={SMALL_BTN} disabled={busy !== null} onClick={() => void decide?.({ choice: "next_day" })}>Move to the next day</button>
            <button type="button" className={SMALL_BTN} aria-expanded={showChanges} aria-controls={changesId} onClick={() => setShowChanges(true)}>Choose a time</button>
          </div>
        </div>
      )}

      {outside.length > 0 && (
        <p role="note" className="mt-3 rounded-2xl bg-warning/10 px-3 py-2 text-[13px] text-warning-ink [overflow-wrap:anywhere]" data-agent-outside-scope>
          This also changes {outside.join(", ")}, outside the {picked.length === 1 ? "account" : "accounts"} you picked ({picked.map(scopeName).join(", ")}). Change the scope if that is not what you meant.
        </p>
      )}

      {op.truncated && <p className="mt-3 text-[13px] text-warning-ink">More posts matched than one change can take. The rest are left out; run it again for them once this one is done.</p>}

      {preview && op.examples.length > 0 && (
        <div className="mt-4">
          <h3 className="text-[13px] font-semibold">Examples</h3>
          <ul className="mt-2 grid grid-cols-1 gap-2">
            {op.examples.slice(0, 3).map((l) => (
              <ChangeRow key={l.id} l={l} decide={decide} busy={busy !== null} tz={op.result?.timezone} />
            ))}
          </ul>
        </div>
      )}

      {preview && op.unchanged.length > 0 && <p className="mt-3 text-[13px] text-muted-foreground">Stays as it is: {op.unchanged.join(", ")}.</p>}
      {preview && reapproveText(op.reapprove) && <p className="mt-3 text-[13px] text-warning-ink">{reapproveText(op.reapprove)}</p>}
      {preview && !locked && op.risk === "high" && <p className="mt-3 text-[13px] font-medium">This one can't be undone from here, so you'll be asked once more before it starts.</p>}
      {preview && (locked || op.risk !== "high") && op.undoable === false && <p className="mt-3 text-[13px] font-medium">This one can't be undone from here.</p>}
      {locked && (preview || kind === "paused" || (kind === "result" && op.canRetry)) && <p className="mt-3 text-[13px] text-muted-foreground">{LOCKED_TEXT}</p>}

      {kind === "result" && op.undo && (
        <p className="mt-3 text-[13px]">
          Undone{op.undo.platforms?.length ? ` on ${op.undo.platforms.map((p) => platformName(p)).join(", ")}` : ""}: {op.undo.undone === 1 ? "1 change" : `${op.undo.undone} changes`} put back
          {op.undo.conflicts > 0 ? `, ${op.undo.conflicts} left alone because the post was edited since` : ""}
          {op.undo.skipped > 0 ? `, ${op.undo.skipped} not put back because the post already went out or was deleted` : ""}.
        </p>
      )}
      {task.error && <p role="alert" className="mt-3 text-[13px] text-destructive">{task.error}</p>}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {preview && (
          <>
            {!locked && (op.counts.pending > 0 || !(blocked || deciding)) && (
              // R1571: a change that can't be undone is amber "Review & approve" and opens the one more yes; a refusal
              // from the server (a newer preview, the plan, a dropped connection) sets the state and the line below.
              <SmartActionButton
                size="sm"
                view={approveView({ busy: busy === "approve", pending: op.counts.pending, risk: op.risk, miss: shown })}
                labels={{ ready: spread ? "Apply schedule" : `Approve ${postsWord}`, approval: spread ? "Review & apply schedule" : `Review & approve ${postsWord}`, processing: "Starting…", done: "Started", locked: lockedLabel }}
                disabled={busy !== null && busy !== "approve"}
                describedBy={shown || moved ? missId : undefined}
                onRun={() => void act("approve", "/approve", {})}
                onResolve={() => setAskApprove(true)}
                onLocked={unlock}
              />
            )}
            {spread && (
              <>
                <button type="button" className={SMALL_BTN} disabled={disabled || busy !== null} aria-expanded={adjust === "time"} onClick={() => setAdjust((a) => (a === "time" ? null : "time"))}>Change time</button>
                <button type="button" className={SMALL_BTN} disabled={disabled || busy !== null} aria-expanded={adjust === "frequency"} onClick={() => setAdjust((a) => (a === "frequency" ? null : "frequency"))}>Change frequency</button>
              </>
            )}
            <button type="button" className={SMALL_BTN} aria-expanded={showChanges} aria-controls={changesId} onClick={() => setShowChanges((v) => !v)}>
              <ListChecks className="h-4 w-4" aria-hidden /> {spread ? (showChanges ? "Hide changes" : "Review changes") : showChanges ? "Hide posts" : "Review posts"}
            </button>
            {!spread && <button type="button" className={SMALL_BTN} disabled={disabled} onClick={onScope}>Change scope</button>}
            <button type="button" className={SMALL_BTN} disabled={busy !== null} onClick={() => void act("cancel", "/cancel", {}, "Cancelled. Nothing was changed.")}>
              {busy === "cancel" ? "Cancelling…" : "Cancel"}
            </button>
          </>
        )}
        {kind === "progress" && (
          <button type="button" className={SMALL_BTN} disabled={busy !== null} onClick={() => void act("cancel", "/cancel", {}, stopText(op.undoable))}>
            {busy === "cancel" ? "Stopping…" : "Stop"}
          </button>
        )}
        {kind === "paused" && (
          <>
            {!locked && <Button variant="primary" size="sm" disabled={busy !== null} onClick={() => void act("continue", "/continue", {})}>{busy === "continue" ? "Continuing…" : "Continue"}</Button>}
            <button type="button" className={SMALL_BTN} disabled={busy !== null} onClick={() => void act("cancel", "/cancel", {}, stopText(op.undoable))}>
              {busy === "cancel" ? "Stopping…" : "Stop"}
            </button>
          </>
        )}
        {kind === "result" && (
          <>
            {!captionsDone && <button type="button" className={SMALL_BTN} aria-expanded={showChanges} aria-controls={changesId} onClick={() => setShowChanges((v) => !v)}>
              <ListChecks className="h-4 w-4" aria-hidden /> {showChanges ? "Hide posts" : "View updated posts"}
            </button>}
            {!captionsDone && <Link href="/calendar" className={SMALL_BTN}><CalendarDays className="h-4 w-4" aria-hidden /> Open Calendar</Link>}
            {op.canUndo && !captionsDone && (
              <button type="button" className={SMALL_BTN} disabled={busy !== null} onClick={() => (setOnly([]), setAskUndo(true))}>
                <Undo2 className="h-4 w-4" aria-hidden /> {busy === "undo" ? "Undoing…" : "Undo"}
              </button>
            )}
            {op.canRetry && !locked && (
              <button type="button" className={SMALL_BTN} disabled={busy !== null} onClick={() => void act("retry", "/retry", {})}>
                <RotateCcw className="h-4 w-4" aria-hidden /> {busy === "retry" ? "Trying again…" : "Retry failed"}
              </button>
            )}
          </>
        )}
      </div>

      {preview && spread && adjust && <ScheduleAdjust mode={adjust} disabled={disabled || busy !== null} onSay={say} frequency={spread.frequency} />}
      {preview && <MissLine id={missId} miss={shown} moved={moved} />}

      {(kind === "preview" || kind === "result") && (
        <div id={changesId} hidden={!showChanges} className="mt-4">
          {showChanges && <Changes taskId={task.id} stamp={`${op.id}:${op.status}:${op.counts.done}:${op.counts.pending}:${op.counts.needsInput ?? 0}:${op.undo?.at ?? ""}`} preview={preview} decide={decide} busy={busy !== null} tz={op.result?.timezone} />}
        </div>
      )}

      {diag}

      {preview && task.access && <AccessSheet need={task.access} open={perms} busy={busy === "grant"} canDecide={canDecide} onOpenChange={setPerms} onAnswer={async (a) => { if (await answerAccess(a)) setPerms(false); }} />}
      {preview && !task.access && restricted.length > 0 && (
        <Sheet open={perms} onOpenChange={(o) => busy === null && setPerms(o)} title="Review permissions" description={blocked ?? undefined}>
          <ul className="grid grid-cols-1 gap-2" aria-label="What the agent can't manage yet" data-agent-restricted>
            {restricted.map((a) => (
              <li key={a.id ?? a.source} className="flex min-w-0 items-center gap-3 rounded-2xl bg-secondary/40 p-3 hairline">
                {a.id ? (
                  <AccountAvatar src={a.avatarUrl} name={a.name} />
                ) : (
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-secondary" aria-hidden>
                    <ShieldCheck className="h-4 w-4" />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{a.name}</p>
                  <p className="text-[12px] text-muted-foreground">{restrictionReason(a, platformName)}</p>
                </div>
                {isPlatform(a.platform) && (
                  <span title={platformName(a.platform)} className="shrink-0">
                    <PlatformGlyph platform={a.platform} className="h-5 w-5" />
                    <span className="sr-only">{platformName(a.platform)}</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {restricted.some((a) => a.needsReconnect) && (
            <Link href="/accounts" className={cn(SMALL_BTN, "mt-3")}>Reconnect account</Link>
          )}
          {!canDecide && <p className="mt-4 text-[13px] text-muted-foreground">{GRANT_LOCKED_TEXT}</p>}
          {canDecide && !grantable && <p className="mt-4 text-[13px] text-muted-foreground" data-agent-grant-outside>{GRANT_OUTSIDE_TEXT}</p>}
          <div className="mt-4 grid grid-cols-1 gap-2">
            {canDecide && grantable && (
              <Button
                variant="primary"
                disabled={busy !== null}
                onClick={async () => {
                  const next = await act("grant", "/permissions", {}, "Access granted. The preview is up to date.");
                  if (next) setPerms(false);
                }}
              >
                {busy === "grant" ? "Allowing…" : grantLabel(restricted)}
              </Button>
            )}
            {op.counts.pending > 0 && !locked && (
              <button
                type="button"
                className={cn(SMALL_BTN, "justify-center")}
                disabled={busy !== null}
                onClick={() => {
                  setPerms(false);
                  approveAllowed();
                }}
              >
                Continue with allowed posts ({postsWord})
              </button>
            )}
            <button
              type="button"
              className={cn(SMALL_BTN, "justify-center bg-transparent text-muted-foreground")}
              disabled={busy !== null}
              onClick={async () => {
                await act("cancel", "/cancel", {}, "Cancelled. Nothing was changed.");
                setPerms(false);
              }}
            >
              {busy === "cancel" ? "Cancelling…" : "Cancel this change"}
            </button>
          </div>
        </Sheet>
      )}

      <ConfirmDialog
        open={askApprove}
        onOpenChange={(o) => busy === null && setAskApprove(o)}
        title="Start this change?"
        body={`${op.what} ${op.scope}. This can't be undone from here once it has run.`}
        confirmLabel="Yes, start it"
        cancelLabel="Not now"
        tone="primary"
        busy={busy === "approve"}
        onConfirm={async () => {
          await act("approve", "/approve", { confirmed: true });
          setAskApprove(false);
        }}
      />
      <ConfirmDialog
        open={askUndo}
        onOpenChange={(o) => busy === null && setAskUndo(o)}
        title="Undo this change?"
        body={UNDO_BODY}
        confirmLabel={undoLabel(only, op.platforms)}
        cancelLabel="Keep the change"
        tone="primary"
        busy={busy === "undo"}
        extra={
          op.platforms.length > 1 ? (
            <fieldset className="mt-3">
              <legend className="text-[13px] text-muted-foreground">Only on some platforms? Pick them. None picked means all.</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {op.platforms.map((p) => {
                  const on = only.includes(p);
                  return (
                    <button key={p} type="button" aria-pressed={on} onClick={() => setOnly((xs) => (on ? xs.filter((x) => x !== p) : [...xs, p]))} className={cn("inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-[13px] font-medium hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", on ? "bg-foreground text-background" : "bg-background/70 [@media(hover:hover)]:hover:bg-secondary")}>
                      {isPlatform(p) && <PlatformGlyph platform={p} className="h-4 w-4 shrink-0" />}
                      {platformName(p)}
                      <span className="text-[11px] opacity-80">{on ? "Picked" : "Pick"}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
          ) : undefined
        }
        onConfirm={async () => {
          const picked = only.filter(isPlatform);
          const next = await act("undo", "/undo", picked.length && picked.length < op.platforms.length ? { platforms: picked } : {});
          if (next) {
            const u = next.operation?.undo;
            toast(u ? (u.undone === 1 ? "1 change put back." : `${u.undone} changes put back.`) : "Put back.", "ok");
          }
          setAskUndo(false);
        }}
      />
    </section>
  );
}

/** Why the last Approve didn't go through, or that the preview moved on since, right under the button. */
const PHASE_DOT: Record<Phase["state"], string> = { done: "bg-success", active: "bg-accent motion-safe:animate-pulse", waiting: "bg-muted-foreground/40", failed: "bg-destructive" };

/** The steps of a change as the server reports them: found, checked, written (its own done count), verified. */
function Phases({ phases }: { phases: Phase[] }) {
  return (
    <ol className="mt-3 grid grid-cols-1 gap-1.5 text-[13px]" aria-label="Progress" data-agent-phases>
      {phases.map((s) => (
        <li key={s.key} className={cn("flex min-w-0 items-center gap-2", s.state === "waiting" && "text-muted-foreground")} aria-current={s.state === "active" ? "step" : undefined}>
          <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", PHASE_DOT[s.state])} />
          <span className="min-w-0 tabular-nums [overflow-wrap:anywhere]">{s.label}</span>
          <span className="sr-only">{s.state === "done" ? ", done" : s.state === "active" ? ", in progress" : s.state === "failed" ? ", failed" : ", next"}</span>
        </li>
      ))}
    </ol>
  );
}

function MissLine({ id, miss, moved }: { id: string; miss: ApproveMiss | null; moved: boolean }) {
  if (moved) return <p id={id} role="status" className="mt-3 text-[13px] font-medium text-warning-ink">{CHANGED_TEXT}</p>;
  if (!miss || miss.kind === "confirm") return null;
  return (
    <p id={id} role="alert" tabIndex={-1} className={cn("mt-3 text-[13px] outline-none", miss.kind === "retry" ? "text-destructive" : "text-warning-ink")}>
      {miss.text}
    </p>
  );
}

/** A task's own words, with the pages of this app it names as links. */
function NoteText({ note, className }: { note: string; className?: string }) {
  return (
    <p className={cn("whitespace-pre-wrap [overflow-wrap:anywhere]", className)}>
      {noteParts(note).map((part, i) =>
        part.href ? (
          <Link key={i} href={part.href} className="font-medium underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            {part.text}
          </Link>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </p>
  );
}

function PostRow({ p }: { p: PostLine }) {
  const numbers = numbersLabel(p.numbers);
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-[13px]">
      <span className="min-w-0 flex-1 basis-40 truncate font-medium">{p.title || "Untitled post"}</span>
      <span className="flex shrink-0 items-center gap-1.5">
        {p.platforms.filter(isPlatform).map((x) => (
          <span key={x} title={platformName(x)}>
            <PlatformGlyph platform={x} className="h-4 w-4" />
            <span className="sr-only">{platformName(x)}</span>
          </span>
        ))}
      </span>
      <span className="shrink-0 text-muted-foreground">
        {statusWord(p.status)}
        {p.at && <> · <When at={p.at} long /></>}
        {!p.hasCaption && " · no caption"}
      </span>
      {numbers && <span className="basis-full tabular-nums text-muted-foreground">{numbers}</span>}
    </li>
  );
}

/**
 * One change: which post and where, what it was and what it becomes (or why it was left alone). R1574: a row held
 * back (blocked, a time that has passed) shows what it holds now and what was asked for, never "No time set" for a
 * post that keeps its time; a time that has passed offers keep, next day, or a picked time.
 */
function ChangeRow({ l, decide, busy = false, tz }: { l: ChangeLine; decide?: Decide; busy?: boolean; tz?: string | null }) {
  const held = codeLabel(l.code);
  const s = held && l.status !== "applied" ? { label: held, tone: l.code === "kept_original" ? ("idle" as const) : ("warn" as const) } : changeStatus(l.status);
  const requested = l.requested ?? null;
  const moved = !requested && l.before !== l.after;
  const [picking, setPicking] = useState(false);
  const [value, setValue] = useState("");
  const pickId = `agent-pick-${l.id}`;
  const picked = pickedTime(value);
  const cut = isTimeField(l) ? null : excerpt(l.before, l.after);
  const side = (label: string, text: string, strong: boolean) => (
    <div className="min-w-0">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      {isTimeField(l) ? (
        <p className={cn("text-[13px]", strong && "font-medium")}>{text ? <When at={text} long /> : "No time set"}</p>
      ) : (
        <p className={cn("whitespace-pre-wrap text-[13px] [overflow-wrap:anywhere]", strong && "font-medium", !text && "text-muted-foreground")}>{text ? (l.field === "status" || l.field === "publish" ? statusWord(text) : text) : "Empty"}</p>
      )}
    </div>
  );
  return (
    <li className="min-w-0 rounded-2xl bg-secondary/40 p-3 hairline">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        {/* R1588: the post's cover or file thumbnail, as the Calendar shows it. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {l.thumb ? <img src={l.thumb} alt="" loading="lazy" decoding="async" className="h-10 w-10 shrink-0 rounded-lg bg-secondary object-cover" /> : null}
        <span className="min-w-0 flex-1 basis-40 truncate text-[13px] font-semibold">{l.title || "Untitled post"}</span>
        {(l.platform || l.account) && (
          <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] text-muted-foreground">
            {isPlatform(l.platform) && <PlatformGlyph platform={l.platform} className="h-3.5 w-3.5 shrink-0" />}
            <span className="min-w-0 truncate">{l.account ?? platformName(l.platform)}</span>
          </span>
        )}
        <StatusText tone={s.tone} label={s.label} className="shrink-0 text-[12px]" />
      </div>
      {moved ? (
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-start">
          {side(`${fieldLabel(l.field)} before`, cut ? cut.before : l.before, false)}
          <ArrowRight className="mt-4 hidden h-4 w-4 shrink-0 text-muted-foreground sm:block" aria-hidden />
          {side("After", cut ? cut.after : l.after, true)}
        </div>
      ) : null}
      {requested ? (
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2" data-agent-requested>
          {side(`Current ${fieldLabel(l.field).toLowerCase()}`, l.before, true)}
          {side("Requested", isTimeField(l) ? requested : excerpt(l.before, requested).after, false)}
        </div>
      ) : null}
      {l.reason && <p className="mt-2 text-[12px] text-muted-foreground [overflow-wrap:anywhere]">{l.reason}</p>}
      {decide && isPastRow(l) && (
        <div className="mt-2">
          <div role="group" aria-label="What to do with this post's time" className="flex flex-wrap gap-2">
            <button type="button" className={SMALL_BTN} disabled={busy} onClick={() => void decide({ choice: "keep", postId: l.postId })}>Keep original time</button>
            <button type="button" className={SMALL_BTN} disabled={busy} onClick={() => void decide({ choice: "next_day", postId: l.postId })}>Move to the next day</button>
            <button type="button" className={SMALL_BTN} aria-expanded={picking} aria-controls={pickId} onClick={() => setPicking((v) => !v)}>Choose a time</button>
          </div>
          {picking && (
            <div id={pickId} className="mt-2 flex flex-wrap items-end gap-2">
              <label className="grid gap-1 text-[12px] text-muted-foreground">
                New time (your device's clock)
                <input type="datetime-local" value={value} onChange={(e) => setValue(e.target.value)} className="min-h-11 rounded-xl bg-background px-3 text-[16px] text-foreground hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
              </label>
              <button
                type="button"
                className={SMALL_BTN}
                disabled={busy || !picked}
                onClick={async () => {
                  if (picked && (await decide({ choice: "at", postId: l.postId, at: picked }))) setPicking(false);
                }}
              >
                Use this time
              </button>
              {value && !picked && <p className="basis-full text-[12px] text-warning-ink">Pick a time that is still ahead.</p>}
              {picked && zoneLine(picked, tz) && <p className="basis-full text-[12px] text-muted-foreground" data-agent-pick-zone>{zoneLine(picked, tz)}</p>}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** The posts one task touches, a page at a time, read from the server every time the card's numbers move. */
function Changes({ taskId, stamp, preview, decide, busy = false, tz }: { taskId: string; stamp: string; preview: boolean; decide?: Decide; busy?: boolean; tz?: string | null }) {
  const [tab, setTab] = useState<ChangeTab>("all");
  const [lines, setLines] = useState<ChangeLine[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [more, setMore] = useState(false);

  const load = useCallback(
    async (cursor: number | null) => {
      const q = new URLSearchParams({ filter: tab, take: "20" });
      if (cursor !== null) q.set("cursor", String(cursor));
      return agentApi<{ lines: ChangeLine[]; next: number | null }>(taskUrl(taskId, `/changes?${q}`));
    },
    [taskId, tab],
  );

  useEffect(() => {
    let off = false;
    setProblem(null);
    load(null)
      .then((r) => {
        if (off) return;
        setLines(r.lines);
        setNext(r.next);
      })
      .catch((e) => !off && setProblem(errText(e)));
    return () => {
      off = true;
    };
  }, [load, stamp]);

  const showMore = async () => {
    if (next === null) return;
    setMore(true);
    try {
      const r = await load(next);
      setLines((xs) => {
        const have = new Set((xs ?? []).map((x) => x.id));
        return [...(xs ?? []), ...r.lines.filter((x) => !have.has(x.id))];
      });
      setNext(r.next);
    } catch (e) {
      setProblem(errText(e));
    } finally {
      setMore(false);
    }
  };

  const tabs = preview ? PREVIEW_TABS : CHANGE_TABS;
  return (
    <div>
      <div role="group" aria-label="Which posts to show" className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button key={t.id} type="button" aria-pressed={tab === t.id} onClick={() => (setLines(null), setTab(t.id))} className={cn(SMALL_BTN, tab === t.id && "bg-foreground text-background [@media(hover:hover)]:hover:bg-foreground")}>
            {t.label}
            {tab === t.id && <span className="sr-only"> (shown)</span>}
          </button>
        ))}
      </div>
      {problem && <p role="alert" className="mt-3 text-[13px] text-destructive">{problem}</p>}
      {!problem && lines === null && <p className="mt-3 text-[13px] text-muted-foreground" aria-busy="true">Loading the posts…</p>}
      {lines && lines.length === 0 && <p className="mt-3 text-[13px] text-muted-foreground">{tab === "problems" ? "No posts need a look." : "No posts here."}</p>}
      {lines && lines.length > 0 && (
        <ul className="mt-3 grid grid-cols-1 gap-2">
          {lines.map((l) => (
            <ChangeRow key={l.id} l={l} decide={decide} busy={busy} tz={tz} />
          ))}
        </ul>
      )}
      {next !== null && lines && (
        <button type="button" className={cn(SMALL_BTN, "mt-3")} disabled={more} onClick={() => void showMore()}>
          {more ? "Loading…" : "Show more"}
        </button>
      )}
    </div>
  );
}

/** R1598: the language the preview's captions are in; another one asks the agent to write them again in it. */
function LanguageSwitch({ value, disabled, onPick }: { value: CaptionLanguage; disabled: boolean; onPick: (l: CaptionLanguage) => void }) {
  return (
    <div role="group" aria-label="Caption language" className="mt-3 flex flex-wrap items-center gap-2" data-agent-language>
      <span className="text-[13px] text-muted-foreground">Language</span>
      {CAPTION_LANGUAGES.map((l) => (
        <button key={l} type="button" aria-pressed={l === value} disabled={disabled && l !== value} className={cn(CHIP, "gap-1.5 aria-pressed:bg-lime/25 aria-pressed:font-semibold aria-pressed:text-foreground")} onClick={() => l !== value && onPick(l)}>
          {l === value && <Check className="h-4 w-4" aria-hidden />}
          {LANGUAGE_LABEL[l]}
        </button>
      ))}
    </div>
  );
}
