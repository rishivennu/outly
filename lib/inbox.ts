import { fmtHandle } from "@/lib/handle";
import { PLATFORM_META } from "./domain";
import "server-only";
import { inScope, type Scope } from "./profiles-core";
import { db } from "./db";
import { HttpError } from "./http";
import { liveAccount } from "./live/account";
import { facebookThreads, instagramThreads, threadsThreads, youtubeThreads, type AccountThread } from "./live/comments";
import { isPlatform, type ErrorCode, type Platform } from "./domain";
import { isPracticeAccount, publisherForAccount } from "./social/registry";
import { credentialPlatformUsable, fbCommentsUsable } from "./social/keys";
import { asPublisherError, type AccountContext, type PlatformComment, type SocialPublisher } from "./social/types";
import { mediaView } from "./services";
import { youtubeEmbed, type CommentMedia } from "./inbox-media";
import { commentCapable, loadCommentStates, loadModeration, NO_STATE, stateKey, type ModerationMark, type ReadMark } from "./inbox-state";
import { canModerate, moderateOnPlatform, moderationFailure, moderationFor, moderationUnavailable, type ModAction } from "./inbox-moderate";
import type { Media } from "@prisma/client";
import { meterXReads } from "./costs/x-reads";
import { forgetHeld } from "./social/youtube";

/** Inbox ids for comments on the creator's own account (not published through Outlly): a:<accountId>:<mediaId>. */
export const accountTargetId = (accountId: string, mediaId: string) => `a:${accountId}:${mediaId}`;
export function parseAccountTarget(id: string) {
  const m = /^a:([^:]+):(.+)$/.exec(id);
  return m ? { accountId: m[1], mediaId: m[2] } : null;
}

export const COMMENT_CACHE_MS = 60_000;

/**
 * R1462: Facebook comments are read only while the switch is on (or for a super admin's studio). Practice Pages always
 * show their sample comments, as before. Everything else is unchanged.
 */
export const fbReadable = (platform: string, practice: boolean, fbOk: boolean) => platform !== "facebook" || practice || fbOk;

/** R1462: a Page connected before the comment permissions were asked for. Plain words instead of Graph's. */
export const FB_COMMENTS_HINT = "Facebook isn't letting Outlly read this Page's comments. Reconnect Facebook in Accounts and allow everything it asks for.";
function fbProblemHint(platform: Platform, code: ErrorCode) {
  return platform === "facebook" && (code === "FORBIDDEN" || code === "AUTH_EXPIRED") ? { hint: FB_COMMENTS_HINT } : {};
}

export interface InboxComment extends PlatformComment {
  targetId: string;
  postId: string;
  platform: Platform;
  postTitle: string | null;
  postUrl: string | null;
  /** The reel or short this comment is on, for the 9:16 tile and the preview (1052). Only on top-level comments. */
  media?: CommentMedia | null;
  /** Phase 2: the connected account it came in on (read/archive state is stored per account). */
  accountId: string;
  /** False where the platform's API has no reply call: the composer is hidden instead of failing. */
  canReply: boolean;
  /** Phase 2: what the creator did with it in Outlly (lib/inbox-state.ts). */
  read: ReadMark;
  archived: boolean;
  /** R1423: hidden on the platform (from Outlly, or YouTube holding it for review). */
  hidden: boolean;
  /** R1423: what lib/inbox-moderate.ts can do to it with the account's current permissions. */
  canHide: boolean;
  canDelete: boolean;
}

export interface InboxProblem {
  targetId: string;
  platform: Platform;
  postTitle: string | null;
  code: ErrorCode;
  /** Raw platform detail, kept behind a disclosure in the UI. Never invented. */
  detail?: string;
  /** Plain-language explanation shown in the banner itself, when we know why. */
  hint?: string;
}

/** Per-target cache so flipping filters or re-opening the page doesn't burn the platform's rate limit. */
const g = globalThis as unknown as { __inboxCache?: Map<string, { at: number; comments: PlatformComment[] }> };
const cache = (g.__inboxCache ??= new Map());

export function cacheKey(targetId: string) {
  return `comments:${targetId}`;
}

export function invalidateComments(targetId: string) {
  cache.delete(cacheKey(targetId));
}

/** 1136: a comment just came in by webhook: the next Inbox load reads the platform again, so it shows. */
export function forgetComments(accountId: string, targetId: string) {
  invalidateComments(targetId);
  ownCache.delete(`own:${accountId}`);
}

