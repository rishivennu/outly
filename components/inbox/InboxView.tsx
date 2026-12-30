"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Archive, ArchiveRestore, ArrowLeft, Check, ExternalLink, Eye, EyeOff, Image as ImageIcon, Lightbulb, Link2, Mail, MailOpen, MessagesSquare, Play, RefreshCw, Reply, Search, Send, Sparkles, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/shared/Toast";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { targetErrorCopy } from "@/components/shared/errorCopy";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PopMenu, type PopMenuItem } from "@/components/shared/PopMenu";
import { ProfileFace } from "@/components/accounts/ProfileFace";
import { ProfilesBar } from "@/components/accounts/ProfilesBar";
import { api, ApiError } from "@/lib/client/api";
import { PLATFORM_META, platformLength, replyLimit, type Platform } from "@/lib/domain";
import { aspectOf } from "@/lib/inbox-media";
import { cleanPick, countFor, pickParam, picks, pickText } from "@/lib/accounts-bar-core";
import { commentKey, commentScope, isInboxSort, mergeComments, messageScope, sortItems, type CommentData, type Held, type InboxSort, type TabScope } from "@/lib/inbox-core";
import { latest as lastWins } from "@/lib/client/latest";
import { useProfilePick } from "@/lib/client/profile-pick";
import { cn } from "@/lib/utils";
import { useTabMemory } from "@/lib/client/tab-state";
import { takeDeepLink } from "@/lib/client/deep-link";
import { useFresh } from "@/components/shell/PageFresh";
import type { InboxAccount, InboxComment, InboxProblem } from "@/lib/inbox";
import { EmojiButton } from "./EmojiButton";
import { MessagesView, type DmData } from "./MessagesView";
import { commentDraftKey, readDraft, writeDraft } from "./drafts";
import { ListResizer } from "./ListResizer";
import { leaveSend, readSend, useSend, writeSend } from "./sends";
import { ViewBar, type ScopeView } from "./ViewBar";
import { hasPreview, usePreview, VideoPreview } from "./VideoPreview";
import { AutoHideButton } from "./AutoHideSheet";
import { ago, ConnectionStrip, EmptyAction, InboxRow, InboxTabs, isTyping, isWide, joinNames, Kbd, ListSkeleton, PersonAvatar, popOpen, ReconnectMenu, stripButton, Tag, useMobileLock, type InboxTab, type PaneProps } from "./InboxList";

type Data = CommentData;

/**
 * 1093: the inbox as a mail client. One compact header, one connection strip, a dense list on the left and the open
 * comment or conversation on the right (full screen on a phone). Messages (1031) are the second tab.
 * R1624: one profile bar under the tabs picks whose items both tabs show; each tab uses the picked ones it can.
 * R1625: on a computer that is Home's bar, across the page, and the search takes what the tabs leave of the row above it;
 * on a phone it is one menu button.
 */
