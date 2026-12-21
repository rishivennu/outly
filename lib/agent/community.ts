import "server-only";
import type { AgentInboxItem, Prisma } from "@prisma/client";
import { db } from "../db";
import { decrypt, encrypt, sha256 } from "../crypto";
import { HttpError } from "../http";
import { isPlatform, PLATFORM_META, type Platform } from "../domain";
import { inScope, type Scope } from "../profiles-core";
import { replyToComment } from "../inbox";
import { COMMENT_PLATFORMS, commentCapable, replyFailure, setCommentStates } from "../inbox-state";
import { replyToThread, syncAll } from "../messages/service";
import { isDmPlatform } from "../messages/meta";
import { liveAccount } from "../live/account";
import { isPracticeAccount, publisherForAccount } from "../social/registry";
import { asPublisherError, PublisherError, type PlatformComment } from "../social/types";
import { platformErrorRef, stateAfter } from "../social/post-gone";
import { applyVerify, noteMissing } from "../posts/reconcile";
import { creditsOut } from "../social/credits";
import { meterXReads } from "../costs/x-reads";
import { replyUsage, reserveReply } from "../billing/entitlements";
import { refundAi } from "../ai-quota";
import { voiceFor } from "../ai/voice";
import { getBrandProfile } from "../intelligence/memory";
import type { WorkspaceRole } from "../team/roles";
import { actionHash, approvalExpiresAt, canDecide } from "./approval-core";
import { agentAccess, agentGate, assertAgentAccess } from "./access";
import { agentModel } from "./ai";
import { agentConfig } from "./config";
import { agentEvent } from "./audit";
import { notifyAgent } from "./notify";
import { getAgentSettings, ownerTimezone, withinHours } from "./settings";
import { agentLimits, agentReplyCredits, replyCounts, repliesToday, reserveAgentReply } from "./usage";
import { UNTRUSTED_RULE, wrapUntrusted } from "./untrusted";
import { loadFacts } from "./knowledge";
import {
  ACCOUNT_OFF,
  agentMayUse,
  cannedReply,
  classifyRules,
  CLASSIFY_SYSTEM,
  decideAutopilot,
  dmWindowOpen,
  matchKnowledge,
  mergeClassification,
  parseModelClassification,
  parseModelReply,
  prohibitedTerms,
  replyLimit,
  replySystemPrompt,
  validateReply,
  withKnowledge,
  type AccountLimits,
  type AutopilotDecision,
  type Classification,
  type KnowledgeFact,
  type MessageKind,
} from "./policy-core";
import type { AgentSettingsView, ApprovalKind, InboxStatus, MessageCategory, Outcome, Risk } from "./types";
import type { InboxItemView } from "./views";

/**
 * R1410 Outlly Agent: community automation on top of the existing inbox (lib/inbox.ts) and DMs
 * (lib/messages/service.ts). Every incoming comment/DM the agent looks at becomes one AgentInboxItem
 * (unique per owner + platform + kind + platform id), so nothing is answered twice. Other people's text is
 * stored encrypted on the item, reaches a model only inside wrapUntrusted, and never goes into events or step output.
 */

const INCOMING_MAX = 2000;
const SNIPPET_MAX = 280;
/** Model calls (classification + drafts) one sync or monitor tick may spend. */
export const MODEL_CALLS_PER_PASS = 6;
/** R1451: the same budget when the creator asked for replies in so many words (reply_to_comments): twice a pass. */
export const REPLY_ASK_MODEL_CALLS = 12;
export const SYNC_TARGETS = 10;
export const MONITOR_TARGETS_PER_TICK = 5;
const COMMENTS_PER_TARGET = 20;
export const CLAIM_PREFIX = "sending:";

export const safeDecrypt = (v: string | null | undefined) => {
  if (!v) return null;
  try {
    return decrypt(v);
  } catch {
    return null;
  }
};

/* ------------------------------------------------------------------ views */

/** A send was claimed but never confirmed: it ended unknown, or the claim is stale (crash mid-send). */
export const UNCONFIRMED_AFTER_MS = 120_000;
export function isUnconfirmed(r: Pick<AgentInboxItem, "platformReplyId" | "status">, now = Date.now()) {
  const v = r.platformReplyId;
  if (!v?.startsWith(CLAIM_PREFIX)) return false;
  // Resolved or ignored by the creator: they dealt with it, no warning left to show.
  if (r.status === "resolved" || r.status === "ignored") return false;
  if (r.status === "failed") return true;
  const at = Number(v.slice(CLAIM_PREFIX.length));
  return !Number.isFinite(at) || now - at > UNCONFIRMED_AFTER_MS;
}

/**
 * Only a send that is known to have ended (the unknown-result path sets status failed and keeps the claim) may be
 * sent again. A stale claim on any other status could be a platform call that is still running (replyTo* has no
 * hard timeout), so it is resolve-only: the creator checks the platform and resolves or ignores it.
 */
export const canResend = (r: Pick<AgentInboxItem, "platformReplyId" | "status">) => !!r.platformReplyId?.startsWith(CLAIM_PREFIX) && r.status === "failed";

export function inboxItemView(r: AgentInboxItem, practice: boolean): InboxItemView {
  return {
    id: r.id,
    accountId: r.accountId,
    platform: (isPlatform(r.platform) ? r.platform : "instagram") as Platform,
    kind: r.kind === "dm" ? "dm" : "comment",
    itemId: r.itemId,
    threadRef: r.threadRef ?? "",
    text: safeDecrypt(r.incoming),
    author: r.author,
    category: (r.category as MessageCategory | null) ?? null,
    risk: (r.risk as Risk | null) ?? null,
    language: r.language,
    status: r.status as InboxStatus,
    draft: safeDecrypt(r.draft),
    replyText: safeDecrypt(r.replyText),
    approvalId: r.approvalId,
    repliedAt: r.repliedAt ? r.repliedAt.toISOString() : null,
    practice,
    unconfirmed: isUnconfirmed(r),
    createdAt: r.createdAt.toISOString(),
  };
}

async function practiceMap(ownerId: string, accountIds: string[]) {
  const ids = [...new Set(accountIds)];
  if (!ids.length) return new Map<string, boolean>();
  const rows = await db.socialAccount.findMany({ where: { userId: ownerId, id: { in: ids } }, select: { id: true, platformUserId: true } });
  return new Map(rows.map((a) => [a.id, isPracticeAccount(a)]));
}

export async function viewsFor(ownerId: string, rows: AgentInboxItem[]): Promise<InboxItemView[]> {
  const p = await practiceMap(ownerId, rows.map((r) => r.accountId));
  return rows.map((r) => inboxItemView(r, p.get(r.accountId) ?? false));
}

const scopeWhere = (scope: Scope) => (scope ? { accountId: { in: scope } } : {});

export async function listInbox(ownerId: string, scope: Scope, opts: { status?: InboxStatus | null; cursor?: string | null; take?: number } = {}) {
  const take = Math.min(Math.max(1, opts.take ?? 30), 50);
  const rows = await db.agentInboxItem.findMany({
    where: { ownerId, ...scopeWhere(scope), ...(opts.status ? { status: opts.status } : {}) },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    take: take + 1,
  });
  const page = rows.slice(0, take);
  return { items: await viewsFor(ownerId, page), next: rows.length > take ? page[page.length - 1].id : null };
}

