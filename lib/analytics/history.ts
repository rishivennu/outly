import "server-only";
import { createHash } from "node:crypto";
import { db } from "../db";
import { HttpError } from "../http";
import type { SessionUser } from "../auth";
import { platformDashboard, type PlatformDashboard } from "../live";
import { DEFAULT_RANGE_DAYS } from "../live/ranges";
import { entitlements } from "../billing/entitlements";
import { analyticsWindow } from "../billing/plan-rules";
import { analyticsScope, listProfiles } from "../profiles";
import { ALL_PROFILES, readPick } from "../accounts-bar-core";
import { buildAccountHistory, HISTORY_MAX_ACCOUNTS, historyDays, isHistoryPlatform, type HistoryAnswer, type HistoryPlatform } from "./history-core";

/**
 * Which accounts the section covers for this request: the workspace owner and the analytics scope (member scope,
 * then the profile picked on Home). Opaque, so no ids reach the page.
 */
export function historyScopeKey(ownerId: string, ids: readonly string[] | null) {
  return createHash("sha256").update(`${ownerId}|${ids ? [...ids].sort().join(",") : "*"}`).digest("base64url").slice(0, 16);
}

type Read = (ownerId: string, platform: HistoryPlatform, opts: { accountId: string; days: number }) => Promise<PlatformDashboard>;

/**
 * The connected Instagram and YouTube accounts this person may see (those in `account` when it is given: one id,
 * several with commas, or "all" for every one whatever is picked on Home, R1624), each with its
 * recent posts from the same cached live dashboard the rest of Analytics reads. Nothing is written and no new
 * platform scope is used. An `account` outside this person's accounts is a 404, the same as one that never existed.
 */
export async function accountHistory(user: Pick<SessionUser, "id" | "scope">, account: string | null, opts: { read?: Read; now?: number; scope?: string | null } = {}): Promise<HistoryAnswer> {
  const read: Read = opts.read ?? ((owner, platform, o) => platformDashboard(owner, platform, o));
  const now = opts.now ?? Date.now();
  const profiles = await listProfiles(user.id, user.scope);
  const inScope = await analyticsScope(user, null);
  const scope = historyScopeKey(user.id, inScope);
  // The page was drawn for another pick, workspace or person (changed in another tab): refuse rather than answer for this one.
  if (opts.scope && opts.scope !== scope) throw new HttpError(409, "Your view changed since this page opened. Refresh to see it.", "SCOPE_CHANGED");
  const every = account === ALL_PROFILES;
  const asked = account && !every ? readPick(account) : [];
  if (account && !every && (!asked.length || asked.some((id) => !profiles.some((p) => p.id === id)))) throw new HttpError(404, "We couldn't find that account.");
  const ids = every ? user.scope : asked.length ? asked : inScope;
  const wanted = profiles.filter((p) => (!ids || ids.includes(p.id)) && !p.mock && isHistoryPlatform(p.platform));
  const picked = wanted.slice(0, HISTORY_MAX_ACCOUNTS);
  const { maxDays } = analyticsWindow(await entitlements(user.id), DEFAULT_RANGE_DAYS);
  const days = historyDays(maxDays);
  const dashes = await Promise.all(picked.map((p) => read(user.id, p.platform as HistoryPlatform, { accountId: p.id, days }).catch(() => null)));
  const externalIds = [...new Set(dashes.flatMap((d) => (d?.status === "ok" ? d.posts.map((x) => x.id) : [])))];
  const targets = externalIds.length
    ? await db.postTarget.findMany({
        where: { socialAccountId: { in: picked.map((p) => p.id) }, platformStatus: "published", practice: false, platformPostId: { in: externalIds } },
        select: { socialAccountId: true, platformPostId: true },
      })
    : [];
  const accounts = picked.map((p, i) => {
    const published = new Set(targets.filter((t) => t.socialAccountId === p.id && t.platformPostId).map((t) => t.platformPostId as string));
    return buildAccountHistory({ account: { id: p.id, platform: p.platform as HistoryPlatform, username: p.username }, dash: dashes[i], published, days, now });
  });
  return { scope, days, maxDays, accounts, skipped: wanted.length - picked.length, fetchedAt: new Date(now).toISOString() };
}
