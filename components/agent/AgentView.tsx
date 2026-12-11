"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/shared/Skeleton";
import { useToast } from "@/components/shared/Toast";
import { isRunFinal, RUN_LABEL } from "@/lib/agent/state-core";
import type { AgentHomeView, RunView, SendResult, SettingsView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, CARD, errText, StatusText } from "./bits";
import { agentPill, isLocked, POLL_MS, RUN_TONE, runOf, shouldPoll, shownRun } from "./agent-core";
import { AgentHeader } from "./AgentHeader";
import { AgentLocked } from "./AgentLocked";
import { Composer } from "./Composer";
import { RunCard } from "./RunCard";
import { ActivityList, ApprovalsList, UsageStrip } from "./Panels";
import { InboxPanel } from "./InboxPanel";
import { SettingsSheet } from "./SettingsSheet";

type Tab = "approvals" | "inbox" | "activity";
const MAX_MISSES = 5;
const TAB = "inline-flex min-h-[36px] touch:min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full px-3 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

function useVisible() {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    on();
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return visible;
}

/** A clock for "expired" checks, ticking once a minute (not on every render). */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export function AgentView({ initial, linkedRun = null, autoReplies = false }: { initial: AgentHomeView | null; linkedRun?: string | null; autoReplies?: boolean }) {
  const toast = useToast();
  const [home, setHome] = useState<AgentHomeView | null>(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const [run, setRun] = useState<RunView | null>(initial?.activeRun ?? null);
  const [conversationId, setConversationId] = useState<string | null>(initial?.conversations[0]?.id ?? null);
  const [reply, setReply] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("approvals");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [homeTick, setHomeTick] = useState(0);
  const pinned = useRef<string | null>(linkedRun);
  const visible = useVisible();
  const now = useNow();

  const refresh = useCallback(async () => {
    try {
      const h = await agentApi<AgentHomeView>("/api/agent/home");
      setHome(h);
      setProblem(null);
      setHomeTick((n) => n + 1);
      setRun((r) => shownRun(r, h.activeRun, pinned.current));
    } catch (e) {
      setProblem(errText(e));
    }
  }, []);

  useEffect(() => {
    if (!initial) void refresh();
  }, [initial, refresh]);

  const [misses, setMisses] = useState(0);
  const open = useCallback(async (id: string, quiet: boolean) => {
    pinned.current = id;
    try {
      const v = runOf(await agentApi(`/api/agent/runs/${encodeURIComponent(id)}`));
      if (pinned.current !== id) return;
      if (v) {
        setMisses(0);
        setRun(v);
      } else if (quiet) pinned.current = null;
    } catch (e) {
      if (pinned.current !== id) return;
      // A stale notification link quietly leaves the card on the active run.
      if (quiet) pinned.current = null;
      else toast(errText(e), "error");
    }
  }, [toast]);

  useEffect(() => {
    if (linkedRun) void open(linkedRun, true);
  }, [linkedRun, open]);

  // While a run is working and the tab can be seen: nudge the engine, then read the run. Final states stop it.
  const status = run?.status ?? null;
  const runId = run?.id ?? null;
  useEffect(() => {
    if (!runId || !shouldPoll(status, visible) || misses >= MAX_MISSES) return;
    let off = false;
    const t = setTimeout(async () => {
      try {
        const adv = runOf(await agentApi(`/api/agent/runs/${encodeURIComponent(runId)}/advance`, { method: "POST", json: {} }).catch(() => null));
        const next = adv ?? runOf(await agentApi(`/api/agent/runs/${encodeURIComponent(runId)}`));
        if (off || !next) return;
        setMisses(0);
        setRun(next);
        if (!shouldPoll(next.status, true)) void refresh();
      } catch (e) {
        if (off) return;
        // A missed read is tried again on the next tick; after a few in a row the page says so once and waits.
        setMisses((n) => {
          if (n + 1 >= MAX_MISSES) toast(`${errText(e)} Reload the page to see the latest.`, "error");
          return n + 1;
        });
      }
    }, POLL_MS);
    return () => {
      off = true;
      clearTimeout(t);
    };
    // `run` changes on every answer, so each answer schedules exactly one next tick.
  }, [runId, status, visible, run, misses, refresh, toast]);

  if (!home) {
    return (
      <div className="page-frame pb-20">
        <AgentHeader pill={{ label: problem ? "Can't load right now" : "Loading", tone: "idle" }} stoppedAt={null} stopReason={null} canDecide={false} onChanged={() => void refresh()} onSettings={null} />
        {problem ? (
          <div className={cn(CARD, "mt-6")}>
            <p className="text-sm text-destructive">{problem}</p>
            <Button variant="subtle" size="sm" className="mt-3" onClick={() => void refresh()}>Try again</Button>
          </div>
        ) : (
          <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
            <Skeleton className="h-64 rounded-[24px]" />
            <Skeleton className="h-64 rounded-[24px]" />
          </div>
        )}
      </div>
    );
  }

  const { settings, access } = home;
  const pill = agentPill({ settings, access, run: run && !isRunFinal(run.status) ? run : null });
  const locked = isLocked(access);
  const stopped = !!settings.stoppedAt;
  const composerWhy = stopped ? "The agent is stopped. Reactivate it to send new instructions." : !access.ok ? access.reason : !settings.enabled ? "The agent is off. Turn it on in Settings." : null;

  const onSent = (r: SendResult, cid: string) => {
    setConversationId(cid);
    setReply(r.reply?.text ?? null);
    if (r.run) {
      pinned.current = null;
      setRun(r.run);
    }
    void refresh();
  };

  // Anything done in the run card (a decision, a retry, a cancel) also changes the lists beside it.
  const onRun = (next: RunView) => {
    setRun(next);
    void refresh();
  };

  const onSaved = (s: SettingsView) => setHome((h) => (h ? { ...h, settings: s } : h));

  return (
    <div className="page-frame pb-20">
      <AgentHeader pill={pill} stoppedAt={settings.stoppedAt} stopReason={settings.stopReason} canDecide={access.canDecide} onChanged={() => void refresh()} onSettings={locked ? null : () => setSettingsOpen(true)} autoReplies={autoReplies} />
      {locked ? (
        <AgentLocked reason={access.reason} aiOff={!access.aiOn} />
      ) : (
        <div className="mt-6 grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
          <div className="grid grid-cols-1 min-w-0 gap-4">
            <Composer accounts={home.accounts} conversationId={conversationId} disabled={!!composerWhy} disabledWhy={composerWhy} onSent={onSent} />
            {reply && (
              <p className={cn(CARD, "text-sm")} role="status">
                <span className="font-semibold">Agent: </span>
                <span className="[overflow-wrap:anywhere]">{reply}</span>
              </p>
            )}
            {run && <RunCard run={run} canDecide={access.canDecide} onRun={onRun} now={now} />}
            {home.runs.length > 0 && (
              <section className={CARD} aria-labelledby="agent-recent">
                <h2 id="agent-recent" className="text-[15px] font-semibold tracking-tight">Recent runs</h2>
                <ul className="mt-3 grid grid-cols-1 gap-1">
                  {home.runs.map((r) => {
                    const shown = r.id === run?.id;
                    return (
                      <li key={r.id}>
                        <button
                          type="button"
                          aria-current={shown ? "true" : undefined}
                          className={cn(
                            "flex min-h-11 w-full items-center gap-3 rounded-2xl px-2 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring",
                            shown ? "bg-secondary/60 font-medium" : "[@media(hover:hover)]:hover:bg-secondary/50",
                          )}
                          onClick={() => !shown && void open(r.id, false)}
                        >
                          <span className="min-w-0 flex-1 truncate">{r.instruction}</span>
                          <StatusText tone={RUN_TONE[r.status]} label={RUN_LABEL[r.status]} className="shrink-0 whitespace-nowrap text-[12px] text-muted-foreground" />
                          <span className="hidden shrink-0 text-[12px] tabular-nums text-muted-foreground sm:inline">{r.stepsDone}/{r.stepsTotal}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </div>

          <div className="grid grid-cols-1 min-w-0 gap-4">
            <section className={CARD} aria-label="Approvals, inbox and activity">
              <div role="tablist" aria-label="Agent sections" className="flex gap-1 rounded-full bg-secondary/60 p-1 hairline">
                {(["approvals", "inbox", "activity"] as const).map((t) => (
                  <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn(TAB, tab === t ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}>
                    {t === "approvals" ? "Approvals" : t === "inbox" ? "Inbox" : "Activity"}
                    {t === "approvals" && home.approvals.pending > 0 && <span className="rounded-full bg-warning/20 px-1.5 text-[12px] tabular-nums text-warning-ink">{home.approvals.pending}</span>}
                  </button>
                ))}
              </div>
              <div className="mt-4" role="tabpanel">
                {tab === "approvals" && <ApprovalsList key={homeTick} initial={home.approvals.first} canDecide={access.canDecide} now={now} onDecided={() => void refresh()} />}
                {tab === "inbox" && <InboxPanel canDecide={access.canDecide} />}
                {tab === "activity" && <ActivityList key={homeTick} initial={home.activity} />}
              </div>
            </section>
            <UsageStrip usage={home.usage} />
          </div>
        </div>
      )}
      <SettingsSheet open={settingsOpen} onOpenChange={setSettingsOpen} settings={settings} accounts={home.accounts} canDecide={access.canDecide} onSaved={onSaved} />
    </div>
  );
}
