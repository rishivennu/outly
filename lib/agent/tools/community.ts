import "server-only";
import { z } from "zod";
import type { AgentInboxItem } from "@prisma/client";
import { db } from "../../db";
import { encrypt } from "../../crypto";
import { PLATFORM_META, type Platform } from "../../domain";
import { COMMENT_PLATFORMS } from "../../inbox-state";
import {
  autopilotGates,
  classifyMessage,
  currentReplyAction,
  draftReply,
  escalateItem,
  gonePostPlatforms,
  incomingText,
  ingestItem,
  lastPostTargets,
  MONITOR_TARGETS_PER_TICK,
  newBudget,
  passContext,
  previousReplies,
  readTargetComments,
  recentTargets,
  replyAction,
  replyContext,
  REPLY_ASK_MODEL_CALLS,
  safeDecrypt,
  sendInboxReply,
  setInboxStatus,
  syncDms,
  syncTargets,
  type ReplyPayload,
  type SendResult,
} from "../community";
import { ACCOUNT_OFF, accountOffWords, agentMayUse, decideAutopilot, DM_WINDOW_MS, dmWindowOpen, matchKnowledge, replyLimit, validateReply, withKnowledge, type MessageKind } from "../policy-core";
import { MESSAGE_CATEGORIES, type AgentTool, type ApprovalRequest, type MessageCategory, type ToolCtx, type ToolResult } from "../types";
import { always, depPostId, fromError, idInput } from "./common";

/**
 * R1410: the community tools. They work on AgentInboxItem rows (lib/agent/community.ts): the comment or DM itself
 * stays encrypted on the row, so step outputs carry ids, counts, categories and the agent's own drafts, never other
 * people's text.
 */

const itemInput = z.object({ inboxItemId: idInput });
type ItemInput = z.infer<typeof itemInput>;

const MONITOR_EVERY_MS = 15 * 60_000;
const MONITOR_MAX_MS = 72 * 3600_000;

const kindWord = (k: string) => (k === "dm" ? "message" : "comment");
const nameOf = (p: string) => PLATFORM_META[p as Platform]?.name ?? p;

async function loadItem(ctx: Pick<ToolCtx, "ownerId" | "scope">, id: string): Promise<AgentInboxItem | null> {
  const row = await db.agentInboxItem.findFirst({ where: { id, ownerId: ctx.ownerId } });
  if (!row || (ctx.scope && !ctx.scope.includes(row.accountId))) return null;
  return row;
}

const missing = (): ToolResult => ({ outcome: "failed", message: "That message isn't in your inbox any more." });

/** R1451: a message on an account the agent settings leave out. The one-message tools stop there, like the reads do. */
const accountOff = (ctx: Pick<ToolCtx, "settings">, item: Pick<AgentInboxItem, "accountId" | "platform">) =>
  !agentMayUse(null, ctx.settings.permissions, { id: item.accountId, platform: item.platform });
const leftAlone = (ctx: Pick<ToolCtx, "picked">): ToolResult => ({ outcome: "permission_required", message: accountOffWords(ctx.picked) });

async function lastInbound(ownerId: string, item: Pick<AgentInboxItem, "kind" | "threadRef">): Promise<Date | null> {
  if (item.kind !== "dm" || !item.threadRef) return null;
  const t = await db.dmThread.findFirst({ where: { id: item.threadRef, userId: ownerId }, select: { lastInboundAt: true } });
  return t?.lastInboundAt ?? null;
}

const practiceOf = async (ownerId: string, accountId: string) => {
  const a = await db.socialAccount.findFirst({ where: { id: accountId, userId: ownerId }, select: { platformUserId: true } });
  return !!a?.platformUserId?.startsWith("mock-");
};

/** PostTarget ids to read: the step's own, the post from an earlier step, or the newest published posts. */
async function targetsFor(ctx: ToolCtx, input: { postId?: string; targetIds?: string[] }, take: number): Promise<string[]> {
  if (input.targetIds?.length) return input.targetIds.slice(0, take);
  const postId = input.postId ?? depPostId(ctx);
  if (postId) {
    const rows = await db.postTarget.findMany({ where: { postId, post: { userId: ctx.ownerId } }, orderBy: { id: "asc" }, take: 20, select: { id: true } });
    return rows.map((r) => r.id).slice(0, take);
  }
  return recentTargets(ctx.ownerId, ctx.scope, take, ctx.settings.permissions);
}

const fromSend = (r: SendResult, inboxItemId: string): ToolResult => ({
  outcome: r.outcome,
  message: r.message,
  ...(r.retryAfterMs ? { retryAfterMs: r.retryAfterMs } : {}),
  output: { inboxItemId, sent: r.outcome === "ok", practice: r.practice, code: r.code ?? null },
});

