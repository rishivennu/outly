import type { ThreadView } from "@/lib/messages/service";
import { pickParam, picks } from "@/lib/accounts-bar-core";
import { isInboxSort, sortItems, threadNeedsReply, type Held, type InboxSort } from "@/lib/inbox-core";

export { threadNeedsReply };

export const threadsWaiting = (threads: ThreadView[]) => threads.filter(threadNeedsReply).length;

export type ThreadStatus = "needs_reply" | "replied" | "window_closed";
/** Phase 2 (1155): the one status a row shows. A closed window wins: Outlly can't answer it either way. */
export function threadStatus(t: Pick<ThreadView, "unread" | "snippet" | "canReply">): ThreadStatus {
  if (!t.canReply) return "window_closed";
  return threadNeedsReply(t) ? "needs_reply" : "replied";
}

/** What the list shows. needs and all read the same server list (not archived); needs narrows it here. */
export type DmView = "needs" | "unread" | "all" | "archived";
/** R1624: `accounts` = the picked account ids, empty = every one. */
export type DmFilter = { view: DmView; accounts: readonly string[]; sort: InboxSort };
export const DM_VIEWS: { id: DmView; label: string }[] = [
  { id: "needs", label: "Needs reply" },
  { id: "unread", label: "Unread" },
  { id: "all", label: "All" },
  { id: "archived", label: "Archived" },
];
export const serverView = (v: DmView) => (v === "unread" ? "unread" : v === "archived" ? "archived" : "inbox");

/** R1624: the view and the order, as they were left in this tab. */
export function keptDmView(v: unknown): { view: DmView; sort: InboxSort } | null {
  const o = v as { view?: unknown; sort?: unknown } | null;
  const view = DM_VIEWS.find((x) => x.id === o?.view)?.id;
  return view ? { view, sort: isInboxSort(o?.sort) ? o.sort : "recent" } : null;
}

export function listQuery(f: Pick<DmFilter, "view" | "accounts">, opts: { sync?: boolean; cursor?: string | null; take?: number } = {}) {
  const q = new URLSearchParams();
  const only = pickParam(f.accounts);
  if (only) q.set("account", only);
  const v = serverView(f.view);
  if (v !== "inbox") q.set("view", v);
  if (opts.sync) q.set("sync", "1");
  if (opts.cursor) q.set("cursor", opts.cursor);
  if (opts.take) q.set("take", String(opts.take));
  return q.size ? `?${q}` : "";
}

/** What belongs in a server list, so a switch can show what is already loaded before the answer comes. */
export const inList = (t: Pick<ThreadView, "archivedAt" | "unread" | "accountId">, f: Pick<DmFilter, "view" | "accounts">) =>
  picks(f.accounts, t.accountId) && (f.view === "archived" ? !!t.archivedAt : !t.archivedAt && (f.view !== "unread" || t.unread > 0));

/**
 * Search covers the conversations loaded on this device: message text is encrypted at rest, so the server
 * can't search it. An open conversation stays listed after you answer it, so it doesn't jump away mid-thought.
 * R1624: only the picked accounts, whatever is loaded; the order covers the loaded ones too.
 */
export function visibleThreads(threads: ThreadView[], f: DmFilter, query: string, openId: string | null, held: Held = null) {
  const q = query.trim().toLowerCase();
  const rows = threads.filter((t) => picks(f.accounts, t.accountId) && (f.view !== "needs" || threadNeedsReply(t) || t.id === openId) && (!q || `${t.participantName} ${t.participantHandle ?? ""} ${t.snippet}`.toLowerCase().includes(q)));
  return sortItems(rows, f.sort, { key: (t) => t.id, at: (t) => t.lastMessageAt, unread: (t) => t.unread > 0, waiting: threadNeedsReply }, held);
}

/** Seconds left before a rate-limited send may be tried again (0 = now). */
export function secondsUntil(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return 0;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? 0 : Math.max(0, Math.ceil((t - now) / 1000));
}
