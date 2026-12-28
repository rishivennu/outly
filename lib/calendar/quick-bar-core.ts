/**
 * R1603: the Calendar's quick platform and profile bar, pure so the page, the bar and the tests agree.
 * A pick is one platform (or every platform) plus some of its profiles; no profiles = the whole platform.
 * It is carried by the existing filters: `platform` and `account` (a comma list of ids), so the address, the
 * server and the other layouts read it without anything new. Disconnected accounts are never offered.
 */
import { PLATFORMS, PLATFORM_META, isPlatform, type Platform } from "@/lib/domain";
import { fmtHandle } from "@/lib/handle";
import { accountIdsOf, accountParam, type CalFilters } from "./filters";

export type BarAccount = { id: string; platform: string; status: string; name: string; displayName?: string | null; avatar?: string | null };
export type QuickPick = { platform: Platform | null; accounts: string[] };
export const NO_PICK: QuickPick = { platform: null, accounts: [] };

/** The order the spec names first, then every other platform Outlly knows. */
export const BAR_ORDER: readonly Platform[] = [...(["instagram", "youtube", "facebook", "tiktok"] as const), ...PLATFORMS.filter((p) => !["instagram", "youtube", "facebook", "tiktok"].includes(p))];

export const selectable = <A extends BarAccount>(accounts: readonly A[]): A[] => accounts.filter((a) => a.status !== "disconnected" && isPlatform(a.platform));

export function barGroups<A extends BarAccount>(accounts: readonly A[]): { platform: Platform; accounts: A[] }[] {
  const live = selectable(accounts);
  return BAR_ORDER.flatMap((p) => {
    const list = live.filter((a) => a.platform === p);
    return list.length ? [{ platform: p, accounts: list }] : [];
  });
}

export const profileName = (a: Pick<BarAccount, "name" | "displayName" | "platform">) => fmtHandle(a.name) || a.displayName?.trim() || (isPlatform(a.platform) ? PLATFORM_META[a.platform].name : a.platform);

/** Only what can still be picked: unknown or disconnected ids go, a platform with nothing left goes. */
export function cleanPick(pick: QuickPick, accounts: readonly BarAccount[]): QuickPick {
  const live = selectable(accounts);
  const platform = pick.platform && live.some((a) => a.platform === pick.platform) ? pick.platform : null;
  const ids = pick.accounts.filter((id) => live.some((a) => a.id === id && (!platform || a.platform === platform)));
  if (!platform && ids.length) {
    const on = new Set(ids.map((id) => live.find((a) => a.id === id)!.platform));
    if (on.size === 1) return settle({ platform: [...on][0] as Platform, accounts: ids }, live);
    return NO_PICK;
  }
  return settle({ platform, accounts: ids }, live);
}

/** Every profile of the platform picked one by one is the same as the whole platform. */
function settle(pick: QuickPick, live: readonly BarAccount[]): QuickPick {
  if (!pick.platform) return NO_PICK;
  const all = live.filter((a) => a.platform === pick.platform).map((a) => a.id);
  const ids = [...new Set(pick.accounts)];
  return { platform: pick.platform, accounts: ids.length && ids.length < all.length ? all.filter((id) => ids.includes(id)) : [] };
}

export const pickOf = (f: Pick<CalFilters, "platform" | "account">, accounts: readonly BarAccount[]): QuickPick => cleanPick({ platform: f.platform, accounts: accountIdsOf(f.account) }, accounts);

export const withPick = (f: CalFilters, pick: QuickPick): CalFilters => ({ ...f, platform: pick.platform, account: pick.platform ? accountParam(pick.accounts) : null });

export const samePick = (a: QuickPick, b: QuickPick) => a.platform === b.platform && a.accounts.join(",") === b.accounts.join(",");

/** A platform pill: that platform's every profile; the pill already on (whole) goes back to every account. */
export function tapPlatform(pick: QuickPick, platform: Platform, accounts: readonly BarAccount[]): QuickPick {
  if (pick.platform === platform && !pick.accounts.length) return NO_PICK;
  return cleanPick({ platform, accounts: [] }, accounts);
}

/** A profile pill: from the whole platform, only that profile; then each tap adds or takes one away. */
export function tapProfile(pick: QuickPick, id: string, accounts: readonly BarAccount[]): QuickPick {
  const a = selectable(accounts).find((x) => x.id === id);
  if (!a) return pick;
  const platform = a.platform as Platform;
  if (pick.platform !== platform || !pick.accounts.length) return cleanPick({ platform, accounts: [id] }, accounts);
  const next = pick.accounts.includes(id) ? pick.accounts.filter((x) => x !== id) : [...pick.accounts, id];
  return cleanPick({ platform, accounts: next }, accounts);
}

export const isPicked = (pick: QuickPick, id: string) => pick.accounts.includes(id);

/** The status line under the bar: what the Calendar is showing now. */
export function pickLine(pick: QuickPick, accounts: readonly BarAccount[]): string {
  const live = selectable(accounts);
  if (!pick.platform) return live.length === 1 ? "Showing your account" : `Showing all ${live.length} accounts`;
  const name = PLATFORM_META[pick.platform].name;
  const n = live.filter((a) => a.platform === pick.platform).length;
  if (pick.accounts.length) return `Showing ${pick.accounts.length} of ${n} ${name} accounts`;
  return n === 1 ? `Showing your ${name} account` : `Showing all ${n} ${name} accounts`;
}

/** What is remembered for this workspace (UiPrefs.calPick). */
export const pickPref = (owner: string, pick: QuickPick) => ({ owner, platform: pick.platform, accounts: pick.accounts });
