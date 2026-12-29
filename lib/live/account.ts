import "server-only";
import type { SocialAccount } from "@prisma/client";
import { db } from "../db";
import { viewingNow } from "../view-as-guard";
import { decrypt, encrypt } from "../crypto";
import { isPlatform } from "../domain";
import { publisherForAccount } from "../social/registry";
import { asPublisherError, PublisherError, type AccountContext } from "../social/types";
import type { DisconnectCause } from "../webhooks";

/** Refresh when the access token has less than this left. */
export const REFRESH_AHEAD_MS = 5 * 60_000;
/**
 * R1426: Bluesky's access token lives about 2 hours and refreshing it rotates the refresh token, so a publisher
 * can't refresh mid-call. One job holds it longest on a 4 photo post (4 uploads of up to a minute, then the post);
 * a video holds it only for a moment (its upload uses a 30 minute service token, each status poll is its own job).
 * Refreshing 30 minutes ahead leaves far more room than that.
 */
export const BLUESKY_REFRESH_AHEAD_MS = 30 * 60_000;
const aheadFor = (a: Pick<SocialAccount, "platform">, ms: number) => (a.platform === "bluesky" ? Math.max(ms, BLUESKY_REFRESH_AHEAD_MS) : ms);

const g = globalThis as unknown as { __refreshing?: Map<string, Promise<SocialAccount>> };
const inflight: Map<string, Promise<SocialAccount>> = (g.__refreshing ??= new Map());

const expiresWithin = (a: Pick<SocialAccount, "tokenExpiresAt">, ms: number) => !!a.tokenExpiresAt && a.tokenExpiresAt.getTime() - Date.now() < ms;

/**
 * The one place an account's token is refreshed (1027). Before, the publish pipeline, the first-comment job,
 * the sweeper and every inbox/analytics read each refreshed on their own, from whatever copy of the row they
 * had loaded. Platforms that rotate refresh tokens (X, TikTok) accept each refresh token once, so the second
 * caller was refused and its 400 read as "media rejected": the account stayed "connected", the post failed
 * with a misleading reason, and a retry could post twice. Now:
 *  - one refresh per account at a time in this process (the others wait for it and share the result);
 *  - the row is re-read first, so a refresh another instance already did is used, not repeated;
 *  - a refusal that turns out to be a lost race (the stored token changed meanwhile) uses the winner's token;
 *  - any other permanent refusal is AUTH_EXPIRED and the account is marked needs_reconnect.
 * Returns the current row; throws PublisherError.
 */
export async function freshAccount(acct: SocialAccount, aheadMs = REFRESH_AHEAD_MS): Promise<SocialAccount> {
  aheadMs = aheadFor(acct, aheadMs);
  if (!isPlatform(acct.platform) || !expiresWithin(acct, aheadMs)) return acct;
  const running = inflight.get(acct.id);
  if (running) return running;
  const job = refreshNow(acct, aheadMs).finally(() => inflight.delete(acct.id));
  inflight.set(acct.id, job);
  return job;
}