async function cachedComments(targetId: string, load: () => Promise<PlatformComment[]>, now = Date.now()) {
  const hit = cache.get(cacheKey(targetId));
  if (hit && now - hit.at < COMMENT_CACHE_MS) return hit.comments;
  const comments = await load();
  cache.set(cacheKey(targetId), { at: now, comments });
  return comments;
}

type LoadedTarget = {
  target: { id: string; postId: string; accountId: string; platform: Platform; platformPostId: string; platformUrl: string | null; postTitle: string | null; practice: boolean };
  account: AccountContext;
  publisher: SocialPublisher;
  /** Raw pieces for the preview; only signed when the post actually has comments. */
  source: { media: Media | null; caption: string | null; postedAt: Date | null; account: string | null };
};

/** Every published destination that still has a connected account behind it. */
async function publishedTargets(userId: string, platform?: Platform, scope: Scope = null) {
  const rows = await db.postTarget.findMany({
    // A post deleted from the platform has no comments left to read; a hidden (private) YouTube video still does.
    // 1037: a member limited to some accounts only sees destinations tied to one of theirs.
    where: { post: { userId }, platformStatus: "published", platformPostId: { not: null }, OR: [{ removeMode: null }, { removeMode: { not: "deleted" } }], ...(platform ? { platform } : {}), ...(scope ? { socialAccountId: { in: scope } } : {}) },
    include: { socialAccount: true, post: { select: { id: true, title: true, hook: true, media: true } } },
    orderBy: { publishedAt: "desc" },
    take: 60,
  });
  const out: LoadedTarget[] = [];
  const problems: InboxProblem[] = [];
  for (const t of rows) {
    if (!isPlatform(t.platform) || !t.platformPostId) continue;
    const title = t.post.title ?? t.post.hook?.split("\n")[0] ?? null;
    const acct = t.socialAccount;
    if (!acct || acct.status !== "connected") {
      problems.push({ targetId: t.id, platform: t.platform, postTitle: title, code: "NOT_CONNECTED" });
      continue;
    }
    if (!(await credentialPlatformUsable(t.platform, acct.userId))) continue; // R1426/R1427: switched off, left out quietly
    let publisher: SocialPublisher;
    try {
      publisher = publisherForAccount(t.platform, acct);
    } catch (e) {
      problems.push({ targetId: t.id, platform: t.platform, postTitle: title, code: "NOT_CONNECTED", detail: (e as Error).message });
      continue;
    }
    let account: AccountContext;
    try {
      account = await liveAccount(acct);
    } catch (e) {
      const pe = asPublisherError(e);
      problems.push({ targetId: t.id, platform: t.platform, postTitle: title, code: pe.code === "UNKNOWN" ? "AUTH_EXPIRED" : pe.code, detail: pe.technical ?? pe.message });
      continue;
    }
    out.push({
      target: { id: t.id, postId: t.postId, accountId: acct.id, platform: t.platform, platformPostId: t.platformPostId, platformUrl: t.platformUrl, postTitle: title, practice: isPracticeAccount(acct) },
      account,
      publisher,
      source: {
        media: t.post.media,
        caption: t.caption ?? t.description ?? t.title ?? t.post.hook ?? null,
        postedAt: t.publishedAt,
        account: acct.platform === "youtube" ? acct.displayName ?? acct.username : fmtHandle(acct.username),
      },
    });
  }
  return { targets: out, problems };
}

/**
 * The file we uploaded is the original, so it plays first; YouTube's own player is the fallback.
 * R1425: a text post has no file, so it has no preview; the comment shows the post's title instead.
 */
async function targetMedia(l: LoadedTarget): Promise<CommentMedia | null> {
  const { media: m, caption, postedAt, account } = l.source;
  if (!m) return null;
  const v = await mediaView(m);
  const image = m.mimeType.startsWith("image/");
  return {
    kind: image ? "image" : "video",
    thumbnailUrl: v.thumbnailUrl ?? (image ? v.url : null),
    videoUrl: image ? null : v.url,
    embedUrl: l.target.platform === "youtube" ? youtubeEmbed(l.target.platformPostId) : null,
    caption: caption?.trim() || null,
    width: m.width,
    height: m.height,
    postedAt: postedAt?.toISOString() ?? null,
    account,
  };
}

