"use client";
import { ease } from "@/lib/motion/tokens";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fmt, tzShort, useUser, useUserKey } from "@/components/shell/UserContext";
import { PostSheet } from "@/components/posts/PostSheet";
import { dayKey } from "@/lib/client/tz";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError, cachedApi, forgetCached } from "@/lib/client/api";
import { onPostsChanged } from "@/lib/client/posts-changed";
import { cn } from "@/lib/utils";
import { useTabMemory } from "@/lib/client/tab-state";
import { AnimatedNumber } from "@/components/shared/AnimatedNumber";
import { attentionFor, displayStatus, type DisplayStatus } from "@/lib/posts/attention";
import { covered, groupByDay, isDayKey, isUnscheduledDraft, isView, mergeWindow, onPage, rangeOf, sameTimeOn, shiftAnchor, upcomingOf, upsertAll, visibleDays, type CalView } from "@/lib/calendar/range";
import { FILTER_KEYS, NO_FILTERS, atHour, defaultView, filterParams, hasFilters, sameFilters, withFilters, type CalBatch, type CalFilters, type CalSummary } from "@/lib/calendar/filters";
import type { CalendarAccount, CalendarPost } from "@/lib/calendar/load";
import type { PostView } from "@/lib/services";
import { PostCard, movable } from "./PostCard";
import { ViewSwitch } from "./ViewSwitch";
import { QuickActions } from "./QuickActions";
import { DayView } from "./DayView";
import { MonthView } from "./MonthView";
import { UpcomingList } from "./UpcomingList";
import { DraftsTray } from "./DraftsTray";
import { GalleryView } from "./GalleryView";
import { CalendarToolbar, RING } from "./CalendarToolbar";
import { SummaryChips, type SummaryPick } from "./SummaryChips";
import { timeSavedLine } from "@/lib/calendar/booking";
import { MoveDialog } from "./MoveDialog";

const keyDate = (key: string) => new Date(`${key}T12:00:00Z`);
type Win = readonly [number, number];
/** A window the server cut short: [from, to, how many it sent]. */
type Cut = readonly [number, number, number];
type Page = { posts: CalendarPost[]; nextCursor: string | null; accounts: CalendarAccount[]; truncated?: boolean };
/** R1558: search results across every date (Gallery with a search or filter on). */
type Found = { posts: CalendarPost[]; nextCursor: string | null; loaded: boolean; busy: boolean; error: string | null };
const NOTHING_FOUND: Found = { posts: [], nextCursor: null, loaded: false, busy: false, error: null };
const prefKey = (who: string) => `outlly:calendar-view:${who}`;
const rangeUrl = (from: number, to: number, f: CalFilters = NO_FILTERS) => withFilters(`/api/calendar?list=range&from=${encodeURIComponent(new Date(from).toISOString())}&to=${encodeURIComponent(new Date(to).toISOString())}`, f);
/** R1557: a Calendar left open this long is asked again when it is looked at. */
const STALE_MS = 60_000;
/** R1557: at most one refresh this often (a draft autosaving while typing announces every second or two). */
const REFRESH_GAP_MS = 5_000;
const UNIT: Record<CalView, string> = { day: "day", week: "week", month: "month", upcoming: "page", gallery: "month" };

interface Props {
  initial: CalendarPost[];
  /** The [from, to) instants `initial` covers (the current week, from the page). */
  loaded: Win;
  drafts: { posts: CalendarPost[]; nextCursor: string | null };
  accounts: CalendarAccount[];
  /** The server had more than it sent for `loaded`. */
  truncated?: boolean;
  /** A ?day= deep link the page already rendered as that day's view. */
  start?: string | null;
  /** R1558: the search and filters in the address, already applied to `initial` and `drafts`. */
  filters?: CalFilters;
  summary?: CalSummary | null;
}

