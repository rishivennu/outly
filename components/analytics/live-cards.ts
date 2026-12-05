/**
 * R1383: what each "Live from your accounts" card shows, kept free of React so it can be tested on its own.
 * Every number is read from what the platform answered; one it does not report stays null and the card says
 * "Not available", never 0. R1390: the layout is the 1140 bento again (bentoSpans), with the same data rules.
 */
import { PLATFORMS, type Platform } from "@/lib/domain";
import type { Headline, PlatformDashboard, Series } from "@/lib/live/types";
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

/** The feature card's trend line: the lead number's own series, else the follower series, else the first with a line to draw. */
export function trendFor(d: PlatformDashboard, key: string): Series | null {
  const usable = d.series.filter((s) => s.points.length > 1);
  return usable.find((s) => s.key === key) ?? usable.find((s) => FOLLOWER_KEYS.includes(s.key)) ?? usable[0] ?? null;
}

/** A row with no number: the platform's own note when it gave one (YouTube's all-time views), else "Not available". */
export const missingNote = (h: Headline): string => h.hint?.trim() || "Not available";

/** A platform the server has no keys for cannot be connected from here, so it gets no Connect action. */
export const canConnect = (slot: PlatformSlot | undefined): boolean => slot?.status !== "not_configured";

/** A platform with nothing linked: one short line, never the server's setup notes (env names and the like). */
export function connectLine(name: string, slot: PlatformSlot | undefined): string {
  return canConnect(slot) ? `Connect your ${name} account to see live numbers here.` : `${name} can't be connected right now.`;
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
  /* An account on a platform the studio no longer offers still gets its card, after the offered ones (never first). */
  const order = (p: Platform) => { const i = live.indexOf(p); return i < 0 ? live.length + PLATFORMS.indexOf(p) : i; };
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

/**
 * R1391: on a phone (the section under 560px) a platform with nothing linked is a slim pill, not a card: logo, name,
 * "Not connected" and Connect on one row. Never the feature (a section of nothing but slots keeps one real card) and
 * never a "wait:" place, which is an account still loading.
 */
export const pillOnPhone = (t: LiveTile, i: number): boolean => i > 0 && !t.card && !t.key.startsWith("wait:");

/** With the pills a full row each on a phone, the account cards pair up on their own: an odd last one takes the row. */
export const loneOnPhone = (i: number, onCount: number): boolean => i > 0 && i === onCount - 1 && (onCount - 1) % 2 === 1;

/** span and tall place a card in the four-column bento; wide = it takes the full row in the two-column layout. */
export type BentoSpan = { span: 1 | 2 | 4; tall: boolean; wide: boolean };

/**
 * R1390: where each card after the feature sits (the 1140 bento, restored). On a wide section the grid has four
 * columns and the feature takes two columns and two rows. The next four cards fill the 2x2 beside it; anything after
 * runs in rows of four, and the last row stretches so no gap is left (two left over = two halves, one = the full row).
 * Fewer than four: one card fills the right half (tall), two stack there, three are one wide over two halves.
 * In the two-column layout every card is a half and they pair up (TikTok beside Threads), as 1140 had it; only an odd
 * last card takes the full row, so no row is left half empty.
 */
export function bentoSpans(m: number): BentoSpan[] {
  const s = (span: 1 | 2 | 4, tall = false) => ({ span, tall });
  if (m <= 0) return [];
  let out: { span: 1 | 2 | 4; tall: boolean }[];
  if (m === 1) out = [s(2, true)];
  else if (m === 2) out = [s(2), s(2)];
  else if (m === 3) out = [s(2), s(1), s(1)];
  else {
    out = [s(1), s(1), s(1), s(1)];
    const r = m - 4, last = r % 4 || 4;
    for (let j = 0; j < r; j++) {
      const k = j - (r - last);
      out.push(k < 0 || last === 4 ? s(1) : last === 1 ? s(4) : last === 2 ? s(2) : s(k === 0 ? 2 : 1));
    }
  }
  return out.map((x, j) => ({ ...x, wide: m % 2 === 1 && j === m - 1 }));
}
