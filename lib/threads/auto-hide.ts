import "server-only";
import { z } from "zod";
import type { SocialAccount } from "@prisma/client";
import { db } from "../db";
import { HttpError } from "../http";
import { inScope, type Scope } from "../profiles-core";
import { parsePatch } from "../patch-body";
import { liveAccount } from "../live/account";
import { forgetComments } from "../inbox";
import { setModeration } from "../inbox-state";
import { CommentGoneError, moderateOnPlatform } from "../inbox-moderate";
import { inboxTargetFor } from "../messages/comments";
import { isPracticeAccount } from "../social/registry";
import { threadsReplyFields, type ThreadsReply } from "../social/threads";
import { asPublisherError, httpFailure, type AccountContext } from "../social/types";
import { AUTO_HIDE, cleanWords, hideHit, parseRule, remember, sweepDue, toUnhide, type AutoHideRule, type HiddenReply } from "./auto-hide-core";

/*
 * R1481: auto hide and unhide of Threads replies (threads_manage_replies), per connected account.
 * Stored in the Setting table, one key per account, not in SocialAccount.metadata: lib/accounts.ts saveConnectedAccount
 * writes metadata from the connect profile on every reconnect (null for Threads), so a rule kept there would be wiped.
 * Three ways in: the Threads webhook (a new reply), the minute sweeper (webhooks are not delivered while the app is
 * unpublished) and "Check now". Only replies to the post itself are hidden: Threads hides a nested reply with its parent.
 */

const TH = "https://graph.threads.net/v1.0";
export const ruleKey = (accountId: string) => `threads:autohide:${accountId}`;
export const RULE_PREFIX = "threads:autohide:";
/** Hides and unhides in one run, so a busy post or a long list cannot burn the account's Threads quota. */
const PER_RUN = 25;

export async function loadRule(accountId: string): Promise<AutoHideRule> {
  const row = await db.setting.findUnique({ where: { key: ruleKey(accountId) } });
  return parseRule(row?.value);
}

const isPostgres = () => /^postgres(ql)?:/.test(process.env.DATABASE_URL ?? "");
const lanes = new Map<string, Promise<unknown>>();

/**
 * Read, change, write, one change at a time per account: the webhook, the sweep, a save and "Check now" can all land
 * together, and an unlocked pair could undo a save or drop a just-hidden reply from the list (it would then stay hidden
 * on Threads for good). Same lock as lib/storage/quota.ts: a lane on this instance, plus a Postgres lock across instances.
 */
async function mutate(accountId: string, fn: (r: AutoHideRule) => AutoHideRule): Promise<AutoHideRule> {
  const key = ruleKey(accountId);
  const prev = lanes.get(key) ?? Promise.resolve();
  const run = prev
    .catch(() => {})
    .then(() =>
      db.$transaction(
        async (tx) => {
          if (isPostgres()) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
          const row = await tx.setting.findUnique({ where: { key } });
          const next = fn(parseRule(row?.value));
          const value = JSON.stringify(next);
          await tx.setting.upsert({ where: { key }, update: { value }, create: { key, value } });
          return next;
        },
        { timeout: 10_000, maxWait: 10_000 },
      ),
    );
  const tail = run.catch(() => {});
  lanes.set(key, tail);
  try {
    return await run;
  } finally {
    if (lanes.get(key) === tail) lanes.delete(key);
  }
}

export interface RuleView {
  accountId: string;
  username: string;
  practice: boolean;
  on: boolean;
  words: string[];
  hidden: HiddenReply[];
  checkedAt: number | null;
}
const view = (a: Pick<SocialAccount, "id" | "username" | "platformUserId">, r: AutoHideRule): RuleView => ({ accountId: a.id, username: a.username, practice: isPracticeAccount(a), on: r.on, words: r.words, hidden: r.hidden, checkedAt: r.checkedAt });

/** The caller's connected Threads accounts and their rules. A scoped member sees only their accounts. */
export async function listRules(userId: string, scope: Scope = null): Promise<RuleView[]> {
  const accts = await db.socialAccount.findMany({ where: { userId, platform: "threads", status: "connected", ...(scope ? { id: { in: scope } } : {}) }, orderBy: { createdAt: "asc" } });
  return Promise.all(accts.map(async (a) => view(a, await loadRule(a.id))));
}

/** Same check as an inbox hide (lib/inbox.ts targetAccount): the owner's, in the member's scope, still connected. */
async function ruleAccount(userId: string, accountId: string, scope: Scope) {
  const a = await db.socialAccount.findFirst({ where: { id: accountId, userId, platform: "threads" } });
  if (!a || !inScope(scope, a.id)) throw new HttpError(404, "We couldn't find that Threads account.");
  if (a.status !== "connected") throw new HttpError(409, "Reconnect Threads first.", "NOT_CONNECTED");
  return a;
}