function replyRequest(item: AgentInboxItem, text: string, reason: string, snippet: string): ApprovalRequest {
  const a = replyAction(item, text);
  return {
    kind: a.kind,
    platform: item.platform as Platform,
    accountId: item.accountId,
    summary: `Reply to a ${nameOf(item.platform)} ${kindWord(item.kind)}.`,
    payload: a.payload,
    risk: (item.risk as ApprovalRequest["risk"]) ?? "medium",
    reason,
    context: { inboxItemId: item.id, comment: snippet.slice(0, 280), author: item.author },
  };
}

/* ------------------------------------------------------------------ read */

const retrieveComments: AgentTool<{ postId?: string; targetIds?: string[] }, unknown> = {
  name: "retrieve_comments",
  category: "community",
  title: "Read new comments",
  description: "Reads new comments on the post from an earlier step, or on your newest posts, and adds them to the agent inbox. It only reads: to answer them use reply_to_comments. X reads use paid API credit.",
  input: z.object({ postId: idInput.optional(), targetIds: z.array(idInput).max(10).optional() }),
  risk: "none",
  sideEffect: "internal",
  approval: "never",
  timeoutMs: 30_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    const targets = await targetsFor(ctx, input, 5);
    if (!targets.length) return { outcome: "failed", message: "There is no published post to read comments from yet." };
    const items: { inboxItemId: string; platform: string; status: string; isNew: boolean }[] = [];
    const problems: string[] = [];
    let practice = false;
    for (const t of targets) {
      const r = await readTargetComments(ctx.ownerId, t, ctx.scope, ctx.now.getTime(), ctx.settings.permissions);
      if (!r.ok) {
        problems.push(r.message === ACCOUNT_OFF ? accountOffWords(ctx.picked) : r.message);
        continue;
      }
      practice ||= r.practice;
      for (const c of r.comments) {
        const { item, created } = await ingestItem(ctx.ownerId, { accountId: r.accountId, platform: r.platform, kind: "comment", itemId: c.id, threadRef: t, runId: ctx.runId, text: c.text, author: c.author || null });
        items.push({ inboxItemId: item.id, platform: r.platform, status: item.status, isNew: created });
      }
    }
    if (!items.length && problems.length) return { outcome: "failed", message: problems[0] };
    const fresh = items.filter((i) => i.isNew).length;
    await ctx.log("comments_read", `Read ${items.length} comments (${fresh} new).`, { count: items.length, fresh });
    return {
      outcome: "ok",
      output: { items, count: items.length, fresh, practice, problems },
      message: `${items.length ? `Found ${items.length} comments, ${fresh} new.` : "No comments to answer yet."}${practice ? " These are practice comments." : ""}${problems.length ? ` ${problems[0]}` : ""}`,
    };
  },
};

const retrieveInboxMessages: AgentTool<{ refresh?: boolean }, unknown> = {
  name: "retrieve_inbox_messages",
  category: "community",
  title: "Read new messages",
  description: "Reads the latest message of each open Instagram and Facebook conversation (Meta's 24-hour window) into the agent inbox.",
  input: z.object({ refresh: z.boolean().optional() }),
  risk: "none",
  sideEffect: "internal",
  approval: "never",
  platforms: ["instagram", "facebook"],
  timeoutMs: 30_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    // Reading only: a zero model budget and suggest mode keep this step from drafting or sending anything.
    const c = await passContext({ ownerId: ctx.ownerId, actorId: ctx.actorId, scope: ctx.scope, now: ctx.now, runId: ctx.runId, signal: ctx.signal, settings: ctx.settings, tz: ctx.tz, budget: newBudget(0) });
    const before = await db.agentInboxItem.count({ where: { ownerId: ctx.ownerId, kind: "dm" } });
    const { summary } = await syncDms({ ...c, settings: { ...c.settings, replyMode: "suggest", permissions: { ...c.settings.permissions, dmReplies: false } } }, undefined, { refresh: input.refresh ?? true });
    const rows = await db.agentInboxItem.findMany({
      where: { ownerId: ctx.ownerId, kind: "dm", status: { in: ["new", "drafted", "awaiting_approval", "escalated"] }, ...(ctx.scope ? { accountId: { in: ctx.scope } } : {}) },
      orderBy: { updatedAt: "desc" },
      take: 20,
      select: { id: true, platform: true, status: true },
    });
    const added = Math.max(0, (await db.agentInboxItem.count({ where: { ownerId: ctx.ownerId, kind: "dm" } })) - before);
    if (!rows.length && summary.problems.length) return { outcome: "failed", message: summary.problems[0].message };
    return {
      outcome: "ok",
      output: { items: rows.map((r) => ({ inboxItemId: r.id, platform: r.platform, status: r.status })), count: rows.length, fresh: added, problems: summary.problems },
      message: rows.length ? `${rows.length} open conversations, ${added} new.` : "No open conversations right now.",
    };
  },
};

