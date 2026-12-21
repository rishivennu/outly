"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Sheet } from "@/components/shared/Sheet";
import { Skeleton } from "@/components/shared/Skeleton";
import { useToast } from "@/components/shared/Toast";
import { DOCK_BAR_LIFT } from "@/lib/nav-config";
import { isRunFinal } from "@/lib/agent/state-core";
import type { AgentHomeView, ConversationListItem, ConversationView, RunView, SendResult, SettingsView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, CARD, errText } from "./bits";
import { agentStatus, isLocked, panelCols, POLL_MS, quickActions, runOf, shouldPoll, shownRun, stoppable, unwrap } from "./agent-core";
import { AgentHeader } from "./AgentHeader";
import { AgentLocked } from "./AgentLocked";
import { ChatThread, Welcome } from "./ChatThread";
import { Composer } from "./Composer";
import { HistoryPanel } from "./HistoryPanel";
import { ReviewAccounts } from "./ReviewAccounts";
import { RunCard } from "./RunCard";
import { SidePanel, type SideTab } from "./SidePanel";
import { SettingsSheet } from "./SettingsSheet";

const MAX_MISSES = 5;
const PANELS_KEY = "outlly-agent-panels";
const RAIL_BTN = "relative grid h-11 w-11 place-items-center rounded-full text-muted-foreground transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const ASIDE = "hidden min-w-0 xl:sticky xl:top-4 xl:block xl:max-h-[calc(100dvh-2rem)] xl:overflow-y-auto xl:overscroll-contain";
const STICK = cn("sticky bottom-[var(--sa-float)] z-20 [html[data-app]_&]:bottom-[calc(var(--sa-b)+12px)] lg:bottom-4", DOCK_BAR_LIFT);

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

const WIDE = "(min-width: 1280px)";
const onWide = (cb: () => void) => {
  const m = window.matchMedia(WIDE);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};

/** Three panels from 1280px; below that history and the side panel are sheets. null on the server (CSS decides). */
function useWide(): boolean | null {
  return useSyncExternalStore(onWide, () => window.matchMedia(WIDE).matches, () => null);
}

/**
 * R1554: the Agent as a chat. History on the left, the conversation in the middle with each task's plan under the
 * turn that started it, approvals, activity, inbox and usage on the right. A refresh comes back to the running task
 * and its chat; every state shown is one the server answered.
 */
