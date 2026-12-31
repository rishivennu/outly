/*
 * R1629: who has Outlly Live open right now, in this process's memory. The analytics sync asks it which posts to read
 * sooner; nothing is ever read because of it outside that sync, so its cooldowns and caps still decide. A restart
 * forgets it and the open pages say so again within half a minute.
 */
type Watch = { at: number; posts: Map<string, number> };
const g = globalThis as unknown as { __liveWatch?: Map<string, Watch> };
const all = (g.__liveWatch ??= new Map());

/** An open page is heard at least every 30 s (its stream's heartbeat, or the board it asks for). */
export const WATCH_MS = 90_000;
/** A post open on its own Live screen, a post of the last two days, and a follower count, while somebody watches. */
export const OPEN_POST_MS = 4 * 60_000;
export const NEW_POST_MS = 10 * 60_000;
export const NEW_FOR_MS = 48 * 3600_000;
export const FOLLOWERS_MS = 20 * 60_000;
const POSTS_MAX = 5;

export function sawWatcher(userId: string, targetId: string | null = null, now = Date.now()): void {
  const w = all.get(userId) ?? { at: now, posts: new Map<string, number>() };
  w.at = now;
  for (const [id, at] of w.posts) if (now - at > WATCH_MS) w.posts.delete(id);
  if (targetId) {
    w.posts.delete(targetId);
    w.posts.set(targetId, now);
    // One person cannot make the sync hurry for more than a few posts at a time.
    while (w.posts.size > POSTS_MAX) w.posts.delete(w.posts.keys().next().value!);
  }
  all.set(userId, w);
  if (all.size > 2000) for (const [id, x] of all) if (now - x.at > WATCH_MS) all.delete(id);
}
export const isWatching = (userId: string, now = Date.now()) => now - (all.get(userId)?.at ?? -Infinity) <= WATCH_MS;
export function openPosts(userId: string, now = Date.now()): string[] {
  const w = all.get(userId);
  return w ? [...w.posts].filter(([, at]) => now - at <= WATCH_MS).map(([id]) => id) : [];
}
export const forgetWatchers = () => all.clear();

/** The longest a post may wait for its next read while somebody is watching; Infinity = as always. */
export function waitWhileWatched(o: { watching: boolean; open: boolean; publishedAt: number; now: number }): number {
  if (o.open) return OPEN_POST_MS;
  return o.watching && o.now - o.publishedAt < NEW_FOR_MS ? NEW_POST_MS : Infinity;
}
