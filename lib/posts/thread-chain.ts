import "server-only";
import { db } from "../db";
import { enqueue } from "../queue/index";
import type { JobPayloads } from "../queue/jobs";
import { accountContext, freshAccount } from "../live/account";
import { publisherForAccount } from "../social/registry";
import { asPublisherError } from "../social/types";
import { isPlatform, platformLength, type Platform } from "../domain";
import { supportsThread, THREAD_PART_LIMIT, THREAD_PAUSED, threadTexts } from "../thread-parts";
import { featureOn } from "../release3";

/**
 * R1446: a Threads thread goes out after its post. When the post is live, the parts are written down as they are
 * (PostTargetPart, one row each) and sent one by one, each a reply to the part before it, a few seconds apart.
 * A part that fails leaves the ones before it live and the ones after it waiting; "Try the rest again" picks up
 * from there. Every step is conditional on the row as it was read, so a repeated job or the sweeper never posts
 * a part twice; a part whose answer was lost is looked up on Threads before it is sent again.
 */

export const PART_GAP_MS = 4000;
export const PART_TRIES = 4;
/** A part waiting or sending with no change this long: the job was lost, the sweeper sends it again. */
export const PART_STUCK_MS = 2 * 60_000;
/** Threads' daily limits per profile (rolling 24 hours). Until a real test shows which one replies count against, both do. */
export const THREADS_POSTS_PER_DAY = 250;
export const THREADS_REPLIES_PER_DAY = 1000;
const DAY_MS = 24 * 3600_000;

const partJob = (targetId: string, position: number, attempt = 0) => `tp-${targetId}-${position}${attempt ? `-${attempt}` : ""}`;

/** Plain words for a part that didn't go up (shown after "Part 3 didn't go up. The first 2 parts are live."). */
export function threadPartFailure(code: string) {
  if (code === "AUTH_EXPIRED") return "Reconnect Threads, then try the rest again.";
  if (code === "FORBIDDEN") return "Threads didn't allow the reply. Reconnect Threads so Outlly can reply, or check who can reply to this post.";
  if (code === "RATE_LIMITED" || code === "DAILY_LIMIT") return "Threads limits how many posts and replies a profile makes in a day. Try the rest again later.";
  if (code === "TOO_LONG") return "It is over Threads' 500 character limit.";
  if (code === "DUPLICATE") return "Threads says it repeats an earlier reply. Change the words on Threads.";
  if (code === "SWITCHED_OFF") return THREAD_PAUSED;
  return "Try the rest again in a minute.";
}

/**
 * The post went live. With a thread to send (parts after the first reply), write the replies down, the first reply
 * as part 2, and send it. True when the thread took over the first reply; false leaves the first reply to its own
 * job (no thread, or thread posting is switched off: then only the parts after it wait, and the line says so).
 */
export async function startThread(t: { id: string; platform: string; thread: string | null; firstComment: string | null }): Promise<boolean> {
  const texts = threadTexts(t);
  if (!texts.length || !supportsThread(t.platform) || !isPlatform(t.platform)) return false;
  if (!(await featureOn("threadChains"))) {
    await db.postTarget.update({ where: { id: t.id }, data: { threadError: threadPartFailure("SWITCHED_OFF") } });
    return false;
  }
  if (!(await db.postTargetPart.count({ where: { targetId: t.id } })))
    for (const [i, text] of texts.entries())
      await db.postTargetPart.upsert({ where: { targetId_position: { targetId: t.id, position: i + 1 } }, create: { targetId: t.id, position: i + 1, text }, update: {} });
  await enqueue("THREAD_PART", { targetId: t.id, platform: t.platform, position: 1 }, { delayMs: PART_GAP_MS, jobId: partJob(t.id, 1) });
  return true;
}

async function settle(targetId: string) {
  const live = await db.postTargetPart.count({ where: { targetId, platformStatus: "published" } });
  const failed = await db.postTargetPart.findFirst({ where: { targetId, platformStatus: "failed" }, orderBy: { position: "asc" }, select: { errorMessage: true } });
  await db.postTarget.update({ where: { id: targetId }, data: { threadLive: live, threadError: failed ? (failed.errorMessage ?? threadPartFailure("")) : null } });
}

