import "server-only";
import type { CommentRule, SocialAccount } from "@prisma/client";
import { db } from "../db";
import { env } from "../env";
import { liveAccount } from "../live/account";
import { sendPrivateReply } from "../messages/meta";
import type { CommentEvent } from "../messages/webhook";
import { isPracticeAccount, publisherForAccount } from "../social/registry";
import { asPublisherError, httpFailure, type AccountContext, type PlatformComment } from "../social/types";
import { autoRepliesAccess, type AutoRepliesAccess } from "./access";
import {
  DM_PER_HOUR,
  dmFallbackText,
  dmMessage,
  failureWords,
  nextTry,
  parseList,
  pickReply,
  pickRule,
  POLL_EVERY_MS,
  PRIVATE_REPLY_MS,
  REPLIES_PER_HOUR,
  STUCK_MS,
  type RuleLike,
} from "./core";

/*
 * R1455: keyword auto-replies, the moving part.
 *  1. A comment arrives on the Meta webhook (app/api/webhooks/meta) -> enqueueComments matches it against the account's
 *     rules (plain text, no AI) and writes one RuleHit; the unique (account, comment) key means one answer per comment.
 *  2. processHits sends it straight after the webhook answers (Next's after()), and the minute sweep picks up the rest:
 *     the private message first, then the public reply.
 *  3. pollRules is the backup read every 15 minutes per rule, for comments a webhook never delivered.
 * Never sent twice: a part is marked "trying" before the call, and a send cut off half way is left "unknown".
 */

const IG = "https://graph.instagram.com/v21.0";
const HOUR = 3600_000;

type RuleRow = CommentRule;
const asLike = (r: RuleRow): RuleLike & { row: RuleRow } => ({ id: r.id, postMode: r.postMode, mediaId: r.mediaId, keywords: parseList(r.keywords), createdAt: r.createdAt, row: r });

const handleOf = (s: string | null | undefined) => (s ?? "").trim().replace(/^@/, "").toLowerCase();
/** Our own account writing under its post (its replies come back as comments): never answered. */
const isOwn = (acct: Pick<SocialAccount, "username" | "platformUserId">, from: { id?: string; name?: string }) =>
  (!!from.id && from.id === acct.platformUserId) || (!!handleOf(from.name) && handleOf(from.name) === handleOf(acct.username));

function accessMemo() {
  const m = new Map<string, Promise<AutoRepliesAccess>>();
  return (ownerId: string) => {
    let p = m.get(ownerId);
    if (!p) m.set(ownerId, (p = autoRepliesAccess(ownerId)));
    return p;
  };
}

const g = globalThis as unknown as { __arBind?: Map<string, number> };
/** A "next post" rule asks Instagram for the new post at most once a minute from the webhook. */
const BIND_EVERY_MS = 60_000;

/**
 * "Next post" rules learn their post: the oldest post published at or after the rule was switched on (activeSince,
 * which moves when it is switched back on or pointed at other posts). Asked again until there is one. Returns the
 * rules with any new binding filled in.
 */
export async function bindNext(acct: SocialAccount, rules: RuleRow[], ctx?: AccountContext, now = Date.now()): Promise<RuleRow[]> {
  const open = rules.filter((r) => r.postMode === "next" && !r.mediaId);
  if (!open.length) return rules;
  const memo = (g.__arBind ??= new Map());
  const key = acct.id;
  if (!ctx && now - (memo.get(key) ?? 0) < BIND_EVERY_MS) return rules;
  memo.set(key, now);
  if (memo.size > 5000) memo.clear();
  const c = ctx ?? (await liveAccount(acct));
  const r = await fetch(`${IG}/me/media?fields=id,caption,permalink,timestamp&limit=25&access_token=${encodeURIComponent(c.accessToken)}`, { signal: AbortSignal.timeout(10_000), cache: "no-store" });
  if (!r.ok) throw await httpFailure(r, "instagram media (auto-replies)");
  type M = { id: string; caption?: string; permalink?: string; timestamp?: string };
  const media = (((await r.json()) as { data?: M[] }).data ?? []).filter((m) => m.timestamp && !Number.isNaN(Date.parse(m.timestamp)));
  const out = [...rules];
  for (const rule of open) {
    const first = media.filter((m) => Date.parse(m.timestamp!) >= rule.activeSince.getTime()).sort((a, b) => Date.parse(a.timestamp!) - Date.parse(b.timestamp!))[0];
    if (!first) continue;
    const data = { mediaId: first.id, mediaTitle: (first.caption ?? "").split("\n")[0].trim().slice(0, 200) || null, mediaUrl: first.permalink ?? null };
    await db.commentRule.updateMany({ where: { id: rule.id, mediaId: null }, data });
    const i = out.findIndex((x) => x.id === rule.id);
    if (i >= 0) out[i] = { ...out[i], ...data };
  }
  return out;
}