export function AgentView({ initial, linkedRun = null }: { initial: AgentHomeView | null; linkedRun?: string | null }) {
  const toast = useToast();
  const [home, setHome] = useState<AgentHomeView | null>(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const [run, setRun] = useState<RunView | null>(initial?.activeRun ?? null);
  const [conversationId, setConversationId] = useState<string | null>(initial?.activeRun?.conversationId ?? null);
  const [conv, setConv] = useState<ConversationView | null>(null);
  const [convLoading, setConvLoading] = useState(false);
  const [convProblem, setConvProblem] = useState<string | null>(null);
  const [convs, setConvs] = useState<ConversationListItem[]>(initial?.conversations ?? []);
  const [looseId, setLooseId] = useState<string | null>(initial?.activeRun && !initial.activeRun.conversationId ? initial.activeRun.id : null);
  const [tab, setTab] = useState<SideTab>("approvals");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [homeTick, setHomeTick] = useState(0);
  const [panels, setPanels] = useState({ history: true, side: true });
  const [drawer, setDrawer] = useState<"history" | "side" | null>(null);
  const [fill, setFill] = useState<{ text: string; n: number } | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [askStop, setAskStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const pinned = useRef<string | null>(linkedRun);
  const convRef = useRef<string | null>(conversationId);
  const runRef = useRef<string | null>(run?.id ?? null);
  runRef.current = run?.id ?? null;
  const visible = useVisible();
  const now = useNow();
  const wide = useWide();

  useEffect(() => {
    try {
      const p = JSON.parse(localStorage.getItem(PANELS_KEY) ?? "null") as { history?: unknown; side?: unknown } | null;
      if (p) setPanels({ history: p.history !== false, side: p.side !== false });
    } catch {
      /* a bad saved value keeps both panels open */
    }
  }, []);

  useEffect(() => {
    if (wide) setDrawer(null);
  }, [wide]);

  const toggle = (k: "history" | "side") =>
    setPanels((p) => {
      const next = { ...p, [k]: !p[k] };
      try {
        localStorage.setItem(PANELS_KEY, JSON.stringify(next));
      } catch {
        /* private mode: the choice lasts this visit */
      }
      return next;
    });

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

  const loadList = useCallback(async () => {
    try {
      setConvs(unwrap<ConversationListItem[]>(await agentApi<unknown>("/api/agent/conversations"), "conversations") ?? []);
    } catch {
      /* the list keeps what home last said; the next refresh tries again */
    }
  }, []);

  useEffect(() => {
    if (!initial) void refresh();
    void loadList();
  }, [initial, refresh, loadList]);

  const [misses, setMisses] = useState(0);
  const openConvRef = useRef<(id: string) => void>(() => {});
  const open = useCallback(async (id: string, quiet: boolean) => {
    pinned.current = id;
    try {
      const v = runOf(await agentApi(`/api/agent/runs/${encodeURIComponent(id)}`));
      if (pinned.current !== id) return;
      if (v) {
        setMisses(0);
        setRun(v);
        if (v.conversationId && v.conversationId !== convRef.current) openConvRef.current(v.conversationId);
        setLooseId(v.conversationId ? null : v.id);
      } else if (quiet) pinned.current = null;
    } catch (e) {
      if (pinned.current !== id) return;
      // A stale notification link quietly leaves the card on the active run.
      if (quiet) pinned.current = null;
      else toast(errText(e), "error");
    }
  }, [toast]);

  const loadConv = useCallback(async (id: string) => {
    setConvLoading(true);
    try {
      const v = unwrap<ConversationView>(await agentApi<unknown>(`/api/agent/conversations/${encodeURIComponent(id)}`), "conversation");
      if (convRef.current !== id) return;
      setConv(v);
      setConvProblem(null);
      // Coming back to a chat brings back its task that is still going, with its live steps.
      const live = [...(v.runs ?? [])].reverse().find((r) => !isRunFinal(r.status));
      if (live && live.id !== runRef.current) void open(live.id, true);
    } catch (e) {
      if (convRef.current === id) setConvProblem(errText(e));
    } finally {
      if (convRef.current === id) setConvLoading(false);
    }
  }, [open]);

  const openConv = useCallback((id: string) => {
    convRef.current = id;
    setConversationId(id);
    setConv(null);
    setConvProblem(null);
    setSending(null);
    setDrawer(null);
    void loadConv(id);
  }, [loadConv]);
  openConvRef.current = openConv;

  const newChat = () => {
    convRef.current = null;
    setConversationId(null);
    setConv(null);
    setConvProblem(null);
    setSending(null);
    setLooseId(null);
    setDrawer(null);
    pinned.current = null;
  };

  useEffect(() => {
    if (conversationId) void loadConv(conversationId);
    // The first paint's chat only; later chats load through openConv.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
        <AgentHeader status={{ state: "active", label: problem ? "Can't load right now" : "Loading", tone: "idle", line: problem ?? "Reading the agent's state." }} stoppedAt={null} canDecide={false} onChanged={() => void refresh()} onSettings={null} />
        {problem ? (
          <div className={cn(CARD, "mt-6")}>
            <p className="text-sm text-destructive">{problem}</p>
            <Button variant="subtle" size="sm" className="mt-3" onClick={() => void refresh()}>Try again</Button>
          </div>
        ) : (
          <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(220px,280px)_minmax(0,1fr)_minmax(300px,380px)]">
            <Skeleton className="hidden h-64 rounded-[24px] xl:block" />
            <Skeleton className="h-64 rounded-[24px]" />
            <Skeleton className="hidden h-64 rounded-[24px] xl:block" />
          </div>
        )}
      </div>
    );
  }

  const { settings, access } = home;
  const live = run && !isRunFinal(run.status) ? run : null;
  const agent = agentStatus({ settings, access, run: live, pendingApprovals: home.approvals.pending });
  const locked = isLocked(access);
  const stopped = !!settings.stoppedAt;
  const composerWhy = stopped
    ? "The agent is paused. Activate it to send new instructions."
    : !access.ok
      ? access.reason
      : !settings.enabled
        ? "The agent is off. Turn it on in Settings."
        : conv?.archived
          ? "This chat is archived. Bring it back from Archived to continue it, or start a new chat."
          : null;
  const actions = quickActions(home.accounts);
  const loose = run && looseId === run.id && !(conv?.runs ?? []).some((r) => r.id === run.id) ? run : null;
  const stopRun = stoppable(run, conversationId) ? run : null;

  const onSent = (r: SendResult, cid: string, created: boolean) => {
    // An answer that lands after the creator opened another chat only refreshes the lists; that chat stays on screen.
    if (cid !== convRef.current && !(created && convRef.current === null)) {
      void refresh();
      void loadList();
      return;
    }
    setSending(null);
    const fresh = cid !== convRef.current;
    convRef.current = cid;
    setConversationId(cid);
    setConv((c) => {
      const base: ConversationView = c && !fresh ? c : { id: cid, title: r.message.text.slice(0, 60), createdAt: r.message.createdAt, updatedAt: r.message.createdAt, messages: [], runs: [] };
      const have = new Set(base.messages.map((m) => m.id));
      const messages = [...base.messages, ...[r.message, r.reply].filter((m): m is NonNullable<typeof m> => !!m && !have.has(m.id))];
      const runs = r.run && !(base.runs ?? []).some((x) => x.id === r.run!.id) ? [...(base.runs ?? []), r.run] : base.runs;
      return { ...base, messages, runs };
    });
    if (r.run) {
      pinned.current = null;
      setLooseId(null);
      setRun(r.run);
    }
    void refresh();
    void loadList();
  };

  // Anything done in the run card (a decision, a retry, a cancel) also changes the lists beside it.
  const onRun = (next: RunView) => {
    setRun(next);
    void refresh();
  };

  const onSaved = (s: SettingsView) => setHome((h) => (h ? { ...h, settings: s } : h));

  const onListChanged = (removedId?: string, updated?: ConversationListItem) => {
    if (removedId && removedId === convRef.current) newChat();
    if (updated) setConv((c) => (c && c.id === updated.id ? { ...c, title: updated.title, archived: updated.archived } : c));
    void loadList();
    void refresh();
  };

  const stopTask = async () => {
    if (!stopRun) return setAskStop(false);
    setStopping(true);
    try {
      const r = await agentApi(`/api/agent/runs/${encodeURIComponent(stopRun.id)}/cancel`, { method: "POST", json: {} });
      setRun(runOf(r) ?? runOf(await agentApi(`/api/agent/runs/${encodeURIComponent(stopRun.id)}`)) ?? stopRun);
      toast("Task stopped. Anything already published or sent stays as it is.", "ok");
      setAskStop(false);
      void refresh();
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setStopping(false);
    }
  };

  const history = (
    <HistoryPanel conversations={convs} runs={home.runs} activeId={conversationId} runId={run?.id ?? null} now={now} onOpen={openConv} onNew={newChat} onOpenRun={(id) => (setDrawer(null), void open(id, false))} onChanged={onListChanged} />
  );
  const side = <SidePanel home={home} tab={tab} onTab={setTab} homeTick={homeTick} now={now} onRefresh={() => void refresh()} />;

  return (
    <div className="page-frame pb-20">
      <AgentHeader status={agent} stoppedAt={settings.stoppedAt} canDecide={access.canDecide} onChanged={() => void refresh()} onSettings={locked ? null : () => setSettingsOpen(true)} onHistory={locked ? null : () => setDrawer("history")} onPanel={locked ? null : () => setDrawer("side")} pending={home.approvals.pending} />
      {locked ? (
        <AgentLocked reason={access.reason} aiOff={!access.aiOn} />
      ) : (
        <div className={cn("mt-6 grid grid-cols-1 items-start gap-4", panelCols(panels.history, panels.side))}>
          {wide !== false && (
            <aside className={ASIDE} aria-label="Chats and tasks" data-lenis-prevent>
              {panels.history ? (
                <div className={cn(CARD, "p-3 sm:p-3")}>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h2 className="px-1 text-[15px] font-semibold tracking-tight">Chats</h2>
                    <button type="button" className={RAIL_BTN} aria-label="Hide chats" aria-expanded="true" onClick={() => toggle("history")}>
                      <PanelLeftClose className="h-5 w-5" aria-hidden />
                    </button>
                  </div>
                  {history}
                </div>
              ) : (
                <div className="flex flex-col items-center gap-1 rounded-[24px] bg-card py-2 hairline">
                  <button type="button" className={RAIL_BTN} aria-label="Show chats" aria-expanded="false" onClick={() => toggle("history")}>
                    <PanelLeftOpen className="h-5 w-5" aria-hidden />
                  </button>
                  <button type="button" className={RAIL_BTN} aria-label="New chat" onClick={newChat}>
                    <Plus className="h-5 w-5" aria-hidden />
                  </button>
                </div>
              )}
            </aside>
          )}

          <div className="flex min-h-[calc(100dvh-14rem)] min-w-0 flex-col">
            <ReviewAccounts accounts={home.accounts} owner={access.role === "owner"} />
            {loose && (
              <div className="mt-4">
                <RunCard run={loose} canDecide={access.canDecide} onRun={onRun} now={now} accounts={home.accounts} />
              </div>
            )}
            {conversationId || sending ? (
              <ChatThread conv={conv} loading={convLoading} problem={convProblem} onRetry={() => conversationId && void loadConv(conversationId)} run={run} sending={sending} canDecide={access.canDecide} accounts={home.accounts} now={now} onRun={onRun} onOpenRun={(id) => void open(id, false)} />
            ) : (
              <Welcome actions={actions} disabled={!!composerWhy} onPick={(text) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1 }))} />
            )}
            <div className={cn(STICK, "mt-auto pt-3")}>
              <Composer accounts={home.accounts} conversationId={conversationId} disabled={!!composerWhy} disabledWhy={composerWhy} onSent={onSent} onSending={setSending} fill={fill} stopRun={stopRun} onStop={() => setAskStop(true)} />
            </div>
          </div>

          {wide !== false && (
            <aside className={ASIDE} aria-label="Approvals, activity, inbox and usage" data-lenis-prevent>
              {panels.side ? (
                <div className={cn(CARD, "p-3 sm:p-4")}>
                  <div className="mb-2 flex justify-end">
                    <button type="button" className={RAIL_BTN} aria-label="Hide the side panel" aria-expanded="true" onClick={() => toggle("side")}>
                      <PanelRightClose className="h-5 w-5" aria-hidden />
                    </button>
                  </div>
                  {side}
                </div>
              ) : (
                <div className="flex flex-col items-center gap-1 rounded-[24px] bg-card py-2 hairline">
                  <button type="button" className={RAIL_BTN} aria-label={home.approvals.pending > 0 ? `Show the side panel, ${home.approvals.pending} approvals waiting` : "Show the side panel"} aria-expanded="false" onClick={() => toggle("side")}>
                    <PanelRightOpen className="h-5 w-5" aria-hidden />
                    {home.approvals.pending > 0 && <span aria-hidden className="absolute -right-0.5 -top-0.5 rounded-full bg-warning px-1.5 text-[11px] font-semibold tabular-nums text-background">{home.approvals.pending}</span>}
                  </button>
                </div>
              )}
            </aside>
          )}
        </div>
      )}

      <Sheet open={drawer === "history"} onOpenChange={(o) => setDrawer(o ? "history" : null)} title="Chats and tasks">
        <div className="pt-2">{history}</div>
      </Sheet>
      <Sheet open={drawer === "side"} onOpenChange={(o) => setDrawer(o ? "side" : null)} title="Approvals and activity">
        <div className="pt-2">{side}</div>
      </Sheet>
      <SettingsSheet open={settingsOpen} onOpenChange={setSettingsOpen} settings={settings} accounts={home.accounts} canDecide={access.canDecide} onSaved={onSaved} />
      <ConfirmDialog
        open={askStop}
        onOpenChange={(o) => !stopping && setAskStop(o)}
        title="Stop this task?"
        body="Steps that have not run yet are cancelled. Anything already published or sent stays as it is."
        confirmLabel="Stop task"
        cancelLabel="Keep it going"
        busy={stopping}
        onConfirm={stopTask}
      />
    </div>
  );
}
