import type { Platform } from "../domain";

/**
 * R1514: the Analytics navigation model, pure so the layout (server), the tab bar and the tests share it.
 * Primary views come first (Overview is the default), then one tab per platform that is really linked, in a fixed
 * priority order, then Links (tracked short links). A platform with nothing linked has no tab: the Overview lists it
 * with a Connect link instead, so no tab ever opens an empty dashboard by default.
 */
export const VIEWS = [
  { id: "overview", label: "Overview", title: "Overview" },
  { id: "performance", label: "Performance", title: "Performance" },
  { id: "audience", label: "Audience", title: "Audience" },
  { id: "content", label: "Content", title: "Content performance" },
  { id: "best-time", label: "Best time", title: "Best time to post" },
] as const;
export type ViewId = (typeof VIEWS)[number]["id"];

/** ?view= to a view; anything else (missing, unknown, too long) is the Overview. */
export function viewOf(v: unknown): ViewId {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" && s.length <= 16 && VIEWS.some((x) => x.id === s) ? (s as ViewId) : "overview";
}

/** The address for a view, keeping every other query param (a spike alert's ?account=) as it is. */
export function withView(search: string, id: ViewId): string {
  const q = new URLSearchParams(search);
  if (id === "overview") q.delete("view");
  else q.set("view", id);
  const s = q.toString();
  return `/analytics${s ? `?${s}` : ""}`;
}

export const viewHref = (v: ViewId) => (v === "overview" ? "/analytics" : `/analytics?view=${v}`);

/** Platform tabs, most used first; any platform not named here follows in its own order. */
export const PLATFORM_PRIORITY: readonly Platform[] = ["instagram", "youtube", "facebook", "tiktok", "linkedin", "x", "threads", "bluesky", "telegram"];

export type LinkState = "connected" | "reconnect";

export interface PlatformTab {
  platform: Platform;
  href: string;
  /** connected = at least one working account; reconnect = linked, but every account needs a sign-in again; none = only shown because it is the page open now. */
  state: LinkState | "none";
}

/**
 * R1625 (user, 12-30: "add the social platforms to the same dropdown"): which platforms are linked, read from the very
 * list the profiles bar shows, so the bar and the tabs (or the phone's menu) never name different platforms, and a
 * member of a team only gets the platforms they work on.
 */
export function platformsLinked(profiles: readonly { platform: Platform; status: string }[]): Partial<Record<Platform, LinkState>> {
  const out: Partial<Record<Platform, LinkState>> = {};
  for (const p of profiles) if (out[p.platform] !== "connected") out[p.platform] = p.status === "connected" ? "connected" : "reconnect";
  return out;
}

/**
 * The platform tabs: offered by the studio (live) and linked to this person (a working account, or one that needs a
 * reconnect, so the warning stays one tap away). `current` keeps the open platform's tab even when it is not linked,
 * so the bar always shows where you are.
 */
export function platformTabs(live: readonly Platform[], links: Partial<Record<Platform, LinkState>>, current: Platform | null = null): PlatformTab[] {
  const rank = (p: Platform) => {
    const i = PLATFORM_PRIORITY.indexOf(p);
    return i === -1 ? PLATFORM_PRIORITY.length + live.indexOf(p) : i;
  };
  const shown = live.filter((p) => links[p] || p === current);
  if (current && !shown.includes(current)) shown.push(current);
  return [...new Set(shown)].sort((a, b) => rank(a) - rank(b)).map((p) => ({ platform: p, href: `/analytics/${p}`, state: links[p] ?? "none" }));
}

/** R1629: Outlly Live, the rolling counters. Its own page under Analytics, so it is never read as a platform's name. */
export const LIVE_HREF = "/analytics/live";
export const LIVE_LABEL = "Live Counts";

/** Which tab is open: a platform path, Links, Live Counts, or one of the primary views on /analytics. */
export function activeTab(path: string, view: string | null): { kind: "view"; id: ViewId } | { kind: "platform"; platform: string } | { kind: "links" } | { kind: "live" } | null {
  if (path === "/analytics") return { kind: "view", id: viewOf(view) };
  if (path === "/analytics/links") return { kind: "links" };
  if (path === LIVE_HREF) return { kind: "live" };
  const m = /^\/analytics\/([a-z]+)$/.exec(path);
  return m ? { kind: "platform", platform: m[1] } : null;
}
