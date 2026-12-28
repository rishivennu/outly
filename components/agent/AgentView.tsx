"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowDown, Pin, PinOff, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Sheet } from "@/components/shared/Sheet";
import { Skeleton } from "@/components/shared/Skeleton";
import { useToast } from "@/components/shared/Toast";
import { isRunActive, isRunFinal } from "@/lib/agent/state-core";
import { modeOf, scopeLine } from "@/lib/agent/scope-core";
import { chatTitle } from "@/lib/agent/title-core";
import type { AgentHomeView, ConversationListItem, ConversationView, RunView, SendResult, SettingsView, TaskView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { keyboardNow, useKeyboardOpen } from "@/lib/use-mobile-keyboard";
import { agentApi, CARD, errText, SMALL_BTN, StatusText } from "./bits";
import { agentStatus, isLocked, newClientKey, POLL_MS, quickActions, runOf, shouldPoll, shownRun, stoppable, unwrap } from "./agent-core";
import { isTaskLive, mergeTask, stopText } from "./task-card-core";
import { AgentControlBar } from "./AgentControlBar";
import { AgentHeader, HEAD_BTN } from "./AgentHeader";
import { AgentLocked } from "./AgentLocked";
import { ChatThread, Welcome } from "./ChatThread";
import { Composer } from "./Composer";
import { HistoryPanel } from "./HistoryPanel";
import { PermissionIndicator } from "./ReviewAccounts";
import { RunCard } from "./RunCard";
import { SidePanel, type SideTab } from "./SidePanel";
import { SettingsSheet, type SettingsTab } from "./SettingsSheet";
import { activeWork, layoutOf, mentionOptions, messageSuggestions, PHONE, stoppableTask, suggestions, toggleSide, welcomeActions, workActive, type Hand, type WorkspaceContext } from "./workspace-core";
import { activityOpen, automation, availability, composerBlock, composerNote, keepOffset, mergeOlder, nearBottom, readPanels2, welcomeCards, workspaceHeight, type Panels } from "./chat-core";

const MAX_MISSES = 5;
export const PANELS_KEY = "outlly-agent-panels";
const PANEL_IN = "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200";
/** Messages and the composer keep one comfortable reading width in the middle of the chat column. */
const READ_COL = "mx-auto w-full min-w-0 max-w-[50rem] px-3 sm:px-5";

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

/** Three columns from 1280px; below that the chat list and activity are drawers. null on the server (CSS decides). */
function useWide(): boolean | null {
  return useSyncExternalStore(onWide, () => window.matchMedia(WIDE).matches, () => null);
}

const onPhone = (cb: () => void) => {
  const m = window.matchMedia(PHONE);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};

/** A phone folds the execution cards and opens approvals in a bottom sheet. null on the server (cards in full). */
function usePhone(): boolean | null {
  return useSyncExternalStore(onPhone, () => window.matchMedia(PHONE).matches, () => null);
}

/**
 * The workspace is exactly the room between the page's top bars and its bottom room (a phone's tab bar, the dock),
 * so the page never scrolls; only the messages do.
 * R1574: measured only while no phone keyboard is open. An open one pins the workspace to the visible viewport in CSS
 * (html[data-kb="open"], app/keyboard.css): the messages shrink, the composer sits on the keyboard, and closing it
 * hands back this same height, so nothing jumps and no keyboard math mixes page and screen coordinates.
 */
/** R1615: the top of the phone's floating tab bar (web or installed app) when one is showing, else null. */
function tabBarTop(): number | null {
  for (const el of document.querySelectorAll<HTMLElement>("nav.mtab, nav.app-tabbar")) {
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.top > window.innerHeight / 2 && getComputedStyle(el).position === "fixed") return r.top;
  }
  return null;
}

function useFitHeight(ref: React.RefObject<HTMLElement | null>, on: boolean): number | null {
  const [h, setH] = useState<number | null>(null);
  const typing = useKeyboardOpen();
  useLayoutEffect(() => {
    if (!on || typing) return;
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (keyboardNow().open) return;
        const main = document.getElementById("main");
        // R1615: on a phone the room below is where the floating tab bar really starts (plus a hair of air), not the
        // page's reserved padding, which is taller and left the chat floating above an empty band.
        const bar = tabBarTop();
        const bottomRoom = bar !== null ? window.innerHeight - bar + 4 : main ? parseFloat(getComputedStyle(main).paddingBottom) || 0 : 0;
        const top = el.getBoundingClientRect().top + window.scrollY;
        setH(workspaceHeight({ viewport: window.innerHeight, top, bottomRoom }));
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    // R1615: a banner or bar above that goes away moves the workspace up without resizing the body; main grows.
    const main = document.getElementById("main");
    if (main) ro.observe(main);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref, on, typing]);
  return h;
}

