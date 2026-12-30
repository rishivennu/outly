"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { pollable } from "@/lib/client/idle";
import { AlertCircle, Archive, ArchiveRestore, ArrowLeft, Check, Clock, ExternalLink, Inbox as InboxIcon, Loader2, Mail, MailOpen, Paperclip, Send, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { PopMenu } from "@/components/shared/PopMenu";
import { ProfileFace } from "@/components/accounts/ProfileFace";
import { countFor, picks, pickText, profileLabel, type BarProfile } from "@/lib/accounts-bar-core";
import { messageScope, shiftCounts, sortLabel, type DmProblem, type Held, type InboxSort } from "@/lib/inbox-core";
import { api, ApiError } from "@/lib/client/api";
import { latest as lastWins } from "@/lib/client/latest";
import { useTabMemory } from "@/lib/client/tab-state";
import { takeDeepLink } from "@/lib/client/deep-link";
import { PLATFORM_META } from "@/lib/domain";
import { cn } from "@/lib/utils";
import type { DmCounts, DmProfile, MessageView, ReplyBlock, ThreadView } from "@/lib/messages/service";
import type { DmPlatform } from "@/lib/messages/meta";
import { appendPage, mergeHead, mergeLatest, prependOlder, THREAD_PAGE, THREAD_PAGE_MAX } from "@/lib/messages/paging";
import { messageDraftKey, readDraft, writeDraft } from "./drafts";
import { ago, ConnectionStrip, EmptyAction, isTyping, isWide, joinNames, Kbd, ListSkeleton, PersonAvatar, popOpen, stripButton, Tag, useMobileLock, type PaneProps } from "./InboxList";
import { ListResizer } from "./ListResizer";
import { DM_VIEWS, inList, keptDmView, listQuery, secondsUntil, serverView, threadNeedsReply, threadStatus, visibleThreads, type DmFilter, type DmView } from "./messages/status";
import { ThreadActions } from "./messages/ThreadActions";
import { ThreadRow } from "./messages/ThreadRow";
import { ViewBar } from "./ViewBar";

export { threadNeedsReply, threadsWaiting } from "./messages/status";

/**
 * 1090: a reply the server has not confirmed yet. It is never drawn as sent until Meta accepted it.
 * Phase 2 (1155): a rate-limited one carries Meta's "try again at", and Retry waits for it.
 */
type Pending = { clientId: string; text: string; state: "sending" | "failed"; error?: string; code?: string; retryAt?: string | null; at: string };
const newClientId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);

type Problem = DmProblem & { platform: DmPlatform; detail?: string; retryAt?: string | null };
/**
 * dmsOff (1031f): platforms where the admin switched direct messages off, e.g. while Meta reviews the permission.
 * Phase 2 (1155): nextCursor = the next page of older conversations.
 * R1624: profiles = every account of the person (the profile bar and its health list), counts = waiting, unread and
 * archived per account id, whatever the list is narrowed to.
 */
export type DmData = { threads: ThreadView[]; accounts: number; problems?: Problem[]; readOnly?: boolean; dmsOff?: ("instagram" | "facebook")[]; platforms?: DmPlatform[]; archived?: number; nextCursor?: string | null; profiles?: DmProfile[]; counts?: DmCounts; syncSkipped?: boolean };
/** The server list a filter reads. Needs reply and All read the same one. */
const listKeyOf = (f: DmFilter) => `${serverView(f.view)}:${f.accounts.join()}`;
/** Needs reply, and any order but the newest first, look at as many conversations as one answer can hold. */
const isDeep = (f: DmFilter) => f.view === "needs" || f.sort !== "recent";
const NO_COUNTS: DmCounts = { needs: {}, unread: {}, archived: {} };
const fullTime = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

const MAX = 1000;
const LIST_POLL_MS = 30_000;
const THREAD_POLL_MS = 15_000;

function hoursLeft(iso: string | null) {
  if (!iso) return 0;
  return Math.max(0, (new Date(iso).getTime() - Date.now()) / 3600_000);
}

function ThreadAvatar({ t, size = 40, badge = true }: { t: Pick<ThreadView, "participantAvatar" | "participantName" | "platform">; size?: number; badge?: boolean }) {
  const [broken, setBroken] = useState(false);
  return <PersonAvatar name={t.participantName} src={broken ? null : t.participantAvatar} platform={badge ? t.platform : undefined} size={size} onBroken={() => setBroken(true)} />;
}