export function CalendarView({ initial, loaded, drafts: firstDrafts, accounts: firstAccounts, truncated = false, start = null, filters: firstFilters = NO_FILTERS, summary: firstSummary = null }: Props) {
  const { timezone: tz } = useUser();
  const who = useUserKey();
  const [posts, setPosts] = useState(initial);
  const [wins, setWins] = useState<Win[]>([loaded]);
  const [cuts, setCuts] = useState<Cut[]>(truncated ? [[loaded[0], loaded[1], initial.length]] : []);
  const [drafts, setDrafts] = useState(firstDrafts);
  const [accounts, setAccounts] = useState(firstAccounts);
  const [summary, setSummary] = useState<CalSummary | null>(firstSummary);
  const [up, setUp] = useState<{ loaded: boolean; nextCursor: string | null; horizon: string | null }>({ loaded: false, nextCursor: null, horizon: null });
  const [filters, setFilters] = useState<CalFilters>(firstFilters);
  const [found, setFound] = useState<Found>(NOTHING_FOUND);
  // 1114: a newer server render (the page bringing a preloaded copy up to date, or a refresh) replaces the list.
  const [from, setFrom] = useState(initial);
  if (from !== initial) {
    setFrom(initial);
    setPosts(initial);
    setWins([loaded]);
    setCuts(truncated ? [[loaded[0], loaded[1], initial.length]] : []);
    setDrafts(firstDrafts);
    setAccounts(firstAccounts);
    if (firstSummary) setSummary(firstSummary);
    setUp({ loaded: false, nextCursor: null, horizon: null });
    setFound(NOTHING_FOUND);
  }
  const fq = filterParams(filters);
  const fRef = useRef(filters);
  fRef.current = filters;
  const fqRef = useRef(fq);
  fqRef.current = fq;
  const filtered = hasFilters(filters);
  const today = dayKey(new Date(), tz);
  // 1114: the day you were on comes back with you from another tab (at most a year either way). P2: so does the view.
  const week = useTabMemory("calendar", (v) => (isDayKey(v) && Math.abs(+keyDate(v) - +keyDate(today)) < 366 * 864e5 ? v : null));
  const viewMem = useTabMemory("calendar:view", (v) => (isView(v) ? v : null));
  const [anchor, setAnchor] = useState(() => start ?? week.saved ?? today);
  const [view, setView] = useState<CalView>(() => (start ? "day" : (viewMem.saved ?? "week")));
  const { save: saveWeek } = week;
  const { save: saveView } = viewMem;
  useEffect(() => saveWeek(anchor), [anchor, saveWeek]);
  // The view you like is kept on this device too (a full reload starts on it after hydration).
  // R1558: with nothing kept, a phone starts on Upcoming and anything wider on Week.
  const restored = useRef(viewMem.saved !== null || start !== null);
  useEffect(() => {
    if (restored.current || !who) return;
    restored.current = true;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(prefKey(who));
    } catch {
      /* storage blocked: the default view */
    }
    const v = defaultView(window.innerWidth, saved);
    if (v !== "week") setView(v);
  }, [who]);
  useEffect(() => {
    saveView(view);
    if (!who) return;
    try {
      localStorage.setItem(prefKey(who), view);
    } catch {
      /* storage blocked or full */
    }
  }, [view, who, saveView]);

  // R1558: the search and filters live in the address (a reload or a shared link keeps them); no navigation, no scroll.
  useEffect(() => {
    const u = new URL(location.href);
    for (const k of FILTER_KEYS) u.searchParams.delete(k);
    for (const [k, v] of new URLSearchParams(fq)) u.searchParams.set(k, v);
    if (u.search !== location.search) history.replaceState(history.state, "", `${u.pathname}${u.search}${u.hash}`);
  }, [fq]);
  const applyFilters = useCallback((f: CalFilters) => setFilters((old) => (sameFilters(old, f) ? old : f)), []);

  const [dir, setDir] = useState(0);
  const [open, setOpen] = useState<CalendarPost | null>(null);
  // P4: "Open in Calendar" after Schedule lands here as ?post=<id>&day=<YYYY-MM-DD>: that day, with the post open.
  const deepPost = useRef<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const day = q.get("day");
    deepPost.current = q.get("post");
    if (!deepPost.current && !day) return;
    if (day && isDayKey(day)) {
      restored.current = true; // the saved view must not replace the day view asked for
      setAnchor(day);
      setView("day");
    }
    // R1558: only the deep link goes; the search and filters stay in the address.
    q.delete("day");
    q.delete("post");
    const rest = q.toString();
    history.replaceState(history.state, "", rest ? `${location.pathname}?${rest}` : location.pathname);
  }, []);
  useEffect(() => {
    if (!deepPost.current) return;
    const hit = posts.find((p) => p.id === deepPost.current);
    if (!hit) return;
    deepPost.current = null;
    setOpen(hit);
  }, [posts]);
  const [moving, setMoving] = useState<{ post: CalendarPost; at: Date | null } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const toast = useToast();

  const days = useMemo(() => visibleDays(view, anchor), [view, anchor]);
  const range = useMemo(() => (days.length ? rangeOf(days, tz) : null), [days, tz]);
  const fromMs = range ? +range.from : 0;
  const toMs = range ? +range.to : 0;
  // A cut window counts as loaded for itself (asking again gets the same first page), never for a narrower view inside it.
  const complete = useMemo(() => wins.filter((w) => !cuts.some((c) => c[0] === w[0] && c[1] === w[1])), [wins, cuts]);
  const whole = covered(complete, fromMs, toMs);
  const ready = !range || whole || cuts.some((c) => c[0] === fromMs && c[1] === toMs);
  const cut = range && !whole ? cuts.find((c) => c[0] < toMs && fromMs < c[1]) : undefined;

  const [upBusy, setUpBusy] = useState(false);
  const [upError, setUpError] = useState<string | null>(null);
  const seq = useRef(0);
  // R1558: other filters, other posts: what was loaded goes, and every list asks again with them. Declared before
  // the range load so a load already started with the old filters is dropped, not kept.
  const fqSeen = useRef(fq);
  useEffect(() => {
    if (fqSeen.current === fq) return;
    fqSeen.current = fq;
    ++seq.current;
    setLoading(false);
    setPosts([]);
    setWins([]);
    setCuts([]);
    setUp({ loaded: false, nextCursor: null, horizon: null });
    setUpError(null);
    setFound(NOTHING_FOUND);
    cachedApi<Page>(withFilters("/api/calendar?list=drafts", fRef.current), 30_000)
      .then((r) => fqRef.current === fq && setDrafts({ posts: r.posts, nextCursor: r.nextCursor }))
      .catch(() => {});
  }, [fq]);

  // Only the days on screen are asked for (P2: no 90 days for one day). A page already seen is not asked again.
  useEffect(() => {
    if (!fromMs || ready) return;
    const my = ++seq.current;
    setLoading(true);
    setLoadError(null);
    cachedApi<Page>(rangeUrl(fromMs, toMs, fRef.current), 30_000)
      .then((r) => {
        if (my !== seq.current) return;
        setPosts((ps) => mergeWindow(ps, r.posts, fromMs, toMs));
        setWins((w) => [...w, [fromMs, toMs] as const]);
        if (r.truncated) setCuts((c) => [...c, [fromMs, toMs, r.posts.length] as const]);
        setAccounts(r.accounts);
      })
      .catch((e) => my === seq.current && setLoadError(e instanceof ApiError ? e.message : "Couldn't load these dates. Check your connection and try again."))
      .finally(() => my === seq.current && setLoading(false));
  }, [fromMs, ready, toMs, retry, fq]);


  const loadUpcoming = useCallback(async (cursor: string | null) => {
    const mine = fqRef.current;
    setUpBusy(true);
    setUpError(null);
    try {
      const r = await cachedApi<Page>(withFilters(`/api/calendar?list=upcoming${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, fRef.current), 30_000);
      if (mine !== fqRef.current) return;
      setPosts((ps) => upsertAll(ps, r.posts));
      setAccounts(r.accounts);
      setUp({ loaded: true, nextCursor: r.nextCursor, horizon: r.nextCursor ? (r.posts[r.posts.length - 1]?.scheduledAt ?? null) : null });
    } catch (e) {
      if (mine === fqRef.current) setUpError(e instanceof ApiError ? e.message : "Couldn't load what's coming up. Check your connection and try again.");
    } finally {
      setUpBusy(false);
    }
  }, []);
  useEffect(() => {
    if (view === "upcoming" && !up.loaded && !upBusy && !upError) void loadUpcoming(null);
  }, [view, up.loaded, upBusy, upError, loadUpcoming]);

  // R1558: Gallery with a search or a filter on looks across every date, not only the month on screen.
  const searching = view === "gallery" && filtered;
  const loadFound = useCallback(async (cursor: string | null) => {
    const mine = fqRef.current;
    setFound((s) => ({ ...s, busy: true, error: null }));
    try {
      const r = await cachedApi<Page>(withFilters(`/api/calendar?list=search${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, fRef.current), 30_000);
      if (mine !== fqRef.current) return;
      setAccounts(r.accounts);
      setFound((s) => ({ posts: cursor ? upsertAll(s.posts, r.posts) : r.posts, nextCursor: r.nextCursor, loaded: true, busy: false, error: null }));
    } catch (e) {
      if (mine === fqRef.current) setFound((s) => ({ ...s, busy: false, error: e instanceof ApiError ? e.message : "Couldn't search your posts. Check your connection and try again." }));
    }
  }, []);
  useEffect(() => {
    if (searching && !found.loaded && !found.busy && !found.error) void loadFound(null);
  }, [searching, found.loaded, found.busy, found.error, loadFound]);

  const [draftBusy, setDraftBusy] = useState(false);
  const moreDrafts = async () => {
    if (!drafts.nextCursor) return;
    setDraftBusy(true);
    try {
      const r = await cachedApi<Page>(withFilters(`/api/calendar?list=drafts&cursor=${encodeURIComponent(drafts.nextCursor)}`, filters), 30_000);
      setDrafts((d) => ({ posts: upsertAll(d.posts, r.posts), nextCursor: r.nextCursor }));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Couldn't load more drafts. Check your connection and try again.", "error");
    } finally {
      setDraftBusy(false);
    }
  };

  // R1558: the Batch filter's choices are asked for once, when the filters are first opened (or a batch is picked).
  const [batches, setBatches] = useState<CalBatch[] | null>(null);
  const batchAsked = useRef(false);
  const wantBatches = useCallback(() => {
    if (batchAsked.current) return;
    batchAsked.current = true;
    cachedApi<{ batches: CalBatch[] }>("/api/calendar?list=batches", 60_000)
      .then((r) => setBatches(r.batches))
      .catch(() => {
        batchAsked.current = false;
        setBatches([]);
      });
  }, []);
  const [batchLabels, setBatchLabels] = useState<Record<string, string>>({});
  const batchName = useCallback((id: string) => batchLabels[id] ?? batches?.find((b) => b.id === id)?.name, [batchLabels, batches]);
  const onBatch = useCallback(
    (id: string, name: string | null) => {
      if (name) setBatchLabels((m) => (m[id] === name ? m : { ...m, [id]: name }));
      applyFilters({ ...fRef.current, batch: id });
    },
    [applyFilters],
  );
  useEffect(() => {
    if (filters.batch) wantBatches();
  }, [filters.batch, wantBatches]);

  // What a card says. "Requires attention" is worked out from the post and its accounts (lib/posts/attention.ts).
  const statusMap = useMemo(() => {
    const m = new Map<string, DisplayStatus>();
    for (const p of [...posts, ...drafts.posts, ...found.posts]) m.set(p.id, displayStatus(p, attentionFor(p, accounts)));
    return m;
  }, [posts, drafts.posts, found.posts, accounts]);
  const statusOf = useCallback((p: CalendarPost) => statusMap.get(p.id) ?? displayStatus(p, attentionFor(p, accounts)), [statusMap, accounts]);

  /** A post as some route sent it back: keeps what only the calendar loads, and goes to the tray or a day. */
  const known = useRef<Map<string, CalendarPost>>(new Map());
  known.current = new Map([...found.posts, ...posts, ...drafts.posts].map((p) => [p.id, p]));
  const upsert = useCallback((np: PostView): CalendarPost => {
    const prev = known.current.get(np.id);
    const full: CalendarPost = { ...np, accountIds: prev?.accountIds ?? {}, slideCount: np.items.length || (prev?.slideCount ?? 0) };
    if (isUnscheduledDraft(full)) {
      setPosts((ps) => ps.filter((x) => x.id !== full.id));
      setDrafts((d) => ({ ...d, posts: d.posts.some((x) => x.id === full.id) ? d.posts.map((x) => (x.id === full.id ? full : x)) : [full, ...d.posts] }));
    } else {
      setPosts((ps) => upsertAll(ps, [full]));
      setDrafts((d) => ({ ...d, posts: d.posts.filter((x) => x.id !== full.id) }));
    }
    setFound((s) => (s.posts.some((x) => x.id === full.id) ? { ...s, posts: s.posts.map((x) => (x.id === full.id ? full : x)) } : s));
    return full;
  }, []);
  const removeLocal = useCallback((id: string) => {
    setPosts((ps) => ps.filter((x) => x.id !== id));
    setDrafts((d) => ({ ...d, posts: d.posts.filter((x) => x.id !== id) }));
    setFound((s) => (s.posts.some((x) => x.id === id) ? { ...s, posts: s.posts.filter((x) => x.id !== id) } : s));
  }, []);

  /*
   * R1557: a post scheduled, moved or deleted anywhere (another tab, a batch, Pip, this page's own sheets) shows here
   * without a reload: the days on screen, what's coming up and the drafts are asked for again, and the lists re-sort.
   * R1558: with the search and filters on screen, and the summary counts too.
   */
  const shown = useRef({ fromMs, toMs, upLoaded: up.loaded, foundLoaded: found.loaded });
  shown.current = { fromMs, toMs, upLoaded: up.loaded, foundLoaded: found.loaded };
  const freshAt = useRef(Date.now());
  const stale = useRef(false);
  const refresh = useCallback(async () => {
    freshAt.current = Date.now();
    stale.current = false;
    // A load of these days started before the change must not land after this answer and bring old posts back.
    ++seq.current;
    setLoading(false);
    forgetCached("/api/calendar");
    const { fromMs: f, toMs: t, upLoaded, foundLoaded } = shown.current;
    const fl = fRef.current;
    const mine = fqRef.current;
    const same = () => mine === fqRef.current;
    const jobs: Promise<unknown>[] = [
      cachedApi<Page>(withFilters("/api/calendar?list=drafts", fl), 0).then((r) => same() && setDrafts({ posts: r.posts, nextCursor: r.nextCursor })),
      cachedApi<{ summary: CalSummary }>("/api/calendar?list=summary", 0).then((r) => setSummary(r.summary)),
    ];
    if (f)
      jobs.push(
        cachedApi<Page>(rangeUrl(f, t, fl), 0).then((r) => {
          if (!same()) return;
          setPosts((ps) => mergeWindow(ps, r.posts, f, t));
          // Other windows are asked again when they are next shown.
          setWins([[f, t] as const]);
          setCuts(r.truncated ? [[f, t, r.posts.length] as const] : []);
          setAccounts(r.accounts);
        }),
      );
    if (upLoaded)
      jobs.push(
        cachedApi<Page>(withFilters("/api/calendar?list=upcoming", fl), 0).then((r) => {
          if (!same()) return;
          // The first page replaces what was booked up to its last post (a post deleted, moved later or back to drafts goes).
          const horizon = r.nextCursor ? (r.posts[r.posts.length - 1]?.scheduledAt ?? null) : null;
          const now = Date.now();
          setPosts((ps) => mergeWindow(ps.filter((p) => p.status === "published" || !p.scheduledAt || +new Date(p.scheduledAt) < now || r.posts.some((x) => x.id === p.id) || (horizon !== null && +new Date(p.scheduledAt) > +new Date(horizon))), r.posts, now, horizon ? +new Date(horizon) + 1 : Infinity));
          setUp({ loaded: true, nextCursor: r.nextCursor, horizon });
        }),
      );
    if (foundLoaded)
      jobs.push(cachedApi<Page>(withFilters("/api/calendar?list=search", fl), 0).then((r) => same() && setFound({ posts: r.posts, nextCursor: r.nextCursor, loaded: true, busy: false, error: null })));
    await Promise.allSettled(jobs); // a failed refresh keeps what is shown; the next change or look tries again
  }, []);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    // Leading and trailing: the first change shows within half a second, a burst of them costs one refresh per 5 s.
    const soon = () => {
      clearTimeout(t);
      const wait = Math.max(400, freshAt.current + REFRESH_GAP_MS - Date.now());
      t = setTimeout(() => (document.visibilityState === "visible" ? void refresh() : (stale.current = true)), wait);
    };
    const off = onPostsChanged((c) => {
      if (c.removed) removeLocal(c.removed);
      soon();
    });
    const back = () => {
      if (document.visibilityState === "visible" && (stale.current || Date.now() - freshAt.current > STALE_MS)) soon();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      off();
      clearTimeout(t);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [refresh, removeLocal]);
  // R1558: a cached page (from the Home preload) may come without the counts; they are asked for once here.
  useEffect(() => {
    if (firstSummary) return;
    cachedApi<{ summary: CalSummary }>("/api/calendar?list=summary", 30_000)
      .then((r) => setSummary(r.summary))
      .catch(() => {});
  }, [firstSummary]);
  const [dueTick, setDueTick] = useState(0);
  // A post due soon is looked at again just after its time, so it turns from Scheduled to Published (or needs a look) on its own.
  const nextDue = useMemo(() => {
    const now = Date.now();
    let m = Infinity;
    for (const p of posts) if (p.status === "scheduled" && p.scheduledAt) m = Math.min(m, ...(+new Date(p.scheduledAt) > now - STALE_MS ? [+new Date(p.scheduledAt)] : []));
    return m;
  }, [posts]);
  useEffect(() => {
    if (!Number.isFinite(nextDue)) return;
    const wait = nextDue + 90_000 - Date.now();
    // A long wait is checked again every 6 hours (timers drift on a sleeping laptop), so it is never left unarmed.
    const [tick, setTick] = [wait > 6 * 3600_000, setDueTick];
    const t = setTimeout(() => (tick ? setTick((n) => n + 1) : document.visibilityState === "visible" ? void refresh() : (stale.current = true)), tick ? 6 * 3600_000 : Math.max(5_000, wait));
    return () => clearTimeout(t);
  }, [nextDue, refresh, dueTick]);

  /** A drop: nothing saves until the Move sheet's check and confirm. */
  const dropAt = (id: string, next: (p: CalendarPost & { scheduledAt: string }) => Date | null) => {
    const p = posts.find((x) => x.id === id);
    if (!p?.scheduledAt || !movable(p)) return;
    const at = next(p as CalendarPost & { scheduledAt: string });
    if (!at || +at === +new Date(p.scheduledAt)) return;
    if (at.getTime() < Date.now() + 60_000) return toast("That time has already passed. Pick a later day.", "info");
    setMoving({ post: p, at });
  };
  /** A drop on a day: same time of day there. */
  const dropOn = (id: string, key: string) => dropAt(id, (p) => (dayKey(new Date(p.scheduledAt), tz) === key ? null : sameTimeOn(p.scheduledAt, key, tz)));
  const slotDrop = (slot: string, past: boolean, land: (id: string) => void) => ({
    onDragOver: (e: React.DragEvent<HTMLElement>) => {
      if (!dragId || past) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (dropKey !== slot) setDropKey(slot);
    },
    onDragLeave: (e: React.DragEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropKey((k) => (k === slot ? null : k));
    },
    onDrop: (e: React.DragEvent<HTMLElement>) => {
      e.preventDefault();
      const id = e.dataTransfer.getData("text/x-outlly-post") || dragId;
      setDragId(null);
      setDropKey(null);
      if (id) land(id);
    },
    "data-drop": dropKey === slot,
  });
  const dropFor = (d: string, past: boolean) => slotDrop(d, past, (id) => dropOn(id, d));
  // R1558: a drop on an hour row of the Day timeline: that hour, keeping the minutes.
  const dropForHour = (hour: number) => slotDrop(`${anchor}@${hour}`, anchor < today, (id) => dropAt(id, (p) => atHour(p.scheduledAt, anchor, hour, tz)));
  const dragStart = useCallback((id: string) => setDragId(id), []);
  const dragEnd = useCallback(() => {
    setDragId(null);
    setDropKey(null);
  }, []);
  const openPost = useCallback((p: CalendarPost) => setOpen(p), []);
  const movePost = useCallback((p: CalendarPost) => setMoving({ post: p, at: null }), []);
  const cards = { tz, statusOf, onOpen: openPost, onMove: movePost, onBatch };

  /** R1558: a move can be taken back from its toast: the post goes back to the time it had. */
  const undoMove = useCallback(
    async (id: string, was: string, movedTo: string | null) => {
      try {
        // R1558: only take back this move. Moved again or sent meanwhile (another tab, a teammate), Undo leaves it.
        const now = await api<{ post: PostView }>(`/api/posts/${id}`);
        if (now.post.scheduledAt !== movedTo || (now.post.status !== "scheduled" && now.post.status !== "draft")) {
          upsert(now.post);
          return toast("It changed since you moved it, so it was left as it is.", "info");
        }
        // R1589: back to the time it had a moment ago, so the posting limit doesn't stand in the way of Undo.
        const r = await api<{ post: PostView }>(`/api/posts/${id}`, { method: "PATCH", json: { scheduledAt: was, allowConflicts: true } });
        upsert(r.post);
        toast("Moved back.", "ok");
      } catch (e) {
        toast(e instanceof ApiError ? e.message : "Couldn't move it back. Open the post to pick its time again.", "error");
      }
    },
    [upsert, toast],
  );

  const byDay = useMemo(() => groupByDay(posts, tz), [posts, tz]);
  const upcoming = useMemo(() => upcomingOf(posts, Date.now(), up.horizon), [posts, up.horizon]);
  const monthPosts = useMemo(() => (view === "gallery" ? days.flatMap((d) => byDay.get(d) ?? []) : []), [view, days, byDay]);
  const weekCount = view === "upcoming" ? upcoming.filter((p) => p.status === "scheduled").length : days.reduce((n, d) => n + (byDay.get(d)?.filter((p) => p.status === "scheduled").length ?? 0), 0);
  const go = (n: number) => {
    setDir(n);
    setAnchor((a) => shiftAnchor(view, a, n));
  };
  const pickView = (v: CalView) => {
    setDir(0);
    setView(v);
  };
  const jump = (key: string) => {
    if (!isDayKey(key)) return;
    setDir(0);
    setAnchor(key);
  };
  const picker = useRef<HTMLInputElement | null>(null);
  const openPicker = () => {
    const el = picker.current;
    if (!el) return;
    try {
      el.showPicker();
    } catch {
      el.focus();
    }
  };

  // R1558: each count opens what it counts; Needs attention is a filter and a second press takes it off.
  const picked: SummaryPick | null =
    filters.status === "attention" ? "attention" : view === "upcoming" ? "upcoming" : view === "day" && anchor === today ? "today" : view === "week" && onPage("week", anchor, today) ? "week" : null;
  const pickSummary = (k: SummaryPick) => {
    if (k === "attention") return applyFilters({ ...filters, status: filters.status === "attention" ? null : "attention" });
    setDir(0);
    if (k === "upcoming") return setView("upcoming");
    setAnchor(today);
    setView(k === "today" ? "day" : "week");
  };

  const short = (k: string) => fmt(keyDate(k), "UTC", { month: "short", day: "numeric" });
  const label =
    view === "day"
      ? fmt(keyDate(anchor), "UTC", { weekday: "short", month: "short", day: "numeric" })
      : view === "week"
        ? `${short(days[0])} to ${short(days[6])}`
        : view === "month" || view === "gallery"
          ? fmt(keyDate(`${anchor.slice(0, 7)}-15`), "UTC", { month: "long", year: "numeric" })
          : "";
  const counted = weekCount > 0 && !(view === "upcoming" && up.nextCursor);
  const suffix = view === "day" ? (anchor === today ? "today" : "that day") : view === "month" || view === "gallery" ? "this month" : view === "upcoming" ? "coming up" : "this week";
  const navHidden = view === "upcoming" || searching;

  return (
    <div className="page-frame frame-wide pb-16 pt-2 lg:pt-4">
      <CalendarToolbar
        title={<h1 className="text-lg font-semibold tracking-tight">Calendar</h1>}
        count={
          <span className="tabular-nums whitespace-nowrap text-sm text-muted-foreground" aria-live="polite">
            {/* 1114: the count runs up when the Calendar is opened, and moves on as you change week. */}
            {counted ? (
              <>
                <AnimatedNumber value={weekCount} format="int" tier="main" id="calendar:week" /> scheduled {suffix}
              </>
            ) : (
              `Nothing scheduled ${suffix}`
            )}
            <span className="sr-only">, times in {tzShort(tz)}</span>
          </span>
        }
        nav={
          !navHidden && (
            <div className="flex items-center gap-1" data-guide="cal-weeks">
              <Button variant="ghost" size="icon" onClick={() => go(-1)} aria-label={`Previous ${UNIT[view]}`}>
                <ChevronLeft className="h-5 w-5" />
              </Button>
              <button type="button" onClick={openPicker} aria-label={`Pick a date. Showing ${label}`} className={cn("tabular-nums min-h-11 whitespace-nowrap rounded-full px-2.5 text-sm font-medium [@media(hover:hover)]:hover:bg-secondary", RING)}>
                {label}
              </button>
              <input ref={picker} type="date" tabIndex={-1} aria-hidden="true" className="sr-only" value={anchor} onChange={(e) => jump(e.target.value)} />
              <Button variant="ghost" size="icon" onClick={() => go(1)} aria-label={`Next ${UNIT[view]}`}>
                <ChevronRight className="h-5 w-5" />
              </Button>
              {!onPage(view, anchor, today) && (
                <Button variant="subtle" size="sm" className="max-lg:h-11" onClick={() => jump(today)}>
                  Today
                </Button>
              )}
            </div>
          )
        }
        views={<ViewSwitch value={view} onChange={pickView} />}
        actions={<QuickActions />}
        filters={filters}
        onFilters={applyFilters}
        accounts={accounts}
        batches={batches}
        onWantBatches={wantBatches}
        batchName={batchName}
      />

      <div className="mt-3">
        <SummaryChips summary={summary} active={picked} onPick={pickSummary} />
      </div>

      {loadError && view !== "upcoming" && !searching && (
        <div role="alert" className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-destructive/5 p-4 text-sm hairline">
          <span>{loadError}</span>
          <Button variant="subtle" size="sm" onClick={() => setRetry((n) => n + 1)}>
            Try again
          </Button>
        </div>
      )}

      {cut && view !== "upcoming" && !searching && (
        <p role="status" className="mt-4 rounded-2xl bg-secondary p-4 text-sm text-foreground hairline">
          <span className="tabular-nums">{view === "day" ? `Showing the first ${cut[2]} posts on this day.` : `Showing the first ${cut[2]}. Narrow the view to see the rest.`}</span>
        </p>
      )}

      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={`${view}:${searching ? "found" : (days[0] ?? "up")}`}
          initial={{ opacity: 0, x: dir * 32, y: dir ? 0 : 8 }}
          animate={{ opacity: 1, x: 0, y: 0 }}
          exit={{ opacity: 0, x: dir * -32, y: 0 }}
          transition={{ duration: 0.32, ease: ease("out") }}
          className="mt-4 motion-reduce:!transform-none"
          aria-busy={loading && !ready}
        >
          {view === "week" && (
            <ol className="grid grid-cols-1 gap-2 md:grid-cols-7" data-guide="cal-grid">
              {days.map((d) => {
                const items = byDay.get(d) ?? [];
                const isToday = d === today;
                const past = d < today;
                const { "data-drop": _over, ...drop } = dropFor(d, past);
                return (
                  <li
                    key={d}
                    {...drop}
                    className={cn("flex min-h-[96px] min-w-0 flex-col rounded-[20px] p-2 transition-shadow md:min-h-[260px]", isToday ? "glass lime-ring" : "card-glass bg-card/50 hairline", dropKey === d && "ring-2 ring-[hsl(var(--lime))]")}
                    aria-label={fmt(keyDate(d), "UTC", { weekday: "long", month: "long", day: "numeric" })}>
                    <div className="mb-2 flex items-baseline justify-between px-1 pt-0.5">
                      <span className={cn("text-xs font-semibold uppercase tracking-[0.14em]", isToday ? "text-foreground" : "text-muted-foreground")}>{fmt(keyDate(d), "UTC", { weekday: "short" })}</span>
                      <span className={cn("tabular-nums grid h-8 w-8 place-items-center rounded-full text-sm font-semibold", isToday && "bg-[#B5FF00] text-[#173A24]")}>{fmt(keyDate(d), "UTC", { day: "numeric" })}</span>
                    </div>
                    <div className="flex flex-1 flex-col gap-2 md:max-h-[560px] md:overflow-y-auto md:[scrollbar-width:thin]">
                      {/* R1559: stacked days (under md) list compact rows; a full-width picture tile made each post a screen tall. */}
                      {items.map((p) => (
                        <Fragment key={p.id}>
                          <div className="md:hidden">
                            <PostCard post={p} status={statusOf(p)} tz={tz} variant="row" onOpen={openPost} onMove={movePost} onBatch={onBatch} />
                          </div>
                          <div className="hidden md:block">
                            <PostCard post={p} status={statusOf(p)} tz={tz} variant="tile" onOpen={openPost} onBatch={onBatch} dragging={dragId === p.id} onDragStart={dragStart} onDragEnd={dragEnd} />
                          </div>
                        </Fragment>
                      ))}
                      {!past && items.length === 0 && ready && (
                        <Link href="/create" className={cn("group mt-auto flex min-h-[44px] items-center justify-center gap-1.5 rounded-2xl border border-dashed border-border text-xs text-muted-foreground transition-colors [@media(hover:hover)]:hover:border-foreground/30 [@media(hover:hover)]:hover:text-foreground md:flex-1", RING)}>
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Plan something
                        </Link>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          {view === "day" && <DayView {...cards} posts={byDay.get(anchor) ?? []} past={anchor < today} loading={!ready} isToday={anchor === today} dropForHour={dropForHour} dragId={dragId} onDragStart={dragStart} onDragEnd={dragEnd} />}
          {view === "month" && <MonthView {...cards} days={days} month={anchor.slice(0, 7)} today={today} byDay={byDay} dropFor={dropFor} dragId={dragId} onDragStart={dragStart} onDragEnd={dragEnd} onPickDay={(d) => (setDir(0), setAnchor(d), setView("day"))} />}
          {view === "gallery" &&
            (searching ? (
              <GalleryView {...cards} posts={found.posts} loading={found.busy || !found.loaded} error={found.error} hasMore={!!found.nextCursor} onMore={() => void loadFound(found.error && !found.loaded ? null : found.nextCursor)} empty="No posts match. Try other words or clear a filter." />
            ) : (
              <GalleryView {...cards} posts={monthPosts} loading={!ready} empty="Nothing planned this month yet." />
            ))}
          {view === "upcoming" && <UpcomingList {...cards} posts={upcoming} hasMore={!!up.nextCursor} loading={upBusy || (!up.loaded && !upError)} error={upError} onMore={() => loadUpcoming(upError && !up.loaded ? null : up.nextCursor)} />}
        </motion.div>
      </AnimatePresence>

      {(view === "week" || view === "month" || view === "day") && weekCount > 0 && <p className="mt-3 hidden text-xs text-muted-foreground md:block">{view === "day" ? "Drag a booked post to another hour to move it. It keeps its minutes, and you confirm before anything saves." : "Drag a booked post to another day to move it. It keeps its time, and you confirm before anything saves."}</p>}

      <DraftsTray {...cards} posts={drafts.posts} hasMore={!!drafts.nextCursor} loading={draftBusy} onMore={moreDrafts} />

      <PostSheet
        post={open}
        attention={open ? attentionFor(open, accounts) : undefined}
        onClose={() => setOpen(null)}
        onChange={(np) => setOpen(upsert(np))}
        onRemove={removeLocal}
        onRestore={(p) => void upsert(p)}
        onDuplicate={(np) => setOpen(upsert(np))}
      />
      <MoveDialog
        post={moving?.post ?? null}
        at={moving?.at ?? null}
        onClose={() => setMoving(null)}
        onMoved={(np) => {
          const before = moving?.post.status ?? np.status;
          const was = moving?.post.scheduledAt ?? null;
          const full = upsert(np);
          setMoving(null);
          if (open?.id === full.id) setOpen(full);
          const undo = was && was !== full.scheduledAt ? { action: { label: "Undo", onClick: () => void undoMove(full.id, was, full.scheduledAt ?? null) } } : undefined;
          toast(timeSavedLine(before, full, full.scheduledAt ? `${fmt(full.scheduledAt, tz, { weekday: "long", hour: "numeric", minute: "2-digit" })} ${tzShort(tz)}` : null), "ok", undo);
        }}
      />
    </div>
  );
}