/* ------------------------------------------------------------------ understand */

const classifyTool: AgentTool<ItemInput, unknown> = {
  name: "classify_message",
  category: "community",
  title: "Sort the message",
  description: "Works out what a comment or message is (question, thanks, complaint, spam...) and how sensitive it is.",
  input: itemInput,
  risk: "none",
  sideEffect: "internal",
  approval: "never",
  timeoutMs: 15_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    const item = await loadItem(ctx, input.inboxItemId);
    if (!item) return missing();
    if (accountOff(ctx, item)) return leftAlone(ctx);
    const text = incomingText(item);
    const facts = (await replyContext(ctx.ownerId)).facts;
    const cls = withKnowledge(await classifyMessage(ctx.ownerId, text, item.platform as Platform, { runId: ctx.runId, signal: ctx.signal, budget: newBudget(1) }), matchKnowledge(text, facts));
    await db.agentInboxItem.updateMany({ where: { id: item.id, ownerId: ctx.ownerId }, data: { category: cls.category, risk: cls.risk, language: cls.language ?? null } });
    return {
      outcome: "ok",
      output: { inboxItemId: item.id, category: cls.category, risk: cls.risk, language: cls.language ?? null, source: cls.source },
      message: `Looks like ${cls.category.replace("_", " ")} (${cls.risk} risk).`,
    };
  },
};

const contextTool: AgentTool<ItemInput, unknown> = {
  name: "retrieve_conversation_context",
  category: "community",
  title: "Check the conversation",
  description: "Looks at earlier replies in the same conversation and your verified brand knowledge before answering.",
  input: itemInput,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 10_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    const item = await loadItem(ctx, input.inboxItemId);
    if (!item) return missing();
    if (accountOff(ctx, item)) return leftAlone(ctx);
    const [prev, rc, inbound] = await Promise.all([previousReplies(ctx.ownerId, item), replyContext(ctx.ownerId), lastInbound(ctx.ownerId, item)]);
    const matched = matchKnowledge(incomingText(item), rc.facts);
    const windowOpen = item.kind === "dm" ? dmWindowOpen(inbound, ctx.now) : null;
    return {
      outcome: "ok",
      output: {
        inboxItemId: item.id,
        platform: item.platform,
        kind: item.kind,
        previousReplies: prev.length,
        knowledge: rc.facts.length,
        matched: matched ? { id: matched.id, title: matched.title } : null,
        windowOpen,
        windowEndsAt: inbound && item.kind === "dm" ? new Date(inbound.getTime() + DM_WINDOW_MS).toISOString() : null,
      },
      message: `${prev.length} earlier replies here.${matched ? ` Your knowledge covers it: ${matched.title}.` : " No verified answer in your knowledge."}${windowOpen === false ? " Meta's 24-hour reply window is closed." : ""}`,
    };
  },
};

/* ------------------------------------------------------------------ draft */

const generateReply: AgentTool<ItemInput, unknown> = {
  name: "generate_reply",
  category: "community",
  title: "Draft a reply",
  description: "Drafts a reply in your voice using only your verified brand knowledge, then checks it. Nothing is sent.",
  input: itemInput,
  risk: "none",
  sideEffect: "internal",
  approval: "never",
  timeoutMs: 20_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    const item = await loadItem(ctx, input.inboxItemId);
    if (!item) return missing();
    if (accountOff(ctx, item)) return leftAlone(ctx);
    if (["replied", "ignored", "resolved"].includes(item.status)) return { outcome: "ok", output: { inboxItemId: item.id, draft: null, status: item.status }, message: `This ${kindWord(item.kind)} is already ${item.status}.` };
    const text = incomingText(item);
    const rc = await replyContext(ctx.ownerId);
    const budget = newBudget(2);
    const cls = withKnowledge(await classifyMessage(ctx.ownerId, text, item.platform as Platform, { runId: ctx.runId, signal: ctx.signal, budget }), matchKnowledge(text, rc.facts));
    if (cls.risk === "high") return { outcome: "ok", output: { inboxItemId: item.id, draft: null, category: cls.category, risk: cls.risk }, message: "This is a sensitive one, so the agent leaves the reply to you." };
    const d = await draftReply(ctx.ownerId, { text, author: item.author, platform: item.platform as Platform, kind: item.kind as MessageKind, classification: cls, previous: await previousReplies(ctx.ownerId, item), ctx: rc, runId: ctx.runId, signal: ctx.signal, budget });
    if (!d.text) return { outcome: "unknown", retryAfterMs: 60_000, message: d.validation.problems[0] ?? "The agent couldn't draft a reply right now." };
    await db.agentInboxItem.updateMany({
      where: { id: item.id, ownerId: ctx.ownerId, status: { in: ["new", "drafted", "failed", "awaiting_approval"] } },
      data: { draft: encrypt(d.text), status: item.status === "awaiting_approval" ? "awaiting_approval" : "drafted", category: cls.category, risk: cls.risk, language: cls.language ?? null },
    });
    return {
      outcome: "ok",
      output: { inboxItemId: item.id, draft: d.text, source: d.source, ok: d.validation.ok, problems: d.validation.problems, category: cls.category, risk: cls.risk },
      message: d.validation.ok ? "Reply drafted." : `Reply drafted, but it needs a look: ${d.validation.problems[0]}`,
    };
  },
};

