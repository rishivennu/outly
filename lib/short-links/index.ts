import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { HttpError } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { siteUrl } from "@/lib/site-url";
import { isBotAgent } from "@/lib/auto-replies/core";
import { bumpDay } from "@/lib/bio";
import { TAP_WINDOW_MS, cleanBioUrl, dayKey, lastDays, series } from "@/lib/bio/core";
import { MAX_SHORT_LINKS, SHORT_CODE_RE, capWords, linkName, makeCode, replaceLinks, shortCap, shortUrl, trackable } from "./core";

/**
 * R1458: tracked short links, the server half. A link belongs to the studio (the owner's id, which is the session
 * user for members too, lib/auth). Taps are counted in LinkStatDay (kind "short-tap", refId = the link's id).
 */

const site = () => siteUrl().replace(/\/$/, "");
/** Postgres search is case-sensitive unless asked; SQLite (tests, local) already ignores case. */
const ci = (process.env.DATABASE_URL ?? "").startsWith("postgres") ? { mode: "insensitive" as const } : {};

/** How many short links this studio may keep (fewer for a new account, lib/short-links/core.ts shortCap). */
async function capOf(userId: string) {
  const u = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { createdAt: true, emailVerifiedAt: true } });
  return shortCap(u);
}

/** One row with a fresh code. A clash on the random code (1 in 78 billion) just draws again. */
async function insertShort(userId: string, url: string, label: string | null, source: string) {
  for (let i = 0; ; i++) {
    try {
      return await db.shortLink.create({ data: { userId, code: makeCode(), url, label, source }, select: { id: true, code: true, url: true } });
    } catch (e) {
      if (i < 4 && e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") continue;
      throw e;
    }
  }
}

/**
 * After writing: still within the cap? Checked again once the rows exist, so requests racing each other can't
 * pass the cap together. Over it, the new rows go again and the person reads why.
 */
async function keepWithinCap(userId: string, cap: number, made: string[]) {
  if ((await db.shortLink.count({ where: { userId } })) <= cap) return;
  await db.shortLink.deleteMany({ where: { id: { in: made }, userId } });
  throw new HttpError(400, capWords(cap), "LIMIT");
}

/** A new short link. */
export async function createShort(userId: string, url: string, label: string | null, source: string) {
  const cap = await capOf(userId);
  if ((await db.shortLink.count({ where: { userId } })) >= cap) throw new HttpError(400, capWords(cap), "LIMIT");
  const l = await insertShort(userId, url, label, source);
  await keepWithinCap(userId, cap, [l.id]);
  return l;
}

/**
 * Create's "Track links": every usable https link in the text gets its own new short link (so this post's taps are
 * its own), the same link twice in one text shares one. Links that can't be used are left as typed. All or nothing:
 * if one can't be made, the ones already made go again. `swaps` lets the editor apply the change to a caption that
 * was typed into while this ran.
 */
export async function shortenText(userId: string, text: string, platform: string | null) {
  const found = trackable(text, site());
  if (found.length === 0) return { text, made: 0, swaps: [] as { raw: string; short: string }[] };
  const cap = await capOf(userId);
  if ((await db.shortLink.count({ where: { userId } })) + found.length > cap) throw new HttpError(400, capWords(cap), "LIMIT");
  const map = new Map<string, string>();
  const ids: string[] = [];
  try {
    for (const f of found) {
      const l = await insertShort(userId, f.url, null, platform ? `create:${platform}` : "create");
      ids.push(l.id);
      map.set(f.raw, shortUrl(site(), l.code));
    }
  } catch (e) {
    await db.shortLink.deleteMany({ where: { id: { in: ids }, userId } }).catch(() => {});
    throw e;
  }
  await keepWithinCap(userId, cap, ids);
  return { text: replaceLinks(text, site(), map), made: map.size, swaps: [...map].map(([raw, short]) => ({ raw, short })) };
}

export interface ShortLinkRow {
  id: string;
  code: string;
  short: string;
  url: string;
  label: string;
  named: boolean;
  source: string | null;
  enabled: boolean;
  blocked: boolean;
  blockedNote: string | null;
  clicks: number;
  last30: number;
  createdAt: string;
  /** The day it was made, in the creator's time zone (YYYY-MM-DD). */
  createdDay: string;
}

export interface ShortLinksView {
  links: ShortLinkRow[];
  chart: { day: string; n: number }[];
  total30: number;
  max: number;
}

/** The Links tab: newest first, each with its taps in the last 30 days (the creator's days), and the daily chart. */
export async function shortLinks(userId: string, tz: string): Promise<ShortLinksView> {
  const days = lastDays(30, tz);
  const [rows, stats, cap] = await Promise.all([
    db.shortLink.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: MAX_SHORT_LINKS, select: { id: true, code: true, url: true, label: true, source: true, enabled: true, blockedAt: true, blockedNote: true, clicks: true, createdAt: true } }),
    db.linkStatDay.findMany({ where: { userId, kind: "short-tap", day: { gte: days[0] } }, select: { refId: true, day: true, n: true } }),
    capOf(userId),
  ]);
  const per = new Map<string, number>();
  for (const s of stats) per.set(s.refId, (per.get(s.refId) ?? 0) + s.n);
  const all = series(stats, days);
  return {
    links: rows.map((r) => ({
      id: r.id,
      code: r.code,
      short: shortUrl(site(), r.code),
      url: r.url,
      label: r.label || linkName(r.url),
      named: !!r.label,
      source: r.source,
      enabled: r.enabled,
      blocked: !!r.blockedAt,
      blockedNote: r.blockedNote,
      clicks: r.clicks,
      last30: per.get(r.id) ?? 0,
      createdAt: r.createdAt.toISOString(),
      createdDay: dayKey(r.createdAt, tz),
    })),
    chart: all.days,
    total30: all.total,
    max: cap,
  };
}

