import "server-only";
import type { SocialAccount } from "@prisma/client";
import { db } from "../db";
import { isPlatform } from "../domain";
import { forgetHome } from "../home-cache";
import { liveAccount } from "../live/account";
import { publisherForAccount } from "./registry";
import { asPublisherError } from "./types";

/**
 * R1573: Instagram, Facebook and Threads give out picture links on Meta's CDN that are signed to stop working after a
 * few days (`oe`, a hex Unix time). Outlly stored the link once, at connect, so a few days later every Meta picture on
 * the Accounts page was a broken image. The housekeeping sweep now reads a new link for each connected account whose
 * stored one has expired or will within AVATAR_AHEAD_MS.
 */
export const AVATAR_PLATFORMS = ["instagram", "facebook", "threads"] as const;
/** Read a new link this long before the stored one stops working. */
export const AVATAR_AHEAD_MS = 2 * 86_400_000;
/** At most one try per account an hour, whatever the answer, so a link that is always short-lived cannot loop. */
export const AVATAR_RETRY_MS = 3_600_000;
const LIMIT = 10;
const BUDGET_MS = 10_000;

/** The expiry Meta signs into a CDN link, or null when the link carries none. */
export function metaUrlExpiry(url: string | null | undefined): Date | null {
  if (!url) return null;
  let oe: string | null;
  try {
    oe = new URL(url).searchParams.get("oe");
  } catch {
    return null;
  }
  if (!oe || !/^[0-9a-f]{1,12}$/i.test(oe)) return null;
  const s = parseInt(oe, 16);
  return s > 0 ? new Date(s * 1000) : null;
}

/** True when the stored link has expired or will within `aheadMs`. A link without an expiry is never due. */
export function avatarDue(url: string | null | undefined, now: Date, aheadMs = AVATAR_AHEAD_MS): boolean {
  const exp = metaUrlExpiry(url);
  return !!exp && exp.getTime() - now.getTime() < aheadMs;
}

const g = globalThis as unknown as { __avatarTried?: Map<string, number> };
const tried: Map<string, number> = (g.__avatarTried ??= new Map());
/** Tests only: forget when each account was last tried. */
export const __forgetAvatarTries = () => tried.clear();

/** Linked avatars are read this many at a time, by id, so a sweep never holds the whole table. */
const SCAN_PAGE = 1000;

export type AvatarSweep = { due: number; updated: number; cleared: number; failed: number };
type Outcome = "updated" | "cleared" | "failed";

export async function refreshAvatars(now = new Date(), opts: { limit?: number; budgetMs?: number } = {}): Promise<AvatarSweep> {
  const started = Date.now();
  const t = now.getTime();
  for (const [id, at] of tried) if (t - at >= AVATAR_RETRY_MS) tried.delete(id);
  // R1575: read in pages by id (every account is still looked at, never all of them at once); only due ones are kept.
  const links: { id: string; avatar: string | null }[] = [];
  for (let after: string | null = null; ; ) {
    const page: { id: string; avatar: string | null }[] = await db.socialAccount.findMany({
      where: { platform: { in: [...AVATAR_PLATFORMS] }, status: "connected", avatar: { contains: "oe=" }, ...(after ? { id: { gt: after } } : {}) },
      select: { id: true, avatar: true },
      orderBy: { id: "asc" },
      take: SCAN_PAGE,
    });
    for (const a of page) if (avatarDue(a.avatar, now) && !tried.has(a.id)) links.push(a);
    if (page.length < SCAN_PAGE) break;
    after = page[page.length - 1]!.id;
  }
  const due = links
    .sort((a, b) => metaUrlExpiry(a.avatar)!.getTime() - metaUrlExpiry(b.avatar)!.getTime());
  const out: AvatarSweep = { due: due.length, updated: 0, cleared: 0, failed: 0 };
  const pick = due.slice(0, opts.limit ?? LIMIT).map((a) => a.id);
  if (!pick.length) return out;
  const rows = await db.socialAccount.findMany({ where: { id: { in: pick } } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of pick) {
    if (Date.now() - started > (opts.budgetMs ?? BUDGET_MS)) break;
    const a = byId.get(id);
    if (!a) continue;
    tried.set(id, t);
    out[await refreshOne(a, now)]++;
  }
  return out;
}

async function refreshOne(a: SocialAccount, now: Date): Promise<Outcome> {
  // Only the link that was read is replaced: a reconnect meanwhile wrote a newer one, and that one stays.
  const same = { id: a.id, avatar: a.avatar };
  try {
    if (!isPlatform(a.platform)) return "failed";
    const publisher = publisherForAccount(a.platform, a);
    if (!publisher.profile) return "failed";
    const { avatar } = await publisher.profile(await liveAccount(a));
    await db.socialAccount.updateMany({ where: same, data: { avatar } });
    forgetHome(a.userId);
    return avatar ? "updated" : "cleared";
  } catch (e) {
    const pe = asPublisherError(e);
    const expired = (metaUrlExpiry(a.avatar)?.getTime() ?? 0) <= now.getTime();
    // A firm no (signed out, no permission, the Page is gone) on a link that is already dead: the initial shows instead
    // of a broken picture until the next connect stores a new one. Anything else is tried again in an hour.
    if (expired && !pe.retryable && pe.code !== "UNKNOWN" && pe.code !== "NETWORK") {
      await db.socialAccount.updateMany({ where: same, data: { avatar: null } }).catch(() => {});
      forgetHome(a.userId);
      return "cleared";
    }
    console.warn("[avatars]", a.platform, pe.code, (pe.technical ?? pe.message).slice(0, 200));
    return "failed";
  }
}
