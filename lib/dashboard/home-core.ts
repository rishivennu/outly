/**
 * R1606: the Analytics Home's words and rows, pure so the cards, the table and the tests agree.
 * Tested in tests/round-1606-home-core.test.ts.
 */
import { TREND_LONG, TREND_SHORT, type Trend } from "../analytics/trend";
import { BAR_ORDER } from "../calendar/quick-bar-core";
import type { ClipperPulse } from "../intelligence/pulse-core";
import { rate, total, type Pulse } from "./pulse-core";

export type KpiKey = "views" | "inter" | "eng" | "posts";
/** good / bad only where the direction means something; Posts sent is a count of your own work, never judged. */
export type Tone = "good" | "bad" | "neutral";
export type DeltaView = { dir: "up" | "down" | "flat" | null; tone: Tone; text: string; long: string };

const plural = (n: number, w: string) => `${n} ${w}${Math.abs(n) === 1 ? "" : "s"}`;

/** Below this a percentage change is noise, so it is shown but not coloured. */
export const NOISE_PCT = 1;

/**
 * The change chip of one KPI card. A comparison the numbers cannot back keeps its reason in words (TREND_SHORT);
 * Posts sent changes by count ("+3 posts") and is always neutral; engagement moves in points; the rest in percent,
 * coloured by meaning only past NOISE_PCT. Every chip has words for its direction, so colour never stands alone.
 */
export function deltaView(metric: KpiKey, t: Trend, cur: number, prev: number): DeltaView {
  if (t.kind !== "change") return { dir: null, tone: "neutral", text: TREND_SHORT[t.kind], long: TREND_LONG[t.kind] };
  if (metric === "posts") {
    const d = Math.round(cur - prev);
    const dir = d > 0 ? "up" : d < 0 ? "down" : "flat";
    return { dir, tone: "neutral", text: d === 0 ? "Same as before" : `${d > 0 ? "+" : "-"}${plural(Math.abs(d), "post")}`, long: `${plural(cur, "post")} sent, ${prev} the period before.` };
  }
  if (cur === 0 && metric !== "eng") return { dir: null, tone: "neutral", text: "None yet", long: "Nothing in this period yet." };
  const r = Math.round(t.pct * 10) / 10;
  const unit = metric === "eng" ? " pts" : "%";
  if (r === 0) return { dir: "flat", tone: "neutral", text: "No change", long: "No change on the period before." };
  const up = r > 0;
  const small = metric === "eng" ? Math.abs(r) < 0.1 : Math.abs(r) < NOISE_PCT;
  const text = `${up ? "+" : ""}${r.toFixed(1)}${unit}`;
  return { dir: up ? "up" : "down", tone: small ? "neutral" : up ? "good" : "bad", text, long: `${up ? "Up" : "Down"} ${Math.abs(r).toFixed(1)}${metric === "eng" ? " points" : "%"} on the period before.` };
}

export type RowState = "ok" | "zero" | "unavailable" | "expired";
export type PlatformRow = {
  platform: string;
  views: number;
  /** Share of all views in the table, null when nobody has views. */
  share: number | null;
  shareText: string;
  posts: number;
  /** Interactions per hundred views; null without views (no rate, not 0%). */
  rate: number | null;
  state: RowState;
  /** Words for any state but ok, plus a partial reconnect note. */
  note: string | null;
};

const STATE_RANK: Record<RowState, number> = { ok: 0, zero: 1, unavailable: 2, expired: 3 };
export const STATE_WORDS: Record<Exclude<RowState, "ok">, string> = {
  zero: "No activity this period",
  unavailable: "No analytics yet",
  expired: "Reconnect to see numbers",
};

/**
 * The comparison table: one row per platform, by views, then posts, then state, then the bar's order. Zero activity
 * (read fine, nothing happened), unavailable (never read, or the platform refuses) and expired (every account needs
 * reconnecting) are told apart.
 */
