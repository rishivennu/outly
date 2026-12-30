"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { motion } from "framer-motion";
import { Archive, CalendarX2, ListChecks, Loader2, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Icon3D, type IconName } from "@/components/brand/Icon3D";
import { RecoveringThumb } from "@/components/content/RecoveringThumb";
import { DocTile, TextTile, postText } from "@/components/shared/TextTile";
import { CardWall } from "@/components/shared/CardWall";
import { useUser, useUserKey } from "@/components/shell/UserContext";
import { ContentCard } from "@/components/content/ContentCard";
import { ContentTable } from "@/components/content/ContentTable";
import { ContentToolbar, FilterPills } from "@/components/content/ContentToolbar";
import {
  batchLabel, bulkConfirmCopy, bulkPlan, bulkResultLine, cardTitle, CARD_MIN, COMPACT_VIEW_MIN, contentUrl, DEFAULT_PREFS, defaultSort, fitsTall, prefsKey, readPrefs, runPool, sortPosts,
  type BulkAction, type LibraryBatch, type LibrarySort, type ViewPrefs,
} from "@/components/content/content-view";
import { onPostsChanged } from "@/lib/client/posts-changed";
import { ProfilesBar } from "@/components/accounts/ProfilesBar";
import { ContentHeader } from "@/components/content/ContentTabs";
import { PostSheet } from "@/components/posts/PostSheet";
import { ReelAnalytics } from "@/components/content/ReelAnalytics";
import { DeviceDrafts } from "@/components/create/DeviceDrafts";
import { cn } from "@/lib/utils";
import { DOCK_BAR_LIFT } from "@/lib/nav-config";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { useUndoDelete } from "@/components/shared/useUndoDelete";
import { ALL_PROFILES, orderProfiles, pickParam, reconnectItems, toBarProfile, type ProfilePick, type ProfileRow } from "@/lib/accounts-bar-core";
import { api, ApiError } from "@/lib/client/api";
import { latest } from "@/lib/client/latest";
import { mergeFresh } from "@/lib/client/preload";
import { useProfilePick } from "@/lib/client/profile-pick";
import { useTabMemory } from "@/lib/client/tab-state";
import { isFailedPost } from "@/lib/client/failed-posts";
import { keepaliveDelete, reinsert } from "@/lib/client/deferred-delete";
import { bulkDeleteCopy, matchesQuery, selectRange } from "@/lib/client/library-tools";
import type { PostView } from "@/lib/services";
import type { LibraryCounts, LibraryPage } from "@/lib/posts/library";
import { lifecycleOf, type Lifecycle } from "@/lib/posts/lifecycle";
import { postInPick } from "@/lib/posts/pick-where";
import type { ReconcileSummary } from "@/lib/posts/reconcile";
import { T } from "@/lib/motion/tokens";
import { flipCapture, flipPlay, loadFlip, type FlipSnapshot } from "@/lib/motion/flip";
import { onIdle } from "@/lib/client/when-idle";
import { useFitRow } from "@/lib/client/fit-row";

const useIso = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const FILTERS = [
  { id: "all", label: "All" },
  { id: "draft", label: "Drafts" },
  { id: "scheduled", label: "Scheduled" },
  { id: "published", label: "Published" },
  { id: "failed", label: "Failed" },
  // R1219: lifecycle tabs. Shown only when they have something in them (like Failed).
  { id: "needs_verification", label: "Needs verification" },
  { id: "archived", label: "Archived" },
  { id: "deleted", label: "Deleted" },
] as const;
type F = (typeof FILTERS)[number]["id"];

/** `/content?filter=draft` opens straight on that tab, so a "Saved to Drafts" link can land here. */
export const filterFromParam = (v: string | null | undefined): F => (FILTERS.some((f) => f.id === v) ? (v as F) : "all");

/** Live on at least one platform (published or partly published). */
const hasLive = (p: PostView) => p.targets.some((t) => t.status === "published");

/** R1219: a post's lifecycle (archived, deleted, needs_verification take precedence over its publishing status). */
const cycle = (p: PostView): Lifecycle => p.lifecycle ?? lifecycleOf({ status: p.status, archivedAt: p.archivedAt, targets: p.targets.map((t) => ({ status: t.status, removeMode: t.removeMode, verifyState: t.verifyState, platformPostId: t.platformPostId })) });
const LIFECYCLE_TABS: readonly string[] = ["archived", "deleted", "needs_verification"];
/** "All" and the publishing tabs are the active library: never an archived or a deleted post. */
const match = (p: PostView, f: F) => {
  const c = cycle(p);
  if (LIFECYCLE_TABS.includes(f)) return c === (f as string);
  if (c === "archived" || c === "deleted") return false;
  return f === "all" || (f === "failed" ? ["failed", "partial"].includes(p.status) : f === "published" ? p.status === "published" : p.status === f);
};

/** Is there a pick kept for this tab at all? Only then does it win over the profile picked on Home. */
const keptPick = (v: unknown) => (Array.isArray(v) ? true : null);

const countIn = (list: Iterable<PostView>, f: F) => {
  let n = 0;
  for (const p of list) if (match(p, f)) n++;
  return n;
};

/**
 * 1091: the library arrives one page at a time. `counts` are the server's totals for every post; posts
 * we have loaded and then changed here (deleted, duplicated, published) adjust them, so the tabs stay true
 * without loading everything.
 */
