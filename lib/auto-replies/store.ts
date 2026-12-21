import "server-only";
import type { CommentRule } from "@prisma/client";
import { db } from "../db";
import { HttpError } from "../http";
import { inScope, type Scope } from "../profiles-core";
import { liveAccount } from "../live/account";
import { isPracticeAccount } from "../social/registry";
import { asPublisherError, httpFailure } from "../social/types";
import { fmtHandle } from "../handle";
import { parsePatch } from "../patch-body";
import { autoRepliesAccess, lockWords, type AutoRepliesAccess } from "./access";
import { cleanRule, LIMITS, parseList, POST_MODES, RuleFields, ruleProblem, summarize, SUMMARY_CAP, SUMMARY_DAYS, type AutoRepliesSummary, type HitDay, type HitView, type HitStatus, type PostMode, type RuleInput, type RuleView } from "./core";

/* R1455: keyword auto-replies, what the studio reads and writes. Every call is the owner's (user.id) and honours a
 * team member's account scope; editors are stopped earlier, in memberBlock. */

const IG = "https://graph.instagram.com/v21.0";

export interface AccountOption {
  id: string;
  username: string;
  avatar: string | null;
  practice: boolean;
}

export interface PostOption {
  id: string;
  title: string;
  url: string | null;
  at: string | null;
  thumb: string | null;
  kind: "video" | "image";
  comments: number;
}

export interface AutoRepliesHome {
  access: AutoRepliesAccess & { words: string };
  accounts: AccountOption[];
  rules: RuleView[];
  hits: HitView[];
  /** R1464: the dashboard at the top of the page. */
  summary: AutoRepliesSummary;
  /**
   * R1552: Instagram accounts in scope that are no longer connected (signed out, expired). Their automations cannot
   * send, so the page marks them Needs attention once, with a Reconnect action. Never offered in the builder.
   */
  lost?: AccountOption[];
  /** R1552: the account the counts were narrowed to (?account=), or null for every account in scope. */
  account?: string | null;
}

/**
 * R1552: one account inside the member's scope. An id outside it narrows to nothing (an empty list matches no row), so
 * a typed ?account= can never widen what a teammate sees; the owner check stays in every query (userId).
 */
export function narrowScope(scope: Scope, account: string | null | undefined): Scope {
  if (!account) return scope;
  if (scope && !scope.includes(account)) return [];
  return [account];
}

const toInput = (r: CommentRule): RuleInput => ({
  socialAccountId: r.socialAccountId,
  name: r.name,
  postMode: (POST_MODES as readonly string[]).includes(r.postMode) ? (r.postMode as PostMode) : "specific",
  mediaId: r.mediaId,
  mediaTitle: r.mediaTitle,
  mediaUrl: r.mediaUrl,
  keywords: parseList(r.keywords),
  replies: parseList(r.replies),
  dmText: r.dmText,
  buttonLabel: r.buttonLabel,
  buttonUrl: r.buttonUrl,
  active: r.active,
});

const EMPTY_STATS: RuleView["stats"] = { matched: 0, sent: 0, dms: 0, replies: 0, clicks: 0, failed: 0, lastAt: null, tapped: 0 };

function view(r: CommentRule, stats: RuleView["stats"] = EMPTY_STATS): RuleView {
  const i = toInput(r);
  return { id: r.id, ...i, createdAt: r.createdAt.toISOString(), stats };
}

