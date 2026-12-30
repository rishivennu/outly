"use client";
import { fmtHandle } from "@/lib/handle";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HoverLink as Link } from "@/components/shell/HoverLink";
import { CircleAlert, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { api } from "@/lib/client/api";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { useLivePlatforms } from "@/components/shell/LivePlatforms";
import { useUserKey } from "@/components/shell/UserContext";
import { cn } from "@/lib/utils";
import type { AccountCard, AccountsAnswer } from "@/lib/analytics/cards";
import { loadGsap, type GsapApi } from "@/lib/motion/gsap-lazy";
import { MOTION_OK } from "@/lib/motion/prefs";
import { LiveCard } from "./LiveCard";
import { LivePill } from "./LivePill";
import { splitTiles } from "./live-cards";

/**
 * R1556: the last answer, kept in this tab's memory per account (never in storage) for LIVE_KEEP_MS. Coming back to
 * Analytics paints those cards at once while the page asks again (a platform that has not been asked for a while
 * can take 3 to 4 s to answer); the new answer replaces them. A reload starts empty.
 */
export const LIVE_KEEP_MS = 10 * 60_000;
const kept = new Map<string, { at: number; r: AccountsAnswer }>();
export function keptAnswer(key: string | null, now = Date.now()) {
  const k = key ? kept.get(key) : undefined;
  return k && now - k.at < LIVE_KEEP_MS ? k.r : null;
}
export function keepAnswer(key: string | null, r: AccountsAnswer, now = Date.now()) {
  if (!key) return;
  kept.set(key, { at: now, r });
  if (kept.size > 8) kept.delete(kept.keys().next().value as string);
}

const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * R1403: the cards, then the pills, rise in once per page view, the first time they scroll into sight (not tied to the scroll position). A grid
 * already on screen when the page mounts is left as it is, so nothing that was painted blinks out. GSAP is loaded on
 * demand (the studio keeps it out of the first load); reduced motion gets no hold and no movement.
 */
function useEntrance(grid: HTMLDivElement | null) {
  const done = useRef(false);
  useEffect(() => {
    if (!grid || done.current || typeof IntersectionObserver === "undefined" || !matchMedia(MOTION_OK).matches) return;
    if (grid.getBoundingClientRect().top < window.innerHeight) { done.current = true; return; }
    grid.dataset.lvHold = "";
    void loadGsap().catch(() => {});
    let mm: ReturnType<GsapApi["matchMedia"]> | null = null, gone = false, safety = 0;
    const show = () => { delete grid.dataset.lvHold; };
    const io = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return;
      io.disconnect();
      done.current = true;
      safety = window.setTimeout(show, 1200);
      void loadGsap()
        .then((gsap) => {
          if (gone) return;
          window.clearTimeout(safety);
          const items = Array.from(grid.querySelectorAll<HTMLElement>(":scope > ul > li"));
          mm = gsap.matchMedia();
          mm.add(MOTION_OK, () => {
            gsap.fromTo(items, { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.42, ease: "expo.out", stagger: Math.min(0.04, 0.18 / Math.max(1, items.length - 1)), clearProps: "opacity,transform" });
          });
          show();
        })
        .catch(show);
    }, { rootMargin: "0px 0px -8% 0px" });
    io.observe(grid);
    return () => { gone = true; io.disconnect(); window.clearTimeout(safety); mm?.revert(); show(); };
  }, [grid]);
}

/**
 * "Live from your accounts" (1140; R1403 the uniform grid): one card per ACCOUNT, so a second Instagram profile is
 * never hidden behind the first. Every account is one LiveCard, one grid cell of one size (lv-grid in globals.css):
 * 1 to 4 equal columns by the section's width, an odd last row left short. Platforms with nothing linked are slim
 * pills in their own list under the grid (lv-pills: 1, 2 or 3 columns), so an empty card never sits beside real ones.
 * With profiles picked above (R1624: `picked`, one or several), only their cards show, one cell each.
 */
