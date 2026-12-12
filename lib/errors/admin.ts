import "server-only";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { HttpError } from "../http";
import { DAY_DAYS, GROUP_DAYS, HIT_DAYS, lastDays } from "./core";

/** R1460: what Admin, Errors shows, and marking a bug fixed. Capture is lib/errors/server.ts. */

const ci = (process.env.DATABASE_URL ?? "").startsWith("postgres") ? { mode: "insensitive" as const } : {};
export const ERROR_STATUSES = ["open", "resolved", "all"] as const;
export type ErrorStatus = (typeof ERROR_STATUSES)[number];
export const ERROR_KIND_FILTERS = ["all", "server", "browser"] as const;
export type ErrorKindFilter = (typeof ERROR_KIND_FILTERS)[number];
const DIGEST_RE = /^[A-Za-z0-9_-]{6,64}$/;

export interface ErrorRow {
  id: string;
  kind: string;
  source: string;
  title: string;
  stack: string | null;
  path: string | null;
  count: number;
  today: number;
  week: number;
  bars: number[]; // 14 UTC days, oldest first
  firstSeen: string;
  lastSeen: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  note: string | null;
  backAgain: boolean;
  hits: { at: string; path: string | null; digest: string | null; who: { name: string; email: string } | null }[];
}

export async function adminErrors(f: { status?: ErrorStatus; kind?: ErrorKindFilter; q?: string } = {}, now = new Date(), take = 100) {
  const status = f.status ?? "open";
  const kind = f.kind ?? "all";
  const q = f.q?.trim().slice(0, 120) || "";
  const where: Prisma.ErrorGroupWhereInput = {};
  if (status === "open") where.resolvedAt = null;
  if (status === "resolved") where.resolvedAt = { not: null };
  if (kind !== "all") where.kind = kind;
  if (q) {
    // "Ref abc123" from an error screen finds its bug; anything else searches the message, tag and page.
    const ref = q.replace(/^ref\s+/i, "");
    const byRef = DIGEST_RE.test(ref) ? (await db.errorHit.findMany({ where: { digest: ref }, select: { groupId: true }, take: 20 })).map((h) => h.groupId) : [];
    where.OR = [{ id: { in: byRef } }, { title: { contains: q, ...ci } }, { source: { contains: q.toLowerCase() } }, { path: { contains: q, ...ci } }];
  }
  const days = lastDays(14, now);
  const [rows, open, fresh, back] = await Promise.all([
    db.errorGroup.findMany({
      where,
      orderBy: { lastSeen: "desc" },
      take,
      include: {
        days: { where: { day: { gte: days[0] } } },
        hits: { orderBy: { at: "desc" }, take: 8, include: { user: { select: { name: true, email: true } } } },
      },
    }),
    db.errorGroup.count({ where: { resolvedAt: null } }),
    db.errorGroup.count({ where: { firstSeen: { gte: new Date(now.getTime() - 86_400_000) } } }),
    db.errorGroup.count({ where: { resolvedAt: null, reopenedAt: { not: null } } }),
  ]);
  const week = new Set(days.slice(-7));
  const list: ErrorRow[] = rows.map((r) => {
    const by = new Map(r.days.map((d) => [d.day, d.count]));
    return {
      id: r.id,
      kind: r.kind,
      source: r.source,
      title: r.title,
      stack: r.stack,
      path: r.path,
      count: r.count,
      today: by.get(days[days.length - 1]) ?? 0,
      week: r.days.filter((d) => week.has(d.day)).reduce((a, d) => a + d.count, 0),
      bars: days.map((d) => by.get(d) ?? 0),
      firstSeen: r.firstSeen.toISOString(),
      lastSeen: r.lastSeen.toISOString(),
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      resolvedBy: r.resolvedBy,
      note: r.note,
      backAgain: !r.resolvedAt && !!r.reopenedAt,
      hits: r.hits.map((h) => ({ at: h.at.toISOString(), path: h.path, digest: h.digest, who: h.user ? { name: h.user.name, email: h.user.email } : null })),
    };
  });
  return { rows: list, days, summary: { open, fresh, back } };
}

/** Mark a bug fixed (with an optional note) or open again. Audit-logged. */
export async function setErrorResolved(admin: { login: string; role: string }, id: string, resolved: boolean, note?: string | null) {
  const g = await db.errorGroup.findUnique({ where: { id }, select: { id: true, title: true, resolvedAt: true } });
  if (!g) throw new HttpError(404, "That error is gone (old ones are cleared after 90 days).", "NOT_FOUND");
  if (resolved === !!g.resolvedAt) return { changed: false };
  const clean = note?.trim().slice(0, 500) || null;
  await db.errorGroup.update({
    where: { id },
    data: resolved ? { resolvedAt: new Date(), resolvedBy: admin.login.slice(0, 120), note: clean, reopenedAt: null } : { resolvedAt: null, resolvedBy: null, reopenedAt: null },
  });
  await db.auditLog
    .create({ data: { actor: admin.login.slice(0, 120), actorRole: admin.role, action: resolved ? "error.resolve" : "error.reopen", targetType: "error", targetId: id, email: null, note: (clean ?? g.title).slice(0, 500) } })
    .catch(() => {});
  return { changed: true };
}

/** Housekeeping (the sweep): occurrences after 14 days, day counts after 30, bugs not seen for 90. */
export async function sweepErrors(now = new Date()) {
  const ago = (d: number) => new Date(now.getTime() - d * 86_400_000);
  const dayCut = lastDays(DAY_DAYS + 1, now)[0];
  const [hits, days, groups] = await Promise.all([
    db.errorHit.deleteMany({ where: { at: { lt: ago(HIT_DAYS) } } }),
    db.errorDay.deleteMany({ where: { day: { lt: dayCut } } }),
    db.errorGroup.deleteMany({ where: { lastSeen: { lt: ago(GROUP_DAYS) } } }),
  ]);
  return { hits: hits.count, days: days.count, groups: groups.count };
}
