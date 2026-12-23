"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronDown, Pause, Play, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { readFrames } from "@/components/create/frame";
import { mediaPreviewBase } from "@/lib/media/preview-core";
import { OUTCOME_LABEL, RUN_LABEL, STEP_LABEL } from "@/lib/agent/state-core";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import type { AccountCapsView, RunView, StepView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, CARD, errText, PracticeTag, SectionTitle, SMALL_BTN, StatusText, When } from "./bits";
import { accountAnswer, accountChip, asksForAccounts, canCancel, canPause, canResume, canRetryStep, outcomeNote, runOf, RUN_TONE, STEP_TONE, TONE_DOT } from "./agent-core";
import { ApprovalCard } from "./ApprovalCard";
import { accountName } from "./AccountPicker";

const runUrl = (id: string, tail = "") => `/api/agent/runs/${encodeURIComponent(id)}${tail}`;

/**
 * The current run: its plan as a timeline with the status the engine stored for each step, and the controls that
 * apply right now. R1554: when the agent asks which account it means, the usable accounts are offered as cards; the
 * pick is written into the answer, so the agent reads exact handles and never guesses.
 */
export function RunCard({ run, canDecide, onRun, now, accounts = [] }: { run: RunView; canDecide: boolean; onRun: (r: RunView) => void; now: number; accounts?: AccountCapsView[] }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const usable = accounts.filter((a) => !accountChip(a).disabled);
  const offerAccounts = run.status === "awaiting_info" && usable.length > 1 && asksForAccounts(run.question);
  const reply = accountAnswer(answer, usable.filter((a) => chosen.includes(a.accountId)));
  const [askCancel, setAskCancel] = useState(false);
  const pending = run.approvals.filter((a) => a.status === "pending");
  // R1574: the steps are technical detail, folded until asked for; a step that failed opens them so its retry is in reach.
  // Folded rows stay mounted, so a step that runs in this browser keeps running.
  const [details, setDetails] = useState<boolean | null>(null);
  const stepsOpen = details ?? run.steps.some((s) => canRetryStep(s.status));
  const stepsId = `agent-run-steps-${run.id}`;

  const act = async (key: string, tail: string, json?: unknown, done?: string) => {
    setBusy(key);
    try {
      const r = await agentApi(runUrl(run.id, tail), { method: "POST", json: json ?? {} });
      const next = runOf(r);
      if (next) onRun(next);
      else onRun(runOf(await agentApi(runUrl(run.id))) ?? run);
      if (done) toast(done, "ok");
      return true;
    } catch (e) {
      toast(errText(e), "error");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const refresh = async () => {
    try {
      const next = runOf(await agentApi(runUrl(run.id)));
      if (next) onRun(next);
    } catch {
      /* the next poll or action reads it again */
    }
  };

  return (
    <section className={CARD} aria-labelledby={`agent-run-title-${run.id}`}>
      <SectionTitle id={`agent-run-title-${run.id}`} aside={<StatusText tone={RUN_TONE[run.status]} label={RUN_LABEL[run.status]} />}>
        Plan
      </SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{run.instruction}</p>
        {run.practice && <PracticeTag />}
      </div>
      <p className="mt-1 text-[12px] text-muted-foreground">
        {run.stepsTotal > 0 ? `${run.stepsDone} of ${run.stepsTotal} steps done · started ` : "Started "}<When at={run.createdAt} />
      </p>
      {run.error && <p className="mt-2 text-[13px] text-destructive">{run.error}</p>}
      {run.outcome && <p className="mt-2 text-[13px]">{run.outcome}</p>}

      {run.status === "awaiting_info" && run.question && (
        <form
          className="mt-4 grid grid-cols-1 gap-2 rounded-[20px] bg-secondary/40 p-3 hairline"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!reply) return;
            if (await act("answer", "/answer", { text: reply.slice(0, 2000) })) {
              setAnswer("");
              setChosen([]);
            }
          }}
        >
          <label htmlFor={`agent-answer-${run.id}`} className="text-sm font-medium">{run.question}</label>
          {offerAccounts && (
            <fieldset>
              <legend className="text-[12px] text-muted-foreground">Pick the accounts you mean</legend>
              <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {usable.map((a) => {
                  const on = chosen.includes(a.accountId);
                  return (
                    <button key={a.accountId} type="button" aria-pressed={on} onClick={() => setChosen((xs) => (on ? xs.filter((x) => x !== a.accountId) : [...xs, a.accountId]))} className={cn("flex min-h-11 min-w-0 items-center gap-2 rounded-2xl px-3 py-2 text-left text-[13px] font-medium hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", on ? "bg-foreground text-background" : "bg-background/70 [@media(hover:hover)]:hover:bg-secondary")}>
                      <PlatformGlyph platform={a.platform} className="h-4 w-4 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{accountName(a)}</span>
                      <span className="shrink-0 text-[11px] opacity-80">{on ? "Picked" : "Pick"}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}
          <Textarea id={`agent-answer-${run.id}`} rows={2} maxLength={2000} value={answer} onChange={(e) => setAnswer(e.target.value)} />
          <div>
            <Button type="submit" variant="primary" size="sm" disabled={!reply || busy === "answer"}>{busy === "answer" ? "Working…" : "Send answer"}</Button>
          </div>
        </form>
      )}

      {run.steps.length > 0 && (
        <button type="button" aria-expanded={stepsOpen} aria-controls={stepsId} onClick={() => setDetails(!stepsOpen)} className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-[13px] font-medium text-muted-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [@media(hover:hover)]:hover:text-foreground">
          Details
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform duration-menu motion-reduce:transition-none", stepsOpen && "rotate-180")} aria-hidden />
        </button>
      )}
      <ol id={stepsId} className={cn("mt-2 grid grid-cols-1", run.steps.length > 0 && !stepsOpen && "hidden")} aria-label="Steps">
        {run.steps.map((s) => (
          <StepRow key={s.id} step={s} runId={run.id} busy={busy === `retry:${s.id}`} onRetry={() => act(`retry:${s.id}`, "/retry-step", { stepId: s.id }, "Trying that step again.")} onClientDone={refresh} />
        ))}
        {run.steps.length === 0 && run.status === "planning" && <li className="text-[13px] text-muted-foreground">Working out the steps…</li>}
      </ol>

      {pending.length > 0 && (
        <div className="mt-4 grid grid-cols-1 gap-3">
          <h3 className="text-[13px] font-semibold">Waiting for your approval</h3>
          {pending.map((a) => (
            <ApprovalCard key={`${a.id}-${a.version}`} a={a} canDecide={canDecide} now={now} onDecided={(r) => (runOf(r) ? onRun(runOf(r)!) : void refresh())} />
          ))}
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        {canPause(run.status) && (
          <button type="button" className={SMALL_BTN} disabled={!!busy} onClick={() => act("pause", "/pause", undefined, "Paused. Nothing more runs until you resume.")}>
            <Pause className="h-4 w-4" aria-hidden /> Pause
          </button>
        )}
        {canResume(run.status) && (
          <button type="button" className={SMALL_BTN} disabled={!!busy} onClick={() => act("resume", "/resume")}>
            <Play className="h-4 w-4" aria-hidden /> Resume
          </button>
        )}
        {canCancel(run.status) && (
          <button type="button" className={SMALL_BTN} disabled={!!busy} onClick={() => setAskCancel(true)}>
            <X className="h-4 w-4" aria-hidden /> Cancel run
          </button>
        )}
      </div>

      <ConfirmDialog
        open={askCancel}
        onOpenChange={setAskCancel}
        title="Cancel this run?"
        body="Steps that have not run yet are cancelled. Anything already published or sent stays as it is."
        confirmLabel="Cancel run"
        cancelLabel="Keep it"
        busy={busy === "cancel"}
        onConfirm={async () => {
          if (await act("cancel", "/cancel", undefined, "Run cancelled.")) setAskCancel(false);
        }}
      />
    </section>
  );
}

function StepRow({ step, runId, busy, onRetry, onClientDone }: { step: StepView; runId: string; busy: boolean; onRetry: () => void; onClientDone: () => void }) {
  const tone = STEP_TONE[step.status];
  const note = outcomeNote(step.status, step.outcome);
  return (
    <li className="relative grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3 pb-3 last:pb-0 before:absolute before:bottom-0 before:left-[0.59rem] before:top-6 before:w-px before:bg-border/70 last:before:hidden">
      <span aria-hidden className="relative z-[1] mt-1 grid h-5 w-5 place-items-center rounded-full bg-card hairline">
        <span className={cn("h-2 w-2 rounded-full", TONE_DOT[tone])} />
      </span>
      <div className={cn("min-w-0 rounded-2xl px-2 py-1", (step.status === "running" || step.status === "waiting_approval") && "bg-secondary/60")}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]"><span className="sr-only">Step {step.idx + 1}: </span>{step.title}</span>
          <StatusText tone={tone} label={STEP_LABEL[step.status]} className="text-[12px]" />
        </div>
        {note && <p className="text-[12px] font-medium text-muted-foreground">{OUTCOME_LABEL[note]}</p>}
        {step.message && <p className="mt-0.5 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{step.message}</p>}
        {step.status === "ready" && step.nextAt && <p className="mt-0.5 text-[12px] text-muted-foreground">Next try <When at={step.nextAt} /></p>}
        {step.needsClient?.kind === "frames" && step.status === "waiting" && <FrameWork runId={runId} stepId={step.id} mediaId={step.needsClient.mediaId} onDone={onClientDone} />}
        {(step.links.length > 0 || canRetryStep(step.status)) && (
          <div className="mt-2 flex flex-wrap gap-2">
            {step.links.map((l) => (
              <Link key={l.href} href={l.href} className={SMALL_BTN}>{l.label}</Link>
            ))}
            {canRetryStep(step.status) && (
              <button type="button" className={SMALL_BTN} disabled={busy} onClick={onRetry}>
                <RotateCcw className="h-4 w-4" aria-hidden /> {busy ? "Working…" : "Try again"}
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * Video analysis happens in this tab: the same frame reader Create uses grabs a few stills and sends them to the
 * step. The server never downloads the video for this.
 */
function FrameWork({ runId, stepId, mediaId, onDone }: { runId: string; stepId: string; mediaId: string; onDone: () => void }) {
  const [state, setState] = useState<"working" | "failed">("working");
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    setState("working");
    (async () => {
      try {
        const { frames, duration } = await readFrames(mediaPreviewBase(mediaId), 4, ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (!frames.length) {
          setProblem("This browser couldn't read the video. Try again, or open it in Create.");
          return setState("failed");
        }
        await agentApi(`/api/agent/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepId)}/client`, { method: "POST", json: { kind: "frames", frames, duration } });
        onDone();
      } catch (e) {
        if (ctrl.signal.aborted) return;
        setProblem(errText(e));
        setState("failed");
      }
    })();
    return () => ctrl.abort();
    // onDone is a fresh function each render; the work is keyed by the step and the attempt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, stepId, mediaId, attempt]);

  if (state === "working") return <p className="mt-1 text-[13px] font-medium" role="status">Watching your video in this tab. Keep it open until this step moves on.</p>;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      <p className="text-[13px] text-destructive">{problem}</p>
      <button type="button" className={SMALL_BTN} onClick={() => setAttempt((n) => n + 1)}>Try again</button>
    </div>
  );
}
