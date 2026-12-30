/**
 * R1624: the Connected Profiles Bar on the Calendar page. The pick is a list of account ids over any platforms and
 * travels in the filters the Calendar already has (`account`), so the address, the routes and saved links keep working.
 * An old link with only ?platform= shows as every profile of that platform. Home keeps its own one-platform pick
 * (quick-bar-core.ts).
 */
import { cleanPick, orderProfiles } from "@/lib/accounts-bar-core";
import type { Platform } from "@/lib/domain";
import { postInPick } from "@/lib/posts/pick-where";
import { accountIdsOf, accountParam, sameFilters, type CalFilters } from "./filters";

type Account = { id: string; platform: string; status: string };

export function barPick(f: Pick<CalFilters, "platform" | "account">, accounts: readonly Account[]): string[] {
  const list = orderProfiles(accounts);
  const ids = accountIdsOf(f.account);
  if (!f.platform) return cleanPick(ids, list);
  const on = list.filter((a) => a.platform === f.platform).map((a) => a.id);
  return cleanPick(ids.length ? on.filter((id) => ids.includes(id)) : on, list);
}

export const withBarPick = (f: CalFilters, pick: readonly string[]): CalFilters => ({ ...f, platform: null, account: accountParam(pick) });

/** What this page kept last time (UiPrefs.calPick; before R1624 one platform with some of its accounts), without the accounts that are gone. */
export const savedPick = (saved: { platform: string | null; accounts: string[] }, accounts: readonly Account[]): string[] =>
  barPick({ platform: saved.platform as Platform | null, account: accountParam(saved.accounts) }, accounts);

/** Only the profiles changed, nothing else: the posts on screen can be narrowed at once instead of cleared. */
export const onlyPickChanged = (a: CalFilters, b: CalFilters) => !sameFilters(a, b) && sameFilters({ ...a, platform: null, account: null }, { ...b, platform: null, account: null });
export const pickKey = (f: Pick<CalFilters, "platform" | "account">) => `${f.platform ?? ""}|${f.account ?? ""}`;

/** Does a post already on screen belong to the new pick? The database's answer (filterWhere, pickPostWhere) for a post in hand. */
export function keepsPost(f: Pick<CalFilters, "platform" | "account">, accounts: readonly Account[]) {
  const ids = accountIdsOf(f.account);
  return (p: { targets: readonly { platform: string; accountId?: string | null }[] }) => (!f.platform || p.targets.some((t) => t.platform === f.platform)) && postInPick(p.targets, ids, accounts);
}