function flatten(l: LoadedTarget, comments: PlatformComment[], media: CommentMedia | null = null): InboxComment[] {
  // Only called for a target whose comments were read, so replying is on wherever the publisher has the call.
  const decorate = (c: PlatformComment): InboxComment => ({
    ...c,
    practice: c.practice ?? l.target.practice,
    targetId: l.target.id,
    postId: l.target.postId,
    platform: l.target.platform,
    postTitle: l.target.postTitle,
    postUrl: l.target.platformUrl,
    accountId: l.target.accountId,
    canReply: !!l.publisher.replyToComment,
    ...NO_STATE,
    hidden: !!c.hidden,
    ...moderationFor(l.target.platform, !!c.parentId),
  });
  return comments.map((c) => ({ ...decorate(c), media, replies: (c.replies ?? []).map(decorate) }));
}

/**
 * One inbox across every published destination. A platform that refuses is reported as a problem,
 * never as an empty thread: a real account must never be shown invented comments.
 */
export async function inbox(userId: string, platform?: Platform, scope: Scope = null) {
  const [{ targets, problems }, mod, fbOk] = await Promise.all([publishedTargets(userId, platform, scope), loadModeration(userId), fbCommentsUsable(userId)]);
  const comments: InboxComment[] = [];
  const errors = [...problems];
  // Fetch every destination at once; results are folded back in the original order.
  const results = await Promise.allSettled(
    targets.map((l) =>
      l.publisher.listComments && fbReadable(l.target.platform, l.target.practice, fbOk)
        ? cachedComments(l.target.id, () =>
            l.publisher.listComments!({ platformPostId: l.target.platformPostId, practice: l.target.practice, held: mod.hiddenOn.has(l.target.accountId) }, l.account).then(async (c) => {
              await meterXReads(userId, l.target.platform, c.length, l.target.practice); // R1331: only on a cache miss, so a real X read
              return c;
            }),
          )
        : Promise.resolve(null),
    ),
  );
  // Sign media only for posts that have something to show; a missing file just means no preview.
  const media = await Promise.all(results.map((r, i) => (r.status === "fulfilled" && r.value?.length ? targetMedia(targets[i]).catch(() => null) : null)));
  // R1446: a Threads thread's own parts after the first reply are the creator's post, not comments to answer.
  const threaded = targets.filter((l) => l.target.platform === "threads").map((l) => l.target.id);
  const ours = new Set(threaded.length ? (await db.postTargetPart.findMany({ where: { targetId: { in: threaded }, position: { gte: 1 }, platformPostId: { not: null } }, select: { platformPostId: true } })).map((x) => x.platformPostId!) : []);
  const notOurs = (list: PlatformComment[]) => (ours.size ? list.filter((c) => !ours.has(c.id)).map((c) => (c.replies ? { ...c, replies: c.replies.filter((x) => !ours.has(x.id)) } : c)) : list);
  results.forEach((r, i) => {
    const l = targets[i];
    if (r.status === "fulfilled") {
      // Phase 2: a platform whose API has no comment listing (Facebook) is simply not shown, never reported as broken.
      if (r.value !== null) comments.push(...flatten(l, notOurs(r.value), media[i]));
    } else {
      const pe = asPublisherError(r.reason);
      errors.push({ targetId: l.target.id, platform: l.target.platform, postTitle: l.target.postTitle, code: pe.code, detail: pe.technical ?? pe.message, ...fbProblemHint(l.target.platform, pe.code) });
    }
  });
  // Then everything else on the creator's own accounts: comments on posts made outside Outlly.
  const skip = new Set(targets.map((l) => l.target.platformPostId));
  const own = await accountComments(userId, skip, platform, scope, mod.hiddenOn, fbOk);
  // R1462: a post can come back under another id than the one Outlly stored (a Facebook Reel's Page post vs its
  // video), so a comment already shown under its Outlly post is not shown again under "a post on your Page".
  const shown = new Set(comments.map((c) => stateKey(c.accountId, c.id)));
  comments.push(...own.comments.filter((c) => !shown.has(stateKey(c.accountId, c.id))));
  errors.push(...own.errors);
  comments.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const [states, platforms] = await Promise.all([loadCommentStates(userId, comments.map((c) => c.accountId)), commentPlatforms(userId, scope, fbOk)]);
  for (const c of comments) Object.assign(c, states.get(stateKey(c.accountId, c.id)) ?? NO_STATE);
  for (const c of comments) if (!platforms.includes(c.platform)) platforms.push(c.platform);
  return { comments: applyModeration(comments, mod.marks), errors, targets: targets.length + own.threads, platforms };
}