const validateTool: AgentTool<ItemInput & { text?: string }, unknown> = {
  name: "validate_reply",
  category: "community",
  title: "Check the reply",
  description: "Checks a reply against the platform's limit, your verified knowledge (links, prices, offers), terms to avoid and earlier replies.",
  input: itemInput.extend({ text: z.string().max(2000).optional() }),
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 10_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    const item = await loadItem(ctx, input.inboxItemId);
    if (!item) return missing();
    if (accountOff(ctx, item)) return leftAlone(ctx);
    const text = input.text ?? safeDecrypt(item.draft) ?? "";
    const rc = await replyContext(ctx.ownerId);
    const kind = item.kind as MessageKind;
    const v = validateReply(text, { platform: item.platform as Platform, kind, knowledge: rc.facts, avoid: rc.avoid, previousReplies: await previousReplies(ctx.ownerId, item), allowMention: item.author });
    return {
      outcome: "ok",
      output: { inboxItemId: item.id, ok: v.ok, problems: v.problems, limit: replyLimit(item.platform as Platform, kind) },
      message: v.ok ? "The reply passes every check." : `The reply needs a change: ${v.problems.join(" ")}`,
    };
  },
};

/* ------------------------------------------------------------------ act */

const asCategory = (v: string | null | undefined): MessageCategory => ((MESSAGE_CATEGORIES as readonly string[]).includes(v ?? "") ? (v as MessageCategory) : "other");

