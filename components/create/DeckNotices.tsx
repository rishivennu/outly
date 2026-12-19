"use client";
import { Check, History, Link2, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { fmtHandle } from "@/lib/handle";
import { PLATFORM_META, PLATFORMS, type Platform } from "@/lib/domain";
import { accountHold, type DestAccount } from "./publish";

/** R1533: one account that can't post until it is reconnected, with the reason in the creator's words. */
export type FixAccount = { platform: Platform; id: string; name: string; reason: string; on: boolean };

/** R1533: one destination of the creator's last post (the server sends these for a new post only). */
export type LastPick = { platform: string; accountId: string };

/** R1533: the accounts a post goes to, per platform. */
export type AccountPlan = Partial<Record<Platform, string[]>>;

/** Pure. An account's name as the creator knows it: the handle, else the display name, else the platform. */
export function accountName(a: Pick<DestAccount, "platform" | "username" | "displayName">): string {
  return fmtHandle(a.username) || a.displayName || PLATFORM_META[a.platform as Platform]?.name || a.platform;
}

/**
 * Pure. R1533: every account here that needs a reconnect before it can post (the same rule Launch holds a send on),
 * so Everywhere says so at the top instead of in a row at the bottom. The ones this post is going to come first.
 */
export function reconnectList(pool: readonly DestAccount[], live: readonly Platform[], on: readonly Platform[]): FixAccount[] {
  const seen = new Set<string>();
  const out: FixAccount[] = [];
  for (const a of pool) {
    const pl = a.platform as Platform;
    if (seen.has(a.id) || !live.includes(pl)) continue;
    seen.add(a.id);
    const hold = accountHold(pl, a, { live });
    if (hold?.fix !== "reconnect") continue;
    out.push({ platform: pl, id: a.id, name: accountName(a), reason: hold.reason, on: on.includes(pl) });
  }
  return out.sort((x, y) => Number(y.on) - Number(x.on) || PLATFORMS.indexOf(x.platform) - PLATFORMS.indexOf(y.platform));
}

/**
 * Pure. R1533: the last post's accounts that can still be picked here (connected, on a platform Outlly posts to),
 * grouped by platform in the usual platform order. Empty when none is left.
 */
export function lastUsedPlan(last: readonly LastPick[], pool: readonly DestAccount[], live: readonly Platform[]): AccountPlan {
  const out: AccountPlan = {};
  for (const pl of PLATFORMS) {
    if (!live.includes(pl)) continue;
    const ids = [...new Set(last.filter((t) => t.platform === pl).map((t) => t.accountId))].filter((id) => pool.some((a) => a.id === id && a.platform === pl && a.status === "connected"));
    if (ids.length) out[pl] = ids;
  }
  return out;
}

/** Pure. R1533: the post already goes to exactly these accounts, so there is nothing to ask. */
export function samePlan(a: AccountPlan, b: AccountPlan): boolean {
  const keys = (x: AccountPlan) => PLATFORMS.filter((pl) => (x[pl]?.length ?? 0) > 0);
  const ka = keys(a);
  const kb = keys(b);
  if (ka.join() !== kb.join()) return false;
  return ka.every((pl) => [...a[pl]!].sort().join() === [...b[pl]!].sort().join());
}

/** R1533: accounts that need a reconnect, said at the top of Everywhere with a Reconnect button each. */
export function ReconnectNotice({ list, online, onConnect }: { list: readonly FixAccount[]; online: boolean; onConnect: (p: Platform) => void }) {
  if (!list.length) return null;
  const n = list.length;
  const onPost = list.filter((a) => a.on).length;
  return (
    <section aria-labelledby="deck-fix-h" data-testid="deck-reconnect" className="glass bento-card shadow-[inset_0_0_0_1.5px_hsl(var(--warning)/0.45)]">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-warning/15 text-warning-ink" aria-hidden="true">
          <Unplug className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 id="deck-fix-h" className="bento-title">
            {n === 1 ? "One account needs you to reconnect it" : `${n} accounts need you to reconnect them`}
          </h3>
          <p className="mt-0.5 text-pretty text-[13px] leading-snug text-muted-foreground">
            {onPost > 0 ? "This post can't go there until you do." : "Outlly can't post there until you do."} It takes a few seconds, and your draft stays as it is.
          </p>
        </div>
      </div>
      <ul className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-2">
        {list.map((a) => {
          const site = PLATFORM_META[a.platform].name;
          return (
            <li key={a.id} data-testid="deck-reconnect-row" data-platform={a.platform} className="flex min-w-0 items-center gap-3 rounded-2xl bg-secondary/30 py-2 pl-3 pr-2 hairline">
              <PlatformOrb platform={a.platform} size={32} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">
                  {a.name}
                  {a.name !== site && <span className="font-normal text-muted-foreground"> · {site}</span>}
                </span>
                <span className="block text-[13px] leading-snug text-warning-ink">{a.reason}</span>
              </span>
              <Button size="sm" variant="primary" className="min-h-11 shrink-0 rounded-full px-3.5" onClick={() => onConnect(a.platform)} disabled={!online} title={online ? undefined : "Reconnecting needs a connection."}>
                <Link2 className="h-4 w-4" aria-hidden="true" /> Reconnect <span className="sr-only">{a.name} on {site}</span>
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** R1533: a new post offers the accounts the last one went to, before the creator picks them again by hand. */
export function LastUsedPrompt({ plan, pool, onUse, onPick }: { plan: AccountPlan; pool: readonly DestAccount[]; onUse: () => void; onPick: () => void }) {
  const picks = PLATFORMS.flatMap((pl) => (plan[pl] ?? []).flatMap((id) => pool.filter((a) => a.id === id && a.platform === pl)));
  if (!picks.length) return null;
  return (
    <section aria-labelledby="deck-last-h" data-testid="deck-last-used" className="glass bento-card">
      <div className="flex items-start gap-3">
        <span className="lime-bg grid h-10 w-10 shrink-0 place-items-center rounded-full" aria-hidden="true">
          <History className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 id="deck-last-h" className="bento-title">
            Post to the same {picks.length === 1 ? "account" : "accounts"} as last time?
          </h3>
          <p className="mt-0.5 text-pretty text-[13px] leading-snug text-muted-foreground">
            Your last post went to {picks.length === 1 ? "this one" : `these ${picks.length}`}. Use {picks.length === 1 ? "it" : "them"} again, or pick others.
          </p>
        </div>
      </div>
      <ul aria-label="Accounts from your last post" className="mt-3 flex flex-wrap gap-1.5">
        {picks.map((a) => {
          const name = accountName(a);
          return (
            <li key={a.id} className="flex min-h-9 min-w-0 max-w-full items-center gap-2 rounded-full bg-secondary/50 py-1 pl-1 pr-3 text-[13px] font-medium hairline">
              <span className="relative shrink-0">
                <AccountAvatar src={a.avatar} name={a.displayName || name} className="h-7 w-7" />
                <PlatformOrb platform={a.platform as Platform} size={14} className="absolute -bottom-0.5 -right-0.5" />
              </span>
              <span className="min-w-0 truncate">{name}</span>
              <span className="sr-only"> on {PLATFORM_META[a.platform as Platform]?.name}</span>
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="lime" size="sm" className="min-h-11 rounded-full px-4" onClick={onUse}>
          <Check className="h-4 w-4" aria-hidden="true" /> Use these
        </Button>
        <Button variant="subtle" size="sm" className="min-h-11 rounded-full px-4" onClick={onPick}>
          Pick others
        </Button>
      </div>
    </section>
  );
}
