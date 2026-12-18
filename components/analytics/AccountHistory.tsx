"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { ApiError, cachedApi } from "@/lib/client/api";
import { fmtHandle } from "@/lib/handle";
import { PLATFORM_META } from "@/lib/domain";
import { cn, compact } from "@/lib/utils";
import { FoldBody, FoldChevron, FoldTitle, useFold } from "./Fold";
import { historyFailure, historyUrl, shownAnswer, type HistoryAccount, type HistoryAnswer, type HistoryFailure, type MetricSum } from "@/lib/analytics/history-core";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const count = (n: number | null) => (n === null ? "–" : compact(n));
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Views({ m, of }: { m: MetricSum; of: number }) {
  if (m.value === null) return <span>views not reported</span>;
  return (
    <span>
      <span className="tabular font-semibold text-foreground">{compact(m.value)}</span> views
      {m.reported < of && <span> (from {m.reported} of {of} posts)</span>}
    </span>
  );
}

const UNAVAILABLE: Partial<Record<HistoryAccount["status"], string>> = {
  needs_reconnect: "needs you to sign in again before it shares these posts.",
  not_connected: "isn't connected any more.",
  not_configured: "isn't open on Outlly right now.",
  error: "didn't answer just now. Try again in a minute.",
};

export function AccountBlock({ a, days }: { a: HistoryAccount; days: number }) {
  const name = PLATFORM_META[a.platform].name;
  const own = a.posts - a.fromOutlly;
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <PlatformOrb platform={a.platform} size={24} />
        <span className="font-medium">{fmtHandle(a.username)}</span>
        <span className="sr-only">on {name}</span>
        {a.status === "ok" && own > 0 && (
          <span className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
            <span>{plural(own, "post", "posts")}</span>
            <Views m={a.totals.views} of={own} />
          </span>
        )}
      </div>
      {a.status !== "ok" ? (
        <p className="mt-2 text-sm text-muted-foreground">
          {name} {UNAVAILABLE[a.status] ?? UNAVAILABLE.error}{" "}
          {a.status === "needs_reconnect" && (
            <Link href="/accounts" className="inline-flex min-h-11 items-center font-semibold text-lime-ink underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              Reconnect
            </Link>
          )}
        </p>
      ) : a.sampled === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">{name} returned no posts for this account.</p>
      ) : a.posts === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">No posts in the last {days} days among the newest {plural(a.sampled, "post", "posts")} {name} returned.</p>
      ) : own === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">Every post here from the last {days} days went out through Outlly, so none are repeated in this list.</p>
      ) : (
        <ol className="mt-3 space-y-2" aria-label={`Top posts on ${fmtHandle(a.username)}`}>
          {a.top.map((p) => {
            const body = (
              <>
                <span className="relative h-12 w-12 shrink-0 overflow-hidden rounded-xl bg-secondary">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {p.thumb && <img src={p.thumb} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="h-full w-full object-cover" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-1 text-sm font-medium">{p.title}</span>
                  <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                    <span>{day(p.publishedAt)}</span>
                    <span>
                      <span className="tabular">{count(p.views)}</span> views
                    </span>
                    <span>
                      <span className="tabular">{count(p.likes)}</span> likes
                    </span>
                    <span>
                      <span className="tabular">{count(p.comments)}</span> comments
                    </span>
                  </span>
                </span>
                {p.url && <ExternalLink className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
              </>
            );
            const row = "flex min-h-11 items-center gap-3 rounded-xl p-1";
            return (
              <li key={p.id}>
                {p.url ? (
                  <a href={p.url} target="_blank" rel="noopener noreferrer" className={`${row} hover:bg-secondary/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`}>
                    {body}
                    <span className="sr-only"> (opens {name})</span>
                  </a>
                ) : (
                  <div className={row}>{body}</div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {a.status === "ok" && a.sampled > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          Live from {name}, sampled from the newest {plural(a.sampled, "post", "posts")} it returned.
          {a.fromOutlly > 0 && ` ${plural(a.fromOutlly, "post", "posts")} published through Outlly ${a.fromOutlly === 1 ? "is" : "are"} left out here, since Outlly already tracks ${a.fromOutlly === 1 ? "it" : "them"} in its own numbers.`}
          {a.partial && ` Earlier posts from these ${days} days may be missing.`}
        </p>
      )}
    </li>
  );
}

const FAILED: Record<HistoryFailure, string> = {
  changed: "Your profile or workspace changed since this page opened.",
  gone: "That account isn't one you can see here any more.",
  signed_out: "You were signed out. Refresh to sign in again.",
  error: "We couldn't load your recent posts.",
};

/**
 * Recent posts already on the connected Instagram and YouTube accounts, live from the platform and kept apart
 * from the numbers Outlly tracks. Asked for only when the section nears the screen, so opening Analytics does
 * not read every account. `scope` is the key the page was drawn with (the parent remounts this on a new one).
 */
// R1514: "Recent posts and reels" in the Content performance group, folding on its own.
export function AccountHistory({ scope, account = null, className }: { scope: string; account?: string | null; className?: string }) {
  const router = useRouter();
  const fold = useFold("content.recent");
  const box = useRef<HTMLElement>(null);
  const [seen, setSeen] = useState(false);
  const [got, setGot] = useState<{ url: string; data: HistoryAnswer } | null>(null);
  const [failed, setFailed] = useState<{ url: string; kind: HistoryFailure } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const want = historyUrl(scope, account);

  useEffect(() => {
    const el = box.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === "undefined") return setSeen(true);
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);

  useEffect(() => {
    if (!seen) return;
    // An answer that lands after the drill moved on (or after unmount) is dropped here; shownAnswer drops it again at render.
    let live = true;
    cachedApi<HistoryAnswer>(want).then(
      (data) => live && setGot({ url: want, data }),
      (e: unknown) => live && setFailed({ url: want, kind: historyFailure(e instanceof ApiError ? e.status : undefined) }),
    );
    return () => {
      live = false;
    };
  }, [seen, want, attempt]);

  const data = shownAnswer(want, scope, got);
  const fail = failed?.url === want && !data ? failed.kind : null;
  if (data && !data.accounts.length) return null;
  return (
    <section ref={box} aria-labelledby="acct-history" aria-busy={!data && !fail} className={cn("glass rounded-[24px] p-5 sm:p-6", className ?? "mt-3")}>
      <div className="group relative flex min-h-11 items-start gap-3">
        <div className="min-w-0 flex-1">
          <FoldTitle fold={fold} as="h3" id="acct-history" className="text-base font-semibold sm:text-lg">
            Recent posts on your accounts
          </FoldTitle>
          {data && <p className="mt-0.5 text-sm text-muted-foreground">Last {data.days} days, live from each platform</p>}
        </div>
        <FoldChevron open={fold.open} />
      </div>
      {/* A failure to load is said whatever the section's state. */}
      {fail && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted-foreground" role="alert">{FAILED[fail]}</p>
          {fail === "changed" || fail === "signed_out" ? (
            <Button type="button" variant="outline" onClick={() => router.refresh()}>Refresh</Button>
          ) : fail === "error" ? (
            <Button type="button" variant="outline" onClick={() => (setFailed(null), setAttempt((n) => n + 1))}>Try again</Button>
          ) : null}
        </div>
      )}
      <FoldBody fold={fold}>
      <div className="pt-4">
      {fail ? null : !data ? (
        <div className="space-y-2" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-12 animate-pulse rounded-xl bg-secondary/60 motion-reduce:animate-none" />
          ))}
        </div>
      ) : (
        <>
          <ul className="divide-y divide-border/60">
            {data.accounts.map((a) => (
              <AccountBlock key={a.accountId} a={a} days={data.days} />
            ))}
          </ul>
          {data.skipped > 0 && <p className="mt-3 text-sm text-muted-foreground">{plural(data.skipped, "more account is", "more accounts are")} not shown.</p>}
        </>
      )}
      </div>
      </FoldBody>
    </section>
  );
}
