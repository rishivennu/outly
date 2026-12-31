"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize2 } from "lucide-react";
import { HoverLink as Link } from "@/components/shell/HoverLink";
import { ProfilesBar } from "@/components/accounts/ProfilesBar";
import { cleanPick, pickText, reconnectItems, toBarProfile, type ProfileRow } from "@/lib/accounts-bar-core";
import { useCheered, useKept, useLiveBoard, useNow } from "@/lib/client/live-board";
import { useTabMemory } from "@/lib/client/tab-state";
import { PLATFORM_META } from "@/lib/domain";
import { totalsOf, type Board, type LivePost } from "@/lib/live-counts/types";
import { freshReached, followersLabel, linkWords, liveHref, modeOf, MODES, pickedAccounts, pickedPosts, postParam, progressOf, reachedWords, stepWords, sumAsNum, totalCheer, type Mode } from "@/lib/live-counts/view-core";
import { cn } from "@/lib/utils";
import { ContentList } from "./ContentList";
import { buzz, chime, LiveStudio, type StudioStat } from "./LiveStudio";
import { Overall } from "./Overall";
import { Empty, Pulse, ring } from "./parts";
import { Platforms } from "./Platforms";
import { PostScreen } from "./PostScreen";

const CHEER_MS = 8_000;

/**
 * R1629 Outlly Live: the Live Counts page. The server draws the board once; from then on the stream (or the 30 second
 * read) replaces it whenever the sync stored a number, and the odometers roll the digits that changed. Nothing on
 * this page counts by itself. Overall, By platform and By content are three looks at the same board, narrowed by the
 * same profiles bar as the rest of Analytics; a post opens as its own screen; Live Studio shows whatever is open,
 * full screen.
 */