/** Instagram and Facebook direct messages (1031). The list is our stored copy, fed by Meta's webhooks. */
export function MessagesView({ initial, pick, onPick, onScope, query, refreshTick, refreshQuiet, onBusy }: { initial: DmData } & PaneProps) {
  const toast = useToast();
  const kept = useTabMemory<{ view: DmView; sort: InboxSort }>("inbox:messages", keptDmView);
  const [view, setView] = useState<DmView>(kept.saved?.view ?? "needs");
  const [sort, setSort] = useState<InboxSort>(kept.saved?.sort ?? "recent");
  const { save: saveFilters } = kept;
  useEffect(() => saveFilters({ view, sort }), [view, sort, saveFilters]);
  const pickKey = pick.join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const filter = useMemo<DmFilter>(() => ({ view, sort, accounts: pick }), [view, sort, pickKey]);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const listKey = listKeyOf(filter);
  const deep = isDeep(filter);

  const [data, setData] = useState<DmData>(initial);
  const [found, setFound] = useState<Problem[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  // R1624: every conversation loaded in this visit, so another profile's list shows at once and is then brought up to date.
  const known = useRef<Map<string, ThreadView> | null>(null);
  known.current ??= new Map(initial.threads.map((t) => [t.id, t]));
  const store = known.current;
  // When each conversation was last changed here: an answer already on its way does not undo it.
  const touched = useRef(new Map<string, number>());
  // The list the server last answered for, and how many are shown, so a reload keeps the pages already loaded.
  const loadedKey = useRef("inbox:");
  const shown = useRef(initial.threads.length);
  shown.current = data.threads.length;

  // R1624: the last request wins: a newer pick or view cancels the one before it.
  const [turns] = useState(() => lastWins());
  useEffect(() => () => turns.stop(), [turns]);
  // 1114: when the last load started and whether it is still out, so the freshness pass never repeats one.
  const lastLoad = useRef({ at: 0, out: false });
  // `background` (the poll) never cancels a load already on its way; any newer load cancels it.
  const load = useCallback(async (f: DmFilter, sync = false, background = false) => {
    if (background && lastLoad.current.out) return;
    const turn = turns.next();
    const at = Date.now();
    const mark: { at: number; out: boolean } | null = background ? null : (lastLoad.current = { at, out: true });
    if (!background) setLoading(true);
    if (sync) setSyncing(true);
    setError(null);
    try {
      const key = listKeyOf(f);
      const same = key === loadedKey.current;
      const take = isDeep(f) ? THREAD_PAGE_MAX : same ? Math.min(THREAD_PAGE_MAX, Math.max(THREAD_PAGE, shown.current)) : undefined;
      const next = await api<DmData>(`/api/messages${listQuery(f, { sync, take })}`, { signal: turn.signal });
      if (!turn.live()) return; // a slower, older answer never overwrites a newer one
      const threads = next.threads.map((t) => ((touched.current.get(t.id) ?? 0) >= at ? (store.get(t.id) ?? t) : t));
      if (!next.nextCursor) for (const [id, t] of store) if (inList(t, f) && (touched.current.get(id) ?? 0) < at) store.delete(id);
      for (const t of threads) store.set(t.id, t);
      setData((d) => {
        const rest = { ...next, profiles: next.profiles ?? d.profiles, counts: next.counts ?? d.counts };
        if (!same) return { ...rest, threads };
        const merged = mergeHead(d.threads, d.nextCursor ?? null, threads, next.nextCursor ?? null);
        return { ...rest, threads: merged.threads, nextCursor: merged.nextCursor };
      });
      loadedKey.current = key;
      if (sync && !next.syncSkipped) setFound((was) => [...was.filter((p) => !picks(f.accounts, p.accountId)), ...(next.problems ?? [])]);
    } catch (e) {
      if (turn.live()) setError(e instanceof ApiError ? e.message : "We couldn't reach your messages just now.");
    } finally {
      if (sync) setSyncing(false);
      if (mark) mark.out = false;
      if (mark && turn.live()) setLoading(false);
    }
  }, [turns, store]);

  // 1136: opened from a notification about one conversation (/inbox?tab=messages&thread=<id>). Read once,
  // then taken out of the address bar. The conversation may still be on its way: openId waits for it.
  useEffect(() => {
    const link = takeDeepLink(["thread"]);
    if (!link) return;
    setOpenId(link.thread);
    // R1624: neither a kept pick nor a kept Unread or Archived view may hide the one that was asked for.
    const t = store.get(link.thread);
    if (pick.length && !(t && picks(pick, t.accountId))) onPick([]);
    if (serverView(filterRef.current.view) !== "inbox") setView("all");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // First visit with nothing stored yet: pull the recent conversations once. Else the page's own list is enough,
  // unless the kept view, pick or order needs another one.
  const last = useRef({ listKey, deep });
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!initial.threads.length && initial.accounts) void load(filterRef.current, true);
    else if (listKey !== "inbox:" || (deep && initial.nextCursor)) void load(filterRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // R1624: another profile or view: what is loaded for it shows at once, then the server's own list replaces it.
  useEffect(() => {
    const was = last.current;
    last.current = { listKey, deep };
    if (was.listKey !== listKey) {
      const f = filterRef.current;
      setData((d) => ({ ...d, threads: [...store.values()].filter((t) => inList(t, f)), nextCursor: null }));
      loadedKey.current = ""; // what shows now is only what was loaded, so the answer replaces it
      setOpenId((id) => {
        const t = id ? store.get(id) : null;
        return t && !picks(f.accounts, t.accountId) ? null : id;
      });
      void load(f);
    } else if (deep && !was.deep && data.nextCursor && data.threads.length < THREAD_PAGE_MAX) void load(filterRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, deep]);

  // New messages arrive by webhook; check our copy now and then while the tab is visible.
  useEffect(() => {
    const id = setInterval(() => pollable() && void load(filterRef.current, false, true), LIST_POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  // The header's Refresh asks Meta for anything the webhooks missed.
  const firstTick = useRef(refreshTick);
  useEffect(() => {
    if (refreshTick === firstTick.current) return;
    // 1114: the page bringing itself up to date reads our copy (no Meta sync), and never right after a load.
    if (refreshQuiet) {
      const l = lastLoad.current;
      if (!l.out && Date.now() - l.at >= 5_000) void load(filterRef.current, false);
      return;
    }
    void load(filterRef.current, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick, load]);
  useEffect(() => onBusy(syncing), [syncing, onBusy]);

  const counts = data.counts ?? NO_COUNTS;
  const scope = useMemo(() => messageScope(data.profiles ?? [], counts.needs, found), [data.profiles, counts.needs, found]);
  useEffect(() => onScope(scope), [scope, onScope]);
  const accountOf = useMemo(() => new Map(scope.accounts.map((a) => [a.id, a])), [scope.accounts]);
  const many = scope.accounts.length > 1;
  const whose = many ? pickText(pick, scope.accounts) : null;
  const waiting = countFor(pick, counts.needs);
  const views = DM_VIEWS.map((v) => ({ ...v, count: v.id === "needs" ? waiting : v.id === "unread" ? countFor(pick, counts.unread) : v.id === "archived" ? countFor(pick, counts.archived) : undefined }));
  const pickView = (v: DmView) => {
    setView(v);
    setOpenId(null);
  };

  /** Older conversations, from our copy. Kept only if the filter did not change meanwhile. */
  const loadMore = async () => {
    const cursor = data.nextCursor;
    if (!cursor || more) return;
    const f = filterRef.current;
    const key = listKeyOf(f);
    setMore(true);
    setError(null);
    try {
      const next = await api<DmData>(`/api/messages${listQuery(f, { cursor })}`);
      for (const t of next.threads) if (!store.has(t.id)) store.set(t.id, t);
      if (listKeyOf(filterRef.current) === key && loadedKey.current === key) setData((d) => ({ ...d, threads: appendPage(d.threads, next.threads), nextCursor: next.nextCursor ?? null }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "We couldn't load older conversations just now.");
    } finally {
      setMore(false);
    }
  };

  /** One conversation changed here: the list, what is kept for the other profiles and the badges, all at once. */
  const patchThread = useCallback((id: string, change: (t: ThreadView) => ThreadView) => {
    const was = store.get(id);
    if (!was) return;
    const is = change(was);
    store.set(id, is);
    touched.current.set(id, Date.now());
    setData((d) => ({ ...d, threads: d.threads.map((t) => (t.id === id ? is : t)), counts: d.counts && shiftCounts(d.counts, was, is) }));
  }, [store]);

  /**
   * Phase 2 (1155): read, unread, archive and restore change Outlly's copy only. The list updates at once;
   * if the server refuses, a reload puts back the truth.
   */
  const changeState = async (t: ThreadView, patch: { read?: boolean; archived?: boolean }, quiet = false) => {
    patchThread(t.id, (x) => ({
      ...x,
      ...(patch.archived !== undefined ? { archivedAt: patch.archived ? new Date().toISOString() : null } : {}),
      ...(patch.read !== undefined ? { unread: patch.read ? 0 : Math.max(1, x.unread) } : {}),
    }));
    // Archived or moved back leaves this list. An open conversation reads itself again on its next refresh, so
    // marking it unread closes it.
    const leaves = patch.archived !== undefined && (filterRef.current.view === "archived" ? !patch.archived : patch.archived);
    if (openId === t.id && (leaves || patch.read === false)) setOpenId(null);
    try {
      const r = await api<{ thread: ThreadView }>(`/api/messages/${t.id}/state`, { method: "PATCH", json: patch });
      patchThread(t.id, (x) => ({ ...x, unread: patch.read !== undefined ? r.thread.unread : x.unread, archivedAt: r.thread.archivedAt }));
      if (quiet) return void load(filterRef.current);
      if (patch.archived === true)
        toast(`Archived in Outlly. It stays in ${PLATFORM_META[t.platform].name}.`, "ok", { action: { label: "Undo", onClick: () => void changeState(t, { archived: false }, true) } });
      else if (patch.archived === false) toast("Moved back to your conversations.");
      else if (patch.read === false) toast(`Marked as unread. ${t.participantName} isn't told.`);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "That didn't save. Check your connection and try again.", "error");
      touched.current.delete(t.id);
      void load(filterRef.current);
    }
  };

  const q = query.trim().toLowerCase();
  // R1624: its place in the order is the one it had when it was opened.
  const held = useRef<Held>(null);
  const hold = useCallback((id: string | null) => {
    const t = id ? store.get(id) : null;
    held.current = t ? { key: t.id, unread: t.unread > 0, waiting: threadNeedsReply(t) } : null;
  }, [store]);
  if (held.current?.key !== openId) hold(openId);
  const openThread = (id: string) => {
    hold(id);
    setOpenId(id);
  };
  const visible = visibleThreads(data.threads.filter((t) => inList(t, filter) || t.id === openId), filter, query, openId, held.current);
  const candidate = openId ? (data.threads.find((t) => t.id === openId) ?? store.get(openId)) : null;
  const open = candidate && picks(pick, candidate.accountId) ? candidate : null;
  const onRead = useCallback((id: string) => {
    if (store.get(id)?.unread) patchThread(id, (t) => ({ ...t, unread: 0 }));
  }, [patchThread, store]);
  const onSent = (id: string, m: MessageView) => patchThread(id, (t) => ({ ...t, snippet: `You: ${m.text}`.slice(0, 140), lastMessageAt: m.sentAt, unread: 0 }));
  const onClosed = (id: string, block: ReplyBlock) => patchThread(id, (t) => ({ ...t, canReply: false, replyBlock: block }));

  // R1624: an open menu's Escape only closes the menu, so whether one is open is noted before it closes itself.
  const popAtKey = useRef(false);
  useEffect(() => {
    const mark = (e: KeyboardEvent) => {
      if (e.key === "Escape") popAtKey.current = popOpen();
    };
    window.addEventListener("keydown", mark, true);
    return () => window.removeEventListener("keydown", mark, true);
  }, []);

  // J / K walk the conversations (opening one marks it read, as a click does); Escape closes it on a phone.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape" && popAtKey.current) return;
      if (e.key === "Escape" && open && !isWide()) {
        // In the reply box, the first Escape only leaves the box; the draft stays.
        if (isTyping(e.target)) {
          (e.target as HTMLElement).blur();
          return;
        }
        setOpenId(null);
        return;
      }
      if (isTyping(e.target) || (e.key !== "j" && e.key !== "k") || !visible.length) return;
      const i = visible.findIndex((t) => t.id === openId);
      const next = visible[e.key === "j" ? Math.min(visible.length - 1, i + 1) : Math.max(0, i - 1)];
      e.preventDefault();
      openThread(next.id);
      requestAnimationFrame(() => rows.current.get(next.id)?.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useMobileLock(!!open);

  const off = data.dmsOff ?? [];
  // The page's own problem list names a platform only; the profile bar's health list has each account.
  const problems = found.filter((p) => picks(pick, p.accountId));
  const nothing = visible.length === 0;
  const scoped = data.threads.filter((t) => inList(t, filter));

  return (
    <>
      {error && !nothing && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {off.length > 0 && scope.accounts.length === 0 && (
        <ConnectionStrip title={`${joinNames(off.map((p) => PLATFORM_META[p].name))} direct messages are switched off for now.`} body="Outlly will bring them in once Meta approves messaging. Comments, publishing and everything else work as usual." />
      )}
      {problems.length > 0 && !scoped.length && <MessageProblems problems={problems} />}

      <div className="-mx-[var(--frame-gutter)] min-h-0 flex-1 lg:mx-0 lg:grid lg:grid-cols-[min(var(--inbox-list,440px),55%)_1px_minmax(0,1fr)] lg:overflow-hidden lg:rounded-[24px] lg:bg-card lg:hairline card-glass card-glass-desk">
        <section aria-label="Conversations" className="flex min-h-0 min-w-0 flex-col">
          <div className="px-[var(--frame-gutter)] pb-2 lg:px-3 lg:pt-3">
            <ViewBar views={views} view={view} onView={(v) => pickView(v as DmView)} sort={sort} onSort={setSort} />
          </div>
          <div role="tabpanel" id="inbox-panel-messages" aria-labelledby="inbox-tab-messages" aria-busy={syncing || loading} className="min-h-0 flex-1 border-t border-border/70 [scrollbar-color:hsl(var(--foreground)/0.25)_transparent] [scrollbar-width:thin] lg:overflow-y-auto lg:overscroll-contain">
            {nothing && !q && loading ? (
              <ListSkeleton label="Loading conversations" />
            ) : nothing && error ? (
              <div className="p-10 text-center">
                <AlertCircle className="mx-auto h-7 w-7 text-muted-foreground" aria-hidden="true" />
                <p role="alert" className="mt-3 font-medium">
                  {error}
                </p>
                <EmptyAction onClick={() => void load(filterRef.current)}>Try again</EmptyAction>
              </div>
            ) : !scoped.length && filter.view !== "archived" && filter.view !== "unread" ? (
              <div className="p-10 text-center">
                <InboxIcon className="mx-auto h-8 w-8 text-muted-foreground" strokeWidth={1.6} aria-hidden="true" />
                <p className="mt-3 font-medium">{pick.length && whose ? `No messages for ${whose} yet.` : scope.accounts.length ? "No messages yet." : "Connect Instagram or a Facebook Page to see messages."}</p>
                <p className="mx-auto mt-1 max-w-xs text-sm text-muted-foreground">
                  {scope.accounts.length
                    ? "New direct messages show up here within seconds of arriving. Older ones come in when you press Refresh."
                    : "Go to Accounts and connect Instagram or Facebook. If you connected before messages were added, reconnect once so Outlly can ask for the messaging permission."}
                </p>
                {pick.length > 0 && <EmptyAction onClick={() => onPick([])}>Show all profiles</EmptyAction>}
              </div>
            ) : nothing && !data.nextCursor ? (
              <div className="p-10 text-center">
                {filter.view === "archived" ? (
                  <Archive className="mx-auto h-7 w-7 text-muted-foreground" aria-hidden="true" />
                ) : filter.view === "unread" ? (
                  <Mail className="mx-auto h-7 w-7 text-muted-foreground" aria-hidden="true" />
                ) : (
                  <Check className="mx-auto h-7 w-7 text-lime-ink" aria-hidden="true" />
                )}
                <p className="mt-3 font-medium">{q ? "Nothing matches that search." : filter.view === "archived" ? "Nothing archived." : filter.view === "unread" ? "No unread conversations." : "Nobody is waiting on you."}</p>
                {!q && filter.view === "archived" && <p className="mx-auto mt-1 max-w-xs text-sm text-muted-foreground">Archiving hides a conversation in Outlly only. It stays in Instagram or Facebook, and a new message brings it back here.</p>}
                {whose && <p className="mx-auto mt-1 max-w-xs text-sm text-muted-foreground">Showing {whose}.</p>}
                {!q && filter.view === "needs" && <EmptyAction onClick={() => pickView("all")}>Show all conversations</EmptyAction>}
                {pick.length > 0 && <EmptyAction onClick={() => onPick([])}>Show all profiles</EmptyAction>}
              </div>
            ) : (
              <>
                {(q || sort !== "recent") && data.nextCursor && (
                  <p role="status" className="px-[var(--frame-gutter)] pt-2 text-xs text-muted-foreground lg:px-4">
                    {q ? "Searching" : `${sortLabel(sort)}, in`} the {data.threads.length} conversations loaded so far. Load older ones to {q ? "search further back" : "include them"}.
                  </p>
                )}
                <ul aria-label={filter.view === "needs" ? "Conversations waiting for you" : filter.view === "unread" ? "Unread conversations" : filter.view === "archived" ? "Archived conversations" : "All conversations"}>
                  {visible.map((t) => {
                    const status = threadStatus(t);
                    const hrs = Math.floor(hoursLeft(t.windowEndsAt));
                    const archived = !!t.archivedAt;
                    const mine = many ? accountOf.get(t.accountId) : null;
                    const to = mine ? profileLabel(mine) : null;
                    return (
                      <ThreadRow
                        key={t.id}
                        id={`row-${t.id}`}
                        ref={(el) => {
                          if (el) rows.current.set(t.id, el);
                          else rows.current.delete(t.id);
                        }}
                        selected={t.id === openId}
                        unread={t.unread > 0}
                        name={t.participantName}
                        avatar={<ThreadAvatar t={t} />}
                        tag={t.practice ? <Tag>Practice</Tag> : archived ? <Tag>Archived</Tag> : null}
                        time={ago(t.lastMessageAt)}
                        timeTitle={fullTime(t.lastMessageAt)}
                        preview={t.snippet || "No text"}
                        status={
                          <>
                            {status === "window_closed" ? (
                              <span className={to ? "shrink-0" : "truncate"}>{to ? "Window closed" : "Window closed. Answer in the app"}</span>
                            ) : status === "needs_reply" ? (
                              <>
                                <Clock className="h-3.5 w-3.5 shrink-0 text-lime-ink" aria-hidden="true" />
                                <span className={cn("font-medium text-lime-ink", to ? "shrink-0" : "truncate")}>
                                  {to ? "" : "Needs reply. "}
                                  {hrs >= 1 ? `${hrs} h left` : "Under an hour left"}
                                </span>
                              </>
                            ) : (
                              <>
                                <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span className="shrink-0">Replied</span>
                              </>
                            )}
                            {to && <span className="truncate">· to {to}</span>}
                          </>
                        }
                        label={`${t.participantName} on ${PLATFORM_META[t.platform].name}${to ? `, to ${to}` : ""}, last message ${fullTime(t.lastMessageAt)}${t.unread ? `, ${t.unread} unread` : ""}, ${status === "needs_reply" ? "waiting for your reply" : status === "replied" ? "replied" : "reply window closed"}${archived ? ", archived in Outlly" : ""}`}
                        onOpen={() => openThread(t.id)}
                        actions={<ThreadActions name={t.participantName} unread={t.unread > 0} archived={archived} onRead={(read) => void changeState(t, { read })} onArchive={(a) => void changeState(t, { archived: a })} />}
                      />
                    );
                  })}
                </ul>
                {data.nextCursor && (
                  <div className="flex justify-center p-3">
                    <Button type="button" variant="outline" size="md" onClick={() => void loadMore()} disabled={more} aria-busy={more}>
                      {more && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                      {more ? "Loading" : "Load older conversations"}
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
          <footer className="hidden items-center gap-3 border-t border-border px-4 py-2 text-xs text-muted-foreground lg:flex">
            <span>
              <Kbd>J</Kbd>
              <Kbd>K</Kbd> move
            </span>
            <span>
              <Kbd>/</Kbd> search
            </span>
            <span className="ml-auto tabular-nums">
              {waiting} {waiting === 1 ? "needs" : "need"} a reply
            </span>
          </footer>
        </section>
        <ListResizer />

        <div data-inbox-detail={open ? "" : undefined} className={cn("min-h-0 min-w-0 flex-col", open ? "fixed inset-0 z-[60] flex bg-background lg:static lg:z-auto lg:bg-transparent" : "hidden lg:flex")}>
          {open ? (
            <ThreadPane
              key={open.id}
              thread={open}
              account={accountOf.get(open.accountId) ?? null}
              onBack={() => {
                const id = open.id;
                setOpenId(null);
                requestAnimationFrame(() => rows.current.get(id)?.focus());
              }}
              onRead={onRead}
              onSent={onSent}
              onClosed={onClosed}
              toast={toast}
              readOnly={!!initial.readOnly}
              onToggleRead={() => void changeState(open, { read: open.unread > 0 })}
              onToggleArchive={() => void changeState(open, { archived: !open.archivedAt })}
            />
          ) : (
            <div className="grid h-full place-items-center p-10 text-center text-sm text-muted-foreground">Pick a conversation to read it.</div>
          )}
        </div>
      </div>
    </>
  );
}

function MessageProblems({ problems }: { problems: Problem[] }) {
  const [more, setMore] = useState(false);
  return (
    <ConnectionStrip
      title={problems[0].message}
      body={problems.length > 1 ? `And ${problems.length - 1} more.` : undefined}
      actions={
        problems.some((p) => p.detail) || problems.length > 1 ? (
          <button type="button" onClick={() => setMore((v) => !v)} aria-expanded={more} aria-controls="dm-problems" className={stripButton}>
            {more ? "Hide" : "Details"}
          </button>
        ) : undefined
      }
      details={
        more && (
          <ul id="dm-problems" className="mt-3 space-y-2 border-t border-warning/20 pt-3">
            {problems.map((p) => (
              <li key={`${p.accountId ?? p.platform}-${p.code}`}>
                <p className="font-medium">{p.message}</p>
                {p.detail && (
                  <details className="mt-1">
                    <summary className="cursor-pointer py-1 text-xs text-muted-foreground">What {PLATFORM_META[p.platform].name} said</summary>
                    <pre className="mt-1 whitespace-pre-wrap break-all text-xs text-muted-foreground">{p.detail}</pre>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )
      }
    />
  );
}

const dayOf = (iso: string) => new Date(iso).toDateString();
function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

function ThreadPane({
  thread,
  account,
  onBack,
  onRead,
  onSent,
  onClosed,
  toast,
  readOnly,
  onToggleRead,
  onToggleArchive,
}: {
  thread: ThreadView;
  /** R1624: the account it came in on; replies go out through it. */
  account: BarProfile | null;
  onBack: () => void;
  onRead: (id: string) => void;
  onSent: (id: string, m: MessageView) => void;
  onClosed: (id: string, block: ReplyBlock) => void;
  toast: ReturnType<typeof useToast>;
  readOnly: boolean;
  onToggleRead: () => void;
  onToggleArchive: () => void;
}) {
  const [messages, setMessages] = useState<MessageView[] | null>(null);
  // Phase 2 (1155): history pages. Once older messages are loaded, refreshes keep the deeper cursor.
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [older, setOlder] = useState<"idle" | "loading" | "failed">("idle");
  const pagedBack = useRef(false);
  const keepScroll = useRef<{ height: number; top: number } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const [loadErr, setLoadErr] = useState<string | null>(null);
  // R1624: a draft per conversation, kept while you look at another one, another profile or the comments.
  const draftKey = messageDraftKey(thread.id);
  const [text, setTextState] = useState(() => readDraft(draftKey));
  const setText = (t: string) => {
    setTextState(t);
    writeDraft(draftKey, t);
  };
  const [err, setErr] = useState<string | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const [ideas, setIdeas] = useState<{ label: string; text: string }[] | null>(null);
  const [thinking, setThinking] = useState(false);
  const [block, setBlock] = useState<ReplyBlock | null>(thread.replyBlock ?? (thread.canReply ? null : { code: "WINDOW_CLOSED", message: "" }));
  const [pending, setPending] = useState<Pending[]>([]);
  // R1624: a reply that did not go out is never lost by leaving: it is the draft again when you come back.
  const unsent = useRef(pending);
  unsent.current = pending;
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      const failed = unsent.current.filter((p) => p.state === "failed").pop();
      if (failed && !readDraft(draftKey).trim()) writeDraft(draftKey, failed.text);
    };
  }, [draftKey]);
  const bottom = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const name = PLATFORM_META[thread.platform].name;

  const fetchThread = useCallback(async () => {
    try {
      const r = await api<{ thread: ThreadView; messages: MessageView[]; olderCursor?: string | null }>(`/api/messages/${thread.id}`);
      setMessages((m) => mergeLatest(m, r.messages));
      if (!pagedBack.current) setOlderCursor(r.olderCursor ?? null);
      setBlock(r.thread.replyBlock ?? null);
      setLoadErr(null);
      onRead(thread.id);
    } catch (e) {
      setLoadErr(e instanceof ApiError ? e.message : "We couldn't open this conversation just now.");
    }
  }, [thread.id, onRead]);

  useEffect(() => {
    void fetchThread();
    const id = setInterval(() => pollable() && void fetchThread(), THREAD_POLL_MS);
    return () => clearInterval(id);
  }, [fetchThread]);

  const loadOlder = async () => {
    if (!olderCursor || older === "loading") return;
    setOlder("loading");
    try {
      const r = await api<{ messages: MessageView[]; olderCursor?: string | null }>(`/api/messages/${thread.id}?before=${encodeURIComponent(olderCursor)}`);
      const el = list.current;
      if (el) keepScroll.current = { height: el.scrollHeight, top: el.scrollTop };
      pagedBack.current = true;
      setMessages((m) => prependOlder(m, r.messages));
      setOlderCursor(r.olderCursor ?? null);
      setOlder("idle");
    } catch {
      setOlder("failed");
    }
  };

  // Earlier history lands above: keep the message you were reading where it was.
  useLayoutEffect(() => {
    const k = keepScroll.current;
    const el = list.current;
    if (!k || !el) return;
    keepScroll.current = null;
    el.scrollTop = el.scrollHeight - k.height + k.top;
  }, [messages]);

  // Braces matter: newer Chromium returns a Promise from scrollIntoView, and React would call it as a cleanup (crash).
  // 1090: scroll the message list itself, not the page; scrolling the page parked the composer below the fold.
  // 1155: only a new newest message (or a pending one) scrolls down; earlier history must not.
  const newestId = messages?.[messages.length - 1]?.id;
  useEffect(() => {
    const el = bottom.current?.parentElement;
    if (el) el.scrollTop = el.scrollHeight;
  }, [newestId, pending.length]);

  // A rate-limited reply counts down to Meta's retry time; the clock only ticks while one is waiting.
  const waitingRetry = pending.some((p) => p.state === "failed" && secondsUntil(p.retryAt, now) > 0);
  useEffect(() => {
    if (!waitingRetry) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [waitingRetry]);

  const lastIn = [...(messages ?? [])].reverse().find((m) => m.direction === "in");
  const lastOutId = [...(messages ?? [])].reverse().find((m) => m.direction === "out")?.id;

  const suggest = async () => {
    if (!lastIn?.text) return;
    setThinking(true);
    setErr(null);
    try {
      const r = await api<{ suggestions: { label: string; text: string }[] }>("/api/ai/replies", {
        method: "POST",
        json: { comment: lastIn.text.slice(0, 2000), author: thread.participantName.slice(0, 120), platform: thread.platform, postTitle: "A private direct message" },
      });
      setIdeas(r.suggestions);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't think of replies just now. Try again in a moment.");
    } finally {
      setThinking(false);
    }
  };

  /** Deliver one pending reply. The bubble only turns into a sent message when the server says Meta took it. */
  const deliver = async (p: Pending) => {
    setPending((list) => list.map((x) => (x.clientId === p.clientId ? { ...x, state: "sending", error: undefined } : x)));
    try {
      const r = await api<{ message: MessageView; repliesLeft: number | null; practice: boolean }>(`/api/messages/${thread.id}`, { method: "POST", json: { text: p.text, clientId: p.clientId, accountId: thread.accountId } });
      setPending((list) => list.filter((x) => x.clientId !== p.clientId));
      setMessages((m) => (m?.some((x) => x.id === r.message.id) ? m : [...(m ?? []), r.message]));
      onSent(thread.id, r.message);
      setLeft(typeof r.repliesLeft === "number" ? r.repliesLeft : null);
      if (r.practice) toast("Sent on the practice account. Nothing left Outlly.");
      void fetchThread(); // pick up the stored copy (and anything that arrived meanwhile)
    } catch (e2) {
      const code = e2 instanceof ApiError ? e2.code : undefined;
      const msg = e2 instanceof ApiError ? e2.message : "The message didn't go through. Check your connection and try again.";
      const retryAt = e2 instanceof ApiError && typeof e2.data?.retryAt === "string" ? e2.data.retryAt : null;
      if (!here.current && !readDraft(draftKey).trim()) writeDraft(draftKey, p.text);
      setNow(Date.now());
      if (code === "WINDOW_CLOSED" || code === "NOT_CONNECTED" || code === "DMS_OFF") {
        const b: ReplyBlock = { code, message: msg };
        setBlock(b);
        onClosed(thread.id, b);
      }
      setPending((list) => list.map((x) => (x.clientId === p.clientId ? { ...x, state: "failed", error: msg, code, retryAt } : x)));
    }
  };

  const send = (e?: React.FormEvent) => {
    e?.preventDefault();
    const body = text.trim();
    if (!body || block || readOnly || pending.some((x) => x.state === "sending")) return;
    setErr(null);
    const p: Pending = { clientId: newClientId(), text: body, state: "sending", at: new Date().toISOString() };
    setPending((list) => [...list, p]);
    setText("");
    setIdeas(null);
    void deliver(p);
  };
  const busy = pending.some((x) => x.state === "sending");

  const hrs = hoursLeft(thread.windowEndsAt);
  const locked = readOnly || !!block;
  const appLink = thread.platform === "instagram" ? "https://www.instagram.com/direct/inbox/" : "https://business.facebook.com/latest/inbox";
  const as = account ? profileLabel(account) : thread.accountName;
  const unread = thread.unread > 0;
  const archived = !!thread.archivedAt;
  const headBtn = "grid h-11 w-11 shrink-0 place-items-center rounded-full text-foreground [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring xl:flex xl:w-auto xl:gap-1.5 xl:px-3 xl:text-[13px] xl:font-medium";

  return (
    <section aria-label={`Conversation with ${thread.participantName}`} className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-2.5 border-b border-border px-2 pb-2 pt-[max(8px,var(--sa-t))] lg:gap-3 lg:px-5 lg:py-3">
        <button type="button" onClick={onBack} aria-label="Back to conversations" className="gbtn-icon ripple-host grid h-11 w-11 shrink-0 place-items-center rounded-full hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring lg:hidden">
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </button>
        <span className="hidden min-[380px]:block">
          <ThreadAvatar t={thread} size={38} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold">{thread.participantName}</h2>
          <p className="truncate text-[12px] text-muted-foreground">
            {thread.participantHandle ? `${thread.participantHandle} · ` : ""}
            {name} · to {as}
          </p>
        </div>
        {!locked ? (
          <span className="hidden h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-lime/20 px-3 text-[13px] font-semibold text-lime-ink sm:inline-flex" title="Meta lets you reply here for 24 hours after their last message">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            <span suppressHydrationWarning>{hrs >= 1 ? `${Math.floor(hrs)} h left` : "Under 1 h left"}</span>
          </span>
        ) : block?.code === "WINDOW_CLOSED" ? (
          <span className="hidden h-8 shrink-0 items-center rounded-full bg-secondary px-3 text-[13px] font-medium text-muted-foreground sm:inline-flex">Window closed</span>
        ) : null}
        <div role="group" aria-label="Conversation actions" className="flex shrink-0 items-center">
          <button type="button" onClick={onToggleRead} aria-label={unread ? "Mark as read" : "Mark as unread"} title={unread ? "Mark as read" : "Mark as unread"} className={headBtn}>
            {unread ? <MailOpen className="h-[18px] w-[18px]" aria-hidden="true" /> : <Mail className="h-[18px] w-[18px]" aria-hidden="true" />}
            <span aria-hidden="true" className="hidden xl:inline">{unread ? "Mark as read" : "Mark as unread"}</span>
          </button>
          <button type="button" onClick={onToggleArchive} aria-label={archived ? "Move to inbox" : "Archive in Outlly"} title={archived ? "Move to inbox" : "Archive in Outlly only. A new message brings it back."} className={headBtn}>
            {archived ? <ArchiveRestore className="h-[18px] w-[18px]" aria-hidden="true" /> : <Archive className="h-[18px] w-[18px]" aria-hidden="true" />}
            <span aria-hidden="true" className="hidden xl:inline">{archived ? "Move to inbox" : "Archive"}</span>
          </button>
          <PopMenu label="More for this conversation" className="text-foreground" items={[{ id: "open", label: `Open in ${name}`, icon: ExternalLink, onSelect: () => void window.open(appLink, "_blank", "noopener,noreferrer") }]} />
        </div>
      </header>

      <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 [scrollbar-color:hsl(var(--foreground)/0.25)_transparent] [scrollbar-width:thin] lg:px-6" aria-live="polite">
        {olderCursor && messages && (
          <div className="mb-3 flex flex-col items-center gap-1">
            <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => void loadOlder()} disabled={older === "loading"} aria-busy={older === "loading"}>
              {older === "loading" && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
              {older === "loading" ? "Loading" : "Show earlier messages"}
            </Button>
            {older === "failed" && (
              <p role="alert" className="text-xs text-destructive">
                Earlier messages didn&apos;t load. Try again.
              </p>
            )}
          </div>
        )}
        {loadErr && (
          <p role="alert" className="text-sm text-destructive">
            {loadErr}
          </p>
        )}
        {!messages && !loadErr && <p className="text-sm text-muted-foreground">Opening…</p>}
        {messages && messages.length === 0 && <p className="text-sm text-muted-foreground">No messages stored for this conversation yet.</p>}
        <ol className="space-y-2">
          {(messages ?? []).map((m, i, all) => (
            <li key={m.id} className={cn("flex flex-wrap", m.direction === "out" ? "justify-end" : "justify-start")}>
              {(i === 0 || dayOf(all[i - 1].sentAt) !== dayOf(m.sentAt)) && (
                <p className="mb-1 mt-2 w-full text-center text-xs font-medium text-muted-foreground first:mt-0" suppressHydrationWarning>
                  {dayLabel(m.sentAt)}
                </p>
              )}
              <div className={cn("max-w-[80%] rounded-[20px] px-3.5 py-2 text-[15px] lg:max-w-[70%]", m.direction === "out" ? "bg-lime/25 text-foreground dark:bg-lime/20" : "bg-secondary text-foreground")}>
                {m.text && <p className="whitespace-pre-wrap break-words">{m.text}</p>}
                {m.attachments.map((a, i) =>
                  a.url && /^https:\/\//i.test(a.url) ? (
                    <a key={i} href={a.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-11 items-center gap-1 text-xs underline">
                      <Paperclip className="h-3 w-3" aria-hidden="true" /> {a.type === "image" ? "Photo" : a.type === "video" ? "Video" : "Attachment"}
                    </a>
                  ) : (
                    <p key={i} className="mt-1 text-xs text-muted-foreground">
                      {a.type === "image" ? "Photo" : a.type === "video" ? "Video" : "Attachment"} (open it in {name})
                    </p>
                  ),
                )}
                <p className="mt-0.5 flex items-center justify-end gap-1 text-right text-xs text-muted-foreground">
                  <span className="sr-only">{m.direction === "out" ? "You, " : `${thread.participantName}, `}</span>
                  {new Date(m.sentAt).toLocaleString(undefined, { hour: "numeric", minute: "2-digit", day: "numeric", month: "short" })}
                  {m.id === lastOutId && (thread.practice ? <span>, practice only</span> : (
                    <>
                      <Check className="ml-0.5 h-3 w-3" aria-hidden="true" />
                      <span>Sent</span>
                    </>
                  ))}
                </p>
              </div>
            </li>
          ))}
          {pending.map((p) => (
            <li key={p.clientId} className="flex flex-col items-end">
              <div className={cn("max-w-[80%] rounded-[20px] px-3.5 py-2 text-[15px]", p.state === "failed" ? "bg-destructive/10 text-foreground ring-1 ring-destructive/40" : "bg-lime/10 text-foreground opacity-80")}>
                <p className="whitespace-pre-wrap break-words">{p.text}</p>
                <p className="mt-0.5 flex items-center justify-end gap-1 text-xs text-muted-foreground">
                  {p.state === "sending" ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> Sending…
                    </>
                  ) : (
                    <span className="flex items-center gap-1 font-medium text-destructive">
                      <AlertCircle className="h-3 w-3" aria-hidden="true" /> Not sent
                    </span>
                  )}
                </p>
              </div>
              {p.state === "failed" && (
                <div className="mt-1 flex max-w-[80%] flex-wrap items-center justify-end gap-2 text-xs">
                  {p.error && <span className="text-destructive">{p.error}</span>}
                  {!block &&
                    (secondsUntil(p.retryAt, now) > 0 ? (
                      <span className="tabular-nums text-muted-foreground" suppressHydrationWarning>
                        Retry after {clock(p.retryAt!)}
                      </span>
                    ) : (
                      <button type="button" onClick={() => void deliver(p)} className="min-h-11 rounded-full px-2.5 font-medium underline [@media(hover:hover)]:hover:bg-secondary">
                        Retry
                      </button>
                    ))}
                  <button
                    type="button"
                    onClick={() => {
                      setPending((list) => list.filter((x) => x.clientId !== p.clientId));
                      if (!text.trim()) setText(p.text);
                    }}
                    className="min-h-11 rounded-full px-2.5 font-medium text-muted-foreground underline hover:bg-secondary"
                  >
                    Edit
                  </button>
                </div>
              )}
            </li>
          ))}
        </ol>
        <div ref={bottom} />
      </div>

      <div className="border-t border-border px-3 pb-[calc(12px+var(--sa-b))] pt-3 lg:pb-3.5 lg:pl-5 lg:pr-[76px]">
        {/* 1090: the composer is always there. When it can't send, it says why and where to answer instead. */}
        {readOnly ? (
          <p id={`dm-lock-${thread.id}`} role="note" className="mb-2 rounded-2xl bg-secondary/60 p-3.5 text-sm">
            Editors can read messages. The workspace owner or a manager answers them.
          </p>
        ) : block?.code === "WINDOW_CLOSED" ? (
          <div id={`dm-lock-${thread.id}`} role="note" className="mb-2 rounded-2xl bg-secondary/60 p-3.5 text-sm">
            <p className="font-medium">The 24-hour reply window has closed.</p>
            <p className="mt-1 text-muted-foreground">
              Meta only lets apps answer within 24 hours of {thread.participantName}&apos;s last message. You can still reply in{" "}
              <a href={appLink} target="_blank" rel="noopener noreferrer" className="underline">
                {thread.platform === "instagram" ? "the Instagram app" : "Meta Business Suite"}
              </a>
              . When they write again, you can answer here.
            </p>
          </div>
        ) : block ? (
          <div id={`dm-lock-${thread.id}`} role="note" className="mb-2 rounded-2xl bg-secondary/60 p-3.5 text-sm">
            <p className="font-medium">{block.message}</p>
            {block.code === "NOT_CONNECTED" ? (
              <a href="/accounts" className="mt-1 inline-flex min-h-11 items-center text-sm underline">
                Go to Accounts
              </a>
            ) : (
              <a href={appLink} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-11 items-center gap-1 text-sm underline">
                Open {name} <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}
          </div>
        ) : null}
        {ideas && (
          <div className="mb-2" role="group" aria-label="Suggested replies">
            <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              <Sparkles className="h-3 w-3" aria-hidden="true" /> Tap one, then make it yours
            </p>
            <ul className="flex flex-col gap-1.5">
              {ideas.map((s) => (
                <li key={s.text}>
                  <button
                    type="button"
                    onClick={() => {
                      setText(s.text.slice(0, MAX));
                      requestAnimationFrame(() => box.current?.focus());
                    }}
                    aria-pressed={text === s.text}
                    className="w-full rounded-2xl bg-card px-3.5 py-2.5 text-left text-sm transition hairline hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <span className="mr-2 text-xs font-semibold uppercase tracking-[0.1em] text-lime-ink dark:text-lime">{s.label}</span>
                    {s.text}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!locked && (
          <p className="mb-2 flex min-w-0 items-center gap-2 px-1 text-[13px] text-muted-foreground">
            <ProfileFace avatar={account?.avatar} name={as} platform={thread.platform} size={24} />
            <span className="min-w-0 truncate">
              Replying as <span className="font-medium text-foreground">{as}</span>
              <span className="sr-only"> on {name}</span>
            </span>
          </p>
        )}
        <form onSubmit={send} className={cn("flex items-end gap-1.5 rounded-[18px] bg-card p-1.5 hairline focus-within:ring-2 focus-within:ring-foreground/25", locked && "opacity-70")}>
          <Button type="button" variant="ghost" size="icon" onClick={suggest} disabled={locked || thinking || !lastIn?.text} aria-label={ideas ? "More reply ideas" : "Suggest replies"} title="Suggest replies" className="h-11 w-11 shrink-0 rounded-[13px]">
            <Sparkles className={cn("h-4 w-4", thinking && "animate-pulse")} aria-hidden="true" />
          </Button>
          <Textarea
            ref={box}
            rows={1}
            value={text}
            maxLength={MAX}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            disabled={locked}
            aria-disabled={locked}
            aria-describedby={locked ? `dm-lock-${thread.id}` : undefined}
            placeholder={locked ? (readOnly ? "Editors can't reply" : block?.code === "WINDOW_CLOSED" ? "Reply window closed" : "Replies unavailable here") : `Message ${thread.participantName}…`}
            aria-label={`Message ${thread.participantName}`}
            className="max-h-40 min-h-[44px] rounded-none border-0 bg-transparent px-1 py-2.5 text-[16px] shadow-none outline-none ring-0 [box-shadow:none] focus:bg-transparent lg:text-[15px]"
          />
          <Button type="submit" variant="lime" size="icon" disabled={locked || busy || !text.trim()} aria-label={busy ? "Sending" : "Send message"} className="h-11 w-11 shrink-0 rounded-[13px]">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
          </Button>
        </form>
        {!locked && (
          <p className="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-muted-foreground">
            <span className="hidden lg:inline">
              <Kbd>Enter</Kbd> send
            </span>
            <span className="hidden lg:inline">
              <Kbd>Shift</Kbd>
              <Kbd>Enter</Kbd> new line
            </span>
            <span className="lg:ml-auto" suppressHydrationWarning>
              {hrs >= 1 ? `You can reply for about ${Math.floor(hrs)} more ${Math.floor(hrs) === 1 ? "hour" : "hours"}.` : "Less than an hour left to reply."} {text.length > MAX - 100 && `${MAX - text.length} characters left.`}
            </span>
          </p>
        )}
        {err && (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {err}
          </p>
        )}
        {!err && left !== null && left <= 3 && (
          <p role="status" className="mt-2 text-sm text-muted-foreground">
            {left === 0 ? "That was your last reply this week on your plan." : `${left} ${left === 1 ? "reply" : "replies"} left this week on your plan.`}
          </p>
        )}
      </div>
    </section>
  );
}