/** R1423: deleted from Outlly never shows again, even while the platform's copy catches up; hidden says so. */
export function applyModeration(comments: InboxComment[], marks: Map<string, ModerationMark>) {
  if (!marks.size) return comments;
  const keep = (c: InboxComment) => !marks.get(stateKey(c.accountId, c.id))?.deleted;
  const mark = (c: InboxComment) => (marks.get(stateKey(c.accountId, c.id))?.hidden ? { ...c, hidden: true } : c);
  return comments.filter(keep).map((c) => ({ ...mark(c), replies: (c.replies as InboxComment[] | undefined)?.filter(keep).map(mark) }));
}

/** Phase 2: the filter chips. Connected accounts on a platform whose API lists comments, whatever filter is on. */
async function commentPlatforms(userId: string, scope: Scope = null, fbOk = false): Promise<Platform[]> {
  const accts = await db.socialAccount.findMany({ where: { userId, status: "connected", ...(scope ? { id: { in: scope } } : {}) }, select: { platform: true } });
  const out: Platform[] = [];
  for (const a of accts) if (isPlatform(a.platform) && (commentCapable(a.platform) || (a.platform === "facebook" && fbOk)) && !out.includes(a.platform)) out.push(a.platform);
  return out;
}

const og = globalThis as unknown as { __ownCache?: Map<string, { at: number; threads: AccountThread[] }> };
const ownCache = (og.__ownCache ??= new Map());

const OWN_LOADERS: Partial<Record<Platform, (a: AccountContext, skip: Set<string>) => Promise<AccountThread[]>>> = {
  instagram: instagramThreads,
  youtube: youtubeThreads,
  threads: threadsThreads,
  facebook: facebookThreads,
};

async function accountComments(userId: string, skip: Set<string>, platform?: Platform, scope: Scope = null, hiddenOn: Set<string> = new Set(), fbOk = false) {
  const accts = await db.socialAccount.findMany({ where: { userId, status: "connected", ...(platform ? { platform } : {}), ...(scope ? { id: { in: scope } } : {}) } });
  const comments: InboxComment[] = [];
  const errors: InboxProblem[] = [];
  let threads = 0;
  await Promise.all(
    accts.map(async (a) => {
      if (!isPlatform(a.platform) || isPracticeAccount(a)) return;
      const load = OWN_LOADERS[a.platform];
      if (!load || !fbReadable(a.platform, false, fbOk)) return;
      const p = a.platform;
      try {
        const ctx = await liveAccount(a);
        const key = `own:${a.id}`;
        const hit = ownCache.get(key);
        const list: AccountThread[] = hit && Date.now() - hit.at < COMMENT_CACHE_MS ? hit.threads : await (p === "youtube" ? youtubeThreads(ctx, skip, hiddenOn.has(a.id)) : load(ctx, skip));
        if (!hit || hit.threads !== list) ownCache.set(key, { at: Date.now(), threads: list });
        const hidden = list.filter((th) => !th.comments.length && (th.expected ?? 0) > 0);
        if (hidden.length && hidden.length === list.length) {
          const n = hidden.reduce((s, th) => s + (th.expected ?? 0), 0);
          errors.push({
            targetId: `a:${a.id}`,
            platform: p,
            postTitle: null,
            code: "FORBIDDEN",
            hint: `${PLATFORM_META[p].name} counts ${n} comments on your last ${hidden.length} posts but sent back none. While a Meta app is in Development mode, Instagram only shares comments from people who have a role on the app. Switch the app to Live mode (it needs the instagram_business_manage_comments permission) and they will show up here.`,
          });
        }
        for (const th of list) {
          if (!th.comments.length) continue;
          threads++;
          const canReply = !!publisherForAccount(p, a).replyToComment;
          const decorate = (c: PlatformComment): InboxComment => ({ ...c, practice: false, targetId: accountTargetId(a.id, th.mediaId), postId: "", platform: p, postTitle: th.title, postUrl: th.url, accountId: a.id, canReply, ...NO_STATE, hidden: !!c.hidden, ...moderationFor(p, !!c.parentId) });
          comments.push(...th.comments.map((c) => ({ ...decorate(c), media: th.media ?? null, replies: (c.replies ?? []).map(decorate) })));
        }
      } catch (e) {
        const pe = asPublisherError(e);
        errors.push({ targetId: `a:${a.id}`, platform: p, postTitle: null, code: pe.code, detail: pe.technical ?? pe.message, ...fbProblemHint(p, pe.code) });
      }
    }),
  );
  return { comments, errors, threads };
}

/** R1462: a real Facebook Page while comments are switched off: refused with the same words everywhere. */
async function fbOpen(userId: string, platform: string, acct: { platformUserId: string }) {
  if (platform !== "facebook" || isPracticeAccount(acct) || (await fbCommentsUsable(userId))) return;
  throw new HttpError(409, "Facebook comments aren't open in Outlly yet. Answer this one on Facebook.", "FORBIDDEN");
}