async function stats(ruleIds: string[]): Promise<Map<string, RuleView["stats"]>> {
  const out = new Map<string, RuleView["stats"]>(ruleIds.map((id) => [id, { ...EMPTY_STATS }]));
  if (!ruleIds.length) return out;
  const where = { ruleId: { in: ruleIds } };
  const [byStatus, byDm, byReply, sums, byTapped] = await Promise.all([
    db.ruleHit.groupBy({ by: ["ruleId", "status"], where, _count: { _all: true } }),
    db.ruleHit.groupBy({ by: ["ruleId"], where: { ...where, dmStatus: "sent" }, _count: { _all: true } }),
    db.ruleHit.groupBy({ by: ["ruleId"], where: { ...where, replyStatus: "sent" }, _count: { _all: true } }),
    db.ruleHit.groupBy({ by: ["ruleId"], where, _sum: { clicks: true }, _max: { createdAt: true } }),
    // R1552: messages tapped at least once, so a person tapping three times is one conversion.
    db.ruleHit.groupBy({ by: ["ruleId"], where: { ...where, clicks: { gt: 0 } }, _count: { _all: true } }),
  ]);
  for (const g of byStatus) {
    const s = out.get(g.ruleId)!;
    s.matched += g._count._all;
    if (g.status === "sent") s.sent += g._count._all;
    if (g.status === "failed") s.failed += g._count._all;
  }
  for (const g of byDm) out.get(g.ruleId)!.dms = g._count._all;
  for (const g of byReply) out.get(g.ruleId)!.replies = g._count._all;
  for (const g of byTapped) out.get(g.ruleId)!.tapped = g._count._all;
  for (const g of sums) {
    const s = out.get(g.ruleId)!;
    s.clicks = g._sum.clicks ?? 0;
    s.lastAt = g._max.createdAt ? g._max.createdAt.toISOString() : null;
  }
  return out;
}

const scoped = (ownerId: string, scope: Scope) => ({ userId: ownerId, ...(scope ? { socialAccountId: { in: scope } } : {}) });

export async function listRules(ownerId: string, scope: Scope = null): Promise<RuleView[]> {
  const rows = await db.commentRule.findMany({ where: scoped(ownerId, scope), orderBy: { createdAt: "desc" }, take: 200 });
  const s = await stats(rows.map((r) => r.id));
  return rows.map((r) => view(r, s.get(r.id)));
}

export async function recentHits(ownerId: string, scope: Scope = null, take = 30): Promise<HitView[]> {
  const rows = await db.ruleHit.findMany({ where: { rule: scoped(ownerId, scope) }, orderBy: { createdAt: "desc" }, take: Math.min(100, take) });
  return rows.map((h) => ({ id: h.id, ruleId: h.ruleId, fromName: h.fromName, status: h.status as HitStatus, dmStatus: h.dmStatus, replyStatus: h.replyStatus, error: h.error, clicks: h.clicks, at: h.createdAt.toISOString(), socialAccountId: h.socialAccountId, sentAt: h.sentAt ? h.sentAt.toISOString() : null, attempts: h.attempts }));
}

export async function instagramAccounts(ownerId: string, scope: Scope = null): Promise<AccountOption[]> {
  const rows = await db.socialAccount.findMany({ where: { userId: ownerId, platform: "instagram", status: "connected", ...(scope ? { id: { in: scope } } : {}) }, orderBy: { createdAt: "asc" } });
  return rows.map((a) => ({ id: a.id, username: fmtHandle(a.username) || a.username, avatar: a.avatar, practice: isPracticeAccount(a) }));
}

/**
 * R1464: answered comments of the last SUMMARY_DAYS days (a day of slack for any zone), only what the day counts read,
 * newest first and at most SUMMARY_CAP of them; `capped` says there may be older ones left out.
 */
async function recentDays(ownerId: string, scope: Scope): Promise<{ hits: HitDay[]; capped: boolean }> {
  const since = new Date(Date.now() - (SUMMARY_DAYS + 1) * 86_400_000);
  const hits = await db.ruleHit.findMany({ where: { rule: scoped(ownerId, scope), createdAt: { gte: since } }, select: { createdAt: true, status: true, dmStatus: true, replyStatus: true, clicks: true }, orderBy: { createdAt: "desc" }, take: SUMMARY_CAP });
  return { hits, capped: hits.length >= SUMMARY_CAP };
}

/**
 * Everything the Auto-replies page shows. `tz` is the creator's zone (User.timezone), so the day counts end at their midnight.
 * R1466: a locked studio (no paid plan, or the feature switched off) still gets its rules, since it may switch them off or
 * delete them (updateRule and deleteRule allow both), but none of the history: no latest answers and empty day counts.
 * So the dashboard is closed on the server too, not only in the view.
 */
