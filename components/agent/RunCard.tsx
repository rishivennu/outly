"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Pause, Play, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { readFrames } from "@/components/create/frame";
import { mediaPreviewBase } from "@/lib/media/preview-core";
import { OUTCOME_LABEL, RUN_LABEL, STEP_LABEL } from "@/lib/agent/state-core";
import type { RunView, StepView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, CARD, errText, PracticeTag, SectionTitle, SMALL_BTN, StatusText, When } from "./bits";
import { canCancel, canPause, canResume, canRetryStep, outcomeNote, runOf, RUN_TONE, STEP_TONE } from "./agent-core";
import { ApprovalCard } from "./ApprovalCard";

const runUrl = (id: string, tail = "") => `/api/agent/runs/${encodeURIComponent(id)}${tail}`;

/** The current run: its steps in order with the status the engine stored, and the controls that apply right now. */
export function RunCard({ run, canDecide, onRun, now }: { run: RunView; canDecide: boolean; onRun: (r: RunView) => void; now: number }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [askCancel, setAskCancel] = useState(false);
  const pending = run.approvals.filter((a) => a.status === "pending");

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
    <section className={CARD} aria-labelledby="agent-run-title">
      <SectionTitle id="agent-run-title" aside={<StatusText tone={RUN_TONE[run.status]} label={RUN_LABEL[run.status]} />}>
        Current run
      </SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{run.instruction}</p>
        {run.practice && <PracticeTag />}
      </div>
      <p className="mt-1 text-[12px] text-muted-foreground">
        {run.stepsDone} of {run.stepsTotal} steps done · started <When at={run.createdAt} />
      </p>
      {run.error && <p className="mt-2 text-[13px] text-destructive">{run.error}</p>}
      {run.outcome && <p className="mt-2 text-[13px]">{run.outcome}</p>}

      {run.status === "awaiting_info" && run.question && (
        <form
          className="mt-4 grid grid-cols-1 gap-2 rounded-[20px] bg-secondary/40 p-3 hairline"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!answer.trim()) return;
            if (await act("answer", "/answer", { text: answer.trim() })) setAnswer("");
          }}
        >
          <label htmlFor="agent-answer" className="text-sm font-medium">{run.question}</label>
          <Textarea id="agent-answer" rows={2} maxLength={2000} value={answer} onChange={(e) => setAnswer(e.target.value)} />
          <div>
            <Button type="submit" variant="primary" size="sm" disabled={!answer.trim() || busy === "answer"}>{busy === "answer" ? "Working…" : "Send answer"}</Button>
          </div>
        </form>
      )}

      <ol className="mt-4 grid grid-cols-1 gap-2" aria-label="Steps">
        {run.steps.map((s) => (
          <StepRow key={s.id} step={s} runId={run.id} busy={busy === `retry:${s.id}`} onRetry={() => act(`retry:${s.id}`, "/retry-step", { stepId: s.id }, "Trying that step again.")} onClientDone={refresh} />
        ))}
        {run.steps.length === 0 && <li className="text-[13px] text-muted-foreground">{run.status === "planning" ? "Working out the steps…" : "No steps yet."}</li>}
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
    <li className={cn("rounded-2xl px-3 py-2.5", step.status === "running" || step.status === "waiting_approval" ? "bg-secondary/60" : "bg-transparent")}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="w-5 shrink-0 text-right text-[12px] tabular-nums text-muted-foreground">{step.idx + 1}</span>
        <span className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">{step.title}</span>
        <StatusText tone={tone} label={STEP_LABEL[step.status]} />
      </div>
      <div className="pl-8">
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
