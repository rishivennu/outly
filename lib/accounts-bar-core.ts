/**
 * R1624: the one way Outlly picks profiles, pure so every page, the bar, the routes and the tests agree.
 *
 * A pick is a list of connected account ids. Empty means every profile this page can use, and picking every one of
 * them one by one is the same as empty, so "all" has a single form. Ids only: never a username or a platform name, so
 * two accounts on one platform are never mixed up. Each page keeps its own pick (lib/client/profile-pick.ts) and
 * cleans it against the profiles that page can use.
 */
import { PLATFORM_META, isPlatform, type Platform } from "./domain";
import { fmtHandle } from "./handle";

export type BarProfile = {
  id: string;
  platform: Platform;
  /** The handle as stored; shown through profileLabel. */
  name: string;
  displayName?: string | null;
  avatar?: string | null;
  /** What is wrong with the connection, in a few plain words. Null or absent: nothing is. */
  issue?: string | null;
};
export type ProfilePick = readonly string[];
export const EVERY: ProfilePick = [];

/** One line of the account-health panel (components/accounts/AccountHealth.tsx). */
export type HealthItem = {
  id: string;
  platform: Platform;
  name: string;
  avatar?: string | null;
  /** What is wrong, one plain sentence. */
  what: string;
  /** A sign-in that ended or a missing permission: how to fix it. Absent: nothing to do, it sorts itself out. */
  fix?: { label: string; href: string };
};

/** A connected account as the server lists it (lib/profiles.ts listProfiles), or the few fields of it used here. */
export type ProfileRow = { id: string; platform: Platform; username: string; displayName?: string | null; avatar?: string | null; status: string };
export const toBarProfile = (p: ProfileRow): BarProfile => ({ id: p.id, platform: p.platform, name: p.username, displayName: p.displayName ?? null, avatar: p.avatar ?? null, issue: p.status === "needs_reconnect" ? "Reconnect needed" : null });

/** Straight to the platform's own sign-in for that very account, and back to the page it was opened from. */
export function reconnectHref(platform: Platform, returnTo: string, accountId?: string) {
  const q = new URLSearchParams({ returnTo });
  if (accountId) {
    q.set("intent", "reconnect");
    q.set("expect", accountId);
  }
  return `/api/accounts/${platform}/connect?${q}`;
}

/** The accounts whose sign-in ended, each with what that means on this page and its own Reconnect link. */
export const reconnectItems = (rows: readonly ProfileRow[], returnTo: string, what: string): HealthItem[] =>
  orderProfiles(rows.filter((p) => p.status === "needs_reconnect")).map((p) => ({ id: p.id, platform: p.platform, name: profileLabel(toBarProfile(p)), avatar: p.avatar ?? null, what, fix: { label: "Reconnect", href: reconnectHref(p.platform, returnTo, p.id) } }));

/** Platforms in the order the product names them; within one, the order the accounts were connected. */
export const PROFILE_ORDER: readonly Platform[] = ["instagram", "youtube", "facebook", "tiktok", "x", "linkedin", "threads", "bluesky", "telegram"];
const rank = (p: string) => {
  const i = (PROFILE_ORDER as readonly string[]).indexOf(p);
  return i < 0 ? PROFILE_ORDER.length : i;
};
export const orderProfiles = <A extends { platform: string }>(list: readonly A[]): A[] => list.map((a, i) => ({ a, i })).sort((x, y) => rank(x.a.platform) - rank(y.a.platform) || x.i - y.i).map((x) => x.a);

export const profileLabel = (a: Pick<BarProfile, "name" | "displayName" | "platform">) => fmtHandle(a.name) || a.displayName?.trim() || PLATFORM_META[a.platform]?.name || a.platform;
export const platformName = (p: string) => (isPlatform(p) ? PLATFORM_META[p].name : p);

type Has = readonly { id: string }[];

/** Known ids once each, in the bar's order; every one of them is the same as none. */
export function cleanPick(pick: ProfilePick, eligible: Has): string[] {
  const want = new Set(pick);
  const ids = eligible.filter((a) => want.has(a.id)).map((a) => a.id);
  return ids.length === eligible.length ? [] : ids;
}

/** A tap on a profile: only that one. On the only one picked: back to every profile. */
export function tapOnly(pick: ProfilePick, id: string, eligible: Has): string[] {
  const now = cleanPick(pick, eligible);
  return now.length === 1 && now[0] === id ? [] : cleanPick([id], eligible);
}

/** Ctrl, Cmd or Shift with a click, or a long press: from everything, only that one; then add it or take it away. */
export function tapAdd(pick: ProfilePick, id: string, eligible: Has): string[] {
  const now = cleanPick(pick, eligible);
  if (!eligible.some((a) => a.id === id)) return now;
  return cleanPick(now.includes(id) ? now.filter((x) => x !== id) : [...now, id], eligible);
}

/** A tick in the list, where "all" shows every tick on: clearing one leaves the others. The last one cleared is "all" again. */
export function tickOne(pick: ProfilePick, id: string, eligible: Has): string[] {
  const now = cleanPick(pick, eligible);
  const on = now.length ? now : eligible.map((a) => a.id);
  return cleanPick(on.includes(id) ? on.filter((x) => x !== id) : [...on, id], eligible);
}