/** One comment against one account's rules; the hit id when a rule answers it (and none answered it before). */
async function queueOne(acct: SocialAccount, rules: RuleRow[], c: { commentId: string; mediaId: string; text: string; fromId?: string; fromName: string; at: Date }, now: Date): Promise<string | null> {
  if (isOwn(acct, { id: c.fromId, name: c.fromName })) return null;
  if (now.getTime() - c.at.getTime() > PRIVATE_REPLY_MS) return null;
  // A rule answers comments made while it was on, not the ones from before (1 minute of clock slack).
  const live = rules.filter((r) => r.active && r.activeSince.getTime() - 60_000 <= c.at.getTime());
  const pick = pickRule(live.map(asLike), c.mediaId, c.text);
  if (!pick) return null;
  // Asked first so a webhook retry does not log a unique-key error each time; the key still decides a race.
  if (await db.ruleHit.findUnique({ where: { socialAccountId_commentId: { socialAccountId: acct.id, commentId: c.commentId } }, select: { id: true } })) return null;
  try {
    const hit = await db.ruleHit.create({
      data: { ruleId: pick.rule.id, socialAccountId: acct.id, commentId: c.commentId, mediaId: c.mediaId, fromName: c.fromName.slice(0, 80), commentAt: c.at, nextAttemptAt: now },
      select: { id: true },
    });
    return hit.id;
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return null; // already answered (webhook retry, or the backup read saw it first)
    throw e;
  }
}

/**
 * Webhook comments -> hits. Quick when nobody has a rule: one query. Only comments on the post itself are answered, not
 * replies inside a comment thread: someone answering our reply with "thanks" must not get a second message.
 */
export async function enqueueComments(events: CommentEvent[], now = new Date()): Promise<string[]> {
  const ig = events.filter((e) => e.platform === "instagram" && e.commentId && e.mediaId && !e.parentId);
  if (!ig.length) return [];
  const ids = [...new Set(ig.map((e) => e.accountPlatformId))];
  const accts = await db.socialAccount.findMany({ where: { platform: "instagram", platformUserId: { in: ids }, status: "connected", commentRules: { some: { active: true } } } });
  if (!accts.length) return [];
  const rules = await db.commentRule.findMany({ where: { socialAccountId: { in: accts.map((a) => a.id) }, active: true } });
  const access = accessMemo();
  const queued: string[] = [];
  const bound = new Map<string, RuleRow[]>();
  for (const ev of ig) {
    for (const acct of accts.filter((a) => a.platformUserId === ev.accountPlatformId)) {
      if (isPracticeAccount(acct)) continue;
      if (!(await access(acct.userId)).allowed) continue;
      let mine = bound.get(acct.id);
      if (!mine) {
        mine = rules.filter((r) => r.socialAccountId === acct.id && r.userId === acct.userId);
        mine = await bindNext(acct, mine).catch((e) => (console.warn("[auto-replies] next post lookup", asPublisherError(e).code), mine!));
        bound.set(acct.id, mine);
      }
      const id = await queueOne(acct, mine, { commentId: ev.commentId, mediaId: ev.mediaId, text: ev.text, fromId: ev.fromId, fromName: ev.fromName, at: ev.sentAt }, now);
      if (id) queued.push(id);
    }
  }
  return queued;
}

/** Runs `fn` once the webhook has answered (Next's after()); outside a request it simply starts now. Never throws. */
export async function soon(fn: () => Promise<unknown>) {
  const run = () => fn().catch((e) => console.error("[auto-replies]", e instanceof Error ? e.message : e));
  try {
    const { after } = await import("next/server");
    after(run);
  } catch {
    void run();
  }
}