/** One part: reply to the part before it (part 1 replies to the post). */
export async function threadPart({ targetId, platform, position, attempt = 0 }: JobPayloads["THREAD_PART"]) {
  const part = await db.postTargetPart.findUnique({ where: { targetId_position: { targetId, position } }, include: { target: { include: { socialAccount: true } } } });
  if (!part || part.platformStatus === "published" || !isPlatform(platform)) return;
  const t = part.target;
  if (t.removedAt || t.platformStatus !== "published" || !t.platformPostId) return;
  const prev = position === 1 ? t.platformPostId : (await db.postTargetPart.findUnique({ where: { targetId_position: { targetId, position: position - 1 } }, select: { platformPostId: true } }))?.platformPostId;
  if (!prev) return; // the part before it is not live (yet, or it failed)
  // Sending already (another job holds it) unless that try handed over to this one or went quiet.
  const now = Date.now();
  if (part.platformStatus === "publishing" && attempt === 0 && now - part.updatedAt.getTime() < PART_STUCK_MS) return;
  if (part.platformStatus === "failed" && attempt === 0 && part.errorCode) return; // failed for good: only "Try the rest again" resets it

  // Part 2 is the first reply when there is one: its own line (posted, or why not) follows it.
  const isFirstReply = position === 1 && !!t.firstComment?.trim();
  const fail = async (code: string) => {
    await db.postTargetPart.updateMany({ where: { id: part.id, platformPostId: null }, data: { platformStatus: "failed", errorCode: code, errorMessage: threadPartFailure(code) } });
    if (isFirstReply) await db.postTarget.updateMany({ where: { id: t.id, firstCommentId: null }, data: { firstCommentError: threadPartFailure(code) } });
    await settle(targetId);
  };
  const done = async (id: string) => {
    const r = await db.postTargetPart.updateMany({ where: { id: part.id, platformPostId: null }, data: { platformStatus: "published", platformPostId: id, publishedAt: new Date(), errorCode: null, errorMessage: null } });
    if (isFirstReply) await db.postTarget.updateMany({ where: { id: t.id, firstCommentId: null }, data: { firstCommentId: id, firstCommentError: null } });
    await settle(targetId);
    const next = await db.postTargetPart.findUnique({ where: { targetId_position: { targetId, position: position + 1 } }, select: { platformStatus: true } });
    if (r.count && next && next.platformStatus !== "published") await enqueue("THREAD_PART", { targetId, platform, position: position + 1 }, { delayMs: PART_GAP_MS, jobId: partJob(targetId, position + 1) });
  };

  if (!(await featureOn("threadChains"))) return void (await fail("SWITCHED_OFF"));
  const acct = t.socialAccount;
  if (!acct || acct.status !== "connected") return void (await fail("AUTH_EXPIRED"));
  if (platformLength(platform as Platform, part.text) > THREAD_PART_LIMIT) return void (await fail("TOO_LONG"));
  if (!part.publishRequestedAt) {
    const since = new Date(now - DAY_MS);
    const [parts, posts] = await Promise.all([
      db.postTargetPart.count({ where: { platformStatus: "published", publishedAt: { gt: since }, target: { socialAccountId: acct.id } } }),
      db.postTarget.count({ where: { platform, platformStatus: "published", publishedAt: { gt: since }, socialAccountId: acct.id } }),
    ]);
    if (parts >= THREADS_REPLIES_PER_DAY || parts + posts >= THREADS_POSTS_PER_DAY) return void (await fail("DAILY_LIMIT"));
  }
  // Claim it: only the job that moves the row as it was read sends the part.
  const askedBefore = !!part.publishRequestedAt;
  const claim = await db.postTargetPart.updateMany({
    where: { id: part.id, platformStatus: part.platformStatus, updatedAt: part.updatedAt, platformPostId: null },
    data: { platformStatus: "publishing", attempts: { increment: 1 }, publishRequestedAt: part.publishRequestedAt ?? new Date(), errorCode: null, errorMessage: null },
  });
  if (!claim.count) return;
  try {
    const publisher = publisherForAccount(platform, acct);
    if (!publisher.postComment) return void (await fail("UNSUPPORTED"));
    const account = accountContext(await freshAccount(acct));
    // An earlier try reached Threads and its answer was lost: the reply may be there already.
    // R1446 review: only a lookup that answered "not there" lets it send again; a lookup that failed is retried (never sent blind).
    if (askedBefore && publisher.findReply) {
      const found = await publisher.findReply(account, prev, part.text);
      if (found) return void (await done(found));
    }
    const { id } = await publisher.postComment(account, prev, part.text);
    await done(id);
  } catch (e) {
    const pe = asPublisherError(e);
    const again = (pe.retryable || pe.code === "MEDIA_REJECTED") && attempt + 1 < PART_TRIES;
    // R1446 review: the id carries the time, so a try after "Try the rest again" is never taken for one Redis already ran.
    if (again) return void (await enqueue("THREAD_PART", { targetId, platform, position, attempt: attempt + 1 }, { delayMs: 15_000 * 2 ** attempt, jobId: `${partJob(targetId, position, attempt + 1)}-${now}` }));
    await fail(pe.code);
  }
}