export function ContentLibrary({
  initial,
  views: initialViews,
  counts: serverCounts,
  nextCursor: firstCursor = null,
  batches: firstBatches = [],
  accounts = [],
  pick: servedPick = [],
  asked = false,
  homePicked = false,
}: {
  initial: PostView[];
  views: Record<string, number>;
  counts?: LibraryCounts;
  nextCursor?: string | null;
  batches?: LibraryBatch[];
  /** R1624: the connected profiles, oldest first, and the pick this render was made for. */
  accounts?: ProfileRow[];
  pick?: ProfilePick;
  /** The address asked for that pick (it wins over the one kept for this tab). */
  asked?: boolean;
  /** A profile is picked on Home, so "every profile" has to be said out loud in the address. */
  homePicked?: boolean;
}) {
  const { timezone: tz } = useUser();
  // R1558: Gallery, List or Compact, and the Gallery's density, kept on this device for this person.
  const who = useUserKey();
  const [prefs, setPrefs] = useState<ViewPrefs>(DEFAULT_PREFS);
  const prefsRead = useRef(false);
  useEffect(() => {
    if (!who) return;
    try {
      setPrefs(readPrefs(localStorage.getItem(prefsKey(who))));
    } catch {
      /* storage blocked: the defaults */
    }
    prefsRead.current = true;
  }, [who]);
  const pickPrefs = (next: Partial<ViewPrefs>) => {
    setPrefs((cur) => {
      const v = { ...cur, ...next };
      try {
        if (who && prefsRead.current) localStorage.setItem(prefsKey(who), JSON.stringify(v));
      } catch {
        /* storage blocked or full */
      }
      return v;
    });
  };
  // R1624: the profiles picked in the bar. `held` is the pick the loaded posts, cursors and counts belong to.
  const bar = useMemo(() => orderProfiles(accounts).map(toBarProfile), [accounts]);
  const problems = useMemo(() => reconnectItems(accounts, "/content", "Sign in again so posts can go out and their numbers stay current."), [accounts]);
  const remembered = useTabMemory("pick:content", keptPick).saved;
  const { pick, setPick } = useProfilePick("content", bar, asked || !remembered ? servedPick : undefined);
  const account = pickParam(pick) ?? ALL_PROFILES;
  const served = pickParam(servedPick) ?? ALL_PROFILES;
  const [held, setHeld] = useState(served);
  const switching = held !== account;
  const [totals, setTotals] = useState(serverCounts);
  const [pickErr, setPickErr] = useState(false);
  const [retry, setRetry] = useState(0);
  const [turn] = useState(latest);
  const urlFor = (f: F, p: ProfilePick = pick) => contentUrl(f, pickParam(p) ?? (homePicked ? ALL_PROFILES : null));
  const [batches, setBatches] = useState(firstBatches);
  const [posts, setPosts] = useState(initial);
  const [views, setViews] = useState(initialViews);
  // One cursor per tab: "All" pages through everything, another tab through its own posts only.
  // Missing = that tab has not fetched yet; null = nothing more to fetch.
  const [cursors, setCursors] = useState<Partial<Record<F, string | null>>>({ all: firstCursor });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreErr, setMoreErr] = useState<string | null>(null);
  // Every post as the server sent it: the difference to `posts` is what changed on this page.
  const baseline = useRef(new Map(initial.map((p) => [p.id, p] as const)));
  const params = useSearchParams();
  // 1114: with no ?filter= in the link (the tab bar's), the filter you left the library on comes back.
  const kept = useTabMemory<F>("content", (v) => (typeof v === "string" && FILTERS.some((f) => f.id === v) ? (v as F) : null));
  const restored = !params?.get("filter") && kept.saved && kept.saved !== "all" ? kept.saved : null;
  const [filter, setFilter] = useState<F>(() => restored ?? filterFromParam(params?.get("filter")));
  const { save: saveFilter } = kept;
  useEffect(() => saveFilter(filter), [filter, saveFilter]);
  useEffect(() => {
    // A link to one post (?open=) keeps its address until that post is closed.
    if ((restored || switching) && !params?.get("open")) window.history.replaceState(null, "", urlFor(filter));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 1114: a newer server render (bringing a preloaded copy up to date) refreshes the first page and keeps the rest.
  const firstPage = useRef(initial);
  useEffect(() => {
    if (initial === firstPage.current) return;
    firstPage.current = initial;
    // R1624: drawn for another pick than the one on screen: this view asks for itself instead.
    if (served !== held) return void refresh.current();
    setTotals(serverCounts);
    for (const p of initial) baseline.current.set(p.id, p);
    setPosts((ps) => mergeFresh(initial, ps));
    setViews((v) => ({ ...v, ...initialViews }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial, initialViews]);
  /*
   * R1624: another pick is another library. Its posts already here show at once; its own first page, counts and batches
   * replace them when they land. The request for the pick before is cancelled, and `epoch` drops any page of it still on
   * its way, so one profile's posts never join another's.
   */
  const epoch = useRef(0);
  useEffect(() => {
    epoch.current++;
    setLoadingMore(false);
    setMoreErr(null);
    setPickErr(false);
    if (!switching) return turn.stop();
    const t = turn.next();
    const who = `account=${encodeURIComponent(account)}`;
    void Promise.all([
      api<LibraryPage & { counts?: LibraryCounts }>(`/api/posts?library=1&counts=1&${who}`, { signal: t.signal }),
      api<{ batches: LibraryBatch[] }>(`/api/posts?batches=1&${who}`, { signal: t.signal }).catch(() => null),
    ])
      .then(([r, b]) => {
        if (!t.live()) return;
        baseline.current = new Map(r.posts.map((p) => [p.id, p] as const));
        mountedAt.current = Date.now();
        snapGrid();
        setPosts(r.posts.filter((p) => !pendingGone.current.has(p.id)));
        setViews((v) => ({ ...v, ...r.views }));
        setCursors({ all: r.nextCursor });
        setTotals(r.counts);
        if (b) setBatches(b.batches);
        setHeld(account);
      })
      .catch(() => t.live() && setPickErr(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, held, retry]);
  useEffect(() => () => turn.stop(), [turn]);
  const [open, setOpen] = useState<PostView | null>(null);
  // R1558: the card's quick-edit button opens the sheet on its edit view (drafts and scheduled posts).
  const [editFirst, setEditFirst] = useState(false);
  const quickEdit = (p: PostView) => {
    setEditFirst(p.status === "draft" || p.status === "scheduled");
    setOpen(p);
  };
  // 1088: a post that is live somewhere opens its analytics first; "Details and actions" leads on to the sheet.
  // R1488: Details & Actions stacks over Post Performance (which stays open, numbers kept) and gets its account names.
  const [stats, setStats] = useState<PostView | null>(null);
  const [statsAccounts, setStatsAccounts] = useState<{ id: string; names: Record<string, string> } | null>(null);
  // ?open=<id> (from the command palette) opens that post. One beat after arriving: the palette hands
  // focus back as it closes, and a sheet opened in that same moment would read it as "clicked outside".
  const want = params?.get("open") ?? null;
  // R1623: a milestone's notification asks for the numbers (&stats=1), not the post's details.
  const wantStats = params?.get("stats") === "1";
  // 1114: read through a ref, so a newer server render (PageFresh) never reopens the sheet over your edits.
  const initialNow = useRef(initial);
  initialNow.current = initial;
  useEffect(() => {
    if (!want) return;
    let gone = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    const p = initialNow.current.find((x) => x.id === want);
    const show = (x: PostView) => (wantStats && hasLive(x) ? setStats(x) : setOpen(x));
    if (p) t = setTimeout(() => show(p), 80);
    // Not on the first page: fetch just that one (the server checks it is ours).
    else
      void api<{ post: PostView }>(`/api/posts/${want}`)
        .then((r) => !gone && show(r.post))
        .catch(() => {});
    return () => {
      gone = true;
      if (t) clearTimeout(t);
    };
  }, [want, wantStats]);
  const mine = useMemo(() => posts.filter((p) => postInPick(p.targets, pick, accounts)), [posts, pick, accounts]);
  const counts = useMemo(() => {
    const local = Object.fromEntries(FILTERS.map((f) => [f.id, countIn(mine, f.id)])) as Record<F, number>;
    if (!totals || switching) return local;
    const base = baseline.current.values();
    const list = [...base];
    return Object.fromEntries(FILTERS.map((f) => [f.id, Math.max(local[f.id], totals[f.id] - countIn(list, f.id) + local[f.id])])) as Record<F, number>;
  }, [mine, totals, switching]);
  // R1558: sort and batch. A sort nobody picked follows the tab: Scheduled by publish time, Published newest first.
  const [sortPick, setSortPick] = useState<LibrarySort | null>(null);
  const sort = sortPick ?? defaultSort(filter);
  const [batch, setBatch] = useState<string | null>(null);
  const narrowed = (p: PostView) => (!batch || p.batchId === batch) && postInPick(p.targets, pick, accounts);
  const serverOrder = sort !== "updated" || !!batch;
  const shown = mine.filter((p) => match(p, filter) && narrowed(p));
  // What "Show more" would fetch on this tab: a cursor, "start" (first page of the tab), or null (all here).
  const nextFor = (f: F): string | null => {
    if (switching || cursors.all === null) return null;
    if (f === "all") return cursors.all ?? null;
    if (f in cursors) return cursors[f] ?? null;
    return countIn(mine, f) < counts[f] ? "start" : null;
  };
  const next = nextFor(filter);
  const loadMore = async (f: F = filter) => {
    const c = nextFor(f);
    if (!c || loadingMore) return;
    setLoadingMore(true);
    setMoreErr(null);
    const at = epoch.current;
    try {
      const q = new URLSearchParams({ library: "1", account });
      if (f !== "all") q.set("status", f);
      if (c !== "start") q.set("cursor", c);
      const r = await api<LibraryPage>(`/api/posts?${q}`);
      if (at !== epoch.current) return;
      for (const p of r.posts) if (!baseline.current.has(p.id)) baseline.current.set(p.id, p);
      setPosts((ps) => {
        const have = new Set(ps.map((x) => x.id));
        return [...ps, ...r.posts.filter((x) => !have.has(x.id))];
      });
      setViews((v) => ({ ...v, ...r.views }));
      setCursors((cs) => ({ ...cs, [f]: r.nextCursor }));
    } catch {
      if (at === epoch.current) setMoreErr("We couldn't load more just now. Try again in a moment.");
    } finally {
      if (at === epoch.current) setLoadingMore(false);
    }
  };
  // Opening a tab whose posts are not loaded yet fetches its first page instead of showing "nothing here".
  // R1558: a sorted or filtered view asks the server instead (below), so the tab's plain first page waits until it is needed.
  useEffect(() => {
    if (filter !== "all" && !serverOrder && nextFor(filter) === "start") void loadMore(filter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, serverOrder, account, held]);
  const toast = useToast();
  const later = useUndoDelete();

  // 1148: search. Every post loaded: filtered here as you type. Otherwise the server searches the whole library.
  const [query, setQuery] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);
  const searchRef = useRef<HTMLInputElement>(null);
  // R1611: the status tabs are one line that fades the edge with more and keeps the open tab in view.
  const tabsRow = useFitRow<HTMLDivElement>(filter);
  const allLoaded = cursors.all === null;
  type Found = { key: string; posts: PostView[]; next: string | null; loading: boolean; err: string | null };
  const [found, setFound] = useState<Found | null>(null);
  // R1558: the server answers a search, a sort other than the default, or a batch filter, while the library is not all here.
  const remoteOn = (!!q || serverOrder) && !allLoaded && !switching;
  const searchKey = `${filter}|${q}|${sort}|${account}|${batch ?? ""}`;
  const viewParams = () => {
    const p = new URLSearchParams({ library: "1", account });
    if (q) p.set("q", q);
    if (filter !== "all") p.set("status", filter);
    if (sort !== "updated") p.set("sort", sort);
    if (batch) p.set("batch", batch);
    return p;
  };
  const searchPage = async (key: string, cursor: string | null) => {
    setFound((f) => (f && f.key === key ? { ...f, loading: true, err: null } : { key, posts: [], next: null, loading: true, err: null }));
    try {
      const p = viewParams();
      if (cursor) p.set("cursor", cursor);
      const r = await api<LibraryPage>(`/api/posts?${p}`);
      setViews((v) => ({ ...v, ...r.views }));
      setFound((f) => {
        if (f && f.key !== key) return f;
        const base = cursor ? (f?.posts ?? []) : [];
        const have = new Set(base.map((x) => x.id));
        return { key, posts: [...base, ...r.posts.filter((x) => !have.has(x.id))], next: r.nextCursor, loading: false, err: null };
      });
    } catch {
      setFound((f) => (f && f.key === key ? { ...f, loading: false, err: "Search didn't go through. Check your connection and try again." } : f));
    }
  };
  useEffect(() => {
    if (!remoteOn) return setFound(null);
    void searchPage(searchKey, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchKey, remoteOn]);
  const remote = remoteOn && found?.key === searchKey ? found : null;
  // Local matches show at once; the server's answer replaces them when it lands.
  const searched = (p: PostView) => matchesQuery(p, q) || (!!p.batchName && p.batchName.toLowerCase().includes(q.toLowerCase()));
  const local = sortPosts(q ? shown.filter(searched) : shown, sort);
  const list = !remoteOn ? local : remote && (remote.posts.length || !remote.loading) ? remote.posts.filter((p) => match(p, filter) && narrowed(p)) : local;
  const narrowing = pick.length > 0 || !!batch;
  const clearSearch = () => {
    snapGrid();
    setQuery("");
    setQ("");
    searchRef.current?.focus();
  };

  /*
   * 1188: filtering and searching rearrange the grid instead of redrawing it (GSAP Flip, lib/motion/flip.ts).
   * Every card that is still in the list glides from where it was to where it now belongs; the cards that are
   * genuinely new keep their own fade (framer, opacity only, so the two engines never write the same property).
   * The old places are measured in the click or keystroke itself, before React renders the new list.
   */
  const grid = useRef<HTMLUListElement>(null);
  const first = useRef<FlipSnapshot>(null);
  const snapGrid = () => {
    first.current ??= flipCapture(grid.current);
  };
  const order = list.map((p) => p.id).join(",");
  useIso(() => {
    const from = first.current;
    first.current = null;
    return from ? flipPlay(grid.current, from, { enter: false }) : undefined;
  }, [order]);
  useEffect(() => onIdle(() => void loadFlip()), []);

  // 1148: multi-select. "Select" turns every card into a checkbox (phones); on a desktop the box shows on hover
  // or focus and shift-click picks a run of cards.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const anchor = useRef<number | null>(null);
  const picking = selecting || selected.size > 0;
  const toggle = (index: number, shift: boolean) => {
    setSelected((s) => selectRange(list.map((p) => p.id), s, anchor.current, index, shift));
    anchor.current = index;
  };
  const clearSelection = () => {
    setSelected(new Set());
    setSelecting(false);
    anchor.current = null;
  };
  useEffect(clearSelection, [filter, account, batch]);
  const visibleIds = list.map((p) => p.id);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));

  // Deleting from Outlly: one card's trash button (failed posts), every failed one, or the selection. The cards go at
  // once; the request waits for the Undo toast. Studio only: anything live on a platform stays up there.
  const [del, setDel] = useState<PostView[] | null>(null);
  const failedPosts = mine.filter(isFailedPost);
  // R1558: posts waiting on the Undo toast; a background refresh must not bring them back meanwhile.
  const pendingGone = useRef(new Set<string>());
  const deleteLater = (ps: PostView[]) => {
    if (!ps.length) return;
    const ids = ps.map((p) => p.id);
    const gone = new Set(ids);
    for (const id of ids) pendingGone.current.add(id);
    const at = new Map(ps.map((p) => [p.id, posts.findIndex((x) => x.id === p.id)] as const));
    const inFound = new Map(ps.map((p) => [p.id, found?.posts.findIndex((x) => x.id === p.id) ?? -1] as const));
    setPosts((xs) => xs.filter((x) => !gone.has(x.id)));
    setFound((f) => (f ? { ...f, posts: f.posts.filter((x) => !gone.has(x.id)) } : f));
    setSelected((s) => new Set([...s].filter((id) => !gone.has(id))));
    const restore = (back: PostView[]) => {
      for (const p of back) pendingGone.current.delete(p.id);
      setPosts((xs) => back.reduce((acc, p) => reinsert(acc, p, at.get(p.id) ?? 0), xs));
      setFound((f) => (f ? { ...f, posts: back.reduce((acc, p) => ((inFound.get(p.id) ?? -1) >= 0 ? reinsert(acc, p, inFound.get(p.id)!) : acc), f.posts) } : f));
    };
    later(
      `posts:${ids.join(",")}`,
      {
        commit: async () => {
          const r = await api<{ done: string[]; failed: { id: string; error: string }[] }>("/api/posts/bulk", { method: "DELETE", json: { ids } });
          for (const id of r.done) pendingGone.current.delete(id);
          if (!r.failed.length) return;
          const back = ps.filter((p) => r.failed.some((f) => f.id === p.id));
          restore(back);
          toast(back.length === 1 ? `${r.failed[0].error} It's back in your library.` : `${back.length} couldn't be deleted, so they're back in your library. Try again in a moment.`, "error");
        },
        flush: () => keepaliveDelete("/api/posts/bulk", { ids }),
        restore: () => restore(ps),
        onFail: (e) => toast(e instanceof ApiError && e.status !== 0 ? `${e.message} Nothing was deleted.` : "Couldn't delete, so nothing changed. Check your connection and try again.", "error"),
      },
      ps.length === 1 ? "Deleted from your library." : `Deleted ${ps.length} posts.`,
    );
  };
  const confirmDelete = () => {
    if (del) deleteLater(del);
    setDel(null);
    clearSelection();
  };
  const copy = del ? bulkDeleteCopy(del) : null;
  // R1219: "Sync now" asks the platforms whether the live posts are still there, then reloads what changed.
  const [syncing, setSyncing] = useState(false);
  const syncNow = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const r = await api<{ sync: ReconcileSummary }>("/api/content/sync", { method: "POST" });
      toast(syncSummary(r.sync), r.sync.deleted || r.sync.missing ? "info" : "ok");
      if (r.sync.checked) {
        const ids = [...new Set(r.sync.results.filter((x) => x.outcome !== "unsupported").map((x) => x.postId))];
        const fresh = await Promise.all(ids.map((id) => api<{ post: PostView }>(`/api/posts/${id}`).then((x) => x.post).catch(() => null)));
        const by = new Map(fresh.filter((p): p is PostView => !!p).map((p) => [p.id, p]));
        setPosts((ps) => ps.map((p) => by.get(p.id) ?? p));
        setFound((f) => (f ? { ...f, posts: f.posts.map((p) => by.get(p.id) ?? p) } : f));
      }
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't reach the platforms just now. Nothing changed.", "error");
    } finally {
      setSyncing(false);
    }
  };
  /*
   * R1558: changes made elsewhere (the Calendar, the post sheet, another tab) refresh what is on screen: the first page of
   * this view comes again and is merged in, so the posts loaded further down, the scroll and the filters all stay.
   * Leading and trailing like the Calendar: the first change shows within half a second, a burst costs one call per 5 s.
   */
  const freshAt = useRef(0);
  const stale = useRef(false);
  const mountedAt = useRef(Date.now());
  const refresh = useRef<() => Promise<void>>(async () => {});
  refresh.current = async () => {
    if (switching) return;
    freshAt.current = Date.now();
    stale.current = false;
    const at = epoch.current;
    const key = searchKey;
    const p = remoteOn ? viewParams() : new URLSearchParams({ library: "1", account, ...(filter !== "all" && !serverOrder ? { status: filter } : {}) });
    const [r, b] = await Promise.all([api<LibraryPage>(`/api/posts?${p}`).catch(() => null), api<{ batches: LibraryBatch[] }>(`/api/posts?batches=1&account=${encodeURIComponent(account)}`).catch(() => null)]);
    if (at !== epoch.current) return;
    if (b) setBatches(b.batches);
    if (!r) return;
    const fresh = r.posts.filter((x) => !pendingGone.current.has(x.id));
    // A post that was already there when the page was drawn is in the server's counts; a new one is not.
    for (const x of fresh) if (!baseline.current.has(x.id) && Date.parse(x.createdAt) < mountedAt.current) baseline.current.set(x.id, x);
    const by = new Map(fresh.map((x) => [x.id, x] as const));
    setViews((v) => ({ ...v, ...r.views }));
    if (remoteOn) {
      setPosts((ps) => ps.map((x) => by.get(x.id) ?? x));
      setFound((f) => (f && f.key === key ? { ...f, posts: [...fresh, ...f.posts.filter((x) => !by.has(x.id))] } : f));
    } else {
      setPosts((ps) => mergeFresh(fresh, ps));
    }
  };
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(t);
      const wait = Math.max(400, freshAt.current + 5_000 - Date.now());
      t = setTimeout(() => (document.visibilityState === "visible" ? void refresh.current() : (stale.current = true)), wait);
    };
    const off = onPostsChanged((c) => {
      if (c.removed) {
        const id = c.removed;
        setPosts((ps) => ps.filter((x) => x.id !== id));
        setFound((f) => (f ? { ...f, posts: f.posts.filter((x) => x.id !== id) } : f));
      }
      soon();
    });
    const back = () => document.visibilityState === "visible" && stale.current && soon();
    document.addEventListener("visibilitychange", back);
    return () => {
      off();
      clearTimeout(t);
      document.removeEventListener("visibilitychange", back);
    };
  }, []);

  // R1558: bulk Move to drafts and Archive on the selection. Each post is checked first; the rest go 3 at a time.
  type BulkRun = { action: BulkAction; go: PostView[]; skipped: PostView[] };
  const [bulk, setBulk] = useState<BulkRun | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<{ line: string; failed: { id: string; title: string; error: string }[] } | null>(null);
  const selectedPosts = () => [...posts, ...(found?.posts ?? [])].filter((p, i, a) => selected.has(p.id) && a.findIndex((x) => x.id === p.id) === i);
  const startBulk = (action: BulkAction) => {
    const plan = bulkPlan(selectedPosts(), action);
    if (!plan.go.length) {
      setBulkResult({ line: `${bulkResultLine(action, 0, 0, plan.skipped.length)} ${action === "drafts" ? "Only scheduled posts can move to drafts." : "Scheduled, sending and archived posts can't be archived."}`, failed: [] });
      return;
    }
    setBulk({ action, ...plan });
  };
  const runBulk = async () => {
    const b = bulk;
    if (!b || bulkBusy) return;
    setBulkBusy(true);
    const answers = await runPool(b.go, 3, (p) =>
      b.action === "drafts" ? api<{ post: PostView }>(`/api/posts/${p.id}/cancel`, { method: "POST" }) : api<{ post: PostView }>(`/api/posts/${p.id}/archive`, { method: "POST", json: { archived: true } }),
    );
    const by = new Map<string, PostView>();
    const failed: { id: string; title: string; error: string }[] = [];
    answers.forEach((a, i) => {
      const p = b.go[i];
      if (a.ok) by.set(p.id, a.value.post);
      else failed.push({ id: p.id, title: cardTitle(p), error: a.error instanceof ApiError && a.error.status !== 0 ? a.error.message : "No answer. Check your connection and try again." });
    });
    setPosts((ps) => ps.map((x) => by.get(x.id) ?? x));
    setFound((f) => (f ? { ...f, posts: f.posts.map((x) => by.get(x.id) ?? x) } : f));
    setBulkResult({ line: bulkResultLine(b.action, by.size, failed.length, b.skipped.length), failed });
    setBulkBusy(false);
    setBulk(null);
    clearSelection();
  };
  const bulkCopy = bulk ? bulkConfirmCopy(bulk.action, bulk.go.length, bulk.skipped.length) : null;

  useEffect(() => {
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !open && !stats && !del && !bulk && clearSelection();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picking, open, stats, del, bulk]);

  const quickOpen = (p: PostView) => {
    setEditFirst(false);
    setOpen(p);
  };
  const badgeOf = (p: PostView) => (LIFECYCLE_TABS.includes(cycle(p)) || cycle(p) === "unavailable" ? cycle(p) : p.status);
  /** The picture for a card ("card") or a List row ("row"). Landscape and square media is shown whole, never cropped. */
  const postMedia = (p: PostView, at: "card" | "row") =>
    p.format === "text" ? (
      <TextTile text={postText(p)} className={at === "card" ? "absolute inset-x-0 bottom-0 top-[3.6rem]" : "absolute inset-0"} />
    ) : p.format === "document" ? (
      // R1445: a PDF has no picture and is not a video: a page icon stands in for the thumbnail.
      <DocTile className="absolute inset-0" />
    ) : (
      <RecoveringThumb media={p.media} src={p.coverUrl} video={at === "card" && p.media && p.media?.kind !== "image" ? p.media?.url : null} contain={!fitsTall(p.media)} />
    );
  const pickProfiles = (next: string[]) => {
    snapGrid();
    setPick(next);
    window.history.replaceState(null, "", urlFor(filter, next));
  };
  const clearFilters = () => {
    snapGrid();
    setBatch(null);
    if (pick.length) pickProfiles([]);
  };
  const pickedBatch = batch ? batches.find((b) => b.id === batch) : null;
  const pills = [
    ...(batch ? [{ key: "batch", label: pickedBatch ? batchLabel(pickedBatch) : "One batch", remove: () => (snapGrid(), setBatch(null)) }] : []),
  ];

  return (
    <div className="page-frame frame-wide pb-16 pt-8 lg:pt-14">
      {/* R1497: Posts, Media Library and Content Vault as tabs under the heading (they were two small links down here).
          R1504: the collage and Make something new sit beside the heading on a desktop (a small wall, not a 330px
          one in the middle of the page); below that width the button sits by the count, and the wall is left out. */}
      <ContentHeader
        eyebrow="Content"
        title="Everything you've made."
        lede={
          <>
            <p data-content-where className="mt-2 max-w-xl text-sm text-muted-foreground pwa:hidden">
              Drafts, scheduled and published posts all live here. Scheduled ones also show on the Calendar.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <p className="glass inline-flex h-8 items-center rounded-full px-3.5 text-[13px] text-muted-foreground">
                {counts.all} {counts.all === 1 ? "piece" : "pieces"} · {counts.published} live
              </p>
              <Button asChild variant="lime" className="min-h-[44px] lg:hidden pwa:hidden">
                <Link href="/create">
                  <Plus className="h-4 w-4" aria-hidden="true" /> Make something new
                </Link>
              </Button>
            </div>
          </>
        }
        aside={
          <div data-content-aside className="hidden w-[280px] shrink-0 flex-col items-center lg:flex">
            {posts.length >= 4 && <CardWall images={posts.map((p) => p.media?.thumbnailUrl ?? null)} height={104} className="[clip-path:inset(-3rem_-1rem_0)]" />}
            <Button asChild variant="lime" size="lg" className={posts.length >= 4 ? "mt-1" : undefined}>
              <Link href="/create">
                <Plus className="h-5 w-5" aria-hidden="true" /> Make something new
              </Link>
            </Button>
          </div>
        }
      />

      <ProfilesBar wide accounts={bar} pick={pick} onPick={pickProfiles} label="Profiles in Content" problems={problems} className="mt-5" />
      <div ref={tabsRow} role="tablist" aria-label="Filter by status" className="edge-fade scrollbar-none -mx-1 mt-3 flex gap-2 overflow-x-auto px-1 pb-1">
        {FILTERS.filter((f) => f.id === "all" || f.id === filter || counts[f.id] > 0).map((f) => (
          <button key={f.id} role="tab" aria-selected={filter === f.id} onClick={() => {
              if (f.id !== filter) snapGrid();
              setFilter(f.id);
              window.history.replaceState(null, "", urlFor(f.id));
            }} className={cn("relative h-11 shrink-0 rounded-full px-4 text-sm font-medium transition", filter === f.id ? "text-background" : "text-muted-foreground hairline hover:text-foreground")}>
            {filter === f.id && <motion.span layoutId="content-filter" className="bg-foreground absolute inset-0 rounded-full" transition={T.glide} />}
            <span className="relative">
              {f.label} <span className={cn("tabular", filter === f.id && "opacity-60")}>{counts[f.id]}</span>
            </span>
          </button>
        ))}
      </div>

      {/* R1558: search, sort, filters and view stay in reach while the grid scrolls (from a laptop up; a phone keeps its top bar). */}
      <div data-content-tools className="z-20 -mx-2 mt-3 grid gap-2 rounded-[22px] px-2 py-2 lg:sticky lg:top-[var(--dtop-h,0px)] lg:bg-background/85 lg:backdrop-blur">
      {/* R1611: on a phone search, Select and Sync share one line; the two buttons are their icons there. */}
      <div className="flex items-center gap-2 sm:flex-wrap">
        <label className="relative min-w-0 flex-1 sm:basis-60">
          <span className="sr-only">Search your content</span>
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e: ChangeEvent<HTMLInputElement>) => (snapGrid(), setQuery(e.target.value))}
            onKeyDown={(e) => e.key === "Escape" && query && (e.preventDefault(), clearSearch())}
            placeholder="Search titles, captions, tags, file names"
            maxLength={100}
            className="h-11 w-full rounded-full bg-secondary/60 pl-10 pr-11 text-sm text-foreground placeholder:text-muted-foreground hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))] [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button type="button" onClick={clearSearch} aria-label="Clear search" className="gbtn-icon ripple-host absolute right-0 top-0 grid h-11 w-11 place-items-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-[hsl(var(--ring))]">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </label>
        {list.length > 0 && (
          <Button variant={picking ? "primary" : "subtle"} className="min-h-[44px] shrink-0 max-sm:min-w-11 max-sm:px-0" aria-pressed={picking} aria-label={picking ? "Done selecting" : "Select posts"} title={picking ? "Done" : "Select"} onClick={() => (picking ? clearSelection() : setSelecting(true))}>
            <ListChecks className="h-4 w-4" aria-hidden="true" /> <span aria-hidden="true" className={cn(!picking && "max-sm:sr-only")}>{picking ? "Done" : "Select"}</span>
          </Button>
        )}
        {counts.published + counts.needs_verification > 0 && (
          <Button variant="subtle" className="min-h-[44px] shrink-0 max-sm:min-w-11 max-sm:px-0" onClick={() => void syncNow()} disabled={syncing} title="Sync now" aria-label="Sync now: check with the platforms whether your live posts are still there">
            <RefreshCw className={cn("h-4 w-4", syncing && "animate-spin")} aria-hidden="true" /> <span className="max-sm:sr-only">{syncing ? "Checking…" : "Sync now"}</span>
          </Button>
        )}
      </div>
      <ContentToolbar
        sort={sort}
        onSort={(s) => (snapGrid(), setSortPick(s))}
        batch={batch}
        batches={batches}
        onBatch={(v) => (snapGrid(), setBatch(v))}
        view={prefs.view}
        onView={(view) => pickPrefs({ view })}
        density={prefs.density}
        onDensity={(density) => pickPrefs({ density })}
      />
      <FilterPills pills={pills} onClear={clearFilters} />
      </div>
      <p className="sr-only" role="status">
        {q || narrowing ? (remote?.loading || (switching && !pickErr) ? "Searching…" : `${list.length} ${list.length === 1 ? "result" : "results"}${q ? ` for ${q}` : ""}`) : ""}
      </p>
      {bulkResult && (
        <div role="status" className="glass mt-3 flex items-start gap-3 rounded-2xl px-4 py-3 text-sm">
          <div className="min-w-0 flex-1">
            <p className="font-medium">{bulkResult.line}</p>
            {bulkResult.failed.length > 0 && (
              <ul className="mt-1 grid gap-0.5 text-[13px] text-muted-foreground">
                {bulkResult.failed.map((f) => (
                  <li key={f.id}>
                    <span className="font-medium text-foreground">{f.title}</span>: {f.error}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button type="button" onClick={() => setBulkResult(null)} aria-label="Dismiss" className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-[hsl(var(--ring))]">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {filter === "draft" && <DeviceDrafts className="mt-6" limit={8} heading="Also saved on this device" grid="sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" />}

      {filter === "failed" && failedPosts.length > 1 && (
        <div className="mt-4 flex justify-end">
          <Button variant="danger" size="sm" className="min-h-[44px]" onClick={() => setDel(failedPosts)}>
            <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete all {failedPosts.length} failed
          </Button>
        </div>
      )}

      {pickErr && (
        <div role="alert" className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          <p>These posts didn&apos;t load. Check your connection and try again.</p>
          <Button variant="subtle" className="min-h-[44px]" onClick={() => setRetry((n) => n + 1)}>
            Try again
          </Button>
        </div>
      )}

      {list.length === 0 && pickErr ? null : list.length === 0 && (loadingMore || switching || remote?.loading) ? (
        <p className="mt-10 flex items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> {q ? "Searching…" : "Loading…"}
        </p>
      ) : list.length === 0 && q ? (
        <div className="mt-16 flex flex-col items-center text-center">
          <p className="text-2xl font-semibold tracking-tight">Nothing matches &ldquo;{q}&rdquo;.</p>
          <p className="mt-2 text-muted-foreground">{filter === "all" ? "Try another word, or part of a file name." : "Try another word, or look in All."}</p>
          {remote?.err && (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {remote.err}
            </p>
          )}
          <Button variant="primary" className="mt-6" onClick={clearSearch}>
            <X className="h-4 w-4" aria-hidden="true" /> Clear search
          </Button>
        </div>
      ) : list.length === 0 && narrowing ? (
        <div className="mt-16 flex flex-col items-center text-center">
          <p className="text-2xl font-semibold tracking-tight">No posts match these filters.</p>
          <p className="mt-2 text-muted-foreground">{`Try another ${batch ? (pick.length ? "profile or batch" : "batch") : "profile"}${filter === "all" ? "." : ", or look in All."}`}</p>
          {remote?.err && (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {remote.err}
            </p>
          )}
          <Button variant="primary" className="mt-6" onClick={clearFilters}>
            <X className="h-4 w-4" aria-hidden="true" /> Clear filters
          </Button>
        </div>
      ) : list.length === 0 ? (
        <Empty filter={filter} />
      ) : prefs.view === "list" ? (
        <ContentTable
          list={list}
          media={(p) => postMedia(p, "row")}
          badge={badgeOf}
          tz={tz}
          views={views}
          picking={picking}
          selected={selected}
          onToggle={toggle}
          onOpen={(p, i, shift) => (picking ? toggle(i, shift) : hasLive(p) ? setStats(p) : quickOpen(p))}
          onQuickEdit={quickEdit}
          openLabel={(p) => (hasLive(p) ? "Open analytics" : "Open details")}
        />
      ) : (
        // R1504: as many columns as the space really holds; auto-fill keeps every card the same size when a filter leaves
        // only a few. R1558: the narrowest card follows the density (about 260/210/160px from a tablet up), so a wide
        // screen holds more columns; a phone always fits two.
        <ul
          ref={grid}
          data-content-grid
          data-density={prefs.view === "compact" ? "compact-view" : prefs.density}
          style={{ ["--card-min" as string]: `${prefs.view === "compact" ? COMPACT_VIEW_MIN : CARD_MIN[prefs.density]}px` }}
          className={cn("mt-5 grid gap-3 sm:grid-cols-[repeat(auto-fill,minmax(var(--card-min),1fr))] sm:gap-4", prefs.view === "compact" ? "grid-cols-[repeat(auto-fill,minmax(min(100%,6.5rem),1fr))]" : "grid-cols-[repeat(auto-fill,minmax(min(100%,9.5rem),1fr))]")}
        >
            {list.map((p, i) => (
              <motion.li key={p.id} data-flip-id={p.id} className="group/card relative" initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { delay: Math.min(i * 0.03, 0.3), duration: 0.3 } }}>
                <ContentCard
                  p={p}
                  media={postMedia(p, "card")}
                  badge={badgeOf(p)}
                  tz={tz}
                  views={views[p.id]}
                  density={prefs.density}
                  dense={prefs.view === "compact"}
                  picking={picking}
                  selected={selected.has(p.id)}
                  trash={isFailedPost(p) && !picking}
                  openLabel={hasLive(p) ? "Open analytics" : "Open details"}
                  onOpen={(e) => (picking ? toggle(i, e.shiftKey) : hasLive(p) ? setStats(p) : quickOpen(p))}
                  onQuickEdit={() => quickEdit(p)}
                />
                {picking && (
                  <label className="absolute left-2 top-2 grid h-11 w-11 cursor-pointer place-items-center rounded-full bg-black/55 text-white backdrop-blur has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-white">
                    <input
                      type="checkbox"
                      checked={selected.has(p.id)}
                      onChange={(e: ChangeEvent<HTMLInputElement>) => toggle(i, !!(e.nativeEvent as MouseEvent).shiftKey)}
                      aria-label={`Select ${cardTitle(p)}`}
                      className="h-5 w-5 cursor-pointer accent-[hsl(var(--lime))]"
                    />
                  </label>
                )}
                {isFailedPost(p) && !picking && (
                  <button
                    type="button"
                    onClick={() => deleteLater([p])}
                    aria-label={`Delete ${cardTitle(p)} from Outlly`}
                    className="absolute right-2 top-2 grid h-11 w-11 place-items-center rounded-full bg-black/55 text-white backdrop-blur transition hover:bg-[hsl(0_72%_45%)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </motion.li>
            ))}
        </ul>
      )}

      {remoteOn && remote?.next && list.length > 0 && (
        <div className="mt-8 flex flex-col items-center gap-2">
          <Button variant="subtle" onClick={() => void searchPage(searchKey, remote.next)} disabled={remote.loading} className="min-h-[44px]">
            {remote.loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {remote.loading ? "Searching…" : "Show more results"}
          </Button>
          {remote.err && (
            <p role="alert" className="text-sm text-destructive">
              {remote.err}
            </p>
          )}
        </div>
      )}

      {!remoteOn && next && (shown.length > 0 || !loadingMore) && (
        <div className="mt-8 flex flex-col items-center gap-2">
          <Button variant="subtle" onClick={() => void loadMore()} disabled={loadingMore} className="min-h-[44px]">
            {loadingMore && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {loadingMore ? "Loading…" : filter === "all" ? `Show more (${Math.max(0, counts.all - posts.length)} more)` : `Show more (${Math.max(0, counts[filter] - shown.length)} more)`}
          </Button>
          {moreErr && (
            <p role="alert" className="text-sm text-destructive">
              {moreErr}
            </p>
          )}
        </div>
      )}

      {selected.size > 0 && (
        <div role="region" aria-label="Selected posts" className={cn("sticky bottom-[calc(var(--sa-b)+82px)] z-30 mt-8 flex justify-center lg:bottom-6", DOCK_BAR_LIFT)}>
          <div className="glass-strong flex flex-wrap items-center justify-center gap-2 rounded-3xl p-2 pl-4 shadow-lg">
            <p className="tabular mr-1 text-sm font-semibold" aria-live="polite">
              {selected.size} selected
            </p>
            {!allVisibleSelected && (
              <Button variant="ghost" className="min-h-[44px]" onClick={() => setSelected((s) => new Set([...s, ...visibleIds]))}>
                Select all {visibleIds.length}
              </Button>
            )}
            <Button variant="ghost" className="min-h-[44px]" onClick={clearSelection}>
              Clear selection
            </Button>
            <Button variant="subtle" className="min-h-[44px]" onClick={() => startBulk("drafts")}>
              <CalendarX2 className="h-4 w-4" aria-hidden="true" /> Move to drafts
            </Button>
            <Button variant="subtle" className="min-h-[44px]" onClick={() => startBulk("archive")}>
              <Archive className="h-4 w-4" aria-hidden="true" /> Archive
            </Button>
            <Button variant="danger" className="min-h-[44px]" onClick={() => setDel(selectedPosts())}>
              <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete {selected.size}
            </Button>
          </div>
        </div>
      )}

      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} title={copy?.title ?? ""} body={copy?.body ?? ""} confirmLabel={copy?.confirm ?? "Delete"} onConfirm={confirmDelete} />
      <ConfirmDialog
        open={!!bulk}
        onOpenChange={(o) => !o && !bulkBusy && setBulk(null)}
        title={bulkCopy?.title ?? ""}
        body={bulkCopy?.body ?? ""}
        confirmLabel={bulkBusy ? "Working…" : (bulkCopy?.confirm ?? "Go ahead")}
        cancelLabel="Cancel"
        tone="primary"
        busy={bulkBusy}
        onConfirm={() => void runBulk()}
      />

      <ReelAnalytics
        post={stats}
        onClose={() => setStats(null)}
        onDetails={(p, names) => {
          setStatsAccounts({ id: p.id, names });
          setOpen(posts.find((x) => x.id === p.id) ?? p);
        }}
      />

      <PostSheet
        post={open}
        accounts={statsAccounts && open && statsAccounts.id === open.id ? statsAccounts.names : undefined}
        initialView={editFirst ? "edit" : undefined}
        onClose={() => {
          setOpen(null);
          setEditFirst(false);
          if (want) window.history.replaceState(null, "", urlFor(filter));
        }}
        onChange={(np) => {
          setPosts((ps) => ps.map((x) => (x.id === np.id ? np : x)));
          setFound((f) => (f ? { ...f, posts: f.posts.map((x) => (x.id === np.id ? np : x)) } : f));
          setOpen(np);
        }}
        onRemove={(id) => {
          setPosts((ps) => ps.filter((x) => x.id !== id));
          setFound((f) => (f ? { ...f, posts: f.posts.filter((x) => x.id !== id) } : f));
          // A deleted post has no numbers to go back to.
          setStats((s) => (s?.id === id ? null : s));
        }}
        onRestore={(p) => {
          // Newest edit first, as the server sorts them.
          const at = (xs: PostView[]) => {
            const i = xs.findIndex((x) => x.updatedAt <= p.updatedAt);
            return i < 0 ? xs.length : i;
          };
          setPosts((ps) => reinsert(ps, p, at(ps)));
          setFound((f) => (f && matchesQuery(p, q) ? { ...f, posts: reinsert(f.posts, p, at(f.posts)) } : f));
        }}
        onDuplicate={(np) => {
          setPosts((ps) => [np, ...ps]);
          setOpen(np);
        }}
      />
    </div>
  );
}

function Empty({ filter }: { filter: F }) {
  const copy: Record<F, [string, string, IconName]> = {
    all: ["Nothing here yet.", "Your first video is one drop away.", "gallery"],
    draft: ["No drafts.", "Everything you started, you finished. Saved drafts stay here until you delete them.", "drafts"],
    scheduled: ["Nothing on the calendar.", "Schedule something and it'll wait here.", "schedule"],
    published: ["Nothing live yet.", "Send your first one out. It's a good feeling.", "publish"],
    failed: ["Nothing went wrong.", "Every post made it where it was going.", "success"],
    needs_verification: ["Nothing to check.", "Every live post was where the platform said it was, last time Outlly asked.", "success"],
    archived: ["Nothing archived.", "Archive a post to take it out of your views while it stays live and keeps its numbers.", "archive"],
    deleted: ["Nothing deleted.", "Posts taken down from a platform stay listed here with the numbers they had.", "archive"],
  };
  return (
    <div className="mt-16 flex flex-col items-center text-center">
      <Icon3D name={copy[filter][2]} size={104} className="animate-bob mb-8" />
      <p className="text-2xl font-semibold tracking-tight">{copy[filter][0]}</p>
      <p className="mt-2 text-muted-foreground">{copy[filter][1]}</p>
      {filter !== "failed" && (
        <Button asChild variant="primary" className="mt-6">
          <Link href="/create">
            <Plus className="h-4 w-4" /> Make something
          </Link>
        </Button>
      )}
    </div>
  );
}

/** R1219: one honest sentence about a Sync now. Never "deleted" from one missed answer. */
export function syncSummary(s: ReconcileSummary): string {
  if (s.cooldownMs) return `Checked less than a minute ago. Try again in ${Math.max(1, Math.ceil(s.cooldownMs / 1000))} s.`;
  if (!s.checked) return s.unsupported ? "Nothing to check: these platforms don't let Outlly look posts up yet." : "Nothing live to check.";
  const parts = [`Checked ${s.checked} ${s.checked === 1 ? "post" : "posts"}.`];
  if (s.deleted) parts.push(`${s.deleted} confirmed deleted on the platform.`);
  if (s.missing) parts.push(`${s.missing} not found; Outlly will check again before calling ${s.missing === 1 ? "it" : "them"} deleted.`);
  if (s.unavailable) parts.push(`${s.unavailable} couldn't be checked (reconnect the account).`);
  if (s.errors) parts.push(`${s.errors} didn't answer.`);
  return parts.join(" ");
}
