/**
 * R1457: the link-in-bio page, the pure half (unit tested). A creator's public page lives at /@handle and shows their
 * name, picture, cover, bio, public profile links (the profile card, 1120) and their own buttons. Rules for what a
 * creator types, the themes, the /@handle route and the day keys for the small charts.
 */
import { HANDLE_MAX, HANDLE_MIN, HANDLE_RE, RESERVED_HANDLES } from "@/lib/handle-rules";

export const MAX_BIO_LINKS = 20;
export const BIO_LABEL_MAX = 60;
export const BIO_URL_MAX = 500;
/** How long one visitor counts as one view of a page, and one tap of a button. */
export const VIEW_WINDOW_MS = 30 * 60_000;
export const TAP_WINDOW_MS = 10 * 60_000;

export interface BioTheme {
  id: string;
  name: string;
  bg: string;
  fg: string;
  muted: string;
  /** Button fill, its text, and its edge. */
  btn: string;
  btnFg: string;
  edge: string;
  dark: boolean;
}

/** Contrast checked: text on bg and button text on button fill are at least 4.5:1 in every theme. */
export const BIO_THEMES: readonly BioTheme[] = [
  { id: "paper", name: "Paper", bg: "#f6f3ec", fg: "#1c1a17", muted: "#5d574d", btn: "#ffffff", btnFg: "#1c1a17", edge: "#ddd5c6", dark: false },
  { id: "ink", name: "Ink", bg: "#111114", fg: "#f4f4f5", muted: "#a1a1aa", btn: "#1f1f24", btnFg: "#f4f4f5", edge: "#34343c", dark: true },
  { id: "lime", name: "Lime", bg: "#0d0f0a", fg: "#f2f7e8", muted: "#a9b39a", btn: "#c6f432", btnFg: "#12160a", edge: "#c6f432", dark: true },
  { id: "sky", name: "Sky", bg: "#e8f2fc", fg: "#0f2135", muted: "#465a70", btn: "#1d5fa8", btnFg: "#ffffff", edge: "#1d5fa8", dark: false },
  { id: "rose", name: "Rose", bg: "#fbeef1", fg: "#3a1220", muted: "#77505d", btn: "#ffffff", btnFg: "#3a1220", edge: "#efc9d3", dark: false },
];
export const DEFAULT_THEME = "paper";
export const themeOf = (id: string | null | undefined): BioTheme => BIO_THEMES.find((t) => t.id === id) ?? BIO_THEMES[0];
export const isTheme = (id: string) => BIO_THEMES.some((t) => t.id === id);

/** The page's public address, path only. */
export const bioPath = (handle: string) => `/@${handle}`;

/** A handle that may own a page: the profile card's rules (3 to 30, lowercase letters, digits, dots, underscores). */
export const pageHandle = (h: string) =>
  h.length >= HANDLE_MIN && h.length <= HANDLE_MAX && HANDLE_RE.test(h) && !h.includes("..") && !RESERVED_HANDLES.has(h);

/**
 * What middleware does with a path. "/@name" is served by app/bio/[handle] (a folder cannot start with "@" in
 * Next: that is a parallel route slot). "/@Name" goes to the lowercase address so a page has one URL. "/bio/name"
 * typed by hand goes to "/@name". Anything else is not ours (null).
 */
export function bioRoute(pathname: string): { kind: "rewrite" | "redirect"; to: string } | null {
  const at = /^\/@([^/]+)\/?$/.exec(pathname);
  if (at) {
    let raw: string;
    try {
      raw = decodeURIComponent(at[1]);
    } catch {
      return null;
    }
    const h = raw.toLowerCase();
    if (!pageHandle(h)) return null;
    if (raw !== h || pathname.endsWith("/")) return { kind: "redirect", to: bioPath(h) };
    return { kind: "rewrite", to: `/bio/${h}` };
  }
  const direct = /^\/bio\/([^/]+)\/?$/.exec(pathname);
  if (direct) {
    const h = direct[1].toLowerCase();
    return pageHandle(h) ? { kind: "redirect", to: bioPath(h) } : null;
  }
  return null;
}

/** One line, no control characters, runs of spaces folded, cut to `max` characters (not UTF-16 units). */
export function cleanLabel(raw: string, max = BIO_LABEL_MAX): string {
  const t = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return [...t].slice(0, max).join("");
}

const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|(\d{1,3}\.){3}\d{1,3}|\[.*\])$/i;

/**
 * A button's address: https only (http is upgraded), a real public host name, no user name or password in it, at
 * most 500 characters. "shop.example.com/x" gets https:// in front. Links back into /api are refused, so a button
 * can't point at another button and count twice. Null when it can't be used.
 */
export function cleanBioUrl(raw: string, site?: string): string | null {
  const s = raw.trim();
  if (!s || s.length > BIO_URL_MAX) return null;
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  if (u.protocol === "http:") u.protocol = "https:";
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || PRIVATE_HOST.test(host) || host.endsWith(".")) return null;
  if (site) {
    try {
      const own = new URL(site).hostname.replace(/^www\./, "");
      if (host.replace(/^www\./, "") === own && u.pathname.startsWith("/api/")) return null;
    } catch {
      /* no site to compare */
    }
  }
  const out = u.toString();
  return out.length > BIO_URL_MAX ? null : out;
}

/** "2026-12-11" in the creator's time zone (UTC when the zone is unknown). */
export function dayKey(at: Date, tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** The last `n` day keys, oldest first, ending today in `tz`. */
export function lastDays(n: number, tz: string, now = new Date()): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(dayKey(new Date(now.getTime() - i * 864e5), tz));
  return [...new Set(out)];
}

/** Daily counts laid onto the last `n` days (missing days are 0), plus the total. */
export function series(rows: { day: string; n: number }[], days: string[]): { days: { day: string; n: number }[]; total: number } {
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.day, (by.get(r.day) ?? 0) + r.n);
  const out = days.map((day) => ({ day, n: by.get(day) ?? 0 }));
  return { days: out, total: out.reduce((s, d) => s + d.n, 0) };
}

/** Positions 0..n-1 in the order given; ids not on the page are dropped and missing ones keep their order after. */
export function reorder(current: { id: string; position: number }[], wanted: string[]): { id: string; position: number }[] {
  const have = [...current].sort((a, b) => a.position - b.position).map((l) => l.id);
  const set = new Set(have);
  const first = [...new Set(wanted)].filter((id) => set.has(id));
  const rest = have.filter((id) => !first.includes(id));
  return [...first, ...rest].map((id, position) => ({ id, position }));
}

/** What a visitor sees. Built on the server (lib/bio/index.ts), shown by components/bio/BioView.tsx. */
export interface BioPublicView {
  handle: string;
  name: string;
  bio: string | null;
  niche: string | null;
  avatar: string | null;
  /** Seed for the default picture when there is none. */
  seed: string;
  banner: string | null;
  theme: string;
  socials: { platform: string; url: string; label: string }[];
  links: { id: string; label: string; href: string }[];
}

/** The tap address for a button. */
export const tapHref = (linkId: string) => `/api/bio/go/${linkId}`;
