import "server-only";
import { pruneDeletions } from "../account-cleanup";
import { db } from "../db";
import { DRAFT_TTL_DAYS } from "../domain";
import { purgeTrash, trashOrphanMedia, trashPostedOriginals } from "../storage/lifecycle";
import { notifyTrashDue } from "../storage/monitor";
import { MAX_ANALYTICS_DAYS } from "../billing/plan-rules";
import { PIP_CHAT_KEEP_DAYS } from "../support/conversations";
import { RUN_CHUNK_FEATURE, RUN_FEATURE, RUN_TTL_MS } from "../ai/transcribe";

/**
 * Housekeeping: rows nobody reads any more. Logs and admin noise go after 90 days, per-post metric
 * samples after MAX_ANALYTICS_DAYS (2 years, the longest plan history, 1096), expired sign-in codes after a day.
 * R1209: saved drafts are kept. Uploads no post or draft uses move to Trash after DRAFT_TTL_DAYS, and Trash is
 * deleted for good after TRASH_DAYS (lib/storage/lifecycle.ts), bucket first. R1477: only once the owner was told
 * (a notice after TRASH_NOTICE_DAYS in Trash, lib/storage/monitor.ts) at least a week before.
 * Run from the retention cron; every delete is a plain window on a timestamp, so it is safe to repeat.
 */
const DAY = 864e5;
export { DRAFT_TTL_DAYS };

/**
 * Invoices of deleted accounts are kept this long after they were issued, then deleted. Indian GST law
 * (CGST Act s.36) needs records for 72 months after the annual return's due date, which falls up to
 * about 21 months after an invoice, so 8 years from issue covers every case. Invoices of live
 * accounts are not touched: the owner can still see them in Billing.
 */
export const INVOICE_KEEP_YEARS = 8;

export async function pruneDetachedInvoices(now: Date = new Date()) {
  const cutoff = new Date(now);
  cutoff.setFullYear(cutoff.getFullYear() - INVOICE_KEEP_YEARS);
  const { count } = await db.invoice.deleteMany({ where: { userId: null, issuedAt: { lt: cutoff } } });
  return count;
}

/** Direct messages (1031) are kept for this long after they were sent; a conversation quiet for longer goes with them. */
export const DM_KEEP_DAYS = 180;

/** R1478 relaunch marks (Setting "relaunch:<postId>") only matter while that launch is near; a week on they go. */
export const RELAUNCH_KEEP_DAYS = 7;

export async function pruneRelaunchMarks(now: Date = new Date(), batch = 1000) {
  const rows = await db.setting.findMany({ where: { key: { startsWith: "relaunch:" }, updatedAt: { lt: new Date(now.getTime() - RELAUNCH_KEEP_DAYS * DAY) } }, select: { key: true }, take: batch });
  if (!rows.length) return 0;
  const { count } = await db.setting.deleteMany({ where: { key: { in: rows.map((r) => r.key) }, updatedAt: { lt: new Date(now.getTime() - RELAUNCH_KEEP_DAYS * DAY) } } });
  return count;
}

