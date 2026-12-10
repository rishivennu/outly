import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { HttpError } from "../http";
import { entitlements, monthStart, periodKey } from "../billing/entitlements";
import { listPlans } from "../billing/plans";
import { minutesFor, serverClipsOf, type ClipAllowance, type ServerClips } from "./allowance-core";

/**
 * R1366: the monthly allowance of source minutes the server Clipper renders. ClipJob.clipMinutes/clipPeriod mark
 * what a job holds; the account's ledger is FeatureUse rows ("clip-minutes", ref "<jobId>:<minutes>") because they
 * belong to the user, so a deleted job keeps the minutes it used. Same period rule as the caption-video meter:
 * the UTC calendar month (periodKey("month")).
 */
const FEATURE = "clip-minutes";
const refOf = (jobId: string, minutes: number) => `${jobId}:${minutes}`.slice(0, 120);
const minutesOfRef = (ref: string) => {
  const n = Number(ref.slice(ref.lastIndexOf(":") + 1));
  return Number.isInteger(n) && n > 0 ? n : 0;
};
type Client = Pick<typeof db, "featureUse">;
const usedIn = async (c: Client, ownerId: string, period: string) =>
  (await c.featureUse.findMany({ where: { userId: ownerId, feature: FEATURE, period }, select: { ref: true } })).reduce((n, r) => n + minutesOfRef(r.ref), 0);

const nextMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

async function upgradeFor(limit: number): Promise<ClipAllowance["upgrade"]> {
  const plans = await listPlans().catch(() => []);
  const best = plans
    .filter((p) => p.state === "available" && (p.clipMinutes ?? 0) > limit)
    .sort((a, b) => a.priceMinor - b.priceMinor || a.sortOrder - b.sortOrder)[0];
  return best ? { slug: best.slug, name: best.name, clipMinutes: best.clipMinutes } : null;
}

export async function clipAllowance(ownerId: string, now = new Date()): Promise<ClipAllowance> {
  const e = await entitlements(ownerId).catch(() => null);
  const limit = Math.max(0, e?.clipMinutes ?? 0);
  const period = periodKey("month", now);
  const [used, upgrade] = await Promise.all([usedIn(db, ownerId, period), upgradeFor(limit)]);
  return {
    limit, used, left: Math.max(0, limit - used), period, resetsAt: nextMonth(monthStart(now)).toISOString(),
    planSlug: e?.planSlug ?? "free", planName: e?.planName ?? "Free", upgrade,
  };
}

export async function serverClipsFor(ownerId: string, rendererOn: boolean, job?: { id: string; durationSec: number | null; clipMinutes: number; clipPeriod: string | null }): Promise<ServerClips> {
  return serverClipsOf(await clipAllowance(ownerId), { rendererOn, job });
}

class OverLimit extends Error {
  constructor(public usedBefore: number) {
    super("over");
  }
}
/** Postgres serialization failures (P2034) and SQLite lock waits: the loser of a race simply tries again. */
export const retryable = (e: unknown) => {
  const code = (e as { code?: string } | null)?.code;
  return code === "P2034" || code === "P2028" || code === "P1008" || /database is locked|SQLITE_BUSY|write conflict|could not serialize/i.test(String((e as Error)?.message ?? ""));
};

export async function reserveClipMinutes(ownerId: string, jobId: string, now = new Date()): Promise<{ ok: true; minutes: number; booked: boolean } | { ok: false; state: "plan" | "quota"; clips: ServerClips }> {
  const job = await db.clipJob.findFirst({ where: { id: jobId, ownerId }, select: { id: true, durationSec: true, clipMinutes: true, clipPeriod: true } });
  if (!job) throw new HttpError(404, "That clip job no longer exists.", "NOT_FOUND");
  if (job.clipMinutes > 0) return { ok: true, minutes: job.clipMinutes, booked: false };
  const a = await clipAllowance(ownerId, now);
  if (a.limit <= 0) return { ok: false, state: "plan", clips: serverClipsOf(a, { rendererOn: true, job }) };
  const need = minutesFor(job.durationSec);
  for (let attempt = 0; ; attempt++) {
    try {
      // Write first, then count: on SQLite the write takes the lock so the next booking waits and then sees this
      // one; on Postgres (Serializable) two bookings that each count the other's row cannot both commit.
      const booked = await db.$transaction(
        async (tx) => {
          const w = await tx.clipJob.updateMany({ where: { id: jobId, ownerId, clipMinutes: 0 }, data: { clipMinutes: need, clipPeriod: a.period } });
          if (w.count === 0) return false;
          await tx.featureUse.deleteMany({ where: { userId: ownerId, feature: FEATURE, ref: { startsWith: `${jobId}:` } } });
          await tx.featureUse.create({ data: { userId: ownerId, feature: FEATURE, period: a.period, ref: refOf(jobId, need) } });
          const used = await usedIn(tx, ownerId, a.period);
          if (used > a.limit) throw new OverLimit(used - need);
          return true;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 10_000, timeout: 15_000 },
      );
      if (booked) return { ok: true, minutes: need, booked: true };
      const cur = await db.clipJob.findFirst({ where: { id: jobId, ownerId }, select: { clipMinutes: true } });
      return { ok: true, minutes: cur?.clipMinutes ?? need, booked: false };
    } catch (e) {
      if (e instanceof OverLimit) {
        const used = e.usedBefore;
        return { ok: false, state: "quota", clips: serverClipsOf({ ...a, used, left: Math.max(0, a.limit - used) }, { rendererOn: true, job }) };
      }
      if (attempt < 6 && retryable(e)) {
        await new Promise((r) => setTimeout(r, 20 + Math.random() * 60 * (attempt + 1)));
        continue;
      }
      throw e;
    }
  }
}

export async function releaseClipMinutes(ownerId: string, jobId: string): Promise<boolean> {
  const job = await db.clipJob.findFirst({ where: { id: jobId, ownerId }, select: { clipMinutes: true } });
  if (!job || job.clipMinutes <= 0) return false;
  const [clips, events] = await Promise.all([
    db.generatedClip.count({ where: { jobId, OR: [{ renderStatus: "rendered" }, { renderedAt: { not: null } }] } }),
    db.clipEvent.count({ where: { jobId, type: "render_rendered" } }),
  ]);
  if (clips + events > 0) return false;
  return db.$transaction(async (tx) => {
    const w = await tx.clipJob.updateMany({ where: { id: jobId, ownerId, clipMinutes: job.clipMinutes }, data: { clipMinutes: 0, clipPeriod: null } });
    if (w.count !== 1) return false;
    await tx.featureUse.deleteMany({ where: { userId: ownerId, feature: FEATURE, ref: { startsWith: `${jobId}:` } } });
    return true;
  });
}

export function clipLimitError(clips: ServerClips): HttpError {
  return new HttpError(402, clips.line, clips.state === "plan" ? "CLIP_PLAN" : "CLIP_QUOTA", { feature: "clips", upgrade: "/billing", serverClips: clips });
}