const sendReply: AgentTool<ItemInput, unknown> = {
  name: "send_approved_reply",
  category: "community",
  title: "Send the reply",
  description: "Sends the drafted reply once you approve it. On autopilot it sends on its own only for low-risk messages your verified knowledge answers.",
  input: itemInput,
  risk: "medium",
  sideEffect: "external",
  approval: "settings",
  timeoutMs: 30_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    const item = await loadItem(ctx, input.inboxItemId);
    if (!item) return missing();
    if (accountOff(ctx, item)) return leftAlone(ctx);
    if (item.status === "replied") return { outcome: "ok", output: { inboxItemId: item.id, sent: true, practice: false, code: "ALREADY_ANSWERED" }, message: "This was already answered." };
    if (item.status === "ignored" || item.status === "resolved") return { outcome: "ok", output: { inboxItemId: item.id, sent: false }, message: `Not sent: you marked it ${item.status}.` };

    if (ctx.approved) {
      const p = ctx.approved.payload as ReplyPayload | null;
      if (!p || p.inboxItemId !== item.id || typeof p.text !== "string") return { outcome: "failed", message: "This reply changed after it was approved, so nothing was sent." };
      const r = await sendInboxReply({ ownerId: ctx.ownerId, actorId: ctx.actorId, scope: ctx.scope, inboxItemId: item.id, text: p.text, source: "approval", runId: ctx.runId, stepId: ctx.stepId, approvalId: ctx.approved.approvalId, now: ctx.now });
      return fromSend(r, item.id);
    }

    const draft = safeDecrypt(item.draft);
    if (!draft) return { outcome: "failed", message: "There is no drafted reply to send yet." };
    const text = incomingText(item);
    const c = await passContext({ ownerId: ctx.ownerId, actorId: ctx.actorId, scope: ctx.scope, now: ctx.now, runId: ctx.runId, signal: ctx.signal, settings: ctx.settings, tz: ctx.tz, budget: newBudget(1) });
    const cls =
      item.category && item.risk
        ? { category: asCategory(item.category), risk: item.risk as "low" | "medium" | "high" }
        : withKnowledge(await classifyMessage(ctx.ownerId, text, item.platform as Platform, { runId: ctx.runId, signal: ctx.signal, budget: c.budget }), matchKnowledge(text, c.reply.facts));
    const inbound = await lastInbound(ctx.ownerId, item);
    const kind = item.kind as MessageKind;
    const validation = validateReply(draft, { platform: item.platform as Platform, kind, knowledge: c.reply.facts, avoid: c.reply.avoid, previousReplies: await previousReplies(ctx.ownerId, item), allowMention: item.author });
    const d = decideAutopilot({ ...autopilotGates(c, item, cls, inbound), knowledgeMatched: !!matchKnowledge(text, c.reply.facts), validation });

    if (d.action === "escalate") {
      await escalateItem({ ownerId: ctx.ownerId, actorId: ctx.actorId, runId: ctx.runId, now: ctx.now }, item, {
        category: cls.category,
        reason: d.reasons[0] ?? "This needs you.",
        snippet: text,
        windowEndsAt: inbound ? new Date(inbound.getTime() + DM_WINDOW_MS) : null,
      });
      return { outcome: "ok", output: { inboxItemId: item.id, sent: false, escalated: true }, message: "Not sent: this is a sensitive one, so it was passed to you." };
    }
    if (d.action === "none") return { outcome: "ok", output: { inboxItemId: item.id, sent: false }, message: `Not sent. ${d.reasons[0] ?? ""}`.trim() };
    if (d.action === "send") {
      const r = await sendInboxReply({ ownerId: ctx.ownerId, actorId: ctx.ownerId, scope: ctx.scope, inboxItemId: item.id, text: draft, source: "autopilot", runId: ctx.runId, stepId: ctx.stepId, now: ctx.now });
      // Stopped or switched off since the step began, or no automatic replies left: the creator decides instead.
      if (r.code === "AGENT_HELD" || r.code === "AGENT_CAP") return { outcome: "needs_approval", approval: replyRequest(item, draft, r.message, text), message: r.message };
      return fromSend(r, item.id);
    }
    if (kind === "dm" && !dmWindowOpen(inbound, ctx.now)) return { outcome: "not_supported", message: "Meta's 24-hour reply window for this conversation is closed, so Outlly can't send a reply." };
    if (d.action === "draft") return { outcome: "ok", output: { inboxItemId: item.id, sent: false, drafted: true }, message: "The reply is drafted in your inbox. Send it from there when you're happy with it." };
    await db.agentInboxItem.updateMany({ where: { id: item.id, ownerId: ctx.ownerId, status: { in: ["new", "drafted", "failed"] } }, data: { status: "awaiting_approval" } });
    const reason = [...d.reasons, ...(validation.ok ? [] : validation.problems)][0] ?? "Check this reply before it goes out.";
    return { outcome: "needs_approval", approval: replyRequest(item, draft, reason, text), message: "The reply is waiting for your approval." };
  },
  async current(ctx, input) {
    return currentReplyAction(ctx.ownerId, input.inboxItemId);
  },
  async edit(ctx, input, _approval, changes) {
    const item = await loadItem(ctx, input.inboxItemId);
    if (!item || ["replied", "ignored", "resolved"].includes(item.status)) return missing();
    const next = String((changes as { text?: unknown } | null)?.text ?? "").trim();
    const kind = item.kind as MessageKind;
    const max = replyLimit(item.platform as Platform, kind);
    if (!next) return { outcome: "failed", message: "Write something first." };
    if (next.length > max) return { outcome: "failed", message: `Keep it under ${max} characters.` };
    const rc = await replyContext(ctx.ownerId);
    const v = validateReply(next, { platform: item.platform as Platform, kind, knowledge: rc.facts, avoid: rc.avoid, previousReplies: await previousReplies(ctx.ownerId, item), allowMention: item.author });
    await db.agentInboxItem.updateMany({ where: { id: item.id, ownerId: ctx.ownerId }, data: { draft: encrypt(next), status: "awaiting_approval" } });
    const fresh = (await loadItem(ctx, item.id)) ?? item;
    return {
      outcome: "needs_approval",
      approval: replyRequest(fresh, next, v.ok ? "You edited this reply." : v.problems[0], incomingText(fresh)),
      message: v.ok ? "Your edit is saved and waiting for approval." : `Your edit is saved. Check it: ${v.problems[0]}`,
    };
  },
};

const markStatus: AgentTool<ItemInput & { status: "resolved" | "ignored" | "new" }, unknown> = {
  name: "mark_conversation_status",
  category: "community",
  title: "Mark the conversation",
  description: "Marks a comment or message resolved, ignored or new in Outlly. Nothing is sent to anyone.",
  input: itemInput.extend({ status: z.enum(["resolved", "ignored", "new"]) }),
  risk: "none",
  sideEffect: "internal",
  approval: "never",
  timeoutMs: 10_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    try {
      const v = await setInboxStatus(ctx.ownerId, input.inboxItemId, ctx.scope, input.status, ctx.actorId);
      return { outcome: "ok", output: { inboxItemId: v.id, status: v.status }, message: `Marked ${input.status}.` };
    } catch (e) {
      return fromError(e, "The status didn't change.");
    }
  },
};