/** The backup read: due rules' posts, comments the webhook did not deliver. At most `maxAccounts` accounts a run. */
export async function pollRules(now = new Date(), opts: { end?: number; maxAccounts?: number } = {}) {
  const end = opts.end ?? Date.now() + 8_000;
  const due = await db.commentRule.findMany({ where: { active: true, pollAt: { lte: now } }, orderBy: { pollAt: "asc" }, take: 30, select: { socialAccountId: true } });
  const accountIds = [...new Set(due.map((d) => d.socialAccountId))].slice(0, opts.maxAccounts ?? 4);
  const access = accessMemo();
  let read = 0;
  let queued = 0;
  for (const accountId of accountIds) {
    if (Date.now() > end) break;
    // Moved on first, so an account that fails every time is not read every minute.
    await db.commentRule.updateMany({ where: { socialAccountId: accountId, active: true, pollAt: { lte: now } }, data: { pollAt: new Date(now.getTime() + POLL_EVERY_MS) } });
    const acct = await db.socialAccount.findUnique({ where: { id: accountId } });
    if (!acct || acct.status !== "connected" || acct.platform !== "instagram" || isPracticeAccount(acct)) continue;
    if (!(await access(acct.userId)).allowed) continue;
    try {
      const ctx = await liveAccount(acct);
      let rules = await db.commentRule.findMany({ where: { socialAccountId: acct.id, userId: acct.userId, active: true } });
      rules = await bindNext(acct, rules, ctx);
      const media = new Set(rules.filter((r) => r.postMode !== "any" && r.mediaId).map((r) => r.mediaId!));
      if (rules.some((r) => r.postMode === "any")) {
        const r = await fetch(`${IG}/me/media?fields=id,comments_count,timestamp&limit=10&access_token=${encodeURIComponent(ctx.accessToken)}`, { signal: AbortSignal.timeout(10_000), cache: "no-store" });
        if (!r.ok) throw await httpFailure(r, "instagram media (auto-replies)");
        const list = ((await r.json()) as { data?: { id: string; comments_count?: number }[] }).data ?? [];
        for (const m of list.filter((x) => (x.comments_count ?? 0) > 0).slice(0, 5)) media.add(m.id);
      }
      const publisher = publisherForAccount("instagram", acct);
      for (const mediaId of [...media].slice(0, 8)) {
        if (Date.now() > end || !publisher.listComments) break;
        // Comments on the post only (their thread replies are left out, as on the webhook).
        const comments: PlatformComment[] = await publisher.listComments({ platformPostId: mediaId }, ctx);
        read++;
        const fresh = comments.filter((c) => now.getTime() - Date.parse(c.createdAt) <= PRIVATE_REPLY_MS);
        if (!fresh.length) continue;
        const seen = new Set((await db.ruleHit.findMany({ where: { socialAccountId: acct.id, commentId: { in: fresh.map((c) => c.id) } }, select: { commentId: true } })).map((h) => h.commentId));
        for (const c of fresh) {
          if (seen.has(c.id)) continue;
          const id = await queueOne(acct, rules, { commentId: c.id, mediaId, text: c.text, fromName: c.authorName, at: new Date(c.createdAt) }, now);
          if (id) queued++;
        }
      }
    } catch (e) {
      const pe = asPublisherError(e);
      console.warn("[auto-replies] backup read failed", accountId, pe.code, (pe.technical ?? pe.message).slice(0, 300));
    }
  }
  return { accounts: accountIds.length, read, queued };
}

/** Sends that were cut off (restart, crash) half way: a part left "trying" may have gone, so it becomes "unknown". */
async function recoverStuck(now: Date) {
  const stuck = await db.ruleHit.findMany({ where: { status: "sending", updatedAt: { lt: new Date(now.getTime() - STUCK_MS) } }, take: 50, select: { id: true, dmStatus: true, replyStatus: true } });
  for (const h of stuck)
    await db.ruleHit.updateMany({
      where: { id: h.id, status: "sending" },
      data: { status: "pending", nextAttemptAt: now, dmStatus: h.dmStatus === "trying" ? "unknown" : h.dmStatus, replyStatus: h.replyStatus === "trying" ? "unknown" : h.replyStatus },
    });
  return stuck.length;
}

/** The click-counting link the DM button opens (app/api/go/[id]). */
export const trackedLink = (hitId: string) => `${env.APP_URL.replace(/\/+$/, "")}/api/go/${hitId}`;

const FINAL = new Set(["sent", "off", "limit", "failed", "skipped", "unknown"]);

/** The hit's overall status from its two parts. */
export function overall(dm: string, reply: string): "sent" | "failed" | "skipped" {
  if (dm === "sent" || reply === "sent") return "sent";
  if ([dm, reply].every((s) => s === "off" || s === "limit" || s === "skipped")) return "skipped";
  return "failed";
}

/**
 * Sends one hit: the private message, then the public reply. Claimed first (pending -> sending), so two workers never
 * send the same one. Returns what happened, for the logs and the tests.
 */