const AccountId = z.object({ accountId: z.string().regex(/^c[a-z0-9]{20,}$/, "Unknown account") });
const RuleFields = z.object({ on: z.boolean(), words: z.array(z.string().max(AUTO_HIDE.wordChars, `Keep each word under ${AUTO_HIDE.wordChars} characters.`)).max(AUTO_HIDE.words * 2) });

/** Switch the rule or change its words (only the fields sent). Anything the change no longer covers is shown again now. */
export async function saveRule(userId: string, body: unknown, scope: Scope = null) {
  const { accountId } = AccountId.parse(body);
  const patch = parsePatch(RuleFields, body);
  const a = await ruleAccount(userId, accountId, scope);
  const words = patch.words !== undefined ? cleanWords(patch.words) : undefined;
  const saved = await mutate(a.id, (r) => ({ ...r, ...(patch.on !== undefined ? { on: patch.on } : {}), ...(words !== undefined ? { words } : {}) }));
  const shown = toUnhide(saved).length ? await unhideAll(a) : { shown: 0, failed: 0 };
  return { rule: view(a, await loadRule(a.id)), ...shown };
}

/** Show one auto-hidden reply again and take it off the list. */
export async function unhideOne(userId: string, accountId: string, replyId: string, scope: Scope = null) {
  const a = await ruleAccount(userId, accountId, scope);
  const rule = await loadRule(a.id);
  const h = rule.hidden.find((x) => x.id === replyId);
  if (!h) throw new HttpError(404, "That reply isn't on the hidden list any more.");
  if (!isPracticeAccount(a)) {
    try {
      await moderateOnPlatform("threads", await liveAccount(a), h.id, "unhide");
    } catch (e) {
      if (!(e instanceof CommentGoneError)) throw new HttpError(502, "Threads didn't show that reply again. Try again in a minute.");
    }
  }
  await settle(a, h, "unhide");
  return { rule: view(a, await mutate(a.id, (r) => ({ ...r, hidden: r.hidden.filter((x) => x.id !== h.id) }))) };
}

/** "Check now": the rule over the newest posts at once, so the creator does not wait for the sweep. */
export async function checkNow(userId: string, accountId: string, scope: Scope = null) {
  const a = await ruleAccount(userId, accountId, scope);
  const rule = await loadRule(a.id);
  if (!rule.on || !rule.words.length) throw new HttpError(409, "Switch the rule on and add a word first.");
  const run = await runRule(a, AUTO_HIDE.checkPosts);
  return { rule: view(a, await loadRule(a.id)), ...run };
}

/** Inbox's hidden mark and cache follow what the rule did (never fatal: Threads already did it). */
async function settle(a: SocialAccount, h: Pick<HiddenReply, "id" | "mediaId">, action: "hide" | "unhide") {
  await setModeration(a.userId, a.id, h.id, action).catch((e) => console.error("[auto-hide] state", e));
  const { targetId } = await inboxTargetFor(a, "threads", h.mediaId).catch(() => ({ targetId: `a:${a.id}:${h.mediaId}` }));
  forgetComments(a.id, targetId);
}

async function unhideAll(a: SocialAccount) {
  const due = toUnhide(await loadRule(a.id)).slice(0, PER_RUN);
  let ctx: AccountContext | null = null;
  const done: string[] = [];
  let failed = 0;
  for (const h of due) {
    try {
      if (!isPracticeAccount(a)) await moderateOnPlatform("threads", (ctx ??= await liveAccount(a)), h.id, "unhide");
      done.push(h.id);
      await settle(a, h, "unhide");
    } catch (e) {
      // Gone from Threads: nothing left to show, so it leaves the list too. Anything else stays for the next run.
      if (e instanceof CommentGoneError) done.push(h.id);
      else {
        failed++;
        console.error("[auto-hide] unhide", asPublisherError(e).technical ?? e);
      }
    }
  }
  if (done.length) await mutate(a.id, (r) => ({ ...r, hidden: r.hidden.filter((x) => !done.includes(x.id)) }));
  return { shown: done.length, failed };
}

export interface SeenReply {
  id: string;
  mediaId: string;
  text: string;
  author: string;
}

const self = (a: Pick<SocialAccount, "username">, author: string) => !!author && author.replace(/^@+/, "").toLowerCase() === a.username.replace(/^@+/, "").toLowerCase();