const escalateTool: AgentTool<ItemInput & { reason?: string }, unknown> = {
  name: "escalate_conversation",
  category: "community",
  title: "Pass it to you",
  description: "Leaves a comment or message for you to answer yourself and lets you know. Nothing is sent.",
  input: itemInput.extend({ reason: z.string().max(200).optional() }),
  risk: "none",
  sideEffect: "internal",
  approval: "never",
  timeoutMs: 10_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    const item = await loadItem(ctx, input.inboxItemId);
    if (!item) return missing();
    if (accountOff(ctx, item)) return leftAlone(ctx);
    if (item.status === "escalated") return { outcome: "ok", output: { inboxItemId: item.id, status: item.status }, message: "It is already waiting for you." };
    if (item.status === "replied" || item.platformReplyId) return { outcome: "ok", output: { inboxItemId: item.id, status: item.status }, message: "This was already answered." };
    const inbound = await lastInbound(ctx.ownerId, item);
    await escalateItem({ ownerId: ctx.ownerId, actorId: ctx.actorId, runId: ctx.runId, now: ctx.now }, item, {
      category: asCategory(item.category),
      reason: input.reason?.trim() || "The agent left this one for you.",
      snippet: incomingText(item),
      windowEndsAt: inbound ? new Date(inbound.getTime() + DM_WINDOW_MS) : null,
    });
    return { outcome: "ok", output: { inboxItemId: item.id, status: "escalated" }, message: `Passed a ${nameOf(item.platform)} ${kindWord(item.kind)} to you.` };
  },
};

/* ------------------------------------------------------------------ monitor */

const monitorInput = z.object({ postId: idInput.optional(), targetIds: z.array(idInput).max(20).optional(), hours: z.number().int().min(1).max(72).optional() });

const monitorComments: AgentTool<z.infer<typeof monitorInput>, unknown> = {
  name: "monitor_comments",
  category: "community",
  title: "Watch for comments",
  description: "Checks the post's comments every 15 minutes for up to 72 hours and handles each one by your reply settings.",
  input: monitorInput,
  risk: "low",
  sideEffect: "internal",
  approval: "never",
  timeoutMs: 45_000,
  maxAttempts: 3,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    const window = (input.hours ?? 72) * 3600_000;
    const all = await targetsFor(ctx, input, 20);
    const rows = all.length
      ? await db.postTarget.findMany({ where: { id: { in: all }, post: { userId: ctx.ownerId } }, select: { id: true, platformStatus: true, publishedAt: true, platform: true } })
      : [];
    const published = rows.filter((r) => r.platformStatus === "published");
    const step = ctx.stepId ? await db.agentStep.findFirst({ where: { id: ctx.stepId, ownerId: ctx.ownerId }, select: { createdAt: true } }) : null;
    const newest = published.reduce<number>((m, r) => Math.max(m, r.publishedAt?.getTime() ?? 0), 0);
    const since = newest || step?.createdAt.getTime() || ctx.now.getTime();
    const left = Math.min(window, MONITOR_MAX_MS) - (ctx.now.getTime() - since);
    if (left <= 0) {
      await ctx.log("monitor_done", "Stopped watching for comments: the watch window ended.", { targets: published.length });
      return { outcome: "ok", output: { watching: false, targets: published.length }, message: "Finished watching for comments." };
    }
    if (!published.length) return { outcome: "waiting", retryAfterMs: MONITOR_EVERY_MS, output: { watching: true, targets: 0 }, message: "Waiting for the post to go live before watching its comments." };

    // Rotate through the targets, at most MONITOR_TARGETS_PER_TICK per tick.
    const tick = Math.floor((ctx.now.getTime() - since) / MONITOR_EVERY_MS);
    const start = (tick * MONITOR_TARGETS_PER_TICK) % published.length;
    const pick = [...published.slice(start), ...published.slice(0, start)].slice(0, MONITOR_TARGETS_PER_TICK).map((r) => r.id);
    const c = await passContext({ ownerId: ctx.ownerId, actorId: ctx.actorId, scope: ctx.scope, now: ctx.now, runId: ctx.runId, signal: ctx.signal, settings: ctx.settings, tz: ctx.tz });
    const { summary } = await syncTargets(c, pick);
    if (summary.added || summary.sent || summary.escalated)
      await ctx.log("monitor_tick", `Comments checked: ${summary.added} new, ${summary.sent} answered, ${summary.escalated} passed to you.`, { added: summary.added, sent: summary.sent, escalated: summary.escalated, awaiting: summary.awaiting });
    const hoursLeft = Math.ceil(left / 3600_000);
    return {
      outcome: "waiting",
      retryAfterMs: Math.min(MONITOR_EVERY_MS, Math.max(left, 5_000)),
      output: { watching: true, targets: published.length, added: summary.added, drafted: summary.drafted, awaiting: summary.awaiting, escalated: summary.escalated, sent: summary.sent, practice: summary.practice, problems: summary.problems },
      message: `Watching comments for about ${hoursLeft} more hour${hoursLeft === 1 ? "" : "s"}. This check: ${summary.added} new, ${summary.sent} answered, ${summary.awaiting} waiting for you, ${summary.escalated} passed to you.`,
    };
  },
};