export async function sendHit(id: string, now = new Date(), access = accessMemo()): Promise<string> {
  const claimed = await db.ruleHit.updateMany({ where: { id, status: "pending" }, data: { status: "sending", attempts: { increment: 1 } } });
  if (!claimed.count) return "busy";
  const hit = await db.ruleHit.findUnique({ where: { id }, include: { rule: { include: { socialAccount: true } } } });
  if (!hit) return "gone";
  const save = (data: Parameters<typeof db.ruleHit.update>[0]["data"]) => db.ruleHit.update({ where: { id }, data });
  const rule = hit.rule;
  const acct = rule.socialAccount;
  if (!rule.active) return (await save({ status: "skipped", error: "The auto-reply was switched off before this comment was answered." })).status;
  if (now.getTime() - hit.commentAt.getTime() > PRIVATE_REPLY_MS) return (await save({ status: "expired", error: "Instagram only takes a message within 7 days of the comment." })).status;
  if (acct.status !== "connected" || isPracticeAccount(acct)) return (await save({ status: "failed", error: "Reconnect Instagram in Accounts. Nothing was sent." })).status;
  const a = await access(rule.userId);
  if (!a.allowed) return (await save({ status: "skipped", error: a.lock === "plan" ? "Keyword auto-replies need a paid plan. Nothing was sent." : "Keyword auto-replies are switched off on Outlly right now. Nothing was sent." })).status;

  let dm = hit.dmStatus;
  let reply = hit.replyStatus;
  let sentAt = hit.sentAt;
  let error: string | null = null;
  /** Back to the queue for another try at `at`; `parts` are the part states to keep. */
  const later = async (at: Date, why: string, parts: { dmStatus: string; replyStatus: string }) => (await save({ status: "pending", nextAttemptAt: at, error: why, sentAt, ...parts })).status;

  let ctx: AccountContext;
  try {
    ctx = await liveAccount(acct);
  } catch (e) {
    const pe = asPublisherError(e);
    const at = pe.retryable ? nextTry(hit.attempts, now, hit.commentAt, pe.retryAfterMs) : null;
    if (at) return later(at, failureWords(pe.code, "dm"), { dmStatus: dm, replyStatus: reply });
    const parts = { dmStatus: FINAL.has(dm) ? dm : dm === "maybe" ? "unknown" : rule.dmText.trim() ? "failed" : "off", replyStatus: FINAL.has(reply) ? reply : "skipped" };
    return (await save({ status: overall(parts.dmStatus, parts.replyStatus), error: failureWords(pe.code, "dm"), sentAt, ...parts })).status;
  }

  // 1. The private message.
  if (!FINAL.has(dm)) {
    if (!rule.dmText.trim()) dm = "off";
    else {
      const lastHour = await db.ruleHit.count({ where: { socialAccountId: acct.id, dmStatus: "sent", sentAt: { gte: new Date(now.getTime() - HOUR) } } });
      if (lastHour >= DM_PER_HOUR) {
        const at = new Date(now.getTime() + 5 * 60_000);
        if (at.getTime() < hit.commentAt.getTime() + PRIVATE_REPLY_MS)
          return (await save({ status: "pending", attempts: Math.max(0, hit.attempts - 1), nextAttemptAt: at, error: `This account sent ${DM_PER_HOUR} auto-reply messages in the last hour, Instagram's limit. This one goes out in a few minutes.` })).status;
        return (await save({ status: "expired", error: "Instagram only takes a message within 7 days of the comment." })).status;
      }
      await save({ dmStatus: "trying" });
      const button = rule.buttonLabel && rule.buttonUrl ? { label: rule.buttonLabel, url: trackedLink(hit.id) } : null;
      try {
        try {
          await sendPrivateReply(ctx, hit.commentId, dmMessage(rule.dmText, button));
        } catch (e) {
          // A refused button (a plain 400) sent nothing, so the same words go once more as text with the link under them.
          if (!button || asPublisherError(e).code !== "MEDIA_REJECTED") throw e;
          await sendPrivateReply(ctx, hit.commentId, { text: dmFallbackText(rule.dmText, button.url) });
        }
        dm = "sent";
        sentAt = sentAt ?? new Date();
        await save({ dmStatus: "sent", sentAt });
      } catch (e) {
        const pe = asPublisherError(e);
        console.warn("[auto-replies] message not sent", hit.id, pe.code, (pe.technical ?? pe.message).slice(0, 300));
        // Meta takes one private reply per comment, so trying again after a lost answer cannot deliver it twice. A lost
        // answer (no reply, a server error) is remembered as "maybe": that message may have gone.
        if (pe.retryable) {
          const at = nextTry(hit.attempts, now, hit.commentAt, pe.retryAfterMs);
          if (at) return later(at, failureWords(pe.code, "dm"), { dmStatus: pe.code === "RATE_LIMITED" ? dm : "maybe", replyStatus: reply });
        }
        if (dm === "maybe") {
          // Refused after a lost answer: most likely the first one arrived (Meta refuses a second). Not a failure, and
          // the public reply still goes.
          dm = "unknown";
        } else {
          dm = "failed";
          error = failureWords(pe.code, "dm");
        }
      }
    }
  }

  // 2. The public reply. Not after a message that failed: it usually says "check your DMs".
  if (!FINAL.has(reply)) {
    const text = pickReply(parseList(rule.replies));
    if (!text) reply = "off";
    else if (dm === "failed") reply = "skipped";
    else {
      const lastHour = await db.ruleHit.count({ where: { socialAccountId: acct.id, replyStatus: "sent", sentAt: { gte: new Date(now.getTime() - HOUR) } } });
      if (lastHour >= REPLIES_PER_HOUR) {
        reply = "limit";
        error = error ?? `The public reply was left out: this account posted ${REPLIES_PER_HOUR} auto-replies in the last hour.`;
      } else {
        await save({ replyStatus: "trying", dmStatus: dm });
        try {
          const publisher = publisherForAccount("instagram", acct);
          if (!publisher.replyToComment) throw new Error("no reply");
          await publisher.replyToComment(ctx, hit.commentId, text);
          reply = "sent";
          sentAt = sentAt ?? new Date();
        } catch (e) {
          const pe = asPublisherError(e);
          console.warn("[auto-replies] public reply not posted", hit.id, pe.code, (pe.technical ?? pe.message).slice(0, 300));
          // Only a clear "slow down" is tried again: after a lost answer the reply may be up already, and a public
          // reply can be posted twice.
          if (pe.code === "RATE_LIMITED") {
            const at = nextTry(hit.attempts, now, hit.commentAt, pe.retryAfterMs);
            if (at) return later(at, failureWords(pe.code, "reply"), { dmStatus: dm, replyStatus: "" });
          }
          reply = pe.code === "NETWORK" || pe.code === "PLATFORM_DOWN" ? "unknown" : "failed";
          error = error ?? failureWords(pe.code, "reply");
        }
      }
    }
  }
  const status = overall(dm, reply);
  return (await save({ status, dmStatus: dm, replyStatus: reply, sentAt, error })).status;
}