export function LiveView({ initial, profiles, renderedAt, mode0, post0 }: { initial: Board; profiles: ProfileRow[]; renderedAt: number; mode0: Mode; post0: string | null }) {
  const [mode, setMode] = useState<Mode>(mode0);
  const [post, setPost] = useState<string | null>(post0);
  const [studio, setStudio] = useState(false);
  const { board, link } = useLiveBoard(initial, post, studio);
  const now = useNow(renderedAt);

  const bar = useMemo(() => profiles.map(toBarProfile), [profiles]);
  const kept = useTabMemory<{ pick: string[] }>("live", (v) => (v && typeof v === "object" && Array.isArray((v as { pick?: unknown }).pick) ? { pick: ((v as { pick: unknown[] }).pick.filter((x) => typeof x === "string") as string[]).slice(0, 100) } : null));
  const [pick, setPickState] = useState<string[]>(() => cleanPick(kept.saved?.pick ?? [], bar));
  const setPick = useCallback(
    (next: string[]) => {
      const p = cleanPick(next, bar);
      setPickState(p);
      kept.save({ pick: p });
    },
    [bar, kept],
  );
  const barShown = bar.length > 1 || bar.some((a) => a.issue);

  /* The address follows the screen (so a link or the back button lands on the same thing) without a server trip. */
  const go = useCallback((m: Mode, p: string | null) => {
    setMode(m);
    setPost(p);
    const href = liveHref(m, p);
    if (`${window.location.pathname}${window.location.search}` !== href) window.history.pushState(null, "", href);
  }, []);
  useEffect(() => {
    const back = () => {
      const q = new URLSearchParams(window.location.search);
      const p = postParam(q.get("post"));
      setPost(p);
      setMode(p ? "content" : modeOf(q.get("mode")));
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

  const accounts = useMemo(() => pickedAccounts(board, pick), [board, pick]);
  const posts = useMemo(() => pickedPosts(board, pick), [board, pick]);
  const totals = useMemo(() => totalsOf(accounts), [accounts]);
  /* What this page showed when it was opened: the baseline for "since you opened this page". */
  const opened = useRef(initial);
  const first = useMemo(() => totalsOf(pickedAccounts(opened.current, pick)), [pick]);
  const seen = useRef(new Map<string, number | null>());
  for (const p of board.posts) if (!seen.current.has(p.id)) seen.current.set(p.id, p.n.views.v);

  /* An older post (found by search) is not on the board: its own screen hands over what it read. */
  const [extra, setExtra] = useState<LivePost | null>(null);
  const loaded = useCallback((p: LivePost) => setExtra(p), []);
  const listed = post ? board.posts.find((p) => p.id === post) : undefined;
  const open = listed ?? (post && extra?.id === post ? extra : undefined);
  const openAccount = open ? board.accounts.find((a) => a.id === open.accountId) : undefined;
  if (open && !seen.current.has(open.id)) seen.current.set(open.id, open.n.views.v);

  /* ---------------------------------------------------------- milestones, each celebrated once */
  const { read, add } = useCheered();
  const [sound, setSound] = useKept("outlly:live:sound", false);
  const [vibrate, setVibrate] = useKept("outlly:live:vibrate", false);
  const [cheer, setCheer] = useState<{ text: string; post: string | null } | null>(null);
  const fx = useRef({ sound, vibrate, studio });
  fx.current = { sound, vibrate, studio };
  const off = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fire = useCallback((text: string, forPost: string | null) => {
    setCheer({ text, post: forPost });
    if (fx.current.sound && fx.current.studio) chime();
    if (fx.current.vibrate) buzz();
    if (off.current) clearTimeout(off.current);
    off.current = setTimeout(() => setCheer(null), CHEER_MS);
  }, []);
  useEffect(() => () => void (off.current && clearTimeout(off.current)), []);

  // A milestone the server recorded since this page opened (a post's, or an account's followers).
  const known = useRef(new Set(initial.reached.map((r) => r.key)));
  useEffect(() => {
    const fresh = freshReached(board.reached, known.current, read(), Date.now());
    for (const r of board.reached) known.current.add(r.key);
    const r = fresh.sort((a, b) => b.step - a.step)[0];
    if (!r || !add(r.key)) return;
    for (const x of fresh) add(x.key);
    const acct = board.accounts.find((a) => a.id === r.accountId);
    const p = r.targetId ? board.posts.find((x) => x.id === r.targetId) : undefined;
    const w = reachedWords(r, acct?.platform);
    fire(`${p ? `Your ${p.noun}` : (acct?.name ?? "Your account")} just reached ${w.what}${w.when ? ` ${w.when}` : ""}`, r.targetId);
  }, [board.reached, board.accounts, board.posts, read, add, fire]);

  // The total on the screen went over a step. Only between two boards with the same profiles and the same posts
  // counted, so picking other profiles or a first read arriving is never taken for growth.
  const pickKey = pick.length ? [...pick].sort().join(",") : "all";
  const before = useRef({ key: pickKey, v: null as number | null, n: -1 });
  useEffect(() => {
    const s = totals.sums.views;
    const v = s.n > 0 ? s.v : null;
    const was = before.current;
    before.current = { key: pickKey, v, n: s.n };
    if (was.key !== pickKey || was.n !== s.n) return;
    const c = totalCheer(pickKey, "views", was.v, v);
    if (c && add(c.key)) fire(`${stepWords(c.step)} views across ${pick.length ? "these profiles" : "all your profiles"}`, null);
  }, [totals.sums.views, pickKey, pick.length, add, fire]);

  const cheerFor = (id: string | null) => (cheer && (cheer.post === null ? id === null : id === null || cheer.post === id) ? cheer.text : null);

  /* ---------------------------------------------------------- Live Studio shows what is open */
  const studioProps = useMemo(() => {
    if (open) {
      const stats: StudioStat[] = (["likes", "comments", "shares", "saves"] as const).map((k) => ({ label: k[0].toUpperCase() + k.slice(1), num: open.n[k], metric: k }));
      return { title: open.title || `Untitled ${open.noun}`, sub: `${openAccount?.name ?? "Account"} · ${PLATFORM_META[open.platform].name} ${open.noun}`, views: open.n.views, platform: open.platform as string | null, stats, progress: progressOf("views", open.n.views.v), readAt: open.n.views.at };
    }
    const one = accounts.length === 1 ? accounts[0] : null;
    const stats: StudioStat[] = [
      { label: followersLabel(accounts), num: sumAsNum(totals.followers), metric: "followers" },
      { label: "Likes", num: sumAsNum(totals.sums.likes), metric: "likes" },
      { label: "Comments", num: sumAsNum(totals.sums.comments), metric: "comments" },
      { label: "Shares", num: sumAsNum(totals.sums.shares), metric: "shares" },
    ];
    const views = sumAsNum(totals.sums.views);
    return { title: one ? one.name : pick.length ? pickText(pick, bar) : "All profiles", sub: one ? PLATFORM_META[one.platform].name : `${accounts.length} ${accounts.length === 1 ? "profile" : "profiles"} · ${totals.posts.toLocaleString("en-US")} posts`, views, platform: one ? (one.platform as string) : null, stats, progress: progressOf("views", views.v), readAt: totals.readAt };
  }, [open, openAccount, accounts, totals, pick, bar]);

  const modeRow = (
    <div role="group" aria-label="Show" className="col-span-full grid h-11 grid-cols-3 rounded-full bg-secondary/50 px-1 hairline" data-live-modes="">
      {MODES.map((m) => {
        const on = !post && mode === m.id;
        return (
          <button key={m.id} type="button" aria-pressed={on} onClick={() => go(m.id, null)} className={cn("group grid h-11 min-w-0 rounded-full py-1 text-[13px] min-[360px]:text-sm", ring)}>
            <span className={cn("grid place-items-center whitespace-nowrap rounded-full px-1", on ? "bg-lime font-semibold text-lime-foreground" : "font-medium text-muted-foreground [@media(hover:hover)]:group-hover:bg-foreground/[0.06] [@media(hover:hover)]:group-hover:text-foreground")}>{m.label}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="page-frame pb-20" data-live-page="">
      <header className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 sm:mt-3">
        <h1 className="display flex min-w-0 items-center gap-2.5 text-[1.3125rem] leading-tight sm:text-[clamp(1.35rem,2vw,1.9rem)]">
          <Pulse on={link === "live"} />
          Outlly Live
        </h1>
        <button type="button" onClick={() => setStudio(true)} disabled={!board.accounts.length} className={cn("inline-flex h-11 shrink-0 items-center gap-2 rounded-full bg-lime px-4 text-sm font-semibold text-lime-foreground disabled:opacity-50", ring)}>
          <Maximize2 className="h-4 w-4" aria-hidden="true" />
          Live Studio
        </button>
        {/* Its own row, so on a phone it has the whole width instead of the sliver beside the button. */}
        <p className="col-span-full -mt-1 text-[13.5px] leading-snug text-muted-foreground" data-live-link={link}>
          {linkWords(link, totals.readAt, now)}
        </p>
        {barShown && <ProfilesBar wide accounts={bar} pick={pick} onPick={setPick} label="Profiles in Outlly Live" problems={reconnectItems(profiles, liveHref(mode, null), "Sign in again so its numbers keep updating.")} phone className="col-span-full" />}
        {board.accounts.length > 0 && modeRow}
      </header>

      <div className="mt-4 sm:mt-5">
        {!board.accounts.length ? (
          <Empty title="Connect a profile to start Outlly Live">
            Once a profile is connected, its views, likes and followers roll here as each platform reports them.{" "}
            <Link href="/accounts" className={cn("inline-flex min-h-11 items-center font-semibold text-lime-ink underline underline-offset-4", ring)}>
              Connect a profile
            </Link>
          </Empty>
        ) : post ? (
          <PostScreen id={post} live={listed} account={openAccount} rev={board.rev} now={now} seen={seen.current.get(post) ?? null} cheer={cheerFor(post)} onBack={() => go("content", null)} onLoaded={loaded} />
        ) : mode === "platform" ? (
          <Platforms
            accounts={accounts}
            now={now}
            onAccount={(id) => {
              setPick([id]);
              go("content", null);
            }}
          />
        ) : mode === "content" ? (
          <ContentList posts={posts} accounts={board.accounts} more={board.more} pick={pick} now={now} onOpen={(id) => go("content", id)} />
        ) : (
          <Overall accounts={accounts} posts={posts} reached={board.reached.filter((r) => !pick.length || pick.includes(r.accountId))} totals={totals} first={first} now={now} cheer={cheerFor(null)} onOpen={(id) => go("content", id)} />
        )}
      </div>

      {studio && <LiveStudio {...studioProps} cheer={cheerFor(open ? open.id : null)} link={link} now={now} sound={sound} onSound={setSound} vibrate={vibrate} onVibrate={setVibrate} onExit={() => setStudio(false)} />}
    </div>
  );
}