/**
 * R1554: the Agent as a chat. R1566: a workspace with suggested actions and "@" mentions from /api/agent/workspace.
 *
 * R1572: a full-height workspace. The page itself never scrolls: a slim header, then the chat list (collapsible, no
 * rail left behind), the conversation (its own scroller, with the composer under it, never over it) and the activity
 * panel, which opens while there is work to watch or decide, stays closed once closed by hand, and can be pinned.
 * The chat follows new messages only while you are at the latest; otherwise a button takes you there. Earlier
 * messages load on top without moving what you read. Pausing automation never takes the chat away.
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
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("automation");
  const [homeTick, setHomeTick] = useState(0);
  const [prefs, setPrefs] = useState<Panels>({ history: true, side: true, pin: false });
  const [hand, setHand] = useState<Hand>(null);
  const [ctx, setCtx] = useState<WorkspaceContext | null>(null);
  const [stoppingTask, setStoppingTask] = useState(false);
  const [drawer, setDrawer] = useState<"history" | "side" | null>(null);
  const [fill, setFill] = useState<{ text: string; n: number } | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [askStop, setAskStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [olderLoading, setOlderLoading] = useState(false);
  const [atLatest, setAtLatest] = useState(true);
  const pinned = useRef<string | null>(linkedRun);
  const convRef = useRef<string | null>(conversationId);
  const runRef = useRef<string | null>(run?.id ?? null);
  runRef.current = run?.id ?? null;
  const visible = useVisible();
  const now = useNow();
  const wide = useWide();
  const phone = usePhone();
  const layout = layoutOf(wide, phone);
  const shell = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // Whether the list is at the latest message; read on every scroll, so following never fights the reader.
  const stick = useRef(true);
  const restore = useRef<{ scrollTop: number; scrollHeight: number } | null>(null);
  const olderBusy = useRef(false);
  // While a smooth scroll to the latest runs, its own scroll events do not count as the reader leaving the end.
  const gliding = useRef(false);
  const height = useFitHeight(shell, !!home && !isLocked(home.access));

  useEffect(() => {
    try {
      setPrefs(readPanels2(localStorage.getItem(PANELS_KEY)));
    } catch {
      /* storage is blocked: the defaults stay */
    }
  }, []);

  useEffect(() => {
    if (wide) setDrawer(null);
  }, [wide]);

  const keep = (change: Partial<Panels>) =>
    setPrefs((p) => {
      const next = { ...p, ...change };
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

  // What may be offered (tools, real counts, batches). Read again whenever the home state was read again.
  const canAsk = !!home && !isLocked(home.access);
  useEffect(() => {
    if (!canAsk) return;
    let off = false;
    agentApi<WorkspaceContext>("/api/agent/workspace")
      .then((c) => {
        if (!off && c && Array.isArray(c.tools) && c.counts) setCtx(c);
      })
      .catch(() => {
        /* nothing is suggested until a read works; typing is never blocked by this */
      });
    return () => {
      off = true;
    };
  }, [canAsk, homeTick]);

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
      // R1574: the chat's own accounts come back with it (none saved = all accounts).
      setPicked(v.accountIds ?? []);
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
    stick.current = true;
    setAtLatest(true);
    setConversationId(id);
    setConv(null);
    setConvProblem(null);
    setSending(null);
    setPicked([]);
    setDrawer(null);
    void loadConv(id);
  }, [loadConv]);
  openConvRef.current = openConv;

  const newChat = () => {
    convRef.current = null;
    stick.current = true;
    setAtLatest(true);
    setConversationId(null);
    setConv(null);
    setConvProblem(null);
    setSending(null);
    setLooseId(null);
    setPicked([]);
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

  /* ---------------------------------------------------------------- scrolling */

  const toLatest = useCallback((smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const glide = smooth && !still;
    if (glide) {
      gliding.current = true;
      const end = () => (gliding.current = false);
      el.addEventListener("scrollend", end, { once: true });
      setTimeout(end, 900);
    }
    el.scrollTo({ top: el.scrollHeight, behavior: glide ? "smooth" : "auto" });
    stick.current = true;
    setAtLatest(true);
  }, []);

  // New messages, a new answer on its way, a chat opened: follow them only if the reader is at the latest.
  // The welcome is read from the top: on a short screen its question would otherwise sit above the fold.
  const count = conv?.messages.length ?? 0;
  const blank = useRef(true);
  blank.current = !conversationId && !sending;
  useLayoutEffect(() => {
    if (blank.current) {
      const el = scroller.current;
      if (el) el.scrollTop = 0;
      return;
    }
    if (restore.current) {
      const el = scroller.current;
      if (el) el.scrollTop = keepOffset(restore.current, el.scrollHeight);
      restore.current = null;
      return;
    }
    if (stick.current) toLatest();
  }, [count, sending, conv?.id, toLatest]);

  // A card that grows (a plan's steps arriving, a preview opened), or the list itself getting shorter (a phone
  // keyboard, the composer growing), keeps the latest in view only while it was in view; otherwise the Latest button
  // says there is more below.
  const shellOn = !!home && !isLocked(home.access);
  useEffect(() => {
    const inner = content.current;
    const box = scroller.current;
    if (!inner || !box) return;
    const ro = new ResizeObserver(() => {
      const el = scroller.current;
      if (!el || restore.current || blank.current) return;
      if (stick.current) el.scrollTop = el.scrollHeight;
      else setAtLatest(nearBottom(el));
    });
    ro.observe(inner);
    ro.observe(box);
    return () => ro.disconnect();
  }, [shellOn, conversationId]);

  const loadOlder = useCallback(async () => {
    const c = conv;
    const el = scroller.current;
    const first = c?.messages[0];
    if (!c || !c.hasMore || !first || olderBusy.current) return;
    olderBusy.current = true;
    setOlderLoading(true);
    try {
      const v = unwrap<ConversationView>(await agentApi<unknown>(`/api/agent/conversations/${encodeURIComponent(c.id)}?before=${encodeURIComponent(first.id)}`), "conversation");
      if (convRef.current !== c.id) return;
      // Only a page that really adds messages moves the list; a page of repeats leaves the scroll alone.
      const have = new Set(c.messages.map((m) => m.id));
      if (el && v.messages.some((m) => !have.has(m.id))) restore.current = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight };
      setConv((cur) =>
        cur && cur.id === v.id
          ? { ...cur, messages: mergeOlder(v.messages, cur.messages), runs: mergeOlder(v.runs ?? [], cur.runs ?? []), tasks: mergeOlder(v.tasks ?? [], cur.tasks ?? []), hasMore: !!v.hasMore }
          : cur,
      );
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      olderBusy.current = false;
      setOlderLoading(false);
    }
  }, [conv, toast]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el || gliding.current) return;
    const at = nearBottom(el);
    stick.current = at;
    if (at !== atLatest) setAtLatest(at);
    if (el.scrollTop < 120 && conv?.hasMore && !olderBusy.current) void loadOlder();
  };

  if (!home) {
    return (
      <div className="page-frame frame-wide pb-6">
        <AgentHeader status={{ state: "active", label: problem ? "Can't load right now" : "Loading", tone: "idle", line: problem ?? "Reading the agent's state." }} stoppedAt={null} canDecide={false} onChanged={() => void refresh()} onSettings={null} />
        {problem ? (
          <div className={cn(CARD, "mt-4")}>
            <p className="text-sm text-destructive">{problem}</p>
            <Button variant="subtle" size="sm" className="mt-3" onClick={() => void refresh()}>Try again</Button>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[264px_minmax(0,1fr)]">
            <Skeleton className="hidden h-[60dvh] rounded-[20px] xl:block" />
            <Skeleton className="h-[60dvh] rounded-[20px]" />
          </div>
        )}
      </div>
    );
  }

  const { settings, access } = home;
  const live = run && !isRunFinal(run.status) ? run : null;
  const agent = agentStatus({ settings, access, run: live, pendingApprovals: home.approvals.pending });
  const locked = isLocked(access);
  // R1575: only a run that is planning, queued or running is "Working"; a paused or waiting one is not.
  const working = !!live && isRunActive(live.status);
  const avail = availability(access, working);
  const auto = automation(settings, access);
  const block = composerBlock(access, !!conv?.archived);
  const note = composerNote(auto, access);
  const actions = welcomeActions(quickActions(home.accounts), ctx?.tools);
  const loose = run && looseId === run.id && !(conv?.runs ?? []).some((r) => r.id === run.id) ? run : null;
  const stopRun = stoppable(run, conversationId) ? run : null;
  const work = activeWork({ run, conversationId, tasks: conv?.tasks });
  const taskToStop = stopRun ? null : stoppableTask(conv?.tasks);
  const busyNow = workActive({ run: live ?? home.activeRun, tasks: conv?.tasks, pending: home.approvals.pending });
  const sideShown = activityOpen(prefs, busyNow, hand);
  const offered = suggestions(ctx, home.accounts, access);
  const mentions = mentionOptions({ accounts: home.accounts, batches: ctx?.batches, counts: ctx?.counts });
  const pickedAccounts = home.accounts.filter((a) => picked.includes(a.accountId));
  const inChat = !!(conversationId || sending);
  const cards = welcomeCards(offered, actions);
  const fillWith = (text: string) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1 }));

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
      const base: ConversationView = c && !fresh ? c : { id: cid, title: chatTitle(r.message.text), createdAt: r.message.createdAt, updatedAt: r.message.createdAt, messages: [], runs: [] };
      const have = new Set(base.messages.map((m) => m.id));
      const messages = [...base.messages, ...[r.message, r.reply].filter((m): m is NonNullable<typeof m> => !!m && !have.has(m.id))];
      const runs = r.run ? [...(base.runs ?? []).filter((x) => x.id !== r.run!.id), r.run] : base.runs;
      // R1565: a turn about existing posts answers with its task; the card under it reads from here.
      const tasks = r.task ? mergeTask(base.tasks, r.task) : base.tasks;
      return { ...base, messages, runs, tasks };
    });
    if (r.run) {
      pinned.current = null;
      setLooseId(null);
      setRun(r.run);
    }
    // R1574: "switch to my YouTube account" changed the chat's accounts; the bar shows what the server saved.
    if (r.scope) setPicked(r.scope.accountIds ?? []);
    void refresh();
    void loadList();
  };

  // Your own message always brings the chat to the latest, wherever you had scrolled.
  const onSending = (text: string | null) => {
    if (text) stick.current = true;
    setSending(text);
  };

  // Anything done in the run card (a decision, a retry, a cancel) also changes the lists beside it.
  const onRun = (next: RunView) => {
    setRun(next);
    void refresh();
  };

  // R1565: the task card's own buttons and its progress reads. The lists beside it read again once it stops moving.
  const onTask = (t: TaskView) => {
    setConv((c) => (c && c.id === t.conversationId ? { ...c, tasks: mergeTask(c.tasks, t) } : c));
    if (!isTaskLive(t.status)) void refresh();
  };

  // A quick answer (a date range, an account, a card's button) is a chat message like any other, in the chat on screen.
  const say = async (text: string) => {
    const cid = convRef.current;
    if (!cid || sending) return;
    onSending(text);
    try {
      const r = await agentApi<SendResult>(`/api/agent/conversations/${encodeURIComponent(cid)}/messages`, { method: "POST", json: { text, accountIds: picked, clientKey: newClientKey() } });
      onSent(r, cid, false);
    } catch (e) {
      toast(errText(e), "error");
      if (convRef.current === cid) setSending(null);
    }
  };

  // The composer's Stop for a change that is running: the task's own cancel, the same one its card uses.
  const stopChange = async () => {
    if (!taskToStop || stoppingTask) return;
    setStoppingTask(true);
    try {
      const r = await agentApi<{ task: TaskView }>(`/api/agent/tasks/${encodeURIComponent(taskToStop.id)}/cancel`, { method: "POST", json: {} });
      onTask(r.task);
      toast(stopText(taskToStop.operation?.undoable), "ok");
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setStoppingTask(false);
    }
  };

  // "View" on the active line: bring the card of the work in progress into sight.
  const showWork = () => {
    if (!work) return;
    setDrawer(null);
    const el = document.querySelector(`[data-agent-${work.kind}="${CSS.escape(work.id)}"]`);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el?.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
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

  // The header's toggles: columns on a wide screen, drawers below it.
  const toggleHistory = () => (wide ? keep({ history: !prefs.history }) : setDrawer((d) => (d === "history" ? null : "history")));
  const toggleActivity = () => {
    if (!wide) return setDrawer((d) => (d === "side" ? null : "side"));
    const t = toggleSide(sideShown);
    setHand(t.hand);
    // Closing it also unpins it: closed by hand means closed until opened again.
    keep({ side: t.saved, pin: t.hand === "open" ? prefs.pin : false });
  };

  const history = <HistoryPanel conversations={convs} activeId={conversationId} now={now} onOpen={openConv} onNew={newChat} onChanged={onListChanged} />;
  const side = (
    <>
      {work && (
        <div role="group" aria-label="Working on now" className="mb-3 rounded-2xl bg-secondary/40 p-3 hairline">
          <div className="flex min-w-0 items-center gap-2">
            <StatusText tone={work.tone} label={work.label} className="min-w-0 flex-1" />
            <button type="button" className={cn(SMALL_BTN, "shrink-0")} onClick={showWork}>Show in chat</button>
          </div>
          {work.line && <p className="mt-1 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{work.line}</p>}
        </div>
      )}
      <SidePanel home={home} tab={tab} onTab={setTab} homeTick={homeTick} now={now} onRefresh={() => void refresh()} />
    </>
  );

  const header = (
    <AgentHeader
      status={agent}
      avail={avail}
      auto={auto}
      title={inChat ? conv?.title ?? null : null}
      stoppedAt={settings.stoppedAt}
      canDecide={access.canDecide}
      onChanged={() => void refresh()}
      onSettings={null}
      history={locked ? null : { open: wide ? prefs.history : drawer === "history", onToggle: toggleHistory, controls: wide ? "agent-history" : undefined }}
      activity={locked ? null : { open: wide ? sideShown : drawer === "side", onToggle: toggleActivity, controls: wide ? "agent-activity" : undefined, count: home.approvals.pending }}
    />
  );
  const openSettings = (t: SettingsTab = "automation") => (setSettingsTab(t), setSettingsOpen(true));
  // R1574: under the header, the chat's platforms, accounts, mode, what needs attention, and Settings.
  const bar = (
    <AgentControlBar
      accounts={home.accounts}
      picked={picked}
      onPicked={setPicked}
      conversationId={conversationId}
      settings={settings}
      canDecide={access.canDecide}
      autopilot={access.autopilot}
      disabled={!!conv?.archived}
      onSettings={openSettings}
      onSaved={onSaved}
      permission={locked ? null : <PermissionIndicator accounts={home.accounts} owner={access.role === "owner"} picked={picked} limits={settings.permissions} onPermissions={() => openSettings("permissions")} />}
    />
  );

  if (locked) {
    return (
      <div className="page-frame frame-wide pb-6">
        {header}
        <AgentLocked reason={access.reason} aiOff={!access.aiOn} />
        <SettingsSheet open={settingsOpen} onOpenChange={setSettingsOpen} settings={settings} accounts={home.accounts} canDecide={access.canDecide} onSaved={onSaved} autopilot={access.autopilot} start={settingsTab} />
      </div>
    );
  }

  return (
    <div
      ref={shell}
      data-agent-workspace
      style={height ? { ["--agent-h" as string]: `${height}px` } : undefined}
      className="page-frame frame-wide flex h-[var(--agent-h,calc(100dvh-9rem))] min-h-[360px] flex-col overflow-hidden lg:h-[var(--agent-h,calc(100dvh-5rem))]"
    >
      {header}
      {bar}
      <div className="flex min-h-0 flex-1 gap-3 pb-2">
        {wide && prefs.history && (
          <aside id="agent-history" aria-label="Chats" className={cn("flex w-[264px] shrink-0 flex-col overflow-hidden rounded-[20px] bg-card p-2 hairline", PANEL_IN, "motion-safe:slide-in-from-left-2")}>
            {history}
          </aside>
        )}

        <section aria-label="Conversation" className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[20px] bg-card hairline">
          <div className="relative flex min-h-0 flex-1 flex-col">
          <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]" data-lenis-prevent data-agent-scroller>
            <div ref={content} className={cn(READ_COL, "flex min-h-full flex-col")}>
              {loose && (
                <div className="mt-4" data-agent-run={loose.id}>
                  <RunCard run={loose} canDecide={access.canDecide} onRun={onRun} now={now} accounts={home.accounts} />
                </div>
              )}
              {inChat ? (
                <ChatThread
                  conv={conv}
                  loading={convLoading}
                  problem={convProblem}
                  onRetry={() => conversationId && void loadConv(conversationId)}
                  run={run}
                  sending={sending}
                  canDecide={access.canDecide}
                  accounts={home.accounts}
                  now={now}
                  onRun={onRun}
                  onOpenRun={(id) => void open(id, false)}
                  onTask={onTask}
                  onSay={(text) => void say(text)}
                  onScope={() => fillWith("Only ")}
                  onGrant={() => openSettings("permissions")}
                  onPicked={setPicked}
                  sayDisabled={!!block}
                  layout={layout}
                  picked={pickedAccounts}
                  older={conv?.hasMore ? { hasMore: true, loading: olderLoading, onLoad: () => void loadOlder() } : null}
                />
              ) : (
                <Welcome cards={cards} disabled={!!block} onPick={fillWith} />
              )}
            </div>
          </div>

          {inChat && !atLatest && (
            <button
              type="button"
              onClick={() => toLatest(true)}
              className="absolute bottom-3 left-1/2 z-10 inline-flex min-h-9 touch:min-h-11 -translate-x-1/2 items-center gap-1.5 rounded-full bg-card px-3.5 text-[13px] font-medium shadow-[0_10px_28px_-14px_rgb(0_0_0/.5)] hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-safe:animate-in motion-safe:fade-in-0"
              data-agent-latest
            >
              <ArrowDown className="h-4 w-4" aria-hidden />
              Latest
            </button>
          )}
          </div>

          <div className={cn(READ_COL, "shrink-0 pb-3 pt-2")} data-agent-composer-slot>
            <Composer
              accounts={home.accounts}
              conversationId={conversationId}
              disabled={!!block}
              disabledWhy={block}
              note={note}
              onSent={onSent}
              onSending={onSending}
              held={sending !== null}
              fill={fill}
              stopRun={stopRun}
              onStop={() => setAskStop(true)}
              suggested={inChat ? (messageSuggestions(conv?.messages) ?? offered) : []}
              onSuggest={fillWith}
              mentions={mentions}
              active={work}
              onShowActive={showWork}
              stopTask={taskToStop}
              onStopTask={() => void stopChange()}
              stoppingTask={stoppingTask}
              picked={picked}
              onPicked={setPicked}
              scopeLine={scopeLine(picked, modeOf(settings))}
              onStopped={(cid, created) => {
                // Stopped after the chat was made: open it, so whatever the server already took is in sight.
                if (cid && created && convRef.current === null) openConv(cid);
                else if (cid && cid === convRef.current) void loadConv(cid);
                void loadList();
                void refresh();
              }}
            />
          </div>
        </section>

        {wide && sideShown && (
          <aside id="agent-activity" aria-label="Activity" className={cn("flex w-[320px] shrink-0 flex-col overflow-hidden rounded-[20px] bg-card hairline", PANEL_IN, "motion-safe:slide-in-from-right-2")}>
            <div className="flex shrink-0 items-center gap-1 px-3 pt-2">
              <h2 className="min-w-0 flex-1 truncate px-1 text-[15px] font-semibold tracking-tight">Activity</h2>
              <button type="button" className={HEAD_BTN} aria-pressed={prefs.pin} aria-label="Keep activity open" title={prefs.pin ? "Unpin" : "Pin"} onClick={() => (setHand("open"), keep({ pin: !prefs.pin, side: true }))} data-agent-pin>
                {prefs.pin ? <PinOff className="h-4 w-4" aria-hidden /> : <Pin className="h-4 w-4" aria-hidden />}
              </button>
              <button type="button" className={HEAD_BTN} aria-label="Close activity" onClick={() => (toggleActivity(), requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-agent-activity-toggle]")?.focus()))}>
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3 pt-1" data-lenis-prevent>
              {side}
            </div>
          </aside>
        )}
      </div>

      <Sheet open={drawer === "history"} onOpenChange={(o) => setDrawer(o ? "history" : null)} title="Chats">
        <div className="pt-2">{history}</div>
      </Sheet>
      <Sheet open={drawer === "side"} onOpenChange={(o) => setDrawer(o ? "side" : null)} title="Activity">
        <div className="pt-2">{side}</div>
      </Sheet>
      <SettingsSheet open={settingsOpen} onOpenChange={setSettingsOpen} settings={settings} accounts={home.accounts} canDecide={access.canDecide} onSaved={onSaved} autopilot={access.autopilot} start={settingsTab} />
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