/** Due hits (or the ones the webhook just queued), oldest first, until the time budget is used. */
export async function processHits(now = new Date(), opts: { ids?: string[]; end?: number; take?: number } = {}) {
  const end = opts.end ?? Date.now() + 15_000;
  const recovered = opts.ids ? 0 : await recoverStuck(now);
  const due = await db.ruleHit.findMany({
    where: opts.ids ? { id: { in: opts.ids }, status: "pending" } : { status: "pending", nextAttemptAt: { lte: now } },
    orderBy: { nextAttemptAt: "asc" },
    take: opts.take ?? 25,
    select: { id: true },
  });
  const access = accessMemo();
  const out: Record<string, number> = {};
  for (const h of due) {
    if (Date.now() > end) break;
    const r = await sendHit(h.id, now, access).catch(async (e) => {
      console.error("[auto-replies] send", h.id, e instanceof Error ? e.message : e);
      // Back to the queue, but a part that was "trying" may have gone out: it becomes "unknown" and is never sent again.
      const row = await db.ruleHit.findUnique({ where: { id: h.id }, select: { status: true, dmStatus: true, replyStatus: true } }).catch(() => null);
      if (row?.status === "sending")
        await db.ruleHit
          .updateMany({
            where: { id: h.id, status: "sending" },
            data: { status: "pending", nextAttemptAt: new Date(now.getTime() + 5 * 60_000), dmStatus: row.dmStatus === "trying" ? "unknown" : row.dmStatus, replyStatus: row.replyStatus === "trying" ? "unknown" : row.replyStatus },
          })
          .catch(() => null);
      return "error";
    });
    out[r] = (out[r] ?? 0) + 1;
  }
  return { recovered, ...out };
}

/** The minute sweep's step: retries and the backup read, inside `budgetMs`. Two small queries when nothing is due. */
export async function sweepAutoReplies(now = new Date(), budgetMs = 8_000) {
  const end = Date.now() + budgetMs;
  const sent = await processHits(now, { end });
  const polled = Date.now() < end ? await pollRules(now, { end }) : null;
  return { sent, polled };
}
