"use client";
import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import type { LiveAccount, LivePost } from "@/lib/live-counts/types";
import { searchPosts, sortPosts, SORTS, type Sort } from "@/lib/live-counts/view-core";
import { cn } from "@/lib/utils";
import { CARD, Empty, PostRow, ring } from "./parts";

const PAGE = 30;

/**
 * By content: every listed post of the picked profiles, with its numbers updating in place. The board carries the
 * newest, the biggest and the ones moving; older ones are found by words (asked from the server, which reads what the
 * sync stored and asks no platform).
 */
export function ContentList({ posts, accounts, more, pick, now, onOpen }: { posts: LivePost[]; accounts: LiveAccount[]; more: number; pick: readonly string[]; now: number; onOpen: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [by, setBy] = useState<Sort>("new");
  const [shown, setShown] = useState(PAGE);
  const [found, setFound] = useState<{ q: string; posts: LivePost[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const words = q.trim();

  useEffect(() => {
    setShown(PAGE);
    if (words.length < 2) return setFound(null);
    const stop = new AbortController();
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/live/find?q=${encodeURIComponent(words.slice(0, 80))}`, { cache: "no-store", signal: stop.signal });
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as { posts: LivePost[] };
        setFound({ q: words, posts: j.posts });
        setFailed(false);
      } catch {
        if (!stop.signal.aborted) setFailed(true);
      }
    }, 350);
    return () => {
      clearTimeout(t);
      stop.abort();
    };
  }, [words]);

  const list = useMemo(() => {
    const local = searchPosts(posts, words);
    const ids = new Set(local.map((p) => p.id));
    const older = found && found.q === words ? found.posts.filter((p) => !ids.has(p.id) && (!pick.length || pick.includes(p.accountId))) : [];
    return sortPosts([...local, ...older], by);
  }, [posts, words, found, by, pick]);

  return (
    <div className="flex min-w-0 flex-col gap-3 sm:gap-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <label className="relative block min-w-0 flex-1">
          <span className="sr-only">Search your posts</span>
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by title or caption" maxLength={80} enterKeyHint="search" className="glass h-11 w-full rounded-full pl-11 pr-4 text-[15px] hairline placeholder:text-muted-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
        </label>
        <div role="group" aria-label="Sort posts" className="grid h-11 shrink-0 grid-cols-3 rounded-full bg-secondary/50 px-1 hairline sm:w-[22rem]">
          {SORTS.map((s) => (
            <button key={s.id} type="button" aria-pressed={by === s.id} onClick={() => setBy(s.id)} className={cn("group grid h-11 min-w-0 rounded-full py-1 text-[13px] sm:text-sm", ring)}>
              <span className={cn("grid place-items-center whitespace-nowrap rounded-full px-1", by === s.id ? "bg-lime font-semibold text-lime-foreground" : "font-medium text-muted-foreground [@media(hover:hover)]:group-hover:text-foreground")}>{s.label}</span>
            </button>
          ))}
        </div>
      </div>
      {failed && (
        <p role="alert" className="text-sm text-warning-ink">
          The search for older posts did not load. The posts listed here are still current.
        </p>
      )}
      {list.length ? (
        <section className={cn(CARD, "min-w-0 !px-2 sm:!px-3")} aria-label="Posts">
          <ul>
            {list.slice(0, shown).map((p) => (
              <PostRow key={p.id} post={p} account={accounts.find((a) => a.id === p.accountId)} now={now} onOpen={onOpen} />
            ))}
          </ul>
          {list.length > shown && (
            <button type="button" onClick={() => setShown((n) => n + PAGE)} className={cn("mx-auto mt-2 flex min-h-11 items-center rounded-full px-5 text-sm font-semibold text-lime-ink [@media(hover:hover)]:hover:bg-foreground/[0.05]", ring)}>
              Show {Math.min(PAGE, list.length - shown)} more
            </button>
          )}
        </section>
      ) : (
        <Empty title={words ? "No post matches those words" : "No published posts yet"}>{words ? "Try fewer or other words." : "Publish something from Outlly and its numbers start showing here after the next sync."}</Empty>
      )}
      {!words && more > 0 && (
        <p className="px-2 text-[13px] text-muted-foreground">
          {more.toLocaleString("en-US")} older {more === 1 ? "post is" : "posts are"} counted in every total but not listed here. Search finds {more === 1 ? "it" : "them"}.
        </p>
      )}
    </div>
  );
}
