/**
 * R1383: what each "Live from your accounts" card shows, kept free of React so it can be tested on its own.
 * Every number is read from what the platform answered; one it does not report stays null and the card says
 * "Not available", never 0.
 */
import type { Platform } from "@/lib/domain";
import type { Headline, PlatformDashboard } from "@/lib/live/types";
import type { AccountCard, PlatformSlot } from "@/lib/analytics/cards";

export type LiveTile = { key: string; platform: Platform; card?: AccountCard; slot?: PlatformSlot };

export interface CardStats {
  followers: Headline;
  views: Headline;
  /** Null when the platform has no reach number at all, so the row is left out rather than shown empty. */
  reach: Headline | null;
}

const FOLLOWER_KEYS = ["followers", "subscribers"];

export function okDash(t: LiveTile): PlatformDashboard | null {
  const d = t.card?.dash;
  return d && d.status === "ok" ? d : null;
}

export function cardStats(d: PlatformDashboard): CardStats {
  const find = (keys: string[]) => d.headline.find((h) => keys.includes(h.key));
  const f = find(FOLLOWER_KEYS);
  const total = d.totals?.followers;
  const followers: Headline =
    f && f.value !== null ? f : { key: f?.key ?? "followers", label: f?.label ?? "Followers", value: typeof total === "number" && Number.isFinite(total) ? total : null };
  const views = find(["views"]) ?? { key: "views", label: "Views", value: null };
  return { followers, views, reach: find(["reach"]) ?? null };
}

export const hasNumber = (h: Headline | null | undefined): h is Headline & { value: number } => !!h && typeof h.value === "number" && Number.isFinite(h.value);

/**
 * What window the views and reach rows cover. Some platforms count the last few posts rather than days
 * (TikTok, X), and their own hint says so; otherwise it is the dashboard's range. Null when neither row has a
 * number, so no window is claimed over rows that hold no data.
 */
export function windowNote(stats: CardStats, rangeDays: number): string | null {
  if (!hasNumber(stats.views) && !hasNumber(stats.reach)) return null;
  const hint = stats.views.hint?.trim();
  return hint && (/^Last \d+ /.test(hint) || / in \d+ days$/.test(hint)) ? hint : `Last ${rangeDays} days`;
}

/** A row with no number: the platform's own note when it gave one (YouTube's all-time views), else "Not available". */
export const missingNote = (h: Headline): string => h.hint?.trim() || "Not available";

/** A platform the server has no keys for cannot be connected from here, so it gets no Connect action. */
export const canConnect = (slot: PlatformSlot | undefined): boolean => slot?.status !== "not_configured";

/** A platform with nothing linked: a short line, not the server's setup notes. */
export function slotNote(slot: PlatformSlot | undefined): string {
  if (!slot || slot.status === "not_connected") return "Not connected yet";
  return "Can't connect right now";
}

/** The connect flow other Connect buttons use: straight to the platform when it signs in with OAuth, else Accounts. */
export function connectHref(platform: Platform, slot: PlatformSlot | undefined): string {
  return slot?.connect?.oauth ? `/api/accounts/${platform}/connect?returnTo=/analytics` : "/accounts";
}

export function dashboardHref(t: LiveTile): string {
  return `/analytics/${t.platform}${t.card ? `?account=${encodeURIComponent(t.card.accountId)}` : ""}`;
}

/**
 * Connected accounts first (one card each, so two Instagram profiles are two cards), then platforms with
 * nothing linked. While the answer loads, the platforms the server already knows are connected hold the
 * connected places, so the section keeps its size. With an account picked above (focus), only that account.
 */
export function splitTiles(opts: {
  cards: AccountCard[] | null;
  slots: PlatformSlot[];
  live: readonly Platform[];
  connected: Partial<Record<Platform, boolean>>;
  focus?: string | null;
  /** The picked account's platform, so loading with a pick shows its one card instead of every platform. */
  focusPlatform?: Platform | null;
}): { on: LiveTile[]; off: LiveTile[] } {
  const { cards, slots, live, connected, focus, focusPlatform } = opts;
  const order = (p: Platform) => live.indexOf(p);
  if (cards === null) {
    if (focus && focusPlatform) return { on: [{ key: `wait:${focus}`, platform: focusPlatform }], off: [] };
    return {
      on: live.filter((p) => connected[p]).map((p) => ({ key: `wait:${p}`, platform: p })),
      off: live.filter((p) => !connected[p]).map((p) => ({ key: `slot:${p}`, platform: p })),
    };
  }
  const on: LiveTile[] = cards
    .filter((c) => !c.practice)
    .sort((a, b) => order(a.platform) - order(b.platform) || a.username.localeCompare(b.username))
    .map((c) => ({ key: c.accountId, platform: c.platform, card: c }));
  const off: LiveTile[] = slots
    .filter((s) => live.includes(s.platform))
    .sort((a, b) => order(a.platform) - order(b.platform))
    .map((s) => ({ key: `slot:${s.platform}`, platform: s.platform, slot: s }));
  const picked = focus ? on.filter((t) => t.card?.accountId === focus) : [];
  return picked.length ? { on: picked, off: [] } : { on, off };
}
