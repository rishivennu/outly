import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { fmtHandle } from "@/lib/handle";
import { cardLinks, parseProfileLinks, publicLinks } from "@/lib/profile-card-core";
import { isPracticeAccount } from "@/lib/social/registry";
import { rateLimit } from "@/lib/rate-limit";
import { isBotAgent } from "@/lib/auto-replies/core";
import { siteUrl } from "@/lib/site-url";
import { DEFAULT_THEME, TAP_WINDOW_MS, VIEW_WINDOW_MS, bioPath, cleanBioUrl, dayKey, lastDays, series, tapHref, themeOf, type BioPublicView } from "./core";

/**
 * R1457: the link-in-bio page, the server half. Reads and counts only; the API routes under /api/settings/bio
 * change it (owner only: members are kept out of /api/settings by lib/team/roles.ts).
 */

/** Postgres search is case-sensitive unless asked; SQLite (tests, local) already ignores case. */
const ci = (process.env.DATABASE_URL ?? "").startsWith("postgres") ? { mode: "insensitive" as const } : {};

const LINK_SELECT = { id: true, label: true, url: true, position: true, enabled: true, clicks: true } as const;

/** Everything a visitor may see, or null when the page must answer 404 (no page, not published, turned off by an admin, account on hold). */
export async function publicBio(handle: string): Promise<BioPublicView | null> {
  const u = await db.user.findUnique({
    where: { handle },
    select: {
      id: true, name: true, email: true, avatar: true, handle: true, bio: true, niche: true, banner: true, profileLinks: true, suspendedAt: true,
      bioPage: { select: { publishedAt: true, blockedAt: true, theme: true, showSocial: true, links: { where: { enabled: true }, orderBy: { position: "asc" }, select: { id: true, label: true } } } },
    },
  });
  const p = u?.bioPage;
  if (!u || !u.handle || !p || !p.publishedAt || p.blockedAt || u.suspendedAt) return null;
  let socials: BioPublicView["socials"] = [];
  if (p.showSocial) {
    const accounts = await db.socialAccount.findMany({ where: { userId: u.id, status: "connected" }, orderBy: { createdAt: "asc" }, select: { id: true, platform: true, username: true, platformUserId: true } });
    socials = publicLinks(cardLinks(accounts.filter((a) => !isPracticeAccount(a)), parseProfileLinks(u.profileLinks))).map((l) => ({ platform: l.platform, url: l.url!, label: l.label }));
  }
  return {
    handle: u.handle,
    name: u.name,
    bio: u.bio,
    niche: u.niche,
    avatar: u.avatar,
    seed: u.email,
    banner: u.banner,
    theme: themeOf(p.theme).id,
    socials,
    links: p.links.map((l) => ({ id: l.id, label: l.label, href: tapHref(l.id) })),
  };
}

export interface BioEditorView {
  handle: string | null;
  name: string;
  url: string | null;
  published: boolean;
  blocked: boolean;
  blockedNote: string | null;
  theme: string;
  showSocial: boolean;
  views: number;
  links: { id: string; label: string; url: string; enabled: boolean; clicks: number }[];
  /** The last 30 days in the creator's time zone. */
  chart: { views: { day: string; n: number }[]; taps: { day: string; n: number }[]; viewTotal: number; tapTotal: number };
  preview: BioPublicView | null;
}

/** The editor's state. A creator who never opened the page gets the defaults (nothing is written until they change something). */
export async function bioEditor(userId: string): Promise<BioEditorView> {
  const u = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { name: true, email: true, avatar: true, handle: true, bio: true, niche: true, banner: true, profileLinks: true, timezone: true, bioPage: { select: { publishedAt: true, blockedAt: true, blockedNote: true, theme: true, showSocial: true, views: true, links: { orderBy: { position: "asc" }, select: LINK_SELECT } } } },
  });
  const days = lastDays(30, u.timezone);
  const stats = await db.linkStatDay.findMany({ where: { userId, day: { gte: days[0] }, kind: { in: ["bio-view", "bio-tap"] } }, select: { kind: true, day: true, n: true } });
  const v = series(stats.filter((s) => s.kind === "bio-view"), days);
  const t = series(stats.filter((s) => s.kind === "bio-tap"), days);
  const p = u.bioPage;
  const accounts = await db.socialAccount.findMany({ where: { userId, status: "connected" }, orderBy: { createdAt: "asc" }, select: { id: true, platform: true, username: true, platformUserId: true } });
  const showSocial = p?.showSocial ?? true;
  const links = (p?.links ?? []).map((l) => ({ id: l.id, label: l.label, url: l.url, enabled: l.enabled, clicks: l.clicks }));
  return {
    handle: u.handle,
    name: u.name,
    url: u.handle ? siteUrl().replace(/\/$/, "") + bioPath(u.handle) : null,
    published: !!p?.publishedAt,
    blocked: !!p?.blockedAt,
    blockedNote: p?.blockedNote ?? null,
    theme: themeOf(p?.theme ?? DEFAULT_THEME).id,
    showSocial,
    views: p?.views ?? 0,
    links,
    chart: { views: v.days, taps: t.days, viewTotal: v.total, tapTotal: t.total },
    preview: {
      handle: u.handle ?? "yourname",
      name: u.name,
      bio: u.bio,
      niche: u.niche,
      avatar: u.avatar,
      seed: u.email,
      banner: u.banner,
      theme: themeOf(p?.theme).id,
      socials: showSocial ? publicLinks(cardLinks(accounts.filter((a) => !isPracticeAccount(a)), parseProfileLinks(u.profileLinks))).map((l) => ({ platform: l.platform, url: l.url!, label: l.label })) : [],
      links: links.filter((l) => l.enabled).map((l) => ({ id: l.id, label: l.label, href: l.url })),
    },
  };
}