/* ------------------------------------------------------------------ reply to the newest post */

const replyInput = z.object({ platforms: z.array(z.enum(COMMENT_PLATFORMS)).min(1).max(COMMENT_PLATFORMS.length).optional() });
/** R1454: how many of the newest posts one ask moves past when their platform no longer has them. */
const GONE_POSTS_PER_ASK = 3;

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const listOf = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
/** R1454: every post the agent could read comments on is no longer up on its platform. */
const noPostsUp = (on: Platform[]) => `Your posts published through Outlly are no longer up on ${listOf(on.map(nameOf))}, so there are no comments to answer.`;

/**
 * R1451: "reply to the comments on my last post" as ONE step. A plan can't name a post or a comment (their ids only
 * exist once they are read), so this finds the newest post itself, reads its comments and puts each through the
 * same policy as monitoring: a draft (suggest), an approval request (approval) or, on autopilot, a sent reply for
 * simple low-risk comments. A comment an earlier pass left without a draft gets another go. The output and the
 * message carry counts, never other people's text.
 */
const replyToComments: AgentTool<z.infer<typeof replyInput>, unknown> = {
  name: "reply_to_comments",
  category: "community",
  title: "Reply to new comments",
  description:
    "Reads the new comments on your newest published post and handles each by your reply settings: a draft in your inbox, a reply waiting for your approval, or on autopilot a sent reply for simple low-risk comments. One step does all of it. Takes no post or comment id.",
  input: replyInput,
  risk: "low",
  sideEffect: "internal",
  approval: "never",
  timeoutMs: 45_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    const perms = ctx.settings.permissions;
    if (!perms.commentReplies) return { outcome: "permission_required", message: "Comment replies are switched off in your agent settings. Switch them on, then ask again." };
    let last = await lastPostTargets(ctx.ownerId, ctx.scope, perms, input.platforms ?? null);
    if (!last.targetIds.length) {
      // R1453: a pick never adds an account the settings leave out, so with a pick both have to allow it.
      if (last.limited)
        return {
          outcome: "permission_required",
          message: ctx.picked
            ? "Your published posts are on accounts the agent may not use for this task. Pick the account they are on, and make sure the agent settings allow it, then ask again."
            : "Your published posts are on accounts your agent settings leave out. Add the account in the agent settings, then ask again.",
        };
      // R1454: there are posts, but their platform no longer has them (flagged by an earlier read, or recorded as
      // deleted there). "No post yet" would be untrue.
      const goneOnly = await gonePostPlatforms(ctx.ownerId, ctx.scope, perms, input.platforms ?? null);
      if (goneOnly.length) return { outcome: "failed", output: { postId: null, skippedGone: 0 }, message: noPostsUp(goneOnly) };
      const on = input.platforms?.length ? listOf(input.platforms.map(nameOf)) : "Instagram, YouTube, X or Threads";
      return { outcome: "failed", message: `There is no post published through Outlly on ${on} yet, so there are no comments to answer.` };
    }
    const c = await passContext({ ownerId: ctx.ownerId, actorId: ctx.actorId, scope: ctx.scope, now: ctx.now, runId: ctx.runId, signal: ctx.signal, settings: ctx.settings, tz: ctx.tz, budget: newBudget(REPLY_ASK_MODEL_CALLS) });
    let pass = await syncTargets(c, last.targetIds, undefined, undefined, { retryNew: true });
    // R1454: the newest post can be one its platform no longer has (deleted, archived or taken down there). The read
    // flags it for the library, and the step moves to the newest post that is still up, a few posts at most.
    const gonePosts: string[] = [];
    const goneOn = new Set<Platform>();
    const allGone = () => pass.gone.length > 0 && pass.gone.length === last.targetIds.length;
    // An older post is only promised once one has been found.
    let olderLeft = false;
    while (allGone() && last.postId) {
      gonePosts.push(last.postId);
      for (const p of last.platforms) goneOn.add(p);
      const next = await lastPostTargets(ctx.ownerId, ctx.scope, perms, input.platforms ?? null, gonePosts);
      olderLeft = next.targetIds.length > 0;
      if (!olderLeft || gonePosts.length >= GONE_POSTS_PER_ASK) break;
      last = next;
      pass = await syncTargets(c, last.targetIds, undefined, undefined, { retryNew: true });
    }
    const { summary, results } = pass;
    const skipped = gonePosts.length;
    const goneNames = listOf([...goneOn].map(nameOf));
    if (skipped) await ctx.log("post_gone", `${count(skipped, "post")} no longer up on ${goneNames}.`, { posts: skipped, platforms: [...goneOn] });
    if (allGone())
      return {
        outcome: "failed",
        output: { postId: last.postId, skippedGone: skipped, problems: summary.problems },
        message: olderLeft
          ? `${skipped === 1 ? "One of your recent posts is" : `${skipped} of your recent posts are`} no longer up on ${goneNames}. Ask again and the agent tries the posts before ${skipped === 1 ? "it" : "them"}.`
          : noPostsUp([...goneOn]),
      };
    // "Newer" is always true: every post skipped in this ask is newer than the one that was read.
    const lead = !skipped ? "" : skipped === 1 ? `A newer post of yours is no longer up on ${goneNames}. ` : `${skipped} newer posts of yours are no longer up on ${goneNames}. `;
    // A copy its platform no longer has is not a failed read of the post: the other copies were read.
    const failedRead = summary.problems.find((p) => !p.gone);
    const goneCopy = summary.problems.find((p) => p.gone);
    if (!results.length && !summary.added && failedRead) return { outcome: "failed", message: `${lead}${failedRead.message}${goneCopy ? ` ${goneCopy.message}` : ""}` };

    const upOn = [...new Set(last.targets.filter((t) => !pass.gone.includes(t.id)).map((t) => t.platform))];
    const where = `${skipped ? "the newest post still up" : "your newest post"} on ${listOf(upOn.map(nameOf))}`;
    // Still "new" after the pass: spam the agent leaves alone, or a comment it could not draft for (asked again later).
    const spam = results.filter((r) => r.status === "new" && r.category === "spam").length;
    const left = results.filter((r) => r.status === "new").length - spam;
    const unsent = results.filter((r) => r.status === "failed").length;
    const mode = ctx.settings.replyMode;
    const output = {
      postId: last.postId,
      targets: last.targetIds.length,
      platforms: last.platforms,
      looked: results.length,
      added: summary.added,
      drafted: summary.drafted,
      awaiting: summary.awaiting,
      escalated: summary.escalated,
      sent: summary.sent,
      left,
      spam,
      practice: summary.practice,
      problems: summary.problems,
      replyMode: mode,
      skippedGone: skipped,
    };
    const tail = `${summary.practice ? " These are practice comments, so nothing reaches a real account." : ""}${summary.problems.length ? ` ${summary.problems[0].message}` : ""}${c.held ? ` ${c.held}` : ""}`;
    if (!results.length) {
      const open = await db.agentInboxItem.count({ where: { ownerId: ctx.ownerId, kind: "comment", threadRef: { in: last.targetIds }, status: { in: ["drafted", "awaiting_approval", "escalated"] } } });
      return { outcome: "ok", output: { ...output, open }, message: `${lead}No new comments on ${where}.${open ? ` ${count(open, "earlier comment")} still ${open === 1 ? "waits" : "wait"} for you in the inbox.` : ""}${tail}` };
    }
    const parts = [
      summary.sent ? `${summary.sent} answered` : "",
      summary.awaiting ? `${count(summary.awaiting, "reply", "replies")} waiting for your approval` : "",
      summary.drafted ? `${count(summary.drafted, "reply", "replies")} drafted in your inbox` : "",
      summary.escalated ? `${summary.escalated} passed to you` : "",
      unsent ? `${unsent} not sent` : "",
      left ? `${left} with no draft yet` : "",
      spam ? `${spam} left alone as spam` : "",
    ].filter(Boolean);
    // Why nothing went out, in the creator's own settings' words: they asked for replies and should not have to guess.
    const why =
      summary.sent || !(summary.drafted + summary.awaiting)
        ? ""
        : mode === "suggest"
          ? " Nothing was sent: automation is set to suggest replies only, so send them from your inbox."
          : mode === "approval"
            ? " Nothing was sent: each reply waits for your approval."
            : " Nothing was sent on its own: autopilot only answers simple, low-risk comments inside your limits. The rest wait for you.";
    const more = !left ? "" : c.budget.modelCalls <= 0 ? " Ask again to draft the rest." : " The agent couldn't draft those right now. Ask again in a little while.";
    await ctx.log("comments_replied", `Comments on the newest post: ${results.length} looked at, ${summary.sent} answered, ${summary.awaiting} waiting for approval, ${summary.drafted} drafted, ${summary.escalated} passed to you.`, {
      looked: results.length,
      added: summary.added,
      sent: summary.sent,
      awaiting: summary.awaiting,
      drafted: summary.drafted,
      escalated: summary.escalated,
      left,
      spam,
    });
    return { outcome: "ok", output, message: `${lead}Looked at ${count(results.length, "comment")} on ${where}: ${listOf(parts)}.${why}${more}${tail}` };
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const communityTools: AgentTool<any, any>[] = [
  retrieveComments,
  retrieveInboxMessages,
  classifyTool,
  contextTool,
  generateReply,
  validateTool,
  sendReply,
  markStatus,
  escalateTool,
  monitorComments,
  replyToComments,
];
