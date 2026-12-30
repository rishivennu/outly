/**
 * R1290: which desktop navigation the studio (and admin) shows. "sidebar" is the collapsible rail as it was;
 * "dock" is the floating macOS style dock along the bottom. The admin picks the default in Admin > Dashboard style;
 * with `userSwitch` on, each person picks their own in Settings > Personalization, and that pick (a cookie) wins on
 * their browser. Phones are the same in both: the tab bar and the drawer.
 */
import { isUiStyle, type GlassIntroState, type UiStyle } from "./ui-style";
import { parseDock, parseDockIntro, type DockIntro, type DockPrefs } from "./client/dock-core";

export const NAV_STYLES = ["sidebar", "dock"] as const;
export type NavStyle = (typeof NAV_STYLES)[number];
export interface NavConfig {
  style: NavStyle;
  userSwitch: boolean;
}
export const NAV_DEFAULT: NavConfig = { style: "sidebar", userSwitch: true };
export const NAV_COOKIE = "ol_nav";
/** How a pick was made, for the analytics event only. */
export const NAV_SOURCES = ["switcher", "settings", "intro"] as const;
export type NavSource = (typeof NAV_SOURCES)[number];
/** Bump when the dock changes enough to deserve a fresh "meet your new dock" card (R1291). */
export const NAV_INTRO_VERSION = 1;
export type NavIntroState = "dismissed" | "tried";

/**
 * R1291: the person's own UI preferences, one JSON column (User.uiPrefs) so a pick follows them to every device.
 * `nav` is their navigation; `navTried` is set the first time they ever choose the dock, so the introduction never
 * comes back after they switch away again; `navIntro` remembers the card's outcome for one NAV_INTRO_VERSION.
 */
export interface UiPrefs {
  v: 1;
  nav?: NavStyle;
  navTried?: boolean;
  navIntro?: { v: number; state: NavIntroState; at: string };
  /** R1475: the day-1 feedback card was answered ("done") or closed ("dismissed"); either way it never comes back. */
  feedback?: { state: "done" | "dismissed"; at: string };
  /** R1493: the numeric id of the person's LinkedIn company Page, for "Post to company page" (lib/social/linkedin-page). */
  liPage?: string;
  /** R1501: classic or Liquid Glass (lib/ui-style.ts). Absent = classic. */
  ui?: UiStyle;
  /** R1501: set the first time they turn the glass on, so the "Try Liquid Glass" card never returns after they go back. */
  glassTried?: boolean;
  /** R1501: the "Try Liquid Glass" card's outcome for one GLASS_INTRO_VERSION. */
  glassIntro?: { v: number; state: GlassIntroState; at: string };
  /** R1603: the Calendar quick bar's last platform and profiles, per workspace (owner id), newest last, at most CAL_PICKS_MAX. */
  calPick?: CalPick[];
  /** R1620: the phone dock (mode, quick action, motion, look; lib/client/dock-core.ts), stamped with when it changed. */
  dock?: DockPrefs;
  /** R1620: the dock announcement's answer for one DOCK_INTRO_VERSION, so no device shows it again. */
  dockIntro?: DockIntro;
  /** R1623: the answer to "Never miss a milestone." for one NOTIFY_INTRO_VERSION, so no device shows it again. */
  notifyIntro?: { v: number; state: NotifyIntroState; at: string };
  /** R1624: Home's Needs attention items this person put away, per workspace, newest last, at most HUSH_MAX. */
  hush?: Hush[];
}
/**
 * R1624: one item put away on Home. `key` is the item (a destination or an account), `mark` the exact trouble it was
 * in then (lib/posts/issues-core issueMark), so the same item comes back when it breaks again in a new way.
 */
export type Hush = { owner: string; key: string; mark: string };
export const HUSH_MAX = 80;
const HUSH_KEY = /^[at]:[A-Za-z0-9_-]{1,64}$/;
const HUSH_MARK = /^[A-Za-z0-9_:.-]{1,80}$/;
export function hushOf(v: unknown): Hush | null {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || typeof o.owner !== "string" || !PICK_ID.test(o.owner)) return null;
  if (typeof o.key !== "string" || !HUSH_KEY.test(o.key) || typeof o.mark !== "string" || !HUSH_MARK.test(o.mark)) return null;
  return { owner: o.owner, key: o.key, mark: o.mark };
}
/** Bump when the notifications change enough to deserve a fresh introduction. */
export const NOTIFY_INTRO_VERSION = 1;
export const NOTIFY_INTRO_STATES = ["dismissed", "enabled", "customized"] as const;
export type NotifyIntroState = (typeof NOTIFY_INTRO_STATES)[number];
/** Due a day after joining: on the first visit the tour and the setup steps already ask about notifications. */
export const notifyIntroDue = (p: UiPrefs, joinedAt: Date | string, now = new Date()) => (p.notifyIntro?.v ?? 0) < NOTIFY_INTRO_VERSION && now.getTime() - new Date(joinedAt).getTime() > 864e5;
export type CalPick = { owner: string; platform: string | null; accounts: string[] };
export const CAL_PICKS_MAX = 5;
const PICK_ID = /^[A-Za-z0-9_-]{1,64}$/;
export function calPickOf(v: unknown): CalPick | null {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || typeof o.owner !== "string" || !PICK_ID.test(o.owner)) return null;
  const platform = typeof o.platform === "string" && /^[a-z]{1,20}$/.test(o.platform) ? o.platform : null;
  const accounts = Array.isArray(o.accounts) ? [...new Set(o.accounts.filter((x): x is string => typeof x === "string" && PICK_ID.test(x)))].slice(0, 100) : [];
  return { owner: o.owner, platform, accounts };
}
export const UI_PREFS_EMPTY: UiPrefs = { v: 1 };

