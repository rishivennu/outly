"use client";
import { ChevronRight } from "lucide-react";
import { ProfileFace } from "@/components/accounts/ProfileFace";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { reconnectHref } from "@/lib/accounts-bar-core";
import { PLATFORM_META } from "@/lib/domain";
import { sharePct, sumState, type LiveState } from "@/lib/live-counts/core";
import { totalsOf, type LiveAccount } from "@/lib/live-counts/types";
import { agoWords, dayWords, followersLabel, liveHref, sourcesOf, sumAsNum, sumNote } from "@/lib/live-counts/view-core";
import { cn } from "@/lib/utils";
import { CARD, Figure, LABEL, ring, StateWord } from "./parts";

/**
 * By platform: one card per platform that has a profile picked, biggest first. Each lists its accounts; an account
 * opens its own posts (the page's profile pick becomes that account and the list below is its content).
 */
export function Platforms({ accounts, now, onAccount }: { accounts: LiveAccount[]; now: number; onAccount: (id: string) => void }) {
  const { whole, list } = sourcesOf(accounts);
  return (
    <div className="grid gap-3 sm:gap-4 md:grid-cols-2 2xl:grid-cols-3">
      {list.map((s) => {
        const t = totalsOf(s.accounts);
        const name = PLATFORM_META[s.platform].name;
        const views = sumAsNum(t.sums.views);
        const followers = sumAsNum(t.followers);
        return (
          <section key={s.platform} className={cn(CARD, "flex min-w-0 flex-col")} aria-labelledby={`live-p-${s.platform}`} data-live-platform={s.platform}>
            <div className="flex items-center gap-3">
              <PlatformOrb platform={s.platform} size={36} />
              <div className="min-w-0 flex-1">
                <h2 id={`live-p-${s.platform}`} className="truncate text-base font-semibold">
                  {name}
                </h2>
                <p className="truncate text-xs text-muted-foreground">
                  {s.accounts.length} {s.accounts.length === 1 ? "profile" : "profiles"} · {t.posts.toLocaleString("en-US")} {t.posts === 1 ? "post" : "posts"}
                  {t.readAt !== null && ` · synced ${agoWords(t.readAt, now)}`}
                </p>
              </div>
              {views.v !== null && whole > 0 && <span className="shrink-0 rounded-full bg-lime/15 px-2.5 py-1 text-xs font-semibold text-lime-ink tabular">{sharePct(t.sums.views.v, whole)}</span>}
            </div>
            <p className={cn(LABEL, "mt-4")}>Views</p>
            <div className="[container-type:inline-size]">
              <Figure num={views} metric="views" platform={s.platform} className="display" fit={{ max: "3.25rem", min: "1.75rem" }} wordClass="display text-2xl" />
            </div>
            {views.v !== null && (
              <p className="mt-1 text-[13px] text-muted-foreground">
                {dayWords(t.day.views, t.before?.views ?? null)}. {sumNote(t.sums.views)}.
              </p>
            )}
            <dl className="mt-4 grid grid-cols-1 gap-2 text-sm min-[360px]:grid-cols-3">
              {(
                [
                  [followersLabel(s.accounts), followers, "followers"],
                  ["Likes", sumAsNum(t.sums.likes), "likes"],
                  ["Comments", sumAsNum(t.sums.comments), "comments"],
                ] as const
              ).map(([label, num, key]) => (
                <div key={key} className="flex min-w-0 items-center justify-between gap-3 rounded-2xl bg-secondary/40 px-3 py-2 hairline min-[360px]:block">
                  <dt className="shrink-0 text-xs text-muted-foreground min-[360px]:truncate">{label}</dt>
                  <dd className="min-w-0 flex-1 text-right [container-type:inline-size] min-[360px]:mt-0.5 min-[360px]:text-left">
                    <Figure num={num} metric={key} platform={s.platform} className="font-semibold" fit={{ max: "1.125rem", min: "0.8125rem" }} wordClass="text-[13px]" why={false} />
                  </dd>
                </div>
              ))}
            </dl>
            <ul className="-mx-2 mt-3 border-t border-border/60 pt-2">
              {s.accounts.map((a) => {
                const v = a.sums.views;
                // The account's own state is said under its name; the word on the right is about its views, and is not said twice.
                const quiet = a.state === "ok" || a.state === "na";
                const word: LiveState = a.posts ? sumState(v) : "na";
                return (
                  <li key={a.id} className="flex flex-wrap items-center justify-end gap-x-1">
                    <button type="button" onClick={() => onAccount(a.id)} className={cn("flex min-h-12 min-w-0 flex-[1_1_13rem] items-center gap-3 rounded-xl px-2 py-1.5 text-left [@media(hover:hover)]:hover:bg-foreground/[0.05]", ring)}>
                      <ProfileFace avatar={a.avatar} name={a.name} platform={a.platform} size={32} />
                      <span className="min-w-0 flex-1 pl-1">
                        <span className="block truncate text-sm font-medium">{a.name}</span>
                        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                          {!quiet && <StateWord state={a.state} className="shrink-0" />}
                          <span className="min-w-0 truncate">
                            {a.posts} {a.posts === 1 ? "post" : "posts"}
                            {a.readAt !== null && ` · synced ${agoWords(a.readAt, now)}`}
                          </span>
                        </span>
                      </span>
                      {a.state === "reconnect" ? null : v.n > 0 ? <span className="text-sm font-semibold tabular">{v.v.toLocaleString("en-US")}</span> : quiet || word !== a.state ? <StateWord state={word} /> : null}
                      <span className="sr-only">, show its posts</span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    </button>
                    {a.state === "reconnect" && (
                      <a href={reconnectHref(a.platform, liveHref("platform", null), a.id)} className={cn("inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-[13px] font-semibold text-warning-ink underline underline-offset-4", ring)}>
                        Reconnect<span className="sr-only"> {a.name}</span>
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