export async function autoRepliesHome(ownerId: string, scope: Scope = null, tz = "UTC", opts: { account?: string | null; hits?: number } = {}): Promise<AutoRepliesHome> {
  // R1552: the account picker narrows the counts, rules and answers; the account list itself stays whole. Only an
  // account that is listed here narrows anything, so the picker and the numbers always say the same thing.
  const take = Math.max(1, Math.min(100, Math.trunc(opts.hits ?? 30) || 30));
  const [access, accounts, lost] = await Promise.all([autoRepliesAccess(ownerId), instagramAccounts(ownerId, scope), lostAccounts(ownerId, scope)]);
  const account = opts.account && [...accounts, ...lost].some((a) => a.id === opts.account) ? opts.account : null;
  const narrow = narrowScope(scope, account);
  const [rules, hits, days] = await Promise.all([listRules(ownerId, narrow), recentHits(ownerId, narrow, take), recentDays(ownerId, narrow)]);
  const open = access.allowed;
  return {
    access: { ...access, words: lockWords(access.lock) },
    accounts,
    rules,
    hits: open ? hits : [],
    summary: summarize(rules, open ? days.hits : [], new Date(), tz, open && days.capped),
    lost,
    account,
  };
}

/** R1552: Instagram accounts in scope that are not connected any more, for the Needs attention state. */
async function lostAccounts(ownerId: string, scope: Scope): Promise<AccountOption[]> {
  const rows = await db.socialAccount.findMany({ where: { userId: ownerId, platform: "instagram", status: { not: "connected" }, ...(scope ? { id: { in: scope } } : {}) }, orderBy: { createdAt: "asc" }, take: 50 });
  return rows.map((a) => ({ id: a.id, username: fmtHandle(a.username) || a.username, avatar: a.avatar, practice: isPracticeAccount(a) }));
}

async function assertOpen(ownerId: string) {
  const a = await autoRepliesAccess(ownerId);
  if (a.lock === "plan") throw new HttpError(402, `${lockWords("plan")} Upgrade to set them up.`, "PLAN_LIMIT", { feature: "perk", upgrade: "/billing" });
  if (a.lock === "switch") throw new HttpError(403, lockWords("switch"), "AUTO_REPLIES_OFF");
}

/** The account a rule is for: the owner's, in the member's scope, Instagram, connected and real. */
async function ruleAccount(ownerId: string, accountId: string, scope: Scope) {
  const acct = await db.socialAccount.findFirst({ where: { id: accountId, userId: ownerId } });
  if (!acct || !inScope(scope, acct.id)) throw new HttpError(404, "We couldn't find that account.");
  if (acct.platform !== "instagram") throw new HttpError(400, "Keyword auto-replies work on Instagram accounts.");
  if (acct.status !== "connected") throw new HttpError(409, "Reconnect the account first.", "NOT_CONNECTED");
  if (isPracticeAccount(acct)) throw new HttpError(400, "A practice account can't send real replies. Connect your Instagram account to set this up.");
  return acct;
}

function checked(input: RuleInput): RuleInput {
  const r = cleanRule(input);
  const problem = ruleProblem(r);
  if (problem) throw new HttpError(400, problem, "INVALID");
  return r;
}

const rowData = (r: RuleInput) => ({
  name: r.name,
  postMode: r.postMode,
  mediaId: r.mediaId,
  mediaTitle: r.mediaTitle,
  mediaUrl: r.mediaUrl,
  keywords: JSON.stringify(r.keywords),
  replies: JSON.stringify(r.replies),
  dmText: r.dmText,
  buttonLabel: r.buttonLabel,
  buttonUrl: r.buttonUrl,
  active: r.active,
});

export async function createRule(ownerId: string, body: unknown, scope: Scope = null): Promise<RuleView> {
  await assertOpen(ownerId);
  const r = checked(RuleFields.parse(body));
  const acct = await ruleAccount(ownerId, r.socialAccountId, scope);
  const count = await db.commentRule.count({ where: { socialAccountId: acct.id } });
  if (count >= LIMITS.rulesPerAccount) throw new HttpError(409, `An account can have up to ${LIMITS.rulesPerAccount} auto-replies. Delete one you no longer use first.`);
  const now = new Date();
  const row = await db.commentRule.create({ data: { userId: ownerId, socialAccountId: acct.id, ...rowData(r), activeSince: now, pollAt: now } });
  return view(row);
}