export async function pruneOldData(now: Date = new Date()) {
  const before = (days: number) => new Date(now.getTime() - days * DAY);
  const [emailLogs, adminEvents, behaviorAnalyses, targetMetrics, otpCodes, invoices, dmMessages, dmThreads, pipAccess, pipChats, captionRuns] = await Promise.all([
    db.emailLog.deleteMany({ where: { createdAt: { lt: before(90) } } }),
    db.adminEvent.deleteMany({ where: { createdAt: { lt: before(90) } } }),
    db.behaviorAnalysis.deleteMany({ where: { createdAt: { lt: before(90) } } }),
    // 1096: plans can read up to 2 years of analytics, so samples stay that long (was 180 days).
    db.targetMetric.deleteMany({ where: { capturedAt: { lt: before(MAX_ANALYTICS_DAYS) } } }),
    db.otpCode.deleteMany({ where: { createdAt: { lt: before(1) } } }),
    pruneDetachedInvoices(now),
    db.dmMessage.deleteMany({ where: { sentAt: { lt: before(DM_KEEP_DAYS) } } }),
    db.dmThread.deleteMany({ where: { lastMessageAt: { lt: before(DM_KEEP_DAYS) } } }),
    // Pip's access log (1049): a year is enough to answer "who looked at my invoices?"
    db.pipAccessLog.deleteMany({ where: { createdAt: { lt: before(365) } } }),
    // Pip conversations (1126): 90 days after the last message; their messages go with them (cascade).
    // R1184: never one that had a Live Assist chat. Support chats are kept on record, never deleted.
    db.pipConversation.deleteMany({ where: { updatedAt: { lt: before(PIP_CHAT_KEEP_DAYS) }, sessions: { none: {} } } }),
    // Phase 3: transcription run claims and their chunk hashes only matter while the run can still be reused.
    db.featureUse.deleteMany({ where: { feature: { in: [RUN_FEATURE, RUN_CHUNK_FEATURE] }, period: "run", createdAt: { lt: new Date(now.getTime() - RUN_TTL_MS) } } }),
  ]);
  // Deletion status records (1053): kept 30 days after the files are gone, for the person's status link.
  const deletions = await pruneDeletions(now).catch(() => 0);
  const agent = await pruneAgent(now).catch((e) => (console.error("[prune] agent", e), null));
  // R1209: orphan uploads to Trash, then Trash past its 30 days deleted for good. Never fatal for the rest.
  // R1477: Trash nobody was told about gets its notice first; the purge takes only files told about a week ago.
  const trashed = await trashOrphanMedia(now).catch((e) => (console.error("[prune] trash", e), 0));
  // R1536: original videos of posts live everywhere for a week join Trash (the purge then takes the original only).
  const postedTrashed = await trashPostedOriginals(now).catch((e) => (console.error("[prune] posted", e), 0));
  const trashNotices = await notifyTrashDue(now).catch((e) => (console.error("[prune] trash notice", e), null));
  const trash = await purgeTrash(now).catch((e) => (console.error("[prune] purge", e), { purged: 0, restored: 0, queued: 0, originals: 0, cleared: 0 }));
  const relaunchMarks = await pruneRelaunchMarks(now).catch((e) => (console.error("[prune] relaunch marks", e), 0));
  return {
    relaunchMarks,
    trashed,
    postedTrashed,
    trashNotices,
    trashPurged: trash.purged,
    trashQueued: trash.queued,
    originalsRemoved: trash.originals,
    goneRowsCleared: trash.cleared,
    emailLogs: emailLogs.count,
    adminEvents: adminEvents.count,
    behaviorAnalyses: behaviorAnalyses.count,
    targetMetrics: targetMetrics.count,
    otpCodes: otpCodes.count,
    detachedInvoices: invoices,
    dmMessages: dmMessages.count,
    dmThreads: dmThreads.count,
    pipAccess: pipAccess.count,
    pipChats: pipChats.count,
    captionRuns: captionRuns.count,
    deletions,
    agent,
  };
}

/** R1410 Outlly Agent: the timeline and finished tasks (steps cascade) after 180 days; handled inbox items and decided requests after 90. */
export const AGENT_KEEP_DAYS = 180;
export const AGENT_INBOX_KEEP_DAYS = 90;

export async function pruneAgent(now: Date = new Date()) {
  const before = (days: number) => new Date(now.getTime() - days * DAY);
  const [events, runs, inbox, approvals] = await Promise.all([
    db.agentEvent.deleteMany({ where: { createdAt: { lt: before(AGENT_KEEP_DAYS) } } }),
    db.agentRun.deleteMany({ where: { status: { in: ["completed", "failed", "cancelled", "partial"] }, updatedAt: { lt: before(AGENT_KEEP_DAYS) } } }),
    db.agentInboxItem.deleteMany({ where: { status: { in: ["resolved", "ignored", "replied"] }, updatedAt: { lt: before(AGENT_INBOX_KEEP_DAYS) } } }),
    db.agentApproval.deleteMany({ where: { status: { notIn: ["pending", "approved"] }, updatedAt: { lt: before(AGENT_INBOX_KEEP_DAYS) } } }),
  ]);
  return { events: events.count, runs: runs.count, inbox: inbox.count, approvals: approvals.count };
}