export function InboxView({ initial, dms, initialTab = "comments", renderedAt, readOnly = false }: { initial: Data; dms?: DmData; initialTab?: InboxTab; renderedAt?: number; readOnly?: boolean }) {
  // 1114: with no ?tab= in the link (the tab bar's), Comments or Messages as you left them.
  const params = useSearchParams();
  const keptTab = useTabMemory<InboxTab>("inbox:tab", (v) => (v === "messages" || v === "comments" ? v : null));
  // A notification about one comment (?comment=) always opens on Comments, whatever tab was kept.
  const restoredTab = dms && !params?.get("tab") && !params?.get("comment") && keptTab.saved === "messages" ? "messages" : null;
  const [tab, setTab] = useState<InboxTab>(restoredTab ?? (dms ? initialTab : "comments"));
  const { save: saveTab } = keptTab;
  useEffect(() => saveTab(tab), [tab, saveTab]);
  useEffect(() => {
    if (restoredTab) {
      const u = new URL(window.location.href);
      u.searchParams.set("tab", "messages");
      window.history.replaceState(null, "", u.toString());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pickTab = (t: InboxTab) => {
    setTab(t);
    const u = new URL(window.location.href);
    if (t === "messages") u.searchParams.set("tab", "messages");
    else u.searchParams.delete("tab");
    window.history.replaceState(null, "", u.toString());
  };
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const [tick, setTick] = useState({ n: 0, quiet: false });
  const refreshTick = tick.n;
  const setRefreshTick = (f: (n: number) => number) => setTick((t) => ({ n: f(t.n), quiet: false }));
  // 1114: opened from the background preload a minute or more after it was loaded: fetch the latest quietly, the way
  // the refresh button does (the list stays on screen meanwhile).
  useFresh(renderedAt, 60_000, () => setTick((t) => ({ n: t.n + 1, quiet: true })));
  const [busy, setBusy] = useState(false);
  // The tab that isn't mounted keeps what it last had; at first that is worked out from the page's data.
  const [scopes, setScopes] = useState<Record<InboxTab, TabScope>>(() => ({
    comments: commentScope(initial, waitingByAccount(initial.comments), inboxReason),
    messages: messageScope(dms?.profiles ?? [], dms?.counts?.needs ?? {}, []),
  }));
  const onCommentScope = useCallback((s: TabScope) => setScopes((w) => (w.comments === s ? w : { ...w, comments: s })), []);
  const onMessageScope = useCallback((s: TabScope) => setScopes((w) => (w.messages === s ? w : { ...w, messages: s })), []);
  // R1624: one pick for the page. A tab uses the picked profiles it can show and the pick is whole again on the other.
  const everyone = useMemo(() => [...scopes.comments.accounts, ...scopes.messages.accounts.filter((m) => !scopes.comments.accounts.some((c) => c.id === m.id))], [scopes]);
  const { raw, setPick } = useProfilePick("inbox", everyone);
  const picked = useMemo<Record<InboxTab, string[]>>(() => ({ comments: cleanPick(raw, scopes.comments.accounts), messages: cleanPick(raw, scopes.messages.accounts) }), [raw, scopes]);
  const waiting: Record<InboxTab, number> = { comments: countFor(picked.comments, scopes.comments.counts), messages: countFor(picked.messages, scopes.messages.counts) };
  const total = waiting.comments + (dms ? waiting.messages : 0);

  // "/" jumps to search from anywhere on the page, like every mail client.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (!isWide() && document.querySelector("[data-inbox-detail]")) return; // the header search is under the open item
      e.preventDefault();
      setSearchOpen(true);
      requestAnimationFrame(() => search.current?.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const tabs = dms ? <InboxTabs tab={tab} onPick={pickTab} counts={waiting} /> : null;
  const scope = scopes[tab];
  const pane: PaneProps = { pick: picked[tab], onPick: setPick, onScope: tab === "messages" ? onMessageScope : onCommentScope, query, refreshTick, refreshQuiet: tick.quiet, onBusy: setBusy };

  // R1505: with the floating dock the pane ends above it (dock 72px at max(16px, safe area) + 8px air), so the reply box is never under it.
  return (
    <div className="page-frame flex flex-col gap-3 pt-3 lg:h-[calc(100dvh-var(--dtop-h,0px))] lg:min-h-[560px] lg:pb-5 lg:pt-5 lg:[body:has([data-nav=dock])_&]:h-[calc(100dvh-var(--dtop-h,0px)-max(16px,var(--sa-b))-80px)] lg:[body:has([data-nav=dock])_&]:pb-3">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="font-display st-title font-bold leading-none tracking-[-0.02em]">Inbox</h1>
        <p className="min-w-0 truncate pt-1 text-[13px] text-muted-foreground" aria-live="polite">
          {total > 0 ? (
            <>
              <span className="font-semibold text-foreground">{total} waiting</span>
              <span className="hidden sm:inline lg:hidden xl:inline"> for a reply</span>
            </>
          ) : (
            "All caught up"
          )}
        </p>
        {tabs && <div className="order-2 w-full lg:order-none lg:w-[272px] xl:w-[320px]">{tabs}</div>}
        <span className="flex-1 lg:hidden" />
        <label className={cn("relative order-1 w-full lg:order-none lg:block lg:w-auto lg:min-w-[150px] lg:flex-1", searchOpen ? "block" : "hidden")}>
          <span className="sr-only">Search the inbox</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            ref={search}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                setSearchOpen(false);
                e.currentTarget.blur();
              }
            }}
            placeholder="Search people and comments"
            className="h-11 w-full rounded-xl bg-card pl-9 pr-10 text-[16px] text-foreground placeholder:text-muted-foreground hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring lg:h-10 lg:text-[14px]"
          />
          <span aria-hidden="true" className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 lg:block">
            <Kbd>/</Kbd>
          </span>
        </label>
        <Button variant="ghost" size="icon" onClick={() => setSearchOpen((v) => !v)} aria-label={searchOpen ? "Close search" : "Search the inbox"} aria-expanded={searchOpen} className="text-foreground lg:hidden">
          {searchOpen ? <X className="h-5 w-5" aria-hidden="true" /> : <Search className="h-5 w-5" aria-hidden="true" />}
        </Button>
        {tab === "comments" && !readOnly && initial.platforms?.includes("threads") && <AutoHideButton onChanged={() => setRefreshTick((n) => n + 1)} />}
        <Button variant="outline" onClick={() => setRefreshTick((n) => n + 1)} disabled={busy} aria-label={busy ? "Checking for new comments and messages" : "Refresh"} className="h-11 w-11 px-0 lg:w-auto lg:rounded-xl lg:px-4">
          <RefreshCw className={cn("h-4 w-4", busy && "animate-spin")} aria-hidden="true" />
          <span className="hidden lg:inline">{busy ? "Checking…" : "Refresh"}</span>
        </Button>
      </header>
      <ProfilesBar
        wide
        menu
        accounts={scope.accounts}
        pick={picked[tab]}
        onPick={setPick}
        label={tab === "messages" ? "Profiles in Messages" : "Profiles in Comments"}
        counts={scope.counts}
        problems={scope.problems}
        elsewhere={scope.elsewhere}
        elsewhereTitle={tab === "messages" ? "Not in Messages" : "Not in Comments"}
      />

      {tab === "messages" && dms ? <MessagesView key="messages" initial={dms} {...pane} /> : <CommentsPane key="comments" initial={initial} hasTabs={!!dms} readOnly={readOnly} {...pane} />}
    </div>
  );
}

const norm = (s: string | null | undefined) => (s ?? "").trim().replace(/^@+/, "").toLowerCase();

/** The creator's own handles, as the platforms print them. A reply from one of these means the comment is answered. */
export function ownNames(comments: InboxComment[]) {
  const s = new Set<string>();
  for (const c of comments) {
    if (c.media?.account) s.add(norm(c.media.account));
    // R1483: a text post has no media, so the account's own names come with every comment too.
    for (const o of c.owner ?? []) s.add(norm(o));
  }
  return s;
}
/** R1483: the platform's author id decides when both sides have one (a stranger may share a Page's name); else the name. */
export const byOwner = (author: Pick<InboxComment, "authorName" | "authorId">, c: InboxComment, mine: Set<string>) =>
  author.authorId && c.ownerId ? author.authorId === c.ownerId : mine.has(norm(author.authorName)) || (c.owner ?? []).some((o) => norm(o) === norm(author.authorName));
export const hasOwnReply = (c: InboxComment, mine: Set<string>) => (c.replies ?? []).some((r) => byOwner(r, c, mine));
/** The creator's own comment under their post: nothing to answer. */
export const isOwn = (c: InboxComment, mine: Set<string>) => byOwner(c, c, mine);
/**
 * R1483: Threads answers a reply under a comment directly (Meta's "reply to any reply under the root post").
 * Instagram only answers top-level comments and Facebook posts an answer to a reply under its top-level comment,
 * so their replies keep no Reply action of their own.
 */
export const canAnswerReply = (c: InboxComment, r: InboxComment, mine: Set<string>) => c.platform === "threads" && c.canReply && !byOwner(r, c, mine);
/** What the reply box sends: the reply chosen under the comment (with the comment as its root), else the comment. */
export const replyBody = (c: InboxComment, to: InboxComment | null, text: string) => (to ? { targetId: c.targetId, commentId: to.id, rootId: c.id, text } : { targetId: c.targetId, commentId: c.id, text });
const stillWaiting = (comments: InboxComment[]) => {
  const mine = ownNames(comments);
  return comments.filter((c) => !c.archived && !c.hidden && !hasOwnReply(c, mine) && !isOwn(c, mine));
};
export const commentsWaiting = (comments: InboxComment[]) => stillWaiting(comments).length;
const perAccount = (list: readonly InboxComment[]) => list.reduce<Record<string, number>>((n, c) => ({ ...n, [c.accountId]: (n[c.accountId] ?? 0) + 1 }), {});
/** R1624: the profile bar's badges: comments waiting for a reply, per account id. */
export const waitingByAccount = (comments: InboxComment[]) => perAccount(stillWaiting(comments));

/** R1423: what the moderation route does. Hidden comments don't wait for a reply. */
export type ModerateAction = "hide" | "unhide" | "delete";

/** The list after one moderation step on a comment or on one of its replies (parentKey set). */
export function moderated(comments: InboxComment[], key: string, replyId: string | null, action: ModerateAction): InboxComment[] {
  const hidden = action === "hide";
  if (replyId === null) return action === "delete" ? comments.filter((c) => keyOf(c) !== key) : comments.map((c) => (keyOf(c) === key ? { ...c, hidden } : c));
  return comments.map((c) => {
    if (keyOf(c) !== key) return c;
    const replies = (c.replies ?? []) as InboxComment[];
    return { ...c, replies: action === "delete" ? replies.filter((r) => r.id !== replyId) : replies.map((r) => (r.id === replyId ? { ...r, hidden } : r)) };
  });
}

/** Put one comment back as it was before a step the server refused (at its old place if it had been removed). */
export function restored(comments: InboxComment[], before: InboxComment, index: number): InboxComment[] {
  const key = keyOf(before);
  if (comments.some((c) => keyOf(c) === key)) return comments.map((c) => (keyOf(c) === key ? before : c));
  const out = comments.slice();
  out.splice(Math.min(Math.max(index, 0), out.length), 0, before);
  return out;
}

/** Phase 2: the four views of the filter row. Archived ones only show under Archived. */
export type CommentView = "reply" | "unread" | "all" | "archived";
export const COMMENT_VIEWS: readonly CommentView[] = ["reply", "unread", "all", "archived"];
const VIEW_LABEL: Record<CommentView, string> = { reply: "Needs reply", unread: "Unread", all: "All", archived: "Archived" };
const ACTIVE_VIEW = 'section[aria-label="Comments"] [aria-label="Which to show"] button[aria-pressed="true"]';

/** Marked by hand wins; a comment never opened is unread until it is answered. */
export const isUnread = (c: Pick<InboxComment, "read">, replied: boolean) => c.read === "unread" || (c.read === null && !replied);

export function inView(view: CommentView, c: Pick<InboxComment, "read" | "archived">, replied: boolean) {
  if (view === "archived") return c.archived;
  if (c.archived) return false;
  if (view === "reply") return !replied;
  if (view === "unread") return isUnread(c, replied);
  return true;
}

/** Search covers who, what they said, the post it is on and the platform's name. */
export function matchesQuery(c: Pick<InboxComment, "authorName" | "text" | "postTitle" | "platform">, q: string) {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return `${c.authorName} ${c.text} ${c.postTitle ?? ""} ${PLATFORM_META[c.platform]?.name ?? ""}`.toLowerCase().includes(s);
}

/** Rows drawn at a time; "Show more" adds the next batch, so a busy account never renders thousands at once. */
export const COMMENT_PAGE = 40;
/** The state route takes at most 100 at a time. */
export const STATE_BATCH = 100;

/** R1624: the view and the order, as they were left. Kept before that: a platform with the view, or only "Needs reply". */
export function keptView(v: unknown): { view: CommentView; sort: InboxSort } | null {
  const o = v as { view?: unknown; sort?: unknown; needsOnly?: unknown } | null;
  if (!o || typeof o !== "object") return null;
  const sort = isInboxSort(o.sort) ? o.sort : "recent";
  if (typeof o.view === "string" && (COMMENT_VIEWS as readonly string[]).includes(o.view)) return { view: o.view as CommentView, sort };
  if (typeof o.needsOnly === "boolean") return { view: o.needsOnly ? "reply" : "all", sort };
  return null;
}
const keyOf = commentKey;
const titleOf = (c: InboxComment) => c.postTitle ?? "a post";

function CommentsPane({ initial, hasTabs, readOnly, pick, onPick, onScope, query, refreshTick, refreshQuiet, onBusy }: PaneProps & { initial: Data; hasTabs: boolean; readOnly: boolean }) {
  const toast = useToast();
  const [data, setData] = useState<Data>(initial);
  // 1114: the view and the order as you left them (kept for this tab, for half an hour).
  const kept = useTabMemory<{ view: CommentView; sort: InboxSort }>("inbox:comments", keptView);
  // R1505: the account each item came in on.
  const accountOf = useMemo(() => new Map((data.accounts ?? []).map((a) => [a.id, a])), [data.accounts]);
  const pickKey = pick.join();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<CommentView>(kept.saved?.view ?? "reply");
  const [sort, setSort] = useState<InboxSort>(kept.saved?.sort ?? "recent");
  const [limit, setLimit] = useState(COMMENT_PAGE);
  const [deepMissing, setDeepMissing] = useState(false);
  // 1114: a newer server render (a profile switch, a refresh) replaces the list.
  const [given, setGiven] = useState(initial);
  if (initial !== given) {
    setGiven(initial);
    setData(initial);
  }
  const { save: saveFilters } = kept;
  useEffect(() => saveFilters({ view, sort }), [view, sort, saveFilters]);
  useEffect(() => setLimit(COMMENT_PAGE), [view, sort, query, pickKey]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  // 1136: opened from a notification about one comment (/inbox?comment=<id>&target=<id>). The comment is
  // only in the list once the platform has been read again, so the automatic "open the first one" below
  // stands aside for a few seconds rather than snatching the pane away from the one that was asked for.
  const deep = useRef<{ key: string; at: number } | null>(null);
  useEffect(() => {
    const link = takeDeepLink(["comment", "target"]);
    if (!link) return;
    const key = `${link.target}-${link.comment}`;
    deep.current = { key, at: Date.now() };
    setOpenKey(key);
    // Phase 2: a kept pick must not hide the comment the notification is about.
    if (pick.length && !data.comments.some((c) => keyOf(c) === key && picks(pick, c.accountId))) onPick([]);
    const t = setTimeout(() => {
      if (deep.current?.key === key) {
        deep.current = null;
        setDeepMissing(true);
      }
    }, 9_000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Answered from here this visit, even when the platform's copy of the reply hasn't come back yet.
  const [answered, setAnswered] = useState<Set<string>>(() => new Set());
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const preview = usePreview();

  const mine = useMemo(() => ownNames(data.comments), [data.comments]);
  const replied = useCallback((c: InboxComment) => answered.has(keyOf(c)) || hasOwnReply(c, mine) || isOwn(c, mine), [answered, mine]);
  // R1423: a hidden comment is dealt with: it leaves Needs reply and Unread, and stays under All.
  const settled = useCallback((c: InboxComment) => replied(c) || c.hidden, [replied]);
  // R1624: everything below counts and lists the picked profiles only, from what is loaded, so a switch shows at once.
  const scoped = data.comments.filter((c) => picks(pick, c.accountId));
  const waitingList = scoped.filter((c) => !c.archived && !settled(c));
  const unreadCount = scoped.filter((c) => !c.archived && isUnread(c, settled(c))).length;
  const archivedCount = scoped.filter((c) => c.archived).length;
  const scope = useMemo(() => commentScope(data, perAccount(data.comments.filter((c) => !c.archived && !settled(c))), inboxReason), [data, settled]);
  useEffect(() => onScope(scope), [scope, onScope]);
  const failed = data.errors.filter((e) => picks(pick, e.accountId));
  useEffect(() => onBusy(loading), [loading, onBusy]);

  const q = query.trim().toLowerCase();
  // The open comment stays in the list after it is answered, read or archived, so it doesn't vanish under you.
  const order = { key: keyOf, at: (c: InboxComment) => c.createdAt, unread: (c: InboxComment) => !c.archived && isUnread(c, settled(c)), waiting: (c: InboxComment) => !c.archived && !settled(c) };
  const open = scoped.find((c) => keyOf(c) === openKey) ?? null;
  // R1624: its place in the order is the one it had when it was opened.
  const held = useRef<Held>(null);
  if (held.current?.key !== openKey) held.current = open ? { key: keyOf(open), unread: order.unread(open), waiting: order.waiting(open) } : null;
  const visible = sortItems(scoped.filter((c) => (inView(view, c, settled(c)) || keyOf(c) === openKey) && matchesQuery(c, q)), sort, order, held.current);
  const shown = visible.slice(0, limit);
  const views: ScopeView[] = COMMENT_VIEWS.map((v) => ({ id: v, label: VIEW_LABEL[v], count: v === "reply" ? waitingList.length : v === "unread" ? unreadCount : v === "archived" ? archivedCount : undefined }));

  // R1624: when each comment was last changed here, so an answer that was already on its way does not undo it.
  const touched = useRef(new Map<string, number>());
  const touch = useCallback((keys: Iterable<string>) => {
    for (const k of keys) touched.current.set(k, Date.now());
  }, []);

  // Phase 2: read / unread / archive, stored in Outlly only. Shown at once, put back if the server says no.
  const patchState = useCallback(
    async (list: InboxComment[], patch: { read?: boolean; archived?: boolean }, quiet = false) => {
      if (!list.length) return true;
      const before = new Map(list.map((c) => [keyOf(c), { read: c.read, archived: c.archived }]));
      const next = (c: InboxComment): InboxComment => ({ ...c, ...(patch.read !== undefined ? { read: patch.read ? "read" : "unread" } : {}), ...(patch.archived !== undefined ? { archived: patch.archived } : {}) });
      touch(before.keys());
      setData((d) => ({ ...d, comments: d.comments.map((c) => (before.has(keyOf(c)) ? next(c) : c)) }));
      try {
        for (let i = 0; i < list.length; i += STATE_BATCH) {
          const items = list.slice(i, i + STATE_BATCH).map((c) => ({ accountId: c.accountId, itemId: c.id }));
          await api("/api/inbox/state", { method: "PATCH", json: { items, ...patch } });
        }
        return true;
      } catch (e) {
        setData((d) => ({ ...d, comments: d.comments.map((c) => (before.has(keyOf(c)) ? { ...c, ...before.get(keyOf(c))! } : c)) }));
        if (!quiet || !(e instanceof ApiError && e.status === 429)) toast(e instanceof ApiError ? e.message : "That didn't save. Check your connection and try again.", "error");
        return false;
      } finally {
        touch(before.keys());
      }
    },
    [toast, touch],
  );
  const markRead = useCallback((c: InboxComment | null | undefined) => {
    if (c && isUnread(c, settled(c))) void patchState([c], { read: true }, true);
  }, [patchState, settled]);
  const toggleRead = (c: InboxComment) => {
    const unread = isUnread(c, settled(c));
    void patchState([c], { read: unread }).then((ok) => ok && toast(unread ? "Marked as read." : "Marked as unread.", "ok", { action: { label: "Undo", onClick: () => void patchState([c], { read: !unread }) } }));
  };
  const toggleArchive = (c: InboxComment) => {
    const archive = !c.archived;
    void patchState([c], { archived: archive }).then((ok) => {
      if (!ok) return;
      toast(archive ? "Archived. It only leaves your Outlly inbox; it stays on the platform." : "Moved back to the inbox.", "ok", { action: { label: "Undo", onClick: () => void patchState([c], { archived: !archive }) } });
    });
  };
  const markAllRead = () => {
    const list = visible.filter((c) => !c.archived && isUnread(c, settled(c)));
    void patchState(list, { read: true }).then((ok) => ok && toast(`${list.length} marked as read.`, "ok"));
  };

  // R1423: hide, unhide and delete on the platform. Shown at once, put back with a toast if the platform says no.
  const latest = useRef(data);
  latest.current = data;
  const [askDelete, setAskDelete] = useState<{ comment: InboxComment; parent: InboxComment | null } | null>(null);
  // The dialog has no trigger of its own, so nothing puts focus back when it closes: the Delete button that opened it does.
  const deleteFrom = useRef<HTMLElement | null>(null);
  const askToDelete = (comment: InboxComment, parent: InboxComment | null) => {
    deleteFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // R1624: chosen in the overflow menu, which is gone by the time the dialog closes: back to the menu's button.
    if (deleteFrom.current?.closest("[role=menu]")) deleteFrom.current = document.querySelector<HTMLElement>("#comment-actions [aria-haspopup=menu]");
    setAskDelete({ comment, parent });
  };
  // One moderation step per comment at a time: the ref answers a double click at once, the state disables the buttons.
  const inFlight = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const moderate = async (c: InboxComment, parent: InboxComment | null, action: ModerateAction) => {
    const top = parent ?? c;
    const key = keyOf(top);
    const index = latest.current.comments.findIndex((x) => keyOf(x) === key);
    const before = latest.current.comments[index];
    const busyKey = keyOf(c);
    if (!before || inFlight.current.has(busyKey)) return;
    inFlight.current.add(busyKey);
    setPending(new Set(inFlight.current));
    const pname = PLATFORM_META[c.platform].name;
    if (action === "delete" && !parent && openKey === key) {
      const rest = visible.filter((x) => keyOf(x) !== key);
      const next = rest[Math.min(Math.max(visible.findIndex((x) => keyOf(x) === key), 0), rest.length - 1)];
      // A phone goes back to the list, so focus lands on the row that took the deleted one's place.
      // The view's last comment leaves no row: the active view button (Needs reply, All...) takes focus.
      setOpenKey(next && isWide() ? keyOf(next) : null);
      requestAnimationFrame(() => (next ? rows.current.get(keyOf(next)) : document.querySelector<HTMLElement>(ACTIVE_VIEW))?.focus());
    }
    touch([key]);
    setData((d) => ({ ...d, comments: moderated(d.comments, key, parent ? c.id : null, action) }));
    try {
      const r = await api<{ practice?: boolean; stateSaved?: boolean }>("/api/inbox/moderate", { method: "POST", json: { targetId: c.targetId, commentId: c.id, action } });
      const said = action === "hide" ? `Hidden on ${pname}` : action === "unhide" ? `Showing on ${pname} again` : `Deleted from ${pname}`;
      if (r.stateSaved === false) toast(`${said}, but Outlly couldn't save the label. It may show again after a refresh.`, "info");
      else {
        const note = r.practice ? ` This is a practice account, so ${pname} wasn't told.` : "";
        toast(`${said}.${note}`, "ok", action === "hide" ? { action: { label: "Undo", onClick: () => void moderate({ ...c, hidden: true }, parent, "unhide") } } : undefined);
      }
    } catch (e) {
      setData((d) => ({ ...d, comments: restored(d.comments, before, index) }));
      toast(e instanceof ApiError ? e.message : `We couldn't tell if that reached ${pname}. Check the comment on ${pname}, then refresh the inbox.`, "error");
    } finally {
      touch([key]);
      inFlight.current.delete(busyKey);
      setPending(new Set(inFlight.current));
    }
  };

  // R1624: the last request wins: a newer pick cancels the load before it, and an answer only replaces its own accounts.
  const [turns] = useState(() => lastWins());
  useEffect(() => () => turns.stop(), [turns]);
  // 1114: when the last load started and whether it is still out, so the freshness pass never repeats one.
  const lastLoad = useRef({ at: 0, out: false });
  const load = async (ids: readonly string[]) => {
    const turn = turns.next();
    const at = Date.now();
    lastLoad.current = { at, out: true };
    setLoading(true);
    setError(null);
    try {
      const only = pickParam(ids);
      const next = await api<Data>(`/api/inbox${only ? `?account=${encodeURIComponent(only)}` : ""}`, { signal: turn.signal });
      if (!turn.live()) return;
      const mineNow = new Set([...touched.current].filter(([, t]) => t >= at).map(([k]) => k));
      setData((d) => mergeComments(d, next, ids, mineNow));
    } catch (e) {
      if (turn.live()) setError(e instanceof ApiError ? e.message : "We couldn't reach your comments just now.");
    } finally {
      if (turn.live()) {
        setLoading(false);
        lastLoad.current.out = false;
      }
    }
  };
  const loadRef = useRef(load);
  loadRef.current = load;
  const firstTick = useRef(refreshTick);
  useEffect(() => {
    const l = lastLoad.current;
    if (refreshTick === firstTick.current) return;
    // The quiet pass right after a load (the kept filter's, on opening) would only fetch the same thing again.
    if (refreshQuiet && (l.out || Date.now() - l.at < 5_000)) return;
    void loadRef.current(pick);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);
  // R1624: another profile: its loaded comments show at once, then the latest come in quietly. The open comment closes
  // when it belongs to a profile that is not picked (the page itself arrives with everything, so opening asks nothing).
  const lastPick = useRef(pickKey);
  useEffect(() => {
    if (lastPick.current === pickKey) return;
    lastPick.current = pickKey;
    setOpenKey((k) => {
      const c = k ? latest.current.comments.find((x) => keyOf(x) === k) : null;
      return c && !picks(pick, c.accountId) ? null : k;
    });
    void loadRef.current(pick);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickKey]);

  // Side by side, the right side is never blank: open the first comment. On a phone the list comes first.
  const firstKey = visible[0] ? keyOf(visible[0]) : null;
  useEffect(() => {
    if (deep.current && (open ? keyOf(open) === deep.current.key : Date.now() - deep.current.at < 8_000)) {
      if (open) {
        deep.current = null; // the asked-for comment arrived
        markRead(open);
      }
      return;
    }
    if (!open && firstKey && isWide()) setOpenKey(firstKey);
  }, [open, firstKey]);

  // Opened by the creator (a tap, J / K): that counts as read. The automatic first pick on a wide screen does not.
  const openByUser = useCallback(
    (k: string) => {
      const c = data.comments.find((x) => keyOf(x) === k);
      if (c) held.current = { key: k, unread: !c.archived && isUnread(c, settled(c)), waiting: !c.archived && !settled(c) };
      setOpenKey(k);
      markRead(c);
    },
    [data.comments, markRead, settled],
  );
  const go = useCallback((k: string) => {
    openByUser(k);
    requestAnimationFrame(() => rows.current.get(k)?.focus());
  }, [openByUser]);

  // Escape closes one layer at a time. A dialog closes itself on Escape before the listener below runs, and by
  // then the state already says "closed". So what was open is noted at the very start of the key press.
  const layerOpen = useRef(false);
  layerOpen.current = !!askDelete || !!preview.open;
  const layerAtKey = useRef(false);
  const popAtKey = useRef(false);
  useEffect(() => {
    const mark = (e: KeyboardEvent) => {
      if (e.key === "Escape") popAtKey.current = popOpen();
      if (e.key === "Escape") layerAtKey.current = layerOpen.current;
    };
    window.addEventListener("keydown", mark, true);
    return () => window.removeEventListener("keydown", mark, true);
  }, []);

  // J / K walk the list; Escape closes the full-screen comment on a phone.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // R1624: and an open menu's only closes the menu.
      if (e.key === "Escape" && popAtKey.current) return;
      // The delete dialog's Escape only closes the dialog.
      if (e.key === "Escape" && open && !isWide() && !preview.open && !layerAtKey.current) {
        // In the reply box, the first Escape only leaves the box; the draft stays.
        if (isTyping(e.target)) {
          (e.target as HTMLElement).blur();
          return;
        }
        const k = keyOf(open);
        setOpenKey(null);
        requestAnimationFrame(() => rows.current.get(k)?.focus());
        return;
      }
      if (isTyping(e.target) || (e.key !== "j" && e.key !== "k") || !visible.length) return;
      const i = visible.findIndex((c) => keyOf(c) === openKey);
      const next = e.key === "j" ? Math.min(visible.length - 1, i + 1) : Math.max(0, i - 1);
      e.preventDefault();
      if (next >= limit) setLimit((n) => n + COMMENT_PAGE);
      go(keyOf(visible[next]));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, openKey, open, go, preview.open, limit]);

  useMobileLock(!!open);

  const onReplied = (c: InboxComment, reply: InboxComment) => {
    touch([keyOf(c)]);
    setData((d) => ({ ...d, comments: d.comments.map((x) => (keyOf(x) === keyOf(c) ? { ...x, replies: [...(x.replies ?? []), reply] } : x)) }));
    setAnswered((s) => new Set(s).add(keyOf(c)));
    setData((d) => ({ ...d, comments: d.comments.map((x) => (keyOf(x) === keyOf(c) ? { ...x, read: "read" } : x)) }));
    toast("Reply sent.");
  };

  const pos = open ? sortItems(waitingList, sort, order, held.current).findIndex((c) => keyOf(c) === keyOf(open)) : -1;
  const whose = scope.accounts.length > 1 ? pickText(pick, scope.accounts) : null;

  return (
    <>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {/* R1624: the health button in the bar lists every problem; the page says it only when nothing at all came in. */}
      {scoped.length === 0 && failed.length > 0 && <CommentProblems errors={failed} accounts={data.accounts} busy={loading} onRetry={() => void load(pick)} />}

      <div className="-mx-[var(--frame-gutter)] min-h-0 flex-1 lg:mx-0 lg:grid lg:grid-cols-[min(var(--inbox-list,440px),55%)_1px_minmax(0,1fr)] lg:overflow-hidden lg:rounded-[24px] lg:bg-card lg:hairline card-glass card-glass-desk">
        <section aria-label="Comments" className="flex min-h-0 min-w-0 flex-col">
          <div className="px-[var(--frame-gutter)] pb-2 lg:px-3 lg:pt-3">
            <ViewBar views={views} view={view} onView={(v) => setView(v as CommentView)} sort={sort} onSort={setSort} />
          </div>
          <div role={hasTabs ? "tabpanel" : undefined} id="inbox-panel-comments" aria-labelledby={hasTabs ? "inbox-tab-comments" : undefined} aria-busy={loading} className="min-h-0 flex-1 border-t border-border/70 [scrollbar-color:hsl(var(--foreground)/0.25)_transparent] [scrollbar-width:thin] lg:overflow-y-auto lg:overscroll-contain">
            {deepMissing && (
              <p role="status" className="flex items-start gap-2 border-b border-border/70 px-[var(--frame-gutter)] py-3 text-[13px] text-muted-foreground lg:px-4">
                <span className="min-w-0 flex-1">That comment isn&apos;t on the platform any more, or it hasn&apos;t come through yet. Refresh in a minute to check again.</span>
                <button type="button" onClick={() => setDeepMissing(false)} aria-label="Hide this note" className="-my-2 grid h-11 w-11 shrink-0 place-items-center rounded-full [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </p>
            )}
            {scoped.length === 0 && loading ? (
              <ListSkeleton label="Loading comments" />
            ) : scoped.length === 0 ? (
              <div className="p-10 text-center">
                <MessagesSquare className="mx-auto h-8 w-8 text-muted-foreground" strokeWidth={1.6} aria-hidden="true" />
                <p className="mt-3 font-medium">{failed.length ? "These comments didn't load." : pick.length && whose ? `No comments on ${whose} yet.` : data.targets === 0 ? "No comments to show yet." : "No comments yet."}</p>
                {!pick.length && !failed.length && <p className="mx-auto mt-1 max-w-xs text-sm text-muted-foreground">{data.targets === 0 ? "Connect an account on the Accounts page and comments on your recent posts land here." : "We checked your recent posts on every connected account. Give it time."}</p>}
                {pick.length > 0 && <EmptyAction onClick={() => onPick([])}>Show all profiles</EmptyAction>}
              </div>
            ) : visible.length === 0 ? (
              <div className="p-10 text-center">
                {view === "archived" && !q ? <Archive className="mx-auto h-7 w-7 text-muted-foreground" aria-hidden="true" /> : <Check className="mx-auto h-7 w-7 text-lime-ink" aria-hidden="true" />}
                <p className="mt-3 font-medium">{q ? "Nothing matches that search." : view === "archived" ? "Nothing archived." : view === "unread" ? "No unread comments." : view === "reply" ? "You've answered everyone." : "No comments here."}</p>
                {!q && view === "archived" && <p className="mx-auto mt-1 max-w-xs text-sm text-muted-foreground">Archive a comment to clear it from your inbox. It stays on the platform.</p>}
                {whose && <p className="mx-auto mt-1 max-w-xs text-sm text-muted-foreground">Showing {whose}.</p>}
                {!q && (view === "reply" || view === "unread") && <EmptyAction onClick={() => setView("all")}>Show all comments</EmptyAction>}
                {pick.length > 0 && <EmptyAction onClick={() => onPick([])}>Show all profiles</EmptyAction>}
              </div>
            ) : (
              <>
                {view === "unread" && unreadCount > 0 && (
                  <div className="flex items-center gap-2 border-b border-border/70 px-[var(--frame-gutter)] py-1 text-[13px] text-muted-foreground lg:px-4">
                    <span className="tabular-nums">{unreadCount} unread</span>
                    <button type="button" onClick={markAllRead} className="ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 font-medium text-foreground [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
                      <MailOpen className="h-4 w-4" aria-hidden="true" /> Mark all as read
                    </button>
                  </div>
                )}
                <ul aria-label={`${VIEW_LABEL[view]} comments`}>
                  {shown.map((c) => {
                    const k = keyOf(c);
                    const done = replied(c);
                    const unread = !c.archived && isUnread(c, done || c.hidden);
                    const pname = PLATFORM_META[c.platform].name;
                    // R1505: the account it came in on; the platform is the badge on the avatar.
                    const who = accountOf.get(c.accountId)?.handle ?? null;
                    const where = `${who ?? pname} · on ${titleOf(c)}`;
                    return (
                      <InboxRow
                        key={k}
                        id={`row-${k}`}
                        ref={(el) => {
                          if (el) rows.current.set(k, el);
                          else rows.current.delete(k);
                        }}
                        selected={k === openKey}
                        needsReply={!done && !c.hidden}
                        unread={unread}
                        muted={c.hidden}
                        name={c.authorName}
                        avatar={<PersonAvatar name={c.authorName} platform={c.platform} />}
                        tag={c.hidden ? <Tag>Hidden</Tag> : c.practice ? <Tag>Practice</Tag> : c.archived ? <Tag>Archived</Tag> : c.text.includes("?") ? <Tag tone="question">Question</Tag> : null}
                        time={ago(c.createdAt)}
                        preview={c.text}
                        context={
                          done ? (
                            <>
                              <Check className="h-3.5 w-3.5 shrink-0 text-lime-ink" aria-hidden="true" />
                              <span className="shrink-0 font-medium text-lime-ink">{isOwn(c, mine) ? "Your comment" : "Replied"}</span>
                              <span className="truncate">· {where}</span>
                            </>
                          ) : (
                            <span className="truncate">{where}</span>
                          )
                        }
                        label={`${c.authorName} on ${pname}${who ? ` (${who})` : ""}, ${c.hidden ? "hidden, " : ""}${unread ? "unread, " : ""}${done ? "replied" : c.hidden ? "no reply needed" : "needs a reply"}, on ${titleOf(c)}: ${c.text.slice(0, 90)}`}
                        onOpen={() => openByUser(k)}
                      />
                    );
                  })}
                </ul>
                {visible.length > shown.length && (
                  <div className="p-3 text-center">
                    <button type="button" onClick={() => setLimit((n) => n + COMMENT_PAGE)} className="inline-flex min-h-11 items-center rounded-full bg-card px-5 text-sm font-medium text-foreground hairline [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
                      Show more <span className="ml-1 tabular-nums text-muted-foreground">({visible.length - shown.length} left)</span>
                    </button>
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
              {waitingList.length} of {scoped.length - archivedCount} need a reply{archivedCount ? ` · ${archivedCount} archived` : ""}
            </span>
          </footer>
        </section>
        <ListResizer />

        <div data-inbox-detail={open ? "" : undefined} className={cn("min-h-0 min-w-0 flex-col", open ? "fixed inset-0 z-[60] flex bg-background lg:static lg:z-auto lg:bg-transparent" : "hidden lg:flex")}>
          {open ? (
            <CommentDetail
              key={keyOf(open)}
              comment={open}
              account={accountOf.get(open.accountId) ?? null}
              replied={replied(open)}
              mine={mine}
              readOnly={readOnly}
              position={pos >= 0 ? `${pos + 1} of ${waitingList.length} waiting` : null}
              unread={!open.archived && isUnread(open, settled(open))}
              onToggleRead={() => toggleRead(open)}
              onToggleArchive={() => toggleArchive(open)}
              onModerate={(c, parent, action) => (action === "delete" ? askToDelete(c, parent) : void moderate(c, parent, action))}
              pending={pending}
              onBack={() => {
                const k = keyOf(open);
                setOpenKey(null);
                requestAnimationFrame(() => rows.current.get(k)?.focus());
              }}
              onReplied={onReplied}
              onPreview={(from) => preview.show(open, from)}
            />
          ) : (
            <div className="grid h-full place-items-center p-10 text-center text-sm text-muted-foreground">Pick a comment to read and answer it.</div>
          )}
        </div>
      </div>
      <VideoPreview state={preview.open} all={data.comments} onSelect={preview.select} onClose={preview.close} onClosed={preview.restore} />
      <ConfirmDialog
        open={!!askDelete}
        onOpenChange={(o) => {
          if (o) return;
          setAskDelete(null);
          const from = deleteFrom.current;
          requestAnimationFrame(() => from?.isConnected && from.focus());
        }}
        title={askDelete?.parent ? "Delete this reply?" : "Delete this comment?"}
        body={askDelete ? `It comes off ${PLATFORM_META[askDelete.comment.platform].name} for everyone. This can't be undone.` : ""}
        confirmLabel="Delete"
        onConfirm={() => {
          const a = askDelete;
          setAskDelete(null);
          if (!a) return;
          void moderate(a.comment, a.parent, "delete");
          // A deleted reply takes its button with it; the comment's own actions are the nearest place to land.
          if (a.parent) requestAnimationFrame(() => document.getElementById("comment-actions")?.focus());
        }}
      />
    </>
  );
}

/** Inbox copy for a platform that didn't hand comments over. The upload wording ("didn't like the video") is wrong here. */
export function inboxReason(platform: Platform, code: string) {
  const n = PLATFORM_META[platform].name;
  switch (code) {
    case "AUTH_EXPIRED":
    case "NOT_CONNECTED":
      return `${n} signed Outlly out. Reconnect it to bring new comments in.`;
    case "RATE_LIMITED":
      return `${n} asked us to slow down. Try again in a minute.`;
    case "MEDIA_REJECTED":
      return `${n} wouldn't share comments for this post. It may have been deleted, archived or made private.`;
    case "FORBIDDEN":
      return `${n} isn't letting Outlly read these comments yet.`;
    case "OUT_OF_CREDITS":
      return `${n} paused Outlly: the ${n} app behind your connection ran out of API credit, so new comments can't load yet.`;
    case "NETWORK":
    case "PLATFORM_DOWN":
      return `We couldn't reach ${n}. Try again in a minute.`;
    default:
      return `${n} didn't send these comments back.`;
  }
}

/** The strip's headline: what is missing, in one sentence, without making the creator decode an error. */
export function problemHeadline(errors: InboxProblem[]) {
  const reconnect = Array.from(new Set(errors.filter((e) => e.code === "AUTH_EXPIRED" || e.code === "NOT_CONNECTED").map((e) => e.platform)));
  const rest = errors.filter((e) => !reconnect.includes(e.platform));
  const posts = (list: InboxProblem[]) => new Set(list.map((e) => e.targetId)).size;
  const names = (list: InboxProblem[]) => joinNames(Array.from(new Set(list.map((e) => e.platform))).map((p) => PLATFORM_META[p].name));
  if (reconnect.length) {
    const title = `Reconnect ${joinNames(reconnect.map((p) => PLATFORM_META[p].name))} to get new comments.`;
    const n = posts(rest);
    return { title, body: n ? `Comments on ${n} other ${n === 1 ? "post" : "posts"} didn't load either.` : "Everything else here is up to date.", reconnect, retry: n > 0 };
  }
  const n = posts(rest);
  const title = rest.every((e) => !e.postTitle) ? `Some ${names(rest)} comments didn't load.` : `Comments on ${n} ${names(rest)} ${n === 1 ? "post" : "posts"} didn't load.`;
  return { title, body: "Everything else here is up to date.", reconnect, retry: true };
}

function CommentProblems({ errors, accounts = [], busy, onRetry }: { errors: InboxProblem[]; accounts?: InboxAccount[]; busy: boolean; onRetry: () => void }) {
  const [more, setMore] = useState(false);
  const groups = groupProblems(errors);
  const head = problemHeadline(errors);
  // Hidden for this visit only, and only for this exact set of problems: a new one shows the strip again.
  const sig = errors.map((e) => `${e.platform}:${e.code}:${e.targetId}`).sort().join("|");
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    try {
      setHidden(sessionStorage.getItem("outlly:inbox-notice") === sig);
    } catch {}
  }, [sig]);
  if (hidden) return null;
  const hide = () => {
    try {
      sessionStorage.setItem("outlly:inbox-notice", sig);
    } catch {}
    setHidden(true);
  };
  // R1505: which account, by handle, when the problem names one (two Instagram accounts read as two problems).
  const named = Array.from(new Set(errors.filter((e) => head.reconnect.includes(e.platform) || !head.reconnect.length).map((e) => (e.accountId ? accounts.find((a) => a.id === e.accountId)?.handle : null)).filter((h): h is string => !!h)));
  // R1618 (user, 12-29: the banner took three lines on a desktop): one line. Three or more platforms are counted and
  // shown as their logos (named for screen readers), the handles wait in Details, and one Reconnect button opens a
  // menu of the platforms instead of a button each.
  const many = head.reconnect.length >= 3;
  return (
    <ConnectionStrip
      title={
        <>
          {head.reconnect.length > 1 && (
            <span className="mr-2 inline-flex -space-x-1 align-[-4px]" aria-hidden="true">
              {head.reconnect.map((p) => (
                <PlatformOrb key={p} platform={p} size={18} ring />
              ))}
            </span>
          )}
          {many ? (
            <>
              Reconnect {head.reconnect.length} platforms to get new comments.
              <span className="sr-only"> ({joinNames(head.reconnect.map((p) => PLATFORM_META[p].name))})</span>
            </>
          ) : (
            head.title
          )}
        </>
      }
      body={head.reconnect.length && !head.retry ? undefined : head.body}
      actions={
        <>
          <ReconnectMenu platforms={head.reconnect} returnTo="/inbox" className="hidden sm:inline-flex" />
          {head.retry && (
            <button type="button" onClick={onRetry} disabled={busy} className={cn(stripButton, "disabled:opacity-60")}>
              <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} aria-hidden="true" /> {busy ? "Trying…" : "Try again"}
            </button>
          )}
          <button type="button" onClick={() => setMore((v) => !v)} aria-expanded={more} aria-controls="inbox-problems" className={stripButton}>
            {more ? "Hide details" : head.reconnect.length ? <><span className="sm:hidden">Fix</span><span className="hidden sm:inline">Details</span></> : "Details"}
          </button>
          <button type="button" onClick={hide} aria-label="Hide this notice" title="Hide this notice" className={cn(stripButton, "w-11 justify-center px-0 lg:w-9")}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </>
      }
      details={
        more && (
          <div id="inbox-problems" className="mt-3 border-t border-warning/20 pt-3">
          {named.length > 0 && <p className="mb-3 text-foreground/80">Accounts: {joinNames(named.slice(0, 6))}{named.length > 6 ? ` and ${named.length - 6} more` : ""}.</p>}
          <ul className="space-y-3">
            {groups.map((g) => {
              const copy = targetErrorCopy(g.platform, g.code);
              const where = g.items.length === 1 ? g.items[0].postTitle ?? `Your ${PLATFORM_META[g.platform].name} account` : `${g.items.length} ${PLATFORM_META[g.platform].name} posts`;
              const titles = g.items.map((e) => e.postTitle).filter(Boolean) as string[];
              const details = Array.from(new Set(g.items.map((e) => e.detail).filter(Boolean))) as string[];
              return (
                <li key={`${g.platform}-${g.code}`}>
                  <p className="flex min-w-0 items-center gap-2 font-medium">
                    <PlatformOrb platform={g.platform} size={16} />
                    <span className="truncate">{where}</span>
                  </p>
                  <p className="mt-0.5 text-foreground/80">{inboxReason(g.platform, g.code)}</p>
                  {g.items[0].hint && <p className="mt-1 text-foreground/85">{g.items[0].hint}</p>}
                  {copy.kind === "reconnect" && (
                    <a data-press="" href={`/api/accounts/${g.platform}/connect?returnTo=${encodeURIComponent("/inbox")}`} className="mt-2 inline-flex h-11 items-center gap-2 rounded-full bg-foreground px-5 text-sm font-semibold text-background transition-transform">
                      <Link2 className="h-4 w-4" aria-hidden="true" /> {copy.action}
                    </a>
                  )}
                  {(g.items.length > 1 || details.length > 0) && (
                    <details className="mt-1">
                      <summary className="cursor-pointer py-1 text-xs text-muted-foreground">{g.items.length > 1 ? "Which posts" : "What the platform said"}</summary>
                      {g.items.length > 1 && (
                        <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">
                          {Array.from(new Set(titles)).map((t) => (
                            <li key={t}>{t}</li>
                          ))}
                        </ul>
                      )}
                      {details.map((d) => (
                        <pre key={d} className="mt-1 whitespace-pre-wrap break-all text-xs text-muted-foreground">
                          {d}
                        </pre>
                      ))}
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
          </div>
        )
      }
    />
  );
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** R1505: the voices the reply ideas can take (lib/ai/replies.ts says how each one sounds). */
type ReplyTone = "friendly" | "professional" | "funny" | "short" | "helpful";
const TONES: readonly [ReplyTone, string][] = [
  ["friendly", "Friendly"],
  ["professional", "Professional"],
  ["funny", "Funny"],
  ["short", "Short and direct"],
  ["helpful", "Helpful"],
];

/**
 * The post this comment is on (1052). R1624: one line, so the conversation keeps the height. The thumbnail keeps a wide
 * post's shape and opens the preview in place; text posts and missing media fall back to the platform mark and the
 * caption. "Open post" is in the header's menu.
 */
function ReelCard({ comment, onOpen }: { comment: InboxComment; onOpen: (from: string) => void }) {
  const m = comment.media;
  const [broken, setBroken] = useState(false);
  const id = `pv-${keyOf(comment)}`;
  const pname = PLATFORM_META[comment.platform].name;
  const posted = m?.postedAt ? new Date(m.postedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : null;
  const caption = (m?.caption || comment.postTitle || "").trim();
  // Between 9:16 and 16:9 so a panorama or a tall strip still reads as a thumbnail.
  const ar = Math.min(16 / 9, Math.max(9 / 16, aspectOf(m, comment.platform === "youtube" ? 16 / 9 : 9 / 16)));
  const thumb = !!m && hasPreview(comment);
  return (
    <div data-post-card="" className="flex min-w-0 items-center gap-3 rounded-2xl bg-secondary/40 p-1.5 pr-3 hairline">
      {thumb && m ? (
        <button
          type="button"
          id={id}
          onClick={() => onOpen(id)}
          aria-haspopup="dialog"
          aria-label={`Preview ${m.kind === "image" ? "the photo" : "the video"}: ${titleOf(comment)}`}
          style={{ aspectRatio: String(ar) }}
          className="group relative h-12 min-w-11 shrink-0 overflow-hidden rounded-xl bg-secondary hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {m.thumbnailUrl && !broken ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={m.thumbnailUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="absolute inset-0 h-full w-full object-cover transition duration-300 group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100" />
          ) : (
            <span aria-hidden="true" className="absolute inset-0 bg-gradient-to-b from-secondary to-muted" />
          )}
          <span aria-hidden="true" className="absolute inset-0 grid place-items-center">
            <span className="grid h-6 w-6 place-items-center rounded-full bg-black/45 text-white">
              {m.kind === "image" ? <ImageIcon className="h-3.5 w-3.5" /> : <Play className="ml-0.5 h-3 w-3" fill="currentColor" />}
            </span>
          </span>
        </button>
      ) : (
        <span aria-hidden="true" className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-card hairline">
          <PlatformOrb platform={comment.platform} size={24} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className={cn("truncate text-[13px] font-medium", caption ? "text-foreground" : "text-muted-foreground")} title={caption || undefined}>
          {caption || "This post has no caption."}
        </p>
        <p className="truncate text-[12px] text-muted-foreground" suppressHydrationWarning>
          Your {pname} post{posted ? `, ${posted}` : ""}
        </p>
      </div>
    </div>
  );
}

function CommentDetail({
  comment,
  account,
  replied,
  mine,
  readOnly,
  position,
  unread,
  onToggleRead,
  onToggleArchive,
  onModerate,
  pending,
  onBack,
  onReplied,
  onPreview,
}: {
  comment: InboxComment;
  /** R1505: the account it came in on; replies go out through it. */
  account: InboxAccount | null;
  replied: boolean;
  mine: Set<string>;
  readOnly: boolean;
  position: string | null;
  unread: boolean;
  onToggleRead: () => void;
  onToggleArchive: () => void;
  onModerate: (c: InboxComment, parent: InboxComment | null, action: ModerateAction) => void;
  pending: ReadonlySet<string>;
  onBack: () => void;
  onReplied: (c: InboxComment, reply: InboxComment) => void;
  onPreview: (from: string) => void;
}) {
  // R1505: a draft per conversation, kept while you look at others (and through a reload, for this tab).
  const draftKey = commentDraftKey(keyOf(comment));
  const [text, setTextState] = useState(() => readDraft(draftKey));
  const setText = (t: string) => {
    setTextState(t);
    writeDraft(draftKey, t);
  };
  // Phase 2: sending / sent / failed, said in words next to the box. A platform rate limit holds the button until it passes.
  // R1624: kept per comment (./sends), not in this pane, so leaving and coming back never offers a second send.
  const { busy, state: sendState, err, waitUntil, left } = useSend(draftKey);
  const setErr = (e: string | null) => writeSend(draftKey, { err: e });
  useEffect(() => () => leaveSend(draftKey), [draftKey]);
  // The answer may belong to an earlier visit of this comment: what is left to send is in the draft.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) setTextState(readDraft(draftKey));
    wasBusy.current = busy;
  }, [busy, draftKey]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (waitUntil <= Date.now()) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [waitUntil]);
  const waitLeft = Math.max(0, Math.ceil((waitUntil - now) / 1000));
  const [ideas, setIdeas] = useState<{ label: string; text: string }[] | null>(null);
  const [ideaSource, setIdeaSource] = useState<"gemini" | "studio" | null>(null);
  const [tone, setTone] = useState<ReplyTone | null>(null);
  const [thinking, setThinking] = useState(false);
  // Bumped by every ask and every send: an answer that comes back after either is dropped.
  const ideaSeq = useRef(0);
  const [saved, setSaved] = useState(false);
  // R1483: a reply under the comment that the box answers instead of the comment itself (Threads).
  const [to, setTo] = useState<InboxComment | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const toast = useToast();
  const pname = PLATFORM_META[comment.platform].name;
  // R1505: each platform's own limit, counted its way (X and Threads count links and emoji their own way).
  const max = replyLimit(comment.platform);
  const used = platformLength(comment.platform, text.trim());
  const over = used > max;
  const showCount = text.length > 0 && (max <= 500 || used >= max * 0.8);
  const countId = `reply-count-${keyOf(comment)}`;
  const as = account?.handle ?? comment.media?.account ?? null;
  // The box grows with the reply, up to about six lines, then scrolls.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);
  const insert = (s: string) => {
    const el = input.current;
    const a = el?.selectionStart ?? text.length;
    const b = el?.selectionEnd ?? text.length;
    setText(text.slice(0, a) + s + text.slice(b));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(a + s.length, a + s.length);
    });
  };
  const lockId = `comment-lock-${comment.targetId}-${comment.id}`;
  const first = (to ?? comment).authorName.replace(/^@/, "").split(/\s+/)[0];
  const answerReply = (r: InboxComment) => {
    setTo(r);
    requestAnimationFrame(() => input.current?.focus());
  };
  const answerComment = () => {
    setTo(null);
    requestAnimationFrame(() => input.current?.focus());
  };

  // A question in the comments is often the next video. Keep it in the idea bank on Home.
  const saveIdea = async () => {
    try {
      const r = await api<{ existed?: boolean }>("/api/ideas", { method: "POST", json: { text: `Answer ${comment.authorName}: ${comment.text}`.slice(0, 500), source: "comment", sourceRef: `${comment.platform}:${comment.id}`.slice(0, 300) } });
      setSaved(true);
      toast(r.existed ? "Already in your idea bank" : "Saved to your idea bank on Home", "ok");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't save it. Check your connection and try again.", "error");
    }
  };

  const suggest = async (voice: ReplyTone | null = tone) => {
    if (readOnly || thinking) return;
    const mineSeq = ++ideaSeq.current;
    setThinking(true);
    setErr(null);
    try {
      const r = await api<{ suggestions: { label: string; text: string }[]; source?: "gemini" | "studio" }>("/api/ai/replies", {
        method: "POST",
        json: { comment: comment.text, author: comment.authorName, platform: comment.platform, postTitle: comment.postTitle ?? null, caption: comment.media?.caption?.slice(0, 1200) ?? null, ...(voice ? { tone: voice } : {}) },
      });
      if (mineSeq !== ideaSeq.current) return;
      setIdeas(r.suggestions);
      setIdeaSource(r.source ?? null);
    } catch (e2) {
      if (mineSeq !== ideaSeq.current) return;
      setErr(e2 instanceof ApiError ? e2.message : "Couldn't think of replies just now. Try again in a moment.");
    } finally {
      setThinking(false);
    }
  };

  const pick = (t: string) => {
    setText(t);
    requestAnimationFrame(() => {
      const el = input.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(t.length, t.length);
    });
  };

  const send = (e: React.FormEvent) => {
    e.preventDefault();
    void deliver();
  };
  const deliver = async () => {
    // Read at once, not from the last render: this answers a double press or Enter + click.
    if (readOnly || !text.trim() || readSend(draftKey).busy) return;
    if (!comment.canReply || waitLeft > 0) return;
    if (over) {
      setErr(`${pname} takes up to ${max.toLocaleString("en-US")} characters in a reply. Shorten it by ${(used - max).toLocaleString("en-US")}.`);
      return;
    }
    ideaSeq.current++;
    const sent = text.trim();
    writeSend(draftKey, { busy: true, state: "idle", err: null, waitUntil: 0 });
    try {
      const r = await api<{ reply: InboxComment; repliesLeft?: number | null }>("/api/inbox/reply", { method: "POST", json: { ...replyBody(comment, to, text.trim()), accountId: comment.accountId } });
      onReplied(comment, { ...r.reply, parentId: r.reply.parentId ?? to?.id ?? comment.id, targetId: comment.targetId, postId: comment.postId, platform: comment.platform, postTitle: comment.postTitle, postUrl: comment.postUrl });
      // Only what went out is cleared: anything typed since stays in the box.
      const typed = readDraft(draftKey);
      const keep = typed.trim() === sent ? "" : typed;
      writeDraft(draftKey, keep);
      setTextState(keep);
      setTo(null);
      setIdeas(null);
      setIdeaSource(null);
      writeSend(draftKey, { busy: false, state: "sent", left: typeof r.repliesLeft === "number" ? r.repliesLeft : null });
    } catch (e2) {
      // No answer at all (the connection dropped, a gateway timed out): it may already be live, so it is not offered again.
      const unsure = !(e2 instanceof ApiError) || e2.status === 502 || e2.status === 504;
      const wait = e2 instanceof ApiError && e2.status === 429 ? Number(e2.data?.retryAfter) || 60 : 0;
      writeSend(draftKey, {
        busy: false,
        state: unsure ? "unsure" : "failed",
        err: unsure ? `We couldn't confirm it reached ${pname}. Refresh the inbox to check before sending it again.` : e2.message,
        waitUntil: wait ? Date.now() + wait * 1000 : 0,
      });
    }
  };

  const iconBtn = "gbtn-icon ripple-host grid h-11 w-11 shrink-0 place-items-center rounded-full text-foreground hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring";
  const headBtn = cn(iconBtn, "xl:flex xl:w-auto xl:items-center xl:gap-1.5 xl:px-3 xl:text-[13px] xl:font-medium");
  const actBtn = "gbtn ripple-host inline-flex min-h-9 touch:min-h-11 items-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium text-foreground transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring";

  // R1624: what is used now and then waits in the menu; Mark as read and Archive stay in sight.
  const canModerate = !readOnly && !isOwn(comment, mine);
  const moderating = pending.has(keyOf(comment));
  const menu: PopMenuItem[] = [
    { id: "idea", label: saved ? "Saved as an idea" : "Save as idea", icon: saved ? Check : Lightbulb, disabled: saved, onSelect: () => void saveIdea() },
    ...(comment.postUrl ? [{ id: "open", label: `Open the post on ${pname}`, icon: ExternalLink, onSelect: () => void window.open(comment.postUrl!, "_blank", "noopener,noreferrer") }] : []),
    ...(canModerate && comment.canHide ? [{ id: "hide", label: `${comment.hidden ? "Unhide" : "Hide"} on ${pname}`, icon: comment.hidden ? Eye : EyeOff, disabled: moderating, onSelect: () => onModerate(comment, null, comment.hidden ? "unhide" : "hide") }] : []),
    ...(canModerate && comment.canDelete ? [{ id: "delete", label: `Delete from ${pname}`, icon: Trash2, danger: true, disabled: moderating, onSelect: () => onModerate(comment, null, "delete") }] : []),
  ];

  return (
    <section aria-label={`Comment from ${comment.authorName}`} className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-2 border-b border-border px-2 pb-2 pt-[max(8px,var(--sa-t))] lg:gap-3 lg:px-5 lg:py-3">
        <button type="button" onClick={onBack} aria-label="Back to comments" className={cn(iconBtn, "lg:hidden")}>
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </button>
        <span className="hidden min-[380px]:block">
          <PersonAvatar name={comment.authorName} platform={comment.platform} size={38} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold" title={comment.authorName}>
            {comment.authorName}
          </h2>
          <p className="truncate text-[12px] text-muted-foreground">
            {pname}
            {as ? ` · to ${as}` : ""}
            {position ? ` · ${position}` : replied ? " · Replied" : ""}
          </p>
        </div>
        <div id="comment-actions" tabIndex={-1} role="group" aria-label="Comment actions" className="flex shrink-0 items-center outline-none lg:gap-1">
          <button type="button" onClick={onToggleRead} aria-label={unread ? "Mark as read" : "Mark as unread"} title={unread ? "Mark as read" : "Mark as unread"} className={headBtn}>
            {unread ? <MailOpen className="h-[18px] w-[18px]" aria-hidden="true" /> : <Mail className="h-[18px] w-[18px]" aria-hidden="true" />}
            <span aria-hidden="true" className="hidden xl:inline">{unread ? "Mark as read" : "Mark as unread"}</span>
          </button>
          <button type="button" onClick={onToggleArchive} aria-label={comment.archived ? "Move to inbox" : "Archive"} title={comment.archived ? "Move to inbox" : "Archive in Outlly only. It stays on the platform."} className={headBtn}>
            {comment.archived ? <ArchiveRestore className="h-[18px] w-[18px]" aria-hidden="true" /> : <Archive className="h-[18px] w-[18px]" aria-hidden="true" />}
            <span aria-hidden="true" className="hidden xl:inline">{comment.archived ? "Move to inbox" : "Archive"}</span>
          </button>
          <PopMenu label="More for this comment" items={menu} className="text-foreground" />
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 [scrollbar-color:hsl(var(--foreground)/0.25)_transparent] [scrollbar-width:thin] lg:px-6 lg:py-5">
        <div className="flex max-w-[720px] flex-col gap-4">
          <ReelCard comment={comment} onOpen={onPreview} />
          <div className="min-w-0">
            <p className="text-[12px] text-muted-foreground" suppressHydrationWarning>
              {when(comment.createdAt)}
            </p>
            <p dir="auto" className={cn("mt-1 whitespace-pre-wrap break-words text-base leading-relaxed", comment.hidden && "text-muted-foreground")}>{comment.text}</p>
            <p className="mt-2 flex flex-wrap gap-1.5 empty:hidden">
              {comment.hidden && <Tag>Hidden on {pname}</Tag>}
              {comment.text.includes("?") && <Tag tone="question">Question</Tag>}
              {comment.practice && <Tag>Practice</Tag>}
              {replied && <Tag>Replied</Tag>}
              {comment.archived && <Tag>Archived</Tag>}
            </p>
            {(comment.replies ?? []).length > 0 && (
              <ul aria-label="Replies" className="ml-1 mt-4 space-y-3 border-l-2 border-border pl-3.5">
                {(comment.replies as InboxComment[]).map((r) => {
                  const me = byOwner(r, comment, mine);
                  const up = r.parentId && r.parentId !== comment.id ? (comment.replies as InboxComment[]).find((x) => x.id === r.parentId) : null;
                  return (
                    <li key={r.id} className="flex gap-2.5">
                      <PersonAvatar name={r.authorName} size={28} />
                      <div className="min-w-0">
                        <p className="text-[14px]">
                          <span className="font-semibold">{r.authorName}</span>
                          {me && <span className="ml-1.5 rounded-full bg-lime/25 px-1.5 py-px text-xs font-semibold text-lime-ink">You</span>}
                          {r.hidden && <span className="ml-1.5"><Tag>Hidden</Tag></span>}
                        </p>
                        {up && <p className="text-xs text-muted-foreground">Replying to {up.authorName}</p>}
                        <p className={cn("whitespace-pre-wrap break-words text-[14px]", r.hidden && "text-muted-foreground")}>{r.text}</p>
                        {!readOnly && !me && (
                          <div role="group" aria-label={`Actions for ${r.authorName}'s reply`} className="-ml-3 flex flex-wrap items-center gap-1">
                            {canAnswerReply(comment, r, mine) && (
                              <button type="button" onClick={() => answerReply(r)} aria-pressed={to?.id === r.id} aria-label={`Reply to ${r.authorName}'s reply`} className={actBtn}>
                                <Reply className="h-4 w-4" aria-hidden="true" />
                                Reply
                              </button>
                            )}
                            <ModerationButtons comment={r} parent={comment} className={actBtn} busy={pending.has(keyOf(r))} onModerate={onModerate} />
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>

      <div className="border-t border-border px-3 pb-[calc(12px+var(--sa-b))] pt-3 lg:pb-3.5 lg:pl-5 lg:pr-[76px]">
        {/* Same as the messages composer: it stays on screen, says who can answer, and sends nothing. */}
        {readOnly && (
          <p id={lockId} role="note" className="mb-2 rounded-2xl bg-secondary/60 p-3.5 text-sm">
            Editors can read comments. The workspace owner or a manager answers them.
          </p>
        )}
        {!comment.canReply && !readOnly && (
          <p role="note" className="mb-2 rounded-2xl bg-secondary/60 p-3.5 text-sm">
            {pname}&apos;s API doesn&apos;t let Outlly reply to comments. Open it on {pname} to answer.
          </p>
        )}
        {(ideas || thinking) && !readOnly && (
          <div role="group" aria-label="Tone of the reply ideas" className="-mx-3 mb-2 flex items-center gap-1 overflow-x-auto px-3 [scrollbar-width:none] lg:mx-0 lg:px-0 [&::-webkit-scrollbar]:hidden">
            <span className="shrink-0 pr-1 text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">Tone</span>
            {TONES.map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={tone === id}
                aria-disabled={thinking || undefined}
                onClick={() => {
                  if (thinking) return;
                  setTone(id);
                  void suggest(id);
                }}
                className={cn(
                  "inline-flex min-h-8 shrink-0 items-center rounded-full px-2.5 text-[12px] font-medium transition-colors touch:min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring aria-disabled:cursor-wait",
                  tone === id ? "bg-lime text-lime-foreground" : "bg-card text-foreground hairline [@media(hover:hover)]:hover:bg-secondary",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {thinking && (
          <div className="mb-2.5" role="status" aria-label="Writing reply ideas">
            <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-lime-ink">
              <Sparkles className="ai-orb-icon is-on h-3 w-3" aria-hidden="true" /> Writing reply ideas…
            </p>
            <ul className="flex gap-2" aria-hidden="true">
              {[34, 28, 30].map((w, i) => (
                <li key={i} className="ai-shimmer h-12 rounded-2xl" style={{ width: `${w}%`, ["--i" as string]: i }} />
              ))}
            </ul>
          </div>
        )}
        {ideas && !thinking && ideaSource === "studio" && (
          <p className="mb-1.5 text-xs text-muted-foreground">The AI is busy, so these are starter lines. Make them yours before sending.</p>
        )}
        {ideas && !thinking && (
          <div className="reply-ideas mb-2.5" role="group" aria-label="Suggested replies. Tap one, then make it yours">
            <ul className="-mx-3 flex snap-x gap-2 overflow-x-auto px-3 pb-1 lg:mx-0 lg:flex-wrap lg:overflow-visible lg:px-0">
              {ideas.map((s, i) => (
                <li key={s.text} style={{ ["--i" as string]: i }} className="w-[80%] shrink-0 snap-start lg:w-auto lg:max-w-[340px] lg:shrink">
                  <button
                    type="button"
                    onClick={() => pick(s.text)}
                    aria-pressed={text === s.text}
                    className={cn(
                      "reply-idea h-full w-full rounded-2xl px-3 py-2 text-left text-[13px] leading-snug transition hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                      text === s.text ? "bg-lime/15 text-foreground" : "bg-card text-foreground hover:bg-secondary",
                    )}
                  >
                    <span className="mb-0.5 block text-xs font-bold uppercase tracking-[0.1em] text-lime-ink">{s.label}</span>
                    {s.text}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {to && !readOnly && (
          <div role="status" className="mb-2 flex min-w-0 items-center gap-2 rounded-2xl bg-secondary/60 py-0.5 pl-3.5 pr-1 text-sm">
            <Reply className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <p className="min-w-0 flex-1 truncate">
              Replying to <span className="font-medium">{to.authorName}</span>
            </p>
            <button type="button" onClick={answerComment} aria-label={`Cancel, reply to ${comment.authorName}'s comment instead`} className="grid h-11 w-11 shrink-0 place-items-center rounded-full hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
        {as && comment.canReply && !readOnly && (
          <p className="mb-2 flex min-w-0 items-center gap-2 px-1 text-[13px] text-muted-foreground">
            <ProfileFace avatar={account?.avatar} name={as} platform={comment.platform} size={24} />
            <span className="min-w-0 truncate">
              Replying as <span className="font-medium text-foreground">{as}</span>
              <span className="sr-only"> on {pname}</span>
            </span>
          </p>
        )}
        {(comment.canReply || readOnly) && (
        <form onSubmit={send} className="flex min-w-0 items-end gap-1 rounded-[18px] bg-card p-1.5 hairline focus-within:ring-2 focus-within:ring-foreground/25">
          <Button type="button" variant="ghost" size="icon" onClick={() => void suggest()} disabled={thinking || readOnly} aria-busy={thinking} aria-label={thinking ? "Writing reply ideas" : ideas ? "More reply ideas" : "Suggest replies"} title="Suggest replies" data-thinking={thinking ? "" : undefined} className="ai-orb shrink-0 rounded-[13px] disabled:opacity-100">
            <Sparkles className="ai-orb-icon h-4 w-4" aria-hidden="true" />
          </Button>
          {/* R1505: grows with the reply. On a keyboard Enter sends and Shift+Enter starts a new line; on a phone Enter is a new line. */}
          <textarea
            ref={input}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || !isWide()) return;
              e.preventDefault();
              void deliver();
            }}
            rows={1}
            maxLength={10_000}
            dir="auto"
            disabled={readOnly}
            placeholder={readOnly ? "Editors can't reply" : `Reply to ${first}…`}
            aria-label={`Reply to ${(to ?? comment).authorName}`}
            aria-describedby={readOnly ? lockId : showCount ? countId : undefined}
            aria-invalid={over || undefined}
            className="max-h-40 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-1 py-[11px] text-[16px] leading-[22px] text-foreground outline-none placeholder:text-muted-foreground lg:text-[15px]"
          />
          {!readOnly && <EmojiButton onPick={insert} />}
          {/* shrink-0: the field takes the squeeze on a phone, the send button stays 44px (1044) */}
          <Button type="submit" variant="lime" size="icon" disabled={busy || readOnly || !text.trim() || over} aria-busy={busy || undefined} aria-label={busy ? "Sending reply" : "Send reply"} className="shrink-0 rounded-[13px]">
            <Send className="h-4 w-4" aria-hidden="true" />
          </Button>
        </form>
        )}
        {(comment.canReply || readOnly) && (
          <div className="mt-1.5 flex items-center gap-3 px-1 text-xs text-muted-foreground">
            <span className="ml-auto hidden shrink-0 items-center gap-3 lg:flex">
              <span>
                <Kbd>Enter</Kbd> send
              </span>
              <span>
                <Kbd>Shift</Kbd>
                <Kbd>Enter</Kbd> new line
              </span>
            </span>
            {showCount && (
              <span id={countId} className={cn("ml-auto shrink-0 tabular-nums lg:ml-0", over && "font-semibold text-destructive")}>
                {used.toLocaleString("en-US")}/{max.toLocaleString("en-US")}
                <span className="sr-only">{over ? `, ${(used - max).toLocaleString("en-US")} over ${pname}'s limit` : ` characters, ${pname}'s limit`}</span>
              </span>
            )}
          </div>
        )}
        {busy && (
          <p role="status" className="mt-2 text-sm text-muted-foreground">
            Sending to {pname}...
          </p>
        )}
        {!busy && sendState === "sent" && !err && (
          <p role="status" className="mt-2 flex items-center gap-1.5 text-sm text-muted-foreground">
            <Check className="h-4 w-4 text-lime-ink" aria-hidden="true" /> Sent. It is live on {pname}.
          </p>
        )}
        {err && (
          <div role="alert" className="mt-2 flex flex-wrap items-center gap-x-3 text-sm text-destructive">
            <p className="min-w-0 flex-1">
              {err}
              {waitLeft > 0 && <span className="tabular-nums"> ({waitLeft} s)</span>}
            </p>
            {sendState === "failed" && text.trim() && waitLeft === 0 && (
              <button type="button" onClick={() => void deliver()} className="inline-flex min-h-11 items-center rounded-full px-3 font-medium text-foreground underline [@media(hover:hover)]:hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
                Try again
              </button>
            )}
          </div>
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

/** R1423: Hide / Unhide and Delete, only where the platform's API lets Outlly do it. Delete is confirmed by the pane. */
function ModerationButtons({ comment, parent, className, busy, onModerate }: { comment: InboxComment; parent: InboxComment | null; className: string; busy: boolean; onModerate: (c: InboxComment, parent: InboxComment | null, action: ModerateAction) => void }) {
  const pname = PLATFORM_META[comment.platform].name;
  const what = parent ? "reply" : "comment";
  // aria-disabled, not disabled: disabling the focused button drops keyboard focus on <body> (QA). The ref guard ignores the click.
  const cls = cn(className, "aria-disabled:cursor-wait aria-disabled:text-muted-foreground");
  return (
    <>
      {comment.canHide && (
        <button type="button" onClick={() => !busy && onModerate(comment, parent, comment.hidden ? "unhide" : "hide")} aria-disabled={busy || undefined} aria-busy={busy || undefined} aria-label={`${comment.hidden ? "Unhide" : "Hide"} this ${what} on ${pname}`} className={cls}>
          {comment.hidden ? <Eye className="h-4 w-4" aria-hidden="true" /> : <EyeOff className="h-4 w-4" aria-hidden="true" />}
          {comment.hidden ? "Unhide" : "Hide"}
        </button>
      )}
      {comment.canDelete && (
        <button type="button" onClick={() => !busy && onModerate(comment, parent, "delete")} aria-disabled={busy || undefined} aria-busy={busy || undefined} aria-haspopup="dialog" aria-label={`Delete this ${what} from ${pname}`} className={cn(cls, "text-destructive")}>
          <Trash2 className="h-4 w-4" aria-hidden="true" />
          Delete
        </button>
      )}
    </>
  );
}

/** One banner per platform + reason, so ten posts behind one disconnected account read as one problem. */
function groupProblems(errors: InboxProblem[]) {
  const map = new Map<string, { platform: InboxProblem["platform"]; code: InboxProblem["code"]; items: InboxProblem[] }>();
  for (const e of errors) {
    const k = `${e.platform}:${e.code}`;
    const g = map.get(k) ?? { platform: e.platform, code: e.code, items: [] };
    g.items.push(e);
    map.set(k, g);
  }
  return Array.from(map.values());
}