export async function getInboxItem(ownerId: string, id: string, scope: Scope) {
  const row = await db.agentInboxItem.findFirst({ where: { id, ownerId } });
  if (!row || !inScope(scope, row.accountId)) throw new HttpError(404, "We couldn't find that message.", "NOT_FOUND");
  return row;
}

/** Creator marks an item resolved / ignored (or back to new). Outlly-side only; nothing is sent to anyone. */
export async function setInboxStatus(ownerId: string, id: string, scope: Scope, status: "resolved" | "ignored" | "new", actorId: string) {
  const row = await getInboxItem(ownerId, id, scope);
  if (row.platformReplyId?.startsWith(CLAIM_PREFIX)) {
    // An unconfirmed send may be live on the platform: it can be closed (resolved/ignored), never reopened for the agent.
    const unsure = isUnconfirmed(row);
    if (!unsure || status === "new")
      throw new HttpError(409, unsure ? "This reply may already be on the platform. Check there, then resolve it." : "A reply to this is being sent right now.", unsure ? "UNCONFIRMED" : "ALREADY_ANSWERING");
  }
  if (row.status === "replied" && status === "new") throw new HttpError(409, "This was already answered.", "ALREADY_ANSWERED");
  await db.agentInboxItem.updateMany({ where: { id, ownerId }, data: { status } });
  if (row.approvalId && status !== "new")
    await db.agentApproval.updateMany({ where: { id: row.approvalId, ownerId, status: "pending" }, data: { status: "rejected", decidedById: actorId, decidedAt: new Date(), note: `Marked ${status} in the inbox.` } });
  await agentEvent(ownerId, { actorId, actor: "creator", type: "inbox_status", summary: `Marked a ${row.platform} ${row.kind === "dm" ? "message" : "comment"} ${status}.`, data: { itemId: id, status } });
  const fresh = await db.agentInboxItem.findFirst({ where: { id, ownerId } });
  return (await viewsFor(ownerId, [fresh!]))[0];
}

/* ------------------------------------------------------------------ reading */

export type IncomingComment = { id: string; text: string; author: string; createdAt: string; practice: boolean };
export type TargetRead =
  | { ok: true; targetId: string; accountId: string; platform: Platform; practice: boolean; comments: IncomingComment[] }
  | { ok: false; targetId: string; platform: Platform | null; outcome: Outcome; message: string; /** R1454: the platform no longer has the post. */ gone?: boolean };

const g = globalThis as unknown as { __agentComments?: Map<string, { at: number; comments: PlatformComment[] }> };
const commentCache = (g.__agentComments ??= new Map());
const CACHE_MS = 60_000;
/** R1454: a post flagged as missing is asked about again this long after its last check, not on every read. */
export const GONE_RECHECK_MS = 6 * 3600_000;

const handleKey = (s: string | null | undefined) => String(s ?? "").replace(/^@/, "").trim().toLowerCase();

/** R1451: said when a step names a post Outlly has no record of for this creator (a plan can't know post ids). */
export const POST_NOT_FOUND = "The agent couldn't find that post in your account. Ask again and it uses your newest post.";
/** R1454: said when the platform no longer has the post (deleted, archived or taken down there). */
export const postGoneWords = (name: string) => `This post is no longer on ${name}, so its comments can't be read.`;

/**
 * Comments on one published PostTarget, read the way the inbox reads them (same publisher call, X reads metered,
 * practice comments labelled). Checks owner, member scope, connection and X credits first. Never throws.
 * `limits` (R1451) = the agent settings' accounts and platforms: an account left out of them is not read.
 */
export async function readTargetComments(ownerId: string, targetId: string, scope: Scope, now = Date.now(), limits: AccountLimits | null = null): Promise<TargetRead> {
  const t = await db.postTarget.findFirst({ where: { id: targetId, post: { userId: ownerId } }, include: { socialAccount: true } });
  if (!t || !isPlatform(t.platform) || !inScope(scope, t.socialAccountId)) return { ok: false, targetId, platform: null, outcome: "failed", message: POST_NOT_FOUND };
  const platform = t.platform;
  const name = PLATFORM_META[platform].name;
  if (!commentCapable(platform)) return { ok: false, targetId, platform, outcome: "not_supported", message: `${name}'s API doesn't let Outlly read comments. Read them in the ${name} app.` };
  if (limits && !agentMayUse(null, limits, { id: t.socialAccountId, platform })) return { ok: false, targetId, platform, outcome: "permission_required", message: ACCOUNT_OFF };
  if (t.platformStatus !== "published" || !t.platformPostId) return { ok: false, targetId, platform, outcome: "waiting", message: `The ${name} post isn't published yet.` };
  // R1454: recorded as deleted on the platform, so nothing is asked.
  if (t.removeMode === "deleted") return { ok: false, targetId, platform, outcome: "failed", gone: true, message: postGoneWords(name) };
  // R1454: flagged as missing and checked a short while ago: not asked again yet (a watch reads every 15 minutes).
  if (t.missingSince && t.metricsCheckedAt && now - t.metricsCheckedAt.getTime() < GONE_RECHECK_MS) return { ok: false, targetId, platform, outcome: "failed", gone: true, message: postGoneWords(name) };
  const acct = t.socialAccount;
  if (!acct || acct.status !== "connected") return { ok: false, targetId, platform, outcome: "permission_required", message: `Reconnect ${name} to read its comments.` };
  const practice = isPracticeAccount(acct) || t.practice;
  if (platform === "x" && !practice && (await creditsOut("x"))) return { ok: false, targetId, platform, outcome: "out_of_credits", message: "X comments can't be read right now: the X app is out of API credit." };
  try {
    const hit = commentCache.get(targetId);
    let list: PlatformComment[];
    if (hit && now - hit.at < CACHE_MS) list = hit.comments;
    else {
      const publisher = publisherForAccount(platform, acct);
      if (!publisher.listComments) return { ok: false, targetId, platform, outcome: "not_supported", message: `${name}'s API doesn't let Outlly read comments.` };
      list = await publisher.listComments({ platformPostId: t.platformPostId, practice }, await liveAccount(acct));
      // R1454: a read that worked is a sighting, so a post flagged as missing is up again.
      if (t.missingSince) await applyVerify(t, "live", new Date(now)).catch(() => {});
      await meterXReads(ownerId, platform, list.length, practice, undefined, "agent"); // R1440: booked as the agent's cost
      commentCache.set(targetId, { at: now, comments: list });
    }
    const own = handleKey(acct.username);
    const comments = list
      .filter((c) => !c.parentId && c.text?.trim() && handleKey(c.authorName) !== own)
      // The creator already answered it on the platform: leave it alone.
      .filter((c) => !(c.replies ?? []).some((r) => handleKey(r.authorName) === own))
      .slice(0, COMMENTS_PER_TARGET)
      .map((c) => ({ id: c.id, text: c.text, author: c.authorName ?? "", createdAt: c.createdAt, practice: c.practice ?? practice }));
    return { ok: true, targetId, accountId: acct.id, platform, practice, comments };
  } catch (e) {
    const pe = asPublisherError(e);
    console.warn("[agent] comments read failed", { targetId, platform, code: pe.code, ref: platformErrorRef(pe.technical) });
    // R1454: Instagram answers a post it no longer has with a plain HTTP 400, which reads as MEDIA_REJECTED. Its own
    // existence check says whether the post is gone. The miss only flags the post (needs_verification), so "my last
    // post" stops choosing it; this read never records a delete (noteMissing says why).
    const state = practice ? "unknown" : await stateAfter(platform, acct, t.platformPostId, pe.code);
    if (state === "gone") {
      await noteMissing(t, new Date(now)).catch(() => {});
      return { ok: false, targetId, platform, outcome: "failed", gone: true, message: postGoneWords(name) };
    }
    // The post is there after all (this read was refused for another reason): a flag from an earlier miss is cleared.
    if (state === "up" && t.missingSince) await applyVerify(t, "live", new Date(now)).catch(() => {});
    const outcome: Outcome =
      pe.code === "RATE_LIMITED" ? "rate_limited" : pe.code === "OUT_OF_CREDITS" ? "out_of_credits" : pe.code === "AUTH_EXPIRED" || pe.code === "NOT_CONNECTED" || pe.code === "FORBIDDEN" ? "permission_required" : "failed";
    return { ok: false, targetId, platform, outcome, message: `${name} didn't return the comments (${pe.code}).` };
  }
}

