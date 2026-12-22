"use client";
import { useEffect, useRef } from "react";
import { Bot, ChevronRight } from "lucide-react";
import { Pip } from "@/components/brand/Pip";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/shared/Skeleton";
import { RUN_LABEL } from "@/lib/agent/state-core";
import type { AccountCapsView, ConversationView, RunListItem, RunView, TaskView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { StatusText, When } from "./bits";
import { runAnchors, RUN_TONE, type QuickAction } from "./agent-core";
import { RunCard } from "./RunCard";
import { TaskCard } from "./TaskCard";
import { cardKind, taskAnchors } from "./task-card-core";
import { ExecCard } from "./ExecCard";
import { hasPlan, runShape, runSummary, taskShape, taskSummary, type Layout } from "./workspace-core";

/** R1554: the first screen of a new chat. Pip's own loops stop under reduced motion; a card only fills the composer. */
export function Welcome({ actions, disabled, onPick }: { actions: QuickAction[]; disabled: boolean; onPick: (prompt: string) => void }) {
  return (
    <div className="flex flex-col items-center px-1 pb-6 pt-6 text-center sm:pt-10">
      <Pip size={72} mood="wave" title="Outlly Agent" />
      <h2 className="mt-4 text-balance text-[clamp(1.4rem,1.1rem+1.2vw,2rem)] font-semibold tracking-tight">What are we working on today?</h2>
      <p className="mt-2 max-w-[36rem] text-pretty text-sm text-muted-foreground">Create, publish, engage and grow. Just tell me what you need.</p>
      {actions.length > 0 && (
        <ul className="mt-6 grid w-full grid-cols-1 gap-2 text-left sm:grid-cols-2 2xl:grid-cols-4" aria-label="Quick actions">
          {actions.map((a) => (
            <li key={a.id} className="min-w-0">
              <button
                type="button"
                disabled={disabled}
                onClick={() => onPick(a.prompt)}
                className="flex min-h-[64px] w-full items-center gap-3 rounded-[20px] bg-card px-4 py-3 text-left hairline transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{a.label}</span>
                  <span className="block text-[12px] text-muted-foreground">{a.line}</span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * R1554: one chat, turn by turn. A run's card sits under the turn that started it: the live run with its steps and
 * controls, any other as one line with its status (its errors show once it is opened). R1565: work on posts that
 * already exist is a task, and its card (question, preview, progress, result) sits under the task's latest answer.
 * R1566: a run with no plan to show (a plain answer) has no card, so the words read as a conversation. On a phone a
 * card is one line that opens, and work waiting for a yes opens in a bottom sheet (ExecCard).
 */
export function ChatThread({ conv, loading, problem, onRetry, run, sending, canDecide, accounts, now, onRun, onOpenRun, onTask, onSay, onScope, sayDisabled = false, layout = "desktop" }: { conv: ConversationView | null; loading: boolean; problem: string | null; onRetry: () => void; run: RunView | null; sending: string | null; canDecide: boolean; accounts: AccountCapsView[]; now: number; onRun: (r: RunView) => void; onOpenRun: (id: string) => void; onTask?: (t: TaskView) => void; onSay?: (text: string) => void; onScope?: () => void; sayDisabled?: boolean; layout?: Layout }) {
  const end = useRef<HTMLLIElement>(null);
  const count = (conv?.messages.length ?? 0) + (sending ? 1 : 0);

  useEffect(() => {
    if (!count) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    end.current?.scrollIntoView({ block: "end", behavior: still ? "auto" : "smooth" });
  }, [count]);

  if (loading && !conv) {
    return (
      <div className="grid grid-cols-1 gap-3 py-6" aria-busy="true" aria-label="Loading the chat">
        <Skeleton className="ml-auto h-12 w-2/3 rounded-[22px]" />
        <Skeleton className="h-24 w-4/5 rounded-[22px]" />
      </div>
    );
  }
  if (problem && !conv) {
    return (
      <div className="py-6">
        <p className="text-sm text-destructive">{problem}</p>
        <Button variant="subtle" size="sm" className="mt-3" onClick={onRetry}>Try again</Button>
      </div>
    );
  }
  if (!conv && !sending) return null;

  const messages = conv?.messages ?? [];
  const anchors = runAnchors(messages);
  const runs = new Map<string, RunListItem>((conv?.runs ?? []).map((r) => [r.id, r]));
  const taskAt = taskAnchors(messages);
  const tasks = new Map<string, TaskView>((conv?.tasks ?? []).map((t) => [t.id, t]));

  return (
    <ol className="grid grid-cols-1 gap-4 py-4" aria-label={conv?.title ?? "New chat"}>
      {messages.map((m) => {
        const rid = anchors.get(m.id);
        const item = rid ? runs.get(rid) : undefined;
        const tid = taskAt.get(m.id);
        const task = tid ? tasks.get(tid) : undefined;
        const shape = task ? taskShape(layout, cardKind(task)) : null;
        return (
          <li key={m.id} className="grid min-w-0 scroll-mt-24 grid-cols-1 gap-3" data-agent-run={rid} data-agent-task={shape ? tid : undefined}>
            <Bubble role={m.role} text={m.text} at={m.createdAt} />
            {rid && run?.id === rid && hasPlan(run) ? (
              <ExecCard shape={runShape(layout, run.status)} summary={runSummary(run)} title="Plan">
                <RunCard run={run} canDecide={canDecide} onRun={onRun} now={now} accounts={accounts} />
              </ExecCard>
            ) : rid && item && run?.id !== rid && hasPlan(item) ? (
              <RunLine r={item} onOpen={() => onOpenRun(rid)} />
            ) : null}
            {task && onTask && shape && (
              <ExecCard shape={shape} summary={taskSummary(task)} title="Review this change">
                <TaskCard task={task} disabled={sayDisabled || !!sending} canDecide={canDecide} onTask={onTask} onSay={(text) => onSay?.(text)} onScope={() => onScope?.()} />
              </ExecCard>
            )}
          </li>
        );
      })}
      {sending && (
        <li className="grid min-w-0 grid-cols-1 gap-3" aria-live="polite">
          <Bubble role="user" text={sending} at={null} />
          <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <span aria-hidden className="h-2 w-2 rounded-full bg-accent motion-safe:animate-pulse" /> Working out the steps…
          </p>
        </li>
      )}
      <li ref={end} aria-hidden className="h-0" />
    </ol>
  );
}

function Bubble({ role, text, at }: { role: "user" | "agent" | "system"; text: string; at: string | null }) {
  if (role === "user") {
    return (
      <div className="ml-auto min-w-0 max-w-[min(88%,44rem)] rounded-[22px] rounded-br-md bg-secondary px-4 py-2.5 text-[15px] leading-6">
        <span className="sr-only">You: </span>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
        {at && <When at={at} className="mt-0.5 block text-right text-[11px] text-muted-foreground" />}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 max-w-[min(100%,52rem)] items-start gap-3">
      <span aria-hidden className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full lime-bg">
        <Bot className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1 text-[15px] leading-6">
        <span className="sr-only">{role === "agent" ? "Agent: " : "Outlly: "}</span>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
        {at && <When at={at} className="mt-0.5 block text-[11px] text-muted-foreground" />}
      </div>
    </div>
  );
}

function RunLine({ r, onOpen }: { r: RunListItem; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className={cn("flex min-h-11 w-full min-w-0 items-center gap-3 rounded-[20px] bg-card px-4 py-2 text-left text-[13px] hairline transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring")}>
      <StatusText tone={RUN_TONE[r.status]} label={RUN_LABEL[r.status]} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{r.stepsTotal > 0 ? `${r.stepsDone} of ${r.stepsTotal} steps` : "No steps"}</span>
      <span className="shrink-0 font-medium">Show steps</span>
    </button>
  );
}