async function refreshNow(stale: SocialAccount, aheadMs: number, retried = false): Promise<SocialAccount> {
  // R1459: an admin viewing as the creator never refreshes their tokens. Platforms that rotate the refresh token
  // (X, TikTok, Bluesky) would hand over a new one that the read-only guard then could not save.
  if (await viewingNow()) return stale;
  const cur = (await db.socialAccount.findUnique({ where: { id: stale.id } })) ?? stale;
  if (!isPlatform(cur.platform) || !expiresWithin(cur, aheadMs)) return cur;
  if (cur.status !== "connected") throw new PublisherError("AUTH_EXPIRED", "Authorization expired", `The ${cur.platform} account needs reconnecting.`, false);
  // Outside the try: missing app keys is a setup problem, not a reason to make the creator reconnect.
  const publisher = publisherForAccount(cur.platform, cur);
  let fresh: Awaited<ReturnType<typeof publisher.refreshToken>>;
  try {
    fresh = await publisher.refreshToken({
      id: cur.id,
      platformUserId: cur.platformUserId,
      username: cur.username,
      accessToken: decrypt(cur.accessToken),
      refreshToken: cur.refreshToken ? decrypt(cur.refreshToken) : null,
    });
  } catch (e) {
    const pe = asPublisherError(e);
    // Another instance refreshed between our read and our call: its token is the good one.
    const now = await db.socialAccount.findUnique({ where: { id: cur.id } }).catch(() => null);
    if (now && now.status === "connected" && now.accessToken !== cur.accessToken) return now;
    if (pe.retryable) {
      // Network / rate limit / platform down: try again later, the account is fine. R1619: remembered on the row, so the
      // account reads "temporarily unavailable" (lib/account-state.ts) until a refresh works, and System Health counts it.
      await db.socialAccount.updateMany({ where: { id: cur.id }, data: { refreshError: pe.code, refreshErrorAt: new Date() } }).catch(() => {});
      console.warn(JSON.stringify({ evt: "token.refresh_failed", account: cur.id, platform: cur.platform, code: pe.code }));
      throw pe;
    }
    // R1426 S1: a rotating refresh token (Bluesky answers ExpiredToken or InvalidToken) that changed since we read it
    // was rotated by someone else: try once more with the stored one before calling the account signed out.
    if (!retried && pe.code === "AUTH_EXPIRED" && now && now.status === "connected" && now.refreshToken && now.refreshToken !== cur.refreshToken) return refreshNow(now, aheadMs, true);
    await markAccountAuth(cur.id, cur.accessToken, "token_refresh_refused");
    throw new PublisherError("AUTH_EXPIRED", "Authorization expired", pe.technical ?? pe.message, false);
  }
  // R1426 S1: compare-and-set on the refresh token we sent. A refresh that rotates it makes the old one useless, so
  // if another process stored a newer pair meanwhile, that pair is the live one: keep it, never overwrite it with ours.
  const saved = await db.socialAccount.updateMany({
    where: { id: cur.id, refreshToken: cur.refreshToken },
    data: {
      accessToken: encrypt(fresh.accessToken),
      ...(fresh.refreshToken ? { refreshToken: encrypt(fresh.refreshToken) } : {}),
      tokenExpiresAt: fresh.expiresAt ?? null,
      refreshError: null,
      refreshErrorAt: null,
    },
  });
  const row = await db.socialAccount.findUnique({ where: { id: cur.id } });
  if (!row) throw new PublisherError("NOT_CONNECTED", "No connected account", `The ${cur.platform} account was removed during a token refresh.`, false);
  if (!saved.count && row.status !== "connected") throw new PublisherError("AUTH_EXPIRED", "Authorization expired", `The ${cur.platform} account needs reconnecting.`, false);
  return row;
}

/**
 * R1619: the one way a refused sign-in moves an account to "needs_reconnect" (a token refresh, a publish, the analytics
 * sync). Before, each caller wrote it itself and the analytics sync never did, so a revoked Facebook Page token was asked
 * every 30 minutes for weeks. Conditional on the encrypted token the caller used (`usedToken`; null = any): a reconnect
 * that stored a new token meanwhile wins. Only the call that made the change tells the webhooks (R1433) and logs it.
 * Returns true when this call made the change.
 */
export async function markAccountAuth(accountId: string, usedToken: string | null, cause: DisconnectCause): Promise<boolean> {
  const moved = await db.socialAccount
    .updateMany({ where: { id: accountId, status: "connected", ...(usedToken ? { accessToken: usedToken } : {}) }, data: { status: "needs_reconnect" } })
    .catch(() => ({ count: 0 }));
  if (moved.count !== 1) return false;
  console.warn(JSON.stringify({ evt: "account.reconnect_required", account: accountId, cause }));
  await import("../webhooks").then((w) => w.emitAccountDisconnected(accountId, cause)).catch(() => {});
  return true;
}

/** R1619: whether a refresh for this account is running in this process right now ("refreshing" in lib/account-state.ts). */
export const refreshingNow = (accountId: string) => inflight.has(accountId);

export function accountContext(acct: SocialAccount): AccountContext {
  return {
    id: acct.id,
    platformUserId: acct.platformUserId,
    username: acct.username,
    accessToken: decrypt(acct.accessToken),
    refreshToken: acct.refreshToken ? decrypt(acct.refreshToken) : null,
    tokenExpiresAt: acct.tokenExpiresAt,
  };
}

/**
 * Decrypt a stored account and make sure its access token is usable right now.
 * YouTube tokens live one hour, so anything that reads live data must go through here.
 */
export async function liveAccount(acct: SocialAccount): Promise<AccountContext> {
  return accountContext(await freshAccount(acct));
}