/** scope (1037): a member limited to some accounts gets the same 404 for any other account as for a missing one. */
export async function replyToComment(userId: string, targetId: string, commentId: string, text: string, scope: Scope = null) {
  const own = parseAccountTarget(targetId);
  if (own) {
    const acct = await db.socialAccount.findFirst({ where: { id: own.accountId, userId } });
    if (!acct || !isPlatform(acct.platform) || !inScope(scope, acct.id)) throw new HttpError(404, "We couldn't find that account.");
    if (acct.status !== "connected") throw new HttpError(409, "Reconnect the account first.", "NOT_CONNECTED");
    await fbOpen(userId, acct.platform, acct);
    const publisher = publisherForAccount(acct.platform, acct);
    if (!publisher.replyToComment) throw new HttpError(409, "Replying isn't available for this platform yet.", "FORBIDDEN");
    const reply = await publisher.replyToComment(await liveAccount(acct), commentId, text);
    ownCache.delete(`own:${acct.id}`);
    return { ...reply, practice: false, accountId: acct.id };
  }
  const t = await db.postTarget.findFirst({ where: { id: targetId, post: { userId } }, include: { socialAccount: true } });
  if (!t || !isPlatform(t.platform) || !inScope(scope, t.socialAccountId)) throw new HttpError(404, "We couldn't find that post.");
  const acct = t.socialAccount;
  if (!acct || acct.status !== "connected") throw new HttpError(409, "Reconnect the account first.", "NOT_CONNECTED");
  await fbOpen(userId, t.platform, acct);
  const publisher = publisherForAccount(t.platform, acct);
  if (!publisher.replyToComment) throw new HttpError(409, "Replying isn't available for this platform yet.", "FORBIDDEN");
  const reply = await publisher.replyToComment(await liveAccount(acct), commentId, text);
  // The thread changed, so the cached copy is stale.
  invalidateComments(targetId);
  return { ...reply, practice: reply.practice ?? isPracticeAccount(acct), accountId: acct.id };
}

/** R1423: the account behind an inbox target, checked the same way a reply is (owner, member scope, still connected). */
async function targetAccount(userId: string, targetId: string, scope: Scope) {
  const own = parseAccountTarget(targetId);
  if (own) {
    const acct = await db.socialAccount.findFirst({ where: { id: own.accountId, userId } });
    if (!acct || !isPlatform(acct.platform) || !inScope(scope, acct.id)) throw new HttpError(404, "We couldn't find that account.");
    if (acct.status !== "connected") throw new HttpError(409, "Reconnect the account first.", "NOT_CONNECTED");
    return { acct, platform: acct.platform };
  }
  const t = await db.postTarget.findFirst({ where: { id: targetId, post: { userId } }, include: { socialAccount: true } });
  if (!t || !isPlatform(t.platform) || !inScope(scope, t.socialAccountId)) throw new HttpError(404, "We couldn't find that post.");
  const acct = t.socialAccount;
  if (!acct || acct.status !== "connected") throw new HttpError(409, "Reconnect the account first.", "NOT_CONNECTED");
  return { acct, platform: t.platform };
}

/**
 * R1423: hide, unhide or delete a comment on the platform with the account's own token. The platform only lets
 * that token act on comments under the account's own posts, so the account check is what keeps it to this person.
 * Practice accounts rehearse: nothing is sent. Throws HttpError with plain words when the platform says no.
 */
export async function moderateComment(userId: string, targetId: string, commentId: string, action: ModAction, scope: Scope = null) {
  const { acct, platform } = await targetAccount(userId, targetId, scope);
  await fbOpen(userId, platform, acct);
  if (!canModerate(platform, action)) throw new HttpError(409, moderationUnavailable(platform, action), "FORBIDDEN");
  const practice = isPracticeAccount(acct);
  try {
    if (!practice) await moderateOnPlatform(platform, await liveAccount(acct), commentId, action);
  } catch (e) {
    const pe = asPublisherError(e);
    console.error("[inbox] moderation refused", platform, action, pe.code, pe.technical ?? pe.message);
    throw moderationFailure(pe, platform, action);
  } finally {
    // Done or refused, the next load reads the platform again rather than an old copy.
    forgetComments(acct.id, targetId);
    if (platform === "youtube") forgetHeld(acct.platformUserId);
  }
  return { accountId: acct.id, platform, practice };
}