/** A platform: exactly its profiles. Already exactly those: back to every profile. */
export function tapPlatform(pick: ProfilePick, platform: string, eligible: readonly { id: string; platform: string }[]): string[] {
  const now = cleanPick(pick, eligible);
  const next = cleanPick(eligible.filter((a) => a.platform === platform).map((a) => a.id), eligible);
  return next.length && now.join() === next.join() ? [] : next;
}
/** The platform whose profiles are exactly the ones picked, if there is one. */
export function wholePlatform(pick: ProfilePick, eligible: readonly { id: string; platform: string }[]): string | null {
  const now = cleanPick(pick, eligible);
  const first = eligible.find((a) => a.id === now[0]);
  if (!first) return null;
  return eligible.filter((a) => a.platform === first.platform).map((a) => a.id).join() === now.join() ? first.platform : null;
}

export const picks = (pick: ProfilePick, id: string | null | undefined) => !pick.length || (!!id && pick.includes(id));
export const samePick = (a: ProfilePick, b: ProfilePick) => a.join() === b.join();

/** What the bar is showing, in words (read out when it changes, and used for empty screens). */
export function pickText(pick: ProfilePick, eligible: readonly BarProfile[]): string {
  const now = cleanPick(pick, eligible);
  if (!now.length) return eligible.length === 1 ? profileLabel(eligible[0]!) : `all ${eligible.length} profiles`;
  if (now.length === 1) {
    const a = eligible.find((x) => x.id === now[0])!;
    return `${profileLabel(a)} on ${platformName(a.platform)}`;
  }
  const whole = wholePlatform(now, eligible);
  return whole ? `all ${now.length} ${platformName(whole)} profiles` : `${now.length} of ${eligible.length} profiles`;
}

/** The list's search: handle, name or platform. */
export function searchProfiles<A extends BarProfile>(list: readonly A[], q: string): A[] {
  const s = q.trim().toLowerCase().replace(/^@/, "");
  if (!s) return [...list];
  return list.filter((a) => `${a.name} ${a.displayName ?? ""} ${platformName(a.platform)}`.toLowerCase().includes(s));
}

/** Ctrl, Cmd or Shift with a click on a platform: all of its profiles join the pick, or leave it when they are all in it. */
export function addPlatform(pick: ProfilePick, platform: string, eligible: readonly { id: string; platform: string }[]): string[] {
  const now = cleanPick(pick, eligible);
  const ids = eligible.filter((a) => a.platform === platform).map((a) => a.id);
  return cleanPick(ids.every((id) => now.includes(id)) ? now.filter((id) => !ids.includes(id)) : [...now, ...ids], eligible);
}

/**
 * A tap on a photo inside its platform (R1625, as on Home): from everything, or from the whole platform, only that
 * profile; then each tap adds or takes one away. Taking the last one away is its whole platform again.
 */
export function tapInPlatform(pick: ProfilePick, id: string, eligible: readonly { id: string; platform: string }[]): string[] {
  const now = cleanPick(pick, eligible);
  const a = eligible.find((x) => x.id === id);
  if (!a) return now;
  const mates = eligible.filter((x) => x.platform === a.platform).map((x) => x.id);
  const some = mates.some((m) => now.includes(m)) && !mates.every((m) => now.includes(m));
  if (!some) return now.join() === id ? [] : cleanPick([id], eligible);
  const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
  return cleanPick(next.length ? next : mates, eligible);
}

/** The profiles by platform, both in the bar's order. */
export function groupProfiles<A extends { platform: Platform }>(list: readonly A[]): { platform: Platform; accounts: A[] }[] {
  const by = new Map<Platform, A[]>();
  for (const a of orderProfiles(list)) by.set(a.platform, [...(by.get(a.platform) ?? []), a]);
  return [...by].map(([platform, accounts]) => ({ platform, accounts }));
}

/** Platforms with a profile here, in order, with how many. */
export function platformsOf(list: readonly { platform: Platform }[]): { platform: Platform; n: number }[] {
  const n = new Map<Platform, number>();
  for (const a of orderProfiles(list)) n.set(a.platform, (n.get(a.platform) ?? 0) + 1);
  return [...n].map(([platform, count]) => ({ platform, n: count }));
}

/* ---------- the address and the APIs: ?account=id,id ---------- */

const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const PICK_MAX = 100;
/** `?account=all`: every profile, said out loud, for a studio where one profile is picked on Home. */
export const ALL_PROFILES = "all";
/** Ids from a comma list someone may have typed: anything that is not an id is dropped, never an error. */
export const readPick = (v: string | null | undefined): string[] => (v && v !== ALL_PROFILES ? [...new Set(v.split(",").filter((s) => ID.test(s)))].slice(0, PICK_MAX) : []);
export const pickParam = (pick: ProfilePick): string | null => (pick.length ? pick.slice(0, PICK_MAX).join(",") : null);

/**
 * The ids a request may read: what was asked for, inside what this person may see (`allowed`; null = every account of
 * the workspace). Asked for nothing: all they may see. Asked only for accounts they may not see: none ([]), never all.
 */
export function pickInScope(asked: ProfilePick, allowed: readonly string[] | null): string[] | null {
  if (!asked.length) return allowed ? [...allowed] : null;
  return allowed ? asked.filter((id) => allowed.includes(id)) : [...asked];
}

/** A count as a badge: nothing for zero, "99+" past 99. */
export const badgeCount = (n: number | undefined) => (!n || n < 1 ? null : n > 99 ? "99+" : String(Math.floor(n)));
/** The count for a pick: every profile's when nothing is picked. */
export const countFor = (pick: ProfilePick, counts: Readonly<Record<string, number>>) => Object.entries(counts).reduce((s, [id, n]) => (picks(pick, id) ? s + n : s), 0);

/** How many whole items do not fit beside the others in a row this wide (the "+4" on the list button). */
export function hiddenItems(room: number, item: number, gap: number, total: number): number {
  if (room <= 0 || total <= 0) return 0;
  return Math.max(0, total - Math.floor((room + gap) / (item + gap)));
}