export async function updateRule(ownerId: string, id: string, body: unknown, scope: Scope = null): Promise<RuleView> {
  const row = await db.commentRule.findFirst({ where: { id, userId: ownerId } });
  if (!row || !inScope(scope, row.socialAccountId)) throw new HttpError(404, "We couldn't find that auto-reply.");
  const patch = parsePatch(RuleFields, body);
  if (patch.socialAccountId !== undefined && patch.socialAccountId !== row.socialAccountId) throw new HttpError(400, "An auto-reply stays on its account. Make a new one for the other account.");
  // Switching one off always works; anything else needs the feature open.
  const onlyOff = Object.keys(patch).every((k) => k === "active") && patch.active === false;
  if (!onlyOff) await assertOpen(ownerId);
  const before = toInput(row);
  const merged = checked({ ...before, ...patch, socialAccountId: row.socialAccountId });
  // A "next post" rule keeps the post it already found while it stays a "next post" rule.
  if (merged.postMode === "next" && before.postMode === "next") Object.assign(merged, { mediaId: row.mediaId, mediaTitle: row.mediaTitle, mediaUrl: row.mediaUrl });
  if (!onlyOff) await ruleAccount(ownerId, row.socialAccountId, scope);
  const now = new Date();
  // Switched back on, or pointed at other comments (words, posts): only comments from now on are answered, so the
  // backup read does not go back and answer older ones.
  const retarget = merged.postMode !== before.postMode || merged.mediaId !== before.mediaId || JSON.stringify(merged.keywords) !== JSON.stringify(before.keywords);
  const waking = merged.active && (!row.active || retarget);
  const saved = await db.commentRule.update({ where: { id: row.id }, data: { ...rowData(merged), ...(waking ? { activeSince: now, pollAt: now } : {}) } });
  const s = await stats([saved.id]);
  return view(saved, s.get(saved.id));
}

export async function deleteRule(ownerId: string, id: string, scope: Scope = null) {
  const row = await db.commentRule.findFirst({ where: { id, userId: ownerId }, select: { id: true, socialAccountId: true } });
  if (!row || !inScope(scope, row.socialAccountId)) throw new HttpError(404, "We couldn't find that auto-reply.");
  await db.commentRule.delete({ where: { id: row.id } });
  return { ok: true };
}

/** The account's newest posts and reels, for the post picker. */
export async function recentPosts(ownerId: string, accountId: string, scope: Scope = null): Promise<PostOption[]> {
  const acct = await ruleAccount(ownerId, accountId, scope);
  const ctx = await liveAccount(acct);
  const fields = "id,caption,permalink,timestamp,media_type,media_product_type,media_url,thumbnail_url,comments_count";
  try {
    const r = await fetch(`${IG}/me/media?fields=${fields}&limit=24&access_token=${encodeURIComponent(ctx.accessToken)}`, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (!r.ok) throw await httpFailure(r, "instagram media (auto-replies)");
    type M = { id: string; caption?: string; permalink?: string; timestamp?: string; media_type?: string; media_url?: string; thumbnail_url?: string; comments_count?: number };
    const list = ((await r.json()) as { data?: M[] }).data ?? [];
    return list.map((m) => {
      const video = m.media_type === "VIDEO" || m.media_type === "REELS";
      return {
        id: m.id,
        title: (m.caption ?? "").split("\n")[0].trim().slice(0, 120) || "Untitled post",
        url: m.permalink ?? null,
        at: m.timestamp ?? null,
        thumb: (video ? m.thumbnail_url : m.media_url) ?? m.thumbnail_url ?? null,
        kind: video ? "video" : "image",
        comments: m.comments_count ?? 0,
      };
    });
  } catch (e) {
    const pe = asPublisherError(e);
    console.warn("[auto-replies] post list", pe.code, (pe.technical ?? pe.message).slice(0, 300));
    throw new HttpError(502, pe.code === "AUTH_EXPIRED" ? "Instagram signed Outlly out. Reconnect Instagram in Accounts." : "Instagram didn't send your posts just now. Try again in a minute.");
  }
}