/** Hide the replies that match, remember them. `ctx` is passed in by a caller that already has a live token. */
async function hideMatches(a: SocialAccount, rule: AutoHideRule, replies: SeenReply[], ctx?: AccountContext) {
  const known = new Set(rule.hidden.map((h) => h.id));
  let hidden = 0;
  let failed = 0;
  for (const r of replies) {
    if (hidden + failed >= PER_RUN) break;
    if (known.has(r.id) || self(a, r.author)) continue;
    const word = hideHit(rule, r.text);
    if (!word) continue;
    try {
      if (!isPracticeAccount(a)) await moderateOnPlatform("threads", (ctx ??= await liveAccount(a)), r.id, "hide");
    } catch (e) {
      failed++;
      console.error("[auto-hide] hide", asPublisherError(e).technical ?? e);
      continue;
    }
    const h: HiddenReply = { id: r.id, mediaId: r.mediaId, word, text: r.text.slice(0, 300), author: r.author, at: Date.now() };
    await mutate(a.id, (x) => ({ ...x, hidden: remember(x.hidden, h) }));
    known.add(r.id);
    await settle(a, h, "hide");
    hidden++;
  }
  return { hidden, failed };
}

/** A reply the Threads webhook delivered. Only one to the post itself can be hidden. */
export async function autoHideNew(a: SocialAccount, r: SeenReply & { parentId: string | null }) {
  if (r.parentId) return { hidden: 0, failed: 0 };
  const rule = await loadRule(a.id);
  if (!hideHit(rule, r.text)) return { hidden: 0, failed: 0 };
  return hideMatches(a, rule, [r]);
}

async function get<T>(url: string, what: string): Promise<T> {
  const r = await fetch(url, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
  if (!r.ok) throw await httpFailure(r, what);
  return (await r.json()) as T;
}

/** The newest posts' first page of replies to the post itself. Replies Threads already reports hidden are left alone. */
async function newestReplies(ctx: AccountContext, posts: number): Promise<SeenReply[]> {
  const t = encodeURIComponent(ctx.accessToken);
  const list = await get<{ data?: { id: string }[] }>(`${TH}/${ctx.platformUserId}/threads?fields=id&limit=${posts}&access_token=${t}`, "threads posts");
  const out: SeenReply[] = [];
  for (const p of (list.data ?? []).slice(0, posts)) {
    const j = await get<{ data?: ThreadsReply[] }>(`${TH}/${p.id}/conversation?fields=${threadsReplyFields}&reverse=false&limit=50&access_token=${t}`, "threads replies");
    for (const r of j.data ?? []) {
      if ((r.replied_to?.id ?? p.id) !== p.id || r.hide_status === "HIDDEN") continue;
      out.push({ id: r.id, mediaId: p.id, text: r.text ?? "", author: r.username ?? "" });
    }
  }
  return out;
}

/** Unhides left over first, then (rule on) the newest posts. checkedAt is set even on a failure, so a broken token is not retried every minute. */
export async function runRule(a: SocialAccount, posts: number = AUTO_HIDE.sweepPosts) {
  const shown = toUnhide(await loadRule(a.id)).length ? await unhideAll(a) : { shown: 0, failed: 0 };
  const rule = await loadRule(a.id);
  let res = { hidden: 0, failed: 0, checked: 0 };
  try {
    if (rule.on && rule.words.length && !isPracticeAccount(a)) {
      const ctx = await liveAccount(a);
      const replies = await newestReplies(ctx, posts);
      res = { ...(await hideMatches(a, rule, replies, ctx)), checked: replies.length };
    }
  } finally {
    await mutate(a.id, (r) => ({ ...r, checkedAt: Date.now() }));
  }
  return { ...res, shown: shown.shown, failed: res.failed + shown.failed };
}

/** Minute sweeper step: a few due accounts, inside a time budget. Two cheap queries when no rule is on. */
export async function sweepAutoHide(now = new Date(), opts: { maxAccounts?: number; budgetMs?: number } = {}) {
  const started = Date.now();
  const rows = await db.setting.findMany({ where: { key: { startsWith: RULE_PREFIX } }, select: { key: true, value: true }, take: 500 });
  const due = rows.filter((r) => sweepDue(parseRule(r.value), now.getTime())).map((r) => r.key.slice(RULE_PREFIX.length));
  let accounts = 0;
  let hidden = 0;
  let shown = 0;
  let failed = 0;
  for (const id of due) {
    if (accounts >= (opts.maxAccounts ?? 5) || Date.now() - started > (opts.budgetMs ?? 8_000)) break;
    const a = await db.socialAccount.findFirst({ where: { id, platform: "threads", status: "connected" } });
    if (!a) continue;
    accounts++;
    try {
      const r = await runRule(a);
      hidden += r.hidden;
      shown += r.shown;
      failed += r.failed;
    } catch (e) {
      failed++;
      console.error("[auto-hide] sweep", a.id, asPublisherError(e).technical ?? e);
    }
  }
  return { due: due.length, accounts, hidden, shown, failed };
}