/** The sweeper: a part left waiting or sending (a lost job, a restart) is sent again once the part before it is live. */
export async function sweepThreadParts(now = Date.now()) {
  const stuck = await db.postTargetPart.findMany({
    // R1446 review: a thread that stopped (threadError set) keeps its later parts waiting for good; they are not looked at,
    // so they can never fill the batch and hide a part that a lost job really left behind.
    where: { platformStatus: { in: ["pending", "publishing"] }, updatedAt: { lt: new Date(now - PART_STUCK_MS) }, target: { platformStatus: "published", removedAt: null, threadError: null } },
    orderBy: [{ position: "asc" }, { updatedAt: "asc" }],
    take: 200,
    select: { targetId: true, position: true, target: { select: { platform: true, platformPostId: true } } },
  });
  const seen = new Set<string>();
  let n = 0;
  for (const p of stuck) {
    if (seen.has(p.targetId) || !isPlatform(p.target.platform)) continue;
    seen.add(p.targetId); // the first stuck part of each thread only; the rest follow it
    const prevLive = p.position === 1 ? !!p.target.platformPostId : !!(await db.postTargetPart.findFirst({ where: { targetId: p.targetId, position: p.position - 1, platformStatus: "published" }, select: { id: true } }));
    if (!prevLive) continue;
    await enqueue("THREAD_PART", { targetId: p.targetId, platform: p.target.platform, position: p.position }, { jobId: `${partJob(p.targetId, p.position)}-s${Math.floor(now / PART_STUCK_MS)}` });
    n++;
  }
  return n;
}

/** "Try the rest again": the first part that failed goes back to waiting and is sent. Live parts are never sent again. */
export async function retryThread(targetId: string): Promise<boolean | "wait"> {
  const first = await db.postTargetPart.findFirst({ where: { targetId, platformStatus: { not: "published" } }, orderBy: { position: "asc" } });
  const t = await db.postTarget.findUnique({ where: { id: targetId }, select: { platform: true, platformStatus: true, removedAt: true, thread: true, firstComment: true, firstCommentId: true, firstCommentError: true } });
  if (!t || t.platformStatus !== "published" || t.removedAt || !isPlatform(t.platform)) return false;
  if (!first) {
    // Never started (the switch was off when the post went live): send the parts after the first reply now. The
    // first reply went out on its own then, so the thread carries on under it.
    if (await db.postTargetPart.count({ where: { targetId } })) return false;
    if (!(await featureOn("threadChains"))) return false;
    const texts = threadTexts(t);
    if (!texts.length) return false;
    // R1446 review: the first reply's own job has not answered yet; starting now would send it a second time.
    if (t.firstComment?.trim() && !t.firstCommentId && !t.firstCommentError) return "wait";
    const fcLive = !!t.firstComment?.trim() && !!t.firstCommentId;
    for (const [i, text] of texts.entries())
      await db.postTargetPart.upsert({ where: { targetId_position: { targetId, position: i + 1 } }, create: { targetId, position: i + 1, text, ...(i === 0 && fcLive ? { platformStatus: "published", platformPostId: t.firstCommentId, publishedAt: new Date() } : {}) }, update: {} });
    await db.postTarget.update({ where: { id: targetId }, data: { threadError: null } });
    await settle(targetId);
    const from = fcLive ? 2 : 1;
    if (from > texts.length) return true;
    await enqueue("THREAD_PART", { targetId, platform: t.platform, position: from }, { delayMs: 500, jobId: `${partJob(targetId, from)}-r${Date.now()}` });
    return true;
  }
  if (first.platformStatus === "publishing") return true;
  await db.postTargetPart.updateMany({ where: { id: first.id, platformStatus: first.platformStatus }, data: { platformStatus: "pending", attempts: 0, errorCode: null, errorMessage: null } });
  await db.postTarget.update({ where: { id: targetId }, data: { threadError: null } });
  await enqueue("THREAD_PART", { targetId, platform: t.platform, position: first.position }, { delayMs: 500, jobId: `${partJob(targetId, first.position)}-r${Date.now()}` });
  return true;
}