/** The page row, made on first change. */
export const ensurePage = (userId: string) => db.bioPage.upsert({ where: { userId }, create: { userId }, update: {}, select: { userId: true, publishedAt: true } });

/** +1 on one day's counter. Two first hits in the same second can both try to create the row: the loser adds instead. */
export async function bumpDay(kind: string, refId: string, userId: string, day: string) {
  try {
    await db.linkStatDay.upsert({ where: { kind_refId_day: { kind, refId, day } }, create: { kind, refId, day, userId, n: 1 }, update: { n: { increment: 1 } } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      await db.linkStatDay.update({ where: { kind_refId_day: { kind, refId, day } }, data: { n: { increment: 1 } } }).catch(() => null);
    } else throw e;
  }
}

/** A visitor opened a page. Bots and link previews are not counted, and one visitor counts once per 30 minutes. */
export async function countView(handle: string, visitor: string, ua: string | null): Promise<boolean> {
  if (isBotAgent(ua)) return false;
  const u = await db.user.findUnique({ where: { handle }, select: { id: true, timezone: true, suspendedAt: true, bioPage: { select: { publishedAt: true, blockedAt: true } } } });
  if (!u?.bioPage?.publishedAt || u.bioPage.blockedAt || u.suspendedAt) return false;
  if (!rateLimit(`bio-view:${u.id}:${visitor}`, 1, VIEW_WINDOW_MS).ok) return false;
  await db.bioPage.update({ where: { userId: u.id }, data: { views: { increment: 1 } } });
  await bumpDay("bio-view", u.id, u.id, dayKey(new Date(), u.timezone));
  return true;
}

/**
 * Where a tap goes. A button that is off, gone, or on a page that is not live goes to the page itself (or the home
 * page when there is no page to show). A real person's tap counts once per button per 10 minutes.
 */
export async function tapTarget(linkId: string, visitor: string, ua: string | null): Promise<{ to: string; counted: boolean }> {
  const home = siteUrl().replace(/\/$/, "");
  const l = await db.bioLink.findUnique({ where: { id: linkId }, select: { id: true, url: true, enabled: true, userId: true, page: { select: { publishedAt: true, blockedAt: true, user: { select: { handle: true, timezone: true, suspendedAt: true } } } } } });
  if (!l) return { to: home + "/", counted: false };
  const owner = l.page.user;
  const live = !!l.page.publishedAt && !l.page.blockedAt && !owner.suspendedAt;
  if (!live) return { to: home + "/", counted: false };
  const page = owner.handle ? home + bioPath(owner.handle) : home + "/";
  if (!l.enabled) return { to: page, counted: false };
  // Checked again on the way out, so a row written some other way can never turn this into an open redirect.
  const to = cleanBioUrl(l.url, home);
  if (!to) return { to: page, counted: false };
  if (isBotAgent(ua) || !rateLimit(`bio-tap:${l.id}:${visitor}`, 1, TAP_WINDOW_MS).ok) return { to, counted: false };
  await db.bioLink.update({ where: { id: l.id }, data: { clicks: { increment: 1 } } });
  await bumpDay("bio-tap", l.id, l.userId, dayKey(new Date(), owner.timezone));
  return { to, counted: true };
}

/** Admin, Link pages: every page that was ever published, newest first. */
export async function adminLinkPages(q?: string, take = 100) {
  const rows = await db.bioPage.findMany({
    where: { OR: [{ publishedAt: { not: null } }, { blockedAt: { not: null } }], ...(q ? { user: { OR: [{ email: { contains: q, ...ci } }, { handle: { contains: q.toLowerCase() } }, { name: { contains: q, ...ci } }] } } : {}) },
    orderBy: { publishedAt: "desc" },
    take,
    select: { userId: true, publishedAt: true, blockedAt: true, blockedBy: true, blockedNote: true, views: true, theme: true, user: { select: { name: true, email: true, handle: true, suspendedAt: true } }, links: { select: { id: true, label: true, url: true, enabled: true, clicks: true }, orderBy: { position: "asc" } } },
  });
  return rows.map((r) => ({
    userId: r.userId,
    name: r.user.name,
    email: r.user.email,
    handle: r.user.handle,
    at: r.user.handle ? fmtHandle(r.user.handle) : null,
    publishedAt: r.publishedAt?.toISOString() ?? null,
    blockedAt: r.blockedAt?.toISOString() ?? null,
    blockedBy: r.blockedBy,
    blockedNote: r.blockedNote,
    suspended: !!r.user.suspendedAt,
    views: r.views,
    taps: r.links.reduce((s, l) => s + l.clicks, 0),
    links: r.links,
  }));
}
