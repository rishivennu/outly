/**
 * R1624: which posts belong to the profiles picked in the Connected Profiles Bar, for Calendar and Content. Pure, and
 * written twice on purpose: once as a database filter, once for the posts already on screen, with one shared rule for
 * the posts not tied to a profile yet (an old draft): they go out on their platform's default account, so they show
 * under that one. The same rule as postAccountWhere (lib/profiles-core.ts), for several profiles at once.
 */
import type { Prisma } from "@prisma/client";
import type { Scope } from "../profiles-core";

type Account = { id: string; platform: string; status: string };

/** Each platform's default account: the first connected one, else the first. `accounts` oldest first, without disconnected ones. */
export function defaultAccounts(accounts: readonly Account[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of accounts) if (a.status === "connected" && !out.has(a.platform)) out.set(a.platform, a.id);
  for (const a of accounts) if (!out.has(a.platform)) out.set(a.platform, a.id);
  return out;
}

/** The platforms whose untied posts belong to this pick. */
export const untiedPlatforms = (ids: readonly string[], accounts: readonly Account[]): string[] => [...defaultAccounts(accounts)].filter(([, id]) => ids.includes(id)).map(([platform]) => platform);

/** Posts of these accounts. No ids (only accounts this person may not see were asked for) matches nothing, never everything. */
export function pickPostWhere(ids: readonly string[], scope: Scope, untied: readonly string[] = []): Prisma.PostWhereInput {
  if (!ids.length) return { id: { in: [] } };
  const some: Prisma.PostTargetWhereInput = untied.length ? { OR: [{ socialAccountId: { in: [...ids] } }, { socialAccountId: null, platform: { in: [...untied] } }] } : { socialAccountId: { in: [...ids] } };
  // As in postAccountWhere: a member never sees a post that also goes to an account outside their own.
  return { targets: scope === null ? { some } : { some, none: { socialAccountId: { notIn: scope } } } };
}

type Target = { platform: string; accountId?: string | null };

/** The same answer for a post in hand. An empty pick is every profile. */
export function postInPick(targets: readonly Target[], pick: readonly string[], accounts: readonly Account[]): boolean {
  if (!pick.length) return true;
  const untied = untiedPlatforms(pick, accounts);
  return targets.some((t) => (t.accountId ? pick.includes(t.accountId) : untied.includes(t.platform)));
}
