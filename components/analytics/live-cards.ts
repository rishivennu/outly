/**
 * R1383: what each "Live from your accounts" card shows, kept free of React so it can be tested on its own.
 * Every number is read from what the platform answered; one it does not report stays null and the card says
 * "Not available", never 0. R1403: every card is one cell of a uniform grid (gridColumns), the same size for all.
 */
import { PLATFORMS, type Platform } from "@/lib/domain";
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
 * R1390: the numbers a card shows, biggest first. The follower or subscriber count leads (with cardStats' fallback to
 * the profile totals), then the platform's other numbers in its own order. Only numbers the platform gave are listed,
 * so a blank never takes the place of a real number; a card with none keeps its lead, which reads "Not available".
 */
export function cardNumbers(d: PlatformDashboard, n: number): Headline[] {
  const lead = cardStats(d).followers;
  const list = [lead, ...d.headline.filter((h) => h.key !== lead.key)];
  const have = list.filter(hasNumber);
  return (have.length ? have : [lead]).slice(0, n);
}

/**
 * A number's label on a card. Views say what window they cover: the platform's own count when it reports the last
 * few posts rather than days ("Views, last 20 videos"), else the dashboard's range ("Views, 28 days").
 */
export function metricLabel(h: Headline, rangeDays: number): string {
  if (h.key !== "views") return h.label;
  const hint = h.hint?.trim();
  if (hint && /^Last \d+ /.test(hint)) return `${h.label}, ${hint[0].toLowerCase()}${hint.slice(1)}`;
  return `${h.label}, ${rangeDays} days`;
}

/** A row with no number: the platform's own note when it gave one (YouTube's all-time views), else "Not available". */
export const missingNote = (h: Headline): string => h.hint?.trim() || "Not available";

/** A platform the server has no keys for cannot be connected from here, so it gets no Connect action. */
export const canConnect = (slot: PlatformSlot | undefined): boolean => slot?.status !== "not_configured";

/** A not-connected pill's second line: short, never the server's setup notes (env names and the like). */
export function connectLine(name: string, slot: PlatformSlot | undefined): string {
  return canConnect(slot) ? "Not connected" : `${name} can't be connected right now.`;
}

/** The card link's accessible name: "Instagram, @handle, open dashboard". */
export const cardName = (platformName: string, handle: string): string => `${platformName}, ${handle}, open dashboard`;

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
 * connected places, so the section keeps its size. With profiles picked above (R1624: one or several), only those.
 */
export function splitTiles(opts: {
  cards: AccountCard[] | null;
  slots: PlatformSlot[];
  live: readonly Platform[];
  connected: Partial<Record<Platform, boolean>>;
  /** The picked profiles, each with its platform, so loading with a pick holds exactly their places. */
  picked?: readonly { id: string; platform: Platform }[];
}): { on: LiveTile[]; off: LiveTile[] } {
  const { cards, slots, live, connected, picked } = opts;
  /* An account on a platform the studio no longer offers still gets its card, after the offered ones (never first). */
  const order = (p: Platform) => { const i = live.indexOf(p); return i < 0 ? live.length + PLATFORMS.indexOf(p) : i; };
  if (cards === null) {
    if (picked?.length) return { on: [...picked].sort((a, b) => order(a.platform) - order(b.platform)).map((a) => ({ key: `wait:${a.id}`, platform: a.platform })), off: [] };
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
  // Never someone else's card in place of one that is missing: a picked profile with no live card shows none.
  return picked?.length ? { on: on.filter((t) => picked.some((a) => a.id === t.card?.accountId)), off: [] } : { on, off };
}

/**
 * R1403: columns of the card grid, from the section's own width (globals.css .lv-grid container queries say the same).
 * Under 300px one column, then 2, 3 from 700 and 4 from 1080 (the gutters leave a 768px tablet 709px and a 1280px
 * window with a scrollbar 1097px).
 * Every tile is one cell; an odd last row stays short.
 */
export const LV_BREAKS = [300, 700, 1080] as const;
export const gridColumns = (width: number): 1 | 2 | 3 | 4 => (width >= LV_BREAKS[2] ? 4 : width >= LV_BREAKS[1] ? 3 : width >= LV_BREAKS[0] ? 2 : 1);

/** Cells left empty in the last row: the cards keep their width rather than stretch to fill it. */
export const emptyCells = (count: number, cols: number): number => (count <= 0 ? 0 : (cols - (count % cols)) % cols);

/** A place held for a connected platform while its numbers load. */
export const isWait = (t: LiveTile): boolean => t.key.startsWith("wait:");

export type CardSlots = { lead: Headline; extra: [Headline | null, Headline | null] };

/**
 * What a connected card shows: the lead number (cardNumbers' follower or subscriber lead), then exactly two secondary
 * places. Those take the platform's next numbers; when it gave fewer, a metric it lists without a value fills in
 * (shown as "Not available"), and only then a place stays blank (null). Never a made-up 0.
 */
export function cardSlots(d: PlatformDashboard): CardSlots {
  const [lead, ...rest] = cardNumbers(d, 3);
  const used = new Set([lead.key, ...rest.map((h) => h.key)]);
  const blanks = d.headline.filter((h) => !used.has(h.key) && !hasNumber(h));
  const pick = [...rest, ...blanks];
  return { lead, extra: [pick[0] ?? null, pick[1] ?? null] };
}

export const needsReconnect = (card: AccountCard): boolean => card.status === "needs_reconnect" || card.dash?.status === "needs_reconnect";
