import { orderProfiles, profileLabel, reconnectHref, toBarProfile, type BarProfile, type HealthItem, type ProfilePick } from "./accounts-bar-core";
import { PLATFORM_META, type Platform } from "./domain";
import type { InboxAccount, InboxComment, InboxProblem } from "./inbox";
import type { DmCounts, DmProfile, ThreadView } from "./messages/service";

/**
 * R1624: the rules both Inbox tabs share, pure so they are tested without a browser: which accounts the profile bar
 * shows (and why the others are missing), how a narrowed load joins what is on screen, the list orders and the counts.
 */

/** Said when a reply names another account than the one behind the item. Nothing is sent. */
export const WRONG_ACCOUNT = "This reply was written for another account, so it wasn't sent. Refresh the Inbox and open the conversation again.";

/* ------------------------------------------------------------------ sorting */

export type InboxSort = "recent" | "oldest" | "unread" | "needs";
export const INBOX_SORTS: readonly { id: InboxSort; label: string }[] = [
  { id: "recent", label: "Most recent" },
  { id: "oldest", label: "Oldest unanswered" },
  { id: "unread", label: "Unread first" },
  { id: "needs", label: "Needs reply first" },
];
export const isInboxSort = (v: unknown): v is InboxSort => INBOX_SORTS.some((s) => s.id === v);
export const sortLabel = (v: InboxSort) => INBOX_SORTS.find((s) => s.id === v)!.label;

export type SortRead<T> = { key: (x: T) => string; at: (x: T) => string; unread: (x: T) => boolean; waiting: (x: T) => boolean };
/** How the open item stood when it was opened: reading or answering it must not move its row under the pointer. */
export type Held = { key: string; unread: boolean; waiting: boolean } | null;

/** Oldest unanswered: the ones waiting, longest wait first, then the rest newest first. Equal items keep their place. */
export function sortItems<T>(list: readonly T[], sort: InboxSort, read: SortRead<T>, held: Held = null): T[] {
  const rows = list.map((x, i) => {
    const h = held && held.key === read.key(x) ? held : null;
    const first = sort === "recent" ? false : sort === "unread" ? (h ? h.unread : read.unread(x)) : h ? h.waiting : read.waiting(x);
    return { x, i, first, t: new Date(read.at(x)).getTime() || 0 };
  });
  rows.sort((a, b) => Number(b.first) - Number(a.first) || (sort === "oldest" && a.first ? a.t - b.t : b.t - a.t) || a.i - b.i);
  return rows.map((r) => r.x);
}

/* ------------------------------------------------------------------ comments */

export type CommentData = { comments: InboxComment[]; errors: InboxProblem[]; targets: number; platforms?: Platform[]; accounts?: InboxAccount[]; elsewhere?: HealthItem[] };
export const commentKey = (c: Pick<InboxComment, "targetId" | "id">) => `${c.targetId}-${c.id}`;

/**
 * An answer to "only these accounts" replaces those accounts' comments and problems and leaves every other account's
 * alone. `touched`: items changed here while the answer was on its way; what is on screen wins for them.
 */
export function mergeComments(prev: CommentData, next: CommentData, asked: ProfilePick, touched: ReadonlySet<string> = new Set()): CommentData {
  const mine = new Map(prev.comments.map((c) => [commentKey(c), c]));
  const fresh = next.comments.flatMap((c) => {
    const k = commentKey(c);
    if (!touched.has(k)) return [c];
    const here = mine.get(k);
    return here ? [here] : [];
  });
  if (!asked.length) return { ...next, comments: fresh };
  const other = (id: string | undefined) => !id || !asked.includes(id);
  const comments = [...prev.comments.filter((c) => other(c.accountId)), ...fresh.filter((c) => !other(c.accountId))];
  comments.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  // R1625: an account can be in the bar only because of its comments (a practice one), and an answer about others does
  // not name it. Its comments are still here, so it stays.
  const named = next.accounts && new Set(next.accounts.map((a) => a.id));
  const kept = named ? (prev.accounts ?? []).filter((a) => !named.has(a.id) && other(a.id) && comments.some((c) => c.accountId === a.id)) : [];
  const stays = new Set(kept.map((a) => a.id));
  return {
    comments,
    errors: [...prev.errors.filter((e) => other(e.accountId)), ...next.errors.filter((e) => !other(e.accountId))],
    targets: Math.max(prev.targets, next.targets),
    platforms: next.platforms ?? prev.platforms,
    accounts: next.accounts ? [...next.accounts, ...kept] : prev.accounts,
    elsewhere: next.elsewhere ? next.elsewhere.filter((h) => !stays.has(h.id)) : prev.elsewhere,
  };
}

/* ------------------------------------------------------------------ what the profile bar gets */

/** One tab's side of the profile bar: who can be picked, what is wrong, who is not here and why, and the badges. */
export type TabScope = { accounts: BarProfile[]; problems: HealthItem[]; elsewhere: HealthItem[]; counts: Readonly<Record<string, number>> };

