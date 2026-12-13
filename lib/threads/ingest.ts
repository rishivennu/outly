import "server-only";
import { db } from "../db";
import { fmtHandle } from "../handle";
import { forgetComments } from "../inbox";
import { inboxTargetFor } from "../messages/comments";
import { noticeNewComment } from "../notify-events";
import { isPracticeAccount } from "../social/registry";
import { autoHideNew } from "./auto-hide";
import type { ThreadsReplyEvent, ThreadsWebhook } from "./webhook";

/*
 * R1481: replies arriving on the Threads webhook. Notify only, like lib/messages/comments.ts ingestComments: Inbox reads
 * replies from Threads itself, so the cached copy is dropped and the notice raised. Idempotent (the notice is keyed by
 * reply id). Then the account's auto hide rule looks at it. The dashboard's "Test" button sends made up ids, which match
 * no account and are only recorded as the last delivery.
 */

export const LAST_DELIVERY_KEY = "threads:webhook:last";
export interface LastDelivery {
  at: string;
  fields: string[];
  replies: number;
  matched: boolean;
  /** Key names and types only (shapeOf), so the admin card shows what Meta really sent. */
  shape: string;
}

async function accountsFor(ev: ThreadsReplyEvent) {
  const base = { platform: "threads", status: "connected" } as const;
  if (ev.ownerId) return db.socialAccount.findMany({ where: { ...base, platformUserId: ev.ownerId } });
  const u = ev.ownerUsername!;
  return db.socialAccount.findMany({ where: { ...base, username: { in: [`@${u}`, u] } } });
}

export async function ingestThreadsReplies(events: ThreadsReplyEvent[]) {
  let notified = 0;
  let skipped = 0;
  let hidden = 0;
  for (const ev of events) {
    const accts = (await accountsFor(ev)).filter((a) => !isPracticeAccount(a));
    if (!accts.length) {
      skipped++;
      continue;
    }
    for (const acct of accts) {
      if (ev.username && ev.username.toLowerCase() === acct.username.replace(/^@+/, "").toLowerCase()) continue;
      const { targetId, postTitle } = await inboxTargetFor(acct, "threads", ev.mediaId);
      await noticeNewComment(acct.userId, {
        accountId: acct.id,
        platform: "threads",
        commentId: ev.replyId,
        replyTo: ev.parentId ?? ev.replyId,
        mediaId: ev.mediaId,
        targetId,
        postTitle,
        from: fmtHandle(ev.username) || "Someone on Threads",
        text: ev.text,
      });
      forgetComments(acct.id, targetId);
      notified++;
      // Never fatal: the notice is out, and the sweep reads the post again later.
      const h = await autoHideNew(acct, { id: ev.replyId, mediaId: ev.mediaId, text: ev.text, author: ev.username, parentId: ev.parentId }).catch((e) => (console.error("[threads webhook] auto hide", e), null));
      hidden += h?.hidden ?? 0;
    }
  }
  return { notified, skipped, hidden };
}

/** What the admin card shows as "last delivery". Cheap and never fatal. */
export async function recordDelivery(w: ThreadsWebhook, matched: boolean, now = new Date()) {
  const value = JSON.stringify({ at: now.toISOString(), fields: w.fields.slice(0, 10), replies: w.replies.length, matched, shape: w.shape.slice(0, 400) } satisfies LastDelivery);
  await db.setting.upsert({ where: { key: LAST_DELIVERY_KEY }, update: { value }, create: { key: LAST_DELIVERY_KEY, value } }).catch((e) => console.error("[threads webhook] record", e));
}

export async function lastDelivery(): Promise<LastDelivery | null> {
  const row = await db.setting.findUnique({ where: { key: LAST_DELIVERY_KEY } }).catch(() => null);
  if (!row) return null;
  try {
    const v = JSON.parse(row.value) as LastDelivery;
    return typeof v.at === "string" ? { at: v.at, fields: Array.isArray(v.fields) ? v.fields.map(String) : [], replies: Number(v.replies) || 0, matched: v.matched === true, shape: typeof v.shape === "string" ? v.shape.slice(0, 400) : "" } : null;
  } catch {
    return null;
  }
}
