"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, BarChart3, ExternalLink, RefreshCw } from "lucide-react";
import { HoverLink as Link } from "@/components/shell/HoverLink";
import { ProfileFace } from "@/components/accounts/ProfileFace";
import { Thumb } from "@/components/shared/Thumb";
import { PLATFORM_META } from "@/lib/domain";
import { engagedOf, engagementOf, signed } from "@/lib/live-counts/core";
import type { LiveAccount, LiveComments, LivePost, PostDetail } from "@/lib/live-counts/types";
import { agoWords, METRIC_LABEL, POST_TILES, progressOf, span, usualWords } from "@/lib/live-counts/view-core";
import { cn } from "@/lib/utils";
import { ReachedList } from "./Overall";
import { CARD, Delta, Empty, Figure, GrowthLine, LABEL, MilestoneBar, ring, StateWord, Tile } from "./parts";

const H2 = "text-base font-semibold";
/** The detail is read from the database only; a new board is the sign that something was stored. */
const AGAIN_MS = 20_000;

const day = (t: number) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const clock = (t: number) => new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

type Load = { state: "loading" } | { state: "gone" } | { state: "failed" } | { state: "ok"; d: PostDetail };

function Comments({ id, platform }: { id: string; platform: string }) {
  const [c, setC] = useState<LiveComments | "loading" | "failed">("loading");
  const load = useCallback(async () => {
    setC("loading");
    try {
      const r = await fetch(`/api/live/post/${encodeURIComponent(id)}/comments`, { cache: "no-store" });
      if (!r.ok) throw new Error(String(r.status));
      setC((await r.json()) as LiveComments);
    } catch {
      setC("failed");
    }
  }, [id]);
  useEffect(() => void load(), [load]);
  const name = platform in PLATFORM_META ? PLATFORM_META[platform as keyof typeof PLATFORM_META].name : "This platform";
  return (
    <section className={cn(CARD, "min-w-0")} aria-labelledby="live-comments">
      <div className="flex items-center justify-between gap-2">
        <h2 id="live-comments" className={H2}>
          Recent comments
        </h2>
        <button type="button" onClick={() => void load()} aria-label="Load the newest comments" title="Load the newest comments" className={cn("-mr-2 inline-grid h-11 w-11 place-items-center rounded-full text-muted-foreground [@media(hover:hover)]:hover:bg-foreground/[0.05] [@media(hover:hover)]:hover:text-foreground", ring)}>
          <RefreshCw className={cn("h-4 w-4", c === "loading" && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
        </button>
      </div>
      {c === "loading" ? (
        <p className="text-sm text-muted-foreground">Loading comments</p>
      ) : c === "failed" || c.state === "delayed" ? (
        <p className="text-sm text-muted-foreground">Delayed. The comments did not load this time; the count above is still the platform's own.</p>
      ) : c.state === "na" ? (
        <p className="text-sm text-muted-foreground">Not available. {name} does not let Outlly read this post's comments.</p>
      ) : c.state === "reconnect" ? (
        <p className="text-sm text-warning-ink">Reconnect required. Sign in to this account again to read its comments.</p>
      ) : c.items.length ? (
        <ul className="mt-1 divide-y divide-border/60">
          {c.items.map((m) => (
            <li key={m.id} className="py-2.5">
              <p className="text-[13px] text-muted-foreground">
                <span className="font-medium text-foreground">{m.name || "Someone"}</span> · {agoWords(m.at, Date.now())}
              </p>
              <p className="mt-0.5 line-clamp-3 break-words text-sm">{m.text}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No comments yet.</p>
      )}
    </section>
  );
}

/**
 * One post's screen. Its numbers are the board's (so they move with every stored read); the line, the last hour and
 * day, the account's usual and its milestones are read again whenever the board changes. `seen`: the views this post
 * had when it was first on this screen in this session.
 */
export function PostScreen({ id, live, account, rev, now, seen, cheer, onBack, onLoaded }: { id: string; live: LivePost | undefined; account: LiveAccount | undefined; rev: string; now: number; seen: number | null; cheer: string | null; onBack: () => void; onLoaded: (p: LivePost) => void }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [whole, setWhole] = useState(false);
  const last = useRef(0);
  const back = useRef<HTMLButtonElement>(null);

  const read = useCallback(
    async (quiet: boolean) => {
      last.current = Date.now();
      try {
        const r = await fetch(`/api/live/post/${encodeURIComponent(id)}`, { cache: "no-store" });
        if (r.status === 404) return setLoad({ state: "gone" });
        if (!r.ok) throw new Error(String(r.status));
        const d = (await r.json()) as PostDetail;
        setLoad({ state: "ok", d });
        onLoaded(d.post);
      } catch {
        if (!quiet) setLoad({ state: "failed" });
      }
    },
    [id, onLoaded],
  );
  useEffect(() => {
    setLoad({ state: "loading" });
    setWhole(false);
    void read(false);
    back.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [read]);
  // The board changed: something was stored. Read this post's line again, at most every 20 seconds: a change that
  // comes sooner waits for the rest of them instead of being dropped (the read this screen asked for answers in 2).
  useEffect(() => {
    if (load.state !== "ok") return;
    const wait = AGAIN_MS - (Date.now() - last.current);
    if (wait <= 0) return void read(true);
    const t = setTimeout(() => void read(true), wait);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev]);

  const backBtn = (
    <button ref={back} type="button" onClick={onBack} className={cn("-ml-2 inline-flex min-h-11 items-center gap-2 self-start rounded-full px-3 text-sm font-medium text-muted-foreground [@media(hover:hover)]:hover:bg-foreground/[0.05] [@media(hover:hover)]:hover:text-foreground", ring)}>
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      All content
    </button>
  );
  if (load.state !== "ok")
    return (
      <div className="flex flex-col gap-3">
        {backBtn}
        {load.state === "loading" ? (
          <div className={cn(CARD, "h-64 animate-pulse motion-reduce:animate-none")} role="status" aria-label="Loading this post" />
        ) : load.state === "gone" ? (
          <Empty title="This post is not available">It was deleted or made private on the platform, or it is not on a profile you can see. Its last numbers stay in your totals.</Empty>
        ) : (
          <Empty title="This post did not load">
            <button type="button" onClick={() => void read(false)} className={cn("mt-2 inline-flex min-h-11 items-center rounded-full px-4 font-semibold text-lime-ink underline underline-offset-4", ring)}>
              Try again
            </button>
          </Empty>
        )}
      </div>
    );

  const d = load.d;
  const post = live ?? d.post;
  const views = post.n.views;
  const name = PLATFORM_META[post.platform].name;
  const rate = engagementOf(engagedOf(post.n));
  const usual = usualWords({ post, usual: d.usual });
  const gain = (g: PostDetail["hour"], label: string) => (
    <div className="min-w-0 rounded-2xl bg-secondary/40 px-3 py-2.5 hairline">
      <p className="text-xs text-muted-foreground">{label}</p>
      {g ? (
        <p className="mt-0.5 whitespace-nowrap text-base font-semibold tabular min-[360px]:text-lg">
          {signed(g.n)} <span className="text-xs font-normal text-muted-foreground">views</span>
        </p>
      ) : (
        <p className="mt-0.5 text-[13px] font-medium text-muted-foreground">Not enough history yet</p>
      )}
    </div>
  );

  return (
    <div className="flex min-w-0 flex-col gap-3 sm:gap-4" data-live-screen={id}>
      {backBtn}
      <div className="grid gap-3 sm:gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <section className={cn(CARD, "flex min-w-0 flex-col gap-3 self-start")} aria-labelledby="live-post-title">
          <div className="flex gap-3 lg:flex-col">
            <Thumb src={post.thumb} alt="" playOnHover={false} className={cn("shrink-0 overflow-hidden rounded-2xl max-lg:w-24", post.tall ? "aspect-[9/16] lg:mx-auto lg:w-2/3" : "aspect-video max-lg:aspect-square lg:w-full")} />
            <div className="min-w-0">
              <h2 id="live-post-title" className="line-clamp-3 break-words text-base font-semibold leading-snug">
                {post.title || `Untitled ${post.noun}`}
              </h2>
              <p className="mt-2 flex min-w-0 items-center gap-2 text-[13px] text-muted-foreground">
                {account && <ProfileFace avatar={account.avatar} name={account.name} platform={account.platform} size={24} />}
                <span className="min-w-0 truncate pl-1">
                  {account?.name ?? "Account"} · {name} {post.noun}
                </span>
              </p>
              <p className="mt-1 text-[13px] text-muted-foreground">{post.publishedAt === null ? "Publish time not known" : `Published ${day(post.publishedAt)} · ${span(Math.max(0, now - post.publishedAt))} ago`}</p>
            </div>
          </div>
          {d.caption && d.caption !== post.title && (
            <div>
              <p className={cn("whitespace-pre-line break-words text-sm text-muted-foreground", !whole && "line-clamp-4")}>{d.caption}</p>
              {d.caption.length > 180 && (
                <button type="button" aria-expanded={whole} onClick={() => setWhole((w) => !w)} className={cn("-ml-2 inline-flex min-h-11 items-center rounded-full px-2 text-[13px] font-semibold text-lime-ink", ring)}>
                  {whole ? "Show less" : "Show the whole caption"}
                </button>
              )}
            </div>
          )}
          <div className="flex flex-col gap-2">
            {post.url ? (
              <a href={post.url} target="_blank" rel="noopener noreferrer" className={cn("inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-lime px-4 text-sm font-semibold text-lime-foreground", ring)}>
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                Open original post<span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : (
              <p className="text-[13px] text-muted-foreground">{name} did not give a link to this post.</p>
            )}
            <Link href={`/content?post=${encodeURIComponent(post.postId)}`} className={cn("inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-secondary/60 px-4 text-sm font-semibold hairline", ring)}>
              <BarChart3 className="h-4 w-4" aria-hidden="true" />
              View detailed analytics
            </Link>
          </div>
        </section>

        <div className="flex min-w-0 flex-col gap-3 sm:gap-4">
          <section className={cn(CARD, "min-w-0")} aria-labelledby="live-post-views" data-live-hero="">
            <div className="flex items-center justify-between gap-3">
              <h2 id="live-post-views" className={LABEL}>
                Views
              </h2>
              {views.v !== null && views.s !== "ok" && <StateWord state={views.s} />}
            </div>
            <div className="mt-1 [container-type:inline-size]">
              <Figure num={views} metric="views" platform={post.platform} className="display" fit={{ max: "5.5rem", min: "2.25rem" }} wordClass="display text-3xl" />
            </div>
            {views.v !== null && (
              <>
                <div className="mt-2 flex flex-col gap-0.5 text-sm">
                  {seen !== null && <Delta n={views.v - seen} after="since you opened this page" className="font-medium" />}
                  {usual && <span className="text-muted-foreground">{usual}</span>}
                  <span className="text-[13px] text-muted-foreground">Last read {agoWords(views.at ?? d.readAt, now)}. Platforms update a post's numbers every few minutes at best.</span>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {gain(d.hour, "Last hour")}
                  {gain(d.last24, "Last 24 hours")}
                </div>
                <MilestoneBar className="mt-4" p={progressOf("views", views.v)} cheer={cheer} />
              </>
            )}
          </section>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
            {POST_TILES.map((k) => (
              <Tile key={k} label={METRIC_LABEL[k]} num={post.n[k]} metric={k} platform={post.platform} note={k === "reach" ? "People, not plays" : k === "watchMin" && post.platform === "youtube" ? "A day or two late" : null} />
            ))}
            <div className={cn(CARD, "flex min-w-0 flex-col gap-1")} data-live-tile="engagement">
              <h3 className={LABEL}>Engagement rate</h3>
              {rate === null ? <span className="text-base font-semibold text-muted-foreground">Not available</span> : <span className="display tabular text-2xl sm:text-[2rem]">{rate.toLocaleString("en-US", { maximumFractionDigits: 2 })}%</span>}
            </div>
          </div>

          <section className={cn(CARD, "min-w-0")} aria-labelledby="live-post-line">
            <h2 id="live-post-line" className={cn(H2, "mb-2")}>
              Views over time
            </h2>
            {views.v === null ? <p className="text-sm text-muted-foreground">There is no view count to draw for this post.</p> : <GrowthLine line={d.line} clock={clock} />}
            <p className="mt-2 text-xs text-muted-foreground">Drawn only from the reads Outlly recorded. Between two reads the line is straight because nothing was measured there.</p>
          </section>

          <div className="grid gap-3 sm:gap-4 xl:grid-cols-2">
            <section className={cn(CARD, "min-w-0")} aria-labelledby="live-post-reached">
              <h2 id="live-post-reached" className={cn(H2, "mb-1")}>
                Milestones
              </h2>
              <ReachedList reached={d.milestones.slice(0, 6)} posts={[post]} accounts={account ? [account] : []} now={now} />
            </section>
            <Comments id={id} platform={post.platform} />
          </div>
        </div>
      </div>
    </div>
  );
}