export function LiveStrip({ connected, picked, inGroup = false }: { connected: Partial<Record<Platform, boolean>>; picked?: readonly { id: string; platform: Platform }[]; inGroup?: boolean }) {
  const who = useUserKey();
  const [cards, setCards] = useState<AccountCard[] | null>(() => keptAnswer(who)?.accounts ?? null);
  const [slots, setSlots] = useState<AccountsAnswer["slots"]>(() => keptAnswer(who)?.slots ?? []);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [grid, setGrid] = useState<HTMLDivElement | null>(null);
  const live = useLivePlatforms();
  useEntrance(grid);

  const loadAll = useCallback(async () => {
    setFailed(false);
    try {
      const r = await api<AccountsAnswer>("/api/analytics/accounts");
      keepAnswer(who, r);
      setCards(r.accounts);
      setSlots(r.slots);
    } catch {
      // A kept copy stays on screen; with nothing to show, say it failed.
      if (keptAnswer(who)) return;
      setCards([]);
      setFailed(true);
    }
  }, [who]);
  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  /** Refresh one account from its platform, not the whole page. */
  const refresh = useCallback(async (id: string) => {
    setBusy(id);
    try {
      const r = await api<{ accounts: AccountCard[] }>(`/api/analytics/accounts?account=${encodeURIComponent(id)}&fresh=1`);
      const one = r.accounts[0];
      if (one) setCards((xs) => (xs ?? []).map((c) => (c.accountId === one.accountId ? one : c)));
      const k = keptAnswer(who);
      if (one && k) keepAnswer(who, { ...k, accounts: k.accounts.map((c) => (c.accountId === one.accountId ? one : c)) });
    } catch {
      /* the card keeps the numbers it had; the error is on the platform's side */
    } finally {
      setBusy(null);
    }
  }, [who]);

  /* Order from what is connected, never from what has loaded, so no card jumps when the numbers land. */
  const { on, off } = useMemo(() => splitTiles({ cards, slots, live, connected, picked }), [cards, slots, live, connected, picked]);
  const anyConnected = Object.values(connected).some(Boolean);
  if (!on.length && !off.length && !failed) return picked?.length ? <p className={cn("text-sm text-muted-foreground", !inGroup && "mt-6")}>No live numbers for {picked.length === 1 ? "this profile" : "these profiles"} yet.</p> : null;

  const loading = cards === null;
  const nudge = !failed && !on.length && !anyConnected;
  const one = picked?.length === 1 && on.length === 1 && on[0].card ? on[0].card : null;
  const desc = failed || nudge
    ? null
    : one
      ? `Showing ${fmtHandle(one.username)} only. Pick All above for every profile.`
      : picked?.length
        ? `Showing ${picked.length} profiles. Pick All above for every one.`
      : "Followers and views straight from each platform. Open an account for its full dashboard.";
  return (
    <section aria-labelledby="live-strip" className={cn("ai-type lv-wrap", !inGroup && "mb-6 mt-8")}>
      {/* R1514: inside the Analytics "Platform insights" group the group heading names it, so only the line under it stays. */}
      {inGroup ? (
        <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
          {on.some((t) => t.card) && <span className="live-dot shrink-0" aria-hidden="true" />}
          <h3 id="live-strip" className="sr-only">{nudge ? "Connect your accounts" : "Your accounts right now"}</h3>
          {desc && <p className="min-w-0 leading-relaxed">{desc}</p>}
        </div>
      ) : (
      <div className="min-w-0 max-w-2xl">
        <p className="ai-kicker flex items-center gap-2 text-sm font-semibold">
          {on.some((t) => t.card) && <span className="live-dot" aria-hidden="true" />}
          Live from your accounts
        </p>
        <h2 id="live-strip" className="mt-1 text-[clamp(1.4rem,2.2vw,1.75rem)] font-semibold leading-tight tracking-tight">
          {nudge ? "Connect your accounts" : "Your accounts right now"}
        </h2>
        {desc && <p className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{desc}</p>}
      </div>
      )}
      {failed ? (
        <div className="glass mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[24px] p-5 text-sm text-muted-foreground">
          <span className="flex items-center gap-2">
            <CircleAlert className="h-4 w-4 shrink-0" aria-hidden="true" /> Couldn&apos;t load your accounts right now.
          </span>
          <button type="button" onClick={() => void loadAll()} className={cn("inline-flex h-9 touch:h-11 items-center rounded-full px-3 font-medium text-foreground hairline hover:bg-secondary/70", ring)}>
            Try again
          </button>
        </div>
      ) : (
        <>
          {nudge && <ConnectNudge platforms={off.map((t) => t.platform)} />}
          <div ref={setGrid} className="lv-stage">
            {!!on.length && (
              <ul aria-label="Your accounts" className={cn("lv-grid", inGroup ? "mt-3" : "mt-5")}>
                {on.map((t) => (
                  <li key={t.key}>
                    <LiveCard t={t} busy={busy === t.card?.accountId} onRefresh={refresh} />
                  </li>
                ))}
              </ul>
            )}
            {!!off.length && (
              <ul aria-label="Not connected yet" className={cn("lv-pills", on.length || nudge ? "mt-3" : "mt-5")}>
                {off.map((t) => (
                  <li key={t.key}>
                    <LivePill t={t} loading={loading} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** Nothing connected: one clear ask instead of a row of identical empty cards. */
function ConnectNudge({ platforms }: { platforms: Platform[] }) {
  const names = platforms.map((p) => PLATFORM_META[p].name);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0];
  return (
    <div className="glass mt-5 flex flex-col gap-5 rounded-[24px] p-5 sm:flex-row sm:items-center sm:p-6">
      <span className="flex shrink-0 -space-x-2" aria-hidden="true">
        {platforms.map((p) => (
          <PlatformOrb key={p} platform={p} size={40} ring />
        ))}
      </span>
      <p className="min-w-0 flex-1 text-[15px] leading-relaxed text-muted-foreground">
        <span className="block font-semibold text-foreground">See live followers and views here.</span>
        Link {list} and their own numbers show up next to what you publish through Outlly.
      </p>
      <Button asChild variant="lime" size="lg" className="shrink-0">
        <Link href="/accounts">
          <Link2 className="h-5 w-5" aria-hidden="true" /> Connect accounts
        </Link>
      </Button>
    </div>
  );
}