export function parseUiPrefs(raw: string | null | undefined): UiPrefs {
  if (!raw) return { ...UI_PREFS_EMPTY };
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    if (!o || typeof o !== "object") return { ...UI_PREFS_EMPTY };
    const out: UiPrefs = { v: 1 };
    if (isNavStyle(o.nav)) out.nav = o.nav;
    if (o.navTried === true) out.navTried = true;
    const i = o.navIntro as Record<string, unknown> | undefined;
    if (i && typeof i === "object" && typeof i.v === "number" && (i.state === "dismissed" || i.state === "tried"))
      out.navIntro = { v: i.v, state: i.state, at: typeof i.at === "string" ? i.at : "" };
    const f = o.feedback as Record<string, unknown> | undefined;
    if (f && typeof f === "object" && (f.state === "done" || f.state === "dismissed")) out.feedback = { state: f.state, at: typeof f.at === "string" ? f.at : "" };
    if (typeof o.liPage === "string" && /^\d{3,20}$/.test(o.liPage)) out.liPage = o.liPage;
    if (isUiStyle(o.ui)) out.ui = o.ui;
    if (o.glassTried === true) out.glassTried = true;
    const g = o.glassIntro as Record<string, unknown> | undefined;
    if (g && typeof g === "object" && typeof g.v === "number" && (g.state === "dismissed" || g.state === "tried"))
      out.glassIntro = { v: g.v, state: g.state, at: typeof g.at === "string" ? g.at : "" };
    if (Array.isArray(o.calPick)) {
      const picks = o.calPick.map(calPickOf).filter((x): x is CalPick => !!x).slice(-CAL_PICKS_MAX);
      if (picks.length) out.calPick = picks;
    }
    if (o.dock && typeof o.dock === "object" && !Array.isArray(o.dock)) out.dock = parseDock(o.dock);
    const di = parseDockIntro(o.dockIntro);
    if (di) out.dockIntro = di;
    const ni = o.notifyIntro as Record<string, unknown> | undefined;
    if (ni && typeof ni === "object" && typeof ni.v === "number" && (NOTIFY_INTRO_STATES as readonly unknown[]).includes(ni.state))
      out.notifyIntro = { v: ni.v, state: ni.state as NotifyIntroState, at: typeof ni.at === "string" ? ni.at : "" };
    if (Array.isArray(o.hush)) {
      const hush = o.hush.map(hushOf).filter((x): x is Hush => !!x).slice(-HUSH_MAX);
      if (hush.length) out.hush = hush;
    }
    return out;
  } catch {
    return { ...UI_PREFS_EMPTY };
  }
}

export const serializeUiPrefs = (p: UiPrefs): string => JSON.stringify({ ...p, v: 1 });

/**
 * Whether this person should meet the dock (R1291): they are on the sidebar, the admin lets people switch, they have
 * never tried the dock, and they have not already answered this version's card.
 */
export function introEligible(o: { style: NavStyle; canSwitch: boolean; prefs: UiPrefs }): boolean {
  if (o.style !== "sidebar" || !o.canSwitch) return false;
  if (o.prefs.navTried || o.prefs.nav === "dock") return false;
  return o.prefs.navIntro?.v !== NAV_INTRO_VERSION;
}

/**
 * Room the floating dock needs under the page on desktop, so the last card scrolls clear of it. Keyed on the frame's
 * data-nav (R1291) so a switch takes effect at once, without the server re-rendering the page.
 */
export const DOCK_MAIN_PAD = "lg:pb-0 lg:[[data-nav=dock]_&]:pb-[calc(var(--sa-b)+96px)]";

/**
 * R1485: a bar pinned to the foot of a studio page (Create's actions, the batch planners, the library's selection
 * bar) sits 8px over the floating dock on desktop instead of under it. The dock is 72px tall at max(16px, safe area).
 */
export const DOCK_BAR_LIFT = "lg:[[data-nav=dock]_&]:bottom-[calc(max(16px,var(--sa-b))+80px)]";

export const isNavStyle = (v: unknown): v is NavStyle => typeof v === "string" && (NAV_STYLES as readonly string[]).includes(v);

export function normalizeNav(c: Partial<NavConfig> | null | undefined): NavConfig {
  return {
    style: isNavStyle(c?.style) ? c!.style : NAV_DEFAULT.style,
    userSwitch: typeof c?.userSwitch === "boolean" ? c.userSwitch : NAV_DEFAULT.userSwitch,
  };
}

/**
 * The layout this person gets: their saved pick (any device) first, then this browser's cookie (a pick from before
 * R1291 saved them), then the workspace default. A pick only counts while the admin lets people switch.
 */
export function resolveNav(cfg: NavConfig, cookie: string | null | undefined, saved?: NavStyle | null): NavStyle {
  if (!cfg.userSwitch) return cfg.style;
  if (isNavStyle(saved)) return saved;
  return isNavStyle(cookie) ? cookie : cfg.style;
}
