/**
 * R1479: the studio's Live tab, pure. Real people only, never padded, never simulated: people online now (seen in the
 * last 5 minutes, the same rule as lib/presence-core.ts), active today (last 24 hours) and active this week (last 7
 * days), plus one dot per country where someone was active this week. Countries only (from the network place,
 * lib/geo.ts), never a name, an email or a city.
 *
 * Small numbers say "A few" instead of an exact 1 to 4: still true, and a tiny exact count can point at a person.
 */
import { ONLINE_WINDOW_MS } from "../presence-core";

export const COMMUNITY_MIN = 5;
export const COMMUNITY_ONLINE_MS = ONLINE_WINDOW_MS;
export const COMMUNITY_DAY_MS = 24 * 60 * 60_000;
export const COMMUNITY_WEEK_MS = 7 * COMMUNITY_DAY_MS;
/** How often the open tab asks again. The server's copy is shared by everyone for a minute. */
export const COMMUNITY_REFRESH_MS = 60_000;

export type CountryCount = { cc: string; n: number };
export type CommunityStats = { online: number; today: number; week: number; countries: CountryCount[]; at: number };

/** One figure as the tab shows it: the exact number from COMMUNITY_MIN up, "A few" under it, nothing at zero. */
export type Figure = { value: number | null; text: string };
export type Dot = { cc: string; x: number; y: number; size: 1 | 2 | 3 };
export type CommunityView = {
  headline: string;
  online: Figure;
  today: Figure;
  week: Figure;
  /** "Creators in 4 countries this week", or null under two countries. */
  places: string | null;
  dots: Dot[];
};

const n0 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

export function figure(n: number): Figure {
  const v = n0(n);
  if (v >= COMMUNITY_MIN) return { value: v, text: v.toLocaleString("en-US") };
  return { value: null, text: v > 0 ? "A few" : "None yet" };
}

export function headline(online: number): string {
  const v = n0(online);
  if (v >= COMMUNITY_MIN) return `${v.toLocaleString("en-US")} people are online right now`;
  return v > 0 ? "A few people are online right now" : "It's quiet right now";
}

/** Dot size by how many were active there this week: under 5, 5 to 49, 50 and up. The count itself is never shown. */
export const dotSize = (n: number): 1 | 2 | 3 => (n >= 50 ? 3 : n >= COMMUNITY_MIN ? 2 : 1);

type Place = (cc: string) => { lat: number; lng: number } | null;
type Project = (lat: number, lng: number) => { x: number; y: number } | null;

/**
 * What the tab may show. `place` turns a country code into its rough centre (lib/geo-points.ts placePoint) and
 * `project` puts that on the dotted map (lib/marketing/facts-map.ts mapPoint); both are passed in so this stays pure.
 * Bigger figures never read lower than smaller ones (a person online now was active today and this week).
 */
export function communityView(s: CommunityStats | null | undefined, place: Place, project: Project): CommunityView {
  const online = n0(s?.online);
  const today = Math.max(n0(s?.today), online);
  const week = Math.max(n0(s?.week), today);
  const seen = new Map<string, number>();
  for (const c of s?.countries ?? []) {
    const cc = typeof c?.cc === "string" ? c.cc.trim().toUpperCase() : "";
    if (!/^[A-Z]{2}$/.test(cc) || cc === "XX" || cc === "T1") continue;
    seen.set(cc, (seen.get(cc) ?? 0) + n0(c.n));
  }
  const dots: Dot[] = [];
  for (const [cc, n] of seen) {
    if (n <= 0) continue;
    const p = place(cc);
    const xy = p ? project(p.lat, p.lng) : null;
    if (xy) dots.push({ cc, x: Math.round(xy.x * 100) / 100, y: Math.round(xy.y * 100) / 100, size: dotSize(n) });
  }
  dots.sort((a, b) => b.size - a.size || a.cc.localeCompare(b.cc));
  return {
    headline: headline(online),
    online: figure(online),
    today: figure(today),
    week: figure(week),
    places: dots.length >= 2 ? `Creators in ${dots.length} countries this week` : null,
    dots,
  };
}
