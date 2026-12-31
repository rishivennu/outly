import "server-only";
import { db } from "../db";
import type { TargetInsights } from "../insights/post-core";
import { storedTotals } from "../insights/stored";
import { addTrail, GAIN_KEYS, keepAll, parseNumbers, parseTrail, POST_KEYS, stepPassed, type LiveKey, type Numbers } from "./core";

/**
 * R1629 Outlly Live, the writing side. No timer and no call to a platform lives here: the analytics sync, the insights
 * sheet and the account dashboards hand over every answer they get, it is kept as the last verified reading of that post
 * or account, and whoever has the Live page open is told to look again (rooms.ts).
 */

/* ------------------------------------------------------------ who listens in this process */

const g = globalThis as unknown as { __liveBus?: Map<string, Set<() => void>> };
const bus = (g.__liveBus ??= new Map());

/** Called when a number of this creator was read. Returns the way out. */
export function onLiveRead(userId: string, fn: () => void): () => void {
  const set = bus.get(userId) ?? new Set();
  set.add(fn);
  bus.set(userId, set);
  return () => {
    set.delete(fn);
    if (!set.size && bus.get(userId) === set) bus.delete(userId);
  };
}
export function liveRead(userId: string): void {
  for (const fn of [...(bus.get(userId) ?? [])]) {
    try {
      fn();
    } catch (e) {
      console.warn(`[live] ${(e as Error).message}`);
    }
  }
}

/* ------------------------------------------------------------ one answer about one post */

/** What an answer says in the words of this page. LinkedIn and X count a view as an impression. */
export function saidOf(r: Pick<TargetInsights, "platform" | "metrics">): Partial<Record<LiveKey, number>> {
  const m = r.metrics;
  const out: Partial<Record<LiveKey, number>> = {};
  for (const k of POST_KEYS) {
    const v = k === "watchMin" ? m.watchTimeMin : k === "impressions" ? (m.impressions ?? (r.platform === "linkedin" || r.platform === "x" ? m.views : undefined)) : m[k];
    if (typeof v === "number") out[k] = v;
  }
  return out;
}

/**
 * Keep the platform's answer. `step` = a counter just passed a milestone step, so the caller stores its history row now
 * instead of at the next ten-minute mark (lib/insights/post.ts snapshotTarget). Never throws: a reading is worth less
 * than the history and the milestones that come after it.
 */
export async function keepPostRead(r: TargetInsights, now = new Date()): Promise<{ step: boolean }> {
  try {
    if (r.status !== "live") return { step: false };
    const said = saidOf(r);
    if (!Object.keys(said).length) return { step: false };
    // The X sheet hands back numbers read hours ago with their own time; they must not count as read now.
    const asked = r.fetchedAt ? Date.parse(r.fetchedAt) : NaN;
    const at = Math.min(Number.isFinite(asked) ? asked : now.getTime(), now.getTime());
    const t = await db.postTarget.findUnique({ where: { id: r.targetId }, select: { practice: true, post: { select: { userId: true } }, live: true } });
    if (!t || t.practice || (t.live && t.live.readAt.getTime() >= at)) return { step: false };
    let had: Numbers = parseNumbers(t.live?.numbers);
    if (!t.live) {
      // The first answer kept: what was stored before this page existed is what it is compared with.
      const s = await storedTotals(r.targetId);
      if (s.rows) had = Object.fromEntries(GAIN_KEYS.filter((k) => s[k] > 0).map((k) => [k, { v: s[k], at: at - 1 }]));
    }
    const { numbers, changed } = keepAll(had, said, at);
    const views = numbers.views;
    const trail = views && !views.low ? addTrail(parseTrail(t.live?.trail), at, views.v) : null;
    const data = {
      numbers: JSON.stringify(numbers),
      ...(trail ? { trail: JSON.stringify(trail) } : {}),
      readAt: new Date(at),
      ...(changed.length || !t.live ? { changedAt: new Date(at) } : {}),
    };
    await db.liveReading.upsert({ where: { targetId: r.targetId }, create: { targetId: r.targetId, changedAt: new Date(at), ...data }, update: data });
    liveRead(t.post.userId);
    return { step: !!t.live && GAIN_KEYS.some((k) => stepPassed(k, had[k]?.v ?? null, numbers[k]?.v ?? null) !== null) };
  } catch (e) {
    console.warn(JSON.stringify({ evt: "live.keep_failed", target: r.targetId, error: (e as Error)?.message?.slice(0, 200) ?? "error" }));
    return { step: false };
  }
}

/** The follower count an account dashboard just got from the platform (lib/live/index.ts). Never throws. */
export async function keepAccountRead(accountId: string, followers: number | null | undefined, now = new Date()): Promise<void> {
  if (typeof followers !== "number" || !Number.isFinite(followers) || followers < 0) return;
  try {
    const at = now.getTime();
    const a = await db.socialAccount.findUnique({ where: { id: accountId }, select: { userId: true, live: true } });
    if (!a || (a.live && a.live.readAt.getTime() >= at)) return;
    const { numbers, changed } = keepAll(parseNumbers(a.live?.numbers), { followers }, at);
    const data = { numbers: JSON.stringify(numbers), readAt: now, ...(changed.length || !a.live ? { changedAt: now } : {}) };
    await db.liveReading.upsert({ where: { accountId }, create: { accountId, changedAt: now, ...data }, update: data });
    liveRead(a.userId);
  } catch (e) {
    console.warn(JSON.stringify({ evt: "live.keep_failed", account: accountId, error: (e as Error)?.message?.slice(0, 200) ?? "error" }));
  }
}