export function platformRows(p: Pick<Pulse, "platforms" | "cur" | "health" | "known">): PlatformRow[] {
  const base = p.platforms.filter((pl) => p.cur[pl]).map((pl) => {
    const s = p.cur[pl];
    const views = total(s.views), posts = total(s.posts), inter = total(s.interactions);
    const h = p.health?.[pl];
    const k = p.known?.[pl];
    let state: RowState = "ok";
    // With health known (a new server), a platform with numbers but no live account left is not connected any more.
    const gone = !!p.health && (!h || h.accounts === 0);
    if (gone || (h && h.expired >= h.accounts)) state = "expired";
    else if ((k && (!k.from || !k.to)) || (h?.error && views === 0)) state = "unavailable";
    else if (views === 0 && posts === 0) state = "zero";
    const note = state === "ok" || state === "zero"
      ? h && h.expired > 0 && h.expired < h.accounts ? `${plural(h.expired, "account")} need${h.expired === 1 ? "s" : ""} reconnecting` : state === "zero" ? STATE_WORDS.zero : null
      : gone ? "Not connected" : state === "unavailable" && h?.error === "FORBIDDEN" ? "The platform isn't sharing numbers" : STATE_WORDS[state];
    return { platform: pl, views, posts, rate: views ? rate(inter, views) : null, state, note };
  });
  const all = base.reduce((a, r) => a + r.views, 0);
  const order = (pl: string) => { const i = (BAR_ORDER as readonly string[]).indexOf(pl); return i < 0 ? 99 : i; };
  return base
    .map((r) => {
      if (!all) return { ...r, share: null, shareText: "-" };
      const raw = (r.views / all) * 100;
      const others = all - r.views > 0;
      const share = Math.min(others ? 99 : 100, Math.round(raw));
      return { ...r, share, shareText: r.views > 0 && share === 0 ? "<1%" : `${share}%` };
    })
    .sort((a, b) => b.views - a.views || b.posts - a.posts || STATE_RANK[a.state] - STATE_RANK[b.state] || order(a.platform) - order(b.platform));
}

export type ClipperSummary = { review: number; ready: number; published: number; working: number; failed: number };

/** The Clipper summary, or null when nothing waits on anyone (no job, or only clips already published). */
export function clipperSummary(c: ClipperPulse | null | undefined): ClipperSummary | null {
  if (!c) return null;
  const working = c.running + c.queued;
  if (!c.review && !c.readyToPost && !working && !c.failed) return null;
  return { review: c.review, ready: c.readyToPost, published: c.published, working, failed: c.failed };
}

/**
 * A KPI sparkline starts on the same day as Views over time: the first day with real numbers (`known`), so days
 * before the first sync are not drawn as a flat zero. At least two points stay, and with nothing known the
 * series is kept as it is (the card already reads "-"). R1619: a missed day after that is left out, not drawn as 0.
 */
export function fromFirstKnown<T>(data: readonly T[], known: readonly boolean[] | undefined): T[] {
  const i = known ? known.indexOf(true) : -1;
  if (!known || i < 0) return [...data];
  const last = known.lastIndexOf(true);
  const kept = data.filter((_, n) => n >= i && (known[n] || n > last));
  return kept.length >= 2 ? kept : data.slice(Math.min(i, Math.max(0, data.length - 2)));
}

/** Gap the x-axis labels need: a weekday ("Tue") or a date ("Dec 22") at 12 px, with air either side. */
const TICK_GAP = { day: 44, date: 58 };

/**
 * The days the Views over time x-axis labels. Up to 7 days, every day while each gets TICK_GAP.day, else every
 * other day; longer ranges get up to 6 evenly spaced dates, fewer when the plot is too narrow for them. The first
 * and last day are always labelled.
 */
export function axisTicks(n: number, days: number, plotW: number): number[] {
  if (n <= 1) return n === 1 ? [0] : [];
  if (days <= 7) {
    const step = plotW / (n - 1) >= TICK_GAP.day ? 1 : 2;
    const at = Array.from({ length: n }, (_, i) => i).filter((i) => i % step === 0);
    if (at[at.length - 1] !== n - 1) at[at.length - 1] = n - 1;
    return at;
  }
  const k = Math.max(2, Math.min(6, n, Math.floor(plotW / TICK_GAP.date) + 1));
  return Array.from({ length: k }, (_, j) => Math.round((j / (k - 1)) * (n - 1)));
}
