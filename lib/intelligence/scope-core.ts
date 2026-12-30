/**
 * R1553: the scopes Content Intelligence reads: every account this person may see, every account of one platform, or
 * one account. Pure, so the route, the page and the picker agree on what a query string means.
 * R1624: several accounts too (`?account=id,id`, the way every page with the profiles bar says it), and `every`:
 * all of them said out loud (`?account=all`), so All in the bar holds while one profile is picked on Home.
 */
import { ALL_PROFILES, readPick } from "../accounts-bar-core";
import { isPlatform, type Platform } from "../domain";

export type IntelScope = { kind: "all"; every?: true } | { kind: "platform"; platform: Platform } | { kind: "account"; id: string } | { kind: "accounts"; ids: string[] };

export const ACCOUNT_ID_MAX = 64;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * One account wins over a platform. A malformed account id is one account nobody has (id ""), so it reads empty,
 * never as every account and never as someone else's.
 */
export function parseScope(q: { account?: string | null; platform?: string | null }): IntelScope {
  const account = typeof q.account === "string" ? q.account.trim() : "";
  if (account === ALL_PROFILES) return { kind: "all", every: true };
  if (account.includes(",")) {
    const ids = readPick(account);
    return ids.length > 1 ? { kind: "accounts", ids } : { kind: "account", id: ids[0] ?? "" };
  }
  if (account) return { kind: "account", id: account.length <= ACCOUNT_ID_MAX && ID.test(account) ? account : "" };
  if (typeof q.platform === "string" && isPlatform(q.platform)) return { kind: "platform", platform: q.platform };
  return { kind: "all" };
}

/** The accounts of one platform among those this person may see. None = [] (an empty read), never null (everything). */
export function platformAccountIds(profiles: readonly { id: string; platform: string }[], platform: string): string[] {
  return profiles.filter((p) => p.platform === platform).map((p) => p.id);
}

/** A malformed id travels as a value that parses as malformed again, so the API and a reload read it empty too. */
export const NO_ACCOUNT = "~";
export const accountParam = (id: string) => id || NO_ACCOUNT;

/** The query params a scope travels as (the overview API and the page URL use the same two names). */
export function scopeParams(s: IntelScope): { account?: string; platform?: string } {
  if (s.kind === "account") return { account: accountParam(s.id) };
  if (s.kind === "accounts") return { account: s.ids.join(",") };
  if (s.kind === "platform") return { platform: s.platform };
  return s.every ? { account: ALL_PROFILES } : {};
}

export const sameScope = (a: IntelScope, b: IntelScope) => JSON.stringify(scopeParams(a)) === JSON.stringify(scopeParams(b));
