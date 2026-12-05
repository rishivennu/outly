import { meterPct, meterText, type MeterView } from "./overview-core";

/** R1398: the Free limits the closing call to action on Billing may talk about (all capped on Free). */
const TIDE_KEYS = new Set(["posts", "ai", "ai-requests", "replies", "storage", "accounts", "x"]);

export type Tide = { key: string; label: string; text: string; pct: number; headline: string };

/**
 * The fullest Free limit, or null when none is at least half used (then there is nothing true and useful to say,
 * and the call to action stays away). The share is the person's own usage, never an invented number.
 */
export function tideFor(meters: readonly MeterView[]): Tide | null {
  let best: { m: MeterView; pct: number } | null = null;
  for (const m of meters) {
    if (!TIDE_KEYS.has(m.key) || m.locked || m.limit <= 0) continue;
    const pct = meterPct(m.used, m.limit, m.extra);
    if (!best || pct > best.pct) best = { m, pct };
  }
  if (!best || best.pct < 50) return null;
  const headline = best.pct >= 100 ? "You've reached a Free limit." : best.pct >= 80 ? "Your Free plan is nearly full." : "Your Free plan is filling up.";
  return { key: best.m.key, label: best.m.label, text: meterText(best.m), pct: best.pct, headline };
}

/** Where the water line sits, as a share of the card's height: 50% used is about half way, 100% stops short of the top. */
export const tideLevel = (pct: number) => Math.round(8 + Math.min(100, Math.max(0, pct)) * 0.82);