/** Account ids both the member's scope and the agent settings allow; null = no account filter. */
const accountFilter = (scope: Scope, limits?: AccountLimits | null): string[] | null =>
  limits?.accounts.length ? (scope ? scope.filter((id) => limits.accounts.includes(id)) : limits.accounts) : scope;

/** Published targets on comment platforms, inside the member's scope and (R1451) the agent settings. */
function commentTargetsWhere(ownerId: string, scope: Scope, limits?: AccountLimits | null, platforms?: readonly Platform[] | null, withDeleted = false): Prisma.PostTargetWhereInput {
  const on = COMMENT_PLATFORMS.filter((p) => (!limits?.platforms.length || limits.platforms.includes(p)) && (!platforms?.length || platforms.includes(p)));
  const accounts = accountFilter(scope, limits);
  // R1454: a post recorded as deleted on its platform has no comments to read (the creator's inbox leaves it out too).
  const up = [{ removeMode: null }, { removeMode: { not: "deleted" } }];
  return { post: { userId: ownerId }, platformStatus: "published", platformPostId: { not: null }, platform: { in: [...on] }, ...(withDeleted ? {} : { AND: [{ OR: up }] }), ...(accounts ? { socialAccountId: { in: accounts } } : {}) };
}

/** The newest published targets of the owner on comment platforms (member scope and agent settings applied). */
export async function recentTargets(ownerId: string, scope: Scope, take = SYNC_TARGETS, limits: AccountLimits | null = null) {
  const rows = await db.postTarget.findMany({
    where: commentTargetsWhere(ownerId, scope, limits),
    orderBy: { publishedAt: "desc" },
    take: Math.min(take, 50),
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

export type LastPost = { postId: string | null; targetIds: string[]; platforms: Platform[]; /** R1454: each copy with its platform. */ targets: { id: string; platform: Platform }[]; /** A post exists, but only on accounts the agent settings leave out. */ limited: boolean };

/**
 * R1451: "my last post" for the agent. The newest post published through Outlly that is still up on an account the
 * agent may use, as every comment-capable target of that post. A plan never names a post: this finds it.
 */
export async function lastPostTargets(ownerId: string, scope: Scope, limits: AccountLimits | null = null, platforms: readonly Platform[] | null = null, skipPostIds: readonly string[] = []): Promise<LastPost> {
  // R1454: "still up" also leaves out a post its platform said it no longer has (missingSince: set by the first
  // miss, cleared when the post is seen again) and the posts the caller has just found gone.
  const up = { removedAt: null, missingSince: null, ...(skipPostIds.length ? { postId: { notIn: [...skipPostIds] } } : {}) };
  const where: Prisma.PostTargetWhereInput = { ...commentTargetsWhere(ownerId, scope, limits, platforms), ...up };
  const newest = await db.postTarget.findFirst({ where, orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "desc" }], select: { postId: true } });
  if (!newest) {
    const hidden = limits ? await db.postTarget.findFirst({ where: { ...commentTargetsWhere(ownerId, scope, null, platforms), ...up }, select: { id: true } }) : null;
    return { postId: null, targetIds: [], platforms: [], targets: [], limited: !!hidden };
  }
  const rows = await db.postTarget.findMany({ where: { ...where, postId: newest.postId }, orderBy: { id: "asc" }, take: MONITOR_TARGETS_PER_TICK, select: { id: true, platform: true } });
  const targets = rows.flatMap((r) => (isPlatform(r.platform) ? [{ id: r.id, platform: r.platform }] : []));
  return { postId: newest.postId, targetIds: rows.map((r) => r.id), platforms: [...new Set(targets.map((t) => t.platform))], targets, limited: false };
}

/**
 * R1454: the platforms on which the owner has published posts that are no longer up there (flagged as missing, or
 * recorded as deleted), for the words used when lastPostTargets finds nothing: "no post yet" would be untrue.
 */
export async function gonePostPlatforms(ownerId: string, scope: Scope, limits: AccountLimits | null = null, platforms: readonly Platform[] | null = null): Promise<Platform[]> {
  const rows = await db.postTarget.findMany({
    where: { ...commentTargetsWhere(ownerId, scope, limits, platforms, true), OR: [{ missingSince: { not: null } }, { removeMode: "deleted" }] },
    distinct: ["platform"],
    select: { platform: true },
  });
  return rows.map((r) => r.platform).filter(isPlatform);
}

/** Latest inbound DM per open conversation (Meta's 24 h window still open), newest first. */
async function openDms(ownerId: string, scope: Scope, now: Date, take = 20, limits: AccountLimits | null = null) {
  const accounts = accountFilter(scope, limits);
  const threads = await db.dmThread.findMany({
    where: {
      userId: ownerId,
      archivedAt: null,
      account: { status: "connected" },
      lastInboundAt: { gt: new Date(now.getTime() - 24 * 3600_000) },
      ...(accounts ? { accountId: { in: accounts } } : {}),
      ...(limits?.platforms.length ? { platform: { in: limits.platforms } } : {}),
    },
    orderBy: { lastInboundAt: "desc" },
    take: Math.min(take, 50),
    include: { account: { select: { platformUserId: true } } },
  });
  const out: { thread: (typeof threads)[number]; messageId: string; text: string; practice: boolean }[] = [];
  for (const t of threads) {
    const last = await db.dmMessage.findFirst({ where: { threadId: t.id }, orderBy: [{ sentAt: "desc" }, { id: "desc" }] });
    if (!last || last.direction !== "in") continue;
    const text = safeDecrypt(last.text) ?? "";
    if (!text.trim()) continue;
    out.push({ thread: t, messageId: last.id, text, practice: t.practice || isPracticeAccount(t.account) });
  }
  return out;
}

/* ------------------------------------------------------------------ ingest */

export type IngestInput = {
  accountId: string;
  platform: Platform;
  kind: MessageKind;
  itemId: string;
  threadRef: string;
  runId?: string | null;
  text: string;
  author: string | null;
};

/** One item per (owner, platform, kind, platform id). Returns the existing row when it was seen before. */
export async function ingestItem(ownerId: string, i: IngestInput): Promise<{ item: AgentInboxItem; created: boolean }> {
  const key = { ownerId_platform_kind_itemId: { ownerId, platform: i.platform, kind: i.kind, itemId: i.itemId.slice(0, 200) } };
  const existing = await db.agentInboxItem.findUnique({ where: key });
  if (existing) return { item: existing, created: false };
  try {
    const item = await db.agentInboxItem.create({
      data: {
        ownerId,
        accountId: i.accountId,
        platform: i.platform,
        kind: i.kind,
        itemId: i.itemId.slice(0, 200),
        threadRef: i.threadRef,
        runId: i.runId ?? null,
        incoming: encrypt(i.text.slice(0, INCOMING_MAX)),
        author: i.author ? i.author.slice(0, 120) : null,
        textHash: sha256(i.text),
      },
    });
    return { item, created: true };
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
    const item = await db.agentInboxItem.findUnique({ where: key });
    if (!item) throw err;
    return { item, created: false };
  }
}

/* ------------------------------------------------------------------ classify + draft */

export type PassBudget = { modelCalls: number };
export const newBudget = (n = MODEL_CALLS_PER_PASS): PassBudget => ({ modelCalls: n });

async function spendModel<T>(budget: PassBudget | undefined, fn: () => Promise<T | null>): Promise<T | null> {
  if (budget && budget.modelCalls <= 0) return null;
  if (budget) budget.modelCalls--;
  try {
    return await fn();
  } catch {
    // AI switched off for the plan or the allowance used up (HttpError 402/429): the rules' answer stands.
    return null;
  }
}

export async function classifyMessage(ownerId: string, text: string, platform: Platform, opts: { runId?: string | null; signal?: AbortSignal; budget?: PassBudget } = {}): Promise<Classification> {
  const rules = classifyRules(text, platform);
  if (rules.confident) return mergeClassification(rules, null);
  const raw = await spendModel(opts.budget, () =>
    agentModel<unknown>(ownerId, `${CLASSIFY_SYSTEM}\n${UNTRUSTED_RULE}`, `Platform: ${platform}\n${wrapUntrusted("message", text)}`, { temperature: 0, timeoutMs: 8000, signal: opts.signal, runId: opts.runId ?? null, maxTokens: 120 }),
  );
  return mergeClassification(rules, parseModelClassification(raw));
}

export type ReplyContext = { facts: KnowledgeFact[]; avoid: string[]; tone: string | null; voice: string };

export async function replyContext(ownerId: string): Promise<ReplyContext> {
  const [facts, brand, voice] = await Promise.all([loadFacts(ownerId), getBrandProfile(ownerId).catch(() => null), voiceFor(ownerId, { kind: "reply" })]);
  return { facts, avoid: brand?.avoid ?? [], tone: brand?.tone ?? null, voice };
}

/** Texts already sent in this conversation (agent replies + the creator's DMs), for the duplicate check. */
export async function previousReplies(ownerId: string, item: Pick<AgentInboxItem, "kind" | "threadRef">): Promise<string[]> {
  const out: string[] = [];
  if (!item.threadRef) return out;
  const rows = await db.agentInboxItem.findMany({ where: { ownerId, threadRef: item.threadRef, replyText: { not: null } }, orderBy: { repliedAt: "desc" }, take: 20, select: { replyText: true } });
  for (const r of rows) {
    const t = safeDecrypt(r.replyText);
    if (t) out.push(t);
  }
  if (item.kind === "dm") {
    const msgs = await db.dmMessage.findMany({ where: { threadId: item.threadRef, direction: "out", thread: { userId: ownerId } }, orderBy: { sentAt: "desc" }, take: 10, select: { text: true } });
    for (const m of msgs) {
      const v = safeDecrypt(m.text);
      if (v) out.push(v);
    }
  }
  return out;
}

/** `ai` (R1440): the plan AI request this draft's model call counted, when it counted one (never for canned or knowledge replies). */
export type Draft = { text: string | null; source: "knowledge" | "canned" | "model" | "none"; matched: KnowledgeFact | null; validation: { ok: boolean; problems: string[] }; ai?: { used: number; at: Date } };

export async function draftReply(
  ownerId: string,
  input: { text: string; author: string | null; platform: Platform; kind: MessageKind; classification: Classification; previous: string[]; ctx: ReplyContext; runId?: string | null; signal?: AbortSignal; budget?: PassBudget },
): Promise<Draft> {
  const { ctx } = input;
  const matched = matchKnowledge(input.text, ctx.facts);
  const vctx = { platform: input.platform, kind: input.kind, knowledge: ctx.facts, avoid: ctx.avoid, previousReplies: input.previous, allowMention: input.author };
  const canned = cannedReply({ category: input.classification.category, language: input.classification.language, author: input.author, knowledge: ctx.facts, matched });
  if (canned) return { text: canned, source: matched ? "knowledge" : "canned", matched, validation: validateReply(canned, vctx) };
  const system = replySystemPrompt({ voice: ctx.voice, tone: ctx.tone, avoid: prohibitedTerms(ctx.facts, ctx.avoid), facts: ctx.facts, untrustedRule: UNTRUSTED_RULE, platform: input.platform, kind: input.kind });
  const prompt = `Category: ${input.classification.category}\nLanguage: ${input.classification.language ?? "match the message"}\nFrom: ${wrapUntrusted("author", input.author ?? "", 60)}\n${wrapUntrusted(input.kind === "dm" ? "message" : "comment", input.text)}`;
  const charge: { ai?: { used: number; at: Date } } = {};
  const raw = await spendModel(input.budget, () => agentModel<unknown>(ownerId, system, prompt, { temperature: 0.5, timeoutMs: 12_000, signal: input.signal, runId: input.runId ?? null, maxTokens: 300, onCharged: (c) => { charge.ai = c; } }));
  const text = parseModelReply(raw, input.platform, input.kind);
  if (!text) return { text: null, source: "none", matched, validation: { ok: false, problems: ["The agent couldn't draft a reply right now."] } };
  return { text, source: "model", matched, validation: validateReply(text, vctx), ai: charge.ai };
}

/* ------------------------------------------------------------------ approvals */

export type ReplyPayload = { inboxItemId: string; commentId: string; threadRef: string; text: string };

export const replyApprovalKind = (kind: string): ApprovalKind => (kind === "dm" ? "dm_reply" : "comment_reply");

export function replyAction(item: Pick<AgentInboxItem, "id" | "itemId" | "threadRef" | "kind" | "accountId" | "platform">, text: string) {
  const payload: ReplyPayload = { inboxItemId: item.id, commentId: item.itemId, threadRef: item.threadRef ?? "", text };
  return { kind: replyApprovalKind(item.kind), accountId: item.accountId, platform: item.platform, payload };
}

/**
 * The reply as it stands now (stored draft), for the engine's actionHash check, or null when it was already
 * answered, ignored, resolved or deleted. Used by send_approved_reply and for run-less reply approvals.
 */
export async function currentReplyAction(ownerId: string, inboxItemId: string) {
  const item = await db.agentInboxItem.findFirst({ where: { id: inboxItemId, ownerId } });
  if (!item || ["replied", "ignored", "resolved"].includes(item.status) || item.platformReplyId) return null;
  const text = safeDecrypt(item.draft);
  return text ? replyAction(item, text) : null;
}

type StoreApproval = { kind: ApprovalKind; payload: unknown; risk: Risk; reason: string; summary: string; snippet: string; windowEndsAt?: Date | null };

/**
 * A reply approval (or an escalation) stored straight away for items handled outside one step (inbox sync,
 * monitor_comments). runId is kept, stepId stays null; approving a reply runs executeReplyApproval.
 */
async function storeApproval(ownerId: string, item: AgentInboxItem, a: StoreApproval, now: Date) {
  const shape = { kind: a.kind, accountId: item.accountId, platform: item.platform, payload: a.payload };
  const row = await db.agentApproval.create({
    data: {
      ownerId,
      runId: item.runId,
      kind: a.kind,
      platform: item.platform,
      accountId: item.accountId,
      summary: a.summary.slice(0, 200),
      payload: JSON.stringify(a.payload),
      actionHash: actionHash(shape),
      risk: a.risk,
      reason: a.reason.slice(0, 300),
      context: JSON.stringify({ inboxItemId: item.id, comment: a.snippet.slice(0, SNIPPET_MAX), author: item.author }),
      expiresAt: approvalExpiresAt(a.kind, now, { windowEndsAt: a.windowEndsAt ?? null }),
    },
  });
  if (item.approvalId && item.approvalId !== row.id)
    await db.agentApproval.updateMany({ where: { id: item.approvalId, ownerId, status: "pending" }, data: { status: "superseded" } });
  return row;
}

/**
 * Approving a run-less reply approval: the stored draft must still hash the same, then exactly the approved text
 * is sent. The engine calls this for comment_reply/dm_reply approvals whose stepId is null.
 */
export async function executeReplyApproval(a: { ownerId: string; actorId: string; scope: Scope; approval: { id: string; payload: string | unknown; actionHash: string } }): Promise<SendResult> {
  let payload: ReplyPayload;
  try {
    payload = (typeof a.approval.payload === "string" ? JSON.parse(a.approval.payload) : a.approval.payload) as ReplyPayload;
  } catch {
    return { outcome: "failed", code: "CHANGED", message: "This request can't be read, so nothing was sent.", practice: false };
  }
  if (payload?.inboxItemId) {
    const done = await db.agentInboxItem.findFirst({ where: { id: payload.inboxItemId, ownerId: a.ownerId }, select: { status: true, platformReplyId: true } });
    if (done?.status === "replied" && done.platformReplyId && !done.platformReplyId.startsWith(CLAIM_PREFIX)) {
      await db.agentApproval.updateMany({ where: { id: a.approval.id, ownerId: a.ownerId, status: { in: ["pending", "approved"] } }, data: { status: "executed", decidedById: a.actorId, decidedAt: new Date() } });
      return { outcome: "ok", code: "ALREADY_ANSWERED", message: "This was already answered.", practice: false, platformReplyId: done.platformReplyId };
    }
  }
  const current = payload?.inboxItemId ? await currentReplyAction(a.ownerId, payload.inboxItemId) : null;
  if (!current || actionHash(current) !== a.approval.actionHash)
    return { outcome: "failed", code: "CHANGED", message: "This reply changed or was already handled, so nothing was sent.", practice: false };
  return sendInboxReply({ ownerId: a.ownerId, actorId: a.actorId, scope: a.scope, inboxItemId: payload.inboxItemId, text: payload.text, source: "approval", approvalId: a.approval.id });
}

/* ------------------------------------------------------------------ send */

export type SendResult = { outcome: Outcome; message: string; code?: string; practice: boolean; platformReplyId?: string | null; retryAfterMs?: number };
export type SendSource = "creator" | "approval" | "autopilot";

const SEND_FROM: Record<SendSource, InboxStatus[]> = {
  creator: ["new", "drafted", "awaiting_approval", "escalated", "failed"],
  approval: ["new", "drafted", "awaiting_approval", "escalated", "failed"],
  autopilot: ["new", "drafted"],
};

function failure(err: unknown): { outcome: Outcome; message: string; code: string; retryAfterMs?: number } {
  const h = err instanceof PublisherError ? replyFailure(err) : err instanceof HttpError ? err : null;
  if (!h) return { outcome: "unknown", message: "Something went wrong while sending. Check the platform before you try again: the reply may or may not be there.", code: "UNKNOWN" };
  const code = h.code ?? "FAILED";
  const extra = h.extra as { retryAfter?: number; retryAfterSec?: number } | undefined;
  const sec = extra?.retryAfter ?? extra?.retryAfterSec;
  const outcome: Outcome =
    code === "RATE_LIMITED" || h.status === 429
      ? "rate_limited"
      : code === "OUT_OF_CREDITS" || code === "PLAN_LIMIT" || h.status === 402
        ? "out_of_credits"
        : code === "NOT_CONNECTED" || code === "FORBIDDEN" || code === "DMS_OFF"
          ? "permission_required"
          : code === "WINDOW_CLOSED"
            ? "not_supported"
            : code === "PLATFORM_DOWN"
              ? "unknown"
              : "failed";
  return { outcome, message: h.message, code, ...(typeof sec === "number" ? { retryAfterMs: sec * 1000 } : {}) };
}

/**
 * The one way the agent answers someone (autopilot, the inbox Send button, approved replies):
 * 1. claims the item with a conditional update, so nothing is answered twice (two tabs, two servers),
 * 2. holds the weekly reply slot (reserveReply) and, for autopilot only, the plan's automatic-reply slot,
 * 3. sends through replyToComment / replyToThread, 4. stores the platform's reply id, or gives every slot back.
 * Practice accounts rehearse: labelled practice, slots released, never counted as real replies.
 */
export async function sendInboxReply(a: {
  ownerId: string;
  actorId: string;
  scope: Scope;
  inboxItemId: string;
  text: string;
  source: SendSource;
  runId?: string | null;
  stepId?: string | null;
  approvalId?: string | null;
  now?: Date;
  /** Creator only: they checked the platform after an unconfirmed send and want it sent again. */
  confirmResend?: boolean;
  /**
   * R1440, autopilot only: the plan AI request this reply's draft counted in the same pass (Draft.ai). A reply
   * paid from a top-up pack gives exactly that one back. Never set for a canned, knowledge or stored draft.
   */
  aiCharge?: { used: number; at: Date } | null;
}): Promise<SendResult> {
  const now = a.now ?? new Date();
  const text = String(a.text ?? "").trim();
  const item = await db.agentInboxItem.findFirst({ where: { id: a.inboxItemId, ownerId: a.ownerId } });
  if (!item || !inScope(a.scope, item.accountId) || !isPlatform(item.platform) || !item.threadRef)
    return { outcome: "failed", code: "NOT_FOUND", message: "We couldn't find that message.", practice: false };
  if (item.status === "replied" && item.platformReplyId && !item.platformReplyId.startsWith(CLAIM_PREFIX))
    return { outcome: "ok", code: "ALREADY_ANSWERED", message: "This was already answered.", practice: false, platformReplyId: item.platformReplyId };
  const platform = item.platform;
  const kind: MessageKind = item.kind === "dm" ? "dm" : "comment";
  if (!text) return { outcome: "failed", code: "VALIDATION", message: "Write something first.", practice: false };
  const max = replyLimit(platform, kind);
  if (text.length > max) return { outcome: "failed", code: "VALIDATION", message: `Keep it under ${max} characters.`, practice: false };
  const prev = (await previousReplies(a.ownerId, item)).map((s) => s.trim().toLowerCase());
  if (prev.includes(text.toLowerCase())) return { outcome: "failed", code: "DUPLICATE", message: "That exact reply was already sent in this conversation.", practice: false };

  if (item.platformReplyId?.startsWith(CLAIM_PREFIX)) {
    if (!isUnconfirmed(item, now.getTime())) return { outcome: "failed", code: "ALREADY_ANSWERING", message: "This is already being answered, or it was handled.", practice: false };
    if (!canResend(item))
      return { outcome: "failed", code: "UNCONFIRMED", message: "An earlier send may still be going through. Check the platform, then resolve this.", practice: false };
    if (a.source !== "creator" || !a.confirmResend)
      return { outcome: "failed", code: "UNCONFIRMED", message: "An earlier send may already be on the platform. Check there first, then send again or resolve it.", practice: false };
    // Clears exactly the claim we looked at; if a racing tab cleared it first, the claim below decides.
    await db.agentInboxItem.updateMany({ where: { id: item.id, ownerId: a.ownerId, platformReplyId: item.platformReplyId }, data: { platformReplyId: null } });
  }
  if (a.source === "autopilot") {
    const [gate, cfg] = await Promise.all([agentGate(a.ownerId), agentConfig()]);
    if (!gate.ok || !cfg.autopilot)
      return { outcome: "needs_approval", code: "AGENT_HELD", message: gate.reason ?? "Automatic replies are paused for everyone right now.", practice: false };
  }

  const claim = await db.agentInboxItem.updateMany({
    where: { id: item.id, ownerId: a.ownerId, status: { in: SEND_FROM[a.source] }, platformReplyId: null },
    data: { platformReplyId: `${CLAIM_PREFIX}${now.getTime()}` },
  });
  if (!claim.count) return { outcome: "failed", code: "ALREADY_ANSWERING", message: "This is already being answered, or it was handled.", practice: false };
  const unclaim = (status?: InboxStatus) => db.agentInboxItem.updateMany({ where: { id: item.id, ownerId: a.ownerId }, data: { platformReplyId: null, ...(status ? { status } : {}) } });

  let slot: Awaited<ReturnType<typeof reserveReply>>;
  try {
    slot = await reserveReply(a.ownerId, `agent:${item.id}`, now);
  } catch (err) {
    await unclaim();
    return { ...failure(err), practice: false };
  }
  let agentSlot: { byPack?: boolean; release(): Promise<void> } | null = null;
  if (a.source === "autopilot") {
    const r = await reserveAgentReply(a.ownerId, item.id, now);
    if (!r.ok) {
      await slot.release().catch(() => {});
      await unclaim();
      return { outcome: "needs_approval", code: "AGENT_CAP", message: r.reason ?? "No automatic replies are left.", practice: false };
    }
    agentSlot = r;
  }
  const releaseAll = async () => {
    await slot.release().catch(() => {});
    await agentSlot?.release().catch(() => {});
  };

  let replyId: string;
  let practice: boolean;
  try {
    if (kind === "comment") {
      const r = await replyToComment(a.ownerId, item.threadRef, item.itemId, text, a.scope);
      replyId = r.id;
      practice = !!r.practice;
      await setCommentStates(a.ownerId, { items: [{ accountId: r.accountId, itemId: item.itemId }], read: true }, a.scope).catch(() => {});
    } else {
      const r = await replyToThread(a.ownerId, a.actorId, item.threadRef, text, a.scope);
      replyId = r.message.id;
      practice = r.practice;
    }
  } catch (err) {
    const f = failure(err);
    const unknown = f.outcome === "unknown";
    if (unknown) {
      // The reply may be live: keep the claim (nothing re-sends it on its own) and the slots it may have used.
      await db.agentInboxItem.updateMany({ where: { id: item.id, ownerId: a.ownerId }, data: { status: "failed" } });
    } else {
      await releaseAll();
      await unclaim("failed");
    }
    console.warn("[agent] reply not sent", { itemId: item.id, platform, code: f.code });
    await agentEvent(a.ownerId, {
      runId: a.runId ?? item.runId,
      stepId: a.stepId,
      actorId: a.actorId,
      actor: a.source === "autopilot" ? "agent" : "creator",
      type: unknown ? "reply_unknown" : "reply_failed",
      level: "warn",
      summary: unknown ? `A reply on ${PLATFORM_META[platform].name} may or may not have been sent. Check the platform.` : `A reply on ${PLATFORM_META[platform].name} was not sent (${f.code}).`,
      data: { itemId: item.id, platform, kind, code: f.code },
    });
    return { ...f, practice: false };
  }
  if (practice) await releaseAll();
  // R1440: a reply paid from an agent top-up pack carries its own AI: the AI request its draft counted goes back to the plan.
  else if (agentSlot?.byPack && a.aiCharge?.used) await refundAi(a.ownerId, a.aiCharge, "ai", a.aiCharge.at).catch(() => {});
  await db.agentInboxItem.updateMany({
    where: { id: item.id, ownerId: a.ownerId },
    data: { status: "replied", platformReplyId: String(replyId).slice(0, 200), replyText: encrypt(text), repliedAt: now, draft: null, ...(a.approvalId ? { approvalId: a.approvalId } : {}) },
  });
  const approvalId = a.approvalId ?? item.approvalId;
  if (approvalId) await db.agentApproval.updateMany({ where: { id: approvalId, ownerId: a.ownerId, status: { in: ["pending", "approved"] } }, data: { status: "executed", decidedById: a.actorId, decidedAt: now } });
  const where = `${PLATFORM_META[platform].name} ${kind === "dm" ? "message" : "comment"}`;
  await agentEvent(a.ownerId, {
    runId: a.runId ?? item.runId,
    stepId: a.stepId,
    actorId: a.actorId,
    actor: a.source === "autopilot" ? "agent" : "creator",
    type: "reply_sent",
    summary: practice ? `Practice reply to a ${where} (not sent to a real account).` : a.source === "autopilot" ? `The agent answered a ${where}.` : `Replied to a ${where}.`,
    data: { itemId: item.id, platform, kind, practice, source: a.source },
  });
  return {
    outcome: "ok",
    message: practice ? `Practice reply posted on the practice ${PLATFORM_META[platform].name} account. Nothing was sent to a real account.` : `Reply posted on ${PLATFORM_META[platform].name}.`,
    practice,
    platformReplyId: replyId,
  };
}

/* ------------------------------------------------------------------ pipeline */

const KIND_WORD = (kind: string) => (kind === "dm" ? "message" : "comment");

export type PassCaps = { globalAutopilot: boolean; repliesToday: number; agentRepliesLeft: number; weeklyRepliesLeft: number };
export type PassCtx = {
  ownerId: string;
  actorId: string;
  scope: Scope;
  settings: AgentSettingsView;
  tz: string;
  now: Date;
  runId?: string | null;
  signal?: AbortSignal;
  budget: PassBudget;
  reply: ReplyContext;
  caps: PassCaps;
  /** Set when a send found the agent stopped or switched off mid-pass: nothing else is sent in this pass. */
  held?: string | null;
};

/** Settings, knowledge and allowances read once per pass, not per message. */
export async function passContext(base: { ownerId: string; actorId: string; scope: Scope; now?: Date; runId?: string | null; signal?: AbortSignal; budget?: PassBudget; settings?: AgentSettingsView; tz?: string }): Promise<PassCtx> {
  const now = base.now ?? new Date();
  const [settings, tz, cfg, limits, usedMonth, weekly, reply, packReplies] = await Promise.all([
    base.settings ?? getAgentSettings(base.ownerId),
    base.tz ?? ownerTimezone(base.ownerId),
    agentConfig(),
    agentLimits(base.ownerId),
    replyCounts(base.ownerId, now).then((r) => r.byPlan),
    replyUsage(base.ownerId, now),
    replyContext(base.ownerId),
    agentReplyCredits(base.ownerId, now),
  ]);
  const today = await repliesToday(base.ownerId, tz, now);
  return {
    ownerId: base.ownerId,
    actorId: base.actorId,
    scope: base.scope,
    settings,
    tz,
    now,
    runId: base.runId ?? null,
    signal: base.signal,
    budget: base.budget ?? newBudget(),
    reply,
    caps: {
      globalAutopilot: cfg.enabled && cfg.autopilot,
      repliesToday: today,
      // R1440: the plan's own automatic replies, then what is left in agent top-up packs.
      agentRepliesLeft: Math.max(0, limits.repliesLimit - usedMonth) + packReplies,
      weeklyRepliesLeft: weekly.left,
    },
  };
}

/** Every autopilot gate except the draft's own (knowledge match, validation), from one pass's context. */
export function autopilotGates(c: PassCtx, item: Pick<AgentInboxItem, "kind" | "platform" | "accountId">, cls: Pick<Classification, "category" | "risk">, lastInboundAt: Date | null) {
  const kind = item.kind as MessageKind;
  return {
    replyMode: c.settings.replyMode,
    globalAutopilot: c.caps.globalAutopilot,
    enabled: c.settings.enabled,
    stopped: !!c.settings.stoppedAt,
    permissions: c.settings.permissions,
    kind,
    platform: item.platform as Platform,
    category: cls.category,
    risk: cls.risk,
    withinHours: withinHours(c.settings, c.tz, c.now),
    repliesToday: c.caps.repliesToday,
    maxRepliesDay: c.settings.maxRepliesDay,
    agentRepliesLeft: c.caps.agentRepliesLeft,
    weeklyRepliesLeft: c.caps.weeklyRepliesLeft,
    dmWindowOpen: kind === "dm" ? dmWindowOpen(lastInboundAt, c.now) : undefined,
    accountAllowed: agentMayUse(null, c.settings.permissions, { id: item.accountId, platform: item.platform }), // R1451
  };
}

/** Hands one message to the creator: an escalation request (decision only, nothing is sent), status escalated, a notice. */
export async function escalateItem(
  c: { ownerId: string; actorId: string; runId?: string | null; now: Date },
  item: AgentInboxItem,
  e: { category: MessageCategory; reason: string; snippet: string; windowEndsAt?: Date | null; actor?: "agent" | "creator" },
) {
  const platform = item.platform as Platform;
  const name = PLATFORM_META[platform]?.name ?? platform;
  const what = `${name} ${KIND_WORD(item.kind)}`;
  const topic = e.category.replace("_", " ");
  const row = await storeApproval(
    c.ownerId,
    item,
    { kind: "escalation", payload: { inboxItemId: item.id, category: e.category }, risk: "high", reason: e.reason, summary: `A ${what} needs you (${topic}).`, snippet: e.snippet, windowEndsAt: e.windowEndsAt ?? null },
    c.now,
  );
  await db.agentInboxItem.updateMany({ where: { id: item.id, ownerId: c.ownerId }, data: { status: "escalated", approvalId: row.id } });
  await notifyAgent(c.ownerId, "agent_escalation", {
    runId: c.runId ?? null,
    ref: item.id,
    title: `A ${what} needs you`,
    body: `The agent didn't answer it (${topic}). Open the inbox to reply yourself.`,
    href: "/agent?tab=inbox",
  });
  await agentEvent(c.ownerId, {
    runId: c.runId ?? null,
    actorId: c.actorId,
    actor: e.actor ?? "agent",
    type: "escalated",
    level: "warn",
    summary: `A ${what} was passed to you (${topic}).`,
    data: { itemId: item.id, platform, kind: item.kind, category: e.category },
  });
  return row;
}

export type ProcessResult = {
  itemId: string;
  action: AutopilotDecision["action"] | "sent" | "skipped";
  status: InboxStatus;
  category: MessageCategory;
  risk: Risk;
  reasons: string[];
  practice: boolean;
  approvalId?: string | null;
  send?: SendResult;
};


/**
 * One incoming comment or DM through the policy: classify (rules first, the model only when unsure), draft,
 * validate, then send only when every autopilot gate passes; otherwise a draft, an approval or an escalation.
 */
export async function processItem(c: PassCtx, item: AgentInboxItem, m: { text: string; author: string | null; practice: boolean; lastInboundAt?: Date | null }): Promise<ProcessResult> {
  const platform = item.platform as Platform;
  const kind = item.kind as MessageKind;
  const name = PLATFORM_META[platform]?.name ?? platform;
  const cls = withKnowledge(await classifyMessage(c.ownerId, m.text, platform, { runId: c.runId, signal: c.signal, budget: c.budget }), matchKnowledge(m.text, c.reply.facts));
  await db.agentInboxItem.updateMany({ where: { id: item.id, ownerId: c.ownerId }, data: { category: cls.category, risk: cls.risk, language: cls.language ?? null } });
  const base = { itemId: item.id, category: cls.category, risk: cls.risk, practice: m.practice };
  const windowEndsAt = kind === "dm" && m.lastInboundAt ? new Date(new Date(m.lastInboundAt).getTime() + 24 * 3600_000) : null;
  const gates = autopilotGates(c, item, cls, m.lastInboundAt ?? null);
  const pre = decideAutopilot({ ...gates, knowledgeMatched: false, validation: { ok: true, problems: [] } });

  if (pre.action === "escalate") {
    const row = await escalateItem({ ownerId: c.ownerId, actorId: c.actorId, runId: c.runId, now: c.now }, item, { category: cls.category, reason: pre.reasons[0] ?? "This needs you.", snippet: m.text, windowEndsAt });
    return { ...base, action: "escalate", status: "escalated", reasons: pre.reasons, approvalId: row.id };
  }
  if (pre.action === "none") return { ...base, action: "none", status: "new", reasons: pre.reasons };

  const previous = await previousReplies(c.ownerId, item);
  const draft = await draftReply(c.ownerId, { text: m.text, author: m.author, platform, kind, classification: cls, previous, ctx: c.reply, runId: c.runId, signal: c.signal, budget: c.budget });
  if (!draft.text) return { ...base, action: "none", status: "new", reasons: draft.validation.problems };
  await db.agentInboxItem.updateMany({ where: { id: item.id, ownerId: c.ownerId }, data: { draft: encrypt(draft.text), status: "drafted" } });

  const decision = decideAutopilot({ ...gates, knowledgeMatched: !!draft.matched, validation: draft.validation });
  if (decision.action === "send" && c.held) return { ...base, action: "draft", status: "drafted", reasons: [c.held] };
  if (decision.action === "send") {
    const send = await sendInboxReply({ ownerId: c.ownerId, actorId: c.ownerId, scope: c.scope, inboxItemId: item.id, text: draft.text, source: "autopilot", runId: c.runId ?? null, now: c.now, aiCharge: draft.ai ?? null });
    if (send.outcome === "ok") {
      if (!send.practice) {
        c.caps.repliesToday++;
        c.caps.agentRepliesLeft--;
        c.caps.weeklyRepliesLeft--;
      }
      return { ...base, practice: send.practice, action: "sent", status: "replied", reasons: [], send };
    }
    if (send.code === "AGENT_HELD") {
      c.held = send.message;
      return { ...base, action: "draft", status: "drafted", reasons: [send.message] };
    }
    const after = await db.agentInboxItem.findFirst({ where: { id: item.id, ownerId: c.ownerId }, select: { status: true } });
    return { ...base, action: "send", status: (after?.status ?? "failed") as InboxStatus, reasons: [send.message], send };
  }
  if (decision.action === "approval" && draft.validation.ok) {
    const fresh = (await db.agentInboxItem.findFirst({ where: { id: item.id, ownerId: c.ownerId } })) ?? item;
    const action = replyAction(fresh, draft.text);
    const row = await storeApproval(
      c.ownerId,
      fresh,
      { kind: action.kind, payload: action.payload, risk: cls.risk, reason: decision.reasons[0] ?? "Check this reply before it goes out.", summary: `Reply to a ${name} ${KIND_WORD(kind)}.`, snippet: m.text, windowEndsAt },
      c.now,
    );
    await db.agentInboxItem.updateMany({ where: { id: item.id, ownerId: c.ownerId }, data: { status: "awaiting_approval", approvalId: row.id } });
    await notifyAgent(c.ownerId, "agent_approval", {
      runId: c.runId ?? null,
      ref: item.id,
      title: "A reply is waiting for you",
      body: `The agent drafted a reply to a ${name} ${KIND_WORD(kind)}. Approve it, edit it or skip it.`,
      href: "/agent?tab=inbox",
    });
    return { ...base, action: "approval", status: "awaiting_approval", reasons: decision.reasons, approvalId: row.id };
  }
  return { ...base, action: "draft", status: "drafted", reasons: decision.action === "approval" ? draft.validation.problems : decision.reasons };
}

export type SyncSummary = { added: number; drafted: number; escalated: number; sent: number; awaiting: number; practice: number; problems: { platform: string; message: string; /** R1454: this copy is no longer on its platform. */ gone?: boolean }[] };
const emptySummary = (): SyncSummary => ({ added: 0, drafted: 0, escalated: 0, sent: 0, awaiting: 0, practice: 0, problems: [] });

/** Most new items one pass looks at; the rest wait for the next pass (they stay unseen, so nothing is lost). */
export const ITEMS_PER_PASS = 30;

function tally(s: SyncSummary, r: ProcessResult) {
  if (r.action === "sent") s.sent++;
  else if (r.status === "escalated") s.escalated++;
  else if (r.status === "awaiting_approval") s.awaiting++;
  else if (r.status === "drafted") s.drafted++;
  if (r.practice) s.practice++;
}

const needsWork = (item: AgentInboxItem, created: boolean) => created || (item.status === "new" && !item.category);

/**
 * Reads comments on the given targets, stores new ones and runs each through the policy.
 * retryNew (R1451, reply_to_comments): a comment an earlier pass read but left without a draft (still "new", still
 * unanswered on the platform) gets another go, because the creator asked for replies now. Spam stays left alone.
 */
export async function syncTargets(c: PassCtx, targetIds: string[], summary: SyncSummary = emptySummary(), results: ProcessResult[] = [], opts: { retryNew?: boolean } = {}) {
  // R1454: targets whose platform no longer has the post, so the caller can move on to another post.
  const gone: string[] = [];
  for (const targetId of targetIds) {
    if (c.signal?.aborted || c.held) break;
    const read = await readTargetComments(c.ownerId, targetId, c.scope, c.now.getTime(), c.settings.permissions);
    if (!read.ok) {
      if (read.gone) gone.push(targetId);
      if (read.outcome !== "not_supported" && read.outcome !== "waiting") summary.problems.push({ platform: read.platform ?? "unknown", message: read.message, ...(read.gone ? { gone: true } : {}) });
      continue;
    }
    for (const cm of read.comments) {
      if (results.length >= ITEMS_PER_PASS || c.signal?.aborted || c.held) break;
      const { item, created } = await ingestItem(c.ownerId, { accountId: read.accountId, platform: read.platform, kind: "comment", itemId: cm.id, threadRef: targetId, runId: c.runId ?? null, text: cm.text, author: cm.author || null });
      if (created) summary.added++;
      const again = !!opts.retryNew && item.status === "new" && !item.platformReplyId && item.category !== "spam";
      if (!needsWork(item, created) && !again) continue;
      const r = await processItem(c, item, { text: cm.text, author: cm.author || null, practice: cm.practice || read.practice });
      results.push(r);
      tally(summary, r);
    }
  }
  return { summary, results, gone };
}

/** Latest inbound DM of each open conversation (Instagram, Facebook), optionally pulling fresh ones from Meta first. */
export async function syncDms(c: PassCtx, summary: SyncSummary = emptySummary(), opts: { refresh?: boolean } = {}, results: ProcessResult[] = []) {
  if (opts.refresh) {
    const problems = await syncAll(c.ownerId, undefined, c.scope).catch(() => [] as { platform: string; message: string }[]);
    for (const p of problems) summary.problems.push({ platform: p.platform, message: p.message });
  }
  const dms = await openDms(c.ownerId, c.scope, c.now, 20, c.settings.permissions);
  for (const d of dms) {
    if (results.length >= ITEMS_PER_PASS || c.signal?.aborted || c.held) break;
    if (!isDmPlatform(d.thread.platform)) continue;
    const { item, created } = await ingestItem(c.ownerId, { accountId: d.thread.accountId, platform: d.thread.platform, kind: "dm", itemId: d.messageId, threadRef: d.thread.id, runId: c.runId ?? null, text: d.text, author: d.thread.participantName ?? null });
    if (created) summary.added++;
    if (!needsWork(item, created)) continue;
    const r = await processItem(c, item, { text: d.text, author: d.thread.participantName ?? null, practice: d.practice, lastInboundAt: d.thread.lastInboundAt });
    results.push(r);
    tally(summary, r);
  }
  return { summary, results };
}

/** The inbox's "Check now": recent posts' comments plus open DMs, one bounded pass. */
export async function syncInbox(a: { ownerId: string; actorId: string; scope: Scope; now?: Date; signal?: AbortSignal }): Promise<SyncSummary> {
  const c = await passContext(a);
  const summary = emptySummary();
  const results: ProcessResult[] = [];
  await syncTargets(c, await recentTargets(c.ownerId, c.scope, SYNC_TARGETS, c.settings.permissions), summary, results);
  if (!c.held) await syncDms(c, summary, { refresh: true }, results);
  if (summary.added || summary.sent || summary.escalated)
    await agentEvent(c.ownerId, {
      actorId: a.actorId,
      actor: "creator",
      type: "inbox_synced",
      summary: `Inbox checked: ${summary.added} new, ${summary.sent} answered, ${summary.escalated} passed to you.`,
      data: { added: summary.added, drafted: summary.drafted, escalated: summary.escalated, sent: summary.sent, awaiting: summary.awaiting },
    });
  return summary;
}

/** The stored incoming text of an item (decrypted), for the creator's own views and tools only. */
export const incomingText = (item: Pick<AgentInboxItem, "incoming">) => safeDecrypt(item.incoming) ?? "";

/**
 * Route gate for the agent inbox and knowledge writes. Owners and managers only. The agent itself (sync) needs the
 * full gate; a creator's own reply or edit still works while the agent is stopped or switched off in settings.
 */
export async function assertInboxWrite(user: { id: string; role: WorkspaceRole }, opts: { agentWorks: boolean }) {
  if (!canDecide(user.role)) throw new HttpError(403, "Only the owner or a manager can do this.", "ROLE");
  if (opts.agentWorks) return assertAgentAccess(user.id, user.role, { newRun: false });
  const a = await agentAccess(user.id, user.role);
  if (a.code === "suspended" || a.code === "admin_off" || a.code === "not_on_plan") await assertAgentAccess(user.id, user.role, { newRun: false });
}