/** A tap on /l/<code>. Off, turned off by an admin, or an account on hold: the home page, not counted. */
export async function tapShort(code: string, visitor: string, ua: string | null): Promise<{ to: string; counted: boolean }> {
  const home = site() + "/";
  const c = code.toLowerCase();
  if (!SHORT_CODE_RE.test(c)) return { to: home, counted: false };
  const l = await db.shortLink.findUnique({ where: { code: c }, select: { id: true, url: true, enabled: true, blockedAt: true, userId: true, user: { select: { timezone: true, suspendedAt: true } } } });
  if (!l || !l.enabled || l.blockedAt || l.user.suspendedAt) return { to: home, counted: false };
  // Checked again on the way out (R1457 review), so a row written some other way can never be an open redirect.
  const to = cleanBioUrl(l.url, site());
  if (!to) return { to: home, counted: false };
  if (isBotAgent(ua) || !rateLimit(`short-tap:${l.id}:${visitor}`, 1, TAP_WINDOW_MS).ok) return { to, counted: false };
  await db.shortLink.update({ where: { id: l.id }, data: { clicks: { increment: 1 }, lastTapAt: new Date() } });
  await bumpDay("short-tap", l.id, l.userId, dayKey(new Date(), l.user.timezone));
  return { to, counted: true };
}

/** Admin, Links: the newest short links (or the ones matching a search), with who made them. */
export async function adminShortLinks(q?: string, take = 100) {
  const s = q?.trim().toLowerCase();
  const rows = await db.shortLink.findMany({
    where: s ? { OR: [{ code: s }, { url: { contains: s, ...ci } }, { user: { OR: [{ email: { contains: s, ...ci } }, { handle: { contains: s } }] } }] } : {},
    orderBy: { createdAt: "desc" },
    take,
    select: { id: true, code: true, url: true, label: true, enabled: true, blockedAt: true, blockedBy: true, blockedNote: true, clicks: true, createdAt: true, user: { select: { name: true, email: true, suspendedAt: true } } },
  });
  return rows.map((r) => ({ ...r, blockedAt: r.blockedAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString(), short: shortUrl(site(), r.code), suspended: !!r.user.suspendedAt }));
}
