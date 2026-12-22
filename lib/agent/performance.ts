import "server-only";
import { db } from "../db";
import { STORED_KEYS, type StoredKey } from "../insights/stored";
import { targetsInScope, type FoundPost, type Who } from "./posts";

/**
 * R1568 Outlly Agent 2.0: which posts did best, from the numbers Outlly already holds (TargetMetric, written by the
 * insights sync). Nothing here asks a platform, and a model never ranks: the order is views first, then likes,
 * comments, shares and saves. TargetMetric rows are increases (R1485), so a total is the sum of the rows above zero,
 * the same reading lib/insights/stored.ts and the Content list use. Practice destinations have no real numbers and
 * never count.
 */

export type Totals = Record<StoredKey, number>;
export type RankedPost = { post: FoundPost; totals: Totals; /** What the order was decided by. */ by: "views" | "engagement" };

const CHUNK = 500;
const zero = (): Totals => ({ views: 0, likes: 0, comments: 0, shares: 0, saves: 0 });
export const engagementOf = (t: Totals) => t.likes + t.comments + t.shares + t.saves;

async function sumBy(targetIds: string[], key: StoredKey): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let i = 0; i < targetIds.length; i += CHUNK) {
    const where = { targetId: { in: targetIds.slice(i, i + CHUNK) }, [key]: { gt: 0 } };
    const rows = await db.targetMetric.groupBy({ by: ["targetId"], where, _sum: { [key]: true } as Record<StoredKey, true> });
    for (const r of rows) out.set(r.targetId, (r._sum as Partial<Totals>)[key] ?? 0);
  }
  return out;
}

/** Stored totals per destination, increases only. */
export async function totalsFor(targetIds: string[]): Promise<Map<string, Totals>> {
  const ids = [...new Set(targetIds)];
  const out = new Map<string, Totals>(ids.map((id) => [id, zero()]));
  if (!ids.length) return out;
  const sums = await Promise.all(STORED_KEYS.map((k) => sumBy(ids, k)));
  STORED_KEYS.forEach((k, i) => {
    for (const [id, v] of sums[i]!) out.get(id)![k] = v;
  });
  return out;
}

/**
 * The posts with numbers, best first. Only destinations this turn may read count (the member's accounts, the agent
 * settings, the asked platforms), and never a practice one. A post with no numbers at all is left out: it is not
 * "the worst", it is unmeasured. `measured` says how many posts had numbers.
 */
export async function rankPosts(who: Pick<Who, "scope" | "settings">, posts: FoundPost[], q: Parameters<typeof targetsInScope>[2] = {}, take = 10): Promise<{ ranked: RankedPost[]; measured: number }> {
  const targetPost = new Map<string, string>();
  for (const p of posts) for (const t of targetsInScope(who, p, q)) targetPost.set(t.id, p.id);
  const ids = [...targetPost.keys()];
  if (!ids.length) return { ranked: [], measured: 0 };
  const practice = new Set<string>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    for (const t of await db.postTarget.findMany({ where: { id: { in: ids.slice(i, i + CHUNK) }, practice: true }, select: { id: true } })) practice.add(t.id);
  }
  const real = ids.filter((id) => !practice.has(id));
  const totals = await totalsFor(real);
  const byPost = new Map<string, Totals>();
  for (const [id, t] of totals) {
    const sum = byPost.get(targetPost.get(id)!) ?? zero();
    for (const k of STORED_KEYS) sum[k] += t[k];
    byPost.set(targetPost.get(id)!, sum);
  }
  const measured = posts.filter((p) => {
    const t = byPost.get(p.id);
    return !!t && (t.views > 0 || engagementOf(t) > 0);
  });
  // Views decide when any post has them; a set of posts with none (a platform that reports no views) falls back to engagement.
  const by: RankedPost["by"] = measured.some((p) => byPost.get(p.id)!.views > 0) ? "views" : "engagement";
  const score = (p: FoundPost) => (by === "views" ? byPost.get(p.id)!.views : engagementOf(byPost.get(p.id)!));
  const when = (p: FoundPost) => (p.publishedAt ?? p.scheduledAt)?.getTime() ?? 0;
  const ranked = measured
    .sort((a, b) => score(b) - score(a) || engagementOf(byPost.get(b.id)!) - engagementOf(byPost.get(a.id)!) || when(b) - when(a) || a.id.localeCompare(b.id))
    .slice(0, Math.max(1, take))
    .map((post) => ({ post, totals: byPost.get(post.id)!, by }));
  return { ranked, measured: measured.length };
}

const num = (n: number) => n.toLocaleString("en-US");

/** "12,340 views", or "230 likes, comments, shares and saves" when the platforms gave no views. */
export function scoreWords(r: Pick<RankedPost, "totals" | "by">): string {
  if (r.by === "views") return `${num(r.totals.views)} ${r.totals.views === 1 ? "view" : "views"}`;
  return `${num(engagementOf(r.totals))} likes, comments, shares and saves`;
}
