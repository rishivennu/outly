"use client";
import { useState } from "react";
import { ChevronDown, Trophy } from "lucide-react";
import { ProfileFace } from "@/components/accounts/ProfileFace";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { InfoNote } from "@/components/ui/InfoNote";
import { PLATFORM_META } from "@/lib/domain";
import { engagementOf, sharePct, sumState, type SumKey } from "@/lib/live-counts/core";
import type { LiveAccount, LivePost, Reached, Totals } from "@/lib/live-counts/types";
import { agoWords, dayWords, followersLabel, GAIN_SET, METRIC_LABEL, movingNow, progressOf, reachedWords, sessionGain, sortPosts, sourcesOf, sumAsNum, sumNote, SUM_TILES } from "@/lib/live-counts/view-core";
import { cn } from "@/lib/utils";
import { CARD, Delta, Figure, LABEL, MilestoneBar, PostRow, ring, StateWord, Tile } from "./parts";

const H2 = "text-base font-semibold";

/** What a milestone was, in one line, with the post or the account it belongs to. */
export function ReachedList({ reached, posts, accounts, now, onOpen }: { reached: Reached[]; posts: LivePost[]; accounts: LiveAccount[]; now: number; onOpen?: (id: string) => void }) {
  if (!reached.length) return <p className="text-sm text-muted-foreground">No milestone yet. The next one shows here the moment a platform reports it.</p>;
  return (
    <ul className="-mx-2">
      {reached.map((r) => {
        const acct = accounts.find((a) => a.id === r.accountId);
        const post = r.targetId ? posts.find((p) => p.id === r.targetId) : undefined;
        const w = reachedWords(r, acct?.platform);
        const body = (
          <>
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-lime/15 text-lime-ink">
              <Trophy className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">
                {w.what}
                {w.when ? ` ${w.when}` : ""}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {post ? post.title || post.noun : (acct?.name ?? "Account")} · {agoWords(r.at, now)}
              </span>
            </span>
          </>
        );
        return (
          <li key={r.key}>
            {post && onOpen ? (
              <button type="button" onClick={() => onOpen(post.id)} className={cn("flex min-h-14 w-full items-center gap-3 rounded-2xl px-2 py-1.5 text-left [@media(hover:hover)]:hover:bg-foreground/[0.05]", ring)}>
                {body}
              </button>
            ) : (
              <div className="flex min-h-14 items-center gap-3 px-2 py-1.5">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Where the views come from: platform, then its accounts, then an account's posts. Shares are of recorded views. */
export function Sources({ accounts, posts, now, onOpen }: { accounts: LiveAccount[]; posts: LivePost[]; now: number; onOpen: (id: string) => void }) {
  const { whole, list } = sourcesOf(accounts);
  const [open, setOpen] = useState<string | null>(null);
  const [acct, setAcct] = useState<string | null>(null);
  if (!list.length) return null;
  return (
    <section className={cn(CARD, "min-w-0")} aria-labelledby="live-sources">
      <h2 id="live-sources" className={H2}>
        Where your views come from
      </h2>
      <ul className="mt-2 divide-y divide-border/60">
        {list.map((s) => {
          const name = PLATFORM_META[s.platform].name;
          const has = s.views.n > 0;
          const isOpen = open === s.platform;
          return (
            <li key={s.platform}>
              <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : s.platform)} className={cn("grid min-h-14 w-full grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 rounded-xl py-2 text-left", ring)}>
                <PlatformOrb platform={s.platform} size={28} />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{name}</span>
                  <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-foreground/10" aria-hidden="true">
                    {has && <span className="block h-full rounded-full bg-lime transition-[width] duration-700 ease-out motion-reduce:transition-none" style={{ width: `${whole > 0 ? Math.max(1.5, (s.views.v / whole) * 100) : 0}%` }} />}
                  </span>
                </span>
                <span className="text-right">
                  {has ? (
                    <>
                      <span className="block text-sm font-semibold tabular">{s.views.v.toLocaleString("en-US")}</span>
                      <span className="block text-xs text-muted-foreground tabular">
                        {sharePct(s.views.v, whole)}
                        <span className="max-sm:sr-only"> of recorded views</span>
                      </span>
                    </>
                  ) : (
                    <StateWord state={sumState(s.views)} />
                  )}
                </span>
                <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none", isOpen && "rotate-180")} aria-hidden="true" />
              </button>
              {isOpen && (
                <ul className="mb-2 ml-2 border-l border-border/60 pl-3">
                  {s.accounts.map((a) => {
                    const mine = sortPosts(posts.filter((p) => p.accountId === a.id), "views").slice(0, 5);
                    const on = acct === a.id;
                    return (
                      <li key={a.id}>
                        <button type="button" aria-expanded={on} onClick={() => setAcct(on ? null : a.id)} className={cn("flex min-h-12 w-full items-center gap-3 rounded-xl py-1.5 text-left", ring)}>
                          <ProfileFace avatar={a.avatar} name={a.name} platform={a.platform} size={28} />
                          <span className="min-w-0 flex-1 truncate pl-1 text-sm">{a.name}</span>
                          {a.sums.views.n > 0 ? (
                            <span className="text-right text-sm tabular">
                              <span className="font-semibold">{a.sums.views.v.toLocaleString("en-US")}</span>
                              <span className="text-muted-foreground">
                                {" "}
                                · {sharePct(a.sums.views.v, s.views.v)}
                                <span className="max-sm:sr-only"> of {name}</span>
                              </span>
                            </span>
                          ) : (
                            <StateWord state={a.posts ? sumState(a.sums.views) : a.state === "ok" ? "na" : a.state} />
                          )}
                          <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none", on && "rotate-180")} aria-hidden="true" />
                        </button>
                        {on &&
                          (mine.length ? (
                            <ul className="mb-1">
                              {mine.map((p) => (
                                <PostRow key={p.id} post={p} account={a} now={now} onOpen={onOpen} />
                              ))}
                            </ul>
                          ) : (
                            <p className="pb-3 pl-1 text-[13px] text-muted-foreground">No published posts with numbers yet.</p>
                          ))}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      <InfoNote className="mt-1">
        Each share is that platform's part of the views Outlly has recorded for the profiles picked above. A view is a play the platform counted. It is not a unique person: one person can watch several times, and on more than one platform, so these never add up to an audience size.
      </InfoNote>
    </section>
  );
}

/** Overall: every picked profile together. Views lead; the rest are tiles; then where the views come from and what moves. */
export function Overall({ accounts, posts, reached, totals, first, now, cheer, onOpen }: { accounts: LiveAccount[]; posts: LivePost[]; reached: Reached[]; totals: Totals; first: Totals; now: number; cheer: string | null; onOpen: (id: string) => void }) {
  const views = sumAsNum(totals.sums.views);
  const session = sessionGain(first.sums.views, totals.sums.views);
  const followers = sumAsNum(totals.followers);
  const days = Math.max(0, ...accounts.map((a) => a.followersWas?.days ?? 0));
  const rate = engagementOf(totals.engaged);
  const moving = movingNow(posts);
  const one = accounts.length === 1 ? accounts[0].platform : null;
  return (
    <div className="grid gap-3 sm:gap-4 lg:grid-cols-3">
      <section className={cn(CARD, "min-w-0 lg:col-span-2")} aria-labelledby="live-views" data-live-hero="">
        <div className="flex items-center justify-between gap-3">
          <h2 id="live-views" className={LABEL}>
            Views
          </h2>
          {views.v !== null && views.s !== "ok" && <StateWord state={views.s} />}
        </div>
        <div className="mt-1 [container-type:inline-size]">
          <Figure num={views} metric="views" platform={one} className="display" fit={{ max: "6.5rem", min: "2.25rem" }} wordClass="display text-3xl" />
        </div>
        {views.v !== null && (
          <>
            <div className="mt-2 flex flex-col gap-0.5 text-sm">
              {session !== null && <Delta n={session} after="since you opened this page" className="font-medium" />}
              <span className="text-muted-foreground">{dayWords(totals.day.views, totals.before?.views ?? null)}</span>
              <span className="text-[13px] text-muted-foreground">
                {sumNote(totals.sums.views)}
                {totals.sums.views.at !== null && ` · newest read ${agoWords(totals.sums.views.at, now)}`}
              </span>
            </div>
            <MilestoneBar className="mt-4" p={progressOf("views", views.v)} cheer={cheer} />
          </>
        )}
      </section>

      <Tile
        label={followersLabel(accounts)}
        num={followers}
        metric="followers"
        platform={one}
        change={totals.followersWas !== null && days > 0 && followers.v !== null ? <Delta n={followers.v - totals.followersWas} after={`in ${days} ${days === 1 ? "day" : "days"}`} /> : null}
        note={totals.followers.n < totals.followers.of ? `From ${totals.followers.n} of ${totals.followers.of} profiles` : "Counted by each platform, about every 20 minutes while this page is open"}
        className="justify-center"
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:col-span-3 lg:grid-cols-4 2xl:grid-cols-7">
        {SUM_TILES.map((k: SumKey) => {
          const num = sumAsNum(totals.sums[k]);
          const was = sessionGain(first.sums[k], totals.sums[k]);
          const gain = GAIN_SET.has(k) ? totals.day[k as keyof Totals["day"]] : null;
          return (
            <Tile
              key={k}
              label={METRIC_LABEL[k]}
              num={num}
              metric={k}
              platform={one}
              change={was ? <Delta n={was} after="this session" /> : gain !== null ? <Delta n={gain} after="in 24 h" /> : null}
              note={k === "watchMin" ? "YouTube reports this a day or two late" : totals.sums[k].n < totals.sums[k].of ? sumNote(totals.sums[k]) : null}
            />
          );
        })}
        <div className={cn(CARD, "col-span-2 flex min-w-0 flex-col gap-1 sm:col-span-3 lg:col-span-2 2xl:col-span-1")} data-live-tile="engagement">
          <h3 className={LABEL}>Engagement rate</h3>
          {rate === null ? (
            <>
              <span className="text-base font-semibold text-muted-foreground">Not available</span>
              <span className="text-xs leading-snug text-muted-foreground">It needs views and at least one of likes, comments, shares or saves.</span>
            </>
          ) : (
            <>
              <span className="display tabular text-2xl sm:text-[2rem]">{rate.toLocaleString("en-US", { maximumFractionDigits: 2 })}%</span>
              <span className="text-xs leading-snug text-muted-foreground">Likes, comments, shares and saves over views, from posts that report views</span>
            </>
          )}
        </div>
      </div>

      <div className="min-w-0 lg:col-span-2">
        <Sources accounts={accounts} posts={posts} now={now} onOpen={onOpen} />
      </div>
      <div className="flex min-w-0 flex-col gap-3 sm:gap-4">
        <section className={cn(CARD, "min-w-0")} aria-labelledby="live-moving">
          <h2 id="live-moving" className={H2}>
            Moving now
          </h2>
          {moving.length ? (
            <ul className="-mx-2 mt-1">
              {moving.map((p) => (
                <PostRow key={p.id} post={p} account={accounts.find((a) => a.id === p.accountId)} now={now} onOpen={onOpen} />
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">No post gained views in the last 24 hours that a platform has reported yet.</p>
          )}
        </section>
        <section className={cn(CARD, "min-w-0")} aria-labelledby="live-reached">
          <h2 id="live-reached" className={cn(H2, "mb-1")}>
            Recent milestones
          </h2>
          <ReachedList reached={reached.slice(0, 5)} posts={posts} accounts={accounts} now={now} onOpen={onOpen} />
        </section>
      </div>
    </div>
  );
}
