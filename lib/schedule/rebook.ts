import "server-only";
import { db } from "../db";
import { enqueue } from "../queue";

/**
 * R1619 W10: one way to book a post at a time, used by the post editor (PATCH), the calendar move, the agent's
 * bulk move and launchPost. Before this each path built its own job and handled a queue error its own way: the
 * editor passed a negative delay and threw after the new time was already saved, the agent threw too, the
 * calendar logged and went on.
 */

/** The job id for "wake this post at this time". A job for an older time bows out when it finds the post isn't due. */
export const wakeJobId = (postId: string, at: Date) => `sched-${postId}-${at.getTime()}`;

/**
 * Queue the wake-up for a booked post. Never throws: the time is already saved, and if the queue can't take the job
 * the sweep (sweepDuePosts) still sends the post once it is due, so failing the request would only mislead.
 */
export async function wakePost(postId: string, at: Date, now = Date.now()): Promise<boolean> {
  try {
    await enqueue("SCHEDULED_POST", { postId }, { delayMs: Math.max(0, at.getTime() - now), jobId: wakeJobId(postId, at) });
    return true;
  } catch (e) {
    console.error(JSON.stringify({ evt: "schedule.wake_failed", postId, at: at.toISOString(), err: e instanceof Error ? e.message : String(e) }));
    return false;
  }
}

type PostWriter = { post: { updateMany: typeof db.post.updateMany } };

/**
 * Move a draft or scheduled post to a new time. The write only lands when the status and the old time are still
 * what the caller read, so a post that started sending (or was moved by someone else) meanwhile is left alone.
 * A scheduled post gets its wake-up for the new time. False when the post changed under us.
 */
export async function rebookPost(o: { ownerId: string; postId: string; status: string; from: Date | null; to: Date }, client: PostWriter = db): Promise<boolean> {
  if (o.status !== "draft" && o.status !== "scheduled") return false;
  const n = await client.post.updateMany({ where: { id: o.postId, userId: o.ownerId, status: o.status, scheduledAt: o.from }, data: { scheduledAt: o.to } });
  if (n.count !== 1) return false;
  if (o.status === "scheduled") await wakePost(o.postId, o.to);
  return true;
}
