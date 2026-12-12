import "server-only";
import { z } from "zod";
import { db } from "../db";
import { cached, invalidate } from "../cache";
import { COMMUNITY_DAY_MS, COMMUNITY_ONLINE_MS, COMMUNITY_WEEK_MS, type CommunityStats } from "./core";

const SAMPLE = "@sample.outly.test"; // admin demo data (lib/admin/sample.ts) never counts, as in lib/presence.ts

/**
 * R1479: the Live tab's numbers. Three indexed counts on User.lastSeenAt and one group by country, shared by every
 * creator for a minute, so an open tab on every screen still costs four small queries a minute. Real accounts only:
 * no sample data, no suspended accounts. Countries come from the network place (User.locCountry), never a city.
 */
export function communityStats(): Promise<CommunityStats> {
  return cached("community-live", 60_000, async () => {
    const now = Date.now();
    const real = { NOT: { email: { endsWith: SAMPLE } }, suspendedAt: null };
    const since = (ms: number) => ({ ...real, lastSeenAt: { gte: new Date(now - ms) } });
    const [online, today, week, places] = await Promise.all([
      db.user.count({ where: since(COMMUNITY_ONLINE_MS) }),
      db.user.count({ where: since(COMMUNITY_DAY_MS) }),
      db.user.count({ where: since(COMMUNITY_WEEK_MS) }),
      db.user.groupBy({ by: ["locCountry"], where: { ...since(COMMUNITY_WEEK_MS), locCountry: { not: null } }, _count: { _all: true } }),
    ]);
    const countries = places.flatMap((p) => (p.locCountry ? [{ cc: p.locCountry, n: p._count._all }] : []));
    return { online, today, week, countries, at: now };
  });
}

/**
 * The admin switch (Admin > Social platforms, "Studio sections"). Ships OFF: with a handful of creators a live board
 * reads empty. A super admin who owns a studio sees the tab anyway, to try it. Setting "community:config".
 */
export const COMMUNITY_SETTING = "community:config";
export const CommunitySwitch = z.object({ on: z.boolean() }).strict();

export const communityOn = () =>
  cached(COMMUNITY_SETTING, 30_000, async (): Promise<boolean> => {
    const row = await db.setting.findUnique({ where: { key: COMMUNITY_SETTING } }).catch(() => null);
    if (!row) return false;
    try {
      return CommunitySwitch.parse(JSON.parse(row.value)).on;
    } catch {
      return false;
    }
  });

export async function saveCommunitySwitch(on: boolean) {
  const value = JSON.stringify({ on });
  await db.setting.upsert({ where: { key: COMMUNITY_SETTING }, create: { key: COMMUNITY_SETTING, value }, update: { value } });
  invalidate(COMMUNITY_SETTING);
  return on;
}
