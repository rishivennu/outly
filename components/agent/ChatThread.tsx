"use client";
import { memo } from "react";
import { ChevronRight, Loader2 } from "lucide-react";
import { Pip } from "@/components/brand/Pip";
import { Button } from "@/components/ui/button";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { Skeleton } from "@/components/shared/Skeleton";
import { RUN_LABEL } from "@/lib/agent/state-core";
import type { AccountCapsView, ConversationView, RunListItem, RunView, TaskView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { SMALL_BTN, StatusText, When } from "./bits";
import { accountAnswer, accountChip, asksForAccounts, runAnchors, RUN_TONE } from "./agent-core";
import { RunCard } from "./RunCard";
import { TaskCard } from "./TaskCard";
import { cardKind, isRewrite, taskAnchors } from "./task-card-core";
import { ExecCard } from "./ExecCard";
import { runShape, runSummary, taskShape, taskSummary, type Layout } from "./workspace-core";
import { groupMessages, isClarification, quickReplies, scopeName, showRunCard } from "./chat-core";
import { accountName } from "./AccountPicker";
import { Markdown } from "./Markdown";

export type WelcomeCard = { id: string; label: string; line: string; prompt: string };

/**
 * R1554: the first screen of a new chat. Pip's own loops stop under reduced motion; a card only fills the composer.
 * R1572: one question and up to six things this workspace can really do now, in two columns. Gone once the chat starts.
 */
export function Welcome({ cards, disabled, onPick }: { cards: WelcomeCard[]; disabled: boolean; onPick: (prompt: string) => void }) {
  return (
    <div className="flex min-h-full flex-1 flex-col items-center justify-center px-1 py-8 text-center" data-agent-welcome>
      <Pip size={56} mood="wave" title="Outlly Agent" />
      <h2 className="mt-4 text-balance text-[clamp(1.35rem,1.1rem+1vw,1.85rem)] font-semibold tracking-tight">What would you like to get done?</h2>
      {cards.length > 0 && (
        <ul className="mt-6 grid w-full max-w-[44rem] grid-cols-1 gap-2 text-left sm:grid-cols-2" aria-label="Suggested actions">
          {cards.map((a) => (
            <li key={a.id} className="min-w-0">
              <button
                type="button"
                disabled={disabled}
                onClick={() => onPick(a.prompt)}
                className="flex min-h-[56px] w-full items-center gap-3 rounded-2xl bg-secondary/40 px-4 py-2.5 text-left transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{a.label}</span>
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

type ThreadProps = {
  conv: ConversationView | null;
  loading: boolean;
  problem: string | null;
  onRetry: () => void;
  run: RunView | null;
  sending: string | null;
  canDecide: boolean;
  accounts: AccountCapsView[];
  now: number;
  onRun: (r: RunView) => void;
  onOpenRun: (id: string) => void;
  onTask?: (t: TaskView) => void;
  onSay?: (text: string) => void;
  onScope?: () => void;
  /** R1595: Grant Access on an account step opens the agent's permissions; Select Account updates the chat's pick. */
  onGrant?: () => void;
  onPicked?: (ids: string[]) => void;
  sayDisabled?: boolean;
  layout?: Layout;
  /** The accounts picked in the composer: a change that reaches past them asks for one more yes on its card. */
  picked?: AccountCapsView[];
  older?: { hasMore: boolean; loading: boolean; onLoad: () => void } | null;
};

/**
 * R1554: one chat, turn by turn. R1565: a task's card sits under its latest answer. R1566: on a phone a card folds.
 * R1572: a conversation, not a log. Your messages on the right, the agent's on the left with a small avatar, in
 * markdown (links, lists, tables), grouped when they follow each other, with a time on hover and a divider when
 * turns are far apart. A run that only asks something is a question with quick answers, never an empty plan; its
 * answer goes in the same chat and the same task. Earlier messages load on request without moving what you read.
 */
export function ChatThread({ conv, loading, problem, onRetry, run, sending, canDecide, accounts, now, onRun, onOpenRun, onTask, onSay, onScope, onGrant, onPicked, sayDisabled = false, layout = "desktop", picked = [], older = null }: ThreadProps) {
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
  const rows = groupMessages(messages, now);
  const lastId = messages[messages.length - 1]?.id;

  return (
    <div className="py-4">
      {older?.hasMore && (
        <div className="mb-4 flex justify-center">
          <button type="button" className={SMALL_BTN} disabled={older.loading} onClick={older.onLoad} data-agent-older>
            {older.loading ? <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden /> : null}
            {older.loading ? "Loading earlier messages…" : "Load earlier messages"}
          </button>
        </div>
      )}
      <div role="log" aria-live="polite" aria-relevant="additions" aria-label={conv?.title ?? "New chat"}>
        <ol className="grid grid-cols-1">
          {rows.map(({ m, first, divider }) => {
            const rid = anchors.get(m.id);
            const item = rid ? runs.get(rid) : undefined;
            const tid = taskAt.get(m.id);
            const task = tid ? tasks.get(tid) : undefined;
            const shape = task ? taskShape(layout, cardKind(task)) : null;
            const current = rid && run?.id === rid ? run : null;
            const asking = current && isClarification(current) && m.id === lastId ? current : null;
            return (
              <li key={m.id} className={cn("grid min-w-0 scroll-mt-24 grid-cols-1 gap-3", first ? "mt-5 first:mt-0" : "mt-1.5")} data-agent-run={rid} data-agent-task={shape ? tid : undefined}>
                {divider && <p className="text-center text-[11px] font-medium text-muted-foreground" aria-hidden>{divider}</p>}
                {m.role === "user" ? <UserMessage text={m.text} at={m.createdAt} /> : <AgentMessage text={m.text} at={m.createdAt} role={m.role} avatar={first} />}
                {asking && <Clarification run={asking} accounts={accounts} disabled={sayDisabled || !!sending} onSay={(t) => onSay?.(t)} />}
                {current && showRunCard(current) ? (
                  <ExecCard shape={runShape(layout, current.status)} summary={runSummary(current)} title="Plan">
                    <RunCard run={current} canDecide={canDecide} onRun={onRun} now={now} accounts={accounts} />
                  </ExecCard>
                ) : rid && item && run?.id !== rid && showRunCard(item) ? (
                  <RunLine r={item} onOpen={() => onOpenRun(rid)} />
                ) : null}
                {task && onTask && shape && (
                  <ExecCard shape={shape} summary={taskSummary(task)} title={isRewrite(task.operation) ? "Review caption changes" : "Review this change"}>
                    <TaskCard task={task} disabled={sayDisabled || !!sending} canDecide={canDecide} onTask={onTask} onSay={(text) => onSay?.(text)} onScope={() => onScope?.()} picked={picked} accounts={accounts} onGrant={onGrant} onPicked={onPicked} />
                  </ExecCard>
                )}
              </li>
            );
          })}
          {sending && (
            <li className="mt-5 grid min-w-0 grid-cols-1 gap-3 first:mt-0">
              <UserMessage text={sending} at={null} />
              <div className="flex items-center gap-3 text-[13px] text-muted-foreground" role="status">
                <AgentAvatar />
                <span className="inline-flex items-center gap-1" aria-hidden>
                  {[0, 1, 2].map((i) => (
                    <span key={i} className="h-1.5 w-1.5 rounded-full bg-muted-foreground/70 motion-safe:animate-pulse" style={{ animationDelay: `${i * 160}ms` }} />
                  ))}
                </span>
                <span className="sr-only">The agent is working on it</span>
              </div>
            </li>
          )}
        </ol>
      </div>
    </div>
  );
}

function AgentAvatar() {
  return (
    <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center overflow-hidden rounded-full bg-secondary">
      <Pip size={22} mood="idle" />
    </span>
  );
}

const UserMessage = memo(function UserMessage({ text, at }: { text: string; at: string | null }) {
  return (
    <div className="group ml-auto flex min-w-0 max-w-[min(85%,40rem)] flex-col items-end">
      <div className="min-w-0 rounded-[20px] rounded-br-md bg-secondary px-4 py-2.5 text-[15px] leading-6">
        <span className="sr-only">You: </span>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
      </div>
      {at && <When at={at} className="mt-0.5 h-4 text-[11px] text-muted-foreground opacity-0 transition-opacity duration-menu group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100" />}
    </div>
  );
});

const AgentMessage = memo(function AgentMessage({ text, at, role, avatar }: { text: string; at: string | null; role: "user" | "agent" | "system"; avatar: boolean }) {
  return (
    <div className="group flex min-w-0 items-start gap-3">
      {avatar ? <AgentAvatar /> : <span aria-hidden className="w-7 shrink-0" />}
      <div className="min-w-0 flex-1 pt-0.5 text-[15px] leading-6">
        <span className="sr-only">{role === "agent" ? "Agent: " : "Outlly: "}</span>
        <Markdown text={text} />
        {at && <When at={at} className="mt-0.5 block h-4 text-[11px] text-muted-foreground opacity-0 transition-opacity duration-menu group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100" />}
      </div>
    </div>
  );
});

const QUICK = "inline-flex min-h-9 touch:min-h-11 items-center gap-2 rounded-full bg-secondary/60 px-3.5 text-[13px] font-medium hairline transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60";

/**
 * A run that is only asking: quick answers under the agent's question (date ranges for a "which posts" question, the
 * usable accounts for an "which account" one). Each is sent as a chat message, which answers the same task.
 */
function Clarification({ run, accounts, disabled, onSay }: { run: RunView; accounts: AccountCapsView[]; disabled: boolean; onSay: (text: string) => void }) {
  const usable = accounts.filter((a) => !accountChip(a).disabled);
  const forAccounts = usable.length > 1 && asksForAccounts(run.question);
  const replies = quickReplies(run.question);
  if (!forAccounts && !replies.length) return null;
  return (
    <div role="group" aria-label="Quick answers" className="flex flex-wrap gap-2 pl-10" data-agent-clarify={run.id}>
      {forAccounts
        ? usable.slice(0, 8).map((a) => (
            <button key={a.accountId} type="button" className={QUICK} disabled={disabled} onClick={() => onSay(accountAnswer("", [a]))} aria-label={`Use ${accountName(a)}`}>
              <PlatformGlyph platform={a.platform} className="h-4 w-4 shrink-0" />
              <span className="max-w-[12rem] truncate">{scopeName(a)}</span>
            </button>
          ))
        : replies.map((r) => (
            <button key={r} type="button" className={QUICK} disabled={disabled} onClick={() => onSay(r)}>{r}</button>
          ))}
    </div>
  );
}

function RunLine({ r, onOpen }: { r: RunListItem; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="ml-10 flex min-h-11 min-w-0 items-center gap-3 rounded-2xl bg-secondary/40 px-3.5 py-2 text-left text-[13px] transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      <StatusText tone={RUN_TONE[r.status]} label={RUN_LABEL[r.status]} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{r.stepsTotal > 0 ? `${r.stepsDone} of ${r.stepsTotal} steps done` : r.instruction}</span>
      <span className="shrink-0 font-medium">Details</span>
    </button>
  );
}