const signedOut = (code: string) => code === "AUTH_EXPIRED" || code === "NOT_CONNECTED";
const rank = (code: string) => (signedOut(code) ? 0 : code === "FORBIDDEN" ? 1 : code === "OUT_OF_CREDITS" ? 2 : 3);
const reconnect = (a: { id: string; platform: Platform }) => ({ label: "Reconnect", href: reconnectHref(a.platform, "/inbox", a.id) });

/** One line per account, the worst of its problems first. `say` words a code for the Inbox (inboxReason). */
export function commentScope(data: CommentData, counts: Readonly<Record<string, number>>, say: (platform: Platform, code: string) => string): TabScope {
  const rows = orderProfiles((data.accounts ?? []).filter((a) => (a.status ?? "connected") !== "disconnected"));
  const problems: HealthItem[] = [];
  const accounts = rows.map((a) => {
    const mine = data.errors.filter((e) => e.accountId === a.id).sort((x, y) => rank(x.code) - rank(y.code));
    const worst = mine[0];
    const out = a.status === "needs_reconnect" || (!!worst && signedOut(worst.code));
    const bar = toBarProfile({ id: a.id, platform: a.platform, username: a.username ?? a.handle, displayName: a.name, avatar: a.avatar, status: out ? "needs_reconnect" : "connected" });
    if (out || worst) {
      const code = out ? "NOT_CONNECTED" : worst!.code;
      const posts = new Set(mine.filter((e) => e.postTitle).map((e) => e.targetId)).size;
      const lead = !out && posts ? `Comments on ${posts} ${posts === 1 ? "post" : "posts"} did not load. ` : "";
      problems.push({ id: a.id, platform: a.platform, name: profileLabel(bar), avatar: a.avatar, what: (!out && worst?.hint) || `${lead}${say(a.platform, code)}`, ...(out || code === "FORBIDDEN" ? { fix: reconnect(a) } : {}) });
    }
    return bar;
  });
  return { accounts, problems, elsewhere: data.elsewhere ?? [], counts };
}

export type DmProblem = { accountId?: string; platform: Platform; code: string; message: string };

/** Messages: Instagram and Facebook with messaging switched on. Meta only tells at a sync that a permission is missing. */
export function messageScope(profiles: readonly DmProfile[], needs: Readonly<Record<string, number>>, found: readonly DmProblem[]): TabScope {
  const accounts: BarProfile[] = [];
  const problems: HealthItem[] = [];
  const elsewhere: HealthItem[] = [];
  for (const p of orderProfiles(profiles)) {
    const platform = p.platform as Platform;
    const name = PLATFORM_META[platform]?.name;
    if (!name) continue;
    const bar = toBarProfile({ ...p, platform });
    const item = { id: p.id, platform, name: profileLabel(bar), avatar: p.avatar };
    if (p.why) {
      elsewhere.push({ ...item, what: p.why === "off" ? `${name} messages are switched off until Meta approves messaging.` : `${name} does not give Outlly messages.` });
      continue;
    }
    accounts.push(bar);
    const bad = found.find((x) => x.accountId === p.id);
    if (p.status === "needs_reconnect" || (bad && signedOut(bad.code))) problems.push({ ...item, what: `${name} signed Outlly out. Reconnect it to get new messages and answer them.`, fix: reconnect({ id: p.id, platform }) });
    else if (bad?.code === "FORBIDDEN") problems.push({ ...item, what: "Reconnect once to allow messages.", fix: reconnect({ id: p.id, platform }) });
    else if (bad) problems.push({ ...item, what: bad.message });
  }
  return { accounts, problems, elsewhere, counts: needs };
}

/* ------------------------------------------------------------------ messages */

/** 1093: waiting = they wrote last (or it is unread) and Meta still lets us answer here. */
export const threadNeedsReply = (t: Pick<ThreadView, "unread" | "snippet" | "canReply">) => t.unread > 0 || (t.canReply && !t.snippet.startsWith("You:"));

type Counted = Pick<ThreadView, "accountId" | "unread" | "snippet" | "canReply" | "archivedAt">;

/** The badges after one conversation changed here, before the server is asked again. */
export function shiftCounts(counts: DmCounts, before: Counted, after: Counted): DmCounts {
  const id = before.accountId;
  const add = (to: Record<string, number>, was: boolean, is: boolean) => (was === is ? to : { ...to, [id]: Math.max(0, (to[id] ?? 0) + (is ? 1 : -1)) });
  const open = (t: Counted) => !t.archivedAt;
  return {
    needs: add(counts.needs, open(before) && threadNeedsReply(before), open(after) && threadNeedsReply(after)),
    unread: add(counts.unread, open(before) && before.unread > 0, open(after) && after.unread > 0),
    archived: add(counts.archived, !open(before), !open(after)),
  };
}

/* ------------------------------------------------------------------ list width */

export const LIST_MIN = 320;
export const LIST_MAX = 620;
export const LIST_DEFAULT = 440;
export const LIST_STEP = 20;
export const clampList = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.min(LIST_MAX, Math.max(LIST_MIN, Math.round(n))) : LIST_DEFAULT);
